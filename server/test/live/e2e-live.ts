/**
 * Live end-to-end driver (Stage 2.4). NOT part of `npm test`: it runs real Claude Code sessions, which use the
 * signed-in account's quota. Windows only (the reporter's storage protection is).
 *
 *   (cd reporter && npm run build) && (cd server && npm run build)
 *   node server/dist/server/test/live/e2e-live.js --cli <path to claude.exe> [--model haiku] [--normal 3]
 *        [--concurrent 3] [--scenarios normal,server-down,db-down,reporter-restart,concurrent] [--keep]
 *
 * Production components, each as its own process: the server (`server/dist/server/src/main.js`, migrations at
 * start-up), the reporter (`reporter/dist/src/reporter-main.js`, delivery enabled with a random development
 * token) and the hook launcher (`reporter/dist/src/hook.js`), registered with the approved hybrid strategy
 * (D-023) in a throwaway project's `.claude/settings.json`. PostgreSQL is a throwaway `initdb` cluster
 * (`support/pg-cluster.ts`). Global and user settings are never written (their hash is compared). Claude Code
 * runs in `-p` mode with host `CLAUDE*`/`ANTHROPIC*`/`A2A_*`/`PG*` variables removed.
 *
 * Scenarios:
 * - `normal`: sessions with everything running; events must reach PostgreSQL.
 * - `server-down`: the server is killed as soon as the session's first event is stored, the session continues,
 *   the server is restarted after the session ends; delivery must resume by itself.
 * - `db-down`: the same with PostgreSQL stopped (immediate) instead of the server.
 * - `reporter-restart`: with the server down, a session's events stay queued; the reporter is killed and
 *   restarted, then the server; the pending events must be delivered.
 * - `concurrent`: several sessions at once.
 * Every session is checked for: agent unaffected (exit 0, correct answer, no hook errors); all six expected
 * event types stored; one `session_ref` per session, equal to the one derived from its session ID; no
 * duplicates; no events of unknown sessions. At the end: queue empty, nothing quarantined, and a leakage scan
 * of the database, the A2A data directory, the PostgreSQL log and every process output.
 *
 * Output: one JSON document on stdout with sanitized results only (counts, booleans, durations, fixed
 * codes). Session IDs, prompts, paths, tokens and passwords stay in memory. Afterwards the workspace, the
 * cluster and the throwaway project's Claude Code transcript folder are deleted (`--keep` keeps the
 * workspace and transcripts; the cluster is always removed).
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import { loadOrCreateSessionKey } from '../../../reporter/src/key-store.js';
import { requestStatus } from '../../../reporter/src/reporter-client.js';
import { deriveSessionRef } from '../../../reporter/src/session-ref.js';
import { createCluster, freePort, type TestCluster } from '../support/pg-cluster.js';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const SERVER_MAIN = join(REPO, 'server', 'dist', 'server', 'src', 'main.js');
const REPORTER_MAIN = join(REPO, 'reporter', 'dist', 'src', 'reporter-main.js');
const HOOK = join(REPO, 'reporter', 'dist', 'src', 'hook.js');
const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Stop', 'StopFailure', 'SessionEnd'] as const;
const SYNC_EVENTS = ['Stop', 'StopFailure', 'SessionEnd']; // D-023
const EXPECTED = ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'agent_stop', 'session_end'] as const;
const SCENARIOS = ['normal', 'server-down', 'db-down', 'reporter-restart', 'concurrent'] as const;
type Scenario = (typeof SCENARIOS)[number];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const fwd = (path: string) => path.replaceAll('\\', '/');

// ------------------------------------------------------------------------------------------------- arguments

function parseArgs(argv: readonly string[]) {
  const options = { cli: '', model: 'haiku', normal: 3, concurrent: 3, scenarios: [...SCENARIOS] as Scenario[], keep: false };
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    if (name === '--keep') {
      options.keep = true;
      continue;
    }
    const value = argv[++i];
    if (value === undefined) throw new Error(`missing value for ${String(name)}`);
    if (name === '--cli') options.cli = value;
    else if (name === '--model') options.model = value;
    else if (name === '--normal') options.normal = Number(value);
    else if (name === '--concurrent') options.concurrent = Number(value);
    else if (name === '--scenarios') options.scenarios = value.split(',') as Scenario[];
    else throw new Error(`unknown option ${String(name)}`);
  }
  if (options.cli === '' || !existsSync(options.cli)) throw new Error('--cli <path to an existing claude executable> is required');
  if (!/^[a-z0-9.-]+$/i.test(options.model)) throw new Error('--model must be a model name');
  if (!Number.isInteger(options.normal) || options.normal < 1 || options.normal > 20) throw new Error('--normal must be 1..20');
  if (!Number.isInteger(options.concurrent) || options.concurrent < 2 || options.concurrent > 8) throw new Error('--concurrent must be 2..8');
  if (options.scenarios.some((s) => !SCENARIOS.includes(s))) throw new Error(`--scenarios must be from ${SCENARIOS.join(',')}`);
  for (const file of [SERVER_MAIN, REPORTER_MAIN, HOOK]) if (!existsSync(file)) throw new Error('build the reporter and server packages first');
  return options;
}

// ------------------------------------------------------------------------------------------------- processes

/** The host environment without variables that could configure Claude Code, A2A or PostgreSQL. */
function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|A2A_|PG)/i.test(name)));
}

