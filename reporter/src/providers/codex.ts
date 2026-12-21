/**
 * Codex provider definitions (V1 checkpoint 6, EXP-4.11).
 *
 * Codex CLI runs command hooks with one JSON object on stdin, like Claude Code, and the payload carries
 * `hook_event_name` and a UUID `session_id` on every event (verified on Codex CLI 0.179.0). Only those two
 * fields are read (`claude-code-hook.ts`, shared allow-list); prompts, tool input, tool output, the last
 * assistant message, model, cwd and transcript path are never read.
 *
 * Codex has no turn-failure or tool-failure hook event: a failed command still ends with `PostToolUse`, so
 * Codex sessions never show Failed and tool failures appear as tool ends. `Interrupt`, the model-request,
 * compaction and subagent events are not mapped.
 */

import type { EventType } from '../event.js';

/** Codex hook events A2A registers. Observed on 0.179.0: all except `PostToolUse` (no tool ran in tests). */
export const CODEX_HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'Stop', 'SessionEnd'] as const;
export type CodexHookEvent = (typeof CODEX_HOOK_EVENTS)[number];

export const CODEX_EVENT_TYPES: Readonly<Record<CodexHookEvent, EventType>> = Object.freeze({
  SessionStart: 'session_start',
  UserPromptSubmit: 'prompt_submit',
  PreToolUse: 'tool_use_start',
  PermissionRequest: 'permission_request',
  PostToolUse: 'tool_use_end',
  Stop: 'agent_stop',
  SessionEnd: 'session_end',
});
