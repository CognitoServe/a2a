import type { SessionView } from '../api/types.ts';
import { describeActivity, elapsedSince, formatDateTime, formatWhen, sessionTitle, shortRef, STATUS_TONE, UNCONFIRMED_TEXT, unconfirmedFor } from '../format.ts';
import { ProviderBadge } from './ProviderBadge.tsx';
import { StatusLabel } from './StatusDot.tsx';

/**
 * One session at a glance: who and what it is (provider, the owner's name for it or its folder label, device),
 * its status, what was last observed and how recently. The session reference stays available but secondary.
 */
export function SessionCard({ session, now, selected, onSelect }: { session: SessionView; now: number; selected: boolean; onSelect: () => void }) {
  const silent = unconfirmedFor(session, now);
  const context = [session.owner, session.device, session.name !== null ? session.repository : null].filter((part): part is string => part !== null);
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`Session ${shortRef(session.session_ref)}`}
      onClick={onSelect}
      className={`group w-full rounded-lg border border-l-2 bg-zinc-900/80 px-4 py-3 text-left shadow-[0_1px_0_0_rgb(255_255_255/0.03)_inset] transition-colors ${STATUS_TONE[session.status].accent} ${
        selected ? 'border-cyan-300/60 bg-zinc-800/70' : 'border-zinc-800 hover:border-zinc-700 hover:bg-zinc-900'
      }`}
    >
      <div className="flex items-start gap-3">
        <ProviderBadge provider={session.provider} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-3">
            <span className="truncate text-sm font-semibold text-zinc-50" title={sessionTitle(session)}>
              {sessionTitle(session)}
              {session.name !== null && <span className="sr-only"> (your name for this session)</span>}
            </span>
            <span className="shrink-0">
              <StatusLabel status={session.status} />
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-3 text-xs text-zinc-400">
            <span className="truncate">
              {context.length > 0 ? context.join(' · ') : 'This computer'}
              {session.branch !== null && <span className="font-mono text-zinc-500"> · {session.branch}</span>}
            </span>
            <span className="shrink-0 tabular-nums" title="Time in the current status">
              for {elapsedSince(session.status_since, now)}
            </span>
          </div>
        </div>
      </div>
      <div className={`mt-2.5 truncate text-sm ${STATUS_TONE[session.status].text}`} title="Last observed activity">
        {describeActivity(session)}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
        <span className="tabular-nums">Last event {elapsedSince(session.last_event_at, now)} ago</span>
        <span className="tabular-nums" title={formatDateTime(session.first_event_at)}>
          {session.start_missing ? 'First event' : 'Started'} {formatWhen(session.first_event_at, now)}
        </span>
        <span className="tabular-nums">{session.event_count} {session.event_count === 1 ? 'event' : 'events'}</span>
        <span className="font-mono text-zinc-600">{shortRef(session.session_ref)}</span>
        {session.start_missing && <span className="rounded border border-zinc-700 px-1.5 py-px text-zinc-400">Start not observed</span>}
      </div>
      {silent !== undefined && <div className="mt-1 text-xs text-amber-200/80">{UNCONFIRMED_TEXT(silent, session.status)}</div>}
    </button>
  );
}
