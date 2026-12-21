/**
 * A real reporter (queue, Windows ACLs, IPC) delivering to a real team-mode server over verified TLS (D-037
 * step 7d; F4 and F6 of EXP-4.17): the enroll command, what happens to events recorded before an enrollment, certificate verification, delivery with the saved credential, revocation
 * (events stay queued), re-enrollment while the reporter runs, automatic rotation, and recovery of a secret the
 * server holds that was left in `credential.next` by an interruption.
 */

import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { spawnSync } from 'node:child_process';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { CREDENTIAL_FILE_NAME, NEXT_CREDENTIAL_FILE_NAME } from '../../reporter/src/credential.js';
import { enroll } from '../../reporter/src/enroll-main.js';
import { DELIVERY_FILE_NAME, startReporter, type Reporter } from '../../reporter/src/reporter.js';
import { sendEvent } from '../../reporter/src/reporter-client.js';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { createEnrollmentCode } from '../src/reporter-credentials.js';
import { createAppDatabase } from './support/app-role.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';
import { createTeam, createUser } from './support/team.js';
import { makeCertificate } from './support/tls.js';

const WINDOWS = process.platform === 'win32';
const BASE = mkdtempSync(join(tmpdir(), 'a2a-team-delivery-'));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(condition: () => boolean | Promise<boolean>, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

let cluster: TestCluster;
let pool: pg.Pool;
let admin: pg.Pool;
let app: FastifyInstance;
let url: string;
let teamId: string;
let user: Awaited<ReturnType<typeof createUser>>;
const tls = makeCertificate(BASE);

before(async () => {
  cluster = await createCluster();
  const created = await createAppDatabase(cluster);
  pool = createPool(created.url);
  assert.ok((await migrate(pool)).ok);
  admin = new pg.Pool({ connectionString: cluster.url(new URL(created.url).pathname.slice(1)) });
  teamId = await createTeam(pool, 'Team A');
  user = await createUser(pool, teamId, 'ada');
  app = buildApp({ devToken: undefined, pool, transport: { kind: 'tls', cert: tls.cert, key: tls.key }, web: {} });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(typeof address === 'object' && address !== null);
  url = `https://localhost:${address.port}`;
});
after(async () => {
  await app?.close();
  await admin?.end();
  await cluster?.destroy();
  if (WINDOWS) spawnSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'icacls.exe'), [BASE, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const code = async () => (await createEnrollmentCode(pool, teamId, user.userId, user.userId)).code;
const newRoot = () => mkdtempSync(join(BASE, 'root-'));
const delivery = (root: string) => {
  try {
    return JSON.parse(readFileSync(join(root, 'reporter', DELIVERY_FILE_NAME), 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
};
const credentialOf = (root: string, name = CREDENTIAL_FILE_NAME) => JSON.parse(readFileSync(join(root, 'reporter', name), 'utf8')) as Record<string, string>;
const storedFor = async (reporterId: string) =>
  (await admin.query('SELECT count(*)::int AS n FROM events e JOIN session_reporters s USING (team_id, session_ref) WHERE s.reporter_id = $1', [reporterId])).rows[0].n as number;
const hashOf = (secret: string) => createHash('sha256').update(secret, 'utf8').digest();
async function start(root: string, extra: Record<string, number> = {}): Promise<Reporter> {
  const started = await startReporter({ root, countersFlushMs: 50, delivery: { team: true, pollIntervalMs: 100, baseDelayMs: 50, maxDelayMs: 200, heartbeatIntervalMs: 200, ...extra } });
  assert.ok(started.ok, JSON.stringify(started));
  return started.reporter;
}
const report = (root: string) => sendEvent({ hookEventName: 'UserPromptSubmit', sessionId: randomUUID() }, { root, timeoutMs: 5_000 });

describe('enroll command', { skip: !WINDOWS }, () => {
  it('verifies the certificate, refuses bad codes, and saves an owner-only credential without printing secrets', async () => {
    const root = newRoot();
    const c = await code();
    const untrusted = await enroll([url, c, '--root', root]);
    assert.deepEqual([untrusted.code, untrusted.line], [1, 'a2a-enroll: failed (certificate_not_trusted: pass the server’s CA with --ca)\n']);
    assert.equal(existsSync(join(root, 'reporter', NEXT_CREDENTIAL_FILE_NAME)), false, 'nothing left behind');
    assert.equal((await enroll([url.replace('https', 'http'), c, '--root', root])).code, 2, 'https only');
    assert.equal((await enroll([url, randomBytes(16).toString('base64url'), '--ca', tls.certPath, '--root', root])).line, 'a2a-enroll: refused (invalid_enrollment_code)\n');
    const ok = await enroll([url, c, '--label', 'laptop', '--ca', tls.certPath, '--root', root]);
    assert.equal(ok.code, 0, ok.line);
    assert.ok(!ok.line.includes(c) && !ok.line.includes(root));
    const saved = credentialOf(root);
    assert.ok(!ok.line.includes(saved['secret'] ?? '\0'));
    assert.deepEqual([saved['server_url'], saved['label'], saved['ca']?.startsWith('-----BEGIN CERTIFICATE-----')], [url, 'laptop', true]);
    const row = (await admin.query('SELECT secret_hash, label FROM reporter_credentials WHERE reporter_id = $1', [saved['reporter_id']])).rows[0];
    assert.deepEqual([row.secret_hash, row.label], [hashOf(saved['secret'] ?? ''), 'laptop']);
    assert.equal((await enroll([url, c, '--ca', tls.certPath, '--root', root])).line, 'a2a-enroll: refused (invalid_enrollment_code)\n', 'single use');
    assert.deepEqual(credentialOf(root), saved, 'a refused enrollment keeps the credential');
  });
});

describe('team delivery', { skip: !WINDOWS }, () => {
  it('delivers with the credential, keeps events queued while revoked, and resumes after re-enrollment without a restart', async () => {
    const root = newRoot();
    const reporter = await start(root);
    try {
      const total = async () => (await admin.query('SELECT count(*)::int AS n FROM events')).rows[0].n as number;
      const before = await total();
      assert.ok((await report(root)).ok);
      await sleep(400);
      assert.equal(delivery(root)['credential'], 'not_enrolled');
      assert.equal(await total(), before, 'nothing sent before enrollment');
      assert.equal((await enroll([url, await code(), '--ca', tls.certPath, '--keep-queued', '--root', root])).code, 0);
      const reporterId = credentialOf(root)['reporter_id'] ?? '';
      await waitFor(async () => (await storedFor(reporterId)) === 1, 'the queued event delivered after enrollment');
      await waitFor(() => delivery(root)['credential'] === 'enrolled', 'credential accepted');
      await waitFor(async () => ((await admin.query('SELECT 1 FROM reporters WHERE reporter_id = $1 AND team_id = $2', [reporterId, teamId])).rowCount ?? 0) === 1, 'heartbeat contact');

      await admin.query('UPDATE reporter_credentials SET revoked_at = now() WHERE reporter_id = $1', [reporterId]);
      assert.ok((await report(root)).ok);
      assert.ok((await report(root)).ok);
      await waitFor(() => delivery(root)['credential'] === 'refused', 'refusal noticed');
      await sleep(300);
      assert.equal(await storedFor(reporterId), 1, 'nothing delivered while revoked');
      assert.equal((reporter.deliveryStats()?.failures.unauthorized ?? 0) > 0, true);

      assert.equal((await enroll([url, await code(), '--ca', tls.certPath, '--root', root])).code, 0, 're-enrollment of the same installation');
      await waitFor(async () => (await storedFor(reporterId)) === 3, 'queued events delivered after re-enrollment');
      await waitFor(() => delivery(root)['credential'] === 'enrolled', 'accepted again');
    } finally {
      await reporter.close();
    }
  });

  it('deletes events recorded before joining a team, or for another team, unless told to keep them', async () => {
    const root = newRoot();
    let reporter = await start(root);
    let asked = 0;
    const answer = (keep: boolean) => async () => (asked++, keep);
    const eventsIn = async (team: string) => (await admin.query('SELECT count(*)::int AS n FROM events WHERE team_id = $1', [team])).rows[0].n as number;
    try {
      const inA = await eventsIn(teamId);
      assert.ok((await report(root)).ok);
      await sleep(20);
      assert.equal((await enroll([url, await code(), '--ca', tls.certPath, '--root', root], process.env, process.platform, answer(false))).code, 0);
      assert.equal(asked, 1);
      await waitFor(() => reporter.deliveryStats()?.discarded === 1, 'the earlier event deleted');
      assert.ok((await report(root)).ok);
      await waitFor(async () => (await eventsIn(teamId)) === inA + 1, 'only the later event delivered');
      const reporterId = credentialOf(root)['reporter_id'] ?? '';

      // Same user and team: nothing is asked or lost.
      await admin.query('UPDATE reporter_credentials SET revoked_at = now() WHERE reporter_id = $1', [reporterId]);
      assert.ok((await report(root)).ok);
      await waitFor(() => delivery(root)['credential'] === 'refused', 'refusal noticed');
      assert.equal((await enroll([url, await code(), '--ca', tls.certPath, '--root', root], process.env, process.platform, answer(false))).code, 0);
      assert.equal(asked, 1);
      await waitFor(async () => (await eventsIn(teamId)) === inA + 2, 'queued event delivered');

      // Another team: what is left over from the first never reaches it.
      await admin.query('UPDATE reporter_credentials SET revoked_at = now() WHERE reporter_id = $1', [reporterId]);
      assert.ok((await report(root)).ok);
      await waitFor(() => delivery(root)['credential'] === 'refused', 'refusal noticed');
      await reporter.close();
      const other = await createTeam(pool, 'Team B');
      const bob = await createUser(pool, other, `bob-${randomBytes(3).toString('hex')}`);
      const next = (await createEnrollmentCode(pool, other, bob.userId, bob.userId)).code;
      assert.equal((await enroll([url, next, '--ca', tls.certPath, '--root', root], process.env, process.platform, answer(false))).code, 0);
      assert.equal(asked, 2);
      reporter = await start(root);
      assert.ok((await report(root)).ok);
      await waitFor(async () => (await eventsIn(other)) === 1 && reporter.deliveryStats()?.discarded === 1, 'only the new event in the new team');
      assert.equal(await eventsIn(teamId), inA + 2);
    } finally {
      await reporter.close();
    }
  });

  it('holds, but does not delete, earlier events until the server has accepted the credential', async () => {
    const root = newRoot();
    assert.equal((await enroll([url, await code(), '--ca', tls.certPath, '--root', root])).code, 0);
    const saved = credentialOf(root);
    await admin.query('UPDATE reporter_credentials SET revoked_at = now() WHERE reporter_id = $1', [saved['reporter_id']]);
    writeFileSync(join(root, 'reporter', CREDENTIAL_FILE_NAME), `${JSON.stringify({ ...saved, deliver_from: '2999-01-01T00:00:00.000Z' })}\n`);
    const reporter = await start(root);
    try {
      assert.ok((await report(root)).ok);
      await waitFor(() => delivery(root)['credential'] === 'refused', 'refusal noticed');
      await sleep(300);
      assert.equal(reporter.deliveryStats()?.discarded, 0);
      await admin.query('UPDATE reporter_credentials SET revoked_at = NULL WHERE reporter_id = $1', [saved['reporter_id']]);
      await waitFor(() => reporter.deliveryStats()?.discarded === 1, 'deleted once accepted');
      assert.equal(await storedFor(saved['reporter_id'] ?? ''), 0);
    } finally {
      await reporter.close();
    }
  });

  it('keeps a secret the server may hold when the answer to the enrollment is lost', async () => {
    const root = newRoot();
    // A TLS relay that passes the request on and drops the enrollment's answer.
    const relay = createServer({ cert: tls.cert, key: tls.key }, (request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', async () => {
        const answer = await app.inject({ method: 'POST', url: request.url ?? '', headers: { host: 'localhost', 'content-type': 'application/json' }, payload: Buffer.concat(chunks) });
        if (request.url === '/v1/reporter/enroll') request.socket.destroy();
        else response.writeHead(answer.statusCode, { 'content-type': 'application/json' }).end(answer.body);
      });
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    const address = relay.address();
    assert.ok(typeof address === 'object' && address !== null);
    try {
      const result = await enroll([`https://localhost:${address.port}`, await code(), '--ca', tls.certPath, '--root', root]);
      assert.deepEqual([result.code, result.line.startsWith('a2a-enroll: no answer: ')], [1, true], result.line);
    } finally {
      relay.close();
    }
    const pending = credentialOf(root, NEXT_CREDENTIAL_FILE_NAME);
    const row = (await admin.query('SELECT secret_hash FROM reporter_credentials WHERE reporter_id = $1', [pending['reporter_id']])).rows[0];
    assert.deepEqual(row.secret_hash, hashOf(pending['secret'] ?? ''), 'the kept secret is the one the server accepted');
  });

  it('rotates its secret automatically and keeps delivering', async () => {
    const root = newRoot();
    assert.equal((await enroll([url, await code(), '--ca', tls.certPath, '--root', root])).code, 0);
    const before = credentialOf(root);
    const reporter = await start(root, { rotateAfterMs: 1, rotationCheckMs: 300 });
    try {
      assert.ok((await report(root)).ok);
      await waitFor(() => credentialOf(root)['secret'] !== before['secret'], 'rotation', 30_000);
      await waitFor(() => !existsSync(join(root, 'reporter', NEXT_CREDENTIAL_FILE_NAME)), 'rotation completed');
      const row = (await admin.query('SELECT secret_hash, previous_hash FROM reporter_credentials WHERE reporter_id = $1', [before['reporter_id']])).rows[0];
      assert.deepEqual(row.secret_hash, hashOf(credentialOf(root)['secret'] ?? ''));
      assert.ok((await report(root)).ok);
      await waitFor(async () => (await storedFor(before['reporter_id'] ?? '')) === 2, 'delivery after rotation');
    } finally {
      await reporter.close();
    }
  });

  it('recovers a secret the server holds from credential.next when the saved one is refused', async () => {
    const root = newRoot();
    assert.equal((await enroll([url, await code(), '--ca', tls.certPath, '--root', root])).code, 0);
    const good = credentialOf(root);
    // As if a rotation was interrupted after the server accepted it: the server knows `good`; `credential` is stale.
    writeFileSync(join(root, 'reporter', NEXT_CREDENTIAL_FILE_NAME), `${JSON.stringify({ credential_version: 1, ...good })}\n`);
    writeFileSync(join(root, 'reporter', CREDENTIAL_FILE_NAME), `${JSON.stringify({ credential_version: 1, ...good, secret: randomBytes(32).toString('base64url') })}\n`);
    const reporter = await start(root);
    try {
      assert.ok((await report(root)).ok);
      await waitFor(async () => (await storedFor(good['reporter_id'] ?? '')) === 1, 'delivered with the pending secret');
      await waitFor(() => !existsSync(join(root, 'reporter', NEXT_CREDENTIAL_FILE_NAME)), 'pending secret promoted');
      assert.equal(credentialOf(root)['secret'], good['secret']);
    } finally {
      await reporter.close();
    }
  });
});
