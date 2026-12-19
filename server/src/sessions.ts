/**
 * Agent status API helpers (Stage 3.2): query validation, attention ordering and cursor pagination for
 * `GET /v1/sessions`, `GET /v1/sessions/:session_ref` and `GET /v1/sessions/:session_ref/events`.
 *
 * Rules:
 * - Responses carry only what the stored normalized events contain or the state engine derives from them
 *   (D-029). Person, repository, branch, task and every other card field are not collected and are not
 *   returned, not even as empty placeholders.
 * - Query parameters are a closed set; any unknown, repeated or malformed parameter is rejected with a fixed
 *   code. Input values are never echoed.
 * - Cursors are opaque to clients but carry only values already present in the response (a status rank, a
 *   timestamp and a session reference or event ID); a tampered cursor is rejected or yields a valid page.
 */

import { EVENT_TYPES, PROVIDERS, type NormalizedEvent } from './schema.js';
import { compareEvents, SESSION_STATUSES, type SessionState, type SessionStatus, type TimelineEntry } from './state.js';

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

/**
 * Attention order: sessions waiting for approval first, then failures and lost contact (the statuses that
 * need attention), then the normal statuses Your turn and Working, then closed sessions.
 */
export const ATTENTION_RANK: Readonly<Record<SessionStatus, number>> = {
  needs_approval: 0,
  failed: 1,
  lost_contact: 2,
  your_turn: 3,
  working: 4,
  ended: 5,
};

/** Statuses that need attention (D-030). Your turn is a normal status: the agent finished responding. */
const NEEDS_ATTENTION: ReadonlySet<SessionStatus> = new Set(['needs_approval', 'failed', 'lost_contact']);

const SESSION_REF = /^[0-9a-f]{64}$/;
const LIMIT = /^[1-9][0-9]{0,2}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type QueryError = 'invalid_query' | 'invalid_cursor';
type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: QueryError };

export const isSessionRef = (value: unknown): value is string => typeof value === 'string' && SESSION_REF.test(value);

/** Accepts only `allowed` keys, each at most once, each a string. */
function readQuery(query: unknown, allowed: readonly string[]): Map<string, string> | undefined {
  if (typeof query !== 'object' || query === null) {
    return undefined;
  }
  const values = new Map<string, string>();
  for (const [key, value] of Object.entries(query)) {
    if (!allowed.includes(key) || typeof value !== 'string') {
      return undefined;
    }
    values.set(key, value);
  }
  return values;
}

function readLimit(values: Map<string, string>): number | undefined {
  const raw = values.get('limit');
  if (raw === undefined) {
    return DEFAULT_PAGE_SIZE;
  }
  if (!LIMIT.test(raw) || Number(raw) > MAX_PAGE_SIZE) {
    return undefined;
  }
  return Number(raw);
}

const encode = (parts: readonly (string | number)[]) => Buffer.from(parts.join('|'), 'utf8').toString('base64url');

function decode(cursor: string): string[] | undefined {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(cursor)) {
    return undefined;
  }
  return Buffer.from(cursor, 'base64url').toString('utf8').split('|');
}

// ------------------------------------------------------------------------------------------------- sessions

export interface SessionListQuery {
  readonly provider: string | undefined;
  readonly status: SessionStatus | undefined;
  readonly limit: number;
  /** Position after which the page starts. */
  readonly after: { readonly rank: number; readonly since: string; readonly ref: string } | undefined;
}

export function parseSessionListQuery(query: unknown): Parsed<SessionListQuery> {
  const values = readQuery(query, ['provider', 'status', 'limit', 'cursor']);
  if (values === undefined) {
    return { ok: false, error: 'invalid_query' };
  }
  const provider = values.get('provider');
  if (provider !== undefined && !(PROVIDERS as readonly string[]).includes(provider)) {
    return { ok: false, error: 'invalid_query' };
  }
  const status = values.get('status');
  if (status !== undefined && !(SESSION_STATUSES as readonly string[]).includes(status)) {
    return { ok: false, error: 'invalid_query' };
  }
  const limit = readLimit(values);
  if (limit === undefined) {
    return { ok: false, error: 'invalid_query' };
  }
  const cursor = values.get('cursor');
  let after: SessionListQuery['after'];
  if (cursor !== undefined) {
    const parts = decode(cursor);
    const [rank, since, ref] = parts ?? [];
    if (parts?.length !== 3 || !/^[0-5]$/.test(rank ?? '') || !TIMESTAMP.test(since ?? '') || !isSessionRef(ref)) {
      return { ok: false, error: 'invalid_cursor' };
    }
    after = { rank: Number(rank), since: since as string, ref };
  }
  return { ok: true, value: { provider, status: status as SessionStatus | undefined, limit, after } };
}

