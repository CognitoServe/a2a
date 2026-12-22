/**
 * Agent state engine (Stage 3.1): derives each session's status from its stored normalized events.
 *
 * Determinism: a session's status is a pure function of the *set* of its events. Events are deduplicated by
 * `event_id` and folded in one total order — `observed_at`, then lifecycle rank (for events in the same
 * millisecond), then `event_id` — so the result never depends on delivery order, batching or retries.
 * Recovery after a restart is therefore a recomputation from the persisted history (`loadSessionStates`). The
 * session index (`session-index.ts`, D-034) stores the result per session as a cache rebuilt from the events.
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
 * - `agent_exit` (observed by the reporter: the agent's process exited without reporting an end, D-051) → Ended too.
 * - The first `session_start` (or one after Ended) → Idle (Level 1, D-046): the session is open and has not had a
 *   turn yet. A prompt, tool event or turn end leaves Idle like any other live status.
 * - `session_start` within a live session (clear, compaction, resume) changes nothing.
 * - Lost contact is part of the status set but is never derived from events: it needs reporter heartbeats,
 *   which do not exist yet.
 */

import type pg from 'pg';

import type { Activity, NormalizedEvent } from './schema.js';

export const SESSION_STATUSES = ['idle', 'working', 'needs_approval', 'your_turn', 'failed', 'lost_contact', 'ended'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

/** Display names of the approved statuses (docs/PRODUCT.md). */
export const STATUS_LABELS: Readonly<Record<SessionStatus, string>> = {
  idle: 'Idle',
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
  agent_exit: 7,
};

const ACTIVE: ReadonlySet<Current> = new Set(['none', 'idle', 'working', 'needs_approval']);

/** The status after `event` in status `current`; `undefined` when the event does not change it. */
export function next(current: Current, event: EventType): SessionStatus | undefined {
  switch (event) {
    case 'session_start':
      return current === 'none' || current === 'ended' ? 'idle' : undefined;
    case 'session_end':
    case 'agent_exit':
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

/**
 * Facts about where an event sits in the observed history (Stage V1 checkpoint 2). Derived from the same fold
 * as the status; nothing is inferred about activity that was not observed.
 * - `start_missing`: the session's first event, and no `session_start` was observed at all.
 * - `prompt_missing`: a turn ended (`agent_stop` / `agent_turn_failure`) with no `prompt_submit` observed
 *   since the previous turn ended: that turn's start was not observed.
 * - `after_turn`: a tool event or permission request while no turn is observed in progress (Your turn, Failed):
 *   a late event of the finished turn, or part of a turn whose start was not observed (EXP-4.7). Ignored for the
 *   status (rule 1).
 * - `after_end`: an event after `session_end` other than a resuming `session_start`; ignored for the status.
 */
export const HISTORY_NOTES = ['start_missing', 'prompt_missing', 'after_turn', 'after_end'] as const;
export type HistoryNote = (typeof HISTORY_NOTES)[number];

export function historyNote(current: Current, event: EventType, startObserved: boolean): HistoryNote | null {
  if (current === 'none') {
    return event === 'session_start' || startObserved ? null : 'start_missing';
  }
  if (current === 'ended') {
    return event === 'session_start' ? null : 'after_end';
  }
  // Idle has had no turn: a turn end there means its start was not observed. Tool events in Idle start a turn
  // (Working) and are not notes: hooks of the turn's own start may simply have been missed.
  if (current === 'idle' && (event === 'agent_stop' || event === 'agent_turn_failure')) return 'prompt_missing';
  if (current === 'your_turn' || current === 'failed') {
    if (event === 'agent_stop' || event === 'agent_turn_failure') return 'prompt_missing';
    if (event !== 'session_start' && event !== 'prompt_submit' && event !== 'session_end') return 'after_turn';
  }
  return null;
}

export interface SessionState {
  readonly session_ref: string;
  readonly provider: NormalizedEvent['provider'];
  readonly status: SessionStatus;
  /** `observed_at` of the event that set the current status. */
  readonly status_since: string;
  /** `observed_at` of the session's latest event. */
  readonly last_event_at: string;
  /** The type of that event: the last observed activity. */
  readonly last_event_type: EventType;
  /** Distinct events of the session. */
  readonly events: number;
  /** The activity category of the newest event that has one (D-045), or null. */
  readonly last_activity: Activity | null;
  /** Events that did not change the status: continued activity, repeats, or late events of a finished turn or ended session. */
  readonly unchanged: number;
  /** Repeated `event_id` values that were ignored. */
  readonly duplicates: number;
  /** The session has no `session_start` (missed or not yet delivered). */
  readonly start_missing: boolean;
  /** Labels of the newest event that has any (D-040), or null. */
  readonly repository: string | null;
  readonly branch: string | null;
}

/** What the status API needs of a session's state (also what the session index stores). */
export type SessionSummary = Pick<SessionState, 'session_ref' | 'provider' | 'status' | 'status_since' | 'last_event_at' | 'last_event_type' | 'last_activity' | 'events' | 'start_missing' | 'repository' | 'branch'>;

/** The activity of the newest event that has one. */
function newestActivity(ordered: readonly NormalizedEvent[]): Activity | undefined {
  return ordered.findLast((e) => typeof e.activity === 'string')?.activity ?? undefined;
}

/** The labels of the newest labelled event, both from that one event: never a branch with another event's repository. */
function newestLabels(ordered: readonly NormalizedEvent[]): Pick<SessionState, 'repository' | 'branch'> | undefined {
  const event = ordered.findLast((e) => typeof e.repository === 'string');
  return event === undefined ? undefined : { repository: event.repository ?? null, branch: event.branch ?? null };
}

/**
 * Applies `ordered` events (engine order, all later than every event already in `summary`) to a summary: the
 * same fold as `deriveSessionStates`, continued.
 */
export function continueSummary(summary: SessionSummary, ordered: readonly NormalizedEvent[]): SessionSummary {
  let status: SessionStatus = summary.status;
  let since = summary.status_since;
  for (const event of ordered) {
    const changed = next(status, event.event_type);
    if (changed !== undefined) {
      status = changed;
      since = event.observed_at;
    }
  }
  const last = ordered[ordered.length - 1];
  return {
    ...summary,
    status,
    status_since: since,
    last_event_at: last?.observed_at ?? summary.last_event_at,
    last_event_type: last?.event_type ?? summary.last_event_type,
    last_activity: newestActivity(ordered) ?? summary.last_activity,
    events: summary.events + ordered.length,
    start_missing: summary.start_missing && !ordered.some((event) => event.event_type === 'session_start'),
    ...newestLabels(ordered),
  };
}

/** A database handle: a pool or a client inside a transaction. */
export interface Queryable {
  query<R extends pg.QueryResultRow>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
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
      last_event_type: last.event_type,
      last_activity: newestActivity(ordered) ?? null,
      events: ordered.length,
      unchanged,
      duplicates: duplicates.get(ref) ?? 0,
      start_missing: !ordered.some((event) => event.event_type === 'session_start'),
      ...(newestLabels(ordered) ?? { repository: null, branch: null }),
    });
  }
  return states;
}

