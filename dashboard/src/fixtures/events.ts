/**
 * Synthetic normalized events (schema v1) for the dashboard fixtures. Deterministic: identifiers come from a
 * seeded generator, times from fixed offsets before `REFERENCE_TIME`. No real session, prompt, path or other
 * captured data is used. `responses.json` is derived from these events by the server's own state engine and
 * API code (`npm run fixtures`; checked by `contract.test.ts`).
 */

import type { EventType, Provider } from '../api/types.ts';

export interface FixtureEvent {
  readonly schema_version: 1;
  readonly event_id: string;
  readonly provider: Provider;
  readonly session_ref: string;
  readonly event_type: EventType;
  readonly observed_at: string;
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

/** One session: `steps` are [seconds before REFERENCE_TIME, event type]. */
function session(seed: number, steps: readonly (readonly [number, EventType])[]): FixtureEvent[] {
  const random = generator(seed);
  const ref = hex(random, 64);
  return steps.map(([secondsBefore, type]) => ({
    schema_version: 1,
    event_id: uuid(random),
    provider: 'claude-code',
    session_ref: ref,
    event_type: type,
    observed_at: new Date(reference - secondsBefore * 1000).toISOString(),
  }));
}

/** `count` tool calls, each a start and an end `gap` seconds apart, from `from` seconds before now. */
function tools(from: number, count: number, gap = 6): (readonly [number, EventType])[] {
  const steps: (readonly [number, EventType])[] = [];
  for (let i = 0; i < count; i++) {
    steps.push([from - i * gap * 2, 'tool_use_start'], [from - i * gap * 2 - gap, 'tool_use_end']);
  }
  return steps;
}

export const FIXTURE_EVENTS: readonly FixtureEvent[] = [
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
];
