/**
 * Reporter enrollment and credentials through the API (D-037 §5, step 7d): enrollment codes, enrollment,
 * write-only bearer credentials bound to one reporter ID and team, rotation with a 10-minute overlap,
 * revocation on the next request, re-enrollment, and the device list.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { COOKIE } from '../src/web.js';
import { createAppDatabase } from './support/app-role.js';
import { event } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';
import { addMember, createTeam, createUser } from './support/team.js';

const HOST = 'a2a.test';
const SAME = { host: HOST, origin: `https://${HOST}`, 'x-a2a': '1' };
const secret = () => randomBytes(32).toString('base64url');

let cluster: TestCluster;
let pool: pg.Pool;
let admin: pg.Pool;
let app: FastifyInstance;
let teamA: string;
let teamB: string;
let ada: Awaited<ReturnType<typeof createUser>>;
let grace: Awaited<ReturnType<typeof createUser>>;
let bob: Awaited<ReturnType<typeof createUser>>;

before(async () => {
  cluster = await createCluster();
  const created = await createAppDatabase(cluster);
  pool = createPool(created.url);
  assert.ok((await migrate(pool)).ok);
  admin = new pg.Pool({ connectionString: cluster.url(new URL(created.url).pathname.slice(1)) });
  teamA = await createTeam(pool, 'Team A');
  teamB = await createTeam(pool, 'Team B');
  ada = await createUser(pool, teamA, 'ada', 'owner');
  grace = await createUser(pool, teamA, 'grace');
  bob = await createUser(pool, teamB, 'bob');
  app = buildApp({ devToken: undefined, pool, web: {} });
});
after(async () => {
  await app?.close();
  await admin?.end();
  await cluster?.destroy();
});

const asUser = (cookie: string, path: string, body: unknown) =>
  app.inject({ method: 'POST', url: path, headers: { ...SAME, cookie: `${COOKIE}=${cookie}`, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
const asReporter = (credential: string, path: string, body: unknown) =>
  app.inject({ method: 'POST', url: path, headers: { host: HOST, authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
const enroll = (body: unknown) => app.inject({ method: 'POST', url: '/v1/reporter/enroll', headers: { host: HOST, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
const codeFor = async (cookie: string, body: Record<string, string>) => {
  const response = await asUser(cookie, '/v1/enrollment-codes', body);
  assert.equal(response.statusCode, 200, response.body);
  return response.json<{ code: string }>().code;
};
/** Enrolls a new reporter ID for the user of `cookie` in `teamId`; returns its credential. */
async function enrolled(cookie: string, teamId: string, reporterId: string = randomUUID(), label?: string) {
  const s = secret();
  const response = await enroll({ code: await codeFor(cookie, { team_id: teamId }), reporter_id: reporterId, secret: s, ...(label === undefined ? {} : { label }) });
  assert.equal(response.statusCode, 200, response.body);
  return { reporterId, secret: s, credential: `${reporterId}.${s}` };
}

describe('enrollment codes', () => {
  it('are issued to people for themselves only, admins included', async () => {
    assert.match(await codeFor(grace.cookie, { team_id: teamA }), /^[A-Za-z0-9_-]{22}$/);
    assert.equal((await asUser(ada.cookie, '/v1/enrollment-codes', { team_id: teamA, login: 'grace' })).statusCode, 403, 'an admin cannot enroll for a member');
    assert.equal((await asUser(grace.cookie, '/v1/enrollment-codes', { team_id: teamA, login: 'ada' })).statusCode, 403, 'members cannot enroll for others');
    assert.equal((await asUser(ada.cookie, '/v1/enrollment-codes', { team_id: teamA, login: 'bob' })).statusCode, 403, 'whoever it is');
    assert.equal((await asUser(grace.cookie, '/v1/enrollment-codes', { team_id: teamB })).statusCode, 404, 'not their team');
    assert.equal((await app.inject({ method: 'POST', url: '/v1/enrollment-codes', headers: { ...SAME, cookie: `${COOKIE}=${grace.cookie}`, origin: 'https://evil.test', 'content-type': 'application/json' }, payload: '{}' })).statusCode, 403);
    const rows = (await admin.query('SELECT code_hash FROM enrollment_codes')).rows;
    assert.ok(rows.every((r) => r.code_hash.length === 32), 'only hashes stored');
  });
});

