/**
 * The Usage page's numbers (D-090). The reporter that answers the page also takes the agents' events, so the requests
 * are read in small slices and added up here, with a pause after each slice: a long history never holds up an event.
 */

import type { StatementSync } from 'node:sqlite';
import { setImmediate as pause } from 'node:timers/promises';

import { estimate, PRICES_READ, type PricedRequest } from './api-prices.js';
import type { Provider } from './event.js';
import type { UsageSurface } from './personal-usage.js';

const SLICE = 1000;

/** Sums that keep missing numbers visible: each `missing_*` counts the requests without that number. */
export interface UsageTotals {
  requests: number;
  /** Input neither read from nor written to the cache. */
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
  /** Part of output. */
  reasoning: number;
  /** Input, cache and output. */
  total: number;
  missing_input: number;
  missing_read: number;
  /** Antigravity always reports 0 cache creation, also when it made a cache (EXP-4.72): that is not a number. */
  missing_write: number;
  missing_output: number;
  missing_reasoning: number;
  /** What an API customer would have paid (D-090), and for how many requests that is known. */
  api_cost: number | null;
  api_cost_requests: number;
  cache_savings: number | null;
  savings_requests: number;
}

/** What to count. `model` and `project` null: the requests without one. Times are [from, to). */
export interface UsageFilter {
  readonly from?: string;
  readonly to?: string;
  readonly provider?: Provider;
  readonly model?: string | null;
  readonly project?: string | null;
}

export interface UsageReport {
  readonly total: UsageTotals;
  /** The day A2A's price list was read. */
  readonly prices_read: string;
  /** Local hours for one day, days up to about three months, otherwise weeks from Monday; per agent. */
  readonly bucket: 'hour' | 'day' | 'week';
  readonly series: readonly (UsageTotals & { readonly at: string; readonly provider: Provider })[];
  readonly providers: readonly (UsageTotals & { readonly provider: Provider })[];
  /** Antigravity's usage by the program that sent it (D-089). */
  readonly surfaces: readonly (UsageTotals & { readonly surface: UsageSurface | null })[];
  readonly models: readonly (UsageTotals & { readonly provider: Provider; readonly model: string | null })[];
  readonly projects: readonly (UsageTotals & { readonly project: string | null; readonly sessions: number })[];
  /** The 200 that used most. */
  readonly sessions: readonly (UsageTotals & { readonly session_ref: string; readonly provider: Provider; readonly title: string | null; readonly project: string | null; readonly last_at: string })[];
  readonly session_count: number;
  /** Sessions with a prompt in the period, and how many of them reported usage; `since`: the agent's first usage that is kept. */
  readonly coverage: readonly { readonly provider: Provider; readonly sessions: number; readonly with_usage: number; readonly since: string | null }[];
  /** Everything there is to choose from, whatever the filter. */
  readonly choices: { readonly models: readonly { readonly provider: Provider; readonly model: string | null }[]; readonly projects: readonly (string | null)[] };
}

interface Row extends PricedRequest {
  readonly id: number;
  readonly session_ref: string;
  readonly reasoning: number | null;
  readonly surface: UsageSurface | null;
}
interface Part {
  /** Local day and hour, `2026-12-28 14`; later the day or the week's Monday. */
  at: string;
  readonly session_ref: string;
  readonly provider: Provider;
  readonly model: string | null;
  readonly surface: UsageSurface | null;
  readonly project: string | null;
  readonly sums: UsageTotals;
}
type Query = (sql: string) => StatementSync;

const nothing = (): UsageTotals => ({
  requests: 0, input: 0, cache_read: 0, cache_write: 0, output: 0, reasoning: 0, total: 0,
  missing_input: 0, missing_read: 0, missing_write: 0, missing_output: 0, missing_reasoning: 0,
  api_cost: null, api_cost_requests: 0, cache_savings: null, savings_requests: 0,
});

