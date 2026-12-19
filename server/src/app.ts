/**
 * A2A server application (Stages 2.1, 2.2 and 3.2): health check, batch event ingestion into PostgreSQL and
 * the read-only agent status API (`sessions.ts`).
 *
 * Privacy and safety rules:
 * - No logging (Fastify's logger is disabled), so no request, header or body is ever written anywhere.
 * - Every error response is `{ "error": <fixed code> }`; per-event rejections carry fixed codes and schema
 *   field names only. No input value, header, parser message or stack trace is ever returned.
 * - Ingestion and the status API require the development token (checked before the body is read); ingestion
 *   accepts JSON only.
 * - Valid events are stored in one transaction per batch (`store.ts`). A 200 response is sent only after
 *   that transaction committed, so every `accepted` or `duplicate` result is durable; on any database failure
 *   the batch is rolled back and the response is a fixed 503 or 500 error that acknowledges nothing.
 * - Database errors are never echoed: their messages can contain addresses and stored values (EXP-2.2).
 */

import { createHash, timingSafeEqual } from 'node:crypto';

import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type pg from 'pg';

import { classifyDatabaseError } from './db.js';
import { validateEvent, type NormalizedEvent, type ValidationError } from './schema.js';
import { eventPage, isSessionRef, parseEventPageQuery, parseSessionListQuery, sessionPage, sessionView } from './sessions.js';
import { deriveSessionStates, loadEvents, sessionTimeline } from './state.js';
import { isStorable, storeEvents, type StoreOutcome } from './store.js';

/** Maximum request body: 1 MiB. */
export const MAX_BODY_BYTES = 1024 * 1024;
/** Maximum events per batch; equals the reporter queue's maximum batch (`MAX_BATCH_SIZE`). */
export const MAX_BATCH_EVENTS = 1_000;

export interface AppOptions {
  /** The development token clients must present as `Authorization: Bearer <token>`. */
  readonly devToken: string;
  /** Event storage. The application owns it: closing the application ends the pool. */
  readonly pool: pg.Pool;
  readonly maxBodyBytes?: number;
  readonly maxBatchEvents?: number;
}

export type ErrorCode =
  | 'unauthorized'
  | 'not_found'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'malformed_request'
  | 'malformed_batch'
  | 'empty_batch'
  | 'batch_too_large'
  | 'invalid_query'
  | 'invalid_cursor'
  | 'invalid_session_ref'
  | 'storage_unavailable'
  | 'internal_error';

/** Rejection codes: the shared validator's, plus a stored event with the same `event_id` and other content. */
export type RejectionError = ValidationError | { readonly code: 'conflicting_event_id' };

export type EventResult =
  /** Stored by this request. */
  | { readonly index: number; readonly status: 'accepted'; readonly event_id: string }
  /** Already stored with identical content (a retry); stored once. */
  | { readonly index: number; readonly status: 'duplicate'; readonly event_id: string }
  /** Not stored; retrying the same event cannot succeed. */
  | { readonly index: number; readonly status: 'rejected'; readonly errors: readonly RejectionError[] };

/** Response of `POST /v1/events` for a well-formed batch (HTTP 200), sent only after the batch committed. */
export interface IngestionResponse {
  /** Always `true`: every `accepted` and `duplicate` event is durably stored. */
  readonly stored: true;
  readonly accepted: number;
  readonly duplicates: number;
  readonly rejected: number;
  /** One entry per submitted event, in order. */
  readonly results: readonly EventResult[];
}

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();

