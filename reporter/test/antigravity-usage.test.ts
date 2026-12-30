/** Antigravity's token usage (D-089): the event it exports, subagents, the store's upgrade, and turning it on and off. */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { run } from '../src/a2a.js';
import { loadOrCreateSessionKey } from '../src/key-store.js';
import { budgetStates, compare, saveBudgets } from '../src/personal-insights.js';
import type { KeyProtector } from '../src/personal-key.js';
import { openPersonalStore, type PersonalStore } from '../src/personal-store.js';
import { sumUsage } from '../src/personal-summary.js';
import { parseOtlpLogs, type UsageRecord } from '../src/personal-usage.js';
import { createSubagentLinks, subagentOf } from '../src/providers/antigravity.js';
import { requestPersonal, sendEvent } from '../src/reporter-client.js';
import { startReporter, type Reporter } from '../src/reporter.js';
import { deriveSessionRef } from '../src/session-ref.js';
import { antigravityEnv, antigravityUsage } from '../src/usage-config.js';
import { parseRegistryValues, windowsUserEnvironment } from '../src/user-environment.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-antigravity-usage-'));
const HOOK = fileURLToPath(new URL('../src/hook.js', import.meta.url));
const running: Reporter[] = [];
const stores: PersonalStore[] = [];
after(async () => {
  for (const r of running) await r.close();
  for (const s of stores) {
    try {
      s.close();
    } catch {
      // Closed by the test.
    }
  }
  rmSync(BASE, { recursive: true, force: true, maxRetries: 5 });
});

const SECRET = 'SECRET-MARKER-77aa';
const CONVERSATION = '0B6F3C52-9D1E-4A57-8C33-2F0E5A7B9C11';
type Value = string | number | boolean | null;
const attribute = ([key, v]: [string, Value]) => ({ key, value: typeof v === 'number' ? { intValue: String(v) } : typeof v === 'boolean' ? { boolValue: v } : v === null ? {} : { stringValue: v } });
const nanos = (at = Date.now(), extra = 0) => String(BigInt(at) * 1_000_000n + BigInt(extra));

/** The event as observed from the desktop app 2.42.0 and `agy` 1.6.4 (EXP-4.72), with invented values. */
const event = (over: Record<string, Value | undefined> = {}, at = nanos()) => ({
  timeUnixNano: at,
  body: { stringValue: 'antigravity.gen_ai.usage' },
  attributes: Object.entries({
    'event.name': 'antigravity.gen_ai.usage',
    'gen_ai.operation.name': 'chat',
    'gen_ai.provider.name': SECRET,
    'gen_ai.conversation.id': CONVERSATION,
    'gen_ai.response.id': 'resp-1',
    'gen_ai.request.model': 'MODEL_PLACEHOLDER_M558',
    'gen_ai.response.model': 'gemini-4-helium',
    'gen_ai.usage.input_tokens': 2452,
    'gen_ai.usage.cache_read.input_tokens': 22947,
    'gen_ai.usage.cache_creation.input_tokens': 0,
    'gen_ai.usage.output_tokens': 36,
    'antigravity.usage.thinking_output_tokens': 27,
    'antigravity.usage.response_output_tokens': 9,
    'antigravity.generator.index': 0,
    'antigravity.trajectory_id': SECRET,
    'antigravity.execution_id': SECRET,
    'gen_ai.input.messages': SECRET,
    'gen_ai.output.messages': SECRET,
    'user.email': `${SECRET}@example.com`,
    ...over,
  }).flatMap(([k, v]) => (v === undefined ? [] : [attribute([k, v])])),
});
const CLI = { 'antigravity.surface': 'cli', 'antigravity.user.tier': SECRET, 'service.version': SECRET };
const APP = { 'antigravity.surface': 'website', 'antigravity.ide.name': 'antigravity', 'antigravity.user.tier': SECRET };
const body = (logs: unknown[], resource: Record<string, Value> = CLI) => ({ resourceLogs: [{ resource: { attributes: Object.entries(resource).map(attribute) }, scopeLogs: [{ logRecords: logs }] }] });
const only = (records: UsageRecord[]): UsageRecord => {
  assert.equal(records.length, 1);
  return records[0] as UsageRecord;
};

