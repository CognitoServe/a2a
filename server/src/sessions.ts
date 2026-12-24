/**
 * Agent status API helpers (Stage 3.2): query validation, attention ordering and cursor pagination for
 * `GET /v1/sessions`, `GET /v1/sessions/:session_ref` and `GET /v1/sessions/:session_ref/events`.
 *
 * Rules:
 * - Responses carry only what the stored normalized events contain or the state engine derives from them
 *   (D-029), plus the labels people chose (device; repository and branch, D-040), null where there are none. Tasks and
 *   every other card field are not collected and are not returned.
 * - Query parameters are a closed set; any unknown, repeated or malformed parameter is rejected with a fixed
 *   code. Input values are never echoed.
 * - Cursors are opaque to clients but carry only values already present in the response (a status rank, a
 *   timestamp and a session reference or event ID); a tampered cursor is rejected or yields a valid page.
 */

import { EVENT_TYPES, PROVIDERS, type NormalizedEvent } from './schema.js';
import type { ContactState } from './contact.js';
import { compareEvents, SESSION_STATUSES, type SessionSummary, type SessionStatus, type TimelineEntry, type StoredEvent } from './state.js';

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
  idle: 4,
  working: 5,
  ended: 6,
};

/** Statuses that need attention (D-030). Your turn is a normal status: the agent finished responding. */
const NEEDS_ATTENTION: ReadonlySet<SessionStatus> = new Set(['needs_approval', 'failed', 'lost_contact']);

const SESSION_REF = /^[0-9a-f]{64}$/;
const LIMIT = /^[1-9][0-9]{0,2}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const REF_PREFIX = /^[0-9a-f]{4,64}$/;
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

/** Optional `from`/`to` timestamps (API format, real instants, from <= to); `undefined` when invalid. */
function readRange(values: Map<string, string>, fromKey: string, toKey: string): { from?: string; to?: string } | undefined {
  const from = values.get(fromKey);
  const to = values.get(toKey);
  for (const value of [from, to]) {
    if (value !== undefined && (!TIMESTAMP.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value)) {
      return undefined;
    }
  }
  if (from !== undefined && to !== undefined && from > to) {
    return undefined;
  }
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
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
  /** Hexadecimal prefix of `session_ref` (4 to 64 characters). */
  readonly ref: string | undefined;
  /** Sessions with an event in [`active_from`, `active_to`]: last event at or after the start, first at or before the end. */
  readonly activeFrom: string | undefined;
  readonly activeTo: string | undefined;
  /** One of the reader's workspaces; without it, all of them. */
  readonly teamId: string | undefined;
  readonly limit: number;
  /** Position after which the page starts. */
  readonly after: { readonly rank: number; readonly since: string; readonly ref: string } | undefined;
}

export function parseSessionListQuery(query: unknown): Parsed<SessionListQuery> {
  const values = readQuery(query, ['provider', 'status', 'ref', 'active_from', 'active_to', 'team_id', 'limit', 'cursor']);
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
  const ref = values.get('ref');
  const teamId = values.get('team_id');
  const range = readRange(values, 'active_from', 'active_to');
  const limit = readLimit(values);
  if (limit === undefined || range === undefined || (ref !== undefined && !REF_PREFIX.test(ref)) || (teamId !== undefined && !UUID.test(teamId))) {
    return { ok: false, error: 'invalid_query' };
  }
  const cursor = values.get('cursor');
  let after: SessionListQuery['after'];
  if (cursor !== undefined) {
    const parts = decode(cursor);
    const [rank, since, ref] = parts ?? [];
    if (parts?.length !== 3 || !/^[0-6]$/.test(rank ?? '') || !TIMESTAMP.test(since ?? '') || !isSessionRef(ref)) {
      return { ok: false, error: 'invalid_cursor' };
    }
    after = { rank: Number(rank), since: since as string, ref };
  }
  return { ok: true, value: { provider, status: status as SessionStatus | undefined, ref, activeFrom: range.from, activeTo: range.to, teamId, limit, after } };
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

const keyOf = (state: SessionSummary) => ({ rank: ATTENTION_RANK[state.status], since: state.status_since, ref: state.session_ref });

/** The session fields the API returns. */
export function sessionView(state: ContactState & { readonly first_event_at: string; readonly owner?: string | null; readonly device?: string | null; readonly mine?: boolean; readonly shares_activity?: boolean; readonly name?: string | null }) {
  /**
   * The name is shown to the session's owner only (D-047); others get null, as for an unnamed session. Activity
   * categories are shown to teammates only if the owner chose to share them (D-069).
   */
  const mine = state.mine ?? true;
  return {
    session_ref: state.session_ref,
    provider: state.provider,
    status: state.status,
    needs_attention: NEEDS_ATTENTION.has(state.status),
    status_since: state.status_since,
    /** The first event in the history; the session's start unless `start_missing`. */
    first_event_at: state.first_event_at,
    last_event_at: state.last_event_at,
    /** The latest observed event's type: what the agent was last seen doing. */
    last_event_type: state.last_event_type,
    last_seen_at: state.last_seen_at,
    event_count: state.events,
    start_missing: state.start_missing,
    owner: state.owner ?? null,
    device: state.device ?? null,
    repository: state.repository,
    branch: state.branch,
    mine,
    last_activity: mine || state.shares_activity === true ? state.last_activity : null,
    name: mine ? (state.name ?? null) : null,
  };
}

export function sessionPage(states: readonly (ContactState & { readonly first_event_at: string; readonly owner?: string | null; readonly device?: string | null })[], query: SessionListQuery) {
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
  /** Only events of this type. */
  readonly eventType: NormalizedEvent['event_type'] | undefined;
  /** Only events observed in [`from`, `to`]. */
  readonly from: string | undefined;
  readonly to: string | undefined;
  readonly limit: number;
  readonly after: { readonly observed_at: string; readonly event_type: NormalizedEvent['event_type']; readonly event_id: string } | undefined;
}

export function parseEventPageQuery(query: unknown): Parsed<EventPageQuery> {
  const values = readQuery(query, ['event_type', 'from', 'to', 'limit', 'cursor']);
  const limit = values === undefined ? undefined : readLimit(values);
  const range = values === undefined ? undefined : readRange(values, 'from', 'to');
  const eventType = values?.get('event_type');
  if (values === undefined || limit === undefined || range === undefined || (eventType !== undefined && !isEventType(eventType))) {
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
  return { ok: true, value: { eventType: eventType as NormalizedEvent['event_type'] | undefined, from: range.from, to: range.to, limit, after } };
}

const isEventType = (value: unknown): value is NormalizedEvent['event_type'] => typeof value === 'string' && (EVENT_TYPES as readonly string[]).includes(value);

/**
 * A page of a session's timeline, in engine order (`compareEvents`). Filters select entries of the full timeline,
 * so `status_after` and `note` are those of the whole history, not of the filtered subset.
 */
export function eventPage(all: readonly TimelineEntry<StoredEvent>[], query: EventPageQuery) {
  const timeline = all.filter(
    ({ event }) =>
      (query.eventType === undefined || event.event_type === query.eventType) &&
      (query.from === undefined || event.observed_at >= query.from) &&
      (query.to === undefined || event.observed_at <= query.to),
  );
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
      /** Owner only (D-047): null for others and for events without a category. */
      activity: entry.event.activity ?? null,
      observed_at: entry.event.observed_at,
      received_at: entry.event.received_at,
      status_after: entry.status_after,
      note: entry.note,
    })),
    next_cursor: more && last !== undefined ? encode([last.event.observed_at, last.event.event_type, last.event.event_id]) : null,
  };
}
