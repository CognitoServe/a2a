/**
 * Google Antigravity on this computer (D-073): which of its programs are installed, their versions, and A2A's entries in
 * the hooks file they share. Fixed, documented install places only; nothing of Antigravity's own data is opened.
 *
 * The file is a map of named groups, `{ "<name>": { "enabled"?, "SessionStart": [handler], "PostToolUse": [{ "matcher",
 * "hooks": [handler] }], … } }`. A2A adds one group and touches no other. Antigravity ignores a hook that fails, and
 * A2A's hook answers nothing, so removing A2A without removing its group would only leave a command that does nothing.
 */

import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

import { windowsPowerShellEnv } from './key-store-windows.js';
import { ANTIGRAVITY_HOOK_EVENTS, ANTIGRAVITY_MIN } from './providers/antigravity.js';
import { isFullPath } from './programs.js';

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

// ------------------------------------------------------------------------------------------------- programs

export type AntigravityProgram = 'app' | 'ide' | 'cli';
export const PROGRAM_NAME: Readonly<Record<AntigravityProgram, string>> = { app: 'Antigravity', ide: 'Antigravity IDE', cli: 'Antigravity CLI' };
export type AntigravityVersions = Readonly<Partial<Record<AntigravityProgram, string | null>>>;

/** `~/.gemini/config`, shared by the app, the CLI and the IDE. `A2A_ANTIGRAVITY_DIR` replaces it in tests. */
export function antigravityConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['A2A_ANTIGRAVITY_DIR'];
  return configured !== undefined && isAbsolute(configured) ? configured : join(homedir(), '.gemini', 'config');
}

