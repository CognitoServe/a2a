/**
 * The device command (D-039): sets A2A up on this computer, and takes it off again.
 *
 *   node reporter/dist/src/a2a.js setup <https://server> <enrollment code> [--claude] [--codex] [--antigravity] [--user | --project <folder>]
 *        [--label <device label>] [--ca <PEM file>] [--keep-queued | --discard-queued] [--autostart] [--yes]
 *   node reporter/dist/src/a2a.js hooks  <install|uninstall> [--claude] [--codex] [--antigravity] (--user | --project <folder>) [--yes]
 *   node reporter/dist/src/a2a.js start | stop | status [--project <folder>]
 *   node reporter/dist/src/a2a.js label  <folder> (--name <label> [--branch] | --remove) [--yes]
 *   node reporter/dist/src/a2a.js remove [--project <folder>] [--delete-data] [--yes]
 *   node reporter/dist/src/a2a.js personal on [--retention-days <n>] [--max-mb <n>] [--yes] | off | status | open | delete --all [--library] [--yes]
 *
 * - `setup`, `hooks`, `label` and `remove` change nothing without `--yes`: they say what they would do. The scope is always
 *   named: `--user` (every session of this user) or `--project` (sessions working in that folder).
 * - `setup` checks every settings file before it uses the code, then enrolls (`enroll-main.ts`), starts the reporter
 *   in the background and adds the hooks (`hook-install.ts`).
 * - `--autostart` starts the reporter when this user signs in to Windows: one script in the user's Startup folder.
 * - `label` names a folder: sessions working in it carry that name, and with `--branch` the current branch (D-040).
 * - `remove` takes away the hooks (user settings, and the named project's), the start-up script and the running
 *   reporter. The session key, queue and credential stay unless `--delete-data` is given. The server keeps the device
 *   until it is revoked in the dashboard.
 * - `personal` turns personal history on or off (Level 2, D-053): exact prompts and final messages, encrypted on this
 *   computer, never sent to the server. `open` prints the link to the local viewer.
 * Every command takes `--root <absolute path>` (default `%USERPROFILE%\.a2a`). Never prints secrets or file contents.
 */

import { KINDS, NOTIFY_FILE, NOTIFY_HISTORY_FILE, parseNotifySettings, readNotifySettings, showToast, toastXml, type HistoryEntry, type Kind, type NotifySettings } from './notify.js';
import { antigravityEnv, USAGE_AGENTS, type UsageAgent, type UsageConfigReport } from './usage-config.js';
import { readUsageToken } from './personal-usage.js';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readCredentials } from './credential.js';
import { askAtTerminal, enroll } from './enroll-main.js';
import { antigravityPrograms, antigravityVersions, PROGRAM_NAME, type AntigravityProgram, type AntigravityVersions } from './antigravity-app.js';
import { PROVIDERS, type Provider } from './event.js';
import { QUEUE_DIRECTORY } from './event-queue.js';
import { hookStates } from './integrations.js';
import { link, unlink, workspaceName, type LinkStep } from './link.js';
import { isLocalOnly, setLocalOnly } from './local-only.js';
import { installManagedProgram, managedProgramDir, prepareManagedHooksDir, windowsMachine, type Machine } from './codex-managed.js';
import { changeHooks, codexManagedDir, configDirFor, describeEnrollment, describeFile, hookSet, PROVIDER_NAME, providerVersion, targetFile, type ChangeReport, type Target } from './hook-install.js';
import { REPORTER_DIRECTORY_NAME, SECRET_FILE_NAME } from './ipc.js';
import { defaultKeyStoreRoot, KEY_DIRECTORY_NAME, protectionFor } from './key-store.js';
import { changeLabel, LABELS_FILE_NAME, readLabels, serializeLabels } from './labels.js';
import { loadOrCreateReporterId, openReporterDirectory, readLastEvents, REPORTER_ID_FILE_NAME, writeAtomically } from './reporter.js';
import { requestPersonal, requestStatus, requestStop } from './reporter-client.js';
import { historyClosed, readGaps, type Gap, type HistoryClosed } from './health.js';
import { FAILURES_FILE_NAME, STOPPED_FILE_NAME } from './spool.js';
import {
  DEFAULT_SETTINGS,
  HISTORY_FILE_NAME,
  isMaxMegabytes,
  isRetentionDays,
  PERSONAL_DIRECTORY_NAME,
  PERSONAL_KEY_FILE_NAME,
  readPersonalSettings,
  serializeSettings,
  SETTINGS_FILE_NAME,
  VIEWER_FILE_NAME,
  USAGE_TOKEN_FILE_NAME,
} from './personal-settings.js';

const HOOK = fileURLToPath(new URL('./hook.js', import.meta.url));
const REPORTER_MAIN = fileURLToPath(new URL('./reporter-main.js', import.meta.url));
const SELF = fileURLToPath(import.meta.url);
export const AUTOSTART_FILE_NAME = 'a2a-reporter.cmd';
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 15_000;

const USAGE = `usage:
  a2a.js setup <https://server> <enrollment code> [--claude] [--codex] [--antigravity] [--user | --project <folder>] [--label <name>] [--ca <PEM file>] [--keep-queued | --discard-queued] [--autostart] [--yes]
    (setup without naming agents connects every agent found here, for this user)
  a2a.js connect [--claude] [--codex] [--antigravity] [--no-autostart] [--yes]   (enrolled, or local-only: connect the agents found here, or only those named)
  a2a.js notify [status | on | off | test | history | set <setting> <value>]   (desktop notifications; settings: quiet HH:MM-HH:MM|none, cooldown <minutes>, stall <minutes>, approval|finished|failure|stalled|server on|off, claude|codex|antigravity on|off)
  a2a.js usage [status | enable | disable] [--claude] [--codex] [--antigravity] [--yes]   (token usage from the agents' own telemetry, kept in personal history)
  a2a.js hooks <install|uninstall> [--claude] [--codex] [--antigravity] (--user | --project <folder>) [--yes]
  a2a.js hooks <install|uninstall> --codex --managed [--yes]   (administrator; every user of this computer, no /hooks review)
  a2a.js link <https://server> [--label <name>] [--ca <PEM file>] [--progress]   (connect this computer by approving it in the browser)
  a2a.js unlink [--yes]   (disconnect this computer from its server; personal history stays)
  a2a.js start | stop | status [--project <folder> | --json]
  a2a.js label <folder> (--name <label> [--branch] | --remove) [--yes]
  a2a.js remove [--project <folder>] [--delete-data] [--yes]
  a2a.js personal on [--retention-days <n>] [--max-mb <n>] [--yes] | off | status | open [--print] | delete --all [--library] [--yes]
  a2a.js local-only on | off | status   (no team server: keep nothing for delivery; personal history keeps working)`;

export interface Io {
  readonly env: NodeJS.ProcessEnv;
  readonly say: (line: string) => void;
  /** Installed provider versions; replaced in tests. */
  readonly version: (provider: Provider) => string | undefined;
  /** Versions of Antigravity's programs; replaced in tests. */
  readonly antigravity?: () => AntigravityVersions;
  readonly ask: () => Promise<boolean>;
  /** Windows checks for --managed; replaced in tests. */
  readonly machine?: Machine;
  /** Opens a link in the default browser; absent in tests. */
  readonly open?: (link: string) => void;
}

class UsageError extends Error {}

