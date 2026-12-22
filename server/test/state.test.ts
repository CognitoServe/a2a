/**
 * State engine tests (Stage 3.1): status per approved state, the full transition table, duplicates, delayed,
 * missing and out-of-order events, concurrent sessions, and recovery from the persisted history in a real,
 * isolated PostgreSQL database.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';

import { buildApp, type IngestionResponse } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import type { NormalizedEvent } from '../src/schema.js';
import { compareEvents, deriveSessionStates, loadSessionStates, next, sessionTimeline, SESSION_STATUSES, STATUS_LABELS, type SessionState, type SessionStatus } from '../src/state.js';
import { LOCAL_TEAM_ID } from '../src/scope.js';
import { newToken, post } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';

type Type = NormalizedEvent['event_type'];
const TYPES: readonly Type[] = ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'agent_stop', 'session_end', 'tool_use_failure', 'permission_request', 'agent_turn_failure', 'agent_exit'];
const BASE = Date.UTC(2026, 11, 20, 9, 0, 0);

/** Builds a session's events, one per second unless `offsets` (ms) are given. */
function session(types: readonly Type[], ref = randomBytes(32).toString('hex'), offsets?: readonly number[]): NormalizedEvent[] {
  return types.map((event_type, i) => ({
    schema_version: 1,
    event_id: randomUUID(),
    provider: 'claude-code',
    session_ref: ref,
    event_type,
    observed_at: new Date(BASE + (offsets?.[i] ?? i * 1000)).toISOString(),
  }));
}

function only(events: readonly NormalizedEvent[]): SessionState {
  const states = deriveSessionStates(events);
  assert.equal(states.length, 1);
  return states[0] as SessionState;
}

const status = (types: readonly Type[]) => only(session(types)).status;

function shuffle<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
  }
  return copy;
}

describe('approved statuses', () => {
  it('has exactly the seven approved statuses with their names (Idle: Level 1, D-046)', () => {
    assert.deepEqual(SESSION_STATUSES, ['idle', 'working', 'needs_approval', 'your_turn', 'failed', 'lost_contact', 'ended']);
    assert.deepEqual(Object.values(STATUS_LABELS), ['Idle', 'Working', 'Needs approval', 'Your turn', 'Failed', 'Lost contact', 'Ended']);
  });

  const cases: [SessionStatus, Type[]][] = [
    ['idle', ['session_start']],
    ['working', ['session_start', 'prompt_submit']],
    ['working', ['session_start', 'prompt_submit', 'tool_use_start']],
    ['needs_approval', ['session_start', 'prompt_submit', 'tool_use_start', 'permission_request']],
    ['working', ['session_start', 'prompt_submit', 'tool_use_start', 'permission_request', 'tool_use_end']],
    ['your_turn', ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'agent_stop']],
    ['failed', ['session_start', 'prompt_submit', 'agent_turn_failure']],
    ['working', ['session_start', 'prompt_submit', 'agent_turn_failure', 'prompt_submit']],
    ['ended', ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'agent_stop', 'session_end']],
  ];
  for (const [expected, types] of cases) {
    it(`${STATUS_LABELS[expected]} after ${types.join(' → ')}`, () => {
      assert.equal(status(types), expected);
    });
  }

  it('Stop means "Your turn", never success: there is no completed status', () => {
    const state = only(session(['session_start', 'prompt_submit', 'agent_stop']));
    assert.equal(state.status, 'your_turn');
    assert.ok(!(SESSION_STATUSES as readonly string[]).some((s) => /complete|success|done/.test(s)));
  });

  it('a tool failure is never an agent failure', () => {
    assert.equal(status(['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_failure']), 'working');
    assert.equal(status(['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_failure', 'tool_use_failure', 'agent_stop']), 'your_turn');
  });

  it('Lost contact is never derived from events (pending heartbeats)', () => {
    for (let i = 0; i < 300; i++) {
      const types = Array.from({ length: 1 + Math.floor(Math.random() * 12) }, () => TYPES[Math.floor(Math.random() * TYPES.length)] as Type);
      assert.notEqual(status(types), 'lost_contact');
    }
  });
});

