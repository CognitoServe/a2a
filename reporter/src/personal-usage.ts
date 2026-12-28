/**
 * Token usage from the agents' own OpenTelemetry export (Level 2 Block 4, D-061; Antigravity D-089).
 *
 * The agents can export OTLP logs over HTTP/JSON. A2A listens on 127.0.0.1 only and keeps, from exactly three
 * event types, only usage numbers, the model and the identifiers needed to place them:
 * - Claude Code `claude_code.api_request`: input (cache excluded), output, cache read, cache write, cost estimate.
 * - Codex `codex.sse_event` with `event.kind = response.completed`: input (cache included), output, cached, cache
 *   write, reasoning.
 * - Antigravity `antigravity.gen_ai.usage`: input (cache excluded), output (thinking included), cached, thinking, and
 *   whether the app or the CLI sent it. A failed request reports zeros: they are kept as unknown.
 * Everything else in the export (account, email, organization, host name, other events, any prompt or tool field) is
 * dropped unread and never stored. A missing or malformed number stays `null`; it never becomes zero.
 *
 * Only exporters that know the secret in the address may send (D-083): `a2a usage enable` makes it and writes it into the
 * agents' settings. Without it A2A does not listen at all.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';

import type { Provider } from './event.js';
import { USAGE_TOKEN_FILE_NAME } from './personal-settings.js';

/** The port the agents' exporters are configured to send to (fixed: their configuration names it). */
export const USAGE_PORT = 8797;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** Requests taken per window, and records waiting to be stored; beyond them exporters are asked to come back later. */
const WINDOW_MS = 10_000;
const REQUESTS_PER_WINDOW = 100;
const MAX_WAITING_RECORDS = 4_000;
/** Records stored at a time; hooks are served in between. */
const RECORDS_PER_STEP = 100;
const MAX_RECORDS_PER_REQUEST = 2_000;
const MAX_TOKENS = 1_000_000_000;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MODEL = /^[A-Za-z0-9._:/@-]{1,100}$/;

export interface UsageRecord {
  readonly provider: Provider;
  /** The provider's session ID (Claude Code `session.id`, Codex and Antigravity their conversation ID), lowercased. */
  readonly sessionId: string;
  readonly at: string;
  readonly model: string | null;
  /** One API request: duplicates (re-sent batches) share it. */
  readonly requestKey: string;
  /** Claude Code's `prompt.id` (one per typed prompt); Codex sends none. */
  readonly promptId: string | null;
  /** Input tokens not read from or written to the cache. Claude Code reports it; for Codex it is calculated. */
  readonly input: number | null;
  readonly inputCalculated: boolean;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly output: number | null;
  /** Reasoning tokens, part of output (Codex and Antigravity). */
  readonly reasoning: number | null;
  /** Claude Code's own estimate at API list prices; not a bill. */
  readonly costUsd: number | null;
  /** Which of Antigravity's programs sent it; absent for the other agents and for a program A2A does not know. */
  readonly surface?: UsageSurface;
}

/** Antigravity's desktop app and its CLI, the two whose export was observed (EXP-4.72). */
export const USAGE_SURFACES = ['app', 'cli'] as const;
export type UsageSurface = (typeof USAGE_SURFACES)[number];

type Attributes = ReadonlyMap<string, unknown>;

function attributes(list: unknown): Attributes {
  const map = new Map<string, unknown>();
  if (!Array.isArray(list)) return map;
  for (const item of list.slice(0, 200)) {
    if (item === null || typeof item !== 'object') continue;
    const { key, value } = item as { key?: unknown; value?: unknown };
    if (typeof key !== 'string' || value === null || typeof value !== 'object') continue;
    const v = value as Record<string, unknown>;
    map.set(key, v['stringValue'] ?? v['intValue'] ?? v['doubleValue'] ?? v['boolValue']);
  }
  return map;
}

/** A token count: a non-negative integer (OTLP sends 64-bit integers as strings), else null. */
function count(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= MAX_TOKENS ? n : null;
}

