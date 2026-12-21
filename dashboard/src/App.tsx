import { useMemo, useState } from 'react';

import type { Provider, SessionStatus, StatusApi } from './api/types.ts';
import { Filters, refSearch } from './components/Filters.tsx';
import { FailureNotice, Notice } from './components/Notice.tsx';
import { Overview } from './components/Overview.tsx';
import { SessionCard } from './components/SessionCard.tsx';
import { SessionDetails } from './components/SessionDetails.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { MAX_SESSIONS, REFRESH_MS, useNow, useSessions } from './data.ts';
import { STATUS_ORDER } from './format.ts';

export interface AppProps {
  readonly api: StatusApi;
  readonly now?: () => number;
  /** How often elapsed times refresh, in ms; 0 disables (tests). */
  readonly tickMs?: number;
  /** How often data refreshes, in ms; 0 disables. */
  readonly refreshMs?: number;
  /** Team mode: the signed-in account's bar (name, teams, sign out, invitations). */
  readonly account?: React.ReactNode;
}

export function App({ api, now = Date.now, tickMs = 1000, refreshMs = REFRESH_MS, account }: AppProps) {
  const [provider, setProvider] = useState<Provider | undefined>();
  const [status, setStatus] = useState<SessionStatus | undefined>();
  const [search, setSearch] = useState('');
  const [activeWithinMs, setActiveWithinMs] = useState<number | undefined>();
  const [selected, setSelected] = useState<string | undefined>();
  const ref = refSearch(search).ref;
  const sessions = useSessions(api, { provider, ref, activeWithinMs }, refreshMs, now);
  /** Filters applied by the server: an empty answer then means "no match", not "no sessions". */
  const serverFiltered = provider !== undefined || ref !== undefined || activeWithinMs !== undefined;
  const clearFilters = () => {
    setProvider(undefined);
    setStatus(undefined);
    setSearch('');
    setActiveWithinMs(undefined);
  };
  const time = useNow(now, tickMs);

  const all = sessions.state === 'ready' ? sessions.value.sessions : undefined;
  const truncated = sessions.state === 'ready' && sessions.value.truncated;
  const counts = useMemo(() => {
    if (all === undefined) return undefined;
    const result = Object.fromEntries(STATUS_ORDER.map((s) => [s, 0])) as Record<SessionStatus, number>;
    for (const s of all) result[s.status] += 1;
    return result;
  }, [all]);
  const shown = all?.filter((s) => status === undefined || s.status === status);

  return (
    <div className="flex h-screen min-w-[1100px] overflow-hidden">
      <Sidebar sessions={sessions} />
      <main id="sessions" className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-start justify-between gap-4 border-b border-zinc-800 px-6 py-4">
          <div>
            <h1 className="text-lg font-semibold text-zinc-100">Sessions</h1>
            <p className="text-sm text-zinc-500">Agent status derived from hook lifecycle events. Read-only.</p>
          </div>
          {account}
        </header>
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
            <Overview counts={counts} selected={status} onSelect={setStatus} />
            <Filters
              provider={provider}
              status={status}
              search={search}
              activeWithinMs={activeWithinMs}
              shown={shown?.length}
              truncated={truncated}
              onProvider={setProvider}
              onStatus={setStatus}
              onSearch={setSearch}
              onActive={setActiveWithinMs}
              onClear={clearFilters}
            />
            {truncated && (
              <div role="note" className="rounded-md border border-amber-900/60 bg-amber-950/20 px-4 py-2 text-sm text-amber-200">
                Results truncated: only the first {MAX_SESSIONS.toLocaleString('en-GB')} sessions are loaded, so counters and the list are incomplete.
              </div>
            )}
            <section aria-label="Sessions list">
              {sessions.state === 'loading' && <Notice title="Loading sessions…" />}
              {sessions.state === 'failed' && <FailureNotice failure={sessions.failure} />}
              {all !== undefined && all.length === 0 && !serverFiltered && <Notice title="No sessions yet" detail="Only sessions that load the A2A hooks report here: those started with the printed “claude --settings” command, or working in a project where the hooks are installed." />}
              {all !== undefined && (all.length > 0 || serverFiltered) && shown?.length === 0 && (
                <Notice title="No sessions match these filters">
                  <button type="button" className="text-sm text-zinc-300 underline underline-offset-2" onClick={clearFilters}>
                    Clear filters
                  </button>
                </Notice>
              )}
              {shown !== undefined && shown.length > 0 && (
                <ul className="grid grid-cols-1 gap-2 2xl:grid-cols-2">
                  {shown.map((s) => (
                    <li key={s.session_ref}>
                      <SessionCard session={s} now={time} selected={s.session_ref === selected} onSelect={() => setSelected(s.session_ref)} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
          {selected !== undefined && <SessionDetails key={selected} api={api} sessionRef={selected} now={time} refreshMs={refreshMs} listFailure={sessions.state === 'failed' ? sessions.failure : undefined} onClose={() => setSelected(undefined)} />}
        </div>
      </main>
    </div>
  );
}
