/**
 * HTTP contract tests for the server (Stages 2.1 and 2.2), using Fastify's `inject` against a real, isolated
 * PostgreSQL database (`support/pg-cluster.ts`). Persistence behaviour is tested in `store.test.ts` and
 * `availability.test.ts`.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance, LightMyRequestResponse } from 'fastify';

import { normalizeClaudeCodeHookInput } from '../../reporter/src/providers/claude-code-hook.js';
import { generateSessionKeyMaterial, importSessionKey } from '../../reporter/src/session-key.js';
import { buildApp, MAX_BATCH_EVENTS, MAX_BODY_BYTES, type IngestionResponse } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { event, newToken, post as postTo } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';

const TOKEN = newToken();
const AUTH = { authorization: `Bearer ${TOKEN}` };

let cluster: TestCluster;
let databaseUrl: string;
let shared: FastifyInstance;
const app = (): FastifyInstance => shared;

before(async () => {
  cluster = await createCluster();
  databaseUrl = await cluster.createDatabase();
  const pool = createPool(databaseUrl);
  assert.deepEqual(await migrate(pool), { ok: true, applied: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] });
  shared = buildApp({ devToken: TOKEN, pool });
});

after(async () => {
  await shared?.close();
  await cluster?.destroy();
});

async function post(body: unknown, headers: Record<string, string> = AUTH, instance = app()): Promise<LightMyRequestResponse> {
  return postTo(instance, body, headers);
}

/** Every error response is exactly `{ error: <code> }`. */
function assertError(response: LightMyRequestResponse, status: number, code: string): void {
  assert.equal(response.statusCode, status, response.body);
  assert.deepEqual(response.json(), { error: code });
}

describe('GET /health', () => {
  it('answers without authentication and reveals nothing else', async () => {
    const response = await app().inject({ method: 'GET', url: '/health' });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { status: 'ok' });
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers['x-powered-by'], undefined);
  });
});

describe('POST /v1/events: valid requests', () => {
  it('stores a valid batch and acknowledges each event as accepted only after commit', async () => {
    const events = [event({ event_type: 'session_start' }), event(), event({ event_type: 'session_end' })];
    const response = await post({ events });
    assert.equal(response.statusCode, 200);
    const body = response.json<IngestionResponse>();
    assert.deepEqual(body, {
      stored: true,
      accepted: 3,
      duplicates: 0,
      rejected: 0,
      results: events.map((e, index) => ({ index, status: 'accepted', event_id: e['event_id'] })),
    });
  });

  it('accepts every event type and a batch of exactly the maximum size', async () => {
    const types = ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'agent_stop', 'session_end', 'tool_use_failure', 'permission_request', 'agent_turn_failure'];
    assert.equal((await post({ events: types.map((event_type) => event({ event_type })) })).json<IngestionResponse>().accepted, types.length);
    const full = await post({ events: Array.from({ length: MAX_BATCH_EVENTS }, () => event()) });
    assert.equal(full.statusCode, 200);
    assert.equal(full.json<IngestionResponse>().accepted, MAX_BATCH_EVENTS);
  });

  it('accepts events produced by the reporter (shared schema)', async () => {
    const key = importSessionKey(generateSessionKeyMaterial());
    assert.ok(key.ok);
    const normalized = ['SessionStart', 'PreToolUse', 'Stop'].map((name) => {
      const result = normalizeClaudeCodeHookInput(JSON.stringify({ session_id: randomUUID(), hook_event_name: name }), key.key);
      assert.ok(result.ok);
      return result.event;
    });
    assert.equal((await post({ events: normalized })).json<IngestionResponse>().accepted, 3);
  });

  it('accepts a case-insensitive Bearer scheme', async () => {
    assert.equal((await post({ events: [event()] }, { authorization: `bearer ${TOKEN}` })).statusCode, 200);
  });
});

