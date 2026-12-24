/**
 * A2A normalized event schema, versions 1 and 2.
 *
 * A normalized event carries lifecycle metadata only. By design it has no field for prompts,
 * transcripts, file paths, working directories, tool names, tool arguments, tool responses or any
 * raw provider payload. Provider-specific definitions live in `src/providers/` and are never
 * embedded in a normalized event.
 *
 * TypeScript types below describe the shape for compile-time use only. Untrusted input must be
 * checked at runtime with `validateEvent` (`src/validate.ts`).
 */

/** An event without labels. Incremented on any incompatible schema change. */
export const SCHEMA_VERSION = 1;
/** Version 1 plus the labels a person chose for the folder (D-040): `repository`, and optionally `branch`. */
export const LABELLED_SCHEMA_VERSION = 2;

/** Supported providers (Codex since V1 checkpoint 6, EXP-4.11; Antigravity since D-073). */
export const PROVIDERS = ['claude-code', 'codex', 'antigravity'] as const;
export type Provider = (typeof PROVIDERS)[number];
export const PROVIDER_NAME: Readonly<Record<Provider, string>> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
/** The provider's name in heartbeats, status output and column names. */
export const PROVIDER_KEY = { 'claude-code': 'claude_code', codex: 'codex', antigravity: 'antigravity' } as const satisfies Readonly<Record<Provider, string>>;
export type ProviderKey = (typeof PROVIDER_KEY)[Provider];
export const isProvider = (value: unknown): value is Provider => typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);

/** Whether an event is counted as one tool run: the start, or the outcome for Antigravity, which reports no starts. */
export const isToolRun = (provider: Provider, type: string): boolean => (provider === 'antigravity' ? type === 'tool_use_end' || type === 'tool_use_failure' : type === 'tool_use_start');

/**
 * Normalized lifecycle event types, one per experimentally observed lifecycle event
 * (EXP-0.2.3, EXP-0.2.7, EXP-1.3). `agent_stop` means the agent stopped responding; it never means the
 * task succeeded (D-008).
 *
 * - `tool_use_failure`: one tool call failed. The agent's turn continues; this is not an agent failure.
 * - `permission_request`: a tool call needed a permission decision (it may be answered by a person or,
 *   where nobody can be asked, denied automatically). It says nothing about the decision itself.
 * - `agent_turn_failure`: the agent's turn ended because of an API error, in place of `agent_stop`.
 * - `agent_exit`: observed by the reporter, not a hook: the session's agent process is no longer running and the
 *   session reported no end (D-051). On Windows, for Claude Code; for Antigravity once no Antigravity program runs.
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
  'agent_exit',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Event types the reporter observes itself; no hook event maps to them (D-051). */
export const REPORTER_EVENT_TYPES: readonly EventType[] = ['agent_exit'];

/**
 * Level 1 activity categories (D-045): what kind of tool an event concerns, mapped on the reporter from the tool's
 * name by a fixed table (`providers/activity.ts`). The tool name itself is never sent. `other` covers every tool not
 * in the table, including MCP and custom tools.
 */
export const ACTIVITIES = ['read', 'search', 'edit', 'create', 'command', 'web', 'delegate', 'other'] as const;
export type Activity = (typeof ACTIVITIES)[number];
/** The only events that may carry an activity. */
export const ACTIVITY_EVENT_TYPES: readonly EventType[] = ['tool_use_start', 'tool_use_end', 'tool_use_failure', 'permission_request'];

export interface NormalizedEvent {
  /** Always `SCHEMA_VERSION`. */
  readonly schema_version: typeof SCHEMA_VERSION | typeof LABELLED_SCHEMA_VERSION;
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
  /** Version 2 only: the name a person gave the folder. Never derived from a path or a remote address. */
  readonly repository?: string;
  /** Version 2 only, and only if chosen: the current branch. */
  readonly branch?: string;
  /** Any version, tool and permission events only (D-045): the category of the tool. */
  readonly activity?: Activity;
}

/** The fields every normalized event has: all of version 1. With `LABEL_FIELDS` the complete, closed set. */
export const EVENT_FIELDS = [
  'schema_version',
  'event_id',
  'provider',
  'session_ref',
  'event_type',
  'observed_at',
] as const;
export const LABEL_FIELDS = ['repository', 'branch'] as const;
/** Optional in every version. */
export const OPTIONAL_FIELDS = ['activity'] as const;
export type EventField = (typeof EVENT_FIELDS)[number] | (typeof LABEL_FIELDS)[number] | (typeof OPTIONAL_FIELDS)[number];

// Compile-time check that the field lists and NormalizedEvent list exactly the same fields.
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const fieldsMatchInterface: Exact<EventField, keyof NormalizedEvent> = true;
void fieldsMatchInterface;
