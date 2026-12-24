import type { CSSProperties, ReactNode } from 'react';

import type { DeviceHealth, Provider, SessionStatus, SessionView } from '../api/types.ts';
import type { Loadable } from '../data.ts';
import { PROVIDER_LABEL, STATUS_TONE } from '../format.ts';
import { PERSONAL_VIEWER } from '../personal-link.ts';
import { COUNTER_DEFINITION, headline, liveGroups, overviewCounts, unmonitored, type OverviewCounts, type Unmonitored } from '../views.ts';
import { FailureNotice, Notice } from './Notice.tsx';
import { ProviderBadge } from './ProviderBadge.tsx';
import { SessionCards, SessionRows } from './SessionCard.tsx';
import { StatusGlyph } from './Status.tsx';
import { CAUTION, Icon, Panel, Section } from './ui.tsx';

interface CardProps {
  readonly now: number;
  readonly selected: string | undefined;
  readonly onSelect: (ref: string) => void;
}

const ready = <T,>(value: Loadable<T>) => (value.state === 'ready' ? value.value : undefined);

export const NO_SESSIONS = {
  title: 'No sessions yet',
  detail: 'Sessions appear here once an agent on one of your computers is connected. Open the A2A app there: it shows whether your agents are connected. Then start a new session.',
} as const;

/** The four counters about what agents are doing now, each with the state whose glyph it carries. */
const NOW_COUNTERS: readonly (readonly [keyof OverviewCounts, SessionStatus])[] = [
  ['approval', 'needs_approval'],
  ['working', 'working'],
  ['waiting', 'your_turn'],
  ['troubled', 'lost_contact'],
];
const CONTEXT_COUNTERS = ['detected', 'monitored', 'recentlyEnded'] as const satisfies readonly (keyof OverviewCounts)[];

/** The page's answer to "do I need to do anything?": one sentence, lit in the colour of the state it is about, over its counts. */
function Summary({ sessions, counts, now }: { sessions: readonly SessionView[]; counts: OverviewCounts; now: number }) {
  const { tone, text, detail } = headline(sessions, now);
  return (
    <section aria-label="Overview counts" className="panel-lit @container" style={{ '--lit': STATUS_TONE[tone].lit } as CSSProperties}>
      <div className="px-6 pt-6 pb-5">
        <p className="font-display text-figure font-semibold tracking-tight text-balance text-ink">{text}</p>
        {detail !== undefined && <p className="mt-1 text-base text-muted">{detail}</p>}
      </div>
      <dl className="grid grid-cols-2 border-t border-line @4xl:grid-cols-4">
        {NOW_COUNTERS.map(([id, status]) => {
          const value = counts[id];
          return (
            <div key={id} title={COUNTER_DEFINITION[id].text} className="border-line px-6 py-4 odd:border-r @4xl:not-last:border-r @max-4xl:nth-[n+3]:border-t">
              <dt className={`flex items-center gap-2 text-base ${value === 0 ? 'text-faint' : 'text-body'}`}>
                <StatusGlyph status={status} className={value === 0 ? 'opacity-45' : ''} />
                {COUNTER_DEFINITION[id].label}
              </dt>
              <dd className={`mt-1 font-display text-figure font-semibold tabular-nums ${value === 0 ? 'text-faint' : 'text-ink'}`} data-testid={`overview-${id}`}>
                {value}
              </dd>
            </div>
          );
        })}
      </dl>
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 border-t border-line px-6 py-3 text-base text-muted">
        {CONTEXT_COUNTERS.map((id) => (
          <span key={id} title={COUNTER_DEFINITION[id].text}>
            {COUNTER_DEFINITION[id].label}{' '}
            <span className="font-semibold text-body tabular-nums" data-testid={`overview-${id}`}>
              {counts[id] ?? '–'}
            </span>
          </span>
        ))}
        <details className="group open:basis-full sm:ml-auto">
          <summary className="w-fit rounded-sm text-faint hover:text-body">What these count</summary>
          <dl className="grid gap-x-6 gap-y-1.5 pt-2 pb-1 sm:grid-cols-[auto_1fr]">
            {[...NOW_COUNTERS.map(([id]) => id), ...CONTEXT_COUNTERS].map((id) => (
              <div key={id} className="contents">
                <dt className="text-body">{COUNTER_DEFINITION[id].label}</dt>
                <dd>{COUNTER_DEFINITION[id].text}</dd>
              </div>
            ))}
          </dl>
        </details>
      </div>
    </section>
  );
}

