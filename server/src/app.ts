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

import { SHOWN_NAME } from './accounts.js';
import { CONTACT_TIMEOUT_MS, later, loadReporterGaps, loadReporterSeen, lastContacts, recordContact, sessionGaps, withContact } from './contact.js';
import { loadIndexedSessions, type IndexFilter } from './session-index.js';
import type { Transport } from './config.js';
import { classifyDatabaseError } from './db.js';
import { LOCAL_SCOPE, withTeams, type Scope } from './scope.js';
import { validateEvent, type NormalizedEvent, type ValidationError } from './schema.js';
import { eventPage, isSessionRef, parseEventPageQuery, parseSessionListQuery, sessionPage, sessionView } from './sessions.js';
import { deriveSessionStates, loadEvents, sessionTimeline, type Queryable } from './state.js';
import { isStorable, storeEvents, type StoreOutcome } from './store.js';
import { registerWeb, type WebOptions } from './web.js';
import { createRateLimiter, EVENTS_PER_MINUTE, HEARTBEATS_PER_MINUTE, RateLimitedError } from './rate-limit.js';
import { resolveReporter } from './reporter-credentials.js';

/** Maximum request body: 1 MiB. */
export const MAX_BODY_BYTES = 1024 * 1024;
/** Maximum events per batch; equals the reporter queue's maximum batch (`MAX_BATCH_SIZE`). */
export const MAX_BATCH_EVENTS = 1_000;

export interface AppOptions {
  /**
   * The development token clients must present as `Authorization: Bearer <token>`. Absent in team mode: until
   * reporter and user credentials exist (D-037 steps 7c, 7d) every authenticated route answers 401.
   */
  readonly devToken: string | undefined;
  /**
   * Maps a bearer credential to the teams it may read and write (D-037 step 7b). Default: the development token
   * reads and writes the local team. Steps 7c and 7d supply user sessions and reporter credentials here.
   */
  readonly resolveBearer?: (credential: string) => Scope | undefined | Promise<Scope | undefined>;
  /** How clients reach the server (`config.ts`); default plain loopback HTTP. */
  readonly transport?: Transport;
  /**
   * Team mode's web surface (D-037 step 7c): sign-in routes, login-session cookies for the read API, security
   * headers, and the dashboard on the same origin, where `/api/v1/...` is the API. Absent in development mode.
   */
  readonly web?: Omit<WebOptions, 'pool'>;
  /** Event storage. The application owns it: closing the application ends the pool. */
  readonly pool: pg.Pool;
  readonly maxBodyBytes?: number;
  readonly maxBatchEvents?: number;
  /** Clock for Lost contact (ms); defaults to `Date.now`. */
  readonly now?: () => number;
}

export type ErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'untrusted_peer'
  | 'insecure_transport'
  | 'not_found'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'malformed_request'
  | 'malformed_batch'
  | 'malformed_heartbeat'
  | 'empty_batch'
  | 'batch_too_large'
  | 'invalid_query'
  | 'invalid_cursor'
  | 'invalid_session_ref'
  | 'storage_unavailable'
  | 'internal_error';

