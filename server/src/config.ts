/**
 * Server configuration from environment variables (Stages 2.1, 2.2; team mode D-037 step 7a).
 *
 * `A2A_MODE` selects one of two configurations, and anything belonging to the other one is refused:
 *
 * - `development` (default): the development token authenticates everything; loopback only.
 *   - `A2A_DEV_TOKEN` (required): 32–512 printable ASCII characters without spaces.
 *   - `A2A_SERVER_HOST` (default `127.0.0.1`): `127.0.0.1`, `::1` or `localhost` only (no TLS in this mode).
 *   - Team settings (`A2A_TLS_CERT`, `A2A_TLS_KEY`, `A2A_TRUSTED_PROXY`) are refused.
 * - `team`: for a network deployment. The development token is refused, and exactly one transport is required:
 *   - TLS in the server: `A2A_TLS_CERT` and `A2A_TLS_KEY`, absolute paths to PEM files (checked to load and match);
 *     `A2A_SERVER_HOST` may then be any IP address or `localhost`.
 *   - A TLS reverse proxy: `A2A_TRUSTED_PROXY`, the proxy's IP address; `A2A_SERVER_HOST` must then be a loopback
 *     or private address, so that only the private network can reach the plain-HTTP listener.
 *   Until reporter and user credentials exist (steps 7c, 7d), every authenticated route answers 401.
 *
 * In both modes: `A2A_SERVER_PORT` (default `8787`, 0–65535) and the database URL, given either directly in
 * `A2A_DATABASE_URL` or in a file named by `A2A_DATABASE_URL_FILE` (absolute path), never both; and
 * `A2A_RETENTION_DAYS` (default `30`, 1–3650): activity received longer ago is deleted (`retention.ts`).
 *
 * Errors carry a fixed code only, never a configured value or file content.
 */

import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { isAbsolute } from 'node:path';
import { createSecureContext } from 'node:tls';

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8787;
export const DEFAULT_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 3650;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);
const TOKEN = /^[\x21-\x7e]{32,512}$/;
const TEAM_SETTINGS = ['A2A_TLS_CERT', 'A2A_TLS_KEY', 'A2A_TRUSTED_PROXY'] as const;
/** PEM files and the database URL file are small; anything larger is refused unread. */
const MAX_FILE_BYTES = 64 * 1024;

export type Mode = 'development' | 'team';

export type Transport =
  | { readonly kind: 'plain' }
  | { readonly kind: 'tls'; readonly cert: string; readonly key: string }
  | { readonly kind: 'proxy'; readonly proxy: string };

export interface ServerConfig {
  readonly mode: Mode;
  readonly host: string;
  readonly port: number;
  /** Development mode only. */
  readonly devToken: string | undefined;
  readonly databaseUrl: string;
  readonly retentionDays: number;
  readonly transport: Transport;
}

export type ConfigErrorCode =
  | 'invalid_mode'
  | 'missing_dev_token'
  | 'invalid_dev_token'
  | 'dev_token_in_team_mode'
  | 'team_setting_in_development'
  | 'non_loopback_host'
  | 'invalid_host'
  | 'missing_transport'
  | 'conflicting_transport'
  | 'incomplete_tls'
  | 'unreadable_tls'
  | 'invalid_tls'
  | 'invalid_trusted_proxy'
  | 'public_host_behind_proxy'
  | 'invalid_port'
  | 'invalid_retention_days'
  | 'missing_database_url'
  | 'conflicting_database_url'
  | 'unreadable_database_url_file'
  | 'invalid_database_url';

export type ConfigResult = { readonly ok: true; readonly config: ServerConfig } | { readonly ok: false; readonly code: ConfigErrorCode };

/** Reads a small text file; `undefined` when it cannot be read or is too large. */
export type ReadText = (path: string) => string | undefined;

const readText: ReadText = (path) => {
  try {
    const content = readFileSync(path);
    return content.length > MAX_FILE_BYTES ? undefined : content.toString('utf8');
  } catch {
    return undefined;
  }
};

const fail = (code: ConfigErrorCode): ConfigResult => ({ ok: false, code });
const present = (env: Readonly<Record<string, string | undefined>>, name: string) => env[name] !== undefined && env[name] !== '';

