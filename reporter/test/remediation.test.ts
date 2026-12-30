/**
 * Regression tests of the December 2026 audit (docs/DECISIONS.md D-084, D-085): each repeats the original failure against
 * the corrected reporter. Synthetic data only.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { lostEvents, run } from '../src/a2a.js';
import { openEventQueue } from '../src/event-queue.js';
import { historyClosed, readGaps, startHealth } from '../src/health.js';
import { pipePathFor } from '../src/ipc.js';
import { dpapiProtector, loadOrCreatePersonalKey, type KeyProtector } from '../src/personal-key.js';
import { DEFAULT_SETTINGS, serializeSettings } from '../src/personal-settings.js';
import { openPersonalStore, type PersonalStore } from '../src/personal-store.js';
import { startViewer } from '../src/personal-viewer.js';
import { requestPersonal, requestStatus, sendEvent } from '../src/reporter-client.js';
import { startReporter, writeAtomically, type Reporter, type ReporterOptions } from '../src/reporter.js';
import { keepEvent } from '../src/spool.js';
import { checkAddress, isPublicAddress } from '../src/webhooks.js';

const HOOK = fileURLToPath(new URL('../src/hook.js', import.meta.url));
const REPORTER_MAIN = fileURLToPath(new URL('../src/reporter-main.js', import.meta.url));
const SYSTEM32 = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32');
const BASE = mkdtempSync(join(tmpdir(), 'a2a-remediation-test-'));
const reporters: Reporter[] = [];
const children: ChildProcess[] = [];
after(async () => {
  await Promise.all(reporters.map((reporter) => reporter.close()));
  for (const child of children) child.kill();
  spawnSync(join(SYSTEM32, 'icacls.exe'), [BASE, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let counter = 0;
const fresh = () => join(BASE, `case-${(counter += 1)}`);
const folder = () => {
  const made = fresh();
  mkdirSync(made, { recursive: true });
  return made;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, check: () => boolean | Promise<boolean>, ms = 60_000): Promise<void> {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(50)) if (await check()) return;
  assert.fail(`did not happen in time: ${what}`);
}

const fakeProtector: KeyProtector = { protect: async (raw) => Buffer.from(raw).reverse().toString('base64'), unprotect: async (text) => Buffer.from(text, 'base64').reverse() };
async function start(root: string, options: Omit<ReporterOptions, 'root'> = {}): Promise<Reporter> {
  const started = await startReporter({ root, personalKeyProtector: fakeProtector, personalViewerPort: 0, personalUsagePort: null, ...options });
  assert.ok(started.ok, JSON.stringify(started));
  reporters.push(started.reporter);
  return started.reporter;
}

/** The hook as an agent runs it. */
function hook(root: string, event: string, sessionId: string, extra: Record<string, unknown> = {}): Promise<{ code: number | null; out: string; ms: number }> {
  const begun = Date.now();
  const child = spawn(process.execPath, [HOOK, '--root', root], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (c: Buffer) => (out += c.toString()));
  child.stderr.on('data', (c: Buffer) => (out += c.toString()));
  child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: sessionId, cwd: 'C:\\work\\private-folder', transcript_path: 'C:\\t.jsonl', ...extra }));
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, out, ms: Date.now() - begun })));
}

function queued(root: string) {
  const opened = openEventQueue({ root });
  assert.ok(opened.ok);
  const read = opened.queue.readBatch(1000);
  assert.ok(read.ok);
  return read.events;
}
const spool = (root: string) => join(root, 'reporter', 'spool');
const kept = (root: string) => (existsSync(spool(root)) ? readdirSync(spool(root)) : []);

