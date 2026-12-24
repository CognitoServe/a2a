/** Accounts (D-068): sign-up, recovery, Google and GitHub, sessions and deletion, including the ways to abuse them. */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import pg from 'pg';

import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import type { Mail } from '../src/mail.js';
import { migrate } from '../src/migrate.js';
import { COOKIE } from '../src/web.js';
import { createAppDatabase } from './support/app-role.js';
import { startFakeProvider, type FakeProvider, type Person } from './support/fake-provider.js';
import { event } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';
import { createTeam, createUser } from './support/team.js';

const HOST = 'a2a.test';
const PASSWORD = 'violet-harbour-93-lamp';
const HEADERS = { host: HOST, origin: `https://${HOST}`, 'x-a2a': '1', 'content-type': 'application/json' };

let cluster: TestCluster;
let pool: pg.Pool;
let admin: pg.Pool;
let provider: FakeProvider;
let app: FastifyInstance;
let invited: FastifyInstance;
const mail: Mail[] = [];
const secrets = { google: randomBytes(16).toString('hex'), github: randomBytes(16).toString('hex') };
let address = 1;

before(async () => {
  [cluster, provider] = await Promise.all([createCluster(), startFakeProvider()]);
  const created = await createAppDatabase(cluster);
  pool = createPool(created.url);
  assert.ok((await migrate(pool)).ok);
  admin = new pg.Pool({ connectionString: cluster.url(new URL(created.url).pathname.slice(1)) });
  const web = {
    sleep: async () => {},
    publicUrl: `https://${HOST}`,
    sendMail: async (m: Mail) => void mail.push(m),
    oauth: { google: { clientId: 'g', clientSecret: secrets.google, endpoints: provider.google }, github: { clientId: 'h', clientSecret: secrets.github, endpoints: provider.github } },
  };
  app = buildApp({ devToken: undefined, pool, web: { ...web, signup: 'open' } });
  invited = buildApp({ devToken: undefined, pool: createPool(created.url), web });
});
after(async () => {
  await Promise.all([app?.close(), invited?.close(), admin?.end(), provider?.close()]);
  await cluster?.destroy();
});
beforeEach(() => {
  mail.length = 0;
  address += 1; // each test from its own address: limits are per address
});

const cookieHeader = (cookie?: string, extra?: string) => {
  const parts = [...(cookie === undefined ? [] : [`${COOKIE}=${cookie}`]), ...(extra === undefined ? [] : [extra])];
  return parts.length === 0 ? {} : { cookie: parts.join('; ') };
};
const post = (url: string, body: unknown, cookie?: string, on = app, extra: Record<string, string> = {}) =>
  on.inject({ method: 'POST', url, remoteAddress: `10.0.0.${address}`, headers: { ...HEADERS, ...cookieHeader(cookie), ...extra }, payload: JSON.stringify(body) });
