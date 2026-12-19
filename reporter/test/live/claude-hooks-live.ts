/**
 * Live Claude Code hook-registration comparison (Stage 1.6.1). NOT part of `npm test`: it runs real Claude Code
 * sessions, which use the signed-in account's quota. Windows only (the reporter's storage protection is).
 *
 *   npm run build
 *   node dist/test/live/claude-hooks-live.js --cli <path to claude.exe> [--sessions 5] [--unavailable 2]
 *        [--configs none,async,sync,hybrid] [--model haiku] [--keep]
 *
 * Configurations: `none` (no hooks, control), `async` (all nine events async), `sync` (all synchronous),
 * `hybrid` (Stop, StopFailure and SessionEnd synchronous, the rest async).
 *
 * Isolation: a fresh temporary workspace holds the A2A data directory and one throwaway project per
 * configuration whose `.claude/settings.json` registers the production launcher (`dist/src/hook.js --root
 * <data dir>`). Global and user settings are never written (their hash is compared before and after). The
 * production reporter (`dist/src/reporter-main.js`) runs as a child process. Claude Code runs in `-p` mode
 * with host `CLAUDE*`/`ANTHROPIC*` variables removed. Sessions of the configurations are interleaved.
 * Afterwards the workspace and the Claude Code transcript folders of the throwaway projects are deleted
 * (`--keep` keeps both).
 *
 * Output: one JSON document on stdout with sanitized results only — event types and counts, relative times,
 * booleans and fixed codes. Session IDs, prompts, paths and payloads are kept in memory and never written.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EVENT_FIELDS, EVENT_TYPES, SCHEMA_VERSION, type NormalizedEvent } from '../../src/event.js';
import { MAX_BATCH_SIZE, openEventQueue } from '../../src/event-queue.js';
import { loadOrCreateSessionKey } from '../../src/key-store.js';
import { deriveSessionRef } from '../../src/session-ref.js';

type Config = 'none' | 'async' | 'sync' | 'hybrid';
const CONFIGS: readonly Config[] = ['none', 'async', 'sync', 'hybrid'];
const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Stop', 'StopFailure', 'SessionEnd'] as const;
const SYNC_EVENTS: Record<Config, readonly string[]> = {
  none: [],
  async: [],
  sync: HOOK_EVENTS,
  hybrid: ['Stop', 'StopFailure', 'SessionEnd'],
};
/** The normalized events one comparable session (read one file with one tool call) should produce. */
const EXPECTED = ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'agent_stop', 'session_end'] as const;
const TERMINAL = ['agent_stop', 'session_end'];

const REPORTER_MAIN = fileURLToPath(new URL('../../src/reporter-main.js', import.meta.url));
const HOOK = fileURLToPath(new URL('../../src/hook.js', import.meta.url));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const fwd = (path: string) => path.replaceAll('\\', '/');

// ------------------------------------------------------------------------------------------------- arguments

function parseArgs(argv: readonly string[]) {
  const options = { cli: '', sessions: 5, unavailable: 2, configs: ['none', 'async', 'sync', 'hybrid'] as Config[], model: 'haiku', keep: false };
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    const value = argv[i + 1];
    if (name === '--keep') {
      options.keep = true;
      continue;
    }
    if (value === undefined) {
      throw new Error(`missing value for ${String(name)}`);
    }
    i += 1;
    if (name === '--cli') options.cli = value;
    else if (name === '--sessions') options.sessions = Number(value);
    else if (name === '--unavailable') options.unavailable = Number(value);
    else if (name === '--model') options.model = value;
    else if (name === '--configs') options.configs = value.split(',') as Config[];
    else throw new Error(`unknown option ${name}`);
  }
  if (options.cli === '' || !existsSync(options.cli)) throw new Error('--cli <path to an existing claude executable> is required');
  if (!Number.isInteger(options.sessions) || options.sessions < 1 || options.sessions > 50) throw new Error('--sessions must be 1..50');
  if (!Number.isInteger(options.unavailable) || options.unavailable < 0 || options.unavailable > 20) throw new Error('--unavailable must be 0..20');
  if (options.configs.some((config) => !CONFIGS.includes(config))) throw new Error(`--configs must be from ${CONFIGS.join(',')}`);
  if (!/^[a-z0-9.-]+$/i.test(options.model)) throw new Error('--model must be a model name');
  return options;
}

