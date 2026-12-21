/**
 * Team mode configuration and transports (D-037 step 7a): fail-closed configuration, TLS in the server, a
 * trusted reverse proxy, HSTS, and no authenticated access before credentials exist.
 */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import type pg from 'pg';

import { buildApp } from '../src/app.js';
import { isPrivateHost, loadConfig, type ReadText } from '../src/config.js';
import { makeCertificate } from './support/tls.js';

const scratch = mkdtempSync(join(tmpdir(), 'a2a-team-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const one = makeCertificate(scratch, 'one');
const two = makeCertificate(scratch, 'two');
const DB = `postgres://a2a:${randomBytes(12).toString('hex')}@db.internal:5432/a2a`;
const TOKEN = randomBytes(24).toString('hex');

/** Files the configuration may read, by path; anything else is unreadable. */
const files = (entries: Record<string, string>): ReadText => (path) => entries[path];
const disk = files({ [one.certPath]: one.cert, [one.keyPath]: one.key, [two.keyPath]: two.key, 'C:\\secrets\\db-url': `${DB}\r\n` });
const TLS = { A2A_MODE: 'team', A2A_TLS_CERT: one.certPath, A2A_TLS_KEY: one.keyPath, A2A_DATABASE_URL: DB };
const PROXY = { A2A_MODE: 'team', A2A_TRUSTED_PROXY: '10.0.0.1', A2A_SERVER_HOST: '10.0.0.5', A2A_DATABASE_URL: DB };

describe('team mode configuration', () => {
  it('accepts TLS in the server and a trusted proxy on a private address', () => {
    const tls = loadConfig(TLS, disk);
    assert.ok(tls.ok);
    assert.deepEqual([tls.config.mode, tls.config.devToken, tls.config.transport.kind], ['team', undefined, 'tls']);
    assert.ok(loadConfig({ ...TLS, A2A_SERVER_HOST: '0.0.0.0' }, disk).ok, 'TLS may listen on every interface');
    const proxy = loadConfig(PROXY, disk);
    assert.ok(proxy.ok);
    assert.deepEqual(proxy.config.transport, { kind: 'proxy', proxy: '10.0.0.1' });
    for (const host of ['127.0.0.1', '::1', 'localhost', '172.16.0.2', '172.31.255.1', '192.168.1.4', 'fd12::4']) {
      assert.ok(loadConfig({ ...PROXY, A2A_SERVER_HOST: host }, disk).ok, host);
    }
  });

  it('reads the database URL from a file, without its line ending', () => {
    const result = loadConfig({ ...TLS, A2A_DATABASE_URL: undefined, A2A_DATABASE_URL_FILE: 'C:\\secrets\\db-url' }, disk);
    assert.ok(result.ok);
    assert.equal(result.config.databaseUrl, DB);
  });

  const failures: [string, Record<string, string | undefined>, string][] = [
    ['an unknown mode', { ...TLS, A2A_MODE: 'production' }, 'invalid_mode'],
    ['the development token in team mode', { ...TLS, A2A_DEV_TOKEN: TOKEN }, 'dev_token_in_team_mode'],
    ['an empty development token in team mode', { ...TLS, A2A_DEV_TOKEN: '' }, 'dev_token_in_team_mode'],
    ['team mode without a transport', { A2A_MODE: 'team', A2A_DATABASE_URL: DB }, 'missing_transport'],
    ['both transports', { ...TLS, A2A_TRUSTED_PROXY: '10.0.0.1' }, 'conflicting_transport'],
    ['a certificate without a key', { ...TLS, A2A_TLS_KEY: undefined }, 'incomplete_tls'],
    ['a relative certificate path', { ...TLS, A2A_TLS_CERT: 'one.crt' }, 'incomplete_tls'],
    ['an unreadable key', { ...TLS, A2A_TLS_KEY: join(scratch, 'absent.key') }, 'unreadable_tls'],
    ['a key that does not match the certificate', { ...TLS, A2A_TLS_KEY: two.keyPath }, 'invalid_tls'],
    ['a host name instead of an address', { ...TLS, A2A_SERVER_HOST: 'a2a.example.com' }, 'invalid_host'],
    ['a public address behind the proxy', { ...PROXY, A2A_SERVER_HOST: '203.0.113.7' }, 'public_host_behind_proxy'],
    ['every interface behind the proxy', { ...PROXY, A2A_SERVER_HOST: '0.0.0.0' }, 'public_host_behind_proxy'],
    ['an address just outside 172.16/12', { ...PROXY, A2A_SERVER_HOST: '172.32.0.1' }, 'public_host_behind_proxy'],
    ['a proxy name instead of an address', { ...PROXY, A2A_TRUSTED_PROXY: 'proxy.internal' }, 'invalid_trusted_proxy'],
    ['the unspecified proxy address', { ...PROXY, A2A_TRUSTED_PROXY: '0.0.0.0' }, 'invalid_trusted_proxy'],
    ['TLS settings in development mode', { A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: DB, A2A_TLS_CERT: one.certPath }, 'team_setting_in_development'],
    ['a trusted proxy in development mode', { A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: DB, A2A_TRUSTED_PROXY: '10.0.0.1' }, 'team_setting_in_development'],
    ['both database URL settings', { ...TLS, A2A_DATABASE_URL_FILE: 'C:\\secrets\\db-url' }, 'conflicting_database_url'],
    ['an unreadable database URL file', { ...TLS, A2A_DATABASE_URL: undefined, A2A_DATABASE_URL_FILE: 'C:\\absent' }, 'unreadable_database_url_file'],
    ['a relative database URL file', { ...TLS, A2A_DATABASE_URL: undefined, A2A_DATABASE_URL_FILE: 'db-url' }, 'unreadable_database_url_file'],
  ];
  for (const [name, env, code] of failures) {
    it(`refuses ${name} (${code})`, () => {
      assert.deepEqual(loadConfig(env, disk), { ok: false, code });
    });
  }

  it('classifies private hosts', () => {
    assert.deepEqual(['10.1.2.3', '8.8.8.8', '192.169.0.1', 'fe80::1', 'fc00::1', '::'].map(isPrivateHost), [true, false, false, false, true, false]);
  });
});

/** The app never touches the database for these routes; a pool stub keeps the tests offline. */
const pool = { end: async () => {}, query: async () => { throw new Error('no database in this test'); } } as unknown as pg.Pool;

function get(url: string, options: { ca?: string; maxVersion?: 'TLSv1.1'; headers?: Record<string, string> } = {}): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const send = url.startsWith('https:') ? httpsRequest : httpRequest;
    const req = send(url, { ...(options.ca === undefined ? {} : { ca: options.ca }), ...(options.maxVersion === undefined ? {} : { maxVersion: options.maxVersion }), headers: options.headers ?? {} }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('TLS in the server (real listener)', () => {
  it('serves HTTPS with HSTS, refuses plain HTTP and TLS below 1.2, and authenticates nothing yet', async () => {
    const app = buildApp({ devToken: undefined, pool, transport: { kind: 'tls', cert: one.cert, key: one.key } });
    try {
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      assert.ok(typeof address === 'object' && address !== null);
      const base = `https://127.0.0.1:${address.port}`;
      const health = await get(`${base}/health`, { ca: one.cert });
      assert.equal(health.status, 200);
      assert.equal(health.headers['strict-transport-security'], 'max-age=31536000');
      await assert.rejects(get(`${base}/health`), /self-signed|unable to verify|SELF_SIGNED/i, 'certificate verified, not trusted blindly');
      await assert.rejects(get(`${base}/health`, { ca: one.cert, maxVersion: 'TLSv1.1' }), (error: Error & { code?: string }) => /PROTOCOL|VERSION/i.test(`${error.code} ${error.message}`), 'TLS 1.1 refused');
      await assert.rejects(get(`http://127.0.0.1:${address.port}/health`), (error: Error & { code?: string }) => /ECONNRESET|socket hang up|HPE_/i.test(`${error.code} ${error.message}`), 'plain HTTP refused');
      for (const path of ['/v1/sessions', `/v1/sessions/${'a'.repeat(64)}`]) {
        const denied = await get(`${base}${path}`, { ca: one.cert, headers: { authorization: `Bearer ${TOKEN}` } });
        assert.deepEqual([denied.status, denied.body], [401, '{"error":"unauthorized"}'], path);
      }
    } finally {
      await app.close();
    }
  });
});

describe('behind a trusted proxy', () => {
  const app = buildApp({ devToken: undefined, pool, transport: { kind: 'proxy', proxy: '127.0.0.1' } });
  after(() => app.close());
  const inject = (remoteAddress: string, headers: Record<string, string> = {}, url = '/health') => app.inject({ method: 'GET', url, remoteAddress, headers });

  it('answers only the proxy, and only for requests it received over HTTPS', async () => {
    const stranger = await inject('127.0.0.2', { 'x-forwarded-proto': 'https' });
    assert.deepEqual([stranger.statusCode, stranger.body], [403, '{"error":"untrusted_peer"}']);
    const spoofed = await inject('10.9.9.9', { 'x-forwarded-for': '127.0.0.1', 'x-forwarded-proto': 'https' });
    assert.equal(spoofed.statusCode, 403, 'a forwarded header does not make a stranger the proxy');
    const plain = await inject('127.0.0.1');
    assert.deepEqual([plain.statusCode, plain.body], [403, '{"error":"insecure_transport"}']);
    const downgraded = await inject('127.0.0.1', { 'x-forwarded-proto': 'http' });
    assert.equal(downgraded.statusCode, 403);
    const ok = await inject('::ffff:127.0.0.1', { 'x-forwarded-proto': 'https' });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.headers['strict-transport-security'], 'max-age=31536000');
    const denied = await inject('127.0.0.1', { 'x-forwarded-proto': 'https', authorization: `Bearer ${TOKEN}` }, '/v1/sessions');
    assert.equal(denied.statusCode, 401);
  });
});

describe('development mode is unchanged', () => {
  it('sends no HSTS over plain loopback HTTP', async () => {
    const app = buildApp({ devToken: TOKEN, pool });
    try {
      const response = await app.inject({ method: 'GET', url: '/health' });
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['strict-transport-security'], undefined);
    } finally {
      await app.close();
    }
  });
});
