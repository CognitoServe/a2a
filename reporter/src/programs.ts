/**
 * Finds the agents' command-line programs without Windows' own search, which looks in the current folder before PATH: a
 * `claude.exe` in an untrusted folder would run as soon as someone asked A2A for its status there (FA-01, D-095).
 */

import { statSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

/** A drive letter or a network share; `\folder` and `folder` depend on where the program was started. */
export const isFullPath = (path: string): boolean => /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/.test(path);
/** `%`, `"` and line breaks would mean something else to `cmd.exe`, which `.cmd` files need. */
const UNSAFE = /[%"\r\n]/;

/** The program's full path from the absolute folders of PATH, or undefined. */
export function findProgram(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const path = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '';
  for (const entry of path.split(delimiter)) {
    const folder = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!isFullPath(folder)) continue;
    for (const extension of ['.exe', '.cmd']) {
      const file = join(folder, name + extension);
      try {
        if (!UNSAFE.test(file) && statSync(file).isFile()) return file;
      } catch {
        // Not in this folder.
      }
    }
  }
  return undefined;
}

export interface VersionCommand {
  readonly file: string;
  readonly args: string[];
  readonly options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly windowsHide: true; readonly windowsVerbatimArguments: boolean };
}

/** How to ask an agent's program for its version, or undefined when it is not on PATH. */
export function versionCommand(name: 'claude' | 'codex', env: NodeJS.ProcessEnv = process.env): VersionCommand | undefined {
  const file = findProgram(name, env);
  if (file === undefined) return undefined;
  const script = file.endsWith('.cmd');
  return {
    file: script ? join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe') : file,
    args: script ? ['/d', '/s', '/c', `""${file}" --version"`] : ['--version'],
    // npm's `.cmd` files start `node` by its name alone, so the current folder must not be searched there either.
    options: { cwd: dirname(file), env: { ...env, NoDefaultCurrentDirectoryInExePath: '1', DISABLE_AUTOUPDATER: '1' }, windowsHide: true, windowsVerbatimArguments: script },
  };
}
