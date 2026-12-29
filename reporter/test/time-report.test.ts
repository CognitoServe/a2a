/** Where time went (D-091): turns, waits, overlap, gaps and filters. Invented events only. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import type { Provider } from '../src/event.js';
import { openPersonalStore, type PersonalStore, type TimelineEvent } from '../src/personal-store.js';
import { startViewer } from '../src/personal-viewer.js';
import { chunksOf, clock, noteRecording, pauses, type Span } from '../src/time-report.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-time-report-'));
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
const MIN = 60_000;
/** A local time some days ago; minutes may pass midnight. */
const local = (ago: number, minutes: number) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ago, 0, minutes).getTime(); };
const iso = (at: number) => new Date(at).toISOString();
const ref = (n: number) => n.toString(16).padStart(64, '0');
const dayKey = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

interface Session { ref: string; provider: Provider; project: string | null; events: [number, string, string?][] }
function add(s: PersonalStore, sessions: readonly Session[]) {
  for (const x of sessions) {
    const where = x.project === null ? {} : { project: x.project, branch: 'main' };
    s.addPrompt({ provider: x.provider, sessionRef: x.ref, at: iso(x.events[0]?.[0] ?? 0), text: `Session ${x.ref.slice(-2)}`, truncated: false });
    for (const [at, type, activity] of x.events) s.addEvent({ provider: x.provider, sessionRef: x.ref, at: iso(at), type, ...(activity === undefined ? {} : { activity }), ...where });
  }
}
const use = (s: PersonalStore, x: Pick<Session, 'ref' | 'provider'>, at: number, model: string, output = 100) => s.addUsage({ provider: x.provider, sessionRef: x.ref, at: iso(at), requestKey: `${x.ref}${at}${model}`, model, promptId: null, inputCalculated: false, input: 1, cacheRead: 0, cacheWrite: 0, output, reasoning: null, costUsd: null });

const T0 = Date.parse('2026-12-20T10:00:00.000Z');
const e = (min: number, type: string): TimelineEvent => ({ at: iso(T0 + min * MIN), type, activity: null });
/** The phases as "state from-to" in minutes. */
const told = (events: TimelineEvent[], now = 600) => chunksOf(events, T0 + now * MIN).flatMap((c) => c.phases.map((p) => `${p.state} ${(p.from - T0) / MIN}-${(p.to - T0) / MIN}`));
const lengths = (events: TimelineEvent[]) => chunksOf(events, T0 + 600 * MIN).flatMap((c) => (c.turn === undefined ? [] : [c.turn.ms / MIN]));

describe('what a session was doing', () => {
  it('works from the prompt to the end of the turn, however quiet; an approval is not work; then it waits for the person', () => {
    const events = [e(0, 'session_start'), e(1, 'prompt_submit'), e(2, 'tool_use_start'), e(50, 'tool_use_end'), e(51, 'permission_request'), e(61, 'tool_use_end'), e(62, 'agent_stop'), e(80, 'prompt_submit'), e(85, 'agent_turn_failure'), e(86, 'session_end')];
    assert.deepEqual(told(events), ['working 1-2', 'working 2-50', 'working 50-51', 'approval 51-61', 'working 61-62', 'waiting 62-80', 'working 80-85', 'waiting 85-86']);
    assert.deepEqual(lengths(events), [51, 5]);
  });
  it('does not count a wait of more than 30 minutes, for a prompt or for an approval', () => {
    assert.deepEqual(told([e(0, 'prompt_submit'), e(1, 'agent_stop'), e(31, 'prompt_submit'), e(32, 'agent_stop'), e(62.1, 'prompt_submit'), e(63, 'permission_request'), e(100, 'tool_use_end'), e(101, 'agent_stop')]), ['working 0-1', 'waiting 1-31', 'working 31-32', 'working 62.1-63', 'working 100-101']);
  });
  it('gives a turn without an end no length, and its silence at most 5 minutes of work', () => {
    const cut = [e(0, 'prompt_submit'), e(1, 'tool_use_start'), e(200, 'prompt_submit'), e(203, 'prompt_submit'), e(204, 'agent_stop')];
    assert.deepEqual(told(cut), ['working 0-1', 'working 200-203', 'working 203-204']);
    assert.deepEqual(lengths(cut), [1]);
    assert.deepEqual(told([e(0, 'prompt_submit'), e(1, 'tool_use_start')], 4), ['working 0-1', 'working 1-4'], 'still going');
    assert.deepEqual(told([e(0, 'prompt_submit'), e(1, 'permission_request')], 4), ['working 0-1'], 'an open request is not a wait that ended');
    assert.deepEqual(told([e(0, 'prompt_submit'), e(1, 'tool_use_start'), e(300, 'agent_exit')]), ['working 0-1']);
  });
  it('counts work the agent takes up by itself, but as no turn of a prompt', () => {
    const events = [e(0, 'prompt_submit'), e(1, 'agent_stop'), e(5, 'tool_use_start'), e(7, 'agent_stop'), e(9, 'prompt_submit'), e(10, 'agent_stop')];
    assert.deepEqual(told(events), ['working 0-1', 'waiting 1-5', 'working 5-7', 'waiting 7-9', 'working 9-10']);
    assert.deepEqual(lengths(events), [1, 1]);
  });
});