describe('enrollment', () => {
  it('works once per code, before expiry, with well-formed input only', async () => {
    const code = await codeFor(grace.cookie, { team_id: teamA });
    const reporterId = randomUUID();
    assert.equal((await enroll({ code, reporter_id: reporterId, secret: 'short' })).statusCode, 400);
    assert.equal((await enroll({ code, reporter_id: 'not-a-uuid', secret: secret() })).statusCode, 400);
    assert.equal((await enroll({ code, reporter_id: reporterId, secret: secret(), label: 'x\u0000' })).statusCode, 400);
    assert.equal((await enroll({ code, reporter_id: reporterId, secret: secret(), team_id: teamB })).statusCode, 400, 'no other fields');
    assert.equal((await enroll({ code, reporter_id: reporterId, secret: secret(), label: 'laptop' })).statusCode, 200);
    assert.deepEqual((await enroll({ code, reporter_id: randomUUID(), secret: secret() })).json(), { error: 'invalid_enrollment_code' });
    const late = await codeFor(grace.cookie, { team_id: teamA });
    await admin.query("UPDATE enrollment_codes SET expires_at = now() - interval '1 second' WHERE used_at IS NULL");
    assert.deepEqual((await enroll({ code: late, reporter_id: randomUUID(), secret: secret() })).json(), { error: 'invalid_enrollment_code' });
    assert.deepEqual((await enroll({ code: randomBytes(16).toString('base64url'), reporter_id: randomUUID(), secret: secret() })).json(), { error: 'invalid_enrollment_code' });
  });

  it('refuses to take over an installation active for someone else, and re-enrolls the owner’s', async () => {
    const mine = await enrolled(grace.cookie, teamA);
    const theft = await enroll({ code: await codeFor(bob.cookie, { team_id: teamB }), reporter_id: mine.reporterId, secret: secret() });
    assert.deepEqual([theft.statusCode, theft.json()], [409, { error: 'reporter_already_enrolled' }]);
    assert.equal((await asReporter(mine.credential, '/v1/heartbeat', { reporter_id: mine.reporterId })).statusCode, 200, 'still the owner’s');
    const again = await enrolled(grace.cookie, teamA, mine.reporterId);
    assert.equal((await asReporter(mine.credential, '/v1/heartbeat', { reporter_id: mine.reporterId })).statusCode, 401, 'the old secret is replaced');
    assert.equal((await asReporter(again.credential, '/v1/heartbeat', { reporter_id: mine.reporterId })).statusCode, 200);
  });
});

