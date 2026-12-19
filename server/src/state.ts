/**
 * Agent state engine (Stage 3.1): derives each session's status from its stored normalized events.
 *
 * Determinism: a session's status is a pure function of the *set* of its events. Events are deduplicated by
 * `event_id` and folded in one total order — `observed_at`, then lifecycle rank (for events in the same
 * millisecond), then `event_id` — so the result never depends on delivery order, batching or retries.
 * Recovery after a restart is therefore a recomputation from the persisted history (`loadSessionStates`); no
 * derived state is stored.
 *
 * Transition rules (`next`), with the reasoning for the ambiguous cases in docs/ARCHITECTURE.md ("State
 * engine"):
 * - `prompt_submit` starts a turn → Working. `agent_stop` ends it → Your turn (never "completed", D-008).
 *   `agent_turn_failure` ends it with an error → Failed. `tool_use_failure` is one failed tool call inside a
 *   turn and never makes the agent Failed.
 * - `permission_request` → Needs approval; the next tool event or turn end leaves it.
 * - Tool events and permission requests after the turn ended (Your turn, Failed) belong to that finished turn
 *   (late asynchronous hooks) and do not change the status; only a new `prompt_submit` starts work again.
 * - `session_end` → Ended. Nothing but a later `session_start` (a resumed session) leaves Ended. Ended is never
 *   inferred from silence, a missing event or a timeout.
 * - `session_start` within a live session (clear, compaction, resume) changes nothing.
 * - Lost contact is part of the status set but is never derived from events: it needs reporter heartbeats,
 *   which do not exist yet.
 */

import type pg from 'pg';

import type { NormalizedEvent } from './schema.js';

