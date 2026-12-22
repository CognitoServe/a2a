import type { Provider } from '../api/types.ts';
import { PROVIDER_LABEL } from '../format.ts';

/** A provider mark of our own (letters on a tinted tile), not either provider's logo. */
const STYLE: Readonly<Record<Provider, { readonly letters: string; readonly tile: string }>> = {
  'claude-code': { letters: 'CC', tile: 'bg-orange-400/15 text-orange-200 ring-orange-300/30' },
  codex: { letters: 'CX', tile: 'bg-sky-400/15 text-sky-200 ring-sky-300/30' },
};

export function ProviderBadge({ provider, size = 'md' }: { provider: Provider; size?: 'sm' | 'md' }) {
  const style = STYLE[provider];
  return (
    <span
      title={PROVIDER_LABEL[provider]}
      className={`inline-flex shrink-0 items-center justify-center rounded-md font-mono font-semibold ring-1 ring-inset ${style.tile} ${size === 'sm' ? 'size-6 text-[10px]' : 'size-9 text-xs'}`}
    >
      <span aria-hidden="true">{style.letters}</span>
      <span className="sr-only">{PROVIDER_LABEL[provider]}</span>
    </span>
  );
}
