/** Token usage accounting (Level 2 Block 4, D-061): parsing, storage, sums, deletion, the receiver and the config edits. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { openPersonalStore, type PersonalStore } from '../src/personal-store.js';
import { summarizeConversation } from '../src/personal-summary.js';
import { parseOtlpLogs, startUsageReceiver, type UsageRecord } from '../src/personal-usage.js';
import { claudeEnv, claudeUsage, codexBlock, codexUsage } from '../src/usage-config.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-usage-test-'));
// A call without `env` must never reach the person's own agent settings (EXP-4.59).
process.env['CLAUDE_CONFIG_DIR'] = join(BASE, 'claude');
process.env['CODEX_HOME'] = join(BASE, 'codex');
const opened: PersonalStore[] = [];
after(() => {
  for (const s of opened) {
    try {
      s.close();
    } catch {
      // Closed by the test.
    }
  }
  rmSync(BASE, { recursive: true, force: true, maxRetries: 5 });
});

const s = (key: string, value: string) => ({ key, value: { stringValue: value } });
const i = (key: string, value: number | string) => ({ key, value: { intValue: String(value) } });
const d = (key: string, value: number) => ({ key, value: { doubleValue: value } });
/** Shapes as observed from Claude Code 2.1.168 and Codex 0.179.0 (EXP-4.41), with made-up identifiers. */
const IDENTITY = [s('user.email', 'person@example.com'), s('user.account_uuid', 'acct-1'), s('organization.id', 'org-1'), s('terminal.type', 'mingw64')];
const claudeRequest = (over: Record<string, unknown> = {}) => ({
  timeUnixNano: '1798050000000000000',
  body: { stringValue: 'claude_code.api_request' },
  attributes: [
    ...IDENTITY,
    s('session.id', 'A151B340-459B-4184-80F5-52357C372FBE'),
    s('event.name', 'api_request'),
    s('event.timestamp', '2026-12-23T18:50:48.032Z'),
    i('event.sequence', 17),
    s('prompt.id', '843ac0b7-3e09-4c55-acf9-1e8606b6f188'),
    s('model', 'claude-sonnet-4-6'),
    s('input_tokens', '3'),
    s('output_tokens', '6'),
    s('cache_read_tokens', '0'),
    s('cache_creation_tokens', '21566'),
    s('cost_usd', '0.0809715'),
    s('request_id', 'req_011CiKAFTfeuK1T56N9Frvqh'),
    ...Object.entries(over).map(([k, v]) => (typeof v === 'number' ? d(k, v) : s(k, String(v)))),
  ],
});
const codexCompleted = (over: Array<{ key: string; value: object }> = []) => ({
  attributes: [
    s('event.name', 'codex.sse_event'),
    s('event.kind', 'response.completed'),
    i('input_token_count', 15623),
    i('output_token_count', 7),
    i('cached_token_count', 11520),
    i('cache_write_token_count', 0),
    i('reasoning_token_count', 0),
    i('tool_token_count', 15630),
    s('event.timestamp', '2026-12-23T18:51:06.997Z'),
    s('conversation.id', '01a2a43e-18a0-7a61-a054-1cd089958403'),
    s('model', 'gpt-6-luna'),
    s('host.name', 'MY-PC'),
    ...over,
  ],
});
const otlp = (...records: object[]) => ({ resourceLogs: [{ resource: { attributes: [s('host.name', 'MY-PC')] }, scopeLogs: [{ logRecords: records }] }] });

