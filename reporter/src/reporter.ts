/**
 * Persistent local reporter process (Stage 1.5.1; delivery to the server added in Stage 2.3).
 *
 * At start-up, in this order, failing closed at every step: load the session key once; open the durable queue
 * once; open the owner-only reporter directory and its counters; listen on the root's named pipe (a second
 * reporter for the same root gets `already_running`); restrict the pipe's DACL to the current user and verify
 * it; write a fresh per-run IPC secret; only then accept requests (see `ipc.ts` for the protocol).
 *
 * Each request carries only `hook_event_name` and `session_id`. They are normalized and validated by the
 * existing modules, and the event is persisted in the queue. Rejections are counted per fixed reason (R8);
 * counters are bounded integers, never input, and are saved to `counters.json` at most once per
 * `countersFlushMs` and at shutdown. Nothing is logged; results carry fixed codes only.
 *
 * With `delivery` configured, a background sender (`sender.ts`) delivers queued events to the server once the
 * reporter is ready, and is woken after each newly queued event. Its statistics (counts only) are saved to
 * `delivery.json` in the reporter directory at most once per `countersFlushMs` and at shutdown; they cover
 * the current run only.
 */

import { randomBytes, randomUUID, type KeyObject } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
  type Stats,
} from 'node:fs';
import net from 'node:net';
import { isAbsolute, join } from 'node:path';

import { openEventQueue, type EventQueue, type QueueErrorCode } from './event-queue.js';
import {
  COUNTERS_FILE_NAME,
  IPC_VERSION,
  REJECTION_REASONS,
  type Counters,
  type RejectionReason,
  REPORTER_DIRECTORY_NAME,
  SECRET_BYTES,
  SECRET_FILE_NAME,
  createLineReader,
  encodeFrame,
  isHex64,
  pipeNameFor,
  pipePathFor,
  proofFor,
  proofMatches,
} from './ipc.js';
import { defaultKeyStoreRoot, loadOrCreateSessionKey, protectionFor, type KeyStoreErrorCode } from './key-store.js';
import type { StorageProtection } from './key-store-windows.js';
import { parseHookInput } from './input.js';
import { normalizeClaudeCodeHookInput } from './providers/claude-code-hook.js';
import { createSender, isValidToken, parseServerUrl, type DeliveryStats, type Sender } from './sender.js';

export { REJECTION_REASONS, type Counters, type RejectionReason } from './ipc.js';

export type ReporterErrorCode =
  | 'unsupported_platform'
  | 'invalid_location'
  | 'invalid_argument'
  | 'key_store_failed'
  | 'queue_failed'
  | 'storage_failed'
  | 'already_running'
  | 'ipc_failed'
  | 'ipc_insecure'
  | 'internal_error';

export type StartFailure = {
  readonly ok: false;
  readonly error: { readonly code: ReporterErrorCode; readonly cause?: KeyStoreErrorCode | QueueErrorCode };
};

export interface ReporterOptions {
  readonly root?: string;
  readonly platform?: NodeJS.Platform;
  /** Passed to the queue (`maxEvents`). */
  readonly maxEvents?: number;
  readonly maxConnections?: number;
  /** A connection must complete its request within this time. */
  readonly requestTimeoutMs?: number;
  readonly countersFlushMs?: number;
  /** Deliver queued events to the server (Stage 2.3). Without it, events only accumulate in the queue. */
  readonly delivery?: DeliveryOptions;
}

export interface DeliveryOptions {
  /** `http://` with a loopback host only (`parseServerUrl`). */
  readonly serverUrl: string;
  /** The server's development token. Kept in memory only. */
  readonly token: string;
  readonly batchSize?: number;
  readonly requestTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
}

export const DELIVERY_FILE_NAME = 'delivery.json';
const DELIVERY_VERSION = 1;

export interface Reporter {
  readonly pipePath: string;
  counters(): Counters;
  /** Delivery statistics of this run, or `undefined` when delivery is not configured. */
  deliveryStats(): DeliveryStats | undefined;
  /**
   * Stops delivery (a running request gets up to 1 s), stops accepting connections, lets open ones finish
   * (up to 1 s), saves counters and delivery statistics, removes the secret.
   */
  close(): Promise<void>;
}

