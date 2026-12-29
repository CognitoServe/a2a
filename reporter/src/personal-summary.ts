/**
 * Deterministic summaries of a personal conversation (Level 2 Block 2, D-059): what the person asked, what A2A
 * observed, what the agent said it did, and whether the session needs attention. No model, no network: sentences are
 * taken from the person's own prompts and the agent's own final messages and labelled as such; activity comes only
 * from observed Level 1 events. Nothing is invented: a missing prompt or message gives `null`, not a guess.
 *
 * Summaries are as private as the conversation: computed in the reporter for the local viewer only, never stored,
 * never sent. Text work is bounded (`SCAN_CHARS` per text, linear patterns) and never runs in a hook's path.
 */

import { isToolRun, type Provider } from './event.js';
import { withoutWrappers, type ConversationPage, type TimelineEvent, type Turn, type UsageRow } from './personal-store.js';

/** Characters of each prompt or message that summaries look at. */
const SCAN_CHARS = 8000;
const ASKED_CHARS = 180;
const SAYS_CHARS = 240;
const PROBLEM_CHARS = 200;
/** Without a final message, activity older than this no longer counts as "working". */
export const QUIET_MS = 10 * 60_000;

export type TurnOutcome = 'completed' | 'ended' | 'no_message' | 'failed' | 'interrupted' | 'running';
export type SessionState = 'working' | 'needs_approval' | 'your_turn' | 'failed' | 'ended' | 'quiet' | 'empty';

export interface Observed {
  /** Tools started, per Level 1 category. */
  readonly tools: Readonly<Record<string, number>>;
  readonly tool_failures: number;
  readonly permissions: number;
  readonly events: number;
}

/** Token usage summed over requests (D-061); `null` when the agent exported none for this span. */
export interface TokenUse {
  readonly requests: number;
  readonly input: number;
  readonly cache_read: number;
  readonly cache_write: number;
  readonly output: number;
  readonly total: number;
  /** Requests that lacked one of the numbers (counted as unknown, not zero). */
  readonly incomplete: number;
  readonly cost_usd: number | null;
  readonly models: readonly string[];
}

export function sumUsage(rows: readonly UsageRow[]): TokenUse | null {
  // Requests that failed report no numbers at all: unknown, not zero (D-089).
  if (rows.every((r) => r.input === null && r.output === null)) return null;
  let input = 0, cacheRead = 0, cacheWrite = 0, output = 0, incomplete = 0, cost = 0, costed = 0;
  const models = new Set<string>();
  for (const r of rows) {
    if (r.input === null || r.output === null || r.cache_read === null || r.cache_write === null) incomplete += 1;
    input += r.input ?? 0;
    cacheRead += r.cache_read ?? 0;
    cacheWrite += r.cache_write ?? 0;
    output += r.output ?? 0;
    if (r.cost_usd !== null) {
      cost += r.cost_usd;
      costed += 1;
    }
    if (r.model !== null) models.add(r.model);
  }
  return { requests: rows.length, input, cache_read: cacheRead, cache_write: cacheWrite, output, total: input + cacheRead + cacheWrite + output, incomplete, cost_usd: costed === 0 ? null : Math.round(cost * 1e6) / 1e6, models: [...models] };
}

export interface TurnSummary {
  readonly seq: number;
  readonly tokens: TokenUse | null;
  /** The person's request: the first sentence of the prompt (their words), or null when no prompt was recorded. */
  readonly asked: string | null;
  readonly observed: Observed;
  /** The agent's own claim: the first sentences of its final message, or null. */
  readonly agent_says: string | null;
  /** The agent's message claims that tests passed; A2A did not verify it. */
  readonly claims_tests_passed: boolean;
  /** Sentences of the final message that mention a problem (the agent's words). */
  readonly problems: readonly string[];
  readonly outcome: TurnOutcome;
  readonly started_at: string | null;
  readonly ended_at: string | null;
}

export interface StatusView {
  readonly state: SessionState;
  /** Why, in plain words, from observed evidence. */
  readonly reason: string;
  /** Set when the person should look: the reason, short. */
  readonly attention: string | null;
}

