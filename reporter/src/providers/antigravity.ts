/**
 * Google Antigravity provider definitions (D-073, https://antigravity.google/docs/hooks/).
 *
 * The desktop app, the CLI (`agy`) and the IDE read the same `hooks.json` and hand each command hook one JSON object on
 * stdin. A2A registers four events and never answers: no output, exit code 0, so no hook decision exists.
 *
 * - `PreToolUse` is deliberately not registered. It is a gate (its answer can allow or deny a tool), several releases
 *   denied the tool when a hook answered nothing, and it would double the time the agent waits. Tool activity comes from
 *   `PostToolUse`.
 * - Antigravity has no hook for permission requests or for the end of a session, and gives no hook the agent's reply or
 *   token counts. The reply is only in files A2A does not read, so A2A does not have it and says so. Token counts come from
 *   Antigravity's own telemetry, if the person turns that on (`personal-usage.ts`, D-089).
 *
 * Only the fields in `ANTIGRAVITY_ALLOWED_FIELDS` are read here. `toolCall.name` is mapped to an activity category and
 * dropped; `error` is only tested for being non-empty. The transcript path, artifact folder, tool arguments and tool
 * results are never read.
 */

import type { Activity, EventType } from '../event.js';
import { activityOf } from './activity.js';

/** The native events A2A registers in `hooks.json`. */
export const ANTIGRAVITY_HOOK_EVENTS = ['SessionStart', 'PreInvocation', 'PostToolUse', 'Stop'] as const;

/** The oldest versions with everything the hooks rely on (release notes: quoted Windows commands, current message, root conversation). */
export const ANTIGRAVITY_MIN = { app: '2.33.0', cli: '1.5.22' } as const;

/**
 * What the hook process hands to the reporter: one closed set of names, whatever Antigravity calls them. `Invocation` is
 * a model call that may or may not open a new turn; the reporter decides (`createTurnTracker`).
 */
export const ANTIGRAVITY_EVENT_TYPES = Object.freeze({
  SessionStart: 'session_start',
  UserPromptSubmit: 'prompt_submit',
  PostToolUse: 'tool_use_end',
  PostToolUseFailure: 'tool_use_failure',
  Stop: 'agent_stop',
  StopFailure: 'agent_turn_failure',
}) satisfies Readonly<Record<string, EventType>>;
export const INVOCATION = 'Invocation';
/** Not an event: tells the reporter which conversation a subagent belongs to, for its token usage (D-089). */
export const SUBAGENT = 'Subagent';

export const ANTIGRAVITY_ALLOWED_FIELDS = ['hookEventName', 'conversationId', 'rootConversationId', 'toolCall', 'error', 'invocationNum', 'initialNumSteps', 'terminationReason', 'modelName'] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A model's display name; anything else is left out rather than shortened. */
const MODEL = /^[A-Za-z0-9][A-Za-z0-9 ._:()+/-]{0,63}$/;
export const isModelName = (value: unknown): value is string => typeof value === 'string' && MODEL.test(value) && value.trim() === value;

export interface AntigravityMetadata {
  readonly hookEventName: keyof typeof ANTIGRAVITY_EVENT_TYPES | typeof INVOCATION;
  readonly sessionId: string;
  readonly activity?: Activity;
  /** Kept in personal history only; never sent to the server. */
  readonly model?: string;
  /** Identifies the turn that this model call would open (the conversation only grows, so the step count is unique). */
  readonly turn?: string;
}

/** `ignored`: a valid payload that A2A has no event for (a subagent's own turn). */
export type AntigravityResult = AntigravityMetadata | 'ignored' | 'invalid' | 'unsupported';

