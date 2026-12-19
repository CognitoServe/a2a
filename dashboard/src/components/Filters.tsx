import { PROVIDERS, type Provider, type SessionStatus } from '../api/types.ts';
import { PROVIDER_LABEL, STATUS_LABEL, STATUS_ORDER } from '../format.ts';

const SELECT = 'rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-200';

export function Filters({
  provider,
  status,
  shown,
  truncated,
  onProvider,
  onStatus,
}: {
  provider: Provider | undefined;
  status: SessionStatus | undefined;
  shown: number | undefined;
  truncated: boolean;
  onProvider: (provider: Provider | undefined) => void;
  onStatus: (status: SessionStatus | undefined) => void;
}) {
  return (
    <div className="flex items-center gap-4 text-sm">
      <label className="flex items-center gap-2 text-zinc-400">
        Provider
        <select className={SELECT} value={provider ?? ''} onChange={(e) => onProvider(e.target.value === '' ? undefined : (e.target.value as Provider))}>
          <option value="">All providers</option>
          {PROVIDERS.map((p) => (
            <option key={p} value={p}>
              {PROVIDER_LABEL[p]}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2 text-zinc-400">
        Status
        <select className={SELECT} value={status ?? ''} onChange={(e) => onStatus(e.target.value === '' ? undefined : (e.target.value as SessionStatus))}>
          <option value="">All statuses</option>
          {STATUS_ORDER.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      {(provider !== undefined || status !== undefined) && (
        <button type="button" className="text-zinc-400 underline-offset-2 hover:text-zinc-200 hover:underline" onClick={() => (onProvider(undefined), onStatus(undefined))}>
          Clear filters
        </button>
      )}
      <span className="ml-auto text-zinc-500 tabular-nums">{shown === undefined ? '' : `${shown}${truncated ? '+' : ''} ${shown === 1 && !truncated ? 'session' : 'sessions'}${truncated ? ' (truncated)' : ''}`}</span>
    </div>
  );
}
