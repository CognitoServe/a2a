/**
 * Adds, removes and inspects A2A's observational hooks in a provider's settings (D-032, D-035, D-039): Claude Code
 * (`settings.json`, `settings.local.json`), Codex (`hooks.json`) and Antigravity (`hooks.json`, D-073). Used by the device command `a2a.ts` and by the
 * local stack's `hooks.js`.
 *
 * - Only A2A's own entries for one data folder are added or removed; every other setting and hook is kept. A file
 *   that cannot be understood, or that someone else changed meanwhile, is left as it is. File contents are never
 *   printed (user settings can hold environment variables and tokens).
 * - Install refuses a provider older than the oldest verified version, and refuses when another settings file holds
 *   A2A hooks with different commands: Claude Code runs identical commands once (EXP-4.10), different ones twice.
 *   Codex runs even identical ones twice (EXP-4.22), so there any second copy is refused.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

import { readCredentials } from './credential.js';
import {
  addAntigravityHooks,
  antigravityCompatibility,
  antigravityConfigDir,
  antigravityHooks,
  antigravityVersions,
  findAntigravityHooks,
  removeAntigravityHooks,
  type AntigravityHooks,
  type AntigravityVersions,
} from './antigravity-app.js';
import { PROVIDER_NAME, type Provider } from './event.js';
import { SYNC } from './hook-sync.js';
import { REPORTER_DIRECTORY_NAME } from './ipc.js';
import { CLAUDE_CODE_HOOK_EVENTS } from './providers/claude-code.js';
import { ANTIGRAVITY_HOOK_EVENTS } from './providers/antigravity.js';
import { CODEX_HOOK_EVENTS } from './providers/codex.js';
import { versionCommand } from './programs.js';

type Json = Record<string, unknown>;

/** The oldest versions these hooks were verified with (EXP-4.3, EXP-4.10; EXP-4.11, EXP-4.20). */
export const MIN_VERSION: Readonly<Record<Exclude<Provider, 'antigravity'>, string>> = { 'claude-code': '2.1.168', codex: '0.179.0' };
export { PROVIDER_NAME };

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const fwd = (path: string) => path.replaceAll('\\', '/');

interface Hook {
  readonly type: 'command';
  readonly command: string;
  readonly timeout: number;
  readonly async?: true;
}
/** The hooks of one provider that report to one data folder. */
export interface HookSet {
  readonly provider: Provider;
  readonly events: Readonly<Record<string, readonly { readonly hooks: readonly Hook[] }[]>>;
  /** How the commands end; identifies them whatever Node.js or repository path they start with. */
  readonly marker: string;
  /** Antigravity's file has its own format (`antigravity-app.ts`). */
  readonly antigravity?: AntigravityHooks;
}


/** Codex allows these hooks 3 seconds at most; A2A's hook ends itself after 2. */
const SHORT: readonly string[] = ['Interrupt', 'SessionEnd'];

/**
 * `hookFile` is the reporter's compiled `hook.js`. On Windows Codex runs hook commands with PowerShell (EXP-4.11): the
 * call operator `&` is required, and paths with `$`, a backtick or an apostrophe are refused because they would change.
 */
