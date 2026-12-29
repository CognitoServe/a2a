/**
 * Level 2 personal history (D-053): the encrypted store, the hook-to-reporter path, isolation from Level 1, the local
 * viewer's guards, the `personal` commands, retention, deletion and the Windows DPAPI key.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { run } from '../src/a2a.js';
import { openEventQueue } from '../src/event-queue.js';
import { dpapiProtector, loadOrCreatePersonalKey, type KeyProtector } from '../src/personal-key.js';
import { DEFAULT_SETTINGS, MAX_TEXT_BYTES, readPersonalSettings, serializeSettings, truncateUtf8 } from '../src/personal-settings.js';
import { openPersonalStore, type PersonalStore } from '../src/personal-store.js';
import { requestPersonal, sendContent } from '../src/reporter-client.js';
import { startReporter, writeAtomically, type Reporter } from '../src/reporter.js';
import { assertExcludes } from './helpers.js';

const WINDOWS = process.platform === 'win32';
const HOOK = fileURLToPath(new URL('../src/hook.js', import.meta.url));
const ICACLS = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'icacls.exe');
const BASE = mkdtempSync(join(tmpdir(), 'a2a-personal-test-'));
const reporters: Reporter[] = [];
const stores: PersonalStore[] = [];
after(async () => {
  for (const store of stores) {
    try {
      store.close();
    } catch {
      // closed by the test
    }
  }
  await Promise.all(reporters.map((reporter) => reporter.close()));
  if (WINDOWS) spawnSync(ICACLS, [BASE, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let counter = 0;
const fresh = () => join(BASE, `case-${(counter += 1)}`);
const REF_A = 'a'.repeat(64);
const REF_B = 'b'.repeat(64);
const LIMITS = { retentionDays: 30, maxBytes: 50 * 1024 * 1024 };
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

/** A stand-in for DPAPI: reversible, so tests run fast; the real one is tested below. */
const fakeProtector: KeyProtector = {
  protect: async (raw) => Buffer.from(raw).reverse().toString('base64'),
  unprotect: async (text) => {
    const raw = Buffer.from(text, 'base64').reverse();
    return raw.length === 32 ? raw : undefined;
  },
};

async function store(file = join(fresh(), 'h.db'), key = randomBytes(32), limits = LIMITS): Promise<{ store: PersonalStore; file: string; key: Buffer }> {
  rmSync(join(file, '..'), { recursive: true, force: true });
  spawnSync(process.execPath, ['-e', `require('fs').mkdirSync(${JSON.stringify(join(file, '..'))}, { recursive: true })`]);
  const opened = await openPersonalStore(file, key, limits);
  assert.ok(opened !== undefined);
  stores.push(opened);
  return { store: opened, file, key };
}

