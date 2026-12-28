/**
 * Client for the local reporter process (Stage 1.5.1); used by tests now and by the hook entry point later.
 *
 * Sends only `hook_event_name` and `session_id` (with the optional provider, labels and activity category), and only after the server has proved it holds the current
 * per-run secret (see `ipc.ts`). Bounded in time and size; never throws, never logs, never retries.
 */

import { randomBytes } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import net from 'node:net';
import { isAbsolute, join } from 'node:path';

import {
  CONTENT_FRAME_BYTES,
  IPC_VERSION,
  REJECTION_REASONS,
  REPORTER_DIRECTORY_NAME,
  SECRET_FILE_NAME,
  createLineReader,
  encodeFrame,
  isHex64,
  parseSecret,
  pipePathFor,
  proofFor,
  proofMatches,
} from './ipc.js';
import { defaultKeyStoreRoot } from './key-store.js';
import type { Counters, RejectionReason } from './ipc.js';
import { isProvider, type Provider } from './event.js';
import { isModelName } from './providers/antigravity.js';
import { isActivity, isBranchName, isEventId, isRepositoryLabel } from './validate.js';

/** Providers named in the frame; a frame without one is Claude Code's. */
export type OtherProvider = Exclude<Provider, 'claude-code'>;
export const isOtherProvider = (value: unknown): value is OtherProvider => isProvider(value) && value !== 'claude-code';

export const DEFAULT_CLIENT_TIMEOUT_MS = 1_000;

export type ClientErrorCode =
  | 'invalid_argument'
  /** No running reporter (no secret, no pipe, or the pipe refused this process). */
  | 'unavailable'
  /** Something answered on the pipe but could not prove it is the reporter; nothing was sent. */
  | 'server_unverified'
  | 'protocol_error'
  | 'timeout'
  | RejectionReason;

export type ClientFailure = { readonly ok: false; readonly code: ClientErrorCode };

export interface ClientOptions {
  readonly root?: string;
  readonly timeoutMs?: number;
}

export interface EventMetadata {
  readonly hookEventName: string;
  readonly sessionId: string;
  /** Omitted for Claude Code (the original frame format). */
  readonly provider?: OtherProvider;
  /** Labels of the session's folder (D-040); `branch` only with `repository`. */
  readonly repository?: string;
  readonly branch?: string;
  /** Activity category of a tool event (D-045), derived in the hook process; the tool name never crosses IPC. */
  readonly activity?: string;
  /** The model's display name (Antigravity only, D-073): personal history on this computer, never the server. */
  readonly model?: string;
  /** With the event name `Subagent` only (D-089): the subagent whose main conversation `sessionId` is. */
  readonly childId?: string;
  /** A UUID the hook made, so that a repeat of the same event is recognised (D-085). */
  readonly eventId?: string;
}

/** Submits one event's allow-listed metadata. Never rejects: invalid arguments give `invalid_argument`. */
export async function sendEvent(
  metadata: EventMetadata,
  options: ClientOptions = {},
): Promise<{ readonly ok: true; readonly duplicate: boolean } | ClientFailure> {
  try {
    return await sendEventUnchecked(metadata, options);
  } catch {
    return { ok: false, code: 'internal_error' };
  }
}

async function sendEventUnchecked(
  metadata: EventMetadata,
  options: ClientOptions,
): Promise<{ readonly ok: true; readonly duplicate: boolean } | ClientFailure> {
  if (
    typeof metadata !== 'object' ||
    metadata === null ||
    typeof metadata.hookEventName !== 'string' ||
    typeof metadata.sessionId !== 'string' ||
    (metadata.provider !== undefined && !isOtherProvider(metadata.provider)) ||
    (metadata.model !== undefined && !isModelName(metadata.model)) ||
    (metadata.eventId !== undefined && !isEventId(metadata.eventId)) ||
    (metadata.childId !== undefined && typeof metadata.childId !== 'string') ||
    (metadata.repository !== undefined && !isRepositoryLabel(metadata.repository)) ||
    (metadata.branch !== undefined && (metadata.repository === undefined || !isBranchName(metadata.branch))) ||
    (metadata.activity !== undefined && !isActivity(metadata.activity))
  ) {
    return { ok: false, code: 'invalid_argument' };
  }
  const response = await exchange(options, {
    type: 'event',
    hook_event_name: metadata.hookEventName,
    session_id: metadata.sessionId,
    ...(metadata.provider === undefined ? {} : { provider: metadata.provider }),
    ...(metadata.repository === undefined ? {} : { repository: metadata.repository }),
    ...(metadata.branch === undefined ? {} : { branch: metadata.branch }),
    ...(metadata.activity === undefined ? {} : { activity: metadata.activity }),
    ...(metadata.model === undefined ? {} : { model: metadata.model }),
    ...(metadata.eventId === undefined ? {} : { event_id: metadata.eventId }),
    ...(metadata.childId === undefined ? {} : { child_id: metadata.childId }),
  });
  if (!response.ok) {
    return response;
  }
  const frame = response.frame;
  if (frame['type'] === 'result' && frame['ok'] === true && typeof frame['duplicate'] === 'boolean' && Object.keys(frame).length === 4) {
    return { ok: true, duplicate: frame['duplicate'] };
  }
  return rejection(frame);
}

