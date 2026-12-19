import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../src/main.js', import.meta.url));
const TOKEN = randomBytes(24).toString('hex');

interface Started {
  readonly url: string;
  readonly stop: () => Promise<{ code: number | null; stdout: string; stderr: string }>;
}

/** Runs the real server process and waits for its listening line. */
function startServer(env: Record<string, string>): Promise<Started | { exit: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, [MAIN], { env: { ...process.env, A2A_SERVER_PORT: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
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
          stop: async () => {
            child.kill();
            return { code: await exited, stdout, stderr };
          },
        });
      }
    });
    void exited.then((exit) => resolve({ exit, stdout, stderr }));
  });
}

describe('server process (real listener on loopback)', () => {
  it('listens on 127.0.0.1 by default and serves health and authenticated ingestion over HTTP', async () => {
    const started = await startServer({ A2A_DEV_TOKEN: TOKEN });
    assert.ok('url' in started, JSON.stringify(started));
    assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    try {
      const health = await fetch(`${started.url}/health`);
      assert.equal(health.status, 200);
      const event = { schema_version: 1, event_id: randomUUID(), provider: 'claude-code', session_ref: randomBytes(32).toString('hex'), event_type: 'agent_stop', observed_at: new Date().toISOString() };
      const ok = await fetch(`${started.url}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ events: [event] }) });
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { stored: false, accepted: 1, rejected: 0, results: [{ index: 0, status: 'accepted', event_id: event.event_id }] });
      const denied = await fetch(`${started.url}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(denied.status, 401);
      // Bad requests must not produce any output either (no logger, no error printing).
      const SECRET = randomBytes(16).toString('hex');
      const malformed = await fetch(`${started.url}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: `{"events":[${SECRET}` });
      assert.equal(malformed.status, 400);
      assert.equal((await fetch(`${started.url}/${SECRET}`)).status, 404);
      const huge = await fetch(`${started.url}/v1/events`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: `{"pad":"${'x'.repeat(2 * 1024 * 1024)}"}` });
      assert.equal(huge.status, 413);
    } finally {
      const { stdout, stderr } = await started.stop();
      assert.equal(stdout, '');
      assert.ok(!stderr.includes(TOKEN), 'token never printed');
      assert.match(stderr, /^a2a-server: listening on 127\.0\.0\.1:\d+\n$/);
    }
  });

  for (const [name, env, code] of [
    ['without a token', {}, 'missing_dev_token'],
    ['with a non-loopback host', { A2A_DEV_TOKEN: TOKEN, A2A_SERVER_HOST: '0.0.0.0' }, 'non_loopback_host'],
  ] as const) {
    it(`refuses to start ${name}, printing only a fixed code`, async () => {
      const env2: Record<string, string> = { ...env };
      const base = { ...process.env };
      delete base['A2A_DEV_TOKEN'];
      const child = spawn(process.execPath, [MAIN], { env: { ...base, ...env2 }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let stderr = '';
      let stdout = '';
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
      const exit = await new Promise<number | null>((resolve) => child.on('close', resolve));
      assert.equal(exit, 1);
      assert.equal(stdout, '');
      assert.equal(stderr, `a2a-server: start-up failed (${code})\n`);
    });
  }
});