function text(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

function timestamp(value: unknown, nanos: unknown): string | null {
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  const n = typeof nanos === 'string' && /^\d{1,20}$/.test(nanos) ? Number(BigInt(nanos) / 1_000_000n) : NaN;
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null;
}

function claudeCode(a: Attributes, at: string): UsageRecord | undefined {
  const sessionId = text(a.get('session.id'), ID);
  if (sessionId === null) return undefined;
  const requestId = text(a.get('request_id'), ID);
  const sequence = count(a.get('event.sequence'));
  if (requestId === null && sequence === null) return undefined;
  const cost = typeof a.get('cost_usd') === 'number' ? (a.get('cost_usd') as number) : typeof a.get('cost_usd') === 'string' ? Number(a.get('cost_usd')) : NaN;
  return {
    provider: 'claude-code',
    sessionId: sessionId.toLowerCase(),
    at,
    model: text(a.get('model'), MODEL),
    // The session ID itself is kept encrypted elsewhere, so a key made from it is a hash.
    requestKey: `cc:${requestId ?? createHash('sha256').update(`${sessionId.toLowerCase()}|${sequence}`).digest('hex').slice(0, 32)}`,
    promptId: text(a.get('prompt.id'), ID),
    input: count(a.get('input_tokens')),
    inputCalculated: false,
    cacheRead: count(a.get('cache_read_tokens')),
    cacheWrite: count(a.get('cache_creation_tokens')),
    output: count(a.get('output_tokens')),
    reasoning: null,
    costUsd: Number.isFinite(cost) && cost >= 0 && cost < 100_000 ? cost : null,
  };
}

function codex(a: Attributes, at: string): UsageRecord | undefined {
  if (a.get('event.kind') !== 'response.completed') return undefined;
  const sessionId = text(a.get('conversation.id'), ID);
  if (sessionId === null) return undefined;
  const total = count(a.get('input_token_count'));
  const cached = count(a.get('cached_token_count'));
  const output = count(a.get('output_token_count'));
  const cacheWrite = count(a.get('cache_write_token_count'));
  const reasoning = count(a.get('reasoning_token_count'));
  // Codex counts cached tokens inside input (verified: input − cached + output = the "tokens used" Codex prints).
  const input = total !== null && cached !== null && cached <= total ? total - cached : null;
  const key = createHash('sha256').update(`${sessionId.toLowerCase()}|${at}|${total}|${cached}|${output}|${cacheWrite}|${reasoning}`).digest('hex').slice(0, 32);
  return {
    provider: 'codex',
    sessionId: sessionId.toLowerCase(),
    at,
    model: text(a.get('model'), MODEL),
    requestKey: `cx:${key}`,
    promptId: null,
    input,
    inputCalculated: true,
    cacheRead: cached,
    cacheWrite,
    output,
    reasoning,
    costUsd: null,
  };
}

const CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The desktop app calls its surface `website` (EXP-4.72); it counts as the app only together with the app's own name. */
function surfaceOf(resource: Attributes): UsageSurface | undefined {
  const surface = resource.get('antigravity.surface');
  return surface === 'cli' ? 'cli' : surface === 'website' && resource.get('antigravity.ide.name') === 'antigravity' ? 'app' : undefined;
}

function antigravity(a: Attributes, at: string, nanos: unknown, resource: Attributes): UsageRecord | undefined {
  const sessionId = text(a.get('gen_ai.conversation.id'), CONVERSATION);
  if (sessionId === null) return undefined;
  const id = a.get('gen_ai.response.id');
  const requestId = typeof id === 'string' && id !== '' && id.length <= 512 ? id : undefined;
  // A request that failed reports zero tokens and has no ID. What it used is unknown, not nothing.
  const failed = requestId === undefined || a.has('error.type');
  const reported = (key: string) => (failed ? null : count(a.get(key)));
  const output = reported('gen_ai.usage.output_tokens');
  const thinking = reported('antigravity.usage.thinking_output_tokens');
  const model = text(a.get('gen_ai.response.model'), MODEL);
  const surface = surfaceOf(resource);
  return {
    provider: 'antigravity',
    sessionId: sessionId.toLowerCase(),
    at,
    // Before an answer Antigravity names a placeholder, not a model.
    model: model === null || model.startsWith('MODEL_PLACEHOLDER') ? null : model,
    requestKey: `ag:${createHash('sha256').update(requestId ?? `${sessionId.toLowerCase()}|${String(nanos)}|${String(a.get('antigravity.generator.index'))}`).digest('hex')}`,
    promptId: null,
    input: reported('gen_ai.usage.input_tokens'),
    inputCalculated: false,
    cacheRead: reported('gen_ai.usage.cache_read.input_tokens'),
    // Only 0 was ever seen, also when a cache was made. Another number might be part of input already, so it is not taken.
    cacheWrite: reported('gen_ai.usage.cache_creation.input_tokens') === 0 ? 0 : null,
    output,
    reasoning: thinking !== null && output !== null && thinking <= output ? thinking : null,
    costUsd: null,
    ...(surface === undefined ? {} : { surface }),
  };
}

const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

function usageRecord(log: unknown, resource: Attributes): UsageRecord | undefined {
  const record = log as { attributes?: unknown; body?: unknown; timeUnixNano?: unknown };
  const a = attributes(record.attributes);
  const name = a.get('event.name') ?? (record.body as { stringValue?: unknown } | undefined)?.stringValue;
  const at = timestamp(a.get('event.timestamp'), record.timeUnixNano);
  if (at === null) return undefined;
  if (name === 'api_request' || name === 'claude_code.api_request') return claudeCode(a, at);
  if (name === 'codex.sse_event') return codex(a, at);
  return name === 'antigravity.gen_ai.usage' ? antigravity(a, at, record.timeUnixNano, resource) : undefined;
}

/** Usage records in an OTLP/JSON logs body; everything else is ignored, and a bad record costs only itself. Never throws. */
export function parseOtlpLogs(body: unknown): UsageRecord[] {
  const out: UsageRecord[] = [];
  for (const resource of list((body as { resourceLogs?: unknown } | null)?.resourceLogs)) {
    const { resource: about, scopeLogs } = (resource ?? {}) as { resource?: { attributes?: unknown } | null; scopeLogs?: unknown };
    const common = attributes(about?.attributes);
    for (const scope of list(scopeLogs)) {
      for (const log of list((scope as { logRecords?: unknown } | null)?.logRecords)) {
        if (out.length >= MAX_RECORDS_PER_REQUEST) return out;
        try {
          const found = usageRecord(log, common);
          if (found !== undefined) out.push(found);
        } catch {
          // This record is malformed; the others still count.
        }
      }
    }
  }
  return out;
}

/** The exporters' secret, `undefined` when usage was never enabled or the file is damaged. */
export function readUsageToken(directory: string): string | undefined {
  try {
    return /^([0-9a-f]{64})\n$/.exec(readFileSync(join(directory, USAGE_TOKEN_FILE_NAME), 'utf8'))?.[1];
  } catch {
    return undefined;
  }
}

export interface UsageReceiver {
  readonly port: number;
  close(): Promise<void>;
}

/**
 * Listens on 127.0.0.1 for OTLP/JSON logs at `/<token>/v1/logs`. Answers at once and never fails the exporter for content
 * it ignores, so the agent is never affected. Browsers are refused (an `Origin` header), as are wrong hosts, a wrong
 * secret and oversized bodies. Records are handed over a few at a time, so a flood never holds up the hooks.
 */
export function startUsageReceiver(onRecords: (records: UsageRecord[]) => void, token: string, port = USAGE_PORT): Promise<UsageReceiver | undefined> {
  const secret = Buffer.from(`/${token}/`);
  const waiting: UsageRecord[] = [];
  let step: NodeJS.Immediate | undefined;
  let windowStart = 0;
  let requests = 0;
  const store = () => {
    try {
      onRecords(waiting.splice(0, RECORDS_PER_STEP));
    } catch {
      // Storage problems never reach the exporter.
    }
    step = waiting.length > 0 ? setImmediate(store) : undefined;
  };
  const server: Server = createServer((request, response) => {
    const reply = (status: number) => {
      if (!response.headersSent) response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end('{}');
    };
    const host = request.headers.host ?? '';
    if (request.method !== 'POST' || request.headers.origin !== undefined || !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return reply(403);
    const url = Buffer.from(request.url ?? '');
    if (url.length < secret.length || !timingSafeEqual(url.subarray(0, secret.length), secret)) {
      response.setHeader('Connection', 'close');
      request.resume();
      return reply(401);
    }
    const path = url.subarray(secret.length).toString();
    if (path !== 'v1/logs') {
      request.resume();
      return reply(path === 'v1/metrics' || path === 'v1/traces' ? 200 : 404);
    }
    if (Date.now() - windowStart >= WINDOW_MS) {
      windowStart = Date.now();
      requests = 0;
    }
    requests += 1;
    if (requests > REQUESTS_PER_WINDOW) {
      request.resume();
      return reply(429);
    }
    if (!(request.headers['content-type'] ?? '').includes('json')) {
      request.resume();
      return reply(415);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reply(413);
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (size > MAX_BODY_BYTES) return;
      if (waiting.length >= MAX_WAITING_RECORDS) return reply(429);
      reply(200);
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return;
      }
      waiting.push(...parseOtlpLogs(body));
      if (waiting.length > 0) step ??= setImmediate(store);
    });
    request.on('error', () => undefined);
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  // Exporters hold one or two connections each; a cap keeps another local process from exhausting the reporter (EXP-4.47).
  server.maxConnections = 64;
  return new Promise((resolve) => {
    server.once('error', () => resolve(undefined));
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        port: typeof address === 'object' && address !== null ? address.port : port,
        close: () =>
          new Promise((done) => {
            clearImmediate(step);
            waiting.length = 0;
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
