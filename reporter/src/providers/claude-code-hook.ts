/**
 * Hook input → normalized event (lifecycle fields, plus labels handed in by the caller), for Claude Code and Codex (same payload
 * convention: `hook_event_name` and a UUID `session_id` on every event; EXP-4.11).
 *
 * Privacy and failure rules:
 * - Raw input is size-bounded and parsed by `parseHookInput`.
 * - Only three allow-listed fields are read: `hook_event_name`, `session_id` and `tool_name` (D-045: only its activity
 *   category is kept, from a fixed table). Every other field (prompt, transcript_path, cwd, tool_input,
 *   tool_response, ...) is never read or copied.
 * - Input in which either allow-listed field occurs more than once at the top level is rejected.
 * - The provider session ID is lowercased (it is a validated UUID) and used only as HMAC input; it never
 *   leaves this function.
 * - Fail closed: any malformed, unsupported or unexpected input yields an error and no event.
 * - Errors carry a fixed code and at most an allow-listed field name. Nothing is logged. Never throws.
 */

import { randomUUID } from 'node:crypto';

import { ACTIVITY_EVENT_TYPES, LABELLED_SCHEMA_VERSION, SCHEMA_VERSION, type Activity, type EventType, type NormalizedEvent, type Provider } from '../event.js';
import { parseHookInput, type ParseErrorCode } from '../input.js';
import type { EventLabels } from '../labels.js';
import { isSessionKey } from '../session-key.js';
import { deriveSessionRef } from '../session-ref.js';
import { validateEvent } from '../validate.js';
import { CLAUDE_CODE_HOOK_EVENTS, claudeCodeEventType, type ClaudeCodeHookEvent } from './claude-code.js';
import { CODEX_EVENT_TYPES, CODEX_HOOK_EVENTS, type CodexHookEvent } from './codex.js';
import { activityOf } from './activity.js';
import { ANTIGRAVITY_EVENT_TYPES } from './antigravity.js';

const HOOK_EVENTS: Readonly<Record<Provider, readonly string[]>> = {
  'claude-code': CLAUDE_CODE_HOOK_EVENTS,
  codex: CODEX_HOOK_EVENTS,
  // Antigravity payloads look different; its hook process hands over these names (`antigravity.ts`).
  antigravity: Object.keys(ANTIGRAVITY_EVENT_TYPES),
};

/** The normalized event type of a provider's hook event, or `undefined` if unsupported. */
export function providerEventType(provider: Provider, hookEventName: string): EventType | undefined {
  if (provider === 'codex') {
    return Object.hasOwn(CODEX_EVENT_TYPES, hookEventName) ? CODEX_EVENT_TYPES[hookEventName as CodexHookEvent] : undefined;
  }
  if (provider === 'antigravity') {
    return Object.hasOwn(ANTIGRAVITY_EVENT_TYPES, hookEventName) ? ANTIGRAVITY_EVENT_TYPES[hookEventName as keyof typeof ANTIGRAVITY_EVENT_TYPES] : undefined;
  }
  return claudeCodeEventType(hookEventName);
}

/** The only Claude Code payload fields this module reads. */
/** `tool_name` (D-045) is read only to look up its activity category, then dropped. */
export const CLAUDE_CODE_ALLOWED_FIELDS = ['hook_event_name', 'session_id', 'tool_name'] as const;
export type ClaudeCodeAllowedField = (typeof CLAUDE_CODE_ALLOWED_FIELDS)[number];

/**
 * Claude Code session IDs are UUID-formatted (8-4-4-4-12 hex). Format checked against local
 * transcript file names without reading any values; see docs/PROGRESS.md (Stage 1.2).
 */
const CLAUDE_CODE_SESSION_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export type HookErrorCode =
  | Exclude<ParseErrorCode, 'duplicate_key'>
  | 'duplicate_field'
  | 'missing_field'
  | 'invalid_field'
  | 'unsupported_event'
  | 'invalid_key'
  | 'internal_error';

export interface HookError {
  readonly code: HookErrorCode;
  readonly field?: ClaudeCodeAllowedField;
}

export type HookResult =
  | { readonly ok: true; readonly event: NormalizedEvent }
  | { readonly ok: false; readonly error: HookError };

export interface ClaudeCodeMetadata {
  readonly hookEventName: ClaudeCodeHookEvent | CodexHookEvent;
  readonly sessionId: string;
  /** The activity category of the tool, for tool and permission events with a tool name. */
  readonly activity?: Activity;
}