/** The store's own format (AES-256-GCM: nonce, tag, text), written out so the tests do not trust the code they check. */
function openTest(key: Buffer, sealed: Buffer, aad: string): string | undefined {
  try {
    const d = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([d.update(sealed.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}
function sealTest(key: Buffer, text: string, aad: string): Buffer {
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([nonce, c.getAuthTag(), body]);
}
/** The first turn's text as it opens with `key`, straight from the file. */
function opensWith(file: string, key: Buffer, column: 'prompt' | 'response'): string | undefined {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db.prepare('SELECT * FROM turns ORDER BY id LIMIT 1').get() as Record<string, unknown>;
    return openTest(key, Buffer.from(row[column] as Uint8Array), `${row['session_ref'] as string}|${row['id'] as number}|${column}`);
  } finally {
    db.close();
  }
}

describe('personal store', () => {
  it('keeps prompts and final messages exactly, encrypted: neither text nor its words are in the file', async () => {
    const { store: s, file } = await store();
    const prompt = 'Deploy with token sk-test-PLAINTEXT-7781\nand ünïcödé ✓';
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: ago(10), text: prompt, truncated: false });
    s.addResponse({ provider: 'claude-code', sessionRef: REF_A, at: ago(5), text: 'Deployed the billing service.', truncated: false });
    const found = s.conversation(REF_A);
    assert.equal(found?.turns[0]?.prompt, prompt);
    assert.equal(found?.turns[0]?.response, 'Deployed the billing service.');
    assert.equal(found?.conversation.title, 'Deploy with token sk-test-PLAINTEXT-7781');
    s.close();
    const bytes = readFileSync(file);
    for (const word of ['PLAINTEXT', 'Deploy', 'billing', 'service', 'ünïcödé']) assert.ok(!bytes.includes(Buffer.from(word)), word);
  });

  it('encrypts with the given key even though the caller clears its buffer afterwards (D-074)', async () => {
    const key = randomBytes(32);
    const real = Buffer.from(key);
    const { store: s, file } = await store(undefined, key);
    key.fill(0);
    s.addPrompt({ provider: 'codex', sessionRef: REF_A, at: ago(5), text: 'synthetic question', truncated: false });
    s.addResponse({ provider: 'codex', sessionRef: REF_A, at: ago(4), text: 'synthetic answer', truncated: false });
    s.close();
    assert.equal(opensWith(file, Buffer.alloc(32), 'prompt'), undefined, 'not the zero key');
    assert.equal(opensWith(file, real, 'prompt'), 'synthetic question');
    assert.equal(opensWith(file, real, 'response'), 'synthetic answer');
  });

  it('encrypts a history from before the repair again with the real key, and leaves no old copy in the file (D-074)', async () => {
    const key = randomBytes(32);
    const { store: s, file } = await store(undefined, key);
    for (let i = 0; i < 30; i += 1) {
      s.addPrompt({ provider: 'codex', sessionRef: REF_A, at: ago(100 - i), text: `question ${i}`, truncated: false });
      s.addResponse({ provider: 'codex', sessionRef: REF_A, at: ago(99.5 - i), text: `answer ${i}`, truncated: false });
    }
    s.rename(REF_A, 'My name');
    s.close();
    // Make it what version 0.2.1 left behind: schema 5, texts under 32 zero bytes.
    const zero = Buffer.alloc(32);
    const db = new DatabaseSync(file);
    const old: Buffer[] = [];
    const reseal = (value: unknown, aad: string) => {
      const sealed = sealTest(zero, openTest(key, Buffer.from(value as Uint8Array), aad) as string, aad);
      old.push(sealed);
      return sealed;
    };
    for (const row of db.prepare('SELECT * FROM turns').all()) {
      db.prepare('UPDATE turns SET prompt = ?, response = ? WHERE id = ?').run(reseal(row['prompt'], `${REF_A}|${String(row['id'])}|prompt`), reseal(row['response'], `${REF_A}|${String(row['id'])}|response`), row['id'] as number);
    }
    const c = db.prepare('SELECT * FROM conversations').get() as Record<string, unknown>;
    db.prepare('UPDATE conversations SET title = ?, custom_title = ?').run(reseal(c['title'], `${REF_A}|title`), reseal(c['custom_title'], `${REF_A}|custom_title`));
    db.exec("DROP TABLE session_branches; DROP TABLE github_links; DROP TABLE github_items; DROP TABLE library; DROP TABLE vault; DROP INDEX timeline_at; ALTER TABLE conversations DROP COLUMN session_id; ALTER TABLE turns DROP COLUMN model; ALTER TABLE usage DROP COLUMN surface; UPDATE meta SET v = CAST('5' AS BLOB) WHERE k = 'schema';");
    db.close();
    assert.equal(opensWith(file, zero, 'prompt'), 'question 0');

    const repaired = await openPersonalStore(file, key, LIMITS);
    assert.ok(repaired !== undefined);
    const turns = repaired.conversation(REF_A)?.turns ?? [];
    assert.deepEqual(turns.map((t) => [t.prompt, t.response]), Array.from({ length: 30 }, (_, i) => [`question ${i}`, `answer ${i}`]));
    assert.equal(repaired.conversations()[0]?.title, 'My name');
    assert.equal(repaired.search('question').length, 30, 'search still works');
    repaired.close();
    assert.equal(opensWith(file, zero, 'prompt'), undefined);
    const bytes = readFileSync(file);
    assert.equal(old.some((sealed) => bytes.includes(sealed)), false, 'no text under the zero key is left');
    const again = await openPersonalStore(file, key, LIMITS);
    assert.equal(again?.conversation(REF_A)?.turns.length, 30);
    again?.close();
  });

  it('refuses a store written with another key and changes nothing', async () => {
    const { store: s, file } = await store();
    s.addPrompt({ provider: 'codex', sessionRef: REF_A, at: ago(1), text: 'x', truncated: false });
    s.close();
    const before = readFileSync(file);
    assert.equal(await openPersonalStore(file, randomBytes(32), LIMITS), undefined);
    assert.ok(readFileSync(file).equals(before));
  });

  it('pairs turns: in order, by provider turn key when a response arrives first, and without keys', async () => {
    const { store: s } = await store();
    // Codex, response before prompt, same turn key.
    assert.equal(s.addResponse({ provider: 'codex', sessionRef: REF_A, turnKey: 't-1', at: ago(2), text: 'answer one', truncated: false }), 'stored');
    assert.equal(s.addPrompt({ provider: 'codex', sessionRef: REF_A, turnKey: 't-1', at: ago(3), text: 'question one', truncated: false }), 'stored');
    assert.equal(s.addPrompt({ provider: 'codex', sessionRef: REF_A, turnKey: 't-1', at: ago(3), text: 'question one', truncated: false }), 'duplicate');
    assert.equal(s.addResponse({ provider: 'codex', sessionRef: REF_A, turnKey: 't-2', at: ago(1), text: null, truncated: false }), 'stored');
    const a = s.conversation(REF_A)?.turns ?? [];
    assert.deepEqual(a.map((t) => [t.prompt, t.response, t.response_status]), [['question one', 'answer one', 'final'], [null, null, 'none']]);
    // Without keys: a response before its prompt waits in a turn that the prompt then fills.
    s.addResponse({ provider: 'claude-code', sessionRef: REF_B, at: ago(5), text: 'early answer', truncated: false });
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_B, at: ago(6), text: 'late prompt', truncated: false });
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_B, at: ago(4), text: 'second', truncated: false });
    assert.equal(s.addResponse({ provider: 'claude-code', sessionRef: REF_B, at: ago(3), text: 'second answer', truncated: false }), 'stored');
    assert.equal(s.addResponse({ provider: 'claude-code', sessionRef: REF_B, at: ago(3), text: 'second answer', truncated: false }), 'duplicate');
    const b = s.conversation(REF_B)?.turns ?? [];
    assert.deepEqual(b.map((t) => [t.prompt, t.response]), [['late prompt', 'early answer'], ['second', 'second answer']]);
  });

  it('counts activity categories on the open turn only', async () => {
    const { store: s } = await store();
    const tool = (activity: string, at: string) => s.addEvent({ provider: 'claude-code', sessionRef: REF_A, at, type: 'tool_use_start', activity });
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: ago(3), text: 'go', truncated: false });
    tool('edit', ago(2.9));
    tool('edit', ago(2.8));
    tool('command', ago(2.7));
    s.addResponse({ provider: 'claude-code', sessionRef: REF_A, at: ago(2), text: 'done', truncated: false });
    tool('read', ago(1)); // after the turn ended: not counted
    assert.deepEqual(s.conversation(REF_A)?.turns[0]?.activity, { edit: 2, command: 1 });
  });

  it('keeps a timeline of Level 1 events with outcomes, marks failed turns, keeps the project label, and pages (D-057)', async () => {
    const { store: s } = await store();
    const ev = (type: string, at: string, activity?: string) => s.addEvent({ provider: 'codex', sessionRef: REF_B, at, type, ...(activity === undefined ? {} : { activity }), project: 'shop-api' });
    ev('session_start', ago(100));
    for (let i = 0; i < 5; i++) {
      const t = 90 - i * 10;
      s.addPrompt({ provider: 'codex', sessionRef: REF_B, turnKey: `t${i}`, at: ago(t), text: `prompt ${i}`, truncated: false });
      ev('tool_use_start', ago(t - 1), 'command');
      ev(i === 1 ? 'tool_use_failure' : 'tool_use_end', ago(t - 2), 'command');
      if (i === 3) ev('agent_turn_failure', ago(t - 3));
      else if (i < 4) s.addResponse({ provider: 'codex', sessionRef: REF_B, turnKey: `t${i}`, at: ago(t - 3), text: `answer ${i}`, truncated: false });
    }
    const all = s.conversation(REF_B);
    assert.equal(all?.conversation.project, 'shop-api');
    assert.deepEqual(all?.turns.map((t) => t.response_status), ['final', 'final', 'final', 'failed', 'missing']);
    assert.equal(all?.turns[3]?.response, null, 'nothing invented for a failed turn');
    assert.equal(all?.timeline.filter((e) => e.type === 'tool_use_failure').length, 1);
    assert.equal(all?.ended, false);
    const page = s.conversation(REF_B, { limit: 2 });
    assert.deepEqual([page?.turns.map((t) => t.seq), page?.has_earlier], [[4, 5], true]);
    assert.ok(page?.timeline.every((e) => e.at >= (page.turns[0]?.prompt_at ?? '')), 'only events of the page');
    const earlier = s.conversation(REF_B, { before: 4, limit: 10 });
    assert.deepEqual([earlier?.turns.map((t) => t.seq), earlier?.has_earlier, earlier?.timeline[0]?.type], [[1, 2, 3], false, 'session_start']);
    assert.ok(earlier?.timeline.every((e) => e.at < (page?.turns[0]?.prompt_at ?? '')), 'events stop where the next page starts');
    ev('session_end', ago(1));
    assert.equal(s.conversation(REF_B)?.ended, true);
    s.deleteConversation(REF_B);
    assert.equal(s.conversation(REF_B), undefined);
  });

  it('titles skip wrapper blocks agents add to prompts; the prompt itself stays exact (EXP-4.37)', async () => {
    const { store: s } = await store();
    const injected = '<task-notification>\n<id>1</id>\n</task-notification>';
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: ago(5), text: injected, truncated: false });
    assert.equal(s.conversations()[0]?.title, null, 'no title from a wrapper alone');
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: ago(4), text: '<system-reminder>\nctx\n</system-reminder>\nFix the <b>login</b> page', truncated: false });
    assert.equal(s.conversations()[0]?.title, 'Fix the <b>login</b> page');
    assert.equal(s.conversation(REF_A)?.turns[0]?.prompt, injected);
    // Review F-1: many unclosed tags no longer stall the reporter.
    const started = Date.now();
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_B, at: ago(3), text: '\n<li>item'.repeat(29_000), truncated: false });
    assert.ok(Date.now() - started < 500, `took ${Date.now() - started} ms`);
  });

  it('upgrades a version 1 store in place, keeping its conversations', async () => {
    const { store: s, file, key } = await store();
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: ago(3), text: 'kept across the upgrade', truncated: false });
    s.close();
    const db = new DatabaseSync(file);
    db.exec("DROP TABLE session_branches; DROP TABLE github_links; DROP TABLE github_items; DROP TABLE library; DROP TABLE vault; DROP INDEX timeline_at; ALTER TABLE conversations DROP COLUMN session_id; DROP TABLE timeline; ALTER TABLE turns DROP COLUMN model; ALTER TABLE conversations DROP COLUMN project; ALTER TABLE conversations DROP COLUMN custom_title; ALTER TABLE conversations DROP COLUMN custom_project; DROP TABLE usage; ALTER TABLE conversations DROP COLUMN bookmarked; UPDATE meta SET v = CAST('1' AS BLOB) WHERE k = 'schema';");
    db.close();
    const reopened = await openPersonalStore(file, key, LIMITS);
    assert.ok(reopened !== undefined);
    stores.push(reopened);
    assert.equal(reopened.conversation(REF_A)?.turns[0]?.prompt, 'kept across the upgrade');
    reopened.addEvent({ provider: 'claude-code', sessionRef: REF_A, at: ago(1), type: 'tool_use_start', activity: 'read' });
    assert.equal(reopened.conversation(REF_A)?.timeline.length, 1);
  });

  it('searches whole words, case- and accent-form-insensitively, and returns snippets', async () => {
    const { store: s } = await store();
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: ago(3), text: 'Fix the Billing rounding', truncated: false });
    s.addResponse({ provider: 'claude-code', sessionRef: REF_A, at: ago(2), text: 'Rounded half up.', truncated: false });
    assert.deepEqual(s.search('billing').map((h) => [h.kind, h.snippet]), [['prompt', 'Fix the Billing rounding']]);
    assert.equal(s.search('rounded half').length, 1);
    assert.equal(s.search('bill').length, 0); // whole words only
    assert.equal(s.search('"; DROP TABLE turns; --').length, 0);
  });

  it('deletes a conversation completely, including its search entries, and everything on request', async () => {
    const { store: s, file } = await store();
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: ago(3), text: 'alpha keepme', truncated: false });
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_B, at: ago(3), text: 'beta removeme', truncated: false });
    assert.equal(s.deleteConversation(REF_B), true);
    assert.equal(s.search('removeme').length, 0);
    assert.equal(s.search('keepme').length, 1);
    assert.equal(s.conversation(REF_B), undefined);
    s.deleteAll();
    assert.deepEqual([s.stats().conversations, s.stats().turns, s.search('keepme').length], [0, 0, 0]);
    s.close();
    // As small as a store that never held anything: the freed pages went back.
    const fresh = await store();
    fresh.store.close();
    assert.ok(statSync(file).size <= statSync(fresh.file).size + 8 * 1024, `${statSync(file).size} against ${statSync(fresh.file).size}`);
  });

  it('applies retention by last activity and the size cap, oldest first, keeping the newest', async () => {
    const { store: s } = await store(undefined, undefined, { retentionDays: 30, maxBytes: 300 * 1024 });
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: new Date(Date.now() - 31 * 86_400_000).toISOString(), text: 'old', truncated: false });
    s.addPrompt({ provider: 'claude-code', sessionRef: REF_B, at: ago(1), text: 'new', truncated: false });
    assert.equal(s.purge(), 1);
    assert.deepEqual(s.conversations().map((c) => c.session_ref), [REF_B]);
    for (let i = 0; i < 6; i += 1) {
      s.addPrompt({ provider: 'codex', sessionRef: `${i}`.repeat(64), at: ago(100 - i), text: randomBytes(60 * 1024).toString('base64'), truncated: false });
    }
    s.purge();
    assert.ok(s.stats().bytes <= 300 * 1024, String(s.stats().bytes));
    assert.ok(s.conversations().length >= 1);
    assert.equal(s.conversations().some((c) => c.session_ref === REF_B), true, 'newest kept');
  });
});

