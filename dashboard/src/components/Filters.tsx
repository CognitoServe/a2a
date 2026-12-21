import { PROVIDERS, type Provider, type SessionStatus } from '../api/types.ts';
import { PROVIDER_LABEL, STATUS_LABEL, STATUS_ORDER } from '../format.ts';

const SELECT = 'rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-200';

/** Activity windows offered by the "Active" filter. */
export const ACTIVE_WINDOWS: readonly { readonly label: string; readonly ms: number }[] = [
  { label: 'Last hour', ms: 3_600_000 },
  { label: 'Last 24 hours', ms: 86_400_000 },
  { label: 'Last 7 days', ms: 7 * 86_400_000 },
  { label: 'Last 30 days', ms: 30 * 86_400_000 },
];

/** A session reference search the API accepts: 4 to 64 hexadecimal characters (a prefix). */
export function refSearch(text: string): { readonly ref: string | undefined; readonly invalid: boolean } {
  const value = text.trim().toLowerCase();
  if (value === '') return { ref: undefined, invalid: false };
  return /^[0-9a-f]{4,64}$/.test(value) ? { ref: value, invalid: false } : { ref: undefined, invalid: true };
}

export function Filters({
  owner,
  owners,
  onOwner,
  repository,
  repositories,
  onRepository,
  provider,
  status,
  search,
  activeWithinMs,
  shown,
  truncated,
  onProvider,
  onStatus,
  onSearch,
  onActive,
  onClear,
}: {
  owner: string | undefined;
  /** Empty in development mode, which has no people. */
  owners: readonly string[];
  onOwner: (owner: string | undefined) => void;
  repository: string | undefined;
  /** Empty while no loaded session has a repository label. */
  repositories: readonly string[];
  onRepository: (repository: string | undefined) => void;
  provider: Provider | undefined;
  status: SessionStatus | undefined;
  search: string;
  activeWithinMs: number | undefined;
  shown: number | undefined;
  truncated: boolean;
  onProvider: (provider: Provider | undefined) => void;
  onStatus: (status: SessionStatus | undefined) => void;
  onSearch: (text: string) => void;
  onActive: (ms: number | undefined) => void;
  onClear: () => void;
}) {
  const invalid = refSearch(search).invalid;
  return (
    <div className="flex flex-col gap-1">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      <label className="flex items-center gap-2 text-zinc-400">
        Session
        <input
          type="search"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="Reference prefix"
          spellCheck={false}
          aria-invalid={invalid}
          aria-describedby={invalid ? 'ref-search-hint' : undefined}
          className={`w-40 font-mono ${SELECT} ${invalid ? 'border-amber-600' : ''}`}
        />
      </label>
      {owners.length > 0 && (
        <label className="flex items-center gap-2 text-zinc-400">
          Person
          <select className={`max-w-44 ${SELECT}`} value={owner ?? ''} onChange={(e) => onOwner(e.target.value === '' ? undefined : e.target.value)}>
            <option value="">Everyone</option>
            {owners.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      {repositories.length > 0 && (
        <label className="flex items-center gap-2 text-zinc-400">
          Repository
          <select className={`max-w-44 ${SELECT}`} value={repository ?? ''} onChange={(e) => onRepository(e.target.value === '' ? undefined : e.target.value)}>
            <option value="">All repositories</option>
            {repositories.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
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
      <label className="flex items-center gap-2 text-zinc-400">
        Active
        <select className={SELECT} value={activeWithinMs ?? ''} onChange={(e) => onActive(e.target.value === '' ? undefined : Number(e.target.value))}>
          <option value="">Any time</option>
          {ACTIVE_WINDOWS.map((w) => (
            <option key={w.ms} value={w.ms}>
              {w.label}
            </option>
          ))}
        </select>
      </label>
      {(owner !== undefined || repository !== undefined || provider !== undefined || status !== undefined || search !== '' || activeWithinMs !== undefined) && (
        <button type="button" className="text-zinc-400 underline-offset-2 hover:text-zinc-200 hover:underline" onClick={onClear}>
          Clear filters
        </button>
      )}
      <span className="ml-auto text-zinc-500 tabular-nums">{shown === undefined ? '' : `${shown}${truncated ? '+' : ''} ${shown === 1 && !truncated ? 'session' : 'sessions'}${truncated ? ' (truncated)' : ''}`}</span>
    </div>
    {invalid && (
      <p id="ref-search-hint" className="text-xs text-amber-300/80">
        Not applied: enter 4 or more characters of a session reference (0–9, a–f).
      </p>
    )}
    </div>
  );
}
