/**
 * The daily workspace and project views (D-075, D-076): what needs the person, what happened today, how to pick a session
 * up again, and one project across agents. Computed on request from the personal history, for this computer's viewer only.
 *
 * Every number is counted from events the agents reported or measured between them. An overlap of two sessions is always
 * "potential": A2A sees that both edited files in the same project at the same time, never which files.
 */

import { PROVIDER_NAME, type Provider } from './event.js';
import { activityReport, localDay, type ActivityInput, type SessionActivity } from './personal-activity.js';
import type { Conversation, PersonalStore, UsageSums } from './personal-store.js';
import { deriveStatus, type SessionState, type SessionSummary, type StatusView } from './personal-summary.js';

const DAY = 86_400_000;
const IDLE = { idleMinutes: 5, quietMinutes: 15 };

export interface SessionRow {
  readonly session_ref: string;
  readonly provider: Provider;
  readonly title: string | null;
  readonly project: string | null;
  readonly branch: string | null;
  readonly turns: number;
  readonly last_at: string;
  readonly state: StatusView;
}

export const toRow = (c: Conversation, now: number): SessionRow => ({
  session_ref: c.session_ref,
  provider: c.provider,
  title: c.title,
  project: c.project,
  branch: c.branch,
  turns: c.turns,
  last_at: c.last_at,
  state: deriveStatus({ lastTurnStatus: c.last_turn_status, lastEvent: c.last_event, lastAt: c.last_at, ended: c.ended, now }),
});

/** Local midnight `days` days before `now`. */
export const dayStart = (now: number, days = 0): Date => {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - days);
};

export interface Totals {
  readonly sessions: number;
  readonly prompts: number;
  readonly tool_runs: number;
  readonly failures: number;
  readonly approvals: number;
  readonly active_ms: number;
  readonly waiting_for_you_ms: number;
}

const toolRuns = (s: SessionActivity) => Object.values(s.tools).reduce((a, n) => a + n, 0);
export const totalsOf = (sessions: readonly SessionActivity[]): Totals =>
  sessions.reduce<Totals>(
    (t, s) => ({
      sessions: t.sessions + 1,
      prompts: t.prompts + s.turns,
      tool_runs: t.tool_runs + toolRuns(s),
      failures: t.failures + s.tool_failures + s.turn_failures,
      approvals: t.approvals + s.permission_requests,
      active_ms: t.active_ms + s.active_ms,
      waiting_for_you_ms: t.waiting_for_you_ms + s.waiting_for_you_ms,
    }),
    { sessions: 0, prompts: 0, tool_runs: 0, failures: 0, approvals: 0, active_ms: 0, waiting_for_you_ms: 0 },
  );

/** Sessions' events in [from, to), analyzed as if nothing else were recorded. */
function between(inputs: readonly ActivityInput[], from: string, to: string, now: number) {
  const cut = inputs.map((i) => ({ ...i, events: i.events.filter((e) => e.at >= from && e.at < to) })).filter((i) => i.events.length > 0);
  return activityReport(cut, { days: 1, ...IDLE, now });
}

const PRIORITY: Partial<Record<SessionState, number>> = { needs_approval: 0, failed: 1, quiet: 2, your_turn: 3 };
/** A session that has waited longer than this is history, not today's work. */
const RECENT = 2 * DAY;

/** Open sessions of the last two days by what they need, and those that ended in the last day (D-094). */
export function live(history: PersonalStore, now = Date.now()) {
  const rows = history.conversations(300).filter((c) => now - Date.parse(c.last_at) <= RECENT).map((c) => ({ ...toRow(c, now), first_at: c.first_at }));
  const of = (...states: SessionState[]) => rows.filter((r) => states.includes(r.state.state));
  return {
    attention: of('needs_approval', 'failed').sort((a, b) => (PRIORITY[a.state.state] ?? 9) - (PRIORITY[b.state.state] ?? 9) || b.last_at.localeCompare(a.last_at)),
    working: of('working'),
    your_turn: of('your_turn'),
    quiet: of('quiet'),
    ended: of('ended').filter((r) => now - Date.parse(r.last_at) <= DAY).slice(0, 10),
  };
}

