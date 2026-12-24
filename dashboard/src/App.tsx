import { useMemo, useState } from 'react';

import { PROVIDERS, type Provider, type SessionStatus, type SessionView, type StatusApi } from './api/types.ts';
import { Filters, refSearch } from './components/Filters.tsx';
import { FailureNotice, Notice } from './components/Notice.tsx';
import { Overview } from './components/Overview.tsx';
import { DevicesView } from './components/Devices.tsx';
import { SessionRows } from './components/SessionCard.tsx';
import { SessionDetails } from './components/SessionDetails.tsx';
import { Sidebar, VIEW_LABEL, type View } from './components/Sidebar.tsx';
import { CAUTION, Section, SelectField } from './components/ui.tsx';
import { LiveView, NO_SESSIONS, OverviewView, PersonalView, SettingsView } from './components/Views.tsx';
import { MAX_SESSIONS, REFRESH_MS, useDevices, useNow, useSessions } from './data.ts';
import { PROVIDER_LABEL, STATUS_ORDER } from './format.ts';

/** Ended sessions shown before "Show all". */
const ENDED_PREVIEW = 10;

export interface AppProps {
  readonly api: StatusApi;
  readonly now?: () => number;
  /** How often elapsed times refresh, in ms; 0 disables (tests). */
  readonly tickMs?: number;
  /** How often data refreshes, in ms; 0 disables. */
  readonly refreshMs?: number;
  /** Team mode: the signed-in account's bar (name, teams, sign out, invitations). */
  readonly account?: React.ReactNode;
  /** Team mode: the signed-in person and Sign out, shown in every header. */
  readonly user?: React.ReactNode;
  /** Team mode: the page of the workspace, given the loaded sessions and a way to open one. */
  readonly team?: (sessions: readonly SessionView[], onOpen: (ref: string) => void) => React.ReactNode;
  /** Team mode: what is new there for this person. */
  readonly teamNews?: number;
  /** The view shown first (default Overview). */
  readonly initialView?: View;
}

const VIEW_INTRO: Readonly<Record<View, string>> = {
  overview: 'What your agents are doing, from observed events only.',
  live: 'Every open agent, grouped by what it needs. Read-only.',
  team: 'What this workspace works on, as far as each person shares it. Read-only towards agents.',
  history: 'All sessions, running and ended, with search and filters.',
  personal: 'Your own prompts and agent replies, kept on your computer only.',
  devices: 'Your reporters, their contact with the server, and the agents counted on each device.',
  settings: 'Your account and what A2A records.',
};

