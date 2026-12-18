/**
 * Claude Code provider definitions.
 *
 * Provider-specific and kept apart from the normalized schema. Only hook event names are modelled
 * here. Raw hook payloads (which contain session IDs, prompts, transcript paths, working
 * directories and tool data) are read only by `claude-code-hook.ts`, through an allow-list.
 */

import type { EventType } from '../event.js';

/**
 * Claude Code hook event names observed in EXP-0.2.3 (CLI 2.1.168), EXP-0.2.7 (Desktop, 2.1.352) and
 * EXP-1.3 (`PostToolUseFailure` and `StopFailure` on 2.1.168 and 2.1.352; `PermissionRequest` on 2.1.352
 * only — 2.1.168 did not send it for an automatically denied call).
 */
export const CLAUDE_CODE_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Stop',
  'SessionEnd',
  'PostToolUseFailure',
  'PermissionRequest',
  'StopFailure',
] as const;
export type ClaudeCodeHookEvent = (typeof CLAUDE_CODE_HOOK_EVENTS)[number];

const EVENT_TYPE_BY_HOOK_EVENT: Readonly<Record<ClaudeCodeHookEvent, EventType>> = Object.freeze({
  SessionStart: 'session_start',
  UserPromptSubmit: 'prompt_submit',
  PreToolUse: 'tool_use_start',
  PostToolUse: 'tool_use_end',
  Stop: 'agent_stop',
  SessionEnd: 'session_end',
  PostToolUseFailure: 'tool_use_failure',
  PermissionRequest: 'permission_request',
  StopFailure: 'agent_turn_failure',
});

/** Returns the normalized event type for a Claude Code hook event name, or `undefined` if unsupported. */
export function claudeCodeEventType(hookEventName: unknown): EventType | undefined {
  if (typeof hookEventName !== 'string' || !Object.hasOwn(EVENT_TYPE_BY_HOOK_EVENT, hookEventName)) {
    return undefined;
  }
  return EVENT_TYPE_BY_HOOK_EVENT[hookEventName as ClaudeCodeHookEvent];
}
