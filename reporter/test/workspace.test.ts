/** The daily workspace, projects, reports, the library and the tray's live board (D-075 to D-077). Synthetic data only. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';

import type { Provider } from '../src/event.js';
import { createLive, type LiveBoard } from '../src/live.js';
import { openPersonalStore, type PersonalStore } from '../src/personal-store.js';
import { dayStart, overlaps, project, projects, recovery, report, reportMarkdown, today } from '../src/personal-report.js';
import { summarizeConversation } from '../src/personal-summary.js';
import { startViewer } from '../src/personal-viewer.js';
import { localDay } from '../src/personal-activity.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-workspace-test-'));
const opened: PersonalStore[] = [];
after(() => {
  for (const s of opened) try { s.close(); } catch { /* closed by the test */ }
  rmSync(BASE, { recursive: true, force: true, maxRetries: 5 });
});
const KEY = randomBytes(32);
let files = 0;
const openStore = async (file = `w${(files += 1)}.db`) => {
  const s = await openPersonalStore(join(BASE, file), KEY, { retentionDays: 90, maxBytes: 50 * 1024 * 1024 });
  assert.ok(s !== undefined);
  opened.push(s);
  return s;
};
const ref = (c: string) => c.repeat(64);
const summaryOf = (s: PersonalStore) => (r: string) => {
  const found = s.conversation(r);
  return found === undefined ? undefined : summarizeConversation(found);
};
/** Noon today, so that minutes around it stay in one local day whenever the tests run. */
const NOON = dayStart(Date.now()).getTime() + 12 * 3_600_000;
const at = (minutes: number) => new Date(NOON + minutes * 60_000).toISOString();
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

function session(s: PersonalStore, r: string, provider: Provider, where: { project?: string; branch?: string }, events: [number, string, string?][], prompt?: string, reply?: string) {
  const [first] = events[0] as [number, string];
  if (prompt !== undefined) s.addPrompt({ provider, sessionRef: r, sessionId: ID, at: at(first), text: prompt, truncated: false });
  for (const [m, type, activity] of events) s.addEvent({ provider, sessionRef: r, at: at(m), type, ...(activity === undefined ? {} : { activity }), ...where });
  if (reply !== undefined) s.addResponse({ provider, sessionRef: r, at: at((events.at(-1) as [number, string])[0]), text: reply, truncated: false });
}

describe('today', () => {
  it('sorts what needs the person first, counts only today, and leaves old waits alone', async () => {
    const s = await openStore();
    session(s, ref('a'), 'claude-code', { project: 'Shop' }, [[-30, 'prompt_submit'], [-29, 'tool_use_start', 'edit'], [-28, 'tool_use_end', 'edit'], [-1, 'permission_request']], 'Fix the basket');
    session(s, ref('b'), 'codex', { project: 'Shop' }, [[-20, 'prompt_submit'], [-10, 'agent_turn_failure']], 'Write the release notes');
    session(s, ref('c'), 'antigravity', {}, [[-15, 'prompt_submit'], [-5, 'agent_stop']], 'Plan the sprint', 'Planned three tasks.');
    session(s, ref('d'), 'claude-code', {}, [[-2, 'prompt_submit'], [-1, 'tool_use_start', 'read']], 'Read the log');
    session(s, ref('e'), 'claude-code', {}, [[-3 * 1440, 'prompt_submit'], [-3 * 1440 + 2, 'agent_turn_failure']], 'Too old to matter');
    const t = today(s, summaryOf(s), NOON);
    assert.deepEqual(t.attention.map((r) => [r.session_ref[0], r.state.state]), [['a', 'needs_approval'], ['b', 'failed']]);
    assert.deepEqual(t.your_turn.map((r) => r.session_ref[0]), ['c']);
    assert.deepEqual(t.working.map((r) => r.session_ref[0]), ['d']);
    assert.deepEqual([t.totals.sessions, t.totals.prompts, t.totals.failures, t.totals.approvals], [4, 4, 1, 1]);
    assert.equal(t.previous?.day, localDay(at(-3 * 1440)));
    assert.equal(t.previous?.totals.sessions, 1);
    assert.deepEqual(t.reported.map((r) => r.text), ['Planned three tasks.']);
    assert.equal(t.calendar.length, 2);
    assert.equal(t.calendar.at(-1)?.prompts, 4);
  });

  it('is empty, not wrong, without history', async () => {
    const t = today(await openStore(), () => undefined, NOON);
    assert.deepEqual([t.attention, t.recent, t.previous, t.totals.sessions], [[], [], null, 0]);
  });
});