export type ExtractResult =
  | { readonly ok: true; readonly metadata: ClaudeCodeMetadata }
  | { readonly ok: false; readonly error: HookError };

/** Reads only the allow-listed fields from a parsed hook payload of `provider`. Never throws. */
export function extractClaudeCodeMetadata(payload: unknown, provider: Provider = 'claude-code'): ExtractResult {
  try {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      return fail('not_an_object');
    }

    const hookEventName = readOwnData(payload, 'hook_event_name');
    if (hookEventName === MISSING) {
      return fail('missing_field', 'hook_event_name');
    }
    if (typeof hookEventName !== 'string') {
      return fail('invalid_field', 'hook_event_name');
    }
    if (!HOOK_EVENTS[provider].includes(hookEventName)) {
      return fail('unsupported_event', 'hook_event_name');
    }

    const sessionId = readOwnData(payload, 'session_id');
    if (sessionId === MISSING) {
      return fail('missing_field', 'session_id');
    }
    if (typeof sessionId !== 'string' || !CLAUDE_CODE_SESSION_ID.test(sessionId)) {
      return fail('invalid_field', 'session_id');
    }

    // UUIDs are case-insensitive (RFC 9562): one canonical form keeps session_ref stable across spellings.
    return {
      ok: true,
      metadata: { hookEventName: hookEventName as ClaudeCodeHookEvent | CodexHookEvent, sessionId: sessionId.toLowerCase(), ...activityField(readOwnData(payload, 'tool_name')) },
    };
  } catch {
    return fail('internal_error');
  }
}

/**
 * Turns raw Claude Code hook input (bytes or string) into a validated normalized event.
 * `now` is the observation time; it is injectable for tests. `labels` (D-040) come from the caller, never from the
 * input. Never throws.
 */
export function normalizeClaudeCodeHookInput(input: unknown, key: unknown, now: Date = new Date(), provider: Provider = 'claude-code', labels: EventLabels = {}): HookResult {
  try {
    if (!isSessionKey(key)) {
      return fail('invalid_key');
    }

    const parsed = parseHookInput(input, CLAUDE_CODE_ALLOWED_FIELDS);
    if (!parsed.ok) {
      const { code, key: field } = parsed.error;
      if (code === 'duplicate_key') {
        return field === undefined ? fail('internal_error') : fail('duplicate_field', field);
      }
      return fail(code);
    }

    const extracted = extractClaudeCodeMetadata(parsed.value, provider);
    if (!extracted.ok) {
      return extracted;
    }

    const derived = deriveSessionRef(key, provider, extracted.metadata.sessionId);
    if (!derived.ok) {
      return fail(derived.error.code === 'invalid_key' ? 'invalid_key' : 'internal_error');
    }

    const eventType = providerEventType(provider, extracted.metadata.hookEventName);
    if (eventType === undefined) {
      return fail('unsupported_event', 'hook_event_name');
    }

    // Validate the assembled event as a final, fail-closed check.
    const validated = validateEvent({
      schema_version: labels.repository === undefined ? SCHEMA_VERSION : LABELLED_SCHEMA_VERSION,
      event_id: randomUUID(),
      provider,
      session_ref: derived.sessionRef,
      event_type: eventType,
      observed_at: now.toISOString(),
      ...labels,
      ...(extracted.metadata.activity !== undefined && ACTIVITY_EVENT_TYPES.includes(eventType) ? { activity: extracted.metadata.activity } : {}),
    });
    return validated.ok ? { ok: true, event: validated.event } : fail('internal_error');
  } catch {
    return fail('internal_error');
  }
}

const MISSING: unique symbol = Symbol('missing');

function activityField(toolName: unknown): { readonly activity?: Activity } {
  const activity = toolName === MISSING ? undefined : activityOf(toolName);
  return activity === undefined ? {} : { activity };
}

/** Returns an own data property's value without invoking accessors; `MISSING` if absent or an accessor. */
function readOwnData(object: object, field: ClaudeCodeAllowedField): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, field);
  if (descriptor === undefined) {
    return MISSING;
  }
  return 'value' in descriptor ? descriptor.value : undefined;
}

function fail(code: HookErrorCode, field?: ClaudeCodeAllowedField): { readonly ok: false; readonly error: HookError } {
  return { ok: false, error: field === undefined ? { code } : { code, field } };
}