/** How far back the calendar goes. */
export const calendarStart = (now: number): string => dayStart(now, 26 * 7).toISOString();

export function today(history: PersonalStore, summaryOf: (ref: string) => SessionSummary | undefined, now = Date.now()) {
  const rows = history.conversations(300).map((c) => toRow(c, now));
  const fresh = rows.filter((r) => now - Date.parse(r.last_at) <= RECENT);
  const waiting = fresh.filter((r) => r.state.state in PRIORITY).sort((a, b) => (PRIORITY[a.state.state] ?? 9) - (PRIORITY[b.state.state] ?? 9) || b.last_at.localeCompare(a.last_at));
  const midnight = dayStart(now).toISOString();
  const calendar = history.calendar(calendarStart(now));
  const previousDay = calendar.map((d) => d.day).filter((d) => d < localDay(new Date(now).toISOString()) && d >= localDay(dayStart(now, 14).toISOString())).at(-1);
  const from = previousDay === undefined ? undefined : new Date(`${previousDay}T00:00:00`);
  const inputs = history.activityInputs(from?.toISOString() ?? midnight); // this day and the one shown beside it, no more
  const current = between(inputs, midnight, '\uffff', now);
  const previous = from === undefined || previousDay === undefined ? null : { day: previousDay, totals: totalsOf(between(inputs, from.toISOString(), dayStart(from.getTime(), -1).toISOString(), now).sessions) };
  const reported = (current.sessions.length > 0 ? current.sessions.map((s) => s.session_ref) : rows.slice(0, 5).map((r) => r.session_ref)).slice(0, 12).flatMap((ref) => {
    const row = rows.find((r) => r.session_ref === ref);
    const says = summaryOf(ref)?.reported.at(-1)?.text;
    return row === undefined || says === undefined ? [] : [{ session_ref: ref, title: row.title, provider: row.provider, project: row.project, text: says }];
  });
  return {
    generated_at: new Date(now).toISOString(),
    counts: Object.fromEntries((['needs_approval', 'failed', 'quiet', 'working', 'your_turn'] as const).map((state) => [state, fresh.filter((r) => r.state.state === state).length])),
    attention: waiting.filter((r) => r.state.state !== 'your_turn').slice(0, 12),
    your_turn: waiting.filter((r) => r.state.state === 'your_turn').slice(0, 8),
    working: fresh.filter((r) => r.state.state === 'working').slice(0, 12),
    recent: rows.slice(0, 8),
    totals: totalsOf(current.sessions),
    projects: current.projects,
    previous,
    reported: reported.slice(0, 6),
    calendar,
  };
}

// ------------------------------------------------------------------------------------------------ picking a session up

/** The agents' own commands for returning to a session; only IDs of the UUID form reach here. */
const RESUME: Readonly<Record<Provider, (id: string) => string>> = {
  'claude-code': (id) => `claude --resume ${id}`,
  codex: (id) => `codex resume ${id}`,
  antigravity: (id) => `agy --conversation ${id}`,
};
const PICKER: Readonly<Record<Provider, string>> = { 'claude-code': 'claude --resume', codex: 'codex resume', antigravity: 'agy' };