describe('clock time', () => {
  it('counts a minute once, work before approval before waiting, and a time without recording as unknown', async () => {
    const at = (m: number) => local(3, 600 + m);
    const p = (state: 'working' | 'approval' | 'waiting', from: number, to: number) => ({ state, from: at(from), to: at(to) });
    const { total } = await clock([p('working', 0, 10), p('working', 5, 20), p('approval', 15, 30), p('waiting', 25, 40), p('working', 60, 70)], [{ from: at(8), to: at(12) }, { from: at(45), to: at(50) }, { from: at(65), to: at(900) }]);
    // 0–8 and 12–20 work (5–8 twice), 8–12 unknown, 20–30 approval, 30–40 waiting, 40–45 idle, 45–50 unknown, 50–60 idle, 60–65 work, 65–70 unknown.
    assert.deepEqual(total, { working_ms: 21 * MIN, overlap_ms: 3 * MIN, approval_ms: 10 * MIN, waiting_ms: 10 * MIN, idle_ms: 15 * MIN, unknown_ms: 14 * MIN });
  });
  it('gives each day its own part of a turn over midnight, and no idle night', async () => {
    const { total, slots } = await clock([{ state: 'working', from: local(3, 1430), to: local(2, 20) }, { state: 'working', from: local(2, 600), to: local(2, 610) }], [], { hourly: false, name: (d) => dayKey(d.getTime()) });
    assert.deepEqual([slots.get(dayKey(local(3, 0)))?.working_ms, slots.get(dayKey(local(2, 0)))?.working_ms, total.idle_ms], [10 * MIN, 30 * MIN, 580 * MIN]);
  });
});

