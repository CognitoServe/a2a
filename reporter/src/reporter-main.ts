/**
 * Reporter process entry point: `node dist/src/reporter-main.js [--root <absolute path>]`.
 * `--root` exists for isolated tests; the default is `%USERPROFILE%\.a2a`.
 * Delivery: with `A2A_DEV_TOKEN` (the server's development token, Stage 2.3) to `A2A_SERVER_URL` (default
 * `http://127.0.0.1:8787`; loopback `http://` only). Without it, team mode (D-037 step 7d): to the server this
 * installation was enrolled with (`enroll-main.js`), over verified TLS; until then events stay queued.
 * The token is removed from this process's environment before anything else runs, so child processes (the
 * PowerShell access-control checks) never inherit it.
 * Writes only fixed status lines to stderr (never paths, input, URLs or secrets) and nothing to stdout.
 * Exit code 0 after a graceful stop (Ctrl+C / Ctrl+Break / SIGTERM, or `a2a.js stop`), 1 if start-up fails, 2 for bad arguments
 * or delivery settings.
 */

import { isAbsolute } from 'node:path';

import { showToast } from './notify.js';
import { startReporter, type DeliveryOptions, type TeamDeliveryOptions } from './reporter.js';
import { DEFAULT_SERVER_URL, isValidToken, parseServerUrl } from './sender.js';

const token = process.env['A2A_DEV_TOKEN'];
const serverUrl = process.env['A2A_SERVER_URL'] ?? DEFAULT_SERVER_URL;
delete process.env['A2A_DEV_TOKEN'];
let delivery: DeliveryOptions | TeamDeliveryOptions = { team: true };
if (token !== undefined && token !== '') {
  if (!isValidToken(token)) {
    process.stderr.write('a2a-reporter: invalid delivery settings (invalid_dev_token)\n');
    process.exit(2);
  }
  if (parseServerUrl(serverUrl) === undefined) {
    process.stderr.write('a2a-reporter: invalid delivery settings (invalid_server_url)\n');
    process.exit(2);
  }
  delivery = { serverUrl, token };
}

const args = process.argv.slice(2);
let root: string | undefined;
if (args.length === 2 && args[0] === '--root' && args[1] !== undefined && isAbsolute(args[1])) {
  root = args[1];
} else if (args.length !== 0) {
  process.stderr.write('a2a-reporter: invalid arguments\n');
  process.exit(2);
}

let stop = (): void => undefined;
const started = await startReporter({ discoverAgents: true, showNotification: showToast, onStopRequest: () => stop(), ...(root === undefined ? {} : { root }), ...(delivery === undefined ? {} : { delivery }) });
if (!started.ok) {
  const { code, cause } = started.error;
  process.stderr.write(`a2a-reporter: start-up failed (${code}${cause === undefined ? '' : `: ${cause}`})\n`);
  process.exitCode = 1;
} else {
  const { reporter } = started;
  stop = () => {
    void reporter.close().then(() => {
      process.stderr.write('a2a-reporter: stopped\n');
      process.exit(0);
    });
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) {
    process.once(signal, stop);
  }
  process.stderr.write('a2a-reporter: ready\n');
}
