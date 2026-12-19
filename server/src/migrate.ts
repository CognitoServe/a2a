/**
 * Versioned SQL migrations (Stage 2.2).
 *
 * Migrations are the files `NNNN_<name>.sql` in `server/migrations/`, applied in version order, each in its own
 * transaction together with its row in `schema_migrations` (version, name, SHA-256 checksum). A
 * session-level advisory lock serializes concurrent runs (several server processes starting at once).
 *
 * The run is refused, before anything is applied, if an applied migration's file is missing or its content
 * changed (`migration_mismatch`). Checksums are taken over the file with CRLF line endings converted to LF,
 * so a Windows checkout and a Unix checkout of the same file agree. Errors carry fixed codes only.
 */

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

import type pg from 'pg';

/** `server/migrations/`, relative to the compiled `dist/server/src/migrate.js`. */
export const DEFAULT_MIGRATIONS_DIR = new URL('../../../migrations/', import.meta.url);

/** Arbitrary constant key for `pg_advisory_lock`, unique to A2A migrations. */
const LOCK_KEY = 4_216_380_221;
const FILE = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export type MigrationErrorCode = 'migration_mismatch' | 'migration_failed' | 'database_unavailable';

export type MigrationResult = { readonly ok: true; readonly applied: readonly number[] } | { readonly ok: false; readonly code: MigrationErrorCode };

interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

async function loadMigrations(dir: URL): Promise<Migration[]> {
  const migrations: Migration[] = [];
  for (const file of (await readdir(dir)).sort()) {
    const match = FILE.exec(file);
    if (match === null) {
      continue;
    }
    const sql = (await readFile(new URL(file, dir), 'utf8')).replace(/\r\n/g, '\n');
    migrations.push({ version: Number(match[1]), name: match[2] ?? '', sql, checksum: createHash('sha256').update(sql, 'utf8').digest('hex') });
  }
  if (new Set(migrations.map((m) => m.version)).size !== migrations.length) {
    throw new Error('duplicate migration version');
  }
  return migrations;
}

export async function migrate(pool: pg.Pool, dir: URL = DEFAULT_MIGRATIONS_DIR): Promise<MigrationResult> {
  let migrations: Migration[];
  try {
    migrations = await loadMigrations(dir);
  } catch {
    return { ok: false, code: 'migration_failed' };
  }
  let client: pg.PoolClient;
  try {
    client = await pool.connect();
  } catch {
    return { ok: false, code: 'database_unavailable' };
  }
  let stage: 'connection' | 'migration' = 'connection';
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const rows = (await client.query<{ version: number; checksum: string }>('SELECT version, checksum FROM schema_migrations ORDER BY version')).rows;
    const known = new Map(migrations.map((m) => [m.version, m]));
    if (rows.some((row) => known.get(row.version)?.checksum !== row.checksum)) {
      return { ok: false, code: 'migration_mismatch' };
    }
    const done = new Set(rows.map((row) => row.version));
    const applied: number[] = [];
    stage = 'migration';
    for (const migration of migrations) {
      if (done.has(migration.version)) {
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query('INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [migration.version, migration.name, migration.checksum]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      }
      applied.push(migration.version);
    }
    return { ok: true, applied };
  } catch {
    return { ok: false, code: stage === 'connection' ? 'database_unavailable' : 'migration_failed' };
  } finally {
    // The connection is always destroyed: that releases the advisory lock on every path, including errors.
    client.release(true);
  }
}