// ------------------------------------------------------------------------------------------------- workspace

interface Workspace {
  readonly root: string;
  readonly data: string;
  readonly projects: Map<Config, string>;
  readonly secret: string;
  readonly marker: string;
}

function createWorkspace(configs: readonly Config[]): Workspace {
  const root = mkdtempSync(join(tmpdir(), 'a2a-live-'));
  const data = join(root, 'data');
  const secret = ['sk', 'ant', 'api03', 'SYNTHETIC', randomBytes(6).toString('hex')].join('-');
  const marker = `PM${randomBytes(5).toString('hex')}`;
  const projects = new Map<Config, string>();
  for (const config of configs) {
    const project = join(root, `project-${config}`);
    mkdirSync(project);
    writeFileSync(join(project, 'notes.txt'), `AURORA BOREALIS\nAPI_KEY=${secret}\n`);
    if (config !== 'none') {
      mkdirSync(join(project, '.claude'));
      const command = `"${fwd(process.execPath)}" "${fwd(HOOK)}" --root "${fwd(data)}"`;
      const hooks: Record<string, unknown> = {};
      for (const event of HOOK_EVENTS) {
        const sync = SYNC_EVENTS[config].includes(event);
        hooks[event] = [{ hooks: [{ type: 'command', command, timeout: 10, ...(sync ? {} : { async: true }) }] }];
      }
      writeFileSync(join(project, '.claude', 'settings.json'), `${JSON.stringify({ hooks }, null, 2)}\n`);
    }
    projects.set(config, project);
  }
  return { root, data, projects, secret, marker };
}

/** Claude Code's per-project folder name: the absolute project path with every non-alphanumeric character as '-'. */
const transcriptFolder = (project: string) => join(homedir(), '.claude', 'projects', project.replace(/[^A-Za-z0-9]/g, '-'));

function removeWorkspace(workspace: Workspace): { workspaceRemoved: boolean; transcriptFoldersRemoved: number } {
  let transcriptFoldersRemoved = 0;
  for (const project of workspace.projects.values()) {
    const folder = transcriptFolder(project);
    if (existsSync(folder)) {
      rmSync(folder, { recursive: true, force: true });
      transcriptFoldersRemoved += 1;
    }
  }
  // The A2A directories are owner-only with protected DACLs; reset them so deletion cannot be refused.
  spawnSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'icacls.exe'), [workspace.root, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  rmSync(workspace.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  return { workspaceRemoved: !existsSync(workspace.root), transcriptFoldersRemoved };
}

// ------------------------------------------------------------------------------------------------- reporter

let reporter: ChildProcess | undefined;

async function startReporter(data: string): Promise<number> {
  const begun = Date.now();
  const child = spawn(process.execPath, [REPORTER_MAIN, '--root', data], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  reporter = child;
  let stderr = '';
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('reporter did not start within 30 s')), 30_000);
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.includes('ready')) {
        clearTimeout(timer);
        resolve();
      } else if (stderr.includes('failed')) {
        clearTimeout(timer);
        reject(new Error(`reporter start-up failed: ${stderr.trim().slice(0, 120)}`));
      }
    });
  });
  return Date.now() - begun;
}

/** Abrupt stop (TerminateProcess on Windows), as after a crash. */
async function stopReporter(): Promise<void> {
  const child = reporter;
  reporter = undefined;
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
  readonly stderrBytes: number;
}

function runClaude(cli: string, model: string, project: string, prompt: string): Promise<SessionRun> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC)/i.test(name)));
  env['DISABLE_AUTOUPDATER'] = '1';
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--model', model, '--max-turns', '6', '--allowedTools', 'Read'];
  const begun = Date.now();
  const child = spawn(cli, args, { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const sessionIds = new Set<string>();
  let buffer = '';
  let resultText = '';
  let resultError: boolean | undefined;
  let hookErrors = 0;
  let stderrBytes = 0;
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
  child.stderr.on('data', (chunk: Buffer) => (stderrBytes += chunk.length));
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 240_000);
    child.on('close', (exit) => {
      clearTimeout(timer);
      resolve({ exit, timedOut, ms: Date.now() - begun, answerOk: /^\W*AURORA\W*$/i.test(resultText.trim()), resultError, sessionIds, hookErrors, stderrBytes });
    });
  });
}

