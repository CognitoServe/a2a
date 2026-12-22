/**
 * Reporter contact and Lost contact (V1 checkpoint 3, D-033): the pure rules, and the heartbeat endpoint,
 * reporter mapping, contact gaps and status through the API on an isolated PostgreSQL cluster.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';

import { buildApp } from '../src/app.js';
import { CONTACT_TIMEOUT_MS, lastContacts, sessionGaps, withContact } from '../src/contact.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import type { SessionState } from '../src/state.js';
import { event, newToken, post } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';

const T0 = Date.parse('2026-12-20T10:00:00.000Z');
const iso = (ms: number) => new Date(T0 + ms).toISOString();
const state = (status: SessionState['status'], ref = 'a'): SessionState => ({
  session_ref: ref, provider: 'claude-code', status, status_since: iso(0), last_event_at: iso(0), events: 1, unchanged: 0, duplicates: 0, start_missing: false, repository: null, branch: null, last_event_type: 'agent_stop', last_activity: null,
});

describe('contact rules', () => {
  it('becomes Lost contact exactly at the timeout, from the last contact, and never when Ended', () => {
    const contacts = new Map([['a', iso(0)]]);
    assert.equal(withContact([state('working')], contacts, T0 + CONTACT_TIMEOUT_MS - 1)[0]?.status, 'working');
    const lost = withContact([state('your_turn')], contacts, T0 + CONTACT_TIMEOUT_MS)[0];
    assert.equal(lost?.status, 'lost_contact');
    assert.equal(lost?.status_since, iso(0));
    assert.equal(lost?.last_seen_at, iso(0));
    for (const s of ['needs_approval', 'failed', 'working'] as const) assert.equal(withContact([state(s)], contacts, T0 + 3_600_000)[0]?.status, 'lost_contact');
    assert.equal(withContact([state('ended')], contacts, T0 + 3_600_000)[0]?.status, 'ended');
  });

  it('uses the later of the latest received event and the reporter’s latest contact', () => {
    const events = [{ session_ref: 'a', received_at: iso(0) }, { session_ref: 'a', received_at: iso(5_000) }, { session_ref: 'b', received_at: iso(0) }];
    const contacts = lastContacts(events, new Map([['a', iso(1_000)], ['b', iso(60_000)], ['c', iso(0)]]));
    assert.deepEqual([...contacts].sort(), [['a', iso(5_000)], ['b', iso(60_000)]]);
  });

  it('keeps gaps during the session, ignores earlier ones and later ones of an ended session, and adds the open gap', () => {
    const stored = [{ lost_at: iso(-200_000), restored_at: iso(-100_000) }, { lost_at: iso(10_000), restored_at: iso(200_000) }, { lost_at: iso(400_000), restored_at: iso(600_000) }];
    const ended = { ...state('ended'), status_since: iso(300_000), last_seen_at: iso(300_000) };
    assert.deepEqual(sessionGaps(stored, iso(0), ended), [stored[1]]);
    const lost = { ...state('lost_contact'), last_seen_at: iso(700_000) };
    assert.deepEqual(sessionGaps(stored, iso(0), lost), [stored[1], stored[2], { lost_at: iso(700_000), restored_at: null }]);
  });
});

describe('heartbeats and Lost contact through the API (real PostgreSQL)', () => {
  const TOKEN = newToken();
  const AUTH = { authorization: `Bearer ${TOKEN}` };
  let cluster: TestCluster;
  let pool: pg.Pool;
  let app: FastifyInstance;
  before(async () => {
    cluster = await createCluster();
    pool = createPool(await cluster.createDatabase());
    assert.ok((await migrate(pool)).ok);
    app = buildApp({ devToken: TOKEN, pool });
  });
  after(async () => {
    await app?.close();
    await cluster?.destroy();
  });
  const heartbeat = (body: unknown, headers: Record<string, string> = AUTH) => app.inject({ method: 'POST', url: '/v1/heartbeat', headers: { 'content-type': 'application/json', ...headers }, payload: JSON.stringify(body) });
  const view = async (ref: string) => (await app.inject({ method: 'GET', url: `/v1/sessions/${ref}`, headers: AUTH })).json<{ session: { status: string; needs_attention: boolean; last_seen_at: string } }>().session;
  const age = async (table: string, column: string, where: string, value: string) => {
    await pool.query(`UPDATE ${table} SET ${column} = ${column} - interval '5 minutes' WHERE ${where} = $1`, [value]);
    // The session index caches the latest receipt time (D-034); age it with the events.
    if (table === 'events') await pool.query("UPDATE session_index SET last_received_at = last_received_at - interval '5 minutes' WHERE session_ref = $1", [value]);
  };

  it('accepts only an authenticated heartbeat naming a reporter ID, and never echoes input', async () => {
    assert.equal((await heartbeat({ reporter_id: randomUUID() }, {})).statusCode, 401);
    for (const body of [{}, { reporter_id: 'x' }, { reporter_id: randomUUID().toUpperCase() }, { reporter_id: randomUUID(), extra: 1 }, [randomUUID()], { reporter_id: 7 }]) {
      const response = await heartbeat(body);
      assert.equal(response.statusCode, 400);
      assert.equal(response.body, '{"error":"malformed_heartbeat"}');
    }
    const ok = await heartbeat({ reporter_id: randomUUID() });
    assert.deepEqual([ok.statusCode, ok.json()], [200, { recorded: true }]);
  });

  it('accepts batches with or without a reporter ID and refuses an invalid one', async () => {
    assert.equal((await post(app, { events: [event()] }, AUTH)).statusCode, 200);
    assert.equal((await post(app, { events: [event()], reporter_id: randomUUID() }, AUTH)).statusCode, 200);
    for (const reporter_id of ['nope', null, randomUUID().toUpperCase()]) assert.equal((await post(app, { events: [event()], reporter_id }, AUTH)).json<{ error: string }>().error, 'malformed_batch');
    assert.equal((await post(app, { events: [event()], other: 1 }, AUTH)).json<{ error: string }>().error, 'malformed_batch');
  });

  it('marks a silent session Lost contact, keeps it while its reporter beats, records the gap and recovers', async () => {
    const reporter = randomUUID();
    const ref = randomBytes(32).toString('hex');
    assert.equal((await post(app, { events: [event({ session_ref: ref, event_type: 'prompt_submit' })], reporter_id: reporter }, AUTH)).statusCode, 200);
    assert.equal((await view(ref)).status, 'working');
    // Events five minutes old, but the reporter is still beating: in contact.
    await age('events', 'received_at', 'session_ref', ref);
    assert.equal((await view(ref)).status, 'working');
    // The reporter has been silent too: Lost contact, needing attention.
    await age('reporters', 'last_seen_at', 'reporter_id', reporter);
    const lost = await view(ref);
    assert.deepEqual([lost.status, lost.needs_attention], ['lost_contact', true]);
    const open = (await app.inject({ method: 'GET', url: `/v1/sessions/${ref}/events`, headers: AUTH })).json<{ contact_gaps: { lost_at: string; restored_at: string | null }[] }>();
    assert.deepEqual(open.contact_gaps, [{ lost_at: lost.last_seen_at, restored_at: null }]);
    assert.equal((await app.inject({ method: 'GET', url: '/v1/sessions?status=lost_contact', headers: AUTH })).json<{ sessions: { session_ref: string }[] }>().sessions.some((s) => s.session_ref === ref), true);
    // The next heartbeat restores the derived status and records the gap.
    assert.equal((await heartbeat({ reporter_id: reporter })).statusCode, 200);
    assert.equal((await view(ref)).status, 'working');
    const closed = (await app.inject({ method: 'GET', url: `/v1/sessions/${ref}/events`, headers: AUTH })).json<{ contact_gaps: { lost_at: string; restored_at: string | null }[] }>().contact_gaps;
    assert.equal(closed.length, 1);
    assert.equal(closed[0]?.lost_at, lost.last_seen_at);
    assert.ok(closed[0]?.restored_at !== null && (closed[0]?.restored_at ?? '') > (closed[0]?.lost_at ?? ''));
    // A second heartbeat opens no new gap.
    await heartbeat({ reporter_id: reporter });
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM contact_gaps WHERE reporter_id = $1', [reporter])).rows[0]?.n, 1);
  });

  it('never marks an Ended session, and judges a session without a reporter by its events alone', async () => {
    const ended = randomBytes(32).toString('hex');
    const legacy = randomBytes(32).toString('hex');
    await post(app, { events: [event({ session_ref: ended, event_type: 'session_end' }), event({ session_ref: legacy, event_type: 'agent_stop' })] }, AUTH);
    await age('events', 'received_at', 'session_ref', ended);
    await age('events', 'received_at', 'session_ref', legacy);
    assert.equal((await view(ended)).status, 'ended');
    assert.equal((await view(legacy)).status, 'lost_contact');
    // A new event is new contact.
    await post(app, { events: [event({ session_ref: legacy, event_type: 'prompt_submit', observed_at: '2026-12-19T10:00:01.000Z' })] }, AUTH);
    assert.equal((await view(legacy)).status, 'working');
  });

  it('follows the reporter that delivered a session’s latest batch', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const ref = randomBytes(32).toString('hex');
    await post(app, { events: [event({ session_ref: ref, event_type: 'prompt_submit' })], reporter_id: a }, AUTH);
    await post(app, { events: [event({ session_ref: ref, event_type: 'tool_use_start', observed_at: '2026-12-19T10:00:01.000Z' })], reporter_id: b }, AUTH);
    await age('events', 'received_at', 'session_ref', ref);
    await age('reporters', 'last_seen_at', 'reporter_id', b);
    assert.equal((await view(ref)).status, 'lost_contact', 'reporter a beating does not vouch for it');
    await heartbeat({ reporter_id: b });
    assert.equal((await view(ref)).status, 'working');
  });
});