/** The installed programs, by their documented install folders (and PATH for the CLI). */
export function antigravityPrograms(env: NodeJS.ProcessEnv = process.env): Partial<Record<AntigravityProgram, string>> {
  const local = env['LOCALAPPDATA'];
  const found: Partial<Record<AntigravityProgram, string>> = {};
  const first = (paths: readonly string[]) => paths.find((path) => isFullPath(path) && existsSync(path));
  const base = local !== undefined && isAbsolute(local) ? [local] : [];
  const app = first(base.map((dir) => join(dir, 'Programs', 'Antigravity', 'Antigravity.exe')));
  const ide = first(base.map((dir) => join(dir, 'Programs', 'Antigravity IDE', 'Antigravity IDE.exe')));
  const path = (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter((dir) => dir !== '');
  const cli = first([...base.map((dir) => join(dir, 'agy', 'bin', 'agy.exe')), ...path.map((dir) => join(dir, 'agy.exe'))]);
  if (app !== undefined) found.app = app;
  if (ide !== undefined) found.ide = ide;
  if (cli !== undefined) found.cli = cli;
  return found;
}

const VERSION = /(?:^|\s|v)(\d{1,4}\.\d{1,4}\.\d{1,6})(?:\D|$)/;
const versionIn = (text: string | null | undefined): string | null => VERSION.exec(text ?? '')?.[1] ?? null;
const POWERSHELL = (env: NodeJS.ProcessEnv) => join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** The version a program reports: the CLI says it; for the others it is in the program file. The path goes in the environment, never in the command. */
function versionCommand(program: AntigravityProgram, path: string, env: NodeJS.ProcessEnv): { file: string; args: string[]; env: NodeJS.ProcessEnv } {
  return program === 'cli'
    ? { file: path, args: ['--version'], env }
    : { file: POWERSHELL(env), args: ['-NoProfile', '-NonInteractive', '-Command', '[Console]::Out.Write((Get-Item -LiteralPath $env:A2A_PROGRAM).VersionInfo.ProductVersion)'], env: { ...windowsPowerShellEnv(env), A2A_PROGRAM: path } };
}

/** Versions of the installed programs; `null` when a program is there but does not say. */
export function antigravityVersions(env: NodeJS.ProcessEnv = process.env): AntigravityVersions {
  const versions: Partial<Record<AntigravityProgram, string | null>> = {};
  for (const [program, path] of Object.entries(antigravityPrograms(env)) as [AntigravityProgram, string][]) {
    const command = versionCommand(program, path, env);
    const result: SpawnSyncReturns<string> = spawnSync(command.file, command.args, { encoding: 'utf8', timeout: 20_000, windowsHide: true, cwd: dirname(command.file), env: command.env });
    versions[program] = versionIn(result.stdout);
  }
  return versions;
}

/** The version for the dashboard: the app's, else the CLI's, else the IDE's. Without blocking; never rejects. */
export async function antigravityVersion(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const programs = antigravityPrograms(env);
  for (const program of ['app', 'cli', 'ide'] as const) {
    const path = programs[program];
    if (path === undefined) continue;
    const command = versionCommand(program, path, env);
    const text = await new Promise<string>((resolve) => {
      try {
        const child = spawn(command.file, command.args, { windowsHide: true, cwd: dirname(command.file), stdio: ['ignore', 'pipe', 'ignore'], env: command.env, timeout: 20_000 });
        let out = '';
        child.stdout.on('data', (chunk: Buffer) => {
          if (out.length < 200) out += chunk.toString('utf8');
        });
        child.on('error', () => resolve(''));
        child.on('close', () => resolve(out));
      } catch {
        resolve('');
      }
    });
    const version = versionIn(text);
    if (version !== null) return version;
  }
  return null;
}

const older = (a: string, b: string) => {
  const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
};

/** Whether the hooks can be added for these versions: a reason not to, and what is worth knowing. */
export function antigravityCompatibility(versions: AntigravityVersions): { readonly problem?: string; readonly notes: readonly string[] } {
  const notes: string[] = [];
  for (const program of ['app', 'cli'] as const) {
    const version = versions[program];
    if (typeof version === 'string' && older(version, ANTIGRAVITY_MIN[program])) {
      return { problem: `${PROGRAM_NAME[program]} ${version} is older than ${ANTIGRAVITY_MIN[program]}, the oldest version whose hooks give A2A what it needs; update it first`, notes };
    }
    if (version === null) notes.push(`The version of ${PROGRAM_NAME[program]} could not be read, so it was not checked.`);
  }
  if (Object.keys(versions).length === 0) notes.push('Antigravity was not found in its usual places: version not checked.');
  if (versions.ide !== undefined) notes.push('Antigravity IDE reads the same hooks file; A2A has not been tested with it.');
  return { notes };
}

// ------------------------------------------------------------------------------------------------- hooks file

/**
 * One argument for `cmd.exe`, which runs the hooks on Windows. Plain paths are written without quotes, because releases
 * differ in how they pass quotes on. Others are quoted, and the command then starts with `call`: `cmd /c` removes the
 * first and last quote of a line that begins with one.
 */
const PLAIN = /^[\p{L}\p{N}_.:\\~-]+$/u;
function commandFor(node: string, hookFile: string, dataDir: string): string {
  const args = [node, hookFile, '--root', dataDir, '--provider', 'antigravity'].map((a) => a.replaceAll('/', '\\'));
  if (args.some((a) => /["%\r\n]/.test(a))) throw new Error('paths containing " or % cannot be used in an Antigravity hook command');
  return args.every((a) => PLAIN.test(a)) ? args.join(' ') : `call ${args.map((a) => (PLAIN.test(a) ? a : `"${a}"`)).join(' ')}`;
}

export interface AntigravityHooks {
  readonly command: string;
  readonly group: Json;
  readonly ours: (command: string) => boolean;
  readonly dataDir: string;
}

/** Longest time Antigravity waits; the hook ends itself after 2 seconds. */
const TIMEOUT_SECONDS = 5;

export function antigravityHooks(dataDir: string, hookFile: string, node = process.execPath): AntigravityHooks {
  const command = commandFor(node, hookFile, dataDir);
  const handler = { type: 'command', command, timeout: TIMEOUT_SECONDS };
  const end = `hook.js --root ${dataDir.replaceAll('/', '\\')} --provider antigravity`.toLowerCase();
  return {
    command,
    dataDir,
    group: Object.fromEntries(ANTIGRAVITY_HOOK_EVENTS.map((event) => [event, event === 'PostToolUse' ? [{ matcher: '*', hooks: [handler] }] : [handler]])),
    ours: (text) => text.replaceAll('"', '').toLowerCase().endsWith(end),
  };
}

const ANY_A2A = /hook\.js"? --root .* --provider antigravity$/i;
const commandOf = (value: unknown): string => (isObject(value) && typeof value['command'] === 'string' ? value['command'] : '');

/** `file` without A2A's own handlers; a group is dropped only when nothing but them was in it. Other content is kept as it is. */
export function removeAntigravityHooks(file: Json, hooks: AntigravityHooks): Json {
  const result: Json = {};
  let removed = false;
  for (const [name, group] of Object.entries(file)) {
    if (!isObject(group)) {
      result[name] = group;
      continue;
    }
    let touched = false;
    const kept: Json = {};
    for (const [event, entries] of Object.entries(group)) {
      if (!Array.isArray(entries)) {
        kept[event] = entries;
        continue;
      }
      const rest: unknown[] = [];
      for (const entry of entries) {
        if (hooks.ours(commandOf(entry))) {
          touched = true;
          continue;
        }
        const inner = isObject(entry) ? entry['hooks'] : undefined;
        if (isObject(entry) && Array.isArray(inner) && inner.some((h) => hooks.ours(commandOf(h)))) {
          touched = true;
          const others = inner.filter((h) => !hooks.ours(commandOf(h)));
          if (others.length > 0) rest.push({ ...entry, hooks: others });
          continue;
        }
        rest.push(entry);
      }
      if (rest.length > 0 || entries.length === 0) kept[event] = rest;
    }
    if (!touched) result[name] = group;
    else {
      removed = true;
      if (Object.keys(kept).some((key) => key !== 'enabled')) result[name] = kept;
    }
  }
  return removed ? result : file;
}

/** `file` with exactly one copy of A2A's group, named `a2a` unless another data folder's group has that name. */
export function addAntigravityHooks(file: Json, hooks: AntigravityHooks): Json {
  const clean = removeAntigravityHooks(file, hooks);
  const name = Object.hasOwn(clean, 'a2a') ? `a2a-${createHash('sha256').update(hooks.dataDir.toLowerCase()).digest('hex').slice(0, 8)}` : 'a2a';
  if (Object.hasOwn(clean, name)) throw new Error(`the hooks file already has another group named "${name}"; left unchanged`);
  return { ...clean, [name]: structuredClone(hooks.group) };
}

export function findAntigravityHooks(file: Json, hooks: AntigravityHooks): { events: string[]; current: string[]; foreign: number; commands: string[]; off: boolean } {
  const events = new Set<string>();
  const current = new Set<string>();
  const commands = new Set<string>();
  let foreign = 0;
  let off = false;
  for (const group of Object.values(file)) {
    if (!isObject(group)) continue;
    for (const [event, entries] of Object.entries(group)) {
      for (const entry of Array.isArray(entries) ? entries : []) {
        for (const handler of isObject(entry) && Array.isArray(entry['hooks']) ? entry['hooks'] : [entry]) {
          const command = commandOf(handler);
          if (hooks.ours(command)) {
            events.add(event);
            commands.add(command);
            if (group['enabled'] === false) off = true;
            if (JSON.stringify(entry) === JSON.stringify((hooks.group[event] as unknown[] | undefined)?.[0])) current.add(event);
          } else if (ANY_A2A.test(command)) foreign += 1;
        }
      }
    }
  }
  return { events: [...events].sort(), current: [...current].sort(), foreign, commands: [...commands].sort(), off };
}
