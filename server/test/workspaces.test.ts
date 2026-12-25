/** Workspaces, sharing choices and connecting a computer (D-069, D-070), with the ways to abuse them. */

import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import type { Mail } from '../src/mail.js';
import { migrate } from '../src/migrate.js';
import { sourceKey } from '../src/rate-limit.js';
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
let team: string;
let other: string;
let owner: User;
let boss: User;
let bea: User;
let cy: User;
let outsider: User;
const mail: Mail[] = [];
let mailFails = false;

before(async () => {
  cluster = await createCluster();
  const created = await createAppDatabase(cluster);
  pool = createPool(created.url);
  assert.ok((await migrate(pool)).ok);
  admin = new pg.Pool({ connectionString: cluster.url(new URL(created.url).pathname.slice(1)) });
  app = buildApp({
    devToken: undefined,
    pool,
    web: { sleep: async () => {}, publicUrl: `https://${HOST}`, signup: 'open', sendMail: async (m) => { if (mailFails) throw new Error('x'); mail.push(m); } },
  });
  [team, other] = [await createTeam(pool, 'Team'), await createTeam(pool, 'Other')];
  owner = await createUser(pool, team, 'owner1', 'owner');
  boss = await createUser(pool, team, 'boss1', 'admin');
  bea = await createUser(pool, team, 'bea');
  cy = await createUser(pool, team, 'cyr');
  outsider = await createUser(pool, other, 'outsider', 'owner');
});
after(async () => {
  await app?.close();
  await admin?.end();
  await cluster?.destroy();
});

const post = (url: string, body: unknown, user?: { cookie: string }, ip = '127.0.0.1') =>
  app.inject({ method: 'POST', url, remoteAddress: ip, headers: { ...HEADERS, ...(user === undefined ? {} : { cookie: `${COOKIE}=${user.cookie}` }) }, payload: JSON.stringify(body) });
