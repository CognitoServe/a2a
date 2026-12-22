import type { SessionStatus } from '../api/types.ts';
import { STATUS_DESCRIPTION, STATUS_LABEL, STATUS_ORDER } from '../format.ts';
import { StatusDot } from './StatusDot.tsx';

/** One counter per status; selecting one filters by it. `counts` is undefined while unknown. */
export function Overview({
  counts,
  selected,
  onSelect,
}: {
  counts: Readonly<Record<SessionStatus, number>> | undefined;
  selected: SessionStatus | undefined;
  onSelect: (status: SessionStatus | undefined) => void;
}) {
  return (
    <section aria-label="Overview" className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-3">
      {STATUS_ORDER.map((status) => {
        const active = selected === status;
        return (
          <button
            key={status}
            type="button"
            aria-pressed={active}
            aria-describedby={`status-description-${status}`}
            onClick={() => onSelect(active ? undefined : status)}
            className={`rounded-md border px-3 py-2.5 text-left ${active ? 'border-zinc-400 bg-zinc-800/60' : 'border-zinc-800 bg-zinc-900 hover:border-zinc-700'}`}
          >
            <div className="flex items-center gap-2 text-xs whitespace-nowrap text-zinc-400">
              <StatusDot status={status} />
              <span className="truncate">{STATUS_LABEL[status]}</span>
            </div>
            <div className="mt-1 text-2xl font-semibold tabular-nums text-zinc-100" data-testid={`count-${status}`}>
              {counts === undefined ? '–' : counts[status]}
            </div>
          </button>
        );
      })}
      {STATUS_ORDER.map((status) => (
        <span key={status} id={`status-description-${status}`} hidden>
          {STATUS_DESCRIPTION[status]}
        </span>
      ))}
    </section>
  );
}
