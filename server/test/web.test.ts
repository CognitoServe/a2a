/**
 * Team-mode sign-in (D-037 step 7c): admin bootstrap, invitations, login with lockout and delay, login sessions,
 * CSRF checks, security headers, the dashboard on the API's origin, and team-scoped reads with a session cookie.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import type { NormalizedEvent } from '../src/schema.js';
import { storeEvents } from '../src/store.js';
import { COOKIE, CSP, failureDelayMs } from '../src/web.js';
import { runAdmin } from '../scripts/admin.js';
import { createAppDatabase } from './support/app-role.js';
import { event } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';
import { createUser } from './support/team.js';

const HOST = 'a2a.test';
const SAME = { host: HOST, origin: `https://${HOST}`, 'x-a2a': '1', 'sec-fetch-site': 'same-origin' };
const PASSWORD = `pw-${randomBytes(9).toString('base64url')}`;

let cluster: TestCluster;
let pool: pg.Pool;
let admin: pg.Pool;
let url: string;
let app: FastifyInstance;
let dashboard: string;
const delays: number[] = [];

before(async () => {
  cluster = await createCluster();
  const created = await createAppDatabase(cluster);
  url = created.url;
  pool = createPool(url);
  assert.ok((await migrate(pool)).ok);
  admin = new pg.Pool({ connectionString: cluster.url(new URL(url).pathname.slice(1)) });
  dashboard = mkdtempSync(join(tmpdir(), 'a2a-dash-'));
  writeFileSync(join(dashboard, 'index.html'), '<!doctype html><title>A2A</title>');
  mkdirSync(join(dashboard, 'assets'));
  writeFileSync(join(dashboard, 'assets', 'app.js'), 'export {};');
  writeFileSync(join(dashboard, '.secret'), 'hidden');
  app = buildApp({ devToken: undefined, pool, web: { dashboardDir: dashboard, sleep: async (ms) => void delays.push(ms) } });
});
after(async () => {
  await app?.close();
  await admin?.end();
  await cluster?.destroy();
  rmSync(dashboard, { recursive: true, force: true });
});

const cookieOf = (response: { headers: Record<string, unknown> }) => {
  const header = String(response.headers['set-cookie'] ?? '');
  return /^__Host-a2a=([A-Za-z0-9_-]{43});/.exec(header)?.[1];
};
const post = (path: string, body: unknown, extra: Record<string, string> = {}, remoteAddress = '127.0.0.1') =>
  app.inject({ method: 'POST', url: path, remoteAddress, headers: { ...SAME, 'content-type': 'application/json', ...extra }, payload: JSON.stringify(body) });
const get = (path: string, cookie?: string) => app.inject({ method: 'GET', url: path, headers: { host: HOST, ...(cookie === undefined ? {} : { cookie: `${COOKIE}=${cookie}` }) } });
const tokenOf = (link: string) => /#invite=([A-Za-z0-9_-]{43})\n$/.exec(link)?.[1] ?? '';
const env = () => ({ A2A_DATABASE_URL: url });

describe('admin command', () => {
  it('bootstraps the first team and admin once, printing only a single-use link', async () => {
    const result = await runAdmin(['bootstrap', 'Platform', '--url', 'https://a2a.test'], env());
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^https:\/\/a2a\.test\/#invite=[A-Za-z0-9_-]{43}\n$/);
    assert.ok(!result.stderr.includes(tokenOf(result.stdout)));
    assert.deepEqual((await runAdmin(['bootstrap', 'Platform', '--url', 'http://a2a.test'], env())).code, 1, 'https only');
    assert.equal((await runAdmin(['invite', 'Nobody', '--url', 'https://a2a.test'], env())).stderr, 'a2a-admin: no team has that name\n');
    assert.equal((await runAdmin(['bootstrap'], env())).code, 1);
  });
});

describe('accounts and sign-in', () => {
  let adminCookie: string;
  let teamA: string;

  it('creates an account from an invitation, with password rules, and the invitation works once', async () => {
    const link = (await runAdmin(['add-team', 'Team A', '--url', 'https://a2a.test'], env())).stdout;
    const token = tokenOf(link);
    const account = { token, login: 'ada', display_name: 'Ada L.', password: PASSWORD };
    assert.equal((await post('/v1/auth/accept', { ...account, password: 'short' })).json().error, 'password_too_short');
    assert.equal((await post('/v1/auth/accept', { ...account, password: 'password1234' })).json().error, 'password_too_common');
    assert.equal((await post('/v1/auth/accept', { ...account, password: 'my-ada-password-x' })).json().error, 'password_too_common', 'contains the login');
    assert.equal((await post('/v1/auth/accept', { ...account, login: 'Ada Lovelace' })).json().error, 'invalid_login');
    assert.equal((await post('/v1/auth/accept', { ...account, display_name: 'x\u202e' })).json().error, 'invalid_display_name');
    const accepted = await post('/v1/auth/accept', account);
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.match([accepted.headers['set-cookie']].flat().map(String)[0] ?? '', /^__Host-a2a=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=604800$/);
    const body = accepted.json();
    assert.deepEqual([body.user, body.teams.map((t: { name: string; role: string }) => [t.name, t.role])], [{ login: 'ada', display_name: 'Ada L.', email: null, has_password: true }, [['Team A', 'owner']]]);
    teamA = body.teams[0].team_id;
    adminCookie = cookieOf(accepted) ?? '';
    const again = await post('/v1/auth/accept', { ...account, login: 'ada2' });
    assert.deepEqual([again.statusCode, again.body], [400, '{"error":"invalid_invitation"}']);
    const expired = tokenOf((await runAdmin(['invite', 'Team A', '--url', 'https://a2a.test'], env())).stdout);
    await admin.query("UPDATE invitations SET expires_at = now() - interval '1 second' WHERE used_at IS NULL");
    assert.equal((await post('/v1/auth/accept', { ...account, token: expired, login: 'late' })).json().error, 'invalid_invitation');
  });

  it('signs in with one fixed failure for wrong passwords and unknown accounts, delays repeat failures and locks the account', async () => {
    delays.length = 0;
    const wrong = await post('/v1/auth/login', { login: 'ada', password: `${PASSWORD}x` });
    const unknown = await post('/v1/auth/login', { login: 'nobody', password: PASSWORD });
    assert.deepEqual([wrong.statusCode, wrong.body, wrong.headers['set-cookie']], [401, '{"error":"invalid_credentials"}', undefined]);
    assert.deepEqual([unknown.statusCode, unknown.body], [wrong.statusCode, wrong.body]);
    const ok = await post('/v1/auth/login', { login: 'ADA', password: PASSWORD });
    assert.equal(ok.statusCode, 200, 'logins are case-insensitive');
    assert.ok(cookieOf(ok));
    for (let i = 0; i < 10; i++) await post('/v1/auth/login', { login: 'ada', password: `wrong-${i}-password` });
    assert.deepEqual(delays.slice(2, 6), [failureDelayMs(1), failureDelayMs(2), failureDelayMs(3), failureDelayMs(4)]);
    assert.ok(delays.at(-1)! >= 4_000, 'the delay grows per source address');
    // One address can use up only half the account's limit (PR-06); a second one reaches it.
    for (let i = 0; i < 5; i++) await post('/v1/auth/login', { login: 'ada', password: `wrong-${i}-password` }, {}, '10.0.0.2');
    assert.equal((await post('/v1/auth/login', { login: 'ada', password: PASSWORD }, {}, '10.0.0.3')).statusCode, 401, 'locked even with the right password');
    await admin.query("UPDATE users SET locked_until = now() - interval '1 second'");
    assert.equal((await post('/v1/auth/login', { login: 'ada', password: PASSWORD }, {}, '10.0.0.3')).statusCode, 200, 'unlocked after the lock period');
  });

  it('refuses state changes that do not come from this origin', async () => {
    const attempts: Record<string, string | undefined>[] = [
      { 'x-a2a': undefined },
      { origin: 'https://evil.test' },
      { origin: `http://${HOST}` },
      { origin: undefined },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
    ];
    for (const change of attempts) {
      const headers = Object.fromEntries(Object.entries({ ...SAME, 'content-type': 'application/json', ...change }).filter(([, v]) => v !== undefined)) as Record<string, string>;
      const response = await app.inject({ method: 'POST', url: '/v1/auth/login', headers, payload: JSON.stringify({ login: 'ada', password: PASSWORD }) });
      assert.deepEqual([response.statusCode, response.body, response.headers['set-cookie']], [403, '{"error":"forbidden"}', undefined], JSON.stringify(change));
    }
    const form = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { ...SAME, 'content-type': 'text/plain' }, payload: 'login=ada' });
    assert.equal(form.statusCode, 415);
  });

  it('reads only the signed-in user’s teams with the cookie; sessions end on logout, idle time and age', async () => {
    const teamB = randomUUID();
    await admin.query("INSERT INTO teams (team_id, name) VALUES ($1, 'Team B')", [teamB]);
    const mine = event();
    const theirs = event();
    const ada = (await admin.query("SELECT user_id::text AS id FROM users WHERE login = 'ada'")).rows[0].id as string;
    await storeEvents(pool, teamA, [mine as unknown as NormalizedEvent], ada);
    await storeEvents(pool, teamB, [theirs as unknown as NormalizedEvent], (await createUser(pool, teamB, 'zed')).userId);
    const list = await get('/api/v1/sessions', adminCookie);
    assert.equal(list.statusCode, 200, list.body);
    assert.deepEqual(list.json().sessions.map((s: { session_ref: string }) => s.session_ref), [mine['session_ref']]);
    assert.equal((await get(`/v1/sessions/${theirs['session_ref']}`, adminCookie)).statusCode, 404);
    assert.equal((await get('/v1/sessions')).statusCode, 401);
    assert.equal((await get('/v1/sessions', randomBytes(32).toString('base64url'))).statusCode, 401);
    assert.equal((await app.inject({ method: 'GET', url: '/v1/sessions', headers: { host: HOST, authorization: `Bearer ${randomBytes(24).toString('hex')}` } })).statusCode, 401);
    assert.equal((await post('/v1/events', { events: [event()] }, { cookie: `${COOKIE}=${adminCookie}` })).statusCode, 401, 'a login session cannot write events');

    const fresh = cookieOf(await post('/v1/auth/login', { login: 'ada', password: PASSWORD })) ?? '';
    assert.equal((await post('/v1/auth/logout', {}, { cookie: `${COOKIE}=${fresh}` })).json().signed_out, true);
    assert.equal((await get('/v1/auth/me', fresh)).statusCode, 401, 'revoked by logout');
    const idle = cookieOf(await post('/v1/auth/login', { login: 'ada', password: PASSWORD })) ?? '';
    await admin.query("UPDATE login_sessions SET last_used_at = now() - interval '12 hours 1 minute' WHERE revoked_at IS NULL AND created_at > now() - interval '5 seconds'");
    assert.equal((await get('/v1/auth/me', idle)).statusCode, 401, 'idle for 12 hours');
    const old = cookieOf(await post('/v1/auth/login', { login: 'ada', password: PASSWORD })) ?? '';
    await admin.query("UPDATE login_sessions SET expires_at = now() - interval '1 second' WHERE revoked_at IS NULL AND created_at > now() - interval '5 seconds' AND last_used_at > now() - interval '1 minute'");
    assert.equal((await get('/v1/auth/me', old)).statusCode, 401, 'older than 7 days');
    assert.equal((await get('/v1/auth/me', adminCookie)).statusCode, 200, 'other sessions unaffected');
  });

  it('lets an admin invite to their own team only; an invited member signs in and joins a second team', async () => {
    assert.equal((await post('/v1/invitations', { team_id: randomUUID(), role: 'member' }, { cookie: `${COOKIE}=${adminCookie}` })).statusCode, 404);
    const created = await post('/v1/invitations', { team_id: teamA, role: 'member' }, { cookie: `${COOKIE}=${adminCookie}` });
    assert.equal(created.statusCode, 200);
    const member = await post('/v1/auth/accept', { token: created.json().token, login: 'grace', display_name: 'Grace', password: PASSWORD });
    assert.deepEqual(member.json().teams.map((t: { role: string }) => t.role), ['member']);
    const memberCookie = cookieOf(member) ?? '';
    assert.equal((await post('/v1/invitations', { team_id: teamA, role: 'member' }, { cookie: `${COOKIE}=${memberCookie}` })).statusCode, 404, 'members cannot invite');
    assert.equal((await post('/v1/invitations', { team_id: teamA, role: 'boss' }, { cookie: `${COOKIE}=${adminCookie}` })).statusCode, 400);
    const second = tokenOf((await runAdmin(['invite', 'Team B', '--url', 'https://a2a.test'], env())).stdout);
    const joined = await post('/v1/auth/accept', { token: second }, { cookie: `${COOKIE}=${memberCookie}` });
    assert.deepEqual(joined.json().teams.map((t: { name: string }) => t.name), ['Team A', 'Team B']);
    assert.equal((await get('/v1/sessions', memberCookie)).json().sessions.length, 2, 'now reads both teams');
  });

  it('changes a password only with the current one and ends every other session', async () => {
    const one = cookieOf(await post('/v1/auth/login', { login: 'grace', password: PASSWORD })) ?? '';
    const two = cookieOf(await post('/v1/auth/login', { login: 'grace', password: PASSWORD })) ?? '';
    assert.equal((await post('/v1/auth/password', { current_password: 'not-the-password', new_password: `${PASSWORD}-2` }, { cookie: `${COOKIE}=${one}` })).statusCode, 401);
    const changed = await post('/v1/auth/password', { current_password: PASSWORD, new_password: `${PASSWORD}-2` }, { cookie: `${COOKIE}=${one}` });
    assert.equal(changed.statusCode, 200);
    const next = cookieOf(changed) ?? '';
    assert.deepEqual([(await get('/v1/auth/me', one)).statusCode, (await get('/v1/auth/me', two)).statusCode, (await get('/v1/auth/me', next)).statusCode], [401, 401, 200]);
    assert.equal((await post('/v1/auth/login', { login: 'grace', password: PASSWORD })).statusCode, 401);
  });

  it('stores no secret in a readable form', async () => {
    const dump = JSON.stringify((await admin.query('SELECT (SELECT json_agg(u) FROM users u) AS u, (SELECT json_agg(s) FROM login_sessions s) AS s, (SELECT json_agg(i) FROM invitations i) AS i')).rows);
    for (const secret of [PASSWORD, adminCookie, Buffer.from(adminCookie, 'base64url').toString('hex')]) assert.ok(!dump.includes(secret));
    assert.ok((await admin.query("SELECT bool_and(password_hash LIKE 'scrypt$17$8$1$%') AS ok FROM users")).rows[0].ok);
  });
});

describe('same-origin dashboard and headers', () => {
  it('serves the dashboard with a strict policy and never files outside it', async () => {
    const page = await get('/');
    assert.deepEqual([page.statusCode, page.headers['content-type'], page.headers['content-security-policy']], [200, 'text/html; charset=utf-8', CSP]);
    assert.deepEqual([page.headers['x-content-type-options'], page.headers['referrer-policy'], page.headers['x-frame-options'], page.headers['cache-control']], ['nosniff', 'no-referrer', 'DENY', 'no-store']);
    assert.equal((await get('/assets/app.js')).headers['content-type'], 'text/javascript; charset=utf-8');
    for (const path of ['/.secret', '/assets/../../etc', '/%2e%2e/x', '/..%5c..%5cwindows', '/missing.js', '/v1/unknown', '/api/v1/unknown']) {
      const response = await get(path);
      assert.equal(response.statusCode, 404, path);
      assert.equal(response.body, '{"error":"not_found"}');
    }
    const api = await get('/v1/auth/me');
    assert.equal(api.headers['content-security-policy'], CSP);
    assert.equal(api.headers['cache-control'], 'no-store');
  });
});
