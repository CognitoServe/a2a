/** The daily workspace, projects, reports, the library and the tray's live board (D-075 to D-077). Synthetic data only. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';

import type { Provider } from '../src/event.js';
import { changeLabel, type FolderLabel } from '../src/labels.js';
import { createLive, type LiveBoard } from '../src/live.js';
import { budgetAlerts, budgetStates, compare, compareSessions, failurePatterns, saveBudgets } from '../src/personal-insights.js';
import { openPersonalStore, TIMELINE_CAP, type PersonalStore } from '../src/personal-store.js';
import { dayStart, live, overlaps, project, projects, recovery, report, reportMarkdown, today } from '../src/personal-report.js';
import { summarizeConversation } from '../src/personal-summary.js';
import { startViewer } from '../src/personal-viewer.js';
import { localDay } from '../src/personal-activity.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-workspace-test-'));
const opened: PersonalStore[] = [];
/** Closed at the end even if a test fails; an open one would keep the process running. */
const viewers: { close(): unknown }[] = [];
after(async () => {
  for (const v of viewers) await v.close();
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
/** Yesterday's noon: minutes around it stay in one local day, and are never in the future, which the store refuses. */
const NOON = dayStart(dayStart(Date.now()).getTime() - 12 * 3_600_000).getTime() + 12 * 3_600_000;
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
    assert.deepEqual(t.counts, { needs_approval: 1, failed: 1, quiet: 0, working: 1, your_turn: 1 });
    assert.equal(t.previous?.day, localDay(at(-3 * 1440)));
    assert.equal(t.previous?.totals.sessions, 1);
    assert.deepEqual(t.reported.map((r) => r.text), ['Planned three tasks.']);
    assert.equal(t.calendar.length, 2);
    assert.equal(t.calendar.at(-1)?.prompts, 4);
  });

  it('shows every open agent by what it needs, and what ended in the last day (D-094)', async () => {
    const s = await openStore();
    session(s, ref('a'), 'codex', {}, [[-30, 'prompt_submit'], [-20, 'agent_turn_failure']], 'One');
    session(s, ref('b'), 'claude-code', {}, [[-9, 'prompt_submit'], [-8, 'permission_request']], 'Two');
    session(s, ref('c'), 'claude-code', {}, [[-3, 'prompt_submit'], [-1, 'tool_use_start', 'read']], 'Three');
    session(s, ref('d'), 'antigravity', {}, [[-1500, 'prompt_submit'], [-1490, 'agent_stop']], 'Four');
    session(s, ref('e'), 'claude-code', {}, [[-200, 'prompt_submit'], [-190, 'agent_stop'], [-189, 'session_end']], 'Five');
    session(s, ref('f'), 'claude-code', {}, [[-1700, 'prompt_submit'], [-1690, 'agent_stop'], [-1689, 'session_end']], 'Ended the day before');
    session(s, ref('0'), 'claude-code', {}, [[-3 * 1440, 'prompt_submit'], [-3 * 1440 + 1, 'agent_stop']], 'Three days ago');
    const l = live(s, NOON);
    assert.deepEqual([l.attention, l.working, l.your_turn, l.quiet, l.ended].map((rows) => rows.map((r) => r.session_ref[0]).join('')), ['ba', 'c', 'd', '', 'e']);
    assert.equal(l.working[0]?.first_at, at(-3));
  });

  it('knows the state of a session with more events than are kept, and deletes none of the older ones', async () => {
    const s = await openStore('long.db');
    session(s, ref('a'), 'claude-code', {}, [[-300, 'prompt_submit']], 'A very long session');
    s.close();
    const db = new DatabaseSync(join(BASE, 'long.db'));
    db.exec('BEGIN');
    const add = db.prepare("INSERT INTO timeline (session_ref, at, type, activity) VALUES (?, ?, 'tool_use_end', 'read')");
    for (let i = 1; i < TIMELINE_CAP - 1; i++) add.run(ref('a'), at(-300 + i / 1000));
    db.exec('COMMIT');
    const oldest = db.prepare('SELECT id, at FROM timeline ORDER BY id LIMIT 100').all();
    db.close();
    const again = await openStore('long.db');
    const state = () => live(again, NOON).working.length + live(again, NOON).attention.length * 10;
    assert.equal(state(), 0, 'long quiet');
    session(again, ref('a'), 'claude-code', {}, [[-2, 'tool_use_start', 'edit'], [-1, 'tool_use_end', 'edit']]);
    assert.equal(state(), 1, 'working');
    session(again, ref('a'), 'claude-code', {}, [[-0.5, 'permission_request']]);
    assert.equal(state(), 10, 'needs approval');
    const found = again.conversation(ref('a'));
    assert.deepEqual([found?.timeline.length, found?.timeline_capped], [TIMELINE_CAP + 1, true]);
    assert.deepEqual(found?.timeline.slice(-2).map((e) => e.type), ['not_kept', 'permission_request']);
    assert.equal(localDay(at(-300)), localDay(at(0)));
    const day = await again.timeReport({ from: new Date(dayStart(NOON)).toISOString() });
    assert.ok(day.total.working_ms < 25 * 60_000, 'the five hours without events are not work');
    again.close();
    const after = new DatabaseSync(join(BASE, 'long.db'), { readOnly: true });
    assert.deepEqual(after.prepare('SELECT id, at FROM timeline ORDER BY id LIMIT 100').all(), oldest);
    after.close();
  });

  it('marks the hole that the earlier limit of 5,000 events left in a session, once', async () => {
    const s = await openStore('hole.db');
    session(s, ref('a'), 'claude-code', {}, [[-300, 'prompt_submit']], 'A long session');
    s.close();
    const db = new DatabaseSync(join(BASE, 'hole.db'));
    db.exec('BEGIN');
    const add = db.prepare("INSERT INTO timeline (session_ref, at, type, activity) VALUES (?, ?, 'tool_use_end', 'read')");
    for (let i = 1; i < 5000; i++) add.run(ref('a'), at(-300 + i / 1000));
    db.exec('COMMIT');
    db.prepare('UPDATE conversations SET last_at = ?').run(at(-10)); // heard until then, but the events were dropped
    db.close();
    const again = await openStore('hole.db');
    session(again, ref('a'), 'claude-code', {}, [[-2, 'tool_use_start', 'edit'], [-1, 'tool_use_end', 'edit']]);
    assert.equal(live(again, NOON).working.length, 1);
    assert.deepEqual(again.conversation(ref('a'))?.timeline.slice(-4).map((e) => e.type), ['tool_use_end', 'not_kept', 'tool_use_start', 'tool_use_end']);
    const day = await again.timeReport({ from: new Date(dayStart(NOON)).toISOString() });
    assert.ok(day.total.working_ms > 5 * 60_000 && day.total.working_ms < 12 * 60_000, String(day.total.working_ms));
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
    for (const word of ['Debounce', 'debounce', 'mistakes', 'timing', 'Shop']) assert.ok(!raw.includes(word), word);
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
  it('give each day of the calendar its agents and tokens; what nobody reported stays unknown', async () => {
    const s = await openStore();
    session(s, ref('a'), 'claude-code', {}, [[-60, 'prompt_submit'], [-58, 'agent_stop']], 'One');
    session(s, ref('b'), 'codex', {}, [[-50, 'prompt_submit'], [-48, 'agent_stop']], 'Two');
    session(s, ref('c'), 'codex', {}, [[-1440, 'prompt_submit'], [-1439, 'prompt_submit']], 'Three');
    const use = (requestKey: string, sessionRef: string, provider: Provider, input: number | null) =>
      s.addUsage({ provider, sessionRef, at: at(-40), requestKey, model: 'm', promptId: null, input, inputCalculated: false, cacheRead: input, cacheWrite: input, output: input, reasoning: null, costUsd: null });
    use('1', ref('a'), 'claude-code', 100);
    const token = 'd'.repeat(64);
    const viewer = await startViewer(() => s, token, () => ({}), () => false, 0);
    assert.ok(viewer !== undefined);
    viewers.push(viewer);
    type Day = { day: string; sessions: number; prompts: number; agents: string[]; usage: { total: number } | null; without_usage: string[] };
    const days = async () => ((await (await fetch(new URL(viewer.link).origin + '/api/today', { headers: { Authorization: `Bearer ${token}` } })).json()) as { calendar: Day[] }).calendar;
    const [early, late] = (await days()) as [Day, Day];
    assert.deepEqual([early.day, early.sessions, early.prompts, early.agents, early.usage, early.without_usage], [localDay(at(-1440)), 1, 2, ['codex'], null, ['codex']]);
    assert.deepEqual([late.day, late.sessions, late.prompts, late.agents, late.usage?.total, late.without_usage], [localDay(at(0)), 2, 2, ['claude-code', 'codex'], 400, ['codex']]);

    // The tooltip's words. The page's modules look up elements when they load; here they find stand-ins.
    const stand: unknown = new Proxy(() => {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : stand), set: () => true, apply: () => stand });
    const names = ['document', 'window', 'localStorage', 'sessionStorage'] as const;
    const real = names.map((n) => Object.getOwnPropertyDescriptor(globalThis, n));
    for (const n of names) Object.defineProperty(globalThis, n, { value: n === 'window' ? {} : stand, configurable: true });
    try {
      const page = '../src/viewer/overview.js';
      const { dayFacts } = (await import(page)) as { dayFacts: (d: Day) => [string, string][] };
      assert.deepEqual(dayFacts(early), [['Prompts', '2'], ['Sessions', '1'], ['Tokens', 'Unknown'], ['Active agents', 'Codex']]);
      assert.equal(dayFacts(late)[2]?.[1], '400+', 'Codex reported none');
      use('2', ref('b'), 'codex', 50);
      assert.equal(dayFacts((await days())[1] as Day)[2]?.[1], '600', 'asked again after more usage arrived');
      s.deleteConversation(ref('a'));
      use('3', ref('b'), 'codex', null);
      assert.equal(dayFacts((await days())[1] as Day)[2]?.[1], '200+', 'a request without numbers');
    } finally {
      names.forEach((n, i) => { const d = real[i]; if (d) Object.defineProperty(globalThis, n, d); else Reflect.deleteProperty(globalThis, n); });
    }
  });

  it('need the token, the right host and origin, and answer only what they should', async () => {
    const s = await openStore();
    session(s, ref('a'), 'claude-code', { project: 'Shop' }, [[-60, 'prompt_submit'], [-58, 'agent_stop']], 'Fix the basket', 'Fixed it.');
    const token = 'e'.repeat(64);
    const history = [{ at: at(-5), kind: 'finished', title: 'x' }];
    const viewer = await startViewer(() => s, token, () => ({}), () => false, 0, { read: () => ({}), save: () => true, history: () => history });
    assert.ok(viewer !== undefined);
    viewers.push(viewer);
    const origin = new URL(viewer.link).origin;
    const call = (path: string, init: RequestInit = {}, auth = true) => fetch(origin + path, { ...init, headers: { ...(auth ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } });
    for (const path of ['/api/today', '/api/live', '/api/projects', '/api/everything?q=x', `/api/recovery/${ref('a')}`, '/api/report?period=day&date=2026-01-01']) assert.equal((await call(path, {}, false)).status, 401, path);
    assert.equal(((await (await call('/api/unread')).json()) as { unread: number }).unread, 1);
    assert.equal((await call('/api/seen', { method: 'POST', body: '{}' })).status, 403, 'another origin');
    assert.equal((await call('/api/seen', { method: 'POST', body: '{}', headers: { Origin: origin } })).status, 200);
    assert.equal(((await (await call('/api/unread')).json()) as { unread: number }).unread, 0);
    const found = (await (await call('/api/everything?q=basket')).json()) as { conversations: { title: string }[]; projects: string[] };
    assert.deepEqual([found.conversations.map((c) => c.title), found.projects], [['Fix the basket'], []]);
    // What an open page asks first, so that nothing is worked out again while nothing happens (D-094).
    const changes = async () => ((await (await call('/api/status')).json()) as { changes: number }).changes;
    const before = await changes();
    assert.equal(await changes(), before);
    s.addEvent({ provider: 'claude-code', sessionRef: ref('a'), at: at(-1), type: 'tool_use_start', activity: 'read' });
    const after = await changes();
    assert.ok(after > before, 'an event');
    s.rename(ref('a'), 'A new name');
    assert.ok((await changes()) > after, 'a name');
    assert.equal((await call('/api/project?name=Nope')).status, 404);
    assert.equal((await call('/api/recovery/zzz')).status, 404);
    assert.equal((await call('/api/report?period=year&date=2026-01-01')).status, 400);
    assert.equal((await call('/api/report?period=day&date=2026-99-99')).status, 400);
    const file = await call(`/api/report?period=day&date=${localDay(at(0))}&format=markdown`);
    assert.match(file.headers.get('content-disposition') ?? '', /filename="a2a-daily-report-\d{4}-\d{2}-\d{2}\.md"/);
    const module = await fetch(`${origin}/viewer/app.js`);
    assert.deepEqual([module.status, module.headers.get('content-type')], [200, 'text/javascript; charset=utf-8']);
    assert.equal((await fetch(`${origin}/viewer/%2e%2e/reporter.js`)).status, 404);
  });
});

