/**
 * Local IPC between hook clients and the persistent reporter process (Stage 1.5.1).
 *
 * Transport: one Windows named pipe per A2A root, restricted to the current user (see `restrictPipe`).
 * Framing: one JSON object per line, at most `MAX_FRAME_BYTES` bytes, UTF-8.
 * Authentication (mutual, per connection), with a per-run secret stored in the owner-only reporter directory:
 *   client → { v, type: 'hello', nonce: Nc }
 *   server → { v, type: 'challenge', nonce: Ns, proof: HMAC(secret, server label, Nc, Ns) }
 *   client → { v, type: 'event' | 'status', proof: HMAC(secret, client label, Nc, Ns), ...request fields }
 *   server → { v, type: 'result' | 'status', ... }
 * The client sends request data only after the server has proved it knows the secret, so a process that
 * occupies the pipe name never receives event metadata. One request per connection.
 *
 * Event requests carry only `hook_event_name` and `session_id` (plus the optional provider, folder labels and activity
 * category, each validated); any other field is rejected.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';

export const IPC_VERSION = 1;
export const MAX_FRAME_BYTES = 1024;
export const REPORTER_DIRECTORY_NAME = 'reporter';
export const SECRET_FILE_NAME = 'ipc-secret';
export const COUNTERS_FILE_NAME = 'counters.json';
export const SECRET_BYTES = 32;

/** Fixed reasons a request or connection is rejected; the only keys of `Counters.rejected`. */
export const REJECTION_REASONS = [
  'malformed_request',
  'oversized_request',
  'unauthorized',
  'invalid_metadata',
  'unsupported_event',
  'queue_full',
  'write_failed',
  'internal_error',
  'unavailable',
  'timeout',
  'incomplete_request',
  'connection_limit',
] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

export interface Counters {
  readonly accepted: number;
  readonly duplicate: number;
  /** Times the saved counters were unreadable as counters and restarted from zero. */
  readonly resets: number;
  readonly rejected: Readonly<Record<RejectionReason, number>>;
}

const HEX_64 = /^[0-9a-f]{64}$/;

/** `\\.\pipe\a2a-reporter-<hash of the root>`; the name reveals nothing about the user or the path. */
export function pipeNameFor(root: string): string {
  const digest = createHash('sha256').update(`a2a:pipe:v1\0${resolve(root).toLowerCase()}`, 'utf8').digest('hex');
  return `a2a-reporter-${digest.slice(0, 32)}`;
}

export function pipePathFor(root: string): string {
  return `\\\\.\\pipe\\${pipeNameFor(root)}`;
}

export function isHex64(value: unknown): value is string {
  return typeof value === 'string' && HEX_64.test(value);
}

/** HMAC proof for one side of one connection. Labels differ, so a proof can never be reflected. */
export function proofFor(secret: Buffer, side: 'server' | 'client', clientNonce: string, serverNonce: string): string {
  return createHmac('sha256', secret).update(`a2a:ipc:v1:${side}\0${clientNonce}\0${serverNonce}`, 'utf8').digest('hex');
}

/** Constant-time comparison of a received proof with the expected one. */
export function proofMatches(received: unknown, expected: string): boolean {
  return isHex64(received) && timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'));
}

/** Parses the secret file's content: 64 lowercase hex characters and one newline. */
export function parseSecret(content: Buffer): Buffer | undefined {
  const text = content.toString('latin1');
  return text.length === 65 && text.endsWith('\n') && isHex64(text.slice(0, 64))
    ? Buffer.from(text.slice(0, 64), 'hex')
    : undefined;
}

/**
 * Splits a byte stream into lines of at most `MAX_FRAME_BYTES` bytes. `push` returns the complete lines
 * received so far, or `'oversized'` once a line exceeds the limit (the stream must then be abandoned).
 */
export function createLineReader(): { push(chunk: Buffer): Buffer[] | 'oversized' } {
  let pending = Buffer.alloc(0);
  return {
    push(chunk) {
      pending = Buffer.concat([pending, chunk]);
      const lines: Buffer[] = [];
      let newline = pending.indexOf(0x0a);
      while (newline !== -1) {
        if (newline > MAX_FRAME_BYTES) {
          return 'oversized';
        }
        lines.push(pending.subarray(0, newline));
        pending = pending.subarray(newline + 1);
        newline = pending.indexOf(0x0a);
      }
      return pending.length > MAX_FRAME_BYTES ? 'oversized' : lines;
    },
  };
}

/** Serializes one frame; `undefined` if it would exceed the frame limit. */
export function encodeFrame(frame: object): Buffer | undefined {
  const bytes = Buffer.from(`${JSON.stringify(frame)}\n`, 'utf8');
  return bytes.length - 1 > MAX_FRAME_BYTES ? undefined : bytes;
}