describe('Antigravity\'s usage event', () => {
  it('keeps the approved fields only; cached input is apart from input, thinking is inside output', () => {
    const at = Date.UTC(2026, 11, 28, 11, 32, 1, 972);
    const record = only(parseOtlpLogs(body([event({}, nanos(at))])));
    const { requestKey, ...rest } = record;
    assert.deepEqual(rest, {
      provider: 'antigravity', sessionId: CONVERSATION.toLowerCase(), at: '2026-12-28T11:32:01.972Z', model: 'gemini-4-helium', promptId: null,
      input: 2452, inputCalculated: false, cacheRead: 22947, cacheWrite: 0, output: 36, reasoning: 27, costUsd: null, surface: 'cli',
    });
    assert.match(requestKey, /^ag:[0-9a-f]{64}$/, 'the request ID itself is not kept');
    assert.ok(!JSON.stringify(record).includes(SECRET));
  });

  it('knows the desktop app and the CLI, and claims nothing about any other program', () => {
    const surface = (resource: Record<string, Value>) => only(parseOtlpLogs(body([event()], resource))).surface;
    assert.equal(surface(APP), 'app');
    assert.equal(surface(CLI), 'cli');
    for (const other of [{}, { 'antigravity.surface': 'website' }, { 'antigravity.surface': 'website', 'antigravity.ide.name': SECRET }, { 'antigravity.surface': SECRET }]) assert.equal(surface(other), undefined);
  });

  it('ignores every other event of the same export', () => {
    for (const name of ['antigravity.error', 'antigravity.step.completed', 'antigravity.hook', 'antigravity.execution.completed', 'antigravity.tool.execution']) {
      assert.deepEqual(parseOtlpLogs(body([{ ...event({ 'event.name': name }), body: { stringValue: name } }])), []);
    }
  });

  it('keeps a failed request, whose counts are all zero, as unknown and never as zero', () => {
    const zeros = { 'gen_ai.usage.input_tokens': 0, 'gen_ai.usage.cache_read.input_tokens': 0, 'gen_ai.usage.output_tokens': 0, 'antigravity.usage.thinking_output_tokens': 0, 'gen_ai.response.model': 'MODEL_PLACEHOLDER_M558' };
    for (const failed of [{ ...zeros, 'gen_ai.response.id': undefined, 'error.type': 'generator_error' }, { ...zeros, 'gen_ai.response.id': undefined }, { ...zeros, 'error.type': 'generator_error' }]) {
      const r = only(parseOtlpLogs(body([event(failed)])));
      assert.deepEqual([r.model, r.input, r.cacheRead, r.cacheWrite, r.output, r.reasoning], [null, null, null, null, null, null]);
    }
  });

  it('keeps a missing or malformed count as unknown', () => {
    for (const bad of [undefined, null, '-1', '1.5', 'x', '', '99999999999', 2_000_000_000, true]) {
      const r = only(parseOtlpLogs(body([event({ 'gen_ai.usage.input_tokens': bad, 'gen_ai.usage.output_tokens': bad, 'gen_ai.usage.cache_read.input_tokens': bad })])));
      assert.deepEqual([r.input, r.output, r.cacheRead, r.reasoning], [null, null, null, null], String(bad));
    }
    assert.equal(only(parseOtlpLogs(body([event({ 'antigravity.usage.thinking_output_tokens': 37 })]))).reasoning, null, 'more thinking than output cannot be part of it');
    assert.equal(only(parseOtlpLogs(body([event({ 'gen_ai.usage.cache_creation.input_tokens': 500 })]))).cacheWrite, null, 'never seen, and maybe part of input: not added');
  });

  it('gives the same key to a repeated delivery, and different keys to different requests with equal counts', () => {
    const at = nanos();
    const key = (over: Record<string, Value | undefined>, time = at) => only(parseOtlpLogs(body([event(over, time)]))).requestKey;
    assert.equal(key({}), key({}, nanos(Date.now() + 5)));
    assert.notEqual(key({}), key({ 'gen_ai.response.id': 'resp-2' }));
    const failed = { 'gen_ai.response.id': undefined, 'error.type': 'e' };
    assert.equal(key(failed), key(failed));
    assert.notEqual(key(failed), key(failed, nanos(Date.now(), 7)));
    assert.match(key({ 'gen_ai.response.id': 'a/b+c==' }), /^ag:[0-9a-f]{64}$/);
  });

  it('loses only the bad record, not the good ones around it', () => {
    const bad: unknown[] = [null, 5, 'x', [], { attributes: 'x' }, { attributes: [null, { key: 5 }] }, event({ 'gen_ai.conversation.id': 'not-an-id' }), event({ 'gen_ai.conversation.id': undefined }), { ...event(), timeUnixNano: 'soon' }];
    const good = (id: string) => event({ 'gen_ai.response.id': id });
    assert.equal(parseOtlpLogs(body([good('a'), ...bad, good('b')])).length, 2);
    const mixed = { resourceLogs: [null, 7, { scopeLogs: 'x' }, { resource: null, scopeLogs: [null, { logRecords: 5 }] }, ...body([good('c')]).resourceLogs] };
    assert.equal(parseOtlpLogs(mixed).length, 1);
  });
});