export function recovery(history: PersonalStore, summary: SessionSummary, ref: string) {
  const c = history.conversationInfo(ref);
  if (c === undefined) return undefined;
  const id = history.sessionId(ref);
  const line = (label: string, text: string | null | undefined) => (text === null || text === undefined || text === '' ? [] : [`- ${label}: ${text}`]);
  const context = [
    `# Where this session stands: ${c.title ?? 'untitled'}`,
    '',
    ...line('Agent', PROVIDER_NAME[c.provider]),
    ...line('Project', c.project === null ? null : `${c.project}${c.branch === null ? '' : ` (branch ${c.branch})`}`),
    ...line('First asked', summary.objective),
    ...(summary.instruction_changed ? line('Latest instruction', summary.latest_instruction) : []),
    ...line('Last observed', summary.last_activity === null ? null : `${summary.last_activity.text}, ${summary.last_activity.at}`),
    ...(summary.reported.length === 0 ? [] : ['', 'What the agent reported (its own words, not verified):', ...summary.reported.map((r) => `- ${r.text}`)]),
    ...(summary.problems.length === 0 ? [] : ['', 'Problems it mentioned:', ...summary.problems.map((p) => `- ${p}`)]),
    '',
  ].join('\n');
  return { provider: c.provider, command: id === undefined ? null : RESUME[c.provider](id), picker: PICKER[c.provider], context };
}

// ------------------------------------------------------------------------------------------------ projects

export interface Overlap {
  readonly project: string;
  /** Both branches when they are known and equal; null when at least one is unknown. */
  readonly branch: string | null;
  readonly from: string;
  readonly to: string;
  readonly sessions: readonly { readonly session_ref: string; readonly provider: Provider; readonly title: string | null }[];
}

/** Editing within this long of each other counts as the same time. */
const OVERLAP_GAP = 30 * 60_000;

/** Spans in which a session created or edited files, joined over gaps of `OVERLAP_GAP`. */
function editSpans(input: ActivityInput): [number, number][] {
  const spans: [number, number][] = [];
  for (const e of input.events) {
    if (e.activity !== 'edit' && e.activity !== 'create') continue;
    const at = Date.parse(e.at);
    const last = spans.at(-1);
    if (last !== undefined && at - last[1] <= OVERLAP_GAP) last[1] = at;
    else spans.push([at, at]);
  }
  return spans;
}

/**
 * Pairs of sessions that edited files in the same project within half an hour of each other, except on branches known to
 * differ. Inferred from times and labels only: the files are unknown to A2A, so none of this is a confirmed conflict.
 */
export function overlaps(inputs: readonly ActivityInput[], branchOf: ReadonlyMap<string, string>): Overlap[] {
  const found: Overlap[] = [];
  const labelled = inputs.filter((i) => i.project !== null).map((i) => ({ input: i, spans: editSpans(i) }));
  for (let a = 0; a < labelled.length; a += 1) {
    for (let b = a + 1; b < labelled.length; b += 1) {
      const [x, y] = [labelled[a], labelled[b]];
      if (x === undefined || y === undefined || x.input.project !== y.input.project) continue;
      const [bx, by] = [branchOf.get(x.input.session_ref), branchOf.get(y.input.session_ref)];
      if (bx !== undefined && by !== undefined && bx !== by) continue;
      const shared = x.spans.flatMap((s) => y.spans.filter((t) => s[0] <= t[1] + OVERLAP_GAP && t[0] <= s[1] + OVERLAP_GAP).map((t) => [Math.min(s[0], t[0]), Math.max(s[1], t[1])] as const)).at(-1);
      if (shared === undefined) continue;
      found.push({
        project: x.input.project as string,
        branch: bx !== undefined && bx === by ? bx : null,
        from: new Date(shared[0]).toISOString(),
        to: new Date(shared[1]).toISOString(),
        sessions: [x, y].map(({ input }) => ({ session_ref: input.session_ref, provider: input.provider, title: input.title })),
      });
    }
  }
  return found.sort((a, b) => b.to.localeCompare(a.to)).slice(0, 50);
}

const latestBranches = (history: PersonalStore, refs: readonly string[]) => {
  const branches = history.branches(refs);
  const latest = new Map<string, string>();
  for (const b of branches) if (!latest.has(b.session_ref)) latest.set(b.session_ref, b.branch);
  return { branches, latest };
};

