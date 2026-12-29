/**
 * Where time went (D-091), calculated from the times of the events the agents reported. Local, never stored, never sent.
 *
 * A turn runs from a prompt until the agent stops: that is work, apart from the waits for an approval. After the turn the
 * session waits for the person. A wait longer than `AWAY_MS` is not counted as one. Sessions overlap, so totals are
 * clock time: each moment counts once, as the first of work, approval, waiting that any session is in. What is left between
 * a day's first and last activity is idle. Times when A2A was not recording are unknown, whatever the events around them say.
 * It says how long things took, not whether anything was achieved.
 */

import type { StatementSync } from 'node:sqlite';
import { setImmediate as pause } from 'node:timers/promises';

import { isToolRun, type Provider } from './event.js';
import { analyzeSession, AWAY_MS } from './personal-activity.js';
import type { PersonalStore, TimelineEvent } from './personal-store.js';
import { localDay, monday, type UsageFilter } from './usage-report.js';

type Query = (sql: string) => StatementSync;
/** A turn that never ended: the time after its last event counts as work only up to this long. */
const STILL_MS = 5 * 60_000;
/** A session without an event for this long, in the middle of a turn, is marked in the list. */
const QUIET_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
const SLICE = 1000;
/** The model of a request belongs to the turn it was reported in, or shortly after. */
const LATE_MS = 5_000;

export interface Span {
  readonly from: string;
  readonly to: string;
}
type State = 'working' | 'approval' | 'waiting';
interface Phase {
  readonly state: State;
  readonly from: number;
  readonly to: number;
}
/** A turn with the wait that followed it. The first one of a session holds what came before any prompt. */
export interface Chunk {
  readonly events: TimelineEvent[];
  readonly phases: Phase[];
  /** Only a turn that began with a prompt and ended. `ms`: its work, without the waits for approvals. */
  turn?: { readonly from: number; readonly to: number; readonly ms: number };
}

const isStop = (type: string) => type === 'agent_stop' || type === 'agent_turn_failure';

/** One session's events, in order of time, as turns and what the session was doing. */
export function chunksOf(events: readonly TimelineEvent[], now: number): Chunk[] {
  let chunk: Chunk = { events: [], phases: [] };
  const chunks = [chunk];
  let open = false;
  let started: number | undefined;
  let since = 0;
  let approval = false;
  let ended: number | undefined;
  /** The time from the turn's last event until `to`; `sure`: the turn was still going then. */
  const pass = (to: number, sure: boolean) => {
    const length = to - since;
    if (length > 0 && length <= (approval ? AWAY_MS : sure ? Infinity : STILL_MS)) chunk.phases.push({ state: approval ? 'approval' : 'working', from: since, to });
  };
  for (const e of events) {
    const at = Date.parse(e.at);
    if (e.type === 'not_kept') {
      // What happened until the next event is not known: neither work nor a wait.
      [open, started, ended, approval] = [false, undefined, undefined, false];
      continue;
    }
    const over = e.type === 'session_end' || e.type === 'agent_exit';
    const goes = e.type === 'prompt_submit' || e.type === 'tool_use_start' || e.type === 'permission_request';
    if (ended !== undefined && (goes || over)) {
      if (at > ended && at - ended <= AWAY_MS) chunk.phases.push({ state: 'waiting', from: ended, to: at });
      ended = undefined;
    }
    if (e.type === 'prompt_submit') {
      if (open) pass(at, false);
      chunks.push((chunk = { events: [], phases: [] }));
      [open, started] = [true, at];
    } else if (open) {
      pass(at, !over);
      if (over || isStop(e.type)) open = false;
      if (isStop(e.type)) {
        ended = at;
        if (started !== undefined) chunk.turn = { from: started, to: at, ms: chunk.phases.reduce((a, p) => a + (p.state === 'working' ? p.to - p.from : 0), 0) };
      }
      if (!open) started = undefined;
    } else if (goes) open = true; // It goes on by itself, for example when a command in the background ended.
    else if (isStop(e.type)) ended ??= at;
    since = at;
    approval = e.type === 'permission_request';
    chunk.events.push(e);
  }
  if (open && !approval) pass(now, false);
  return chunks;
}

