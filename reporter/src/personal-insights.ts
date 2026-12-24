/**
 * Comparisons, trends, failure patterns and budgets (D-079), computed on request from the personal history.
 *
 * How sure a number is, everywhere in the viewer:
 * - reported: the agent sent the number itself (tokens, Claude Code's cost estimate);
 * - observed: counted from events;
 * - calculated: arithmetic on reported or observed numbers;
 * - unavailable: the agent does not give it. It is then `null`, never zero and never guessed.
 * Nothing here is a score, and time is never called work done.
 */

import { randomUUID } from 'node:crypto';

import { isProvider, isToolRun, PROVIDER_NAME, PROVIDERS, type Provider } from './event.js';
import { activityReport, type ActivityInput, type SessionActivity } from './personal-activity.js';
import { dayStart, sumOf, totalsOf } from './personal-report.js';
import type { PersonalStore, UsageSums } from './personal-store.js';

const IDLE = { idleMinutes: 5, quietMinutes: 15 };
type UsageDay = ReturnType<PersonalStore['usageRows']>[number];

const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : null);
const add = (rows: readonly UsageSums[], key: 'input' | 'cache_read' | 'cache_write' | 'output' | 'total' | 'requests') => rows.reduce((n, r) => n + r[key], 0);
/** Tokens and what follows from them. Prompts count only in sessions that exported usage, so the average is not too low. */
const efficiency = (usage: readonly UsageSums[], prompts: number) => ({
  tokens: sumOf(usage),
  tokens_per_prompt: usage.length === 0 ? null : ratio(add(usage, 'total'), prompts),
  output_share: ratio(add(usage, 'output'), add(usage, 'total')),
  cache_share: ratio(add(usage, 'cache_read'), add(usage, 'input') + add(usage, 'cache_read') + add(usage, 'cache_write')),
});
const toolRuns = (s: SessionActivity) => Object.values(s.tools).reduce((a, n) => a + n, 0);

/** The agents side by side, their models, and the weekly trend of token use. */
export function compare(history: PersonalStore, days: number, now = Date.now()) {
  const since = dayStart(now, days - 1).toISOString();
  const { sessions } = activityReport(history.activityInputs(since), { days, ...IDLE, now });
  const usage = history.usageRows(since);
  const providers = PROVIDERS.filter((p) => sessions.some((s) => s.provider === p)).map((provider) => {
    const mine = sessions.filter((s) => s.provider === provider);
    const used = usage.filter((u) => u.provider === provider);
    const measured = new Set(used.map((u) => u.session_ref));
    const totals = totalsOf(mine);
    return {
      provider,
      ...totals,
      tool_failure_rate: ratio(mine.reduce((n, s) => n + s.tool_failures, 0), totals.tool_runs),
      prompts_per_session: ratio(totals.prompts, totals.sessions),
      active_per_prompt_ms: ratio(totals.active_ms, totals.prompts),
      ...efficiency(used, mine.filter((s) => measured.has(s.session_ref)).reduce((n, s) => n + s.turns, 0)),
    };
  });
  const byModel = new Map<string, UsageDay[]>();
  for (const u of usage) {
    const key = `${u.provider}|${u.model ?? ''}`;
    byModel.set(key, [...(byModel.get(key) ?? []), u]);
  }
  const models = [...byModel.values()].map((rows) => {
    const { provider, model } = rows[0] as UsageDay;
    return { provider, model, sessions: new Set(rows.map((r) => r.session_ref)).size, tokens: sumOf(rows), tokens_per_request: ratio(add(rows, 'total'), add(rows, 'requests')), output_share: ratio(add(rows, 'output'), add(rows, 'total')) };
  });
  // An agent that exports no usage may still name its model: listed with its sessions, tokens unknown.
  const exported = new Set(usage.map((u) => u.provider));
  const named = new Map<string, { provider: Provider; model: string; refs: Set<string> }>();
  for (const t of history.turnModels(since)) {
    if (exported.has(t.provider)) continue;
    const key = `${t.provider}|${t.model}`;
    const entry = named.get(key) ?? { provider: t.provider, model: t.model, refs: new Set() };
    named.set(key, entry);
    entry.refs.add(t.session_ref);
  }
  for (const { provider, model, refs } of named.values()) models.push({ provider, model, sessions: refs.size, tokens: null, tokens_per_request: null, output_share: null });
  return { days, providers, models: models.sort((a, b) => (b.tokens?.total ?? 0) - (a.tokens?.total ?? 0)), weeks: weeks(history, now) };
}

