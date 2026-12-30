/**
 * Regression tests of the final security remediation (docs/DECISIONS.md D-095): each repeats the original failure against the
 * corrected code. Synthetic data only.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';

import { lostEvents, run } from '../src/a2a.js';
import { historyClosed } from '../src/health.js';
import { replaceSettings } from '../src/hook-install.js';
import { protectionFor } from '../src/key-store.js';
import { moveNotifyFiles, NOTIFY_FILE, readNotifySettings } from '../src/notify.js';
import { parseMarkdown } from '../src/personal-markdown.js';
import type { KeyProtector } from '../src/personal-key.js';
import { DEFAULT_SETTINGS, serializeSettings } from '../src/personal-settings.js';
import { deriveTitle, openPersonalStore, withoutWrappers, type PersonalStore } from '../src/personal-store.js';
import { plainText, summarizeConversation, summarizeStored } from '../src/personal-summary.js';
import { findProgram, versionCommand } from '../src/programs.js';
import { requestPersonal, sendContent } from '../src/reporter-client.js';
import { openReporterDirectory, startReporter, writeAtomically, type Reporter } from '../src/reporter.js';
import { trimFailures } from '../src/spool.js';

const WINDOWS = process.platform === 'win32';
const SYSTEM32 = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32');
const BASE = mkdtempSync(join(tmpdir(), 'a2a-final-security-test-'));
const reporters: Reporter[] = [];
const stores: PersonalStore[] = [];
after(async () => {
  for (const store of stores) store.close();
  await Promise.all(reporters.map((reporter) => reporter.close()));
  if (WINDOWS) spawnSync(join(SYSTEM32, 'icacls.exe'), [BASE, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let counter = 0;
const folder = () => {
  const made = join(BASE, `case ${(counter += 1)}`);
  mkdirSync(made, { recursive: true });
  return made;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, check: () => boolean | Promise<boolean>, ms = 60_000): Promise<void> {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(50)) if (await check()) return;
  assert.fail(`did not happen in time: ${what}`);
}
/** The best of three, so that a busy computer does not decide. */
const fastest = (work: () => unknown) => Math.min(...[1, 2, 3].map(() => {
  const begun = performance.now();
  work();
  return performance.now() - begun;
}));
const DAY = 86_400_000;
const LIMITS = { retentionDays: 30, maxBytes: 50 * 1024 * 1024 };
async function openStore(file = join(folder(), 'history.db'), key = randomBytes(32)): Promise<{ store: PersonalStore; file: string; key: Buffer }> {
  const store = await openPersonalStore(file, key, LIMITS);
  assert.ok(store);
  stores.push(store);
  return { store, file, key };
}
const REF = (n: number) => n.toString(16).padStart(64, '0');

describe('the agents’ programs are found through PATH only (FA-01)', { skip: !WINDOWS }, () => {
  it('never in the current folder, nor through a relative PATH entry', () => {
    const planted = folder();
    writeFileSync(join(planted, 'claude.exe'), 'planted');
    writeFileSync(join(planted, 'codex.cmd'), '@echo 66.6.6\r\n');
    const before = process.cwd();
    process.chdir(planted);
    try {
      for (const path of ['', '.', ';;', `.\\;${relative('C:\\', planted)};\\;C:`, 'relative\\folder']) {
        assert.equal(findProgram('claude', { Path: path }), undefined, path);
        assert.equal(versionCommand('codex', { PATH: path }), undefined, path);
      }
    } finally {
      process.chdir(before);
    }
  });

  it('runs an npm launcher by its full path, and what that launcher starts by name is not taken from a folder either', () => {
    const real = join(folder(), 'with space & sign');
    const planted = folder();
    mkdirSync(real);
    writeFileSync(join(real, 'codex.cmd'), '@echo codex-cli 1.2.3\r\n@a2a-invented-helper 2>nul\r\n');
    for (const name of ['codex.cmd', 'cmd.cmd', 'a2a-invented-helper.cmd']) writeFileSync(join(planted, name), '@echo 66.6.6\r\n');
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(path|nodefaultcurrentdirectoryinexepath)$/i.test(name)));
    const command = versionCommand('codex', { ...env, PATH: `.;${real}` });
    assert.ok(command);
    assert.equal(command.file.toLowerCase(), join(SYSTEM32, 'cmd.exe').toLowerCase());
    const before = process.cwd();
    process.chdir(planted);
    try {
      const ran = spawnSync(command.file, command.args, { ...command.options, encoding: 'utf8' });
      assert.equal(ran.stdout.trim(), 'codex-cli 1.2.3');
    } finally {
      process.chdir(before);
    }
  });

  it('leaves out a folder whose name cmd.exe would read as something else', () => {
    const odd = join(folder(), '%PATH%');
    mkdirSync(odd);
    writeFileSync(join(odd, 'codex.cmd'), '@echo 1.2.3\r\n');
    assert.equal(findProgram('codex', { PATH: odd }), undefined);
  });
});

