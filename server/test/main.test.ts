/**
 * Real server process tests (Stages 2.1 and 2.2): loopback listener, migrations at start-up, persistence across
 * server restarts and start-up failures, against an isolated PostgreSQL cluster.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import type { IngestionResponse } from '../src/app.js';
import { event } from './support/fixtures.js';
import { createCluster, freePort, type TestCluster } from './support/pg-cluster.js';
import { createAppDatabase } from './support/app-role.js';
import { makeCertificate } from './support/tls.js';

const MAIN = fileURLToPath(new URL('../src/main.js', import.meta.url));
const ADMIN = fileURLToPath(new URL('../scripts/admin.js', import.meta.url));
const TOKEN = randomBytes(24).toString('hex');

let cluster: TestCluster;

before(async () => {
  cluster = await createCluster();
});

after(async () => {
  await cluster?.destroy();
});

/** The parent environment without any A2A_* or PG* variable, so only the test configures the server. */
function baseEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(A2A_|PG)/i.test(key)));
}

interface Output {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface Started {
  readonly url: string;
  /** Terminates the process (on Windows unconditionally, like a crash: no shutdown handler runs). */
  readonly kill: () => Promise<Output>;
}

/** Runs the real server process and waits for its listening line or its exit. */
function startServer(env: Record<string, string>): Promise<Started | Output> {
  const child = spawn(process.execPath, [MAIN], { env: { ...baseEnv(), A2A_SERVER_PORT: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
  const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
  return new Promise((resolve) => {
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      const match = /listening on (127\.0\.0\.1|::1):(\d+)/.exec(stderr);
      if (match !== null) {
        const host = match[1] === '::1' ? '[::1]' : match[1];
        resolve({
          url: `http://${host}:${match[2]}`,
          kill: async () => {
            child.kill();
            return { code: await exited, stdout, stderr };
          },
        });
      }
    });
    void exited.then((code) => resolve({ code, stdout, stderr }));
  });
}

function ingest(url: string, events: unknown[], token = TOKEN): Promise<Response> {
  return fetch(`${url}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ events }) });
}

async function count(databaseUrl: string, sql: string): Promise<number> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return (await client.query<{ n: number }>(sql)).rows[0]?.n ?? -1;
  } finally {
    await client.end();
  }
}

describe('server process (real listener on loopback, real database)', () => {
  it('applies migrations, listens on 127.0.0.1 and stores authenticated ingestion over HTTP', async () => {
    const databaseUrl = await cluster.createDatabase();
    const started = await startServer({ A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: databaseUrl });
    assert.ok('url' in started, JSON.stringify(started));
    assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    try {
      assert.equal((await fetch(`${started.url}/health`)).status, 200);
      const e = event({ event_type: 'agent_stop' });
      const ok = await ingest(started.url, [e]);
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { stored: true, accepted: 1, duplicates: 0, rejected: 0, results: [{ index: 0, status: 'accepted', event_id: e['event_id'] }] });
      assert.equal((await fetch(`${started.url}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
      // Bad requests must not produce any output either (no logger, no error printing).
      const SECRET = randomBytes(16).toString('hex');
      const malformed = await fetch(`${started.url}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: `{"events":[${SECRET}` });
      assert.equal(malformed.status, 400);
      assert.equal((await fetch(`${started.url}/${SECRET}`)).status, 404);
      // The server refuses the body while it is still arriving: the client sees the 413 or, when the refusal wins the
      // race with its upload (seen under a loaded full run), a reset connection. Both mean refused (acceptance test run).
      const huge = await fetch(`${started.url}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: `{"pad":"${'x'.repeat(2 * 1024 * 1024)}"}` }).then(
        (r) => r.status,
        (error: { cause?: { code?: string } }) => error.cause?.code ?? 'failed',
      );
      assert.ok([413, 'ECONNRESET', 'EPIPE'].includes(huge), `oversized body refused (${String(huge)})`);
    } finally {
      const { stdout, stderr } = await started.kill();
      assert.equal(stdout, '');
      for (const secret of [TOKEN, cluster.password, databaseUrl]) {
        assert.ok(!stderr.includes(secret), 'no secret printed');
      }
      assert.match(stderr, /^a2a-server: listening on 127\.0\.0\.1:\d+\n$/);
    }
  });

  it('starts in team mode with TLS as an ordinary database role, refuses a superuser role, and signs in an invited admin who reads the dashboard and API (D-037 7a–7c)', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'a2a-main-tls-'));
    const app = await createAppDatabase(cluster);
    const databaseUrl = app.url;
    const tls = makeCertificate(scratch);
    const team = { A2A_MODE: 'team', A2A_TLS_CERT: tls.certPath, A2A_TLS_KEY: tls.keyPath };
    // A role exempt from row-level security (the cluster superuser) is refused before anything listens.
    const refused = await startServer({ ...team, A2A_DATABASE_URL: cluster.url(new URL(databaseUrl).pathname.slice(1)) });
    assert.ok(!('url' in refused));
    assert.deepEqual([refused.code, refused.stderr], [1, 'a2a-server: start-up failed (database_role_bypasses_rls)\n']);
    const started = await startServer({ ...team, A2A_DATABASE_URL: databaseUrl });
    try {
      assert.ok('url' in started, JSON.stringify(started));
      const url = started.url.replace('http:', 'https:');
      const host = new URL(url).host;
      const call = (path: string, headers: Record<string, string> = {}, body?: unknown) =>
        new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
          const json = body === undefined ? undefined : JSON.stringify(body);
          const req = request(`${url}${path}`, { ca: tls.cert, method: json === undefined ? 'GET' : 'POST', headers: { ...headers, ...(json === undefined ? {} : { 'content-type': 'application/json', origin: `https://${host}`, 'x-a2a': '1' }) } }, (res) => {
            let text = '';
            res.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
          });
          req.on('error', reject);
          req.end(json);
        });
      assert.equal((await call('/health')).status, 200);
      assert.equal((await call('/v1/sessions', { authorization: `Bearer ${TOKEN}` })).status, 401);
      assert.equal(await count(databaseUrl, 'SELECT count(*)::int AS n FROM schema_migrations'), 12);
      // The built dashboard, on the API's origin, under the strict policy.
      const page = await call('/');
      assert.equal(page.status, 200);
      assert.match(page.body, /<div id="root"><\/div>/);
      assert.match(String(page.headers['content-security-policy']), /script-src 'self'; style-src 'self'/);
      const script = /src="(\/assets\/[^"]+\.js)"/.exec(page.body)?.[1] ?? '';
      assert.equal((await call(script)).headers['content-type'], 'text/javascript; charset=utf-8');
      // First admin: the real admin command, then the invitation link's token, then reads with the cookie only.
      const bootstrap = spawnSync(process.execPath, [ADMIN, 'bootstrap', 'Platform', '--url', `https://${host}`], { env: { ...baseEnv(), A2A_DATABASE_URL: databaseUrl }, encoding: 'utf8', windowsHide: true });
      assert.equal(bootstrap.status, 0, bootstrap.stderr);
      const token = /#invite=([A-Za-z0-9_-]{43})\n$/.exec(bootstrap.stdout)?.[1] ?? '';
      const accepted = await call('/api/v1/auth/accept', {}, { token, login: 'first-admin', display_name: 'First Admin', password: `pw-${randomBytes(12).toString('hex')}` });
      assert.equal(accepted.status, 200, accepted.body);
      const cookie = String(accepted.headers['set-cookie']).split(';')[0] ?? '';
      assert.match(cookie, /^__Host-a2a=[A-Za-z0-9_-]{43}$/);
      assert.deepEqual(JSON.parse((await call('/api/v1/sessions', { cookie })).body), { sessions: [], next_cursor: null });
      assert.equal(JSON.parse((await call('/api/v1/auth/me', { cookie })).body).teams[0].name, 'Platform');
      assert.equal((await call('/api/v1/auth/logout', { cookie }, {})).status, 200);
      assert.equal((await call('/api/v1/sessions', { cookie })).status, 401);
    } finally {
      if ('kill' in started) {
        const { stdout, stderr } = await started.kill();
        assert.equal(stdout, '');
        assert.match(stderr, /^a2a-server: listening on 127\.0\.0\.1:\d+ \(team mode, TLS\)\n$/);
        assert.ok(!stderr.includes(scratch) && !stderr.includes(cluster.password) && !stderr.includes(app.password) && !/invite|__Host|first-admin/.test(stderr), 'no path or secret printed');
      }
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('keeps acknowledged events across a server restart and treats their replay as duplicates', async () => {
    const databaseUrl = await cluster.createDatabase();
    const env = { A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: databaseUrl };
    const batch = Array.from({ length: 50 }, (_, i) => event({ observed_at: new Date(Date.UTC(2026, 11, 19, 10, 0, i)).toISOString() }));

    const first = await startServer(env);
    assert.ok('url' in first, JSON.stringify(first));
    const stored = (await (await ingest(first.url, batch)).json()) as IngestionResponse;
    assert.equal(stored.accepted, 50);
    await first.kill();

    const second = await startServer(env);
    assert.ok('url' in second, JSON.stringify(second));
    try {
      const replay = (await (await ingest(second.url, batch)).json()) as IngestionResponse;
      assert.deepEqual([replay.stored, replay.accepted, replay.duplicates, replay.rejected], [true, 0, 50, 0]);
      const changed = { ...batch[0], event_type: 'session_end' };
      const conflict = (await (await ingest(second.url, [changed, event()])).json()) as IngestionResponse;
      assert.deepEqual(conflict.results.map((r) => r.status), ['rejected', 'accepted']);
    } finally {
      await second.kill();
    }
    assert.equal(await count(databaseUrl, 'SELECT count(*)::int AS n FROM events'), 51);
    assert.equal(await count(databaseUrl, 'SELECT count(*)::int AS n FROM schema_migrations'), 12, 'migrations applied once');
  });

  it('deletes expired activity by itself after starting, using A2A_RETENTION_DAYS', async () => {
    const databaseUrl = await cluster.createDatabase();
    const env = { A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: databaseUrl };
    const first = await startServer(env);
    assert.ok('url' in first, JSON.stringify(first));
    assert.equal((await ingest(first.url, [event(), event()])).status, 200);
    await first.kill();
    await count(databaseUrl, "WITH aged AS (UPDATE events SET received_at = now() - interval '8 days' WHERE event_id = (SELECT min(event_id::text)::uuid FROM events) RETURNING 1) SELECT count(*)::int AS n FROM aged");
    const remaining = async (expected: number) => {
      for (let i = 0; i < 100 && (await count(databaseUrl, 'SELECT count(*)::int AS n FROM events')) !== expected; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      return count(databaseUrl, 'SELECT count(*)::int AS n FROM events');
    };
    for (const [days, expected] of [['30', 2], ['7', 1]] as const) {
      const started = await startServer({ ...env, A2A_RETENTION_DAYS: days });
      assert.ok('url' in started, JSON.stringify(started));
      if (expected === 2) await new Promise((resolve) => setTimeout(resolve, 1000));
      assert.equal(await remaining(expected), expected, `${days} days`);
      assert.match((await started.kill()).stderr, /^a2a-server: listening on 127\.0\.0\.1:\d+\n$/);
    }
  });

  it('refuses to start when the database is unreachable, printing only a fixed code', async () => {
    const port = await freePort();
    const password = randomBytes(12).toString('hex');
    const result = await startServer({ A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: `postgres://a2a:${password}@127.0.0.1:${port}/a2a` });
    assert.ok(!('url' in result), 'must not listen');
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'a2a-server: start-up failed (database_unavailable)\n');
  });

  for (const [name, env, code] of [
    ['without a token', {}, 'missing_dev_token'],
    ['with a non-loopback host', { A2A_DEV_TOKEN: TOKEN, A2A_SERVER_HOST: '0.0.0.0' }, 'non_loopback_host'],
    ['without a database URL', { A2A_DEV_TOKEN: TOKEN }, 'missing_database_url'],
    ['in team mode with the development token', { A2A_MODE: 'team', A2A_DEV_TOKEN: TOKEN, A2A_TRUSTED_PROXY: '10.0.0.1' }, 'dev_token_in_team_mode'],
    ['in team mode without TLS or a proxy', { A2A_MODE: 'team', A2A_DATABASE_URL: 'postgres://a2a@127.0.0.1/a2a' }, 'missing_transport'],
  ] as const) {
    it(`refuses to start ${name}, printing only a fixed code`, async () => {
      const result = await startServer({ ...env });
      assert.ok(!('url' in result), 'must not listen');
      assert.equal(result.code, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, `a2a-server: start-up failed (${code})\n`);
    });
  }
});