/** Every project with activity in the period, busiest first; sessions without a project are counted apart. */
export function projects(history: PersonalStore, days: number, now = Date.now()) {
  const inputs = history.activityInputs(dayStart(now, days - 1).toISOString());
  const report = activityReport(inputs, { days, ...IDLE, now });
  const { latest } = latestBranches(history, inputs.map((i) => i.session_ref));
  const overlapping = overlaps(inputs, latest);
  const names = [...new Set(report.sessions.map((s) => s.project))];
  const list = names.map((project) => {
    const sessions = report.sessions.filter((s) => s.project === project);
    return {
      project,
      ...totalsOf(sessions),
      providers: [...new Set(sessions.map((s) => s.provider))],
      last_at: sessions.reduce((a, s) => (s.last_at > a ? s.last_at : a), ''),
      overlaps: overlapping.filter((o) => o.project === project).length,
    };
  });
  return { days, projects: list.filter((p) => p.project !== null).sort((a, b) => b.last_at.localeCompare(a.last_at)), unassigned: list.find((p) => p.project === null) ?? null };
}

/** One project across agents. `undefined` when it has no recorded activity in the period. */
export function project(history: PersonalStore, name: string, days: number, now = Date.now()) {
  const since = dayStart(now, days - 1).toISOString();
  const inputs = history.activityInputs(since).filter((i) => i.project === name);
  if (inputs.length === 0) return undefined;
  const report = activityReport(inputs, { days, ...IDLE, now });
  const { branches, latest } = latestBranches(history, inputs.map((i) => i.session_ref));
  const usage = history.usageRows(since).filter((u) => u.project === name);
  const byDay = new Map(report.daily.map((d) => [d.day, new Map<Provider, Set<string>>()]));
  const prompts = new Map<string, Map<Provider, number>>();
  for (const i of inputs) {
    for (const e of i.events) {
      const day = localDay(e.at);
      const seen = byDay.get(day);
      if (seen !== undefined) (seen.get(i.provider) ?? seen.set(i.provider, new Set()).get(i.provider))?.add(i.session_ref);
      if (e.type === 'prompt_submit') {
        const p = prompts.get(day) ?? prompts.set(day, new Map()).get(day);
        p?.set(i.provider, (p.get(i.provider) ?? 0) + 1);
      }
    }
  }
  const providers = [...new Set(report.sessions.map((s) => s.provider))].map((provider) => ({
    provider,
    ...totalsOf(report.sessions.filter((s) => s.provider === provider)),
    /** Null when this agent exported no usage for the period: unknown, not zero. */
    tokens: sumOf(usage.filter((u) => u.provider === provider)),
  }));
  const timeline = inputs
    .flatMap((i) =>
      i.events
        .filter((e) => ['session_start', 'session_end', 'agent_exit', 'agent_stop', 'agent_turn_failure', 'permission_request', 'prompt_submit'].includes(e.type))
        .map((e) => ({ at: e.at, type: e.type, session_ref: i.session_ref, provider: i.provider, title: i.title })),
    )
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 200);
  const branchList = [...new Set(branches.map((b) => b.branch))].map((branch) => {
    const on = branches.filter((b) => b.branch === branch);
    return { branch, sessions: on.length, last_at: on.reduce((a, b) => (b.last_at > a ? b.last_at : a), '') };
  });
  return {
    project: name,
    days,
    totals: totalsOf(report.sessions),
    tokens: sumOf(usage),
    providers,
    daily: [...byDay.keys()].sort().map((day) => ({
      day,
      active_ms: report.daily.find((d) => d.day === day)?.active_ms ?? 0,
      sessions: Object.fromEntries([...(byDay.get(day) ?? [])].map(([p, set]) => [p, set.size])),
      prompts: Object.fromEntries(prompts.get(day) ?? []),
    })),
    branches: branchList.sort((a, b) => b.last_at.localeCompare(a.last_at)),
    sessions: report.sessions.map((s) => {
      const c = history.conversationInfo(s.session_ref);
      return { ...(c === undefined ? {} : { row: toRow(c, now) }), active_ms: s.active_ms, tool_runs: toolRuns(s), failures: s.tool_failures + s.turn_failures, prompts: s.turns };
    }),
    timeline,
    overlaps: overlaps(inputs, latest),
  };
}