describe('picking a session up again', () => {
  it('gives each agent\'s own command, the stated context, and no command without an ID', async () => {
    const s = await openStore();
    session(s, ref('a'), 'claude-code', { project: 'Shop', branch: 'fix/basket' }, [[-30, 'prompt_submit'], [-1, 'agent_stop']], 'Fix the basket', 'Fixed the basket. The tests fail in one place.');
    session(s, ref('b'), 'codex', {}, [[-20, 'prompt_submit']], 'Write notes');
    session(s, ref('c'), 'antigravity', {}, [[-20, 'prompt_submit']], 'Plan');
    session(s, ref('d'), 'claude-code', {}, [[-20, 'session_start']]);
    const of = (r: string) => {
      const summary = summaryOf(s)(r);
      assert.ok(summary !== undefined);
      return recovery(s, summary, r);
    };
    assert.deepEqual([of(ref('a'))?.command, of(ref('b'))?.command, of(ref('c'))?.command], [`claude --resume ${ID}`, `codex resume ${ID}`, `agy --conversation ${ID}`]);
    assert.deepEqual([of(ref('d'))?.command, of(ref('d'))?.picker], [null, 'claude --resume']);
    assert.match(of(ref('a'))?.context ?? '', /Project: Shop \(branch fix\/basket\)[\s\S]*its own words, not verified/);
  });

  it('keeps the ID encrypted, only in UUID form, and deletes it with the conversation', async () => {
    const s = await openStore('ids.db');
    session(s, ref('a'), 'claude-code', {}, [[-3, 'prompt_submit']], 'One');
    s.addPrompt({ provider: 'codex', sessionRef: ref('b'), sessionId: '1; calc.exe', at: at(-2), text: 'Two', truncated: false });
    assert.deepEqual([s.sessionId(ref('a')), s.sessionId(ref('b'))], [ID, undefined]);
    s.vault.set('x', 'kept secret');
    s.close();
    const raw = readFileSync(join(BASE, 'ids.db')).toString('latin1');
    assert.ok(!raw.includes(ID) && !raw.includes('kept secret'));
    const again = await openStore('ids.db');
    assert.equal(again.vault.get('x'), 'kept secret');
    again.deleteConversation(ref('a'));
    assert.equal(again.sessionId(ref('a')), undefined);
  });
});

describe('projects', () => {
  const edits = (from: number): [number, string, string?][] => [[from, 'prompt_submit'], [from + 1, 'tool_use_start', 'edit'], [from + 2, 'tool_use_end', 'edit'], [from + 3, 'agent_stop']];

  it('puts agents together per project, with branches, and counts sessions without a project apart', async () => {
    const s = await openStore();
    session(s, ref('a'), 'claude-code', { project: 'Shop', branch: 'main' }, edits(-60), 'A');
    session(s, ref('b'), 'codex', { project: 'Shop', branch: 'fix/one' }, edits(-300), 'B');
    session(s, ref('c'), 'claude-code', {}, edits(-60), 'C');
    const all = projects(s, 30, NOON);
    assert.deepEqual(all.projects.map((p) => [p.project, p.sessions, [...p.providers].sort(), p.overlaps]), [['Shop', 2, ['claude-code', 'codex'], 0]]);
    assert.equal(all.unassigned?.sessions, 1);
    const one = project(s, 'Shop', 30, NOON);
    assert.ok(one !== undefined);
    assert.deepEqual(one.branches.map((b) => [b.branch, b.sessions]), [['main', 1], ['fix/one', 1]]);
    assert.equal(one.tokens, null, 'no usage exported is unknown, not zero');
    assert.deepEqual(one.daily.at(-1)?.prompts, { 'claude-code': 1, codex: 1 });
    assert.equal(project(s, 'Nope', 30, NOON), undefined);
  });

  it('calls two sessions a potential overlap only when both edited, near in time, on branches not known to differ', async () => {
    const run = async (a: [number, string, string?][], b: [number, string, string?][], ba?: string, bb?: string, pb = 'Shop') => {
      const s = await openStore();
      session(s, ref('a'), 'claude-code', { project: 'Shop', ...(ba === undefined ? {} : { branch: ba }) }, a, 'A');
      session(s, ref('b'), 'codex', { project: pb, ...(bb === undefined ? {} : { branch: bb }) }, b, 'B');
      const branch = new Map(s.branches([ref('a'), ref('b')]).map((x) => [x.session_ref, x.branch]));
      return overlaps(s.activityInputs(at(-10_000)), branch);
    };
    assert.deepEqual((await run(edits(-60), edits(-50), 'main', 'main')).map((o) => [o.project, o.branch]), [['Shop', 'main']]);
    assert.deepEqual((await run(edits(-60), edits(-50), 'main')).map((o) => o.branch), [null], 'one branch unknown');
    assert.equal((await run(edits(-60), edits(-50), 'main', 'other')).length, 0, 'different branches');
    assert.equal((await run(edits(-600), edits(-50))).length, 0, 'far apart');
    assert.equal((await run(edits(-60), edits(-50), undefined, undefined, 'Blog')).length, 0, 'different projects');
    assert.equal((await run(edits(-60), [[-50, 'prompt_submit'], [-49, 'tool_use_start', 'read']])).length, 0, 'only one edited');
  });
});

