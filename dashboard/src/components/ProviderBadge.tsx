import type { Provider } from '../api/types.ts';

/** A provider mark of our own (letters), not either provider's logo. Decorative: the name is always written beside it. */
const STYLE: Readonly<Record<Provider, { readonly letters: string; readonly tile: string }>> = {
  'claude-code': { letters: 'CC', tile: 'border-transparent bg-control text-body' },
  codex: { letters: 'CX', tile: 'border-line-strong text-muted' },
  antigravity: { letters: 'AG', tile: 'border-line bg-raised text-body' },
};

export function ProviderBadge({ provider }: { provider: Provider }) {
  const { letters, tile } = STYLE[provider];
  return (
    <span aria-hidden="true" className={`inline-flex size-8 shrink-0 items-center justify-center rounded-control border text-meta font-semibold ${tile}`}>
      {letters}
    </span>
  );
}