describe('personal settings', () => {
  it('is off by default and accepts only a complete, valid settings file', () => {
    const root = fresh();
    assert.deepEqual(readPersonalSettings(root), DEFAULT_SETTINGS);
    spawnSync(process.execPath, ['-e', `require('fs').mkdirSync(${JSON.stringify(join(root, 'personal'))}, { recursive: true })`]);
    const write = (text: string) => writeAtomically(join(root, 'personal'), 'settings.json', text);
    write(serializeSettings({ enabled: true, paused: false, retentionDays: 7, maxMegabytes: 50 }));
    assert.deepEqual(readPersonalSettings(root), { enabled: true, paused: false, retentionDays: 7, maxMegabytes: 50 });
    write('{"settings_version":1,"enabled":true,"retention_days":7,"max_megabytes":50}');
    assert.deepEqual(readPersonalSettings(root), { enabled: true, paused: false, retentionDays: 7, maxMegabytes: 50 }, 'files written before pausing existed');
    write('{"settings_version":1,"enabled":"yes","retention_days":7,"max_megabytes":50}');
    assert.equal(readPersonalSettings(root), undefined);
    write('{"settings_version":1,"enabled":true,"retention_days":7,"max_megabytes":50,"extra":1}');
    assert.equal(readPersonalSettings(root), undefined);
  });

  it('cuts text on a character boundary', () => {
    const text = `${'a'.repeat(MAX_TEXT_BYTES - 1)}é and more`;
    const cut = truncateUtf8(text);
    assert.equal(cut.truncated, true);
    assert.equal(cut.text, 'a'.repeat(MAX_TEXT_BYTES - 1));
    assert.deepEqual(truncateUtf8('short'), { text: 'short', truncated: false });
  });
});

