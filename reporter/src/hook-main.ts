/**
 * Claude Code hook entry point (Stage 1.5.3). Not a library: importing it runs it.: `node dist/src/hook-main.js [--root <absolute path>]`.
 *
 * Reads the hook payload from stdin (at most 1 MiB, enforced while reading), extracts only the validated
 * `hook_event_name` and `session_id`, and hands them to the running reporter through the authenticated IPC
 * client. If the person labelled folders on this device (D-040), it also compares the session's `cwd` with them in
 * memory and hands over only the label. For tool and permission events it maps `tool_name` to an activity category
 * (D-045) and hands over only the category. It never loads the session key, never opens the queue and never stores the payload.
 * Only if the person turned personal history on (Level 2, D-053), it also hands the exact prompt (`UserPromptSubmit`)
 * or the turn's final message (`Stop`) to the reporter's encrypted local store, in a separate request that never
 * reaches the event queue or the server.
 *
 * Failure isolation (R1–R3): it writes nothing to stdout or stderr, exits with code 0 on every path, and ends
 * itself after `LIFETIME_MS` whatever stdin or the reporter do. Failures the reporter cannot see (no reporter,
 * timeout, unverified peer, unusable input) are recorded as one fixed-format line — time and reason code, no
 * input — in `<root>\reporter\hook-failures.log`, only if that owner-only directory already exists, and only
 * while the file is below `MAX_FAILURES_BYTES`. Rejections the reporter answers with are counted there (R8).
 * Antigravity payloads (`--provider antigravity`, D-073) use other names and carry no final message: see `deliverAntigravity`.
 * An event the reporter could not take is kept as one small file for later (`spool.ts`, D-085); its line then ends with
 * `kept`. After `a2a.js stop` nothing is kept or recorded: the person turned monitoring off.
 * `--root` exists for isolated tests; the default is `%USERPROFILE%\.a2a`.
 */

import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, writeSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { MAX_INPUT_BYTES, parseHookInput } from './input.js';
import { REPORTER_DIRECTORY_NAME } from './ipc.js';
import { defaultKeyStoreRoot } from './key-store.js';
import { labelsFor } from './labels.js';
import { CLAUDE_CODE_ALLOWED_FIELDS, extractClaudeCodeMetadata } from './providers/claude-code-hook.js';
import { isRecording, PERSONAL_DIRECTORY_NAME, readPersonalSettings, truncateUtf8, USAGE_TOKEN_FILE_NAME } from './personal-settings.js';
import type { Provider } from './event.js';
import { ANTIGRAVITY_ALLOWED_FIELDS, extractAntigravityMetadata, INVOCATION, SUBAGENT, subagentOf } from './providers/antigravity.js';
import { isOtherProvider, sendContent, sendEvent, type ContentMetadata, type EventMetadata } from './reporter-client.js';
import { FAILURES_FILE_NAME, isStopped, keepEvent, MAX_FAILURES_BYTES } from './spool.js';
import { SYNC } from './hook-sync.js';

/** Internal lifetime limit (R2). Proposed value; the hook normally finishes in well under 200 ms. */
const LIFETIME_MS = 2_000;
/**
 * Lifetime of a Claude Code hook the agent does not wait for (`async`, D-023). While Claude Code starts, the computer can
 * be busy enough for 2 s to pass before the event is handed over (EXP-4.32: a lost `SessionStart`); such a hook can
 * take longer without delaying the agent. Below Claude Code's 10 s hook timeout. Hooks the agent waits for, and every
 * Codex hook, keep `LIFETIME_MS`.
 */
const BACKGROUND_LIFETIME_MS = 8_000;
/** Longest wait for the reporter's answer in a background hook (1 s otherwise). */
const BACKGROUND_EXCHANGE_MS = 3_000;
/** Time kept in reserve after the IPC exchange for recording a diagnostic and exiting. */
const EXIT_RESERVE_MS = 200;