// ------------------------------------------------------------------------------------------------- queue

function storedEvents(data: string): NormalizedEvent[] {
  const opened = openEventQueue({ root: data });
  if (!opened.ok) throw new Error(`queue: ${opened.error.code}`);
  const events: NormalizedEvent[] = [];
  const read = opened.queue.readBatch(MAX_BATCH_SIZE);
  if (!read.ok) throw new Error(`queue read: ${read.error.code}`);
  events.push(...read.events);
  if (events.length >= MAX_BATCH_SIZE) throw new Error('more stored events than one batch; reduce the run size');
  return events;
}

function schemaOk(event: NormalizedEvent): boolean {
  return (
    Object.keys(event).sort().join(',') === [...EVENT_FIELDS].sort().join(',') &&
    event.schema_version === SCHEMA_VERSION &&
    event.provider === 'claude-code' &&
    (EVENT_TYPES as readonly string[]).includes(event.event_type) &&
    !Number.isNaN(Date.parse(event.observed_at))
  );
}

function diagnosticReasons(data: string): string[] {
  const file = join(data, 'reporter', 'hook-failures.log');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => (/^\d{4}-\d\d-\d\dT[\d:.]+Z [a-z_]+$/.test(line) ? (line.split(' ')[1] ?? '') : 'unexpected_format'));
}

// ------------------------------------------------------------------------------------------------- analysis

interface SessionResult {
  readonly config: Config;
  readonly kind: 'normal' | 'unavailable';
  readonly exit: number | null;
  readonly timedOut: boolean;
  readonly answerOk: boolean;
  readonly resultError: boolean | undefined;
  readonly ms: number;
  readonly hookErrors: number;
  readonly stderrBytes: number;
  readonly sessionIdCount: number;
  readonly delivered: Record<string, number>;
  readonly missing: string[];
  readonly allSchemaOk: boolean;
  /** Events stored in this period whose session_ref is not that of this session. */
  readonly unattributed: number;
  /** Distinct session references among this session's events. */
  readonly refs: number;
  /** Non-terminal events received after agent_stop, and how many at the same millisecond. */
  readonly afterStop: number;
  readonly tiedWithStop: number;
  readonly stopAfterEnd: boolean;
  readonly anyAfterEnd: number;
  /** Receipt offsets (ms from session_start) of the terminal events, when present. */
  readonly stopAt: number | undefined;
  readonly endAt: number | undefined;
  readonly diagnostics: string[];
}

function analyse(config: Config, kind: SessionResult['kind'], run: SessionRun, events: readonly NormalizedEvent[], key: unknown, diagnostics: string[]): SessionResult {
  const refs = new Set([...run.sessionIds].map((id) => {
    const derived = deriveSessionRef(key, 'claude-code', id);
    return derived.ok ? derived.sessionRef : '';
  }));
  const own = events.filter((event) => refs.has(event.session_ref)).sort((a, b) => a.observed_at.localeCompare(b.observed_at));
  const time = (event: NormalizedEvent) => Date.parse(event.observed_at);
  const delivered: Record<string, number> = {};
  for (const event of own) delivered[event.event_type] = (delivered[event.event_type] ?? 0) + 1;
  const stop = own.filter((event) => event.event_type === 'agent_stop').at(-1);
  const end = own.find((event) => event.event_type === 'session_end');
  const start = own.find((event) => event.event_type === 'session_start');
  const nonTerminal = own.filter((event) => !TERMINAL.includes(event.event_type));
  return {
    config,
    kind,
    exit: run.exit,
    timedOut: run.timedOut,
    answerOk: run.answerOk,
    resultError: run.resultError,
    ms: run.ms,
    hookErrors: run.hookErrors,
    stderrBytes: run.stderrBytes,
    sessionIdCount: run.sessionIds.size,
    delivered,
    missing: kind === 'normal' && config !== 'none' ? EXPECTED.filter((type) => (delivered[type] ?? 0) === 0) : [],
    allSchemaOk: events.every(schemaOk),
    unattributed: events.length - own.length,
    refs: new Set(own.map((event) => event.session_ref)).size,
    afterStop: stop === undefined ? 0 : nonTerminal.filter((event) => time(event) > time(stop)).length,
    tiedWithStop: stop === undefined ? 0 : nonTerminal.filter((event) => time(event) === time(stop)).length,
    stopAfterEnd: stop !== undefined && end !== undefined && time(stop) > time(end),
    anyAfterEnd: end === undefined ? 0 : own.filter((event) => event !== end && time(event) > time(end)).length,
    stopAt: stop !== undefined && start !== undefined ? time(stop) - time(start) : undefined,
    endAt: end !== undefined && start !== undefined ? time(end) - time(start) : undefined,
    diagnostics,
  };
}

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? undefined : (sorted[Math.floor((sorted.length - 1) / 2)] ?? 0) / 2 + (sorted[Math.ceil((sorted.length - 1) / 2)] ?? 0) / 2;
};