describe('subagents', () => {
  const [child, root] = [randomUUID(), randomUUID()];
  it('are found by their two IDs, and remembered up to a limit', () => {
    assert.deepEqual(subagentOf({ conversationId: child.toUpperCase(), rootConversationId: root }), { child, root });
    for (const no of [{ conversationId: root, rootConversationId: root }, { conversationId: child }, { conversationId: child, rootConversationId: SECRET }, {}]) assert.equal(subagentOf(no), undefined);
    const links = createSubagentLinks(2);
    assert.equal(links.link(child, root), true);
    assert.equal(links.link(root, root), false);
    assert.deepEqual([links.rootOf(child), links.rootOf(root)], [root, root]);
    links.link(randomUUID(), root);
    links.link(randomUUID(), root);
    assert.equal(links.rootOf(child), child, 'the oldest is forgotten');
  });
});

const REF = 'c'.repeat(64);
const row = (over: Partial<Parameters<PersonalStore['addUsage']>[0]> = {}): Parameters<PersonalStore['addUsage']>[0] => ({
  provider: 'antigravity', sessionRef: REF, at: new Date().toISOString(), requestKey: randomBytes(8).toString('hex'), model: 'gemini-4-helium', promptId: null, input: 100, inputCalculated: false, cacheRead: 1000, cacheWrite: 0, output: 10, reasoning: 4, costUsd: null, surface: 'cli', ...over,
});
const unknown = { model: null, input: null, cacheRead: null, cacheWrite: null, output: null, reasoning: null } as const;
async function store(name: string, key = randomBytes(32)): Promise<PersonalStore> {
  const s = await openPersonalStore(join(BASE, name), key, { retentionDays: 30, maxBytes: 50 * 1024 * 1024 });
  assert.ok(s !== undefined);
  stores.push(s);
  return s;
}

