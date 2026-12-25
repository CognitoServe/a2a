/**
 * Sharing levels, session owners, identity, audit log and rate limits (D-010, D-037 §4 and §9, step 7e), through
 * the API with an ordinary database role.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { acceptInvitation, createInvitation } from '../src/accounts.js';
import { removeMember } from '../src/workspaces.js';
import { purgeAuditLog } from '../src/audit.js';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { createRateLimiter } from '../src/rate-limit.js';
import { createEnrollmentCode, enrollReporter } from '../src/reporter-credentials.js';
import type { NormalizedEvent } from '../src/schema.js';
import { LOCAL_TEAM_ID, withTeams } from '../src/scope.js';
import { storeEvents } from '../src/store.js';
import { COOKIE } from '../src/web.js';
import { createAppDatabase } from './support/app-role.js';
import { event } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';
import { addMember, createTeam, createUser } from './support/team.js';

const HOST = 'a2a.test';
const SAME = { host: HOST, origin: `https://${HOST}`, 'x-a2a': '1' };
type User = Awaited<ReturnType<typeof createUser>>;

let cluster: TestCluster;
let pool: pg.Pool;
let admin: pg.Pool;
let app: FastifyInstance;
let clock = Date.now();
let teamA: string;
let teamB: string;
let ada: User;
let grace: User;
let bob: User;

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
  bob = await createUser(pool, teamA, 'bob');
  await addMember(pool, teamB, grace.userId);
  await addMember(pool, teamB, bob.userId);
  app = buildApp({ devToken: undefined, pool, web: {}, now: () => clock });
});
after(async () => {
  await app?.close();
  await admin?.end();
  await cluster?.destroy();
});

const post = (user: User, url: string, body: unknown) =>
  app.inject({ method: 'POST', url, headers: { ...SAME, cookie: `${COOKIE}=${user.cookie}`, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
/** A new database has no statistics until PostgreSQL's own first analysis (about a minute); without them the device list takes seconds (EXP-4.65). */
const analyzed = () => pool.query('ANALYZE session_index, session_reporters, reporters, reporter_credentials');
const get = (user: User, url: string) => app.inject({ method: 'GET', url, headers: { host: HOST, cookie: `${COOKIE}=${user.cookie}` } });
const share = async (user: User, teamId: string, sharing: string) => assert.equal((await post(user, '/v1/sharing', { team_id: teamId, sharing })).statusCode, 200);
const report = (credential: string, body: unknown, url = '/v1/events') =>
  app.inject({ method: 'POST', url, headers: { host: HOST, authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, payload: JSON.stringify(body) });

async function device(user: User, teamId: string, label?: string): Promise<{ reporterId: string; credential: string }> {
  const { code } = await createEnrollmentCode(pool, teamId, user.userId);
  const reporterId = randomUUID();
  const secret = randomBytes(32).toString('base64url');
  const client = await pool.connect();
  try {
    assert.ok((await enrollReporter(client, { code, reporterId, secret, label })).ok);
  } finally {
    client.release();
  }
  return { reporterId, credential: `${reporterId}.${secret}` };
}
async function session(credential: string): Promise<string> {
  const e = event();
  assert.equal((await report(credential, { events: [e] })).json().accepted, 1);
  return e['session_ref'] as string;
}
const refs = async (user: User, query = '') => (await get(user, `/v1/sessions${query}`)).json<{ sessions: { session_ref: string }[] }>().sessions.map((s) => s.session_ref);
const actions = async (action: string) => (await admin.query('SELECT actor_user_id::text AS actor, target_id::text AS target FROM audit_log WHERE action = $1 ORDER BY audit_id', [action])).rows;

describe('sharing and identity', () => {
  it('shows status, owner name and device label to the team by default', async () => {
    const ref = await session((await device(grace, teamA, 'laptop')).credential);
    for (const user of [ada, bob, grace]) {
      const view = (await get(user, `/v1/sessions/${ref}`)).json().session;
      assert.deepEqual([view.owner, view.device], ['grace name', 'laptop']);
      assert.ok(!('team_id' in view) && !JSON.stringify(view).includes(grace.userId), 'names only, no IDs');
    }
  });

  it('“nothing” hides past and new sessions from everyone else, admins included, on every read route', async () => {
    const d = await device(grace, teamA);
    const old = await session(d.credential);
    await share(grace, teamA, 'nothing');
    const fresh = await session(d.credential);
    const unknown = randomBytes(32).toString('hex');
    for (const user of [ada, bob]) {
      for (const ref of [old, fresh]) {
        assert.ok(!(await refs(user)).includes(ref));
        assert.deepEqual(await refs(user, `?ref=${ref.slice(0, 16)}`), []);
        for (const path of ['', '/events']) {
          const hidden = await get(user, `/v1/sessions/${ref}${path}`);
          const missing = await get(user, `/v1/sessions/${unknown}${path}`);
          assert.deepEqual([hidden.statusCode, hidden.body], [404, missing.body]);
        }
      }
    }
    assert.ok((await refs(grace)).includes(old) && (await refs(grace)).includes(fresh), 'the owner still sees them');
    assert.equal((await get(grace, `/v1/sessions/${old}/events`)).statusCode, 200);
    await share(grace, teamA, 'status_only');
    assert.ok((await refs(bob)).includes(old));
  });

  it('is set per team, only by the member themself, to a defined level', async () => {
    const inB = await session((await device(grace, teamB)).credential);
    await share(grace, teamA, 'nothing');
    assert.ok((await refs(bob)).includes(inB), 'team B is unaffected');
    await share(grace, teamA, 'status_only');
    assert.equal((await post(ada, '/v1/sharing', { team_id: teamB, sharing: 'nothing' })).statusCode, 404, 'not their team');
    for (const body of [{ team_id: teamA, sharing: 'full_detail' }, { team_id: teamA, sharing: 'nothing', login: 'grace' }]) {
      assert.equal((await post(ada, '/v1/sharing', body)).statusCode, 400);
    }
    assert.deepEqual((await get(grace, '/v1/auth/me')).json().teams.map((t: { sharing: string }) => t.sharing), ['status_only', 'status_only']);
  });

  it('hides the sessions of someone who left the team, and sessions whose owner is unknown', async () => {
    const eve = await createUser(pool, teamA, 'eve');
    const ref = await session((await device(eve, teamA)).credential);
    assert.ok((await refs(bob)).includes(ref));
    await admin.query('DELETE FROM memberships WHERE user_id = $1', [eve.userId]);
    assert.ok(!(await refs(bob)).includes(ref));
    const e = event() as unknown as NormalizedEvent;
    await storeEvents(pool, teamA, [e]);
    assert.ok(!(await refs(bob)).includes(e.session_ref));
    assert.equal((await get(bob, `/v1/sessions/${e.session_ref}`)).statusCode, 404);
    // Development data in the local team never had owners.
    await addMember(pool, LOCAL_TEAM_ID, bob.userId);
    const local = event() as unknown as NormalizedEvent;
    await storeEvents(pool, LOCAL_TEAM_ID, [local]);
    const view = (await get(bob, `/v1/sessions/${local.session_ref}`)).json().session;
    assert.deepEqual([view.owner, view.device], [null, null]);
    await admin.query('DELETE FROM memberships WHERE team_id = $1', [LOCAL_TEAM_ID]);
  });
});

describe('sharing after the V1 review (EXP-4.20)', () => {
  it('stays "nothing" for someone who was removed and joins again, until they choose otherwise', async () => {
    const hal = await createUser(pool, teamA, 'hal');
    const ref = await session((await device(hal, teamA)).credential);
    assert.equal((await post(hal, '/v1/sharing', { team_id: teamA, sharing: 'nothing' })).statusCode, 200);
    assert.equal(await removeMember(pool, ada.userId, teamA, 'hal'), 'removed');
    const invitation = await createInvitation(pool, teamA, 'member', ada.userId);
    assert.ok((await acceptInvitation(pool, invitation.token, { existingUserId: hal.userId })).ok);
    assert.ok(!(await refs(ada)).includes(ref));
    assert.ok((await refs(hal)).includes(ref));
    assert.equal((await post(hal, '/v1/sharing', { team_id: teamA, sharing: 'status_only' })).statusCode, 200);
    assert.ok((await refs(ada)).includes(ref));
    // Joining a team without earlier sessions there keeps the approved default.
    const other = await createInvitation(pool, teamB, 'member', undefined);
    assert.ok((await acceptInvitation(pool, other.token, { existingUserId: hal.userId })).ok);
    assert.equal((await get(hal, '/v1/auth/me')).json().teams.find((t: { team_id: string }) => t.team_id === teamB).sharing, 'status_only');
  });

  it('shows a session stored in two of the reader’s teams once, with the contact time of the part shown', async () => {
    const shared = 'f'.repeat(64);
    const at = (ms: number) => event({ session_ref: shared, event_type: 'prompt_submit', observed_at: new Date(Date.now() - ms).toISOString() }) as unknown as NormalizedEvent;
    await storeEvents(pool, teamA, [at(60_000)], grace.userId);
    await storeEvents(pool, teamB, [at(1_000)], grace.userId);
    await admin.query("UPDATE session_index SET last_received_at = now() - interval '2 hours' WHERE team_id = $1 AND session_ref = $2", [teamB, shared]);
    const listed = (await get(grace, `/v1/sessions?ref=${shared}`)).json().sessions;
    assert.equal(listed.length, 1);
    // Team B's part is the latest and lost contact two hours ago; team A's recent contact must not hide that.
    assert.equal(listed[0].status, 'lost_contact');
    assert.deepEqual((await get(grace, `/v1/sessions/${shared}`)).json().session, listed[0]);
    assert.equal((await get(grace, `/v1/sessions/${shared}/events`)).json().events.length, 1);
  });
});

describe('session owners', () => {
  it('refuse another user’s events, so nobody can take over or add to a session; the owner’s other device may', async () => {
    const ref = await session((await device(grace, teamA, 'one')).credential);
    const intruder = await device(bob, teamA, 'bobs');
    const own = event();
    const mixed = (await report(intruder.credential, { events: [event({ session_ref: ref }), own] })).json();
    assert.deepEqual([mixed.accepted, mixed.rejected, mixed.results[0].errors], [1, 1, [{ code: 'foreign_session' }]]);
    const view = (await get(ada, `/v1/sessions/${ref}`)).json().session;
    assert.deepEqual([view.owner, view.device, view.event_count], ['grace name', 'one', 1]);
    assert.equal((await report((await device(grace, teamA, 'two')).credential, { events: [event({ session_ref: ref })] })).json().accepted, 1);
  });

  it('are decided once when two users report the same new session at the same time', async () => {
    const [a, b] = [await device(grace, teamA), await device(bob, teamA)];
    for (let round = 0; round < 10; round++) {
      const ref = randomBytes(32).toString('hex');
      const answers = await Promise.all([a, b].map((d) => report(d.credential, { events: [event({ session_ref: ref })] })));
      assert.deepEqual(answers.map((r) => r.json().accepted).sort(), [0, 1]);
      assert.equal((await admin.query('SELECT 1 FROM events WHERE session_ref = $1', [ref])).rowCount, 1);
    }
  });

  it('are isolated by row-level security', async () => {
    assert.equal((await pool.query('SELECT 1 FROM session_owners')).rowCount, 0);
    const teams = await withTeams(pool, [teamB], (c) => c.query('SELECT DISTINCT team_id::text AS t FROM session_owners'));
    assert.deepEqual(teams.rows, [{ t: teamB }]);
  });
});

describe('audit log', () => {
  it('records security actions with actor and target only, never a typed login or a secret', async () => {
    const login = (name: string, password: string) =>
      app.inject({ method: 'POST', url: '/v1/auth/login', headers: { ...SAME, 'content-type': 'application/json' }, payload: JSON.stringify({ login: name, password }) });
    const typed = `typed-${randomBytes(6).toString('hex')}`;
    await login(typed, 'whatever-password');
    await login('ada', typed);
    const failed = await actions('login_failed');
    assert.deepEqual(failed.slice(-2), [{ actor: null, target: null }, { actor: null, target: ada.userId }]);

    const d = await device(bob, teamA, typed);
    assert.deepEqual((await actions('reporter_enrolled')).at(-1), { actor: bob.userId, target: d.reporterId });
    const next = randomBytes(32).toString('base64url');
    assert.equal((await report(d.credential, { secret: next }, '/v1/reporter/rotate')).statusCode, 200);
    assert.deepEqual((await actions('reporter_rotated')).at(-1), { actor: bob.userId, target: d.reporterId });
    assert.equal((await post(ada, `/v1/reporters/${d.reporterId}/revoke`, {})).statusCode, 200);
    assert.deepEqual((await actions('reporter_revoked')).at(-1), { actor: ada.userId, target: d.reporterId });
    await post(ada, '/v1/invitations', { team_id: teamA, role: 'member' });
    assert.deepEqual((await actions('invitation_created')).at(-1), { actor: ada.userId, target: teamA });
    await share(bob, teamA, 'nothing');
    await share(bob, teamA, 'nothing');
    await share(bob, teamA, 'status_only');
    assert.deepEqual(await actions('sharing_nothing').then((r) => r.filter((x) => x.actor === bob.userId)), [{ actor: bob.userId, target: teamA }], 'no entry without a change');
    const dump = JSON.stringify((await admin.query('SELECT * FROM audit_log')).rows);
    for (const secret of [typed, next, d.credential, ada.cookie]) assert.ok(!dump.includes(secret));
  });

  it('undoes an action that cannot be recorded', async () => {
    const d = await device(grace, teamA);
    await admin.query('ALTER TABLE audit_log RENAME TO audit_log_gone');
    try {
      assert.equal((await post(grace, '/v1/sharing', { team_id: teamA, sharing: 'nothing' })).statusCode, 500);
      assert.equal((await post(grace, `/v1/reporters/${d.reporterId}/revoke`, {})).statusCode, 500);
    } finally {
      await admin.query('ALTER TABLE audit_log_gone RENAME TO audit_log');
    }
    assert.equal((await get(grace, '/v1/auth/me')).json().teams[0].sharing, 'status_only');
    assert.equal((await report(d.credential, { reporter_id: d.reporterId }, '/v1/heartbeat')).statusCode, 200);
  });

  it('is kept for one year', async () => {
    await admin.query("INSERT INTO audit_log (at, action) VALUES (now() - interval '366 days', 'login'), (now() - interval '364 days', 'login')");
    assert.equal(await purgeAuditLog(pool), 1);
  });
});

describe('rate limits', () => {
  it('admit until the bucket is empty, refill over time, and let one large batch through', () => {
    let time = 0;
    const limiter = createRateLimiter(60, () => time);
    assert.ok(limiter.take('a', 100), 'larger than the bucket');
    assert.equal(limiter.take('a'), false);
    assert.ok(limiter.take('b'), 'other keys unaffected');
    time = 40_000;
    assert.equal(limiter.take('a'), false, 'still paying off');
    time = 41_000;
    assert.ok(limiter.take('a'));
    assert.equal(limiter.take('a'), false);
  });

  it('refuse a reporter’s events beyond 600 a minute and heartbeats beyond 4, storing nothing, then recover', async () => {
    const d = await device(grace, teamA);
    const other = await device(grace, teamA);
    assert.equal((await report(d.credential, { events: Array.from({ length: 600 }, () => event()) })).json().accepted, 600);
    const refused = event();
    const answer = await report(d.credential, { events: [refused] });
    assert.deepEqual([answer.statusCode, answer.body], [429, '{"error":"rate_limited"}']);
    assert.equal((await admin.query('SELECT 1 FROM events WHERE event_id = $1', [refused['event_id']])).rowCount, 0);
    const beats = [];
    for (let i = 0; i < 5; i++) beats.push((await report(d.credential, { reporter_id: d.reporterId }, '/v1/heartbeat')).statusCode);
    assert.deepEqual(beats, [200, 200, 200, 200, 429]);
    assert.equal((await report(other.credential, { events: [event()] })).statusCode, 200, 'another device is unaffected');
    clock += 60_000;
    assert.equal((await report(d.credential, { events: [refused] })).json().accepted, 1);
  });

  it('refuse a login session beyond 120 requests a minute; another session of the same user continues', async () => {
    const zoe = await createUser(pool, teamA, 'zoe');
    // The allowance refills by 2 a second meanwhile, so the exact number allowed depends on how long this takes.
    const started = performance.now();
    let allowed = 0;
    let code = 200;
    while (code === 200 && allowed < 1000) {
      code = (await get(zoe, allowed % 2 === 0 ? '/v1/sessions?limit=1' : '/v1/auth/me')).statusCode;
      if (code === 200) allowed++;
    }
    const refilled = (2 * (performance.now() - started)) / 1000;
    assert.equal(code, 429);
    assert.ok(allowed >= 120 && allowed <= 121 + refilled, `${allowed} allowed, ${refilled} refilled`);
    assert.equal((await get(bob, '/v1/auth/me')).statusCode, 200);
    const denied = await post(zoe, '/v1/sharing', { team_id: teamA, sharing: 'full' });
    assert.ok([400, 429].includes(denied.statusCode));
    assert.equal((await post(zoe, '/v1/auth/logout', {})).statusCode, 200, 'signing out always works');
  });
});

describe('migration 0007 on step 7d data', () => {
  it('gives existing sessions the owner of their enrolled reporter', async () => {
    const { url } = await createAppDatabase(cluster);
    const old = createPool(url);
    const dir = mkdtempSync(join(tmpdir(), 'a2a-mig7-'));
    try {
      const all = fileURLToPath(new URL('../../../migrations/', import.meta.url));
      for (const file of readdirSync(all).filter((f) => f < '0007')) copyFileSync(join(all, file), join(dir, file));
      assert.ok((await migrate(old, pathToFileURL(`${dir}/`))).ok);
      const [team, user, reporter] = [randomUUID(), randomUUID(), randomUUID()];
      await old.query("INSERT INTO teams (team_id, name) VALUES ($1, 'T')", [team]);
      await old.query("INSERT INTO users (user_id, login, display_name, password_hash) VALUES ($1, 'old', 'Old', 'scrypt$x')", [user]);
      await old.query("INSERT INTO reporter_credentials (reporter_id, team_id, user_id, secret_hash) VALUES ($1, $2, $3, decode(repeat('00', 32), 'hex'))", [reporter, team, user]);
      await withTeams(old, [team], (c) => c.query("INSERT INTO session_reporters (team_id, session_ref, reporter_id) VALUES ($1, repeat('a', 64), $2)", [team, reporter]));
      assert.deepEqual(await migrate(old), { ok: true, applied: [7, 8, 9, 10, 11, 12, 13, 14, 15] });
      assert.deepEqual((await withTeams(old, [team], (c) => c.query('SELECT user_id::text AS u FROM session_owners'))).rows, [{ u: user }]);
    } finally {
      await old.end();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('agent connections (D-056)', () => {
  it('stores fixed connection values from heartbeats, shows them with each agent’s last event to the owner only, and rejects anything else', async () => {
    const d = await device(grace, teamA, 'conn');
    const ref = randomBytes(32).toString('hex');
    assert.equal((await report(d.credential, { events: [event({ session_ref: ref, event_type: 'session_start', observed_at: '2026-12-23T10:00:00.000Z' })] })).json().accepted, 1);
    const integrations = { claude_code: { hooks: 'installed', version: '2.1.168' }, codex: { hooks: 'installed', version: null } };
    assert.equal((await report(d.credential, { reporter_id: d.reporterId, processes: { claude_code: 1, codex: 1 }, integrations }, '/v1/heartbeat')).statusCode, 200);
    await analyzed();
    const mine = (await get(grace, '/v1/devices')).json().devices.find((x: { reporter_id: string }) => x.reporter_id === d.reporterId);
    assert.deepEqual(
      [mine?.claude_code_hooks, mine?.codex_hooks, mine?.claude_code_version, mine?.codex_version, mine?.claude_code_last_event_at, mine?.codex_last_event_at],
      ['installed', 'installed', '2.1.168', null, '2026-12-23T10:00:00.000Z', null],
    );
    assert.match(String(mine?.integrations_at), /^\d{4}-/);
    // A reporter from before Antigravity (D-073) is understood as before; a newer one adds the third agent.
    assert.deepEqual([mine?.antigravity_hooks, mine?.antigravity_processes, mine?.antigravity_monitored], [null, null, 0]);
    const newer = await device(grace, teamA, 'newer');
    const antigravityRef = randomBytes(32).toString('hex');
    assert.equal((await report(newer.credential, { events: [event({ provider: 'antigravity', session_ref: antigravityRef, event_type: 'prompt_submit', observed_at: '2026-12-23T11:00:00.000Z' })] })).json().accepted, 1);
    const three = { ...integrations, antigravity: { hooks: 'installed', version: '2.42.0' } };
    assert.equal((await report(newer.credential, { reporter_id: newer.reporterId, processes: { claude_code: 0, codex: 0, antigravity: 1 }, integrations: three }, '/v1/heartbeat')).statusCode, 200);
    await analyzed();
    const seen = (await get(grace, '/v1/devices')).json().devices.find((x: { reporter_id: string }) => x.reporter_id === newer.reporterId);
    assert.deepEqual(
      [seen?.antigravity_hooks, seen?.antigravity_version, seen?.antigravity_processes, seen?.antigravity_monitored, seen?.antigravity_last_event_at],
      ['installed', '2.42.0', 1, 1, '2026-12-23T11:00:00.000Z'],
    );
    assert.deepEqual((await get(grace, '/v1/sessions?provider=antigravity')).json().sessions.map((x: { session_ref: string }) => x.session_ref), [antigravityRef]);
    assert.equal((await get(grace, `/v1/teams/${teamA}/people`)).json().people.find((x: { me: boolean }) => x.me).antigravity, 1);
    for (const user of [ada, bob]) assert.ok(!(await get(user, '/v1/devices')).json().devices.some((x: { reporter_id: string }) => x.reporter_id === d.reporterId));
    const spare = [await device(grace, teamA), await device(grace, teamA), await device(grace, teamA)];
    const bads = [
      { claude_code: { hooks: 'managed', version: null }, codex: { hooks: 'none', version: null } },
      { claude_code: { hooks: 'installed', version: 'C:\\Users\\x' }, codex: { hooks: 'none', version: null } },
      { claude_code: { hooks: 'installed', version: null, path: 'x' }, codex: { hooks: 'none', version: null } },
      { claude_code: { hooks: 'installed', version: null } },
      { ...integrations, antigravity: { hooks: 'managed', version: null } },
      { ...integrations, other: { hooks: 'installed', version: null } },
      'installed',
    ];
    for (const [i, bad] of bads.entries()) {
      const s = spare[i % 3] as { reporterId: string; credential: string };
      assert.equal((await report(s.credential, { reporter_id: s.reporterId, integrations: bad }, '/v1/heartbeat')).statusCode, 400, JSON.stringify(bad));
    }
  });
});

describe('Level 1 fields are the owner’s only (D-047, D-048)', () => {
  it('shows the activity category, session name and device counts to the owner, and nothing new to teammates', async () => {
    const d = await device(grace, teamA, 'desk');
    const ref = randomBytes(32).toString('hex');
    const start = event({ session_ref: ref, event_type: 'session_start', observed_at: '2026-12-19T10:00:00.000Z' });
    const edit = event({ session_ref: ref, event_type: 'tool_use_start', activity: 'edit', observed_at: '2026-12-19T10:00:01.000Z' });
    assert.equal((await report(d.credential, { events: [start, edit] })).json().accepted, 2);
    assert.equal((await report(d.credential, { reporter_id: d.reporterId, processes: { claude_code: 2, codex: 0 } }, '/v1/heartbeat')).statusCode, 200);
    // Heartbeats are limited to 4 a minute per device: the malformed ones come from two other devices.
    const spare = [await device(grace, teamA), await device(grace, teamA)];
    const bads = [{ claude_code: 65, codex: 0 }, { claude_code: 1 }, { claude_code: 1, codex: 0, path: 'x' }, { claude_code: '1', codex: 0 }, { claude_code: 1, codex: 0, antigravity: null }, []];
    for (const [i, bad] of bads.entries()) {
      const s = spare[i % 2] as { reporterId: string; credential: string };
      assert.equal((await report(s.credential, { reporter_id: s.reporterId, processes: bad }, '/v1/heartbeat')).statusCode, 400, JSON.stringify(bad));
    }
    // The owner names the session; a teammate may not, and sees neither the name nor the category.
    assert.equal((await post(grace, `/v1/sessions/${ref}/name`, { name: '  Fix the login page ' })).json().name, 'Fix the login page');
    for (const bad of [{ name: 'x'.repeat(61) }, { name: 'a\u0000b' }, { name: 1 }, { other: 'x' }]) assert.equal((await post(grace, `/v1/sessions/${ref}/name`, bad)).statusCode, 400);
    assert.equal((await post(bob, `/v1/sessions/${ref}/name`, { name: 'mine now' })).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: `/v1/sessions/${ref}/name`, headers: { host: HOST, cookie: `${COOKIE}=${grace.cookie}`, 'content-type': 'application/json' }, payload: '{"name":"x"}' })).statusCode, 403, 'same-origin header required');
    const own = (await get(grace, `/v1/sessions/${ref}`)).json().session;
    assert.deepEqual([own.status, own.mine, own.last_activity, own.name], ['working', true, 'edit', 'Fix the login page']);
    const other = (await get(bob, `/v1/sessions/${ref}`)).json().session;
    assert.deepEqual([other.status, other.mine, other.last_activity, other.name], ['working', false, null, null]);
    assert.deepEqual((await get(grace, `/v1/sessions/${ref}/events`)).json().events.map((e: { activity: string | null }) => e.activity), [null, 'edit']);
    assert.deepEqual((await get(bob, `/v1/sessions/${ref}/events`)).json().events.map((e: { activity: string | null }) => e.activity), [null, null]);
    // Devices: the owner sees their own device with the counts and monitored sessions; others do not see it.
    await analyzed();
    const mine = (await get(grace, '/v1/devices')).json().devices.find((x: { reporter_id: string }) => x.reporter_id === d.reporterId);
    assert.deepEqual([mine?.device, mine?.claude_code_processes, mine?.codex_processes, mine?.claude_code_monitored], ['desk', 2, 0, 1]);
    for (const user of [ada, bob]) assert.ok(!(await get(user, '/v1/devices')).json().devices.some((x: { reporter_id: string }) => x.reporter_id === d.reporterId));
    // An empty name removes it.
    assert.equal((await post(grace, `/v1/sessions/${ref}/name`, { name: '' })).json().name, null);
    assert.equal((await get(grace, `/v1/sessions/${ref}`)).json().session.name, null);
  });

  it('rejects an activity on an event type that cannot have one, and an unknown category', async () => {
    const d = await device(grace, teamA);
    const body = { events: [event({ event_type: 'session_start', activity: 'edit' }), event({ activity: 'Bash' }), event({ activity: 'read' })] };
    const result = (await report(d.credential, body)).json();
    assert.equal(result.accepted, 1);
  });
});
