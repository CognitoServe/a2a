/** The read-only GitHub connection (D-078), against invented answers. The live check is in docs/testing/workspace-expansion. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { associate, availableRepos, chooseRepos, connectGithub, disconnectGithub, githubGet, githubOverview, githubStatus, readGithub, type GithubAnswer, type GithubGet, type SessionFacts } from '../src/github.js';
import type { GithubItem } from '../src/personal-github.js';
import { openPersonalStore, type PersonalStore } from '../src/personal-store.js';
import { startViewer } from '../src/personal-viewer.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-github-test-'));
const opened: PersonalStore[] = [];
after(() => {
  for (const s of opened) try { s.close(); } catch { /* closed by the test */ }
  rmSync(BASE, { recursive: true, force: true, maxRetries: 5 });
});
let files = 0;
const openStore = async (file = `g${(files += 1)}.db`) => {
  const s = await openPersonalStore(join(BASE, file), Buffer.alloc(32, 9), { retentionDays: 90, maxBytes: 50 * 1024 * 1024 });
  assert.ok(s !== undefined);
  opened.push(s);
  return s;
};
const TOKEN = `github_pat_${'x'.repeat(40)}`;
const REPO = 'acme/shop';
const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const url = (path: string) => `https://github.com/${REPO}/${path}`;
const answers = (over: Record<string, GithubAnswer> = {}): GithubGet & { calls: [string, string | undefined][] } => {
  const calls: [string, string | undefined][] = [];
  const get = async (path: string, token: string | undefined) => {
    calls.push([path, token]);
    const key = path.split('?')[0]?.split('/').at(-1) ?? '';
    const known: Record<string, unknown> = {
      user: { login: 'sam' },
      repos: [{ full_name: REPO }, { full_name: '../evil' }],
      issues: [
        { number: 7, title: 'Totals are wrong', state: 'open', user: { login: 'kim' }, html_url: url('issues/7'), created_at: at(600), updated_at: at(60) },
        { number: 9, title: 'A pull request in the list', state: 'open', pull_request: {}, html_url: url('pull/9'), created_at: at(600), updated_at: at(60) },
      ],
      pulls: [{ number: 9, title: 'Round in cents\u202e', state: 'closed', merged_at: at(20), head: { ref: 'fix/rounding', sha: 'c'.repeat(40) }, user: { login: 'sam' }, html_url: url('pull/9'), created_at: at(600), updated_at: at(20) }, { number: 'x' }, { number: 10, title: 'Elsewhere', state: 'open', html_url: 'https://evil.example/pull/10', created_at: at(1), updated_at: at(1) }],
      commits: [{ sha: 'a'.repeat(40), html_url: url('commit/a'), author: null, commit: { message: 'Round in cents\n\nprivate detail', author: { name: 'Sam', email: 'sam@example.com' }, committer: { date: at(30) } } }],
      runs: { workflow_runs: [{ id: 5, name: 'CI', status: 'completed', conclusion: 'failure', head_branch: 'fix/rounding', head_sha: 'c'.repeat(40), actor: { login: 'sam' }, html_url: url('actions/runs/5'), created_at: at(25), updated_at: at(24) }] },
    };
    return over[key] ?? { status: 200, body: known[key] };
  };
  return Object.assign(get, { calls });
};