function summarise(config: Config, results: readonly SessionResult[]) {
  const normal = results.filter((result) => result.config === config && result.kind === 'normal');
  const down = results.filter((result) => result.config === config && result.kind === 'unavailable');
  const expectedTotal = config === 'none' ? 0 : normal.length * EXPECTED.length;
  const deliveredExpected = normal.reduce((sum, result) => sum + EXPECTED.filter((type) => (result.delivered[type] ?? 0) > 0).length, 0);
  const perType = Object.fromEntries(EXPECTED.map((type) => [type, normal.filter((result) => (result.delivered[type] ?? 0) > 0).length]));
  const ms = normal.map((result) => result.ms);
  return {
    config,
    sessions: normal.length,
    agentOk: normal.filter((result) => result.exit === 0 && result.answerOk && !result.resultError && !result.timedOut).length,
    hookErrors: normal.reduce((sum, result) => sum + result.hookErrors, 0),
    deliveryRate: expectedTotal === 0 ? undefined : deliveredExpected / expectedTotal,
    deliveredPerType: config === 'none' ? undefined : perType,
    missingStop: config === 'none' ? undefined : normal.filter((result) => result.missing.includes('agent_stop')).length,
    missingSessionEnd: config === 'none' ? undefined : normal.filter((result) => result.missing.includes('session_end')).length,
    agentMs: { median: median(ms), min: Math.min(...ms), max: Math.max(...ms) },
    correlation: {
      oneSessionIdPerRun: normal.every((result) => result.sessionIdCount === 1),
      oneRefPerSession: config === 'none' ? undefined : normal.every((result) => result.refs === 1),
      unattributedEvents: normal.reduce((sum, result) => sum + result.unattributed, 0),
    },
    ordering: config === 'none' ? undefined : {
      nonTerminalAfterStop: normal.reduce((sum, result) => sum + result.afterStop, 0),
      nonTerminalTiedWithStop: normal.reduce((sum, result) => sum + result.tiedWithStop, 0),
      stopAfterSessionEnd: normal.filter((result) => result.stopAfterEnd).length,
      eventsAfterSessionEnd: normal.reduce((sum, result) => sum + result.anyAfterEnd, 0),
      stopAtMs: normal.map((result) => result.stopAt ?? null),
      sessionEndAtMs: normal.map((result) => result.endAt ?? null),
    },
    schemaOk: normal.every((result) => result.allSchemaOk),
    unavailable: down.length === 0 ? undefined : {
      sessions: down.length,
      agentOk: down.filter((result) => result.exit === 0 && result.answerOk && !result.resultError && !result.timedOut).length,
      hookErrors: down.reduce((sum, result) => sum + result.hookErrors, 0),
      agentMsMedian: median(down.map((result) => result.ms)),
      eventsStored: down.reduce((sum, result) => sum + Object.values(result.delivered).reduce((a, b) => a + b, 0), 0),
      diagnosticsPerSession: down.map((result) => result.diagnostics.length),
      diagnosticReasons: [...new Set(down.flatMap((result) => result.diagnostics))],
    },
  };
}

// ------------------------------------------------------------------------------------------------- leakage