export interface ClockTimes {
  /** At least one agent was in a turn. */
  working_ms: number;
  /** Part of `working_ms`: two or more sessions were. */
  overlap_ms: number;
  approval_ms: number;
  waiting_ms: number;
  /** The rest between the first and the last activity of each day. */
  idle_ms: number;
  /** A2A was not recording. */
  unknown_ms: number;
}
const nothing = (): ClockTimes => ({ working_ms: 0, overlap_ms: 0, approval_ms: 0, waiting_ms: 0, idle_ms: 0, unknown_ms: 0 });
interface Gap {
  readonly from: number;
  readonly to: number;
}

/** Clock time of the phases of many sessions; `slot` names the part of the chart that a moment belongs to. */
export async function clock(phases: readonly Phase[], gaps: readonly Gap[], slot?: { readonly hourly: boolean; readonly name: (at: Date) => string }): Promise<{ total: ClockTimes; slots: Map<string, ClockTimes> }> {
  const total = nothing();
  const slots = new Map<string, ClockTimes>();
  const days = new Map<number, Phase[]>();
  for (const p of phases) {
    for (let from = p.from; from < p.to; ) {
      const d = new Date(from);
      const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const to = Math.min(p.to, new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime());
      const list = days.get(day);
      if (list === undefined) days.set(day, [{ ...p, from, to }]);
      else list.push({ ...p, from, to });
      from = to;
    }
  }
  const add = (from: number, to: number, key: keyof ClockTimes) => {
    total[key] += to - from;
    if (slot === undefined) return;
    for (let at = from; at < to; ) {
      const d = new Date(at);
      const end = slot.hourly ? Math.min(to, new Date(at).setMinutes(60, 0, 0)) : to;
      const name = slot.name(d);
      const sums = slots.get(name) ?? slots.set(name, nothing()).get(name);
      if (sums !== undefined) sums[key] += end - at;
      at = end;
    }
  };
  let seen = 0;
  for (const list of days.values()) {
    if ((seen += list.length) > SLICE) {
      seen = 0;
      await pause();
    }
    const first = list.reduce((a, p) => Math.min(a, p.from), Infinity);
    const last = list.reduce((a, p) => Math.max(a, p.to), 0);
    const steps: [number, State | 'unknown', number][] = [];
    for (const p of list) steps.push([p.from, p.state, 1], [p.to, p.state, -1]);
    for (const g of gaps) if (g.from < last && g.to > first) steps.push([Math.max(first, g.from), 'unknown', 1], [Math.min(last, g.to), 'unknown', -1]);
    steps.sort((a, b) => a[0] - b[0]);
    const active = { working: 0, approval: 0, waiting: 0, unknown: 0 };
    let at = first;
    for (const [time, state, change] of steps) {
      if (time > at) {
        add(at, time, active.unknown > 0 ? 'unknown_ms' : active.working > 0 ? 'working_ms' : active.approval > 0 ? 'approval_ms' : active.waiting > 0 ? 'waiting_ms' : 'idle_ms');
        if (active.unknown === 0 && active.working > 1) add(at, time, 'overlap_ms');
        at = time;
      }
      active[state] += change;
    }
  }
  return { total, slots };
}

export interface TimeRow {
  readonly working_ms: number;
  readonly approval_ms: number;
  readonly waiting_ms: number;
  /** Turns whose length is known, and their median and longest work; null without any. */
  readonly turns: number;
  readonly typical_ms: number | null;
  readonly slowest_ms: number | null;
  readonly tool_runs: number;
  readonly failures: number;
  readonly sessions: number;
}

