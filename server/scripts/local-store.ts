/**
 * Persistent storage for the local stack (D-032): a PostgreSQL cluster and reporter root that survive
 * restarts, under `%USERPROFILE%\.a2a\local`.
 *
 * - The root is restricted to the current user before anything is put in it, and checked on every start.
 * - The database password is random, created once and kept in that directory; the API token is not stored.
 * - A named pipe is held while the stack runs, so a second stack cannot open the same data.
 * - Events older than 30 days are deleted (docs/PRODUCT.md, F10).
 */

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import pg from 'pg';

import { windowsProtection } from '../../reporter/src/key-store-windows.js';
import { allTeamIds, setTeams } from '../src/scope.js';
import { reconcileSessionIndex } from '../src/session-index.js';
import { freePort, pgToolPath, runPgTool, type TestCluster } from '../test/support/pg-cluster.js';

export const RETENTION_DAYS = 30;
const USER = 'a2a';
const DATABASE = 'a2a';

export const defaultLocalRoot = (): string => join(homedir(), '.a2a', 'local');
export const reporterRoot = (root: string): string => join(root, 'reporter');

/** Creates the root owner-only, or confirms that an existing one still is. */
function protectRoot(root: string): void {
  if (!isAbsolute(root)) throw new Error('local storage needs an absolute path');
  const marker = join(root, 'db-password');
  if (!existsSync(marker)) {
    mkdirSync(root, { recursive: true });
    if (!lstatSync(root).isDirectory() || !windowsProtection.restrictDirectory(root)) throw new Error('local storage could not be protected');
    writeFileSync(marker, randomBytes(24).toString('hex'), { flag: 'wx' });
  }
  if (!lstatSync(root).isDirectory() || windowsProtection.verify(root, marker) !== 'ok') {
    throw new Error('local storage is not restricted to the current user');
  }
}

/** Held for the lifetime of the stack; released by the operating system if the process dies. */
function lock(root: string): Promise<Server> {
  const name = createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 32);
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once('error', () => reject(new Error('another A2A stack is already using this data')));
    server.listen(`\\\\.\\pipe\\a2a-local-${name}`, () => resolve(server));
    server.unref();
  });
}

const isRunning = (data: string): boolean =>
  spawnSync(pgToolPath('pg_ctl'), ['-D', data, 'status'], { stdio: 'ignore', windowsHide: true }).status === 0;

/** Opens (creating on first use) the persistent cluster. `destroy` stops it and keeps the data. */
export async function openLocalCluster(root: string): Promise<TestCluster> {
  protectRoot(root);
  const held = await lock(root);
  try {
    const data = join(root, 'pg');
    const log = join(root, 'postgres.log');
    const password = readFileSync(join(root, 'db-password'), 'utf8');
    if (!existsSync(data)) {
      const fresh = `${data}.new`;
      rmSync(fresh, { recursive: true, force: true });
      await runPgTool('initdb', ['-D', fresh, '-U', USER, '--auth=scram-sha-256', `--pwfile=${join(root, 'db-password')}`, '-E', 'UTF8', '--locale=C', '--no-instructions']);
      await appendFile(join(fresh, 'postgresql.conf'), "\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = ''\n");
      renameSync(fresh, data);
    }
    // Left running by a stack that was killed: the lock shows that no other stack owns it.
    if (isRunning(data)) await runPgTool('pg_ctl', ['-D', data, '-m', 'fast', '-w', '-t', '60', 'stop']);
    const port = await freePort();
    const url = (database = 'postgres') => `postgres://${USER}:${password}@127.0.0.1:${port}/${database}`;
    const stop = async (mode: 'fast' | 'immediate' = 'fast') => {
      if (!isRunning(data)) return;
      try {
        await runPgTool('pg_ctl', ['-D', data, '-m', mode, '-w', '-t', '60', 'stop']);
      } catch (error) {
        if (isRunning(data)) throw error;
      }
    };
    const start = async () => {
      rmSync(log, { force: true });
      await runPgTool('pg_ctl', ['-D', data, '-l', log, '-o', `-p ${port}`, '-w', '-t', '120', 'start']);
    };
    await start();
    return {
      port,
      password,
      url,
      start,
      stop,
      logText: () => (existsSync(log) ? readFileSync(log, 'utf8') : ''),
      async createDatabase() {
        await withClient(url(), async (client) => {
          const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [DATABASE]);
          if (found.rowCount === 0) await client.query(`CREATE DATABASE ${DATABASE}`);
        });
        return url(DATABASE);
      },
      async destroy() {
        try {
          await stop();
        } finally {
          held.close();
        }
      },
    };
  } catch (error) {
    held.close();
    throw error;
  }
}

async function withClient<T>(connectionString: string, use: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString });
  client.on('error', () => {});
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

/**
 * Deletes events received more than the retention period ago, and contact records with them, then recomputes
 * the session index for the sessions that lost events. Returns how many events.
 */
export async function purgeExpiredEvents(databaseUrl: string): Promise<number> {
  const deleted = await withClient(databaseUrl, async (client) => {
    // Retention applies to every team: one transaction scoped to all of them (row-level security, D-037).
    await client.query('BEGIN');
    try {
      await setTeams(client, await allTeamIds(client));
      const result = await client.query('DELETE FROM events WHERE received_at < now() - make_interval(days => $1)', [RETENTION_DAYS]);
      await client.query('DELETE FROM contact_gaps WHERE restored_at < now() - make_interval(days => $1)', [RETENTION_DAYS]);
      await client.query('DELETE FROM session_reporters s WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.team_id = s.team_id AND e.session_ref = s.session_ref)');
      await client.query('DELETE FROM session_owners s WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.team_id = s.team_id AND e.session_ref = s.session_ref)');
      await client.query('COMMIT');
      return result.rowCount ?? 0;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  });
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  pool.on('error', () => {});
  try {
    await reconcileSessionIndex(pool);
  } finally {
    await pool.end();
  }
  return deleted;
}