describe('transition table', () => {
  // Expected status after each event, for each status reachable from events. `=` means unchanged.
  const table: Record<'none' | Exclude<SessionStatus, 'lost_contact'>, Record<Type, SessionStatus | '='>> = {
    none: { session_start: 'idle', prompt_submit: 'working', tool_use_start: 'working', tool_use_end: 'working', tool_use_failure: 'working', permission_request: 'needs_approval', agent_stop: 'your_turn', agent_turn_failure: 'failed', session_end: 'ended', agent_exit: 'ended' },
    idle: { session_start: '=', prompt_submit: 'working', tool_use_start: 'working', tool_use_end: 'working', tool_use_failure: 'working', permission_request: 'needs_approval', agent_stop: 'your_turn', agent_turn_failure: 'failed', session_end: 'ended', agent_exit: 'ended' },
    working: { session_start: '=', prompt_submit: '=', tool_use_start: '=', tool_use_end: '=', tool_use_failure: '=', permission_request: 'needs_approval', agent_stop: 'your_turn', agent_turn_failure: 'failed', session_end: 'ended', agent_exit: 'ended' },
    needs_approval: { session_start: '=', prompt_submit: 'working', tool_use_start: 'working', tool_use_end: 'working', tool_use_failure: 'working', permission_request: '=', agent_stop: 'your_turn', agent_turn_failure: 'failed', session_end: 'ended', agent_exit: 'ended' },
    your_turn: { session_start: '=', prompt_submit: 'working', tool_use_start: '=', tool_use_end: '=', tool_use_failure: '=', permission_request: '=', agent_stop: '=', agent_turn_failure: 'failed', session_end: 'ended', agent_exit: 'ended' },
    failed: { session_start: '=', prompt_submit: 'working', tool_use_start: '=', tool_use_end: '=', tool_use_failure: '=', permission_request: '=', agent_stop: 'your_turn', agent_turn_failure: '=', session_end: 'ended', agent_exit: 'ended' },
    ended: { session_start: 'idle', prompt_submit: '=', tool_use_start: '=', tool_use_end: '=', tool_use_failure: '=', permission_request: '=', agent_stop: '=', agent_turn_failure: '=', session_end: '=', agent_exit: '=' },
  };
  for (const [from, row] of Object.entries(table)) {
    for (const [event, expected] of Object.entries(row)) {
      it(`${from} + ${event} → ${expected === '=' ? 'unchanged' : expected}`, () => {
        assert.equal(next(from as keyof typeof table, event as Type), expected === '=' ? undefined : expected);
      });
    }
  }

  it('covers every event type from every state', () => {
    for (const row of Object.values(table)) {
      assert.deepEqual(Object.keys(row).sort(), [...TYPES].sort());
    }
  });
});