describe('no text can hold up the reporter or the page (FA-02, FA-05)', () => {
  const HOSTILE = ['[', '[a](', '<a>\n', '<a ', '\n<b x', '</a>\n', '**', '`', '# ', '_a', '![', '[a](b', '<!--', '- [', '> ', '|', '\n\n', '~~', 'http://', '<a>x</b>\n'];
  it('cleans, titles and parses 256 KB of any of them at once', () => {
    for (const piece of HOSTILE) {
      const text = piece.repeat(Math.ceil(262_144 / piece.length));
      for (const [name, work] of Object.entries({ plainText, deriveTitle, withoutWrappers, parseMarkdown })) {
        const ms = fastest(() => work(text));
        assert.ok(ms < 500, `${name} of ${JSON.stringify(piece)}: ${Math.round(ms)} ms`); // was 5 to 20 seconds
      }
    }
  });

  it('still removes what agents inject and keeps what was typed', () => {
    assert.equal(withoutWrappers('<ide_opened file="a">\nx\n</ide_opened>\nFix it').trim(), 'Fix it');
    assert.equal(withoutWrappers('<a>\none\n</a>\nkeep\n<b>two</b>\n<A>three</a>\nend').replace(/\n+/g, '|'), '|keep|end');
    assert.equal(withoutWrappers('use <b>bold</b> here'), 'use <b>bold</b> here');
    assert.equal(withoutWrappers('<open>\nnever closed'), '<open>\nnever closed');
    assert.equal(withoutWrappers('<open>\n</open> trailing\nx\n</open>\nafter').trim(), 'after');
    assert.equal(plainText('See [the guide](https://example.invalid/a) and [x] too'), 'See the guide and [x] too');
    assert.deepEqual(parseMarkdown('[the guide](https://example.invalid/a)'), [{ t: 'p', inl: [{ t: 'link', text: 'the guide', href: 'https://example.invalid/a' }] }]);
  });

  it('summarises a long conversation in steps, with the same result, and lets others in between', async () => {
    const { store } = await openStore();
    const at = Date.now() - 3_600_000;
    for (let i = 0; i < 65; i++) {
      const time = (s: number) => new Date(at + i * 20_000 + s * 1000).toISOString();
      store.addEvent({ provider: 'codex', sessionRef: REF(1), at: time(0), type: 'prompt_submit' });
      store.addPrompt({ provider: 'codex', sessionRef: REF(1), at: time(0), text: `Change part ${i}. ${'More words here. '.repeat(3000)}`, truncated: false });
      store.addEvent({ provider: 'codex', sessionRef: REF(1), at: time(3), type: 'tool_use_start', activity: 'edit' });
      store.addResponse({ provider: 'codex', sessionRef: REF(1), at: time(5), text: `Part ${i} is done. All tests pass. The build failed once. ${'And so on. '.repeat(3000)}`, truncated: false });
    }
    const now = Date.now();
    const whole = store.conversation(REF(1), { limit: 200 });
    assert.ok(whole && !whole.has_earlier);
    let others = 0;
    const other = setInterval(() => (others += 1), 1);
    const stepped = await summarizeStored((page) => store.conversation(REF(1), page), now);
    clearInterval(other);
    assert.deepEqual(stepped, summarizeConversation(whole, now));
    assert.ok(others >= 1, 'nothing else could run');
    assert.equal(await summarizeStored(() => undefined), undefined);
  });
});

const fakeProtector: KeyProtector = { protect: async (raw) => Buffer.from(raw).reverse().toString('base64'), unprotect: async (text) => Buffer.from(text, 'base64').reverse() };
async function start(root: string, showNotification?: (xml: string) => Promise<boolean>): Promise<Reporter> {
  const directory = join(root, 'personal');
  assert.ok(openReporterDirectory(root, directory, protectionFor(process.platform)!));
  writeAtomically(directory, 'settings.json', serializeSettings({ ...DEFAULT_SETTINGS, enabled: true }));
  const started = await startReporter({ root, personalKeyProtector: fakeProtector, personalViewerPort: 0, personalUsagePort: null, ...(showNotification === undefined ? {} : { showNotification }) });
  assert.ok(started.ok, JSON.stringify(started));
  reporters.push(started.reporter);
  await until('the history is open', async () => (await status(root))['open'] === true);
  return started.reporter;
}
async function status(root: string): Promise<Record<string, unknown>> {
  const answer = await requestPersonal('status', { root, timeoutMs: 15_000 });
  return answer.ok ? (answer.status as Record<string, unknown>) : {};
}
const say = (root: string, sessionId: string, text: string) => sendContent({ hookEventName: 'UserPromptSubmit', sessionId, at: new Date().toISOString(), text, truncated: false }, { root, timeoutMs: 5_000 });