/** A stored event: the normalized event plus the server's receipt time (`received_at`, server clock, UTC). */
export interface StoredEvent extends NormalizedEvent {
  readonly received_at: string;
}

const SELECT_EVENTS = `SELECT event_id::text AS event_id, schema_version, provider, session_ref, event_type, repository, branch, activity,
  to_char(observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS observed_at,
  to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at
  FROM events`;

/**
 * Reads the stored events of `teamIds`: all, or those of the given `session_ref` values. Run inside a
 * transaction scoped to the same teams (`withTeams`). Throws on database failure.
 */
export async function loadEvents(db: Queryable, teamIds: readonly string[], sessionRefs?: readonly string[]): Promise<StoredEvent[]> {
  const result =
    sessionRefs === undefined
      ? await db.query<StoredEvent>(`${SELECT_EVENTS} WHERE team_id = ANY($1::uuid[])`, [teamIds])
      : await db.query<StoredEvent>(`${SELECT_EVENTS} WHERE team_id = ANY($1::uuid[]) AND session_ref = ANY($2::text[])`, [teamIds, sessionRefs]);
  return result.rows;
}

/** Derives session states from the persisted events of `teamIds`: all sessions, or the given `session_ref` values. */
export async function loadSessionStates(db: Queryable, teamIds: readonly string[], sessionRefs?: readonly string[]): Promise<SessionState[]> {
  return deriveSessionStates(await loadEvents(db, teamIds, sessionRefs));
}

export interface TimelineEntry<T extends NormalizedEvent = NormalizedEvent> {
  readonly event: T;
  /** The session's status after this event (equal to the previous one when the event changed nothing). */
  readonly status_after: SessionStatus;
  readonly note: HistoryNote | null;
}

/** One session's distinct events in engine order, each with the status it left the session in. */
export function sessionTimeline<T extends NormalizedEvent>(events: readonly T[]): TimelineEntry<T>[] {
  const distinct = new Map<string, T>();
  for (const event of events) {
    if (!distinct.has(event.event_id)) {
      distinct.set(event.event_id, event);
    }
  }
  const startObserved = [...distinct.values()].some((event) => event.event_type === 'session_start');
  let current: Current = 'none';
  return [...distinct.values()].sort(compareEvents).map((event) => {
    const note = historyNote(current, event.event_type, startObserved);
    current = next(current, event.event_type) ?? current;
    return { event, status_after: current === 'none' ? 'your_turn' : current, note };
  });
}