/** Sessions in "Recently active", beside those already shown as needing attention. */
const RECENT = 6;

export function OverviewView({ sessions, devices, ...cards }: CardProps & { sessions: Loadable<{ readonly sessions: readonly SessionView[] }>; devices: Loadable<readonly DeviceHealth[]> }) {
  if (sessions.state === 'loading') return <Notice title="Loading sessions…" />;
  if (sessions.state === 'failed') return <FailureNotice failure={sessions.failure} />;
  const all = sessions.value.sessions;
  const { attention } = liveGroups(all, cards.now);
  const recent = all
    .filter((s) => !attention.includes(s))
    .sort((a, b) => (a.last_event_at < b.last_event_at ? 1 : -1))
    .slice(0, RECENT);
  return (
    <div className="space-y-8">
      <Summary sessions={all} counts={overviewCounts(all, ready(devices), cards.now)} now={cards.now} />
      {all.length === 0 && <Notice {...NO_SESSIONS} />}
      {attention.length > 0 && (
        <Section title="Needs your attention" count={attention.length}>
          <SessionCards sessions={attention} {...cards} />
        </Section>
      )}
      {recent.length > 0 && (
        <Section title="Recently active" hint="Latest events first">
          <SessionRows sessions={recent} {...cards} />
        </Section>
      )}
    </div>
  );
}