describe('parsing the agents\' telemetry', () => {
  it('keeps only usage numbers, model and identifiers; identity and other events are dropped', () => {
    const records = parseOtlpLogs(
      otlp(
        claudeRequest(),
        codexCompleted(),
        { attributes: [s('event.name', 'user_prompt'), s('prompt', 'SECRET PROMPT'), s('session.id', 'x')] },
        { attributes: [s('event.name', 'codex.sse_event'), s('event.kind', 'response.output_text.delta'), s('conversation.id', 'y'), s('event.timestamp', '2026-12-23T18:51:06.000Z')] },
      ),
    );
    assert.equal(records.length, 2);
    const [claude, codex] = records as [UsageRecord, UsageRecord];
    assert.deepEqual(claude, {
      provider: 'claude-code',
      sessionId: 'a151b340-459b-4184-80f5-52357c372fbe',
      at: '2026-12-23T18:50:48.032Z',
      model: 'claude-sonnet-4-6',
      requestKey: 'cc:req_011CiKAFTfeuK1T56N9Frvqh',
      promptId: '843ac0b7-3e09-4c55-acf9-1e8606b6f188',
      input: 3,
      inputCalculated: false,
      cacheRead: 0,
      cacheWrite: 21566,
      output: 6,
      reasoning: null,
      costUsd: 0.0809715,
    });
    // Codex counts cached tokens inside input: 15623 − 11520 = 4103 (+ 7 output = the 4,110 Codex printed).
    assert.deepEqual([codex.provider, codex.input, codex.inputCalculated, codex.cacheRead, codex.output, codex.reasoning, codex.costUsd], ['codex', 4103, true, 11520, 7, 0, null]);
    const text = JSON.stringify(records);
    for (const leaked of ['person@example.com', 'acct-1', 'org-1', 'MY-PC', 'SECRET PROMPT', 'mingw64']) assert.ok(!text.includes(leaked), leaked);
  });

  it('never turns a missing or malformed number into zero', () => {
    const bad = parseOtlpLogs(otlp(claudeRequest({ input_tokens: '-5', output_tokens: 'abc', cache_read_tokens: '1.5', cache_creation_tokens: '99999999999999', cost_usd: 'NaN' })));
    assert.deepEqual([bad[0]?.input, bad[0]?.output, bad[0]?.cacheRead, bad[0]?.cacheWrite, bad[0]?.costUsd], [null, null, null, null, null]);
    const noCached = parseOtlpLogs(otlp(codexCompleted([s('cached_token_count', 'x')])));
    assert.equal(noCached[0]?.input, null, 'uncached input is unknown when cached is unknown');
    const cachedAboveInput = parseOtlpLogs(otlp(codexCompleted([i('cached_token_count', 999999)])));
    assert.equal(cachedAboveInput[0]?.input, null);
  });

  it('skips records without a session or time, survives malformed bodies, and is bounded', () => {
    assert.deepEqual(parseOtlpLogs(otlp({ attributes: [s('event.name', 'api_request'), s('event.timestamp', '2026-12-23T00:00:00Z'), s('request_id', 'r1')] })), []);
    assert.deepEqual(parseOtlpLogs(otlp({ attributes: [s('event.name', 'api_request'), s('session.id', 'abc'), s('request_id', 'r1')] })), []);
    for (const body of [null, 'x', 42, { resourceLogs: 'no' }, { resourceLogs: [{ scopeLogs: [{ logRecords: [null, 5, { attributes: 'x' }] }] }] }]) assert.deepEqual(parseOtlpLogs(body), []);
    const many = otlp(...Array.from({ length: 2500 }, (_, n) => claudeRequest({ request_id: `r${n}` })));
    assert.equal(parseOtlpLogs(many).length, 2000);
  });
});

const ref = (c: string) => c.repeat(64);
/** Usage is only kept for a conversation the hooks recorded (SEC-USAGE): this stands in for its session_start. */
const seen = (st: PersonalStore, sessionRef: string, at = new Date().toISOString(), provider: 'claude-code' | 'codex' = 'claude-code') =>
  st.addEvent({ provider, sessionRef, at, type: 'session_start' });
const usage = (over: Partial<Parameters<PersonalStore['addUsage']>[0]> = {}): Parameters<PersonalStore['addUsage']>[0] => ({
  provider: 'claude-code',
  sessionRef: ref('a'),
  at: new Date().toISOString(),
  requestKey: `cc:${randomBytes(6).toString('hex')}`,
  model: 'claude-sonnet-4-6',
  promptId: null,
  input: 10,
  inputCalculated: false,
  cacheRead: 100,
  cacheWrite: 20,
  output: 5,
  reasoning: null,
  costUsd: 0.01,
  ...over,
});

async function store(name: string, retentionDays = 30) {
  const st = await openPersonalStore(join(BASE, name), randomBytes(32), { retentionDays, maxBytes: 50 * 1024 * 1024 });
  assert.ok(st !== undefined);
  opened.push(st);
  return st;
}