export interface TimeReport {
  readonly bucket: 'hour' | 'day' | 'week';
  readonly total: ClockTimes;
  readonly series: readonly ({ readonly at: string } & ClockTimes)[];
  readonly counts: Omit<TimeRow, 'working_ms' | 'approval_ms' | 'waiting_ms'> & {
    readonly prompts: number;
    /** Prompts whose turn has no known length: it did not end, or A2A was not recording during it. */
    readonly unmeasured: number;
    readonly mid_turn_prompts: number;
    readonly tools: Readonly<Record<string, number>>;
    readonly tool_failures: number;
    readonly turn_failures: number;
    readonly repeated_failure_runs: number;
  };
  readonly slowest: readonly { readonly session_ref: string; readonly provider: Provider; readonly title: string | null; readonly project: string | null; readonly model: string | null; readonly at: string; readonly ms: number }[];
  readonly providers: readonly ({ readonly provider: Provider } & TimeRow)[];
  readonly models: readonly ({ readonly provider: Provider; readonly model: string | null } & TimeRow)[];
  readonly projects: readonly ({ readonly project: string | null } & TimeRow)[];
  /** The 200 with the most work. */
  readonly sessions: readonly ({ readonly session_ref: string; readonly provider: Provider; readonly project: string | null; readonly title: string | null; readonly last_at: string; readonly repeated_failure_runs: number; readonly no_activity_for_ms: number | null } & TimeRow)[];
  readonly session_count: number;
  /** One day only: when each of at most 60 sessions did what, for the picture of parallel activity (D-094). */
  readonly lanes: readonly { readonly session_ref: string; readonly provider: Provider; readonly project: string | null; readonly title: string | null; readonly phases: readonly Phase[] }[];
  /** All the time in the period without recording, also outside the hours of activity. */
  readonly not_recording_ms: number;
  readonly choices: { readonly models: readonly { readonly provider: Provider; readonly model: string | null }[]; readonly projects: readonly (string | null)[] };
}

interface Part {
  readonly session_ref: string;
  readonly provider: Provider;
  readonly project: string | null;
  readonly model: string | null;
  readonly phases: readonly Phase[];
  /** A turn that ended in the period; `ms` null: its length is not known. */
  readonly turn: { readonly to: number; readonly ms: number | null } | undefined;
  readonly events: readonly TimelineEvent[];
}

/** Phases of one session without the seams between its events. */
function joined(phases: readonly Phase[]): Phase[] {
  const out: Phase[] = [];
  for (const p of phases) {
    const last = out.at(-1);
    if (last !== undefined && last.state === p.state && last.to === p.from) out[out.length - 1] = { ...last, to: p.to };
    else out.push(p);
  }
  return out;
}

async function row(parts: readonly Part[], gaps: readonly Gap[]): Promise<TimeRow> {
  const { total } = await clock(parts.flatMap((p) => p.phases), gaps);
  const lengths = parts.flatMap((p) => (p.turn === undefined || p.turn.ms === null ? [] : [p.turn.ms])).sort((a, b) => a - b);
  let [tools, failures] = [0, 0];
  for (const p of parts) {
    for (const e of p.events) {
      if (isToolRun(p.provider, e.type)) tools += 1;
      if (e.type === 'tool_use_failure' || e.type === 'agent_turn_failure') failures += 1;
    }
  }
  return {
    working_ms: total.working_ms, approval_ms: total.approval_ms, waiting_ms: total.waiting_ms,
    turns: lengths.length,
    typical_ms: lengths.length === 0 ? null : ((lengths[Math.floor(lengths.length / 2)] as number) + (lengths[Math.floor((lengths.length - 1) / 2)] as number)) / 2,
    slowest_ms: lengths.at(-1) ?? null,
    tool_runs: tools, failures,
    sessions: new Set(parts.map((p) => p.session_ref)).size,
  };
}