/** The last 12 weeks from Monday, per agent; a week without usage has none, not zero. */
function weeks(history: PersonalStore, now: number) {
  const monday = dayStart(now, (new Date(now).getDay() + 6) % 7);
  const first = dayStart(monday.getTime(), 11 * 7);
  const usage = history.usageRows(first.toISOString());
  const prompts = history.activityInputs(first.toISOString()).map((i) => ({ ref: i.session_ref, provider: i.provider, at: i.events.filter((e) => e.type === 'prompt_submit').map((e) => e.at) }));
  return Array.from({ length: 12 }, (_, n) => {
    const [from, to] = [dayStart(first.getTime(), -7 * n), dayStart(first.getTime(), -7 * (n + 1))];
    const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const [a, b] = [day(from), day(to)];
    const rows = usage.filter((u) => u.day >= a && u.day < b);
    const measured = new Set(rows.map((u) => u.session_ref));
    const count = (provider: Provider) => prompts.filter((p) => p.provider === provider && measured.has(p.ref)).reduce((sum, p) => sum + p.at.filter((at) => at >= from.toISOString() && at < to.toISOString()).length, 0);
    return { week: a, providers: Object.fromEntries([...new Set(rows.map((r) => r.provider))].map((p) => [p, efficiency(rows.filter((r) => r.provider === p), count(p))])) };
  });
}

/** Two to four sessions side by side. */
export function compareSessions(history: PersonalStore, refs: readonly string[], now = Date.now()) {
  const known = [...new Set(refs)].slice(0, 4).flatMap((ref) => history.conversationInfo(ref) ?? []);
  if (known.length < 2) return undefined;
  const since = known.reduce((a, c) => (c.first_at < a ? c.first_at : a), '\uffff');
  const wanted = new Set(known.map((c) => c.session_ref));
  const { sessions } = activityReport(history.activityInputs(since).filter((i) => wanted.has(i.session_ref)), { days: 1, ...IDLE, now });
  const usage = history.usageRows(since).filter((u) => wanted.has(u.session_ref));
  const named = history.turnModels(since);
  return known.map((c) => {
    const s = sessions.find((one) => one.session_ref === c.session_ref);
    const used = usage.filter((u) => u.session_ref === c.session_ref);
    return {
      session_ref: c.session_ref,
      title: c.title,
      provider: c.provider,
      project: c.project,
      models: [...new Set([...used.flatMap((u) => u.model ?? []), ...named.filter((t) => t.session_ref === c.session_ref).map((t) => t.model)])],
      activity: s === undefined ? null : { prompts: s.turns, duration_ms: s.duration_ms, active_ms: s.active_ms, waiting_for_you_ms: s.waiting_for_you_ms, tool_runs: toolRuns(s), tools: s.tools, tool_failures: s.tool_failures, turn_failures: s.turn_failures, approvals: s.permission_requests },
      ...efficiency(used, s?.turns ?? 0),
    };
  });
}

/** A failure counts as recurring from this many times, in at least two sessions. */
const RECURRING = 3;

