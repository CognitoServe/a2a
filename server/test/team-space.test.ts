/** Feed, projects, overlaps, handoffs, standup, usage opt-in, notices and history of a workspace (D-080), and who must not see them. */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { purgeExpiredActivity } from '../src/retention.js';
import { COOKIE } from '../src/web.js';
import { createAppDatabase } from './support/app-role.js';
import { event } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';
import { createTeam, createUser } from './support/team.js';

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
let ann: User;
let bob: User;
let cat: User;
let outsider: User;

const post = (url: string, body: unknown, user?: User, headers: Record<string, string> = HEADERS) =>
  app.inject({ method: 'POST', url, headers: { ...headers, ...(user === undefined ? {} : { cookie: `${COOKIE}=${user.cookie}` }) }, payload: JSON.stringify(body) });
const get = (path: string, user: User, teamId = team) => app.inject({ method: 'GET', url: `/v1/teams/${teamId}/${path}`, headers: { host: HOST, cookie: `${COOKIE}=${user.cookie}` } });
const json = async (path: string, user: User) => {
  const r = await get(path, user);
  assert.equal(r.statusCode, 200, `${path}: ${r.body}`);
  return r.json();
};
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const ref = (c: string) => c.repeat(64);

async function device(user: User): Promise<string> {
  const code = (await post('/v1/enrollment-codes', { team_id: team }, user)).json().code as string;
  const [id, secret] = [randomUUID(), randomBytes(32).toString('base64url')];
  assert.equal((await post('/v1/reporter/enroll', { code, reporter_id: id, secret })).statusCode, 200);
  return `${id}.${secret}`;
}
const label = (repository: string, branch?: string) => ({ schema_version: 2, repository, ...(branch === undefined ? {} : { branch }) });
async function report(credential: string, sessionRef: string, provider: string, labels: Record<string, unknown>, events: [number, string][]) {
  const r = await app.inject({
    method: 'POST', url: '/v1/events', headers: { host: HOST, authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
    payload: JSON.stringify({ events: events.map(([m, type]) => event({ session_ref: sessionRef, provider: provider as never, event_type: type as never, observed_at: minutesAgo(m), ...labels })) }),
  });
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(!r.body.includes('invalid'), r.body);
}
const share = (user: User, body: Record<string, unknown>) => post(`/v1/teams/${team}/posts`, { kind: 'summary', title: 'Title', body: 'Text', agreed: 'yes', ...body }, user);

before(async () => {
  cluster = await createCluster();
  const created = await createAppDatabase(cluster);
  pool = createPool(created.url);
  assert.ok((await migrate(pool)).ok);
  admin = new pg.Pool({ connectionString: cluster.url(new URL(created.url).pathname.slice(1)) });
  app = buildApp({ devToken: undefined, pool, web: { sleep: async () => {}, publicUrl: `https://${HOST}`, signup: 'open' } });
  [team, other] = [await createTeam(pool, 'Team'), await createTeam(pool, 'Other')];
  owner = await createUser(pool, team, 'owner1', 'owner');
  ann = await createUser(pool, team, 'ann');
  bob = await createUser(pool, team, 'bob');
  cat = await createUser(pool, team, 'cat');
  outsider = await createUser(pool, other, 'outsider', 'owner');
  const [a, b, c] = [await device(ann), await device(bob), await device(cat)];
  await report(a, ref('a'), 'claude-code', label('Shop', 'main'), [[20, 'session_start'], [19, 'prompt_submit'], [18, 'tool_use_start'], [17, 'tool_use_failure'], [5, 'permission_request']]);
  await report(b, ref('b'), 'antigravity', label('Shop'), [[15, 'prompt_submit'], [14, 'tool_use_end'], [10, 'agent_stop']]);
  await report(c, ref('c'), 'codex', label('Shop', 'main'), [[12, 'session_start'], [11, 'prompt_submit']]);
  await report(c, ref('d'), 'codex', label('Secret plan'), [[300, 'session_start'], [290, 'session_end']]);
  assert.equal((await post(`/v1/teams/${team}/projects`, { repository: 'Secret plan', shared: 'no' }, cat)).statusCode, 200);
});
after(async () => {
  await app?.close();
  await admin?.end();
  await cluster?.destroy();
});

const PAGES = ['feed', 'shared-project?name=Shop', 'posts', 'usage', 'notices', `standup?from=${minutesAgo(600)}&to=${minutesAgo(0)}`];

describe('who can read', () => {
  it('nothing outside the workspace, nothing without signing in, and only exact questions', async () => {
    for (const path of [...PAGES, 'history']) {
      assert.equal((await get(path, outsider)).statusCode, 404, path);
      assert.equal((await app.inject({ method: 'GET', url: `/v1/teams/${team}/${path}`, headers: { host: HOST } })).statusCode, 401, path);
      assert.equal((await get(`${path}${path.includes('?') ? '&' : '?'}x=1`, owner)).statusCode, path === 'history' ? 200 : 400, path);
    }
    for (const bad of ['standup?from=x&to=y', `standup?from=${minutesAgo(0)}&to=${minutesAgo(5)}`, `standup?from=${minutesAgo(60 * 24 * 9)}&to=${minutesAgo(0)}`]) assert.equal((await get(bad, ann)).statusCode, 400);
  });

  it('a hidden project and a member who shares nothing appear nowhere, for owners too', async () => {
    for (const path of PAGES) assert.ok(!(await get(path, owner)).body.includes('Secret plan'), path);
    assert.equal((await get('shared-project?name=Secret%20plan', owner)).statusCode, 404);
    assert.ok((await get('feed', cat)).body.includes('Secret plan'), 'their own');
    assert.equal((await post('/v1/sharing', { team_id: team, sharing: 'nothing' }, cat)).statusCode, 200);
    for (const path of PAGES.filter((p) => p !== 'posts')) assert.ok(!(await get(path, owner)).body.includes('cat name'), path);
    assert.equal((await post('/v1/sharing', { team_id: team, sharing: 'status_only' }, cat)).statusCode, 200);
  });
});

describe('feed, projects and overlaps', () => {
  it('list what happened, by person and project, and warn about the same project at the same time', async () => {
    const f = await json('feed', owner);
    assert.deepEqual(f.feed.map((x: { who: string; what: string }) => `${x.who} ${x.what}`), ['ann name permission_request', 'cat name session_start', 'ann name session_start']);
    assert.deepEqual(f.projects.map((p: { repository: string; people: string[]; providers: string[]; open: number }) => [p.repository, p.people, p.providers, p.open]), [['Shop', ['ann name', 'bob name', 'cat name'], ['antigravity', 'claude-code', 'codex'], 3]]);
    assert.deepEqual(f.overlaps.map((o: { repository: string; me: boolean; sessions: unknown[] }) => [o.repository, o.me, o.sessions.length]), [['Shop', false, 3]]);
    const p = await json('shared-project?name=Shop', ann);
    assert.deepEqual([p.people.length, p.sessions.length, p.overlaps[0].me], [3, 3, true]);
    assert.ok(p.days.every((d: { sessions: number }) => d.sessions === 1));
  });
});

describe('texts people share', () => {
  it('need the confirmation, known fields and clean text; a reference only to your own session', async () => {
    for (const bad of [{ agreed: 'no' }, { agreed: undefined }, { kind: 'prompt' }, { title: '' }, { title: 'a\nb' }, { body: ' ' }, { body: 'x'.repeat(4001) }, { body: 'a\u0000' }, { body: 'a\u202Eb' }, { prompt: 'x' }, { recipient: bob.userId }, { session_ref: 'x' }]) {
      assert.equal((await share(ann, bad)).statusCode, 400, JSON.stringify(bad));
    }
    assert.equal((await share(ann, { session_ref: ref('b') })).statusCode, 404, 'someone else’s session');
    assert.equal((await share(ann, { kind: 'handoff', recipient: outsider.userId })).statusCode, 404);
    assert.equal((await share(ann, { kind: 'handoff', recipient: ann.userId })).statusCode, 404);
    assert.equal((await share(outsider, {})).statusCode, 404);
    assert.equal((await post(`/v1/teams/${team}/posts`, { kind: 'summary', title: 'x', body: 'x', agreed: 'yes' }, ann, { ...HEADERS, origin: 'https://evil.example' })).statusCode, 403);
    assert.equal((await json('posts', ann)).posts.length, 0);
  });

  it('a handoff to one person is read and answered by them alone, once', async () => {
    assert.equal((await share(ann, { kind: 'handoff', title: 'Basket totals', body: 'Rounding is done.\nTests are missing.', repository: 'Shop', recipient: bob.userId, session_ref: ref('a') })).statusCode, 200);
    for (const user of [owner, cat]) for (const path of PAGES) assert.ok(!(await get(path, user)).body.includes('Basket totals'), `${user.login} ${path}`);
    const [p] = (await json('posts', bob)).posts;
    assert.deepEqual([p.author, p.to_me, p.state, p.session_ref, p.body], ['ann name', true, 'open', ref('a'), 'Rounding is done.\nTests are missing.']);
    assert.ok(!JSON.stringify(p).includes(ann.userId));
    assert.equal((await json('notices', bob)).handoffs, 1);
    const answer = (user: User, a: string) => post(`/v1/teams/${team}/posts/answer`, { post_id: p.post_id, answer: a }, user);
    for (const user of [ann, owner, cat, outsider]) assert.equal((await answer(user, 'accepted')).statusCode, 404, user.login);
    assert.equal((await answer(bob, 'done')).statusCode, 404, 'not before accepting');
    assert.equal((await answer(bob, 'accepted')).statusCode, 200);
    assert.equal((await answer(bob, 'declined')).statusCode, 404);
    assert.equal((await json('notices', bob)).handoffs, 0);
    assert.equal((await answer(ann, 'done')).statusCode, 200);
    for (const user of [owner, bob]) assert.equal((await post(`/v1/teams/${team}/posts/delete`, { post_id: p.post_id }, user)).statusCode, 404, 'only its author');
    assert.equal((await post(`/v1/teams/${team}/posts/delete`, { post_id: p.post_id }, ann)).statusCode, 200);
    assert.ok(!(await get('history', owner)).body.includes('handoff_'), 'nor its existence');
  });

  it('a note for everyone counts as new until seen, and shows in the project and the standup', async () => {
    assert.equal((await share(ann, { title: 'Search is faster', repository: 'Shop' })).statusCode, 200);
    assert.equal((await share(ann, { kind: 'standup', title: 'Today', body: 'Finishing the basket' })).statusCode, 200);
    assert.deepEqual([(await json('notices', bob)).posts, (await json('notices', ann)).posts], [2, 0]);
    assert.equal((await post(`/v1/teams/${team}/preferences`, { seen: 'yes' }, bob)).statusCode, 200);
    assert.equal((await json('notices', bob)).posts, 0);
    assert.equal((await json('shared-project?name=Shop', bob)).posts[0].title, 'Search is faster');
    const s = await json(`standup?from=${encodeURIComponent(minutesAgo(600))}&to=${encodeURIComponent(minutesAgo(-1))}`, bob);
    const mine = s.people.find((p: { name: string }) => p.name === 'ann name');
    assert.deepEqual([mine.projects, mine.waiting, mine.notes.map((n: { title: string }) => n.title)], [[{ repository: 'Shop', sessions: 1, providers: ['claude-code'] }], 1, ['Search is faster', 'Today']]);
    const id = (await json('posts', owner)).posts[0].post_id;
    assert.equal((await post(`/v1/teams/${team}/posts/delete`, { post_id: id }, bob)).statusCode, 404);
    assert.equal((await post(`/v1/teams/${team}/posts/delete`, { post_id: id }, owner)).statusCode, 200, 'owners can remove a public note');
  });
});

describe('usage and notices', () => {
  it('counts are the person’s own until they opt in, and gone again when they opt out', async () => {
    const seenBy = async (user: User) => [...new Set((await json('usage', user)).usage.map((u: { name: string }) => u.name))];
    assert.deepEqual([await seenBy(owner), await seenBy(ann)], [[], ['ann name']]);
    assert.equal((await post(`/v1/teams/${team}/preferences`, { share_usage: 'yes' }, ann)).statusCode, 200);
    const u = await json('usage', owner);
    assert.deepEqual([u.sharing, u.members, u.i_share], [1, 4, false]);
    const totals = u.usage.reduce((t: number[], x: { prompts: number; tool_runs: number; failures: number }) => [t[0] as number + x.prompts, t[1] as number + x.tool_runs, t[2] as number + x.failures], [0, 0, 0]);
    assert.deepEqual(totals, [1, 1, 1]);
    await post(`/v1/teams/${team}/preferences`, { share_usage: 'no' }, ann);
    assert.deepEqual(await seenBy(owner), []);
    assert.ok(!(await get('history', owner)).body.includes('usage_'), 'a personal choice is not shown to owners');
  });

  it('are what each member wants to hear about', async () => {
    assert.equal((await json('notices', ann)).overlaps, 1);
    assert.equal((await post(`/v1/teams/${team}/preferences`, { notify: 'handoff,post' }, ann)).statusCode, 200);
    assert.deepEqual([(await json('notices', ann)).overlaps, (await json('notices', bob)).overlaps], [0, 1]);
    for (const bad of [{}, { notify: 'everything' }, { share_usage: 'maybe' }, { seen: 'no' }, { user: 'x' }]) assert.equal((await post(`/v1/teams/${team}/preferences`, bad, ann)).statusCode, 400);
  });
});

describe('history and deletion', () => {
  it('owners and admins read what changed in their workspace only, without texts', async () => {
    assert.equal((await get('history', ann)).statusCode, 404);
    assert.equal((await post(`/v1/teams/${team}/members/role`, { login: 'cat', role: 'admin' }, owner)).statusCode, 200);
    const { history } = await json('history', cat);
    assert.deepEqual([history[0].action, history[0].actor, history[0].person], ['role_admin', 'owner1 name', 'cat name']);
    const body = JSON.stringify(history);
    assert.ok(!body.includes('Search is faster') && !body.includes('sharing_') && !body.includes('login') && !body.includes('outsider'));
    assert.ok(history.some((h: { action: string }) => h.action === 'post_deleted') && history.some((h: { action: string }) => h.action === 'reporter_enrolled'));
  });

  it('shared texts go with retention, with leaving, and never cross a team in the database', async () => {
    assert.equal((await share(bob, { title: 'Old note' })).statusCode, 200);
    await admin.query("UPDATE team_posts SET created_at = now() - interval '40 days' WHERE title = 'Old note'");
    await purgeExpiredActivity(pool, 30);
    assert.equal((await admin.query("SELECT 1 FROM team_posts WHERE title = 'Old note'")).rowCount, 0);
    assert.equal((await share(bob, { title: 'Bye' })).statusCode, 200);
    const client = await pool.connect();
    try {
      assert.equal((await client.query('SELECT 1 FROM team_posts')).rowCount, 0, 'no team named: nothing visible');
      await client.query('BEGIN');
      await client.query("SELECT set_config('a2a.team_ids', $1, true)", [`{${other}}`]);
      assert.equal((await client.query('SELECT 1 FROM team_posts')).rowCount, 0);
      await assert.rejects(client.query("INSERT INTO team_posts (team_id, author_id, kind, title, body) VALUES ($1, $2, 'summary', 'x', 'x')", [team, bob.userId]), /row-level security/);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    assert.equal((await post(`/v1/teams/${team}/leave`, { delete_activity: 'yes' }, bob)).statusCode, 200);
    assert.equal((await admin.query('SELECT 1 FROM team_posts WHERE author_id = $1', [bob.userId])).rowCount, 0);
    for (const path of PAGES) assert.equal((await get(path, bob)).statusCode, 404, path);
  });
});