export function buildApp(options: AppOptions): FastifyInstance {
  const maxBatch = options.maxBatchEvents ?? MAX_BATCH_EVENTS;
  const expected = sha256(options.devToken);

  const app = Fastify({
    logger: false,
    bodyLimit: options.maxBodyBytes ?? MAX_BODY_BYTES,
    onProtoPoisoning: 'error',
    onConstructorPoisoning: 'error',
    requestTimeout: 10_000,
    return503OnClosing: true,
    // Router errors (an undecodable or overlong path parameter) bypass the error handler and by default
    // echo the request path in their body; answer them with a fixed code instead.
    frameworkErrors: (_error, _request, reply) => {
      const fixed: FastifyReply = reply;
      fixed.header('cache-control', 'no-store');
      return fixed.code(400).send({ error: 'malformed_request' satisfies ErrorCode });
    },
  });

  // Graceful shutdown: `app.close()` stops accepting requests, lets in-flight ones finish, then ends the pool.
  // Responses sent while closing end their connection; otherwise a client's keep-alive connection that was
  // busy when closing began keeps the server open long after its response (70 s observed, EXP-2.2).
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
  });
  app.addHook('onClose', async () => {
    await options.pool.end();
  });

  // JSON only: a text/plain body must not reach the handler as a string.
  app.removeContentTypeParser('text/plain');

  const fail = (reply: FastifyReply, status: number, error: ErrorCode) => reply.code(status).send({ error });

  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    if (closing) {
      reply.header('connection', 'close');
    }
  });

  app.setErrorHandler((error: FastifyError, _request, reply) => {
    switch (error.code) {
      case 'FST_ERR_CTP_BODY_TOO_LARGE':
        return fail(reply, 413, 'payload_too_large');
      case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
        return fail(reply, 415, 'unsupported_media_type');
      default:
        // Parser and protocol errors (invalid JSON, empty body, prototype poisoning, bad content length).
        return typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500
          ? fail(reply, 400, 'malformed_request')
          : fail(reply, 500, 'internal_error');
    }
  });

  app.setNotFoundHandler((_request, reply) => fail(reply, 404, 'not_found'));

  app.get('/health', async () => ({ status: 'ok' }));

  /** Runs before the body is read, so unauthenticated bodies are never parsed. */
  async function authenticate(request: FastifyRequest, reply: FastifyReply) {
    const header = request.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer ([\x21-\x7e]+)$/i.exec(header) : null;
    if (match === null || !timingSafeEqual(sha256(match[1] ?? ''), expected)) {
      reply.header('www-authenticate', 'Bearer');
      return fail(reply, 401, 'unauthorized');
    }
  }

  app.post('/v1/events', { onRequest: authenticate }, async (request, reply) => {
    const body: unknown = request.body;
    if (!isPlainObject(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'events') || !Array.isArray(body['events'])) {
      return fail(reply, 400, 'malformed_batch');
    }
    const events: unknown[] = body['events'];
    if (events.length === 0) {
      return fail(reply, 400, 'empty_batch');
    }
    if (events.length > maxBatch) {
      return fail(reply, 400, 'batch_too_large');
    }
    const results: (EventResult | undefined)[] = new Array(events.length);
    // The first occurrence of each event_id is stored; a later one in the same batch follows it if identical.
    const first = new Map<string, { readonly index: number; readonly event: NormalizedEvent }>();
    const repeats: { readonly index: number; readonly of: string }[] = [];
    events.forEach((candidate, index) => {
      const validated = validateEvent(candidate);
      if (!validated.ok) {
        results[index] = { index, status: 'rejected', errors: validated.errors };
        return;
      }
      if (!isStorable(validated.event)) {
        results[index] = { index, status: 'rejected', errors: [{ code: 'invalid_value', field: 'observed_at' }] };
        return;
      }
      const earlier = first.get(validated.event.event_id);
      if (earlier === undefined) {
        first.set(validated.event.event_id, { index, event: validated.event });
      } else if (sameEvent(earlier.event, validated.event)) {
        repeats.push({ index, of: validated.event.event_id });
      } else {
        results[index] = { index, status: 'rejected', errors: [{ code: 'conflicting_event_id' }] };
      }
    });

    let outcomes = new Map<string, StoreOutcome>();
    if (first.size > 0) {
      try {
        outcomes = await storeEvents(options.pool, [...first.values()].map((entry) => entry.event));
      } catch (error) {
        const code = classifyDatabaseError(error);
        return fail(reply, code === 'storage_unavailable' ? 503 : 500, code);
      }
    }
    const resultFor = (index: number, eventId: string, outcome: StoreOutcome | undefined, repeat: boolean): EventResult => {
      switch (outcome) {
        case 'new':
          return repeat ? { index, status: 'duplicate', event_id: eventId } : { index, status: 'accepted', event_id: eventId };
        case 'duplicate':
          return { index, status: 'duplicate', event_id: eventId };
        case 'conflict':
          return { index, status: 'rejected', errors: [{ code: 'conflicting_event_id' }] };
        default:
          throw new Error('missing store outcome');
      }
    };
    for (const [eventId, entry] of first) {
      results[entry.index] = resultFor(entry.index, eventId, outcomes.get(eventId), false);
    }
    for (const repeat of repeats) {
      results[repeat.index] = resultFor(repeat.index, repeat.of, outcomes.get(repeat.of), true);
    }
    const complete = results.filter((result): result is EventResult => result !== undefined);
    const count = (status: EventResult['status']) => complete.filter((result) => result.status === status).length;
    const response: IngestionResponse = {
      stored: true,
      accepted: count('accepted'),
      duplicates: count('duplicate'),
      rejected: count('rejected'),
      results: complete,
    };
    return response;
  });

  /** Runs a read; a database failure becomes a fixed 503 or 500 error. */
  async function read<T>(reply: FastifyReply, run: () => Promise<T>): Promise<T | FastifyReply> {
    try {
      return await run();
    } catch (error) {
      const code = classifyDatabaseError(error);
      return fail(reply, code === 'storage_unavailable' ? 503 : 500, code);
    }
  }

  app.get('/v1/sessions', { onRequest: authenticate }, async (request, reply) => {
    const query = parseSessionListQuery(request.query);
    if (!query.ok) {
      return fail(reply, 400, query.error);
    }
    return read(reply, async () => sessionPage(deriveSessionStates(await loadEvents(options.pool)), query.value));
  });

  app.get('/v1/sessions/:session_ref', { onRequest: authenticate }, async (request, reply) => {
    const ref = (request.params as Record<string, unknown>)['session_ref'];
    if (!isSessionRef(ref)) {
      return fail(reply, 400, 'invalid_session_ref');
    }
    if (Object.keys(request.query as object).length > 0) {
      return fail(reply, 400, 'invalid_query');
    }
    return read(reply, async () => {
      const state = deriveSessionStates(await loadEvents(options.pool, [ref]))[0];
      return state === undefined ? fail(reply, 404, 'not_found') : { session: sessionView(state) };
    });
  });

  app.get('/v1/sessions/:session_ref/events', { onRequest: authenticate }, async (request, reply) => {
    const ref = (request.params as Record<string, unknown>)['session_ref'];
    if (!isSessionRef(ref)) {
      return fail(reply, 400, 'invalid_session_ref');
    }
    const query = parseEventPageQuery(request.query);
    if (!query.ok) {
      return fail(reply, 400, query.error);
    }
    return read(reply, async () => {
      const timeline = sessionTimeline(await loadEvents(options.pool, [ref]));
      return timeline.length === 0 ? fail(reply, 404, 'not_found') : { session_ref: ref, ...eventPage(timeline, query.value) };
    });
  });

  return app;
}

function sameEvent(a: NormalizedEvent, b: NormalizedEvent): boolean {
  return (
    a.event_id === b.event_id &&
    a.schema_version === b.schema_version &&
    a.provider === b.provider &&
    a.session_ref === b.session_ref &&
    a.event_type === b.event_type &&
    a.observed_at === b.observed_at
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
