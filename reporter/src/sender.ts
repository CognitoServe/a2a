/**
 * Background delivery of queued events to the A2A server (Stage 2.3).
 *
 * One delivery cycle: read up to `batchSize` events from the queue (oldest first), send them as one
 * `POST /v1/events` with the development bearer token, validate the response completely, then
 * - delete (acknowledge) exactly the events the response reports as `accepted` or `duplicate` (both mean the
 *   event is durably stored on the server);
 * - set aside the events it reports as `rejected` (moved, unchanged, to the queue's quarantine: a permanent
 *   rejection is neither retried forever nor deleted);
 * - keep every event of the batch, untouched, after any network error, timeout, non-200 status or response
 *   that does not match the batch exactly. The next attempt waits for an exponential backoff with jitter.
 *
 * Only one cycle runs at a time; `deliverNow` joins a running cycle instead of starting another.
 *
 * Safety: connections go only to a loopback address given as a literal (`localhost` is mapped to
 * 127.0.0.1, so no name resolution is involved), over plain HTTP, without connection reuse. Only the six
 * normalized event fields leave the process. The token is never logged, stored or put in statistics or
 * errors; statistics are counts only. Nothing here throws to the caller.
 */

import http from 'node:http';

import type { NormalizedEvent } from './event.js';
import { MAX_BATCH_SIZE, type EventQueue } from './event-queue.js';

export const DEFAULT_SERVER_URL = 'http://127.0.0.1:8787';
export const DEFAULT_BATCH_SIZE = 100;
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
export const DEFAULT_POLL_INTERVAL_MS = 5_000;
export const DEFAULT_BASE_DELAY_MS = 1_000;
export const DEFAULT_MAX_DELAY_MS = 60_000;
/** Largest response accepted; a response for 1,000 events is about 100 KB. */
export const MAX_RESPONSE_BYTES = 1024 * 1024;
const INGESTION_PATH = '/v1/events';
const STOP_GRACE_MS = 1_000;
/** Same format the server requires for its development token. */
const TOKEN = /^[\x21-\x7e]{32,512}$/;
const CODE = /^[a-z_]{1,64}$/;

export const DELIVERY_FAILURES = ['network', 'timeout', 'unauthorized', 'server_error', 'client_error', 'invalid_response', 'queue_error'] as const;
export type DeliveryFailure = (typeof DELIVERY_FAILURES)[number];

/** Delivery statistics: counts only, never event content, addresses or credentials. */
export interface DeliveryStats {
  /** Batches whose response was valid and applied. */
  readonly batches: number;
  readonly accepted: number;
  readonly duplicate: number;
  /** Events the server rejected permanently, set aside in quarantine. */
  readonly rejected: number;
  readonly failures: Readonly<Record<DeliveryFailure, number>>;
  readonly consecutive_failures: number;
}

export type CycleOutcome = 'idle' | 'delivered' | 'failed' | 'stopped';

export interface ServerTarget {
  /** Literal loopback address to connect to. */
  readonly address: '127.0.0.1' | '::1';
  readonly port: number;
}

export interface SenderOptions {
  readonly queue: Pick<EventQueue, 'readBatch' | 'acknowledge' | 'setAside'>;
  readonly target: ServerTarget;
  readonly token: string;
  readonly batchSize?: number;
  readonly requestTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  /** Source of jitter in [0, 1); defaults to `Math.random`. */
  readonly random?: () => number;
  /** Called after every change of the statistics. */
  readonly onStats?: (stats: DeliveryStats) => void;
}

export interface Sender {
  /** Starts the background schedule: a first cycle at once, then on `notify`, on a poll interval and on backoff. */
  start(): void;
  /** Runs one cycle now, or joins the one already running. Ignores backoff (for start-up and tests). */
  deliverNow(): Promise<CycleOutcome>;
  /** New events were queued: deliver soon, unless the sender is backing off. */
  notify(): void;
  stats(): DeliveryStats;
  /** Stops scheduling; waits up to 1 s for a running cycle, then aborts it (its events stay queued). */
  stop(): Promise<void>;
}

