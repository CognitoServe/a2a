/**
 * Synthetic normalized events (schema v1) for the dashboard fixtures. Deterministic: identifiers come from a
 * seeded generator, times from fixed offsets before `REFERENCE_TIME`. No real session, prompt, path or other
 * captured data is used. `responses.json` is derived from these events by the server's own state engine and
 * API code (`npm run fixtures`; checked by `contract.test.ts`).
 */

import type { Activity, DeviceHealth, EventType, Provider } from '../api/types.ts';

export interface FixtureEvent {
  readonly schema_version: 1;
  readonly event_id: string;
  readonly provider: Provider;
  readonly session_ref: string;
  readonly event_type: EventType;
  readonly observed_at: string;
  /** Level 1 activity category of tool and permission events (D-045). */
  readonly activity?: Activity;
  /** Server receipt time: 0.3 s after `observed_at` unless a step gives a delay. */
  readonly received_at: string;
}

/** The instant the fixtures describe as "now"; the fixture API shifts every timestamp relative to it. */
export const REFERENCE_TIME = '2026-12-20T09:40:00.000Z';

/** mulberry32: a small deterministic generator, so fixture identifiers never change between runs. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hex(random: () => number, length: number): string {
  let text = '';
  for (let i = 0; i < length; i++) {
    text += Math.floor(random() * 16).toString(16);
  }
  return text;
}

function uuid(random: () => number): string {
  const h = hex(random, 32);
  const variant = '89ab'[Math.floor(random() * 4)] ?? '8';
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const reference = Date.parse(REFERENCE_TIME);

/** One session: `steps` are [seconds before REFERENCE_TIME, event type, optional receipt delay in seconds]. */
function session(seed: number, steps: readonly (readonly [number, EventType, number?])[], provider: Provider = 'claude-code'): FixtureEvent[] {
  const random = generator(seed);
  const ref = hex(random, 64);
  let tool = 0;
  let activity: Activity = 'read';
  return steps.map(([secondsBefore, type, delay = 0.3]) => {
    // Tool calls cycle through categories; a call's end, failure or permission request shares its start's category.
    if (type === 'tool_use_start') activity = CYCLE[(seed + tool++) % CYCLE.length] ?? 'other';
    const tooled = type === 'tool_use_start' || type === 'tool_use_end' || type === 'tool_use_failure' || type === 'permission_request';
    return {
      schema_version: 1,
      event_id: uuid(random),
      provider,
      session_ref: ref,
      event_type: type,
      observed_at: new Date(reference - secondsBefore * 1000).toISOString(),
      ...(tooled ? { activity } : {}),
      received_at: new Date(reference - (secondsBefore - delay) * 1000).toISOString(),
    };
  });
}

const CYCLE: readonly Activity[] = ['read', 'search', 'edit', 'command', 'create', 'read', 'web', 'edit', 'other', 'delegate'];

/** `count` tool calls, each a start and an end `gap` seconds apart, from `from` seconds before now. */
function tools(from: number, count: number, gap = 6): (readonly [number, EventType])[] {
  const steps: (readonly [number, EventType])[] = [];
  for (let i = 0; i < count; i++) {
    steps.push([from - i * gap * 2, 'tool_use_start'], [from - i * gap * 2 - gap, 'tool_use_end']);
  }
  return steps;
}

// Lost contact: working, then its reporter fell silent 5 minutes ago (after one earlier, restored gap).
const lost = session(113, [[900, 'session_start'], [890, 'prompt_submit'], ...tools(880, 3), [700, 'prompt_submit', 0.3], ...tools(690, 2), [300, 'tool_use_start']]);
export const LOST_REF = lost[0]?.session_ref ?? '';

