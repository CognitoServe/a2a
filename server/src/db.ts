/**
 * PostgreSQL connection pool and database error classification (Stage 2.2).
 *
 * Safety rules:
 * - Every pooled client gets an `error` listener as soon as it connects, and the pool has one too. Without
 *   them a connection lost while a client is idle or checked out raises an unhandled `error` event and stops
 *   the process (EXP-2.2).
 * - Driver and server error messages can contain the database address and stored values (EXP-2.2), so they
 *   are never logged, returned or rethrown with their message: callers get one of two fixed codes.
 * - Every statement and connection attempt is time-limited (maintenance work generously, on its own connection), so a slow or unreachable database cannot hold a
 *   request open indefinitely.
 */

import pg from 'pg';

export const POOL_MAX_CONNECTIONS = 10;
export const CONNECT_TIMEOUT_MS = 5_000;
export const STATEMENT_TIMEOUT_MS = 5_000;
/** Migrations, index rebuilds and retention may touch every row; requests never may. */
export const MAINTENANCE_TIMEOUT_MS = 600_000;
export const APPLICATION_NAME = 'a2a-server';

export type DatabaseErrorCode = 'storage_unavailable' | 'internal_error';

const ignore = (): void => {};

/** Creates a pool for `databaseUrl` (never logged). Connections are opened lazily, on first use. */
export function createPool(databaseUrl: string, purpose: 'requests' | 'maintenance' = 'requests'): pg.Pool {
  const timeout = purpose === 'requests' ? STATEMENT_TIMEOUT_MS : MAINTENANCE_TIMEOUT_MS;
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: purpose === 'requests' ? POOL_MAX_CONNECTIONS : 1,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
    statement_timeout: timeout,
    query_timeout: timeout + 1_000,
    idle_in_transaction_session_timeout: 10_000,
    application_name: APPLICATION_NAME,
  });
  pool.on('error', ignore);
  pool.on('connect', (client) => {
    client.on('error', ignore);
  });
  return pool;
}

/**
 * `storage_unavailable` (retry later) for connection, resource and shutdown failures and timeouts;
 * `internal_error` for every other server-reported error (a query or data the server refused).
 */
export function classifyDatabaseError(error: unknown): DatabaseErrorCode {
  if (error instanceof pg.DatabaseError && typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)) {
    const sqlClass = error.code.slice(0, 2);
    // 08 connection exception, 53 insufficient resources, 57 operator intervention (shutdown, timeouts),
    // 40 transaction rollback (serialization failure, deadlock) once retries are exhausted.
    return ['08', '53', '57', '40'].includes(sqlClass) ? 'storage_unavailable' : 'internal_error';
  }
  // Errors without an SQLSTATE come from the driver or the network: refused or reset connections,
  // connection and query timeouts, a closed pool.
  return 'storage_unavailable';
}
