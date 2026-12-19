/** Display names, descriptions, colours and time formatting. */

import type { ApiErrorCode, EventType, Provider, SessionStatus } from './api/types.ts';

export const STATUS_LABEL: Readonly<Record<SessionStatus, string>> = {
  needs_approval: 'Needs approval',
  failed: 'Failed',
  lost_contact: 'Lost contact',
  your_turn: 'Your turn',
  working: 'Working',
  ended: 'Ended',
};

/** Counter order: the API's attention order (D-030). */
export const STATUS_ORDER: readonly SessionStatus[] = ['needs_approval', 'failed', 'lost_contact', 'your_turn', 'working', 'ended'];

/** Meanings from docs/PRODUCT.md. */
export const STATUS_DESCRIPTION: Readonly<Record<SessionStatus, string>> = {
  working: 'Currently performing work.',
  needs_approval: 'Waiting for a permission decision.',
  your_turn: 'Finished responding. This does not mean the task succeeded.',
  failed: 'The agent turn ended with an error.',
  lost_contact: 'Reporter connectivity lost. Not reported until reporter heartbeats exist.',
  ended: 'Session closed.',
};

/** Restrained status colours: a dot, a text tone and an accent border for statuses needing attention. */
export const STATUS_TONE: Readonly<Record<SessionStatus, { readonly dot: string; readonly text: string; readonly accent: string }>> = {
  needs_approval: { dot: 'bg-amber-400', text: 'text-amber-300', accent: 'border-l-amber-400' },
  failed: { dot: 'bg-red-400', text: 'text-red-300', accent: 'border-l-red-400' },
  lost_contact: { dot: 'bg-violet-400', text: 'text-violet-300', accent: 'border-l-violet-400' },
  your_turn: { dot: 'bg-emerald-400', text: 'text-emerald-300', accent: 'border-l-transparent' },
  working: { dot: 'bg-sky-400', text: 'text-sky-300', accent: 'border-l-transparent' },
  ended: { dot: 'bg-zinc-500', text: 'text-zinc-400', accent: 'border-l-transparent' },
};

export const PROVIDER_LABEL: Readonly<Record<Provider, string>> = { 'claude-code': 'Claude Code' };

export const EVENT_LABEL: Readonly<Record<EventType, string>> = {
  session_start: 'Session started',
  prompt_submit: 'Prompt submitted',
  tool_use_start: 'Tool call started',
  tool_use_end: 'Tool call finished',
  tool_use_failure: 'Tool call failed',
  permission_request: 'Permission requested',
  agent_stop: 'Agent finished responding',
  agent_turn_failure: 'Turn failed',
  session_end: 'Session ended',
};

export const ERROR_MESSAGE: Readonly<Record<ApiErrorCode, string>> = {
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

/** `a3f9c2b1…e81b` */
export const shortRef = (ref: string) => `${ref.slice(0, 8)}…${ref.slice(-4)}`;