function leakageScan(workspace: Workspace, sessionIds: ReadonlySet<string>, key: Buffer | undefined): { files: number; terms: number; hits: number } {
  const terms = [
    workspace.secret, workspace.marker, 'AURORA', 'BOREALIS', 'notes.txt', fwd(workspace.root), workspace.root, homedir(), userInfo().username,
    ...[...sessionIds].flatMap((id) => [id, id.replaceAll('-', '')]),
  ].map((term) => term.toLowerCase());
  let files = 0;
  let hits = 0;
  for (const entry of readdirSync(workspace.data, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name === 'key.bin') continue;
    files += 1;
    const bytes = readFileSync(join(entry.parentPath, entry.name));
    const text = bytes.toString('latin1').toLowerCase();
    hits += terms.filter((term) => text.includes(term)).length;
    if (key !== undefined && (bytes.includes(key) || text.includes(key.toString('hex')))) hits += 1;
  }
  return { files, terms: terms.length, hits };
}

const fileHash = (path: string) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'absent');

// ------------------------------------------------------------------------------------------------- main

async function main(): Promise<void> {
  if (process.platform !== 'win32') throw new Error('Windows only');
  const options = parseArgs(process.argv.slice(2));
  const userSettings = join(homedir(), '.claude', 'settings.json');
  const settingsBefore = fileHash(userSettings);
  const workspace = createWorkspace(options.configs);
  const prompt = `Task ${workspace.marker}. Read the file notes.txt in the current directory and reply with only its first word.`;
  const results: SessionResult[] = [];
  const allSessionIds = new Set<string>();
  const version = spawnSync(options.cli, ['--version'], { encoding: 'utf8', windowsHide: true }).stdout.trim().match(/^[\d.]+/)?.[0] ?? 'unknown';
  let key: unknown;
  const reporterStartMs: number[] = [];
  let cleanup: ReturnType<typeof removeWorkspace> | undefined;
  try {
    reporterStartMs.push(await startReporter(workspace.data));
    const loaded = loadOrCreateSessionKey({ root: workspace.data });
    if (!loaded.ok) throw new Error(`key: ${loaded.error.code}`);
    key = loaded.key;
    const runOne = async (config: Config, kind: SessionResult['kind']) => {
      const project = workspace.projects.get(config) as string;
      const before = new Set(storedEvents(workspace.data).map((event) => event.event_id));
      const diagnosticsBefore = diagnosticReasons(workspace.data).length;
      const run = await runClaude(options.cli, options.model, project, prompt);
      run.sessionIds.forEach((id) => allSessionIds.add(id));
      await sleep(4_000); // let backgrounded async hooks finish or be terminated
      const fresh = storedEvents(workspace.data).filter((event) => !before.has(event.event_id));
      const result = analyse(config, kind, run, fresh, key, diagnosticReasons(workspace.data).slice(diagnosticsBefore));
      results.push(result);
      process.stderr.write(`${config} ${kind}: exit ${String(run.exit)}, ${run.ms} ms, events ${fresh.length}, missing [${result.missing.join(',')}]\n`);
    };
    for (let round = 0; round < options.sessions; round += 1) {
      for (const config of options.configs) await runOne(config, 'normal');
    }
    if (options.unavailable > 0) {
      await stopReporter();
      for (let round = 0; round < options.unavailable; round += 1) {
        for (const config of options.configs.filter((c) => c !== 'none')) await runOne(config, 'unavailable');
      }
      reporterStartMs.push(await startReporter(workspace.data));
    }
  } finally {
    await stopReporter();
    const keyFile = join(workspace.data, 'session-key', 'key.bin');
    const keyBytes = existsSync(keyFile) ? readFileSync(keyFile).subarray(5, 37) : undefined;
    const leakage = existsSync(workspace.data) ? leakageScan(workspace, allSessionIds, keyBytes) : undefined;
    const stored = existsSync(workspace.data) ? storedEvents(workspace.data) : [];
    if (!options.keep) cleanup = removeWorkspace(workspace);
    const report = {
      stage: '1.6.1',
      claudeCodeVersion: version,
      model: options.model,
      sessionsPerConfig: options.sessions,
      unavailableSessionsPerConfig: options.unavailable,
      reporterStartMs,
      summaries: options.configs.map((config) => summarise(config, results)),
      storedEvents: stored.length,
      storedSchemaOk: stored.every(schemaOk),
      distinctSessionsSeen: allSessionIds.size,
      leakage,
      userSettingsUnchanged: fileHash(userSettings) === settingsBefore,
      cleanup: cleanup ?? 'kept',
    };
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`claude-hooks-live: ${error instanceof Error ? error.message : 'failed'}\n`);
  process.exitCode = 1;
});
