/**
 * Server entry point (Stages 2.1 and 2.2): `node dist/server/src/main.js`, configured by environment
 * (`config.ts`). Applies pending database migrations before listening. Prints one fixed-format line to
 * stderr on start-up, failure and stop; never a token, database URL or request data.
 */

import { fileURLToPath } from 'node:url';

import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { classifyDatabaseError, createPool } from './db.js';
import { smtpMailer } from './mail.js';
import { migrate } from './migrate.js';
import { purgeEndedAccess } from './accounts.js';
import { purgeAuditLog } from './audit.js';
import { purgeExpiredActivity } from './retention.js';
import { roleBypassesRls } from './scope.js';
import { reconcileSessionIndex } from './session-index.js';

const PURGE_INTERVAL_MS = 60 * 60 * 1000;

async function main(): Promise<void> {
  const loaded = loadConfig(process.env);
  if (!loaded.ok) {
    process.stderr.write(`a2a-server: start-up failed (${loaded.code})\n`);
    process.exitCode = 1;
    return;
  }
  const { mode, host, port, devToken, databaseUrl, retentionDays, transport, accounts } = loaded.config;
  const pool = createPool(databaseUrl);
  // Start-up work and retention may take longer than any request is allowed to.
  const maintenance = createPool(databaseUrl, 'maintenance');
  const endPools = () => Promise.allSettled([pool.end(), maintenance.end()]);
  // Team isolation relies on row-level security, which superusers and BYPASSRLS roles skip (D-037). Checked before
  // migrating, so a refused role never creates or changes the schema.
  if (mode === 'team') {
    let code: string | undefined;
    try {
      if (await roleBypassesRls(maintenance)) code = 'database_role_bypasses_rls';
    } catch {
      code = 'database_unavailable';
    }
    if (code !== undefined) {
      await endPools();
      process.stderr.write(`a2a-server: start-up failed (${code})\n`);
      process.exitCode = 1;
      return;
    }
  }
  const migrated = await migrate(maintenance);
  if (!migrated.ok) {
    await endPools();
    process.stderr.write(`a2a-server: start-up failed (${migrated.code})\n`);
    process.exitCode = 1;
    return;
  }
  // Rebuilds index rows that disagree with stored events (first start after migration 0003, engine change).
  try {
    await reconcileSessionIndex(maintenance);
  } catch {
    await endPools();
    process.stderr.write('a2a-server: start-up failed (index_failed)\n');
    process.exitCode = 1;
    return;
  }
  // Team mode serves the built dashboard (`dashboard/dist` of this repository) on the API's origin.
  const web =
    mode === 'team'
      ? {
          dashboardDir: fileURLToPath(new URL('../../../../dashboard/dist', import.meta.url)),
          maintenance,
          publicUrl: accounts?.publicUrl,
          signup: accounts?.signup ?? ('invite' as const),
          sendMail: accounts?.smtp === undefined ? undefined : smtpMailer(accounts.smtp.url, accounts.smtp.from),
          oauth: accounts?.oauth,
        }
      : undefined;
  const app = buildApp({ devToken, pool, transport, ...(web === undefined ? {} : { web }) });
  try {
    await app.listen({ host, port });
  } catch {
    await app.close().catch(() => {});
    await endPools();
    process.stderr.write('a2a-server: start-up failed (listen_failed)\n');
    process.exitCode = 1;
    return;
  }
  const address = app.server.address();
  const bound = typeof address === 'object' && address !== null ? `${address.address}:${address.port}` : 'unknown';
  // Development keeps its original line; team mode names its transport (never a path or address of the proxy).
  process.stderr.write(`a2a-server: listening on ${bound}${mode === 'team' ? ` (team mode, ${transport.kind === 'tls' ? 'TLS' : 'behind trusted proxy'})` : ''}\n`);
  // Deletes expired activity now and every hour; in team mode also the audit log after a year and ended sign-ins,
  // invitations and codes. A failure is reported and retried an hour later; requests are served meanwhile.
  const stopping = new AbortController();
  let purging = false;
  const purge = async () => {
    if (purging || stopping.signal.aborted) return;
    purging = true;
    try {
      await purgeExpiredActivity(maintenance, retentionDays, stopping.signal);
      if (mode === 'team') {
        await purgeAuditLog(maintenance);
        await purgeEndedAccess(maintenance);
      }
    } catch (error) {
      if (!stopping.signal.aborted) process.stderr.write(`a2a-server: retention failed (${classifyDatabaseError(error)})\n`);
    } finally {
      purging = false;
    }
  };
  void purge();
  const timer = setInterval(() => void purge(), PURGE_INTERVAL_MS);
  // Graceful stop: no new requests, in-flight ones finish, then the database pools are closed.
  const stop = () => {
    stopping.abort();
    clearInterval(timer);
    void app.close().then(() => endPools()).then(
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
