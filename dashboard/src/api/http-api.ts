/**
 * Status API client over the local dashboard proxy (Stage 4.2). Calls same-origin `/api/v1/...` URLs only;
 * the proxy adds the development token on the server side, so this code never sees, stores or sends it.
 * No credentials, cookies or browser caching are used.
 */

import type { ApiErrorCode, ApiResult, EventList, SessionDetail, SessionList, SessionQuery, StatusApi } from './types.ts';

const KNOWN_ERRORS: ReadonlySet<string> = new Set<ApiErrorCode>([
  'unauthorized',
  'not_found',
  'invalid_query',
  'invalid_cursor',
  'invalid_session_ref',
  'malformed_request',
  'storage_unavailable',
  'internal_error',
]);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Minimal shape checks: a malformed answer is reported as an error, never rendered. */
const SHAPES = {
  list: (v: unknown): v is SessionList => isObject(v) && Array.isArray(v['sessions']) && (v['next_cursor'] === null || typeof v['next_cursor'] === 'string'),
  detail: (v: unknown): v is SessionDetail => isObject(v) && isObject(v['session']) && typeof v['session']['session_ref'] === 'string',
  events: (v: unknown): v is EventList => isObject(v) && Array.isArray(v['events']) && (v['next_cursor'] === null || typeof v['next_cursor'] === 'string'),
};

export function createHttpApi(options: { readonly baseUrl?: string; readonly fetch?: typeof fetch } = {}): StatusApi {
  const base = options.baseUrl ?? '';
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  async function get<T>(path: string, valid: (value: unknown) => value is T): Promise<ApiResult<T>> {
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, { method: 'GET', credentials: 'omit', cache: 'no-store', headers: { accept: 'application/json' } });
    } catch {
      return { ok: false, kind: 'disconnected', reason: 'proxy' };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    if (response.ok) {
      return valid(body) ? { ok: true, data: body } : { ok: false, kind: 'error', status: response.status, code: 'internal_error' };
    }
    const code = isObject(body) && typeof body['error'] === 'string' ? body['error'] : '';
    if (response.status === 502 && code === 'server_unreachable') {
      return { ok: false, kind: 'disconnected', reason: 'server' };
    }
    return { ok: false, kind: 'error', status: response.status, code: KNOWN_ERRORS.has(code) ? (code as ApiErrorCode) : 'internal_error' };
  }

  return {
    listSessions(query: SessionQuery) {
      const params = new URLSearchParams();
      if (query.provider !== undefined) params.set('provider', query.provider);
      if (query.status !== undefined) params.set('status', query.status);
      if (query.limit !== undefined) params.set('limit', String(query.limit));
      if (query.cursor !== undefined) params.set('cursor', query.cursor);
      const text = params.toString();
      return get(`/api/v1/sessions${text === '' ? '' : `?${text}`}`, SHAPES.list);
    },
    getSession: (sessionRef: string) => get(`/api/v1/sessions/${encodeURIComponent(sessionRef)}`, SHAPES.detail),
    listEvents: (sessionRef: string, cursor?: string) =>
      get(`/api/v1/sessions/${encodeURIComponent(sessionRef)}/events${cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`}`, SHAPES.events),
  };
}
