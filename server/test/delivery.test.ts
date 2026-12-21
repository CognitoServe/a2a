/**
 * Reporter-to-server delivery (Stage 2.3), end to end: the reporter's sender and durable queue (Windows ACLs),
 * the real server and a real, isolated PostgreSQL cluster. Faults the real server cannot produce on demand
 * (lost acknowledgements, invalid responses, hanging responses) come from an HTTP proxy between the two that
 * forwards to the real server.
 *
 * After every scenario all events are accounted for: each event is either still queued, set aside in the
 * queue's quarantine (permanently rejected) or stored in PostgreSQL, and every event the sender removed from
 * the queue is in PostgreSQL.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import type { NormalizedEvent } from '../../reporter/src/event.js';
import { openEventQueue, type EventQueue } from '../../reporter/src/event-queue.js';
import { DELIVERY_FILE_NAME } from '../../reporter/src/reporter.js';
import { requestStatus, sendEvent } from '../../reporter/src/reporter-client.js';
import { createSender, type DeliveryStats, type Sender, type SenderOptions } from '../../reporter/src/sender.js';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { event } from './support/fixtures.js';
import { createCluster, freePort, type TestCluster } from './support/pg-cluster.js';

const WINDOWS = process.platform === 'win32';
const TOKEN = randomBytes(24).toString('hex');
const REPORTER_MAIN = fileURLToPath(new URL('../../reporter/src/reporter-main.js', import.meta.url));
const BASE = mkdtempSync(join(tmpdir(), 'a2a-delivery-test-'));

let cluster: TestCluster;

before(async () => {
  cluster = await createCluster();
});

after(async () => {
  await cluster?.destroy();
  if (WINDOWS) {
    spawnSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'icacls.exe'), [BASE, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  }
  rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

// ---------------------------------------------------------------------------------------------------------
// Infrastructure

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 20_000, what = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      assert.fail(`timed out waiting for ${what}`);
    }
    await sleep(25);
  }
}

interface Server {
  readonly app: FastifyInstance;
  readonly port: number;
  readonly databaseUrl: string;
  /** Event IDs stored in this server's database. */
  stored(): Promise<Set<string>>;
  row(id: string): Promise<Record<string, unknown> | undefined>;
  close(): Promise<void>;
}

/** The real server on 127.0.0.1 with its own migrated database. */
async function startServer(port = 0, databaseUrl?: string): Promise<Server> {
  const url = databaseUrl ?? (await cluster.createDatabase());
  const pool = createPool(url);
  assert.ok((await migrate(pool)).ok);
  const app = buildApp({ devToken: TOKEN, pool });
  await app.listen({ host: '127.0.0.1', port });
  const address = app.server.address();
  assert.ok(typeof address === 'object' && address !== null);
  const query = async (sql: string, params: unknown[] = []) => {
    const client = new pg.Client({ connectionString: url });
    client.on('error', () => {});
    await client.connect();
    try {
      return (await client.query(sql, params)).rows;
    } finally {
      await client.end();
    }
  };
  return {
    app,
    port: address.port,
    databaseUrl: url,
    stored: async () => new Set((await query('SELECT event_id::text AS id FROM events')).map((r) => String(r['id']))),
    row: async (id) =>
      (
        await query(
          `SELECT event_id::text, schema_version, provider, session_ref, event_type,
           to_char(observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS observed_at FROM events WHERE event_id = $1`,
          [id],
        )
      )[0],
    close: () => app.close(),
  };
}

type ProxyMode =
  | { readonly kind: 'pass' }
  /** Forward, let the server commit, then cut the connection: the acknowledgement is lost. */
  | { readonly kind: 'drop' }
  /** Forward, then answer with the server's response held back for `ms`. */
  | { readonly kind: 'delay'; readonly ms: number }
  /** Forward, then never answer. */
  | { readonly kind: 'hang' }
  /** Forward, then answer with a changed JSON body. */
  | { readonly kind: 'tamper'; readonly change: (body: Record<string, unknown>) => unknown }
  /** Answer without forwarding. */
  | { readonly kind: 'respond'; readonly status: number; readonly contentType: string; readonly body: string | Buffer };

interface Proxy {
  readonly port: number;
  mode: ProxyMode;
  readonly requests: { readonly url: string; readonly headers: http.IncomingHttpHeaders; readonly body: Buffer }[];
  readonly maxConcurrent: number;
  close(): Promise<void>;
}

