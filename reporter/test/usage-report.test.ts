/** The Usage page's numbers (D-090): filters, sums, what is unknown, and API-equivalent estimates. Invented records only. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { estimate, type PricedRequest } from '../src/api-prices.js';
import type { Provider } from '../src/event.js';
import { openPersonalStore, type PersonalStore } from '../src/personal-store.js';
import { startViewer } from '../src/personal-viewer.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-usage-report-'));
const opened: PersonalStore[] = [];
after(() => {
  for (const s of opened) s.close();
  rmSync(BASE, { recursive: true, force: true, maxRetries: 5 });
});
const KEY = randomBytes(32);
async function store(name: string) {
  const s = await openPersonalStore(join(BASE, name), KEY, { retentionDays: 90, maxBytes: 50 * 1024 * 1024 });
  assert.ok(s !== undefined);
  opened.push(s);
  return s;
}

const request = (over: Partial<PricedRequest>): PricedRequest => ({ provider: 'claude-code', model: 'claude-opus-5-6', at: '2026-12-28T10:00:00.000Z', input: 0, cache_read: 0, cache_write: 0, output: 0, cost_usd: null, ...over });
const apiCost = (r: PricedRequest) => estimate(r).cost;
const cacheSavings = (r: PricedRequest) => estimate(r).savings;
const near = (actual: number | null, expected: number) => assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${String(actual)} is not ${expected}`);

describe('API-equivalent estimates', () => {
  it('uses the list price of Codex and Antigravity models, cached input at its own price', () => {
    // The real Codex and Antigravity runs of EXP-4.74.
    near(apiCost(request({ provider: 'codex', model: 'gpt-6.2-sol', input: 4039, cache_read: 13312, output: 8 })), (4039 * 2 + 13312 * 0.1 + 8 * 10) / 1e6);
    near(cacheSavings(request({ provider: 'codex', model: 'gpt-6.2-sol', input: 4039, cache_read: 13312, output: 8 })), (13312 * 1.9) / 1e6);
    near(apiCost(request({ provider: 'antigravity', model: 'gemini-4-helium', input: 25557, output: 39 })), (25557 * 1.5 + 39 * 7.5) / 1e6);
  });

  it('prices a long request as a whole, by its input with cached input', () => {
    const at = (cache_read: number) => apiCost(request({ provider: 'codex', model: 'gpt-6.2-sol', input: 2000, cache_read, output: 100 }));
    near(at(270_000), (2000 * 2 + 270_000 * 0.1 + 100 * 10) / 1e6);
    near(at(270_001), (2000 * 4 + 270_001 * 0.2 + 100 * 15) / 1e6);
  });

  it('gives no estimate for an unknown model, a missing number, or Gemini once cache writes cost extra', () => {
    for (const r of [
      request({ provider: 'codex', model: 'gpt-7-unknown', input: 1, output: 1 }),
      request({ provider: 'codex', model: 'constructor', input: 1, output: 1 }),
      request({ provider: 'codex', model: null, input: 1, output: 1 }),
      request({ provider: 'codex', model: 'gpt-6.2-sol', input: null, output: 1 }),
      request({ provider: 'antigravity', model: 'gemini-4-helium', input: 1, output: 1, at: '2027-01-12T00:00:00.000Z' }),
      request({ input: 1000, output: 10 }),
    ]) assert.deepEqual([apiCost(r), cacheSavings(r)], [null, null], JSON.stringify(r));
  });

  it("keeps Claude Code's own cost, and calculates savings only where its cost fits the list price", () => {
    // Two real requests of EXP-4.74, both with a one-hour cache write.
    const first = request({ model: 'claude-haiku-5-5', input: 2, cache_read: 15416, cache_write: 13034, output: 9, cost_usd: 0.00276566 });
    assert.equal(apiCost(first), 0.00276566);
    near(cacheSavings(first), (28452 * 0.1 + 9 * 0.5) / 1e6 - 0.00276566);
    // Over 100,000 tokens Haiku 5.5 costs five times as much.
    const long = { input: 0, cache_read: 100_001, output: 0, model: 'claude-haiku-5-5' };
    near(cacheSavings(request({ ...long, cost_usd: (100_001 * 0.05) / 1e6 })), (100_001 * 0.45) / 1e6);
    // Only written, never read: caching cost more than it saved.
    const written = cacheSavings(request({ cache_write: 10_000, cost_usd: (10_000 * 5) / 1e6 }));
    near(written, (10_000 * (4 - 5)) / 1e6);
    // Twice the list price (fast mode): the difference would not be the cache.
    assert.equal(cacheSavings(request({ input: 1000, cache_read: 9000, output: 100, cost_usd: (2 * (1000 * 4 + 9000 * 0.2 + 100 * 20)) / 1e6 })), null);
    assert.ok(cacheSavings(request({ model: 'claude-haiku-4-5-20251001', cache_read: 1000, cost_usd: (1000 * 0.1) / 1e6 })) !== null, 'a dated name has the price of its model');
  });
});

const ref = (n: number) => n.toString(16).padStart(64, '0');
const day = (ago: number, hour = 12) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ago, hour); };
interface Row { provider: Provider; session: number; ago: number; hour: number; model: string | null; project: string | null; input: number | null; read: number | null; write: number | null; output: number | null; reasoning: number | null; cost: number | null }

/** 400 invented requests in 24 sessions over 40 days (none today after the current hour), always the same. */
function invented(): Row[] {
  let seed = 11;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const models: Record<Provider, (string | null)[]> = { 'claude-code': ['claude-opus-5-6', 'claude-haiku-5-5'], codex: ['gpt-6.2-sol', 'gpt-6-codex'], antigravity: ['gemini-4-helium', null] };
  const sessions = Array.from({ length: 24 }, (_, i) => ({ provider: (['claude-code', 'codex', 'antigravity'] as const)[i % 3] as Provider, ago: i < 3 ? 1 : random(40) + 1, project: ([null, 'Shop', 'Mail'] as const)[random(3)] as string | null }));
  return Array.from({ length: 400 }, () => {
    const session = random(24);
    const { provider, ago, project } = sessions[session] as (typeof sessions)[number];
    const gone = random(12) === 0;
    return {
      provider, session, ago, project, hour: random(24), model: models[provider][random(2)] as string | null,
      input: gone ? null : random(5000), read: gone ? null : random(90_000), write: gone ? null : provider === 'claude-code' ? random(9000) : 0, output: gone ? null : random(4000),
      reasoning: gone || provider === 'claude-code' ? null : random(900), cost: provider === 'claude-code' && !gone ? random(1000) / 1000 : null,
    };
  });
}
function add(s: PersonalStore, rows: readonly Row[]) {
  const firsts = new Map<number, Row>();
  for (const r of rows) if ((firsts.get(r.session)?.hour ?? 99) > r.hour) firsts.set(r.session, r);
  for (const [n, r] of firsts) {
    s.addPrompt({ provider: r.provider, sessionRef: ref(n), at: day(r.ago, r.hour).toISOString(), text: `invented ${n}`, truncated: false });
    if (r.project !== null) s.setProject(ref(n), r.project);
  }
  return s.addUsage(...rows.map((r, i) => ({ provider: r.provider, sessionRef: ref(r.session), at: day(r.ago, r.hour).toISOString(), requestKey: `k${i}`, model: r.model, promptId: null, input: r.input, inputCalculated: false, cacheRead: r.read, cacheWrite: r.write, output: r.output, reasoning: r.reasoning, costUsd: r.cost })));
}
/** The sums again, straight from the records. */
const sums = (rows: readonly Row[]) => {
  const sum = (of: (r: Row) => number | null) => rows.reduce((a, r) => a + (of(r) ?? 0), 0);
  const missing = (of: (r: Row) => number | null) => rows.filter((r) => of(r) === null).length;
  return {
    requests: rows.length, input: sum((r) => r.input), cache_read: sum((r) => r.read), cache_write: sum((r) => r.write), output: sum((r) => r.output), reasoning: sum((r) => r.reasoning),
    total: sum((r) => (r.input ?? 0) + (r.read ?? 0) + (r.write ?? 0) + (r.output ?? 0)), missing_input: missing((r) => r.input), missing_reasoning: missing((r) => r.reasoning),
    missing_write: rows.filter((r) => r.write === null || r.provider === 'antigravity').length,
  };
};
const picked = <T extends object>(from: T, like: object) => Object.fromEntries(Object.keys(like).map((k) => [k, (from as Record<string, unknown>)[k]]));