/**
 * Parses the server URL, accepting only `http://` with a loopback host (`127.0.0.1`, `[::1]`, `localhost`),
 * an optional port and no path, query, fragment or credentials.
 */
export function parseServerUrl(value: unknown): ServerTarget | undefined {
  if (typeof value !== 'string' || value.length > 64) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.pathname !== '/') {
    return undefined;
  }
  const address = url.hostname === '127.0.0.1' || url.hostname === 'localhost' ? '127.0.0.1' : url.hostname === '[::1]' ? '::1' : undefined;
  if (address === undefined) {
    return undefined;
  }
  const port = url.port === '' ? 80 : Number(url.port);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? { address, port } : undefined;
}

export function isValidToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN.test(value);
}

/**
 * Delay before retry number `failures` (1 = after the first failure): exponential, capped, with "equal jitter"
 * (between half and all of the exponential delay), so retries spread out but never fire immediately.
 */
export function backoffDelay(failures: number, baseMs: number, maxMs: number, random: () => number): number {
  const exponent = Math.min(Math.max(failures, 1) - 1, 30);
  const ceiling = Math.min(maxMs, baseMs * 2 ** exponent);
  const jitter = Math.min(Math.max(random(), 0), 1);
  return Math.round(ceiling / 2 + (ceiling / 2) * jitter);
}

export interface AppliedResponse {
  /** Event IDs reported `accepted` or `duplicate`: durably stored, safe to delete locally. */
  readonly stored: readonly string[];
  readonly accepted: number;
  readonly duplicate: number;
  /** Event IDs reported `rejected`. */
  readonly rejected: readonly string[];
}

/**
 * Checks that `body` is exactly a committed ingestion response for `events` (one result per event, in order,
 * with matching IDs and consistent counts). Anything else is `undefined`, and nothing may be deleted.
 */
export function validateIngestionResponse(body: unknown, events: readonly NormalizedEvent[]): AppliedResponse | undefined {
  if (!isRecord(body) || !hasExactKeys(body, ['stored', 'accepted', 'duplicates', 'rejected', 'results']) || body['stored'] !== true) {
    return undefined;
  }
  const results = body['results'];
  if (!Array.isArray(results) || results.length !== events.length) {
    return undefined;
  }
  const stored: string[] = [];
  const rejected: string[] = [];
  let accepted = 0;
  let duplicate = 0;
  for (let index = 0; index < events.length; index++) {
    const result: unknown = results[index];
    const eventId = events[index]?.event_id;
    if (!isRecord(result) || result['index'] !== index || eventId === undefined) {
      return undefined;
    }
    const status = result['status'];
    if (status === 'accepted' || status === 'duplicate') {
      if (!hasExactKeys(result, ['index', 'status', 'event_id']) || result['event_id'] !== eventId) {
        return undefined;
      }
      stored.push(eventId);
      if (status === 'accepted') {
        accepted++;
      } else {
        duplicate++;
      }
    } else if (status === 'rejected') {
      if (!hasExactKeys(result, ['index', 'status', 'errors']) || !isErrorList(result['errors'])) {
        return undefined;
      }
      rejected.push(eventId);
    } else {
      return undefined;
    }
  }
  if (body['accepted'] !== accepted || body['duplicates'] !== duplicate || body['rejected'] !== rejected.length) {
    return undefined;
  }
  return { stored, accepted, duplicate, rejected };
}

type PostResult =
  | { readonly ok: true; readonly status: number; readonly json: boolean; readonly body: Buffer }
  | { readonly ok: false; readonly reason: 'network' | 'timeout' | 'invalid_response' | 'stopped' };

