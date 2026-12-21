/**
 * Local development stack (Stage 4.2): a throwaway PostgreSQL cluster, the server, the reporter and the
 * dashboard proxy, started together for manual testing; Ctrl+C stops everything and deletes all of it.
 *
 *   node server/dist/server/scripts/dev-stack.js
 *
 * With `--persist` the database, reporter queue and session key are kept in `%USERPROFILE%\\.a2a\\local`
 * instead (D-032), so history survives restarts and project hooks installed with `hooks.js` keep working.
 *
 * Prerequisites: PostgreSQL binaries on PATH (`initdb`, `pg_ctl`, `psql`), and built packages
 * (`npm run build` in reporter/, server/ and dashboard/). See docs/DEVELOPMENT.md.
 *
 * - The development token and the database password are random per run, passed to the child processes
 *   through their environment and never printed or written to disk.
 * - Hooks are not registered anywhere permanent. The stack writes a settings file into its own temporary
 *   workspace; `claude --settings <file>` applies it to that one Claude Code invocation only. The hooks use
 *   the approved hybrid strategy (D-023) and the production launcher.
 * - Ports: server `A2A_SERVER_PORT` (default 8787), dashboard `A2A_DASHBOARD_PORT` (default 8788), both on
 *   127.0.0.1.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCluster, type TestCluster } from '../test/support/pg-cluster.js';
import { defaultLocalRoot, openLocalCluster, purgeExpiredEvents, reporterRoot } from './local-store.js';

export const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
export const SERVER_MAIN = join(REPO, 'server', 'dist', 'server', 'src', 'main.js');
export const REPORTER_MAIN = join(REPO, 'reporter', 'dist', 'src', 'reporter-main.js');
export const HOOK = join(REPO, 'reporter', 'dist', 'src', 'hook.js');
export const PROXY_MAIN = join(REPO, 'dashboard', 'proxy', 'main.ts');
export const DASHBOARD_INDEX = join(REPO, 'dashboard', 'dist', 'index.html');

const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Stop', 'StopFailure', 'SessionEnd'] as const;
const SYNC_EVENTS: readonly string[] = ['Stop', 'StopFailure', 'SessionEnd']; // D-023

const fwd = (path: string) => path.replaceAll('\\', '/');

/** The host environment without variables that could configure Claude Code, A2A or PostgreSQL. */
export function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|A2A_|PG)/i.test(name)));
}

/** The `hooks` settings value that reports to the reporter at `dataDir` (hybrid strategy, D-023). */
export function hookSettings(dataDir: string) {
  const command = `"${fwd(process.execPath)}" "${fwd(HOOK)}" --root "${fwd(dataDir)}"`;
  return Object.fromEntries(
    HOOK_EVENTS.map((event) => [event, [{ hooks: [{ type: 'command', command, timeout: 10, ...(SYNC_EVENTS.includes(event) ? {} : { async: true }) }] }]]),
  );
}

/** Codex hook events A2A registers (reporter `providers/codex.ts`). Stop and SessionEnd synchronous as for Claude Code; SessionStart too, so that it is not overtaken by the first prompt (EXP-4.11). */
const CODEX_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'Stop', 'SessionEnd'] as const;
const CODEX_SYNC: readonly string[] = ['SessionStart', 'Stop', 'SessionEnd'];

/**
 * `-c` arguments that give one Codex invocation the A2A hooks (EXP-4.11): nothing is written to Codex's
 * configuration. Codex runs hooks only after their definitions are trusted; for `codex exec` add
 * `--dangerously-bypass-hook-trust`, which skips that review for the one invocation.
 * On Windows Codex runs hook commands with PowerShell (EXP-4.11): the call operator `&` is required, and
 * paths with `$`, a backtick or an apostrophe are refused because PowerShell or TOML would alter them.
 */