/** Many invented sessions, with what they were doing written down minute by minute as they are made. */
let seed = 11;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const int = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
type Minute = 'working' | 'approval' | 'waiting';
interface Truth extends Session { minutes: Map<number, Minute>; turns: { from: number; to: number; ms: number }[] }
function invent(n: number): Truth {
  const provider = (['claude-code', 'codex', 'antigravity'] as const)[n % 3] as Provider;
  const x: Truth = { ref: ref(n), provider, project: [null, 'Shop', 'Mail'][n % 4 === 0 ? 0 : 1 + (n % 2)] as string | null, events: [], minutes: new Map(), turns: [] };
  let at = local(int(2, 9), int(0, 1439));
  const spend = (minutes: number, state: Minute | undefined) => { for (let i = 0; i < minutes; i += 1) { if (state !== undefined) x.minutes.set(at, state); at += MIN; } };
  const turns = int(1, 6);
  for (let t = 0; t < turns; t += 1) {
    const from = at;
    let work = 0;
    x.events.push([at, 'prompt_submit']);
    for (let k = int(0, 4); k > 0; k -= 1) {
      const run = int(1, 3) === 3 ? int(20, 70) : int(1, 6);
      spend(1, 'working'); x.events.push([at, 'tool_use_start', 'command']); spend(run, 'working'); x.events.push([at, 'tool_use_end', 'command']);
      work += 1 + run;
      if (random() < 0.3) { x.events.push([at, 'permission_request']); const wait = int(1, 45); spend(wait, wait <= 30 ? 'approval' : undefined); x.events.push([at, 'tool_use_end', 'command']); }
    }
    spend(1, 'working'); work += 1; x.events.push([at, 'agent_stop']);
    x.turns.push({ from, to: at, ms: work * MIN });
    if (t < turns - 1) { const wait = int(1, 60); spend(wait, wait <= 30 ? 'waiting' : undefined); }
  }
  return x;
}
/** The same questions, answered by looking at every minute. */
function look(sessions: readonly Truth[], gaps: readonly Span[], from = 0, to = Infinity) {
  const days = new Map<string, Map<number, Minute[]>>();
  for (const x of sessions) for (const [at, state] of x.minutes) {
    if (at < from || at >= to) continue;
    const day = days.get(dayKey(at)) ?? new Map<number, Minute[]>();
    days.set(dayKey(at), day);
    day.set(at, [...(day.get(at) ?? []), state]);
  }
  const sum = { working_ms: 0, overlap_ms: 0, approval_ms: 0, waiting_ms: 0, idle_ms: 0, unknown_ms: 0 };
  const perDay: Record<string, number> = {};
  for (const [key, day] of days) {
    const last = Math.max(...day.keys());
    for (let at = Math.min(...day.keys()); at <= last; at += MIN) {
      const states = day.get(at) ?? [];
      if (gaps.some((g) => at >= Date.parse(g.from) && at < Date.parse(g.to))) sum.unknown_ms += MIN;
      else if (states.includes('working')) { sum.working_ms += MIN; perDay[key] = (perDay[key] ?? 0) + MIN; if (states.filter((s) => s === 'working').length > 1) sum.overlap_ms += MIN; }
      else if (states.includes('approval')) sum.approval_ms += MIN;
      else if (states.includes('waiting')) sum.waiting_ms += MIN;
      else sum.idle_ms += MIN;
    }
  }
  const measured = sessions.flatMap((x) => x.turns.filter((t) => t.to >= from && t.to < to && !gaps.some((g) => Date.parse(g.from) < t.to && Date.parse(g.to) > t.from)).map((t) => t.ms)).sort((a, b) => a - b);
  const typical = measured.length === 0 ? null : measured.length % 2 === 1 ? measured[(measured.length - 1) / 2] : ((measured[measured.length / 2] as number) + (measured[measured.length / 2 - 1] as number)) / 2;
  return { sum, perDay, turns: measured.length, typical, slowest: measured.at(-1) ?? null };
}