/** Failures of the same kind that came back in several sessions. A2A sees the kind of tool, not why it failed. */
export function failurePatterns(history: PersonalStore, days: number, now = Date.now()) {
  const inputs = history.activityInputs(dayStart(now, days - 1).toISOString());
  type Group = { provider: Provider; project: string | null; activity: string | null; failures: number; runs: number; sessions: Map<string, { title: string | null; failures: number; last_at: string }>; last_at: string };
  const groups = new Map<string, Group>();
  const at = (i: ActivityInput, activity: string | null) => {
    const key = JSON.stringify([i.provider, i.project, activity]);
    const g = groups.get(key) ?? { provider: i.provider, project: i.project, activity, failures: 0, runs: 0, sessions: new Map(), last_at: '' };
    groups.set(key, g);
    return g;
  };
  for (const i of inputs) {
    for (const e of i.events) {
      const turn = e.type === 'agent_turn_failure';
      // `null` groups whole turns that failed; the rest are kinds of tools.
      if (isToolRun(i.provider, e.type)) at(i, e.activity ?? 'other').runs += 1;
      if (e.type === 'prompt_submit') at(i, null).runs += 1;
      if (!turn && e.type !== 'tool_use_failure') continue;
      const g = at(i, turn ? null : (e.activity ?? 'other'));
      const s = g.sessions.get(i.session_ref) ?? { title: i.title, failures: 0, last_at: '' };
      g.failures += 1;
      g.last_at = e.at > g.last_at ? e.at : g.last_at;
      g.sessions.set(i.session_ref, { ...s, failures: s.failures + 1, last_at: e.at });
    }
  }
  const { sessions } = activityReport(inputs, { days, ...IDLE, now });
  return {
    days,
    patterns: [...groups.values()]
      .filter((g) => g.failures >= RECURRING && g.sessions.size >= 2)
      .map(({ sessions: found, runs, ...g }) => ({
        ...g,
        runs,
        rate: ratio(g.failures, runs),
        session_count: found.size,
        sessions: [...found].map(([session_ref, s]) => ({ session_ref, ...s })).sort((a, b) => b.failures - a.failures).slice(0, 5),
      }))
      .sort((a, b) => b.failures - a.failures)
      .slice(0, 30),
    in_a_row: sessions.filter((s) => s.repeated_failure_runs > 0).map((s) => ({ session_ref: s.session_ref, title: s.title, provider: s.provider, runs: s.repeated_failure_runs, last_at: s.last_at })),
  };
}

// ------------------------------------------------------------------------------------------------ budgets

const MEASURES = ['tokens', 'cost', 'prompts'] as const;
const PERIODS = ['day', 'week', 'month'] as const;
const MAX_BUDGETS = 20;
/** The share of a budget from which it is "near". */
const NEAR = 0.8;
const VAULT_NAME = 'budgets';
const ALERTED = 'budgets_alerted';

export interface Budget {
  readonly id: string;
  readonly measure: (typeof MEASURES)[number];
  readonly period: (typeof PERIODS)[number];
  readonly limit: number;
  /** Null: all agents, or all projects. */
  readonly provider: Provider | null;
  readonly project: string | null;
}
export interface BudgetState extends Budget {
  readonly since: string;
  /** Null when nothing was reported in this period: unknown, not zero. */
  readonly used: number | null;
  readonly state: 'ok' | 'near' | 'over' | 'unknown';
  /** Agents that were active in the period but do not report this number, so it is not in `used`. */
  readonly not_counted: readonly Provider[];
}

const readBudgets = (history: PersonalStore): Budget[] => {
  try {
    return JSON.parse(history.vault.get(VAULT_NAME) ?? '[]') as Budget[];
  } catch {
    return [];
  }
};

/** Replaces all budgets. A text says what is wrong. */
export function saveBudgets(history: PersonalStore, value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length > MAX_BUDGETS) return `Use at most ${MAX_BUDGETS} budgets.`;
  const budgets: Budget[] = [];
  for (const one of value) {
    const v = (one ?? {}) as Record<string, unknown>;
    const measure = MEASURES.find((m) => m === v['measure']);
    const period = PERIODS.find((p) => p === v['period']);
    const [limit, provider, project] = [v['limit'], v['provider'] ?? null, v['project'] ?? null];
    if (measure === undefined || period === undefined) return 'Choose what to count and for how long.';
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0 || limit > 1e12) return 'The budget must be a number above zero.';
    if (provider !== null && !isProvider(provider)) return 'Unknown agent.';
    if (project !== null && (typeof project !== 'string' || project === '' || project.length > 60)) return 'Unknown project.';
    if (provider === 'antigravity' && measure !== 'prompts') return 'Antigravity gives A2A no token counts or costs. Use a budget of prompts.';
    if (provider === 'codex' && measure === 'cost') return 'Codex reports no cost, and A2A does not guess one. Use tokens or prompts.';
    budgets.push({ id: typeof v['id'] === 'string' && /^[0-9a-f-]{36}$/.test(v['id']) ? v['id'] : randomUUID(), measure, period, limit, provider, project });
  }
  history.vault.set(VAULT_NAME, budgets.length === 0 ? null : JSON.stringify(budgets));
  return undefined;
}

