/**
 * Regression tests of the security remediation (D-084). Each one repeats the attack of a finding of the pre-release audit:
 * PR-04 impersonation, PR-06 lockout, PR-09 mail budget, PR-10 control characters, PR-16 future times, PR-17 old handoffs,
 * PR-22 audit log.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import pg from 'pg';

import { hashPassword } from '../src/passwords.js';
import { LOCKOUT_FAILURES, SOURCE_ATTEMPTS } from '../src/accounts.js';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import type { Mail } from '../src/mail.js';
import { migrate } from '../src/migrate.js';
import { BROWSER_COOKIE, COOKIE } from '../src/web.js';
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
let team: string;
let owner: User;
let boss: User;
let bea: User;
const mail: Mail[] = [];

const post = (url: string, body: unknown, cookie?: string, remoteAddress = '10.0.0.1') =>
  app.inject({ method: 'POST', url, remoteAddress, headers: { ...HEADERS, ...(cookie === undefined ? {} : { cookie }) }, payload: JSON.stringify(body) });
const as = (user: User) => `${COOKIE}=${user.cookie}`;
const get = (url: string, user: User) => app.inject({ method: 'GET', url, headers: { host: HOST, cookie: as(user) } });
const report = (credential: string, events: unknown[]) =>
  app.inject({ method: 'POST', url: '/v1/events', headers: { host: HOST, authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, payload: JSON.stringify({ events }) });
const count = async (sql: string, values: unknown[] = []) => Number((await admin.query(sql, values)).rows[0].n);
const setCookies = (r: LightMyRequestResponse) => [r.headers['set-cookie'] ?? []].flat().map(String);
const browserOf = (r: LightMyRequestResponse) => setCookies(r).map((c) => new RegExp(`^${BROWSER_COOKIE}=([A-Za-z0-9_-]{43}); Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=\\d+$`).exec(c)?.[1]).find((c) => c !== undefined);
async function device(user: User): Promise<string> {
  const code = (await post('/v1/enrollment-codes', { team_id: team }, as(user))).json().code as string;
  const [id, secret] = [randomUUID(), randomBytes(32).toString('base64url')];
  assert.equal((await post('/v1/reporter/enroll', { code, reporter_id: id, secret })).statusCode, 200);
  return `${id}.${secret}`;
}
/** An account with an address and a known password. */
async function account(login: string): Promise<User & { password: string; email: string }> {
  const user = await createUser(pool, team, login);
  const [password, email] = [`right-${randomBytes(9).toString('hex')}`, `${login}@example.com`];
  await admin.query('UPDATE users SET password_hash = $2, email = $3 WHERE user_id = $1', [user.userId, await hashPassword(password), email]);
  return { ...user, password, email };
}

before(async () => {
  cluster = await createCluster();
  const created = await createAppDatabase(cluster);
  pool = createPool(created.url);
  assert.ok((await migrate(pool)).ok);
  admin = new pg.Pool({ connectionString: cluster.url(new URL(created.url).pathname.slice(1)) });
  app = buildApp({ devToken: undefined, pool, web: { sleep: async () => {}, publicUrl: `https://${HOST}`, signup: 'open', sendMail: async (m: Mail) => void mail.push(m) } });
  team = await createTeam(pool, 'Team');
  owner = await createUser(pool, team, 'owner1', 'owner');
  boss = await createUser(pool, team, 'boss1', 'admin');
  bea = await createUser(pool, team, 'bea');
});
after(async () => {
  await app?.close();
  await admin?.end();
  await cluster?.destroy();
});

