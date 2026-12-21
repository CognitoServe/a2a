/**
 * Installs, removes and inspects A2A's observational hooks (D-032, D-035).
 *
 *   node server/dist/server/scripts/hooks.js status  [<project folder>]
 *   node server/dist/server/scripts/hooks.js install   (<project folder> | --user) [--yes]
 *   node server/dist/server/scripts/hooks.js uninstall (<project folder> | --user) [--yes]
 *
 * - A project install writes that project's `.claude/settings.local.json` (monitoring in that project only).
 *   `--user` writes the user settings `settings.json` in the Claude configuration folder (`CLAUDE_CONFIG_DIR`,
 *   default `~/.claude`): every Claude Code session of this user, terminal and desktop app, is then monitored.
 *   It is never chosen implicitly: a project path that is the home folder or the configuration folder is
 *   refused, and `--user` must be given explicitly.
 * - Without `--yes` nothing is written: the command says what it would change.
 * - Only A2A's own hook entries are added or removed; every other setting and hook is kept. A file that cannot be
 *   understood is left as it is. A file changed by someone else while this runs is left as it is. File contents
 *   are never printed (user settings can hold environment variables and tokens).
 * - Install refuses a Claude Code older than the oldest verified version, and refuses when another settings
 *   file holds A2A hooks with different commands (Claude Code runs identical commands once, EXP-4.10, but
 *   different ones would report every event twice).
 * The hooks report to the persistent local stack (`dev-stack.js --persist`); while it is stopped they exit silently.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readCredentials } from '../../reporter/src/credential.js';
import { pipePathFor, REPORTER_DIRECTORY_NAME } from '../../reporter/src/ipc.js';
import { HOOK, hookSettings } from './dev-stack.js';
import { defaultLocalRoot, reporterRoot } from './local-store.js';

type Json = Record<string, unknown>;

/** The oldest Claude Code version these hooks were verified with (EXP-4.3, EXP-4.10). */
export const MIN_CLAUDE_VERSION = '2.1.168';

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const fwd = (path: string) => path.replaceAll('\\', '/');
const markerFor = (dataDir: string) => `hook.js" --root "${fwd(dataDir)}"`;
/** Any A2A hook command, whatever its data folder. */
const ANY_A2A = /[\\/]reporter[\\/]dist[\\/]src[\\/]hook\.js" --root "/;

/** `settings` without the hook commands that report to `dataDir`; empty containers that leaves are dropped. */
export function removeHooks(settings: Json, dataDir: string): Json {
  const hooks = settings['hooks'];
  if (hooks === undefined) return settings;
  if (!isObject(hooks)) throw new Error('unexpected "hooks" value; file left unchanged');
  const marker = markerFor(dataDir);
  const ours = (hook: unknown) => isObject(hook) && typeof hook['command'] === 'string' && hook['command'].endsWith(marker);
  let removed = false;
  const events: [string, unknown[]][] = [];
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) throw new Error('unexpected "hooks" value; file left unchanged');
    const kept: unknown[] = [];
    for (const group of groups) {
      if (!isObject(group) || !Array.isArray(group['hooks']) || !group['hooks'].some(ours)) {
        kept.push(group);
        continue;
      }
      removed = true;
      const rest = group['hooks'].filter((hook) => !ours(hook));
      if (rest.length > 0) kept.push({ ...group, hooks: rest });
    }
    if (kept.length > 0 || groups.length === 0) events.push([event, kept]);
  }
  if (!removed) return settings;
  const { hooks: _, ...others } = settings;
  return events.length === 0 ? others : { ...others, hooks: Object.fromEntries(events) };
}

/** `settings` with exactly one copy of the A2A hooks for `dataDir`. */
export function addHooks(settings: Json, dataDir: string): Json {
  const clean = removeHooks(settings, dataDir);
  const existing = (clean['hooks'] ?? {}) as Record<string, unknown[]>;
  const merged: Record<string, unknown[]> = { ...existing };
  for (const [event, groups] of Object.entries(hookSettings(dataDir))) merged[event] = [...(merged[event] ?? []), ...groups];
  return { ...clean, hooks: merged };
}

/** What a settings object holds of A2A's hooks. */
export interface HookFindings {
  /** Events with an A2A hook for `dataDir`. */
  readonly events: readonly string[];
  /** Those whose command is exactly the one this installation would write. */
  readonly current: readonly string[];
  /** A2A hook commands for another data folder. */
  readonly foreign: number;
  /** Distinct A2A commands for `dataDir` (more than one: an outdated entry remains). */
  readonly commands: readonly string[];
}