export const SESSION_STATUSES = ['working', 'needs_approval', 'your_turn', 'failed', 'lost_contact', 'ended'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

/** Display names of the approved statuses (docs/PRODUCT.md). */
export const STATUS_LABELS: Readonly<Record<SessionStatus, string>> = {
  working: 'Working',
  needs_approval: 'Needs approval',
  your_turn: 'Your turn',
  failed: 'Failed',
  lost_contact: 'Lost contact',
  ended: 'Ended',
};

type EventType = NormalizedEvent['event_type'];
/** Before a session's first event. Never reported. */
type Current = SessionStatus | 'none';

/** The lifecycle order of events within one turn, used only to order events observed in the same millisecond. */
const RANK: Readonly<Record<EventType, number>> = {
  session_start: 0,
  prompt_submit: 1,
  tool_use_start: 2,
  permission_request: 3,
  tool_use_end: 4,
  tool_use_failure: 4,
  agent_stop: 5,
  agent_turn_failure: 5,
  session_end: 6,
};

const ACTIVE: ReadonlySet<Current> = new Set(['none', 'working', 'needs_approval']);

/** The status after `event` in status `current`; `undefined` when the event does not change it. */
export function next(current: Current, event: EventType): SessionStatus | undefined {
  switch (event) {
    case 'session_start':
      return current === 'none' || current === 'ended' ? 'your_turn' : undefined;
    case 'session_end':
      return current === 'ended' ? undefined : 'ended';
    case 'prompt_submit':
      return current === 'ended' || current === 'working' ? undefined : 'working';
    case 'tool_use_start':
    case 'tool_use_end':
    case 'tool_use_failure':
      return ACTIVE.has(current) && current !== 'working' ? 'working' : undefined;
    case 'permission_request':
      return ACTIVE.has(current) && current !== 'needs_approval' ? 'needs_approval' : undefined;
    case 'agent_stop':
      return current === 'ended' || current === 'your_turn' ? undefined : 'your_turn';
    case 'agent_turn_failure':
      return current === 'ended' || current === 'failed' ? undefined : 'failed';
  }
}

export interface SessionState {
  readonly session_ref: string;
  readonly provider: NormalizedEvent['provider'];
  readonly status: SessionStatus;
  /** `observed_at` of the event that set the current status. */
  readonly status_since: string;
  /** `observed_at` of the session's latest event. */
  readonly last_event_at: string;
  /** Distinct events of the session. */
  readonly events: number;
  /** Events that did not change the status: continued activity, repeats, or late events of a finished turn or ended session. */
  readonly unchanged: number;
  /** Repeated `event_id` values that were ignored. */
  readonly duplicates: number;
  /** The session has no `session_start` (missed or not yet delivered). */
  readonly start_missing: boolean;
}

/** Total order on events: time, then lifecycle rank, then event ID. */
export function compareEvents(a: NormalizedEvent, b: NormalizedEvent): number {
  if (a.observed_at !== b.observed_at) {
    return a.observed_at < b.observed_at ? -1 : 1;
  }
  const rank = RANK[a.event_type] - RANK[b.event_type];
  if (rank !== 0) {
    return rank;
  }
  return a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0;
}

/** Derives the state of every session in `events` (any order, any mix of sessions, duplicates allowed). */
export function deriveSessionStates(events: readonly NormalizedEvent[]): SessionState[] {
  const bySession = new Map<string, Map<string, NormalizedEvent>>();
  const duplicates = new Map<string, number>();
  for (const event of events) {
    let session = bySession.get(event.session_ref);
    if (session === undefined) {
      session = new Map();
      bySession.set(event.session_ref, session);
    }
    if (session.has(event.event_id)) {
      duplicates.set(event.session_ref, (duplicates.get(event.session_ref) ?? 0) + 1);
    } else {
      session.set(event.event_id, event);
    }
  }
  const states: SessionState[] = [];
  for (const [ref, session] of [...bySession].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const ordered = [...session.values()].sort(compareEvents);
    let current: Current = 'none';
    let since = '';
    let unchanged = 0;
    for (const event of ordered) {
      const status = next(current, event.event_type);
      if (status === undefined) {
        unchanged++;
      } else {
        current = status;
        since = event.observed_at;
      }
    }
    const first = ordered[0];
    const last = ordered[ordered.length - 1];
    if (first === undefined || last === undefined || current === 'none') {
      continue; // unreachable: every event type changes 'none'
    }
    states.push({
      session_ref: ref,
      provider: first.provider,
      status: current,
      status_since: since,
      last_event_at: last.observed_at,
      events: ordered.length,
      unchanged,
      duplicates: duplicates.get(ref) ?? 0,
      start_missing: !ordered.some((event) => event.event_type === 'session_start'),
    });
  }
  return states;
}

const SELECT_EVENTS = `SELECT event_id::text AS event_id, schema_version, provider, session_ref, event_type,
  to_char(observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS observed_at
  FROM events`;

/** Reads stored events: all, or those of the given `session_ref` values. Throws on database failure. */
export async function loadEvents(pool: pg.Pool, sessionRefs?: readonly string[]): Promise<NormalizedEvent[]> {
  const result =
    sessionRefs === undefined
      ? await pool.query<NormalizedEvent>(SELECT_EVENTS)
      : await pool.query<NormalizedEvent>(`${SELECT_EVENTS} WHERE session_ref = ANY($1::text[])`, [sessionRefs]);
  return result.rows;
}

/**
 * Derives session states from the persisted event history: all sessions, or the given `session_ref` values.
 * Throws on database failure (map with `classifyDatabaseError`).
 */
export async function loadSessionStates(pool: pg.Pool, sessionRefs?: readonly string[]): Promise<SessionState[]> {
  return deriveSessionStates(await loadEvents(pool, sessionRefs));
}

export interface TimelineEntry {
  readonly event: NormalizedEvent;
  /** The session's status after this event (equal to the previous one when the event changed nothing). */
  readonly status_after: SessionStatus;
}

/** One session's distinct events in engine order, each with the status it left the session in. */
export function sessionTimeline(events: readonly NormalizedEvent[]): TimelineEntry[] {
  const distinct = new Map<string, NormalizedEvent>();
  for (const event of events) {
    if (!distinct.has(event.event_id)) {
      distinct.set(event.event_id, event);
    }
  }
  let current: Current = 'none';
  return [...distinct.values()].sort(compareEvents).map((event) => {
    current = next(current, event.event_type) ?? current;
    return { event, status_after: current === 'none' ? 'your_turn' : current };
  });
}
