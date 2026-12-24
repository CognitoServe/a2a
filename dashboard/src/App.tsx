import { useMemo, useState } from 'react';

import type { Provider, SessionStatus, SessionView, StatusApi } from './api/types.ts';
import { Filters, refSearch } from './components/Filters.tsx';
import { FailureNotice, Notice } from './components/Notice.tsx';
import { Overview } from './components/Overview.tsx';
import { SessionCard } from './components/SessionCard.tsx';
import { SessionDetails } from './components/SessionDetails.tsx';
import { Sidebar, VIEW_LABEL, type View } from './components/Sidebar.tsx';
import { DevicesView, LiveView, OverviewView, PersonalView, SettingsView } from './components/Views.tsx';
import { MAX_SESSIONS, REFRESH_MS, useDevices, useNow, useSessions } from './data.ts';
import { PROVIDER_LABEL } from './format.ts';
import { STATUS_ORDER } from './format.ts';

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
  /** Team mode: the people of the workspace. */
  readonly team?: React.ReactNode;
  /** The view shown first (default Overview). */
  readonly initialView?: View;
}

const VIEW_INTRO: Readonly<Record<View, string>> = {
  overview: 'What your agents are doing, from observed events only.',
  live: 'Every open agent, grouped by what it needs. Read-only.',
  team: 'Who is connected and what their agents are doing, as far as each person shares it.',
  history: 'All sessions, running and ended, with search and filters.',
  personal: 'Your own prompts and agent replies, kept on your computer only.',
  devices: 'Your reporters, their contact with the server, and the agents counted on each device.',
  settings: 'Your account and what A2A records.',
};

export function App({ api, now = Date.now, tickMs = 1000, refreshMs = REFRESH_MS, account, user, team, initialView = 'overview' }: AppProps) {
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
  const card = (s: SessionView) => (
    <li key={s.session_ref}>
      <SessionCard session={s} now={time} selected={s.session_ref === selected} onSelect={() => setSelected(s.session_ref)} />
    </li>
  );

  // Below 768 px the navigation sits above the content instead of beside it (BUG-07: a fixed 960 px minimum cut the page off).
  return (
    <div className="flex h-screen flex-col overflow-hidden md:flex-row">
      <Sidebar sessions={sessions} devices={devices} view={view} onView={(v) => { setView(v); }} attention={loaded?.filter((s) => s.status === 'needs_approval' || s.status === 'failed').length ?? 0} now={time} hidden={team === undefined ? ['team'] : []} />
      <main id="sessions" className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-4 border-b border-zinc-800 px-6 py-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-zinc-50">{history ? 'Sessions' : VIEW_LABEL[view]}</h1>
            <p className="text-sm text-zinc-500">{VIEW_INTRO[view]}</p>
          </div>
          {user}
        </header>
        <div className="relative flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-5 md:px-6">
            {view === 'overview' && <OverviewView sessions={sessions} devices={devices} now={time} selected={selected} onSelect={setSelected} />}
            {view === 'live' && (
              <>
                <div role="group" aria-label="Live filters" className="flex flex-wrap items-center gap-3 text-sm">
                  <LiveSelect label="Provider" value={liveProvider} options={(['claude-code', 'codex'] as const).map((p) => [p, PROVIDER_LABEL[p]])} onChange={(v) => setLiveProvider(v as Provider | undefined)} all="All providers" />
                  <LiveSelect label="Device" value={liveDevice} options={choices(loaded, (s) => s.device)} onChange={setLiveDevice} all="All devices" />
                  <LiveSelect label="Person" value={livePerson} options={choices(loaded, (s) => s.owner)} onChange={setLivePerson} all="Everyone" />
                  <LiveSelect label="Project" value={liveProject} options={choices(loaded, (s) => s.repository)} onChange={setLiveProject} all="All projects" />
                </div>
                <LiveView sessions={sessions} devices={devices} filters={{ provider: liveProvider, device: liveDevice, person: livePerson, project: liveProject }} now={time} selected={selected} onSelect={setSelected} />
              </>
            )}
            {view === 'team' && team}
            {view === 'devices' && <DevicesView devices={devices} now={time} />}
            {view === 'personal' && <PersonalView />}
            {view === 'settings' && <SettingsView account={account} devices={devices} now={time} />}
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
              <div role="note" className="rounded-md border border-amber-900/60 bg-amber-950/20 px-4 py-2 text-sm text-amber-200">
                Results truncated: only the first {MAX_SESSIONS.toLocaleString('en-GB')} sessions are loaded, so counters and the list are incomplete.
              </div>
            )}
            <section aria-label="Sessions list">
              {sessions.state === 'loading' && <Notice title="Loading sessions…" />}
              {sessions.state === 'failed' && <FailureNotice failure={sessions.failure} />}
              {all !== undefined && all.length === 0 && !filtered && <Notice title="No sessions yet" detail="Sessions appear here once an agent on one of your computers is connected. Open the A2A app there: it shows whether Claude Code and Codex are connected. Then start a new session." />}
              {all !== undefined && (all.length > 0 || filtered) && shown?.length === 0 && (
                <Notice title="No sessions match these filters">
                  <button type="button" className="text-sm text-zinc-300 underline underline-offset-2" onClick={clearFilters}>
                    Clear filters
                  </button>
                </Notice>
              )}
              {shown !== undefined && shown.length > 0 && (
                <>
                  {status !== 'ended' && (
                    <>
                      <h2 className="mb-2 text-xs font-medium tracking-wide text-zinc-500 uppercase">Running and waiting ({active.length})</h2>
                      {active.length === 0 ? (
                        <p className="mb-4 text-sm text-zinc-500">No session is running or waiting. New sessions appear here when they start.</p>
                      ) : (
                        <ul aria-label="Running and waiting sessions" className="mb-5 grid grid-cols-1 gap-2 2xl:grid-cols-2">{active.map(card)}</ul>
                      )}
                    </>
                  )}
                  {ended.length > 0 && (
                    <>
                      <h2 className="mb-2 text-xs font-medium tracking-wide text-zinc-500 uppercase">Ended ({ended.length})</h2>
                      <ul aria-label="Ended sessions" className="grid grid-cols-1 gap-2 2xl:grid-cols-2">{endedShown.map(card)}</ul>
                      {ended.length > endedShown.length && (
                        <button type="button" onClick={() => setAllEnded(true)} className="mt-2 w-full rounded-md border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:border-zinc-500">
                          Show all {ended.length} ended sessions
                        </button>
                      )}
                    </>
                  )}
                </>
              )}
            </section>
            </>
            )}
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

function LiveSelect({ label, value, options, onChange, all }: { label: string; value: string | undefined; options: readonly [string, string][]; onChange: (value: string | undefined) => void; all: string }) {
  if (options.length === 0 && value === undefined) return null;
  return (
    <label className="flex items-center gap-2 text-zinc-400">
      {label}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)} className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-200">
        <option value="">{all}</option>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}
