/**
 * Activity analytics from observed events (Block 7, D-064). Deterministic and local. Every number is one of:
 * - observed: counted from events the agent reported (tool starts, failures, permission requests, turn ends);
 * - derived: measured between observed events (durations, waits, active spans split at a configurable idle gap).
 * Agent claims (what it says it did, problems it mentions) come from summaries and are labelled as its words.
 * Elapsed or active time is not work done, and a quiet session is not called stuck: only "no event for N minutes".
 */

import { isToolRun, type Provider } from './event.js';
import type { TimelineEvent } from './personal-store.js';

export interface SessionActivity {
  readonly session_ref: string;
  readonly provider: Provider;
  readonly title: string | null;
  readonly project: string | null;
  readonly first_at: string;
  readonly last_at: string;
  /** first to last observed event. */
  readonly duration_ms: number;
  /** Sum of spans of events no more than `idle` apart. */
  readonly active_ms: number;
  readonly active_periods: number;
  /** Turn end → your next prompt or the session's end, if that took at most `AWAY_MS`. */
  readonly waiting_for_you_ms: number;
  /** Permission request → next event, if that took at most `AWAY_MS`. */
  readonly waiting_for_approval_ms: number;
  readonly tools: Readonly<Record<string, number>>;
  readonly tool_failures: number;
  readonly turn_failures: number;
  readonly permission_requests: number;
  /** Runs of 3 or more tool failures with nothing else between. */
  readonly repeated_failure_runs: number;
  readonly turns: number;
  /** Prompts followed by another prompt with no turn end between (observed). */
  readonly unfinished_turns: number;
  /** Set when the last event is a tool start or permission request older than the threshold, and no turn end. */
  readonly no_activity_for_ms: number | null;
}

export interface ActivityInput {
  readonly session_ref: string;
  readonly provider: Provider;
  readonly title: string | null;
  readonly project: string | null;
  readonly events: readonly TimelineEvent[];
}

const ms = (iso: string) => Date.parse(iso);

/** A wait for the person that lasts longer is not counted as one: they were probably away (D-091). */
export const AWAY_MS = 30 * 60_000;

export function analyzeSession(input: ActivityInput, idleMs: number, now: number, quietMs: number): SessionActivity | undefined {
  const events = input.events;
  const first = events[0];
  const last = events.at(-1);
  if (first === undefined || last === undefined) return undefined;
  let active = 0;
  let periods = 1;
  let waitingYou = 0;
  let waitingApproval = 0;
  let toolFailures = 0;
  let turnFailures = 0;
  let permissions = 0;
  let runs = 0;
  let run = 0;
  let turns = 0;
  let unfinished = 0;
  let open = false;
  const tools: Record<string, number> = {};
  for (let i = 0; i < events.length; i += 1) {
    const e = events[i] as TimelineEvent;
    const next = events[i + 1];
    const gap = next === undefined ? 0 : ms(next.at) - ms(e.at);
    if (next !== undefined) {
      if (gap <= idleMs) active += gap;
      else periods += 1;
    }
    if (isToolRun(input.provider, e.type)) tools[e.activity ?? 'other'] = (tools[e.activity ?? 'other'] ?? 0) + 1;
    if (e.type === 'tool_use_failure') {
      toolFailures += 1;
      run += 1;
      if (run === 3) runs += 1;
    } else if (e.type !== 'tool_use_start' && e.type !== 'permission_request') run = 0;
    // A tool start (or its permission request) comes before each failure with real hooks, so only an outcome or another
    // kind of event ends a run; before BUG-05 the start reset it and no run of 3 was ever counted.
    if (e.type === 'agent_turn_failure') turnFailures += 1;
    if (e.type === 'permission_request') {
      permissions += 1;
      if (gap <= AWAY_MS) waitingApproval += gap;
    }
    if (e.type === 'prompt_submit') {
      if (open) unfinished += 1;
      open = true;
      turns += 1;
    }
    if (e.type === 'agent_stop' || e.type === 'agent_turn_failure') {
      open = false;
      // Waiting for you: until the next prompt; a session that ended or went on to other events counts to its next event.
      const after = events.slice(i + 1).find((x) => x.type === 'prompt_submit' || x.type === 'session_end');
      const wait = after === undefined ? 0 : ms(after.at) - ms(e.at);
      if (wait <= AWAY_MS) waitingYou += wait;
    }
  }
  const lastQuiet = (last.type === 'tool_use_start' || last.type === 'permission_request' || last.type === 'prompt_submit') && now - ms(last.at) >= quietMs ? now - ms(last.at) : null;
  return {
    session_ref: input.session_ref,
    provider: input.provider,
    title: input.title,
    project: input.project,
    first_at: first.at,
    last_at: last.at,
    duration_ms: ms(last.at) - ms(first.at),
    active_ms: active,
    active_periods: periods,
    waiting_for_you_ms: waitingYou,
    waiting_for_approval_ms: waitingApproval,
    tools,
    tool_failures: toolFailures,
    turn_failures: turnFailures,
    permission_requests: permissions,
    repeated_failure_runs: runs,
    turns,
    unfinished_turns: unfinished,
    no_activity_for_ms: lastQuiet,
  };
}

