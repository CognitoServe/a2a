/**
 * Dashboard proxy entry point (Stage 4.2): `node proxy/main.ts` from `dashboard/` after `npm run build`.
 *
 * Environment:
 * - `A2A_DEV_TOKEN` (required): the server's development token. Read once, then deleted from the process
 *   environment; held only in memory and never printed.
 * - `A2A_SERVER_URL` (default `http://127.0.0.1:8787`): loopback `http://` only.
 * - `A2A_DASHBOARD_PORT` (default 8788): the proxy listens on 127.0.0.1 only.
 * Invalid settings exit with code 2 and a fixed message naming the setting, never its value.
 */

import { fileURLToPath } from 'node:url';

import { createProxy, isValidToken, parseServerUrl } from './proxy.ts';

function exit(code: string): never {
  process.stderr.write(`a2a-dashboard-proxy: invalid settings (${code})\n`);
  process.exit(2);
}

const token = process.env['A2A_DEV_TOKEN'];
delete process.env['A2A_DEV_TOKEN'];
if (!isValidToken(token)) exit('invalid_dev_token');
const upstream = parseServerUrl(process.env['A2A_SERVER_URL'] ?? 'http://127.0.0.1:8787');
if (upstream === undefined) exit('invalid_server_url');
const portText = process.env['A2A_DASHBOARD_PORT'] ?? '8788';
const port = /^[1-9][0-9]{0,4}$/.test(portText) && Number(portText) <= 65_535 ? Number(portText) : exit('invalid_dashboard_port');

const server = createProxy({ token, upstream, staticDir: fileURLToPath(new URL('../dist', import.meta.url)) });
server.on('error', () => {
  process.stderr.write('a2a-dashboard-proxy: start-up failed (listen_failed)\n');
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  process.stderr.write(`a2a-dashboard-proxy: listening on http://127.0.0.1:${port}\n`);
});
const stop = () => server.close(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