function UnmonitoredList({ items }: { items: readonly Unmonitored[] }) {
  return (
    <div className="panel">
      <ul className="divide-y divide-line">
        {items.map((u) => (
          <li key={`${u.reporterId}${u.provider}`} className="flex items-start gap-3 px-4 py-3">
            <ProviderBadge provider={u.provider} />
            <div className="min-w-0">
              <div className="text-title font-semibold text-ink">
                {u.count} {PROVIDER_LABEL[u.provider]} {u.count === 1 ? 'process' : 'processes'} not monitored
              </div>
              <div className="text-meta text-muted">{u.device ?? 'This computer'}</div>
              {u.provider === 'codex' && (
                <p className={`mt-2.5 max-w-3xl ${CAUTION}`}>
                  Codex runs A2A&apos;s hooks only after they are trusted: in the Codex app open Settings &gt; Hooks, or type /hooks in the Codex CLI, trust the A2A entries and start a new session. An administrator can install them for
                  everyone without this step: <span className="font-mono text-meta">a2a.js hooks install --codex --managed --yes</span>.
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
      <p className="max-w-3xl border-t border-line px-4 py-3 text-meta text-pretty text-faint">
        More agent processes run here than A2A has open sessions for: sessions started before the hooks were installed, in a folder without them, or that have not sent an event yet. A2A cannot tell which process this is or what it does.
      </p>
    </div>
  );
}

export interface LiveFilters {
  readonly provider: Provider | undefined;
  readonly device: string | undefined;
  readonly person: string | undefined;
  readonly project: string | undefined;
}

/** Ended sessions listed under "Recently ended". */
const ENDED = 10;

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
  // Cards for what is happening now or needs someone; rows for what can wait.
  const section = (title: string, group: readonly SessionView[], empty: string, List: typeof SessionCards, hint?: string) => (
    <Section title={title} count={group.length} empty={group.length === 0 ? empty : undefined} {...(hint === undefined ? {} : { hint })}>
      <List sessions={group} {...cards} />
    </Section>
  );
  return (
    <div className="space-y-8">
      {section('Needs your attention', groups.attention, 'Nothing is waiting for a permission decision or failed.', SessionCards)}
      {section('Working now', groups.working, 'No agent is in a turn.', SessionCards)}
      {section('Idle or awaiting input', groups.waiting, 'No open agent is waiting for you.', SessionRows)}
      {section('Disconnected or uncertain', groups.uncertain, 'Every monitored session is in contact.', SessionRows, 'Lost contact, or no event for 10 minutes while working')}
      <Section
        title="Detected but unmonitored"
        count={extra.reduce((n, u) => n + u.count, 0)}
        hint="From process counts on your devices"
        empty={devices.state === 'failed' ? 'Device information is unavailable right now.' : extra.length === 0 ? 'Every agent process counted on your devices has a monitored session.' : undefined}
      >
        <UnmonitoredList items={extra} />
      </Section>
      {section('Recently ended', groups.ended.slice(0, ENDED), 'No session ended in the last 24 hours.', SessionRows, 'Last 24 hours')}
    </div>
  );
}

const PERSONAL_SUPPORT: readonly (readonly [string, string, string])[] = [
  ['Claude Code (terminal)', 'Prompts and each turn\'s final reply', 'Verified with real sessions'],
  ['Claude Code in the Claude desktop app', 'Same hooks as the terminal', 'Expected; not verified yet'],
  ['Codex (terminal)', 'Prompts and each turn\'s final reply, once you trust the A2A hooks in Codex (/hooks)', 'Verified in a test folder'],
  ['Codex desktop app', 'Uses Codex hooks; trust them in Settings > Hooks', 'Not verified'],
  ['Antigravity (app and terminal)', 'Prompts and the model. Antigravity does not give A2A its replies or token counts', 'Tested with its documented messages; not yet with a real session'],
];

const PERSONAL_COMMANDS: readonly (readonly [string, string])[] = [
  ['node reporter/dist/src/a2a.js personal open', 'Opens your history in the browser: conversations, search, recording switch, export and deletion.'],
  ['… personal on --yes', 'Turns it on (shows what is kept first, without --yes).'],
  ['… personal status', 'Whether it is recording, and how much is kept.'],
  ['… personal off', 'Stops recording; what was kept stays until you delete it.'],
  ['… personal delete --all --yes', 'Deletes all of it, and its key.'],
  ['… notify on', 'Desktop notifications (approval, turn end, failures); never with conversation text.'],
  ['… usage enable', 'Shows how to send the agents\' own token counts to A2A on this computer (add --yes to apply).'],
];

/**
 * Personal history (Level 2, D-053) lives on each person's own computer and never reaches this server, so this page
 * cannot show it or know whether it is recording; it hands over to the local viewer instead (D-054).
 */
export function PersonalView() {
  return (
    <div className="max-w-4xl space-y-5">
      <section aria-labelledby="personal-heading" className="panel p-6">
        <h2 id="personal-heading" className="font-display text-heading font-semibold tracking-tight text-ink">
          Personal history on your computer
        </h2>
        <p className="mt-2 max-w-2xl text-title text-pretty text-body">
          Your exact prompts and each turn&apos;s final agent reply, kept encrypted on the computer where your agents run. Optional, and off until you turn it on there.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <a href={PERSONAL_VIEWER} target="_blank" rel="noopener noreferrer" className="btn-primary">
            Open personal history
            <Icon name="external" />
          </a>
          <span className="max-w-md text-meta text-muted">The first time after A2A starts, open it from the A2A app on that computer. After that, this button and each session&apos;s &quot;Open conversation&quot; link work directly.</span>
        </div>
        <p className="mt-5 max-w-2xl border-t border-line pt-4 text-base text-pretty text-muted">
          It is never sent to this server or your team, so it never appears on this page, and this page cannot tell whether it is recording. In the viewer: each session&apos;s current task and summary, names you can change, search with
          filters and bookmarks, activity analytics, token usage (when you turn the agents&apos; usage export on) and desktop notifications.
        </p>
      </section>
      <section aria-labelledby="personal-support" className="panel p-6">
        <h2 id="personal-support" className="text-title font-semibold text-ink">
          Where it records
        </h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-base">
            <thead className="text-meta text-faint">
              <tr>
                <th className="py-1.5 pr-6 font-normal">Agent</th>
                <th className="py-1.5 pr-6 font-normal">What is kept</th>
                <th className="py-1.5 font-normal">Status</th>
              </tr>
            </thead>
            <tbody>
              {PERSONAL_SUPPORT.map(([agent, kept, status]) => (
                <tr key={agent} className="border-t border-line align-top">
                  <td className="py-2.5 pr-6 text-ink">{agent}</td>
                  <td className="py-2.5 pr-6 text-muted">{kept}</td>
                  <td className="py-2.5 text-muted">{status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-meta text-faint">Not kept: tool output, intermediate messages, sub-agent replies. A2A does not mask secrets you paste into prompts.</p>
      </section>
      <details className="panel px-6 py-4">
        <summary className="rounded-sm text-title font-semibold text-ink">Without the A2A app: commands</summary>
        <p className="mt-2 text-base text-muted">The A2A app on that computer opens your history, and turns it on or off. Without the app, run these in the A2A folder:</p>
        <dl className="mt-3 divide-y divide-line">
          {PERSONAL_COMMANDS.map(([command, what]) => (
            <div key={command} className="grid gap-x-6 gap-y-0.5 py-2.5 lg:grid-cols-[24rem_1fr]">
              <dt className="font-mono text-meta text-body">{command}</dt>
              <dd className="text-base text-muted">{what}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}

export function SettingsView({ account, onDevices }: { account: ReactNode; /** Opens Devices and connections. */ onDevices: () => void }) {
  return (
    <div className="max-w-3xl space-y-5">
      <section aria-label="Connections" className="panel flex flex-wrap items-center gap-x-6 gap-y-3 p-5">
        <div className="min-w-0 flex-1">
          <h2 className="text-title font-semibold text-ink">Connections</h2>
          <p className="mt-0.5 text-base text-muted">Whether Claude Code, Codex and Antigravity are connected on each of your computers, and what to do when one is not.</p>
        </div>
        <button type="button" className="btn" onClick={onDevices}>
          See connections
        </button>
      </section>
      {account !== undefined && (
        <div role="group" aria-label="Account and team">
          {account}
        </div>
      )}
      <Panel title="What A2A records">
        <ul className="list-disc space-y-1.5 pl-5 text-base text-body marker:text-faint">
          <li>Lifecycle events with their times: session opened, instruction sent, tool started or finished, permission asked, turn ended, session ended.</li>
          <li>For tool events, only a category (reading, searching, editing, writing, terminal command, web, sub-agent, other), decided on your computer.</li>
          <li>How many Claude Code, Codex and Antigravity processes run on each device, every minute. Counts only.</li>
          <li>That a monitored Claude Code session&apos;s process exited without reporting an end (process IDs stay on your computer).</li>
          <li>Folder and branch labels you chose, and names you give sessions.</li>
          <li>In a workspace: handoffs and notes you write and share there.</li>
        </ul>
        <p className="text-base text-muted">The server never receives prompts, responses, commands, tool arguments, file contents, paths or secrets. A2A observes only: it cannot send prompts, approve requests or stop agents.</p>
        <p className="text-base text-muted">Process counts and session names are shown to you only, never to teammates. Activity categories are too, unless you choose to share them.</p>
        <p className="text-base text-muted">Your own prompts and agent replies can be kept on your computer, never here: see Personal history.</p>
      </Panel>
    </div>
  );
}
