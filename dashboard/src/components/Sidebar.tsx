import type { Loadable } from '../data.ts';
import { formatClock } from '../format.ts';

/** Navigation and connection status. `sessions` is the state of the session list. */
export function Sidebar({ sessions }: { sessions: Loadable<unknown> }) {
  const connection =
    sessions.state === 'ready'
      ? { dot: 'bg-emerald-400', label: 'Connected', detail: `Updated ${formatClock(new Date(sessions.updatedAt).toISOString())}` }
      : sessions.state === 'loading'
        ? { dot: 'bg-zinc-500', label: 'Connecting…', detail: 'Refreshes every 2 seconds' }
        : sessions.failure.kind === 'disconnected'
          ? { dot: 'bg-red-400', label: 'Disconnected', detail: 'Retrying every 2 seconds' }
          : { dot: 'bg-amber-400', label: sessions.failure.code === 'unauthorized' ? 'Not authorized' : 'Server error', detail: 'Retrying every 2 seconds' };
  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950">
      <div className="px-4 py-4">
        <div className="text-base font-semibold tracking-tight text-zinc-100">A2A</div>
        <div className="text-xs text-zinc-500">Agent control plane</div>
      </div>
      <nav aria-label="Main" className="px-2">
        <a href="#sessions" aria-current="page" className="block rounded-md bg-zinc-800/70 px-2.5 py-1.5 text-sm font-medium text-zinc-100">
          Sessions
        </a>
      </nav>
      <div role="status" aria-label="Connection" className="mt-auto border-t border-zinc-800 px-4 py-4 text-xs">
        <div className="text-zinc-500">A2A server</div>
        <div className="mt-0.5 flex items-center gap-2 text-zinc-200">
          <span aria-hidden="true" className={`inline-block size-2 rounded-full ${connection.dot}`} />
          {connection.label}
        </div>
        <div className="text-zinc-500 tabular-nums">{connection.detail}</div>
      </div>
    </aside>
  );
}