describe('PR-04: nobody enrolls a device in someone else’s name', () => {
  it('refuses a code for a member, whoever asks, and says nothing about the account', async () => {
    for (const asker of [owner, boss, bea]) {
      const [real, none] = [await post('/v1/enrollment-codes', { team_id: team, login: asker === bea ? 'boss1' : 'bea' }, as(asker)), await post('/v1/enrollment-codes', { team_id: team, login: 'nobody' }, as(asker))];
      assert.deepEqual([real.statusCode, real.body], [403, '{"error":"forbidden"}']);
      assert.deepEqual([none.statusCode, none.body], [real.statusCode, real.body]);
    }
    assert.equal(await count('SELECT count(*) AS n FROM enrollment_codes'), 0);
    assert.equal((await post('/v1/enrollment-codes', { team_id: team }, as(bea))).statusCode, 200, 'for oneself');
  });

  it('does not accept a code that an admin made for a member before the update', async () => {
    const [code, hash] = [randomBytes(16).toString('base64url'), "decode($1, 'hex')"];
    const { createHash } = await import('node:crypto');
    await admin.query(`INSERT INTO enrollment_codes (code_hash, team_id, user_id, created_by, expires_at) VALUES (${hash}, $2, $3, $4, now() + interval '10 minutes')`, [createHash('sha256').update(code).digest('hex'), team, bea.userId, boss.userId]);
    const answer = await post('/v1/reporter/enroll', { code, reporter_id: randomUUID(), secret: randomBytes(32).toString('base64url') });
    assert.deepEqual([answer.statusCode, answer.json()], [400, { error: 'invalid_enrollment_code' }]);
  });
});

describe('PR-06: strangers cannot lock a person out', () => {
  const login = (name: string, password: string, address: string, browser?: string) => post('/v1/auth/login', { login: name, password }, browser === undefined ? undefined : `${BROWSER_COOKIE}=${browser}`, address);

  it('one address cannot lock an account, by login name and mail address together', async () => {
    const vic = await account('vic');
    for (let i = 0; i < 30; i++) await login(i % 2 === 0 ? 'vic' : vic.email, `wrong-${i}`, '10.6.0.1');
    assert.equal(await count('SELECT failed_logins AS n FROM users WHERE user_id = $1', [vic.userId]), SOURCE_ATTEMPTS, 'the rest was refused without counting');
    assert.equal((await login('vic', vic.password, '10.6.0.1')).statusCode, 401, 'that address has used up its attempts, even with the right password');
    assert.equal((await login('vic', vic.password, '10.6.0.2')).statusCode, 200, 'the owner signs in from elsewhere');
  });

  it('many addresses lock it for unknown browsers only; the owner’s browser and session go on', async () => {
    const wes = await account('wes');
    const first = await login('wes', wes.password, '10.6.1.1');
    const browser = browserOf(first) ?? assert.fail('no browser cookie');
    assert.equal(await count('SELECT count(*) AS n FROM known_browsers WHERE browser_hash = $1', [Buffer.from(browser)]), 0, 'only a hash is stored');
    for (let i = 0; i < 20; i++) await login('wes', `wrong-${i}`, `10.6.2.${i}`);
    assert.equal(await count('SELECT count(*) AS n FROM users WHERE user_id = $1 AND locked_until > now()', [wes.userId]), 1);
    assert.equal((await login('wes', wes.password, '10.6.3.1')).statusCode, 401, 'brute force is still stopped: locked for a browser nobody knows');
    const back = await login('wes', wes.password, '10.6.3.2', browser);
    assert.equal(back.statusCode, 200, 'the attack does not reach the owner');
    assert.equal(browserOf(back), undefined, 'the same browser keeps its secret');
    assert.equal((await post('/v1/auth/confirm', { password: wes.password }, as(wes))).statusCode, 200, 'nor someone signed in');
    assert.equal(await count('SELECT count(*) AS n FROM users WHERE user_id = $1 AND locked_until > now()', [wes.userId]), 1, 'and the lock for others stays');
  });

  it('a known browser is limited too, still needs the password, and works for its own account only', async () => {
    const [xia, yan] = [await account('xia'), await account('yan')];
    const browser = browserOf(await login('xia', xia.password, '10.6.4.1')) ?? '';
    assert.equal((await login('xia', 'wrong', '10.6.4.1', browser)).statusCode, 401);
    const answers = await Promise.all(Array.from({ length: LOCKOUT_FAILURES + 5 }, (_, i) => login('xia', `wrong-${i}`, `10.6.5.${i}`, browser)));
    assert.ok(answers.every((a) => a.statusCode === 401));
    assert.equal((await login('xia', xia.password, '10.6.4.2', browser)).statusCode, 401, 'its limit is reached, even for the right password');
    for (let i = 0; i < 12; i++) await login('yan', `wrong-${i}`, `10.6.6.${i}`, browser);
    assert.equal((await login('yan', yan.password, '10.6.7.1', browser)).statusCode, 401, 'another account’s browser gives no way around the lock');
  });

  it('forgets every browser when the password changes', async () => {
    const zoe = await account('zoe');
    const browser = browserOf(await login('zoe', zoe.password, '10.6.8.1')) ?? '';
    const next = `next-${randomBytes(9).toString('hex')}`;
    const changed = await post('/v1/auth/password', { current_password: zoe.password, new_password: next }, as(zoe));
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal(await count('SELECT count(*) AS n FROM known_browsers WHERE user_id = $1', [zoe.userId]), 1, 'only the one that changed it');
    assert.notEqual(browserOf(changed), undefined);
    assert.notEqual(browserOf(changed), browser);
  });
});