describe('POST /v1/events: invalid event schemas', () => {
  const cases: [string, unknown, unknown[]][] = [
    ['an unknown field', event({ prompt: 'x' }), [{ code: 'unknown_field' }]],
    ['a missing field', (({ observed_at: _, ...rest }) => rest)(event()), [{ code: 'missing_field', field: 'observed_at' }]],
    ['a wrong schema version', event({ schema_version: 3 }), [{ code: 'invalid_value', field: 'schema_version' }]],
    ['version 2 without a repository', event({ schema_version: 2 }), [{ code: 'missing_field', field: 'repository' }]],
    ['labels in version 1', event({ repository: 'Web shop' }), [{ code: 'unknown_field' }]],
    ['a path as a repository', event({ schema_version: 2, repository: 'C:\\work' }), [{ code: 'invalid_value', field: 'repository' }]],
    ['an unknown provider', event({ provider: 'openai-codex' }), [{ code: 'invalid_value', field: 'provider' }]],
    ['an unsupported event type', event({ event_type: 'notification' }), [{ code: 'unsupported_event_type', field: 'event_type' }]],
    ['a raw session ID as session_ref', event({ session_ref: randomUUID() }), [{ code: 'invalid_value', field: 'session_ref' }]],
    ['a non-UUID event_id', event({ event_id: 'abc' }), [{ code: 'invalid_value', field: 'event_id' }]],
    ['a timestamp without milliseconds', event({ observed_at: '2026-12-19T10:00:00Z' }), [{ code: 'invalid_value', field: 'observed_at' }]],
    ['a string instead of an object', 'event', [{ code: 'invalid_input' }]],
    ['null', null, [{ code: 'invalid_input' }]],
    ['an array', [event()], [{ code: 'invalid_input' }]],
  ];
  for (const [name, candidate, errors] of cases) {
    it(`rejects ${name} with a fixed code, accepting the valid events around it`, async () => {
      const good = [event(), event()];
      const response = await post({ events: [good[0], candidate, good[1]] });
      assert.equal(response.statusCode, 200);
      const body = response.json<IngestionResponse>();
      assert.equal(body.stored, true);
      assert.equal(body.accepted, 2);
      assert.equal(body.rejected, 1);
      assert.deepEqual(body.results[1], { index: 1, status: 'rejected', errors });
      assert.deepEqual(body.results.map((r) => r.status), ['accepted', 'rejected', 'accepted']);
    });
  }

  it('treats an identical repeat within one batch as a duplicate and a different one as a conflict', async () => {
    const repeated = event();
    const body = (await post({ events: [repeated, { ...repeated }, { ...repeated, event_type: 'agent_stop' }] })).json<IngestionResponse>();
    assert.deepEqual(body.results, [
      { index: 0, status: 'accepted', event_id: repeated['event_id'] },
      { index: 1, status: 'duplicate', event_id: repeated['event_id'] },
      { index: 2, status: 'rejected', errors: [{ code: 'conflicting_event_id' }] },
    ]);
    assert.deepEqual([body.accepted, body.duplicates, body.rejected], [1, 1, 1]);
  });

  it('rejects an observed_at in year 0000, which PostgreSQL cannot store, without failing the batch', async () => {
    const good = event();
    const body = (await post({ events: [event({ observed_at: '0000-06-01T00:00:00.000Z' }), good] })).json<IngestionResponse>();
    assert.deepEqual(body.results, [
      { index: 0, status: 'rejected', errors: [{ code: 'invalid_value', field: 'observed_at' }] },
      { index: 1, status: 'accepted', event_id: good['event_id'] },
    ]);
  });

  it('reports a batch of only invalid events as rejected, not as an error', async () => {
    const body = (await post({ events: [{}, 1] })).json<IngestionResponse>();
    assert.deepEqual([body.stored, body.accepted, body.duplicates, body.rejected], [true, 0, 0, 2]);
  });
});

describe('POST /v1/events: malformed batches and requests', () => {
  const batches: [string, unknown, string][] = [
    ['a bare array', [event()], 'malformed_batch'],
    ['a missing events key', { batch: [event()] }, 'malformed_batch'],
    ['events not an array', { events: event() }, 'malformed_batch'],
    ['an extra top-level key', { events: [event()], sender: 'x' }, 'malformed_batch'],
    ['a JSON string', 'x', 'malformed_batch'],
    ['null', null, 'malformed_batch'],
    ['an empty batch', { events: [] }, 'empty_batch'],
    ['one event too many', { events: Array.from({ length: MAX_BATCH_EVENTS + 1 }, () => ({})) }, 'batch_too_large'],
  ];
  for (const [name, body, code] of batches) {
    it(`rejects ${name} as ${code}`, async () => {
      assertError(await post(JSON.stringify(body)), 400, code);
    });
  }

  const requests: [string, string, Record<string, string>, number, string][] = [
    ['invalid JSON', '{"events": [', {}, 400, 'malformed_request'],
    ['an empty body', '', {}, 400, 'malformed_request'],
    ['a __proto__ key', '{"events":[],"__proto__":{"polluted":true}}', {}, 400, 'malformed_request'],
    ['a constructor.prototype key', '{"events":[{"constructor":{"prototype":{"polluted":true}}}]}', {}, 400, 'malformed_request'],
    ['text/plain', JSON.stringify({ events: [event()] }), { 'content-type': 'text/plain' }, 415, 'unsupported_media_type'],
    ['an unknown media type', JSON.stringify({ events: [event()] }), { 'content-type': 'application/xml' }, 415, 'unsupported_media_type'],
  ];
  for (const [name, payload, headers, status, code] of requests) {
    it(`rejects ${name} as ${code}`, async () => {
      assertError(await post(payload, { ...AUTH, ...headers }), status, code);
      assert.equal(({} as Record<string, unknown>)['polluted'], undefined, 'no prototype pollution');
    });
  }

  it('answers unknown routes and methods with not_found', async () => {
    for (const [method, url] of [['GET', '/v1/events'], ['POST', '/v1/other'], ['DELETE', '/health'], ['GET', '/']] as const) {
      assertError(await app().inject({ method, url, headers: AUTH }), 404, 'not_found');
    }
  });
});

