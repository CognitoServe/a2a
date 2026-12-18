/**
 * A2A normalized event schema, version 1.
 *
 * A normalized event carries lifecycle metadata only. By design it has no field for prompts,
 * transcripts, file paths, working directories, tool names, tool arguments, tool responses or any
 * raw provider payload. Provider-specific definitions live in `src/providers/` and are never
 * embedded in a normalized event.
 *
 * TypeScript types below describe the shape for compile-time use only. Untrusted input must be
 * checked at runtime with `validateEvent` (`src/validate.ts`).
 */

/** Current schema version. Incremented on any incompatible schema change. */
export const SCHEMA_VERSION = 1;

/** Supported providers. Codex is added once its event mechanism is verified. */
export const PROVIDERS = ['claude-code'] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * Normalized lifecycle event types, one per experimentally observed lifecycle event
 * (EXP-0.2.3, EXP-0.2.7, EXP-1.3). `agent_stop` means the agent stopped responding; it never means the
 * task succeeded (D-008).
 *
 * - `tool_use_failure`: one tool call failed. The agent's turn continues; this is not an agent failure.
 * - `permission_request`: a tool call needed a permission decision (it may be answered by a person or,
 *   where nobody can be asked, denied automatically). It says nothing about the decision itself.
 * - `agent_turn_failure`: the agent's turn ended because of an API error, in place of `agent_stop`.
 */
export const EVENT_TYPES = [
  'session_start',
  'prompt_submit',
  'tool_use_start',
  'tool_use_end',
  'agent_stop',
  'session_end',
  'tool_use_failure',
  'permission_request',
  'agent_turn_failure',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface NormalizedEvent {
  /** Always `SCHEMA_VERSION`. */
  readonly schema_version: typeof SCHEMA_VERSION;
  /** Unique event identifier: a lowercase RFC 9562 UUID version 4. */
  readonly event_id: string;
  readonly provider: Provider;
  /**
   * Opaque session identifier: 64 lowercase hexadecimal characters (for example a keyed hash).
   * Never the provider's raw session ID; the format deliberately rejects UUIDs.
   */
  readonly session_ref: string;
  readonly event_type: EventType;
  /** When the reporter observed the event: UTC, ISO 8601 with milliseconds (`YYYY-MM-DDTHH:mm:ss.sssZ`). */
  readonly observed_at: string;
}

/** The complete, closed set of fields a normalized event may contain. */
export const EVENT_FIELDS = [
  'schema_version',
  'event_id',
  'provider',
  'session_ref',
  'event_type',
  'observed_at',
] as const;
export type EventField = (typeof EVENT_FIELDS)[number];

// Compile-time check that EVENT_FIELDS and NormalizedEvent list exactly the same fields.
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const fieldsMatchInterface: Exact<EventField, keyof NormalizedEvent> = true;
void fieldsMatchInterface;