function count(sums: UsageTotals, r: Row): void {
  const { cost, savings } = estimate(r);
  sums.requests += 1;
  sums.input += r.input ?? 0;
  sums.cache_read += r.cache_read ?? 0;
  sums.cache_write += r.cache_write ?? 0;
  sums.output += r.output ?? 0;
  sums.reasoning += r.reasoning ?? 0;
  sums.total += (r.input ?? 0) + (r.cache_read ?? 0) + (r.cache_write ?? 0) + (r.output ?? 0);
  if (r.input === null) sums.missing_input += 1;
  if (r.cache_read === null) sums.missing_read += 1;
  if (r.cache_write === null || r.provider === 'antigravity') sums.missing_write += 1;
  if (r.output === null) sums.missing_output += 1;
  if (r.reasoning === null) sums.missing_reasoning += 1;
  if (cost !== null) { sums.api_cost = (sums.api_cost ?? 0) + cost; sums.api_cost_requests += 1; }
  if (savings !== null) { sums.cache_savings = (sums.cache_savings ?? 0) + savings; sums.savings_requests += 1; }
}

/** An amount of money that no request has stays unknown. */
function add(parts: readonly Part[]): UsageTotals {
  const sum = nothing();
  for (const { sums } of parts) for (const k of Object.keys(sum) as (keyof UsageTotals)[]) if (sums[k] !== null) sum[k] = (sum[k] ?? 0) + sums[k];
  for (const k of ['api_cost', 'cache_savings'] as const) if (sum[k] !== null) sum[k] = Math.round(sum[k] * 1e6) / 1e6;
  return sum;
}

/** One line per distinct value of `keys`, the largest first. */
function by<K extends keyof Part>(parts: readonly Part[], keys: readonly K[]): (Pick<Part, K> & UsageTotals)[] {
  const groups = new Map<string, Part[]>();
  for (const part of parts) {
    const id = JSON.stringify(keys.map((k) => part[k]));
    const group = groups.get(id);
    if (group === undefined) groups.set(id, [part]);
    else group.push(part);
  }
  return [...groups.values()].map((group) => ({ ...(Object.fromEntries(keys.map((k) => [k, (group[0] as Part)[k]])) as Pick<Part, K>), ...add(group) })).sort((x, y) => y.total - x.total);
}

const two = (n: number) => String(n).padStart(2, '0');
export const localDay = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
export const monday = (day: string) => {
  const d = new Date(`${day}T00:00:00`);
  return localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)));
};

/** The requests in the period, added up by session, model, program and local hour; `each` sees every request read. */
async function collect(q: Query, { from = '', to = '\uffff', provider, model, project }: UsageFilter, after: number, each?: (r: Row) => void): Promise<Part[]> {
  const labels = new Map((q('SELECT session_ref, COALESCE(custom_project, project) AS label FROM conversations').all() as { session_ref: string; label: string | null }[]).map((c) => [c.session_ref, c.label]));
  const parts = new Map<string, Part>();
  // In the order they are stored, which is the quickest to read; a request that arrives meanwhile is counted once or not yet.
  for (let id = after; ; await pause()) {
    const rows = q('SELECT id, session_ref, provider, at, model, input, cache_read, cache_write, output, reasoning, cost_usd, surface FROM usage WHERE id > ? ORDER BY id LIMIT ?').all(id, SLICE) as unknown as Row[];
    for (const r of rows) {
      each?.(r);
      if (r.at < from || r.at >= to || (provider !== undefined && r.provider !== provider) || (model !== undefined && r.model !== model)) continue;
      const label = labels.get(r.session_ref) ?? null;
      if (project !== undefined && label !== project) continue;
      const time = new Date(r.at);
      const hour = `${localDay(time)} ${two(time.getHours())}`;
      const key = `${r.session_ref}|${hour}|${r.surface ?? ''}|${r.model ?? '\0'}`;
      let part = parts.get(key);
      if (part === undefined) parts.set(key, (part = { at: hour, session_ref: r.session_ref, provider: r.provider, model: r.model, surface: r.surface, project: label, sums: nothing() }));
      count(part.sums, r);
    }
    if (rows.length < SLICE) return [...parts.values()];
    id = (rows.at(-1) as Row).id;
  }
}

/** The totals since a time, for the summary on Today. */
export async function usageSince(q: Query, from: string): Promise<UsageTotals> {
  const { id } = q('SELECT min(id) AS id FROM usage WHERE at >= ?').get(from) as { id: number | null };
  return id === null ? nothing() : add(await collect(q, { from }, id - 1));
}