export const DEFAULT_MAX_CONNECTIONS = 64;
export const DEFAULT_REQUEST_TIMEOUT_MS = 2_000;
export const DEFAULT_COUNTERS_FLUSH_MS = 1_000;
const SHUTDOWN_GRACE_MS = 1_000;
const MAX_COUNTERS_FILE_BYTES = 4_096;
const COUNTERS_VERSION = 1;
const STAGING_PREFIX = '.reporter.staging-';

const HELLO_KEYS = ['v', 'type', 'nonce'] as const;
const EVENT_KEYS = ['v', 'type', 'proof', 'hook_event_name', 'session_id'] as const;
const STATUS_KEYS = ['v', 'type', 'proof'] as const;
const REQUEST_KEYS = ['v', 'type', 'proof', 'hook_event_name', 'session_id'] as const;

/** Starts the reporter. Never throws; nothing is left listening if it fails. */
export async function startReporter(options: ReporterOptions = {}): Promise<{ readonly ok: true; readonly reporter: Reporter } | StartFailure> {
  let service: ReturnType<typeof createService> | undefined;
  try {
    const platform = options.platform ?? process.platform;
    const protection = protectionFor(platform);
    if (protection === undefined) {
      return fail('unsupported_platform');
    }
    const root = options.root ?? defaultKeyStoreRoot();
    if (root === undefined || !isAbsolute(root)) {
      return fail('invalid_location');
    }
    const maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
    const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const countersFlushMs = options.countersFlushMs ?? DEFAULT_COUNTERS_FLUSH_MS;
    if (
      // The start-up DACL check itself needs two connections.
      !isIntegerIn(maxConnections, 4, 1_024) ||
      !isIntegerIn(requestTimeoutMs, 10, 60_000) ||
      !isIntegerIn(countersFlushMs, 10, 60_000)
    ) {
      return fail('invalid_argument');
    }
    const delivery = options.delivery;
    const target = delivery === undefined ? undefined : parseServerUrl(delivery.serverUrl);
    if (delivery !== undefined && (target === undefined || !isValidToken(delivery.token))) {
      return fail('invalid_argument');
    }

    const keyResult = loadOrCreateSessionKey({ root, platform });
    if (!keyResult.ok) {
      return fail('key_store_failed', keyResult.error.code);
    }
    const queueResult = openEventQueue(
      options.maxEvents === undefined ? { root, platform } : { root, platform, maxEvents: options.maxEvents },
    );
    if (!queueResult.ok) {
      return fail(queueResult.error.code === 'invalid_argument' ? 'invalid_argument' : 'queue_failed', queueResult.error.code);
    }

    const directory = join(root, REPORTER_DIRECTORY_NAME);
    const countersPath = join(directory, COUNTERS_FILE_NAME);
    const secretPath = join(directory, SECRET_FILE_NAME);
    if (!openReporterDirectory(root, directory, protection)) {
      return fail('storage_failed');
    }

    const pipeName = pipeNameFor(root);
    const secret = randomBytes(SECRET_BYTES);
    let sender: Sender | undefined;
    service = createService({
      key: keyResult.key,
      queue: queueResult.queue,
      secret,
      maxConnections,
      requestTimeoutMs,
      countersFlushMs,
      saveCounters: (counters) => writeAtomically(directory, COUNTERS_FILE_NAME, serializeCounters(counters)),
      removeSecret: () => removeFile(secretPath),
      onEnqueued: () => sender?.notify(),
    });

    // Holding the pipe makes this the only reporter for the root, so its files can be written from here on.
    const listened = await service.listen(pipePathFor(root));
    if (listened !== 'ok') {
      return fail(listened === 'EADDRINUSE' ? 'already_running' : 'ipc_failed');
    }
    // Restrict the pipe first: the default DACL applies only for the time PowerShell takes to start (F2).
    if (!(await protection.restrictPipe(pipeName))) {
      await service.close();
      return fail('ipc_insecure');
    }
    removeFile(secretPath); // a crashed run's secret; clients get `unavailable` until the new one exists
    const loaded = loadCounters(countersPath);
    if (
      loaded === undefined ||
      !writeAtomically(directory, COUNTERS_FILE_NAME, serializeCounters(loaded)) ||
      // The directory and its contents must be owner-only before the secret is written into it.
      protection.verifyAll(directory, [countersPath]) !== 'ok'
    ) {
      await service.close();
      return fail('storage_failed');
    }
    if (
      !writeAtomically(directory, SECRET_FILE_NAME, `${secret.toString('hex')}\n`) ||
      protection.verifyAll(directory, [countersPath, secretPath]) !== 'ok'
    ) {
      await service.close();
      return fail('storage_failed');
    }
    service.markReady(loaded);

    let saveTimer: NodeJS.Timeout | undefined;
    const saveDelivery = () => {
      clearTimeout(saveTimer);
      saveTimer = undefined;
      if (sender !== undefined) {
        writeAtomically(directory, DELIVERY_FILE_NAME, `${JSON.stringify({ delivery_version: DELIVERY_VERSION, ...sender.stats() })}\n`);
      }
    };
    if (delivery !== undefined && target !== undefined) {
      try {
        sender = createSender({
          queue: queueResult.queue,
          target,
          token: delivery.token,
          ...pick(delivery, ['batchSize', 'requestTimeoutMs', 'pollIntervalMs', 'baseDelayMs', 'maxDelayMs']),
          onStats: () => {
            saveTimer ??= setTimeout(saveDelivery, countersFlushMs);
          },
        });
      } catch {
        await service.close();
        return fail('invalid_argument');
      }
      saveDelivery();
      sender.start();
    }
    const running = service;
    let closing: Promise<void> | undefined;
    const close = () => {
      closing ??= (async () => {
        await sender?.stop();
        await running.close();
        saveDelivery();
      })().catch(() => undefined);
      return closing;
    };
    return {
      ok: true,
      reporter: { pipePath: pipePathFor(root), counters: service.counters, deliveryStats: () => sender?.stats(), close },
    };
  } catch {
    await service?.close();
    return fail('internal_error');
  }
}