export function findHooks(settings: Json, dataDir: string): HookFindings {
  const marker = markerFor(dataDir);
  const expected = new Map(Object.entries(hookSettings(dataDir)).map(([event, groups]) => [event, JSON.stringify(groups[0]?.hooks[0])]));
  const events = new Set<string>();
  const current = new Set<string>();
  const commands = new Set<string>();
  let foreign = 0;
  const hooks = settings['hooks'];
  for (const [event, groups] of Object.entries(isObject(hooks) ? hooks : {})) {
    for (const group of Array.isArray(groups) ? groups : []) {
      for (const hook of isObject(group) && Array.isArray(group['hooks']) ? group['hooks'] : []) {
        const command = isObject(hook) && typeof hook['command'] === 'string' ? hook['command'] : '';
        if (command.endsWith(marker)) {
          events.add(event);
          commands.add(command);
          if (JSON.stringify(hook) === expected.get(event)) current.add(event);
        } else if (ANY_A2A.test(command)) {
          foreign++;
        }
      }
    }
  }
  return { events: [...events].sort(), current: [...current].sort(), foreign, commands: [...commands].sort() };
}

// ------------------------------------------------------------------------------------------------- files

/** The Claude Code configuration folder: `CLAUDE_CONFIG_DIR` (absolute) or `~/.claude`. */
export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['CLAUDE_CONFIG_DIR'];
  return configured !== undefined && configured !== '' && isAbsolute(configured) ? resolve(configured) : join(homedir(), '.claude');
}

export type Target = { readonly kind: 'user' } | { readonly kind: 'project'; readonly project: string };

const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
const real = (path: string) => (existsSync(path) ? realpathSync(path) : resolve(path));

/** The settings file a target's install writes. */
export function targetFile(target: Target, configDir: string): string {
  if (target.kind === 'user') return join(configDir, 'settings.json');
  const folder = resolve(target.project);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error('the project folder does not exist');
  const claude = join(folder, '.claude');
  if (samePath(real(folder), real(homedir())) || samePath(real(claude), real(configDir)) || samePath(real(folder), real(configDir))) {
    throw new Error('refusing to change user-level settings through a project path; use --user to install for every session');
  }
  return join(claude, 'settings.local.json');
}

/** The other settings files Claude Code reads for a target (where duplicates could come from). */
function relatedFiles(target: Target, configDir: string): string[] {
  const user = [join(configDir, 'settings.json'), join(configDir, 'settings.local.json')];
  if (target.kind === 'user') return user.slice(1);
  const claude = join(resolve(target.project), '.claude');
  return [...user, join(claude, 'settings.json')];
}

type Read = { readonly state: 'absent' } | { readonly state: 'unreadable'; readonly reason: string } | { readonly state: 'ok'; readonly text: string; readonly settings: Json };

function readSettings(file: string): Read {
  if (!existsSync(file)) return { state: 'absent' };
  if (!lstatSync(file).isFile()) return { state: 'unreadable', reason: 'not a regular file' };
  const text = readFileSync(file, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { state: 'unreadable', reason: 'not valid JSON' };
  }
  return isObject(parsed) ? { state: 'ok', text, settings: parsed } : { state: 'unreadable', reason: 'not a JSON object' };
}

// ------------------------------------------------------------------------------------------------- checks

/** Installed Claude Code CLI version (`claude --version`), or undefined when it is not on PATH. */
export function claudeVersion(): string | undefined {
  const result = spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 20_000, windowsHide: true, env: { ...process.env, DISABLE_AUTOUPDATER: '1' } });
  return /^(\d+\.\d+\.\d+)/.exec(result.stdout ?? '')?.[1];
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

export interface ChangeOptions {
  readonly dataDir: string;
  readonly configDir: string;
  readonly write: boolean;
  /** Installed Claude Code version (`undefined`: not found on PATH; only a warning, the desktop app bundles its own). */
  readonly version: string | undefined;
}

export interface ChangeReport {
  readonly file: string;
  readonly changed: boolean;
  readonly written: boolean;
  /** Hook events added (install) or removed (uninstall). */
  readonly events: readonly string[];
  readonly notes: readonly string[];
}

