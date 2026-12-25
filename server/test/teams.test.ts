/**
 * Team isolation (D-037 step 7b): migration 0004 on existing data, application filters and PostgreSQL
 * row-level security, through the API and directly, as an ordinary (non-superuser) database role.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { LOCAL_TEAM_ID, roleBypassesRls, withTeams, type Scope } from '../src/scope.js';
import { loadIndexedSessions, reconcileSessionIndex } from '../src/session-index.js';
import { loadEvents } from '../src/state.js';
import { createAppDatabase } from './support/app-role.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';

const A = randomUUID();
const B = randomUUID();
const credential = () => randomBytes(24).toString('hex');
const TOKENS = { a: credential(), b: credential(), readerA: credential(), writerA: credential(), both: credential() };
const SCOPES: Record<string, Scope> = {
  [TOKENS.a]: { readTeams: [A], writeTeam: A },
  [TOKENS.b]: { readTeams: [B], writeTeam: B },
  [TOKENS.readerA]: { readTeams: [A], writeTeam: undefined },
  [TOKENS.writerA]: { readTeams: [], writeTeam: A },
  [TOKENS.both]: { readTeams: [A, B], writeTeam: undefined },
};
const ref = () => randomBytes(32).toString('hex');
const ev = (session_ref: string, event_type: string, second: number, event_id: string = randomUUID()) => ({
  schema_version: 1, event_id, provider: 'claude-code', session_ref, event_type, observed_at: new Date(Date.UTC(2026, 11, 20, 9, 0, second)).toISOString(),
});

let cluster: TestCluster;
before(async () => {
  cluster = await createCluster();
});
after(async () => {
  await cluster?.destroy();
});

describe('migration 0004 on existing data', () => {
  it('moves every existing row to the local team, keeps it readable there and nowhere else', async () => {
    const { url } = await createAppDatabase(cluster);
    const pool = createPool(url);
    const older = mkdtempSync(join(tmpdir(), 'a2a-mig-'));
    try {
      for (const file of ['0001_create_events.sql', '0002_reporter_contact.sql', '0003_session_index.sql']) {
        copyFileSync(new URL(`../../../migrations/${file}`, import.meta.url), join(older, file));
      }
      assert.deepEqual(await migrate(pool, pathToFileURL(`${older}/`)), { ok: true, applied: [1, 2, 3] });
      const r = ref();
      await pool.query("INSERT INTO events (event_id, schema_version, provider, session_ref, event_type, observed_at) VALUES ($1, 1, 'claude-code', $2, 'session_start', now())", [randomUUID(), r]);
      await pool.query("INSERT INTO session_index VALUES ($1, 'claude-code', 'your_turn', now(), now(), now(), now(), 1, false, 1)", [r]);
      assert.deepEqual(await migrate(pool), { ok: true, applied: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] });
      assert.equal((await pool.query('SELECT 1 FROM events')).rowCount, 0, 'no team named: nothing visible');
      const local = await withTeams(pool, [LOCAL_TEAM_ID], (c) => loadIndexedSessions(c, [LOCAL_TEAM_ID]));
      assert.deepEqual(local.map((s) => [s.team_id, s.session_ref]), [[LOCAL_TEAM_ID, r]]);
      assert.equal((await withTeams(pool, [randomUUID()], (c) => c.query('SELECT 1 FROM events'))).rowCount, 0);
    } finally {
      await pool.end();
      rmSync(older, { recursive: true, force: true });
    }
  });
});

describe('two teams (ordinary database role)', () => {
  let pool: pg.Pool;
  let admin: pg.Pool;
  let app: FastifyInstance;
  const [refA, refB] = [ref(), ref()];
  const shared = randomUUID();
  const reporter = randomUUID();

  before(async () => {
    const created = await createAppDatabase(cluster);
    pool = createPool(created.url);
    assert.ok((await migrate(pool)).ok);
    admin = new pg.Pool({ connectionString: cluster.url(new URL(created.url).pathname.slice(1)) });
    await pool.query("INSERT INTO teams (team_id, name) VALUES ($1, 'Team A'), ($2, 'Team B')", [A, B]);
    app = buildApp({ devToken: undefined, pool, resolveBearer: (c) => SCOPES[c] });
  });
  after(async () => {
    await app?.close();
    await admin?.end();
  });

  const as = (token: string) => ({ authorization: `Bearer ${token}` });
  const post = (token: string, url: string, body: unknown) => app.inject({ method: 'POST', url, headers: { ...as(token), 'content-type': 'application/json' }, payload: JSON.stringify(body) });
  const get = (token: string, url: string) => app.inject({ method: 'GET', url, headers: as(token) });

  it('stores each team’s events separately; the same event ID in another team is a new event, not a duplicate', async () => {
    const a = (await post(TOKENS.a, '/v1/events', { reporter_id: reporter, events: [ev(refA, 'session_start', 0, shared), ev(refA, 'prompt_submit', 1)] })).json();
    assert.deepEqual([a.accepted, a.duplicates], [2, 0]);
    const b = (await post(TOKENS.b, '/v1/events', { reporter_id: reporter, events: [ev(refB, 'session_start', 0, shared), { ...ev(refA, 'agent_stop', 2) }] })).json();
    assert.deepEqual([b.accepted, b.duplicates, b.rejected], [2, 0, 0], 'another team’s event ID is neither a duplicate nor a conflict');
    const rows = (await admin.query('SELECT team_id::text, session_ref FROM events ORDER BY 1, 2')).rows;
    assert.equal(rows.filter((r) => r.team_id === A).length, 2);
    assert.equal(rows.filter((r) => r.team_id === B).length, 2);
    assert.equal((await admin.query('SELECT 1 FROM reporters WHERE reporter_id = $1', [reporter])).rowCount, 2, 'one reporter row per team');
  });

  it('never shows another team’s sessions through any read route', async () => {
    const listB = get(TOKENS.b, '/v1/sessions');
    const refsB = (await listB).json<{ sessions: { session_ref: string; status: string }[] }>().sessions;
    // B stored an agent_stop under A's reference: that is B's own session, built from B's event only.
    assert.deepEqual(refsB.map((s) => s.session_ref).sort(), [refA, refB].sort());
    assert.equal(refsB.find((s) => s.session_ref === refA)?.status, 'your_turn');
    const listA = (await get(TOKENS.a, '/v1/sessions')).json<{ sessions: { session_ref: string; status: string; event_count: number }[] }>().sessions;
    assert.deepEqual(listA.map((s) => [s.session_ref, s.status, s.event_count]), [[refA, 'working', 2]], 'A sees only its own two events');
    const eventsA = (await get(TOKENS.a, `/v1/sessions/${refA}/events`)).json<{ events: { event_type: string }[] }>().events;
    assert.deepEqual(eventsA.map((e) => e.event_type), ['session_start', 'prompt_submit']);
    const unknown = ref();
    for (const path of ['', '/events']) {
      const other = await get(TOKENS.a, `/v1/sessions/${refB}${path}`);
      const missing = await get(TOKENS.a, `/v1/sessions/${unknown}${path}`);
      assert.deepEqual([other.statusCode, other.body], [missing.statusCode, missing.body], `another team's session is indistinguishable from none (${path})`);
      assert.equal(other.statusCode, 404);
    }
    const searched = (await get(TOKENS.a, `/v1/sessions?ref=${refB.slice(0, 8)}`)).json<{ sessions: { session_ref: string }[] }>().sessions;
    assert.ok(searched.every((s) => s.session_ref === refA), 'search never reaches another team');
    const both = (await get(TOKENS.both, '/v1/sessions')).json<{ sessions: { session_ref: string }[] }>().sessions;
    assert.deepEqual(both.map((s) => s.session_ref).sort(), [refA, refB].sort(), 'a user of both teams sees both; a session stored in both appears once');
  });

  it('a cursor from one team gives another team only its own sessions', async () => {
    const page = (await get(TOKENS.both, '/v1/sessions?limit=1')).json<{ next_cursor: string }>();
    assert.notEqual(page.next_cursor, null);
    const next = (await get(TOKENS.a, `/v1/sessions?limit=50&cursor=${page.next_cursor}`)).json<{ sessions: { session_ref: string }[] }>();
    assert.ok(next.sessions.every((s) => s.session_ref === refA));
  });

  it('separates read-only and write-only credentials', async () => {
    const before = (await admin.query('SELECT count(*)::int AS n FROM events')).rows[0].n;
    const reader = await post(TOKENS.readerA, '/v1/events', { events: [ev(refA, 'agent_stop', 9)] });
    assert.deepEqual([reader.statusCode, reader.body], [403, '{"error":"forbidden"}']);
    assert.equal((await post(TOKENS.readerA, '/v1/heartbeat', { reporter_id: reporter })).statusCode, 403);
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM events')).rows[0].n, before, 'nothing stored');
    const writer = await get(TOKENS.writerA, '/v1/sessions');
    assert.deepEqual([writer.statusCode, writer.body], [403, '{"error":"forbidden"}']);
    assert.equal((await get(TOKENS.writerA, `/v1/sessions/${refA}`)).statusCode, 403);
    assert.equal((await get(credential(), '/v1/sessions')).statusCode, 401);
  });

  it('row-level security hides, refuses and protects other teams’ rows even when a query forgets its filter', async () => {
    assert.equal(await roleBypassesRls(pool), false, 'the application role is subject to row-level security');
    assert.equal(await roleBypassesRls(admin), true, 'the cluster superuser is not (team mode refuses such a role)');
    // A query that asks for both teams while scoped to B (the application filter is "wrong") still sees only B.
    const leaked = await withTeams(pool, [B], (c) => loadEvents(c, [A, B]));
    assert.ok(leaked.length > 0 && leaked.every((e) => e.session_ref === refB || e.session_ref === refA));
    assert.equal(leaked.length, 2);
    assert.deepEqual((await withTeams(pool, [B], (c) => c.query('SELECT DISTINCT team_id::text AS t FROM events'))).rows, [{ t: B }]);
    for (const table of ['events', 'session_index', 'reporters', 'session_reporters', 'contact_gaps']) {
      assert.equal((await pool.query(`SELECT 1 FROM ${table}`)).rowCount, 0, `${table}: nothing without a team setting`);
    }
    await assert.rejects(
      withTeams(pool, [B], (c) => c.query("INSERT INTO events (team_id, event_id, schema_version, provider, session_ref, event_type, observed_at) VALUES ($1, $2, 1, 'claude-code', $3, 'agent_stop', now())", [A, randomUUID(), refA])),
      { code: '42501' },
      'writing into another team is refused',
    );
    const changed = await withTeams(pool, [B], async (c) => (await c.query('UPDATE events SET event_type = event_type WHERE team_id = $1', [A])).rowCount ?? 0);
    const deleted = await withTeams(pool, [B], async (c) => (await c.query('DELETE FROM session_index WHERE team_id = $1', [A])).rowCount ?? 0);
    assert.deepEqual([changed, deleted], [0, 0], 'another team’s rows cannot be changed or deleted');
  });

  it('reconciles each team’s index within that team', async () => {
    await admin.query('DELETE FROM session_index');
    assert.equal(await reconcileSessionIndex(pool), 3);
    const rows = (await admin.query('SELECT team_id::text AS t, session_ref, event_count FROM session_index ORDER BY 1, 2')).rows;
    assert.deepEqual(rows.map((r) => [r.t, r.session_ref, r.event_count]).sort(), [[A, refA, 2], [B, refA, 1], [B, refB, 1]].sort());
  });
});
