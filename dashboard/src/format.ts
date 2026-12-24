/** Display names, descriptions, colours and time formatting. */

import type { Activity, ApiErrorCode, EventType, HistoryNote, Provider, SessionStatus, SessionView, TimelineEvent } from './api/types.ts';

export const STATUS_LABEL: Readonly<Record<SessionStatus, string>> = {
  idle: 'Idle',
  needs_approval: 'Needs approval',
  failed: 'Failed',
  lost_contact: 'Lost contact',
  your_turn: 'Your turn',
  working: 'Working',
  ended: 'Ended',
};

/** Counter order: the API's attention order (D-030). */
export const STATUS_ORDER: readonly SessionStatus[] = ['needs_approval', 'failed', 'lost_contact', 'your_turn', 'idle', 'working', 'ended'];

/** Meanings from docs/PRODUCT.md. */
export const STATUS_DESCRIPTION: Readonly<Record<SessionStatus, string>> = {
  idle: 'Open and waiting for its first instruction. No turn has been observed yet.',
  working: 'Currently performing work.',
  needs_approval: 'Waiting for a permission decision.',
  your_turn: 'Finished responding. This does not mean the task succeeded.',
  failed: 'The agent turn ended with an error.',
  lost_contact: 'No heartbeat or event from its reporter for 90 seconds or more. The agent may still be running; this is not Ended.',
  ended: 'Session closed.',
};

/**
 * How each state looks (D-072). `chip` has three weights: filled for what needs a person, tinted for what is going on,
 * and no background for what can wait. `lit` is the state's colour for panels that report it.
 */
export const STATUS_TONE: Readonly<Record<SessionStatus, { readonly text: string; readonly chip: string; readonly lit: string }>> = {
  needs_approval: { text: 'text-approval', chip: 'bg-approval/16 font-semibold text-approval', lit: 'var(--color-approval)' },
  failed: { text: 'text-failed', chip: 'bg-failed/16 font-semibold text-failed', lit: 'var(--color-failed)' },
  lost_contact: { text: 'text-lost', chip: 'bg-lost/10 font-medium text-lost', lit: 'var(--color-lost)' },
  your_turn: { text: 'text-turn', chip: 'bg-turn/10 font-medium text-turn', lit: 'var(--color-turn)' },
  idle: { text: 'text-idle', chip: 'font-medium text-idle', lit: 'var(--color-idle)' },
  working: { text: 'text-working', chip: 'bg-working/10 font-medium text-working', lit: 'var(--color-working)' },
  ended: { text: 'text-ended', chip: 'font-medium text-ended', lit: 'var(--color-ended)' },
};

export const PROVIDER_LABEL: Readonly<Record<Provider, string>> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

export const EVENT_LABEL: Readonly<Record<EventType, string>> = {
  session_start: 'Session opened',
  prompt_submit: 'You sent an instruction',
  tool_use_start: 'Tool call started',
  tool_use_end: 'Tool call finished',
  tool_use_failure: 'Tool call failed',
  permission_request: 'Permission requested',
  agent_stop: 'Finished responding',
  agent_turn_failure: 'Turn failed',
  session_end: 'Session ended',
  agent_exit: 'Agent process exited (no end reported)',
};

export const ERROR_MESSAGE: Readonly<Record<ApiErrorCode, string>> = {
  rate_limited: 'Too many requests from this sign-in',
  unauthorized: 'The server rejected the dashboard’s credentials.',
  not_found: 'The session was not found.',
  invalid_query: 'The server rejected the request.',
  invalid_cursor: 'The server rejected the page position.',
  invalid_session_ref: 'The session reference is not valid.',
  malformed_request: 'The server rejected the request.',
  storage_unavailable: 'The server cannot read session data right now.',
  internal_error: 'The server failed to answer.',
};

/** Compact duration: 45s, 4m 05s, 1h 02m, 3d 4h. Negative durations (clock skew) show as 0s. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export const elapsedSince = (iso: string, now: number) => formatDuration(now - Date.parse(iso));

/** Local wall-clock time with seconds, 24-hour. */
export const formatClock = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour12: false });

const pad = (n: number) => String(n).padStart(2, '0');