/** Reasons recorded by the hook; fixed, never derived from input. */
type HookDiagnostic =
  | 'invalid_arguments'
  | 'oversized_input'
  | 'invalid_input'
  | 'unsupported_event'
  | 'lifetime_exceeded'
  | 'text_lost'
  | 'unavailable'
  | 'timeout'
  | 'server_unverified'
  | 'protocol_error'
  | 'internal_error';

const started = Date.now();
let finished = false;
let oversized = false;
let root: string | undefined;
let provider: Provider = 'claude-code';
/** Set once the input names an event Claude Code runs in the background. */
let background = false;
/** The event being handed over, until the reporter answered. */
let pending: EventMetadata | undefined;
let handedOver = false;
/** A prompt or reply that should be kept, until the reporter has it (D-095). */
let owed = false;

/** Failures after which the reporter may not have the event. */
const KEEP: readonly HookDiagnostic[] = ['unavailable', 'timeout', 'server_unverified', 'protocol_error', 'lifetime_exceeded', 'internal_error'];

function finish(diagnostic?: HookDiagnostic): void {
  if (finished) {
    return;
  }
  finished = true;
  try {
    // Once the event was handed over, only its text can be late: no event was lost.
    if (diagnostic !== undefined && !handedOver) settle(diagnostic);
    if (owed && root !== undefined && !isStopped(join(root, REPORTER_DIRECTORY_NAME))) record('text_lost');
  } catch {
    // Never affects the agent.
  }
  process.exit(0);
}

function settle(diagnostic: HookDiagnostic): void {
  if (root === undefined) return;
  const directory = join(root, REPORTER_DIRECTORY_NAME);
  if (KEEP.includes(diagnostic) && isStopped(directory)) return;
  if (pending === undefined || !KEEP.includes(diagnostic)) return record(diagnostic);
  const { hookEventName, sessionId, eventId = randomUUID(), ...rest } = pending;
  record(diagnostic, keepEvent(directory, eventId, started, { hook_event_name: hookEventName, session_id: sessionId, ...rest }));
}

/** Hands the event over; until it is answered, `finish` keeps it. */
async function handOver(metadata: EventMetadata, timeoutMs: number): ReturnType<typeof sendEvent> {
  pending = { ...metadata, eventId: randomUUID() };
  const result = await sendEvent(pending, { root: root as string, timeoutMs });
  handedOver = result.ok;
  return result;
}

