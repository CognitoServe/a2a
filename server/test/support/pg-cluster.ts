/**
 * Isolated, throwaway PostgreSQL cluster for integration tests (Stage 2.2).
 *
 * Each cluster is created with `initdb` in its own temporary directory, owned by the current user, with
 * SCRAM password authentication, a random password and a free loopback TCP port. It never touches an
 * installed PostgreSQL service, its data directory, environment variables (PG*) or password files.
 *
 * Binaries: `A2A_TEST_PG_BIN` (directory containing `initdb` and `pg_ctl`) or `PATH`. If they cannot be
 * found the helper throws `postgresql_unavailable`: the tests fail rather than run without a database.
 */

import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';

export interface TestCluster {
  readonly port: number;
  /** Superuser connection URL (contains the random password) for a database on this cluster. */
  url(database?: string): string;
  /** The random superuser password, for leakage assertions. */
  readonly password: string;
  /** Creates an empty database with a random name and returns its connection URL. */
  createDatabase(): Promise<string>;
  start(): Promise<void>;
  /** `fast` is a clean shutdown; `immediate` aborts without a checkpoint, like a crash (recovery from WAL). */
  stop(mode?: 'fast' | 'immediate'): Promise<void>;
  /** The PostgreSQL server log so far (for leakage checks). */
  logText(): string;
  /** Stops the cluster immediately (no checkpoint) and deletes its directory. */
  destroy(): Promise<void>;
}

const USER = 'a2a_test';

export function pgToolPath(command: string): string {
  const bin = process.env['A2A_TEST_PG_BIN'];
  return bin === undefined || bin === '' ? command : join(bin, command);
}

/** Clusters still running; stopped synchronously if the test process exits without `destroy` (e.g. a crash). */
const live = new Map<string, string>();
process.on('exit', () => {
  for (const [root, data] of live) {
    spawnSync(pgToolPath('pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore', windowsHide: true, env: cleanEnv() });
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

/**
 * Runs a PostgreSQL tool and waits for it to exit. stdio is ignored: `pg_ctl start` leaves `postgres` running
 * with the tool's handles, so waiting for its pipes to close would hang (EXP-2.2).
 */
export function runPgTool(command: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(pgToolPath(command), args, { stdio: 'ignore', windowsHide: true, env: cleanEnv() });
    const timer = setTimeout(() => child.kill(), 120_000);
    child.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new Error(error.code === 'ENOENT' ? 'postgresql_unavailable: set A2A_TEST_PG_BIN to the PostgreSQL bin directory' : `${command} failed`));
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} failed`));
      }
    });
  });
}

/** The environment without PG* variables, so nothing outside the test configures the cluster tools. */
function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('PG')));
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

export async function createCluster(): Promise<TestCluster> {
  const root = await mkdtemp(join(tmpdir(), 'a2a-pg-'));
  const data = join(root, 'data');
  const password = randomBytes(24).toString('hex');
  const pwfile = join(root, 'pw');
  await writeFile(pwfile, password, { mode: 0o600 });
  try {
    await runPgTool('initdb', ['-D', data, '-U', USER, '--auth=scram-sha-256', `--pwfile=${pwfile}`, '-E', 'UTF8', '--locale=C', '--no-instructions']);
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(pwfile, { force: true });
  }
  const port = await freePort();
  await appendFile(join(data, 'postgresql.conf'), `\nlisten_addresses = '127.0.0.1'\nport = ${port}\nunix_socket_directories = ''\n`);

  const url = (database = 'postgres') => `postgres://${USER}:${password}@127.0.0.1:${port}/${database}`;
  let running = false;
  const cluster: TestCluster = {
    port,
    password,
    url,
    logText() {
      try {
        return readFileSync(join(root, 'server.log'), 'utf8');
      } catch {
        return '';
      }
    },
    async createDatabase() {
      const name = `a2a_${randomBytes(6).toString('hex')}`;
      const client = new pg.Client({ connectionString: url() });
      await client.connect();
      try {
        await client.query(`CREATE DATABASE ${name}`);
      } finally {
        await client.end();
      }
      return url(name);
    },
    async start() {
      live.set(root, data);
      await runPgTool('pg_ctl', ['-D', data, '-l', join(root, 'server.log'), '-w', '-t', '60', 'start']);
      running = true;
    },
    async stop(mode = 'fast') {
      if (running) {
        await runPgTool('pg_ctl', ['-D', data, '-m', mode, '-w', '-t', '60', 'stop']);
        running = false;
      }
    },
    async destroy() {
      try {
        // The data is discarded, so no shutdown checkpoint is needed (it took over 60 s on a slow disk, EXP-2.3).
        await cluster.stop('immediate');
      } finally {
        live.delete(root);
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    },
  };
  try {
    await cluster.start();
  } catch (error) {
    await cluster.destroy().catch(() => {});
    throw error;
  }
  return cluster;
}