describe('usage accounting', () => {
  it('sums by provider, model, project, session and period; duplicates once; missing numbers are counted, not zeroed', async () => {
    const st = await store('sums.db');
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12).toISOString();
    const rows = [
      usage({ requestKey: 'cc:1' }),
      usage({ requestKey: 'cc:2', model: 'claude-opus-4-7', input: 1, cacheRead: 0, cacheWrite: 0, output: 1, costUsd: null }),
      usage({ requestKey: 'cc:3', at: yesterday, output: null }),
      usage({ requestKey: 'cx:1', provider: 'codex', sessionRef: ref('b'), model: 'gpt-6-luna', input: 4103, inputCalculated: true, cacheRead: 11520, cacheWrite: 0, output: 7, reasoning: 2, costUsd: null }),
    ];
    seen(st, ref('a'), yesterday);
    seen(st, ref('b'), now.toISOString(), 'codex');
    for (const r of rows) assert.deepEqual(st.addUsage(r), ['stored']);
    assert.deepEqual(st.addUsage(rows[0] as Parameters<PersonalStore['addUsage']>[0]), ['duplicate']);
    st.setProject(ref('b'), 'Payments');
    const report = await st.usageReport();
    // Independent sums over the same rows.
    const expect = (list: typeof rows) => ({
      requests: list.length,
      input: list.reduce((a, r) => a + (r.input ?? 0), 0),
      output: list.reduce((a, r) => a + (r.output ?? 0), 0),
      cache_read: list.reduce((a, r) => a + (r.cacheRead ?? 0), 0),
    });
    const cc = report.providers.find((p) => p.provider === 'claude-code');
    assert.deepEqual({ requests: cc?.requests, input: cc?.input, output: cc?.output, cache_read: cc?.cache_read }, expect(rows.slice(0, 3)));
    assert.equal(cc?.missing_output, 1);
    assert.equal(cc?.total, 10 + 100 + 20 + 5 + (1 + 0 + 0 + 1) + (10 + 100 + 20));
    assert.equal(cc?.api_cost, 0.02);
    assert.equal(cc?.api_cost_requests, 2);
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    assert.equal((await st.usageReport({ from: midnight })).total.requests, 3);
    assert.equal((await st.usageReport({ to: midnight })).total.requests, 1);
    assert.equal(report.total.requests, 4);
    assert.deepEqual(report.models.map((m) => m.model).sort(), ['claude-opus-4-7', 'claude-sonnet-4-6', 'gpt-6-luna']);
    assert.deepEqual(report.projects.map((p) => [p.project, p.sessions]), [['Payments', 1], [null, 1]]);
    assert.deepEqual(report.sessions.map((x) => x.session_ref), [ref('b'), ref('a')]);
    assert.equal(report.series.reduce((a, x) => a + x.requests, 0), 4);
  });

  it('places usage on the turn it belongs to, and deletion and retention remove it', async () => {
    const st = await store('turns.db', 1);
    const t = (sec: number) => new Date(Date.now() - 60_000 + sec * 1000).toISOString();
    st.addPrompt({ provider: 'claude-code', sessionRef: ref('c'), at: t(0), text: 'first', truncated: false });
    st.addUsage(usage({ sessionRef: ref('c'), at: t(1), requestKey: 'cc:t1' }));
    st.addPrompt({ provider: 'claude-code', sessionRef: ref('c'), at: t(10), text: 'second', truncated: false });
    st.addUsage(usage({ sessionRef: ref('c'), at: t(11), requestKey: 'cc:t2a', output: 50 }));
    st.addUsage(usage({ sessionRef: ref('c'), at: t(12), requestKey: 'cc:t2b', output: null }));
    const page = st.conversation(ref('c'));
    assert.ok(page !== undefined);
    const summary = summarizeConversation(page);
    assert.deepEqual(summary.turns.map((x) => [x.tokens?.requests, x.tokens?.output, x.tokens?.incomplete]), [[1, 5, 0], [2, 50, 1]]);
    assert.equal(summary.tokens?.requests, 3);
    assert.equal(st.deleteConversation(ref('c')), true);
    assert.equal((await st.usageReport()).providers.length, 0);
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    seen(st, ref('d'), old);
    assert.deepEqual(st.addUsage(usage({ sessionRef: ref('d'), at: old, requestKey: 'cc:old' })), ['stored']);
    st.purge();
    assert.equal(st.usageStamp(), '0:0');
    seen(st, ref('e'));
    assert.deepEqual(st.addUsage(usage({ sessionRef: ref('e'), requestKey: 'cc:e' })), ['stored']);
    st.deleteAll();
    assert.equal((await st.usageReport()).sessions.length, 0);
  });
});