async function by<K extends 'provider' | 'model' | 'project' | 'session_ref'>(parts: readonly Part[], keys: readonly K[], gaps: readonly Gap[]): Promise<{ parts: Part[]; row: Pick<Part, K> & TimeRow }[]> {
  const groups = new Map<string, Part[]>();
  for (const part of parts) {
    const id = JSON.stringify(keys.map((k) => part[k]));
    const group = groups.get(id);
    if (group === undefined) groups.set(id, [part]);
    else group.push(part);
  }
  const out: { parts: Part[]; row: Pick<Part, K> & TimeRow }[] = [];
  let seen = 0;
  for (const group of groups.values()) {
    if ((seen += group.length) > SLICE) {
      seen = 0;
      await pause();
    }
    out.push({ parts: group, row: { ...(Object.fromEntries(keys.map((k) => [k, (group[0] as Part)[k]])) as Pick<Part, K>), ...(await row(group, gaps)) } });
  }
  return out.sort((a, b) => b.row.working_ms - a.row.working_ms);
}

/** Every session's events in the period, the day before and the day after, in order of time: a turn or a wait may begin or end there. */
async function eventsOf(q: Query, from: string, to: string): Promise<Map<string, TimelineEvent[]>> {
  const out = new Map<string, TimelineEvent[]>();
  const start = from === '' ? '' : new Date(Date.parse(from) - DAY_MS).toISOString();
  const end = to === '\uffff' ? to : new Date(Date.parse(to) + DAY_MS).toISOString();
  for (let [at, id] = [start, 0]; ; await pause()) {
    const rows = q('SELECT id, session_ref, at, type, activity FROM timeline WHERE (at, id) > (?, ?) AND at < ? ORDER BY at, id LIMIT ?').all(at, id, end, SLICE) as unknown as (TimelineEvent & { id: number; session_ref: string })[];
    for (const r of rows) {
      const list = out.get(r.session_ref);
      const event = { at: r.at, type: r.type, activity: r.activity };
      if (list === undefined) out.set(r.session_ref, [event]);
      else list.push(event);
    }
    const last = rows.at(-1);
    if (last === undefined || rows.length < SLICE) return out;
    [at, id] = [last.at, last.id];
  }
}

/** When which model was used, by session: from the usage the agents export, and from Antigravity's hooks. */
async function modelsOf(q: Query): Promise<Map<string, { readonly at: number; readonly model: string; readonly weight: number }[]>> {
  const out = new Map<string, { at: number; model: string; weight: number }[]>();
  const add = (r: { session_ref: string; at: string; model: string; weight: number }) => {
    const one = { at: Date.parse(r.at), model: r.model, weight: r.weight };
    const list = out.get(r.session_ref);
    if (list === undefined) out.set(r.session_ref, [one]);
    else list.push(one);
  };
  for (const r of q('SELECT session_ref, prompt_at AS at, model, 0 AS weight FROM turns WHERE model IS NOT NULL AND prompt_at IS NOT NULL').all() as never[]) add(r);
  for (let id = 0; ; await pause()) {
    const rows = q('SELECT id, session_ref, at, model, coalesce(input, 0) + coalesce(cache_read, 0) + coalesce(cache_write, 0) + coalesce(output, 0) AS weight FROM usage WHERE id > ? ORDER BY id LIMIT ?').all(id, SLICE) as unknown as { id: number; session_ref: string; at: string; model: string | null; weight: number }[];
    for (const r of rows) if (r.model !== null) add({ ...r, model: r.model });
    const last = rows.at(-1);
    if (last === undefined || rows.length < SLICE) return out;
    id = last.id;
  }
}