describe('Antigravity usage in the history', () => {
  it('adds up without counting thinking twice, by program, and shows only-failed requests as not reported', async () => {
    const s = await store('sums.db');
    s.addEvent({ provider: 'antigravity', sessionRef: REF, at: new Date(Date.now() - 60_000).toISOString(), type: 'prompt_submit', model: 'Gemini Helium' });
    s.addUsage(row({ ...unknown, requestKey: 'failed' }));
    let report = await s.usageReport();
    assert.deepEqual(report.providers.map((p) => [p.requests, p.missing_input, p.missing_output, p.api_cost]), [[1, 1, 1, null]], 'unknown, not zero');
    assert.equal(sumUsage(s.conversation(REF)?.usage ?? []), null);
    assert.equal(saveBudgets(s, [{ measure: 'tokens', period: 'day', limit: 5000, provider: 'antigravity' }]), undefined);
    assert.deepEqual(budgetStates(s).map((b) => [b.used, b.state]), [[null, 'unknown']]);
    assert.deepEqual(s.addUsage(row({ requestKey: 'one' }), row({ requestKey: 'one' }), row({ requestKey: 'two', surface: 'app' })), ['stored', 'duplicate', 'stored']);
    report = await s.usageReport();
    assert.deepEqual(report.providers.map((p) => [p.provider, p.requests, p.input, p.cache_read, p.output, p.reasoning, p.total, p.missing_input]), [['antigravity', 3, 200, 2000, 20, 8, 2220, 1]]);
    assert.deepEqual(report.surfaces.map((x) => [x.surface, x.requests, x.total]).sort(), [['app', 1, 1110], ['cli', 2, 1110]]);
    assert.deepEqual(budgetStates(s).map((b) => [b.used, b.state]), [[2220, 'ok']]);
    assert.ok(compare(s, 7).models.every((m) => m.model !== 'Gemini Helium'), 'a session with usage is listed once, under the model its usage names');
  });

  it('upgrades a schema 7 store in place and keeps every row', async () => {
    const key = randomBytes(32);
    const s = await store('v7.db', key);
    s.addPrompt({ provider: 'claude-code', sessionRef: REF, at: new Date().toISOString(), text: 'kept', truncated: false });
    s.addUsage(row({ provider: 'claude-code', requestKey: 'cc:1', input: 3, costUsd: 0.5 }));
    s.close();
    const db = new DatabaseSync(join(BASE, 'v7.db'));
    db.exec("ALTER TABLE usage DROP COLUMN surface; UPDATE meta SET v = CAST('7' AS BLOB) WHERE k = 'schema'");
    db.close();
    const again = await store('v7.db', key);
    assert.equal(again.conversation(REF)?.turns[0]?.prompt, 'kept');
    assert.deepEqual(again.conversation(REF)?.usage.map((u) => [u.input, u.output, u.cost_usd, u.surface]), [[3, 10, 0.5, null]]);
    assert.deepEqual((await again.usageReport()).surfaces, []);
    assert.deepEqual(again.addUsage(row({ provider: 'claude-code', requestKey: 'cc:1' })), ['duplicate']);
  });
});

/** A stand-in for DPAPI, as in personal.test.ts. */
const protector: KeyProtector = {
  protect: async (raw) => Buffer.from(raw).reverse().toString('base64'),
  unprotect: async (text) => Buffer.from(text, 'base64').reverse(),
};
const everything = (dir: string): Buffer => Buffer.concat(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name))));

function hook(root: string, eventName: string, conversationId: string, rootConversationId: string, extra: object = {}): Promise<[number | null, string]> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, '--root', root, '--provider', 'antigravity'], { windowsHide: true });
    let out = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString()));
    child.stderr.on('data', (c: Buffer) => (out += c.toString()));
    child.stdin.end(JSON.stringify({ hookEventName: eventName, conversationId, rootConversationId, transcriptPath: SECRET, modelName: 'Gemini Helium', lastUserInput: 'count', ...extra }));
    child.on('close', (code) => resolve([code, out]));
  });
}