describe('usage abuse (SEC-USAGE)', () => {
  it('never moves, reorders or pushes out a conversation, however much usage arrives', async () => {
    const st = await openPersonalStore(join(BASE, 'evict.db'), randomBytes(32), { retentionDays: 30, maxBytes: 2 * 1024 * 1024 });
    assert.ok(st !== undefined);
    opened.push(st);
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    for (const [i, c] of ['1', '2', '3', '4', '5'].entries()) seen(st, ref(c), at(100 - i));
    const before = JSON.stringify(st.conversations());
    assert.deepEqual(st.addUsage(usage({ sessionRef: ref('1'), at: '1970-01-01T00:00:00.000Z' })), ['refused'], 'long before the session');
    for (let n = 0; n < 200; n += 1) st.addUsage(...Array.from({ length: 100 }, () => usage({ sessionRef: ref(String((n % 5) + 1)) })));
    st.purge();
    assert.equal(st.usageStamp().split(':')[0], '20000');
    assert.equal(JSON.stringify(st.conversations()), before);
    assert.ok(st.stats().bytes < 2 * 1024 * 1024, 'usage does not count towards the size of the history');
  });

  it('refuses usage for unknown conversations, future dates and past the per-conversation cap', async () => {
    const st = await store('abuse.db');
    // An unknown session: no conversation is created, so fabricated exports cannot fill or reorder the history.
    assert.deepEqual(st.addUsage(usage({ sessionRef: ref('f') })), ['refused']);
    assert.equal(st.stats().conversations, 0);
    seen(st, ref('f'));
    // The wrong provider for a known session is refused too.
    assert.deepEqual(st.addUsage(usage({ sessionRef: ref('f'), provider: 'codex', requestKey: 'cx:wrong' })), ['refused']);
    // A date beyond the clock allowance would outlive retention and survive the size cap: refused.
    assert.deepEqual(st.addUsage(usage({ sessionRef: ref('f'), at: '2099-01-01T00:00:00.000Z' })), ['refused']);
    assert.deepEqual(st.addUsage(usage({ sessionRef: ref('f'), at: new Date(Date.now() + 60_000).toISOString() })), ['stored'], 'small clock differences are fine');
    assert.equal((await st.usageReport()).providers[0]?.requests, 1);
  });
});