export function loadConfig(env: Readonly<Record<string, string | undefined>>, read: ReadText = readText): ConfigResult {
  const modeText = env['A2A_MODE'] ?? 'development';
  if (modeText !== 'development' && modeText !== 'team') {
    return fail('invalid_mode');
  }
  const mode: Mode = modeText;

  let devToken: string | undefined;
  let transport: Transport = { kind: 'plain' };
  const host = env['A2A_SERVER_HOST'] ?? DEFAULT_HOST;

  if (mode === 'development') {
    const token = env['A2A_DEV_TOKEN'];
    if (token === undefined || token === '') {
      return fail('missing_dev_token');
    }
    if (!TOKEN.test(token)) {
      return fail('invalid_dev_token');
    }
    if (TEAM_SETTINGS.some((name) => present(env, name))) {
      return fail('team_setting_in_development');
    }
    if (!LOOPBACK_HOSTS.has(host)) {
      return fail('non_loopback_host');
    }
    devToken = token;
  } else {
    if (env['A2A_DEV_TOKEN'] !== undefined) {
      return fail('dev_token_in_team_mode');
    }
    if (host !== 'localhost' && isIP(host) === 0) {
      return fail('invalid_host');
    }
    const tls = present(env, 'A2A_TLS_CERT') || present(env, 'A2A_TLS_KEY');
    const proxied = present(env, 'A2A_TRUSTED_PROXY');
    if (tls && proxied) {
      return fail('conflicting_transport');
    }
    if (!tls && !proxied) {
      return fail('missing_transport');
    }
    if (tls) {
      const certPath = env['A2A_TLS_CERT'] ?? '';
      const keyPath = env['A2A_TLS_KEY'] ?? '';
      if (!isAbsolute(certPath) || !isAbsolute(keyPath)) {
        return fail('incomplete_tls');
      }
      const cert = read(certPath);
      const key = read(keyPath);
      if (cert === undefined || key === undefined) {
        return fail('unreadable_tls');
      }
      try {
        // Throws for anything that is not a PEM certificate and its matching private key.
        createSecureContext({ cert, key });
      } catch {
        return fail('invalid_tls');
      }
      transport = { kind: 'tls', cert, key };
    } else {
      const proxy = env['A2A_TRUSTED_PROXY'] ?? '';
      if (isIP(proxy) === 0 || isUnspecified(proxy)) {
        return fail('invalid_trusted_proxy');
      }
      if (!isPrivateHost(host)) {
        return fail('public_host_behind_proxy');
      }
      transport = { kind: 'proxy', proxy };
    }
  }

  const portText = env['A2A_SERVER_PORT'] ?? String(DEFAULT_PORT);
  const port = /^\d{1,5}$/.test(portText) ? Number(portText) : NaN;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    return fail('invalid_port');
  }

  // An unusable value must never silently shorten or extend how long data is kept.
  const retentionText = env['A2A_RETENTION_DAYS'] ?? String(DEFAULT_RETENTION_DAYS);
  const retentionDays = /^[1-9]\d{0,3}$/.test(retentionText) ? Number(retentionText) : NaN;
  if (!(retentionDays <= MAX_RETENTION_DAYS)) {
    return fail('invalid_retention_days');
  }

  const database = loadDatabaseUrl(env, read);
  if (!database.ok) {
    return fail(database.code);
  }
  return { ok: true, config: { mode, host, port, devToken, databaseUrl: database.url, retentionDays, transport } };
}

/** The database URL from `A2A_DATABASE_URL` or `A2A_DATABASE_URL_FILE` (also used by the admin command). */
export function loadDatabaseUrl(
  env: Readonly<Record<string, string | undefined>>,
  read: ReadText = readText,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly code: ConfigErrorCode } {
  const direct = present(env, 'A2A_DATABASE_URL');
  const fromFile = present(env, 'A2A_DATABASE_URL_FILE');
  if (direct && fromFile) {
    return { ok: false, code: 'conflicting_database_url' };
  }
  let databaseUrl: string;
  if (fromFile) {
    const path = env['A2A_DATABASE_URL_FILE'] ?? '';
    const content = isAbsolute(path) ? read(path) : undefined;
    if (content === undefined) {
      return { ok: false, code: 'unreadable_database_url_file' };
    }
    databaseUrl = content.replace(/\r?\n$/, '');
  } else if (direct) {
    databaseUrl = env['A2A_DATABASE_URL'] ?? '';
  } else {
    return { ok: false, code: 'missing_database_url' };
  }
  return isDatabaseUrl(databaseUrl) ? { ok: true, url: databaseUrl } : { ok: false, code: 'invalid_database_url' };
}

const isUnspecified = (address: string) => address === '0.0.0.0' || /^[0:]+$/.test(address);

/** Loopback or private (RFC 1918, IPv6 unique local) addresses; never the unspecified address. */
export function isPrivateHost(host: string): boolean {
  if (host === 'localhost') return true;
  if (isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number) as [number, number];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (isIP(host) === 6) {
    const lower = host.toLowerCase();
    return lower === '::1' || /^f[cd][0-9a-f]{0,2}:/.test(lower);
  }
  return false;
}

function isDatabaseUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (url.protocol === 'postgres:' || url.protocol === 'postgresql:') && url.hostname !== '' && /^\/[^/]+$/.test(url.pathname);
}