describe('reports', () => {
  it('covers exactly the day or the week from Monday, and leaves words out unless asked', async () => {
    const s = await openStore();
    session(s, ref('a'), 'claude-code', { project: 'Shop' }, [[-60, 'prompt_submit'], [-58, 'agent_stop']], 'Fix the secret basket', '# Done\nFixed the basket rounding.');
    session(s, ref('b'), 'codex', { project: 'Shop' }, [[-1440 * 8, 'prompt_submit'], [-1440 * 8 + 1, 'agent_stop']], 'Older');
    const date = localDay(at(0));
    const day = report(s, summaryOf(s), { period: 'day', date, words: false }, NOON);
    assert.deepEqual([day.from, day.to, day.open, day.totals.sessions, day.totals.prompts], [date, date, true, 1, 1]);
    const plain = reportMarkdown(day);
    assert.match(plain, /^# Daily report, /);
    assert.match(plain, /The period is not over yet/);
    for (const word of ['secret', 'rounding', 'Untitled']) assert.ok(!plain.includes(word), word);
    const full = reportMarkdown(report(s, summaryOf(s), { period: 'day', date, words: true }, NOON));
    assert.match(full, /Fix the secret basket \(Claude Code\)[\s\S]*The agent reported: /);
    const week = report(s, summaryOf(s), { period: 'week', date, words: false }, NOON);
    assert.equal(new Date(`${week.from}T00:00:00`).getDay(), 1);
    assert.equal(Math.round((Date.parse(week.to) - Date.parse(week.from)) / 86_400_000), 6);
    assert.equal(report(s, summaryOf(s), { period: 'day', date, project: 'Other', words: false }, NOON).totals.sessions, 0);
  });
});

describe('the library', () => {
  it('saves, finds, bookmarks, exports and imports, and stays when history is deleted', async () => {
    const s = await openStore('lib.db');
    const saved = s.library.save({ kind: 'snippet', title: 'Debounce', body: 'const debounce = 1;\r\nline two', tags: ['TS', 'ts', 'timing'], project: 'Shop', source: { session_ref: ref('a'), seq: 3 } });
    assert.ok(typeof saved !== 'string');
    assert.deepEqual([saved.tags, saved.body.includes('\r'), saved.source?.seq], [['ts', 'timing'], false, 3]);
    assert.equal(typeof s.library.save({ kind: 'poem', title: 'x', body: 'y' }), 'string');
    assert.equal(typeof s.library.save({ kind: 'prompt', title: ' ', body: 'y' }), 'string');
    assert.equal(typeof s.library.save({ kind: 'prompt', title: 'x', body: 'y'.repeat(70_000) }), 'string');
    assert.equal(typeof s.library.save({ kind: 'prompt', title: 'x', body: 'y' }, 'missing'), 'string');
    s.library.save({ kind: 'prompt', title: 'Review prompt', body: 'Review the change for mistakes' });
    const titles = (filter: object) => s.library.list(filter).items.map((i) => i.title);
    assert.deepEqual([titles({ q: 'debou' }), titles({ q: 'mistakes review' }), titles({ kind: 'snippet' }), titles({ tag: 'timing' }), titles({ project: 'Shop' }), titles({ q: 'absent' })], [['Debounce'], ['Review prompt'], ['Debounce'], ['Debounce'], ['Debounce'], []]);
    assert.equal(s.library.bookmark(saved.id, true), true);
    assert.deepEqual(titles({ bookmarked: true }), ['Debounce']);
    const changed = s.library.save({ ...saved, title: 'Debounce a call' }, saved.id);
    assert.ok(typeof changed !== 'string' && changed.id === saved.id && changed.created_at === saved.created_at);

    const exported = JSON.parse(JSON.stringify({ library_version: 1, items: s.library.list({}, true).items })) as { items: unknown[] };
    assert.deepEqual(s.library.import(exported), { added: 0, skipped: 2, invalid: 0 });
    exported.items.push({ kind: 'prompt' }, 7);
    const other = await openStore();
    assert.deepEqual(other.library.import(exported), { added: 2, skipped: 0, invalid: 2 });
    assert.equal(typeof other.library.import({ items: [] }), 'string');

    s.deleteAll();
    assert.equal(s.library.list().total, 2, 'the library is not history');
    s.close();
    const raw = readFileSync(join(BASE, 'lib.db')).toString('latin1');
    for (const word of ['Debounce', 'debounce', 'mistakes', 'timing']) assert.ok(!raw.includes(word), word);
    const db = new DatabaseSync(join(BASE, 'lib.db'), { readOnly: true });
    assert.equal(db.prepare('SELECT count(*) AS n FROM library').get()?.['n'], 2);
    db.close();
  });
});

describe('the tray board', () => {
  it('counts states, forgets ended and long quiet sessions, and names nothing but agent and project', () => {
    let clock = NOON;
    const written: LiveBoard[] = [];
    const live = createLive((b) => written.push(b), () => clock);
    live.event('claude-code', ref('a'), 'prompt_submit', 'Shop');
    live.event('codex', ref('b'), 'permission_request', undefined);
    live.event('antigravity', ref('c'), 'agent_stop', undefined);
    live.event('codex', ref('d'), 'session_start', undefined);
    live.tick();
    assert.deepEqual(written.at(-1)?.counts, { working: 1, needs_approval: 1, your_turn: 1, failed: 0 });
    assert.deepEqual(written.at(-1)?.sessions.map((x) => [x.provider, x.project, x.state]), [['codex', null, 'needs_approval'], ['claude-code', 'Shop', 'working'], ['antigravity', null, 'your_turn']]);
    assert.ok(!JSON.stringify(written).includes(ref('a')));
    live.tick();
    assert.equal(written.length, 1, 'unchanged: nothing is written');
    live.event('codex', ref('b'), 'agent_exit', undefined);
    clock += 31 * 60_000;
    live.tick();
    assert.deepEqual(written.at(-1)?.counts, { working: 0, needs_approval: 0, your_turn: 1, failed: 0 });
    live.stop();
  });
});

describe('workspace routes', () => {
  it('need the token, the right host and origin, and answer only what they should', async () => {
    const s = await openStore();
    session(s, ref('a'), 'claude-code', { project: 'Shop' }, [[-60, 'prompt_submit'], [-58, 'agent_stop']], 'Fix the basket', 'Fixed it.');
    const token = 'e'.repeat(64);
    const history = [{ at: at(-5), kind: 'finished', title: 'x' }];
    const viewer = await startViewer(() => s, token, () => ({}), () => false, 0, { read: () => ({}), save: () => true, history: () => history });
    assert.ok(viewer !== undefined);
    const origin = new URL(viewer.link).origin;
    const call = (path: string, init: RequestInit = {}, auth = true) => fetch(origin + path, { ...init, headers: { ...(auth ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } });
    for (const path of ['/api/today', '/api/projects', '/api/everything?q=x', `/api/recovery/${ref('a')}`, '/api/report?period=day&date=2026-01-01']) assert.equal((await call(path, {}, false)).status, 401, path);
    assert.equal(((await (await call('/api/unread')).json()) as { unread: number }).unread, 1);
    assert.equal((await call('/api/seen', { method: 'POST', body: '{}' })).status, 403, 'another origin');
    assert.equal((await call('/api/seen', { method: 'POST', body: '{}', headers: { Origin: origin } })).status, 200);
    assert.equal(((await (await call('/api/unread')).json()) as { unread: number }).unread, 0);
    const found = (await (await call('/api/everything?q=basket')).json()) as { conversations: { title: string }[]; projects: string[] };
    assert.deepEqual([found.conversations.map((c) => c.title), found.projects], [['Fix the basket'], []]);
    assert.equal((await call('/api/project?name=Nope')).status, 404);
    assert.equal((await call('/api/recovery/zzz')).status, 404);
    assert.equal((await call('/api/report?period=year&date=2026-01-01')).status, 400);
    assert.equal((await call('/api/report?period=day&date=2026-99-99')).status, 400);
    const file = await call(`/api/report?period=day&date=${localDay(at(0))}&format=markdown`);
    assert.match(file.headers.get('content-disposition') ?? '', /filename="a2a-daily-report-\d{4}-\d{2}-\d{2}\.md"/);
    const module = await fetch(`${origin}/viewer/app.js`);
    assert.deepEqual([module.status, module.headers.get('content-type')], [200, 'text/javascript; charset=utf-8']);
    assert.equal((await fetch(`${origin}/viewer/%2e%2e/reporter.js`)).status, 404);
    await viewer.close();
  });
});