export function changeHooks(action: 'install' | 'uninstall', target: Target, options: ChangeOptions): ChangeReport {
  const file = targetFile(target, options.configDir);
  const read = readSettings(file);
  if (read.state === 'unreadable') throw new Error(`the settings file is ${read.reason}; left unchanged`);
  const settings = read.state === 'ok' ? read.settings : {};
  const notes: string[] = [];
  if (action === 'install') {
    if (options.version === undefined) {
      notes.push('Claude Code CLI not found on PATH: version not checked (the desktop app bundles its own).');
    } else if (compareVersions(options.version, MIN_CLAUDE_VERSION) < 0) {
      throw new Error(`Claude Code ${options.version} is older than ${MIN_CLAUDE_VERSION}, the oldest version A2A's hooks were verified with; update Claude Code first`);
    }
    const mine = new Set(Object.values(hookSettings(options.dataDir)).map((groups) => groups[0]?.hooks[0]?.command));
    for (const other of relatedFiles(target, options.configDir)) {
      const otherRead = readSettings(other);
      if (otherRead.state !== 'ok') continue;
      const found = findHooks(otherRead.settings, options.dataDir);
      if (found.commands.some((command) => !mine.has(command))) {
        throw new Error(`${other} has A2A hooks with other commands; events would be reported twice. Uninstall or reinstall there first`);
      }
      if (found.events.length > 0) notes.push(`${other} already has the same A2A hooks; Claude Code runs identical hooks once.`);
    }
  }
  const next = action === 'install' ? addHooks(settings, options.dataDir) : removeHooks(settings, options.dataDir);
  const changed = JSON.stringify(next) !== JSON.stringify(settings);
  const before = findHooks(settings, options.dataDir).events;
  const events = action === 'install' ? Object.keys(hookSettings(options.dataDir)) : before;
  if (action === 'uninstall') {
    const left = findHooks(next, options.dataDir);
    if (left.foreign > 0) notes.push(`${left.foreign} A2A hook entries for another data folder were left in place.`);
    for (const other of relatedFiles(target, options.configDir)) {
      const otherRead = readSettings(other);
      if (otherRead.state === 'ok' && findHooks(otherRead.settings, options.dataDir).events.length > 0) notes.push(`${other} still has A2A hooks; sessions that read it are still monitored.`);
    }
  }
  let written = false;
  if (changed && options.write) {
    // Someone (Claude Code itself) may have changed the file since it was read: then leave it alone.
    const again = readSettings(file);
    if ((again.state === 'ok' ? again.text : undefined) !== (read.state === 'ok' ? read.text : undefined) || again.state !== read.state) {
      throw new Error('the settings file changed while A2A was updating it; left unchanged, run again');
    }
    if (Object.keys(next).length === 0 && target.kind === 'project') {
      rmSync(file);
    } else {
      mkdirSync(join(file, '..'), { recursive: true });
      const staging = `${file}.a2a-${process.pid}.tmp`;
      writeFileSync(staging, `${JSON.stringify(next, null, 2)}\n`, { flag: 'wx' });
      renameSync(staging, file);
    }
    written = true;
    if (read.state === 'ok' && read.text.replace(/^\uFEFF/, '') !== `${JSON.stringify(settings, null, 2)}\n`) {
      notes.push('The file was rewritten with standard JSON formatting (2-space indent); its settings are otherwise unchanged.');
    }
  }
  return { file, changed, written, events: changed ? events : [], notes };
}

/** One settings file's A2A hook state, for `status`. */
export function describeFile(file: string, dataDir: string): string {
  const read = readSettings(file);
  if (read.state === 'absent') return 'no file';
  if (read.state === 'unreadable') return `cannot be read (${read.reason})`;
  const found = findHooks(read.settings, dataDir);
  const total = Object.keys(hookSettings(dataDir)).length;
  const parts: string[] = [];
  if (found.events.length === 0) parts.push('not installed');
  else parts.push(`installed for ${found.events.length} of ${total} events${found.current.length === total && found.commands.length === 1 ? '' : ' (outdated or partial: reinstall)'}`);
  if (found.foreign > 0) parts.push(`${found.foreign} A2A entries for another data folder`);
  return parts.join('; ');
}