describe('events while the reporter is away (D-085)', () => {
  it('keeps them without their text, and takes them in once, at their own time, when the reporter runs again', async () => {
    const root = fresh();
    await (await start(root)).close();
    const session = randomUUID();
    const before = Date.now();
    for (const [event, extra] of [['SessionStart', { source: 'startup' }], ['UserPromptSubmit', { prompt: 'SYNTHETIC-PROMPT-TEXT' }], ['PreToolUse', { tool_name: 'Bash', tool_input: { command: 'SYNTHETIC-COMMAND' } }], ['Stop', { last_assistant_message: 'SYNTHETIC-REPLY' }]] as const) {
      const ran = await hook(root, event, session, extra);
      assert.deepEqual([ran.code, ran.out], [0, ''], 'the agent notices nothing');
      assert.ok(ran.ms < 2_500, `${ran.ms} ms`);
    }
    const between = Date.now();
    const files = kept(root);
    assert.equal(files.length, 4);
    const text = files.map((name) => readFileSync(join(spool(root), name), 'utf8')).join('\n');
    for (const secret of ['SYNTHETIC', 'private-folder', 'Bash', 't.jsonl']) assert.ok(!text.includes(secret), secret);
    const lost = lostEvents(root, Date.now());
    assert.deepEqual([lost.count, lost.kept], [0, 4]);

    await sleep(1_100);
    await start(root);
    await until('all kept events are taken in', () => kept(root).length === 0);
    const events = queued(root);
    assert.deepEqual(events.map((e) => e.event_type).sort(), ['agent_stop', 'prompt_submit', 'session_start', 'tool_use_start']);
    for (const e of events) assert.ok(Date.parse(e.observed_at) >= before && Date.parse(e.observed_at) <= between, 'the time it happened, not the time it was taken in');
    assert.equal(new Set(events.map((e) => e.session_ref)).size, 1);
  });

  it('counts an event once when only its answer was lost', async () => {
    const root = fresh();
    const reporter = await start(root);
    const eventId = randomUUID();
    const sessionId = randomUUID();
    assert.deepEqual(await sendEvent({ hookEventName: 'Stop', sessionId, eventId }, { root, timeoutMs: 15_000 }), { ok: true, duplicate: false });
    assert.ok(keepEvent(join(root, 'reporter'), eventId, Date.now(), { hook_event_name: 'Stop', session_id: sessionId }));
    await until('the repeat is taken away', () => kept(root).length === 0);
    assert.equal(queued(root).length, 1);
    assert.deepEqual([reporter.counters().accepted, reporter.counters().duplicate], [1, 1]);
  });

  it('keeps nothing and counts nothing as lost after the person turned monitoring off; starting ends that', async () => {
    const root = fresh();
    await (await start(root)).close();
    const io = { env: {}, say: () => undefined, version: () => undefined, ask: async () => false };
    assert.equal(await run(['stop', '--root', root], io), 0);
    await hook(root, 'Stop', randomUUID());
    assert.deepEqual([kept(root).length, lostEvents(root, Date.now()).count], [0, 0]);
    // The installer's stop is for a moment only.
    rmSync(join(root, 'reporter', 'stopped'));
    assert.equal(await run(['stop', '--root', root], { ...io, env: { A2A_RESTARTING: '1' } }), 0);
    await hook(root, 'Stop', randomUUID());
    assert.equal(kept(root).length, 1);
  });

  it('refuses files that are no events, and stays within its bounds', async () => {
    const root = fresh();
    await (await start(root)).close();
    const directory = join(root, 'reporter');
    const good = { hook_event_name: 'Stop', session_id: randomUUID() };
    writeFileSync(join(spool(root), 'note.txt'), 'x');
    writeFileSync(join(spool(root), `${Date.now()}-${randomUUID()}.json`), '{"v":1');
    writeFileSync(join(spool(root), `${Date.now()}-${randomUUID()}.json`), 'x'.repeat(5_000));
    assert.ok(keepEvent(directory, randomUUID(), Date.now(), { ...good, prompt: 'SYNTHETIC-EXTRA' }));
    assert.ok(keepEvent(directory, randomUUID(), Date.now() - 8 * 86_400_000, good), 'too old');
    assert.ok(keepEvent(directory, randomUUID(), Date.now() + 86_400_000, good), 'a clock that was ahead');
    assert.ok(!keepEvent(directory, randomUUID(), Date.now(), { ...good, repository: 'x'.repeat(3_000) }));
    const reporter = await start(root);
    await until('the folder is empty', () => kept(root).length === 0);
    const events = queued(root);
    assert.equal(events.length, 1);
    assert.ok(Date.parse(events[0]!.observed_at) <= Date.now(), 'never in the future');
    assert.equal(reporter.counters().rejected.invalid_metadata, 3, 'broken, with an extra field, too old; the other two are not read at all');
    await reporter.close();
    for (let i = 0; i < 5_000; i++) writeFileSync(join(spool(root), `${i}.tmp`), '');
    assert.ok(!keepEvent(directory, randomUUID(), Date.now(), good), 'a full folder: the event is recorded as lost instead');
  });

  it('survives a crash: hooks stay quick, a second start is refused while one runs, and nothing is missing afterwards', async () => {
    const root = fresh();
    const launch = () => {
      const child = spawn(process.execPath, [REPORTER_MAIN, '--root', root], { stdio: 'ignore', windowsHide: true, env: { ...process.env, A2A_DEV_TOKEN: '' } });
      children.push(child);
      return child;
    };
    const ready = async () => (await requestStatus({ root })).ok;
    const first = launch();
    await until('the reporter is ready', ready);
    const second = launch();
    assert.equal(await new Promise((resolve) => second.once('exit', resolve)), 1, 'only one reporter runs');
    const session = randomUUID();
    assert.equal((await hook(root, 'SessionStart', session)).code, 0);
    first.kill('SIGKILL');
    await new Promise((resolve) => first.once('exit', resolve));
    assert.ok(existsSync(join(root, 'reporter', 'ipc-secret')), 'a crash cleans nothing up');
    const during = await Promise.all(Array.from({ length: 8 }, (_, i) => hook(root, i % 2 ? 'PreToolUse' : 'PostToolUse', session, { tool_name: 'Read' })));
    for (const { code, out, ms } of during) assert.ok(code === 0 && out === '' && ms < 4_000, `${ms} ms`);
    launch();
    await until('the reporter is ready again', ready);
    await until('all kept events are taken in', () => kept(root).length === 0);
    assert.equal(queued(root).length, 9);
    assert.equal(lostEvents(root, Date.now()).count, 0);
  });

  it('records the times nobody was watching, with the reason', () => {
    const directory = folder();
    const write = (name: string, content: string) => writeAtomically(directory, name, content);
    let now = Date.parse('2026-01-01T10:00:00Z');
    const clock = () => now;
    const pass = (minutes: number) => (now += minutes * 60_000);
    const first = startHealth(directory, write, clock);
    pass(1);
    first.beat();
    pass(90);
    first.beat(); // the computer slept
    pass(1);
    first.stop();
    pass(30);
    const second = startHealth(directory, write, clock);
    pass(1);
    second.beat();
    pass(20); // it ends without a word
    const third = startHealth(directory, write, clock);
    assert.deepEqual(readGaps(directory).map((g) => [g.reason, (Date.parse(g.to) - Date.parse(g.from)) / 60_000]), [['asleep', 90], ['stopped', 30], ['not_running', 20]]);
    third.stop();
    startHealth(directory, write, clock).stop();
    assert.equal(readGaps(directory).length, 3, 'a quick restart is no gap');
    writeFileSync(join(directory, 'gaps.json'), 'broken');
    assert.deepEqual(readGaps(directory), []);
    for (let i = 0; i < 60; i++) {
      pass(10);
      startHealth(directory, write, clock).stop();
    }
    assert.equal(readGaps(directory).length, 50);
  });

  it('notes since when the history could not be opened, also when the reporter ends or the computer sleeps meanwhile (D-092)', () => {
    const directory = folder();
    const write = (name: string, content: string) => writeAtomically(directory, name, content);
    let now = Date.parse('2026-01-01T10:00:00Z');
    const clock = () => now;
    const pass = (minutes: number) => (now += minutes * 60_000);
    const gaps = () => readGaps(directory).map((g) => [g.reason, (Date.parse(g.to) - Date.parse(g.from)) / 60_000]);
    const one = startHealth(directory, write, clock);
    one.history(undefined);
    assert.equal(historyClosed(directory), undefined);
    one.history('key_missing');
    pass(1);
    one.beat();
    pass(30);
    one.history('store_unavailable'); // tried again after a sleep, still closed
    assert.deepEqual(historyClosed(directory), { since: '2026-01-01T10:00:00.000Z', problem: 'store_unavailable' });
    pass(1);
    one.history(undefined);
    assert.deepEqual([gaps(), historyClosed(directory)], [[['asleep', 30], ['history_closed', 32]], undefined]);
    one.history('key_missing');
    for (let i = 0; i < 5; i++) {
      pass(1);
      one.beat();
    }
    pass(20); // it ends without a word
    const two = startHealth(directory, write, clock);
    assert.deepEqual([gaps().slice(2), historyClosed(directory)], [[['history_closed', 5], ['not_running', 20]], undefined]);
    two.history('folder_insecure');
    pass(2);
    two.stop();
    assert.deepEqual([gaps().at(-1), historyClosed(directory)], [['history_closed', 2], undefined]);
    const three = startHealth(directory, write, clock);
    three.history('key_missing');
    three.history(undefined);
    three.stop();
    assert.equal(gaps().length, 5, 'a moment is no gap');
    writeFileSync(join(directory, 'alive.json'), '{"at":"2026-01-01T10:00:00.000Z","history_closed":{"since":7}}');
    assert.equal(historyClosed(directory), undefined);
  });
});