describe('duplicate, delayed, missing and out-of-order events', () => {
  const full: Type[] = ['session_start', 'prompt_submit', 'tool_use_start', 'permission_request', 'tool_use_end', 'tool_use_start', 'tool_use_failure', 'agent_stop', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'agent_stop', 'session_end'];

  it('ignores repeated event IDs (redelivery) and reports them', () => {
    const events = session(['session_start', 'prompt_submit', 'agent_stop']);
    const state = only([...events, ...events, events[1] as NormalizedEvent]);
    assert.equal(state.status, 'your_turn');
    assert.deepEqual([state.events, state.duplicates], [3, 4]);
  });

  it('gives the same state for every arrival order (300 shuffles)', () => {
    const events = session(full);
    const expected = only(events);
    assert.equal(expected.status, 'ended');
    for (let i = 0; i < 300; i++) {
      assert.deepEqual(only(shuffle(events)), expected);
    }
  });

  it('orders events in the same millisecond by lifecycle, then event ID', () => {
    // Hybrid hooks: an asynchronous PostToolUse can be observed in the same millisecond as the synchronous Stop.
    const events = session(['session_start', 'prompt_submit', 'tool_use_start', 'agent_stop', 'tool_use_end'], undefined, [0, 1000, 2000, 3000, 3000]);
    assert.equal(only(events).status, 'your_turn');
    assert.equal(only(shuffle(events)).status_since, events[3]?.observed_at);
    const same = session(['agent_stop', 'agent_stop'], undefined, [0, 0]);
    assert.ok(compareEvents(same[0] as NormalizedEvent, same[1] as NormalizedEvent) !== 0, 'a total order');
  });

  it('does not let late tool events of a finished turn revive it', () => {
    const state = only(session(['session_start', 'prompt_submit', 'tool_use_start', 'agent_stop', 'tool_use_end', 'tool_use_failure', 'permission_request']));
    assert.equal(state.status, 'your_turn');
    assert.equal(state.unchanged, 4, 'the tool_use_start while Working and the three late events');
  });

  it('does not let late events reopen an ended session; only a new session_start resumes it', () => {
    assert.equal(status(['session_start', 'prompt_submit', 'agent_stop', 'session_end', 'prompt_submit', 'tool_use_end', 'agent_stop']), 'ended');
    assert.equal(status(['session_start', 'prompt_submit', 'agent_stop', 'session_end', 'session_start', 'prompt_submit']), 'working');
  });

  it('a session_start inside a live session (clear, compaction) changes nothing', () => {
    assert.equal(status(['session_start', 'prompt_submit', 'tool_use_start', 'session_start']), 'working');
  });

  it('derives a state without session_start and flags it', () => {
    const state = only(session(['prompt_submit', 'tool_use_start']));
    assert.deepEqual([state.status, state.start_missing], ['working', true]);
    assert.equal(only(session(['session_start'])).start_missing, false);
  });

  it('never fabricates termination: a missing Stop or SessionEnd leaves the last derived status, however long ago', () => {
    const offsets = [0, 1000, 2000, 30 * 86_400_000];
    assert.equal(only(session(['session_start', 'prompt_submit', 'tool_use_start'], undefined, offsets)).status, 'working');
    assert.equal(only(session(['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end'], undefined, offsets)).status, 'working');
    assert.equal(only(session(['session_start', 'prompt_submit', 'agent_stop'], undefined, offsets)).status, 'your_turn');
  });

  it('a lost prompt_submit hides that turn’s activity until its Stop (documented limitation)', () => {
    assert.equal(status(['session_start', 'prompt_submit', 'agent_stop', 'tool_use_start', 'tool_use_end']), 'your_turn');
    assert.equal(status(['session_start', 'prompt_submit', 'agent_stop', 'tool_use_start', 'agent_stop']), 'your_turn');
  });

  it('reports when the current status began and the latest event', () => {
    const events = session(['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'agent_stop', 'tool_use_end']);
    const state = only(events);
    assert.equal(state.status_since, events[4]?.observed_at);
    assert.equal(state.last_event_at, events[5]?.observed_at);
  });
});

describe('history notes (checkpoint 2)', () => {
  const notes = (types: readonly Type[]) => sessionTimeline(session(types)).map((e) => e.note);

  it('marks nothing in complete real histories', () => {
    // Recorded from real sessions (EXP-4.3 run A: desktop binary with an approval; EXP-4.4 desktop session).
    const runA: Type[] = ['session_start', 'prompt_submit', 'tool_use_start', 'permission_request', 'tool_use_end', 'agent_stop', 'prompt_submit', 'agent_stop', 'session_end'];
    const desktop: Type[] = ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'tool_use_start', 'permission_request', 'tool_use_end', 'agent_stop'];
    assert.deepEqual(notes(runA), runA.map(() => null));
    assert.deepEqual(notes(desktop), desktop.map(() => null));
    // Resumed after end: a new session_start is normal.
    assert.deepEqual(notes(['session_start', 'session_end', 'session_start', 'prompt_submit']), [null, null, null, null]);
  });

  it('marks a missing start only on the first event and only when no start was observed', () => {
    // Recorded: hooks installed while a desktop session was running (EXP-4.6).
    assert.deepEqual(notes(['tool_use_end', 'tool_use_start', 'tool_use_end']), ['start_missing', null, null]);
    const late = session(['prompt_submit', 'session_start'], undefined, [0, 1000]);
    assert.deepEqual(sessionTimeline(late).map((e) => e.note), [null, null]);
  });

  it('marks turns whose prompt was not observed', () => {
    assert.deepEqual(notes(['session_start', 'prompt_submit', 'agent_stop', 'agent_stop']), [null, null, null, 'prompt_missing']);
    assert.deepEqual(notes(['session_start', 'agent_stop']), [null, 'prompt_missing']);
    assert.deepEqual(notes(['prompt_submit', 'agent_turn_failure', 'agent_stop']), ['start_missing', null, 'prompt_missing']);
  });

  it('marks late turn events and events after the end, which the status ignores', () => {
    const types: Type[] = ['session_start', 'prompt_submit', 'agent_stop', 'tool_use_end', 'permission_request', 'session_end', 'agent_stop', 'tool_use_start'];
    const timeline = sessionTimeline(session(types));
    assert.deepEqual(timeline.map((e) => e.note), [null, null, null, 'after_turn', 'after_turn', null, 'after_end', 'after_end']);
    assert.deepEqual(timeline.map((e) => e.status_after).slice(3), ['your_turn', 'your_turn', 'ended', 'ended', 'ended']);
  });

  it('gives the same notes whatever the delivery order', () => {
    const events = session(['session_start', 'prompt_submit', 'agent_stop', 'tool_use_end', 'agent_stop', 'session_end', 'prompt_submit']);
    const expected = sessionTimeline(events).map((e) => [e.event.event_id, e.note]);
    for (let i = 0; i < 20; i++) assert.deepEqual(sessionTimeline(shuffle([...events, ...events])).map((e) => [e.event.event_id, e.note]), expected);
  });
});

describe('concurrent sessions', () => {
  it('tracks interleaved sessions independently', () => {
    const shapes: Type[][] = [
      ['session_start', 'prompt_submit', 'tool_use_start'],
      ['session_start', 'prompt_submit', 'tool_use_start', 'permission_request'],
      ['session_start', 'prompt_submit', 'agent_stop'],
      ['session_start', 'prompt_submit', 'agent_turn_failure'],
      ['session_start', 'prompt_submit', 'agent_stop', 'session_end'],
    ];
    const expected: SessionStatus[] = ['working', 'needs_approval', 'your_turn', 'failed', 'ended'];
    const sessions = Array.from({ length: 40 }, (_, i) => session(shapes[i % shapes.length] as Type[], undefined, (shapes[i % shapes.length] as Type[]).map((_, j) => j * 1000 + i)));
    const states = deriveSessionStates(shuffle(sessions.flat()));
    assert.equal(states.length, 40);
    for (const [i, events] of sessions.entries()) {
      const state = states.find((s) => s.session_ref === events[0]?.session_ref);
      assert.equal(state?.status, expected[i % expected.length]);
      assert.deepEqual(state, only(events), 'same as deriving the session alone');
    }
  });

  it('never mixes events of sessions that share timestamps', () => {
    const a = session(['session_start', 'prompt_submit', 'agent_stop']);
    const b = session(['session_start', 'prompt_submit', 'tool_use_start']).map((e, i) => ({ ...e, observed_at: a[i]?.observed_at ?? e.observed_at }));
    const states = deriveSessionStates([...a, ...b]);
    assert.deepEqual(states.map((s) => s.status).sort(), ['working', 'your_turn']);
  });
});

describe('recovery from the persisted event history (real PostgreSQL)', () => {
  let cluster: TestCluster;
  let app: FastifyInstance;
  let databaseUrl: string;
  const TOKEN = newToken();

  before(async () => {
    cluster = await createCluster();
    databaseUrl = await cluster.createDatabase();
    const pool = createPool(databaseUrl);
    assert.ok((await migrate(pool)).ok);
    app = buildApp({ devToken: TOKEN, pool });
  });

  after(async () => {
    await app?.close();
    await cluster?.destroy();
  });

  it('derives the same states from stored events, after out-of-order batches, redelivery and a restart', async () => {
    const shapes: Type[][] = [
      ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'agent_stop', 'session_end'],
      ['session_start', 'prompt_submit', 'tool_use_start', 'permission_request'],
      ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_failure', 'agent_stop'],
      ['prompt_submit', 'agent_turn_failure'],
    ];
    const sessions = shapes.map((types) => session(types));
    const all = sessions.flat();
    const expected = deriveSessionStates(all);
    // Deliver in shuffled batches of 3, with the first batch redelivered at the end.
    const batches: NormalizedEvent[][] = [];
    const shuffled = shuffle(all);
    for (let i = 0; i < shuffled.length; i += 3) {
      batches.push(shuffled.slice(i, i + 3));
    }
    batches.push(batches[0] as NormalizedEvent[]);
    for (const events of batches) {
      const response = await post(app, { events }, { authorization: `Bearer ${TOKEN}` });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json<IngestionResponse>().rejected, 0);
    }
    const pool = createPool(databaseUrl); // a fresh process's view of the same history
    try {
      assert.deepEqual(await loadSessionStates(pool, [LOCAL_TEAM_ID]), expected);
      assert.deepEqual(
        (await loadSessionStates(pool, [LOCAL_TEAM_ID])).map((s) => s.status),
        expected.map((s) => s.status),
      );
      assert.deepEqual(new Set(expected.map((s) => s.status)), new Set(['ended', 'needs_approval', 'your_turn', 'failed']));
      const ref = sessions[1]?.[0]?.session_ref ?? '';
      assert.deepEqual(await loadSessionStates(pool, [LOCAL_TEAM_ID], [ref]), expected.filter((s) => s.session_ref === ref));
      assert.deepEqual(await loadSessionStates(pool, [LOCAL_TEAM_ID], [randomBytes(32).toString('hex')]), []);
    } finally {
      await pool.end();
    }
  });
});