const VALUES: readonly string[] = ['--project', '--label', '--ca', '--root', '--name', '--retention-days', '--max-mb'];
/** Each command's flags, besides `--root`. */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  setup: ['--claude', '--codex', '--antigravity', '--user', '--project', '--label', '--ca', '--keep-queued', '--discard-queued', '--autostart', '--yes'],
  hooks: ['--claude', '--codex', '--antigravity', '--user', '--project', '--managed', '--yes'],
  start: [],
  stop: [],
  status: ['--project', '--json'],
  link: ['--label', '--ca', '--progress'],
  unlink: ['--yes'],
  label: ['--name', '--branch', '--remove', '--yes'],
  remove: ['--project', '--delete-data', '--yes'],
  connect: ['--yes', '--no-autostart', '--claude', '--codex', '--antigravity'],
  personal: ['--retention-days', '--max-mb', '--all', '--library', '--yes', '--print'],
  usage: ['--claude', '--codex', '--antigravity', '--yes'],
  notify: [],
  'local-only': [],
};
type Flags = ReadonlyMap<string, string>;

function parse(args: readonly string[], allowed: readonly string[]): { words: string[]; flags: Flags } {
  const words: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (!arg.startsWith('--')) {
      words.push(arg);
      continue;
    }
    const value = VALUES.includes(arg) ? args[++i] : '';
    if (value === undefined || flags.has(arg) || !(arg === '--root' || allowed.includes(arg))) throw new UsageError(USAGE);
    flags.set(arg, value);
  }
  return { words, flags };
}

function targetOf(flags: Flags): Target {
  const project = flags.get('--project');
  const chosen = [flags.has('--user'), project !== undefined, flags.has('--managed')].filter(Boolean).length;
  if (chosen !== 1) throw new UsageError(`choose --user, --project <folder> or (Codex, administrator) --managed\n${USAGE}`);
  if (flags.has('--managed')) {
    if (flags.has('--claude') || flags.has('--antigravity')) throw new UsageError('--managed is for Codex only: the other agents run installed hooks without a review; use --user for them');
    return { kind: 'managed' };
  }
  return project === undefined ? { kind: 'user' } : { kind: 'project', project };
}

const PROVIDER_FLAG: Readonly<Record<Provider, string>> = { 'claude-code': '--claude', codex: '--codex', antigravity: '--antigravity' };
const namesAgents = (flags: Flags) => PROVIDERS.some((provider) => flags.has(PROVIDER_FLAG[provider]));

function providersOf(flags: Flags): Provider[] {
  if (!namesAgents(flags)) throw new UsageError(`choose at least one of --claude, --codex and --antigravity\n${USAGE}`);
  return PROVIDERS.filter((provider) => flags.has(PROVIDER_FLAG[provider]));
}

const configDirOf = (provider: Provider, env: NodeJS.ProcessEnv, target?: Target) =>
  target?.kind === 'managed' ? codexManagedDir(env) : configDirFor(provider, env);
/** The managed hook program's `hook.js` (copied there by `hooks install --codex --managed`). */
const managedHook = (env: NodeJS.ProcessEnv) => join(managedProgramDir(env), 'dist', 'src', 'hook.js');

/** The script that starts the reporter at sign-in, in the user's own Startup folder. */
export function autostartFile(env: NodeJS.ProcessEnv): string | undefined {
  const appData = env['APPDATA'];
  return appData === undefined || !isAbsolute(appData) ? undefined : join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', AUTOSTART_FILE_NAME);
}