const get = (url: string, cookie?: string, on = app, extra?: string) => on.inject({ method: 'GET', url, remoteAddress: `10.0.0.${address}`, headers: { host: HOST, ...cookieHeader(cookie, extra) } });
const cookies = (r: LightMyRequestResponse) => [r.headers['set-cookie'] ?? []].flat().map(String);
const sessionOf = (r: LightMyRequestResponse) => cookies(r).map((c) => /^__Host-a2a=([A-Za-z0-9_-]{43});/.exec(c)?.[1]).find((c) => c !== undefined);
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));
async function nextMail(): Promise<Mail> {
  for (let i = 0; i < 200 && mail.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  return mail.shift() ?? assert.fail('no mail');
}
const tokenIn = (m: Mail) => /#[a-z]+=([A-Za-z0-9_-]{43})/.exec(m.text)?.[1] ?? assert.fail(m.text);
const newEmail = () => `p${randomBytes(5).toString('hex')}@example.com`;

async function register(email = newEmail()): Promise<{ email: string; cookie: string; login: string }> {
  assert.equal((await post('/v1/auth/register', { email })).statusCode, 200);
  const done = await post('/v1/auth/register/complete', { token: tokenIn(await nextMail()), display_name: 'Test Person', password: PASSWORD });
  assert.equal(done.statusCode, 200, done.body);
  return { email, cookie: sessionOf(done) ?? '', login: done.json().user.login };
}
const userCount = async (email: string) => (await admin.query('SELECT 1 FROM users WHERE email = $1', [email])).rowCount;
/** Goes through a provider sign-in as a browser would; returns the final answer. */
async function through(which: 'google' | 'github', person: Person, options: { body?: Record<string, string>; cookie?: string; on?: FastifyInstance; browser?: string } = {}) {
  const started = await post('/v1/auth/oauth/start', { provider: which, ...options.body }, options.cookie, options.on);
  assert.equal(started.statusCode, 200, started.body);
  const { code, state } = provider.agree(started.json().url, person);
  const browser = options.browser ?? (cookies(started)[0] ?? '').split(';')[0];
  return { started, url: `/api/v1/auth/oauth/${which}/callback?code=${code}&state=${state}`, answer: await get(`/api/v1/auth/oauth/${which}/callback?code=${code}&state=${state}`, undefined, options.on, browser), browser };
}

describe('sign-up by email', () => {
  it('creates the account only from the mailed link, which works once; the person can sign in with the address', async () => {
    const email = newEmail();
    const asked = await post('/v1/auth/register', { email: `  ${email.toUpperCase()} ` });
    assert.deepEqual(asked.json(), { sent: true });
    const message = await nextMail();
    assert.equal(message.to, email);
    assert.match(message.text, new RegExp(`https://${HOST}/#register=`), 'the link uses the configured address');
    assert.equal(await userCount(email), 0, 'nothing exists before the link is opened');
    const token = tokenIn(message);
    assert.equal((await post('/v1/auth/register/complete', { token, display_name: 'Pia', password: 'short' })).json().error, 'password_too_short');
    const done = await post('/v1/auth/register/complete', { token, display_name: 'Pia', password: PASSWORD });
    assert.equal(done.statusCode, 200, 'a refused password does not use up the link');
    assert.deepEqual([done.json().user.email, done.json().teams], [email, []]);
    assert.ok(done.json().user.login.startsWith('pia') && !done.json().user.login.includes(email.split('@')[0]), 'the login name gives nothing of the address away');
    assert.equal((await post('/v1/auth/register/complete', { token, display_name: 'Eve', password: PASSWORD })).json().error, 'invalid_link');
    assert.equal((await post('/v1/auth/login', { login: email, password: PASSWORD })).statusCode, 200);
    assert.equal((await post('/v1/auth/login', { login: done.json().user.login, password: PASSWORD })).statusCode, 200, 'the login name works too');
  });

  it('answers the same for an address that has an account, and tells only that address', async () => {
    const { email } = await register();
    const again = await post('/v1/auth/register', { email });
    assert.deepEqual([again.statusCode, again.json()], [200, { sent: true }]);
    const message = await nextMail();
    assert.match(message.subject, /already have/);
    assert.ok(!/#register=/.test(message.text));
  });

  it('builds links from the configured address, whatever Host the request claims', async () => {
    await app.inject({ method: 'POST', url: '/v1/auth/register', remoteAddress: `10.0.0.${address}`, headers: { ...HEADERS, host: 'evil.example', origin: 'https://evil.example' }, payload: JSON.stringify({ email: newEmail() }) });
    assert.ok(!(await nextMail()).text.includes('evil.example'));
  });

  it('is refused on an invitation-only server, and limited per sender and per address', async () => {
    assert.deepEqual((await get('/v1/auth/options', undefined, invited)).json(), { signup: 'invite', register: false, email: true, providers: ['google', 'github'] });
    assert.equal((await post('/v1/auth/register', { email: newEmail() }, undefined, invited)).json().error, 'signup_closed');
    const target = newEmail();
    const answers = [];
    for (let i = 0; i < 22; i++) answers.push((await post('/v1/auth/register', { email: target })).statusCode);
    assert.deepEqual([answers.slice(0, 20).every((s) => s === 200), answers[21]], [true, 429]);
    await settle();
    assert.equal(mail.length, 3, 'one address receives at most three');
  });
});

describe('password recovery', () => {
  it('resets once, ends every session and the lockout, and never says whether the address exists', async () => {
    const { email, cookie } = await register();
    const [known, unknown] = [await post('/v1/auth/forgot', { email }), await post('/v1/auth/forgot', { email: newEmail() })];
    assert.deepEqual([known.body, known.statusCode], [unknown.body, unknown.statusCode]);
    const token = tokenIn(await nextMail());
    await settle();
    assert.equal(mail.length, 0, 'no mail for an unknown address');
    await admin.query("UPDATE users SET locked_until = now() + interval '15 minutes' WHERE email = $1", [email]);
    const next = 'copper-meadow-41-kite';
    assert.equal((await post('/v1/auth/reset', { token, password: next })).statusCode, 200);
    assert.equal((await get('/v1/auth/me', cookie)).statusCode, 401, 'signed in elsewhere: ended');
    assert.equal((await post('/v1/auth/reset', { token, password: PASSWORD })).json().error, 'invalid_link');
    assert.equal((await post('/v1/auth/login', { login: email, password: PASSWORD })).statusCode, 401);
    assert.equal((await post('/v1/auth/login', { login: email, password: next })).statusCode, 200);
  });

  it('refuses an expired link, and a sign-up link used as a reset link', async () => {
    const { email } = await register();
    await post('/v1/auth/forgot', { email });
    const token = tokenIn(await nextMail());
    await admin.query("UPDATE email_tokens SET expires_at = now() - interval '1 second' WHERE purpose = 'reset'");
    assert.equal((await post('/v1/auth/reset', { token, password: PASSWORD })).json().error, 'invalid_link');
    await post('/v1/auth/register', { email: newEmail() });
    assert.equal((await post('/v1/auth/reset', { token: tokenIn(await nextMail()), password: PASSWORD })).json().error, 'invalid_link');
  });
});

describe('changing the address', () => {
  it('needs a recent sign-in and the mailed link opened while signed in to the same account; the old address is told', async () => {
    const [mia, eve] = [await register(), await register()];
    const next = newEmail();
    await admin.query("UPDATE login_sessions SET authenticated_at = now() - interval '1 hour'");
    assert.equal((await post('/v1/auth/email', { email: next }, mia.cookie)).json().error, 'recent_sign_in_required');
    assert.equal((await post('/v1/auth/confirm', { password: 'wrong-password-123' }, mia.cookie)).statusCode, 401);
    assert.equal((await post('/v1/auth/confirm', { password: PASSWORD }, mia.cookie)).statusCode, 200);
    assert.equal((await post('/v1/auth/email', { email: next }, mia.cookie)).statusCode, 200);
    const token = tokenIn(await nextMail());
    assert.equal((await post('/v1/auth/email/confirm', { token }, eve.cookie)).json().error, 'invalid_link', 'not in another account');
    assert.deepEqual((await post('/v1/auth/email/confirm', { token }, mia.cookie)).json(), { email: next });
    assert.equal((await nextMail()).to, mia.email);
  });
});

describe('Google and GitHub', () => {
  for (const which of ['google', 'github'] as const) {
    it(`${which}: signs up, then signs in to the same account even after the address changed there`, async () => {
      const person = { id: Math.floor(Math.random() * 1e9), email: newEmail(), name: 'Nora @\u202eN' };
      const first = await through(which, person);
      assert.deepEqual([first.answer.statusCode, first.answer.headers['location']], [303, '/#signed-in']);
      const me = (await get('/v1/auth/me', sessionOf(first.answer))).json().user;
      assert.deepEqual([me.email, me.display_name, me.has_password], [person.email, 'Nora N', false]);
      const again = await through(which, { ...person, email: newEmail() });
      assert.equal((await get('/v1/auth/me', sessionOf(again.answer))).json().user.login, me.login);
      assert.ok(provider.seen.includes(secrets[which]));
      assert.ok(!first.started.body.includes(secrets[which]), 'the client secret never reaches the browser');
    });
  }

  it('refuses a callback from another browser, a second use, a wrong state and a cancelled sign-in', async () => {
    const person = { id: 501, email: newEmail() };
    const attack = await through('google', person, { browser: `__Secure-a2a-oauth=${randomBytes(32).toString('base64url')}` });
    assert.equal(attack.answer.headers['location'], '/#sign-in-failed=expired');
    assert.equal(sessionOf(attack.answer), undefined);
    const good = await through('google', person);
    assert.equal(good.answer.headers['location'], '/#signed-in');
    assert.equal((await get(good.url, undefined, app, good.browser)).headers['location'], '/#sign-in-failed=expired');
    const started = await post('/v1/auth/oauth/start', { provider: 'google' });
    const browser = (cookies(started)[0] ?? '').split(';')[0];
    assert.match(cookies(started)[0] ?? '', /; Path=\/api\/v1\/auth\/oauth\/google\/callback; Secure; HttpOnly; SameSite=Lax; Max-Age=600$/);
    const state = new URL(started.json().url).searchParams.get('state');
    assert.equal((await get(`/api/v1/auth/oauth/google/callback?error=access_denied&state=${state}`, undefined, app, browser)).headers['location'], '/#sign-in-failed=cancelled');
  });

  it('never enters an existing account because the address matches, and refuses unverified addresses', async () => {
    const { email } = await register();
    const attack = await through('github', { id: 777, email });
    assert.equal(attack.answer.headers['location'], '/#sign-in-failed=account_exists');
    assert.equal(sessionOf(attack.answer), undefined);
    assert.equal((await through('google', { id: 778, email: newEmail(), verified: false })).answer.headers['location'], '/#sign-in-failed=provider');
    assert.equal((await through('github', { id: 779, email: newEmail(), verified: false })).answer.headers['location'], '/#sign-in-failed=provider');
  });

  it('connects a provider to a signed-in account after a recent sign-in, and keeps one way to sign in', async () => {
    const { email, cookie } = await register();
    const person = { id: 888, email };
    await admin.query("UPDATE login_sessions SET authenticated_at = now() - interval '1 hour'");
    assert.equal((await post('/v1/auth/oauth/start', { provider: 'google', link: 'yes' }, cookie)).json().error, 'recent_sign_in_required');
    await post('/v1/auth/confirm', { password: PASSWORD }, cookie);
    assert.equal((await through('google', person, { body: { link: 'yes' }, cookie })).answer.headers['location'], '/#connected');
    const signedIn = await through('google', person);
    assert.equal((await get('/v1/auth/me', sessionOf(signedIn.answer))).json().user.email, email);
    const other = await register();
    assert.equal((await through('google', person, { body: { link: 'yes' }, cookie: other.cookie })).answer.headers['location'], '/#sign-in-failed=identity_in_use');
    const only = await through('github', { id: 889, email: newEmail() });
    assert.equal((await post('/v1/auth/oauth/unlink', { provider: 'github' }, sessionOf(only.answer))).json().error, 'last_sign_in_method');
    assert.equal((await post('/v1/auth/oauth/unlink', { provider: 'google' }, cookie)).statusCode, 200);
  });

  it('on an invitation-only server creates accounts only for a valid invitation; an outage is reported as such', async () => {
    assert.equal((await through('google', { id: 990, email: newEmail() }, { on: invited })).answer.headers['location'], '/#sign-in-failed=signup_closed');
    const team = await createTeam(pool, `Team ${randomUUID().slice(0, 8)}`);
    const owner = await createUser(pool, team, `o${randomBytes(4).toString('hex')}`, 'owner');
    const token = (await post('/v1/invitations', { team_id: team, role: 'member' }, owner.cookie, invited)).json().token;
    const joined = await through('google', { id: 991, email: newEmail() }, { on: invited, body: { invitation: token } });
    assert.equal(joined.answer.headers['location'], '/#signed-in');
    assert.equal((await post('/v1/auth/accept', { token }, sessionOf(joined.answer), invited)).json().teams.length, 1);
    provider.down = true;
    try {
      assert.equal((await through('google', { id: 992, email: newEmail() })).answer.headers['location'], '/#sign-in-failed=provider');
    } finally {
      provider.down = false;
    }
  });
});

describe('sign-ins', () => {
  it('lists them by browser, ends one or all others, and "keep me signed in" lasts longer', async () => {
    const { email, cookie } = await register();
    const phone = await post('/v1/auth/login', { login: email, password: PASSWORD, remember: 'yes' }, undefined, app, { 'user-agent': 'Mozilla/5.0 (Linux; Android 16) Chrome/142.0 Mobile Safari/537.36' });
    assert.match(cookies(phone)[0] ?? '', /Max-Age=7776000$/);
    const listed = (await get('/v1/auth/account', cookie)).json();
    assert.deepEqual(listed.sessions.map((s: { client: string | null; current: boolean }) => [s.client, s.current]).sort(), [['Browser', true], ['Chrome on Android', false]].sort());
    assert.ok(!JSON.stringify(listed).includes('10.0.0.'), 'no addresses');
    // A remembered session survives a day without use; an ordinary one does not.
    await admin.query("UPDATE login_sessions SET last_used_at = now() - interval '1 day' WHERE user_id = (SELECT user_id FROM users WHERE email = $1)", [email]);
    assert.equal((await get('/v1/auth/me', cookie)).statusCode, 401);
    assert.equal((await get('/v1/auth/me', sessionOf(phone))).statusCode, 200);
    const back = sessionOf(await post('/v1/auth/login', { login: email, password: PASSWORD }));
    assert.equal((await post('/v1/auth/sessions/revoke', { session_id: 'others' }, back)).statusCode, 200);
    assert.equal((await get('/v1/auth/me', sessionOf(phone))).statusCode, 401);
    const stranger = await register();
    const mine = (await get('/v1/auth/account', back)).json().sessions[0].session_id;
    assert.equal((await post('/v1/auth/sessions/revoke', { session_id: mine }, stranger.cookie)).statusCode, 404, "not someone else's");
  });

  it('requires this origin for every new state-changing route', async () => {
    const routes = ['/v1/auth/register', '/v1/auth/forgot', '/v1/auth/reset', '/v1/auth/oauth/start', '/v1/auth/delete', '/v1/auth/sessions/revoke', '/v1/workspaces', '/v1/device/decide', '/v1/device/request', '/v1/invitations/inspect'];
    for (const url of routes) assert.equal((await app.inject({ method: 'POST', url, headers: { ...HEADERS, origin: 'https://evil.example' }, payload: '{}' })).statusCode, 403, url);
  });
});

describe('account deletion', () => {
  it('needs a typed confirmation and recent sign-in; deletes activity, devices and own workspaces, and nobody else\'s', async () => {
    const [kim, lee] = [await register(), await register()];
    const alone = (await post('/v1/workspaces', { name: 'Kim alone' }, kim.cookie)).json().team_id;
    const shared = (await post('/v1/workspaces', { name: 'Shared' }, kim.cookie)).json().team_id;
    const invite = (await post('/v1/invitations', { team_id: shared, role: 'member' }, kim.cookie)).json().token;
    assert.equal((await post('/v1/auth/accept', { token: invite }, lee.cookie)).statusCode, 200);
    const report = async (cookie: string, team: string) => {
      const { code } = (await post('/v1/enrollment-codes', { team_id: team }, cookie)).json();
      const [id, secret] = [randomUUID(), randomBytes(32).toString('base64url')];
      assert.equal((await post('/v1/reporter/enroll', { code, reporter_id: id, secret })).statusCode, 200);
      const send = () => app.inject({ method: 'POST', url: '/v1/events', headers: { host: HOST, authorization: `Bearer ${id}.${secret}`, 'content-type': 'application/json' }, payload: JSON.stringify({ events: [event()] }) });
      assert.equal((await send()).json().accepted, 1);
      return send;
    };
    const kimSends = await report(kim.cookie, shared);
    await report(kim.cookie, alone);
    await report(lee.cookie, shared);
    assert.equal((await post('/v1/auth/delete', { confirm: 'yes' }, kim.cookie)).statusCode, 400);
    const blocked = await post('/v1/auth/delete', { confirm: 'DELETE' }, kim.cookie);
    assert.deepEqual([blocked.statusCode, blocked.json()], [409, { error: 'last_owner', workspaces: ['Shared'] }]);
    assert.equal((await kimSends()).statusCode, 200, 'a refused deletion changes nothing');
    assert.equal((await post(`/v1/teams/${shared}/members/role`, { login: lee.login, role: 'owner' }, kim.cookie)).statusCode, 200);
    await admin.query("UPDATE login_sessions SET authenticated_at = now() - interval '1 hour' WHERE user_id = (SELECT user_id FROM users WHERE email = $1)", [kim.email]);
    assert.equal((await post('/v1/auth/delete', { confirm: 'DELETE' }, kim.cookie)).json().error, 'recent_sign_in_required');
    await post('/v1/auth/confirm', { password: PASSWORD }, kim.cookie);
    const gone = await post('/v1/auth/delete', { confirm: 'DELETE' }, kim.cookie);
    assert.equal(gone.statusCode, 200, gone.body);
    assert.equal((await kimSends()).statusCode, 401);
    assert.equal((await get('/v1/auth/me', kim.cookie)).statusCode, 401);
    assert.equal(await userCount(kim.email), 0);
    assert.equal((await admin.query('SELECT 1 FROM teams WHERE team_id = $1', [alone])).rowCount, 0);
    for (const table of ['events', 'session_owners', 'session_index', 'reporter_credentials']) assert.equal((await admin.query(`SELECT 1 FROM ${table} WHERE team_id = $1`, [shared])).rowCount, 1, `${table}: only the other member's`);
    assert.equal((await get('/v1/sessions', lee.cookie)).json().sessions.length, 1);
  });
});
