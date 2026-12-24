/** Deterministic task and turn summaries (Level 2 Block 2, D-059): words come only from the conversation, nothing is invented. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { openPersonalStore, type ConversationPage, type PersonalStore, type TimelineEvent, type Turn } from '../src/personal-store.js';
import { deriveStatus, plainText, summarizeConversation, QUIET_MS } from '../src/personal-summary.js';
import { startViewer } from '../src/personal-viewer.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-summary-test-'));
const open: PersonalStore[] = [];
after(() => {
  for (const s of open) s.close();
  rmSync(BASE, { recursive: true, force: true, maxRetries: 5 });
});

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const turn = (seq: number, prompt: string | null, response: string | null, status: Turn['response_status'], p: number, r: number | null): Turn => ({
  seq,
  turn_key: null,
  prompt_at: prompt === null ? null : at(p),
  prompt,
  prompt_truncated: false,
  response_at: r === null ? null : at(r),
  response,
  response_truncated: false,
  response_status: status,
  activity: {},
  model: null,
});
const ev = (s: number, type: string, activity: string | null = null): TimelineEvent => ({ at: at(s), type, activity });
const page = (turns: Turn[], timeline: TimelineEvent[], ended = false): ConversationPage => ({
  conversation: { session_ref: 'a'.repeat(64), provider: 'claude-code', first_at: at(0), last_at: timeline.at(-1)?.at ?? at(0), title: null, auto_title: null, custom_title: null, project_source: null, bookmarked: false, turns: turns.length, project: null, last_turn_status: null, last_event: null, ended },
  turns,
  timeline,
  has_earlier: false,
  ended,
  timeline_capped: false,
  usage: [],
});

describe('turn and session summaries', () => {
  it('takes the request from the person and the claims from the agent, labels test claims, and keeps observed activity separate', () => {
    const s = summarizeConversation(
      page(
        [
          turn(1, '<system-reminder>\ninjected\n</system-reminder>\nFix the **login** page. Also keep the old route.', 'Fixed the login page. All 12 tests passed.\n\n```ts\ncode\n```', 'final', 1, 30),
          turn(2, 'Now add a logout button.', 'I could not find the header component, so nothing changed. There were no errors otherwise.', 'final', 40, 60),
        ],
        [ev(0, 'session_start'), ev(2, 'tool_use_start', 'edit'), ev(3, 'tool_use_failure', 'command'), ev(41, 'tool_use_start', 'search'), ev(60, 'agent_stop')],
      ),
      T0 + 61_000,
    );
    assert.equal(s.objective, 'Fix the login page. Also keep the old route.');
    assert.equal(s.latest_instruction, 'Now add a logout button.');
    assert.equal(s.instruction_changed, true);
    assert.deepEqual(s.turns.map((t) => [t.outcome, t.claims_tests_passed]), [['completed', true], ['completed', false]]);
    assert.deepEqual(s.turns[0]?.observed, { tools: { edit: 1 }, tool_failures: 1, permissions: 0, events: 3 });
    assert.deepEqual(s.problems, ['I could not find the header component, so nothing changed.'], 'the "no errors" sentence is not a problem');
    assert.equal(s.attention, 'The agent mentions a problem');
    assert.equal(s.state, 'your_turn');
    assert.deepEqual(s.reported.map((r) => r.seq), [1, 2]);
  });

  it('is honest about missing prompts, missing messages, interruptions, failures and quiet sessions', () => {
    const s = summarizeConversation(page([turn(1, null, 'Background task done.', 'final', 0, 5), turn(2, 'Run it again', null, 'missing', 10, null), turn(3, 'Try once more', null, 'failed', 20, 25)], [ev(25, 'agent_turn_failure')]), T0 + 30_000);
    assert.deepEqual(s.turns.map((t) => [t.asked, t.outcome]), [[null, 'completed'], ['Run it again', 'interrupted'], ['Try once more', 'failed']]);
    assert.equal(s.objective, 'Run it again', 'no objective is invented from a turn without a prompt');
    assert.deepEqual([s.state, s.attention], ['failed', 'Last turn failed']);
    const empty = summarizeConversation(page([], []), T0);
    assert.deepEqual([empty.state, empty.objective, empty.last_activity], ['empty', null, null]);
  });

  it('does not list a resolved problem, and counts activity kept on older turns (evaluation of Block 3)', () => {
    const t1 = { ...turn(1, 'Where is it failing?', 'The clock is fixed. The random 401 errors should now stop. The tests still fail on login. It is not fixed yet.', 'final', 0, 5), activity: { command: 1 } };
    const s = summarizeConversation(page([t1], []), T0 + 10_000);
    assert.deepEqual(s.problems, ['The tests still fail on login.', 'It is not fixed yet.'], 'a negated fix is still a problem');
    assert.deepEqual(s.turns[0]?.observed.tools, { command: 1 });
    assert.deepEqual(s.observed.tools, { command: 1 });
    const fromTimeline = summarizeConversation(page([{ ...t1, activity: { command: 9 } }], [ev(2, 'tool_use_start', 'read')]), T0 + 10_000);
    assert.deepEqual(fromTimeline.observed.tools, { read: 1 }, 'the timeline wins when it has tool starts');
  });

  it('derives the state from evidence only', () => {
    const base = { lastAt: at(0), ended: false, now: T0 + 60_000 };
    assert.equal(deriveStatus({ ...base, lastTurnStatus: 'missing', lastEvent: { type: 'permission_request', at: at(30) } }).state, 'needs_approval');
    assert.equal(deriveStatus({ ...base, lastTurnStatus: 'missing', lastEvent: { type: 'tool_use_start', at: at(30) } }).state, 'working');
    assert.equal(deriveStatus({ ...base, now: T0 + QUIET_MS + 31_000, lastTurnStatus: 'missing', lastEvent: { type: 'tool_use_start', at: at(30) } }).state, 'quiet');
    assert.equal(deriveStatus({ ...base, ended: true, lastTurnStatus: 'missing', lastEvent: null }).state, 'ended');
  });

  it('stays fast and inert on long or hostile text', () => {
    const hostile = `<script>alert(1)</script> ${'\n<li>x'.repeat(40_000)} ${'a.'.repeat(60_000)} ${'*'.repeat(50_000)}`;
    const started = Date.now();
    const s = summarizeConversation(page([turn(1, hostile, hostile, 'final', 0, 1)], []), T0);
    assert.ok(Date.now() - started < 300, `took ${Date.now() - started} ms`);
    assert.ok((s.turns[0]?.asked ?? '').length <= 181);
    assert.ok(plainText('a\u0000<img src=x onerror=1>').includes('<img'), 'returned as text; the page shows it with textContent');
  });

  it('the viewer serves summaries with the token only, and they disappear with the conversation', async () => {
    const store = await openPersonalStore(join(BASE, 'h.db'), randomBytes(32), { retentionDays: 30, maxBytes: 50 * 1024 * 1024 });
    assert.ok(store !== undefined);
    open.push(store);
    const ref = 'c'.repeat(64);
    store.addPrompt({ provider: 'codex', sessionRef: ref, at: new Date().toISOString(), text: 'Summarize me', truncated: false });
    const token = 'e'.repeat(64);
    const viewer = await startViewer(() => store, token, () => ({}), () => false, 0);
    assert.ok(viewer !== undefined);
    const url = new URL(viewer.link);
    const call = (path: string, method = 'GET', auth = true) =>
      new Promise<{ status: number; body: string }>((resolve) => {
        const r = request({ host: '127.0.0.1', port: url.port, path, method, headers: { ...(auth ? { Authorization: `Bearer ${token}` } : {}), Origin: url.origin } }, (res) => {
          let body = '';
          res.on('data', (d: Buffer) => (body += d.toString()));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        });
        r.end();
      });
    assert.equal((await call(`/api/conversations/${ref}/summary`, 'GET', false)).status, 401);
    const summary = await call(`/api/conversations/${ref}/summary`);
    assert.equal(JSON.parse(summary.body).latest_instruction, 'Summarize me');
    const list = JSON.parse((await call('/api/conversations')).body) as { conversations: { state: { state: string } }[] };
    assert.equal(list.conversations[0]?.state.state, 'working');
    assert.equal((await call(`/api/conversations/${ref}/summary/extra`)).status, 404);
    assert.equal((await call(`/api/conversations/${ref}`, 'DELETE')).status, 200);
    assert.equal((await call(`/api/conversations/${ref}/summary`)).status, 404);
    await viewer.close();
  });
});

describe('a2a command line', () => {
  it('exits cleanly when its reader stops early (`a2a status | head -1`)', async () => {
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, [join(import.meta.dirname, '..', 'src', 'a2a.js'), 'help'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, A2A_ROOT: BASE } });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.stdout.destroy();
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    assert.equal(code, 2, 'the usage exit code of `a2a help`, not a crash (1)');
    assert.doesNotMatch(stderr, /EPIPE|Unhandled/);
  });
});

describe('viewer page script', () => {
  it('parses (an escape lost inside the template literal once broke the whole page)', async () => {
    const { VIEWER_ASSETS } = await import('../src/personal-viewer-assets.js');
    const { Script } = await import('node:vm');
    const body = VIEWER_ASSETS['/app.js']?.body;
    assert.ok(body !== undefined);
    assert.doesNotThrow(() => new Script(body.toString()));
  });
});
