/**
 * The Windows user's own environment variables, `HKCU\Environment` (D-089). Antigravity reads its telemetry settings from
 * nowhere else. Only variables whose names start with a given prefix are read, and only named ones are changed.
 *
 * A change is written by Windows PowerShell with the values in its environment, never in a command line, and only while the
 * variables still have the values that were read. Programs that are already running keep the old values.
 *
 * With `A2A_ANTIGRAVITY_DIR` (isolated tests) a file in that folder takes the place of the registry, so a test can never
 * change the person's real variables.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { windowsPowerShellEnv } from './key-store-windows.js';

export type Variables = Readonly<Record<string, string>>;
export interface UserEnvironment {
  readonly name: string;
  /** The user's variables with this prefix, and those set for every user of the computer. Throws when Windows does not answer. */
  read(prefix: string): { readonly user: Variables; readonly machine: Variables };
  /** Sets, or with `null` deletes, variables that still have the value in `before`. Throws when that is not certain. */
  change(to: Readonly<Record<string, string | null>>, before: Variables): void;
}

const MACHINE = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';

/** `reg query` output: `    NAME    REG_SZ    value`. */
export function parseRegistryValues(text: string, prefix: string): Variables {
  const found: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^ {4}([^\s=]+) {4}REG_(?:EXPAND_)?SZ {4}(.*)$/.exec(line);
    if (match?.[1]?.toUpperCase().startsWith(prefix) === true) found[match[1].toUpperCase()] = match[2] ?? '';
  }
  return found;
}

// Everything is checked before anything is written. Deleting a variable that does not exist makes Windows tell running
// programs (Explorer above all) that the environment changed, so that what they start next has the new values.
const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:A2A_ENVIRONMENT_KEY, $true)',
  'if ($null -eq $key) { exit 3 }',
  '$changes = @(($env:A2A_ENVIRONMENT_CHANGES | ConvertFrom-Json).changes)',
  'foreach ($c in $changes) { if ([string]$key.GetValue($c.name, $null) -cne [string]$c.before) { exit 4 } }',
  'foreach ($c in $changes) { if ($null -eq $c.value) { $key.DeleteValue($c.name, $false) } else { $key.SetValue($c.name, $c.value, [Microsoft.Win32.RegistryValueKind]::String) } }',
  '$key.Close()',
  "if ($env:A2A_ENVIRONMENT_KEY -eq 'Environment') { [Environment]::SetEnvironmentVariable('A2A_ENVIRONMENT_CHANGED', $null, 'User') }",
].join('; ');

export function windowsUserEnvironment(env: NodeJS.ProcessEnv = process.env, key = 'Environment'): UserEnvironment {
  const system = join(env['SystemRoot'] ?? 'C:\\Windows', 'System32');
  const query = (path: string, prefix: string) => {
    const result = spawnSync(join(system, 'reg.exe'), ['query', path], { encoding: 'utf8', timeout: 10_000, windowsHide: true, env });
    if (result.status !== 0) throw new Error('Windows did not give the user environment variables');
    return parseRegistryValues(result.stdout, prefix);
  };
  return {
    name: `Windows user environment variables (HKCU\\${key})`,
    read: (prefix) => ({ user: query(`HKCU\\${key}`, prefix), machine: query(MACHINE, prefix) }),
    change(to, before) {
      const changes = Object.entries(to).map(([name, value]) => ({ name, value, before: before[name] ?? null }));
      if (changes.length === 0) return;
      const result = spawnSync(join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], {
        timeout: 60_000, windowsHide: true, stdio: 'ignore', env: { ...windowsPowerShellEnv(env), A2A_ENVIRONMENT_KEY: key, A2A_ENVIRONMENT_CHANGES: JSON.stringify({ changes }) },
      });
      if (result.status === 4) throw new Error('the environment variables changed while A2A was updating them; left unchanged, run again');
      if (result.status !== 0) throw new Error('the environment variables could not be changed');
    },
  };
}

function fileEnvironment(directory: string): UserEnvironment {
  const file = join(directory, 'user-environment.json');
  const all = () => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { user?: Variables; machine?: Variables }) : {});
  const only = (values: Variables | undefined, prefix: string) => Object.fromEntries(Object.entries(values ?? {}).filter(([name]) => name.startsWith(prefix)));
  return {
    name: file,
    read: (prefix) => ({ user: only(all().user, prefix), machine: only(all().machine, prefix) }),
    change(to) {
      const now = all();
      const user = { ...now.user, ...to };
      mkdirSync(directory, { recursive: true });
      writeFileSync(file, JSON.stringify({ ...now, user: Object.fromEntries(Object.entries(user).filter(([, value]) => value !== null)) }));
    },
  };
}

/** `undefined` where A2A cannot set them (not Windows). */
export function userEnvironment(env: NodeJS.ProcessEnv = process.env): UserEnvironment | undefined {
  const isolated = env['A2A_ANTIGRAVITY_DIR'];
  if (isolated !== undefined && isAbsolute(isolated)) return fileEnvironment(isolated);
  return process.platform === 'win32' ? windowsUserEnvironment(env) : undefined;
}
