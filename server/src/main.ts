/**
 * Server entry point (Stages 2.1 and 2.2): `node dist/server/src/main.js`, configured by environment
 * (`config.ts`). Applies pending database migrations before listening. Prints one fixed-format line to
 * stderr on start-up, failure and stop; never a token, database URL or request data.
 */

import { fileURLToPath } from 'node:url';

import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { migrate } from './migrate.js';
import { purgeEndedAccess } from './accounts.js';
import { purgeAuditLog } from './audit.js';
import { roleBypassesRls } from './scope.js';
import { reconcileSessionIndex } from './session-index.js';

async function main(): Promise<void> {
  const loaded = loadConfig(process.env);
  if (!loaded.ok) {
    process.stderr.write(`a2a-server: start-up failed (${loaded.code})\n`);
    process.exitCode = 1;
    return;
  }
  const { mode, host, port, devToken, databaseUrl, transport } = loaded.config;
  const pool = createPool(databaseUrl);
  // Team isolation relies on row-level security, which superusers and BYPASSRLS roles skip (D-037). Checked before
  // migrating, so a refused role never creates or changes the schema.
  if (mode === 'team') {
    let code: string | undefined;
    try {
      if (await roleBypassesRls(pool)) code = 'database_role_bypasses_rls';
    } catch {
      code = 'database_unavailable';
    }
    if (code !== undefined) {
      await pool.end().catch(() => {});
      process.stderr.write(`a2a-server: start-up failed (${code})\n`);
      process.exitCode = 1;
      return;
    }
  }
  const migrated = await migrate(pool);
  if (!migrated.ok) {
    await pool.end().catch(() => {});
    process.stderr.write(`a2a-server: start-up failed (${migrated.code})\n`);
    process.exitCode = 1;
    return;
  }
  // Rebuilds index rows that disagree with stored events (first start after migration 0003, engine change).
  try {
    await reconcileSessionIndex(pool);
  } catch {
    await pool.end().catch(() => {});
    process.stderr.write('a2a-server: start-up failed (index_failed)\n');
    process.exitCode = 1;
    return;
  }
  // Team mode serves the built dashboard (`dashboard/dist` of this repository) on the API's origin.
  const web = mode === 'team' ? { dashboardDir: fileURLToPath(new URL('../../../../dashboard/dist', import.meta.url)) } : undefined;
  const app = buildApp({ devToken, pool, transport, ...(web === undefined ? {} : { web }) });
  try {
    await app.listen({ host, port });
  } catch {
    await app.close().catch(() => {});
    process.stderr.write('a2a-server: start-up failed (listen_failed)\n');
    process.exitCode = 1;
    return;
  }
  if (mode === 'team') {
    // The audit log is kept for one year; ended sign-ins, invitations and codes go daily. A failed purge is retried
    // the next day.
    const purge = () => {
      void purgeAuditLog(pool).catch(() => {});
      void purgeEndedAccess(pool).catch(() => {});
    };
    purge();
    setInterval(purge, 24 * 60 * 60 * 1000).unref();
  }
  const address = app.server.address();
  const bound = typeof address === 'object' && address !== null ? `${address.address}:${address.port}` : 'unknown';
  // Development keeps its original line; team mode names its transport (never a path or address of the proxy).
  process.stderr.write(`a2a-server: listening on ${bound}${mode === 'team' ? ` (team mode, ${transport.kind === 'tls' ? 'TLS' : 'behind trusted proxy'})` : ''}\n`);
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