/** Local calendar date, `YYYY-MM-DD`. */
export function formatDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The local zone's offset at that instant, `UTC+05:30` / `UTC-08:00` / `UTC`. */
export function zoneLabel(iso: string): string {
  const minutes = -new Date(iso).getTimezoneOffset();
  if (minutes === 0) return 'UTC';
  const abs = Math.abs(minutes);
  return `UTC${minutes > 0 ? '+' : '-'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** `2026-12-20 15:10:00 UTC+05:30`: local date and time with the zone, for single timestamps. */
export const formatDateTime = (iso: string) => `${formatDate(iso)} ${formatClock(iso)} ${zoneLabel(iso)}`;

/** `17:05` today, `2026-12-20 17:05` on another day: compact local start times for cards. */
export function formatWhen(iso: string, now: number): string {
  const clock = formatClock(iso).slice(0, 5);
  return formatDate(iso) === formatDate(new Date(now).toISOString()) ? clock : `${formatDate(iso)} ${clock}`;
}

/** What a tool of each category does, as an ongoing action and as a finished one (D-045). */
export const ACTIVITY_TEXT: Readonly<Record<Activity, { readonly now: string; readonly noun: string }>> = {
  read: { now: 'Reading files', noun: 'reading files' },
  search: { now: 'Searching the codebase', noun: 'searching the codebase' },
  edit: { now: 'Editing files', noun: 'editing files' },
  create: { now: 'Writing a new file', noun: 'writing a file' },
  command: { now: 'Running a terminal command', noun: 'running a terminal command' },
  web: { now: 'Using the web', noun: 'using the web' },
  delegate: { now: 'Delegating to a sub-agent', noun: 'delegating to a sub-agent' },
  other: { now: 'Using a tool', noun: 'using a tool' },
};

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * One plain sentence about what the session was last observed doing, from its status, latest event type and latest
 * activity category only. Never more than the evidence: a finished tool call says "last", not "now".
 */
export function describeActivity(session: Pick<SessionView, 'status' | 'last_event_type' | 'last_activity'>): string {
  const activity = session.last_activity === null ? undefined : ACTIVITY_TEXT[session.last_activity];
  switch (session.status) {
    case 'idle':
      return 'Waiting for your first instruction';
    case 'needs_approval':
      return activity === undefined ? 'Waiting for your permission' : `Waiting for permission: ${activity.noun}`;
    case 'your_turn':
      return 'Finished responding; waiting for you';
    case 'failed':
      return 'The turn ended with an error';
    case 'lost_contact':
      return 'Reporter not heard from: current state unknown';
    case 'ended':
      return session.last_event_type === 'agent_exit' ? 'Closed: its process exited without reporting an end' : 'Session ended';
    case 'working':
      if (session.last_event_type === 'tool_use_start' && activity !== undefined) return activity.now;
      if (session.last_event_type === 'tool_use_failure') return activity === undefined ? 'A tool action failed; still in the turn' : `${capitalized(activity.noun)} failed; still in the turn`;
      if (session.last_event_type === 'prompt_submit') return 'Working on your instruction';
      if (session.last_event_type === 'tool_use_end' && activity !== undefined) return `Working; last: ${activity.noun}`;
      return 'Working';
  }
}

/** A timeline row's text: the event, with its activity category where there is one. */
export function describeEvent(event: Pick<TimelineEvent, 'event_type' | 'activity'>): string {
  const activity = event.activity === null ? undefined : ACTIVITY_TEXT[event.activity];
  if (activity === undefined) return EVENT_LABEL[event.event_type];
  switch (event.event_type) {
    case 'tool_use_start':
      return `Started ${activity.noun}`;
    case 'tool_use_end':
      return `Finished ${activity.noun}`;
    case 'tool_use_failure':
      return `Failed while ${activity.noun}`;
    case 'permission_request':
      return `Asked permission: ${activity.noun}`;
    default:
      return EVENT_LABEL[event.event_type];
  }
}

/** A recognizable title: the owner's name for it, else the folder label, else provider and short reference. */
export function sessionTitle(session: Pick<SessionView, 'name' | 'repository' | 'provider' | 'session_ref'>): string {
  return session.name ?? session.repository ?? `${PROVIDER_LABEL[session.provider]} session ${session.session_ref.slice(0, 6)}`;
}

/** History notes: what is known to be missing or was ignored. Never a claim about unobserved activity. */
export const NOTE_LABEL: Readonly<Record<HistoryNote, string>> = {
  start_missing: 'Earlier events are not in the history (not observed, or deleted after the retention period)',
  prompt_missing: 'The start of this turn was not observed',
  after_turn: 'Not within an observed turn; status unchanged',
  after_end: 'Arrived after the session ended; status unchanged',
};

/** Contact gaps as timeline markers: when the reporter was last heard, and when it was heard again. */
export interface ContactMarker {
  readonly at: string;
  readonly text: string;
}

export function contactMarkers(gaps: readonly { lost_at: string; restored_at: string | null }[]): ContactMarker[] {
  const markers: ContactMarker[] = [];
  for (const gap of gaps) {
    markers.push({ at: gap.lost_at, text: gap.restored_at === null ? 'Contact lost: nothing heard from the reporter since' : 'Contact lost: nothing heard from the reporter after this' });
    if (gap.restored_at !== null) {
      markers.push({ at: gap.restored_at, text: `Contact restored after ${formatDuration(Date.parse(gap.restored_at) - Date.parse(gap.lost_at))}` });
    }
  }
  return markers.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** Gaps between consecutive events this long are shown; they state only that nothing was observed. */
export const SILENCE_MS = 10 * 60_000;

/**
 * How long an active-looking status (Working, Needs approval) has gone without any event, once that is at least
 * `SILENCE_MS`; otherwise undefined. A long tool run is silent too, so this is shown as a fact, never as a status:
 * the agent may still be working, or may have stopped without A2A seeing it end (D-042).
 */
export function unconfirmedFor(session: { readonly status: SessionStatus; readonly last_event_at: string }, now: number): number | undefined {
  if (session.status !== 'working' && session.status !== 'needs_approval') return undefined;
  const silent = now - Date.parse(session.last_event_at);
  return silent >= SILENCE_MS ? silent : undefined;
}

export const UNCONFIRMED_TEXT = (ms: number, status: SessionStatus) =>
  `No event for ${formatDuration(ms)}: still ${status === 'needs_approval' ? 'waiting for approval' : 'working'}, or stopped without A2A seeing it end`;

/** Delivery delays shown in the timeline; shorter ones are normal hook and delivery latency. */
export const LATE_RECEIPT_MS = 10_000;

/** How much later than observed the server received the event, if notably late. */
export function receiptDelay(event: { readonly observed_at: string; readonly received_at: string }): number | undefined {
  const delay = Date.parse(event.received_at) - Date.parse(event.observed_at);
  return delay >= LATE_RECEIPT_MS ? delay : undefined;
}

/** `a3f9c2b1…e81b` */
export const shortRef = (ref: string) => `${ref.slice(0, 8)}…${ref.slice(-4)}`;
