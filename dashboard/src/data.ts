/** Data loading hooks over a `StatusApi`. No polling yet: the dashboard is not connected (Stage 4.1). */

import { useCallback, useEffect, useState } from 'react';

import type { ApiErrorCode, Provider, SessionView, StatusApi, TimelineEvent } from './api/types.ts';

/** At most this many sessions are loaded (5 pages of the API's maximum page size). */
export const MAX_SESSIONS = 1000;

export type Failure = { readonly kind: 'disconnected' } | { readonly kind: 'error'; readonly code: ApiErrorCode };

export type Loadable<T> =
  | { readonly state: 'loading' }
  | { readonly state: 'failed'; readonly failure: Failure }
  | { readonly state: 'ready'; readonly value: T };

const failureOf = (result: { kind: 'disconnected' } | { kind: 'error'; code: ApiErrorCode }): Failure =>
  result.kind === 'disconnected' ? { kind: 'disconnected' } : { kind: 'error', code: result.code };

/** Every session for `provider`, in API order (attention first). */
export function useSessions(api: StatusApi, provider: Provider | undefined): Loadable<{ sessions: readonly SessionView[]; truncated: boolean }> {
  const [value, setValue] = useState<Loadable<{ sessions: readonly SessionView[]; truncated: boolean }>>({ state: 'loading' });
  useEffect(() => {
    let current = true;
    setValue({ state: 'loading' });
    void (async () => {
      const sessions: SessionView[] = [];
      let cursor: string | undefined;
      for (;;) {
        const result = await api.listSessions({ provider, limit: 200, cursor });
        if (!current) return;
        if (!result.ok) {
          setValue({ state: 'failed', failure: failureOf(result) });
          return;
        }
        sessions.push(...result.data.sessions);
        if (result.data.next_cursor === null || sessions.length >= MAX_SESSIONS) {
          setValue({ state: 'ready', value: { sessions, truncated: result.data.next_cursor !== null } });
          return;
        }
        cursor = result.data.next_cursor;
      }
    })();
    return () => {
      current = false;
    };
  }, [api, provider]);
  return value;
}

export interface SessionDetailData {
  readonly session: SessionView;
  readonly events: readonly TimelineEvent[];
  readonly nextCursor: string | null;
}

/** One session and the first page of its timeline; `loadMore` appends the next page. */
export function useSessionDetail(api: StatusApi, sessionRef: string | undefined) {
  const [value, setValue] = useState<Loadable<SessionDetailData>>({ state: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => {
    if (sessionRef === undefined) return;
    let current = true;
    setValue({ state: 'loading' });
    void (async () => {
      const [detail, events] = await Promise.all([api.getSession(sessionRef), api.listEvents(sessionRef)]);
      if (!current) return;
      if (!detail.ok) setValue({ state: 'failed', failure: failureOf(detail) });
      else if (!events.ok) setValue({ state: 'failed', failure: failureOf(events) });
      else setValue({ state: 'ready', value: { session: detail.data.session, events: events.data.events, nextCursor: events.data.next_cursor } });
    })();
    return () => {
      current = false;
    };
  }, [api, sessionRef]);

  const loadMore = useCallback(async () => {
    if (sessionRef === undefined || value.state !== 'ready' || value.value.nextCursor === null) return;
    setLoadingMore(true);
    const result = await api.listEvents(sessionRef, value.value.nextCursor);
    setLoadingMore(false);
    if (result.ok) {
      setValue({ state: 'ready', value: { ...value.value, events: [...value.value.events, ...result.data.events], nextCursor: result.data.next_cursor } });
    } else {
      setValue({ state: 'failed', failure: failureOf(result) });
    }
  }, [api, sessionRef, value]);

  return { value, loadMore, loadingMore };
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