describe('PR-09: nobody uses up the mails of others', () => {
  it('requests for addresses without an account leave password resets working', async () => {
    const amy = await account('amy');
    // 250 made-up addresses, from many networks: the overall limit is 100 mails.
    for (let i = 0; i < 250; i += 25) {
      const answers = await Promise.all(Array.from({ length: 25 }, (_, k) => post('/v1/auth/forgot', { email: `x${i + k}@example.com` }, undefined, `10.9.${i}.${k}`)));
      assert.ok(answers.every((a) => a.statusCode === 200), 'and they are told nothing');
    }
    // Sign-ups do send mails; they have a limit of their own.
    for (let i = 0; i < 125; i += 25) await Promise.all(Array.from({ length: 25 }, (_, k) => post('/v1/auth/register', { email: `y${i + k}@example.com` }, undefined, `10.8.${i}.${k}`)));
    assert.equal((await post('/v1/auth/forgot', { email: amy.email }, undefined, '10.9.250.1')).statusCode, 200);
    for (let i = 0; i < 300 && !mail.some((m) => m.to === amy.email); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(mail.filter((m) => m.to === amy.email).length, 1);
    assert.ok(mail.length <= 105, 'the server still sends a limited number');
  });
});

describe('PR-10: control characters', () => {
  it('are refused as malformed wherever a request can carry them, never with an error 500', async () => {
    const urls = ['shared-project?name=a%00b', 'shared-project?name=a%1bb', 'shared-project?name=%7f', 'standup?from=%00&to=x', 'feed%00'].map((path) => `/v1/teams/${team}/${path}`);
    for (const url of [...urls, '/v1/sessions?repository=%00', '/v1/sessions/%00/events', '/v1/teams/%00/people', '/v1/auth/oauth/google/callback?code=%00&state=%00']) {
      assert.deepEqual([(await get(url, owner)).statusCode, url], [400, url]);
    }
    assert.equal((await get(`/v1/teams/${team}/shared-project?name=caf%C3%A9%20shop`, owner)).statusCode < 500, true, 'other text is fine');
    const text = 'a\0b';
    const bodies: [string, Record<string, unknown>][] = [
      ['/v1/auth/login', { login: text, password: text }],
      ['/v1/auth/register', { email: text }],
      ['/v1/auth/forgot', { email: text }],
      ['/v1/enrollment-codes', { team_id: text }],
      ['/v1/enrollment-codes', { team_id: team, login: text }],
      ['/v1/teams', { name: text }],
      ['/v1/auth/profile', { display_name: text }],
      ['/v1/projects/hidden', { team_id: team, repository: text, hidden: 'yes' }],
      [`/v1/teams/${team}/members/role`, { login: text, role: 'member' }],
      [`/v1/teams/${team}/posts`, { kind: 'summary', title: text, body: text, agreed: 'yes' }],
      [`/v1/teams/${team}/posts`, { kind: 'summary', title: 'x', body: 'x', agreed: 'yes', repository: text }],
      ['/v1/reporter/enroll', { code: text, reporter_id: text, secret: text }],
    ];
    for (const [url, body] of bodies) {
      const status = (await post(url, body, as(owner))).statusCode;
      assert.ok(status >= 400 && status < 500, `${url}: ${status}`);
    }
  });
});

describe('PR-16: a device whose clock is ahead', () => {
  it('has its events stored at their arrival, in order; offline events keep their time; a retry is a duplicate', async () => {
    const credential = await device(bea);
    const sessionRef = randomBytes(32).toString('hex');
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const offline = at(-3 * 24 * 60);
    const slightly = at(2);
    const events = [
      event({ event_id: randomUUID(), session_ref: sessionRef, event_type: 'session_start', observed_at: offline }),
      event({ event_id: randomUUID(), session_ref: sessionRef, event_type: 'prompt_submit', observed_at: at(48 * 60) }),
      event({ event_id: randomUUID(), session_ref: sessionRef, event_type: 'agent_stop', observed_at: at(48 * 60 + 1) }),
      event({ event_id: randomUUID(), session_ref: sessionRef, event_type: 'session_end', observed_at: slightly }),
    ];
    const started = Date.now();
    assert.equal((await report(credential, events)).json().accepted, 4);
    const rows = (await admin.query('SELECT event_id::text AS id, observed_at, received_at FROM events WHERE session_ref = $1', [sessionRef])).rows as { id: string; observed_at: Date; received_at: Date }[];
    const stored = events.map((e) => rows.find((r) => r.id === e['event_id'])!.observed_at);
    assert.deepEqual([stored[0]?.toISOString(), stored[3]?.toISOString()], [offline, slightly], 'offline and slightly fast clocks are kept');
    for (const time of [stored[1]!, stored[2]!]) assert.ok(time.getTime() >= started - 10 && time.getTime() <= Date.now(), time.toISOString());
    assert.ok(stored[1]!.getTime() < stored[2]!.getTime(), 'the order is kept');
    const again = (await report(credential, events)).json();
    assert.deepEqual([again.duplicates, again.rejected], [4, 0]);
    const changed = (await report(credential, [{ ...events[1], event_type: 'agent_stop' }])).json();
    assert.equal(changed.rejected, 1, 'a different event under the same ID is still a conflict');
  });
});

describe('PR-17: someone who leaves and is invited back', () => {
  it('starts anew: private handoffs of the earlier membership stay hidden and cannot be answered', async () => {
    const cy = await createUser(pool, team, 'cyr');
    const posts = async (user: User) => (await get(`/v1/teams/${team}/posts`, user)).json().posts as { post_id: string; title: string; to_me: boolean }[];
    const send = (title: string) => post(`/v1/teams/${team}/posts`, { kind: 'handoff', title, body: 'Text', agreed: 'yes', recipient: cy.userId }, as(owner));
    assert.equal((await send('before')).statusCode, 200);
    const old = (await posts(cy)).find((p) => p.title === 'before') ?? assert.fail('not visible to its recipient');
    assert.equal((await post(`/v1/teams/${team}/members/remove`, { login: 'cyr' }, as(owner))).statusCode, 200);
    assert.equal((await get(`/v1/teams/${team}/posts`, cy)).statusCode, 404, 'removed');
    await addMember(pool, team, cy.userId);
    assert.deepEqual((await posts(cy)).filter((p) => p.to_me), []);
    assert.equal((await get(`/v1/teams/${team}/notices`, cy)).json().handoffs, 0);
    assert.notEqual((await post(`/v1/teams/${team}/posts/${old.post_id}/answer`, { answer: 'accepted' }, as(cy))).statusCode, 200);
    assert.equal((await send('after')).statusCode, 200);
    assert.deepEqual((await posts(cy)).filter((p) => p.to_me).map((p) => p.title), ['after']);
    assert.ok((await posts(owner)).some((p) => p.title === 'before'), 'its author still sees it');
  });
});

describe('PR-22: the audit log', () => {
  it('shows the server’s role only entries of the workspace in scope, and lets it change or delete none', async () => {
    assert.ok((await count('SELECT count(*) AS n FROM audit_log')) > 0);
    assert.equal((await pool.query('SELECT 1 FROM audit_log')).rowCount, 0, 'without a workspace');
    assert.equal((await pool.query('DELETE FROM audit_log')).rowCount, 0);
    assert.equal((await pool.query("UPDATE audit_log SET action = 'login'")).rowCount, 0);
    const history = (await get(`/v1/teams/${team}/history`, owner)).json().history as unknown[];
    assert.ok(history.length > 0, 'an owner reads their workspace’s history');
  });
});