describe('GitHub connection', () => {
  it('accepts only fine-grained tokens GitHub knows, keeps the token encrypted and never gives it back', async () => {
    const s = await openStore('token.db');
    const get = answers();
    for (const wrong of ['ghp_abc', 'hello', '', null, `${TOKEN}\nX: y`]) assert.equal(typeof (await connectGithub(s, get, wrong)), 'string');
    assert.equal(get.calls.length, 0, 'nothing is sent for a token of another kind');
    assert.match((await connectGithub(s, answers({ user: { status: 401, body: {} } }), TOKEN)) ?? '', /expired or been deleted/);
    assert.equal(githubStatus(s).token, false);
    assert.equal(await connectGithub(s, get, ` ${TOKEN} `), undefined);
    assert.deepEqual([githubStatus(s).token, githubStatus(s).login], [true, 'sam']);
    assert.ok(!JSON.stringify(githubOverview(s)).includes(TOKEN));
    assert.deepEqual(await availableRepos(s, get), [REPO]);
    s.close();
    assert.ok(!readFileSync(join(BASE, 'token.db')).toString('latin1').includes(TOKEN));
    const again = await openStore('token.db');
    disconnectGithub(again);
    assert.deepEqual(githubStatus(again), { repos: [], read: {}, token: false });
  });

  it('takes repository names only as owner/name, at most 20', async () => {
    const s = await openStore();
    for (const repo of ['shop', '../x', 'a/..', 'a/.', 'a/b/c', 'a/b?x=1', '-a/b', 5]) assert.equal(typeof chooseRepos(s, [{ repo }]), 'string', String(repo));
    assert.equal(typeof chooseRepos(s, Array.from({ length: 21 }, (_, i) => ({ repo: `a/r${i}` }))), 'string');
    assert.equal(chooseRepos(s, [{ repo: REPO, project: 'Shop' }, { repo: 'ACME/shop' }]), undefined);
    assert.deepEqual(githubStatus(s).repos, [{ repo: REPO, project: 'Shop' }]);
  });

  it('reads the four lists, keeps checked fields only, and says what it could not read', async () => {
    const s = await openStore('items.db');
    chooseRepos(s, [{ repo: REPO, project: 'Shop' }]);
    const get = answers({ runs: { status: 403, body: { message: 'Resource not accessible' } } });
    await readGithub(s, get);
    assert.deepEqual(get.calls.map(([path, token]) => [path.split('?')[0], token]).sort(), [['/repos/acme/shop/actions/runs', undefined], ['/repos/acme/shop/commits', undefined], ['/repos/acme/shop/issues', undefined], ['/repos/acme/shop/pulls', undefined]]);
    const { status, items } = githubOverview(s);
    assert.deepEqual(status.read[REPO]?.outcome, { issue: 'ok', pull: 'ok', commit: 'ok', run: 'not_permitted' });
    assert.deepEqual(items.map((i) => [i.kind, i.ref, i.title, i.state]).sort(), [['commit', 'a'.repeat(40), 'Round in cents', null], ['issue', '7', 'Totals are wrong', 'open'], ['pull', '9', 'Round in cents ', 'merged']]);
    assert.ok(!JSON.stringify(items).includes('@example.com') && !JSON.stringify(items).includes('private detail'));
    s.close();
    assert.ok(!readFileSync(join(BASE, 'items.db')).toString('latin1').includes('Totals are wrong'));
    // A failure later keeps what is known.
    const again = await openStore('items.db');
    await readGithub(again, async () => { throw new Error('offline'); });
    assert.deepEqual([githubOverview(again).items.length, githubStatus(again).read[REPO]?.outcome.issue], [3, 'unreachable']);
    // Removing the repository removes what was read.
    chooseRepos(again, []);
    assert.equal(again.github.items([REPO]).length, 0);
  });

  it('stops at the hourly limit instead of asking on', async () => {
    const s = await openStore();
    chooseRepos(s, [{ repo: 'a/one' }, { repo: 'a/two' }]);
    let calls = 0;
    const until = new Date(Date.now() + 60_000).toISOString();
    await readGithub(s, async () => ((calls += 1), { status: 403, body: {}, limitedUntil: until }));
    assert.deepEqual([calls, githubStatus(s).limited_until], [4, until]);
  });

  it('real requests are GETs to api.github.com that follow no redirect and pass the token only in a header', async () => {
    const original = globalThis.fetch;
    const seen: [string, RequestInit][] = [];
    globalThis.fetch = (async (input: string, init: RequestInit) => {
      seen.push([input, init]);
      return new Response('{"message":"limit"}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' } });
    }) as typeof fetch;
    try {
      const answer = await githubGet('/user', TOKEN);
      assert.equal(answer.limitedUntil, new Date(1_800_000_000_000).toISOString());
    } finally {
      globalThis.fetch = original;
    }
    const [address, init] = seen[0] as [string, RequestInit];
    assert.deepEqual([address, init.method, init.redirect], ['https://api.github.com/user', 'GET', 'manual']);
    assert.equal((init.headers as Record<string, string>)['Authorization'], `Bearer ${TOKEN}`);
    const source = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'github.ts'), 'utf8');
    assert.ok(!/method: '(?!GET)/.test(source) && (source.match(/fetch\(/g) ?? []).length === 1, 'one request function, and it reads');
  });
});