/** One POST with a hard deadline and a bounded response. Never rejects. */
function post(target: ServerTarget, token: string, payload: Buffer, timeoutMs: number, stopSignal: AbortSignal): Promise<PostResult> {
  return new Promise((resolve) => {
    let settled = false;
    const controller = new AbortController();
    const settle = (result: PostResult) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        stopSignal.removeEventListener('abort', onStop);
        controller.abort();
        resolve(result);
      }
    };
    const timer = setTimeout(() => settle({ ok: false, reason: 'timeout' }), timeoutMs);
    const onStop = () => settle({ ok: false, reason: 'stopped' });
    stopSignal.addEventListener('abort', onStop);
    if (stopSignal.aborted) {
      onStop();
      return;
    }
    const request = http.request({
      host: target.address,
      port: target.port,
      path: INGESTION_PATH,
      method: 'POST',
      agent: false,
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'content-length': payload.length,
        authorization: `Bearer ${token}`,
        connection: 'close',
      },
    });
    request.on('error', () => settle({ ok: false, reason: 'network' }));
    request.on('response', (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          settle({ ok: false, reason: 'invalid_response' });
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', () => settle({ ok: false, reason: 'network' }));
      response.on('aborted', () => settle({ ok: false, reason: 'network' }));
      response.on('end', () => {
        if (!response.complete) {
          settle({ ok: false, reason: 'network' });
          return;
        }
        const type = response.headers['content-type'];
        settle({
          ok: true,
          status: response.statusCode ?? 0,
          json: typeof type === 'string' && /^application\/json(;|$)/i.test(type),
          body: Buffer.concat(chunks),
        });
      });
    });
    request.end(payload);
  });
}

