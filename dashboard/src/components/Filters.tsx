import { PROVIDERS, type Provider, type SessionStatus } from '../api/types.ts';
import { PROVIDER_LABEL, STATUS_LABEL, STATUS_ORDER } from '../format.ts';
import { SelectField } from './ui.tsx';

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
  const named = (names: readonly string[]) => names.map((name) => [name, name] as const);
  const window = ACTIVE_WINDOWS.map((w) => [String(w.ms), w.label] as const);
  const any = owner !== undefined || repository !== undefined || provider !== undefined || status !== undefined || search !== '' || activeWithinMs !== undefined;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <label className={`control-group ${invalid ? 'border-approval' : ''}`}>
          Session
          <input
            type="search"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Reference prefix"
            spellCheck={false}
            aria-invalid={invalid}
            aria-describedby={invalid ? 'ref-search-hint' : undefined}
            className="w-36 bg-transparent px-2 text-body placeholder:text-faint focus-visible:outline-none"
          />
        </label>
        {owners.length > 0 && <SelectField label="Person" value={owner} options={named(owners)} all="All" onChange={onOwner} />}
        {repositories.length > 0 && <SelectField label="Repository" value={repository} options={named(repositories)} all="All" onChange={onRepository} />}
        <SelectField label="Provider" value={provider} options={PROVIDERS.map((p) => [p, PROVIDER_LABEL[p]])} all="All" onChange={(v) => onProvider(v as Provider | undefined)} />
        <SelectField label="Status" value={status} options={STATUS_ORDER.map((s) => [s, STATUS_LABEL[s]])} all="All" onChange={(v) => onStatus(v as SessionStatus | undefined)} />
        <SelectField label="Active" value={activeWithinMs === undefined ? undefined : String(activeWithinMs)} options={window} all="Any time" onChange={(v) => onActive(v === undefined ? undefined : Number(v))} />
        {any && (
          <button type="button" className="link px-1 text-base" onClick={onClear}>
            Clear filters
          </button>
        )}
        <span className="ml-auto text-base text-muted tabular-nums">{shown === undefined ? '' : `${shown}${truncated ? '+' : ''} ${shown === 1 && !truncated ? 'session' : 'sessions'}${truncated ? ' (truncated)' : ''}`}</span>
      </div>
      {invalid && (
        <p id="ref-search-hint" className="mt-1.5 text-meta text-approval">
          Not applied: enter 4 or more characters of a session reference (0–9, a–f).
        </p>
      )}
    </div>
  );
}