const TOKEN = 'ab'.repeat(32);
const stepDone = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('usage receiver', () => {
  it('stores a flood a few records at a time, and asks for later when too much waits or comes', async () => {
    const sizes: number[] = [];
    let turns = 0;
    const receiver = await startUsageReceiver((records) => sizes.push(records.length), TOKEN, 0);
    assert.ok(receiver !== undefined);
    const body = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: Array.from({ length: 1000 }, () => (otlp(claudeRequest()) as { resourceLogs: { scopeLogs: { logRecords: unknown[] }[] }[] }).resourceLogs[0]?.scopeLogs[0]?.logRecords[0]) }] }] });
    const send = (text: string) => fetch(`http://127.0.0.1:${receiver.port}/${TOKEN}/v1/logs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text }).then((r) => r.status);
    const other = setInterval(() => (turns += 1), 0);
    assert.equal(await send(body), 200);
    while (sizes.length < 10) await stepDone();
    clearInterval(other);
    assert.deepEqual(sizes, Array.from({ length: 10 }, () => 100));
    assert.ok(turns > 0);
    const answers: number[] = [];
    for (let i = 0; i < 101; i += 1) answers.push(await send('{}'));
    assert.deepEqual([answers[0], answers.at(-1)], [200, 429], 'at most 100 requests in ten seconds');
    await receiver.close();
  });

  it('accepts OTLP/JSON from local exporters only, answers at once, and never fails the exporter', async () => {
    const got: UsageRecord[] = [];
    let explode = false;
    const receiver = await startUsageReceiver((records) => {
      if (explode) throw new Error('storage failure');
      got.push(...records);
    }, TOKEN, 0);
    assert.ok(receiver !== undefined);
    const post = (path: string, body: string, headers: Record<string, string> = { 'Content-Type': 'application/json' }, method = 'POST') =>
      new Promise<number>((resolve) => {
        const r = request({ host: '127.0.0.1', port: receiver.port, path, method, headers }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        r.on('error', () => resolve(0));
        r.end(body);
      });
    assert.equal(await post(`/${TOKEN}/v1/logs`, JSON.stringify(otlp(claudeRequest()))), 200);
    await stepDone();
    assert.equal(got.length, 1);
    for (const path of ['/v1/logs', `/${'0'.repeat(64)}/v1/logs`, `/${TOKEN.slice(1)}/v1/logs`, '/', `/${TOKEN}`]) {
      assert.equal(await post(path, JSON.stringify(otlp(claudeRequest()))), 401, 'without the secret');
    }
    await stepDone();
    assert.equal(got.length, 1, 'nothing taken without the secret');
    assert.equal(await post(`/${TOKEN}/v1/metrics`, '{}'), 200);
    assert.equal(await post(`/${TOKEN}/v1/logs`, 'not json'), 200);
    assert.equal(await post(`/${TOKEN}/v1/logs`, '\u0000', { 'Content-Type': 'application/x-protobuf' }), 415);
    assert.equal(await post(`/${TOKEN}/v1/logs`, '{}', { 'Content-Type': 'application/json', Origin: 'http://evil.example' }), 403);
    assert.equal(await post(`/${TOKEN}/v1/logs`, '', {}, 'GET'), 403);
    assert.equal(await post(`/${TOKEN}/v1/logs`, '{}', { 'Content-Type': 'application/json', Host: 'rebound.example:8797' }), 403, 'DNS rebinding: a foreign Host is refused');
    assert.ok([0, 413].includes(await post(`/${TOKEN}/v1/logs`, 'x'.repeat(9 * 1024 * 1024))));
    explode = true;
    assert.equal(await post(`/${TOKEN}/v1/logs`, JSON.stringify(otlp(claudeRequest()))), 200, 'a storage failure never reaches the agent');
    await receiver.close();
  });
});

describe('a2a usage enable | disable', () => {
  it('adds and removes exactly its own settings, and leaves other telemetry alone', () => {
    const claudeDir = join(BASE, 'claude');
    const codexDir = join(BASE, 'codex');
    mkdirSync(claudeDir);
    mkdirSync(codexDir);
    const env = { ...process.env, CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexDir };
    writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ model: 'x', env: { KEEP: '1' } }));
    writeFileSync(join(codexDir, 'config.toml'), 'model = "gpt"\n');
    assert.equal(claudeUsage('enable', false, TOKEN, env).state, 'disabled', 'nothing without --yes');
    assert.equal(claudeUsage('enable', true, TOKEN, env).state, 'enabled');
    assert.equal(codexUsage('enable', true, TOKEN, env).state, 'enabled');
    assert.deepEqual(JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8')), { model: 'x', env: { KEEP: '1', ...claudeEnv(TOKEN) } });
    assert.equal(readFileSync(join(codexDir, 'config.toml'), 'utf8'), `model = "gpt"\n\n${codexBlock(TOKEN)}`);
    assert.equal(codexUsage('enable', true, TOKEN, env).state, 'enabled', 'idempotent');
    // Settings of an older A2A, or with another secret, are A2A's own: renewed, not left alone, and removable.
    const newer = 'cd'.repeat(32);
    assert.equal(claudeUsage('status', false, newer, env).state, 'outdated');
    assert.equal(codexUsage('status', false, newer, env).state, 'outdated');
    writeFileSync(join(claudeDir, 'settings.json'), readFileSync(join(claudeDir, 'settings.json'), 'utf8').replace(`/${TOKEN}`, ''));
    writeFileSync(join(codexDir, 'config.toml'), `${readFileSync(join(codexDir, 'config.toml'), 'utf8').replace(`/${TOKEN}`, '')}[after]\n`);
    assert.equal(claudeUsage('enable', true, newer, env).state, 'enabled');
    assert.equal(codexUsage('enable', true, newer, env).state, 'enabled');
    assert.deepEqual(JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8')), { model: 'x', env: { KEEP: '1', ...claudeEnv(newer) } });
    assert.equal(readFileSync(join(codexDir, 'config.toml'), 'utf8'), `model = "gpt"\n\n${codexBlock(newer)}[after]\n`);
    writeFileSync(join(codexDir, 'config.toml'), `model = "gpt"\n\n${codexBlock(newer)}`);
    assert.equal(claudeUsage('disable', true, TOKEN, env).state, 'disabled');
    assert.equal(codexUsage('disable', true, TOKEN, env).state, 'disabled');
    assert.deepEqual(JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8')), { model: 'x', env: { KEEP: '1' } });
    assert.equal(readFileSync(join(codexDir, 'config.toml'), 'utf8'), 'model = "gpt"\n');
    writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://company' } }));
    writeFileSync(join(codexDir, 'config.toml'), '[otel]\nexporter = "none"\n');
    assert.equal(claudeUsage('enable', true, TOKEN, env).state, 'conflict');
    assert.equal(codexUsage('enable', true, TOKEN, env).state, 'conflict');
    assert.equal(readFileSync(join(codexDir, 'config.toml'), 'utf8'), '[otel]\nexporter = "none"\n');
  });
});
