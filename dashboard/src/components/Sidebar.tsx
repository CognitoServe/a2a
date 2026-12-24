import type { DeviceHealth } from '../api/types.ts';
import type { Loadable } from '../data.ts';
import { elapsedSince, formatClock } from '../format.ts';
import { CONTACT_MS } from '../views-contact.ts';
import { Icon } from './ui.tsx';

export const VIEWS = ['overview', 'live', 'team', 'history', 'personal', 'devices', 'settings'] as const;
export type View = (typeof VIEWS)[number];

export const VIEW_LABEL: Readonly<Record<View, string>> = {
  overview: 'Overview',
  live: 'Live agents',
  team: 'Team',
  history: 'Activity history',
  personal: 'Personal history',
  devices: 'Devices and connections',
  settings: 'Settings',
};

/** The first view of the second group: what is yours, after what agents do. */
const GROUP_START: View = 'personal';

/** Two agents, one observed line between them. */
export function Mark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="size-6 shrink-0 text-ink">
      <circle cx="6.5" cy="12" r="3.75" />
      <circle cx="17.5" cy="12" r="3.75" fill="currentColor" />
      <path d="M10.25 12h3.5" />
    </svg>
  );
}

function Health({ dot, title, state, detail }: { dot: string; title: string; state: string; detail: string | undefined }) {
  return (
    <div className="grid grid-cols-[auto_1fr] gap-x-2.5">
      <span aria-hidden="true" className={`mt-[0.3125rem] size-2 rounded-full ${dot}`} />
      <div>
        <div className="text-faint">{title}</div>
        <div className="font-medium text-body">{state}</div>
        {detail !== undefined && <div className="text-faint tabular-nums max-md:hidden">{detail}</div>}
      </div>
    </div>
  );
}

/** Navigation, and system health: the server connection and how many of your reporters are in contact. */
export function Sidebar({
  sessions,
  devices,
  view,
  onView,
  attention,
  now,
  teamNews = 0,
  hidden = [],
}: {
  sessions: Loadable<unknown>;
  devices?: Loadable<readonly DeviceHealth[]>;
  view?: View;
  onView?: (view: View) => void;
  attention?: number;
  now?: number;
  /** Handoffs, notes and overlaps the person has not seen. */
  teamNews?: number;
  /** Views that do not exist here (Team, without a workspace). */
  hidden?: readonly View[];
}) {
  const connection =
    sessions.state === 'ready'
      ? { dot: 'bg-turn', label: 'Connected', detail: `Updated ${formatClock(new Date(sessions.updatedAt).toISOString())}` }
      : sessions.state === 'loading'
        ? { dot: 'bg-ended', label: 'Connecting…', detail: 'Refreshes automatically' }
        : sessions.failure.kind === 'disconnected'
          ? { dot: 'bg-failed', label: 'Disconnected', detail: 'Retrying automatically' }
          : { dot: 'bg-approval', label: sessions.failure.code === 'unauthorized' ? 'Not authorized' : 'Server error', detail: 'Retrying automatically' };
  const time = now ?? Date.now();
  const reporters = devices?.state === 'ready' ? devices.value : undefined;
  const inContact = reporters?.filter((d) => d.last_seen_at !== null && time - Date.parse(d.last_seen_at) < CONTACT_MS).length;
  const newest = reporters?.map((d) => d.last_seen_at).filter((t): t is string => t !== null).sort().at(-1);
  // On narrow screens the same parts lie in rows above the content, and the navigation scrolls sideways.
  return (
    <aside className="flex w-full shrink-0 flex-col border-line bg-surface max-md:border-b md:w-60 md:overflow-y-auto md:border-r">
      <div className="flex items-center gap-2.5 px-5 pt-4 pb-3 md:h-[4.75rem] md:py-0">
        <Mark />
        <span className="font-display text-heading font-semibold tracking-tight text-ink">A2A</span>
      </div>
      <nav aria-label="Main" className="flex gap-1 px-3 max-md:overflow-x-auto max-md:pb-2 md:flex-col md:gap-0.5">
        {VIEWS.filter((v) => !hidden.includes(v)).map((v) => {
          const current = (view ?? 'history') === v;
          return (
            <button
              key={v}
              type="button"
              aria-current={current ? 'page' : undefined}
              onClick={() => onView?.(v)}
              className={`flex shrink-0 items-center gap-2.5 rounded-control px-2.5 py-2 text-left text-base whitespace-nowrap -outline-offset-2 transition-colors ${v === GROUP_START ? 'md:mt-5' : ''} ${
                current ? 'bg-control font-semibold text-ink shadow-panel' : 'text-muted hover:bg-raised hover:text-body'
              }`}
            >
              <Icon name={v} className={current ? 'text-ink' : 'text-faint'} />
              {VIEW_LABEL[v]}
              {v === 'team' && teamNews > 0 && (
                <span className="ml-auto min-w-5 rounded-full bg-line-strong px-1.5 text-center text-meta font-semibold text-ink tabular-nums" aria-label={`${teamNews} new`}>
                  {teamNews}
                </span>
              )}
              {v === 'live' && (attention ?? 0) > 0 && (
                <span className="ml-auto min-w-5 rounded-full bg-approval px-1.5 text-center text-meta font-semibold text-canvas tabular-nums" aria-label={`${attention} need attention`}>
                  {attention}
                </span>
              )}
            </button>
          );
        })}
      </nav>
      <div role="status" aria-label="Connection" className="flex gap-x-8 gap-y-4 border-t border-line px-5 py-3 text-meta md:mt-auto md:flex-col md:py-5">
        <Health dot={connection.dot} title="A2A server" state={connection.label} detail={connection.detail} />
        {reporters !== undefined && (
          <Health
            dot={reporters.length === 0 ? 'bg-ended' : inContact === reporters.length ? 'bg-turn' : 'bg-lost'}
            title="Your reporters"
            state={reporters.length === 0 ? 'None set up' : `${inContact} of ${reporters.length} in contact`}
            detail={newest === undefined ? undefined : `Last heard ${elapsedSince(newest, time)} ago`}
          />
        )}
      </div>
    </aside>
  );
}
