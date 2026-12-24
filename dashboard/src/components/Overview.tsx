import type { SessionStatus } from '../api/types.ts';
import { STATUS_DESCRIPTION, STATUS_LABEL, STATUS_ORDER } from '../format.ts';
import { StatusGlyph } from './Status.tsx';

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
    <section aria-label="Overview" className="panel @container p-1">
      <div className="grid grid-cols-2 gap-1 @lg:grid-cols-4 @4xl:grid-cols-7">
        {STATUS_ORDER.map((status) => {
          const active = selected === status;
          const none = counts?.[status] === 0;
          return (
            <button
              key={status}
              type="button"
              aria-pressed={active}
              aria-describedby={`status-description-${status}`}
              onClick={() => onSelect(active ? undefined : status)}
              className={`rounded-[0.625rem] px-2.5 py-2.5 text-left transition-colors ${active ? 'bg-control shadow-panel' : 'hover:bg-raised'}`}
            >
              <span className={`flex items-center gap-1.5 text-meta whitespace-nowrap ${none && !active ? 'text-faint' : 'text-body'}`}>
                <StatusGlyph status={status} className={none ? 'opacity-45' : ''} />
                <span className="truncate">{STATUS_LABEL[status]}</span>
              </span>
              <span className={`mt-1 block font-display text-heading font-semibold tabular-nums ${none ? 'text-faint' : 'text-ink'}`} data-testid={`count-${status}`}>
                {counts === undefined ? '–' : counts[status]}
              </span>
            </button>
          );
        })}
      </div>
      {STATUS_ORDER.map((status) => (
        <span key={status} id={`status-description-${status}`} hidden>
          {STATUS_DESCRIPTION[status]}
        </span>
      ))}
    </section>
  );
}
