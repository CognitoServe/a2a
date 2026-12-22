/**
 * Data loading hooks over a `StatusApi` (Stage 4.2). Sessions, and the selected session with its timeline,
 * are refreshed every `refreshMs` (2 s in the app). The next refresh is scheduled only after the previous one
 * finished, so requests never overlap. A failed refresh clears the data instead of showing stale status, and
 * refreshing continues, so the view recovers by itself when the server is reachable again.
 */

import { useEffect, useState } from 'react';

import type { ContactGap, ApiErrorCode, DeviceHealth, ApiResult, EventType, Provider, SessionView, StatusApi, TimelineEvent } from './api/types.ts';

/** At most this many sessions are loaded (5 pages of the API's maximum page size). */
export const MAX_SESSIONS = 1000;
export const REFRESH_MS = 2000;

export type Failure = { readonly kind: 'disconnected'; readonly reason?: 'proxy' | 'server' | undefined } | { readonly kind: 'error'; readonly code: ApiErrorCode };

export type Loadable<T> =
  | { readonly state: 'loading' }
  | { readonly state: 'failed'; readonly failure: Failure }
  | { readonly state: 'ready'; readonly value: T; readonly updatedAt: number };

type Failed = Extract<ApiResult<unknown>, { ok: false }>;
const failureOf = (result: Failed): Failure => (result.kind === 'disconnected' ? { kind: 'disconnected', reason: result.reason } : { kind: 'error', code: result.code });

/** Runs `load` now and then `intervalMs` after each completion until the inputs change or the view unmounts. */
function usePolling(load: (isCurrent: () => boolean) => Promise<void>, intervalMs: number, inputs: readonly unknown[]): void {
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      await load(() => current);
      if (current && intervalMs > 0) timer = setTimeout(() => void run(), intervalMs);
    };
    void run();
    return () => {
      current = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, inputs);
}

export interface SessionsData {
  readonly sessions: readonly SessionView[];
  /** More sessions exist than were loaded (`MAX_SESSIONS`). */
  readonly truncated: boolean;
}

/** Server-side session filters. `activeWithinMs`: only sessions with an event in that many ms before each refresh. */
export interface SessionFilters {
  readonly provider?: Provider | undefined;
  readonly ref?: string | undefined;
  readonly activeWithinMs?: number | undefined;
}

/** Every session matching `filters` (up to `MAX_SESSIONS`), in API order (attention first). */
export function useSessions(api: StatusApi, filters: SessionFilters, refreshMs: number = REFRESH_MS, now: () => number = Date.now): Loadable<SessionsData> {
  const { provider, ref, activeWithinMs } = filters;
  const [value, setValue] = useState<Loadable<SessionsData>>({ state: 'loading' });
  useEffect(() => setValue({ state: 'loading' }), [api, provider, ref, activeWithinMs]);
  usePolling(
    async (isCurrent) => {
      const sessions: SessionView[] = [];
      let cursor: string | undefined;
      const active_from = activeWithinMs === undefined ? undefined : new Date(now() - activeWithinMs).toISOString();
      for (;;) {
        const result = await api.listSessions({ provider, ref, active_from, limit: 200, cursor });
        if (!isCurrent()) return;
        if (!result.ok) {
          setValue({ state: 'failed', failure: failureOf(result) });
          return;
        }
        sessions.push(...result.data.sessions);
        if (result.data.next_cursor === null || sessions.length >= MAX_SESSIONS) {
          setValue({ state: 'ready', value: { sessions: sessions.slice(0, MAX_SESSIONS), truncated: result.data.next_cursor !== null || sessions.length > MAX_SESSIONS }, updatedAt: Date.now() });
          return;
        }
        cursor = result.data.next_cursor;
      }
    },
    refreshMs,
    [api, provider, ref, activeWithinMs, refreshMs, now],
  );
  return value;
}

export interface SessionDetailData {
  readonly session: SessionView;
  readonly events: readonly TimelineEvent[];
  readonly hasMore: boolean;
  readonly contactGaps: readonly ContactGap[];
}

/** One session and the first `pages` pages of its timeline, refreshed; `loadMore` adds a page. */
export function useSessionDetail(api: StatusApi, sessionRef: string, refreshMs: number = REFRESH_MS, eventType?: EventType) {
  const [value, setValue] = useState<Loadable<SessionDetailData>>({ state: 'loading' });
  const [pages, setPages] = useState(1);
  useEffect(() => {
    setValue({ state: 'loading' });
    setPages(1);
  }, [api, sessionRef, eventType]);
  usePolling(
    async (isCurrent) => {
      const detail = await api.getSession(sessionRef);
      if (!isCurrent()) return;
      if (!detail.ok) {
        setValue({ state: 'failed', failure: failureOf(detail) });
        return;
      }
      const events: TimelineEvent[] = [];
      let cursor: string | undefined;
      let hasMore = false;
      let contactGaps: readonly ContactGap[] = [];
      for (let page = 0; page < pages; page++) {
        const result = await api.listEvents(sessionRef, cursor, eventType);
        if (!isCurrent()) return;
        if (!result.ok) {
          setValue({ state: 'failed', failure: failureOf(result) });
          return;
        }
        events.push(...result.data.events);
        if (page === 0) contactGaps = result.data.contact_gaps;
        hasMore = result.data.next_cursor !== null;
        if (result.data.next_cursor === null) break;
        cursor = result.data.next_cursor;
      }
      setValue({ state: 'ready', value: { session: detail.data.session, events, hasMore, contactGaps }, updatedAt: Date.now() });
    },
    refreshMs,
    [api, sessionRef, pages, refreshMs, eventType],
  );
  return { value, loadMore: () => setPages((n) => n + 1) };
}

/** The current time, updated every `intervalMs` (0 disables updates). */
export function useNow(now: () => number, intervalMs: number): number {
  const [time, setTime] = useState(now);
  useEffect(() => {
    if (intervalMs <= 0) return;
    const timer = setInterval(() => setTime(now()), intervalMs);
    return () => clearInterval(timer);
  }, [now, intervalMs]);
  return time;
}

/** The reader's own devices (D-048), refreshed every 10 s (heartbeats come every 30 s, counts every 60 s). */
export function useDevices(api: StatusApi, refreshMs: number = REFRESH_MS): Loadable<readonly DeviceHealth[]> {
  const [value, setValue] = useState<Loadable<readonly DeviceHealth[]>>({ state: 'loading' });
  usePolling(
    async (isCurrent) => {
      const result = await api.listDevices();
      if (!isCurrent()) return;
      setValue(result.ok ? { state: 'ready', value: result.data.devices, updatedAt: Date.now() } : { state: 'failed', failure: failureOf(result) });
    },
    refreshMs === 0 ? 0 : Math.max(refreshMs, 10_000),
    [api, refreshMs],
  );
  return value;
}