const periodStart = (period: Budget['period'], now: number): Date => {
  const d = new Date(now);
  return period === 'day' ? dayStart(now) : period === 'week' ? dayStart(now, (d.getDay() + 6) % 7) : new Date(d.getFullYear(), d.getMonth(), 1);
};

export function budgetStates(history: PersonalStore, now = Date.now()): BudgetState[] {
  const inputs = new Map<string, ActivityInput[]>();
  const usage = new Map<string, readonly UsageDay[]>();
  return readBudgets(history).map((b) => {
    const since = periodStart(b.period, now).toISOString();
    if (!inputs.has(since)) {
      inputs.set(since, history.activityInputs(since));
      usage.set(since, history.usageRows(since));
    }
    const mine = (one: { readonly provider: Provider; readonly project: string | null }) => (b.provider === null || one.provider === b.provider) && (b.project === null || one.project === b.project);
    const active = (inputs.get(since) ?? []).filter(mine);
    const rows = (usage.get(since) ?? []).filter(mine);
    let used: number | null;
    let counted: ReadonlySet<Provider>;
    if (b.measure === 'prompts') {
      used = active.reduce((n, i) => n + i.events.filter((e) => e.type === 'prompt_submit').length, 0);
      counted = new Set(active.map((i) => i.provider));
    } else {
      const usable = b.measure === 'tokens' ? rows : rows.filter((r) => r.cost_usd !== null);
      used = usable.length === 0 ? (active.length === 0 ? 0 : null) : usable.reduce((n, r) => n + (b.measure === 'tokens' ? r.total : (r.cost_usd ?? 0)), 0);
      counted = new Set(usable.map((r) => r.provider));
    }
    return { ...b, since, used, state: used === null ? 'unknown' : used >= b.limit ? 'over' : used >= b.limit * NEAR ? 'near' : 'ok', not_counted: [...new Set(active.map((i) => i.provider))].filter((p) => !counted.has(p)) };
  });
}

const PERIOD_TEXT = { day: 'today', week: 'this week', month: 'this month' } as const;
export const budgetName = (b: Budget): string => `${[b.provider === null ? 'All agents' : PROVIDER_NAME[b.provider], ...(b.project === null ? [] : [b.project])].join(' · ')}: ${b.measure === 'cost' ? 'estimated cost' : b.measure} ${PERIOD_TEXT[b.period]}`;

/** Budgets that became near or over since the last call: each at most once per period and level. */
export function budgetAlerts(history: PersonalStore, now = Date.now()): { readonly id: string; readonly title: string; readonly body: string }[] {
  if (history.vault.get(VAULT_NAME) === undefined) return [];
  const before = new Set((history.vault.get(ALERTED) ?? '').split('\n'));
  const states = budgetStates(history, now).filter((b) => b.state === 'near' || b.state === 'over');
  const key = (b: BudgetState) => `${b.id}|${b.since}|${b.limit}|${b.state}`;
  const fresh = states.filter((b) => !before.has(key(b)));
  if (fresh.length === 0) return [];
  // Keys of the running periods only, so the list stays short.
  history.vault.set(ALERTED, [...[...before].filter((k) => states.some((b) => k.startsWith(`${b.id}|${b.since}|`))), ...fresh.map(key)].join('\n'));
  return fresh.map((b) => ({
    id: b.id,
    title: `Budget ${b.state === 'over' ? 'reached' : `${Math.floor(((b.used ?? 0) / b.limit) * 100)}% used`}: ${budgetName(b)}`,
    body: 'This is only a notice. A2A never stops or limits an agent.',
  }));
}
