/**
 * Real server process tests (Stages 2.1 and 2.2): loopback listener, migrations at start-up, persistence across
 * server restarts and start-up failures, against an isolated PostgreSQL cluster.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import type { IngestionResponse } from '../src/app.js';
import { event } from './support/fixtures.js';
import { createCluster, freePort, type TestCluster } from './support/pg-cluster.js';

const MAIN = fileURLToPath(new URL('../src/main.js', import.meta.url));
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
      const huge = await fetch(`${started.url}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: `{"pad":"${'x'.repeat(2 * 1024 * 1024)}"}` });
      assert.equal(huge.status, 413);
    } finally {
      const { stdout, stderr } = await started.kill();
      assert.equal(stdout, '');
      for (const secret of [TOKEN, cluster.password, databaseUrl]) {
        assert.ok(!stderr.includes(secret), 'no secret printed');
      }
      assert.match(stderr, /^a2a-server: listening on 127\.0\.0\.1:\d+\n$/);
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
    assert.equal(await count(databaseUrl, 'SELECT count(*)::int AS n FROM schema_migrations'), 1, 'migrations applied once');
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
