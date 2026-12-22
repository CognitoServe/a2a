import type { SessionView } from '../api/types.ts';
import { elapsedSince, EVENT_LABEL, formatDateTime, formatWhen, PROVIDER_LABEL, shortRef, STATUS_TONE, UNCONFIRMED_TEXT, unconfirmedFor } from '../format.ts';
import { StatusLabel } from './StatusDot.tsx';

export function SessionCard({ session, now, selected, onSelect }: { session: SessionView; now: number; selected: boolean; onSelect: () => void }) {
  const silent = unconfirmedFor(session, now);
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`Session ${shortRef(session.session_ref)}`}
      onClick={onSelect}
      className={`w-full rounded-md border border-l-2 bg-zinc-900 px-4 py-3 text-left ${STATUS_TONE[session.status].accent} ${
        selected ? 'border-zinc-400' : 'border-zinc-800 hover:border-zinc-700'
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <StatusLabel status={session.status} />
        <span className="text-xs text-zinc-400 tabular-nums" title="Time in the current status">
          for {elapsedSince(session.status_since, now)}
        </span>
      </div>
      <div className="mt-2 flex items-center justify-between gap-3">
        <span className="font-mono text-sm text-zinc-200">{shortRef(session.session_ref)}</span>
        <span className="text-xs text-zinc-400">{PROVIDER_LABEL[session.provider]}</span>
      </div>
      {session.owner !== null && (
        <div className="mt-1 truncate text-xs text-zinc-300">
          {session.owner}
          {session.device !== null && <span className="text-zinc-500"> · {session.device}</span>}
        </div>
      )}
      {session.repository !== null && (
        <div className="mt-1 truncate text-xs text-zinc-300" title={session.branch === null ? session.repository : `${session.repository} · ${session.branch}`}>
          {session.repository}
          {session.branch !== null && <span className="font-mono text-zinc-500"> · {session.branch}</span>}
        </div>
      )}
      <div className="mt-1.5 flex items-center gap-3 text-xs text-zinc-500">
        <span className="truncate tabular-nums" title="Last observed event">
          {EVENT_LABEL[session.last_event_type]} {elapsedSince(session.last_event_at, now)} ago
        </span>
        <span className="tabular-nums" title={formatDateTime(session.first_event_at)}>
          {session.start_missing ? 'First event' : 'Started'} {formatWhen(session.first_event_at, now)}
        </span>
        <span className="tabular-nums">{session.event_count} events</span>
        {session.start_missing && <span className="rounded border border-zinc-700 px-1.5 py-px text-zinc-400">Start not observed</span>}
      </div>
      {silent !== undefined && <div className="mt-1 text-xs text-amber-200/80">{UNCONFIRMED_TEXT(silent, session.status)}</div>}
    </button>
  );
}