interface ServiceOptions {
  readonly key: KeyObject;
  readonly queue: EventQueue;
  readonly secret: Buffer;
  readonly maxConnections: number;
  readonly requestTimeoutMs: number;
  readonly countersFlushMs: number;
  readonly saveCounters: (counters: Counters) => boolean;
  readonly removeSecret: () => void;
  /** Called after a new event was stored in the queue. */
  readonly onEnqueued: () => void;
}

function createService(options: ServiceOptions) {
  const initial = emptyCounters(0);
  const counts = { ...initial, rejected: { ...initial.rejected } as Record<RejectionReason, number> };
  let state: 'starting' | 'ready' | 'closing' = 'starting';
  let flushTimer: NodeJS.Timeout | undefined;
  let closing: Promise<void> | undefined;
  const sockets = new Set<net.Socket>();

  const snapshot = (): Counters => ({ ...counts, rejected: { ...counts.rejected } });
  const flush = () => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    options.saveCounters(snapshot()); // a failed save is retried with the next change or at shutdown
  };
  const changed = () => {
    flushTimer ??= setTimeout(flush, options.countersFlushMs);
  };
  const increment = (name: 'accepted' | 'duplicate' | RejectionReason) => {
    if (name === 'accepted' || name === 'duplicate') {
      counts[name] = saturatingIncrement(counts[name]);
    } else {
      counts.rejected[name] = saturatingIncrement(counts.rejected[name]);
    }
    changed();
  };

  const server = net.createServer({ allowHalfOpen: false });
  server.maxConnections = options.maxConnections;
  server.on('drop', () => {
    if (state === 'ready') {
      increment('connection_limit');
    }
  });
  server.on('connection', (socket) => handleConnection(socket));
  server.on('error', () => {
    // Listening errors are reported by `listen`; later server errors leave existing state untouched.
  });

  function handleConnection(socket: net.Socket): void {
    sockets.add(socket);
    // Connections made before the reporter is ready (e.g. the DACL check's own) are never counted.
    const counted = state === 'ready';
    let stage: 'hello' | 'request' | 'done' = 'hello';
    let clientNonce = '';
    let serverNonce = '';
    let received = false;
    const reader = createLineReader();
    const timer = setTimeout(() => reject('timeout'), options.requestTimeoutMs);

    const finish = (frame: object) => {
      stage = 'done';
      clearTimeout(timer);
      const bytes = encodeFrame(frame);
      if (bytes === undefined) {
        socket.end();
      } else {
        socket.end(bytes);
      }
      setTimeout(() => socket.destroy(), SHUTDOWN_GRACE_MS).unref();
    };
    const reject = (reason: RejectionReason) => {
      if (stage === 'done') {
        return;
      }
      if (counted) {
        increment(reason);
      }
      finish({ v: IPC_VERSION, type: 'result', ok: false, code: reason });
    };

    socket.on('error', () => {
      // A client that disappears is handled by 'close'.
    });
    socket.on('close', () => {
      clearTimeout(timer);
      sockets.delete(socket);
      // A connection that never sent a byte carried no event (the start-up DACL check's own connections are
      // delivered late, after `spawnSync` returns), so only partial requests are counted.
      if (stage !== 'done' && counted && received) {
        increment('incomplete_request');
      }
      stage = 'done';
    });
    socket.on('data', (chunk: Buffer) => {
      try {
        if (stage === 'done') {
          return;
        }
        received = true;
        const lines = reader.push(chunk);
        if (lines === 'oversized') {
          reject('oversized_request');
          return;
        }
        for (const line of lines) {
          if (stage === 'hello') {
            const hello = parseFrame(line, HELLO_KEYS);
            if (hello === undefined || hello['type'] !== 'hello' || !isHex64(hello['nonce'])) {
              reject('malformed_request');
              return;
            }
            if (state !== 'ready' || !counted) {
              reject('unavailable');
              return;
            }
            clientNonce = hello['nonce'];
            serverNonce = randomBytes(32).toString('hex');
            const challenge = encodeFrame({
              v: IPC_VERSION,
              type: 'challenge',
              nonce: serverNonce,
              proof: proofFor(options.secret, 'server', clientNonce, serverNonce),
            });
            if (challenge === undefined) {
              reject('internal_error');
              return;
            }
            stage = 'request';
            socket.write(challenge);
          } else if (stage === 'request') {
            handleRequest(line);
            return;
          } else {
            return;
          }
        }
      } catch {
        reject('internal_error');
      }
    });

    function handleRequest(line: Buffer): void {
      const request = parseFrame(line, REQUEST_KEYS);
      const keys = request?.['type'] === 'event' ? EVENT_KEYS : request?.['type'] === 'status' ? STATUS_KEYS : undefined;
      if (
        request === undefined ||
        keys === undefined ||
        Object.keys(request).length !== keys.length ||
        !keys.every((key) => Object.hasOwn(request, key))
      ) {
        reject('malformed_request');
        return;
      }
      if (!proofMatches(request['proof'], proofFor(options.secret, 'client', clientNonce, serverNonce))) {
        reject('unauthorized');
        return;
      }
      if (state !== 'ready') {
        reject('unavailable');
        return;
      }
      if (request['type'] === 'status') {
        const queueStatus = options.queue.status();
        finish({
          v: IPC_VERSION,
          type: 'status',
          counters: snapshot(),
          queued: queueStatus.ok ? queueStatus.queued : -1,
        });
        return;
      }
      // The frame's other keys are ignored by the normalizer, which reads only the two allow-listed fields.
      const normalized = normalizeClaudeCodeHookInput(line, options.key);
      if (!normalized.ok) {
        const code = normalized.error.code;
        reject(code === 'unsupported_event' ? 'unsupported_event' : code === 'invalid_key' || code === 'internal_error' ? 'internal_error' : 'invalid_metadata');
        return;
      }
      const stored = options.queue.enqueue(normalized.event);
      if (!stored.ok) {
        const code = stored.error.code;
        reject(code === 'queue_full' ? 'queue_full' : code === 'write_failed' ? 'write_failed' : 'internal_error');
        return;
      }
      increment(stored.duplicate ? 'duplicate' : 'accepted');
      finish({ v: IPC_VERSION, type: 'result', ok: true, duplicate: stored.duplicate });
      if (!stored.duplicate) {
        options.onEnqueued();
      }
    }
  }

  return {
    /** Retries `EADDRINUSE` for up to ~1 s: a pipe name stays taken briefly after its server has closed. */
    async listen(path: string): Promise<string> {
      for (let attempt = 0; ; attempt += 1) {
        const result = await new Promise<string>((resolve) => {
          const onError = (error: unknown) => resolve(String((error as { code?: unknown } | null)?.code ?? 'error'));
          server.once('error', onError);
          server.listen(path, () => {
            server.off('error', onError);
            resolve('ok');
          });
        });
        if (result !== 'EADDRINUSE' || attempt >= 9) {
          return result;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
    /**
     * Requests are served from here on. Every connection made before (possibly under the default DACL) is
     * closed, so no handle opened before the protection was verified outlives start-up; none is counted.
     */
    markReady(saved: Counters) {
      Object.assign(counts, { accepted: saved.accepted, duplicate: saved.duplicate, resets: saved.resets });
      Object.assign(counts.rejected, saved.rejected);
      for (const socket of sockets) {
        socket.destroy();
      }
      state = 'ready';
    },
    counters: snapshot,
    close(): Promise<void> {
      closing ??= (async () => {
        // Counters are saved only by a reporter that loaded them; a failed start never overwrites them.
        const save = state === 'ready';
        state = 'closing';
        options.removeSecret();
        await new Promise<void>((resolve) => {
          const deadline = setTimeout(() => {
            for (const socket of sockets) {
              socket.destroy();
            }
          }, SHUTDOWN_GRACE_MS);
          server.close(() => {
            clearTimeout(deadline);
            resolve();
          });
          if (!server.listening) {
            clearTimeout(deadline);
            resolve();
          }
        });
        if (save) {
          flush();
        } else if (flushTimer !== undefined) {
          clearTimeout(flushTimer);
        }
      })().catch(() => undefined);
      return closing;
    },
  };
}

/** Parses one frame: bounded JSON object, no duplicate known keys, only known keys, version 1. */
function parseFrame(line: Buffer, keys: readonly string[]): Record<string, unknown> | undefined {
  const parsed = parseHookInput(line, keys);
  if (!parsed.ok) {
    return undefined;
  }
  const frame = parsed.value as Record<string, unknown>;
  const names = Object.keys(frame);
  if (!names.every((name) => keys.includes(name)) || frame['v'] !== IPC_VERSION) {
    return undefined;
  }
  if (keys === HELLO_KEYS && !HELLO_KEYS.every((key) => Object.hasOwn(frame, key))) {
    return undefined;
  }
  return frame;
}

function emptyCounters(resets: number): Counters {
  return {
    accepted: 0,
    duplicate: 0,
    resets,
    rejected: Object.fromEntries(REJECTION_REASONS.map((reason) => [reason, 0])) as Record<RejectionReason, number>,
  };
}

function serializeCounters(counters: Counters): string {
  return `${JSON.stringify({ counters_version: COUNTERS_VERSION, ...counters })}\n`;
}

/** Loads saved counters; zero counters (with `resets` + 1) if the file is not valid; `undefined` if unreadable. */
export function loadCounters(path: string): Counters | undefined {
  let content: Buffer;
  try {
    const fd = openSync(path, 'r');
    try {
      const stats = fstatSync(fd);
      if (!stats.isFile() || stats.size > MAX_COUNTERS_FILE_BYTES) {
        return emptyCounters(1);
      }
      content = Buffer.alloc(stats.size);
      const length = stats.size === 0 ? 0 : readSync(fd, content, 0, stats.size, 0);
      content = content.subarray(0, length);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return codeOfError(error) === 'ENOENT' ? emptyCounters(0) : undefined;
  }
  return parseCounters(content) ?? emptyCounters(1);
}

function parseCounters(content: Buffer): Counters | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content));
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  const expected = ['counters_version', 'accepted', 'duplicate', 'resets', 'rejected'];
  if (Object.keys(record).length !== expected.length || !expected.every((key) => Object.hasOwn(record, key))) {
    return undefined;
  }
  const rejected = record['rejected'];
  if (
    record['counters_version'] !== COUNTERS_VERSION ||
    !isCount(record['accepted']) ||
    !isCount(record['duplicate']) ||
    !isCount(record['resets']) ||
    typeof rejected !== 'object' ||
    rejected === null ||
    Array.isArray(rejected) ||
    Object.keys(rejected).length !== REJECTION_REASONS.length ||
    !REJECTION_REASONS.every((reason) => Object.hasOwn(rejected, reason) && isCount((rejected as Record<string, unknown>)[reason]))
  ) {
    return undefined;
  }
  return {
    accepted: record['accepted'],
    duplicate: record['duplicate'],
    resets: record['resets'],
    rejected: Object.fromEntries(
      REJECTION_REASONS.map((reason) => [reason, (rejected as Record<string, number>)[reason]]),
    ) as Record<RejectionReason, number>,
  };
}