export function codexHookArgs(dataDir: string): string[] {
  const command = `& "${fwd(process.execPath)}" "${fwd(HOOK)}" --root "${fwd(dataDir)}" --provider codex`;
  if (/[$`']/.test(command)) throw new Error('paths containing $, ` or \' cannot be used in a Codex hook command');
  return CODEX_EVENTS.flatMap((event) => ['-c', `hooks.${event}=[{hooks=[{type="command",command='${command}',timeout=10${CODEX_SYNC.includes(event) ? '' : ',async=true'}}]}]`]);
}

export interface Managed {
  readonly name: string;
  child: ChildProcess | undefined;
  /** Everything the process printed (fixed lines only, by design). */
  output: string;
  readonly start: () => Promise<void>;
  /** Abrupt stop (TerminateProcess on Windows), as after a crash. */
  readonly kill: () => Promise<void>;
}

function managed(name: string, args: string[], env: NodeJS.ProcessEnv, ready: RegExp, onLine?: (line: string) => void): Managed {
  const self: Managed = {
    name,
    child: undefined,
    output: '',
    start: async () => {
      const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      self.child = child;
      let mine = '';
      const append = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        mine += text;
        self.output += text;
        for (const line of text.split('\n').filter(Boolean)) onLine?.(line);
      };
      child.stdout?.on('data', append);
      child.stderr?.on('data', append);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${name} did not start within 60 s`)), 60_000);
        const check = () => {
          if (ready.test(mine)) {
            clearTimeout(timer);
            resolve();
          } else if (/failed|invalid/.test(mine) || child.exitCode !== null) {
            clearTimeout(timer);
            reject(new Error(`${name} start-up failed`));
          }
        };
        child.stdout?.on('data', check);
        child.stderr?.on('data', check);
        child.once('exit', check);
      });
    },
    kill: async () => {
      const child = self.child;
      self.child = undefined;
      if (child === undefined || child.exitCode !== null) return;
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await exited;
    },
  };
  return self;
}

export interface Stack {
  readonly workspace: string;
  readonly dataDir: string;
  readonly settingsFile: string;
  readonly serverUrl: string;
  readonly dashboardUrl: string;
  readonly databaseUrl: string;
  readonly token: string;
  readonly cluster: TestCluster;
  readonly server: Managed;
  readonly reporter: Managed;
  readonly proxy: Managed;
  /** Stops every process, deletes the cluster and the workspace. Safe to call twice. */
  readonly stop: () => Promise<void>;
}

export interface StackOptions {
  readonly serverPort: number;
  readonly dashboardPort: number;
  readonly onLine?: (line: string) => void;
  /** Keep data in this directory across runs instead of using a throwaway one. */
  readonly persistRoot?: string;
}

/** Checks that every component has been built. Returns the missing ones. */
export function missingBuilds(): string[] {
  const parts: [string, string][] = [
    ['server (cd server && npm run build)', SERVER_MAIN],
    ['reporter (cd reporter && npm run build)', REPORTER_MAIN],
    ['reporter hook launcher (cd reporter && npm run build)', HOOK],
    ['dashboard (cd dashboard && npm run build)', DASHBOARD_INDEX],
    ['dashboard proxy', PROXY_MAIN],
  ];
  return parts.filter(([, file]) => !existsSync(file)).map(([name]) => name);
}

export async function startStack(options: StackOptions): Promise<Stack> {
  const workspace = mkdtempSync(join(tmpdir(), 'a2a-dev-'));
  const { persistRoot } = options;
  const dataDir = persistRoot === undefined ? join(workspace, 'data') : reporterRoot(persistRoot);
  const token = randomBytes(32).toString('hex');
  const serverUrl = `http://127.0.0.1:${options.serverPort}`;
  let cluster: TestCluster | undefined;
  const processes: Managed[] = [];
  let stopped = false;
  let purge: NodeJS.Timeout | undefined;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(purge);
    for (const p of [...processes].reverse()) await p.kill();
    await cluster?.destroy();
    // The reporter protects its directories with explicit ACLs (D-019); reset them so they can be deleted.
    spawnSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'icacls.exe'), [workspace, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
    rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    cluster = persistRoot === undefined ? await createCluster() : await openLocalCluster(persistRoot);
    mkdirSync(dataDir, { recursive: true });
    const databaseUrl = await cluster.createDatabase();
    const server = managed('server', [SERVER_MAIN], { ...cleanEnv(), A2A_DEV_TOKEN: token, A2A_DATABASE_URL: databaseUrl, A2A_SERVER_PORT: String(options.serverPort) }, /listening on/, options.onLine);
    const reporter = managed('reporter', [REPORTER_MAIN, '--root', dataDir], { ...cleanEnv(), A2A_DEV_TOKEN: token, A2A_SERVER_URL: serverUrl }, /a2a-reporter: ready\n/, options.onLine);
    const proxy = managed(
      'dashboard proxy',
      [PROXY_MAIN],
      { ...cleanEnv(), A2A_DEV_TOKEN: token, A2A_SERVER_URL: serverUrl, A2A_DASHBOARD_PORT: String(options.dashboardPort) },
      /listening on/,
      options.onLine,
    );
    for (const p of [server, reporter, proxy]) {
      processes.push(p);
      await p.start();
    }
    if (persistRoot !== undefined) {
      // After the server has migrated the database; repeated while a long-running stack stays up.
      await purgeExpiredEvents(databaseUrl);
      purge = setInterval(() => void purgeExpiredEvents(databaseUrl).catch(() => {}), 3_600_000);
      purge.unref();
    }
    const settingsFile = join(workspace, 'a2a-hooks.settings.json');
    writeFileSync(settingsFile, `${JSON.stringify({ hooks: hookSettings(dataDir) }, null, 2)}\n`);
    return { workspace, dataDir, settingsFile, serverUrl, dashboardUrl: `http://127.0.0.1:${options.dashboardPort}`, databaseUrl, token, cluster, server, reporter, proxy, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

function portFrom(name: string, fallback: number): number {
  const text = process.env[name] ?? String(fallback);
  if (!/^[1-9][0-9]{0,4}$/.test(text) || Number(text) > 65_535) throw new Error(`invalid ${name}`);
  return Number(text);
}

async function main(): Promise<void> {
  if (process.platform !== 'win32') throw new Error('Windows only (the reporter storage protection is Windows-only)');
  const missing = missingBuilds();
  if (missing.length > 0) throw new Error(`build first: ${missing.join('; ')}`);
  const say = (line: string) => process.stdout.write(`${line}\n`);
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--persist')) throw new Error('usage: dev-stack.js [--persist]');
  const persist = args.includes('--persist');
  say(`Starting the A2A development stack (${persist ? 'persistent' : 'throwaway'} PostgreSQL, server, reporter, dashboard proxy)…`);
  const stack = await startStack({
    serverPort: portFrom('A2A_SERVER_PORT', 8787),
    dashboardPort: portFrom('A2A_DASHBOARD_PORT', 8788),
    onLine: (line) => say(`  ${line}`),
    ...(persist ? { persistRoot: defaultLocalRoot() } : {}),
  });
  say('');
  say('A2A development stack is running.');
  say(`  Dashboard:  ${stack.dashboardUrl}`);
  say(`  Server:     ${stack.serverUrl} (API needs the token; use the dashboard)`);
  say('');
  say('To capture a Claude Code session, run this in another terminal, in any project folder:');
  say(`  claude --settings "${stack.settingsFile}"`);
  say('The hooks apply to that invocation only; nothing is registered permanently.');
  say('Other sessions, including ones already running and desktop app sessions, do not load these hooks (docs/DEVELOPMENT.md).');
  say('Codex: per-invocation hooks are described in docs/DEVELOPMENT.md ("Codex").');
  say('');
  if (persist) {
    say('To monitor a project’s sessions, including desktop app sessions, install its hooks once:');
    say(`  node "${fwd(join(REPO, 'server', 'dist', 'server', 'scripts', 'hooks.js'))}" install <project folder> --yes`);
    say(`History is kept in ${defaultLocalRoot()} for 30 days. Press Ctrl+C to stop.`);
  } else {
    say('Press Ctrl+C to stop. The database, queue and settings file are deleted on exit (use --persist to keep history).');
  }
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    say('Stopping…');
    void stack.stop().then(() => {
      say('Stopped and cleaned up.');
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  for (const p of [stack.server, stack.reporter, stack.proxy]) {
    p.child?.once('exit', (code) => {
      if (!stopping) say(`  ${p.name} exited (code ${String(code)}); stop with Ctrl+C and start again.`);
    });
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error: unknown) => {
    process.stderr.write(`a2a-dev-stack: ${error instanceof Error ? error.message : 'failed'}\n`);
    process.exitCode = 1;
  });
}