const get = (url: string, user: { cookie: string }) => app.inject({ method: 'GET', url, headers: { host: HOST, cookie: `${COOKIE}=${user.cookie}` } });
const report = (credential: string, events: unknown[]) =>
  app.inject({ method: 'POST', url: '/v1/events', headers: { host: HOST, authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, payload: JSON.stringify({ events }) });
async function device(user: User, teamId: string): Promise<string> {
  const code = (await post('/v1/enrollment-codes', { team_id: teamId }, user)).json().code as string;
  const [id, secret] = [randomUUID(), randomBytes(32).toString('base64url')];
  assert.equal((await post('/v1/reporter/enroll', { code, reporter_id: id, secret }, undefined, `10.1.0.${Math.floor(Math.random() * 250)}`)).statusCode, 200);
  return `${id}.${secret}`;
}
const refs = async (user: User, query = '') => ((await get(`/v1/sessions${query}`, user)).json().sessions as { session_ref: string }[]).map((s) => s.session_ref);
const setRole = (by: User, login: string, role: string) => post(`/v1/teams/${team}/members/role`, { login, role }, by);
const people = async (user: User, teamId = team) => (await get(`/v1/teams/${teamId}/people`, user)).json().people as Record<string, unknown>[];

describe('roles', () => {
  it('cannot be raised by admins or members, in any way they have', async () => {
    assert.equal((await setRole(boss, 'boss1', 'owner')).statusCode, 403, 'an admin cannot promote themself');
    assert.equal((await setRole(boss, 'bea', 'admin')).statusCode, 403);
    assert.equal((await setRole(bea, 'bea', 'owner')).statusCode, 404);
    assert.equal((await setRole(outsider, 'bea', 'member')).statusCode, 404);
    assert.equal((await post(`/v1/teams/${team}/members/remove`, { login: 'owner1' }, boss)).statusCode, 409);
    for (const role of ['owner', 'admin']) assert.equal((await post('/v1/invitations', { team_id: team, role }, boss)).statusCode, 403, `an admin cannot invite an ${role}`);
    assert.equal((await post('/v1/invitations', { team_id: team, role: 'member' }, bea)).statusCode, 404);
    // Enrolling a device "for" someone would let an admin report in their name.
    assert.equal((await post('/v1/enrollment-codes', { team_id: team, login: 'owner1' }, boss)).statusCode, 403);
    assert.equal((await post('/v1/enrollment-codes', { team_id: team, login: 'bea' }, boss)).statusCode, 403, 'nor in a member’s (PR-04)');
  });

  it('are given by owners; demoting someone cancels what they could still hand out; one owner always stays', async () => {
    assert.equal((await setRole(owner, 'cyr', 'admin')).statusCode, 200);
    const token = (await post('/v1/invitations', { team_id: team, role: 'member' }, cy)).json().token as string;
    assert.equal((await setRole(owner, 'cyr', 'member')).statusCode, 200);
    assert.equal((await post('/v1/invitations/inspect', { token })).json().error, 'invalid_invitation');
    assert.equal((await setRole(owner, 'owner1', 'member')).json().error, 'last_owner');
    assert.equal((await post(`/v1/teams/${team}/leave`, { delete_activity: 'no' }, owner)).json().error, 'last_owner');
    await admin.query("UPDATE login_sessions SET authenticated_at = now() - interval '1 hour' WHERE user_id = $1", [owner.userId]);
    assert.equal((await setRole(owner, 'cyr', 'owner')).json().error, 'recent_sign_in_required');
    await admin.query('UPDATE login_sessions SET authenticated_at = now()');
  });
});

describe('invitations', () => {
  it('can be shared by several people up to a limit, listed, and revoked', async () => {
    const created = await post('/v1/invitations', { team_id: team, role: 'member', uses: '2', days: '7' }, boss);
    const token = created.json().token as string;
    assert.ok(Date.parse(created.json().expires_at) - Date.now() > 6 * 86_400_000);
    const inspected = (await post('/v1/invitations/inspect', { token })).json();
    assert.deepEqual([inspected.team_name, inspected.role, inspected.email], ['Team', 'member', null]);
    const joiners = await Promise.all(['j1x', 'j2x', 'j3x'].map((login) => createUser(pool, other, login)));
    const results = await Promise.all(joiners.map((j) => post('/v1/auth/accept', { token }, j)));
    assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 200, 400], 'exactly two, also at the same time');
    assert.equal((await post('/v1/invitations', { team_id: team, role: 'admin', uses: '2' }, owner)).statusCode, 400, 'shared links are for members only');

    const next = (await post('/v1/invitations', { team_id: team, role: 'admin' }, owner)).json().token as string;
    const listed = (await get(`/v1/teams/${team}/invitations`, boss)).json().invitations as { invitation_id: string; role: string }[];
    assert.ok(!JSON.stringify(listed).includes(next));
    const id = listed.find((i) => i.role === 'admin')?.invitation_id;
    assert.equal((await post(`/v1/teams/${team}/invitations/revoke`, { invitation_id: id }, boss)).statusCode, 404, 'an admin cannot touch an admin invitation');
    assert.equal((await post(`/v1/teams/${other}/invitations/revoke`, { invitation_id: id }, outsider)).statusCode, 404);
    assert.equal((await post(`/v1/teams/${team}/invitations/revoke`, { invitation_id: id }, owner)).statusCode, 200);
    assert.equal((await post('/v1/auth/accept', { token: next }, outsider)).json().error, 'invalid_invitation');
    assert.equal((await get(`/v1/teams/${team}/invitations`, bea)).statusCode, 404);
  });

  it('by email work for that address only, and the inviter never sees the link', async () => {
    const sent = await post('/v1/invitations', { team_id: team, role: 'member', email: 'Dee@Example.com' }, owner);
    assert.deepEqual([sent.statusCode, sent.json().sent, sent.json().token], [200, true, undefined]);
    const message = mail.pop() as Mail;
    assert.equal(message.to, 'dee@example.com');
    const token = /#invite=([\w-]{43})/.exec(message.text)?.[1] ?? '';
    assert.ok(!sent.body.includes(token));
    assert.equal((await post('/v1/auth/accept', { token }, outsider)).json().error, 'invitation_for_other_address');
    const joined = await post('/v1/auth/accept', { token, login: 'dee', display_name: 'Dee', password: 'violet-harbour-93-lamp' });
    assert.deepEqual([joined.statusCode, joined.json().user.email], [200, 'dee@example.com']);
    // On an open server a stranger chooses these names and addresses.
    await admin.query("UPDATE teams SET name = 'Win at http://evil.example/x' WHERE team_id = $1", [other]);
    assert.equal((await post('/v1/invitations', { team_id: other, role: 'member', email: 'victim@example.com' }, outsider)).statusCode, 200);
    assert.ok(!/evil\.example|http:/.test((mail.pop() as Mail).text), 'no link of theirs reaches the mail');
    await admin.query("UPDATE teams SET name = 'Other' WHERE team_id = $1", [other]);
    const more = [];
    for (let i = 0; i < 3; i++) more.push((await post('/v1/invitations', { team_id: other, role: 'member', email: 'victim@example.com' }, outsider)).statusCode);
    assert.deepEqual(more, [200, 200, 429], 'at most three to one address');
    mail.length = 0;
    mailFails = true;
    assert.equal((await post('/v1/invitations', { team_id: team, role: 'member', email: 'x@example.com' }, owner)).json().error, 'email_unavailable');
    mailFails = false;
    assert.ok(!((await get(`/v1/teams/${team}/invitations`, owner)).json().invitations as { email: string }[]).some((i) => i.email === 'x@example.com'), 'an unsent invitation does not linger');
  });
});