/** Team-mode enrollment of the reporter for `dataDir` (D-037 step 7d): the server address and state, never the secret. */
export function describeEnrollment(dataDir: string): string {
  const directory = join(dataDir, REPORTER_DIRECTORY_NAME);
  const { current, next } = readCredentials(directory);
  const enrolled = current ?? next;
  if (enrolled === undefined) return 'not enrolled (development mode, or run enroll-main.js)';
  let state: unknown;
  try {
    state = (JSON.parse(readFileSync(join(directory, 'delivery.json'), 'utf8')) as Record<string, unknown>)['credential'];
  } catch {
    state = undefined;
  }
  const verdict = state === 'refused' ? 're-enrollment needed: the server refuses this credential (revoked?)' : state === 'enrolled' ? 'accepted by the server' : 'not yet confirmed by a running reporter';
  return `enrolled with ${enrolled.server_url}${enrolled.label === null ? '' : ` as "${enrolled.label}"`}; ${verdict}`;
}

export function status(project: string | undefined, dataDir: string, configDir: string, version: string | undefined): string[] {
  const lines: string[] = [];
  lines.push(
    version === undefined
      ? 'Claude Code CLI: not found on PATH (the desktop app bundles its own)'
      : `Claude Code CLI: ${version}${compareVersions(version, MIN_CLAUDE_VERSION) < 0 ? ` (older than ${MIN_CLAUDE_VERSION}: not supported)` : ''}`,
  );
  const launcher = existsSync(process.execPath) && existsSync(HOOK);
  lines.push(`Hook launcher: ${launcher ? 'present' : `missing (${existsSync(HOOK) ? 'Node.js' : 'reporter build'}): installed hooks would fail`}`);
  lines.push(`Local stack: ${existsSync(pipePathFor(dataDir)) ? 'running' : 'not running (hooks exit silently; nothing is recorded)'}`);
  lines.push(`Team server: ${describeEnrollment(dataDir)}`);
  lines.push(`User settings ${join(configDir, 'settings.json')}: ${describeFile(join(configDir, 'settings.json'), dataDir)}`);
  lines.push(`User local settings ${join(configDir, 'settings.local.json')}: ${describeFile(join(configDir, 'settings.local.json'), dataDir)}`);
  if (project !== undefined) {
    const claude = join(resolve(project), '.claude');
    lines.push(`Project settings ${join(claude, 'settings.json')}: ${describeFile(join(claude, 'settings.json'), dataDir)}`);
    lines.push(`Project local settings ${join(claude, 'settings.local.json')}: ${describeFile(join(claude, 'settings.local.json'), dataDir)}`);
  }
  return lines;
}

const USAGE = 'usage: hooks.js status [<project folder>] | hooks.js <install|uninstall> (<project folder> | --user) [--yes]';

function main(): void {
  const [action, ...rest] = process.argv.slice(2);
  const dataDir = reporterRoot(defaultLocalRoot());
  const configDir = claudeConfigDir();
  if (action === 'status') {
    if (rest.length > 1 || rest.some((a) => a.startsWith('--'))) throw new Error(USAGE);
    for (const line of status(rest[0], dataDir, configDir, claudeVersion())) process.stdout.write(`${line}\n`);
    return;
  }
  const flags = rest.filter((a) => a.startsWith('--'));
  const paths = rest.filter((a) => !a.startsWith('--'));
  const user = flags.includes('--user');
  if ((action !== 'install' && action !== 'uninstall') || flags.some((f) => f !== '--yes' && f !== '--user') || paths.length !== (user ? 0 : 1)) {
    throw new Error(USAGE);
  }
  const target: Target = user ? { kind: 'user' } : { kind: 'project', project: paths[0] as string };
  const write = flags.includes('--yes');
  const report = changeHooks(action, target, { dataDir, configDir, write, version: action === 'install' ? claudeVersion() : undefined });
  const scope = user ? 'every Claude Code session of this user (terminal and desktop app)' : 'sessions working in this project';
  if (!report.changed) process.stdout.write(`Nothing to ${action}: ${report.file}\n`);
  else if (!report.written) {
    process.stdout.write(`Would ${action} the A2A hooks (${report.events.length} events) in ${report.file}\n`);
    if (action === 'install') process.stdout.write(`Monitored afterwards: ${scope}.\n`);
    process.stdout.write('Nothing was written. Run again with --yes to do it.\n');
  } else {
    process.stdout.write(`${action === 'install' ? 'Installed' : 'Removed'} the A2A hooks (${report.events.length} events) in ${report.file}\n`);
    if (action === 'install') process.stdout.write(`Monitored now: ${scope}. New sessions pick this up; running sessions keep their settings.\n`);
  }
  for (const note of report.notes) process.stdout.write(`Note: ${note}\n`);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`a2a-hooks: ${error instanceof Error ? error.message : 'failed'}\n`);
    process.exitCode = 1;
  }
}
