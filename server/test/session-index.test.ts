/**
 * Session index (V1 checkpoint 4, D-034): the index always equals the state engine's result over the stored
 * events (in-order, out-of-order, duplicate and concurrent delivery), reconciliation repairs any disagreement,
 * and the list and timeline filters. Isolated PostgreSQL cluster.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';

import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { EVENT_TYPES, type NormalizedEvent } from '../src/schema.js';
import { LOCAL_TEAM_ID } from '../src/scope.js';
import { ENGINE_VERSION, loadIndexedSessions, reconcileSessionIndex } from '../src/session-index.js';
import { loadSessionStates } from '../src/state.js';
import { storeEvents } from '../src/store.js';
import { newToken } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const iso = (ms: number) => new Date(T0 + ms).toISOString();
const ref = () => randomBytes(32).toString('hex');
const ev = (session_ref: string, event_type: NormalizedEvent['event_type'], ms: number): NormalizedEvent => ({
  schema_version: 1, event_id: randomUUID(), provider: 'claude-code', session_ref, event_type, observed_at: iso(ms),
});

/** A deterministic pseudo-random sequence (no flaky failures). */
function random(seed: number) {
  let x = seed;
  return () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
}

describe('session index (real PostgreSQL)', () => {
  const TOKEN = newToken();
  const AUTH = { authorization: `Bearer ${TOKEN}` };
  let cluster: TestCluster;
  let pool: pg.Pool;
  let app: FastifyInstance;
  before(async () => {
    cluster = await createCluster();
    pool = createPool(await cluster.createDatabase());
    assert.ok((await migrate(pool)).ok);
    app = buildApp({ devToken: TOKEN, pool, now: () => T0 + 60_000 });
  });
  after(async () => {
    await app?.close();
    await cluster?.destroy();
  });

  /** Index rows and engine results for `refs`, in the fields both have. */
  async function compare(refs: readonly string[]) {
    const pick = (s: { session_ref: string; provider: string; status: string; status_since: string; last_event_at: string; last_event_type: string; events: number; start_missing: boolean; repository: string | null; branch: string | null }) =>
      [s.session_ref, s.provider, s.status, s.status_since, s.last_event_at, s.last_event_type, s.events, s.start_missing, s.repository, s.branch];
    const indexed = (await loadIndexedSessions(pool, [LOCAL_TEAM_ID], { refs })).map(pick).sort();
    const derived = (await loadSessionStates(pool, [LOCAL_TEAM_ID], refs)).map(pick).sort();
    assert.deepEqual(indexed, derived);
    return indexed.length;
  }

  it('equals the state engine for random histories delivered in random order, batches and repeats', async () => {
    const next = random(42);
    const refs = Array.from({ length: 20 }, ref);
    const all: NormalizedEvent[] = [];
    for (const r of refs) {
      for (let i = 0; i < 30; i++) {
        // Coarse times so that equal milliseconds occur, exercising the tie order.
        const e = ev(r, EVENT_TYPES[Math.floor(next() * EVENT_TYPES.length)] as NormalizedEvent['event_type'], Math.floor(next() * 40) * 1000);
        const label = Math.floor(next() * 4); // none, repository only, or with one of two branches
        all.push(label === 0 ? e : { ...e, schema_version: 2, repository: `Shop ${label}`, ...(label === 1 ? {} : { branch: `b/${label}` }) });
      }
    }
    // Mostly in order (the incremental path), with a share of late events and repeats.
    const order = [...all].sort((a, b) => (a.observed_at < b.observed_at ? -1 : 1));
    for (let i = 0; i < order.length; i++) {
      if (next() < 0.15) {
        const j = Math.min(order.length - 1, i + 1 + Math.floor(next() * 50));
        [order[i], order[j]] = [order[j] as NormalizedEvent, order[i] as NormalizedEvent];
      }
    }
    for (let i = 0; i < order.length; ) {
      const size = 1 + Math.floor(next() * 12);
      const batch = order.slice(i, i + size);
      const repeat = order.slice(Math.max(0, i - 3), i).filter(() => next() < 0.3);
      await storeEvents(pool, LOCAL_TEAM_ID, [...batch, ...repeat.filter((e) => !batch.includes(e))]);
      i += size;
    }
    assert.equal(await compare(refs), refs.length);
  });

  it('stays exact under concurrent batches for the same sessions', async () => {
    const refs = [ref(), ref(), ref()];
    const batches = Array.from({ length: 24 }, (_, i) => refs.map((r, k) => ev(r, EVENT_TYPES[(i + k) % EVENT_TYPES.length] as NormalizedEvent['event_type'], 1000 * (i % 7))));
    await Promise.all(batches.map((batch) => storeEvents(pool, LOCAL_TEAM_ID, batch)));
    assert.equal(await compare(refs), 3);
  });

  it('reconciles missing, miscounted and outdated rows, and removes rows without events', async () => {
    const [a, b, c] = [ref(), ref(), ref()];
    await storeEvents(pool, LOCAL_TEAM_ID, [ev(a, 'session_start', 0), ev(a, 'prompt_submit', 1000), ev(b, 'prompt_submit', 0), ev(c, 'session_start', 0)]);
    assert.equal(await reconcileSessionIndex(pool), 0, 'nothing to do after normal ingestion');
    await pool.query('DELETE FROM session_index WHERE session_ref = $1', [a]);
    await pool.query("UPDATE session_index SET event_count = 9, status = 'ended' WHERE session_ref = $1", [b]);
    await pool.query('UPDATE session_index SET engine_version = $2 WHERE session_ref = $1', [c, ENGINE_VERSION - 1]);
    const orphan = ref();
    await pool.query(
      `INSERT INTO session_index (session_ref, provider, status, status_since, first_event_at, last_event_at, last_received_at, event_count, start_missing, engine_version, team_id)
       VALUES ($1, 'claude-code', 'working', now(), now(), now(), now(), 1, false, $2, '${LOCAL_TEAM_ID}')`,
      [orphan, ENGINE_VERSION],
    );
    assert.equal(await reconcileSessionIndex(pool), 4);
    assert.equal(await compare([a, b, c]), 3);
    assert.equal((await loadIndexedSessions(pool, [LOCAL_TEAM_ID], { refs: [orphan] })).length, 0);
    assert.equal(await reconcileSessionIndex(pool), 0);
  });

  it('rolls the index back with the events when the transaction fails', async () => {
    const r = ref();
    const good = ev(r, 'session_start', 0);
    await assert.rejects(storeEvents(pool, LOCAL_TEAM_ID, [good, { ...ev(r, 'prompt_submit', 1000), observed_at: '0000-01-01T00:00:00.000Z' }]));
    assert.equal((await loadIndexedSessions(pool, [LOCAL_TEAM_ID], { refs: [r] })).length, 0);
    assert.equal((await pool.query('SELECT 1 FROM events WHERE session_ref = $1', [r])).rowCount, 0);
  });

  const list = async (query: string) => {
    const response = await app.inject({ method: 'GET', url: `/v1/sessions?${query}`, headers: AUTH });
    return { status: response.statusCode, body: response.json<{ sessions: { session_ref: string }[]; error?: string }>() };
  };

  it('filters sessions by reference prefix and activity window, and rejects malformed filters', async () => {
    await pool.query('TRUNCATE events, session_index');
    const [early, late, both] = [`abcd${ref().slice(4)}`, `abce${ref().slice(4)}`, `0bcd${ref().slice(4)}`];
    await storeEvents(pool, LOCAL_TEAM_ID, [ev(early, 'session_start', 0), ev(late, 'session_start', 3_600_000), ev(both, 'session_start', 0), ev(both, 'prompt_submit', 7_200_000)]);
    const refs = async (query: string) => (await list(query)).body.sessions.map((s) => s.session_ref).sort();
    assert.deepEqual(await refs('ref=abc'.replace('abc', 'abcd')), [early]);
    assert.deepEqual(await refs('ref=abc'.replace('abc', 'abce')), [late]);
    assert.deepEqual(await refs(`ref=${both}`), [both]);
    assert.deepEqual(await refs(`active_from=${iso(1_800_000)}`), [both, late].sort());
    assert.deepEqual(await refs(`active_to=${iso(1_800_000)}`), [both, early].sort());
    assert.deepEqual(await refs(`active_from=${iso(1_800_000)}&active_to=${iso(5_400_000)}`), [both, late].sort(), 'a session spanning the window is active in it');
    assert.deepEqual(await refs(`active_from=${iso(7_300_000)}`), []);
    for (const bad of ['ref=abc', 'ref=ABCD', `ref=${ref()}0`, 'ref=abcg', 'active_from=2026-12-01', 'active_from=2026-02-30T00:00:00.000Z', `active_from=${iso(10)}&active_to=${iso(0)}`, 'active_to=x']) {
      const response = await list(bad);
      assert.equal(response.status, 400, bad);
      assert.deepEqual(response.body, { error: 'invalid_query' });
    }
  });

  it('filters a timeline by event type and time without changing statuses or notes', async () => {
    const r = ref();
    await storeEvents(pool, LOCAL_TEAM_ID, [ev(r, 'session_start', 0), ev(r, 'prompt_submit', 1000), ev(r, 'tool_use_start', 2000), ev(r, 'tool_use_end', 3000), ev(r, 'agent_stop', 4000), ev(r, 'tool_use_end', 5000)]);
    const events = async (query: string) => {
      const response = await app.inject({ method: 'GET', url: `/v1/sessions/${r}/events?${query}`, headers: AUTH });
      return { status: response.statusCode, body: response.json<{ events: { event_type: string; status_after: string; note: string | null }[]; next_cursor: string | null }>() };
    };
    const ends = await events('event_type=tool_use_end');
    assert.deepEqual(ends.body.events.map((e) => [e.event_type, e.status_after, e.note]), [['tool_use_end', 'working', null], ['tool_use_end', 'your_turn', 'after_turn']]);
    assert.deepEqual((await events(`from=${iso(2000)}&to=${iso(4000)}`)).body.events.map((e) => e.event_type), ['tool_use_start', 'tool_use_end', 'agent_stop']);
    const paged = await events('event_type=tool_use_end&limit=1');
    assert.notEqual(paged.body.next_cursor, null);
    const second = await events(`event_type=tool_use_end&limit=1&cursor=${paged.body.next_cursor}`);
    assert.deepEqual(second.body.events.map((e) => e.note), ['after_turn']);
    for (const bad of ['event_type=stop', 'event_type=', `from=${iso(5)}&to=${iso(0)}`, 'to=yesterday']) {
      assert.equal((await events(bad)).status, 400, bad);
    }
  });
});
