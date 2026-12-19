/**
 * Server entry point (Stages 2.1 and 2.2): `node dist/server/src/main.js`, configured by environment
 * (`config.ts`). Applies pending database migrations before listening. Prints one fixed-format line to
 * stderr on start-up, failure and stop; never a token, database URL or request data.
 */

import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { migrate } from './migrate.js';

async function main(): Promise<void> {
  const loaded = loadConfig(process.env);
  if (!loaded.ok) {
    process.stderr.write(`a2a-server: start-up failed (${loaded.code})\n`);
    process.exitCode = 1;
    return;
  }
  const { host, port, devToken, databaseUrl } = loaded.config;
  const pool = createPool(databaseUrl);
  const migrated = await migrate(pool);
  if (!migrated.ok) {
    await pool.end().catch(() => {});
    process.stderr.write(`a2a-server: start-up failed (${migrated.code})\n`);
    process.exitCode = 1;
    return;
  }
  const app = buildApp({ devToken, pool });
  try {
    await app.listen({ host, port });
  } catch {
    await app.close().catch(() => {});
    process.stderr.write('a2a-server: start-up failed (listen_failed)\n');
    process.exitCode = 1;
    return;
  }
  const address = app.server.address();
  const bound = typeof address === 'object' && address !== null ? `${address.address}:${address.port}` : 'unknown';
  process.stderr.write(`a2a-server: listening on ${bound}\n`);
  // Graceful stop: no new requests, in-flight ones finish, then the database pool is closed.
  const stop = () => {
    void app.close().then(
      () => process.stderr.write('a2a-server: stopped\n'),
      () => {
        process.stderr.write('a2a-server: stop failed\n');
        process.exitCode = 1;
      },
    );
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('SIGBREAK', stop);
}

void main();