/** Runs the real hook as the agent would. */
function hook(root: string, input: Record<string, unknown>, codex = false): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, '--root', root, ...(codex ? ['--provider', 'codex'] : [])], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(JSON.stringify(input));
  });
}

const say: string[] = [];
const io = { env: process.env, say: (line: string) => say.push(line), version: () => undefined, ask: async () => false };

async function reporterWithPersonal(enabled: boolean): Promise<{ root: string; reporter: Reporter }> {
  const root = fresh();
  if (enabled) assert.equal(await run(['personal', 'on', '--yes', '--root', root], io), 0);
  const started = await startReporter({ root, personalKeyProtector: fakeProtector, personalViewerPort: 0, personalUsagePort: 0 });
  assert.ok(started.ok);
  reporters.push(started.reporter);
  for (let i = 0; i < 40 && enabled; i += 1) {
    const answer = await requestPersonal('status', { root });
    if (answer.ok && answer.status['open'] === true) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { root, reporter: started.reporter };
}

function queued(root: string) {
  const opened = openEventQueue({ root });
  assert.ok(opened.ok);
  const read = opened.queue.readBatch(1000);
  assert.ok(read.ok);
  return read.events;
}

function get(link: string, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  const url = new URL(link);
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: url.port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('personal history end to end (Windows)', { skip: !WINDOWS }, () => {
  const SECRET_PROMPT = 'Rotate key ghp_PERSONALSECRET123 for the payments service';
  const ANSWER = 'Rotated; the payments service restarted.';

  it('off by default: hooks hand over no text, Level 1 events arrive as before', async () => {
    const { root } = await reporterWithPersonal(false);
    const session = randomUUID();
    assert.deepEqual(await hook(root, { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: SECRET_PROMPT }), { code: 0, out: '' });
    assert.equal(queued(root).length, 1);
    assertExcludes(queued(root), [SECRET_PROMPT, 'PERSONALSECRET']);
    assert.equal(existsSync(join(root, 'personal')), false);
    const refused = await sendContent({ hookEventName: 'UserPromptSubmit', sessionId: session, at: new Date().toISOString(), text: 'x', truncated: false }, { root });
    assert.deepEqual(refused, { ok: false, code: 'unavailable' });
  });

  it('local-only use keeps nothing for a server, yet personal history records; off queues again (D-066)', async () => {
    const { root } = await reporterWithPersonal(true);
    say.length = 0;
    assert.equal(await run(['local-only', 'on', '--root', root], io), 0);
    assert.match(say.join('\n'), /Local-only use: on/);
    await new Promise((resolve) => setTimeout(resolve, 2_100)); // the reporter re-reads the setting every 2 s
    const session = randomUUID();
    for (let n = 0; n < 3; n += 1) assert.deepEqual(await hook(root, { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: `local only ${n}` }), { code: 0, out: '' });
    assert.equal(queued(root).length, 0, 'nothing kept for delivery');
    const link = (JSON.parse(readFileSync(join(root, 'personal', 'viewer.json'), 'utf8')) as { link: string }).link;
    const auth = { Authorization: `Bearer ${link.split('#')[1] as string}` };
    const list = JSON.parse((await get(link, '/api/conversations', auth)).body) as { conversations: { turns: number }[] };
    assert.deepEqual(list.conversations.map((c) => c.turns), [3], 'personal history still records');
    say.length = 0;
    assert.equal(await run(['status', '--root', root], io), 0);
    assert.match(say.join('\n'), /Local-only use: on/);
    assert.equal(await run(['local-only', 'off', '--root', root], io), 0);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    assert.deepEqual(await hook(root, { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: 'queued again' }), { code: 0, out: '' });
    assert.equal(queued(root).length, 1);
    assert.equal(await run(['local-only', 'maybe', '--root', root], io), 2);
  });

  it('usage: the agent\'s telemetry lands on the same conversation as its hooks, and nothing is kept while paused (D-061)', async () => {
    const { root } = await reporterWithPersonal(true);
    const usagePort = async () => {
      const answer = await requestPersonal('status', { root });
      return answer.ok && answer.status['open'] === true ? answer.status['usage_port'] : undefined;
    };
    assert.equal(await usagePort(), null, 'A2A does not listen before usage is enabled');
    // Agents' settings of this test only.
    const env = { ...process.env, CLAUDE_CONFIG_DIR: join(root, 'cc'), CODEX_HOME: join(root, 'cx'), A2A_ANTIGRAVITY_DIR: join(root, 'ag') };
    mkdirSync(env.CLAUDE_CONFIG_DIR);
    mkdirSync(env.CODEX_HOME);
    say.length = 0;
    assert.equal(await run(['usage', 'enable', '--root', root], { ...io, env }), 0);
    assert.equal(existsSync(join(root, 'personal', 'usage-token')), false, 'nothing without --yes');
    assert.equal(await run(['usage', 'enable', '--claude', '--yes', '--root', root], { ...io, env }), 0);
    const token = readFileSync(join(root, 'personal', 'usage-token'), 'utf8').trim();
    assert.ok(!say.join('\n').includes(token), 'the secret is never printed');
    let port: unknown;
    for (let i = 0; i < 100 && typeof port !== 'number'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      port = await usagePort();
    }
    assert.ok(typeof port === 'number' && port > 0);
    const session = randomUUID();
    assert.deepEqual(await hook(root, { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: 'count tokens' }), { code: 0, out: '' });
    const telemetry = (requestId: string, sessionId: string) =>
      JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ attributes: [
        { key: 'event.name', value: { stringValue: 'api_request' } },
        { key: 'session.id', value: { stringValue: sessionId.toUpperCase() } },
        { key: 'event.timestamp', value: { stringValue: new Date().toISOString() } },
        { key: 'request_id', value: { stringValue: requestId } },
        { key: 'model', value: { stringValue: 'claude-sonnet-4-6' } },
        { key: 'input_tokens', value: { stringValue: '12' } },
        { key: 'output_tokens', value: { stringValue: '34' } },
        { key: 'cache_read_tokens', value: { stringValue: '0' } },
        { key: 'cache_creation_tokens', value: { stringValue: '0' } },
        { key: 'user.email', value: { stringValue: 'person@example.com' } },
      ] }] }] }] });
    const send = (body: string) =>
      new Promise<number>((resolve, reject) => {
        const r = request({ host: '127.0.0.1', port, path: `/${token}/v1/logs`, method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        r.on('error', reject);
        r.end(body);
      });
    assert.equal(await send(telemetry('req_a', session)), 200);
    assert.equal(await send(telemetry('req_a', session)), 200, 'a re-sent batch');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const link = (JSON.parse(readFileSync(join(root, 'personal', 'viewer.json'), 'utf8')) as { link: string }).link;
    const auth = { Authorization: `Bearer ${link.split('#')[1] as string}` };
    const list = JSON.parse((await get(link, '/api/conversations', auth)).body) as { conversations: { session_ref: string }[] };
    assert.equal(list.conversations.length, 1, 'usage joined the conversation the hook created');
    const summary = JSON.parse((await get(link, `/api/conversations/${list.conversations[0]?.session_ref}/summary`, auth)).body) as { tokens: { requests: number; input: number; output: number } };
    assert.deepEqual([summary.tokens.requests, summary.tokens.input, summary.tokens.output], [1, 12, 34]);
    const report = JSON.parse((await get(link, '/api/usage', auth)).body) as { providers: { requests: number }[] };
    assert.equal(report.providers[0]?.requests, 1);
    assert.ok(!readFileSync(join(root, 'personal', 'history.db')).includes(Buffer.from('person@example.com')));
    const host = new URL(link).host;
    assert.equal((await get(link, '/api/recording/pause', { ...auth, Origin: `http://${host}` }, 'POST')).status, 200);
    assert.equal(await send(telemetry('req_b', session)), 200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = JSON.parse((await get(link, '/api/usage', auth)).body) as { providers: { requests: number }[] };
    assert.equal(after.providers[0]?.requests, 1, 'nothing kept while paused');
    assert.equal(await run(['usage', 'disable', '--yes', '--root', root], { ...io, env }), 0);
    assert.equal(existsSync(join(root, 'personal', 'usage-token')), false, 'the secret goes with the last agent');
    await assert.rejects(send(telemetry('req_c', session)), 'A2A stops listening');
  });

  it('on: the exact prompt and final message are stored locally; the queue, counters and diagnostics never hold them', async () => {
    const { root } = await reporterWithPersonal(true);
    const session = randomUUID();
    assert.deepEqual(await hook(root, { hook_event_name: 'UserPromptSubmit', session_id: session, prompt_id: 'p-1', prompt: SECRET_PROMPT }), { code: 0, out: '' });
    assert.deepEqual(await hook(root, { hook_event_name: 'PreToolUse', session_id: session, tool_name: 'Edit', tool_input: { file_path: 'x' } }), { code: 0, out: '' });
    assert.deepEqual(await hook(root, { hook_event_name: 'Stop', session_id: session, prompt_id: 'p-1', last_assistant_message: ANSWER }), { code: 0, out: '' });
    const codexSession = randomUUID();
    assert.deepEqual(await hook(root, { hook_event_name: 'UserPromptSubmit', session_id: codexSession, turn_id: 't-9', prompt: 'codex prompt' }, true), { code: 0, out: '' });
    assert.deepEqual(await hook(root, { hook_event_name: 'Stop', session_id: codexSession, turn_id: 't-9', last_assistant_message: null }, true), { code: 0, out: '' });

    const events = queued(root);
    assert.equal(events.length, 5);
    assertExcludes(events, [SECRET_PROMPT, 'PERSONALSECRET', ANSWER, 'codex prompt', 'p-1', 't-9']);
    for (const { name } of readdirSync(join(root, 'reporter'), { withFileTypes: true }).filter((e) => e.isFile())) {
      assertExcludes(readFileSync(join(root, 'reporter', name), 'latin1'), ['PERSONALSECRET', 'payments']);
    }
    const history = readFileSync(join(root, 'personal', 'history.db'));
    assert.ok(!history.includes(Buffer.from('PERSONALSECRET')) && !history.includes(Buffer.from('payments')));

    const link = (JSON.parse(readFileSync(join(root, 'personal', 'viewer.json'), 'utf8')) as { link: string }).link;
    const token = link.split('#')[1] as string;
    const auth = { Authorization: `Bearer ${token}` };
    const list = JSON.parse((await get(link, '/api/conversations', auth)).body) as { conversations: { session_ref: string; provider: string }[] };
    assert.equal(list.conversations.length, 2);
    const claude = list.conversations.find((c) => c.provider === 'claude-code');
    const detail = JSON.parse((await get(link, `/api/conversations/${claude?.session_ref}`, auth)).body) as {
      turns: { prompt: string; response: string; turn_key: string; activity: Record<string, number> }[];
      timeline: { type: string; activity: string | null }[];
    };
    assert.deepEqual(detail.turns.map((t) => [t.prompt, t.response, t.turn_key, t.activity]), [[SECRET_PROMPT, ANSWER, 'p-1', { edit: 1 }]]);
    // The timeline holds the Level 1 events of the session (D-057), in order, with categories; never content.
    assert.deepEqual(detail.timeline.map((e) => [e.type, e.activity]), [['prompt_submit', null], ['tool_use_start', 'edit'], ['agent_stop', null]]);
    const codex = list.conversations.find((c) => c.provider === 'codex');
    const codexDetail = JSON.parse((await get(link, `/api/conversations/${codex?.session_ref}?limit=1`, auth)).body) as { turns: { response_status: string }[]; has_earlier: boolean };
    assert.deepEqual([codexDetail.turns.map((t) => t.response_status), codexDetail.has_earlier], [['none'], false]);
    const status = JSON.parse((await get(link, '/api/status', auth)).body) as { last_event_at: Record<string, string | null> };
    assert.match(String(status.last_event_at['claude-code']), /^\d{4}-/);
    assert.equal(claude?.session_ref, events[0]?.session_ref, 'same pseudonym as the Level 1 timeline');
  });

  it('the viewer refuses requests without the token, from another host or origin, and sends no CORS headers', async () => {
    const { root } = await reporterWithPersonal(true);
    const link = (JSON.parse(readFileSync(join(root, 'personal', 'viewer.json'), 'utf8')) as { link: string }).link;
    const token = link.split('#')[1] as string;
    const host = new URL(link).host;
    assert.equal((await get(link, '/api/conversations')).status, 401);
    assert.equal((await get(link, '/api/conversations', { Authorization: `Bearer ${'0'.repeat(64)}` })).status, 401);
    assert.equal((await get(link, '/api/conversations', { Authorization: `Bearer ${token}`, Host: 'evil.example:80' })).status, 421);
    assert.equal((await get(link, '/api/conversations', { Authorization: `Bearer ${token}`, 'X-Confirm': 'delete-all' }, 'DELETE')).status, 403);
    assert.equal((await get(link, '/api/conversations', { Authorization: `Bearer ${token}`, 'X-Confirm': 'delete-all', Origin: 'http://evil.example' }, 'DELETE')).status, 403);
    assert.equal((await get(link, '/api/conversations', { Authorization: `Bearer ${token}`, 'X-Confirm': 'delete-all', Origin: `http://${host}` }, 'DELETE')).status, 200);
    // Pausing from the viewer needs the token and this origin; it stops recording at once and keeps the viewer open.
    assert.equal((await get(link, '/api/recording/pause', { Authorization: `Bearer ${token}` }, 'POST')).status, 403);
    assert.equal((await get(link, '/api/recording/pause', { Origin: `http://${host}` }, 'POST')).status, 401);
    const paused = await get(link, '/api/recording/pause', { Authorization: `Bearer ${token}`, Origin: `http://${host}` }, 'POST');
    assert.equal((JSON.parse(paused.body) as { recording: boolean }).recording, false);
    const session = randomUUID();
    await hook(root, { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: 'while paused' });
    assert.deepEqual(await sendContent({ hookEventName: 'UserPromptSubmit', sessionId: session, at: new Date().toISOString(), text: 'while paused', truncated: false }, { root }), { ok: false, code: 'unavailable' });
    assert.equal((JSON.parse((await get(link, '/api/conversations', { Authorization: `Bearer ${token}` })).body) as { conversations: unknown[] }).conversations.length, 0);
    const resumed = await get(link, '/api/recording/resume', { Authorization: `Bearer ${token}`, Origin: `http://${host}` }, 'POST');
    assert.equal((JSON.parse(resumed.body) as { recording: boolean }).recording, true);
    // The pause is noted, so that the Activity page can show it as unknown time (D-091).
    const times = JSON.parse((await get(link, '/api/activity', { Authorization: `Bearer ${token}` })).body) as { not_recording_ms: number };
    assert.ok(times.not_recording_ms > 0 && times.not_recording_ms < 60_000);
    await hook(root, { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: 'after resume' });
    assert.equal((JSON.parse((await get(link, '/api/conversations', { Authorization: `Bearer ${token}` })).body) as { conversations: unknown[] }).conversations.length, 1);
    const page = await get(link, '/');
    assert.equal(page.status, 200);
    assert.match(String(page.headers['content-security-policy']), /default-src 'none'; script-src 'self'/);
    assert.equal(page.headers['access-control-allow-origin'], undefined);
    assert.ok(!page.body.includes(token));
  });

  it('turning it off stops collection at once; delete --all removes the history and its key', async () => {
    const { root } = await reporterWithPersonal(true);
    await hook(root, { hook_event_name: 'UserPromptSubmit', session_id: randomUUID(), prompt: 'before off' });
    assert.equal(await run(['personal', 'off', '--root', root], io), 0);
    assert.equal((await requestPersonal('status', { root })).ok, true);
    const session = randomUUID();
    await hook(root, { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: 'after off' });
    assert.equal(existsSync(join(root, 'personal', 'viewer.json')), false);
    say.length = 0;
    assert.equal(await run(['personal', 'delete', '--all', '--root', root], io), 0);
    assert.ok(existsSync(join(root, 'personal', 'history.db')), 'nothing deleted without --yes');
    assert.equal(await run(['personal', 'delete', '--all', '--yes', '--root', root], io), 0);
    assert.deepEqual(['history.db', 'key.dpapi'].filter((name) => existsSync(join(root, 'personal', name))), []);
  });

  it('"personal on" without --yes discloses and changes nothing', async () => {
    const root = fresh();
    say.length = 0;
    assert.equal(await run(['personal', 'on', '--root', root], io), 0);
    assert.equal(existsSync(join(root, 'personal')), false);
    assert.ok(say.some((line) => line.includes('exact text of every prompt')));
    assert.equal(await run(['personal', 'on', '--retention-days', '0', '--yes', '--root', root], io), 2);
  });

  it('status says when installed Codex hooks have never delivered (untrusted hooks), and records the last event per provider (EXP-4.34)', async () => {
    const { root } = await reporterWithPersonal(false);
    const codexHome = join(root, 'codex-home');
    const env = { ...process.env, CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: join(root, 'claude-home') };
    const lines: string[] = [];
    const local = { ...io, env, say: (line: string) => lines.push(line) };
    assert.equal(await run(['hooks', 'install', '--codex', '--user', '--yes', '--root', root], local), 0);
    lines.length = 0;
    assert.equal(await run(['status', '--root', root], local), 0);
    assert.ok(lines.some((line) => line.includes('No Codex event has reached this reporter yet')), lines.join('\n'));
    await hook(root, { hook_event_name: 'SessionStart', session_id: randomUUID(), source: 'startup' }, true);
    assert.match(readFileSync(join(root, 'reporter', 'last-events.json'), 'utf8'), /"codex":"\d{4}-/);
    lines.length = 0;
    assert.equal(await run(['status', '--root', root], local), 0);
    assert.ok(!lines.some((line) => line.includes('No Codex event')) && lines.some((line) => line.includes('Last Codex event received')), lines.join('\n'));
  });

  it('protects the key with Windows DPAPI for this user', async () => {
    const directory = fresh();
    spawnSync(process.execPath, ['-e', `require('fs').mkdirSync(${JSON.stringify(directory)}, { recursive: true })`]);
    const write = (name: string, content: string) => writeAtomically(directory, name, content);
    const key = await loadOrCreatePersonalKey(directory, dpapiProtector, write);
    assert.ok(key !== undefined && key !== 'missing');
    assert.equal(key.length, 32);
    const file = readFileSync(join(directory, 'key.dpapi'), 'utf8');
    assert.ok(!file.includes(key.toString('base64')));
    assert.deepEqual(await loadOrCreatePersonalKey(directory, dpapiProtector, write), key);
  });
});