export interface ContentMetadata {
  readonly hookEventName: 'UserPromptSubmit' | 'Stop';
  readonly sessionId: string;
  readonly provider?: OtherProvider;
  /** The provider's turn identifier (`prompt_id`, `turn_id`), if it gave one. */
  readonly turn?: string;
  /** When the hook observed it (ISO 8601, UTC). */
  readonly at: string;
  /** Exact text, already cut to `MAX_TEXT_BYTES`; `null` when the provider reported no final message. */
  readonly text: string | null;
  readonly truncated: boolean;
}

/**
 * Hands a prompt or final message to the reporter's personal history (Level 2, D-053). Only for a person who turned
 * personal history on; the reporter refuses it otherwise. Never rejects.
 */
export async function sendContent(content: ContentMetadata, options: ClientOptions = {}): Promise<{ readonly ok: true } | ClientFailure> {
  try {
    const response = await exchange(
      options,
      {
        type: 'content',
        hook_event_name: content.hookEventName,
        session_id: content.sessionId,
        ...(content.provider === undefined ? {} : { provider: content.provider }),
        ...(content.turn === undefined ? {} : { turn: content.turn }),
        at: content.at,
        text_b64: content.text === null ? null : Buffer.from(content.text, 'utf8').toString('base64'),
        truncated: content.truncated,
      },
      CONTENT_FRAME_BYTES,
    );
    if (!response.ok) return response;
    return response.frame['type'] === 'result' && response.frame['ok'] === true ? { ok: true } : rejection(response.frame);
  } catch {
    return { ok: false, code: 'internal_error' };
  }
}

/** Personal history status from the running reporter; `reload` applies changed settings, `delete_all` deletes the history, `delete_everything` also the library and other saved items. */
export async function requestPersonal(
  action: 'status' | 'reload' | 'delete_all' | 'delete_everything',
  options: ClientOptions = {},
): Promise<{ readonly ok: true; readonly status: Readonly<Record<string, unknown>> } | ClientFailure> {
  try {
    const response = await exchange(options, { type: 'personal', action });
    if (!response.ok) return response;
    const { v: _v, type, ok, ...status } = response.frame;
    return type === 'personal' && ok === true ? { ok: true, status } : type === 'personal' ? { ok: false, code: 'internal_error' } : rejection(response.frame);
  } catch {
    return { ok: false, code: 'internal_error' };
  }
}

/** Reads the reporter's counters and queue size. Never rejects. */
export async function requestStatus(
  options: ClientOptions = {},
): Promise<{ readonly ok: true; readonly counters: Counters; readonly queued: number } | ClientFailure> {
  try {
    return await requestStatusUnchecked(options);
  } catch {
    return { ok: false, code: 'internal_error' };
  }
}

async function requestStatusUnchecked(
  options: ClientOptions,
): Promise<{ readonly ok: true; readonly counters: Counters; readonly queued: number } | ClientFailure> {
  const response = await exchange(options, { type: 'status' });
  if (!response.ok) {
    return response;
  }
  const frame = response.frame;
  if (frame['type'] === 'status' && typeof frame['queued'] === 'number' && typeof frame['counters'] === 'object' && frame['counters'] !== null) {
    return { ok: true, counters: frame['counters'] as Counters, queued: frame['queued'] };
  }
  return rejection(frame);
}

