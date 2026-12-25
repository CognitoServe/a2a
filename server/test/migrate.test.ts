/** Versioned SQL migration tests (Stage 2.2) against a real, isolated PostgreSQL cluster. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import pg from 'pg';

import { createPool } from '../src/db.js';
import { DEFAULT_MIGRATIONS_DIR, migrate } from '../src/migrate.js';
import { createCluster, freePort, type TestCluster } from './support/pg-cluster.js';

let cluster: TestCluster;
let scratch: string;
const FIRST = new URL('0001_create_events.sql', DEFAULT_MIGRATIONS_DIR);

before(async () => {
  cluster = await createCluster();
  scratch = await mkdtemp(join(tmpdir(), 'a2a-migrations-'));
});

after(async () => {
  await cluster?.destroy();
  await rm(scratch, { recursive: true, force: true });
});

/** A migrations directory holding the given files. */
async function dir(files: Record<string, string>): Promise<URL> {
  const path = await mkdtemp(join(scratch, 'm-'));
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(path, name), content);
  }
  return pathToFileURL(`${path}/`);
}

async function withPool<T>(url: string, run: (pool: pg.Pool) => Promise<T>): Promise<T> {
  // The maintenance pool, as main.ts uses for migrations: under a loaded full run, a server waiting for the migration
  // lock outlasted the request pool's 5 s statement timeout (acceptance test BUG-09).
  const pool = createPool(url, 'maintenance');
  try {
    return await run(pool);
  } finally {
    await pool.end();
  }
}

async function rows(url: string, sql: string): Promise<Record<string, unknown>[]> {
  return withPool(url, async (pool) => (await pool.query(sql)).rows);
}

describe('migrate', () => {
  it('applies the bundled migrations to an empty database once, recording version and checksum', async () => {
    const url = await cluster.createDatabase();
    assert.deepEqual(await withPool(url, migrate), { ok: true, applied: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] });
    assert.deepEqual(await withPool(url, migrate), { ok: true, applied: [] });
    const recorded = await rows(url, 'SELECT version, name, length(checksum) AS n FROM schema_migrations');
    assert.deepEqual(recorded, [
      { version: 1, name: 'create_events', n: 64 },
      { version: 2, name: 'reporter_contact', n: 64 },
      { version: 3, name: 'session_index', n: 64 },
      { version: 4, name: 'teams', n: 64 },
      { version: 5, name: 'accounts', n: 64 },
      { version: 6, name: 'reporter_credentials', n: 64 },
      { version: 7, name: 'sharing_audit', n: 64 },
      { version: 8, name: 'labels', n: 64 },
      { version: 9, name: 'last_event_type', n: 64 },
      { version: 10, name: 'level1', n: 64 },
      { version: 11, name: 'integrations', n: 64 },
      { version: 12, name: 'accounts_workspaces', n: 64 },
      { version: 13, name: 'antigravity', n: 64 },
      { version: 14, name: 'team_space', n: 64 },
      { version: 15, name: 'known_browsers', n: 64 },
    ]);
    assert.equal((await rows(url, "SELECT to_regclass('events') IS NOT NULL AS t"))[0]?.['t'], true);
  });

  it('applies each migration exactly once when several servers start at the same time', async () => {
    const url = await cluster.createDatabase();
    const results = await Promise.all(Array.from({ length: 5 }, () => withPool(url, migrate)));
    assert.ok(results.every((r) => r.ok));
    assert.deepEqual(results.flatMap((r) => (r.ok ? r.applied : [])), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    assert.deepEqual(await rows(url, 'SELECT count(*)::int AS n FROM schema_migrations'), [{ n: 15 }]);
  });

  it('accepts the same migration with CRLF line endings (Windows checkout)', async () => {
    const url = await cluster.createDatabase();
    await withPool(url, async (pool) => migrate(pool, await dir({ '0001_create_events.sql': await readFile(FIRST, 'utf8') })));
    const crlf = (await readFile(FIRST, 'utf8')).replace(/\r?\n/g, '\r\n');
    assert.deepEqual(await withPool(url, (pool) => dir({ '0001_create_events.sql': crlf }).then((d) => migrate(pool, d))), { ok: true, applied: [] });
  });

  it('refuses to run when an applied migration was changed or removed', async () => {
    const url = await cluster.createDatabase();
    await withPool(url, migrate);
    const changed = `${await readFile(FIRST, 'utf8')}\n-- edited\n`;
    const next = 'CREATE TABLE should_not_exist (x int);';
    for (const files of [{ '0001_create_events.sql': changed, '0002_next.sql': next }, { '0002_next.sql': next }]) {
      assert.deepEqual(await withPool(url, async (pool) => migrate(pool, await dir(files))), { ok: false, code: 'migration_mismatch' });
    }
    assert.equal((await rows(url, "SELECT to_regclass('should_not_exist') IS NULL AS t"))[0]?.['t'], true, 'nothing applied');
  });

  it('rolls back a failing migration entirely, keeping earlier ones', async () => {
    const url = await cluster.createDatabase();
    const first = await readFile(FIRST, 'utf8');
    const bad = 'CREATE TABLE partial (x int);\nSELECT this is not sql;';
    const result = await withPool(url, async (pool) => migrate(pool, await dir({ '0001_create_events.sql': first, '0002_bad.sql': bad })));
    assert.deepEqual(result, { ok: false, code: 'migration_failed' });
    assert.deepEqual(await rows(url, 'SELECT version FROM schema_migrations'), [{ version: 1 }]);
    assert.equal((await rows(url, "SELECT to_regclass('partial') IS NULL AS t"))[0]?.['t'], true);
    // The lock was released: a later run with a fixed migration proceeds.
    const fixed = await withPool(url, async (pool) => migrate(pool, await dir({ '0001_create_events.sql': first, '0002_bad.sql': 'CREATE TABLE partial (x int);' })));
    assert.deepEqual(fixed, { ok: true, applied: [2] });
  });

  it('reports an unreachable database with a fixed code', async () => {
    const url = `postgres://a2a:${randomBytes(8).toString('hex')}@127.0.0.1:${await freePort()}/a2a`;
    assert.deepEqual(await withPool(url, migrate), { ok: false, code: 'database_unavailable' });
  });
});