describe('the report', () => {
  const sessions = Array.from({ length: 60 }, (_, i) => invent(i + 1));
  const gaps: Span[] = [[8, 700, 300], [6, 100, 45], [6, 130, 60], [4, 1300, 400]].map(([ago, from, long]) => ({ from: iso(local(ago as number, from as number)), to: iso(local(ago as number, (from as number) + (long as number))) }));
  const whole = store('sums.db').then((s) => { add(s, sessions); return s; });

  it('equals a second calculation that looks at every minute, for all, per day, per agent, project and period', async () => {
    const s = await whole;
    const all = await s.timeReport({}, gaps);
    const seen = look(sessions, gaps);
    assert.ok(seen.sum.overlap_ms > 0 && seen.sum.unknown_ms > 0 && seen.sum.idle_ms > 0 && seen.sum.approval_ms > 0, 'the invented days have everything in them');
    assert.deepEqual(all.total, seen.sum);
    assert.deepEqual([all.counts.turns, all.counts.typical_ms, all.counts.slowest_ms], [seen.turns, seen.typical, seen.slowest]);
    assert.equal(all.counts.prompts, sessions.reduce((a, x) => a + x.turns.length, 0));
    assert.equal(all.counts.unmeasured, all.counts.prompts - seen.turns);
    assert.deepEqual(Object.fromEntries(all.series.filter((d) => d.working_ms > 0).map((d) => [d.at, d.working_ms])), seen.perDay);
    assert.equal(all.session_count, 60);
    assert.deepEqual(all.slowest.map((t) => t.ms), sessions.flatMap((x) => x.turns).filter((t) => !gaps.some((g) => Date.parse(g.from) < t.to && Date.parse(g.to) > t.from)).map((t) => t.ms).sort((a, b) => b - a).slice(0, 10));
    for (const row of all.providers) {
      const part = look(sessions.filter((x) => x.provider === row.provider), gaps);
      assert.deepEqual([row.working_ms, row.approval_ms, row.waiting_ms, row.turns, row.typical_ms], [part.sum.working_ms, part.sum.approval_ms, part.sum.waiting_ms, part.turns, part.typical], row.provider);
      assert.deepEqual((await s.timeReport({ provider: row.provider }, gaps)).total, part.sum, 'the filter gives the same');
    }
    for (const row of all.projects) assert.equal(row.working_ms, look(sessions.filter((x) => x.project === row.project), gaps).sum.working_ms);
    const three = [local(6, 0), local(3, 0)] as const;
    const some = await s.timeReport({ from: iso(three[0]), to: iso(three[1]), project: 'Shop' }, gaps);
    const part = look(sessions.filter((x) => x.project === 'Shop'), gaps, ...three);
    assert.deepEqual([some.total, some.counts.turns, some.counts.typical_ms], [part.sum, part.turns, part.typical]);
    const one = await s.timeReport({ from: iso(local(5, 0)), to: iso(local(4, 0)) }, gaps);
    assert.equal(one.bucket, 'hour');
    assert.equal(one.series.reduce((a, h) => a + h.working_ms, 0), one.total.working_ms);
    assert.ok(one.series.every((h) => h.working_ms + h.approval_ms + h.waiting_ms + h.idle_ms + h.unknown_ms <= 60 * MIN), 'no hour has more than an hour');
  });

  it('names the model that did most of a turn, and says when none is reported', async () => {
    const s = await store('models.db');
    const x: Session = { ref: ref(1), provider: 'claude-code', project: null, events: [] };
    const at = (m: number) => local(1, 600 + m);
    x.events = [[at(0), 'prompt_submit'], [at(10), 'agent_stop'], [at(20), 'prompt_submit'], [at(24), 'agent_stop'], [at(30), 'prompt_submit'], [at(31), 'agent_stop']];
    add(s, [x]);
    use(s, x, at(2), 'helper', 10); use(s, x, at(3), 'big', 900); use(s, x, at(22), 'small');
    const r = await s.timeReport();
    assert.deepEqual(r.models.map((m) => [m.model, m.working_ms / MIN, m.turns]), [['big', 10, 1], ['small', 4, 1], [null, 1, 1]]);
    assert.deepEqual((await s.timeReport({ model: 'small' })).total.working_ms, 4 * MIN);
    assert.deepEqual((await s.timeReport({ model: null })).counts.turns, 1);
    assert.deepEqual(r.slowest[0], { session_ref: x.ref, provider: 'claude-code', project: null, model: 'big', at: iso(at(10)), ms: 10 * MIN, title: 'Session 01' });
  });

  it('draws one day session by session, without seams, and nothing for longer periods (D-094)', async () => {
    const s = await store('lanes.db');
    const at = (minutes: number) => local(1, 600 + minutes);
    add(s, [
      { ref: ref(1), provider: 'claude-code', project: 'one', events: [[at(0), 'prompt_submit'], [at(3), 'tool_use_start'], [at(9), 'tool_use_end'], [at(10), 'permission_request'], [at(12), 'tool_use_end'], [at(15), 'agent_stop']] },
      { ref: ref(2), provider: 'codex', project: 'two', events: [[at(5), 'prompt_submit'], [at(20), 'agent_stop'], [at(22), 'prompt_submit'], [at(30), 'agent_stop']] },
      { ref: ref(3), provider: 'codex', project: null, events: [[local(3, 600), 'prompt_submit'], [local(3, 610), 'agent_stop']] },
    ]);
    const day = await s.timeReport({ from: iso(local(1, 0)), to: iso(local(0, 0)) });
    const lane = (n: number) => day.lanes.find((l) => l.session_ref === ref(n));
    const of = (n: number) => lane(n)?.phases.map((p) => `${p.state} ${(p.from - at(0)) / MIN}-${(p.to - at(0)) / MIN}`);
    assert.equal(day.lanes.length, 2);
    assert.deepEqual(of(1), ['working 0-10', 'approval 10-12', 'working 12-15']);
    assert.deepEqual(of(2), ['working 5-20', 'waiting 20-22', 'working 22-30']);
    assert.deepEqual([lane(1)?.title, lane(1)?.project, day.total.overlap_ms / MIN], ['Session 01', 'one', 8]);
    assert.deepEqual((await s.timeReport({ from: iso(local(6, 0)), to: iso(local(0, 0)) })).lanes, []);
  });

  it('notes pauses in the history once each, and shows them as unknown', async () => {
    const s = await store('pauses.db');
    const at = (m: number) => local(1, 600 + m);
    noteRecording(s.vault, true, at(0));
    assert.deepEqual(pauses(s.vault), [], 'recording from the start is no pause');
    noteRecording(s.vault, false, at(12)); noteRecording(s.vault, false, at(14)); noteRecording(s.vault, true, at(18)); noteRecording(s.vault, true, at(19));
    assert.deepEqual(pauses(s.vault), [{ from: iso(at(12)), to: iso(at(18)) }]);
    add(s, [{ ref: ref(1), provider: 'codex', project: null, events: [[at(0), 'prompt_submit'], [at(5), 'agent_stop'], [at(20), 'prompt_submit'], [at(25), 'agent_stop']] }]);
    const { total, not_recording_ms } = await s.timeReport();
    assert.deepEqual([total.working_ms, total.waiting_ms, total.unknown_ms, total.idle_ms, not_recording_ms], [10 * MIN, 9 * MIN, 6 * MIN, 0, 6 * MIN]);
    noteRecording(s.vault, false, at(30));
    assert.deepEqual(pauses(s.vault, at(33)).at(-1), { from: iso(at(30)), to: iso(at(33)) }, 'a pause that goes on lasts until now');
    for (let i = 0; i < 60; i += 1) { noteRecording(s.vault, true, at(40 + 2 * i)); noteRecording(s.vault, false, at(41 + 2 * i)); }
    assert.equal(pauses(s.vault).length, 50);
    s.vault.set('pauses', '{"broken"');
    assert.deepEqual(pauses(s.vault), []);
  });

  it('answers the viewer with the filters of the usage page, and refuses a wrong question or token', async () => {
    const s = await whole;
    const viewer = await startViewer(() => s, 'cd'.repeat(32), () => ({}) as never, () => true, 0, undefined, { gaps: () => gaps });
    assert.ok(viewer !== undefined);
    try {
      const url = new URL(viewer.link);
      const ask = async (query: string, token = url.hash.slice(1)) => { const r = await fetch(`${url.origin}/api/activity${query}`, { headers: { Authorization: `Bearer ${token}` } }); return { status: r.status, body: (await r.json().catch(() => ({}))) as { total: object; session_count: number } }; };
      assert.deepEqual((await ask('')).body.total, look(sessions, gaps).sum);
      assert.deepEqual((await ask(`?from=${dayKey(local(5, 0))}&to=${dayKey(local(5, 0))}&provider=codex`)).body.total, look(sessions.filter((x) => x.provider === 'codex'), gaps, local(5, 0), local(4, 0)).sum);
      for (const bad of ['?from=yesterday', '?from=', '?provider=other', `?model=${'x'.repeat(101)}`]) assert.equal((await ask(bad)).status, 400, bad);
      assert.equal((await ask(`?project=${encodeURIComponent("' OR 1=1 --")}`)).body.session_count, 0);
      assert.equal((await ask('', 'ef'.repeat(32))).status, 401);
      s.deleteAll();
      assert.equal((await ask('')).body.session_count, 0, 'deleted history leaves nothing behind');
    } finally {
      await viewer.close();
    }
  });
});