describe('comparisons, failures and budgets', () => {
  const use = (s: PersonalStore, r: string, provider: Provider, minute: number, input: number, output: number, cost: number | null, cacheRead = 0) =>
    s.addUsage({ provider, sessionRef: r, at: at(minute), requestKey: randomBytes(8).toString('hex'), model: provider === 'codex' ? 'gpt-x' : 'claude-x', promptId: null, input, inputCalculated: false, cacheRead, cacheWrite: 0, output, reasoning: null, costUsd: cost });
  const filled = async () => {
    const s = await openStore();
    session(s, ref('a'), 'claude-code', { project: 'Shop' }, [[-60, 'prompt_submit'], [-59, 'tool_use_start', 'test'], [-58, 'tool_use_failure', 'test'], [-57, 'tool_use_start', 'test'], [-56, 'tool_use_failure', 'test'], [-55, 'agent_stop'], [-50, 'prompt_submit'], [-49, 'agent_stop']], 'One');
    session(s, ref('b'), 'claude-code', { project: 'Shop' }, [[-40, 'prompt_submit'], [-39, 'tool_use_start', 'test'], [-38, 'tool_use_failure', 'test'], [-37, 'agent_stop']], 'Two');
    session(s, ref('c'), 'antigravity', {}, [[-30, 'prompt_submit'], [-29, 'tool_use_failure', 'edit']], 'Three');
    s.addEvent({ provider: 'antigravity', sessionRef: ref('c'), at: at(-28), type: 'agent_stop', model: 'gemini-x' });
    use(s, ref('a'), 'claude-code', -58, 100, 50, 0.5, 850);
    use(s, ref('a'), 'claude-code', -49, 500, 500, 0.5);
    return s;
  };

  it('keeps what an agent does not report as unknown, and averages only measured sessions', async () => {
    const c = compare(await filled(), 7, NOON);
    assert.deepEqual(c.providers.map((p) => p.provider), ['claude-code', 'antigravity']);
    const [claude, anti] = c.providers;
    assert.deepEqual([claude?.sessions, claude?.tool_failure_rate, claude?.tokens?.total, claude?.tokens_per_prompt, claude?.tokens?.cost_usd], [2, 1, 2000, 1000, 1]);
    assert.equal(claude?.output_share, 0.275);
    assert.deepEqual([anti?.tokens, anti?.tokens_per_prompt, anti?.cache_share], [null, null, null]);
    assert.deepEqual(c.models.map((m) => [m.model, m.sessions, m.tokens?.total ?? null]), [['claude-x', 1, 2000], ['gemini-x', 1, null]]);
    assert.equal(c.weeks.length, 12);
    assert.deepEqual([c.weeks.at(-1)?.providers['claude-code']?.tokens_per_prompt, c.weeks[0]?.providers], [1000, {}]);
  });

  it('puts two to four known sessions side by side', async () => {
    const s = await filled();
    const both = compareSessions(s, [ref('a'), ref('c'), ref('9')], NOON);
    assert.deepEqual(both?.map((x) => [x.models, x.activity?.prompts, x.tokens?.total ?? null]), [[['claude-x'], 2, 2000], [['gemini-x'], 1, null]]);
    assert.equal(compareSessions(s, [ref('a')], NOON), undefined);
  });

  it('calls a failure recurring only from three times in two sessions', async () => {
    const f = failurePatterns(await filled(), 7, NOON);
    assert.deepEqual(f.patterns.map((p) => [p.activity, p.project, p.failures, p.runs, p.session_count]), [['test', 'Shop', 3, 3, 2]]);
  });

  it('budgets: near, reached and unknown; one alert per level and period; never a budget nobody can measure', async () => {
    const s = await filled();
    assert.equal(budgetAlerts(s, NOON).length, 0);
    for (const wrong of [{ measure: 'tokens', period: 'day', limit: 0 }, { measure: 'score', period: 'day', limit: 5 }, { measure: 'cost', period: 'day', limit: 5, provider: 'antigravity' }, { measure: 'cost', period: 'day', limit: 5, provider: 'codex' }]) assert.equal(typeof saveBudgets(s, [wrong]), 'string');
    assert.equal(saveBudgets(s, [{ measure: 'tokens', period: 'day', limit: 2400 }, { measure: 'prompts', period: 'week', limit: 4 }, { measure: 'cost', period: 'month', limit: 10 }]), undefined);
    const states = budgetStates(s, NOON);
    assert.deepEqual(states.map((b) => [b.used, b.state, b.not_counted]), [[2000, 'near', ['antigravity']], [4, 'over', []], [1, 'ok', ['antigravity']]]);
    const alerts = budgetAlerts(s, NOON);
    assert.deepEqual(alerts.map((a) => a.title), ['Budget 83% used: All agents: tokens today', 'Budget reached: All agents: prompts this week']);
    assert.equal(budgetAlerts(s, NOON).length, 0, 'once');
    use(s, ref('b'), 'claude-code', -10, 500, 0, 0);
    assert.deepEqual(budgetAlerts(s, NOON).map((a) => a.title), ['Budget reached: All agents: tokens today']);

    const none = await openStore();
    session(none, ref('c'), 'codex', {}, [[-30, 'prompt_submit']], 'x');
    saveBudgets(none, [{ measure: 'tokens', period: 'day', limit: 10 }]);
    assert.deepEqual(budgetStates(none, NOON).map((b) => [b.used, b.state]), [[null, 'unknown']], 'not reported is not zero');
  });

  it('a report compares with the period before and names models', async () => {
    const s = await filled();
    session(s, ref('d'), 'codex', {}, [[-7 * 1440, 'prompt_submit'], [-7 * 1440 + 1, 'agent_stop']], 'Last week');
    const text = reportMarkdown(report(s, summaryOf(s), { period: 'week', date: localDay(at(0)), words: false }, NOON));
    assert.match(text, /The week before: 1 session, 1 prompt/);
    assert.match(text, /claude-x \(Claude Code\): 2,000 tokens reported by the agents, \$1\.00 API-equivalent estimate/);
  });
});

