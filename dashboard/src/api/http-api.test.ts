// @vitest-environment node
/** HTTP client tests (Stage 4.2): request form, credential-free requests, and answer mapping. */

import { describe, expect, it } from 'vitest';

import { createHttpApi } from './http-api.ts';

type Call = { url: string; init: RequestInit | undefined };

function fakeFetch(answer: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return answer();
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const REF = 'c'.repeat(64);

describe('requests', () => {
  it('calls same-origin proxy paths without credentials, caching or an Authorization header', async () => {
    const { calls, fetch } = fakeFetch(() => json(200, { sessions: [], next_cursor: null }));
    const api = createHttpApi({ fetch });
    await api.listSessions({});
    await api.listSessions({ provider: 'claude-code', status: 'working', limit: 200, cursor: 'a b&c' });
    await api.getSession(REF);
    await api.listEvents(REF, 'x/y');
    await api.listSessions({ ref: 'abcd', active_from: '2026-12-20T10:00:00.000Z' });
    await api.listEvents(REF, undefined, 'tool_use_end');
    expect(calls.map((c) => c.url)).toEqual([
      '/api/v1/sessions',
      '/api/v1/sessions?provider=claude-code&status=working&limit=200&cursor=a+b%26c',
      `/api/v1/sessions/${REF}`,
      `/api/v1/sessions/${REF}/events?cursor=x%2Fy`,
      '/api/v1/sessions?ref=abcd&active_from=2026-12-20T10%3A00%3A00.000Z',
      `/api/v1/sessions/${REF}/events?event_type=tool_use_end`,
    ]);
    for (const { init } of calls) {
      expect(init?.credentials).toBe('same-origin');
      expect(init?.cache).toBe('no-store');
      expect(init?.method).toBe('GET');
      expect(Object.keys((init?.headers as Record<string, string>) ?? {})).toEqual(['accept']);
    }
  });
});

describe('answers', () => {
  it('returns valid data', async () => {
    const { fetch } = fakeFetch(() => json(200, { sessions: [], next_cursor: null }));
    expect(await createHttpApi({ fetch }).listSessions({})).toEqual({ ok: true, data: { sessions: [], next_cursor: null } });
  });

  it('reports an unreachable proxy and an unreachable server as disconnected', async () => {
    const down = fakeFetch(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await createHttpApi({ fetch: down.fetch }).listSessions({})).toEqual({ ok: false, kind: 'disconnected', reason: 'proxy' });
    const server = fakeFetch(() => json(502, { error: 'server_unreachable' }));
    expect(await createHttpApi({ fetch: server.fetch }).getSession(REF)).toEqual({ ok: false, kind: 'disconnected', reason: 'server' });
  });

  it('maps fixed API errors and anything unexpected', async () => {
    const cases: [Response, string][] = [
      [json(401, { error: 'unauthorized' }), 'unauthorized'],
      [json(503, { error: 'storage_unavailable' }), 'storage_unavailable'],
      [json(404, { error: 'not_found' }), 'not_found'],
      [json(502, { error: 'bad_gateway' }), 'internal_error'],
      [json(400, { error: '<script>' }), 'internal_error'],
      [new Response('<html>', { status: 500 }), 'internal_error'],
      [json(200, { unexpected: true }), 'internal_error'],
      [new Response('not json', { status: 200 }), 'internal_error'],
    ];
    for (const [response, code] of cases) {
      const { fetch } = fakeFetch(() => response);
      const result = await createHttpApi({ fetch }).listSessions({});
      expect(result.ok === false && result.kind === 'error' ? result.code : 'none').toBe(code);
    }
  });
});
