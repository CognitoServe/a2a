/**
 * A2A server application (Stage 2.1): health check and batch event ingestion.
 *
 * Privacy and safety rules:
 * - No logging (Fastify's logger is disabled), so no request, header or body is ever written anywhere.
 * - Every error response is `{ "error": <fixed code> }`; per-event rejections carry fixed codes and schema
 *   field names only. No input value, header, parser message or stack trace is ever returned.
 * - Ingestion requires the development token (checked before the body is read) and accepts JSON only.
 * - Nothing is persisted yet: the response says `"stored": false`, and `accepted` means only "passed
 *   validation". A client must not treat it as a delivery acknowledgement.
 */

import { createHash, timingSafeEqual } from 'node:crypto';

import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';

import { validateEvent, type ValidationError } from './schema.js';

/** Maximum request body: 1 MiB. */
export const MAX_BODY_BYTES = 1024 * 1024;
/** Maximum events per batch; equals the reporter queue's maximum batch (`MAX_BATCH_SIZE`). */
export const MAX_BATCH_EVENTS = 1_000;

export interface AppOptions {
  /** The development token clients must present as `Authorization: Bearer <token>`. */
  readonly devToken: string;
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
  | 'internal_error';

export type EventResult =
  | { readonly index: number; readonly status: 'accepted'; readonly event_id: string }
  | { readonly index: number; readonly status: 'rejected'; readonly errors: readonly (ValidationError | { readonly code: 'duplicate_event_id' })[] };

/** Response of `POST /v1/events` for a well-formed batch (HTTP 200). */
export interface IngestionResponse {
  /** Always `false` until persistence exists: accepted events have only been validated. */
  readonly stored: false;
  readonly accepted: number;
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
  });

  // JSON only: a text/plain body must not reach the handler as a string.
  app.removeContentTypeParser('text/plain');

  const fail = (reply: FastifyReply, status: number, error: ErrorCode) => reply.code(status).send({ error });

  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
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
    const seen = new Set<string>();
    const results: EventResult[] = events.map((candidate, index) => {
      const validated = validateEvent(candidate);
      if (!validated.ok) {
        return { index, status: 'rejected', errors: validated.errors };
      }
      if (seen.has(validated.event.event_id)) {
        return { index, status: 'rejected', errors: [{ code: 'duplicate_event_id' }] };
      }
      seen.add(validated.event.event_id);
      return { index, status: 'accepted', event_id: validated.event.event_id };
    });
    const accepted = results.filter((result) => result.status === 'accepted').length;
    const response: IngestionResponse = { stored: false, accepted, rejected: results.length - accepted, results };
    return response;
  });

  return app;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