describe('connections that say nothing (PR-13)', () => {
  it('does not keep a hook out: 300 silent connections, renewed as they are closed', async () => {
    const root = fresh();
    const reporter = await start(root);
    const idle = new Set<net.Socket>();
    let stopped = false;
    const open = () => {
      if (stopped) return;
      const socket = net.connect(pipePathFor(root));
      idle.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => {
        idle.delete(socket);
        setTimeout(open, 20);
      });
    };
    for (let i = 0; i < 300; i++) open();
    await sleep(500);
    try {
      for (let i = 0; i < 10; i++) {
        const ran = await hook(root, 'Stop', randomUUID());
        assert.deepEqual([ran.code, ran.out], [0, '']);
        assert.ok(ran.ms < 5_000, `${ran.ms} ms`); // two seconds of its own, and starting a process on a busy computer
      }
    } finally {
      stopped = true;
      for (const socket of idle) socket.destroy();
    }
    await until('the hooks’ events are all there', () => reporter.counters().accepted === 10);
    assert.equal(lostEvents(root, Date.now()).count, 0);
  });
});

describe('the key of personal history (PR-14, PR-24)', () => {
  it('never makes a new key beside a history whose key is gone, says so, and opens it again with the old key', async () => {
    const root = fresh();
    await (await start(root)).close();
    const directory = join(root, 'personal');
    const { protectionFor } = await import('../src/key-store.js');
    const { openReporterDirectory } = await import('../src/reporter.js');
    assert.ok(openReporterDirectory(root, directory, protectionFor('win32')!));
    writeAtomically(directory, 'settings.json', serializeSettings({ ...DEFAULT_SETTINGS, enabled: true }));
    const status = async () => {
      const answer = await requestPersonal('status', { root, timeoutMs: 15_000 });
      return answer.ok ? answer.status : {};
    };
    const one = await start(root);
    await until('the history is open', async () => (await status())['open'] === true);
    await one.close();
    const key = readFileSync(join(directory, 'key.dpapi'));
    const history = readFileSync(join(directory, 'history.db'));
    rmSync(join(directory, 'key.dpapi'));

    const shown: string[] = [];
    const two = await start(root, { showNotification: async (xml) => shown.push(xml) > 0 });
    await until('the problem is reported', async () => (await status())['problem'] !== undefined);
    // The person is told once, although notifications are off, and both kinds of status say it too (D-092).
    await until('a notification is shown', () => shown.length > 0);
    await requestPersonal('reload', { root, timeoutMs: 15_000 });
    await until('it was tried again', async () => (await status())['problem'] === 'key_missing');
    const tell = async (...args: string[]) => {
      const lines: string[] = [];
      await run([...args, '--root', root], { env: { USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root }, say: (line) => lines.push(line), version: () => undefined, ask: async () => false });
      return lines.join('\n');
    };
    assert.equal((JSON.parse(await tell('status', '--json')) as { history_closed: { problem: string } }).history_closed.problem, 'key_missing');
    assert.equal((JSON.parse(await tell('status', '--json')) as { usage: boolean }).usage, false);
    assert.match(await tell('status'), /Personal history: on, but not recording since .*key file/);
    assert.deepEqual([shown.length, /not being recorded/.test(shown[0] as string)], [1, true]);
    assert.equal((await status())['problem'], 'key_missing');
    const said: string[] = [];
    await run(['personal', 'status', '--root', root], { env: {}, say: (line) => said.push(line), version: () => undefined, ask: async () => false });
    assert.match(said.join('\n'), /key file .* is gone.*Restore the key file/);
    await two.close();
    assert.ok(!existsSync(join(directory, 'key.dpapi')), 'no replacement key');
    assert.deepEqual(readFileSync(join(directory, 'history.db')), history, 'the history is untouched');

    writeAtomically(directory, 'key.dpapi', key.toString());
    await start(root);
    await until('the history opens again', async () => (await status())['open'] === true);
  });

  it('records from the first moment, and while the history is opened again, as when token usage is turned on (D-093)', async () => {
    let slow = 4_000;
    const root = fresh();
    await (await start(root)).close();
    const directory = join(root, 'personal');
    const { protectionFor } = await import('../src/key-store.js');
    const { openReporterDirectory } = await import('../src/reporter.js');
    assert.ok(openReporterDirectory(root, directory, protectionFor('win32')!));
    writeAtomically(directory, 'settings.json', serializeSettings({ ...DEFAULT_SETTINGS, enabled: true }));
    // Windows can take its time with the key. What agents send from the first moment on is there afterwards.
    const reporter = await start(root, { personalKeyProtector: { ...fakeProtector, unprotect: async (text) => (await sleep(slow), fakeProtector.unprotect(text)) } });
    const status = async () => {
      const answer = await requestPersonal('status', { root, timeoutMs: 15_000 });
      return answer.ok ? answer.status : {};
    };
    const early = randomUUID();
    const [question, reply] = ['an early question with many details, '.repeat(300).trim(), 'an early answer in many words, '.repeat(300).trim()]; // longer than any event may be
    await hook(root, 'UserPromptSubmit', early, { prompt: question });
    await hook(root, 'Stop', early, { last_assistant_message: reply });
    assert.equal((await status())['open'], false, 'this test sends before the history is open');
    await until('the history is open', async () => (await status())['open'] === true);
    assert.equal((await status())['conversations'], 1);
    const page = (JSON.parse(readFileSync(join(directory, 'viewer.json'), 'utf8')) as { link: string }).link;
    const [kept] = ((await (await ask(page, '/api/conversations')).json()) as { conversations: { session_ref: string }[] }).conversations;
    const { turns } = (await (await ask(page, `/api/conversations/${kept?.session_ref}`)).json()) as { turns: { prompt: string; response: string }[] };
    assert.deepEqual(turns.map((t) => [t.prompt?.length, t.response?.length]), [[question.length, reply.length]], 'long texts, too');
    slow = 400;
    // Meanwhile the dashboard's page stays where it is, with the same key: a window that is just loading it is not left with half of it (D-094).
    const link = (JSON.parse(readFileSync(join(directory, 'viewer.json'), 'utf8')) as { link: string }).link;
    const seen = new Set<number>();
    let more = true;
    const reopening = (async () => {
      while (more) {
        await requestPersonal('reload', { root, timeoutMs: 15_000 });
        await sleep(150);
      }
    })();
    const sessions = Array.from({ length: 8 }, () => randomUUID());
    for (const session of sessions) {
      await hook(root, 'UserPromptSubmit', session, { prompt: 'an invented question' });
      for (const path of ['/', '/viewer/app.js', '/api/status']) seen.add((await ask(link, path)).status);
    }
    more = false;
    await reopening;
    await until('every conversation is there', async () => (await status())['conversations'] === sessions.length + 1, 5_000);
    seen.delete(503); // the moment in which the history itself is swapped; the page asks again
    assert.deepEqual([...seen], [200]);
    assert.equal((JSON.parse(readFileSync(join(directory, 'viewer.json'), 'utf8')) as { link: string }).link, link);
    assert.equal(((await (await ask(link, '/api/conversations')).json()) as { conversations: unknown[] }).conversations.length, sessions.length + 1);
    // Turned off, nothing answers any more, and turned on again it has a new key.
    writeAtomically(directory, 'settings.json', serializeSettings({ ...DEFAULT_SETTINGS, enabled: false }));
    await requestPersonal('reload', { root, timeoutMs: 15_000 });
    await until('the page is gone', () => ask(link, '/').then(() => false, () => true));
    assert.ok(!existsSync(join(directory, 'viewer.json')));
    await reporter.close();
    const store = new DatabaseSync(join(directory, 'history.db'), { readOnly: true });
    assert.equal(store.prepare('SELECT count(*) AS n FROM turns WHERE prompt IS NOT NULL AND response IS NOT NULL').get()?.['n'], 1, 'the early question and its answer');
    store.close();
  });

  it('never puts the key in the helper’s environment or command line, and still opens keys made before', async () => {
    const source = readFileSync(new URL('../src/personal-key.js', import.meta.url), 'utf8');
    assert.ok(!/\$env:|A2A_DPAPI_INPUT/.test(source));
    // A key as 0.2.4 made it: ProtectedData, CurrentUser, no entropy.
    const raw = randomBytes(32);
    const old = spawnSync(join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String('${raw.toString('base64')}'), $null, 'CurrentUser'))`], { encoding: 'utf8', windowsHide: true });
    const directory = folder();
    writeFileSync(join(directory, 'key.dpapi'), `a2a-personal-key v1\n${old.stdout.trim()}\n`);
    assert.deepEqual(await loadOrCreatePersonalKey(directory, dpapiProtector, () => false), raw);
    // Bytes that text handling would change (line ends, zero, 0xFF) come through whole.
    const awkward = Buffer.from([13, 10, 0, 255, 26, 13, 10, ...randomBytes(25)]);
    assert.deepEqual(await dpapiProtector.unprotect((await dpapiProtector.protect(awkward))!), awkward);
    assert.equal(await dpapiProtector.unprotect(randomBytes(200).toString('base64')), undefined);
  });
});

async function historyWith(conversations: number): Promise<PersonalStore> {
  const store = await openPersonalStore(join(folder(), 'h.db'), randomBytes(32), { retentionDays: 30, maxBytes: 200 * 1024 * 1024 });
  assert.ok(store !== undefined);
  for (let i = 0; i < conversations; i++) {
    const sessionRef = i.toString(16).padStart(64, '0');
    store.addPrompt({ provider: 'claude-code', sessionRef, at: new Date(Date.now() - i * 1000).toISOString(), text: `Synthetic prompt ${i}`, truncated: false });
  }
  return store;
}
const ask = (link: string, path: string, init: RequestInit & { headers?: Record<string, string> } = {}) => {
  const [origin, token] = link.split('/#') as [string, string];
  return fetch(origin + path, { ...init, headers: { Authorization: `Bearer ${token}`, Origin: origin, ...init.headers } });
};

describe('the local viewer (PR-12, PR-18, PR-19)', () => {
  it('exports every conversation with its usage, and says how many there are', async () => {
    const store = await historyWith(1_100);
    const ref = '0'.repeat(64);
    store.addUsage({ provider: 'claude-code', sessionRef: ref, at: new Date().toISOString(), requestKey: 'r1', model: 'synthetic-model', promptId: null, input: 5, inputCalculated: false, cacheRead: null, cacheWrite: null, output: 7, reasoning: null, costUsd: null });
    const viewer = await startViewer(() => store, 'a'.repeat(64), () => ({}), () => false, 0);
    assert.ok(viewer);
    try {
      const all = (await (await ask(viewer.link, '/api/export')).json()) as { count: number; conversations: { session_ref: string; turns: unknown[]; usage: { output: number }[] }[]; not_included: string[] };
      assert.equal(all.count, 1_100);
      assert.equal(new Set(all.conversations.map((c) => c.session_ref)).size, 1_100);
      assert.ok(all.conversations.every((c) => c.turns.length === 1));
      assert.equal(all.conversations.find((c) => c.session_ref === ref)?.usage[0]?.output, 7);
      assert.equal(all.not_included.length, 2);
      const one = (await (await ask(viewer.link, `/api/export?session=${ref}`)).json()) as { count: number };
      assert.equal(one.count, 1);
      assert.equal((await ask(viewer.link, '/api/export?session=x')).status, 400, 'never everything by mistake');
    } finally {
      await viewer.close();
      store.close();
    }
  });

  it('ends a viewer link after 12 hours without use, after 7 days, and when it is locked', async () => {
    const store = await historyWith(1);
    let now = Date.now();
    const saved: string[] = [];
    const viewer = await startViewer(() => store, 'b'.repeat(64), () => ({}), () => false, 0, undefined, {}, { now: () => now, onRenew: (link) => void saved.push(link) });
    assert.ok(viewer);
    const status = async (link: string) => (await ask(link, '/api/status')).status;
    try {
      const first = viewer.link;
      now += 11 * 3_600_000;
      assert.equal(await status(first), 200);
      now += 11 * 3_600_000;
      assert.equal(await status(first), 200, 'use keeps it open');
      now += 13 * 3_600_000;
      assert.equal(await status(first), 401);
      const second = viewer.link;
      assert.notEqual(second, first);
      assert.equal(await status(second), 200);
      for (let i = 0; i < 16; i++) {
        now += 10 * 3_600_000;
        assert.equal(await status(second), 200);
      }
      now += 10 * 3_600_000;
      assert.equal(await status(second), 401, 'at most 7 days');
      const third = viewer.link;
      assert.equal((await ask(third, '/api/lock', { method: 'POST', headers: { Origin: 'http://evil.example' } })).status, 403);
      assert.equal((await ask(third, '/api/lock', { method: 'POST' })).status, 200);
      assert.equal(await status(third), 401);
      assert.deepEqual(saved, [second, third, viewer.link], 'each new link is stored for "personal open"');
      assert.equal(await status(viewer.link), 200);
    } finally {
      await viewer.close();
      store.close();
    }
  });

  it('says and does what deleting covers: conversations alone, or everything', async () => {
    const store = await historyWith(3);
    const viewer = await startViewer(() => store, 'c'.repeat(64), () => ({}), () => false, 0);
    assert.ok(viewer);
    const library = () => store.library.list().total;
    try {
      assert.equal(typeof store.library.save({ kind: 'prompt', title: 'Synthetic', body: 'Synthetic item', tags: [], project: null }), 'object');
      store.vault.set('budgets', '[]');
      assert.equal((await ask(viewer.link, '/api/conversations', { method: 'DELETE', headers: { 'X-Confirm': 'delete-all' } })).status, 200);
      assert.deepEqual([store.stats().conversations, library(), store.vault.get('budgets')], [0, 1, '[]']);
      assert.equal((await ask(viewer.link, '/api/conversations', { method: 'DELETE', headers: { 'X-Confirm': 'delete-everything' } })).status, 200);
      assert.deepEqual([store.stats().conversations, library(), store.vault.get('budgets')], [0, 0, undefined]);
    } finally {
      await viewer.close();
      store.close();
    }
  });
});

describe('notification destinations (PR-23)', () => {
  it('refuses every special-purpose range and the names of private networks', () => {
    for (const address of ['192.88.99.1', '2001:2::1', '2001:10::1', '2001:20::1', '2001:1ff::1', '3fff::1', '2002:7f00:1::', '64:ff9b::7f00:1', '::ffff:127.0.0.1', 'fe80::1', 'fc00::1', '100.64.0.1', '169.254.169.254', '255.255.255.255']) assert.equal(isPublicAddress(address), false, address);
    for (const address of ['1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4001:80f::200e']) assert.equal(isPublicAddress(address), true, address);
    for (const host of ['localhost', 'localhost.', 'localhost..', 'x.localhost.', 'printer.lan', 'nas.home', 'wiki.corp', 'a.internal.', '127.1', '0x7f.1', '[::1]']) assert.equal(typeof checkAddress('other', `https://${host}/x`), 'string', host);
  });
});

