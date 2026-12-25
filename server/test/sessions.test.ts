/**
 * Agent status API tests (Stage 3.2): correctness, empty results, filtering, pagination and ordering,
 * authentication, input validation, database failures and sensitive data leakage, against an isolated
 * PostgreSQL cluster that this file owns (it is stopped and restarted).
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance, LightMyRequestResponse } from 'fastify';

import { buildApp, type IngestionResponse } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import type { NormalizedEvent } from '../src/schema.js';
import { ATTENTION_RANK, MAX_PAGE_SIZE } from '../src/sessions.js';
import { deriveSessionStates, type SessionStatus } from '../src/state.js';
import { newToken, post } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';

type Type = NormalizedEvent['event_type'];
const TOKEN = newToken();
const AUTH = { authorization: `Bearer ${TOKEN}` };
const SESSION_KEYS = ['branch', 'device', 'event_count', 'first_event_at', 'last_activity', 'last_event_at', 'last_event_type', 'last_seen_at', 'mine', 'name', 'needs_attention', 'owner', 'provider', 'repository', 'session_ref', 'start_missing', 'status', 'status_since'];
const EVENT_KEYS = ['activity', 'event_id', 'event_type', 'note', 'observed_at', 'received_at', 'status_after'];
const SHAPES: Record<Exclude<SessionStatus, 'lost_contact'>, Type[]> = {
  needs_approval: ['session_start', 'prompt_submit', 'tool_use_start', 'permission_request'],
  failed: ['session_start', 'prompt_submit', 'agent_turn_failure'],
  your_turn: ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_failure', 'tool_use_end', 'agent_stop'],
  working: ['session_start', 'prompt_submit', 'tool_use_start'],
  ended: ['session_start', 'prompt_submit', 'agent_stop', 'session_end'],
  idle: ['session_start'],
};

let cluster: TestCluster;
let app: FastifyInstance;
let clock = Date.UTC(2026, 11, 20, 8, 0, 0);

function session(types: readonly Type[], ref = randomBytes(32).toString('hex')): NormalizedEvent[] {
  clock += 60_000;
  return types.map((event_type, i) => ({
    schema_version: 1,
    event_id: randomUUID(),
    provider: 'claude-code',
    session_ref: ref,
    event_type,
    observed_at: new Date(clock + i * 1000).toISOString(),
  }));
}

async function store(events: readonly NormalizedEvent[]): Promise<void> {
  for (let i = 0; i < events.length; i += 500) {
    const response = await post(app, { events: events.slice(i, i + 500) }, AUTH);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json<IngestionResponse>().rejected, 0);
  }
}

const get = (url: string, headers: Record<string, string> = AUTH) => app.inject({ method: 'GET', url, headers });

interface SessionView {
  session_ref: string;
  status: SessionStatus;
  needs_attention: boolean;
  status_since: string;
  [key: string]: unknown;
}
interface SessionList {
  sessions: SessionView[];
  next_cursor: string | null;
}
interface EventList {
  session_ref: string;
  contact_gaps: unknown[];
  events: { event_id: string; event_type: Type; observed_at: string; received_at: string; status_after: SessionStatus; note: string | null }[];
  next_cursor: string | null;
}

async function allPages(url: string, limit: number): Promise<{ sessions: SessionView[]; pages: number }> {
  const sessions: SessionView[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const separator = url.includes('?') ? '&' : '?';
    const response = await get(`${url}${separator}limit=${limit}${cursor === null ? '' : `&cursor=${cursor}`}`);
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json<SessionList>();
    assert.ok(body.sessions.length <= limit);
    sessions.push(...body.sessions);
    cursor = body.next_cursor;
    pages++;
    assert.ok(pages < 1000);
  } while (cursor !== null);
  return { sessions, pages };
}

function assertFixedError(response: LightMyRequestResponse, status: number, code: string): void {
  assert.equal(response.statusCode, status, response.body);
  assert.equal(response.body, JSON.stringify({ error: code }));
  assert.equal(response.headers['cache-control'], 'no-store');
}

before(async () => {
  cluster = await createCluster();
  const pool = createPool(await cluster.createDatabase());
  assert.ok((await migrate(pool)).ok);
  app = buildApp({ devToken: TOKEN, pool });
});

after(async () => {
  await app?.close();
  await cluster?.destroy();
});

describe('empty database', () => {
  it('lists no sessions', async () => {
    const response = await get('/v1/sessions');
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { sessions: [], next_cursor: null });
    assert.equal(response.headers['cache-control'], 'no-store');
  });

  it('answers 404 for an unknown session and its events', async () => {
    const ref = randomBytes(32).toString('hex');
    assertFixedError(await get(`/v1/sessions/${ref}`), 404, 'not_found');
    assertFixedError(await get(`/v1/sessions/${ref}/events`), 404, 'not_found');
  });
});

describe('authentication', () => {
  const ref = randomBytes(32).toString('hex');
  const urls = ['/v1/sessions', `/v1/sessions/${ref}`, `/v1/sessions/${ref}/events`, '/v1/sessions?status=bogus'];
  const headers: [string, Record<string, string>][] = [
    ['no header', {}],
    ['wrong token', { authorization: `Bearer ${newToken()}` }],
    ['token prefix', { authorization: `Bearer ${TOKEN.slice(0, -1)}` }],
    ['basic scheme', { authorization: `Basic ${TOKEN}` }],
    ['token without scheme', { authorization: TOKEN }],
  ];
  for (const [name, header] of headers) {
    it(`rejects ${name} on every endpoint, before validating the query`, async () => {
      for (const url of urls) {
        const response = await get(url, header);
        assertFixedError(response, 401, 'unauthorized');
        assert.equal(response.headers['www-authenticate'], 'Bearer');
      }
    });
  }

  it('rejects unauthenticated HEAD requests', async () => {
    const response = await app.inject({ method: 'HEAD', url: '/v1/sessions' });
    assert.equal(response.statusCode, 401);
  });

  it('does not accept writes on the status API', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH'] as const) {
      assertFixedError(await app.inject({ method, url: '/v1/sessions', headers: AUTH }), 404, 'not_found');
    }
  });
});

describe('sessions and timelines', () => {
  const created = new Map<string, { status: SessionStatus; events: NormalizedEvent[] }>();

  before(async () => {
    const all: NormalizedEvent[] = [];
    for (let i = 0; i < 4; i++) {
      for (const [status, types] of Object.entries(SHAPES)) {
        const events = session(types);
        created.set(events[0]?.session_ref ?? '', { status: status as SessionStatus, events });
        all.push(...events);
      }
    }
    // A session without session_start, stored in reverse order with one redelivered event.
    const partial = session(['prompt_submit', 'tool_use_start']);
    created.set(partial[0]?.session_ref ?? '', { status: 'working', events: partial });
    all.push(...[...partial].reverse());
    await store(all);
    await store([partial[0] as NormalizedEvent]);
  });

  it('lists every session with its derived status and only the allowed fields', async () => {
    const response = await get('/v1/sessions');
    assert.equal(response.statusCode, 200);
    const body = response.json<SessionList>();
    assert.deepEqual(Object.keys(body).sort(), ['next_cursor', 'sessions']);
    assert.equal(body.sessions.length, created.size);
    assert.equal(body.next_cursor, null);
    for (const view of body.sessions) {
      assert.deepEqual(Object.keys(view).sort(), SESSION_KEYS);
      const expected = created.get(view.session_ref);
      assert.ok(expected !== undefined);
      assert.equal(view.status, expected.status);
      assert.equal(view['provider'], 'claude-code');
      assert.equal(view['event_count'], expected.events.length);
      assert.equal(view['start_missing'], expected.events[0]?.event_type !== 'session_start');
      assert.equal(view.needs_attention, ['needs_approval', 'failed'].includes(view.status));
      assert.equal(view['last_event_at'], expected.events[expected.events.length - 1]?.observed_at);
    }
  });

  it('returns no person, task or other unavailable metadata', async () => {
    const text = (await get('/v1/sessions')).body.toLowerCase();
    for (const term of ['person', 'user', 'task', 'cwd', 'path', 'prompt', 'tool_name', 'received_at', 'schema_version']) {
      assert.ok(!text.includes(term), `response mentions ${term}`);
    }
  });

  it('orders sessions by attention, then most recent status change, then session_ref', async () => {
    const { sessions } = await allPages('/v1/sessions', MAX_PAGE_SIZE);
    for (let i = 1; i < sessions.length; i++) {
      const a = sessions[i - 1] as SessionView;
      const b = sessions[i] as SessionView;
      const rank = ATTENTION_RANK[a.status] - ATTENTION_RANK[b.status];
      assert.ok(rank < 0 || (rank === 0 && (a.status_since > b.status_since || (a.status_since === b.status_since && a.session_ref < b.session_ref))), `order at ${i}`);
    }
    assert.deepEqual(
      [...new Set(sessions.map((s) => s.status))],
      ['needs_approval', 'failed', 'your_turn', 'idle', 'working', 'ended'],
    );
  });

  it('treats Your turn as a normal status, not one needing attention (D-030 correction)', async () => {
    const { sessions } = await allPages('/v1/sessions', MAX_PAGE_SIZE);
    const yourTurn = sessions.filter((s) => s.status === 'your_turn');
    assert.ok(yourTurn.length >= 4);
    assert.ok(yourTurn.every((s) => !s.needs_attention));
    assert.ok(sessions.filter((s) => s.status === 'working' || s.status === 'ended').every((s) => !s.needs_attention));
    assert.ok(sessions.filter((s) => s.status === 'needs_approval' || s.status === 'failed').every((s) => s.needs_attention));
    const lastUrgent = sessions.map((s) => s.needs_attention).lastIndexOf(true);
    const firstNormal = sessions.map((s) => s.needs_attention).indexOf(false);
    assert.ok(lastUrgent < firstNormal, 'sessions needing attention come first');
  });

  it('is deterministic: the same request gives the same body', async () => {
    assert.equal((await get('/v1/sessions?limit=7')).body, (await get('/v1/sessions?limit=7')).body);
  });

  it('filters by status and provider', async () => {
    for (const status of Object.keys(SHAPES)) {
      const { sessions } = await allPages(`/v1/sessions?status=${status}`, 3);
      assert.ok(sessions.length >= 4);
      assert.ok(sessions.every((s) => s.status === status));
      assert.equal(sessions.length, [...created.values()].filter((c) => c.status === status).length);
    }
    assert.deepEqual((await get('/v1/sessions?status=lost_contact')).json(), { sessions: [], next_cursor: null });
    const byProvider = await allPages('/v1/sessions?provider=claude-code&status=failed', 2);
    assert.equal(byProvider.sessions.length, 4);
  });

  it('pages through every session exactly once, for every page size', async () => {
    const full = (await get(`/v1/sessions?limit=${MAX_PAGE_SIZE}`)).json<SessionList>().sessions.map((s) => s.session_ref);
    for (const limit of [1, 2, 3, 7, 20, 21, 50]) {
      const { sessions, pages } = await allPages('/v1/sessions', limit);
      assert.deepEqual(sessions.map((s) => s.session_ref), full, `limit ${limit}`);
      assert.equal(pages, Math.ceil(full.length / limit));
    }
  });

  it('keeps pages consistent when a session is added between pages', async () => {
    const first = (await get('/v1/sessions?status=ended&limit=2')).json<SessionList>();
    const added = session(SHAPES.ended);
    created.set(added[0]?.session_ref ?? '', { status: 'ended', events: added });
    await store(added);
    const second = (await get(`/v1/sessions?status=ended&limit=10&cursor=${first.next_cursor}`)).json<SessionList>();
    const refs = [...first.sessions, ...second.sessions].map((s) => s.session_ref);
    assert.equal(new Set(refs).size, refs.length, 'no session repeated');
    assert.ok(!refs.includes(added[0]?.session_ref ?? ''), 'the newer session sorts before the cursor');
  });

  it('returns one session with the same view as the list', async () => {
    const list = (await get(`/v1/sessions?limit=${MAX_PAGE_SIZE}`)).json<SessionList>().sessions;
    for (const view of list.slice(0, 6)) {
      const response = await get(`/v1/sessions/${view.session_ref}`);
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), { session: view });
    }
  });

  it('returns a session timeline in engine order with the status after each event', async () => {
    for (const { status, events } of created.values()) {
      const ref = events[0]?.session_ref ?? '';
      const response = await get(`/v1/sessions/${ref}/events`);
      assert.equal(response.statusCode, 200);
      const body = response.json<EventList>();
      assert.deepEqual(Object.keys(body).sort(), ['contact_gaps', 'events', 'next_cursor', 'session_ref']);
      assert.deepEqual(body.contact_gaps, [], 'no gaps while in contact');
      assert.equal(body.session_ref, ref);
      assert.deepEqual(body.events.map((e) => e.event_id), events.map((e) => e.event_id));
      assert.ok(body.events.every((e) => Object.keys(e).sort().join() === EVENT_KEYS.join()));
      // Server receipt time: the server's clock, UTC, millisecond format, set when the event was stored.
      assert.ok(body.events.every((e) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(e.received_at) && Math.abs(Date.now() - Date.parse(e.received_at)) < 600_000));
      assert.equal(body.events[body.events.length - 1]?.status_after, status);
      assert.equal(body.events[body.events.length - 1]?.status_after, deriveSessionStates(events)[0]?.status);
    }
    const failed = [...created.values()].find((c) => c.status === 'your_turn')?.events ?? [];
    const body = (await get(`/v1/sessions/${failed[0]?.session_ref}/events`)).json<EventList>();
    assert.deepEqual(body.events.map((e) => e.status_after), ['idle', 'working', 'working', 'working', 'working', 'your_turn'], 'a tool failure stays Working');
  });

  it('pages through a timeline exactly once', async () => {
    const events = [...created.values()].find((c) => c.events.length === 6)?.events ?? [];
    const ref = events[0]?.session_ref ?? '';
    for (const limit of [1, 2, 4, 6]) {
      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const response = await get(`/v1/sessions/${ref}/events?limit=${limit}${cursor === null ? '' : `&cursor=${cursor}`}`);
        assert.equal(response.statusCode, 200);
        const body = response.json<EventList>();
        ids.push(...body.events.map((e) => e.event_id));
        cursor = body.next_cursor;
      } while (cursor !== null);
      assert.deepEqual(ids, events.map((e) => e.event_id), `limit ${limit}`);
    }
  });
});

describe('input validation', () => {
  const marker = `MARK${randomBytes(4).toString('hex')}`;
  const ref = randomBytes(32).toString('hex');

  it('rejects invalid list parameters with fixed codes and never echoes them', async () => {
    const invalid = [
      `status=${marker}`, `provider=${marker}`, 'status=Working', 'status=working&status=failed', 'limit=0', `limit=${MAX_PAGE_SIZE + 1}`,
      'limit=-1', 'limit=1.5', 'limit=01', 'limit=', `${marker}=1`, '__proto__=x', 'constructor=x', 'sort=status',
    ];
    for (const query of invalid) {
      const response = await get(`/v1/sessions?${query}`);
      assertFixedError(response, 400, 'invalid_query');
      assert.ok(!response.body.includes(marker));
    }
  });

  it('rejects malformed or tampered cursors', async () => {
    const forged = (text: string) => Buffer.from(text).toString('base64url');
    const cursors = [marker, '!!', 'a'.repeat(300), forged('9|2026-12-20T08:00:00.000Z|' + ref), forged('0|yesterday|' + ref), forged('0|2026-12-20T08:00:00.000Z|' + ref.toUpperCase()), forged('0|2026-12-20T08:00:00.000Z'), forged(`0|2026-12-20T08:00:00.000Z|${ref}|x`)];
    for (const cursor of cursors) {
      assertFixedError(await get(`/v1/sessions?cursor=${encodeURIComponent(cursor)}`), 400, 'invalid_cursor');
    }
    const eventCursors = [marker, forged(`2026-12-20T08:00:00.000Z|bogus|${randomUUID()}`), forged('2026-12-20T08:00:00.000Z|agent_stop|not-a-uuid')];
    for (const cursor of eventCursors) {
      assertFixedError(await get(`/v1/sessions/${ref}/events?cursor=${encodeURIComponent(cursor)}`), 400, 'invalid_cursor');
    }
  });

  it('accepts a well-formed cursor past the end as an empty page', async () => {
    const cursor = Buffer.from(`6|1970-01-01T00:00:00.000Z|${'f'.repeat(64)}`).toString('base64url');
    assert.deepEqual((await get(`/v1/sessions?cursor=${cursor}`)).json(), { sessions: [], next_cursor: null });
  });

  it('rejects invalid session references and unknown parameters', async () => {
    for (const bad of [ref.toUpperCase(), ref.slice(1), randomUUID(), `${ref}0`, marker]) {
      for (const suffix of ['', '/events']) {
        const response = await get(`/v1/sessions/${bad}${suffix}`);
        assertFixedError(response, 400, 'invalid_session_ref');
        assert.ok(!response.body.includes(marker));
      }
    }
    // A control character is refused before any route sees it (PR-10).
    assertFixedError(await get('/v1/sessions/%00'), 400, 'malformed_request');
    assertFixedError(await get(`/v1/sessions/${ref}?limit=1`), 400, 'invalid_query');
    assertFixedError(await get(`/v1/sessions/${ref}/events?status=working`), 400, 'invalid_query');
  });

  it('answers router errors (overlong or undecodable path parameters) with a fixed code, never the path', async () => {
    // Regression: Fastify's default answer for these echoed the request path (FST_ERR_MAX_PARAM_LENGTH 414,
    // FST_ERR_BAD_URL 400).
    for (const path of [`/v1/sessions/${marker}${'a'.repeat(200)}`, `/v1/sessions/${marker}${'a'.repeat(200)}/events`, `/v1/sessions/${marker}%E0%A4%A`, `/v1/sessions/${marker}%E0%A4%A/events`]) {
      for (const headers of [AUTH, {}]) {
        const response = await get(path, headers);
        assertFixedError(response, 400, 'malformed_request');
        assert.ok(!response.body.includes(marker));
      }
    }
  });
});

describe('database failure', () => {
  it('answers fixed 503 errors without leaking details while PostgreSQL is down, then recovers', async () => {
    const stored = session(SHAPES.working);
    await store(stored);
    const ref = stored[0]?.session_ref ?? '';
    await cluster.stop('immediate');
    try {
      for (const url of ['/v1/sessions', `/v1/sessions/${ref}`, `/v1/sessions/${ref}/events`]) {
        const response = await get(url);
        assertFixedError(response, 503, 'storage_unavailable');
        const everything = `${JSON.stringify(response.headers)}\n${response.body}`;
        for (const term of [cluster.password, String(cluster.port), '127.0.0.1', 'ECONNREFUSED', 'postgres', ref]) {
          assert.ok(!everything.includes(term), 'response contains a forbidden term');
        }
      }
    } finally {
      await cluster.start();
    }
    let recovered = false;
    for (let i = 0; i < 50 && !recovered; i++) {
      recovered = (await get(`/v1/sessions/${ref}`)).statusCode === 200;
      if (!recovered) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    assert.ok(recovered, 'recovered after the database restarted');
    assert.equal((await get(`/v1/sessions/${ref}`)).json<{ session: SessionView }>().session.status, 'working');
  });
});