describe('POST /v1/events: oversized requests', () => {
  it('rejects a body over 1 MiB with payload_too_large', async () => {
    const padding = 'x'.repeat(MAX_BODY_BYTES);
    assertError(await post(`{"events":[],"pad":"${padding}"}`), 413, 'payload_too_large');
  });

  it('accepts a body just under the limit (the limit is the body size, not the batch)', async () => {
    const base = JSON.stringify({ events: [event()] });
    const body = base.slice(0, -1) + ' '.repeat(MAX_BODY_BYTES - base.length) + '}';
    assert.equal(Buffer.byteLength(body), MAX_BODY_BYTES);
    assert.equal((await post(body)).statusCode, 200);
  });

  it('honours a smaller configured body limit and batch size', async () => {
    const small = buildApp({ devToken: TOKEN, pool: createPool(databaseUrl), maxBodyBytes: 1024, maxBatchEvents: 2 });
    try {
      assertError(await post({ events: Array.from({ length: 10 }, () => event()) }, AUTH, small), 413, 'payload_too_large');
      assertError(await post({ events: [event(), event(), event()] }, AUTH, small), 400, 'batch_too_large');
    } finally {
      await small.close();
    }
  });
});

describe('POST /v1/events: unauthorized access', () => {
  const headers: [string, Record<string, string>][] = [
    ['no Authorization header', {}],
    ['a wrong token', { authorization: `Bearer ${TOKEN}x` }],
    ['a token prefix', { authorization: `Bearer ${TOKEN.slice(0, -1)}` }],
    ['the Basic scheme', { authorization: `Basic ${Buffer.from(`user:${TOKEN}`).toString('base64')}` }],
    ['the token without a scheme', { authorization: TOKEN }],
    ['an empty bearer token', { authorization: 'Bearer ' }],
    ['a token with a trailing space', { authorization: `Bearer ${TOKEN} ` }],
    ['the token in another header', { 'x-api-key': TOKEN }],
  ];
  for (const [name, extra] of headers) {
    it(`rejects ${name}`, async () => {
      const response = await post({ events: [event()] }, extra);
      assertError(response, 401, 'unauthorized');
      assert.equal(response.headers['www-authenticate'], 'Bearer');
    });
  }

  it('ignores a token in the query string', async () => {
    const response = await app().inject({ method: 'POST', url: `/v1/events?token=${TOKEN}`, headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ events: [event()] }) });
    assertError(response, 401, 'unauthorized');
  });

  it('checks the token before reading the body (oversized and invalid bodies get 401, not 413 or 400)', async () => {
    assertError(await post(`{"pad":"${'x'.repeat(2 * MAX_BODY_BYTES)}"}`, {}), 401, 'unauthorized');
    assertError(await post('{not json', {}), 401, 'unauthorized');
    assertError(await post('x', { 'content-type': 'text/plain' }), 401, 'unauthorized');
  });
});

describe('sensitive data leakage', () => {
  it('never echoes tokens, input values, unknown field names or parser messages', async () => {
    const SECRET = ['sk', 'ant', 'api03', 'SYNTHETIC', randomBytes(8).toString('hex')].join('-');
    const PATH = 'C:\\Users\\someone\\secret-project\\notes.txt';
    const responses = [
      await post({ events: [event({ [`field_${SECRET}`]: PATH })] }),
      await post({ events: [event({ prompt: SECRET, cwd: PATH })] }),
      await post({ events: [event({ session_ref: SECRET, event_id: PATH, observed_at: SECRET })] }),
      await post({ events: [SECRET, PATH] }),
      await post({ events: [event()], [SECRET]: PATH }),
      await post(`{"events":[${JSON.stringify(SECRET)},`),
      await post(`{"events":[],"__proto__":{"${SECRET}":1}}`),
      await post({ events: [event()] }, { authorization: `Bearer ${SECRET}` }),
      await post({ events: [event()] }, { authorization: `Bearer ${TOKEN}`, 'content-type': `application/${SECRET}` }),
      await post(`{"events":[],"pad":"${SECRET}${'x'.repeat(MAX_BODY_BYTES)}"}`),
      await app().inject({ method: 'GET', url: `/${SECRET}?q=${encodeURIComponent(PATH)}`, headers: AUTH }),
    ];
    const forbidden = [SECRET, 'SYNTHETIC', PATH, 'secret-project', TOKEN, 'field_', 'prompt', 'cwd', 'Unexpected', 'JSON', 'stack'];
    for (const response of responses) {
      const everything = `${JSON.stringify(response.headers)}\n${response.body}`;
      for (const term of forbidden) {
        assert.ok(!everything.includes(term), `response ${response.statusCode} contains a forbidden term`);
      }
      assert.match(response.body, /^\{"(error|stored)"/, 'only the fixed response shapes');
    }
  });

});