describe('the backup made before an update (PR-01)', () => {
  it('is encrypted, limited to this account, complete, restorable elsewhere, and refuses changes', async () => {
    const { create, verify, restore } = (await import(pathToFileURL(fileURLToPath(new URL('../../../deploy/backup-local.mjs', import.meta.url))).href)) as {
      create(o: object): Promise<{ folder: string; files: number }>;
      verify(folder: string): Promise<{ files: number }>;
      restore(folder: string, target: string): Promise<{ files: number }>;
    };
    const root = fresh();
    mkdirSync(join(root, 'personal'), { recursive: true });
    mkdirSync(join(root, 'reporter'));
    const key = randomBytes(32);
    const limits = { retentionDays: 30, maxBytes: 50 * 1024 * 1024 };
    const store = await openPersonalStore(join(root, 'personal', 'history.db'), key, limits);
    assert.ok(store);
    store.addPrompt({ provider: 'codex', sessionRef: 'd'.repeat(64), at: new Date().toISOString(), text: 'SYNTHETIC-BACKUP-TEXT', truncated: false });
    writeFileSync(join(root, 'reporter', 'credential'), 'SYNTHETIC-CREDENTIAL');
    writeFileSync(join(root, 'reporter', 'ipc-secret'), 'SYNTHETIC-RUN-SECRET');
    writeFileSync(join(root, 'notifications.json'), '{"synthetic":true}');
    const made = await create({ root, out: fresh() }); // while the history is open
    store.close();
    assert.equal(made.files, 3, 'the run’s own secret is left out');
    for (const name of readdirSync(made.folder)) {
      const bytes = readFileSync(join(made.folder, name));
      for (const plain of ['SYNTHETIC', 'SQLite format', 'credential', 'history.db']) assert.ok(!bytes.includes(plain), `${plain} in ${name}`);
    }
    const acl = spawnSync(join(SYSTEM32, 'icacls.exe'), [made.folder], { encoding: 'utf8', windowsHide: true }).stdout;
    assert.equal(acl.match(/:\(/g)?.length, 1, acl);

    const target = fresh();
    assert.equal((await restore(made.folder, target)).files, 3);
    assert.equal(readFileSync(join(target, 'reporter', 'credential'), 'utf8'), 'SYNTHETIC-CREDENTIAL');
    const again = await openPersonalStore(join(target, 'personal', 'history.db'), key, limits);
    assert.equal(again?.conversation('d'.repeat(64))?.turns[0]?.prompt, 'SYNTHETIC-BACKUP-TEXT');
    again?.close();
    await assert.rejects(restore(made.folder, target), /new folder/);

    const file = join(made.folder, '00000.sealed');
    const bytes = readFileSync(file);
    bytes[statSync(file).size - 1]! ^= 1;
    writeFileSync(file, bytes);
    await assert.rejects(verify(made.folder));
    await assert.rejects(restore(made.folder, fresh()));
  });
});