export interface SessionSummary extends StatusView {
  /** The first recorded request (the person's words). */
  readonly objective: string | null;
  readonly latest_instruction: string | null;
  /** The latest request differs from the first one (both shown; A2A does not judge how). */
  readonly instruction_changed: boolean;
  readonly observed: Observed;
  /** The agent's latest claims, newest last (at most three turns). */
  readonly reported: readonly { readonly seq: number; readonly text: string }[];
  /** Problems the agent mentioned in its latest final message. */
  readonly problems: readonly string[];
  readonly last_activity: { readonly at: string; readonly text: string } | null;
  readonly tokens: TokenUse | null;
  readonly started_at: string;
  readonly last_at: string;
  readonly duration_ms: number;
  readonly turns: readonly TurnSummary[];
}

// ------------------------------------------------------------------------------------------------ text

/**
 * Readable plain text: wrapper blocks agents inject, code blocks and Markdown marks removed; bounded. No pattern may look
 * further than a fixed distance or past the character it starts with: this runs in the process that answers the hooks (FA-02).
 */
export function plainText(text: string): string {
  return withoutWrappers(text.slice(0, SCAN_CHARS))
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/\[([^[\]\n]*)\]\([^)[\n]*\)/g, '$1')
    .replace(/^[ \t]*(#{1,6}|>|[-*+]|\d{1,4}[.)])[ \t]+/gm, '')
    .replace(/(\*\*|__|\*|_)(?=\S)([^*_\n]*?\S)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Sentences, cut at `.`, `!`, `?` or a line break in the original. */
function sentences(plain: string): string[] {
  return plain.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 1);
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Leading sentences up to `max` characters. */
function lead(all: readonly string[], max: number): string | null {
  if (all.length === 0) return null;
  let out = all[0] as string;
  for (const next of all.slice(1)) {
    if (out.length + next.length + 1 > max) break;
    out = `${out} ${next}`;
  }
  return clip(out, max);
}

const PROBLEM = /\b(fail(?:ed|s|ing|ure|ures)?|errors?|exceptions?|unable|couldn'?t|could not|can'?t|cannot|blocked|broken|crash(?:ed|es)?|not (?:able|working|fixed|resolved|found)|didn'?t|did not|timed? ?out)\b/i;
const NOT_A_PROBLEM = /\b(?:no|without|zero|0|none|never)\s+(?:\w+\s+)?(?:errors?|failures?|failed|problems?|issues?)\b|\ball\s+(?:\d+\s+)?(?:tests?\s+)?pass/i;
/** A sentence that says a problem went away ("should now stop", "fixed", "no longer fails"), unless negated. */
const RESOLVED = /\b(?:should (?:now )?(?:stop|go away|disappear|be (?:gone|fixed|resolved))|(?:is|are|was|were|has been|have been|now) (?:fixed|resolved|gone)|no longer|stopped (?:failing|happening))\b/i;
const NEGATED_RESOLVED = /\b(?:not|n't|never)\s+(?:\w+\s+)?(?:fixed|resolved|gone|stop)/i;
const TESTS_PASSED = /\btests?\b[^.!?]{0,80}\b(?:pass(?:ed|es|ing)?|green|succeed(?:ed|s)?)\b|\b\d+\s+(?:tests?\s+)?(?:passed|passing)\b/i;

function problemsIn(all: readonly string[]): string[] {
  return all
    .slice(0, 80)
    .filter((s) => PROBLEM.test(s) && !NOT_A_PROBLEM.test(s) && !(RESOLVED.test(s) && !NEGATED_RESOLVED.test(s)))
    .slice(0, 2)
    .map((s) => clip(s, PROBLEM_CHARS));
}

// ------------------------------------------------------------------------------------------------ activity

/**
 * Tool counts kept on the turn itself (Block 1 and earlier) for a turn whose timeline holds no tool starts: older
 * history and events from before the timeline existed. Still observed activity, never inferred.
 */
function withTurnCounts(observed: Observed, turn: Turn): Observed {
  if (Object.keys(observed.tools).length > 0) return observed;
  const tools: Record<string, number> = {};
  for (const [kind, count] of Object.entries(turn.activity ?? {})) if (typeof count === 'number' && count > 0) tools[kind] = count;
  return { ...observed, tools };
}

function sumTools(turns: readonly TurnSummary[]): Record<string, number> {
  const tools: Record<string, number> = {};
  for (const t of turns) for (const [kind, count] of Object.entries(t.observed.tools)) tools[kind] = (tools[kind] ?? 0) + count;
  return tools;
}

function observe(events: readonly TimelineEvent[], provider: Provider): Observed {
  const tools: Record<string, number> = {};
  let failures = 0;
  let permissions = 0;
  for (const e of events) {
    if (isToolRun(provider, e.type)) tools[e.activity ?? 'other'] = (tools[e.activity ?? 'other'] ?? 0) + 1;
    if (e.type === 'tool_use_failure') failures += 1;
    else if (e.type === 'permission_request') permissions += 1;
  }
  return { tools, tool_failures: failures, permissions, events: events.length };
}

const ACTIVITY: Readonly<Record<string, string>> = {
  read: 'reading files',
  search: 'searching the code',
  edit: 'editing files',
  create: 'writing a file',
  command: 'running a command',
  web: 'using the web',
  delegate: 'delegating to a sub-agent',
  other: 'using a tool',
};

/** One observed event in words (never content). */
export function describeEvent(e: TimelineEvent): string {
  const what = ACTIVITY[e.activity ?? 'other'] ?? 'using a tool';
  switch (e.type) {
    case 'tool_use_start':
      return `Started ${what}`;
    case 'tool_use_end':
      return `Finished ${what}`;
    case 'tool_use_failure':
      return `Failed while ${what}`;
    case 'permission_request':
      return `Asked permission for ${what}`;
    case 'prompt_submit':
      return 'Received your instruction';
    case 'agent_stop':
      return 'Finished its turn';
    case 'agent_turn_failure':
      return 'Its turn failed';
    case 'session_start':
      return 'Session started';
    case 'session_end':
      return 'Session ended';
    case 'not_kept':
      return 'Later events were not kept for a while';
    default:
      return 'Activity';
  }
}

const startOf = (t: Turn) => t.prompt_at ?? t.response_at ?? '';

// ------------------------------------------------------------------------------------------------ status

const clock = (iso: string) => iso.slice(11, 16);

/** The session's state from evidence: the last turn, the last observed event, an observed end. */
export function deriveStatus(input: {
  readonly lastTurnStatus: string | null;
  readonly lastEvent: { readonly type: string; readonly at: string } | null;
  readonly lastAt: string;
  readonly ended: boolean;
  readonly now: number;
}): StatusView {
  const { lastTurnStatus, lastEvent, ended, now } = input;
  if (ended) return { state: 'ended', reason: 'The agent reported that the session ended.', attention: null };
  if (lastEvent?.type === 'permission_request') {
    return { state: 'needs_approval', reason: `It asked for permission at ${clock(lastEvent.at)} UTC; nothing observed since.`, attention: 'Waiting for your approval' };
  }
  if (lastTurnStatus === 'failed') return { state: 'failed', reason: 'The agent reported that its last turn failed.', attention: 'Last turn failed' };
  if (lastTurnStatus === 'final' || lastTurnStatus === 'none' || lastTurnStatus === 'unavailable') {
    return { state: 'your_turn', reason: 'The agent finished its last turn; it is waiting for your next instruction.', attention: null };
  }
  if (lastTurnStatus === null && lastEvent === null) return { state: 'empty', reason: 'Nothing was recorded for this session yet.', attention: null };
  const last = lastEvent?.at ?? input.lastAt;
  const quiet = now - Date.parse(last);
  if (quiet <= QUIET_MS) return { state: 'working', reason: `Activity observed at ${clock(last)} UTC; no final message yet.`, attention: null };
  return {
    state: 'quiet',
    reason: `No activity since ${clock(last)} UTC and no final message: it was interrupted, is waiting in the agent, or its end was not observed.`,
    attention: 'Quiet without a final message',
  };
}

// ------------------------------------------------------------------------------------------------ summaries

type Words = Pick<TurnSummary, 'asked' | 'agent_says' | 'claims_tests_passed' | 'problems'>;

/** What a turn's two texts say; the only costly part of a summary. */
function wordsIn(turn: Turn): Words {
  const said = turn.response === null ? '' : plainText(turn.response);
  const says = sentences(said);
  return {
    asked: lead(turn.prompt === null ? [] : sentences(plainText(turn.prompt)), ASKED_CHARS),
    agent_says: lead(says, SAYS_CHARS),
    claims_tests_passed: TESTS_PASSED.test(said),
    problems: problemsIn(says),
  };
}

export function summarizeTurn(turn: Turn, events: readonly TimelineEvent[], isLast: boolean, ended: boolean, usage: readonly UsageRow[] = [], provider: Provider = 'claude-code', words: Words = wordsIn(turn)): TurnSummary {
  const outcome: TurnOutcome =
    turn.response_status === 'final'
      ? 'completed'
      : turn.response_status === 'unavailable'
        ? 'ended'
      : turn.response_status === 'none'
        ? 'no_message'
        : turn.response_status === 'failed'
          ? 'failed'
          : isLast && !ended
            ? 'running'
            : 'interrupted';
  const lastEvent = events.at(-1);
  return {
    seq: turn.seq,
    tokens: sumUsage(usage),
    ...words,
    observed: withTurnCounts(observe(events, provider), turn),
    outcome,
    started_at: turn.prompt_at ?? turn.response_at ?? events[0]?.at ?? null,
    ended_at: turn.response_at ?? (outcome === 'interrupted' ? (lastEvent?.at ?? null) : null),
  };
}

export function summarizeConversation(page: ConversationPage, now = Date.now(), words?: ReadonlyMap<number, Words>): SessionSummary {
  const { conversation, turns, timeline, ended } = page;
  const perTurn = turns.map((turn, i) => {
    const next = turns[i + 1];
    const from = i === 0 ? '' : startOf(turn);
    const until = next === undefined ? '\uffff' : startOf(next);
    const events = timeline.filter((e) => e.at >= from && e.at < until && e.type !== 'prompt_submit');
    const usage = (page.usage ?? []).filter((u) => u.at >= from && u.at < until);
    return summarizeTurn(turn, events, next === undefined, ended, usage, conversation.provider, words?.get(turn.seq));
  });
  const asked = perTurn.filter((t) => t.asked !== null);
  const objective = asked[0]?.asked ?? null;
  const latest = asked.at(-1)?.asked ?? null;
  const lastTurn = turns.at(-1);
  const lastEvent = timeline.at(-1) ?? null;
  const status = deriveStatus({ lastTurnStatus: lastTurn?.response_status ?? null, lastEvent, lastAt: conversation.last_at, ended, now });
  const lastSummary = perTurn.at(-1);
  const problems = lastSummary?.problems ?? [];
  return {
    ...status,
    attention: status.attention ?? (problems.length > 0 ? 'The agent mentions a problem' : null),
    objective,
    latest_instruction: latest,
    instruction_changed: asked.length > 1 && objective !== latest,
    observed: { ...observe(timeline, conversation.provider), tools: sumTools(perTurn) },
    reported: perTurn.filter((t) => t.agent_says !== null).slice(-3).map((t) => ({ seq: t.seq, text: t.agent_says as string })),
    problems,
    last_activity: lastEvent === null ? null : { at: lastEvent.at, text: describeEvent(lastEvent) },
    tokens: sumUsage(page.usage ?? []),
    started_at: conversation.first_at,
    last_at: conversation.last_at,
    duration_ms: Math.max(0, Date.parse(conversation.last_at) - Date.parse(conversation.first_at)),
    turns: perTurn,
  };
}

/** Turns read at a time; each can hold two texts of 256 KB. */
const TURNS_PER_STEP = 10;
const PAUSE_AFTER_MS = 20;

/**
 * The summary of a whole conversation, however long, in small steps: whatever else waits, the hooks above all, gets its
 * turn after every few milliseconds of work (FA-02). `undefined` when there is no such conversation.
 */
export async function summarizeStored(read: (page: { readonly limit: number; readonly before?: number }) => ConversationPage | undefined, now = Date.now()): Promise<SessionSummary | undefined> {
  const pages: ConversationPage[] = [];
  const words = new Map<number, Words>();
  let since = performance.now();
  for (let before: number | undefined; ; ) {
    const page = read({ limit: TURNS_PER_STEP, ...(before === undefined ? {} : { before }) });
    if (page === undefined) return undefined; // never there, or deleted meanwhile
    for (const turn of page.turns) words.set(turn.seq, wordsIn(turn));
    // The texts themselves are not needed any more, and all of them together could be the whole history.
    pages.push({ ...page, turns: page.turns.map((turn) => ({ ...turn, prompt: null, response: null })) });
    before = page.turns[0]?.seq;
    if (!page.has_earlier || before === undefined) break;
    if (performance.now() - since < PAUSE_AFTER_MS) continue;
    await new Promise((resolve) => { setImmediate(resolve); });
    since = performance.now();
  }
  const latest = pages[0] as ConversationPage;
  pages.reverse();
  return summarizeConversation({ ...latest, turns: pages.flatMap((p) => p.turns), timeline: pages.flatMap((p) => p.timeline), usage: pages.flatMap((p) => p.usage) }, now, words);
}
