import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';

import { DEFAULT_HOST, DEFAULT_PORT, loadConfig } from '../src/config.js';

const TOKEN = randomBytes(24).toString('hex');
const DB = `postgres://a2a:${randomBytes(12).toString('hex')}@db.internal:5432/a2a`;

describe('loadConfig', () => {
  it('binds to 127.0.0.1:8787 by default', () => {
    assert.deepEqual(loadConfig({ A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: DB }), {
      ok: true,
      config: { mode: 'development', host: DEFAULT_HOST, port: DEFAULT_PORT, devToken: TOKEN, databaseUrl: DB, retentionDays: 30, transport: { kind: 'plain' } },
    });
    assert.equal(DEFAULT_HOST, '127.0.0.1');
  });

  it('accepts the loopback hosts and valid ports', () => {
    for (const host of ['127.0.0.1', '::1', 'localhost']) {
      assert.ok(loadConfig({ A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: DB, A2A_SERVER_HOST: host }).ok, host);
    }
    for (const port of ['0', '1', '65535']) {
      assert.ok(loadConfig({ A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: DB, A2A_SERVER_PORT: port }).ok, port);
    }
  });

  it('accepts postgres:// and postgresql:// URLs, with or without a password or query options', () => {
    for (const url of ['postgresql://a2a@localhost/a2a', 'postgres://a2a:pw@127.0.0.1:5433/a2a?sslmode=require', 'postgres://[::1]/a2a']) {
      assert.ok(loadConfig({ A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: url }).ok, url);
    }
  });

  it('accepts a retention period of 1 to 3650 days', () => {
    for (const days of [1, 90, 3650]) {
      const result = loadConfig({ A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: DB, A2A_RETENTION_DAYS: String(days) });
      assert.equal(result.ok && result.config.retentionDays, days);
    }
  });

  const failures: [string, Record<string, string>, string][] = [
    ['no token', {}, 'missing_dev_token'],
    ['an empty token', { A2A_DEV_TOKEN: '' }, 'missing_dev_token'],
    ['a short token', { A2A_DEV_TOKEN: 'x'.repeat(31) }, 'invalid_dev_token'],
    ['a token with a space', { A2A_DEV_TOKEN: `${TOKEN} x` }, 'invalid_dev_token'],
    ['a token with non-ASCII characters', { A2A_DEV_TOKEN: `${TOKEN}é` }, 'invalid_dev_token'],
    ['an overlong token', { A2A_DEV_TOKEN: 'x'.repeat(513) }, 'invalid_dev_token'],
    ['all interfaces', { A2A_DEV_TOKEN: TOKEN, A2A_SERVER_HOST: '0.0.0.0' }, 'non_loopback_host'],
    ['all IPv6 interfaces', { A2A_DEV_TOKEN: TOKEN, A2A_SERVER_HOST: '::' }, 'non_loopback_host'],
    ['a LAN address', { A2A_DEV_TOKEN: TOKEN, A2A_SERVER_HOST: '192.168.1.10' }, 'non_loopback_host'],
    ['another 127/8 spelling', { A2A_DEV_TOKEN: TOKEN, A2A_SERVER_HOST: '127.1' }, 'non_loopback_host'],
    ['a negative port', { A2A_DEV_TOKEN: TOKEN, A2A_SERVER_PORT: '-1' }, 'invalid_port'],
    ['a port too high', { A2A_DEV_TOKEN: TOKEN, A2A_SERVER_PORT: '65536' }, 'invalid_port'],
    ['a non-numeric port', { A2A_DEV_TOKEN: TOKEN, A2A_SERVER_PORT: '80a' }, 'invalid_port'],
    ...['', '0', '-1', '030', '1.5', '30d', '3651', 'forever'].map((days): [string, Record<string, string>, string] => [`retention of "${days}" days`, { A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: DB, A2A_RETENTION_DAYS: days }, 'invalid_retention_days']),
    ['no database URL', { A2A_DEV_TOKEN: TOKEN }, 'missing_database_url'],
    ['an empty database URL', { A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: '' }, 'missing_database_url'],
    ['a database URL that is not a URL', { A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: `host=db password=${TOKEN}` }, 'invalid_database_url'],
    ['a non-PostgreSQL scheme', { A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: DB.replace('postgres:', 'http:') }, 'invalid_database_url'],
    ['a database URL without a database name', { A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: DB.replace(/\/a2a$/, '/') }, 'invalid_database_url'],
    ['a database URL without a host', { A2A_DEV_TOKEN: TOKEN, A2A_DATABASE_URL: 'postgres:///a2a' }, 'invalid_database_url'],
  ];
  for (const [name, env, code] of failures) {
    it(`refuses ${name} (${code}) without echoing values`, () => {
      const result = loadConfig(env);
      assert.deepEqual(result, { ok: false, code });
    });
  }
});