/** Creates `<root>/reporter` atomically (restricted staging directory renamed into place) if it is missing. */
function openReporterDirectory(root: string, directory: string, protection: StorageProtection): boolean {
  const existing = lstatOrMissing(directory);
  if (existing === 'missing') {
    const staging = join(root, `${STAGING_PREFIX}${randomUUID()}`);
    try {
      mkdirSync(staging);
    } catch {
      return false;
    }
    try {
      if (!protection.restrictDirectory(staging)) {
        return false;
      }
      try {
        renameSync(staging, directory);
      } catch {
        // Another reporter created it first (Windows reports EPERM); it is verified below.
      }
    } finally {
      try {
        rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // Never used again.
      }
    }
  }
  const stats = lstatOrMissing(directory);
  return stats !== 'missing' && stats !== 'inaccessible' && stats.isDirectory() && !stats.isSymbolicLink();
}

/** Writes `content` to `<directory>/<name>` by exclusive temporary file, fsync and rename. */
function writeAtomically(directory: string, name: string, content: string): boolean {
  const temporary = join(directory, `${name}.${randomUUID()}.tmp`);
  try {
    const bytes = Buffer.from(content, 'utf8');
    const fd = openSync(temporary, 'wx');
    try {
      let written = 0;
      while (written < bytes.length) {
        written += writeSync(fd, bytes, written, bytes.length - written);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        renameSync(temporary, join(directory, name));
        return true;
      } catch (error) {
        const code = codeOfError(error);
        if (attempt >= 4 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
          return false;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  } catch {
    return false;
  } finally {
    removeFile(temporary);
  }
}

function removeFile(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Missing or already removed.
  }
}

function lstatOrMissing(path: string): Stats | 'missing' | 'inaccessible' {
  try {
    return lstatSync(path);
  } catch (error) {
    return codeOfError(error) === 'ENOENT' ? 'missing' : 'inaccessible';
  }
}

/** The defined values of `keys` in `source` (optional properties stay absent rather than `undefined`). */
function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const result: Partial<Pick<T, K>> = {};
  for (const key of keys) {
    if (source[key] !== undefined) {
      result[key] = source[key];
    }
  }
  return result;
}

function saturatingIncrement(value: number): number {
  return value < Number.MAX_SAFE_INTEGER ? value + 1 : value;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function codeOfError(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
}

function fail(code: ReporterErrorCode, cause?: KeyStoreErrorCode | QueueErrorCode): StartFailure {
  return { ok: false, error: cause === undefined ? { code } : { code, cause } };
}
