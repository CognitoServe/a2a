/**
 * Reporter process entry point: `node dist/src/reporter-main.js [--root <absolute path>]`.
 * `--root` exists for isolated tests; the default is `%USERPROFILE%\.a2a`.
 * Writes only fixed status lines to stderr (never paths, input or secrets) and nothing to stdout.
 * Exit code 0 after a graceful stop (Ctrl+C / Ctrl+Break / SIGTERM), 1 if start-up fails, 2 for bad arguments.
 */

import { isAbsolute } from 'node:path';

import { startReporter } from './reporter.js';

const args = process.argv.slice(2);
let root: string | undefined;
if (args.length === 2 && args[0] === '--root' && args[1] !== undefined && isAbsolute(args[1])) {
  root = args[1];
} else if (args.length !== 0) {
  process.stderr.write('a2a-reporter: invalid arguments\n');
  process.exit(2);
}

const started = await startReporter(root === undefined ? {} : { root });
if (!started.ok) {
  const { code, cause } = started.error;
  process.stderr.write(`a2a-reporter: start-up failed (${code}${cause === undefined ? '' : `: ${cause}`})\n`);
  process.exitCode = 1;
} else {
  const { reporter } = started;
  const stop = () => {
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