export interface ActivityReport {
  readonly days: number;
  readonly idle_minutes: number;
  readonly quiet_minutes: number;
  readonly totals: {
    readonly sessions: number;
    readonly turns: number;
    readonly active_ms: number;
    readonly waiting_for_you_ms: number;
    readonly waiting_for_approval_ms: number;
    readonly tools: Readonly<Record<string, number>>;
    readonly tool_failures: number;
    readonly turn_failures: number;
    readonly repeated_failure_runs: number;
    readonly unfinished_turns: number;
  };
  /** Local day → sessions with events that day, events, active ms. */
  readonly daily: readonly { readonly day: string; readonly sessions: number; readonly events: number; readonly active_ms: number }[];
  readonly projects: readonly { readonly project: string | null; readonly sessions: number; readonly turns: number; readonly active_ms: number; readonly tool_failures: number }[];
  readonly sessions: readonly SessionActivity[];
}

export const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** The local days of the last `days` days, oldest first, with what was found for each; days outside the window are kept. */
function windowDays<T>(now: number, days: number, found: ReadonlyMap<string, T>): [string, T | undefined][] {
  const keys = new Set<string>();
  const today = new Date(now);
  for (let i = Math.max(1, Math.min(days, 366)) - 1; i >= 0; i -= 1) keys.add(localDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i, 12).toISOString()));
  for (const k of found.keys()) keys.add(k);
  return [...keys].sort().map((k) => [k, found.get(k)]);
}

export function activityReport(inputs: readonly ActivityInput[], options: { days: number; idleMinutes: number; quietMinutes: number; now?: number }): ActivityReport {
  const now = options.now ?? Date.now();
  const idle = options.idleMinutes * 60_000;
  const sessions = inputs.map((i) => analyzeSession(i, idle, now, options.quietMinutes * 60_000)).filter((s): s is SessionActivity => s !== undefined);
  const tools: Record<string, number> = {};
  for (const s of sessions) for (const [k, n] of Object.entries(s.tools)) tools[k] = (tools[k] ?? 0) + n;
  const sum = (f: (s: SessionActivity) => number) => sessions.reduce((a, s) => a + f(s), 0);
  const daily = new Map<string, { sessions: Set<string>; events: number; active: number }>();
  for (const input of inputs) {
    const ev = input.events;
    for (let i = 0; i < ev.length; i += 1) {
      const e = ev[i] as TimelineEvent;
      const day = localDay(e.at);
      const d = daily.get(day) ?? daily.set(day, { sessions: new Set(), events: 0, active: 0 }).get(day);
      if (d === undefined) continue;
      d.sessions.add(input.session_ref);
      d.events += 1;
      const next = ev[i + 1];
      if (next !== undefined) {
        const gap = ms(next.at) - ms(e.at);
        if (gap <= idle) d.active += gap;
      }
    }
  }
  const projects = new Map<string | null, { sessions: number; turns: number; active: number; failures: number }>();
  for (const s of sessions) {
    const p = projects.get(s.project) ?? projects.set(s.project, { sessions: 0, turns: 0, active: 0, failures: 0 }).get(s.project);
    if (p === undefined) continue;
    p.sessions += 1;
    p.turns += s.turns;
    p.active += s.active_ms;
    p.failures += s.tool_failures + s.turn_failures;
  }
  return {
    days: options.days,
    idle_minutes: options.idleMinutes,
    quiet_minutes: options.quietMinutes,
    totals: {
      sessions: sessions.length,
      turns: sum((s) => s.turns),
      active_ms: sum((s) => s.active_ms),
      waiting_for_you_ms: sum((s) => s.waiting_for_you_ms),
      waiting_for_approval_ms: sum((s) => s.waiting_for_approval_ms),
      tools,
      tool_failures: sum((s) => s.tool_failures),
      turn_failures: sum((s) => s.turn_failures),
      repeated_failure_runs: sum((s) => s.repeated_failure_runs),
      unfinished_turns: sum((s) => s.unfinished_turns),
    },
    // Every day of the window, quiet ones as zero, so the chart's spacing is time (BUG-06: quiet days were left out).
    daily: windowDays(now, options.days, daily).map(([day, d]) => ({ day, sessions: d?.sessions.size ?? 0, events: d?.events ?? 0, active_ms: d?.active ?? 0 })),
    projects: [...projects.entries()].map(([project, p]) => ({ project, sessions: p.sessions, turns: p.turns, active_ms: p.active, tool_failures: p.failures })).sort((a, b) => b.active_ms - a.active_ms),
    sessions: sessions.sort((a, b) => b.last_at.localeCompare(a.last_at)),
  };
}