describe('library routes', () => {
  it('save, change, bookmark, export, import and delete, and say what is wrong', async () => {
    const s = await openStore();
    const token = 'c'.repeat(64);
    const viewer = await startViewer(() => s, token, () => ({}), () => false, 0);
    assert.ok(viewer !== undefined);
    viewers.push(viewer);
    const origin = new URL(viewer.link).origin;
    const call = async (method: string, path: string, body?: unknown, from = origin) => {
      const r = await fetch(origin + path, { method, headers: { Authorization: `Bearer ${token}`, Origin: from }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, body: (await r.json()) as { id: string; message?: string; items: { title: string }[]; added?: number; library?: { title: string }[] } };
    };
    const made = await call('POST', '/api/library', { kind: 'prompt', title: 'Review', body: 'Look for mistakes', tags: ['work'] });
    assert.equal(made.status, 200);
    assert.match((await call('POST', '/api/library', { kind: 'prompt', title: 'x', body: '' })).body.message ?? '', /empty/);
    assert.equal((await call('PATCH', `/api/library/${made.body.id}`, { bookmarked: true })).status, 200);
    assert.equal((await call('PATCH', '/api/library/none', { bookmarked: true })).status, 404);
    assert.equal((await call('PATCH', `/api/library/${made.body.id}`, { bookmarked: true }, 'https://evil.example')).status, 403);
    assert.equal((await call('PUT', `/api/library/${made.body.id}`, { kind: 'prompt', title: 'Review a change', body: 'Look for mistakes', tags: ['work'], bookmarked: true })).status, 200);
    assert.deepEqual((await call('GET', '/api/library?q=mist&kind=prompt&tag=work&bookmarked=1')).body.items.map((i) => i.title), ['Review a change']);
    assert.deepEqual((await call('GET', '/api/everything?q=mistakes')).body.library?.map((i) => i.title), ['Review a change']);
    const file = (await call('GET', '/api/library/export')).body;
    assert.equal((await call('DELETE', `/api/library/${made.body.id}`)).status, 200);
    assert.equal((await call('GET', `/api/library/${made.body.id}`)).status, 404);
    assert.equal((await call('POST', '/api/library/import', file)).body.added, 1);
    assert.equal((await call('POST', '/api/library/import', { hello: 1 })).status, 400);
  });
});

describe('folder names', () => {
  it('are saved only after an explicit yes, and say what is wrong', async () => {
    const s = await openStore();
    const dir = mkdtempSync(join(BASE, 'folder-'));
    let labels: readonly FolderLabel[] = [];
    const access = { labels: { list: () => labels, change: (folder: string, to: { repository: string; branch: boolean } | null) => void (labels = changeLabel(labels, folder, to)), shared: () => true } };
    const saved = () => labels.map((l) => [l.repository, l.branch]);
    const token = 'c'.repeat(64);
    const viewer = await startViewer(() => s, token, () => ({}), () => false, 0, undefined, access);
    assert.ok(viewer !== undefined);
    viewers.push(viewer);
    const origin = new URL(viewer.link).origin;
    const put = async (body: object) => {
      const r = await fetch(`${origin}/api/folders`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, Origin: origin }, body: JSON.stringify(body) });
      return { status: r.status, ...((await r.json()) as { message?: string; shared?: boolean }) };
    };
    assert.equal((await put({ folder: dir, project: 'Shop', branch: true })).status, 400);
    assert.deepEqual(saved(), [], 'not without consent');
    assert.match((await put({ folder: 'relative', project: 'Shop', agreed: true })).message ?? '', /on this computer/);
    assert.match((await put({ folder: '\\\\server\\share', project: 'Shop', agreed: true })).message ?? '', /on this computer/);
    assert.match((await put({ folder: join(dir, 'missing'), project: 'Shop', agreed: true })).message ?? '', /does not exist/);
    assert.match((await put({ folder: dir, project: 'a/b', agreed: true })).message ?? '', /no slashes/);
    assert.deepEqual([(await put({ folder: dir, project: 'Shop', branch: true, agreed: true })).shared, saved()], [true, [['Shop', true]]]);
    assert.equal((await put({ folder: dir, project: null })).status, 200, 'taking a name away needs no agreement');
    assert.deepEqual(saved(), []);
  });
});