/** Attention rank, then most recent status change first, then `session_ref`: a total order. */
function compareSessions(a: { rank: number; since: string; ref: string }, b: { rank: number; since: string; ref: string }): number {
  if (a.rank !== b.rank) {
    return a.rank - b.rank;
  }
  if (a.since !== b.since) {
    return a.since > b.since ? -1 : 1;
  }
  return a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0;
}

const keyOf = (state: SessionState) => ({ rank: ATTENTION_RANK[state.status], since: state.status_since, ref: state.session_ref });

/** The session fields the API returns. */
export function sessionView(state: SessionState) {
  return {
    session_ref: state.session_ref,
    provider: state.provider,
    status: state.status,
    needs_attention: NEEDS_ATTENTION.has(state.status),
    status_since: state.status_since,
    last_event_at: state.last_event_at,
    event_count: state.events,
    start_missing: state.start_missing,
  };
}

export function sessionPage(states: readonly SessionState[], query: SessionListQuery) {
  const matching = states
    .filter((state) => (query.provider === undefined || state.provider === query.provider) && (query.status === undefined || state.status === query.status))
    .sort((a, b) => compareSessions(keyOf(a), keyOf(b)));
  const after = query.after;
  const start = after === undefined ? 0 : matching.findIndex((state) => compareSessions(keyOf(state), after) > 0);
  const page = start < 0 ? [] : matching.slice(start, start + query.limit);
  const last = page[page.length - 1];
  const more = start >= 0 && start + query.limit < matching.length;
  return {
    sessions: page.map(sessionView),
    next_cursor: more && last !== undefined ? encode([ATTENTION_RANK[last.status], last.status_since, last.session_ref]) : null,
  };
}

// ------------------------------------------------------------------------------------------------- events

export interface EventPageQuery {
  readonly limit: number;
  readonly after: { readonly observed_at: string; readonly event_type: NormalizedEvent['event_type']; readonly event_id: string } | undefined;
}

export function parseEventPageQuery(query: unknown): Parsed<EventPageQuery> {
  const values = readQuery(query, ['limit', 'cursor']);
  const limit = values === undefined ? undefined : readLimit(values);
  if (values === undefined || limit === undefined) {
    return { ok: false, error: 'invalid_query' };
  }
  const cursor = values.get('cursor');
  let after: EventPageQuery['after'];
  if (cursor !== undefined) {
    const parts = decode(cursor);
    const [observedAt, eventType, eventId] = parts ?? [];
    if (parts?.length !== 3 || !TIMESTAMP.test(observedAt ?? '') || !isEventType(eventType) || !UUID.test(eventId ?? '')) {
      return { ok: false, error: 'invalid_cursor' };
    }
    after = { observed_at: observedAt as string, event_type: eventType, event_id: eventId as string };
  }
  return { ok: true, value: { limit, after } };
}

const isEventType = (value: unknown): value is NormalizedEvent['event_type'] => typeof value === 'string' && (EVENT_TYPES as readonly string[]).includes(value);

/** A page of a session's timeline, in engine order (`compareEvents`). */
export function eventPage(timeline: readonly TimelineEntry[], query: EventPageQuery) {
  const after = query.after;
  const position = after === undefined ? undefined : ({ ...after, schema_version: 1, provider: 'claude-code', session_ref: '' } as NormalizedEvent);
  const start = position === undefined ? 0 : timeline.findIndex((entry) => compareEvents(entry.event, position) > 0);
  const page = start < 0 ? [] : timeline.slice(start, start + query.limit);
  const last = page[page.length - 1];
  const more = start >= 0 && start + query.limit < timeline.length;
  return {
    events: page.map((entry) => ({
      event_id: entry.event.event_id,
      event_type: entry.event.event_type,
      observed_at: entry.event.observed_at,
      status_after: entry.status_after,
    })),
    next_cursor: more && last !== undefined ? encode([last.event.observed_at, last.event.event_type, last.event.event_id]) : null,
  };
}
