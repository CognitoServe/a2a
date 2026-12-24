import type { DeviceHealth } from '../api/types.ts';
import type { Loadable } from '../data.ts';
import { elapsedSince, formatClock } from '../format.ts';
import { CONTACT_MS } from '../views-contact.ts';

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

/** Navigation, and system health: the server connection and how many of your reporters are in contact. */
export function Sidebar({
  sessions,
  devices,
  view,
  onView,
  attention,
  now,
  hidden = [],
}: {
  sessions: Loadable<unknown>;
  devices?: Loadable<readonly DeviceHealth[]>;
  view?: View;
  onView?: (view: View) => void;
  attention?: number;
  now?: number;
  /** Views that do not exist here (Team, without a workspace). */
  hidden?: readonly View[];
}) {
  const connection =
    sessions.state === 'ready'
      ? { dot: 'bg-emerald-400', label: 'Connected', detail: `Updated ${formatClock(new Date(sessions.updatedAt).toISOString())}` }
      : sessions.state === 'loading'
        ? { dot: 'bg-zinc-500', label: 'Connecting…', detail: 'Refreshes automatically' }
        : sessions.failure.kind === 'disconnected'
          ? { dot: 'bg-red-400', label: 'Disconnected', detail: 'Retrying automatically' }
          : { dot: 'bg-amber-400', label: sessions.failure.code === 'unauthorized' ? 'Not authorized' : 'Server error', detail: 'Retrying automatically' };
  const time = now ?? Date.now();
  const reporters = devices?.state === 'ready' ? devices.value : undefined;
  const inContact = reporters?.filter((d) => d.last_seen_at !== null && time - Date.parse(d.last_seen_at) < CONTACT_MS).length;
  const newest = reporters?.map((d) => d.last_seen_at).filter((t): t is string => t !== null).sort().at(-1);
  return (
    <aside className="flex max-h-[38vh] w-full shrink-0 flex-col overflow-y-auto border-b border-zinc-800 bg-zinc-950/80 backdrop-blur md:max-h-none md:w-60 md:border-r md:border-b-0">
      <div className="px-5 pt-5 pb-4">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="inline-block size-2.5 rounded-sm bg-cyan-300 shadow-[0_0_12px_2px_rgb(103_232_249/0.45)]" />
          <span className="text-base font-semibold tracking-[0.18em] text-zinc-50">A2A</span>
        </div>
        <div className="mt-1 text-xs text-zinc-500">Agent observability</div>
      </div>
      <nav aria-label="Main" className="space-y-0.5 px-3">
        {VIEWS.filter((v) => !hidden.includes(v)).map((v) => {
          const current = (view ?? 'history') === v;
          return (
            <button
              key={v}
              type="button"
              aria-current={current ? 'page' : undefined}
              onClick={() => onView?.(v)}
              className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm transition-colors ${
                current ? 'bg-cyan-400/10 font-medium text-cyan-100 ring-1 ring-inset ring-cyan-300/25' : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
              }`}
            >
              {VIEW_LABEL[v]}
              {v === 'live' && (attention ?? 0) > 0 && (
                <span className="rounded-full bg-amber-400/20 px-1.5 text-xs font-semibold text-amber-200 tabular-nums" aria-label={`${attention} need attention`}>
                  {attention}
                </span>
              )}
            </button>
          );
        })}
      </nav>
      <div role="status" aria-label="Connection" className="mt-auto space-y-3 border-t border-zinc-800 px-5 py-4 text-xs">
        <div>
          <div className="text-zinc-500">A2A server</div>
          <div className="mt-0.5 flex items-center gap-2 text-zinc-200">
            <span aria-hidden="true" className={`inline-block size-2 rounded-full ${connection.dot}`} />
            {connection.label}
          </div>
          <div className="text-zinc-500 tabular-nums">{connection.detail}</div>
        </div>
        {reporters !== undefined && (
          <div>
            <div className="text-zinc-500">Your reporters</div>
            <div className="mt-0.5 flex items-center gap-2 text-zinc-200">
              <span aria-hidden="true" className={`inline-block size-2 rounded-full ${reporters.length === 0 ? 'bg-zinc-500' : inContact === reporters.length ? 'bg-emerald-400' : 'bg-violet-400'}`} />
              {reporters.length === 0 ? 'None set up' : `${inContact} of ${reporters.length} in contact`}
            </div>
            {newest !== undefined && <div className="text-zinc-500 tabular-nums">Last heard {elapsedSince(newest, time)} ago</div>}
          </div>
        )}
      </div>
    </aside>
  );
}