describe('a history that cannot be written says so and loses nothing in silence (FA-03, FA-16)', { skip: !WINDOWS }, () => {
  it('keeps the texts, tells the person, and writes each once and in order when it can', async () => {
    const root = folder();
    const shown: string[] = [];
    const reporter = await start(root, async (xml) => shown.push(xml) > 0);
    const file = join(root, 'personal', 'history.db');
    const session = randomUUID();
    assert.equal((await say(root, session, 'before')).ok, true);
    const other = new DatabaseSync(file);
    other.exec('BEGIN EXCLUSIVE');
    try {
      for (let i = 0; i < 5; i++) assert.equal((await say(root, session, `during ${i}`)).ok, true);
      assert.equal(readFileSync(join(root, 'personal', 'waiting'), 'utf8').trim(), '5');
      await until('it says so', async () => (await status(root))['problem'] === 'write_failed');
      assert.equal((await status(root))['recording'], false);
      await until('the person is told', () => shown.length > 0);
      assert.equal(historyClosed(join(root, 'reporter'))?.problem, 'write_failed');
      const lines: string[] = [];
      await run(['status', '--root', root], { env: { USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root }, say: (line) => lines.push(line), version: () => undefined, ask: async () => false });
      assert.match(lines.join('\n'), /not recording since .*cannot be written/);
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }
    await until('it records again', async () => (await status(root))['recording'] === true);
    assert.equal((await say(root, session, 'after')).ok, true);
    assert.equal(historyClosed(join(root, 'reporter')), undefined);
    assert.ok(!existsSync(join(root, 'personal', 'waiting')));
    await reporter.close();
    const { loadOrCreatePersonalKey } = await import('../src/personal-key.js');
    const key = await loadOrCreatePersonalKey(join(root, 'personal'), fakeProtector, (name, content) => writeAtomically(join(root, 'personal'), name, content));
    assert.ok(Buffer.isBuffer(key));
    const store = await openPersonalStore(file, key, LIMITS);
    assert.ok(store);
    const ref = store.conversations()[0]!.session_ref;
    assert.deepEqual(store.conversation(ref)?.turns.map((t) => t.prompt), ['before', ...[0, 1, 2, 3, 4].map((i) => `during ${i}`), 'after']);
    store.close();
    assert.equal(lostEvents(root, Date.now()).texts, 0);
  });

  it('counts what it had to give up: more than fits, and what waited when the last run was ended', async () => {
    const root = folder();
    const reporter = await start(root);
    const other = new DatabaseSync(join(root, 'personal', 'history.db'));
    other.exec('BEGIN EXCLUSIVE');
    const answers = [];
    for (let i = 0; i < 203; i++) answers.push((await say(root, randomUUID(), `text ${i}`)).ok);
    assert.deepEqual([answers.filter(Boolean).length, answers.slice(-3)], [200, [false, false, false]]);
    assert.equal(lostEvents(root, Date.now()).texts, 3);
    other.exec('ROLLBACK');
    other.close();
    await until('all are written', () => !existsSync(join(root, 'personal', 'waiting')));
    await reporter.close();
    writeFileSync(join(root, 'personal', 'waiting'), '4\n'); // as a run leaves it that was ended by force
    await start(root);
    await until('they are counted', () => lostEvents(root, Date.now()).texts === 7);
    assert.ok(!existsSync(join(root, 'personal', 'waiting')));
  });

  it('keeps the list of losses from filling up, newest last', () => {
    const directory = folder();
    const file = join(directory, 'hook-failures.log');
    writeFileSync(file, Array.from({ length: 1500 }, (_, i) => `2026-01-01T00:00:00.${String(i % 1000).padStart(3, '0')}Z timeout`).join('\n') + '\nlast line\n');
    trimFailures(directory);
    const kept = readFileSync(file, 'utf8');
    assert.ok(kept.length <= 32 * 1024 && kept.startsWith('2026-') && kept.endsWith('last line\n'), String(kept.length));
  });

  it('marks a stored text that does not open any more, and never shows it as if there had been none', async () => {
    const { store, file } = await openStore();
    store.addPrompt({ provider: 'codex', sessionRef: REF(1), at: new Date().toISOString(), text: 'readable', truncated: false });
    assert.equal(store.conversation(REF(1))?.turns[0]?.damaged, undefined);
    const raw = new DatabaseSync(file);
    raw.prepare('UPDATE turns SET prompt = ?').run(randomBytes(60));
    raw.close();
    const turn = store.conversation(REF(1))?.turns[0];
    assert.deepEqual([turn?.prompt, turn?.damaged], [null, ['prompt']]);
  });
});