export const FIXTURE_EVENTS: readonly FixtureEvent[] = [
  ...lost,
  // Needs approval: a tool call waiting for a permission decision.
  ...session(101, [[540, 'session_start'], [530, 'prompt_submit'], ...tools(520, 4), [470, 'tool_use_start'], [469, 'permission_request']]),
  // Needs approval, waiting longer.
  ...session(102, [[1260, 'session_start'], [1250, 'prompt_submit'], ...tools(1240, 2), [1200, 'tool_use_start'], [1199, 'permission_request']]),
  // Failed: the turn ended with an API error after a tool failure.
  ...session(103, [[900, 'session_start'], [890, 'prompt_submit'], ...tools(880, 2), [850, 'tool_use_start'], [845, 'tool_use_failure'], [420, 'agent_turn_failure']]),
  // Working, long-running: several turns (more than one timeline page).
  ...session(104, [
    [2100, 'session_start'],
    [2090, 'prompt_submit'],
    ...tools(2080, 10),
    [1950, 'agent_stop'],
    [1500, 'prompt_submit'],
    ...tools(1490, 12, 8),
    [1290, 'agent_stop'],
    [300, 'prompt_submit'],
    ...tools(290, 6),
    [10, 'tool_use_start'],
  ]),
  // Working, but the session start was not observed.
  ...session(105, [[180, 'prompt_submit'], ...tools(170, 3), [30, 'tool_use_start']]),
  // Working, just started.
  ...session(106, [[95, 'session_start'], [90, 'prompt_submit'], [60, 'tool_use_start']]),
  // Your turn: finished responding a while ago.
  ...session(107, [[1800, 'session_start'], [1790, 'prompt_submit'], ...tools(1780, 5), [660, 'agent_stop']]),
  // Your turn: finished recently; one tool call failed inside the turn (not an agent failure).
  ...session(108, [[360, 'session_start'], [350, 'prompt_submit'], [340, 'tool_use_start'], [335, 'tool_use_failure'], ...tools(330, 2), [240, 'agent_stop']]),
  // Ended.
  ...session(109, [[3600, 'session_start'], [3590, 'prompt_submit'], ...tools(3580, 3), [3500, 'agent_stop'], [2280, 'session_end']]),
  // Ended earlier.
  ...session(110, [[5100, 'session_start'], [5090, 'prompt_submit'], [5050, 'agent_stop'], [4200, 'session_end']]),
  // Ended the previous day (UTC 18:23–18:40, across midnight in UTC+05:30); one event delivered 75 s late (queued
  // during a server outage).
  ...session(111, [[55000, 'session_start'], [54990, 'prompt_submit'], ...tools(54980, 2), [54300, 'agent_stop', 75], [54000, 'session_end'], [53950, 'tool_use_end']]),
  // Your turn with history notes: a late tool event after the turn ended, then a turn whose prompt was not observed.
  ...session(112, [[700, 'session_start'], [690, 'prompt_submit'], [600, 'agent_stop'], [595, 'tool_use_end'], [500, 'agent_stop']]),
  // Idle (Level 1): open, no instruction yet.
  ...session(114, [[120, 'session_start']]),
  // Codex, working: running a command.
  ...session(115, [[400, 'session_start'], [390, 'prompt_submit'], ...tools(380, 2), [40, 'tool_use_start']], 'codex'),
];

/** Names the fixture user gave sessions (D-047): the long-running working one. */
export const FIXTURE_NAMES: ReadonlyMap<string, string> = new Map([[FIXTURE_EVENTS.find((e) => e.observed_at === new Date(reference - 2_100_000).toISOString())?.session_ref ?? '', 'Billing service refactor']]);

/** One device of the fixture user: 5 Claude Code processes counted, 1 Codex (D-048). */
export const FIXTURE_DEVICES: readonly DeviceHealth[] = [
  { reporter_id: '0b9d5f4e-2c7a-4e1b-9a3f-6d8c1e2f3a4b', device: null, last_seen_at: new Date(reference - 10_000).toISOString(), claude_code_processes: 9, codex_processes: 1, processes_at: new Date(reference - 25_000).toISOString(), claude_code_monitored: 8, codex_monitored: 1 },
];

const at = (secondsBefore: number) => new Date(reference - secondsBefore * 1000).toISOString();

/** Latest heartbeat of each session's reporter (server clock): 10 s ago, except the lost-contact session's. */
export const FIXTURE_REPORTER_SEEN: ReadonlyMap<string, string> = new Map(
  [...new Set(FIXTURE_EVENTS.map((e) => e.session_ref))].map((ref) => [ref, ref === LOST_REF ? at(299) : at(10)]),
);

/** Stored contact gaps per session's reporter. */
export const FIXTURE_CONTACT_GAPS: Readonly<Record<string, readonly { lost_at: string; restored_at: string }[]>> = {
  [LOST_REF]: [{ lost_at: at(820), restored_at: at(720) }],
};