describe('usage report', () => {
  const rows = invented();

  it('equals sums made from the records, for every filter and in every breakdown', async () => {
    const s = await store('filters.db');
    assert.ok(add(s, rows).every((x) => x === 'stored'));
    const [from, to] = [day(20, 0), day(5, 0)];
    const within = (r: Row) => r.ago <= 20 && r.ago > 5;
    const cases: [string, Parameters<PersonalStore['usageReport']>[0], (r: Row) => boolean][] = [
      ['everything', {}, () => true],
      ['a period', { from: from.toISOString(), to: to.toISOString() }, within],
      ['an agent', { provider: 'codex' }, (r) => r.provider === 'codex'],
      ['a model', { model: 'claude-haiku-5-5' }, (r) => r.model === 'claude-haiku-5-5'],
      ['no model', { model: null }, (r) => r.model === null],
      ['a project', { project: 'Shop' }, (r) => r.project === 'Shop'],
      ['no project', { project: null }, (r) => r.project === null],
      ['all of them', { from: from.toISOString(), to: to.toISOString(), provider: 'claude-code', model: 'claude-opus-5-6', project: 'Mail' }, (r) => within(r) && r.model === 'claude-opus-5-6' && r.project === 'Mail'],
    ];
    for (const [name, filter, keep] of cases) {
      const kept = rows.filter(keep);
      assert.ok(name === 'all of them' || kept.length > 10, name);
      const report = await s.usageReport(filter);
      assert.deepEqual(picked(report.total, sums([])), sums(kept), name);
      for (const part of ['providers', 'models', 'projects', 'series', 'sessions'] as const) assert.equal(report[part].reduce((a, r) => a + r.total, 0), sums(kept).total, `${name}, ${part}`);
      for (const p of report.providers) assert.deepEqual(picked(p, sums([])), sums(kept.filter((r) => r.provider === p.provider)), `${name}, ${p.provider}`);
      for (const m of report.models) assert.deepEqual(picked(m, sums([])), sums(kept.filter((r) => r.provider === m.provider && r.model === m.model)), `${name}, ${String(m.model)}`);
      for (const p of report.projects) assert.deepEqual([picked(p, sums([])), p.sessions], [sums(kept.filter((r) => r.project === p.project)), new Set(kept.filter((r) => r.project === p.project).map((r) => r.session)).size], `${name}, ${String(p.project)}`);
      for (const x of report.sessions) assert.deepEqual(picked(x, sums([])), sums(kept.filter((r) => ref(r.session) === x.session_ref)), name);
      assert.deepEqual(report.sessions.map((x) => x.total), report.sessions.map((x) => x.total).sort((a, b) => b - a), 'highest first');
      assert.equal(report.session_count, new Set(kept.map((r) => r.session)).size);
      const claude = kept.filter((r) => r.provider === 'claude-code' && r.cost !== null);
      const cost = report.providers.find((p) => p.provider === 'claude-code');
      if (claude.length > 0) assert.ok(cost?.api_cost !== null && Math.abs((cost?.api_cost ?? 0) - claude.reduce((a, r) => a + (r.cost ?? 0), 0)) < 1e-6 && cost?.api_cost_requests === claude.length);
    }
    const all = await s.usageReport();
    assert.equal(all.models.find((m) => m.model === 'gpt-6-codex')?.api_cost, null, 'no price, no estimate');
    assert.deepEqual([all.choices.models.length, all.choices.projects], [6, [null, 'Mail', 'Shop']]);
    assert.deepEqual((await s.usageReport({ provider: 'codex', project: 'Shop' })).choices, all.choices, 'a filter hides no choice');
  });

  it('is the same after a restart, and telemetry sent again adds nothing', async () => {
    const s = await store('restart.db');
    add(s, rows);
    const before = await s.usageReport();
    s.close();
    opened.splice(opened.indexOf(s), 1);
    const again = await store('restart.db');
    assert.deepEqual(await again.usageReport(), before);
    assert.ok(add(again, rows).every((x) => x === 'duplicate'));
    assert.deepEqual((await again.usageReport()).total, before.total);
  });

  it('puts every request into its local hour, day or week', async () => {
    const s = await store('time.db');
    add(s, rows);
    const hours = await s.usageReport({ from: day(1, 0).toISOString(), to: day(0, 0).toISOString() });
    assert.equal(hours.bucket, 'hour');
    const local = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const expected = [...new Set(rows.filter((r) => r.ago === 1).map((r) => day(1, r.hour)))].map((d) => `${local(d)} ${String(d.getHours()).padStart(2, '0')}`);
    assert.deepEqual([...new Set(hours.series.map((x) => x.at))], [...new Set(expected)].sort());
    const days = await s.usageReport();
    assert.equal(days.bucket, 'day');
    assert.deepEqual([...new Set(days.series.map((x) => x.at))], [...new Set(rows.map((r) => local(day(r.ago))))].sort());
    const weeks = await s.usageReport({ from: day(300).toISOString() });
    assert.equal(weeks.bucket, 'week');
    assert.ok(weeks.series.every((x) => new Date(`${x.at}T12:00:00`).getDay() === 1), 'weeks start on Monday');
  });

  it('says which sessions in the period reported nothing', async () => {
    const s = await store('coverage.db');
    const at = (ago: number) => day(ago).toISOString();
    const use = (n: number, ago: number, provider: Provider = 'claude-code') => s.addUsage({ provider, sessionRef: ref(n), at: at(ago), requestKey: `c${n}`, model: 'm', promptId: null, input: 1, inputCalculated: false, cacheRead: 0, cacheWrite: 0, output: 1, reasoning: null, costUsd: null });
    for (const [n, ago, provider] of [[1, 9, 'claude-code'], [2, 8, 'claude-code'], [3, 2, 'claude-code'], [4, 2, 'codex']] as const) s.addPrompt({ provider, sessionRef: ref(n), at: at(ago), text: 'x', truncated: false });
    use(3, 2);
    assert.deepEqual((await s.usageReport()).coverage, [{ provider: 'claude-code', sessions: 3, with_usage: 1, since: at(2) }, { provider: 'codex', sessions: 1, with_usage: 0, since: null }]);
    assert.deepEqual((await s.usageReport({ from: at(3), provider: 'claude-code' })).coverage.map((c) => [c.sessions, c.with_usage]), [[1, 1]]);
    const empty = await s.usageReport({ provider: 'codex' });
    assert.deepEqual([empty.total.requests, empty.total.api_cost, empty.series.length], [0, null, 0]);
  });

  it('answers the viewer: days are inclusive, a wrong question is refused, and nothing opens without the token', async () => {
    const s = await store('viewer.db');
    add(s, rows);
    const viewer = await startViewer(() => s, 'cd'.repeat(32), () => ({}) as never, () => true, 0);
    assert.ok(viewer !== undefined);
    try {
      const url = new URL(viewer.link);
      const ask = async (query: string, token = url.hash.slice(1)) => { const r = await fetch(`${url.origin}/api/usage${query}`, { headers: { Authorization: `Bearer ${token}` } }); return { status: r.status, body: (await r.json().catch(() => ({}))) as { total: { requests: number } } }; };
      const key = (ago: number) => { const d = day(ago); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
      assert.equal((await ask('')).body.total.requests, 400);
      assert.equal((await ask(`?from=${key(1)}&to=${key(1)}`)).body.total.requests, rows.filter((r) => r.ago === 1).length);
      assert.equal((await ask(`?from=${key(20)}&provider=codex&project=`)).body.total.requests, rows.filter((r) => r.ago <= 20 && r.provider === 'codex' && r.project === null).length);
      for (const bad of ['?from=yesterday', '?to=2026-1-1', '?from=', '?provider=other', `?model=${'x'.repeat(101)}`, `?project=${'x'.repeat(101)}`]) assert.equal((await ask(bad)).status, 400, bad);
      assert.equal((await ask(`?model=${encodeURIComponent("' OR 1=1 --")}`)).body.total.requests, 0);
      assert.equal((await ask('', 'ef'.repeat(32))).status, 401);
    } finally {
      await viewer.close();
    }
  });
});