export function App({ api, now = Date.now, tickMs = 1000, refreshMs = REFRESH_MS, account, user, team, teamNews = 0, initialView = 'overview' }: AppProps) {
  const [view, setView] = useState<View>(initialView);
  const [liveProvider, setLiveProvider] = useState<Provider | undefined>();
  const [liveDevice, setLiveDevice] = useState<string | undefined>();
  const [livePerson, setLivePerson] = useState<string | undefined>();
  const [liveProject, setLiveProject] = useState<string | undefined>();
  const [provider, setProvider] = useState<Provider | undefined>();
  const [status, setStatus] = useState<SessionStatus | undefined>();
  const [search, setSearch] = useState('');
  const [activeWithinMs, setActiveWithinMs] = useState<number | undefined>();
  const [owner, setOwner] = useState<string | undefined>();
  const [repository, setRepository] = useState<string | undefined>();
  const [selected, setSelected] = useState<string | undefined>();
  const ref = refSearch(search).ref;
  // Server-side filters belong to the history view; the other views read every session.
  const history = view === 'history';
  const sessions = useSessions(api, history ? { provider, ref, activeWithinMs } : {}, refreshMs, now);
  const devices = useDevices(api, refreshMs);
  /** Filters applied before counting: an empty answer then means "no match", not "no sessions". */
  const filtered = provider !== undefined || ref !== undefined || activeWithinMs !== undefined || owner !== undefined || repository !== undefined;
  const clearFilters = () => {
    setProvider(undefined);
    setStatus(undefined);
    setSearch('');
    setActiveWithinMs(undefined);
    setOwner(undefined);
    setRepository(undefined);
  };
  const time = useNow(now, tickMs);

  const loaded = sessions.state === 'ready' ? sessions.value.sessions : undefined;
  /** People whose sessions are loaded (team mode); a chosen person stays listed while none of theirs match. */
  const owners = useMemo(() => [...new Set([...(loaded ?? []).flatMap((s) => (s.owner === null ? [] : [s.owner])), ...(owner === undefined ? [] : [owner])])].sort((a, b) => a.localeCompare(b)), [loaded, owner]);
  /** Repository labels of loaded sessions, likewise. */
  const repositories = useMemo(() => [...new Set([...(loaded ?? []).flatMap((s) => (s.repository === null ? [] : [s.repository])), ...(repository === undefined ? [] : [repository])])].sort((a, b) => a.localeCompare(b)), [loaded, repository]);
  const all = useMemo(() => loaded?.filter((s) => (owner === undefined || s.owner === owner) && (repository === undefined || s.repository === repository)), [loaded, owner, repository]);
  const truncated = sessions.state === 'ready' && sessions.value.truncated;
  const counts = useMemo(() => {
    if (all === undefined) return undefined;
    const result = Object.fromEntries(STATUS_ORDER.map((s) => [s, 0])) as Record<SessionStatus, number>;
    for (const s of all) result[s.status] += 1;
    return result;
  }, [all]);
  const shown = all?.filter((s) => status === undefined || s.status === status);
  /** Running and waiting sessions first; ended ones below, the latest few unless the user asks for all. */
  const [allEnded, setAllEnded] = useState(false);
  const active = shown?.filter((s) => s.status !== 'ended') ?? [];
  const ended = shown?.filter((s) => s.status === 'ended') ?? [];
  const endedShown = allEnded ? ended : ended.slice(0, ENDED_PREVIEW);
  const rows = { now: time, selected, onSelect: setSelected };

  // Below 768 px the navigation sits above the content instead of beside it (BUG-07: a fixed 960 px minimum cut the page off).
  return (
    <div className="flex h-screen flex-col overflow-hidden md:flex-row">
      <Sidebar sessions={sessions} devices={devices} view={view} onView={setView} attention={loaded?.filter((s) => s.status === 'needs_approval' || s.status === 'failed').length ?? 0} now={time} teamNews={teamNews} hidden={team === undefined ? ['team'] : []} />
      <main id="sessions" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line px-4 py-3 md:min-h-[4.75rem] md:px-8">
          <div className="min-w-0">
            <h1 className="font-display text-heading font-semibold tracking-tight text-ink">{VIEW_LABEL[view]}</h1>
            <p className="text-base text-muted">{VIEW_INTRO[view]}</p>
          </div>
          {user}
        </header>
        <div className="relative flex min-h-0 flex-1">
          <div className="min-w-0 flex-1 overflow-y-auto">
            <div className="max-w-[105rem] space-y-6 px-4 py-6 md:px-8">
              {view === 'overview' && <OverviewView sessions={sessions} devices={devices} {...rows} />}
              {view === 'live' && (
                <>
                  <div role="group" aria-label="Live filters" className="flex flex-wrap items-center gap-2">
                    <SelectField label="Provider" value={liveProvider} options={PROVIDERS.map((p) => [p, PROVIDER_LABEL[p]])} onChange={(v) => setLiveProvider(v as Provider | undefined)} all="All" />
                    <LiveSelect label="Device" value={liveDevice} options={choices(loaded, (s) => s.device)} onChange={setLiveDevice} all="All" />
                    <LiveSelect label="Person" value={livePerson} options={choices(loaded, (s) => s.owner)} onChange={setLivePerson} all="All" />
                    <LiveSelect label="Project" value={liveProject} options={choices(loaded, (s) => s.repository)} onChange={setLiveProject} all="All" />
                  </div>
                  <LiveView sessions={sessions} devices={devices} filters={{ provider: liveProvider, device: liveDevice, person: livePerson, project: liveProject }} {...rows} />
                </>
              )}
              {view === 'team' && team?.(loaded ?? [], setSelected)}
              {view === 'devices' && <DevicesView devices={devices} now={time} />}
              {view === 'personal' && <PersonalView />}
              {view === 'settings' && <SettingsView account={account} onDevices={() => setView('devices')} />}
              {history && (
                <>
                  <Overview counts={counts} selected={status} onSelect={setStatus} />
                  <Filters
                    provider={provider}
                    owner={owner}
                    owners={owners}
                    onOwner={setOwner}
                    repository={repository}
                    repositories={repositories}
                    onRepository={setRepository}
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
                    <div role="note" className={CAUTION}>
                      Results truncated: only the first {MAX_SESSIONS.toLocaleString('en-GB')} sessions are loaded, so counters and the list are incomplete.
                    </div>
                  )}
                  <section aria-label="Sessions list">
                    {sessions.state === 'loading' && <Notice title="Loading sessions…" />}
                    {sessions.state === 'failed' && <FailureNotice failure={sessions.failure} />}
                    {all !== undefined && all.length === 0 && !filtered && <Notice {...NO_SESSIONS} />}
                    {all !== undefined && (all.length > 0 || filtered) && shown?.length === 0 && (
                      <Notice title="No sessions match these filters">
                        <button type="button" className="btn" onClick={clearFilters}>
                          Clear filters
                        </button>
                      </Notice>
                    )}
                    {shown !== undefined && shown.length > 0 && (
                      <div className="space-y-8">
                        {status !== 'ended' && (
                          <Section title="Running and waiting" count={active.length} empty={active.length === 0 ? 'No session is running or waiting. New sessions appear here when they start.' : undefined}>
                            <SessionRows label="Running and waiting sessions" sessions={active} {...rows} />
                          </Section>
                        )}
                        {ended.length > 0 && (
                          <Section title="Ended" count={ended.length}>
                            <SessionRows label="Ended sessions" sessions={endedShown} {...rows} />
                            {ended.length > endedShown.length && (
                              <button type="button" onClick={() => setAllEnded(true)} className="btn mt-3">
                                Show all {ended.length} ended sessions
                              </button>
                            )}
                          </Section>
                        )}
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>
          </div>
          {selected !== undefined && <SessionDetails key={selected} api={api} sessionRef={selected} now={time} refreshMs={refreshMs} listFailure={sessions.state === 'failed' ? sessions.failure : undefined} onClose={() => setSelected(undefined)} />}
        </div>
      </main>
    </div>
  );
}

/** Distinct non-null values of a field among loaded sessions, sorted, as select options. */
function choices(sessions: readonly SessionView[] | undefined, field: (s: SessionView) => string | null): [string, string][] {
  return [...new Set((sessions ?? []).flatMap((s) => { const v = field(s); return v === null ? [] : [v]; }))].sort((a, b) => a.localeCompare(b)).map((v) => [v, v]);
}

/** A filter that is there only when it could narrow something down. */
function LiveSelect(props: Parameters<typeof SelectField>[0]) {
  return props.options.length === 0 && props.value === undefined ? null : <SelectField {...props} />;
}
