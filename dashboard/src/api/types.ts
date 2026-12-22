/**
 * Agent status API contract (Stage 3.2, D-030), as returned by the server's `GET /v1/sessions`,
 * `GET /v1/sessions/:session_ref` and `GET /v1/sessions/:session_ref/events`. These are the only fields the
 * dashboard may show: repository, branch, task and other card fields are not collected (D-030). The owner's display
 * name and device label exist in team mode only, as far as the owner shares them (D-037 step 7e).
 * `src/fixtures/contract.test.ts` checks the fixtures against the server's own code.
 */

export const SESSION_STATUSES = ['working', 'needs_approval', 'your_turn', 'failed', 'lost_contact', 'ended'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const PROVIDERS = ['claude-code', 'codex'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const EVENT_TYPES = [
  'session_start',
  'prompt_submit',
  'tool_use_start',
  'tool_use_end',
  'agent_stop',
  'session_end',
  'tool_use_failure',
  'permission_request',
  'agent_turn_failure',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface SessionView {
  readonly session_ref: string;
  readonly provider: Provider;
  readonly status: SessionStatus;
  readonly needs_attention: boolean;
  readonly status_since: string;
  /** The first event in the history: the session's start, unless `start_missing`. */
  readonly first_event_at: string;
  readonly last_event_at: string;
  /** The latest observed event's type: what the agent was last seen doing (personal V1). */
  readonly last_event_type: EventType;
  /** Server time of the latest contact: an event of the session or a heartbeat of its reporter (D-033). */
  readonly last_seen_at: string;
  readonly event_count: number;
  readonly start_missing: boolean;
  /** Team mode: the owner's display name, and the label they gave the device; null in development or if unset. */
  readonly owner: string | null;
  readonly device: string | null;
  /** The names the owner chose to share for the folder and its current branch (D-040), or null. */
  readonly repository: string | null;
  readonly branch: string | null;
}

export interface SessionList {
  readonly sessions: readonly SessionView[];
  readonly next_cursor: string | null;
}

export interface SessionDetail {
  readonly session: SessionView;
}

export interface TimelineEvent {
  readonly event_id: string;
  readonly event_type: EventType;
  /** When the agent's hook observed the event (reporter clock, UTC). */
  readonly observed_at: string;
  /** When the server stored it (server clock, UTC). */
  readonly received_at: string;
  readonly status_after: SessionStatus;
  /** A fact about the event's place in the observed history (server `HISTORY_NOTES`), or null. */
  readonly note: HistoryNote | null;
}

export type HistoryNote = 'start_missing' | 'prompt_missing' | 'after_turn' | 'after_end';

/** A period in which the server heard nothing from the session's reporter (server clock, UTC). */
export interface ContactGap {
  readonly lost_at: string;
  /** `null` while contact is still lost. */
  readonly restored_at: string | null;
}

export interface EventList {
  readonly session_ref: string;
  readonly events: readonly TimelineEvent[];
  readonly next_cursor: string | null;
  readonly contact_gaps: readonly ContactGap[];
}

/** Fixed error codes the status API answers with (`{ "error": code }`). */
export type ApiErrorCode =
  | 'unauthorized'
  | 'rate_limited'
  | 'not_found'
  | 'invalid_query'
  | 'invalid_cursor'
  | 'invalid_session_ref'
  | 'malformed_request'
  | 'storage_unavailable'
  | 'internal_error';

export interface SessionQuery {
  readonly provider?: Provider | undefined;
  readonly status?: SessionStatus | undefined;
  /** Hexadecimal prefix of the session reference, 4 to 64 characters. */
  readonly ref?: string | undefined;
  /** Only sessions with an event at or after this instant (API timestamp format). */
  readonly active_from?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/** Outcome of an API call: data, a fixed API error, or no answer from the server at all. */
export type ApiResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly kind: 'error'; readonly status: number; readonly code: ApiErrorCode }
  /** `proxy`: the dashboard proxy did not answer; `server`: the proxy could not reach the A2A server. */
  | { readonly ok: false; readonly kind: 'disconnected'; readonly reason?: 'proxy' | 'server' };

/** The status API as the dashboard uses it: `createHttpApi` (through the local proxy) or, in tests, `createFixtureApi`. */
export interface StatusApi {
  listSessions(query: SessionQuery): Promise<ApiResult<SessionList>>;
  getSession(sessionRef: string): Promise<ApiResult<SessionDetail>>;
  listEvents(sessionRef: string, cursor?: string, eventType?: EventType): Promise<ApiResult<EventList>>;
}