/** Rejection codes: the shared validator's, plus a stored event with the same `event_id` and other content. */
export type RejectionError = ValidationError | { readonly code: 'conflicting_event_id' | 'foreign_session' };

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
  const expected = options.devToken === undefined ? undefined : sha256(options.devToken);
  const transport = options.transport ?? { kind: 'plain' };

  const app = Fastify({
    logger: false,
    // TLS 1.2 or newer; certificate and key were checked by `loadConfig`.
    ...(transport.kind === 'tls' ? { https: { cert: transport.cert, key: transport.key, minVersion: 'TLSv1.2' as const } } : {}),
    // Forwarded headers are believed only from the configured proxy.
    ...(transport.kind === 'proxy' ? { trustProxy: transport.proxy } : {}),
    // The dashboard calls `/api/v1/...` (as through the development proxy); in team mode that is the API itself.
    ...(options.web === undefined ? {} : { rewriteUrl: (req: { url?: string | undefined }) => (req.url?.startsWith('/api/v1/') ? req.url.slice(4) : (req.url ?? '/')) }),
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

  if (transport.kind === 'proxy') {
    // Only the proxy may connect, and only for requests it received over HTTPS.
    const proxy = transport.proxy.toLowerCase();
    app.addHook('onRequest', async (request, reply) => {
      const peer = (request.socket.remoteAddress ?? '').toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
      if (peer !== proxy) {
        return fail(reply, 403, 'untrusted_peer');
      }
      if (request.headers['x-forwarded-proto'] !== 'https') {
        return fail(reply, 403, 'insecure_transport');
      }
    });
  }

  // No address of this server contains a control character; the database refuses some of them (PR-10).
  app.addHook('onRequest', async (request, reply) => (/%(?:[01][0-9a-f]|7f)/i.test(request.url) ? fail(reply, 400, 'malformed_request') : undefined));

  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    if (transport.kind !== 'plain') {
      reply.header('strict-transport-security', 'max-age=31536000');
    }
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
  const web = options.web === undefined ? undefined : registerWeb(app, { now: options.now, ...options.web, pool: options.pool });

  app.get('/health', async () => ({ status: 'ok' }));

  // Development: the development token. Team mode: enrolled reporter credentials, read on every request (D-037 7d).
  const resolveBearer =
    options.resolveBearer ??
    (options.web !== undefined
      ? async (credential: string): Promise<Scope | undefined> => {
          const reporter = await resolveReporter(options.pool, credential);
          return reporter === undefined ? undefined : { readTeams: [], writeTeam: reporter.teamId, reporterId: reporter.reporterId, userId: reporter.userId };
        }
      : (credential: string) => (expected !== undefined && timingSafeEqual(sha256(credential), expected) ? LOCAL_SCOPE : undefined));
  /** The authenticated scope of each request; never taken from the request body. */
  const scopes = new WeakMap<FastifyRequest, Scope>();
  const readTeams = (request: FastifyRequest) => scopes.get(request)?.readTeams ?? [];
  const writeTeam = (request: FastifyRequest) => scopes.get(request)?.writeTeam as string;

  /** Runs before the body is read, so unauthenticated bodies are never parsed. */
  async function authenticate(request: FastifyRequest, reply: FastifyReply) {
    const header = request.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer ([\x21-\x7e]+)$/i.exec(header) : null;
    let scope: Scope | undefined;
    try {
      scope = match === null ? undefined : await resolveBearer(match[1] ?? '');
    } catch (error) {
      const code = classifyDatabaseError(error);
      return fail(reply, code === 'storage_unavailable' ? 503 : 500, code);
    }
    if (scope === undefined) {
      reply.header('www-authenticate', 'Bearer');
      return fail(reply, 401, 'unauthorized');
    }
    scopes.set(request, scope);
  }
  /** Write routes need a team to store for (a reporter credential). */
  async function authenticateWriter(request: FastifyRequest, reply: FastifyReply) {
    const denied = await authenticate(request, reply);
    if (denied !== undefined) return denied;
    if (scopes.get(request)?.writeTeam === undefined) return fail(reply, 403, 'forbidden');
  }
  // Limits per enrolled reporter (D-037 §9); development has none. The reporter backs off and keeps its queue.
  const eventLimiter = createRateLimiter(EVENTS_PER_MINUTE, options.now);
  const heartbeatLimiter = createRateLimiter(HEARTBEATS_PER_MINUTE, options.now);
  /** Refuses an exhausted reporter before its body is read; charges one, and the route charges the rest. */
  const limited = (limiter: typeof eventLimiter) => async (request: FastifyRequest, reply: FastifyReply) => {
    const reporterId = scopes.get(request)?.reporterId;
    if (reporterId !== undefined && !limiter.take(reporterId)) return fail(reply, 429, 'rate_limited');
  };
  /** Read routes need at least one team to read: a user's login session (team mode) or a bearer credential. */
  async function authenticateReader(request: FastifyRequest, reply: FastifyReply) {
    if (web !== undefined && request.headers.authorization === undefined) {
      let scope: Scope | undefined;
      try {
        scope = await web.sessionScope(request);
      } catch (error) {
        if (error instanceof RateLimitedError) return fail(reply, 429, 'rate_limited');
        const code = classifyDatabaseError(error);
        return fail(reply, code === 'storage_unavailable' ? 503 : 500, code);
      }
      if (scope === undefined) return fail(reply, 401, 'unauthorized');
      scopes.set(request, scope);
      return readTeams(request).length === 0 ? fail(reply, 403, 'forbidden') : undefined;
    }
    const denied = await authenticate(request, reply);
    if (denied !== undefined) return denied;
    if (readTeams(request).length === 0) return fail(reply, 403, 'forbidden');
  }

  app.post('/v1/events', { onRequest: [authenticateWriter, limited(eventLimiter)] }, async (request, reply) => {
    const body: unknown = request.body;
    const keys = isPlainObject(body) ? Object.keys(body) : [];
    if (
      !isPlainObject(body) ||
      !Array.isArray(body['events']) ||
      !keys.includes('events') ||
      keys.some((key) => key !== 'events' && key !== 'reporter_id') ||
      (Object.hasOwn(body, 'reporter_id') && !isReporterId(body['reporter_id']))
    ) {
      return fail(reply, 400, 'malformed_batch');
    }
    const enrolled = scopes.get(request)?.reporterId;
    // An enrolled reporter speaks only for itself; its contact is recorded even if the body omits the ID.
    if (enrolled !== undefined && Object.hasOwn(body, 'reporter_id') && body['reporter_id'] !== enrolled) {
      return fail(reply, 403, 'forbidden');
    }
    const reporterId = enrolled ?? (typeof body['reporter_id'] === 'string' ? body['reporter_id'] : undefined);
    const events: unknown[] = body['events'];
    if (events.length === 0) {
      return fail(reply, 400, 'empty_batch');
    }
    if (events.length > maxBatch) {
      return fail(reply, 400, 'batch_too_large');
    }
    if (enrolled !== undefined) eventLimiter.charge(enrolled, events.length - 1);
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
        outcomes = await storeEvents(options.pool, writeTeam(request), [...first.values()].map((entry) => entry.event), scopes.get(request)?.userId);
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
        case 'foreign':
          return { index, status: 'rejected', errors: [{ code: 'foreign_session' }] };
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
    if (reporterId !== undefined) {
      // After the events are committed; a failure here makes the reporter resend them (answered as duplicates).
      const delivered = new Set(complete.flatMap((r) => (r.status === 'rejected' ? [] : [first.get(r.event_id)?.event.session_ref ?? ''])).filter(Boolean));
      try {
        await recordContact(options.pool, writeTeam(request), reporterId, [...delivered]);
      } catch (error) {
        const code = classifyDatabaseError(error);
        return fail(reply, code === 'storage_unavailable' ? 503 : 500, code);
      }
    }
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

  app.post('/v1/heartbeat', { onRequest: [authenticateWriter, limited(heartbeatLimiter)] }, async (request, reply) => {
    const body: unknown = request.body;
    // Optional `processes` (Level 1, D-048): agent processes the reporter counted on its device, counts only.
    const processes = isPlainObject(body) ? body['processes'] : undefined;
    const counts = processes === undefined ? undefined : processCounts(processes);
    // Optional `integrations` (D-056): hooks installed per agent and the agents' versions, fixed values only.
    const connected = isPlainObject(body) ? body['integrations'] : undefined;
    const integrations = connected === undefined ? undefined : integrationValues(connected);
    const expected = 1 + (processes === undefined ? 0 : 1) + (connected === undefined ? 0 : 1);
    if (
      !isPlainObject(body) ||
      Object.keys(body).length !== expected ||
      !isReporterId(body['reporter_id']) ||
      (processes !== undefined && counts === undefined) ||
      (connected !== undefined && integrations === undefined)
    ) {
      return fail(reply, 400, 'malformed_heartbeat');
    }
    const reporterId = body['reporter_id'];
    const enrolled = scopes.get(request)?.reporterId;
    if (enrolled !== undefined && reporterId !== enrolled) {
      return fail(reply, 403, 'forbidden');
    }
    return read(reply, async () => {
      await recordContact(options.pool, writeTeam(request), reporterId, []);
      if (counts !== undefined) {
        await withTeams(options.pool, [writeTeam(request)], (client) =>
          client.query('UPDATE reporters SET claude_code_processes = $3, codex_processes = $4, antigravity_processes = $5, processes_at = now() WHERE team_id = $1 AND reporter_id = $2', [
            writeTeam(request),
            reporterId,
            counts.claude_code,
            counts.codex,
            counts.antigravity,
          ]),
        );
      }
      if (integrations !== undefined) {
        await withTeams(options.pool, [writeTeam(request)], (client) =>
          client.query(
            'UPDATE reporters SET claude_code_hooks = $3, codex_hooks = $4, claude_code_version = $5, codex_version = $6, antigravity_hooks = $7, antigravity_version = $8, integrations_at = now() WHERE team_id = $1 AND reporter_id = $2',
            [writeTeam(request), reporterId, integrations.claude_code.hooks, integrations.codex.hooks, integrations.claude_code.version, integrations.codex.version, integrations.antigravity?.hooks ?? null, integrations.antigravity?.version ?? null],
          ),
        );
      }
      return { recorded: true };
    });
  });

  const now = options.now ?? Date.now;
  /** Limits a read to what is shared with the signed-in user (team mode). */
  const visible = (request: FastifyRequest, filter: IndexFilter): IndexFilter => {
    const viewer = scopes.get(request)?.userId;
    return viewer === undefined ? filter : { ...filter, viewer };
  };
  /** Indexed session states with Lost contact applied (list and detail). */
  async function indexedStates(db: Queryable, teams: readonly string[], filter: IndexFilter) {
    const rows = await loadIndexedSessions(db, teams, filter);
    const contacts = new Map(rows.map((row) => [row.session_ref, later(row.last_received_at, row.reporter_seen_at ?? undefined) as string]));
    return withContact(rows, contacts, now());
  }

  /** States derived from one team's session events, with Lost contact applied (timeline). */
  async function contactStates(db: Queryable, teamId: string, refs: readonly string[]) {
    const events = await loadEvents(db, [teamId], refs);
    const seen = await loadReporterSeen(db, [teamId], refs);
    return { events, states: withContact(deriveSessionStates(events), lastContacts(events, seen), now()) };
  }

  app.get('/v1/sessions', { onRequest: authenticateReader }, async (request, reply) => {
    const query = parseSessionListQuery(request.query);
    if (!query.ok) {
      return fail(reply, 400, query.error);
    }
    const { provider, ref, activeFrom, activeTo } = query.value;
    const filter: IndexFilter = {
      ...(provider === undefined ? {} : { provider }),
      ...(ref === undefined ? {} : { refPrefix: ref }),
      ...(activeFrom === undefined ? {} : { activeFrom }),
      ...(activeTo === undefined ? {} : { activeTo }),
    };
    const teams = readTeams(request).filter((id) => query.value.teamId === undefined || id === query.value.teamId);
    // A workspace the reader is not in is answered like one that does not exist.
    if (teams.length === 0) return fail(reply, 404, 'not_found');
    return read(reply, () => withTeams(options.pool, teams, async (client) => sessionPage(await indexedStates(client, teams, visible(request, filter)), query.value)));
  });

  app.get('/v1/sessions/:session_ref', { onRequest: authenticateReader }, async (request, reply) => {
    const ref = (request.params as Record<string, unknown>)['session_ref'];
    if (!isSessionRef(ref)) {
      return fail(reply, 400, 'invalid_session_ref');
    }
    if (Object.keys(request.query as object).length > 0) {
      return fail(reply, 400, 'invalid_query');
    }
    const teams = readTeams(request);
    return read(reply, async () => {
      const state = await withTeams(options.pool, teams, async (client) => (await indexedStates(client, teams, visible(request, { refs: [ref] })))[0]);
      // Another team's session, or one not shared with this user, is answered exactly like one that does not exist.
      return state === undefined ? fail(reply, 404, 'not_found') : { session: sessionView(state) };
    });
  });

  app.get('/v1/sessions/:session_ref/events', { onRequest: authenticateReader }, async (request, reply) => {
    const ref = (request.params as Record<string, unknown>)['session_ref'];
    if (!isSessionRef(ref)) {
      return fail(reply, 400, 'invalid_session_ref');
    }
    const query = parseEventPageQuery(request.query);
    if (!query.ok) {
      return fail(reply, 400, query.error);
    }
    const teams = readTeams(request);
    return read(reply, async () => {
      const page = await withTeams(options.pool, teams, async (client) => {
        // The session's own team, so that its timeline never mixes in another team's events.
        const indexed = (await loadIndexedSessions(client, teams, visible(request, { refs: [ref] })))[0];
        if (indexed === undefined) return undefined;
        const { events, states } = await contactStates(client, indexed.team_id, [ref]);
        const state = states[0];
        if (state === undefined) return undefined;
        const firstReceived = events.reduce((min, e) => (e.received_at < min ? e.received_at : min), events[0]?.received_at ?? '');
        const gaps = sessionGaps(await loadReporterGaps(client, [indexed.team_id], ref), firstReceived, state);
        // Activity categories are the owner's, unless they chose to share them (D-047, D-069).
        const shown = indexed.mine || indexed.shares_activity ? events : events.map(({ activity: _hidden, ...event }) => event);
        return { session_ref: ref, ...eventPage(sessionTimeline(shown), query.value), contact_gaps: gaps };
      });
      return page === undefined ? fail(reply, 404, 'not_found') : page;
    });
  });

  // The reader's own devices (Level 1, D-048): last contact, the agent processes counted there and the sessions of
  // each provider that are monitored and not Ended. Team mode lists only the signed-in user's own reporters;
  // development mode the local reporters. Counts only: no process identity, path or command exists anywhere.
  app.get('/v1/devices', { onRequest: authenticateReader }, async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    if (Object.keys(query).some((key) => key !== 'team_id') || (query['team_id'] !== undefined && typeof query['team_id'] !== 'string')) return fail(reply, 400, 'invalid_query');
    const teams = readTeams(request).filter((id) => query['team_id'] === undefined || id === query['team_id']);
    if (teams.length === 0) return fail(reply, 404, 'not_found');
    const viewer = scopes.get(request)?.userId;
    return read(reply, () =>
      withTeams(options.pool, teams, async (client) => {
        const lastEvent = (provider: string) =>
          `(SELECT max(i.last_event_at) FROM session_reporters s JOIN session_index i ON i.team_id = s.team_id AND i.session_ref = s.session_ref
             WHERE s.team_id = r.team_id AND s.reporter_id = r.reporter_id AND i.provider = '${provider}')`;
        const live = (provider: string) =>
          `(SELECT count(*)::int FROM session_reporters s JOIN session_index i ON i.team_id = s.team_id AND i.session_ref = s.session_ref
             WHERE s.team_id = r.team_id AND s.reporter_id = r.reporter_id AND i.provider = '${provider}' AND i.status <> 'ended')`;
        const rows = await client.query(
          `SELECT r.reporter_id::text AS reporter_id, c.label AS device, ${ISO_UTC('r.last_seen_at')} AS last_seen_at,
             r.claude_code_processes, r.codex_processes, r.antigravity_processes, ${ISO_UTC('r.processes_at')} AS processes_at,
             ${live('claude-code')} AS claude_code_monitored, ${live('codex')} AS codex_monitored, ${live('antigravity')} AS antigravity_monitored,
             r.claude_code_hooks, r.codex_hooks, r.antigravity_hooks, r.claude_code_version, r.codex_version, r.antigravity_version, ${ISO_UTC('r.integrations_at')} AS integrations_at,
             ${ISO_UTC(lastEvent('claude-code'))} AS claude_code_last_event_at, ${ISO_UTC(lastEvent('codex'))} AS codex_last_event_at,
             ${ISO_UTC(lastEvent('antigravity'))} AS antigravity_last_event_at
           FROM reporters r LEFT JOIN reporter_credentials c ON c.team_id = r.team_id AND c.reporter_id = r.reporter_id
           WHERE r.team_id = ANY($1::uuid[]) AND ($2::uuid IS NULL OR c.user_id = $2::uuid) AND (c.revoked_at IS NULL)
           ORDER BY r.last_seen_at DESC LIMIT 50`,
          [teams, viewer ?? null],
        );
        return { devices: rows.rows };
      }),
    );
  });

  // The people of one workspace, for its members (D-069): who is connected and what their agents are doing, as far as
  // each person shares it. Built from the same rows and rules as the session list, so it cannot show more than that.
  // Someone who shares nothing appears by name only.
  app.get('/v1/teams/:team_id/people', { onRequest: authenticateReader }, async (request, reply) => {
    const teamId = readTeams(request).find((id) => id === (request.params as Record<string, unknown>)['team_id']);
    const viewer = scopes.get(request)?.userId;
    if (teamId === undefined || viewer === undefined) return fail(reply, 404, 'not_found');
    if (Object.keys(request.query as object).length > 0) return fail(reply, 400, 'invalid_query');
    return read(reply, () =>
      withTeams(options.pool, [teamId], async (client) => {
        const members = await client.query<{ user_id: string; name: string; role: string; sharing: string; last_seen_at: string | null }>(
          `SELECT u.user_id::text AS user_id, ${SHOWN_NAME('m.team_id')} AS name, m.role, m.sharing,
             ${ISO_UTC(`(SELECT max(r.last_seen_at) FROM reporter_credentials c JOIN reporters r ON r.team_id = c.team_id AND r.reporter_id = c.reporter_id
                WHERE c.team_id = m.team_id AND c.user_id = m.user_id AND c.revoked_at IS NULL)`)} AS last_seen_at
           FROM memberships m JOIN users u ON u.user_id = m.user_id WHERE m.team_id = $1 ORDER BY lower(u.display_name), u.login`,
          [teamId],
        );
        const sessions = (await indexedStates(client, [teamId], { viewer })).filter((s) => s.status !== 'ended');
        const people = members.rows.map((m) => {
          const mine = m.user_id === viewer;
          const base = { name: m.name, role: m.role, me: mine };
          if (!mine && m.sharing === 'nothing') return { ...base, shares: false as const };
          const own = sessions.filter((s) => s.owner_id === m.user_id);
          const count = (test: (s: (typeof own)[number]) => boolean) => own.filter(test).length;
          return {
            ...base,
            shares: m.sharing !== 'nothing',
            connected: m.last_seen_at !== null && now() - Date.parse(m.last_seen_at) < CONTACT_TIMEOUT_MS,
            last_seen_at: m.last_seen_at,
            claude_code: count((s) => s.provider === 'claude-code'),
            codex: count((s) => s.provider === 'codex'),
            antigravity: count((s) => s.provider === 'antigravity'),
            working: count((s) => s.status === 'working'),
            needs_attention: count((s) => ['needs_approval', 'failed'].includes(s.status)),
          };
        });
        return { people };
      }),
    );
  });

  // A name the owner gives a session (Level 1, D-047): stored per session, shown to the owner only. An empty name
  // removes it. Only the session's owner (or development mode) may set it; anyone else gets not_found.
  app.post('/v1/sessions/:session_ref/name', { onRequest: authenticateReader }, async (request, reply) => {
    const ref = (request.params as Record<string, unknown>)['session_ref'];
    if (!isSessionRef(ref)) return fail(reply, 400, 'invalid_session_ref');
    const cookieAuth = web !== undefined && request.headers.authorization === undefined;
    const site = request.headers['sec-fetch-site'];
    if (cookieAuth && !(request.headers['x-a2a'] === '1' && request.headers.origin === `https://${request.headers.host ?? ''}` && (site === undefined || site === 'same-origin'))) {
      return fail(reply, 403, 'forbidden');
    }
    const body: unknown = request.body;
    const name = isPlainObject(body) && Object.keys(body).length === 1 && typeof body['name'] === 'string' ? body['name'].trim() : undefined;
    if (name === undefined || [...name].length > 60 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name)) return fail(reply, 400, 'malformed_request');
    const teams = readTeams(request);
    return read(reply, async () => {
      const done = await withTeams(options.pool, teams, async (client) => {
        const indexed = (await loadIndexedSessions(client, teams, visible(request, { refs: [ref] })))[0];
        if (indexed === undefined || !indexed.mine) return false;
        if (name === '') await client.query('DELETE FROM session_names WHERE team_id = $1 AND session_ref = $2', [indexed.team_id, ref]);
        else await client.query('INSERT INTO session_names (team_id, session_ref, name) VALUES ($1, $2, $3) ON CONFLICT (team_id, session_ref) DO UPDATE SET name = EXCLUDED.name', [indexed.team_id, ref, name]);
        return true;
      });
      return done ? { name: name === '' ? null : name } : fail(reply, 404, 'not_found');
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
    a.observed_at === b.observed_at &&
    a.repository === b.repository &&
    a.branch === b.branch &&
    a.activity === b.activity
  );
}

const isReporterId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

const AGENT_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;

interface AgentReport {
  readonly hooks: string;
  readonly version: string | null;
}

/** Whether `value` names exactly the agents a reporter knows: Claude Code and Codex, and Antigravity since D-073. */
function agentKeys(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value).length;
  return 'claude_code' in value && 'codex' in value && (keys === 2 || (keys === 3 && 'antigravity' in value));
}

/** A heartbeat's `integrations`: `{ hooks, version }` for each agent; `antigravity` is missing from older reporters. */
function integrationValues(value: unknown): { claude_code: AgentReport; codex: AgentReport; antigravity?: AgentReport } | undefined {
  if (!agentKeys(value)) return undefined;
  const agent = (entry: unknown, hooks: readonly string[]): AgentReport | undefined =>
    isPlainObject(entry) &&
    Object.keys(entry).length === 2 &&
    typeof entry['hooks'] === 'string' &&
    hooks.includes(entry['hooks']) &&
    (entry['version'] === null || (typeof entry['version'] === 'string' && AGENT_VERSION.test(entry['version'])))
      ? { hooks: entry['hooks'], version: entry['version'] as string | null }
      : undefined;
  const claude = agent(value['claude_code'], ['installed', 'none']);
  const codex = agent(value['codex'], ['installed', 'managed', 'none']);
  const antigravity = agent(value['antigravity'], ['installed', 'none']);
  if (claude === undefined || codex === undefined || (value['antigravity'] !== undefined && antigravity === undefined)) return undefined;
  return { claude_code: claude, codex, ...(antigravity === undefined ? {} : { antigravity }) };
}

/** A heartbeat's `processes`: an integer from 0 to 64 for each agent; `antigravity` is null from older reporters. */
function processCounts(value: unknown): { claude_code: number; codex: number; antigravity: number | null } | undefined {
  if (!agentKeys(value)) return undefined;
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 64;
  const { claude_code, codex, antigravity } = value;
  if (!count(claude_code) || !count(codex) || (antigravity !== undefined && !count(antigravity))) return undefined;
  return { claude_code, codex, antigravity: antigravity ?? null };
}

const ISO_UTC = (column: string) => `CASE WHEN ${column} IS NULL THEN NULL ELSE to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END`;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