/** `chcp 65001` (UTF-8): the paths may hold any character of the user's name. */
function autostartScript(root: string): string {
  if ([process.execPath, SELF, root].some((path) => /["%\r\n]/.test(path))) throw new Error('paths containing " or % cannot be used in the start-up script');
  return `@rem A2A reporter, added by "a2a.js setup --autostart"; removed by "a2a.js remove".\r\n@chcp 65001 >nul\r\n@"${process.execPath}" "${SELF}" start --root "${root}" >nul 2>&1\r\n`;
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const isRunning = async (root: string) => (await requestStatus({ root })).ok;

/** Starts the reporter as a background process of this user, unless one runs already. */
async function startReporterProcess(root: string, env: NodeJS.ProcessEnv): Promise<'started' | 'already running'> {
  rmSync(join(root, REPORTER_DIRECTORY_NAME, STOPPED_FILE_NAME), { force: true });
  if (await isRunning(root)) return 'already running';
  // Without the development variables: this reporter delivers only to the server it was enrolled with.
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !/^A2A_/i.test(name)));
  const child = spawn(process.execPath, [REPORTER_MAIN, '--root', root], { cwd: homedir(), env: clean, detached: true, stdio: 'ignore', windowsHide: true });
  let ended = false;
  child.once('error', () => (ended = true));
  child.once('exit', () => (ended = true));
  child.unref();
  for (const deadline = Date.now() + START_TIMEOUT_MS; Date.now() < deadline && !ended; await sleep(200)) {
    if (await isRunning(root)) return 'started';
  }
  if (await isRunning(root)) return 'already running'; // another start won the race
  throw new Error(`the reporter did not start; run it in this window to see why: node "${REPORTER_MAIN}" --root "${root}"`);
}

/**
 * `byPerson`: monitoring is turned off on purpose, so until the next start hooks keep nothing and nothing counts as lost.
 * The installer sets `A2A_RESTARTING` while it replaces the program: events of that minute are kept for the new one.
 */
async function stopReporterProcess(root: string, byPerson = false): Promise<'stopped' | 'not running'> {
  if (byPerson && existsSync(join(root, REPORTER_DIRECTORY_NAME))) {
    try {
      writeFileSync(join(root, REPORTER_DIRECTORY_NAME, STOPPED_FILE_NAME), '');
    } catch {
      // Then hooks record the events of this time as not handed over, as they are.
    }
  }
  const asked = await requestStop({ root, timeoutMs: 5_000 });
  if (!asked.ok) {
    if (asked.code === 'unavailable') return 'not running';
    throw new Error(`the reporter did not accept the request to stop (${asked.code})`);
  }
  for (const deadline = Date.now() + STOP_TIMEOUT_MS; Date.now() < deadline; await sleep(100)) {
    if (!existsSync(join(root, REPORTER_DIRECTORY_NAME, SECRET_FILE_NAME))) {
      await sleep(500); // it removed its secret; its last writes and its exit follow
      return 'stopped';
    }
  }
  throw new Error('the reporter did not stop in time');
}

function sayHooks(io: Io, provider: Provider, action: 'install' | 'uninstall', target: Target, report: ChangeReport): void {
  const name = PROVIDER_NAME[provider];
  if (!report.changed) io.say(`${name} hooks: nothing to ${action} in ${report.file}`);
  else {
    const verb = action === 'install' ? (report.written ? 'Added' : 'Would add') : report.written ? 'Removed' : 'Would remove';
    io.say(`${verb} the ${name} hooks (${report.events.length} events) in ${report.file}`);
    if (action === 'install') {
      io.say(`  Monitored: ${target.kind === 'user' ? `every ${name} session of this user` : target.kind === 'managed' ? 'every Codex session of every user of this computer who set A2A up' : 'sessions working in this project'}, from the next session on.`);
      if (provider === 'codex' && target.kind === 'managed') io.say('  Codex trusts managed hooks by policy: nobody needs to review them with /hooks.');
      else if (provider === 'codex') {
        io.say('  One more step: Codex runs new hooks only after you trust them.');
        io.say('    Codex CLI: run codex, type /hooks, trust the A2A entries, then start a new session.');
        io.say('    Codex app: Settings > Hooks, trust the A2A entries, then start a new thread.');
        io.say('  (An administrator can skip this step for everyone: a2a.js hooks install --codex --managed --yes)');
      } else if (provider === 'antigravity') {
        io.say('  A2A only listens: its hooks give Antigravity no answer. Antigravity does not give A2A its replies, permission requests or the end of a session. Token counts: "a2a usage enable".');
      }
    }
  }
  for (const note of report.notes) io.say(`  Note: ${note}`);
}

function changeFor(io: Io, root: string, provider: Provider, action: 'install' | 'uninstall', target: Target, write: boolean): ChangeReport {
  // A hook command that cannot start would show an error in every session.
  if (action === 'install' && ![HOOK, REPORTER_MAIN].every((file) => existsSync(file))) throw new Error('the reporter build is incomplete; run "npm run build" in the reporter folder');
  const set = target.kind === 'managed' ? hookSet(provider, undefined, managedHook(io.env)) : hookSet(provider, root, HOOK);
  return changeHooks(action, target, { set, configDir: configDirOf(provider, io.env, target), write, version: action === 'install' && provider !== 'antigravity' ? io.version(provider) : undefined, ...(action === 'install' && provider === 'antigravity' ? { antigravity: (io.antigravity ?? (() => antigravityVersions(io.env)))() } : {}) });
}

const NOTHING_CHANGED = 'Nothing was changed. Run the same command with --yes to do it.';

/** Agents present on this computer: their CLI answers, or their settings folder exists (desktop apps create it). */
function agentsHere(io: Io): Provider[] {
  return PROVIDERS.filter((provider) =>
    // Antigravity's settings folder is shared with other Google tools, so only an installed program counts.
    provider === 'antigravity' ? Object.keys(antigravityPrograms(io.env)).length > 0 : existsSync(configDirOf(provider, io.env)) || io.version(provider) !== undefined,
  );
}

/**
 * `connect` (D-056): one command for an enrolled device. Adds the A2A hooks for every agent found on this computer (every
 * session of this user), starts the reporter and starts it at sign-in. Codex still needs its one-time trust step.
 */
async function connectAll(io: Io, root: string, flags: Flags): Promise<number> {
  const enrolled = readCredentials(join(root, REPORTER_DIRECTORY_NAME)).current !== undefined || readCredentials(join(root, REPORTER_DIRECTORY_NAME)).next !== undefined;
  // Local-only use (D-066) also connects the agents: their events stay on this computer.
  if (!enrolled && !isLocalOnly(join(root, REPORTER_DIRECTORY_NAME))) {
    io.say('This computer is not connected to an A2A server yet. Open the A2A app and choose "With a team", or run "a2a.js link <address of the server>". Without a server, run "a2a.js local-only on" first.');
    return 1;
  }
  const providers = namesAgents(flags) ? providersOf(flags) : agentsHere(io);
  if (providers.length === 0) {
    io.say('No Claude Code, Codex or Antigravity was found on this computer. Install one, then run this again.');
    return 1;
  }
  const target: Target = { kind: 'user' };
  // `--no-autostart`: the desktop app starts the reporter itself at sign-in (its own setting), so no Startup script.
  const script = flags.has('--no-autostart') ? { file: undefined, text: '' } : { file: autostartFile(io.env), text: autostartScript(root) };
  for (const provider of providers) changeFor(io, root, provider, 'install', target, false);
  if (!flags.has('--yes')) {
    for (const provider of providers) sayHooks(io, provider, 'install', target, changeFor(io, root, provider, 'install', target, false));
    io.say(script.file === undefined ? 'Would start the reporter.' : `Would start the reporter, and start it at sign-in (${script.file}).`);
    io.say(NOTHING_CHANGED);
    return 0;
  }
  io.say(`Reporter: ${await startReporterProcess(root, io.env)}`);
  for (const provider of providers) sayHooks(io, provider, 'install', target, changeFor(io, root, provider, 'install', target, true));
  if (script.file !== undefined) {
    mkdirSync(join(script.file, '..'), { recursive: true });
    writeFileSync(script.file, script.text);
    io.say('The reporter starts at sign-in.');
  }
  io.say(enrolled ? 'Done. Devices and connections in the dashboard shows each agent within a minute.' : 'Done. Events stay on this computer (local-only use).');
  return 0;
}

async function setup(io: Io, root: string, words: readonly string[], flags: Flags): Promise<number> {
  const [server, code, ...extra] = words;
  if (server === undefined || code === undefined || extra.length > 0) throw new UsageError(USAGE);
  // Without choices: every agent found on this computer, for every session of this user (D-056).
  const target = ['--user', '--project', '--managed'].some((flag) => flags.has(flag)) ? targetOf(flags) : ({ kind: 'user' } as const);
  const providers = namesAgents(flags) ? providersOf(flags) : agentsHere(io);
  if (providers.length === 0) throw new Error('no Claude Code, Codex or Antigravity was found on this computer; install one first, or name it (--claude, --codex, --antigravity)');
  const script = flags.has('--autostart') ? { file: autostartFile(io.env), text: autostartScript(root) } : undefined;
  if (script !== undefined && script.file === undefined) throw new Error('the Startup folder was not found (APPDATA is not set)');
  // Every settings file is checked first: a problem there must not use up the enrollment code.
  const planned = providers.map((provider) => ({ provider, report: changeFor(io, root, provider, 'install', target, false) }));
  if (!flags.has('--yes')) {
    io.say(`Would enroll this device with ${server}, keep its data in ${root} and start the reporter`);
    for (const { provider, report } of planned) sayHooks(io, provider, 'install', target, report);
    if (script !== undefined) io.say(`Would start the reporter at sign-in: ${script.file}`);
    io.say(NOTHING_CHANGED);
    return 0;
  }
  const pass = ['--label', '--ca'].flatMap((flag) => (flags.has(flag) ? [flag, flags.get(flag) as string] : []));
  const queued = ['--keep-queued', '--discard-queued'].filter((flag) => flags.has(flag));
  const enrolled = await enroll([server, code, ...pass, ...queued, '--root', root], io.env, process.platform, io.ask);
  io.say(enrolled.line.trimEnd());
  if (enrolled.code !== 0) return enrolled.code;
  // Enrolled with a server: events are kept for delivery again (D-066).
  if (isLocalOnly(join(root, REPORTER_DIRECTORY_NAME)) && setLocalOnly(join(root, REPORTER_DIRECTORY_NAME), false)) io.say('Local-only use: off (this computer now reports to the server).');
  io.say(`Reporter: ${await startReporterProcess(root, io.env)}`);
  for (const provider of providers) sayHooks(io, provider, 'install', target, changeFor(io, root, provider, 'install', target, true));
  if (script?.file !== undefined) {
    mkdirSync(join(script.file, '..'), { recursive: true });
    writeFileSync(script.file, script.text);
    io.say(`The reporter starts at sign-in: ${script.file}`);
  } else {
    io.say('The reporter runs until you sign out or restart; start it again with "a2a.js start".');
  }
  return 0;
}

/** `local-only` (D-066): for a person without a team server. Refused on an enrolled computer: leave the team first. */
async function localOnly(io: Io, root: string, words: readonly string[]): Promise<number> {
  const [action, ...extra] = words;
  if (extra.length > 0 || !(action === 'on' || action === 'off' || action === 'status')) throw new UsageError(USAGE);
  const directory = join(root, REPORTER_DIRECTORY_NAME);
  const enrolled = readCredentials(directory).current !== undefined || readCredentials(directory).next !== undefined;
  if (action === 'on') {
    if (enrolled) {
      io.say('This computer reports to an A2A server; local-only use is for computers without one. Run "a2a.js unlink" to disconnect it first.');
      return 1;
    }
    // The reporter creates its owner-only folder; the flag goes there.
    if (!existsSync(directory)) io.say(`Reporter: ${await startReporterProcess(root, io.env)}`);
    if (!setLocalOnly(directory, true)) throw new Error('the setting could not be saved');
  } else if (action === 'off') {
    if (!setLocalOnly(directory, false)) throw new Error('the setting could not be saved');
  }
  const on = isLocalOnly(directory);
  io.say(on ? 'Local-only use: on. Events are not kept for a server; nothing is sent.' : `Local-only use: off.${enrolled ? '' : ' Events wait in the queue (up to 10,000) for a server you enroll with later.'}`);
  return 0;
}

/** What the reporter last saved about delivery, or undefined. */
function deliveryStats(root: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(join(root, REPORTER_DIRECTORY_NAME, 'delivery.json'), 'utf8'));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

async function linkDevice(io: Io, root: string, words: readonly string[], flags: Flags): Promise<number> {
  const [server, ...extra] = words;
  if (server === undefined || extra.length > 0) throw new UsageError(USAGE);
  const caFile = flags.get('--ca');
  let ca: string | undefined;
  if (caFile !== undefined) {
    if (!isAbsolute(caFile) || !existsSync(caFile)) throw new UsageError('--ca must be an absolute path to a PEM certificate file');
    ca = readFileSync(caFile, 'utf8');
  }
  const progress = flags.has('--progress');
  const report = (step: LinkStep) => {
    if (progress) io.say(JSON.stringify(step));
    else if (step.step === 'code') io.say(`Open ${step.url} in your browser, sign in, and approve this computer.\nCheck that the page shows the code ${step.user_code}. Waiting (${Math.round(step.expires_in / 60)} minutes)…`);
    else if (step.step === 'connected') io.say(`Connected to "${step.workspace}" on ${step.server}. To connect the agents found here: a2a.js connect --yes`);
    else io.say(`Not connected (${step.reason.replaceAll('_', ' ')}).`);
  };
  const connected = await link({ server, root, label: flags.get('--label'), caFile, ca, env: io.env, report }, deliveryStats(root));
  if (connected) await startReporterProcess(root, io.env);
  return connected ? 0 : 1;
}

async function unlinkDevice(io: Io, root: string, flags: Flags): Promise<number> {
  if (!flags.has('--yes')) {
    io.say(`Would disconnect this computer (${describeEnrollment(root)}) and keep using A2A on this computer only. Personal history stays.`);
    io.say(NOTHING_CHANGED);
    return 0;
  }
  const confirmed = await unlink(root);
  if (confirmed === undefined) io.say('This computer is not connected to a server.');
  else io.say(confirmed ? 'Disconnected. The server no longer accepts this computer.' : 'Disconnected here. The server did not answer: remove this device in the dashboard too (Settings > Devices).');
  return 0;
}

/**
 * `status --json`: the same facts for the desktop app, fixed values only. `hooks` says what is configured;
 * `last_event_at` is the only proof that an agent really reports.
 */
async function statusJson(io: Io, root: string): Promise<number> {
  const answer = await requestStatus({ root });
  const directory = join(root, REPORTER_DIRECTORY_NAME);
  const { current, next } = readCredentials(directory);
  const enrolled = current ?? next;
  const stats = deliveryStats(root);
  let last: Record<string, unknown> = {};
  try {
    last = JSON.parse(readFileSync(join(directory, 'last-events.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    // no event yet
  }
  const lost = lostEvents(root, Date.now());
  const hooks = hookStates(root, io.env);
  const found = agentsHere(io);
  const agent = (provider: Provider, state: string) => ({
    provider,
    found: found.includes(provider),
    hooks: state,
    last_event_at: typeof last[provider] === 'string' ? last[provider] : null,
  });
  io.say(
    JSON.stringify({
      status_version: 1,
      running: answer.ok,
      mode: enrolled !== undefined ? 'team' : isLocalOnly(directory) ? 'local' : 'none',
      server: enrolled === undefined ? null : { url: enrolled.server_url, label: enrolled.label, workspace: workspaceName(directory), credential: typeof stats?.['credential'] === 'string' ? stats['credential'] : 'unknown' },
      waiting: answer.ok ? answer.queued : null,
      delivery_failures: typeof stats?.['consecutive_failures'] === 'number' ? stats['consecutive_failures'] : 0,
      agents: [agent('claude-code', hooks.claude_code), agent('codex', hooks.codex), agent('antigravity', hooks.antigravity)],
      personal: readPersonalSettings(root)?.enabled === true,
      // The secret of the usage address exists exactly while an agent sends its token usage here.
      usage: readUsageToken(join(root, PERSONAL_DIRECTORY_NAME)) !== undefined,
      // Whether anything was missed (D-085): the last 7 days.
      events_lost: lost.count,
      events_kept: lost.kept,
      texts_lost: lost.texts,
      gaps: recentGaps(root, Date.now()),
      history_closed: answer.ok ? await notRecording(root) : null,
    }),
  );
  return 0;
}

/** Since when nothing is kept although it should be, and why. The reporter itself is asked too: on a full disk its file may be old. */
async function notRecording(root: string): Promise<HistoryClosed | null> {
  const known = historyClosed(join(root, REPORTER_DIRECTORY_NAME));
  if (known !== undefined) return known;
  const now = await requestPersonal('status', { root });
  return now.ok && now.status['problem'] === 'write_failed' ? { since: new Date().toISOString(), problem: 'write_failed' } : null;
}

async function status(io: Io, root: string, project: string | undefined): Promise<number> {
  const answer = await requestStatus({ root });
  const local = isLocalOnly(join(root, REPORTER_DIRECTORY_NAME));
  io.say(`Reporter: ${answer.ok ? (local ? 'running' : `running; ${answer.queued} events waiting to be sent`) : 'not running (agents are unaffected; nothing is recorded)'}`);
  if (local) io.say('Server: none. Local-only use: on. Nothing is kept for or sent to a server; personal history and notifications work on this computer.');
  else io.say(`Server: ${describeEnrollment(root)}`);
  if (answer.ok && !local) sayDelivery(io, root);
  const closed = answer.ok ? await notRecording(root) : null;
  if (closed !== null) io.say(`Personal history: on, but not recording since ${new Date(closed.since).toLocaleString()}: ${PROBLEM[closed.problem] ?? 'it could not be opened'}.`);
  const file = autostartFile(io.env);
  io.say(`Start at sign-in: ${file !== undefined && existsSync(file) ? 'on' : 'off'}`);
  for (const provider of PROVIDERS) {
    const set = hookSet(provider, root, HOOK);
    if (provider === 'antigravity') {
      const versions = Object.entries((io.antigravity ?? (() => antigravityVersions(io.env)))()) as [AntigravityProgram, string | null][];
      io.say(`Antigravity: ${versions.length === 0 ? 'not found' : versions.map(([program, version]) => `${PROGRAM_NAME[program]} ${version ?? '(version unknown)'}`).join(', ')}`);
    } else io.say(`${PROVIDER_NAME[provider]}: ${io.version(provider) ?? 'not found on PATH'}`);
    const targets: Target[] = [{ kind: 'user' }, ...(project === undefined ? [] : [{ kind: 'project' as const, project }])];
    for (const target of targets) {
      const settings = targetFile(target, configDirOf(provider, io.env), provider);
      io.say(`  ${settings}: ${describeFile(settings, set)}`);
    }
    if (provider === 'codex') {
      const managed = targetFile({ kind: 'managed' }, codexManagedDir(io.env), 'codex');
      if (existsSync(managed)) io.say(`  ${managed} (every user, no review needed): ${describeFile(managed, hookSet('codex', undefined, managedHook(io.env)))}`);
    }
  }
  sayCoverage(io, root);
  sayLostEvents(io, root, Date.now());
  sayGaps(io, root, Date.now());
  const labels = readLabels(root);
  io.say(`Folder labels: ${labels === undefined ? 'the file cannot be read, so no labels are sent' : labels.length === 0 ? 'none' : ''}`.trimEnd());
  for (const l of labels ?? []) io.say(`  ${l.folder}: "${l.repository}"${l.branch ? ' and the current branch' : ''}`);
  return 0;
}

/** Whether the running reporter currently reaches the server, from its own counts in `delivery.json` (D-043). */
function sayDelivery(io: Io, root: string): void {
  let stats: Record<string, unknown>;
  try {
    stats = JSON.parse(readFileSync(join(root, REPORTER_DIRECTORY_NAME, 'delivery.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return;
  }
  const failing = typeof stats['consecutive_failures'] === 'number' ? stats['consecutive_failures'] : 0;
  if (failing === 0) {
    io.say('Delivery: working');
    return;
  }
  const failures = typeof stats['failures'] === 'object' && stats['failures'] !== null ? (stats['failures'] as Record<string, unknown>) : {};
  const reasons = Object.entries(failures).filter(([, n]) => typeof n === 'number' && n > 0).map(([reason]) => reason.replaceAll('_', ' '));
  io.say(`Delivery: failing (${failing} attempts in a row${reasons.length === 0 ? '' : `; seen this run: ${reasons.join(', ')}`}). Events wait in the queue and are sent when the server answers.`);
}

/** Why a session might not appear: which sessions the installed hooks cover (D-042). */
function sayCoverage(io: Io, root: string): void {
  for (const provider of PROVIDERS) {
    const name = PROVIDER_NAME[provider];
    const user = describeFile(targetFile({ kind: 'user' }, configDirOf(provider, io.env), provider), hookSet(provider, root, HOOK));
    const managed = provider === 'codex' && describeFile(targetFile({ kind: 'managed' }, codexManagedDir(io.env), 'codex'), hookSet('codex', undefined, managedHook(io.env))).startsWith('installed');
    if (managed) io.say('Codex: every new session of every user of this computer reports (managed hooks, no review needed).');
    else if (user.startsWith('installed')) {
      io.say(`${name}: every new session of this user reports${provider === 'codex' ? ', once you trusted the hooks in Codex' : ''}.`);
      const last = readLastEvents(join(root, REPORTER_DIRECTORY_NAME))[provider];
      if (provider === 'codex' && last === undefined) {
        io.say('  No Codex event has reached this reporter yet. Codex skips hooks until you trust them: in the Codex CLI type /hooks,');
        io.say('  or in the Codex app open Settings > Hooks, and trust the A2A hooks. Then start a new Codex session.');
      } else if (provider === 'antigravity' && last === undefined) {
        io.say('  No Antigravity event has reached this reporter yet. Start a new conversation in Antigravity and send a message.');
      } else if (last !== undefined) io.say(`  Last ${name} event received: ${new Date(last).toISOString().replace('T', ' ').slice(0, 16)} UTC`);
    }
    else io.say(`${name}: not connected for every session. Only folders set up with --project report, if any; check one with: status --project <folder>`);
  }
  io.say('Sessions opened before the hooks were added may not report, or show "Start not observed".');
}

/** Reasons the hook records when an event could not be handed to the reporter (`hook-main.ts`). */
const LOST_REASON: Readonly<Record<string, string>> = {
  unavailable: 'the reporter was not running',
  timeout: 'the reporter did not answer in time',
  lifetime_exceeded: 'the hook ran out of its 2-second limit (busy computer)',
  server_unverified: 'the reporter could not be verified',
  protocol_error: 'internal error',
  internal_error: 'internal error',
};
const LOST_WINDOW_MS = 7 * 86_400_000;

/** Events lost in the last 7 days, from `hook-failures.log`, and those kept and added later (D-085): counts and causes, never more. */
export function lostEvents(root: string, now: number): { count: number; kept: number; texts: number; latest: string | undefined; causes: Map<string, number> } {
  const causes = new Map<string, number>();
  let count = 0;
  let kept = 0;
  let texts = 0;
  let latest: string | undefined;
  let text = '';
  try {
    text = readFileSync(join(root, REPORTER_DIRECTORY_NAME, FAILURES_FILE_NAME), 'utf8');
  } catch {
    // no file: nothing recorded
  }
  for (const line of text.split('\n')) {
    const [at, reason, outcome] = line.split(' ');
    const cause = reason === undefined ? undefined : LOST_REASON[reason];
    const time = Date.parse(at ?? '');
    if (reason === 'text_lost' && now - time <= LOST_WINDOW_MS) texts += 1;
    if (cause === undefined || Number.isNaN(time) || now - time > LOST_WINDOW_MS) continue;
    if (outcome === 'kept') {
      kept += 1;
      continue;
    }
    count += 1;
    causes.set(cause, (causes.get(cause) ?? 0) + 1);
    if (latest === undefined || (at as string) > latest) latest = at;
  }
  return { count, kept, texts, latest, causes };
}

const recentGaps = (root: string, now: number) => readGaps(join(root, REPORTER_DIRECTORY_NAME)).filter((gap) => now - Date.parse(gap.to) <= LOST_WINDOW_MS);
const GAP_REASON: Readonly<Record<Gap['reason'], string>> = { stopped: 'stopped', not_running: 'computer off, or A2A ended unexpectedly', asleep: 'computer asleep', history_closed: 'A2A ran, but could not open or write the personal history' };

/** When nobody was watching: the last few gaps of 7 days. */
function sayGaps(io: Io, root: string, now: number): void {
  const gaps = recentGaps(root, now);
  io.say(`Times without monitoring or personal history in the last 7 days: ${gaps.length === 0 ? 'none recorded' : gaps.length}`);
  for (const gap of gaps.slice(-5)) io.say(`  ${new Date(gap.from).toLocaleString()} to ${new Date(gap.to).toLocaleString()}: ${GAP_REASON[gap.reason]}`);
}

function sayLostEvents(io: Io, root: string, now: number): void {
  const lost = lostEvents(root, now);
  if (lost.texts > 0) io.say(`Prompts and replies that could not be kept in the last 7 days: ${lost.texts} (A2A did not answer in time, was not running, or could not write its history)`);
  if (lost.kept > 0) io.say(`Events kept while A2A did not answer, and added when it ran again: ${lost.kept} in the last 7 days (their time and kind; not the text of prompts and replies)`);
  if (lost.count === 0) {
    io.say('Events lost in the last 7 days: none recorded');
    return;
  }
  const causes = [...lost.causes].map(([cause, n]) => `${n} because ${cause}`).join(', ');
  io.say(`Events lost in the last 7 days: ${lost.count} (${causes}); latest ${new Date(lost.latest as string).toLocaleString()}`);
  io.say('  Sessions with lost events can show an old status or "Start not observed". Keep the reporter running: a2a.js start, or setup --autostart.');
}

function label(io: Io, root: string, words: readonly string[], flags: Flags): number {
  const [given, ...extra] = words;
  const name = flags.get('--name');
  if (given === undefined || extra.length > 0 || (name === undefined) !== flags.has('--remove') || (flags.has('--remove') && flags.has('--branch'))) throw new UsageError(USAGE);
  const folder = resolve(given);
  const labels = readLabels(root);
  if (labels === undefined) throw new Error(`${join(root, REPORTER_DIRECTORY_NAME, LABELS_FILE_NAME)} cannot be read; left unchanged`);
  const next = changeLabel(labels, folder, name === undefined ? null : { repository: name, branch: flags.has('--branch') });
  const write = flags.has('--yes');
  if (name === undefined) {
    if (next.length === labels.length) {
      io.say(`${folder} has no label.`);
      return 0;
    }
    if (write) saveLabels(root, next);
    io.say(`${write ? 'Removed' : 'Would remove'} the label of ${folder}. Sessions that already sent it keep it until the server deletes them.`);
  } else {
    if (write) saveLabels(root, next);
    io.say(`${write ? 'Labelled' : 'Would label'} ${folder} as "${name}".`);
    io.say('  Everyone who can see your sessions sees this name, from the next event on. The folder path is not sent.');
    if (flags.has('--branch')) io.say('  They also see the name of the current branch, including every branch you create later. Branch names can reveal what you work on.');
  }
  if (!write) io.say(NOTHING_CHANGED);
  return 0;
}

function saveLabels(root: string, labels: Parameters<typeof serializeLabels>[0]): void {
  const directory = join(root, REPORTER_DIRECTORY_NAME);
  const protection = protectionFor(process.platform);
  if (protection === undefined) throw new Error('this operating system is not supported yet');
  // The file holds folder paths, so the folder must be this user's only before anything is written into it.
  if (
    !openReporterDirectory(root, directory, protection) ||
    loadOrCreateReporterId(directory) === undefined ||
    protection.verifyAll(directory, [join(directory, REPORTER_ID_FILE_NAME)]) !== 'ok' ||
    !writeAtomically(directory, LABELS_FILE_NAME, serializeLabels(labels))
  ) {
    throw new Error(`the labels could not be stored safely in ${directory}`);
  }
}

async function remove(io: Io, root: string, flags: Flags): Promise<number> {
  const write = flags.has('--yes');
  const project = flags.get('--project');
  const targets: Target[] = [{ kind: 'user' }, ...(project === undefined ? [] : [{ kind: 'project' as const, project }])];
  let failed = false;
  for (const target of targets) {
    for (const provider of PROVIDERS) {
      try {
        sayHooks(io, provider, 'uninstall', target, changeFor(io, root, provider, 'uninstall', target, write));
      } catch (error) {
        failed = true;
        io.say(`${PROVIDER_NAME[provider]} hooks: ${error instanceof Error ? error.message : 'failed'}`);
      }
    }
  }
  // Telemetry settings would keep sending to an address where nothing listens any more.
  try {
    if (changeUsage(io, root, 'disable', write, PROVIDERS).some((r) => r.state === 'unreadable')) failed = true;
  } catch (error) {
    failed = true;
    io.say(`Token usage settings: ${error instanceof Error ? error.message : 'failed'}`);
  }
  const file = autostartFile(io.env);
  if (file !== undefined && existsSync(file)) {
    if (readFileSync(file, 'utf8').includes(`--root "${root}"`)) {
      if (write) rmSync(file);
      io.say(`${write ? 'Removed' : 'Would remove'} the start-up script ${file}`);
    } else io.say(`Note: ${file} starts a reporter for another data folder; left in place.`);
  }
  if (write) io.say(`Reporter: ${await stopReporterProcess(root)}`);
  else if (await isRunning(root)) io.say('Would stop the reporter');
  // Exactly the folders the reporter creates: the data folder can hold others (the local development stack's).
  const data = [KEY_DIRECTORY_NAME, QUEUE_DIRECTORY, REPORTER_DIRECTORY_NAME, PERSONAL_DIRECTORY_NAME].map((name) => join(root, name)).filter((path) => existsSync(path));
  if (data.length > 0) {
    if (!flags.has('--delete-data')) io.say(`Kept in ${root}: session key, credential, folder labels and events not sent yet. Delete them with --delete-data.`);
    else if (failed) io.say('Data was not deleted because some hooks could not be removed.');
    else {
      if (write) for (const path of data) rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      io.say(`${write ? 'Deleted' : 'Would delete'} for good: ${data.join(', ')} (events not sent yet are lost)`);
    }
  }
  if (!write) io.say(NOTHING_CHANGED);
  else {
    io.say('Revoke this device in the dashboard (Devices) to end its access to the server.');
    if (project === undefined) io.say('Hooks added with --project stay in those projects: run remove with --project <folder> for each.');
  }
  return failed ? 1 : 0;
}

function hooks(io: Io, root: string, words: readonly string[], flags: Flags): number {
  const [action, ...extra] = words;
  if ((action !== 'install' && action !== 'uninstall') || extra.length > 0) throw new UsageError(USAGE);
  const target = targetOf(flags);
  const providers = providersOf(flags);
  // All are checked before any is written.
  for (const provider of providers) changeFor(io, root, provider, action, target, false);
  if (target.kind === 'managed' && flags.has('--yes')) {
    const machine = io.machine ?? windowsMachine;
    if (!machine.elevated()) throw new Error('--managed changes this computer for every user: run it in a PowerShell opened with "Run as administrator"');
    if (action === 'install') {
      installManagedProgram(dirname(HOOK), managedProgramDir(io.env), machine);
      io.say(`Installed the hook program for every user: ${managedProgramDir(io.env)} (administrators only)`);
      prepareManagedHooksDir(codexManagedDir(io.env), machine);
    }
  }
  for (const provider of providers) sayHooks(io, provider, action, target, changeFor(io, root, provider, action, target, flags.has('--yes')));
  if (target.kind === 'managed' && action === 'uninstall' && flags.has('--yes')) {
    rmSync(managedProgramDir(io.env), { recursive: true, force: true, maxRetries: 3 });
    io.say(`Removed the hook program: ${managedProgramDir(io.env)}`);
  }
  if (target.kind === 'managed' && action === 'install' && !flags.has('--yes')) io.say(`Would copy the hook program to ${managedProgramDir(io.env)} (administrators only).`);
  if (!flags.has('--yes')) io.say(NOTHING_CHANGED);
  return 0;
}

const DISCLOSURE = [
  'Personal history keeps, on this computer only:',
  '  - the exact text of every prompt you send to Claude Code, Codex or Antigravity (hooks installed by A2A),',
  "  - each turn's final agent message (not tool output, not intermediate messages); Antigravity does not give it to A2A,",
  '  - for Antigravity, the name of the model,',
  '  - when they happened, and which Level 1 activity categories the turn used.',
  'Prompts can contain secrets you paste: they are kept exactly as written, encrypted with a key only this Windows',
  'account can unlock, and never sent to the A2A server or your team. A2A does not mask secrets.',
];

const PROBLEM: Readonly<Record<string, string>> = {
  write_failed: 'the history file cannot be written (the disk is full, or another program holds the file); A2A keeps trying',
  settings_invalid: 'the settings file is unreadable; turn it on again',
  folder_insecure: 'the personal folder is accessible to others; nothing was opened',
  key_missing: 'the history is there but its key file (personal\\key.dpapi) is gone, so nothing was opened or changed. Restore the key file from a backup; or, to start again without the old history: a2a.js personal delete --all',
  key_unavailable: 'the encryption key could not be created or unlocked (Windows DPAPI)',
  store_unavailable: 'the history file could not be opened (made by a newer A2A, another key, or damaged)',
  viewer_unavailable: 'the local viewer could not start',
};

/** `notify`: desktop notifications (D-062). Settings live in `<root>/reporter/notifications.json`; the reporter re-reads them. */
async function notify(io: Io, root: string, words: readonly string[]): Promise<number> {
  const [action = 'status', key, value, ...extra] = words;
  if (extra.length > 0) throw new UsageError(USAGE);
  const current = readNotifySettings(root);
  const save = (next: NotifySettings) => {
    const protection = protectionFor(process.platform);
    const directory = join(root, REPORTER_DIRECTORY_NAME);
    if (protection === undefined || !openReporterDirectory(root, directory, protection) || !writeAtomically(directory, NOTIFY_FILE, `${JSON.stringify(next, null, 2)}\n`)) throw new Error('could not save the notification settings');
  };
  const onOff = (v: string | undefined) => {
    if (v !== 'on' && v !== 'off') throw new UsageError(USAGE);
    return v === 'on';
  };
  if (action === 'on' || action === 'off') {
    if (key !== undefined) throw new UsageError(USAGE);
    save({ ...current, enabled: action === 'on' });
  } else if (action === 'set') {
    if (key === undefined || value === undefined) throw new UsageError(USAGE);
    const kind = key === 'server' ? undefined : (KINDS as readonly string[]).includes(key) ? (key as Kind) : undefined;
    if (key === 'quiet') {
      const m = /^(\d\d:\d\d)-(\d\d:\d\d)$/.exec(value);
      const next = parseNotifySettings({ ...current, quiet: value === 'none' ? null : m === null ? 'bad' : { from: m[1], to: m[2] } });
      if (next === undefined) throw new UsageError('quiet hours: HH:MM-HH:MM (24-hour, local time) or none');
      save(next);
    } else if (key === 'cooldown' || key === 'stall') {
      const n = Number(value);
      const next = parseNotifySettings({ ...current, [key === 'cooldown' ? 'cooldown_minutes' : 'stall_minutes']: n });
      if (next === undefined || next[key === 'cooldown' ? 'cooldown_minutes' : 'stall_minutes'] !== n) throw new UsageError(key === 'cooldown' ? 'cooldown: 0 to 1440 minutes' : 'stall: 2 to 1440 minutes');
      save(next);
    } else if (key === 'server') {
      save({ ...current, kinds: { ...current.kinds, server_lost: onOff(value), server_back: onOff(value) } });
    } else if (kind !== undefined) {
      save({ ...current, kinds: { ...current.kinds, [kind]: onOff(value) } });
    } else if (key === 'claude' || key === 'codex' || key === 'antigravity') {
      save({ ...current, providers: { ...current.providers, [key === 'claude' ? 'claude-code' : key]: onOff(value) } });
    } else {
      throw new UsageError(USAGE);
    }
  } else if (action === 'test') {
    io.say((await showToast(toastXml('A2A notifications work', 'This is a test. Notifications never show your conversation text.', undefined))) ? 'A test notification was shown.' : 'Windows did not show the notification (Focus Assist, or notifications for Windows PowerShell may be off).');
    return 0;
  } else if (action === 'history') {
    let entries: HistoryEntry[] = [];
    try {
      entries = JSON.parse(readFileSync(join(root, REPORTER_DIRECTORY_NAME, NOTIFY_HISTORY_FILE), 'utf8')) as HistoryEntry[];
    } catch {
      entries = [];
    }
    if (entries.length === 0) io.say('No notifications yet.');
    for (const e of entries.slice(-20)) io.say(`${e.at}  ${e.outcome.padEnd(11)} ${e.basis.padEnd(8)} ${e.title}`);
    return 0;
  } else if (action !== 'status' || key !== undefined) {
    throw new UsageError(USAGE);
  }
  const s = readNotifySettings(root);
  const list = (o: Readonly<Record<string, boolean>>) => Object.entries(o).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none';
  io.say(`Notifications: ${s.enabled ? 'on' : 'off'}`);
  io.say(`  Agents: ${list(s.providers)}; kinds: ${list(s.kinds)}`);
  io.say(`  Quiet hours: ${s.quiet === null ? 'none' : `${s.quiet.from}-${s.quiet.to}`}; cooldown ${s.cooldown_minutes} min; "no activity" after ${s.stall_minutes} min`);
  io.say('  They never show conversation text. The reporter applies changes at once.');
  return 0;
}

const USAGE_STATE: Readonly<Record<UsageConfigReport['state'], string>> = {
  enabled: 'sends token usage to A2A',
  disabled: 'does not send token usage to A2A',
  outdated: 'set up for an older A2A, so nothing arrives; run "usage enable --yes" again',
  conflict: 'left alone',
  unreadable: 'cannot be read',
  unsupported: 'not available here',
};

/** Changes (or shows) the agents' telemetry settings. The secret goes once no agent uses it; the reporter then stops listening. */
function changeUsage(io: Io, root: string, action: 'status' | 'enable' | 'disable', apply: boolean, agents: readonly UsageAgent[]): UsageConfigReport[] {
  const directory = join(root, PERSONAL_DIRECTORY_NAME);
  let token = readUsageToken(directory);
  if (action === 'enable' && apply && token === undefined) {
    const protection = protectionFor(process.platform);
    token = randomBytes(32).toString('hex');
    if (protection === undefined || !openReporterDirectory(root, directory, protection) || !writeAtomically(directory, USAGE_TOKEN_FILE_NAME, `${token}\n`)) {
      throw new Error('the secret for the usage address could not be saved for this user only');
    }
  }
  const reports = agents.map((agent) => {
    const r = USAGE_AGENTS[agent](action, apply, token, io.env);
    io.say(`${PROVIDER_NAME[agent]}: ${USAGE_STATE[r.state]}${r.detail === undefined ? '' : ` (${r.detail})`} (${r.file})`);
    return r;
  });
  if (apply && !Object.values(USAGE_AGENTS).some((report) => report('status', false, token, io.env).state === 'enabled')) rmSync(join(directory, USAGE_TOKEN_FILE_NAME), { force: true });
  return reports;
}

/** `usage`: shows, or with --yes changes, where the agents send their token usage (D-061, D-089). */
async function usage(io: Io, root: string, words: readonly string[], flags: Flags): Promise<number> {
  const action = words[0] ?? 'status';
  if (words.length > 1 || (action !== 'status' && action !== 'enable' && action !== 'disable')) throw new UsageError(USAGE);
  const apply = action !== 'status' && flags.has('--yes');
  const named = PROVIDERS.filter((provider) => flags.has(PROVIDER_FLAG[provider]));
  // Antigravity's settings are variables of the whole Windows account: without its name they are set only where it is installed.
  const agents = named.length > 0 ? named : PROVIDERS.filter((provider) => provider !== 'antigravity' || action !== 'enable' || Object.keys(antigravityPrograms(io.env)).length > 0);
  const reports = changeUsage(io, root, action, apply, agents);
  if (apply && !(await requestPersonal('reload', { root, timeoutMs: 5_000 })).ok) io.say('Reporter: not running. The change applies when it starts.');
  if (action === 'enable') {
    if (!apply) io.say('Nothing changed. With --yes, A2A makes these changes, each with a secret in the address (not shown here):');
    if (!apply && agents.includes('claude-code')) io.say('  Claude Code: an "env" block in its settings (CLAUDE_CODE_ENABLE_TELEMETRY=1, logs over http/json to 127.0.0.1:8797, metrics off).');
    if (!apply && agents.includes('codex')) io.say('  Codex: an [otel] table in its settings (logs to 127.0.0.1:8797, log_user_prompt = false).');
    if (!apply && agents.includes('antigravity')) {
      io.say('  Antigravity: these environment variables of your Windows account, which every program you start can read:');
      for (const [name, value] of Object.entries(antigravityEnv('<secret>'))) io.say(`    ${name}=${value}`);
    }
    io.say('Only token numbers, model, time and session are kept, and for Antigravity whether the app or the CLI was used. Prompts and tool details are not.');
    io.say(`New sessions pick it up; restart open ones.${agents.includes('antigravity') ? ' Close Antigravity completely and open it again, and open a new terminal for agy.' : ''}`);
  } else if (action === 'disable' && !apply) io.say('Nothing changed. With --yes, A2A removes exactly what "usage enable" added.');
  io.say('Usage is kept only while personal history is recording, on this computer, and is deleted with its conversation.');
  return reports.some((r) => r.state === 'unreadable') ? 1 : 0;
}

async function personal(io: Io, root: string, words: readonly string[], flags: Flags): Promise<number> {
  const [action, ...extra] = words;
  if (action === undefined || extra.length > 0) throw new UsageError(USAGE);
  const directory = join(root, PERSONAL_DIRECTORY_NAME);
  const settings = readPersonalSettings(root) ?? DEFAULT_SETTINGS;
  const reload = async (): Promise<Readonly<Record<string, unknown>> | undefined> => {
    if (!(await requestPersonal('reload', { root, timeoutMs: 5_000 })).ok) return undefined;
    // Opening unlocks the key through Windows, which can take a few seconds.
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; await sleep(250)) {
      const answer = await requestPersonal('status', { root, timeoutMs: 3_000 });
      if (!answer.ok) continue;
      const { enabled, open, problem } = answer.status;
      if (problem !== undefined || open === enabled) return answer.status;
    }
    return undefined;
  };
  const sayStatus = (status: Readonly<Record<string, unknown>> | undefined) => {
    if (status === undefined) {
      io.say('Reporter: not running. The setting applies when it starts ("a2a.js start").');
      return;
    }
    const problem = typeof status['problem'] === 'string' ? PROBLEM[status['problem']] : undefined;
    if (problem !== undefined) io.say(`Personal history is on but not recording: ${problem}.`);
    else if (status['open'] === true) {
      const kept = `${String(status['conversations'])} conversations, ${String(status['turns'])} turns, ${(Number(status['bytes']) / 1048576).toFixed(1)} MB.`;
      io.say(status['recording'] === false ? `Paused: nothing new is kept until you resume (in the viewer). ${kept}` : `Recording. ${kept}`);
    } else if (status['enabled'] === true) {
      // EXP-4.37: right after A2A starts the history is still opening (Windows unlocks its key); not a failure.
      io.say('Starting: the history opens a few seconds after A2A starts. Run this again shortly.');
    } else io.say('Not recording.');
  };

  if (action === 'on' || action === 'off') {
    const days = flags.get('--retention-days');
    const megabytes = flags.get('--max-mb');
    const next = {
      enabled: action === 'on',
      paused: false,
      retentionDays: days === undefined ? settings.retentionDays : Number(days),
      maxMegabytes: megabytes === undefined ? settings.maxMegabytes : Number(megabytes),
    };
    if (!isRetentionDays(next.retentionDays)) throw new UsageError('--retention-days must be a whole number from 1 to 3650');
    if (!isMaxMegabytes(next.maxMegabytes)) throw new UsageError('--max-mb must be a whole number from 10 to 10000');
    if (action === 'on' && !flags.has('--yes')) {
      for (const line of DISCLOSURE) io.say(line);
      io.say(`Would keep it for ${next.retentionDays} days, at most ${next.maxMegabytes} MB, in ${directory}`);
      io.say(NOTHING_CHANGED);
      return 0;
    }
    if (action === 'off' && !existsSync(directory)) {
      io.say('Personal history is off.');
      return 0;
    }
    const protection = protectionFor(process.platform);
    if (protection === undefined) throw new Error('personal history needs Windows');
    if (!openReporterDirectory(root, directory, protection)) throw new Error('the personal folder could not be created for this user only');
    if (!writeAtomically(directory, SETTINGS_FILE_NAME, serializeSettings(next))) throw new Error('the settings could not be saved');
    io.say(action === 'on' ? `Personal history is on: kept ${next.retentionDays} days, at most ${next.maxMegabytes} MB, on this computer only.` : 'Personal history is off. What was recorded stays until you delete it ("a2a.js personal delete --all").');
    sayStatus(await reload());
    return 0;
  }
  if (action === 'status') {
    io.say(`Personal history: ${settings.enabled ? 'on' : 'off'} (kept ${settings.retentionDays} days, at most ${settings.maxMegabytes} MB)`);
    const answer = await requestPersonal('status', { root });
    sayStatus(answer.ok ? answer.status : undefined);
    return 0;
  }
  if (action === 'open') {
    let link: unknown;
    try {
      link = (JSON.parse(readFileSync(join(directory, VIEWER_FILE_NAME), 'utf8')) as Record<string, unknown>)['link'];
    } catch {
      link = undefined;
    }
    if (typeof link !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/#[0-9a-f]{64}$/.test(link) || !(await isRunning(root))) {
      io.say('The viewer is not running: personal history must be on and the reporter running ("a2a.js personal status").');
      return 1;
    }
    if (io.open !== undefined && !flags.has('--print')) {
      io.open(link);
      io.say('Opened your personal history in the browser (the link works only on this computer, until the reporter restarts).');
    } else io.say(`Open this link in your browser (it works only on this computer, until the reporter restarts):\n  ${link}`);
    return 0;
  }
  if (action === 'delete') {
    if (!flags.has('--all')) throw new UsageError(USAGE);
    const files = [HISTORY_FILE_NAME, `${HISTORY_FILE_NAME}-journal`, PERSONAL_KEY_FILE_NAME].map((name) => join(directory, name)).filter((path) => existsSync(path));
    if (!flags.has('--yes')) {
      io.say(`Would delete all personal history on this computer for good${files.length === 0 ? ' (there is none)' : ''}.`);
      if (files.length > 0) io.say(flags.has('--library') ? 'This includes your library, budgets, notification destinations and GitHub connection: export the library first.' : 'Your library, budgets, notification destinations and GitHub connection stay if personal history is on now; add --library to delete them too. If it is off, or A2A is not running, the whole file is deleted, with them: export the library first.');
      io.say(NOTHING_CHANGED);
      return 0;
    }
    const answer = await requestPersonal(flags.has('--library') ? 'delete_everything' : 'delete_all', { root, timeoutMs: 30_000 });
    if (answer.ok) io.say(`Deleted all personal history on this computer${flags.has('--library') ? ', with the library and everything saved beside it' : '. Your library, budgets, notification destinations and GitHub connection were kept if history was on'}.`);
    else if (answer.code === 'unavailable') {
      for (const path of files) rmSync(path, { force: true });
      io.say('Deleted all personal history on this computer, and its key.');
    } else throw new Error(`the reporter could not delete it (${answer.code})`);
    return 0;
  }
  throw new UsageError(USAGE);
}

export async function run(args: readonly string[], io: Io): Promise<number> {
  try {
    const [command, ...rest] = args;
    const allowed = command === undefined || !Object.hasOwn(ALLOWED, command) ? undefined : ALLOWED[command];
    if (allowed === undefined) throw new UsageError(USAGE);
    const { words, flags } = parse(rest, allowed);
    const given = flags.get('--root') ?? defaultKeyStoreRoot(io.env);
    if (given === undefined || !isAbsolute(given)) throw new UsageError('--root must be an absolute path');
    const root = resolve(given);
    if (command === 'setup') return await setup(io, root, words, flags);
    if (command === 'hooks') return hooks(io, root, words, flags);
    if (command === 'label') return label(io, root, words, flags);
    if (command === 'personal') return await personal(io, root, words, flags);
    if (command === 'usage') return await usage(io, root, words, flags);
    if (command === 'notify') return await notify(io, root, words);
    if (command === 'local-only') return await localOnly(io, root, words);
    if (command === 'link') return await linkDevice(io, root, words, flags);
    if (command === 'connect') {
      if (words.length > 0) throw new UsageError(USAGE);
      return await connectAll(io, root, flags);
    }
    if (words.length > 0) throw new UsageError(USAGE);
    if (command === 'unlink') return await unlinkDevice(io, root, flags);
    if (command === 'status') return flags.has('--json') ? await statusJson(io, root) : await status(io, root, flags.get('--project'));
    if (command === 'remove') return await remove(io, root, flags);
    io.say(`Reporter: ${command === 'start' ? await startReporterProcess(root, io.env) : await stopReporterProcess(root, io.env['A2A_RESTARTING'] !== '1')}`);
    return 0;
  } catch (error) {
    io.say(`a2a: ${error instanceof Error ? error.message : 'failed'}`);
    return error instanceof UsageError ? 2 : 1;
  }
}

if (process.argv[1] !== undefined && SELF === resolve(process.argv[1])) {
  // A reader that stops early (`a2a status | head -1`) is not an error: stop writing quietly.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(process.exitCode ?? 0);
    throw error;
  });
  process.exitCode = await run(process.argv.slice(2), {
    env: process.env,
    say: (line) => process.stdout.write(`${line}\n`),
    version: providerVersion,
    ask: askAtTerminal,
    // The default browser, through Windows' URL handler; the link (with its token after #) is passed as one argument.
    open: (link) => spawn(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', link], { detached: true, stdio: 'ignore', windowsHide: true }).unref(),
  });
}
