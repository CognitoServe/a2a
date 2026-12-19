/**
 * Server configuration from environment variables (Stage 2.1).
 *
 * - `A2A_DEV_TOKEN` (required): development-only bearer token, 32–512 printable ASCII characters without
 *   spaces. Temporary until reporter authentication is designed; never logged or echoed.
 * - `A2A_SERVER_HOST` (default `127.0.0.1`): loopback only (`127.0.0.1`, `::1`, `localhost`). Other hosts are
 *   refused because there is no TLS yet and the token would cross the network in clear text.
 * - `A2A_SERVER_PORT` (default `8787`): 0–65535 (0 picks a free port).
 *
 * Errors carry a fixed code only, never a configured value.
 */

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8787;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);
const TOKEN = /^[\x21-\x7e]{32,512}$/;

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly devToken: string;
}

export type ConfigErrorCode = 'missing_dev_token' | 'invalid_dev_token' | 'non_loopback_host' | 'invalid_port';

export type ConfigResult = { readonly ok: true; readonly config: ServerConfig } | { readonly ok: false; readonly code: ConfigErrorCode };

export function loadConfig(env: Readonly<Record<string, string | undefined>>): ConfigResult {
  const token = env['A2A_DEV_TOKEN'];
  if (token === undefined || token === '') {
    return { ok: false, code: 'missing_dev_token' };
  }
  if (!TOKEN.test(token)) {
    return { ok: false, code: 'invalid_dev_token' };
  }
  const host = env['A2A_SERVER_HOST'] ?? DEFAULT_HOST;
  if (!LOOPBACK_HOSTS.has(host)) {
    return { ok: false, code: 'non_loopback_host' };
  }
  const portText = env['A2A_SERVER_PORT'] ?? String(DEFAULT_PORT);
  const port = /^\d{1,5}$/.test(portText) ? Number(portText) : NaN;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    return { ok: false, code: 'invalid_port' };
  }
  return { ok: true, config: { host, port, devToken: token } };
}