const own = (object: object, field: string): unknown => {
  const descriptor = Object.getOwnPropertyDescriptor(object, field);
  return descriptor !== undefined && 'value' in descriptor ? (descriptor.value as unknown) : undefined;
};
const counter = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Reads only the allow-listed fields of a parsed hook payload. Never throws for JSON input. */
export function extractAntigravityMetadata(payload: object): AntigravityResult {
  const name = own(payload, 'hookEventName');
  if (typeof name !== 'string') return 'invalid';
  if (!(ANTIGRAVITY_HOOK_EVENTS as readonly string[]).includes(name)) return 'unsupported';
  const id = own(payload, 'conversationId');
  if (typeof id !== 'string' || !UUID.test(id)) return 'invalid';
  const rootId = own(payload, 'rootConversationId');
  if (rootId !== undefined && rootId !== null && rootId !== '' && (typeof rootId !== 'string' || !UUID.test(rootId))) return 'invalid';
  const conversation = id.toLowerCase();
  const session = typeof rootId === 'string' && rootId !== '' ? rootId.toLowerCase() : conversation;
  const modelName = own(payload, 'modelName');
  const base = { sessionId: session, ...(isModelName(modelName) ? { model: modelName } : {}) };

  if (name === 'PostToolUse') {
    // A subagent's tools are the conversation's activity; its own start and end are not the conversation's.
    const call = own(payload, 'toolCall');
    const activity = typeof call === 'object' && call !== null ? activityOf(own(call, 'name')) : undefined;
    const error = own(payload, 'error');
    const failed = typeof error === 'string' ? error.trim() !== '' : error !== undefined && error !== null;
    return { hookEventName: failed ? 'PostToolUseFailure' : 'PostToolUse', ...base, ...(activity === undefined ? {} : { activity }) };
  }
  if (session !== conversation) return 'ignored';
  if (name === 'SessionStart') return { hookEventName: 'SessionStart', ...base };
  if (name === 'Stop') return { hookEventName: own(payload, 'terminationReason') === 'ERROR' ? 'StopFailure' : 'Stop', ...base };
  const number = own(payload, 'invocationNum');
  if (!counter(number)) return 'invalid';
  const steps = own(payload, 'initialNumSteps');
  return { hookEventName: number === 0 ? 'UserPromptSubmit' : INVOCATION, ...base, ...(counter(steps) ? { turn: `step-${steps}` } : {}) };
}

const isConversationId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

/** The subagent and its main conversation, when a hook is a subagent's own: Antigravity's usage names only the subagent. */
export function subagentOf(payload: object): { readonly child: string; readonly root: string } | undefined {
  const [child, root] = [own(payload, 'conversationId'), own(payload, 'rootConversationId')];
  if (!isConversationId(child) || !isConversationId(root) || child.toLowerCase() === root.toLowerCase()) return undefined;
  return { child: child.toLowerCase(), root: root.toLowerCase() };
}

/** Which main conversation each subagent belongs to. In memory only: every model call of a subagent says it again. */
export function createSubagentLinks(max = 1_000) {
  const roots = new Map<string, string>();
  return {
    /** False when these are not two different conversation IDs. */
    link(child: unknown, root: unknown): boolean {
      const found = subagentOf({ conversationId: child, rootConversationId: root });
      if (found === undefined) return false;
      roots.delete(found.child);
      if (roots.size >= max) roots.delete(roots.keys().next().value as string);
      roots.set(found.child, found.root);
      return true;
    },
    rootOf: (conversation: string): string => roots.get(conversation) ?? conversation,
  };
}

/**
 * Whether a model call opens a new turn. The documentation numbers model calls from 0 without saying whether the count
 * starts again with each prompt. Number 0 always opens a turn; a higher number does only when this reporter saw the
 * conversation's previous turn end. After a restart the reporter does not know, and claims nothing.
 */
export function createTurnTracker(maxSessions = 500) {
  const finished = new Map<string, boolean>();
  return {
    opensTurn: (sessionId: string): boolean => finished.get(sessionId) === true,
    saw(sessionId: string, eventName: string): void {
      finished.delete(sessionId);
      if (finished.size >= maxSessions) finished.delete(finished.keys().next().value as string);
      finished.set(sessionId, eventName === 'Stop' || eventName === 'StopFailure');
    },
  };
}