export function createSender(options: SenderOptions): Sender {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const random = options.random ?? Math.random;
  if (
    !isIntegerIn(batchSize, 1, MAX_BATCH_SIZE) ||
    !isIntegerIn(requestTimeoutMs, 10, 120_000) ||
    !isIntegerIn(pollIntervalMs, 10, 3_600_000) ||
    !isIntegerIn(baseDelayMs, 1, 3_600_000) ||
    !isIntegerIn(maxDelayMs, baseDelayMs, 3_600_000) ||
    !isValidToken(options.token)
  ) {
    throw new Error('invalid sender options');
  }
  const { queue, target, token } = options;

  const failures = Object.fromEntries(DELIVERY_FAILURES.map((name) => [name, 0])) as Record<DeliveryFailure, number>;
  const counts = { batches: 0, accepted: 0, duplicate: 0, rejected: 0, consecutive_failures: 0 };
  const stats = (): DeliveryStats => ({ ...counts, failures: { ...failures } });
  const changed = () => {
    try {
      options.onStats?.(stats());
    } catch {
      // Statistics persistence must never affect delivery.
    }
  };

  const stopper = new AbortController();
  let started = false;
  let running: Promise<CycleOutcome> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let timerAt = Number.POSITIVE_INFINITY;
  let backoffUntil = 0;

  const failed = (reason: DeliveryFailure): CycleOutcome => {
    failures[reason] = saturatingIncrement(failures[reason]);
    counts.consecutive_failures = saturatingIncrement(counts.consecutive_failures);
    changed();
    return 'failed';
  };

  async function cycle(): Promise<CycleOutcome> {
    if (stopper.signal.aborted) {
      return 'stopped';
    }
    const batch = queue.readBatch(batchSize);
    if (!batch.ok) {
      return failed('queue_error');
    }
    if (batch.events.length === 0) {
      return 'idle';
    }
    const events = batch.events;
    // Only the six normalized fields are sent (queue records hold nothing else; copied explicitly anyway).
    const payload = Buffer.from(
      JSON.stringify({
        events: events.map((e) => ({
          schema_version: e.schema_version,
          event_id: e.event_id,
          provider: e.provider,
          session_ref: e.session_ref,
          event_type: e.event_type,
          observed_at: e.observed_at,
        })),
      }),
      'utf8',
    );
    const response = await post(target, token, payload, requestTimeoutMs, stopper.signal);
    if (!response.ok) {
      return response.reason === 'stopped' ? 'stopped' : failed(response.reason);
    }
    if (response.status === 401) {
      return failed('unauthorized');
    }
    if (response.status >= 500) {
      return failed('server_error');
    }
    if (response.status !== 200) {
      return failed('client_error');
    }
    let body: unknown;
    try {
      body = response.json ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(response.body)) : undefined;
    } catch {
      body = undefined;
    }
    const applied = validateIngestionResponse(body, events);
    if (applied === undefined) {
      return failed('invalid_response');
    }
    // The server has committed: count first, then update the queue.
    counts.batches = saturatingIncrement(counts.batches);
    counts.accepted = saturatingAdd(counts.accepted, applied.accepted);
    counts.duplicate = saturatingAdd(counts.duplicate, applied.duplicate);
    let queueOk = true;
    if (applied.stored.length > 0 && !queue.acknowledge(applied.stored).ok) {
      queueOk = false; // the events stay queued and are redelivered as duplicates
    }
    if (applied.rejected.length > 0) {
      const moved = queue.setAside(applied.rejected);
      if (moved.ok) {
        counts.rejected = saturatingAdd(counts.rejected, applied.rejected.length);
      } else {
        queueOk = false; // the events stay queued and will be rejected again
      }
    }
    if (!queueOk) {
      return failed('queue_error');
    }
    counts.consecutive_failures = 0;
    changed();
    return 'delivered';
  }

  function schedule(delayMs: number): void {
    if (!started || stopper.signal.aborted) {
      return;
    }
    const at = Date.now() + delayMs;
    if (timer !== undefined && timerAt <= at) {
      return; // an earlier run is already planned
    }
    clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(() => {
      timer = undefined;
      timerAt = Number.POSITIVE_INFINITY;
      void deliverNow();
    }, delayMs);
  }

  function deliverNow(): Promise<CycleOutcome> {
    running ??= cycle()
      .catch((): CycleOutcome => failed('queue_error'))
      .then((outcome) => {
        running = undefined;
        if (outcome === 'failed') {
          const delay = backoffDelay(counts.consecutive_failures, baseDelayMs, maxDelayMs, random);
          backoffUntil = Date.now() + delay;
          clearTimeout(timer);
          timer = undefined;
          timerAt = Number.POSITIVE_INFINITY;
          schedule(delay);
        } else if (outcome === 'delivered') {
          backoffUntil = 0;
          schedule(0); // drain: more events may be queued
        } else if (outcome === 'idle') {
          schedule(pollIntervalMs);
        }
        return outcome;
      });
    return running;
  }

  return {
    start() {
      if (!started && !stopper.signal.aborted) {
        started = true;
        schedule(0);
      }
    },
    deliverNow,
    notify() {
      if (started && running === undefined) {
        schedule(Math.max(0, backoffUntil - Date.now()));
      }
    },
    stats,
    async stop() {
      started = false;
      clearTimeout(timer);
      timer = undefined;
      const current = running;
      if (current !== undefined) {
        const grace = new Promise((resolve) => setTimeout(resolve, STOP_GRACE_MS).unref());
        await Promise.race([current, grace]);
      }
      stopper.abort();
      await running;
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const names = Object.keys(value);
  return names.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isErrorList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 16 &&
    value.every(
      (error) =>
        isRecord(error) &&
        typeof error['code'] === 'string' &&
        CODE.test(error['code']) &&
        (hasExactKeys(error, ['code']) || (hasExactKeys(error, ['code', 'field']) && typeof error['field'] === 'string' && CODE.test(error['field']))),
    )
  );
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function saturatingIncrement(value: number): number {
  return value < Number.MAX_SAFE_INTEGER ? value + 1 : value;
}

function saturatingAdd(value: number, add: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, value + add);
}