/** The totals of each local day since a time, and the agents they come from, for the calendar. */
export async function usageDays(q: Query, from: string): Promise<ReadonlyMap<string, { readonly usage: UsageTotals; readonly agents: readonly Provider[] }>> {
  const { id } = q('SELECT min(id) AS id FROM usage WHERE at >= ?').get(from) as { id: number | null };
  const days = new Map<string, Part[]>();
  for (const part of id === null ? [] : await collect(q, { from }, id - 1)) {
    const day = part.at.slice(0, 10);
    const known = days.get(day);
    if (known === undefined) days.set(day, [part]);
    else known.push(part);
  }
  return new Map([...days].map(([day, parts]) => [day, { usage: add(parts), agents: [...new Set(parts.map((p) => p.provider))] }]));
}

export async function reportUsage(q: Query, conversation: (ref: string) => { readonly title: string | null; readonly last_at: string } | undefined, filter: UsageFilter): Promise<UsageReport> {
  const { from = '', to = '\uffff', provider, project } = filter;
  /** The first usage of every agent and model, whatever the filter. */
  const seen = new Map<string, { readonly provider: Provider; readonly model: string | null; at: string }>();
  const parts = await collect(q, filter, 0, ({ provider: agent, model, at }) => {
    const known = seen.get(`${agent}|${model ?? '\0'}`);
    if (known === undefined) seen.set(`${agent}|${model ?? '\0'}`, { provider: agent, model, at });
    else if (at < known.at) known.at = at;
  });
  const start = from === '' ? parts.reduce((least, p) => (p.at < least ? p.at : least), '\uffff') : '';
  const days = parts.length === 0 ? 0 : (Math.min(Date.now(), to === '\uffff' ? Infinity : Date.parse(to)) - Date.parse(from === '' ? `${start.slice(0, 10)}T00:00:00` : from)) / 86_400_000;
  // 25 hours: a day on which the clock is set back.
  const bucket = days <= 25 / 24 && from !== '' ? 'hour' : days <= 93 ? 'day' : 'week';
  if (bucket !== 'hour') for (const part of parts) part.at = bucket === 'day' ? part.at.slice(0, 10) : monday(part.at.slice(0, 10));
  await pause();

  const label = 'COALESCE(c.custom_project, c.project)';
  const which = [...(provider === undefined ? [] : [['c.provider = ?', provider] as const]), ...(project === undefined ? [] : [[`${label} IS ?`, project] as const])];
  const coverage = (
    q(
      `SELECT c.provider, count(*) AS sessions, sum(EXISTS (SELECT 1 FROM usage u WHERE u.session_ref = c.session_ref AND u.at >= ? AND u.at < ?)) AS with_usage
       FROM conversations c WHERE EXISTS (SELECT 1 FROM turns t WHERE t.session_ref = c.session_ref AND t.prompt_at >= ? AND t.prompt_at < ?)${which.map(([condition]) => ` AND ${condition}`).join('')}
       GROUP BY c.provider ORDER BY c.provider`,
    ).all(from, to, from, to, ...which.map(([, value]) => value)) as { provider: Provider; sessions: number; with_usage: number }[]
  ).map((r) => ({ ...r, since: [...seen.values()].filter((s) => s.provider === r.provider).map((s) => s.at).sort()[0] ?? null }));
  const projects = (q(`SELECT DISTINCT ${label} AS label FROM conversations c WHERE EXISTS (SELECT 1 FROM usage u WHERE u.session_ref = c.session_ref) ORDER BY label`).all() as { label: string | null }[]).map((r) => r.label);

  await pause();
  const sessions = by(parts, ['session_ref', 'provider', 'project']);
  const highest: UsageReport['sessions'][number][] = [];
  for (const [i, r] of sessions.slice(0, 200).entries()) {
    if (i % 20 === 0) await pause();
    const c = conversation(r.session_ref);
    if (c !== undefined) highest.push({ ...r, title: c.title, last_at: c.last_at });
  }
  return {
    total: add(parts),
    prices_read: PRICES_READ,
    bucket,
    series: by(parts, ['at', 'provider']).sort((x, y) => x.at.localeCompare(y.at)),
    providers: by(parts, ['provider']),
    surfaces: by(parts.filter((r) => r.provider === 'antigravity'), ['surface']),
    models: by(parts, ['provider', 'model']),
    projects: by(parts, ['project']).map((r) => ({ ...r, sessions: sessions.filter((s) => s.project === r.project).length })),
    sessions: highest,
    session_count: sessions.length,
    coverage,
    choices: { models: [...seen.values()].map(({ provider: agent, model }) => ({ provider: agent, model })).sort((x, y) => (x.model ?? '').localeCompare(y.model ?? '')), projects },
  };
}