describe('what teammates see', () => {
  it('follows each choice: status, activity, hidden projects or nothing; never more', async () => {
    const credential = await device(bea, team);
    const at = (s: number) => new Date(Date.now() - 60_000 + s * 1000).toISOString();
    const [plain, secret] = [event()['session_ref'] as string, event()['session_ref'] as string];
    const events = [plain, secret].flatMap((session_ref, i) => [
      event({ schema_version: 2, session_ref, event_type: 'prompt_submit', observed_at: at(1), repository: i === 0 ? 'Shop' : 'Secret app' }),
      event({ schema_version: 2, session_ref, event_type: 'tool_use_start', observed_at: at(2), activity: 'edit', repository: i === 0 ? 'Shop' : 'Secret app' }),
    ]);
    const stored = await report(credential, events);
    assert.equal(stored.json().accepted, 4, stored.body);

    const seen = async () => (await get(`/v1/sessions/${plain}`, cy)).json().session as { last_activity: string | null };
    const timeline = async () => ((await get(`/v1/sessions/${plain}/events`, cy)).json().events as { activity: string | null }[]).map((e) => e.activity);
    assert.equal((await seen()).last_activity, null, 'status only by default');
    assert.deepEqual(await timeline(), [null, null]);
    await post('/v1/sharing', { team_id: team, sharing: 'activity' }, bea);
    assert.equal((await seen()).last_activity, 'edit');
    assert.deepEqual(await timeline(), [null, 'edit']);

    let row = (await people(cy)).find((p) => p['name'] === 'bea name');
    assert.deepEqual([row?.['connected'], row?.['claude_code'], row?.['working']], [true, 2, 2]);
    assert.ok(!JSON.stringify(await people(cy)).includes(bea.userId));

    assert.equal((await post(`/v1/teams/${team}/projects`, { repository: 'Secret app', shared: 'no' }, bea)).statusCode, 200);
    assert.deepEqual((await get(`/v1/teams/${team}/projects`, bea)).json().projects, [{ repository: 'Secret app', shared: false }, { repository: 'Shop', shared: true }]);
    assert.deepEqual((await get(`/v1/teams/${team}/projects`, cy)).json().projects, [], 'only your own projects');
    assert.deepEqual(await refs(cy), [plain]);
    assert.equal((await get(`/v1/sessions/${secret}`, owner)).statusCode, 404, 'hidden from owners too');
    assert.equal((await get(`/v1/sessions/${secret}/events`, cy)).statusCode, 404);
    assert.equal((await refs(bea)).length, 2, 'the person still sees their own');
    row = (await people(cy)).find((p) => p['name'] === 'bea name');
    assert.equal(row?.['claude_code'], 1, 'and the count does not give it away');

    await post('/v1/sharing', { team_id: team, sharing: 'nothing' }, bea);
    assert.deepEqual((await people(cy)).find((p) => p['name'] === 'bea name'), { name: 'bea name', role: 'member', me: false, shares: false });
    assert.deepEqual(await refs(cy), []);
  });

  it('is limited to the workspace asked for, and to the reader\'s own', async () => {
    await addMember(pool, other, cy.userId);
    const mine = event();
    const elsewhere = event();
    await report(await device(cy, team), [mine]);
    await report(await device(outsider, other), [elsewhere]);
    assert.deepEqual((await refs(cy)).sort(), [mine['session_ref'], elsewhere['session_ref']].sort());
    assert.deepEqual(await refs(cy, `?team_id=${other}`), [elsewhere['session_ref']]);
    assert.equal((await get(`/v1/sessions?team_id=${other}`, bea)).statusCode, 404);
    assert.equal((await get(`/v1/devices?team_id=${other}`, bea)).statusCode, 404);
    assert.equal((await get(`/v1/teams/${other}/people`, bea)).statusCode, 404);
    assert.equal((await get(`/v1/teams/${other}/projects`, bea)).statusCode, 404);
    assert.equal((await get(`/v1/sessions?team_id=${randomUUID()}`, bea)).body, (await get(`/v1/sessions?team_id=${other}`, bea)).body, 'a foreign workspace looks like none');
  });
});

