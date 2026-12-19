/**
 * Agent status API contract (Stage 3.2, D-030), as returned by the server's `GET /v1/sessions`,
 * `GET /v1/sessions/:session_ref` and `GET /v1/sessions/:session_ref/events`. These are the only fields the
 * dashboard may show: person, repository, branch, task and other card fields are not collected (D-030).
 * `src/fixtures/contract.test.ts` checks the fixtures against the server's own code.
 */

export const SESSION_STATUSES = ['working', 'needs_approval', 'your_turn', 'failed', 'lost_contact', 'ended'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const PROVIDERS = ['claude-code'] as const;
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
  readonly last_event_at: string;
  readonly event_count: number;
  readonly start_missing: boolean;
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
  readonly observed_at: string;
  readonly status_after: SessionStatus;
}

export interface EventList {
  readonly session_ref: string;
  readonly events: readonly TimelineEvent[];
  readonly next_cursor: string | null;
}

/** Fixed error codes the status API answers with (`{ "error": code }`). */
export type ApiErrorCode =
  | 'unauthorized'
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
  listEvents(sessionRef: string, cursor?: string): Promise<ApiResult<EventList>>;
}