export function hookSet(provider: Provider, dataDir: string | undefined, hookFile: string): HookSet {
  if (provider === 'antigravity') {
    if (dataDir === undefined) throw new Error('--managed is for Codex only');
    const antigravity = antigravityHooks(dataDir, hookFile);
    return { provider, marker: '', antigravity, events: Object.fromEntries(ANTIGRAVITY_HOOK_EVENTS.map((event) => [event, []])) };
  }
  const codex = provider === 'codex';
  // Without a data folder (managed Codex hooks, one file for every user of the computer) each user's hook uses that
  // user's own default folder, `%USERPROFILE%\.a2a`, and so that user's own reporter.
  const root = dataDir === undefined ? '' : ` --root "${fwd(dataDir)}"`;
  const marker = `hook.js"${root}${codex ? ' --provider codex' : ''}`;
  const command = `${codex ? '& ' : ''}"${fwd(process.execPath)}" "${fwd(hookFile)}"${root}${codex ? ' --provider codex' : ''}`;
  if (codex && /[$`']/.test(command)) throw new Error('paths containing $, ` or \' cannot be used in a Codex hook command');
  const events = codex ? CODEX_HOOK_EVENTS : CLAUDE_CODE_HOOK_EVENTS;
  return {
    provider,
    marker,
    events: Object.fromEntries(events.map((event) => [event, [{ hooks: [{ type: 'command', command, timeout: codex && SHORT.includes(event) ? 3 : 10, ...(SYNC[provider].includes(event) ? {} : { async: true as const }) }] }]])),
  };
}

/** Any A2A hook command, whatever its data folder. */
const ANY_A2A = /[\\/]reporter[\\/]dist[\\/]src[\\/]hook\.js" --root "/;

/** `settings` without the hook commands of `set`; empty containers that leaves are dropped. */
export function removeHooks(settings: Json, set: HookSet): Json {
  if (set.antigravity !== undefined) return removeAntigravityHooks(settings, set.antigravity);
  const hooks = settings['hooks'];
  if (hooks === undefined) return settings;
  if (!isObject(hooks)) throw new Error('unexpected "hooks" value; file left unchanged');
  const { marker } = set;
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

/** `settings` with exactly one copy of the hooks of `set`. */
export function addHooks(settings: Json, set: HookSet): Json {
  if (set.antigravity !== undefined) return addAntigravityHooks(settings, set.antigravity);
  const clean = removeHooks(settings, set);
  const existing = (clean['hooks'] ?? {}) as Record<string, unknown[]>;
  const merged: Record<string, unknown[]> = { ...existing };
  for (const [event, groups] of Object.entries(structuredClone(set.events))) merged[event] = [...(merged[event] ?? []), ...groups];
  return { ...clean, hooks: merged };
}

/** What a settings object holds of A2A's hooks. */
export interface HookFindings {
  /** Events with an A2A hook for the data folder. */
  readonly events: readonly string[];
  /** Those whose command is exactly the one this installation would write. */
  readonly current: readonly string[];
  /** A2A hook commands for another data folder. */
  readonly foreign: number;
  /** Distinct A2A commands for the data folder (more than one: an outdated entry remains). */
  readonly commands: readonly string[];
  /** The person turned the group off in the agent (Antigravity). */
  readonly off?: boolean;
}

export function findHooks(settings: Json, set: HookSet): HookFindings {
  if (set.antigravity !== undefined) return findAntigravityHooks(settings, set.antigravity);
  const { marker } = set;
  const expected = new Map(Object.entries(set.events).map(([event, groups]) => [event, JSON.stringify(groups[0]?.hooks[0])]));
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

/** The Codex configuration folder: `CODEX_HOME` (absolute) or `~/.codex`. */
export function codexConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['CODEX_HOME'];
  return configured !== undefined && configured !== '' && isAbsolute(configured) ? resolve(configured) : join(homedir(), '.codex');
}

/** The configuration folder of a provider for this user. */
export const configDirFor = (provider: Provider, env: NodeJS.ProcessEnv = process.env): string =>
  provider === 'antigravity' ? antigravityConfigDir(env) : provider === 'codex' ? codexConfigDir(env) : claudeConfigDir(env);

/**
 * `managed`: Codex only, the computer-wide `%ProgramData%\OpenAI\Codex\hooks.json`. Codex trusts managed hooks by
 * policy, so nobody has to review them with /hooks (EXP-4.35); writing it needs an administrator.
 */
export type Target = { readonly kind: 'user' } | { readonly kind: 'managed' } | { readonly kind: 'project'; readonly project: string };

/** The folder of Codex's computer-wide (managed) hooks file. */
export function codexManagedDir(env: NodeJS.ProcessEnv = process.env): string {
  const programData = env['ProgramData'];
  return join(programData !== undefined && isAbsolute(programData) ? programData : 'C:\\ProgramData', 'OpenAI', 'Codex');
}

const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
const real = (path: string) => (existsSync(path) ? realpathSync(path) : resolve(path));

/** The settings file a target's install writes. */
export function targetFile(target: Target, configDir: string, provider: Provider = 'claude-code'): string {
  if (target.kind === 'managed') {
    if (provider !== 'codex') throw new Error(`--managed is for Codex only: ${PROVIDER_NAME[provider]} runs installed hooks without a review`);
    return join(configDir, 'hooks.json');
  }
  if (target.kind === 'user') return join(configDir, provider === 'claude-code' ? 'settings.json' : 'hooks.json');
  const folder = resolve(target.project);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error('the project folder does not exist');
  const claude = join(folder, provider === 'antigravity' ? '.agents' : provider === 'codex' ? '.codex' : '.claude');
  if (samePath(real(folder), real(homedir())) || samePath(real(claude), real(configDir)) || samePath(real(folder), real(configDir))) {
    throw new Error('refusing to change user-level settings through a project path; use --user to install for every session');
  }
  return join(claude, provider === 'claude-code' ? 'settings.local.json' : 'hooks.json');
}

/** The other settings files the provider reads for a target (where duplicates could come from). */
function relatedFiles(target: Target, configDir: string, provider: Provider): string[] {
  if (provider !== 'claude-code') return target.kind === 'project' ? [join(configDir, 'hooks.json')] : [];
  const user = [join(configDir, 'settings.json'), join(configDir, 'settings.local.json')];
  if (target.kind !== 'project') return user.slice(1);
  const claude = join(resolve(target.project), '.claude');
  return [...user, join(claude, 'settings.json')];
}

/**
 * Replaces an agent's settings file in one step. The copy written first can hold the person's own keys, so none is left behind:
 * not when this fails, and not one that an earlier run left when it was ended in between (FA-11).
 */
export function replaceSettings(file: string, text: string): void {
  const folder = dirname(file);
  mkdirSync(folder, { recursive: true });
  for (const name of readdirSync(folder)) {
    if (!name.startsWith(`${basename(file)}.a2a-`) || !/\.a2a-\d+\.tmp$/.test(name)) continue;
    const stats = lstatSync(join(folder, name), { throwIfNoEntry: false });
    if (stats?.isFile() === true && Date.now() - stats.mtimeMs > 60_000) rmSync(join(folder, name), { force: true });
  }
  const staging = `${file}.a2a-${process.pid}.tmp`;
  try {
    writeFileSync(staging, text, { flag: 'wx' });
    renameSync(staging, file);
  } catch (error) {
    rmSync(staging, { force: true });
    throw error;
  }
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

/** Installed CLI version of a provider (`<cli> --version`), or undefined when it is not on PATH. */
export function providerVersion(provider: Provider): string | undefined {
  if (provider === 'antigravity') {
    const versions = antigravityVersions();
    return versions.app ?? versions.cli ?? versions.ide ?? undefined;
  }
  const command = versionCommand(provider === 'codex' ? 'codex' : 'claude');
  if (command === undefined) return undefined;
  const result = spawnSync(command.file, command.args, { ...command.options, encoding: 'utf8', timeout: 20_000 });
  return /(?:^|\s)(\d+\.\d+\.\d+)/.exec(result.stdout ?? '')?.[1];
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

export interface ChangeOptions {
  readonly set: HookSet;
  readonly configDir: string;
  readonly write: boolean;
  /** Installed version of the provider (`undefined`: not found on PATH; only a warning, the desktop app bundles its own). */
  readonly version: string | undefined;
  /** Versions of Antigravity's programs, for its own check. */
  readonly antigravity?: AntigravityVersions | undefined;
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
  const { set } = options;
  const name = PROVIDER_NAME[set.provider];
  const file = targetFile(target, options.configDir, set.provider);
  const read = readSettings(file);
  if (read.state === 'unreadable') throw new Error(`the settings file is ${read.reason}; left unchanged`);
  const settings = read.state === 'ok' ? read.settings : {};
  const notes: string[] = [];
  if (action === 'install') {
    if (set.provider === 'antigravity') {
      const verdict = antigravityCompatibility(options.antigravity ?? {});
      if (verdict.problem !== undefined) throw new Error(verdict.problem);
      notes.push(...verdict.notes);
      if (target.kind === 'project') notes.push('Antigravity runs a project\'s own hooks only after you trust that folder.');
    } else if (options.version === undefined) {
      notes.push(`${name} CLI not found on PATH: version not checked${set.provider === 'claude-code' ? ' (the desktop app bundles its own)' : ''}.`);
    } else if (compareVersions(options.version, MIN_VERSION[set.provider]) < 0) {
      throw new Error(`${name} ${options.version} is older than ${MIN_VERSION[set.provider]}, the oldest version A2A's hooks were verified with; update ${name} first`);
    }
    const mine = new Set(set.antigravity !== undefined ? [set.antigravity.command] : Object.values(set.events).map((groups) => groups[0]?.hooks[0]?.command));
    for (const other of relatedFiles(target, options.configDir, set.provider)) {
      const otherRead = readSettings(other);
      if (otherRead.state !== 'ok') continue;
      const found = findHooks(otherRead.settings, set);
      if (found.commands.some((command) => !mine.has(command))) {
        throw new Error(`${other} has A2A hooks with other commands; events would be reported twice. Uninstall or reinstall there first`);
      }
      if (found.events.length === 0) continue;
      // Claude Code runs identical hooks once (EXP-4.10); Codex runs each copy (EXP-4.22).
      if (set.provider !== 'claude-code') throw new Error(`${other} already has the A2A hooks, so this project is monitored; ${name} would report its events twice`);
      notes.push(`${other} already has the same A2A hooks; Claude Code runs identical hooks once.`);
    }
    if (set.provider !== 'claude-code' && target.kind === 'user') notes.push(`If a project has its own A2A hooks for ${name}, remove them there first: ${name} would report its events twice.`);
    if (target.kind === 'managed') {
      notes.push('Every user of this computer is monitored by their own reporter once they set A2A up; Codex trusts these hooks without /hooks.');
      notes.push('Users who also have A2A hooks in their own .codex\\hooks.json should remove them (a2a.js hooks uninstall --codex --user), or Codex reports their events twice.');
    }
  }
  const next = action === 'install' ? addHooks(settings, set) : removeHooks(settings, set);
  const changed = JSON.stringify(next) !== JSON.stringify(settings);
  const before = findHooks(settings, set).events;
  const events = action === 'install' ? Object.keys(set.events) : before;
  if (action === 'uninstall') {
    const left = findHooks(next, set);
    if (left.foreign > 0) notes.push(`${left.foreign} A2A hook entries for another data folder were left in place.`);
    for (const other of relatedFiles(target, options.configDir, set.provider)) {
      const otherRead = readSettings(other);
      if (otherRead.state === 'ok' && findHooks(otherRead.settings, set).events.length > 0) notes.push(`${other} still has A2A hooks; sessions that read it are still monitored.`);
    }
  }
  let written = false;
  if (changed && options.write) {
    // Someone (Claude Code itself) may have changed the file since it was read: then leave it alone.
    const again = readSettings(file);
    if ((again.state === 'ok' ? again.text : undefined) !== (read.state === 'ok' ? read.text : undefined) || again.state !== read.state) {
      throw new Error('the settings file changed while A2A was updating it; left unchanged, run again');
    }
    if (Object.keys(next).length === 0 && (target.kind === 'project' || set.provider !== 'claude-code')) {
      rmSync(file);
    } else {
      replaceSettings(file, `${JSON.stringify(next, null, 2)}\n`);
    }
    written = true;
    if (read.state === 'ok' && read.text.replace(/^\uFEFF/, '') !== `${JSON.stringify(settings, null, 2)}\n`) {
      notes.push('The file was rewritten with standard JSON formatting (2-space indent); its settings are otherwise unchanged.');
    }
  }
  return { file, changed, written, events: changed ? events : [], notes };
}

/** One settings file's A2A hook state, for `status`. */
export function describeFile(file: string, set: HookSet): string {
  const read = readSettings(file);
  if (read.state === 'absent') return 'no file';
  if (read.state === 'unreadable') return `cannot be read (${read.reason})`;
  const found = findHooks(read.settings, set);
  const total = Object.keys(set.events).length;
  const parts: string[] = [];
  if (found.events.length === 0) parts.push('not installed');
  else parts.push(`installed for ${found.events.length} of ${total} events${found.current.length === total && found.commands.length === 1 ? '' : ' (outdated or partial: reinstall)'}${found.off === true ? '; turned off in the hooks file' : ''}`);
  if (found.foreign > 0) parts.push(`${found.foreign} A2A entries for another data folder`);
  return parts.join('; ');
}

/** Team-mode enrollment of the reporter for `dataDir` (D-037 step 7d): the server address and state, never the secret. */
export function describeEnrollment(dataDir: string): string {
  const directory = join(dataDir, REPORTER_DIRECTORY_NAME);
  const { current, next } = readCredentials(directory);
  const enrolled = current ?? next;
  if (enrolled === undefined) return 'not enrolled (development mode, or run a2a.js setup)';
  let state: unknown;
  try {
    state = (JSON.parse(readFileSync(join(directory, 'delivery.json'), 'utf8')) as Record<string, unknown>)['credential'];
  } catch {
    state = undefined;
  }
  const verdict = state === 'refused' ? 're-enrollment needed: the server refuses this credential (revoked?)' : state === 'enrolled' ? 'accepted by the server' : 'not yet confirmed by a running reporter';
  return `enrolled with ${enrolled.server_url}${enrolled.label === null ? '' : ` as "${enrolled.label}"`}; ${verdict}`;
}