describe('leaving and deleting', () => {
  it('leaving ends devices at once and can take the activity along', async () => {
    const temp = await createUser(pool, team, 'temp1');
    const credential = await device(temp, team);
    await report(credential, [event()]);
    const owned = () => admin.query('SELECT 1 FROM session_owners WHERE user_id = $1', [temp.userId]);
    assert.equal((await owned()).rowCount, 1);
    assert.equal((await post(`/v1/teams/${team}/leave`, { delete_activity: 'yes' }, temp)).statusCode, 200);
    assert.equal((await owned()).rowCount, 0);
    assert.equal((await report(credential, [event()])).statusCode, 401);
    assert.equal((await get('/v1/sessions', temp)).statusCode, 403);
  });

  it('deleting a workspace needs an owner, the typed name and a recent sign-in, and leaves other workspaces alone', async () => {
    const id = (await post('/v1/workspaces', { name: 'Doomed' }, owner)).json().team_id as string;
    assert.equal((await post('/v1/workspaces', { name: ' x' }, owner)).json().error, 'invalid_workspace_name');
    await addMember(pool, id, boss.userId, 'admin');
    const credential = await device(boss, id);
    await report(credential, [event()]);
    const before = (await admin.query('SELECT count(*)::int AS n FROM events WHERE team_id <> $1', [id])).rows[0].n;
    assert.equal((await post(`/v1/teams/${id}/delete`, { name: 'Doomed' }, boss)).statusCode, 403);
    assert.equal((await post(`/v1/teams/${id}/delete`, { name: 'doomed' }, owner)).json().error, 'name_mismatch');
    assert.equal((await post(`/v1/teams/${id}/delete`, { name: 'Doomed' }, outsider)).statusCode, 404);
    assert.equal((await report(credential, [event()])).statusCode, 200, 'refused attempts change nothing');
    assert.equal((await post(`/v1/teams/${id}/delete`, { name: 'Doomed' }, owner)).statusCode, 200);
    assert.equal((await report(credential, [event()])).statusCode, 401);
    for (const table of ['teams', 'events', 'session_index', 'reporters', 'memberships', 'reporter_credentials']) assert.equal((await admin.query(`SELECT 1 FROM ${table} WHERE team_id = $1`, [id])).rowCount, 0, table);
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM events')).rows[0].n, before);
  });
});