describe('Antigravity usage, from the hooks and the export to the history', () => {
  it('puts a conversation and its subagent together, counts a repeat once across a restart, and leaves nothing private on disk', async () => {
    const root = join(BASE, 'whole');
    mkdirSync(root);
    const env = { ...process.env, CLAUDE_CONFIG_DIR: join(root, 'cc'), CODEX_HOME: join(root, 'cx'), A2A_ANTIGRAVITY_DIR: join(BASE, 'whole-ag'), LOCALAPPDATA: join(root, 'none'), PATH: '' };
    const lines: string[] = [];
    const io = { env, say: (line: string) => lines.push(line), version: () => undefined, ask: async () => false };
    assert.equal(await run(['personal', 'on', '--yes', '--root', root], io), 0);
    const open = async () => {
      const started = await startReporter({ root, personalKeyProtector: protector, personalViewerPort: 0, personalUsagePort: 0 });
      assert.ok(started.ok);
      running.push(started.reporter);
      return started.reporter;
    };
    const port = async () => {
      for (let n = 0; n < 100; n += 1) {
        const answer = await requestPersonal('status', { root, timeoutMs: 15_000 });
        if (answer.ok && typeof answer.status['usage_port'] === 'number') return answer.status['usage_port'];
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('no usage receiver');
    };
    let reporter = await open();
    const [main, child] = [randomUUID(), randomUUID()];
    // While usage is off, a subagent's own hooks say nothing to the reporter.
    assert.deepEqual(await hook(root, 'PreInvocation', child, main, { invocationNum: 0 }), [0, '']);
    assert.equal(await run(['usage', 'enable', '--antigravity', '--yes', '--root', root], io), 0, lines.join('\n'));
    const token = readFileSync(join(root, 'personal', 'usage-token'), 'utf8').trim();
    assert.ok(!lines.join('\n').includes(token), 'the secret is never printed');
    let at = await port();
    const send = async (logs: unknown[], resource = APP) => {
      const post = () => fetch(`http://127.0.0.1:${at}/${token}/v1/logs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body(logs, resource)) });
      // Turning usage on opens the history a second time, seconds later on a slow computer. The first receiver works until then (D-093)
      // and the next one has another port, but only here: `personalUsagePort: 0`. A2A itself always uses the same one.
      const answer = await post().catch(async () => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        at = await port();
        return post();
      });
      assert.equal(answer.status, 200);
      await new Promise((resolve) => setTimeout(resolve, 100));
    };
    assert.deepEqual(await hook(root, 'PreInvocation', main, main, { invocationNum: 0, initialNumSteps: 1 }), [0, '']);
    assert.deepEqual(await hook(root, 'SessionStart', child, main), [0, '']);
    assert.deepEqual(await hook(root, 'PreInvocation', child, main, { invocationNum: 0, initialNumSteps: 1 }), [0, '']);
    const of = (conversation: string, id: string) => event({ 'gen_ai.conversation.id': conversation, 'gen_ai.response.id': id });
    await send([of(main, 'r-main-1'), of(child, 'r-child-1'), of(randomUUID(), 'r-unknown')]);
    await send([of(main, 'r-main-1')]);
    await reporter.close();
    running.length = 0;
    reporter = await open();
    at = await port();
    await send([of(main, 'r-main-1'), of(main, 'r-main-2')]);
    await reporter.close();
    running.length = 0;

    const directory = join(root, 'personal');
    const key = await protector.unprotect(readFileSync(join(directory, 'key.dpapi'), 'utf8').split('\n')[1] ?? '');
    assert.ok(key !== undefined);
    const s = await openPersonalStore(join(directory, 'history.db'), key, { retentionDays: 30, maxBytes: 50 * 1024 * 1024 });
    assert.ok(s !== undefined);
    stores.push(s);
    const session = loadOrCreateSessionKey({ root });
    assert.ok(session.ok);
    const ref = deriveSessionRef(session.key, 'antigravity', main);
    assert.ok(ref.ok);
    assert.deepEqual(s.conversations().map((c) => c.session_ref), [ref.sessionRef], 'usage never creates a conversation');
    assert.deepEqual(s.conversation(ref.sessionRef)?.usage.map((u) => [u.input, u.cache_read, u.output, u.reasoning, u.surface]), Array.from({ length: 3 }, () => [2452, 22947, 36, 27, 'app']), 'two of its own and one of its subagent');
    s.close();
    const bytes = everything(root);
    for (const secret of [SECRET, main, child, 'r-main-1', 'r-child-1']) assert.equal(bytes.includes(secret), false, `${secret} is not readable on disk`);
  });

  it('takes a subagent\'s link only from Antigravity and only with two IDs', async () => {
    const root = join(BASE, 'links');
    mkdirSync(root);
    const started = await startReporter({ root, personalKeyProtector: protector, personalViewerPort: 0, personalUsagePort: 0 });
    assert.ok(started.ok);
    running.push(started.reporter);
    const [child, main] = [randomUUID(), randomUUID()];
    const link = { hookEventName: 'Subagent', sessionId: main, childId: child, provider: 'antigravity' } as const;
    assert.deepEqual(await sendEvent(link, { root, timeoutMs: 15_000 }), { ok: true, duplicate: true });
    const { provider: _provider, ...claude } = link;
    for (const wrong of [claude, { ...link, provider: 'codex' as const }, { ...link, childId: main }, { ...link, childId: SECRET }, { ...link, hookEventName: 'Stop' }]) assert.deepEqual(await sendEvent(wrong, { root, timeoutMs: 15_000 }), { ok: false, code: 'invalid_metadata' });
    assert.equal(started.reporter.counters().accepted, 0, 'a link is not an event');
  });
});

describe('a2a usage enable | disable --antigravity', () => {
  const token = 'ab'.repeat(32);
  const isolated = (name: string, content?: object) => {
    const dir = join(BASE, name);
    mkdirSync(dir);
    const file = join(dir, 'user-environment.json');
    if (content !== undefined) writeFileSync(file, JSON.stringify(content));
    return { env: { ...process.env, A2A_ANTIGRAVITY_DIR: dir }, read: () => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as unknown) : undefined) };
  };

  it('previews, adds exactly six variables, renews an old secret, and takes exactly its own out again', () => {
    const before = { user: { PATH: 'C:\\x', OTHER: '1' }, machine: { ComSpec: 'cmd' } };
    const { env, read } = isolated('env', before);
    assert.equal(antigravityUsage('enable', false, token, env).state, 'disabled');
    assert.deepEqual(read(), before, 'a preview changes nothing');
    assert.equal(antigravityUsage('enable', true, token, env).state, 'enabled');
    assert.deepEqual(read(), { ...before, user: { ...before.user, ...antigravityEnv(token) } });
    assert.equal(Object.keys(antigravityEnv(token)).length, 6);
    assert.equal(antigravityUsage('status', false, token, env).state, 'enabled');
    const newer = 'cd'.repeat(32);
    assert.equal(antigravityUsage('status', false, newer, env).state, 'outdated');
    assert.equal(antigravityUsage('enable', true, newer, env).state, 'enabled');
    assert.equal(antigravityUsage('disable', true, '', env).state, 'disabled');
    assert.deepEqual(read(), before);
    assert.equal(antigravityUsage('disable', true, token, env).state, 'disabled', 'twice is fine');
  });

  it('refuses when someone already exports, for the user or the whole computer, and never removes theirs', () => {
    for (const [n, content] of [
      { user: { ANTIGRAVITY_OTEL_ENABLED: 'true', ANTIGRAVITY_OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example' } },
      { user: { ANTIGRAVITY_OTEL_ENABLED: 'true' } },
      { user: {}, machine: { ANTIGRAVITY_OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example' } },
      { user: { ...antigravityEnv(token), ANTIGRAVITY_OTEL_TRACES_EXPORTER: 'otlp' } },
    ].entries()) {
      const { env, read } = isolated(`foreign-${n}`, content);
      const refused = antigravityUsage('enable', true, token, env);
      assert.equal(refused.state, 'conflict');
      assert.match(refused.detail ?? '', /already sets ANTIGRAVITY_OTEL_/);
      assert.ok(!(refused.detail ?? '').includes('collector.example'), 'values are not shown');
      assert.deepEqual(read(), content);
      antigravityUsage('disable', true, token, env);
      assert.deepEqual(read(), n === 3 ? { user: { ANTIGRAVITY_OTEL_TRACES_EXPORTER: 'otlp' } } : content);
    }
  });

  it('shows each variable in the preview without the secret, and removing A2A undoes it', async () => {
    const { env: only, read } = isolated('command');
    const root = join(BASE, 'command-data');
    mkdirSync(root);
    const env = { ...only, CLAUDE_CONFIG_DIR: join(root, 'cc'), CODEX_HOME: join(root, 'cx'), APPDATA: join(root, 'ad'), LOCALAPPDATA: join(root, 'la'), ProgramData: join(root, 'pd'), ProgramFiles: join(root, 'pf'), PATH: '' };
    mkdirSync(env.CLAUDE_CONFIG_DIR);
    mkdirSync(env.CODEX_HOME);
    let lines: string[] = [];
    const io = { env, say: (line: string) => lines.push(line), version: () => undefined, ask: async () => false };
    const a2a = async (...args: string[]) => {
      lines = [];
      const code = await run([...args, '--root', root], io);
      return { code, text: lines.join('\n') };
    };
    const preview = await a2a('usage', 'enable', '--antigravity');
    for (const [name, value] of Object.entries(antigravityEnv('<secret>'))) assert.ok(preview.text.includes(`${name}=${value}`), name);
    assert.equal(read(), undefined);
    assert.ok(!(await a2a('usage', 'enable')).text.includes('Antigravity:'), 'not installed here: not part of "all agents"');
    const enabled = await a2a('usage', 'enable', '--antigravity', '--claude', '--yes');
    assert.equal(enabled.code, 0, enabled.text);
    const secret = readFileSync(join(root, 'personal', 'usage-token'), 'utf8').trim();
    assert.deepEqual(read(), { user: antigravityEnv(secret) });
    assert.ok(!enabled.text.includes(secret));
    assert.equal((await a2a('usage', 'disable', '--claude', '--yes')).code, 0);
    assert.equal(existsSync(join(root, 'personal', 'usage-token')), true, 'Antigravity still uses the address');
    assert.match((await a2a('remove')).text, /Antigravity: sends token usage to A2A/);
    assert.deepEqual(read(), { user: antigravityEnv(secret) }, 'a preview of removing changes nothing');
    const removed = await a2a('remove', '--yes');
    assert.equal(removed.code, 0, removed.text);
    assert.deepEqual(read(), { user: {} });
    assert.equal(existsSync(join(root, 'personal', 'usage-token')), false);
  });

  it('reads only its own names from what Windows prints', () => {
    const text = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    C:\\x;C:\\y\r\n    ANTIGRAVITY_OTEL_ENABLED    REG_SZ    true\r\n    Antigravity_Otel_Logs_Exporter    REG_SZ    otlp\r\n    ANTIGRAVITY_OTEL_EMPTY    REG_SZ    \r\n\r\n';
    assert.deepEqual(parseRegistryValues(text, 'ANTIGRAVITY_OTEL_'), { ANTIGRAVITY_OTEL_ENABLED: 'true', ANTIGRAVITY_OTEL_LOGS_EXPORTER: 'otlp', ANTIGRAVITY_OTEL_EMPTY: '' });
  });

  // Uses a key of its own, never the person's variables. Only where asked for: on GitHub (`CI`) or with A2A_TEST_REGISTRY=1.
  it('writes and deletes real registry values, and stops when they changed meanwhile', { skip: process.platform !== 'win32' || (process.env['CI'] === undefined && process.env['A2A_TEST_REGISTRY'] === undefined) }, () => {
    const key = `Software\\A2A-test-${process.pid}`;
    const reg = (...args: string[]) => assert.equal(spawnSync('reg.exe', args, { windowsHide: true }).status, 0, args.join(' '));
    reg('add', `HKCU\\${key}`, '/v', 'Path', '/t', 'REG_EXPAND_SZ', '/d', '%USERPROFILE%\\bin', '/f');
    try {
      const environment = windowsUserEnvironment(process.env, key);
      const wanted = antigravityEnv(token);
      environment.change(wanted, {});
      assert.deepEqual(environment.read('ANTIGRAVITY_OTEL_').user, wanted);
      assert.throws(() => environment.change({ ANTIGRAVITY_OTEL_ENABLED: null }, { ANTIGRAVITY_OTEL_ENABLED: 'false' }), /changed while/);
      assert.deepEqual(environment.read('ANTIGRAVITY_OTEL_').user, wanted);
      environment.change(Object.fromEntries(Object.keys(wanted).map((name) => [name, null])), wanted);
      assert.deepEqual(environment.read('').user, { PATH: '%USERPROFILE%\\bin' }, 'other values stay as they are, unexpanded');
    } finally {
      reg('delete', `HKCU\\${key}`, '/f');
    }
  });
});
