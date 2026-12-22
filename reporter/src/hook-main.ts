/**
 * Claude Code hook entry point (Stage 1.5.3). Not a library: importing it runs it.: `node dist/src/hook-main.js [--root <absolute path>]`.
 *
 * Reads the hook payload from stdin (at most 1 MiB, enforced while reading), extracts only the validated
 * `hook_event_name` and `session_id`, and hands them to the running reporter through the authenticated IPC
 * client. If the person labelled folders on this device (D-040), it also compares the session's `cwd` with them in
 * memory and hands over only the label. For tool and permission events it maps `tool_name` to an activity category
 * (D-045) and hands over only the category. It never loads the session key, never opens the queue and never stores the payload.
 *
 * Failure isolation (R1–R3): it writes nothing to stdout or stderr, exits with code 0 on every path, and ends
 * itself after `LIFETIME_MS` whatever stdin or the reporter do. Failures the reporter cannot see (no reporter,
 * timeout, unverified peer, unusable input) are recorded as one fixed-format line — time and reason code, no
 * input — in `<root>\reporter\hook-failures.log`, only if that owner-only directory already exists, and only
 * while the file is below `MAX_DIAGNOSTICS_BYTES`. Rejections the reporter answers with are counted there (R8).
 * `--root` exists for isolated tests; the default is `%USERPROFILE%\.a2a`.
 */

import { closeSync, fstatSync, lstatSync, openSync, writeSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { MAX_INPUT_BYTES, parseHookInput } from './input.js';
import { REPORTER_DIRECTORY_NAME } from './ipc.js';
import { defaultKeyStoreRoot } from './key-store.js';
import { labelsFor } from './labels.js';
import { CLAUDE_CODE_ALLOWED_FIELDS, extractClaudeCodeMetadata } from './providers/claude-code-hook.js';
import { sendEvent } from './reporter-client.js';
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
const DIAGNOSTICS_FILE_NAME = 'hook-failures.log';
const MAX_DIAGNOSTICS_BYTES = 64 * 1024;

/** Reasons recorded by the hook; fixed, never derived from input. */
type HookDiagnostic =
  | 'invalid_arguments'
  | 'oversized_input'
  | 'invalid_input'
  | 'unsupported_event'
  | 'lifetime_exceeded'
  | 'unavailable'
  | 'timeout'
  | 'server_unverified'
  | 'protocol_error'
  | 'internal_error';

const started = Date.now();
let finished = false;
let oversized = false;
let root: string | undefined;
let provider: 'claude-code' | 'codex' = 'claude-code';
/** Set once the input names an event Claude Code runs in the background. */
let background = false;

function finish(diagnostic?: HookDiagnostic): void {
  if (finished) {
    return;
  }
  finished = true;
  if (diagnostic !== undefined) {
    record(diagnostic);
  }
  process.exit(0);
}

/** Appends one line if the reporter directory exists and the file is below its bound. Never throws. */
function record(diagnostic: HookDiagnostic): void {
  try {
    if (root === undefined) {
      return;
    }
    const directory = join(root, REPORTER_DIRECTORY_NAME);
    const stats = lstatSync(directory, { throwIfNoEntry: false });
    if (stats === undefined || !stats.isDirectory() || stats.isSymbolicLink()) {
      return;
    }
    const fd = openSync(join(directory, DIAGNOSTICS_FILE_NAME), 'a');
    try {
      if (fstatSync(fd).size < MAX_DIAGNOSTICS_BYTES) {
        writeSync(fd, `${new Date().toISOString()} ${diagnostic}\n`);
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // Diagnostics are best effort and must never affect the agent.
  }
}

async function deliver(input: Buffer): Promise<void> {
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
  const remaining = (background ? BACKGROUND_LIFETIME_MS : LIFETIME_MS) - EXIT_RESERVE_MS - (Date.now() - started);
  const result = await sendEvent({ ...extracted.metadata, ...(provider === 'codex' ? { provider } : {}), ...labels }, { root: root as string, timeoutMs: Math.max(1, Math.min(background ? BACKGROUND_EXCHANGE_MS : 1_000, remaining)) });
  if (result.ok) {
    finish();
    return;
  }
  const code = result.code;
  // Codes the reporter itself answered with are already counted by the reporter (R8).
  const local: readonly string[] = ['unavailable', 'timeout', 'server_unverified', 'protocol_error', 'invalid_argument', 'internal_error'];
  finish(local.includes(code) ? (code === 'invalid_argument' ? 'internal_error' : (code as HookDiagnostic)) : undefined);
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
  // `--provider codex` (last) marks a Codex hook; without it the payload is Claude Code's.
  if (args.length >= 2 && args[args.length - 2] === '--provider' && args[args.length - 1] === 'codex') {
    provider = 'codex';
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
