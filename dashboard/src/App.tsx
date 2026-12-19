import { useMemo, useState } from 'react';

import type { Provider, SessionStatus, StatusApi } from './api/types.ts';
import { Filters } from './components/Filters.tsx';
import { FailureNotice, Notice } from './components/Notice.tsx';
import { Overview } from './components/Overview.tsx';
import { SessionCard } from './components/SessionCard.tsx';
import { SessionDetails } from './components/SessionDetails.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { useNow, useSessions } from './data.ts';
import { STATUS_ORDER } from './format.ts';
import type { Scenario } from './fixtures/fixture-api.ts';

export interface AppProps {
  /** Builds the API for a preview scenario (fixtures only in Stage 4.1). */
  readonly createApi: (scenario: Scenario) => StatusApi;
  readonly initialScenario?: Scenario;
  readonly now?: () => number;
  /** How often elapsed times refresh, in ms; 0 disables (tests). */
  readonly tickMs?: number;
}

export function App({ createApi, initialScenario = 'fixtures', now = Date.now, tickMs = 1000 }: AppProps) {
  const [scenario, setScenario] = useState<Scenario>(initialScenario);
  const [provider, setProvider] = useState<Provider | undefined>();
  const [status, setStatus] = useState<SessionStatus | undefined>();
  const [selected, setSelected] = useState<string | undefined>();
  const api = useMemo(() => createApi(scenario), [createApi, scenario]);
  const sessions = useSessions(api, provider);
  const time = useNow(now, tickMs);

  const all = sessions.state === 'ready' ? sessions.value.sessions : undefined;
  const counts = useMemo(() => {
    if (all === undefined) return undefined;
    const result = Object.fromEntries(STATUS_ORDER.map((s) => [s, 0])) as Record<SessionStatus, number>;
    for (const s of all) result[s.status] += 1;
    return result;
  }, [all]);
  const shown = all?.filter((s) => status === undefined || s.status === status);

  const changeScenario = (next: Scenario) => {
    setScenario(next);
    setSelected(undefined);
  };

  return (
    <div className="flex h-screen min-w-[1100px] overflow-hidden">
      <Sidebar scenario={scenario} onScenario={changeScenario} />
      <main id="sessions" className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-zinc-800 px-6 py-4">
          <h1 className="text-lg font-semibold text-zinc-100">Sessions</h1>
          <p className="text-sm text-zinc-500">Agent status derived from hook lifecycle events. Read-only.</p>
        </header>
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
            <Overview counts={counts} selected={status} onSelect={setStatus} />
            <Filters provider={provider} status={status} shown={shown?.length} onProvider={setProvider} onStatus={setStatus} />
            <section aria-label="Sessions list">
              {sessions.state === 'loading' && <Notice title="Loading sessions…" />}
              {sessions.state === 'failed' && <FailureNotice failure={sessions.failure} />}
              {all !== undefined && all.length === 0 && <Notice title="No sessions yet" detail="Sessions appear here once a reporter delivers events." />}
              {all !== undefined && all.length > 0 && shown?.length === 0 && (
                <Notice title="No sessions match these filters">
                  <button type="button" className="text-sm text-zinc-300 underline underline-offset-2" onClick={() => (setProvider(undefined), setStatus(undefined))}>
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
              {sessions.state === 'ready' && sessions.value.truncated && <p className="mt-3 text-xs text-zinc-500">Showing the first 1,000 sessions.</p>}
            </section>
          </div>
          {selected !== undefined && <SessionDetails key={`${scenario}:${selected}`} api={api} sessionRef={selected} now={time} onClose={() => setSelected(undefined)} />}
        </div>
      </main>
    </div>
  );
}