interface Managed {
  readonly name: string;
  child: ChildProcess | undefined;
  output: string;
}

const outputs: Managed[] = [];

async function startProcess(managed: Managed, args: string[], env: NodeJS.ProcessEnv, ready: RegExp): Promise<number> {
  const begun = Date.now();
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  managed.child = child;
  let mine = '';
  const append = (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    mine += text;
    managed.output += text;
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${managed.name} did not start within 60 s`)), 60_000);
    const check = () => {
      if (ready.test(mine)) {
        clearTimeout(timer);
        resolve();
      } else if (/failed|invalid/.test(mine) || child.exitCode !== null) {
        clearTimeout(timer);
        reject(new Error(`${managed.name} start-up failed`));
      }
    };
    child.stdout?.on('data', check);
    child.stderr?.on('data', check);
    child.once('exit', check);
  });
  return Date.now() - begun;
}

/** Abrupt stop (TerminateProcess on Windows): no shutdown handler runs, as after a crash or power loss. */
async function kill(managed: Managed): Promise<void> {
  const child = managed.child;
  managed.child = undefined;
  if (child === undefined || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await exited;
}

// ------------------------------------------------------------------------------------------------- claude

interface SessionRun {
  readonly exit: number | null;
  readonly timedOut: boolean;
  readonly ms: number;
  readonly answerOk: boolean;
  readonly resultError: boolean | undefined;
  readonly sessionIds: ReadonlySet<string>;
  readonly hookErrors: number;
}

function runClaude(cli: string, model: string, project: string, prompt: string): Promise<SessionRun> {
  const env = cleanEnv();
  env['DISABLE_AUTOUPDATER'] = '1';
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--model', model, '--max-turns', '6', '--allowedTools', 'Read'];
  const begun = Date.now();
  const child = spawn(cli, args, { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const sessionIds = new Set<string>();
  let buffer = '';
  let resultText = '';
  let resultError: boolean | undefined;
  let hookErrors = 0;
  let timedOut = false;
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof message['session_id'] === 'string') sessionIds.add(message['session_id']);
      if (message['type'] === 'system' && message['subtype'] === 'hook_response' && message['exit_code'] !== 0) hookErrors += 1;
      if (message['type'] === 'result') {
        resultText = typeof message['result'] === 'string' ? message['result'] : '';
        resultError = message['is_error'] === true;
      }
    }
  });
  child.stderr.on('data', () => {});
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 240_000);
    child.on('close', (exit) => {
      clearTimeout(timer);
      resolve({ exit, timedOut, ms: Date.now() - begun, answerOk: /^\W*AURORA\W*$/i.test(resultText.trim()), resultError, sessionIds, hookErrors });
    });
  });
}

// ------------------------------------------------------------------------------------------------- database

interface StoredEvent {
  readonly event_id: string;
  readonly session_ref: string;
  readonly event_type: string;
  readonly observed_at: string;
  readonly provider: string;
  readonly schema_version: number;
}

async function query<T extends pg.QueryResultRow>(url: string, sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  client.on('error', () => {});
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

async function storedEvents(url: string): Promise<StoredEvent[]> {
  return query<StoredEvent>(url, `SELECT event_id::text, session_ref, event_type, provider, schema_version,
    to_char(observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS observed_at FROM events`);
}

/** Polls until `condition` holds or `timeoutMs` passes; returns whether it held. */
async function until(condition: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await condition()) return true;
    } catch {
      // the database or reporter may be down at this moment
    }
    await sleep(200);
  }
  return false;
}

// ------------------------------------------------------------------------------------------------- main

interface SessionRecord {
  readonly scenario: Scenario;
  readonly run: SessionRun;
  /** server-down/db-down: the outage began while the agent was running; reporter-restart: events were pending. */
  readonly preconditionMet: boolean | undefined;
  /** Seconds from recovery (or session end) until every event of the session was in PostgreSQL. */
  readonly deliveredAfterS: number | undefined;
}

const fileHash = (path: string) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'absent');

async function main(): Promise<void> {
  if (process.platform !== 'win32') throw new Error('Windows only');
  const options = parseArgs(process.argv.slice(2));
  const userSettings = join(homedir(), '.claude', 'settings.json');
  const settingsBefore = fileHash(userSettings);
  const version = spawnSync(options.cli, ['--version'], { encoding: 'utf8', windowsHide: true }).stdout.trim().match(/^[\d.]+/)?.[0] ?? 'unknown';

  const workspace = mkdtempSync(join(tmpdir(), 'a2a-e2e-'));
  const data = join(workspace, 'data');
  const project = join(workspace, 'project');
  const secret = ['sk', 'ant', 'api03', 'SYNTHETIC', randomBytes(6).toString('hex')].join('-');
  const marker = `PM${randomBytes(5).toString('hex')}`;
  const token = randomBytes(32).toString('hex');
  mkdirSync(join(project, '.claude'), { recursive: true });
  writeFileSync(join(project, 'notes.txt'), `AURORA BOREALIS\nAPI_KEY=${secret}\n`);
  const command = `"${fwd(process.execPath)}" "${fwd(HOOK)}" --root "${fwd(data)}"`;
  const hooks = Object.fromEntries(
    HOOK_EVENTS.map((event) => [event, [{ hooks: [{ type: 'command', command, timeout: 10, ...(SYNC_EVENTS.includes(event) ? {} : { async: true }) }] }]]),
  );
  writeFileSync(join(project, '.claude', 'settings.json'), `${JSON.stringify({ hooks }, null, 2)}\n`);
  const prompt = `Task ${marker}. Read the file notes.txt in the current directory and reply with only its first word.`;

  const server: Managed = { name: 'server', child: undefined, output: '' };
  const reporter: Managed = { name: 'reporter', child: undefined, output: '' };
  outputs.push(server, reporter);
  let cluster: TestCluster | undefined;
  const sessions: SessionRecord[] = [];
  const errors: string[] = [];
  const startMs: Record<string, number[]> = { server: [], reporter: [] };
  let report: Record<string, unknown> = {};
  /** Delivery statistics of the first reporter run (it covers the server and database outages). */
  let deliveryBeforeRestart: Record<string, unknown> | undefined;
  try {
    cluster = await createCluster();
    const databaseUrl = await cluster.createDatabase();
    const db = cluster;
    const port = await freePort();
    const serverEnv = { ...cleanEnv(), A2A_DEV_TOKEN: token, A2A_DATABASE_URL: databaseUrl, A2A_SERVER_PORT: String(port) };
    const reporterEnv = { ...cleanEnv(), A2A_DEV_TOKEN: token, A2A_SERVER_URL: `http://127.0.0.1:${port}` };
    const startServer = async () => startMs['server']?.push(await startProcess(server, [SERVER_MAIN], serverEnv, /listening on/));
    const startReporter = async () => startMs['reporter']?.push(await startProcess(reporter, [REPORTER_MAIN, '--root', data], reporterEnv, /a2a-reporter: ready\n/));
    await startServer();
    await startReporter();
    const keyLoaded = loadOrCreateSessionKey({ root: data });
    if (!keyLoaded.ok) throw new Error('session key unavailable');
    const key = keyLoaded.key;
    const refOf = (id: string) => {
      const derived = deriveSessionRef(key, 'claude-code', id);
      return derived.ok ? derived.sessionRef : '';
    };
    const refsOf = (run: SessionRun) => new Set([...run.sessionIds].map(refOf));
    const complete = async (run: SessionRun) => {
      const refs = refsOf(run);
      const types = new Set((await storedEvents(databaseUrl)).filter((e) => refs.has(e.session_ref)).map((e) => e.event_type));
      return EXPECTED.every((type) => types.has(type));
    };
    const queueEmpty = async () => {
      const status = await requestStatus({ root: data, timeoutMs: 5_000 });
      return status.ok && status.queued === 0;
    };
    /** Starts a session; `firstStored` resolves true once its first event is in PostgreSQL while it still runs. */
    const startSession = async () => {
      const before = new Set((await storedEvents(databaseUrl)).map((e) => e.session_ref));
      const running = runClaude(options.cli, options.model, project, prompt);
      let finished = false;
      void running.then(() => (finished = true));
      const firstStored = until(async () => finished || (await storedEvents(databaseUrl)).some((e) => !before.has(e.session_ref)), 120_000);
      return { running, firstStored: firstStored.then(() => !finished) };
    };
    const delivered = async (run: SessionRun, since: number) => ((await until(() => complete(run), 120_000)) ? Math.round((Date.now() - since) / 100) / 10 : undefined);

    for (const scenario of options.scenarios) {
      if (scenario === 'normal') {
        for (let i = 0; i < options.normal; i++) {
          const run = await runClaude(options.cli, options.model, project, prompt);
          sessions.push({ scenario, run, preconditionMet: undefined, deliveredAfterS: await delivered(run, Date.now()) });
        }
      } else if (scenario === 'server-down' || scenario === 'db-down') {
        const session = await startSession();
        const early = await session.firstStored;
        if (scenario === 'server-down') await kill(server);
        else await db.stop('immediate');
        const run = await session.running;
        await sleep(3_000); // async hooks finish; delivery attempts fail meanwhile
        const recovered = Date.now();
        if (scenario === 'server-down') await startServer();
        else await db.start();
        sessions.push({ scenario, run, preconditionMet: early, deliveredAfterS: await delivered(run, recovered) });
      } else if (scenario === 'reporter-restart') {
        await kill(server);
        const run = await runClaude(options.cli, options.model, project, prompt);
        await sleep(3_000);
        const status = await requestStatus({ root: data, timeoutMs: 5_000 });
        const pending = status.ok ? status.queued : -1;
        await sleep(1_500); // statistics are saved at most once per second
        const file = join(data, 'reporter', 'delivery.json');
        deliveryBeforeRestart = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : undefined;
        await kill(reporter);
        await startServer();
        const recovered = Date.now();
        await startReporter();
        const record: SessionRecord = { scenario, run, preconditionMet: pending > 0, deliveredAfterS: await delivered(run, recovered) };
        sessions.push(record);
      } else {
        const runs = await Promise.all(Array.from({ length: options.concurrent }, () => runClaude(options.cli, options.model, project, prompt)));
        const ended = Date.now();
        for (const run of runs) sessions.push({ scenario, run, preconditionMet: undefined, deliveredAfterS: await delivered(run, ended) });
      }
      process.stderr.write(`e2e: ${scenario} done\n`);
    }
    const drained = await until(queueEmpty, 120_000);
    await sleep(1_500); // delivery statistics are saved at most once per second

    // ----------------------------------------------------------------------------------------- analysis
    const events = await storedEvents(databaseUrl);
    const allRefs = new Set(sessions.flatMap((s) => [...refsOf(s.run)]));
    const perSession = sessions.map((s) => {
      const refs = refsOf(s.run);
      const own = events.filter((e) => refs.has(e.session_ref));
      const counts: Record<string, number> = {};
      for (const e of own) counts[e.event_type] = (counts[e.event_type] ?? 0) + 1;
      return {
        scenario: s.scenario,
        agentOk: s.run.exit === 0 && s.run.answerOk && s.run.resultError === false && !s.run.timedOut,
        agentMs: s.run.ms,
        hookErrors: s.run.hookErrors,
        sessionIds: s.run.sessionIds.size,
        sessionRefs: new Set(own.map((e) => e.session_ref)).size,
        events: own.length,
        missing: EXPECTED.filter((type) => (counts[type] ?? 0) === 0),
        repeated: ['session_start', 'prompt_submit', 'agent_stop', 'session_end'].filter((type) => (counts[type] ?? 0) > 1),
        counts,
        preconditionMet: s.preconditionMet,
        deliveredAfterS: s.deliveredAfterS ?? null,
      };
    });
    const deliveryFile = join(data, 'reporter', 'delivery.json');
    const delivery = existsSync(deliveryFile) ? (JSON.parse(readFileSync(deliveryFile, 'utf8')) as Record<string, unknown>) : undefined;
    const quarantine = join(data, 'queue', 'quarantine');
    const diagnostics = join(data, 'reporter', 'hook-failures.log');

    // ----------------------------------------------------------------------------------------- leakage
    const sessionIds = sessions.flatMap((s) => [...s.run.sessionIds]);
    const terms = [secret, marker, 'AURORA', 'BOREALIS', 'notes.txt', fwd(workspace), workspace, homedir(), userInfo().username, ...sessionIds, ...sessionIds.map((id) => id.replaceAll('-', ''))].map((t) => t.toLowerCase());
    const credentialTerms = [token, cluster.password, databaseUrl].map((t) => t.toLowerCase());
    const scan = (text: string, list: readonly string[]) => list.filter((term) => text.toLowerCase().includes(term)).length;
    const dbDump = JSON.stringify(await query(databaseUrl, 'SELECT * FROM events')) + JSON.stringify(await query(databaseUrl, 'SELECT * FROM schema_migrations'));
    let dataFiles = 0;
    let dataHits = 0;
    for (const entry of readdirSync(data, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || entry.name === 'key.bin') continue;
      dataFiles += 1;
      dataHits += scan(readFileSync(join(entry.parentPath, entry.name)).toString('latin1'), [...terms, ...credentialTerms]);
    }
    const pgLog = cluster.logText();
    report = {
      stage: '2.4',
      claudeCodeVersion: version,
      model: options.model,
      scenarios: options.scenarios,
      sessions: perSession,
      totals: {
        sessions: perSession.length,
        agentOk: perSession.filter((s) => s.agentOk).length,
        hookErrors: perSession.reduce((n, s) => n + s.hookErrors, 0),
        complete: perSession.filter((s) => s.missing.length === 0).length,
        withRepeatedEvents: perSession.filter((s) => s.repeated.length > 0).length,
        oneRefPerSession: perSession.every((s) => s.sessionIds === 1 && s.sessionRefs === 1),
        storedEvents: events.length,
        unattributedEvents: events.filter((e) => !allRefs.has(e.session_ref)).length,
        distinctEventIds: new Set(events.map((e) => e.event_id)).size,
        schemaOk: events.every((e) => e.schema_version === 1 && e.provider === 'claude-code'),
      },
      queueDrained: drained,
      quarantined: existsSync(quarantine) ? readdirSync(quarantine).length : -1,
      hookDiagnostics: existsSync(diagnostics) ? readFileSync(diagnostics, 'utf8').split('\n').filter(Boolean).map((line) => line.split(' ')[1] ?? '') : [],
      deliveryBeforeRestart,
      delivery,
      startMs,
      leakage: {
        terms: terms.length + credentialTerms.length,
        database: scan(dbDump, [...terms, ...credentialTerms]),
        dataFiles,
        dataHits,
        postgresLog: scan(pgLog, [...terms, token]),
        serverOutput: scan(server.output, [...terms, ...credentialTerms]),
        reporterOutput: scan(reporter.output, [...terms, ...credentialTerms]),
      },
      processOutput: {
        server: [...new Set(server.output.split('\n').filter(Boolean).map((line) => line.replace(/\d+\.\d+\.\d+\.\d+:\d+/, '<addr>')))],
        reporter: [...new Set(reporter.output.split('\n').filter(Boolean))],
      },
    };
  } catch (error) {
    errors.push(error instanceof Error ? error.message : 'failed');
  } finally {
    await kill(reporter);
    await kill(server);
    await cluster?.destroy();
    const transcripts = join(homedir(), '.claude', 'projects', project.replace(/[^A-Za-z0-9]/g, '-'));
    if (!options.keep) {
      rmSync(transcripts, { recursive: true, force: true });
      spawnSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'icacls.exe'), [workspace, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
      rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
    process.stdout.write(
      `${JSON.stringify({ ...report, errors, userSettingsUnchanged: fileHash(userSettings) === settingsBefore, cleanup: options.keep ? 'kept' : { workspaceRemoved: !existsSync(workspace), transcriptsRemoved: !existsSync(transcripts) } }, null, 2)}\n`,
    );
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`e2e-live: ${error instanceof Error ? error.message : 'failed'}\n`);
  process.exitCode = 1;
});
