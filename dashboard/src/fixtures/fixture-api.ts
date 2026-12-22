/**
 * In-memory implementation of the status API over `responses.json` (Stage 4.1: the dashboard is not connected
 * to a server yet). It answers like the server: filters, attention order (already applied to the stored list),
 * pagination with opaque cursors, 404 for unknown sessions. Timestamps are shifted once, when the API is
 * created, so that the fixtures' reference time is "now" (realistic elapsed times, and every call agrees on
 * the same instants). Scenarios reproduce the other UI states.
 */

import type { ApiResult, ContactGap, DeviceHealth, DeviceList, EventList, EventType, SessionDetail, SessionList, SessionQuery, SessionView, StatusApi, TimelineEvent } from '../api/types.ts';
import responses from './responses.json';

export const SCENARIOS = ['fixtures', 'loading', 'empty', 'disconnected', 'error'] as const;
export type Scenario = (typeof SCENARIOS)[number];

export interface FixtureData {
  readonly reference_time: string;
  readonly sessions: readonly SessionView[];
  readonly timelines: Readonly<Record<string, readonly TimelineEvent[]>>;
  readonly contact_gaps: Readonly<Record<string, readonly ContactGap[]>>;
  /** Devices for the Level 1 health view; optional in older data. */
  readonly devices?: readonly DeviceHealth[];
}

export interface FixtureApiOptions {
  readonly scenario?: Scenario;
  /** Current time in ms, read once at creation; defaults to `Date.now`. Fixture times are shifted so the reference time equals it. */
  readonly now?: () => number;
  /** Artificial latency in ms (development only), default 0. */
  readonly delayMs?: number;
  readonly data?: FixtureData;
}

export const DEFAULT_PAGE_SIZE = 50;
export const EVENT_PAGE_SIZE = 20;

const never = new Promise<never>(() => {});

/** Index cursors: opaque to clients, like the server's (whose format differs). */
const cursorFor = (index: number) => `fx${index}`;
const indexOf = (cursor: string | undefined) => (cursor === undefined ? 0 : /^fx[0-9]{1,6}$/.test(cursor) ? Number(cursor.slice(2)) : undefined);

export function createFixtureApi(options: FixtureApiOptions = {}): StatusApi {
  const scenario = options.scenario ?? 'fixtures';
  const data = options.data ?? (responses as FixtureData);
  const now = options.now ?? Date.now;
  const offset = now() - Date.parse(data.reference_time);
  const shift = (time: string) => new Date(Date.parse(time) + offset).toISOString();
  const shiftSession = (s: SessionView): SessionView => ({ ...s, status_since: shift(s.status_since), last_event_at: shift(s.last_event_at), last_seen_at: shift(s.last_seen_at) });

  async function answer<T>(produce: () => ApiResult<T>): Promise<ApiResult<T>> {
    if (scenario === 'loading') {
      return never;
    }
    if ((options.delayMs ?? 0) > 0) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }
    if (scenario === 'disconnected') {
      return { ok: false, kind: 'disconnected' };
    }
    if (scenario === 'error') {
      return { ok: false, kind: 'error', status: 503, code: 'storage_unavailable' };
    }
    return produce();
  }

  /** Names set during this fixture API's life. */
  const names = new Map<string, string | null>();
  const withName = (s: SessionView): SessionView => (names.has(s.session_ref) ? { ...s, name: names.get(s.session_ref) ?? null } : s);
  const sessions = () => (scenario === 'empty' ? [] : data.sessions.map(withName));

  return {
    listSessions: (query: SessionQuery) =>
      answer<SessionList>(() => {
        const limit = query.limit ?? DEFAULT_PAGE_SIZE;
        const start = indexOf(query.cursor);
        if (start === undefined || !Number.isInteger(limit) || limit < 1 || limit > 200) {
          return { ok: false, kind: 'error', status: 400, code: start === undefined ? 'invalid_cursor' : 'invalid_query' };
        }
        const matching = sessions().filter(
          (s) =>
            (query.provider === undefined || s.provider === query.provider) &&
            (query.status === undefined || s.status === query.status) &&
            (query.ref === undefined || s.session_ref.startsWith(query.ref)) &&
            (query.active_from === undefined || shiftSession(s).last_event_at >= query.active_from),
        );
        const page = matching.slice(start, start + limit);
        return { ok: true, data: { sessions: page.map(shiftSession), next_cursor: start + limit < matching.length ? cursorFor(start + limit) : null } };
      }),
    getSession: (sessionRef: string) =>
      answer<SessionDetail>(() => {
        const session = sessions().find((s) => s.session_ref === sessionRef);
        return session === undefined ? { ok: false, kind: 'error', status: 404, code: 'not_found' } : { ok: true, data: { session: shiftSession(session) } };
      }),
    listEvents: (sessionRef: string, cursor?: string, eventType?: EventType) =>
      answer<EventList>(() => {
        const full = sessions().some((s) => s.session_ref === sessionRef) ? data.timelines[sessionRef] : undefined;
        const timeline = eventType === undefined ? full : full?.filter((e) => e.event_type === eventType);
        const start = indexOf(cursor);
        if (full === undefined || timeline === undefined || full.length === 0) {
          return { ok: false, kind: 'error', status: 404, code: 'not_found' };
        }
        if (start === undefined) {
          return { ok: false, kind: 'error', status: 400, code: 'invalid_cursor' };
        }
        const page = timeline.slice(start, start + EVENT_PAGE_SIZE).map((e) => ({ ...e, observed_at: shift(e.observed_at), received_at: shift(e.received_at) }));
        return {
          ok: true,
          data: {
            session_ref: sessionRef,
            events: page,
            next_cursor: start + EVENT_PAGE_SIZE < timeline.length ? cursorFor(start + EVENT_PAGE_SIZE) : null,
            contact_gaps: (data.contact_gaps[sessionRef] ?? []).map((g) => ({ lost_at: shift(g.lost_at), restored_at: g.restored_at === null ? null : shift(g.restored_at) })),
          },
        };
      }),
    listDevices: () =>
      answer<DeviceList>(() => ({
        ok: true,
        data: { devices: scenario === 'empty' ? [] : (data.devices ?? []).map((d) => ({ ...d, last_seen_at: d.last_seen_at === null ? null : shift(d.last_seen_at), processes_at: d.processes_at === null ? null : shift(d.processes_at) })) },
      })),
    setSessionName: (sessionRef: string, name: string) =>
      answer<{ name: string | null }>(() => {
        const index = sessions().findIndex((s) => s.session_ref === sessionRef && s.mine);
        if (index < 0) return { ok: false, kind: 'error', status: 404, code: 'not_found' };
        const value = name.trim() === '' ? null : name.trim();
        names.set(sessionRef, value);
        return { ok: true, data: { name: value } };
      }),
  };
}