function collect(stream: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

function forward(port: number, path: string, headers: http.IncomingHttpHeaders, body: Buffer): Promise<{ status: number; type: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port, path, method: 'POST', agent: false, headers: { 'content-type': String(headers['content-type']), authorization: String(headers['authorization'] ?? '') } },
      (response) => {
        void collect(response).then((data) => resolve({ status: response.statusCode ?? 0, type: String(response.headers['content-type'] ?? ''), body: data }), reject);
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}

async function startProxy(upstream: number): Promise<Proxy> {
  let inFlight = 0;
  const state = { mode: { kind: 'pass' } as ProxyMode, maxConcurrent: 0, requests: [] as { url: string; headers: http.IncomingHttpHeaders; body: Buffer }[] };
  const server = http.createServer((request, response) => {
    inFlight++;
    state.maxConcurrent = Math.max(state.maxConcurrent, inFlight);
    void (async () => {
      try {
        const body = await collect(request);
        const url = request.url === '/v1/heartbeat' ? '/v1/heartbeat' : '/v1/events';
        state.requests.push({ url, headers: request.headers, body });
        const mode = state.mode;
        if (mode.kind === 'respond') {
          response.writeHead(mode.status, { 'content-type': mode.contentType }).end(mode.body);
          return;
        }
        const answer = await forward(upstream, url, request.headers, body);
        switch (mode.kind) {
          case 'pass':
            response.writeHead(answer.status, { 'content-type': answer.type }).end(answer.body);
            return;
          case 'delay':
            await sleep(mode.ms);
            response.writeHead(answer.status, { 'content-type': answer.type }).end(answer.body);
            return;
          case 'drop':
            request.socket.destroy();
            return;
          case 'hang':
            return;
          case 'tamper':
            response.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(mode.change(JSON.parse(answer.body.toString('utf8')))));
            return;
        }
      } catch {
        request.socket.destroy();
      } finally {
        inFlight--;
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(typeof address === 'object' && address !== null);
  return {
    port: address.port,
    get mode() {
      return state.mode;
    },
    set mode(value) {
      state.mode = value;
    },
    requests: state.requests,
    get maxConcurrent() {
      return state.maxConcurrent;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

let roots = 0;
function freshRoot(): string {
  roots++;
  return join(BASE, `r${roots}`, 'app');
}

function openQueue(root: string): EventQueue {
  const opened = openEventQueue({ root });
  assert.ok(opened.ok, 'queue open failed');
  return opened.queue;
}

const queuedIds = (root: string) => new Set(readdirSync(join(root, 'queue', 'records')).map((name) => name.slice(20, 56)));
const asideIds = (root: string) =>
  new Set(readdirSync(join(root, 'queue', 'quarantine')).filter((name) => name.endsWith('.rejected')).map((name) => name.slice(20, 56)));

function enqueue(queue: EventQueue, events: readonly Record<string, unknown>[]): string[] {
  for (const e of events) {
    assert.deepEqual(queue.enqueue(e), { ok: true, duplicate: false });
  }
  return events.map((e) => String(e['event_id']));
}

function sender(queue: EventQueue, port: number, extra: Partial<SenderOptions> = {}): Sender {
  return createSender({ queue, target: { address: '127.0.0.1', port }, token: TOKEN, baseDelayMs: 20, maxDelayMs: 400, pollIntervalMs: 50, requestTimeoutMs: 2_000, ...extra });
}

/** Every event is still queued, set aside or stored; every event no longer queued or set aside is stored. */
async function assertAccounted(all: readonly string[], root: string, server: Server): Promise<void> {
  const queued = queuedIds(root);
  const aside = asideIds(root);
  const stored = await server.stored();
  for (const id of all) {
    assert.ok(queued.has(id) || aside.has(id) || stored.has(id), 'event lost');
    if (!queued.has(id) && !aside.has(id)) {
      assert.ok(stored.has(id), 'event removed from the queue without being stored');
    }
  }
}

async function drain(s: Sender): Promise<string[]> {
  const outcomes: string[] = [];
  for (let i = 0; i < 50; i++) {
    const outcome = await s.deliverNow();
    outcomes.push(outcome);
    if (outcome !== 'delivered') {
      return outcomes;
    }
  }
  return outcomes;
}

const zeroFailures = { network: 0, timeout: 0, unauthorized: 0, server_error: 0, client_error: 0, invalid_response: 0, queue_error: 0 };

// ---------------------------------------------------------------------------------------------------------
// Scenarios

describe('delivery to the real server and PostgreSQL', { skip: !WINDOWS }, () => {
  it('delivers queued events in bounded batches and removes exactly the stored ones', async () => {
    const server = await startServer();
    const root = freshRoot();
    const queue = openQueue(root);
    const proxy = await startProxy(server.port);
    try {
      const events = Array.from({ length: 250 }, (_, i) => event({ observed_at: new Date(Date.UTC(2026, 11, 19, 9, 0, 0, i)).toISOString() }));
      const ids = enqueue(queue, events);
      const s = sender(queue, proxy.port, { batchSize: 100 });
      assert.deepEqual(await drain(s), ['delivered', 'delivered', 'delivered', 'idle']);
      assert.deepEqual(proxy.requests.map((r) => (JSON.parse(r.body.toString('utf8')) as { events: unknown[] }).events.length), [100, 100, 50]);
      assert.equal(queuedIds(root).size, 0);
      assert.deepEqual(await server.stored(), new Set(ids));
      for (const e of [events[0], events[137], events[249]]) {
        assert.deepEqual(await server.row(String(e?.['event_id'])), e, 'stored exactly as queued');
      }
      assert.deepEqual(s.stats(), { batches: 3, accepted: 250, duplicate: 0, rejected: 0, failures: zeroFailures, consecutive_failures: 0, heartbeats: 0, heartbeat_failures: 0, discarded: 0 });
      await assertAccounted(ids, root, server);
    } finally {
      await proxy.close();
      await server.close();
    }
  });

  it('sends only the six normalized fields, the bearer token and no identifying headers', async () => {
    const server = await startServer();
    const root = freshRoot();
    const queue = openQueue(root);
    const proxy = await startProxy(server.port);
    try {
      enqueue(queue, [event(), event()]);
      assert.equal(await sender(queue, proxy.port).deliverNow(), 'delivered');
      const [request] = proxy.requests;
      assert.ok(request !== undefined);
      assert.deepEqual(Object.keys(request.headers).sort(), ['authorization', 'connection', 'content-length', 'content-type', 'host']);
      assert.equal(request.headers['authorization'], `Bearer ${TOKEN}`);
      const body = JSON.parse(request.body.toString('utf8')) as { events: Record<string, unknown>[] };
      assert.deepEqual(Object.keys(body), ['events']);
      for (const e of body.events) {
        assert.deepEqual(Object.keys(e), ['schema_version', 'event_id', 'provider', 'session_ref', 'event_type', 'observed_at']);
      }
    } finally {
      await proxy.close();
      await server.close();
    }
  });

  it('sends heartbeats naming only the reporter ID, independently of delivery, and names it with each batch', async () => {
    const server = await startServer();
    const root = freshRoot();
    const queue = openQueue(root);
    const proxy = await startProxy(server.port);
    const reporterId = randomUUID();
    const s = sender(queue, proxy.port, { reporterId, heartbeatIntervalMs: 50 });
    try {
      enqueue(queue, [event({ event_type: 'prompt_submit' })]);
      s.start();
      await waitFor(() => s.stats().heartbeats >= 3 && queuedIds(root).size === 0, 10_000, 'heartbeats and delivery');
      const beats = proxy.requests.filter((r) => r.url === '/v1/heartbeat');
      assert.ok(beats.length >= 3);
      for (const r of beats) assert.equal(r.body.toString('utf8'), JSON.stringify({ reporter_id: reporterId }));
      const batch = proxy.requests.find((r) => r.url === '/v1/events');
      assert.deepEqual(Object.keys(JSON.parse(batch?.body.toString('utf8') ?? '{}') as object), ['events', 'reporter_id']);
      const pool = createPool(server.databaseUrl);
      try {
        assert.equal((await pool.query('SELECT count(*)::int AS n FROM reporters WHERE reporter_id = $1', [reporterId])).rows[0]?.n, 1);
        assert.equal((await pool.query('SELECT count(*)::int AS n FROM session_reporters WHERE reporter_id = $1', [reporterId])).rows[0]?.n, 1);
      } finally {
        await pool.end();
      }
      // Heartbeats fail while the server answers errors, without affecting delivery statistics, and resume after.
      proxy.mode = { kind: 'respond', status: 503, contentType: 'application/json', body: '{"error":"storage_unavailable"}' };
      await waitFor(() => s.stats().heartbeat_failures >= 2, 10_000, 'heartbeat failures');
      assert.equal(s.stats().consecutive_failures, 0);
      proxy.mode = { kind: 'pass' };
      const before = s.stats().heartbeats;
      await waitFor(() => s.stats().heartbeats > before, 10_000, 'heartbeats resume');
    } finally {
      await s.stop();
      await proxy.close();
      await server.close();
    }
  });

  it('keeps events while the server is unavailable, backs off with jitter, and delivers after recovery', async () => {
    const port = await freePort();
    const root = freshRoot();
    const queue = openQueue(root);
    const ids = enqueue(queue, Array.from({ length: 20 }, () => event()));
    const failuresAt: number[] = [];
    const s = sender(queue, port, {
      onStats: (stats: DeliveryStats) => {
        if (stats.consecutive_failures > failuresAt.length) {
          failuresAt.push(Date.now());
        }
      },
    });
    s.start();
    let server: Server | undefined;
    try {
      await waitFor(() => failuresAt.length >= 6, 20_000, 'six failed attempts');
      assert.deepEqual(queuedIds(root), new Set(ids), 'nothing removed while unreachable');
      assert.ok(s.stats().failures.network >= 6);
      // Delays before attempts 2..6 are at least 10, 20, 40, 80, 160 ms (half of 20·2^(n-1)) and grow.
      const gaps = failuresAt.slice(1).map((t, i) => t - (failuresAt[i] ?? t));
      assert.ok((gaps[4] ?? 0) >= 150, `backoff did not grow: ${gaps.join(',')}`);
      assert.ok((gaps[4] ?? 0) > (gaps[0] ?? 0));
      server = await startServer(port);
      const running = server;
      await waitFor(async () => queuedIds(root).size === 0, 10_000, 'delivery after recovery');
      assert.deepEqual(await running.stored(), new Set(ids));
      assert.equal(s.stats().consecutive_failures, 0);
      await assertAccounted(ids, root, running);
    } finally {
      await s.stop();
      await server?.close();
    }
  });

  it('keeps events whose acknowledgement was lost after the commit, then clears them as duplicates', async () => {
    const server = await startServer();
    const root = freshRoot();
    const queue = openQueue(root);
    const proxy = await startProxy(server.port);
    try {
      const ids = enqueue(queue, Array.from({ length: 30 }, () => event()));
      proxy.mode = { kind: 'drop' };
      const s = sender(queue, proxy.port);
      assert.equal(await s.deliverNow(), 'failed');
      assert.equal(s.stats().failures.network, 1);
      assert.deepEqual(await server.stored(), new Set(ids), 'the server committed');
      assert.deepEqual(queuedIds(root), new Set(ids), 'still recoverable locally');
      proxy.mode = { kind: 'pass' };
      assert.equal(await s.deliverNow(), 'delivered');
      assert.deepEqual([s.stats().accepted, s.stats().duplicate], [0, 30]);
      assert.equal(queuedIds(root).size, 0);
      assert.equal((await server.stored()).size, 30, 'stored once');
    } finally {
      await proxy.close();
      await server.close();
    }
  });

  it('treats a replay of already stored events as delivered without storing them twice', async () => {
    const server = await startServer();
    const root = freshRoot();
    const queue = openQueue(root);
    try {
      const old = Array.from({ length: 10 }, () => event());
      const direct = await fetch(`http://127.0.0.1:${server.port}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ events: old }) });
      assert.equal(direct.status, 200);
      const fresh = Array.from({ length: 5 }, () => event());
      const ids = enqueue(queue, [...old, ...fresh]);
      const s = sender(queue, server.port);
      assert.equal(await s.deliverNow(), 'delivered');
      assert.deepEqual([s.stats().accepted, s.stats().duplicate], [5, 10]);
      // The same events queued again (e.g. a restored backup) are cleared as duplicates too.
      enqueue(queue, old);
      assert.equal(await s.deliverNow(), 'delivered');
      assert.deepEqual([s.stats().accepted, s.stats().duplicate], [5, 20]);
      assert.equal(queuedIds(root).size, 0);
      assert.equal((await server.stored()).size, 15);
      await assertAccounted(ids, root, server);
    } finally {
      await server.close();
    }
  });

  it('sets permanently rejected events aside, keeps the rest flowing, and never resends them', async () => {
    const server = await startServer();
    const root = freshRoot();
    const queue = openQueue(root);
    const proxy = await startProxy(server.port);
    try {
      const original = event({ event_type: 'session_start' });
      await fetch(`http://127.0.0.1:${server.port}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ events: [original] }) });
      const conflicting: Record<string, unknown> = { ...original, event_type: 'session_end' };
      const unstorable = event({ observed_at: '0000-06-01T00:00:00.000Z' }); // passes the shared validator, refused by the server
      const good = Array.from({ length: 5 }, () => event());
      const ids = enqueue(queue, [conflicting, unstorable, ...good]);
      const s = sender(queue, proxy.port);
      assert.equal(await s.deliverNow(), 'delivered');
      assert.deepEqual([s.stats().accepted, s.stats().rejected], [5, 2]);
      assert.equal(queuedIds(root).size, 0);
      assert.deepEqual(asideIds(root), new Set([String(conflicting['event_id']), String(unstorable['event_id'])]));
      assert.deepEqual(await server.row(String(original['event_id'])), original, 'the stored version is kept');
      const requests = proxy.requests.length;
      assert.equal(await s.deliverNow(), 'idle');
      assert.equal(proxy.requests.length, requests, 'rejected events are not retried');
      await assertAccounted(ids, root, server);
    } finally {
      await proxy.close();
      await server.close();
    }
  });

  describe('invalid responses keep every event queued', () => {
    const cases: [string, ProxyMode, keyof typeof zeroFailures][] = [
      ['a non-JSON 200', { kind: 'respond', status: 200, contentType: 'application/json', body: 'ok' }, 'invalid_response'],
      ['a 200 with another media type', { kind: 'respond', status: 200, contentType: 'text/plain', body: '{}' }, 'invalid_response'],
      ['an unacknowledged batch (stored: false)', { kind: 'tamper', change: (b) => ({ ...b, stored: false }) }, 'invalid_response'],
      ['a truncated result list', { kind: 'tamper', change: (b) => ({ ...b, results: (b['results'] as unknown[]).slice(1) }) }, 'invalid_response'],
      [
        'an acknowledgement for a different event',
        { kind: 'tamper', change: (b) => ({ ...b, results: (b['results'] as Record<string, unknown>[]).map((r, i) => (i === 0 ? { ...r, event_id: randomUUID() } : r)) }) },
        'invalid_response',
      ],
      ['an oversized body', { kind: 'respond', status: 200, contentType: 'application/json', body: Buffer.alloc(2 * 1024 * 1024, 0x20) }, 'invalid_response'],
      ['a redirect', { kind: 'respond', status: 302, contentType: 'text/html', body: '' }, 'client_error'],
      ['a 400', { kind: 'respond', status: 400, contentType: 'application/json', body: '{"error":"malformed_batch"}' }, 'client_error'],
      ['a 429 rate limit', { kind: 'respond', status: 429, contentType: 'application/json', body: '{"error":"rate_limited"}' }, 'server_error'],
      ['a 502 from something in between', { kind: 'respond', status: 502, contentType: 'text/html', body: '<html>' }, 'server_error'],
      ['no answer (timeout)', { kind: 'hang' }, 'timeout'],
    ];
    for (const [name, mode, failure] of cases) {
      it(`after ${name}`, async () => {
        const server = await startServer();
        const root = freshRoot();
        const queue = openQueue(root);
        const proxy = await startProxy(server.port);
        try {
          const ids = enqueue(queue, Array.from({ length: 8 }, () => event()));
          proxy.mode = mode;
          const s = sender(queue, proxy.port, { requestTimeoutMs: 500 });
          assert.equal(await s.deliverNow(), 'failed');
          assert.deepEqual(s.stats().failures, { ...zeroFailures, [failure]: 1 });
          assert.deepEqual(queuedIds(root), new Set(ids), 'nothing removed');
          await assertAccounted(ids, root, server);
          proxy.mode = { kind: 'pass' };
          assert.equal(await s.deliverNow(), 'delivered');
          assert.equal(queuedIds(root).size, 0);
          assert.deepEqual(await server.stored(), new Set(ids));
        } finally {
          await proxy.close();
          await server.close();
        }
      });
    }
  });

  it('keeps events after an authentication failure and delivers them with the right token', async () => {
    const server = await startServer();
    const root = freshRoot();
    const queue = openQueue(root);
    try {
      const ids = enqueue(queue, Array.from({ length: 5 }, () => event()));
      const wrong = sender(queue, server.port, { token: randomBytes(24).toString('hex') });
      assert.equal(await wrong.deliverNow(), 'failed');
      assert.equal(wrong.stats().failures.unauthorized, 1);
      assert.deepEqual(queuedIds(root), new Set(ids));
      assert.equal((await server.stored()).size, 0);
      assert.equal(await sender(queue, server.port).deliverNow(), 'delivered');
      assert.deepEqual(await server.stored(), new Set(ids));
    } finally {
      await server.close();
    }
  });

  it('runs one delivery cycle at a time', async () => {
    const server = await startServer();
    const root = freshRoot();
    const queue = openQueue(root);
    const proxy = await startProxy(server.port);
    try {
      const ids = enqueue(queue, Array.from({ length: 300 }, () => event()));
      proxy.mode = { kind: 'delay', ms: 150 };
      const s = sender(queue, proxy.port, { batchSize: 50 });
      try {
        s.start();
        const calls = Array.from({ length: 10 }, () => s.deliverNow());
        assert.ok(calls.every((call) => call === calls[0]), 'callers join the running cycle');
        for (let i = 0; i < 20; i++) {
          s.notify();
        }
        await waitFor(() => queuedIds(root).size === 0, 20_000, 'drain');
      } finally {
        await s.stop();
      }
      assert.equal(proxy.maxConcurrent, 1, 'never two requests at once');
      assert.deepEqual(await server.stored(), new Set(ids));
    } finally {
      await proxy.close();
      await server.close();
    }
  });

  it('delivers every event captured while delivery is running', async () => {
    const server = await startServer();
    const root = freshRoot();
    const queue = openQueue(root);
    const proxy = await startProxy(server.port);
    try {
      proxy.mode = { kind: 'delay', ms: 40 };
      const s = sender(queue, proxy.port, { batchSize: 20 });
      const ids: string[] = [];
      try {
        s.start();
        for (let i = 0; i < 300; i++) {
          ids.push(...enqueue(queue, [event()]));
          s.notify();
          if (i % 10 === 0) {
            await sleep(5);
          }
        }
        await waitFor(() => queuedIds(root).size === 0, 30_000, 'drain');
      } finally {
        await s.stop();
      }
      assert.ok(proxy.requests.length > 1, 'events arrived across several cycles');
      assert.deepEqual(await server.stored(), new Set(ids));
      assert.equal(s.stats().accepted + s.stats().duplicate, 300);
    } finally {
      await proxy.close();
      await server.close();
    }
  });

  it('keeps events during a database outage (503) and delivers them after recovery', async () => {
    const server = await startServer();
    const root = freshRoot();
    const queue = openQueue(root);
    try {
      const ids = enqueue(queue, Array.from({ length: 10 }, () => event()));
      await cluster.stop('fast');
      const s = sender(queue, server.port);
      try {
        assert.equal(await s.deliverNow(), 'failed');
        assert.equal(s.stats().failures.server_error, 1);
        assert.deepEqual(queuedIds(root), new Set(ids));
      } finally {
        await cluster.start();
      }
      assert.equal(await s.deliverNow(), 'delivered');
      assert.deepEqual(await server.stored(), new Set(ids));
      assert.equal(queuedIds(root).size, 0);
    } finally {
      await server.close();
    }
  });
});

describe('the reporter process delivers in the background', { skip: !WINDOWS }, () => {
  interface Running {
    readonly child: ChildProcess;
    stderr(): string;
  }

  function baseEnv(): NodeJS.ProcessEnv {
    return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(A2A_|PG)/i.test(key)));
  }

  async function startReporterProcess(root: string, serverUrl: string): Promise<Running> {
    const child = spawn(process.execPath, [REPORTER_MAIN, '--root', root], {
      env: { ...baseEnv(), A2A_DEV_TOKEN: TOKEN, A2A_SERVER_URL: serverUrl },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    let stdout = '';
    child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    await waitFor(() => stderr.includes('a2a-reporter: ready\n') || child.exitCode !== null, 30_000, 'reporter ready');
    assert.equal(child.exitCode, null, `reporter did not start: ${stderr}`);
    return { child, stderr: () => `${stdout}${stderr}` };
  }

  async function kill(running: Running): Promise<void> {
    const exited = new Promise((resolve) => running.child.once('exit', resolve));
    running.child.kill(); // unconditional on Windows, like a crash: no shutdown handler runs
    await exited;
  }

  it('survives a reporter crash during delivery and a restart, with concurrent capture, storing each event once', async () => {
    const server = await startServer();
    const root = freshRoot();
    const proxy = await startProxy(server.port);
    const url = `http://127.0.0.1:${proxy.port}`;
    let reporter: Running | undefined;
    try {
      proxy.mode = { kind: 'delay', ms: 8_000 }; // the server commits, the acknowledgement is held back
      reporter = await startReporterProcess(root, url);
      // Four concurrent "hooks" capture 25 events each while the first delivery is in flight.
      const results = await Promise.all(
        Array.from({ length: 4 }, async () => {
          const ok: boolean[] = [];
          for (let i = 0; i < 25; i++) {
            const result = await sendEvent({ hookEventName: 'PreToolUse', sessionId: randomUUID() }, { root, timeoutMs: 5_000 });
            ok.push(result.ok && !result.duplicate);
          }
          return ok;
        }),
      );
      const captured = results.flat().filter(Boolean).length;
      assert.equal(captured, 100);
      await waitFor(async () => (await server.stored()).size > 0, 10_000, 'a committed batch');
      const committedBeforeCrash = (await server.stored()).size;
      await kill(reporter); // crash while the acknowledgement is still held by the proxy
      reporter = undefined;
      assert.equal(queuedIds(root).size, 100, 'nothing was acknowledged, so nothing was removed');

      proxy.mode = { kind: 'pass' };
      reporter = await startReporterProcess(root, url);
      await waitFor(() => queuedIds(root).size === 0, 30_000, 'delivery after restart');
      assert.equal((await server.stored()).size, 100, 'every captured event stored exactly once');
      const status = await requestStatus({ root, timeoutMs: 5_000 });
      assert.ok(status.ok);
      assert.equal(status.queued, 0);

      await sleep(1_500); // statistics are saved at most once per second
      const saved = readFileSync(join(root, 'reporter', DELIVERY_FILE_NAME), 'utf8');
      const stats = JSON.parse(saved) as DeliveryStats & { delivery_version: number };
      assert.equal(stats.delivery_version, 1);
      assert.equal(stats.accepted + stats.duplicate, 100);
      assert.ok(stats.duplicate >= committedBeforeCrash, 'the batch committed before the crash came back as duplicates');
      for (const secret of [TOKEN, url, String(proxy.port), '127.0.0.1']) {
        assert.ok(!saved.includes(secret), 'statistics contain a forbidden term');
        assert.ok(!reporter.stderr().includes(secret), 'reporter output contains a forbidden term');
      }
      assert.equal(reporter.stderr(), 'a2a-reporter: ready\n');
    } finally {
      if (reporter !== undefined) {
        await kill(reporter);
      }
      await proxy.close();
      await server.close();
    }
  });

  it('refuses invalid delivery settings at start-up without printing them', async () => {
    for (const [env, code] of [
      [{ A2A_DEV_TOKEN: 'short' }, 'invalid_dev_token'],
      [{ A2A_DEV_TOKEN: TOKEN, A2A_SERVER_URL: 'http://192.168.1.10:8787' }, 'invalid_server_url'],
      [{ A2A_DEV_TOKEN: TOKEN, A2A_SERVER_URL: 'https://127.0.0.1:8787' }, 'invalid_server_url'],
    ] as const) {
      const child = spawn(process.execPath, [REPORTER_MAIN, '--root', freshRoot()], { env: { ...baseEnv(), ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
      child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
      const exit = await new Promise((resolve) => child.on('close', resolve));
      assert.equal(exit, 2);
      assert.equal(output, `a2a-reporter: invalid delivery settings (${code})\n`);
    }
  });
});
