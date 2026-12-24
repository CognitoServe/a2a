/**
 * Regression tests for the checkpoint 7 security review (EXP-4.17, fixed in EXP-4.18): F1 lockout under
 * simultaneous sign-ins, F2 bounded password hashing, F3 removing members, F5 equal display names, F7 deletion of
 * ended access, F8 admin command role check. F4 and F6 (reporter) are in `team-delivery.test.ts`.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { runAdmin } from '../scripts/admin.js';
import { createInvitation, isDisplayName, LOCKOUT_FAILURES, purgeEndedAccess } from '../src/accounts.js';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { hashPassword, inHashingSlot } from '../src/passwords.js';
import { RateLimitedError } from '../src/rate-limit.js';
import { COOKIE } from '../src/web.js';
import { createAppDatabase } from './support/app-role.js';
import { event } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';
import { addMember, createTeam, createUser } from './support/team.js';

const HOST = 'a2a.test';
const HEADERS = { host: HOST, origin: `https://${HOST}`, 'x-a2a': '1', 'content-type': 'application/json' };
type User = Awaited<ReturnType<typeof createUser>>;

let cluster: TestCluster;
let pool: pg.Pool;
let admin: pg.Pool;
let app: FastifyInstance;
let teamA: string;
let teamB: string;
let ada: User;
let grace: User;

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
  await addMember(pool, teamB, grace.userId);
  app = buildApp({ devToken: undefined, pool, web: { sleep: async () => {} } });
});
after(async () => {
  await app?.close();
  await admin?.end();
  await cluster?.destroy();
});

const post = (url: string, body: unknown, cookie?: string, remoteAddress = '127.0.0.1') =>
  app.inject({ method: 'POST', url, remoteAddress, headers: { ...HEADERS, ...(cookie === undefined ? {} : { cookie: `${COOKIE}=${cookie}` }) }, payload: JSON.stringify(body) });
const get = (url: string, cookie: string) => app.inject({ method: 'GET', url, headers: { host: HOST, cookie: `${COOKIE}=${cookie}` } });
const report = (credential: string, events: unknown[]) =>
  app.inject({ method: 'POST', url: '/v1/events', headers: { host: HOST, authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, payload: JSON.stringify({ events }) });
const codeFor = async (user: User, teamId: string) => (await post('/v1/enrollment-codes', { team_id: teamId }, user.cookie)).json().code as string;
async function device(user: User, teamId: string): Promise<string> {
  const [reporterId, secret] = [randomUUID(), randomBytes(32).toString('base64url')];
  assert.equal((await post('/v1/reporter/enroll', { code: await codeFor(user, teamId), reporter_id: reporterId, secret })).statusCode, 200);
  return `${reporterId}.${secret}`;
}
const count = async (sql: string, values: unknown[] = []) => Number((await admin.query(sql, values)).rows[0].n);

describe('F1: account lockout', () => {
  it('admits no more guesses when they come at the same time from many addresses', async () => {
    const password = `right-${randomBytes(9).toString('hex')}`;
    await admin.query('UPDATE users SET password_hash = $2 WHERE user_id = $1', [grace.userId, await hashPassword(password)]);
    const guess = (value: string, i: number) => post('/v1/auth/login', { login: 'grace', password: value }, undefined, `10.0.0.${i}`);
    const answers = await Promise.all([...Array.from({ length: 15 }, (_, i) => guess(`wrong-${randomBytes(6).toString('hex')}`, i)), guess(password, 99)]);
    assert.ok(answers.every((a) => a.statusCode === 401), 'the right password came after the limit');
    assert.equal(await count("SELECT count(*) AS n FROM audit_log WHERE action = 'login_failed' AND target_id = $1", [grace.userId]), LOCKOUT_FAILURES);
    assert.equal(await count("SELECT count(*) AS n FROM audit_log WHERE action = 'account_locked' AND target_id = $1", [grace.userId]), 1);
    await admin.query('UPDATE users SET locked_until = NULL, failures_since = NULL, failed_logins = 9 WHERE user_id = $1', [grace.userId]);
    assert.equal((await guess(password, 99)).statusCode, 200);
    assert.equal(await count('SELECT failed_logins AS n FROM users WHERE user_id = $1', [grace.userId]), 0, 'a success starts over');
  });
});

describe('F2: password hashing', () => {
  it('runs two at a time, lets sixteen wait and refuses the rest', async () => {
    let running = 0;
    let most = 0;
    const results = await Promise.allSettled(
      Array.from({ length: 25 }, () =>
        inHashingSlot(async () => {
          most = Math.max(most, ++running);
          await new Promise((resolve) => setTimeout(resolve, 5));
          running--;
        }),
      ),
    );
    assert.equal(most, 2);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 18);
    assert.ok(results.every((r) => r.status === 'fulfilled' || r.reason instanceof RateLimitedError));
    await assert.rejects(inHashingSlot(async () => Promise.reject(new Error('x'))), /x/);
    assert.equal(await inHashingSlot(async () => 1), 1, 'slots are given back');
  });

  it('is not caused by made-up invitations, and one address gets three attempts at a time', async () => {
    const account = { login: 'nobody', display_name: 'Nobody', password: 'a long enough phrase' };
    let release = () => {};
    const blocked = new Promise<void>((resolve) => (release = resolve));
    const slots = Array.from({ length: 18 }, () => inHashingSlot(() => blocked)); // every slot and waiting place taken
    try {
      const fake = await post('/v1/auth/accept', { token: randomBytes(32).toString('base64url'), ...account });
      assert.deepEqual([fake.statusCode, fake.body], [400, '{"error":"invalid_invitation"}'], 'answered without a hash');
      const { token } = await createInvitation(pool, teamA, 'member', undefined);
      const busy = await post('/v1/auth/accept', { token, ...account });
      assert.deepEqual([busy.statusCode, busy.body], [429, '{"error":"rate_limited"}']);
      const before = await count('SELECT failed_logins AS n FROM users WHERE user_id = $1', [ada.userId]);
      assert.equal((await post('/v1/auth/login', { login: 'ada', password: 'x' })).statusCode, 429);
      assert.equal(await count('SELECT failed_logins AS n FROM users WHERE user_id = $1', [ada.userId]), before, 'a refused attempt is not counted');
    } finally {
      release();
      await Promise.all(slots);
    }
    const same = await Promise.all(Array.from({ length: 5 }, () => post('/v1/auth/login', { login: 'nobody-here', password: 'x' }, undefined, '10.9.9.9')));
    assert.deepEqual(same.map((r) => r.statusCode).sort(), [401, 401, 401, 429, 429]);
    assert.equal((await post('/v1/auth/login', { login: 'nobody-here', password: 'x' }, undefined, '10.9.9.9')).statusCode, 401, 'and may try again afterwards');
  });
});

describe('F3: removing a member', () => {
  it('is for admins of the team; ends access, devices, codes and invitations in that team only', async () => {
    const eve = await createUser(pool, teamA, 'eve', 'admin');
    await addMember(pool, teamB, eve.userId);
    const [inA, inB] = [await device(eve, teamA), await device(eve, teamB)];
    const e = event();
    assert.equal((await report(inA, [e])).json().accepted, 1);
    const pendingCode = await codeFor(eve, teamA);
    const pendingInvitation = (await post('/v1/invitations', { team_id: teamA, role: 'member' }, eve.cookie)).json().token as string;
    const remove = (by: User, teamId: string, login: string) => post(`/v1/teams/${teamId}/members/remove`, { login }, by.cookie);

    assert.equal((await remove(grace, teamA, 'eve')).statusCode, 404, 'not an admin');
    assert.equal((await remove(ada, teamB, 'eve')).statusCode, 404, 'not a member of that team');
    assert.equal((await get(`/v1/teams/${teamA}/members`, grace.cookie)).statusCode, 404);
    assert.equal((await get(`/v1/teams/${teamB}/members`, ada.cookie)).statusCode, 404);
    assert.equal((await remove(ada, teamA, 'nobody')).statusCode, 404);
    const listed = (await get(`/v1/teams/${teamA}/members`, ada.cookie)).json().members;
    assert.deepEqual(listed.map((m: { login: string; role: string }) => [m.login, m.role]), [['ada', 'owner'], ['eve', 'admin'], ['grace', 'member']]);
    assert.ok(!JSON.stringify(listed).includes(eve.userId));

    assert.equal((await remove(ada, teamA, 'eve')).statusCode, 200);
    assert.equal((await report(inA, [event()])).statusCode, 401, 'device refused at once');
    assert.equal((await report(inB, [event()])).statusCode, 200, 'the other team is unaffected');
    assert.deepEqual((await get('/v1/auth/me', eve.cookie)).json().teams.map((t: { name: string }) => t.name), ['Team B']);
    assert.equal((await get(`/v1/sessions/${e['session_ref'] as string}`, eve.cookie)).statusCode, 404);
    assert.equal((await post('/v1/reporter/enroll/check', { code: pendingCode })).statusCode, 400);
    assert.equal((await post('/v1/reporter/enroll', { code: pendingCode, reporter_id: randomUUID(), secret: randomBytes(32).toString('base64url') })).statusCode, 400);
    assert.equal((await post('/v1/auth/accept', { token: pendingInvitation }, eve.cookie)).statusCode, 400, 'cannot invite themself back');
    assert.deepEqual((await admin.query("SELECT actor_user_id::text AS a, target_id::text AS t FROM audit_log WHERE action = 'member_removed'")).rows, [{ a: ada.userId, t: eve.userId }]);
    const last = await remove(ada, teamA, 'ada');
    assert.deepEqual([last.statusCode, last.body], [409, '{"error":"last_owner"}']);
  });

  it('refuses a device or code whose owner is not a member, however the membership ended', async () => {
    const dan = await createUser(pool, teamA, 'dan');
    const credential = await device(dan, teamA);
    const code = await codeFor(dan, teamA);
    await admin.query('DELETE FROM memberships WHERE user_id = $1', [dan.userId]);
    assert.equal((await report(credential, [event()])).statusCode, 401);
    assert.equal((await post('/v1/reporter/enroll', { code, reporter_id: randomUUID(), secret: randomBytes(32).toString('base64url') })).statusCode, 400);
  });

  it('keeps one owner when two remove each other at the same time', async () => {
    const team = await createTeam(pool, 'Pair');
    const [x, y] = [await createUser(pool, team, 'pair-x', 'owner'), await createUser(pool, team, 'pair-y', 'owner')];
    await Promise.all([post(`/v1/teams/${team}/members/remove`, { login: 'pair-y' }, x.cookie), post(`/v1/teams/${team}/members/remove`, { login: 'pair-x' }, y.cookie)]);
    assert.equal(await count("SELECT count(*) AS n FROM memberships WHERE team_id = $1 AND role = 'owner'", [team]), 1);
  });
});

describe('F5: equal display names', () => {
  it('are shown with the login, which a display name cannot contain', async () => {
    const twin = await createUser(pool, teamA, 'twin');
    await admin.query("UPDATE users SET display_name = 'GRACE name' WHERE user_id = $1", [twin.userId]);
    const [a, b] = [event(), event()];
    await report(await device(grace, teamA), [a]);
    await report(await device(twin, teamA), [b]);
    const owner = async (ref: unknown) => (await get(`/v1/sessions/${ref as string}`, ada.cookie)).json().session.owner;
    assert.deepEqual([await owner(a['session_ref']), await owner(b['session_ref'])], ['grace name @grace', 'GRACE name @twin']);
    const owners = (await get('/v1/reporters', ada.cookie)).json().reporters.map((r: { owner: string }) => r.owner);
    assert.ok(owners.includes('grace name @grace') && owners.includes('GRACE name @twin'));
    for (const bad of ['Grace @grace', 'Grace\u200bname', 'Grace  name', 'Grace\u00a0name', '\uff27race', ' Grace']) assert.equal(isDisplayName(bad), false, JSON.stringify(bad));
    for (const good of ['Grace Hopper', 'Žofie Nováková', '山田 太郎', "O'Neil (ops)"]) assert.equal(isDisplayName(good), true, good);
  });
});

describe('F7: ended access', () => {
  it('is deleted; live sign-ins, invitations and codes stay', async () => {
    for (const table of ['login_sessions', 'invitations', 'enrollment_codes']) await admin.query(`DELETE FROM ${table}`);
    const hash = () => randomBytes(32);
    await admin.query("INSERT INTO login_sessions (session_hash, user_id, expires_at, revoked_at, last_used_at) VALUES ($1, $5, now() + interval '1 day', NULL, now()), ($2, $5, now() - interval '1 second', NULL, now()), ($3, $5, now() + interval '1 day', now(), now()), ($4, $5, now() + interval '1 day', NULL, now() - interval '13 hours')", [hash(), hash(), hash(), hash(), ada.userId]);
    await admin.query("INSERT INTO invitations (token_hash, team_id, role, expires_at, used_at) VALUES ($1, $4, 'member', now() + interval '1 hour', NULL), ($2, $4, 'member', now() - interval '1 second', NULL), ($3, $4, 'member', now() + interval '1 hour', now())", [hash(), hash(), hash(), teamA]);
    await admin.query("INSERT INTO enrollment_codes (code_hash, team_id, user_id, created_by, expires_at, used_at) VALUES ($1, $4, $5, $5, now() + interval '1 hour', NULL), ($2, $4, $5, $5, now() - interval '1 second', NULL), ($3, $4, $5, $5, now() + interval '1 hour', now())", [hash(), hash(), hash(), teamA, ada.userId]);
    await purgeEndedAccess(pool);
    for (const table of ['login_sessions', 'invitations', 'enrollment_codes']) assert.equal(await count(`SELECT count(*) AS n FROM ${table}`), 1, table);
  });
});

describe('F8: the admin command', () => {
  it('refuses a role that skips row-level security before creating anything', async () => {
    await admin.query('CREATE DATABASE fresh');
    const result = await runAdmin(['bootstrap', 'T', '--url', 'https://a2a.test'], { A2A_DATABASE_URL: cluster.url('fresh') });
    assert.deepEqual(result, { code: 1, stdout: '', stderr: 'a2a-admin: failed (database_role_bypasses_rls)\n' });
    const fresh = new pg.Client({ connectionString: cluster.url('fresh') });
    await fresh.connect();
    assert.equal((await fresh.query("SELECT 1 FROM information_schema.tables WHERE table_schema = 'public'")).rowCount, 0);
    await fresh.end();
  });
});