export async function reportTime(q: Query, store: Pick<PersonalStore, 'conversationInfo'>, filter: UsageFilter, notRecording: readonly Span[] = [], now = Date.now()): Promise<TimeReport> {
  const { from = '', to = '\uffff', provider, model, project } = filter;
  const [start, until] = [from === '' ? 0 : Date.parse(from), to === '\uffff' ? Infinity : Date.parse(to)];
  const end = Math.min(now, until);
  const gaps: { from: number; to: number }[] = [];
  for (const g of notRecording.map((s) => ({ from: Math.max(start, Date.parse(s.from)), to: Math.min(end, Date.parse(s.to)) })).sort((a, b) => a.from - b.from)) {
    const before = gaps.at(-1);
    if (before !== undefined && g.from <= before.to) before.to = Math.max(before.to, g.to);
    else if (g.to > g.from) gaps.push(g);
  }
  const known = new Map((q('SELECT session_ref, provider, COALESCE(custom_project, project) AS project FROM conversations').all() as { session_ref: string; provider: Provider; project: string | null }[]).map((c) => [c.session_ref, c]));
  const models = await modelsOf(q);
  const choices = new Map<string, { provider: Provider; model: string | null }>();
  const parts: Part[] = [];
  let unmeasured = 0;
  let seen = 0;
  for (const [session_ref, events] of await eventsOf(q, from, to)) {
    const c = known.get(session_ref);
    if (c === undefined) continue;
    if ((seen += events.length) > SLICE) {
      seen = 0;
      await pause();
    }
    const used = (models.get(session_ref) ?? []).sort((a, b) => a.at - b.at);
    let next = 0;
    for (const chunk of chunksOf(events, now)) {
      const [first, final] = [chunk.events[0], chunk.events.at(-1)];
      if (first === undefined || final === undefined) continue;
      const [begins, ends] = [Date.parse(first.at), (chunk.turn?.to ?? Date.parse(final.at)) + LATE_MS];
      const weights = new Map<string, number>();
      while ((used[next]?.at ?? Infinity) < begins - LATE_MS) next += 1;
      for (let i = next, u = used[i]; u !== undefined && u.at <= ends; u = used[(i += 1)]) weights.set(u.model, (weights.get(u.model) ?? 0) + u.weight);
      // The model that did most of the turn, not one a helper used; without a report, unknown.
      const main = [...weights].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      const phases = chunk.phases.map((p) => ({ ...p, from: Math.max(p.from, start), to: Math.min(p.to, end) })).filter((p) => p.to > p.from);
      const inside = chunk.events.filter((e) => e.at >= from && e.at < to);
      if (phases.length === 0 && inside.length === 0) continue;
      choices.set(`${c.provider}|${main ?? '\0'}`, { provider: c.provider, model: main });
      if ((provider !== undefined && c.provider !== provider) || (project !== undefined && c.project !== project) || (model !== undefined && main !== model)) continue;
      const { turn } = chunk;
      const cut = turn !== undefined && gaps.some((g) => g.from < turn.to && g.to > turn.from);
      parts.push({ session_ref, provider: c.provider, project: c.project, model: main, phases, events: inside, turn: turn === undefined || turn.to < start || turn.to >= until ? undefined : { to: turn.to, ms: cut ? null : turn.ms } });
      if (first.type === 'prompt_submit' && begins >= start && begins < until && (turn === undefined || cut)) unmeasured += 1;
    }
  }
  const earliest = from === '' ? parts.reduce((a, p) => Math.min(a, p.phases[0]?.from ?? Infinity), Infinity) : start;
  const days = Number.isFinite(earliest) ? (end - earliest) / DAY_MS : 0;
  // 25 hours: a day on which the clock is set back.
  const bucket = from !== '' && days <= 25 / 24 ? 'hour' : days <= 93 ? 'day' : 'week';
  const name = (at: Date) => (bucket === 'hour' ? `${localDay(at)} ${String(at.getHours()).padStart(2, '0')}` : bucket === 'day' ? localDay(at) : monday(localDay(at)));
  const { total, slots } = await clock(parts.flatMap((p) => p.phases), gaps, { hourly: bucket === 'hour', name });
  const { working_ms: _w, approval_ms: _a, waiting_ms: _y, ...counts } = await row(parts, gaps);

  const tools: Record<string, number> = {};
  const more = { prompts: 0, mid_turn_prompts: 0, tool_failures: 0, turn_failures: 0, repeated_failure_runs: 0 };
  const sessions: TimeReport['sessions'][number][] = [];
  const lanes: TimeReport['lanes'][number][] = [];
  const grouped = await by(parts, ['session_ref', 'provider', 'project'], gaps);
  for (const [i, group] of grouped.entries()) {
    if (i % 20 === 0) await pause();
    const { row: r } = group;
    const s = analyzeSession({ session_ref: r.session_ref, provider: r.provider, title: null, project: r.project, events: group.parts.flatMap((p) => p.events) }, STILL_MS, now, QUIET_MS);
    if (s !== undefined) {
      for (const [k, n] of Object.entries(s.tools)) tools[k] = (tools[k] ?? 0) + n;
      more.prompts += s.turns;
      more.mid_turn_prompts += s.unfinished_turns;
      more.tool_failures += s.tool_failures;
      more.turn_failures += s.turn_failures;
      more.repeated_failure_runs += s.repeated_failure_runs;
    }
    if (sessions.length >= 200) continue;
    const c = store.conversationInfo(r.session_ref);
    const phases = joined(group.parts.flatMap((p) => p.phases));
    if (bucket === 'hour' && c !== undefined && phases.length > 0 && lanes.length < 60) lanes.push({ session_ref: r.session_ref, provider: r.provider, project: r.project, title: c.title, phases });
    if (c !== undefined) sessions.push({ ...r, title: c.title, last_at: c.last_at, repeated_failure_runs: s?.repeated_failure_runs ?? 0, no_activity_for_ms: until > now ? (s?.no_activity_for_ms ?? null) : null });
  }
  const slowest = parts.flatMap((p) => (p.turn === undefined || p.turn.ms === null ? [] : [{ session_ref: p.session_ref, provider: p.provider, project: p.project, model: p.model, at: new Date(p.turn.to).toISOString(), ms: p.turn.ms }])).sort((a, b) => b.ms - a.ms).slice(0, 10);
  const only = async <K extends 'provider' | 'model' | 'project'>(keys: readonly K[]) => (await by(parts, keys, gaps)).map((g) => g.row);
  return {
    bucket, total,
    series: [...slots].map(([at, sums]) => ({ at, ...sums })).sort((a, b) => a.at.localeCompare(b.at)),
    counts: { ...counts, ...more, unmeasured, tools },
    slowest: slowest.map((t) => ({ ...t, title: store.conversationInfo(t.session_ref)?.title ?? null })),
    providers: await only(['provider']), models: await only(['provider', 'model']), projects: await only(['project']),
    sessions, session_count: grouped.length, lanes,
    not_recording_ms: gaps.reduce((a, g) => a + g.to - g.from, 0),
    choices: { models: [...choices.values()].sort((x, y) => (x.model ?? '').localeCompare(y.model ?? '')), projects: [...new Set([...known.values()].map((c) => c.project))].sort((x, y) => (x ?? '').localeCompare(y ?? '')) },
  };
}

/** When the person had recording paused or turned off; kept in the encrypted history, the last 50. */
const VAULT_NAME = 'pauses';
type Vault = PersonalStore['vault'];
const stored = (vault: Vault): { from: string; to: string | null }[] => {
  try {
    const value = JSON.parse(vault.get(VAULT_NAME) ?? '[]') as unknown;
    return Array.isArray(value) ? value.filter((p) => !Number.isNaN(Date.parse(p?.from)) && (p.to === null || !Number.isNaN(Date.parse(p.to)))) : [];
  } catch {
    return [];
  }
};
export const pauses = (vault: Vault, now = Date.now()): Span[] => stored(vault).map((p) => ({ from: p.from, to: p.to ?? new Date(now).toISOString() }));
/** Notes that recording is on or off from now on; the same again changes nothing. */
export function noteRecording(vault: Vault, on: boolean, now = Date.now()): void {
  const list = stored(vault);
  const last = list.at(-1);
  const at = new Date(now).toISOString();
  if (on && last?.to === null) last.to = at;
  else if (!on && last?.to !== null) list.push({ from: at, to: null });
  else return;
  vault.set(VAULT_NAME, JSON.stringify(list.slice(-50)));
}