export interface TokenTotals {
  readonly total: number;
  readonly output: number;
  readonly requests: number;
  readonly cost_usd: number | null;
  readonly incomplete: boolean;
}

/** Requests were made, but none said how many tokens it used (they failed): that is unknown, not zero (D-089). */
export const nothingReported = (s: UsageSums): boolean => s.requests > 0 && s.missing_input === s.requests && s.missing_output === s.requests;

/** Token sums; null without a single request that reported any. */
export function sumOf(rows: readonly UsageSums[]): TokenTotals | null {
  if (rows.every(nothingReported)) return null;
  const costed = rows.filter((r) => r.cost_usd !== null);
  return {
    total: rows.reduce((a, r) => a + r.total, 0),
    output: rows.reduce((a, r) => a + r.output, 0),
    requests: rows.reduce((a, r) => a + r.requests, 0),
    cost_usd: costed.length === 0 ? null : costed.reduce((a, r) => a + (r.cost_usd ?? 0), 0),
    incomplete: rows.some((r) => r.missing_input + r.missing_output + r.missing_cache > 0),
  };
}

// ------------------------------------------------------------------------------------------------ daily and weekly reports

export interface ReportOptions {
  readonly period: 'day' | 'week';
  /** A local day inside the period (YYYY-MM-DD). */
  readonly date: string;
  readonly project?: string;
  /** Include session names and the agents' own words. Off for anything that leaves this computer. */
  readonly words: boolean;
}

export function report(history: PersonalStore, summaryOf: (ref: string) => SessionSummary | undefined, options: ReportOptions, now = Date.now()) {
  const day = new Date(`${options.date}T00:00:00`);
  // Weeks start on Monday, as in the usage view.
  const from = options.period === 'day' ? day : dayStart(day.getTime(), (day.getDay() + 6) % 7);
  const to = dayStart(from.getTime(), options.period === 'day' ? -1 : -7);
  const [since, until] = [from.toISOString(), to.toISOString()];
  const inputs = history.activityInputs(since).filter((i) => options.project === undefined || i.project === options.project);
  const activity = between(inputs, since, until, now);
  const usage = history.usageRows(since, until).filter((u) => options.project === undefined || u.project === options.project);
  const { latest } = latestBranches(history, activity.sessions.map((s) => s.session_ref));
  const within = inputs.map((i) => ({ ...i, events: i.events.filter((e) => e.at >= since && e.at < until) }));
  const groups = [...new Set(activity.sessions.map((s) => s.project))].map((name) => {
    const sessions = activity.sessions.filter((s) => s.project === name);
    return {
      project: name,
      ...totalsOf(sessions),
      tokens: sumOf(usage.filter((u) => u.project === name)),
      sessions_list: sessions.map((s) => ({
        session_ref: s.session_ref,
        provider: s.provider,
        prompts: s.turns,
        active_ms: s.active_ms,
        failures: s.tool_failures + s.turn_failures,
        ...(options.words ? { title: s.title, reported: summaryOf(s.session_ref)?.reported.at(-1)?.text ?? null } : {}),
      })),
    };
  });
  const last = dayStart(to.getTime(), 1);
  // The same length of time before, for comparison.
  const earlier = dayStart(from.getTime(), options.period === 'day' ? 1 : 7).toISOString();
  const mine = (one: { readonly project: string | null }) => options.project === undefined || one.project === options.project;
  const before = between(history.activityInputs(earlier).filter(mine), earlier, since, now).sessions;
  const usageBefore = history.usageRows(earlier, since).filter(mine);
  const models = [...new Set(usage.map((u) => JSON.stringify([u.provider, u.model])))].map((key) => {
    const [provider, model] = JSON.parse(key) as [Provider, string | null];
    return { provider, model, tokens: sumOf(usage.filter((u) => u.provider === provider && u.model === model)) };
  });
  return {
    period: options.period,
    from: localDay(since),
    to: localDay(last.toISOString()),
    /** The period is not over: the numbers will still grow. */
    open: to.getTime() > now,
    project: options.project ?? null,
    totals: totalsOf(activity.sessions),
    providers: [...new Set(activity.sessions.map((s) => s.provider))].map((provider) => ({ provider, ...totalsOf(activity.sessions.filter((s) => s.provider === provider)), tokens: sumOf(usage.filter((u) => u.provider === provider)) })),
    tokens: sumOf(usage),
    /** Null when nothing was recorded then. */
    previous: before.length === 0 ? null : { totals: totalsOf(before), tokens: sumOf(usageBefore) },
    models: models.sort((a, b) => (b.tokens?.total ?? 0) - (a.tokens?.total ?? 0)),
    projects: groups.sort((a, b) => b.active_ms - a.active_ms),
    overlaps: overlaps(within, latest).length,
  };
}