describe('reporter credentials', () => {
  it('write to their own team only, speak only for their own reporter ID, and cannot read', async () => {
    const r = await enrolled(grace.cookie, teamA);
    const e = event();
    const stored = await asReporter(r.credential, '/v1/events', { reporter_id: r.reporterId, events: [e] });
    assert.equal(stored.json().accepted, 1);
    assert.deepEqual((await admin.query('SELECT team_id::text AS t FROM events WHERE event_id = $1', [e['event_id']])).rows, [{ t: teamA }]);
    const withoutId = event();
    assert.equal((await asReporter(r.credential, '/v1/events', { events: [withoutId] })).json().accepted, 1);
    assert.equal((await admin.query('SELECT 1 FROM session_reporters WHERE session_ref = $1 AND reporter_id = $2', [withoutId['session_ref'], r.reporterId])).rowCount, 1, 'contact recorded for the credential’s reporter');
    const other = randomUUID();
    assert.deepEqual((await asReporter(r.credential, '/v1/events', { reporter_id: other, events: [event()] })).json(), { error: 'forbidden' });
    assert.equal((await asReporter(r.credential, '/v1/heartbeat', { reporter_id: other })).statusCode, 403);
    assert.equal((await asReporter(r.credential, '/v1/events', { events: [event()], team_id: teamB })).statusCode, 400, 'no team field');
    const read = await app.inject({ method: 'GET', url: '/v1/sessions', headers: { host: HOST, authorization: `Bearer ${r.credential}` } });
    assert.deepEqual([read.statusCode, read.body], [403, '{"error":"forbidden"}'], 'write-only');
    for (const bad of [`${r.reporterId}.${secret()}`, `${randomUUID()}.${r.secret}`, r.secret, randomBytes(32).toString('hex')]) {
      assert.equal((await asReporter(bad, '/v1/heartbeat', { reporter_id: r.reporterId })).statusCode, 401);
    }
  });

  it('rotate to a new secret, keeping the old one for 10 minutes, idempotently', async () => {
    const r = await enrolled(grace.cookie, teamA);
    const next = secret();
    assert.deepEqual((await asReporter(r.credential, '/v1/reporter/rotate', { secret: next })).json(), { rotated: true });
    assert.deepEqual((await asReporter(r.credential, '/v1/reporter/rotate', { secret: next })).json(), { rotated: true }, 'a repeated rotation (lost answer) succeeds');
    const fresh = `${r.reporterId}.${next}`;
    assert.equal((await asReporter(fresh, '/v1/heartbeat', { reporter_id: r.reporterId })).statusCode, 200);
    assert.equal((await asReporter(r.credential, '/v1/heartbeat', { reporter_id: r.reporterId })).statusCode, 200, 'old secret within 10 minutes');
    const window = (await admin.query('SELECT extract(epoch FROM previous_valid_until - now())::int AS s FROM reporter_credentials WHERE reporter_id = $1', [r.reporterId])).rows[0].s;
    assert.ok(window > 590 && window <= 600, String(window));
    await admin.query("UPDATE reporter_credentials SET previous_valid_until = now() - interval '1 second' WHERE reporter_id = $1", [r.reporterId]);
    assert.equal((await asReporter(r.credential, '/v1/heartbeat', { reporter_id: r.reporterId })).statusCode, 401, 'old secret after 10 minutes');
    assert.equal((await asReporter(fresh, '/v1/reporter/rotate', { secret: 'nope' })).statusCode, 400);
    assert.equal((await asReporter(`${r.reporterId}.${secret()}`, '/v1/reporter/rotate', { secret: secret() })).statusCode, 401);
  });

  it('are revoked by their owner or a team admin, effective on the next request; others cannot', async () => {
    const own = await enrolled(grace.cookie, teamA, randomUUID(), 'desktop');
    assert.equal((await asUser(bob.cookie, `/v1/reporters/${own.reporterId}/revoke`, {})).statusCode, 404, 'another team');
    const adas = await enrolled(ada.cookie, teamA);
    assert.equal((await asUser(grace.cookie, `/v1/reporters/${adas.reporterId}/revoke`, {})).statusCode, 404, 'a member cannot revoke an admin’s device');
    assert.deepEqual((await asUser(grace.cookie, `/v1/reporters/${own.reporterId}/revoke`, {})).json(), { revoked: true });
    assert.equal((await asReporter(own.credential, '/v1/events', { events: [event()] })).statusCode, 401);
    assert.equal((await asReporter(own.credential, '/v1/reporter/rotate', { secret: secret() })).statusCode, 401);
    const graces = await enrolled(grace.cookie, teamA);
    assert.deepEqual((await asUser(ada.cookie, `/v1/reporters/${graces.reporterId}/revoke`, {})).json(), { revoked: true }, 'an admin revokes a member’s device');
    assert.equal((await asReporter(graces.credential, '/v1/heartbeat', { reporter_id: graces.reporterId })).statusCode, 401);
  });

  it('are listed to their owner, and to admins for the whole team, without secrets', async () => {
    const list = async (cookie: string) => (await app.inject({ method: 'GET', url: '/v1/reporters', headers: { host: HOST, cookie: `${COOKIE}=${cookie}` } })).json<{ reporters: Record<string, unknown>[] }>().reporters;
    const graces = await list(grace.cookie);
    assert.ok(graces.length > 0 && graces.every((r) => r['mine'] === true && r['team_id'] === teamA));
    const adas = await list(ada.cookie);
    assert.ok(adas.some((r) => r['mine'] === false) && adas.every((r) => r['team_id'] === teamA));
    assert.deepEqual(await list(bob.cookie), []);
    assert.deepEqual(Object.keys(graces[0] ?? {}).sort(), ['enrolled_at', 'label', 'mine', 'owner', 'reporter_id', 'revoked_at', 'rotated_at', 'team_id']);
    await addMember(pool, teamB, grace.userId);
    assert.equal((await list(grace.cookie)).length, graces.length, 'joining another team shows nothing of it');
  });
});
