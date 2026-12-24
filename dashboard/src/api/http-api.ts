/**
 * Status API client over the local dashboard proxy (Stage 4.2). Calls same-origin `/api/v1/...` URLs only;
 * the proxy adds the development token on the server side, so this code never sees, stores or sends it.
 * No browser caching is used. In team mode the browser adds the same-origin login cookie (D-037 step 7c);
 * this code never reads or sends a credential itself.
 */

import type { ApiErrorCode, ApiResult, DeviceList, EventList, EventType, SessionDetail, SessionList, SessionQuery, StatusApi } from './types.ts';

const KNOWN_ERRORS: ReadonlySet<string> = new Set<ApiErrorCode>([
  'unauthorized',
  'rate_limited',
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
  devices: (v: unknown): v is DeviceList => isObject(v) && Array.isArray(v['devices']),
  name: (v: unknown): v is { name: string | null } => isObject(v) && (v['name'] === null || typeof v['name'] === 'string'),
};

export function createHttpApi(options: { readonly baseUrl?: string; readonly fetch?: typeof fetch } = {}): StatusApi {
  const base = options.baseUrl ?? '';
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  async function get<T>(path: string, valid: (value: unknown) => value is T, payload?: unknown): Promise<ApiResult<T>> {
    let response: Response;
    try {
      response = await doFetch(
        `${base}${path}`,
        payload === undefined
          ? { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } }
          : { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json', 'content-type': 'application/json', 'x-a2a': '1' }, body: JSON.stringify(payload) },
      );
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
      if (query.ref !== undefined) params.set('ref', query.ref);
      if (query.active_from !== undefined) params.set('active_from', query.active_from);
      if (query.team_id !== undefined) params.set('team_id', query.team_id);
      if (query.limit !== undefined) params.set('limit', String(query.limit));
      if (query.cursor !== undefined) params.set('cursor', query.cursor);
      const text = params.toString();
      return get(`/api/v1/sessions${text === '' ? '' : `?${text}`}`, SHAPES.list);
    },
    getSession: (sessionRef: string) => get(`/api/v1/sessions/${encodeURIComponent(sessionRef)}`, SHAPES.detail),
    listEvents(sessionRef: string, cursor?: string, eventType?: EventType) {
      const params = new URLSearchParams();
      if (eventType !== undefined) params.set('event_type', eventType);
      if (cursor !== undefined) params.set('cursor', cursor);
      const text = params.toString();
      return get(`/api/v1/sessions/${encodeURIComponent(sessionRef)}/events${text === '' ? '' : `?${text}`}`, SHAPES.events);
    },
    listDevices: (teamId?: string) => get(`/api/v1/devices${teamId === undefined ? '' : `?team_id=${encodeURIComponent(teamId)}`}`, SHAPES.devices),
    setSessionName: (sessionRef: string, name: string) => get(`/api/v1/sessions/${encodeURIComponent(sessionRef)}/name`, SHAPES.name, { name }),
  };
}
