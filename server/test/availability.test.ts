/**
 * Database availability, durability and shutdown tests (Stage 2.2). This file stops, crashes and restarts its
 * own isolated PostgreSQL cluster, so it shares no cluster with other suites.
 */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import pg from 'pg';

import { buildApp, type IngestionResponse } from '../src/app.js';
import { APPLICATION_NAME, createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { event, newToken, post } from './support/fixtures.js';
import { createCluster, freePort, type TestCluster } from './support/pg-cluster.js';

const TOKEN = newToken();
const AUTH = { authorization: `Bearer ${TOKEN}` };

let cluster: TestCluster;
let databaseUrl: string;
let app: FastifyInstance;
let pool: pg.Pool;
const uncaught: unknown[] = [];
const onUncaught = (error: unknown) => uncaught.push(error);

before(async () => {
  process.on('uncaughtException', onUncaught);
  cluster = await createCluster();
  databaseUrl = await cluster.createDatabase();
  pool = createPool(databaseUrl);
  assert.deepEqual(await migrate(pool), { ok: true, applied: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] });
  app = buildApp({ devToken: TOKEN, pool });
});

after(async () => {
  process.off('uncaughtException', onUncaught);
  await app?.close();
  await cluster?.destroy();
});

async function query<T extends pg.QueryResultRow>(sql: string, params: unknown[] = [], url = databaseUrl): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  client.on('error', () => {});
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

/** Connections the server's pools hold to the database of `url`. */
async function serverConnections(url = databaseUrl): Promise<number> {
  const rows = await query<{ n: number }>('SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1 AND datname = current_database()', [APPLICATION_NAME], url);
  return rows[0]?.n ?? -1;
}

function assertUnavailable(response: LightMyRequestResponse): void {
  assert.equal(response.statusCode, 503, response.body);
  assert.equal(response.body, '{"error":"storage_unavailable"}');
  const everything = `${JSON.stringify(response.headers)}\n${response.body}`;
  for (const term of [cluster.password, String(cluster.port), '127.0.0.1', 'ECONNREFUSED', 'terminat']) {
    assert.ok(!everything.includes(term), 'response contains a forbidden term');
  }
}

describe('database unavailability', () => {
  it('answers 503 quickly when the database cannot be reached, without storing or crashing', async () => {
    const unreachable = buildApp({ devToken: TOKEN, pool: createPool(`postgres://a2a:${cluster.password}@127.0.0.1:${await freePort()}/a2a`) });
    try {
      const started = Date.now();
      assertUnavailable(await post(unreachable, { events: [event()] }, AUTH));
      assert.ok(Date.now() - started < 6_000, 'bounded by the connection timeout');
      // Batches without a valid event and the health check need no database.
      assert.equal((await post(unreachable, { events: [{}] }, AUTH)).json<IngestionResponse>().rejected, 1);
      assert.equal((await unreachable.inject({ method: 'GET', url: '/health' })).statusCode, 200);
    } finally {
      await unreachable.close();
    }
  });

  it('recovers when connections are terminated by the database server', async () => {
    assert.equal((await post(app, { events: [event()] }, AUTH)).statusCode, 200);
    assert.ok((await serverConnections()) > 0);
    await query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1", [APPLICATION_NAME]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const response = await post(app, { events: [event()] }, AUTH);
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(uncaught, []);
  });

  it('answers 503 while the database is down, survives lost idle and checked-out connections, and recovers', async () => {
    const before = event();
    assert.equal((await post(app, { events: [before] }, AUTH)).statusCode, 200);
    const held = await pool.connect(); // A checked-out connection when the server goes away (EXP-2.2).
    await cluster.stop('fast');
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      const during = event();
      assertUnavailable(await post(app, { events: [during] }, AUTH));
      assert.equal((await app.inject({ method: 'GET', url: '/health' })).statusCode, 200);
      held.release(true);
      assert.deepEqual(uncaught, [], 'no unhandled error event');
    } finally {
      await cluster.start();
    }
    const after = event();
    const response = await post(app, { events: [after] }, AUTH);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json<IngestionResponse>().accepted, 1);
    const stored = await query<{ n: number }>('SELECT count(*)::int AS n FROM events WHERE event_id = ANY($1::uuid[])', [[before['event_id'], after['event_id']]]);
    assert.deepEqual(stored, [{ n: 2 }]);
  });
});

describe('durability', () => {
  it('keeps every acknowledged event through a database crash (immediate stop, WAL recovery)', async () => {
    const events = Array.from({ length: 200 }, () => event());
    const body = (await post(app, { events }, AUTH)).json<IngestionResponse>();
    assert.equal(body.accepted, 200);
    await cluster.stop('immediate');
    await cluster.start();
    const replay = await post(app, { events }, AUTH);
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(replay.json<IngestionResponse>().duplicates, 200, 'all acknowledged events survived the crash');
    assert.deepEqual(uncaught, []);
  });
});

describe('graceful shutdown', () => {
  it('finishes an in-flight request, then closes every database connection', async () => {
    const ownUrl = await cluster.createDatabase();
    const ownPool = createPool(ownUrl);
    assert.ok((await migrate(ownPool)).ok);
    const own = buildApp({ devToken: TOKEN, pool: ownPool });
    await own.listen({ host: '127.0.0.1', port: 0 });
    const address = own.server.address();
    assert.ok(typeof address === 'object' && address !== null);
    const url = `http://127.0.0.1:${address.port}/v1/events`;
    const send = (events: unknown[]) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...AUTH }, body: JSON.stringify({ events }) });
    assert.equal((await send([event()])).status, 200);

    // Hold a lock so the next insert waits, then close the server while it is in flight.
    const locker = new pg.Client({ connectionString: ownUrl });
    await locker.connect();
    await locker.query('BEGIN');
    await locker.query('LOCK TABLE events IN EXCLUSIVE MODE');
    const inFlight = event();
    const pending = send([inFlight]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    let closed = false;
    const closing = own.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(closed, false, 'close waits for the in-flight request');
    await locker.query('COMMIT');
    await locker.end();

    const response = await pending;
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as IngestionResponse).accepted, 1);
    const answered = Date.now();
    await closing;
    assert.ok(Date.now() - answered < 3_000, 'close completes promptly once the in-flight request is answered');
    assert.equal(ownPool.totalCount, 0, 'pool ended');
    const deadline = Date.now() + 3_000;
    let open = await serverConnections(ownUrl);
    while (open > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      open = await serverConnections(ownUrl);
    }
    assert.equal(open, 0, 'every server connection closed');
    await assert.rejects(send([event()]), 'no longer listening');
  });
});
