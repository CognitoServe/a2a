/**
 * Server entry point (Stage 2.1): `node dist/server/src/main.js`, configured by environment (`config.ts`).
 * Prints one fixed-format line to stderr on start-up, failure and stop; never a token or request data.
 */

import { buildApp } from './app.js';
import { loadConfig } from './config.js';

async function main(): Promise<void> {
  const loaded = loadConfig(process.env);
  if (!loaded.ok) {
    process.stderr.write(`a2a-server: start-up failed (${loaded.code})\n`);
    process.exitCode = 1;
    return;
  }
  const { host, port, devToken } = loaded.config;
  const app = buildApp({ devToken });
  try {
    await app.listen({ host, port });
  } catch {
    process.stderr.write('a2a-server: start-up failed (listen_failed)\n');
    process.exitCode = 1;
    return;
  }
  const address = app.server.address();
  const bound = typeof address === 'object' && address !== null ? `${address.address}:${address.port}` : 'unknown';
  process.stderr.write(`a2a-server: listening on ${bound}\n`);
  const stop = () => {
    void app.close().then(() => {
      process.stderr.write('a2a-server: stopped\n');
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('SIGBREAK', stop);
}

void main();
