/** Activity analytics (D-064): every measure checked against hand-computed values on a synthetic timeline. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { activityReport, analyzeSession } from '../src/personal-activity.js';
import type { TimelineEvent } from '../src/personal-store.js';

const T0 = Date.parse('2026-12-20T10:00:00.000Z');
const e = (min: number, type: string, activity: string | null = null): TimelineEvent => ({ at: new Date(T0 + min * 60_000).toISOString(), type, activity });
const MIN = 60_000;

describe('activity analytics', () => {
  const events = [
    e(0, 'session_start'),
    e(1, 'prompt_submit'),
    e(2, 'tool_use_start', 'read'),
    e(3, 'tool_use_end', 'read'),
    e(4, 'permission_request', 'command'),
    e(10, 'tool_use_start', 'command'),
    e(11, 'tool_use_failure', 'command'),
    e(11.5, 'tool_use_failure', 'command'),
    e(12, 'tool_use_failure', 'command'),
    e(13, 'agent_stop'),
    // 30 minutes waiting for you
    e(43, 'prompt_submit'),
    e(44, 'prompt_submit'), // the previous prompt had no turn end
    e(45, 'tool_use_start', 'edit'),
    e(46, 'agent_turn_failure'),
    e(50, 'session_end'),
  ];
  const input = { session_ref: 'a'.repeat(64), provider: 'claude-code' as const, title: 'T', project: 'P', events };

  it('measures durations, waits, active spans, failures and unfinished turns', () => {
    const s = analyzeSession(input, 5 * MIN, T0 + 60 * MIN, 15 * MIN);
    assert.ok(s !== undefined);
    assert.equal(s.duration_ms, 50 * MIN);
    // Gaps ≤ 5 min: 1+1+1+1 (0→4) , 6 (4→10) excluded, 1+0.5+0.5+1 (10→13), 30 excluded, 1+1+1 (43→46), 4 (46→50) → total
    assert.equal(s.active_ms, (4 + 3 + 3 + 4) * MIN);
    assert.equal(s.active_periods, 3);
    assert.equal(s.waiting_for_approval_ms, 6 * MIN);
    // agent_stop at 13 → prompt at 43 (30); turn failure at 46 → session_end at 50 (4)
    assert.equal(s.waiting_for_you_ms, 34 * MIN);
    assert.deepEqual(s.tools, { read: 1, command: 1, edit: 1 });
    assert.deepEqual([s.tool_failures, s.turn_failures, s.repeated_failure_runs, s.permission_requests], [3, 1, 1, 1]);
    assert.deepEqual([s.turns, s.unfinished_turns], [3, 1]);
    assert.equal(s.no_activity_for_ms, null, 'ended sessions are never "quiet"');
  });

  it('counts a run of 3 failures with a tool start before each, as real hooks send them (BUG-05)', () => {
    const real = { ...input, events: [e(0, 'prompt_submit'), e(1, 'tool_use_start', 'command'), e(2, 'tool_use_failure', 'command'), e(3, 'tool_use_start', 'command'), e(4, 'permission_request', 'command'), e(5, 'tool_use_failure', 'command'), e(6, 'tool_use_start', 'command'), e(7, 'tool_use_failure', 'command'), e(8, 'agent_stop')] };
    assert.equal(analyzeSession(real, 5 * MIN, T0 + 60 * MIN, 15 * MIN)?.repeated_failure_runs, 1);
    const broken = { ...input, events: [e(0, 'tool_use_start'), e(1, 'tool_use_failure'), e(2, 'tool_use_start'), e(3, 'tool_use_end'), e(4, 'tool_use_start'), e(5, 'tool_use_failure'), e(6, 'tool_use_start'), e(7, 'tool_use_failure')] };
    assert.equal(analyzeSession(broken, 5 * MIN, T0 + 60 * MIN, 15 * MIN)?.repeated_failure_runs, 0, 'a success in between ends the run');
  });

  it('flags "no event" only after a start, permission request or prompt older than the threshold', () => {
    const running = { ...input, events: [e(0, 'prompt_submit'), e(1, 'tool_use_start', 'command')] };
    assert.equal(analyzeSession(running, 5 * MIN, T0 + 10 * MIN, 15 * MIN)?.no_activity_for_ms, null);
    assert.equal(analyzeSession(running, 5 * MIN, T0 + 31 * MIN, 15 * MIN)?.no_activity_for_ms, 30 * MIN);
    const finished = { ...input, events: [e(0, 'prompt_submit'), e(1, 'agent_stop')] };
    assert.equal(analyzeSession(finished, 5 * MIN, T0 + 600 * MIN, 15 * MIN)?.no_activity_for_ms, null);
    assert.equal(analyzeSession({ ...input, events: [] }, 5 * MIN, T0, 15 * MIN), undefined);
  });

  it('totals, days and projects add up', () => {
    const other = { session_ref: 'b'.repeat(64), provider: 'codex' as const, title: null, project: null, events: [e(1440, 'prompt_submit'), e(1441, 'tool_use_start', 'read'), e(1442, 'agent_stop')] };
    const r = activityReport([input, other], { days: 7, idleMinutes: 5, quietMinutes: 15, now: T0 + 2000 * MIN });
    assert.equal(r.totals.sessions, 2);
    assert.equal(r.totals.turns, 4);
    assert.equal(r.totals.active_ms, 14 * MIN + 2 * MIN);
    assert.deepEqual(r.totals.tools, { read: 2, command: 1, edit: 1 });
    assert.equal(r.daily.reduce((a, d) => a + d.events, 0), events.length + 3);
    assert.equal(r.daily.reduce((a, d) => a + d.active_ms, 0), r.totals.active_ms);
    // BUG-06: all 7 days are there, quiet ones as zero, in date order, so the chart's spacing is time.
    assert.equal(r.daily.length, 7);
    assert.ok(r.daily.some((d) => d.events === 0));
    assert.deepEqual(r.daily.map((d) => d.day), [...r.daily.map((d) => d.day)].sort());
    assert.deepEqual(r.projects.map((p) => [p.project, p.sessions]), [['P', 1], [null, 1]]);
    assert.equal(r.sessions[0]?.session_ref, 'b'.repeat(64), 'newest first');
  });
});
