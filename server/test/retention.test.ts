/** Automatic retention (D-038): age, team isolation, ownership, concurrency with ingestion, and the real server process. */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import pg from 'pg';

import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { purgeExpiredActivity } from '../src/retention.js';
import type { NormalizedEvent } from '../src/schema.js';
import { withTeams } from '../src/scope.js';
import { loadIndexedSessions, lockSessions, reconcileSessionIndex } from '../src/session-index.js';
import { storeEvents } from '../src/store.js';
import { createAppDatabase } from './support/app-role.js';
import { event } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';
import { createTeam, createUser } from './support/team.js';

let cluster: TestCluster;
let pool: pg.Pool;
let maintenance: pg.Pool;
/** Superuser: sees every team, to check what is really stored and to age rows. */
let admin: pg.Pool;
let teamA: string;
let teamB: string;
let ada: string;
let bob: string;

before(async () => {
  cluster = await createCluster();
  const created = await createAppDatabase(cluster);
  pool = createPool(created.url);
  maintenance = createPool(created.url, 'maintenance');
  assert.ok((await migrate(maintenance)).ok);
  admin = new pg.Pool({ connectionString: cluster.url(new URL(created.url).pathname.slice(1)) });
  teamA = await createTeam(pool, 'Team A');
  teamB = await createTeam(pool, 'Team B');
  ada = (await createUser(pool, teamA, 'ada')).userId;
  bob = (await createUser(pool, teamB, 'bob')).userId;
});

after(async () => {
  await Promise.all([pool?.end(), maintenance?.end(), admin?.end()]);
  await cluster?.destroy();
});

const ref = (digit: string) => digit.repeat(64);
const at = (session_ref: string, event_type: string, observed_at = new Date().toISOString()) => event({ session_ref, event_type, observed_at }) as unknown as NormalizedEvent;
const age = (id: string, days: number) => admin.query('UPDATE events SET received_at = now() - make_interval(days => $2) WHERE event_id = $1', [id, days]);
const count = async (table: string, session: string) => (await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE session_ref = $1`, [session])).rows[0]?.n;

describe('retention', () => {
  it('deletes by receipt time in every team, and forgets a session only when no event is left', async () => {
    const [gone, partly, other] = [ref('a'), ref('b'), ref('c')];
    const expired = at(gone, 'session_start');
    const start = at(partly, 'session_start', '2026-12-01T00:00:00.000Z');
    // Its own clock says 1999, but it arrived now: kept.
    const wrongClock = at(partly, 'prompt_submit', '2026-12-01T00:00:01.000Z');
    const wrongClockOld = at(partly, 'session_start', '1999-01-01T00:00:00.000Z');
    const foreign = at(other, 'session_start');
    await storeEvents(pool, teamA, [expired, start, wrongClock, wrongClockOld], ada);
    await storeEvents(pool, teamB, [foreign], bob);
    await age(expired.event_id, 31);
    await age(start.event_id, 31);
    await age(foreign.event_id, 31);
    assert.equal(await purgeExpiredActivity(maintenance, 32), 0, 'nothing is old enough for 32 days');
    assert.equal(await purgeExpiredActivity(maintenance, 30), 3);
    for (const table of ['events', 'session_index', 'session_owners']) {
      assert.deepEqual([await count(table, gone), await count(table, other)], [0, 0], table);
    }
    assert.deepEqual([await count('events', partly), await count('session_owners', partly)], [2, 1]);
    const [session] = await withTeams(pool, [teamA], (client) => loadIndexedSessions(client, [teamA]));
    assert.deepEqual([session?.session_ref, session?.events, session?.owner], [partly, 2, 'ada name']);
    assert.equal(await reconcileSessionIndex(maintenance), 0, 'the index already agrees with the events');
    assert.equal(await purgeExpiredActivity(maintenance, 30), 0);
  });

  it('keeps the owner of a session that receives an event during the purge', async () => {
    const session = ref('d');
    const old = at(session, 'session_start', '2026-12-01T00:00:00.000Z');
    await storeEvents(pool, teamA, [old], ada);
    await age(old.event_id, 31);
    // Holds the event insert back after ingestion has claimed the session, the worst moment for a purge.
    const blocker = await admin.connect();
    const fresh = at(session, 'prompt_submit');
    let storing: Promise<unknown>;
    let purging: Promise<number>;
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE events IN SHARE MODE');
      storing = storeEvents(pool, teamA, [fresh], ada);
      const waiting = async (n: number) => {
        for (let i = 0; i < 200; i++) {
          const rows = await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
          if ((rows.rowCount ?? 0) >= n) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error('expected writers did not block');
      };
      await waiting(1);
      purging = purgeExpiredActivity(maintenance, 30);
      await waiting(2);
    } finally {
      await blocker.query('COMMIT');
      blocker.release();
    }
    await storing;
    assert.equal(await purging, 1);
    assert.deepEqual([await count('events', session), await count('session_owners', session), await count('session_index', session)], [1, 1, 1]);
  });

  it('works through many sessions in groups and stops between groups when asked', async () => {
    const team = await createTeam(pool, 'Many');
    await admin.query(
      `INSERT INTO events (team_id, event_id, schema_version, provider, session_ref, event_type, observed_at, received_at)
       SELECT $1::uuid, gen_random_uuid(), 1, 'codex', lpad(to_hex(s), 64, '0'), 'prompt_submit', now(), now() - interval '40 days' FROM generate_series(1, 120) s, generate_series(1, 3)`,
      [team],
    );
    assert.equal(await purgeExpiredActivity(maintenance, 30, AbortSignal.abort()), 0);
    const held = withTeams(pool, [team], async (client) => {
      await lockSessions(client, team, [ref('0').slice(0, 63) + '1']);
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    assert.equal(await purgeExpiredActivity(maintenance, 30), 360);
    await held;
  });

  it('removes contact gaps and rows left without events', async () => {
    const reporter = randomUUID();
    await admin.query("INSERT INTO contact_gaps (team_id, reporter_id, lost_at, restored_at) VALUES ($1, $2, now() - interval '33 days', now() - interval '31 days'), ($1, $2, now() - interval '31 days', now() - interval '29 days')", [teamA, reporter]);
    await admin.query('INSERT INTO session_reporters (team_id, session_ref, reporter_id) VALUES ($1, $2, $3)', [teamA, ref('e'), reporter]);
    await admin.query('INSERT INTO session_owners (team_id, session_ref, user_id) VALUES ($1, $2, $3)', [teamA, ref('e'), ada]);
    const [silent, recent] = [randomUUID(), randomUUID()];
    await admin.query("INSERT INTO reporters (team_id, reporter_id, last_seen_at) VALUES ($1, $2, now() - interval '31 days'), ($1, $3, now() - interval '29 days')", [teamA, silent, recent]);
    await purgeExpiredActivity(maintenance, 30);
    assert.deepEqual((await admin.query('SELECT reporter_id::text AS id FROM reporters WHERE reporter_id = ANY($1::uuid[])', [[silent, recent]])).rows, [{ id: recent }]);
    assert.equal((await admin.query('SELECT 1 FROM contact_gaps WHERE reporter_id = $1', [reporter])).rowCount, 1);
    assert.deepEqual([await count('session_reporters', ref('e')), await count('session_owners', ref('e'))], [0, 0]);
  });
});