export type Report = ReturnType<typeof report>;

const minutes = (ms: number) => (ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** One line: user text must not start a heading or a list of its own. */
const flat = (text: string) => text.replace(/\s+/g, ' ').replace(/^[#>*+-]+\s*/, '').trim();

/** The report as Markdown, for a file, a message or a stand-up. */
export function reportMarkdown(r: Report): string {
  const title = r.period === 'day' ? `Daily report, ${r.from}` : `Weekly report, ${r.from} to ${r.to}`;
  const tokens = (t: TokenTotals | null) => (t === null ? 'no token usage reported' : `${t.total.toLocaleString('en-US')} tokens reported by the agents${t.incomplete ? ' (some numbers missing)' : ''}`);
  const line = (t: Totals) => `${count(t.sessions, 'session')}, ${count(t.prompts, 'prompt')}, ${count(t.tool_runs, 'tool run')}, ${count(t.failures, 'failure')}, ${minutes(t.active_ms)} observed activity`;
  return [
    `# ${title}${r.project === null ? '' : `: ${r.project}`}`,
    '',
    ...(r.open ? ['_The period is not over yet._', ''] : []),
    `${line(r.totals)}; ${tokens(r.tokens)}.`,
    ...(r.overlaps > 0 ? [`${count(r.overlaps, 'potential overlap')} (two sessions editing the same project at the same time; inferred, not a confirmed conflict).`] : []),
    ...(r.previous === null ? [] : ['', `The ${r.period} before: ${line(r.previous.totals)}; ${tokens(r.previous.tokens)}.`]),
    '',
    '## Agents',
    '',
    ...(r.providers.length === 0 ? ['No activity recorded.'] : r.providers.map((p) => `- ${PROVIDER_NAME[p.provider]}: ${line(p)}; ${tokens(p.tokens)}`)),
    ...(r.models.length === 0
      ? []
      : ['', '## Models', '', ...r.models.map((m) => `- ${m.model ?? 'Model not reported'} (${PROVIDER_NAME[m.provider]}): ${tokens(m.tokens)}${m.tokens === null || m.tokens.cost_usd === null ? '' : `, $${m.tokens.cost_usd.toFixed(2)} API-equivalent estimate by the agent, not a bill`}`)]),
    ...r.projects.flatMap((p) => [
      '',
      `## ${p.project ?? 'No project'}`,
      '',
      `${line(p)}; ${tokens(p.tokens)}.`,
      '',
      ...p.sessions_list.map((s) => {
        const said = s.reported === null || s.reported === undefined ? '' : `\n  - The agent reported: ${flat(s.reported)}`;
        return `- ${s.title === undefined ? PROVIDER_NAME[s.provider] : `${flat(s.title ?? 'Untitled')} (${PROVIDER_NAME[s.provider]})`}: ${count(s.prompts, 'prompt')}, ${minutes(s.active_ms)}${s.failures > 0 ? `, ${count(s.failures, 'failure')}` : ''}${said}`;
      }),
    ]),
    '',
    'Counted from events the agents reported to A2A on this computer. Activity time is time between events at most 5 minutes apart, not work done.',
    '',
  ].join('\n');
}