/** Asks the reporter to stop. `ok` means it accepted; it may take a moment. Never rejects. */
export async function requestStop(options: ClientOptions = {}): Promise<{ readonly ok: true } | ClientFailure> {
  try {
    const response = await exchange(options, { type: 'stop' });
    if (!response.ok) return response;
    return response.frame['type'] === 'result' && response.frame['ok'] === true ? { ok: true } : rejection(response.frame);
  } catch {
    return { ok: false, code: 'internal_error' };
  }
}

function rejection(frame: Record<string, unknown>): ClientFailure {
  const code = frame['code'];
  return frame['type'] === 'result' && frame['ok'] === false && (REJECTION_REASONS as readonly unknown[]).includes(code)
    ? { ok: false, code: code as RejectionReason }
    : { ok: false, code: 'protocol_error' };
}

type Exchange = { readonly ok: true; readonly frame: Record<string, unknown> } | ClientFailure;

function exchange(options: ClientOptions, request: Record<string, unknown>, limit?: number): Promise<Exchange> {
  if (typeof options !== 'object' || options === null) {
    return Promise.resolve({ ok: false, code: 'invalid_argument' });
  }
  const root: unknown = options.root ?? defaultKeyStoreRoot();
  const timeoutMs: unknown = options.timeoutMs ?? DEFAULT_CLIENT_TIMEOUT_MS;
  if (
    typeof root !== 'string' ||
    root === '' ||
    root.includes('\0') ||
    !isAbsolute(root) ||
    typeof timeoutMs !== 'number' ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 60_000
  ) {
    return Promise.resolve({ ok: false, code: 'invalid_argument' });
  }
  const secret = readSecret(join(root, REPORTER_DIRECTORY_NAME, SECRET_FILE_NAME));
  if (secret === undefined) {
    return Promise.resolve({ ok: false, code: 'unavailable' });
  }

  return new Promise((resolve) => {
    let settled = false;
    let stage: 'challenge' | 'response' = 'challenge';
    const clientNonce = randomBytes(32).toString('hex');
    const reader = createLineReader();
    const socket = net.connect(pipePathFor(root));
    const settle = (result: Exchange) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(result);
      }
    };
    const timer = setTimeout(() => settle({ ok: false, code: 'timeout' }), timeoutMs);

    // Before the challenge, a refused, dropped or closed connection means no reporter served this request.
    socket.on('error', () => settle({ ok: false, code: stage === 'challenge' ? 'unavailable' : 'protocol_error' }));
    socket.on('close', () => settle({ ok: false, code: stage === 'challenge' ? 'unavailable' : 'protocol_error' }));
    socket.on('connect', () => {
      socket.write(encodeFrame({ v: IPC_VERSION, type: 'hello', nonce: clientNonce }) ?? Buffer.alloc(0));
    });
    socket.on('data', (chunk: Buffer) => {
      const lines = reader.push(chunk);
      if (lines === 'oversized') {
        settle({ ok: false, code: 'protocol_error' });
        return;
      }
      for (const line of lines) {
        const frame = parseResponse(line);
        if (stage === 'challenge') {
          // Nothing but the hello has been sent; an unproven server receives no request data.
          if (
            frame === undefined ||
            frame['type'] !== 'challenge' ||
            Object.keys(frame).length !== 4 ||
            !isHex64(frame['nonce']) ||
            !proofMatches(frame['proof'], proofFor(secret, 'server', clientNonce, frame['nonce']))
          ) {
            // The reporter itself may refuse (e.g. `unavailable`); anything else is unproven.
            settle({ ok: false, code: frame?.['type'] === 'result' && frame['ok'] === false ? rejection(frame).code : 'server_unverified' });
            return;
          }
          const bytes = encodeFrame({ v: IPC_VERSION, ...request, proof: proofFor(secret, 'client', clientNonce, frame['nonce']) }, limit);
          if (bytes === undefined) {
            settle({ ok: false, code: 'invalid_argument' });
            return;
          }
          stage = 'response';
          socket.write(bytes);
        } else {
          settle(frame === undefined ? { ok: false, code: 'protocol_error' } : { ok: true, frame });
          return;
        }
      }
    });
  });
}

function parseResponse(line: Buffer): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) && (parsed as Record<string, unknown>)['v'] === IPC_VERSION
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function readSecret(path: string): Buffer | undefined {
  try {
    const fd = openSync(path, 'r');
    try {
      const stats = fstatSync(fd);
      if (!stats.isFile() || stats.size !== 65) {
        return undefined;
      }
      const content = Buffer.alloc(65);
      return readSync(fd, content, 0, 65, 0) === 65 ? parseSecret(content) : undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}