describe('connecting a computer', () => {
  const start = async (label?: string) => {
    const secret = randomBytes(32).toString('base64url');
    const answer = await post('/v1/device/start', { challenge: createHash('sha256').update(secret).digest('base64url'), ...(label === undefined ? {} : { label }) }, undefined, `10.2.0.${Math.floor(Math.random() * 250)}`);
    assert.equal(answer.statusCode, 200, answer.body);
    return { secret, code: answer.json().user_code as string };
  };
  const claim = async (secret: string) => (await post('/v1/device/claim', { secret })).json() as { state: string; code?: string; team_name?: string };

  it('hands one enrollment code to the holder of the secret, after approval in the browser', async () => {
    const { secret, code } = await start('Laptop');
    assert.match(code, /^[B-Z]{4}-[B-Z]{4}$/);
    assert.deepEqual(await claim(secret), { state: 'pending' });
    assert.deepEqual((await post('/v1/device/request', { user_code: code.toLowerCase().replace('-', ' ') }, bea)).json(), { user_code: code, label: 'Laptop' });
    assert.equal((await post('/v1/device/decide', { user_code: code, decision: 'approve', team_id: other }, bea)).statusCode, 404, 'only into an own workspace');
    assert.equal((await post('/v1/device/decide', { user_code: code, decision: 'approve', team_id: team }, bea)).statusCode, 200);
    assert.equal((await post('/v1/device/decide', { user_code: code, decision: 'approve', team_id: team }, cy)).statusCode, 404, 'decided once');
    assert.deepEqual(await claim(randomBytes(32).toString('base64url')), { state: 'expired' }, 'the short code is not enough');
    const [one, two] = await Promise.all([claim(secret), claim(secret)]);
    const approved = [one, two].filter((c) => c.state === 'approved');
    assert.equal(approved.length, 1, 'handed out once');
    const [id, reporterSecret] = [randomUUID(), randomBytes(32).toString('base64url')];
    assert.equal((await post('/v1/reporter/enroll', { code: approved[0]?.code, reporter_id: id, secret: reporterSecret }, undefined, '10.3.0.1')).statusCode, 200);
    assert.equal((await report(`${id}.${reporterSecret}`, [event()])).statusCode, 200);
    // The computer disconnects itself.
    const left = await app.inject({ method: 'POST', url: '/v1/reporter/leave', headers: { host: HOST, authorization: `Bearer ${id}.${reporterSecret}`, 'content-type': 'application/json' }, payload: '{}' });
    assert.deepEqual(left.json(), { left: true });
    assert.equal((await report(`${id}.${reporterSecret}`, [event()])).statusCode, 401);
  });

  it('ends when denied, expired, or when the approver left meanwhile', async () => {
    const denied = await start();
    await post('/v1/device/decide', { user_code: denied.code, decision: 'deny' }, bea);
    assert.deepEqual([await claim(denied.secret), await claim(denied.secret)], [{ state: 'denied' }, { state: 'expired' }]);
    const late = await start();
    await admin.query("UPDATE device_requests SET expires_at = now() - interval '1 second'");
    assert.equal((await post('/v1/device/decide', { user_code: late.code, decision: 'approve', team_id: team }, bea)).json().error, 'device_request_expired');
    const gone = await createUser(pool, team, 'gone1');
    const left = await start();
    await post('/v1/device/decide', { user_code: left.code, decision: 'approve', team_id: team }, gone);
    await admin.query('DELETE FROM memberships WHERE user_id = $1', [gone.userId]);
    assert.deepEqual(await claim(left.secret), { state: 'denied' });
  });

  it('limits guessing codes per person and starting requests per address', async () => {
    const guesser = await createUser(pool, team, 'guesser');
    const answers = [];
    for (let i = 0; i < 12; i++) answers.push((await post('/v1/device/request', { user_code: 'BCDF-GHJK' }, guesser)).statusCode);
    assert.deepEqual([answers[0], answers.at(-1)], [404, 429]);
    const starts = [];
    for (let i = 0; i < 32; i++) starts.push((await post('/v1/device/start', { challenge: randomBytes(32).toString('base64url') }, undefined, `2001:db8:1:2::${i}`)).statusCode);
    assert.equal(starts.at(-1), 429, 'one IPv6 network counts as one address');
    assert.deepEqual([sourceKey('2001:DB8:1:2::9'), sourceKey('::1'), sourceKey('::ffff:10.0.0.1'), sourceKey('2001:db8:0:1:2:3:4:5')], ['2001:db8:1:2', '0:0:0:0', '10.0.0.1', '2001:db8:0:1']);
  });
});
