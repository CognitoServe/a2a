import type { ReactNode } from 'react';

import type { DeviceHealth, Provider, SessionView } from '../api/types.ts';
import type { Loadable } from '../data.ts';
import { elapsedSince, PROVIDER_LABEL } from '../format.ts';
import { COUNTER_DEFINITION, liveGroups, overviewCounts, unmonitored, type OverviewCounts, type Unmonitored } from '../views.ts';
import { PERSONAL_VIEWER } from '../personal-link.ts';
import { CONTACT_MS } from '../views-contact.ts';
import { Connections } from './Connections.tsx';
import { FailureNotice, Notice } from './Notice.tsx';
import { ProviderBadge } from './ProviderBadge.tsx';
import { SessionCard } from './SessionCard.tsx';

interface CardProps {
  readonly now: number;
  readonly selected: string | undefined;
  readonly onSelect: (ref: string) => void;
}

function Section({ title, count, hint, children }: { title: string; count: number; hint?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2">
      <div className="flex items-baseline gap-2">
        <h2 className="text-xs font-semibold tracking-[0.12em] text-zinc-400 uppercase">{title}</h2>
        <span className="text-xs text-zinc-500 tabular-nums">{count}</span>
        {hint !== undefined && <span className="ml-auto truncate text-xs text-zinc-600">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

function Cards({ sessions, now, selected, onSelect, empty }: CardProps & { sessions: readonly SessionView[]; empty: string }) {
  if (sessions.length === 0) return <p className="rounded-lg border border-dashed border-zinc-800 px-4 py-3 text-sm text-zinc-500">{empty}</p>;
  return (
    <ul className="grid grid-cols-1 gap-2 xl:grid-cols-2">
      {sessions.map((s) => (
        <li key={s.session_ref}>
          <SessionCard session={s} now={now} selected={s.session_ref === selected} onSelect={() => onSelect(s.session_ref)} />
        </li>
      ))}
    </ul>
  );
}

function UnmonitoredCards({ items }: { items: readonly Unmonitored[] }) {
  if (items.length === 0) {
    return <p className="rounded-lg border border-dashed border-zinc-800 px-4 py-3 text-sm text-zinc-500">Every agent process counted on your devices has a monitored session.</p>;
  }
  return (
    <ul className="grid grid-cols-1 gap-2 xl:grid-cols-2">
      {items.map((u) => (
        <li key={`${u.reporterId}${u.provider}`} className="flex items-start gap-3 rounded-lg border border-dashed border-zinc-700 bg-zinc-900/40 px-4 py-3">
          <ProviderBadge provider={u.provider} />
          <div className="min-w-0 text-sm">
            <div className="font-semibold text-zinc-100">
              {u.count} {PROVIDER_LABEL[u.provider]} {u.count === 1 ? 'process' : 'processes'} not monitored
            </div>
            <div className="text-xs text-zinc-400">{u.device ?? 'This computer'}</div>
            <div className="mt-1.5 text-xs text-zinc-500">
              More agent processes run here than A2A has open sessions for: sessions started before the hooks were installed, in a folder
              without them, or that have not sent an event yet. A2A cannot tell which process this is or what it does.
            </div>
            {u.provider === 'codex' && (
              <div className="mt-1.5 text-xs text-amber-200/80">
                Codex runs A2A's hooks only after they are trusted: in the Codex app open Settings &gt; Hooks, or type /hooks in the Codex CLI, trust
                the A2A entries and start a new session. An administrator can install them for everyone without this step:{' '}
                <span className="font-mono">a2a.js hooks install --codex --managed --yes</span>.
              </div>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Tile({ id, value, tone }: { id: keyof OverviewCounts; value: number | undefined; tone: string }) {
  const definition = COUNTER_DEFINITION[id];
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 px-4 py-3" title={definition.text}>
      <div className="text-xs font-medium text-zinc-400">{definition.label}</div>
      <div className={`mt-1 text-3xl font-semibold tabular-nums ${tone}`} data-testid={`overview-${id}`}>
        {value === undefined ? '–' : value}
      </div>
      <div className="mt-1 text-[11px] leading-snug text-zinc-500">{definition.text}</div>
    </div>
  );
}

const ready = <T,>(value: Loadable<T>) => (value.state === 'ready' ? value.value : undefined);

export function OverviewView({ sessions, devices, ...cards }: CardProps & { sessions: Loadable<{ readonly sessions: readonly SessionView[] }>; devices: Loadable<readonly DeviceHealth[]> }) {
  if (sessions.state === 'loading') return <Notice title="Loading sessions…" />;
  if (sessions.state === 'failed') return <FailureNotice failure={sessions.failure} />;
  const all = sessions.value.sessions;
  const counts = overviewCounts(all, ready(devices), cards.now);
  const groups = liveGroups(all, cards.now);
  const recent = [...all].sort((a, b) => (a.last_event_at < b.last_event_at ? 1 : -1)).slice(0, 4);
  return (
    <div className="space-y-6">
      <section aria-label="Overview counts" className="grid grid-cols-[repeat(auto-fit,minmax(10.5rem,1fr))] gap-3">
        <Tile id="detected" value={counts.detected} tone="text-cyan-200" />
        <Tile id="monitored" value={counts.monitored} tone="text-zinc-50" />
        <Tile id="working" value={counts.working} tone="text-sky-200" />
        <Tile id="waiting" value={counts.waiting} tone="text-emerald-200" />
        <Tile id="approval" value={counts.approval} tone="text-amber-200" />
        <Tile id="troubled" value={counts.troubled} tone="text-violet-200" />
        <Tile id="recentlyEnded" value={counts.recentlyEnded} tone="text-zinc-300" />
      </section>
      {all.length === 0 && (
        <Notice
          title="No sessions yet"
          detail="Only sessions that load the A2A hooks report here. On your computer, run node a2a.js status: it shows which sessions the hooks cover and whether events were lost. Then start a new session."
        />
      )}
      <Section title="Needs your attention" count={groups.attention.length}>
        <Cards sessions={groups.attention} empty="Nothing is waiting for a permission decision or failed." {...cards} />
      </Section>
      <Section title="Recently active" count={recent.length} hint="Latest events first">
        <Cards sessions={recent} empty="No activity observed yet." {...cards} />
      </Section>
    </div>
  );
}

export interface LiveFilters {
  readonly provider: Provider | undefined;
  readonly device: string | undefined;
  readonly person: string | undefined;
  readonly project: string | undefined;
}

export function LiveView({
  sessions,
  devices,
  filters,
  ...cards
}: CardProps & { sessions: Loadable<{ readonly sessions: readonly SessionView[] }>; devices: Loadable<readonly DeviceHealth[]>; filters: LiveFilters }) {
  if (sessions.state === 'loading') return <Notice title="Loading sessions…" />;
  if (sessions.state === 'failed') return <FailureNotice failure={sessions.failure} />;
  const shown = sessions.value.sessions.filter(
    (s) =>
      (filters.provider === undefined || s.provider === filters.provider) &&
      (filters.device === undefined || s.device === filters.device) &&
      (filters.person === undefined || s.owner === filters.person) &&
      (filters.project === undefined || s.repository === filters.project),
  );
  const groups = liveGroups(shown, cards.now);
  const extra = unmonitored(ready(devices) ?? [], cards.now).filter((u) => (filters.provider === undefined || u.provider === filters.provider) && (filters.device === undefined || u.device === filters.device));
  return (
    <div className="space-y-6">
      <Section title="Needs your attention" count={groups.attention.length}>
        <Cards sessions={groups.attention} empty="Nothing is waiting for a permission decision or failed." {...cards} />
      </Section>
      <Section title="Working now" count={groups.working.length}>
        <Cards sessions={groups.working} empty="No agent is in a turn." {...cards} />
      </Section>
      <Section title="Idle or awaiting input" count={groups.waiting.length}>
        <Cards sessions={groups.waiting} empty="No open agent is waiting for you." {...cards} />
      </Section>
      <Section title="Detected but unmonitored" count={extra.reduce((n, u) => n + u.count, 0)} hint="From process counts on your devices">
        {devices.state === 'failed' ? <p className="text-sm text-zinc-500">Device information is unavailable right now.</p> : <UnmonitoredCards items={extra} />}
      </Section>
      <Section title="Disconnected or uncertain" count={groups.uncertain.length} hint="Lost contact, or no event for 10 minutes while working">
        <Cards sessions={groups.uncertain} empty="Every monitored session is in contact." {...cards} />
      </Section>
      <Section title="Recently ended" count={groups.ended.length} hint="Last 24 hours">
        <Cards sessions={groups.ended.slice(0, 10)} empty="No session ended in the last 24 hours." {...cards} />
      </Section>
    </div>
  );
}

export function DevicesView({ devices, now }: { devices: Loadable<readonly DeviceHealth[]>; now: number }) {
  if (devices.state === 'loading') return <Notice title="Loading devices…" />;
  if (devices.state === 'failed') return <FailureNotice failure={devices.failure} />;
  if (devices.value.length === 0) {
    return <Notice title="No devices yet" detail="A device appears once its reporter has contacted the server. Set one up with a2a.js setup (see the release notes)." />;
  }
  return (
    <div className="space-y-3">
      <p className="max-w-4xl text-xs text-zinc-500">
        <strong className="font-medium text-zinc-400">Running</strong> counts every agent program on the device, monitored or not, once a minute.{' '}
        <strong className="font-medium text-zinc-400">Monitored</strong> counts its sessions that report through A2A and are not Ended. They differ when agents run
        without hooks, or when a session was closed without reporting its end. Events made while a reporter is stopped are lost; run{' '}
        <span className="font-mono text-zinc-400">node a2a.js status</span> on the device for hook coverage, delivery and lost events.
      </p>
      <ul className="grid grid-cols-1 gap-3 xl:grid-cols-2">
      {devices.value.map((d) => {
        const contact = d.last_seen_at !== null && now - Date.parse(d.last_seen_at) < CONTACT_MS;
        const counted = d.processes_at !== null && now - Date.parse(d.processes_at) <= 180_000;
        return (
          <li key={d.reporter_id} aria-label={`Device ${d.device ?? 'this computer'}`} className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold text-zinc-50">{d.device ?? 'This computer'}</span>
              <span className={`inline-flex items-center gap-2 text-xs ${contact ? 'text-emerald-300' : 'text-violet-300'}`}>
                <span aria-hidden="true" className={`size-2 rounded-full ${contact ? 'bg-emerald-400' : 'bg-violet-400'}`} />
                {contact ? 'Reporter in contact' : 'Reporter not heard from'}
              </span>
            </div>
            <dl className="mt-3 grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1.5 text-xs">
              <dt className="text-zinc-500">Last contact</dt>
              <dd className="text-zinc-300 tabular-nums">{d.last_seen_at === null ? 'Never' : `${elapsedSince(d.last_seen_at, now)} ago`}</dd>
              {(['claude-code', 'codex'] as const).map((p) => {
                const processes = p === 'claude-code' ? d.claude_code_processes : d.codex_processes;
                const monitored = p === 'claude-code' ? d.claude_code_monitored : d.codex_monitored;
                return [
                  <dt key={`${p}t`} className="text-zinc-500">
                    {PROVIDER_LABEL[p]}
                  </dt>,
                  <dd key={`${p}d`} className="text-zinc-300">
                    {counted && processes !== null ? `${processes} running, ${monitored} monitored` : `${monitored} monitored; process count not available`}
                    {counted && processes !== null && monitored > processes && (
                      <span className="block text-amber-200/80">
                        {monitored - processes} monitored {monitored - processes === 1 ? 'session has' : 'sessions have'} no running process: closed without reporting an end
                        {p === 'claude-code' ? ' before A2A could see its process' : ''}.
                      </span>
                    )}
                  </dd>,
                ];
              })}
            </dl>
          </li>
        );
      })}
      </ul>
    </div>
  );
}

const PERSONAL_SUPPORT: readonly (readonly [string, string, string])[] = [
  ['Claude Code (terminal)', 'Prompts and each turn\'s final reply', 'Verified with real sessions'],
  ['Claude Code in the Claude desktop app', 'Same hooks as the terminal', 'Expected; not verified yet'],
  ['Codex (terminal)', 'Prompts and each turn\'s final reply, once you trust the A2A hooks in Codex (/hooks)', 'Verified in a test folder'],
  ['Codex desktop app', 'Uses Codex hooks; trust them in Settings > Hooks', 'Not verified'],
];

/**
 * Personal history (Level 2, D-053) lives on each person's own computer and never reaches this server, so this page
 * cannot show it or know whether it is recording; it hands over to the local viewer instead (D-054).
 */
export function PersonalView() {
  return (
    <div className="max-w-3xl space-y-6 text-sm text-zinc-300">
      <section aria-labelledby="personal-heading" className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
        <h2 id="personal-heading" className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Personal history on your computer
        </h2>
        <p className="mt-2">
          Optional and off by default. When you turn it on for a device, it keeps your exact prompts and each turn's final agent reply there,
          encrypted: each session&apos;s current task and summary, names you can change, search with filters and bookmarks, activity
          analytics, token usage (when you turn the agents&apos; usage export on) and desktop notifications. It is never sent to this server or
          your team, so it never appears on this page, and this page cannot tell whether it is recording.
        </p>
        <p className="mt-3 flex flex-wrap items-center gap-3">
          <a
            href={PERSONAL_VIEWER}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-md border border-cyan-400/40 bg-cyan-400/10 px-3 py-1.5 text-sm font-medium text-cyan-100 hover:border-cyan-300/80"
          >
            Open personal history
          </a>
          <span className="text-xs text-zinc-500">
            Works on the computer where your agents run. The first time after A2A starts, unlock it with &quot;personal open&quot; below; after that
            this button and each session&apos;s &quot;Open conversation&quot; link open it directly.
          </span>
        </p>
        <p className="mt-3 text-zinc-400">On the computer where your agents run, in the A2A folder:</p>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
          <dt className="font-mono text-cyan-200">node reporter/dist/src/a2a.js personal open</dt>
          <dd className="text-zinc-400">Opens your history in the browser: conversations, search, recording switch, export and deletion.</dd>
          <dt className="font-mono text-cyan-200">… personal on --yes</dt>
          <dd className="text-zinc-400">Turns it on (shows what is kept first, without --yes).</dd>
          <dt className="font-mono text-cyan-200">… personal status</dt>
          <dd className="text-zinc-400">Whether it is recording, and how much is kept.</dd>
          <dt className="font-mono text-cyan-200">… personal off</dt>
          <dd className="text-zinc-400">Stops recording; what was kept stays until you delete it.</dd>
          <dt className="font-mono text-cyan-200">… personal delete --all --yes</dt>
          <dd className="text-zinc-400">Deletes all of it, and its key.</dd>
          <dt className="font-mono text-cyan-200">… notify on</dt>
          <dd className="text-zinc-400">Desktop notifications (approval, turn end, failures); never with conversation text.</dd>
          <dt className="font-mono text-cyan-200">… usage enable</dt>
          <dd className="text-zinc-400">Shows how to send the agents&apos; own token counts to A2A on this computer (add --yes to apply).</dd>
        </dl>
      </section>
      <section aria-labelledby="personal-support" className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
        <h2 id="personal-support" className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Where it records
        </h2>
        <table className="mt-2 w-full text-left text-xs">
          <thead className="text-zinc-500">
            <tr>
              <th className="py-1 pr-3 font-medium">Agent</th>
              <th className="py-1 pr-3 font-medium">What is kept</th>
              <th className="py-1 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {PERSONAL_SUPPORT.map(([agent, kept, status]) => (
              <tr key={agent} className="border-t border-zinc-800">
                <td className="py-1.5 pr-3 text-zinc-200">{agent}</td>
                <td className="py-1.5 pr-3 text-zinc-400">{kept}</td>
                <td className="py-1.5 text-zinc-400">{status}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-zinc-500">Not kept: tool output, intermediate messages, sub-agent replies. A2A does not mask secrets you paste into prompts.</p>
      </section>
    </div>
  );
}

export function SettingsView({ account, devices, now }: { account: ReactNode; devices?: Loadable<readonly DeviceHealth[]>; now?: number }) {
  return (
    <div className="max-w-3xl space-y-6 text-sm text-zinc-300">
      {devices !== undefined && <Connections devices={devices} now={now ?? Date.now()} />}
      {account !== undefined && (
        <section aria-label="Account and team" className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-4">
          <h2 className="mb-3 text-xs font-semibold tracking-[0.12em] text-zinc-400 uppercase">Account and team</h2>
          {account}
        </section>
      )}
      <section aria-label="What A2A records" className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-4">
        <h2 className="mb-2 text-xs font-semibold tracking-[0.12em] text-zinc-400 uppercase">What A2A records</h2>
        <ul className="list-disc space-y-1 pl-5 text-zinc-400">
          <li>Lifecycle events with their times: session opened, instruction sent, tool started or finished, permission asked, turn ended, session ended.</li>
          <li>For tool events, only a category (reading, searching, editing, writing, terminal command, web, sub-agent, other), decided on your computer.</li>
          <li>How many Claude Code and Codex processes run on each device, every minute. Counts only.</li>
          <li>That a monitored Claude Code session's process exited without reporting an end (process IDs stay on your computer).</li>
          <li>Folder and branch labels you chose, and names you give sessions.</li>
        </ul>
        <p className="mt-2 text-zinc-500">The server never receives prompts, responses, commands, tool arguments, file contents, paths or secrets. A2A observes only: it cannot send prompts, approve requests or stop agents.</p>
        <p className="mt-2 text-zinc-500">Activity categories, process counts and session names are shown to you only, never to teammates.</p>
      </section>
      <p className="text-zinc-500">
        Your own prompts and agent replies can be kept on your computer, never here: see Personal history.
      </p>
    </div>
  );
}
