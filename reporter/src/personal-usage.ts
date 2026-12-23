/**
 * Token usage from the agents' own OpenTelemetry export (Level 2 Block 4, D-061).
 *
 * Claude Code and Codex can export OTLP logs over HTTP/JSON. A2A listens on 127.0.0.1 only and keeps, from exactly two
 * event types, only usage numbers, the model and the identifiers needed to place them:
 * - Claude Code `claude_code.api_request`: input (cache excluded), output, cache read, cache write, cost estimate.
 * - Codex `codex.sse_event` with `event.kind = response.completed`: input (cache included), output, cached, cache
 *   write, reasoning.
 * Everything else in the export (account, email, organization, host name, other events, any prompt or tool field) is
 * dropped unread and never stored. A missing or malformed number stays `null`; it never becomes zero.
 */

import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';

import type { Provider } from './event.js';

/** The port the agents' exporters are configured to send to (fixed: their configuration names it). */
export const USAGE_PORT = 8797;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_RECORDS_PER_REQUEST = 2_000;
const MAX_TOKENS = 1_000_000_000;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MODEL = /^[A-Za-z0-9._:/@-]{1,100}$/;

export interface UsageRecord {
  readonly provider: Provider;
  /** The provider's session ID (Claude Code `session.id`, Codex `conversation.id`), lowercased. */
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
  /** Reasoning tokens, part of output (Codex only). */
  readonly reasoning: number | null;
  /** Claude Code's own estimate at API list prices; not a bill. */
  readonly costUsd: number | null;
}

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
    requestKey: requestId !== null ? `cc:${requestId}` : `cc:${sessionId.toLowerCase()}:${sequence}`,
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

/** Usage records in an OTLP/JSON logs body; everything else is ignored. Never throws. */
export function parseOtlpLogs(body: unknown): UsageRecord[] {
  const out: UsageRecord[] = [];
  try {
    const resources = (body as { resourceLogs?: unknown }).resourceLogs;
    if (!Array.isArray(resources)) return out;
    for (const resource of resources) {
      for (const scope of ((resource as { scopeLogs?: unknown }).scopeLogs as unknown[]) ?? []) {
        for (const log of ((scope as { logRecords?: unknown }).logRecords as unknown[]) ?? []) {
          if (out.length >= MAX_RECORDS_PER_REQUEST) return out;
          const record = log as { attributes?: unknown; body?: unknown; timeUnixNano?: unknown };
          const a = attributes(record.attributes);
          const name = a.get('event.name') ?? (record.body as { stringValue?: unknown } | undefined)?.stringValue;
          const at = timestamp(a.get('event.timestamp'), record.timeUnixNano);
          if (at === null) continue;
          const found = name === 'api_request' || name === 'claude_code.api_request' ? claudeCode(a, at) : name === 'codex.sse_event' ? codex(a, at) : undefined;
          if (found !== undefined) out.push(found);
        }
      }
    }
  } catch {
    // A malformed export gives what was parsed before it.
  }
  return out;
}

export interface UsageReceiver {
  readonly port: number;
  close(): Promise<void>;
}

/**
 * Listens on 127.0.0.1 for OTLP/JSON logs. Answers at once and never fails the exporter for content it ignores, so the
 * agent is never affected. Browsers are refused (an `Origin` header), as are wrong hosts and oversized bodies.
 */
export function startUsageReceiver(onRecords: (records: UsageRecord[]) => void, port = USAGE_PORT): Promise<UsageReceiver | undefined> {
  const server: Server = createServer((request, response) => {
    const reply = (status: number) => {
      if (!response.headersSent) response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end('{}');
    };
    const host = request.headers.host ?? '';
    if (request.method !== 'POST' || request.headers.origin !== undefined || !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return reply(403);
    if (request.url !== '/v1/logs') {
      request.resume();
      return reply(request.url === '/v1/metrics' || request.url === '/v1/traces' ? 200 : 404);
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
      reply(200);
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return;
      }
      const records = parseOtlpLogs(body);
      if (records.length > 0) {
        try {
          onRecords(records);
        } catch {
          // Storage problems never reach the exporter.
        }
      }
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
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
