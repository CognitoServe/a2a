// @vitest-environment node
/**
 * Contract test: `responses.json` must equal what the server's own state engine and API code (Stages 3.1,
 * 3.2) produce from the synthetic events, and the fixture API must page and filter exactly like the server.
 * Imports server source directly, so it is excluded from the dashboard's type check (server types need
 * `pg` and Node). `npm run fixtures` regenerates `responses.json` (sets A2A_UPDATE_FIXTURES).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { validateEvent } from '../../../server/src/schema.ts';
import { eventPage, sessionPage } from '../../../server/src/sessions.ts';
import { deriveSessionStates, sessionTimeline, SESSION_STATUSES } from '../../../server/src/state.ts';
import { FIXTURE_EVENTS, REFERENCE_TIME } from './events.ts';
import { createFixtureApi, type FixtureData } from './fixture-api.ts';

const FILE = fileURLToPath(new URL('./responses.json', import.meta.url));

function derive(): FixtureData {
  const states = deriveSessionStates(FIXTURE_EVENTS);
  const sessions = sessionPage(states, { provider: undefined, status: undefined, limit: 200, after: undefined }).sessions;
  const timelines: Record<string, unknown[]> = {};
  for (const s of sessions) {
    const timeline = sessionTimeline(FIXTURE_EVENTS.filter((e) => e.session_ref === s.session_ref));
    timelines[s.session_ref] = eventPage(timeline, { limit: 200, after: undefined }).events;
  }
  return JSON.parse(JSON.stringify({ reference_time: REFERENCE_TIME, sessions, timelines })) as FixtureData;
}

if (process.env['A2A_UPDATE_FIXTURES'] === '1') {
  writeFileSync(FILE, `${JSON.stringify(derive(), null, 2)}\n`);
}

const stored = JSON.parse(readFileSync(FILE, 'utf8')) as FixtureData;
const api = createFixtureApi({ data: stored, now: () => Date.parse(REFERENCE_TIME) });

describe('fixtures match the server contract', () => {
  it('uses only valid normalized events', () => {
    for (const event of FIXTURE_EVENTS) {
      expect(validateEvent(event).ok).toBe(true);
    }
    expect(new Set(FIXTURE_EVENTS.map((e) => e.event_id)).size).toBe(FIXTURE_EVENTS.length);
  });

  it('responses.json equals the server derivation of the events', () => {
    expect(stored).toEqual(derive());
  });

  it('covers every status the engine can derive, and both attention values', () => {
    const statuses = new Set(stored.sessions.map((s) => s.status));
    expect([...statuses].sort()).toEqual(SESSION_STATUSES.filter((s) => s !== 'lost_contact').sort());
    expect(stored.sessions.some((s) => s.start_missing)).toBe(true);
    expect(Object.values(stored.timelines).some((t) => t.length > 20)).toBe(true);
  });

  it('filters and pages sessions exactly like the server', async () => {
    const states = deriveSessionStates(FIXTURE_EVENTS);
    for (const provider of [undefined, 'claude-code'] as const) {
      for (const status of [undefined, ...SESSION_STATUSES]) {
        const expected = sessionPage(states, { provider, status, limit: 200, after: undefined }).sessions;
        for (const limit of [1, 3, 200]) {
          const walked: unknown[] = [];
          let cursor: string | undefined;
          for (;;) {
            const result = await api.listSessions({ provider, status, limit, cursor });
            if (!result.ok) throw new Error('unexpected error');
            walked.push(...result.data.sessions);
            if (result.data.next_cursor === null) break;
            cursor = result.data.next_cursor;
          }
          expect(walked).toEqual(JSON.parse(JSON.stringify(expected)));
        }
      }
    }
  });

  it('returns details and timelines like the server', async () => {
    for (const s of stored.sessions) {
      expect(await api.getSession(s.session_ref)).toEqual({ ok: true, data: { session: s } });
      const events: unknown[] = [];
      let cursor: string | undefined;
      for (;;) {
        const result = await api.listEvents(s.session_ref, cursor);
        if (!result.ok) throw new Error('unexpected error');
        events.push(...result.data.events);
        if (result.data.next_cursor === null) break;
        cursor = result.data.next_cursor;
      }
      const timeline = sessionTimeline(FIXTURE_EVENTS.filter((e) => e.session_ref === s.session_ref));
      expect(events).toEqual(JSON.parse(JSON.stringify(eventPage(timeline, { limit: 200, after: undefined }).events)));
    }
    expect(await api.getSession('f'.repeat(64))).toEqual({ ok: false, kind: 'error', status: 404, code: 'not_found' });
  });
});