/** Appends one line if the reporter directory exists and the file is below its bound. Never throws. */
function record(diagnostic: HookDiagnostic, kept = false): void {
  try {
    if (root === undefined) {
      return;
    }
    const directory = join(root, REPORTER_DIRECTORY_NAME);
    const stats = lstatSync(directory, { throwIfNoEntry: false });
    if (stats === undefined || !stats.isDirectory() || stats.isSymbolicLink()) {
      return;
    }
    const fd = openSync(join(directory, FAILURES_FILE_NAME), 'a');
    try {
      if (fstatSync(fd).size < MAX_FAILURES_BYTES) {
        writeSync(fd, `${new Date().toISOString()} ${diagnostic}${kept ? ' kept' : ''}\n`);
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // Diagnostics are best effort and must never affect the agent.
  }
}

/** Antigravity (D-073): its own payload names, the same hand-over. It prints nothing, so Antigravity gets no decision. */
async function deliverAntigravity(input: Buffer): Promise<void> {
  const parsed = parseHookInput(input, ANTIGRAVITY_ALLOWED_FIELDS);
  if (!parsed.ok) return finish(parsed.error.code === 'input_too_large' ? 'oversized_input' : 'invalid_input');
  const found = extractAntigravityMetadata(parsed.value);
  if (found === 'ignored') return linkSubagent(parsed.value);
  if (typeof found === 'string') return finish(found === 'unsupported' ? 'unsupported_event' : 'invalid_input');
  const payload = parsed.value as Record<string, unknown>;
  const folders = payload['workspacePaths'];
  const labels = await labelsFor(root as string, { cwd: payload['cwd'] ?? (Array.isArray(folders) ? (folders[0] as unknown) : undefined) });
  const { turn, ...metadata } = found;
  const left = () => LIFETIME_MS - EXIT_RESERVE_MS - (Date.now() - started);
  const result = await handOver({ ...metadata, provider: 'antigravity', ...labels }, Math.max(1, Math.min(1_000, left())));
  // A prompt is handed over only when the reporter took this model call as the start of a turn.
  const opened = result.ok && !result.duplicate && (metadata.hookEventName === 'UserPromptSubmit' || metadata.hookEventName === INVOCATION);
  if (opened && left() > 50 && isRecording(readPersonalSettings(root as string))) {
    const text = payload['lastUserInput'];
    if (typeof text === 'string' && text.trim() !== '') {
      const cut = truncateUtf8(text);
      owed = true;
      owed = isLost(await sendContent(
        { hookEventName: 'UserPromptSubmit', sessionId: metadata.sessionId, provider: 'antigravity', ...(turn === undefined ? {} : { turn }), at: new Date(started).toISOString(), text: cut.text, truncated: cut.truncated },
        { root: root as string, timeoutMs: Math.min(1_000, left()) },
      ));
    }
  }
  // A message that waited while the agent worked reaches this turn's first hook as the previous message; the turn's last hook has it right (EXP-4.58).
  if (result.ok && metadata.hookEventName.startsWith('Stop') && left() > 50 && isRecording(readPersonalSettings(root as string))) {
    const text = payload['lastUserInput'];
    if (typeof text === 'string' && text.trim() !== '') {
      const cut = truncateUtf8(text);
      await sendContent(
        { hookEventName: 'Stop', sessionId: metadata.sessionId, provider: 'antigravity', at: new Date(started).toISOString(), text: cut.text, truncated: cut.truncated },
        { root: root as string, timeoutMs: Math.min(1_000, left()) },
      );
    }
  }
  finishWith(result);
}

/**
 * A subagent's own start or model call is no event, but its token usage carries only its own ID (D-089). The reporter is told
 * where it belongs, only while usage is turned on. Best effort: without an answer nothing is kept or reported as lost.
 */
async function linkSubagent(payload: object): Promise<void> {
  const link = subagentOf(payload);
  if (link !== undefined && existsSync(join(root as string, PERSONAL_DIRECTORY_NAME, USAGE_TOKEN_FILE_NAME))) {
    await sendEvent({ hookEventName: SUBAGENT, sessionId: link.root, childId: link.child, provider: 'antigravity' }, { root: root as string, timeoutMs: 500 });
  }
  finish();
}

/** Whether a text did not arrive. `internal_error` is the reporter's own answer: it has counted that one itself. */
const isLost = (result: Awaited<ReturnType<typeof sendContent>>): boolean => !result.ok && result.code !== 'internal_error';

function finishWith(result: Awaited<ReturnType<typeof sendEvent>>): void {
  if (result.ok) return finish();
  const code = result.code;
  // Codes the reporter itself answered with are already counted by the reporter (R8).
  const local: readonly string[] = ['unavailable', 'timeout', 'server_unverified', 'protocol_error', 'invalid_argument', 'internal_error'];
  finish(local.includes(code) ? (code === 'invalid_argument' ? 'internal_error' : (code as HookDiagnostic)) : undefined);
}

async function deliver(input: Buffer): Promise<void> {
  if (provider === 'antigravity') return deliverAntigravity(input);
  const parsed = parseHookInput(input, CLAUDE_CODE_ALLOWED_FIELDS);
  if (!parsed.ok) {
    finish(parsed.error.code === 'input_too_large' ? 'oversized_input' : 'invalid_input');
    return;
  }
  const extracted = extractClaudeCodeMetadata(parsed.value, provider);
  if (!extracted.ok) {
    finish(extracted.error.code === 'unsupported_event' ? 'unsupported_event' : 'invalid_input');
    return;
  }
  background = provider === 'claude-code' && !SYNC['claude-code'].includes(extracted.metadata.hookEventName);
  const labels = await labelsFor(root as string, parsed.value);
  const content = contentOf(parsed.value as Record<string, unknown>, extracted.metadata);
  owed = content !== undefined && content.text !== null;
  const remaining = (background ? BACKGROUND_LIFETIME_MS : LIFETIME_MS) - EXIT_RESERVE_MS - (Date.now() - started);
  const result = await handOver({ ...extracted.metadata, ...(provider === 'codex' ? { provider } : {}), ...labels }, Math.max(1, Math.min(background ? BACKGROUND_EXCHANGE_MS : 1_000, remaining)));
  if (content !== undefined) {
    const left = (background ? BACKGROUND_LIFETIME_MS : LIFETIME_MS) - EXIT_RESERVE_MS - (Date.now() - started);
    if (left > 50) owed = isLost(await sendContent(content, { root: root as string, timeoutMs: Math.min(background ? BACKGROUND_EXCHANGE_MS : 1_000, left) }));
  }
  finishWith(result);
}

const TURN_KEY = /^[A-Za-z0-9._:-]{1,128}$/;

/** The prompt or final message, only while personal history is on; never for any other event. */
function contentOf(payload: Record<string, unknown>, metadata: { hookEventName: string; sessionId: string }): ContentMetadata | undefined {
  const { hookEventName, sessionId } = metadata;
  if (hookEventName !== 'UserPromptSubmit' && hookEventName !== 'Stop') return undefined;
  if (!isRecording(readPersonalSettings(root as string))) return undefined;
  const raw = payload[hookEventName === 'UserPromptSubmit' ? 'prompt' : 'last_assistant_message'];
  if (raw !== null && typeof raw !== 'string') return undefined;
  if (raw === null && hookEventName === 'UserPromptSubmit') return undefined;
  // Claude Code names a turn `prompt_id`, Codex `turn_id`.
  const turn = payload[provider === 'codex' ? 'turn_id' : 'prompt_id'];
  const cut = raw === null ? { text: null, truncated: false } : truncateUtf8(raw);
  return {
    hookEventName,
    sessionId,
    ...(provider === 'codex' ? { provider } : {}),
    ...(typeof turn === 'string' && TURN_KEY.test(turn) ? { turn } : {}),
    at: new Date(started).toISOString(),
    text: cut.text,
    truncated: cut.truncated,
  };
}

function main(): void {
  // Nothing may reach stdout or stderr: no warnings, no uncaught-error reports.
  process.removeAllListeners('warning');
  process.on('uncaughtException', () => finish('internal_error'));
  process.on('unhandledRejection', () => finish('internal_error'));
  // Stalled stdin or a stalled exchange; an oversized input has been recorded already.
  // A background Claude Code hook whose input has arrived gets until BACKGROUND_LIFETIME_MS; nothing else does.
  setTimeout(() => {
    if (background) setTimeout(() => finish('lifetime_exceeded'), BACKGROUND_LIFETIME_MS - LIFETIME_MS);
    else finish(oversized ? undefined : 'lifetime_exceeded');
  }, LIFETIME_MS);

  const args = process.argv.slice(2);
  // `--provider codex` or `antigravity` (last) names the agent; without it the payload is Claude Code's.
  const named = args.at(-1);
  if (args.length >= 2 && args[args.length - 2] === '--provider' && isOtherProvider(named)) {
    provider = named;
    args.length -= 2;
  }
  if (args.length === 2 && args[0] === '--root' && args[1] !== undefined && isAbsolute(args[1])) {
    root = args[1];
  } else if (args.length === 0) {
    root = defaultKeyStoreRoot();
  } else {
    finish(); // cannot know where diagnostics belong
    return;
  }
  if (root === undefined) {
    finish();
    return;
  }

  const chunks: Buffer[] = [];
  let received = 0;
  process.stdin.on('error', () => finish('invalid_input'));
  process.stdin.on('data', (chunk: Buffer) => {
    if (oversized) {
      return; // keep draining so the writer never sees a broken pipe, but buffer nothing
    }
    received += chunk.length;
    if (received > MAX_INPUT_BYTES) {
      oversized = true;
      chunks.length = 0;
      record('oversized_input');
      return;
    }
    chunks.push(chunk);
  });
  process.stdin.on('end', () => {
    if (oversized) {
      finish();
      return;
    }
    void deliver(Buffer.concat(chunks)).catch(() => finish('internal_error'));
  });
}

main();