describe('sessions and GitHub artifacts', () => {
  const item = (over: Partial<GithubItem>): GithubItem => ({ repo: REPO, kind: 'pull', ref: '9', title: 't', state: 'open', author: 'sam', branch: 'fix/rounding', sha: null, url: url('pull/9'), created_at: at(30), updated_at: at(30), ...over });
  const session = (over: Partial<SessionFacts>): SessionFacts => ({ session_ref: 'a'.repeat(64), title: null, project: 'Shop', first_at: at(60), last_at: at(35), branches: [], ...over });
  const repos = [{ repo: REPO, project: 'Shop' }];
  const bases = (s: Partial<SessionFacts>, i: Partial<GithubItem>, tied = repos) => associate([session(s)], [item(i)], tied, []).map((a) => [a.basis, a.confirmed]);

  it('infers only from the tied project, and says from what', () => {
    assert.deepEqual(bases({ branches: ['fix/rounding'] }, {}), [['branch', false]]);
    assert.deepEqual(bases({ branches: ['main'] }, { branch: 'main' }), [], 'everyone works on main');
    assert.deepEqual(bases({ title: 'Finish #9 today' }, { branch: null }), [['mention', false]]);
    assert.deepEqual(bases({ title: 'Finish #91 and x#9' }, { branch: null }), []);
    assert.deepEqual(bases({}, { kind: 'commit', ref: 'c', branch: null }), [['time', false]], 'five minutes after the last event');
    assert.deepEqual(bases({}, { kind: 'commit', ref: 'c', branch: null, created_at: at(5) }), []);
    assert.deepEqual(bases({ branches: ['fix/rounding'], project: 'Blog' }, {}), []);
    assert.deepEqual(bases({ branches: ['fix/rounding'] }, {}, [{ repo: REPO, project: null as unknown as string }]), []);
  });

  it('only the person confirms, and what they dismissed is not suggested again', async () => {
    const s = await openStore();
    const ref = 'a'.repeat(64);
    s.addPrompt({ provider: 'codex', sessionRef: ref, at: at(60), text: 'Fix the rounding', truncated: false });
    s.addEvent({ provider: 'codex', sessionRef: ref, at: at(59), type: 'prompt_submit', project: 'Shop', branch: 'fix/rounding' });
    const token = 'd'.repeat(64);
    const viewer = await startViewer(() => s, token, () => ({}), () => false, 0, undefined, { github: answers() });
    assert.ok(viewer !== undefined);
    const origin = new URL(viewer.link).origin;
    const call = async (path: string, method = 'GET', body?: unknown) => {
      const r = await fetch(origin + path, { method, headers: { Authorization: `Bearer ${token}`, Origin: origin }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, body: (await r.json()) as { associations: { kind: string; confirmed: boolean; basis: string }[]; items: unknown[]; message?: string } };
    };
    assert.match((await call('/api/github-token', 'PUT', { token: 'ghp_x' })).body.message ?? '', /Classic tokens/);
    await call('/api/github-repos', 'PUT', { repos: [{ repo: REPO, project: 'Shop' }] });
    await call('/api/github-read', 'POST', {});
    const guesses = async () => (await call(`/api/github?session=${ref}`)).body.associations.map((a) => [a.kind, a.confirmed, a.basis]).sort();
    assert.deepEqual(await guesses(), [['pull', false, 'branch'], ['run', false, 'branch']]);
    assert.equal((await call('/api/github-link', 'PUT', { session_ref: ref, repo: REPO, kind: 'pull', ref: '9', verdict: 'confirmed' })).status, 200);
    assert.equal((await call('/api/github-link', 'PUT', { session_ref: ref, repo: REPO, kind: 'run', ref: '5', verdict: 'dismissed' })).status, 200);
    assert.deepEqual(await guesses(), [['pull', true, 'person']]);
    assert.equal((await call('/api/github-link', 'PUT', { session_ref: 'f'.repeat(64), repo: REPO, kind: 'pull', ref: '9', verdict: 'confirmed' })).status, 404);
    s.deleteConversation(ref);
    assert.equal(s.github.links().length, 0, 'the answers go with the conversation');
    await viewer.close();
  });
});