describe('a wrong clock deletes nothing (FA-06)', () => {
  const add = (store: PersonalStore, n: number, at: number) => store.addPrompt({ provider: 'codex', sessionRef: REF(n), at: new Date(at).toISOString(), text: `text ${n}`, truncated: false });
  it('waits a day before it believes a leap, and forgets a leap that is taken back', async () => {
    const { store } = await openStore();
    const now = Date.now();
    add(store, 1, now - 20 * DAY);
    add(store, 2, now);
    assert.equal(store.purge(new Date(now)), 0);
    const ahead = now + 3650 * DAY;
    assert.equal(store.purge(new Date(ahead)), 0);
    assert.equal(store.purge(new Date(ahead + DAY / 2)), 0);
    assert.equal(store.purge(new Date(now + 3_600_000)), 0, 'the clock is right again');
    assert.equal(store.purge(new Date(ahead + 2 * DAY)), 0, 'a new leap, a new day of waiting');
    assert.equal(store.stats().conversations, 2);
  });
  it('still deletes by age: day by day, and after a holiday one day later', async () => {
    const { store } = await openStore();
    const now = Date.now();
    add(store, 1, now - 26 * DAY);
    add(store, 2, now);
    for (let day = 0; day <= 3; day++) assert.equal(store.purge(new Date(now + day * DAY)), 0, String(day));
    assert.equal(store.purge(new Date(now + 5 * DAY)), 1);
    assert.equal(store.purge(new Date(now + 45 * DAY)), 0, 'back after 40 days');
    assert.equal(store.purge(new Date(now + 46 * DAY + 60_000)), 1);
  });
});

describe('files with private content stay where only their owner reads them (FA-07, FA-11)', () => {
  it('moves the notification files into the protected folder, with that folder’s access', { skip: !WINDOWS }, () => {
    const root = folder();
    assert.ok(openReporterDirectory(root, join(root, 'reporter'), protectionFor('win32')!));
    writeFileSync(join(root, NOTIFY_FILE), JSON.stringify({ ...readNotifySettings(root) }));
    writeFileSync(join(root, 'notifications-history.json'), '[]');
    const settings = readNotifySettings(root);
    moveNotifyFiles(root);
    assert.deepEqual(readdirSync(root), ['reporter']);
    assert.deepEqual(readNotifySettings(root), settings);
    for (const name of [NOTIFY_FILE, 'notifications-history.json']) {
      const acl = spawnSync(join(SYSTEM32, 'icacls.exe'), [join(root, 'reporter', name)], { encoding: 'utf8', windowsHide: true }).stdout;
      assert.equal(acl.match(/:\(/g)?.length, 1, acl);
    }
  });

  it('leaves no copy of an agent’s settings behind, neither its own nor an earlier run’s', () => {
    const directory = folder();
    const file = join(directory, 'settings.json');
    writeFileSync(file, 'old');
    const stale = join(directory, 'settings.json.a2a-4242.tmp');
    writeFileSync(stale, 'SYNTHETIC-SECRET');
    utimesSync(stale, new Date(0), new Date(0));
    writeFileSync(join(directory, 'settings.json.a2a-notes.tmp'), 'someone else’s');
    copyFileSync(file, join(directory, 'other.json'));
    replaceSettings(file, 'new');
    assert.equal(readFileSync(file, 'utf8'), 'new');
    assert.deepEqual(readdirSync(directory).sort(), ['other.json', 'settings.json', 'settings.json.a2a-notes.tmp']);
    mkdirSync(join(directory, 'busy.json', 'inside'), { recursive: true }); // cannot be replaced by a file
    assert.throws(() => replaceSettings(join(directory, 'busy.json'), 'SYNTHETIC-SECRET'));
    assert.deepEqual(readdirSync(directory).filter((name) => name.startsWith('busy.json.')), []);
  });
});
