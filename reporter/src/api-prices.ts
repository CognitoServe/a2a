/**
 * What a request would cost at the public API list prices (D-090): an estimate, never what a subscription charges.
 *
 * Claude Code sends its own estimate with every request, and that is used as it is. Codex and Antigravity send none, so
 * their reported tokens are multiplied by the prices below: US dollars per million tokens, standard tier, read from the
 * providers' price pages on `PRICES_READ`. A model that is not listed has no price here, and none is guessed.
 */

import type { Provider } from './event.js';

export const PRICES_READ = '2026-12-28';
/** From this day Google also charges for writing the cache, which Antigravity does not report: no estimate is possible then. */
const GEMINI_UNTIL = '2027-01-12';

/** For the long time (Claude 1 hour, OpenAI 12) writing costs twice the input price instead of 1.25 times. */
const LONGER_WRITE = 1.6;

interface Price {
  readonly input: number;
  readonly cached: number;
  /** Writing the cache for the short time: Claude 5 minutes, OpenAI 30. */
  readonly write: number;
  readonly output: number;
  /** A request with more input than this (cached input included) costs this many times as much. */
  readonly long?: { readonly over: number; readonly input: number; readonly output: number };
  readonly until?: string;
}

const claude = (input: number, cached: number): Price => ({ input, cached, write: input * 1.25, output: input * 5 });
const openai = (input: number, cached: number): Price => ({ input, cached, write: input * 1.25, output: input * 5, long: { over: 272_000, input: 2, output: 1.5 } });
const gemini = (input: number): Price => ({ input, cached: input * 0.05, write: input, output: input * 5, until: GEMINI_UNTIL });

/** Sources: platform.claude.com/docs (Pricing), developers.openai.com/api/docs/pricing, ai.google.dev/gemini-api/docs/pricing. */
const PRICES: Readonly<Record<Provider, Readonly<Record<string, Price>>>> = {
  // Only for what caching saved: the cost itself comes from Claude Code.
  'claude-code': {
    'claude-fable-5-2': claude(8, 0.2), 'claude-fable-5-1': claude(10, 0.25), 'claude-fable-5': claude(10, 1),
    'claude-opus-5-6': claude(4, 0.2), 'claude-opus-5-5': claude(4, 0.2), 'claude-opus-5': claude(5, 0.5),
    'claude-opus-4-8': claude(5, 0.5), 'claude-opus-4-7': claude(5, 0.5), 'claude-opus-4-6': claude(5, 0.5), 'claude-opus-4-5': claude(5, 0.5),
    'claude-sonnet-5-6': claude(2, 0.1), 'claude-sonnet-5-5': claude(2, 0.1), 'claude-sonnet-5': claude(2, 0.2),
    'claude-sonnet-4-6': claude(3, 0.3), 'claude-sonnet-4-5': claude(3, 0.3),
    'claude-haiku-5-5': { ...claude(0.1, 0.01), long: { over: 100_000, input: 5, output: 5 } }, 'claude-haiku-4-5': claude(1, 0.1),
  },
  codex: {
    'gpt-6.3-astra': openai(8, 0.4), 'gpt-6.2-astra': openai(8, 0.4), 'gpt-6.2-sol': openai(2, 0.1), 'gpt-6.1-sol': openai(2, 0.1), 'gpt-6.1-terra': openai(1, 0.05),
    'gpt-6-astra': openai(10, 1), 'gpt-6-sol': openai(2, 0.2), 'gpt-6-luna': openai(0.1, 0.01),
  },
  // Antigravity says `gemini-4-helium` where the price page says `gemini-helium`; taken to be the same model.
  antigravity: { 'gemini-4-carbon': gemini(4), 'gemini-4-neon': gemini(3), 'gemini-4-helium': gemini(1.5), 'gemini-helium': gemini(1.5), 'gemini-4-hydrogen': gemini(1.5) },
};

export interface PricedRequest {
  readonly provider: Provider;
  readonly model: string | null;
  readonly at: string;
  readonly input: number | null;
  readonly cache_read: number | null;
  readonly cache_write: number | null;
  readonly output: number | null;
  /** The agent's own estimate (Claude Code). */
  readonly cost_usd: number | null;
}

/** At list prices: with the cache written for the short time, for the long time, and without any cache. */
function atListPrice(r: PricedRequest): { readonly cost: number; readonly most: number; readonly uncached: number } | undefined {
  // `claude-haiku-4-5-20251001` is priced like the plain name.
  const model = (r.model ?? '').replace(/-20\d{6}$/, '');
  const p = Object.hasOwn(PRICES[r.provider], model) ? PRICES[r.provider][model] : undefined;
  if (p === undefined || (p.until !== undefined && r.at >= p.until)) return undefined;
  const { input, cache_read: read, cache_write: write, output } = r;
  if (input === null || read === null || write === null || output === null) return undefined;
  const long = p.long !== undefined && input + read + write > p.long.over ? p.long : { input: 1, output: 1 };
  const sum = (fresh: number, cached: number) => ((fresh + cached) * long.input + output * p.output * long.output) / 1e6;
  return {
    cost: sum(input * p.input, read * p.cached + write * p.write),
    most: sum(input * p.input, read * p.cached + write * p.write * LONGER_WRITE),
    uncached: sum((input + read + write) * p.input, 0),
  };
}

export interface Estimate {
  /** API-equivalent cost in US dollars; null when neither the agent nor the list gives one. */
  readonly cost: number | null;
  /** What the same tokens would have cost more without a cache; negative when writing it cost more than it saved. */
  readonly savings: number | null;
}

export function estimate(r: PricedRequest): Estimate {
  const listed = atListPrice(r);
  const cost = r.provider === 'claude-code' ? r.cost_usd : (listed?.cost ?? null);
  // How long Claude's cache was written for is not kept. An estimate outside of both had other prices (fast mode, a web
  // search), and the difference would not be the cache.
  const fits = listed !== undefined && cost !== null && cost >= listed.cost * 0.99 - 1e-6 && cost <= listed.most * 1.01 + 1e-6;
  return { cost, savings: fits ? listed.uncached - cost : null };
}
