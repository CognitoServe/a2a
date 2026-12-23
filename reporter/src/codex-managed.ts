/**
 * Computer-wide (managed) Codex hooks (EXP-4.35, D-055). Codex runs a user's own hooks only after that user trusts them
 * with /hooks; hooks in `%ProgramData%\OpenAI\Codex\hooks.json` are managed and trusted by policy, so nobody has to
 * review them. Such a hook runs for every user of the computer, so everything it executes must be changeable by
 * administrators only:
 * - the hook program is copied to `%ProgramFiles%\A2A\reporter` (administrators-only by default), not run from a folder
 *   that users can modify, and checked;
 * - the `%ProgramData%\OpenAI\Codex` folder (which ordinary users could otherwise create first) is created with an
 *   administrators-only ACL, or checked if it exists;
 * - Node.js itself must not be user-writable.
 * Each user's hook still delivers to that user's own reporter (`%USERPROFILE%\.a2a`).
 */

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

/** Checks and changes that need Windows; replaced in tests. */
export interface Machine {
  /** Whether this process runs as an administrator (elevated). */
  elevated(): boolean;
  /** Restricts a new folder to administrators and SYSTEM (full) and users (read and run); `false` if that failed. */
  protect(directory: string): boolean;
  /** Whether a non-administrator group (Users, Authenticated Users, Everyone, Interactive) can change `path`. */
  userWritable(path: string): boolean;
}

const system32 = (exe: string) => join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', exe);
const WIDE_GROUP = /(BUILTIN\\Users|NT AUTHORITY\\Authenticated Users|Everyone|NT AUTHORITY\\INTERACTIVE):((?:\([A-Z,]+\))+)/g;
const WRITE_RIGHT = /\((?:[A-Z,]*,)?(F|M|W|WD|AD|WDAC|WO|DC|D)(?:,[A-Z,]*)?\)/;

export const windowsMachine: Machine = {
  elevated: () => spawnSync(system32('net.exe'), ['session'], { stdio: 'ignore', windowsHide: true }).status === 0,
  protect(directory) {
    // Well-known SIDs: SYSTEM, Administrators, Users.
    const result = spawnSync(system32('icacls.exe'), [directory, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-32-545:(OI)(CI)RX'], { stdio: 'ignore', windowsHide: true });
    return result.status === 0 && !windowsMachine.userWritable(directory);
  },
  userWritable(path) {
    const result = spawnSync(system32('icacls.exe'), [path], { encoding: 'utf8', windowsHide: true });
    if (result.status !== 0) return true; // unknown counts as unsafe
    for (const match of result.stdout.matchAll(WIDE_GROUP)) {
      // Inherit-only entries `(IO)` apply to children, which are checked themselves.
      if ((match[2] ?? '').includes('(IO)')) continue;
      if (WRITE_RIGHT.test(match[2] ?? '')) return true;
    }
    return false;
  },
};

/** Where the managed hook program is installed. */
export function managedProgramDir(env: NodeJS.ProcessEnv): string {
  const programFiles = env['ProgramFiles'];
  return join(programFiles !== undefined && isAbsolute(programFiles) ? programFiles : 'C:\\Program Files', 'A2A', 'reporter');
}

/**
 * Copies the hook program (this build's `dist/src` and the package file that marks it as ES modules) to `target`, and
 * returns the copied `hook.js`. Throws with a plain explanation when the result would not be administrators-only.
 */
export function installManagedProgram(sourceSrc: string, target: string, machine: Machine): string {
  if (machine.userWritable(dirname(process.execPath))) throw new Error(`Node.js (${process.execPath}) can be changed by ordinary users; install Node.js for all users (Program Files) first`);
  const parent = dirname(target);
  const created = !existsSync(parent);
  mkdirSync(parent, { recursive: true });
  if (created ? !machine.protect(parent) : machine.userWritable(parent)) throw new Error(`${parent} can be changed by ordinary users; it was left as it is`);
  rmSync(target, { recursive: true, force: true });
  const files = join(target, 'dist', 'src');
  mkdirSync(files, { recursive: true });
  for (const name of readdirSync(sourceSrc, { recursive: true }) as string[]) {
    if (name.endsWith('.js')) {
      mkdirSync(dirname(join(files, name)), { recursive: true });
      cpSync(join(sourceSrc, name), join(files, name));
    }
  }
  cpSync(join(sourceSrc, '..', '..', 'package.json'), join(target, 'package.json'));
  if (machine.userWritable(files)) throw new Error(`${files} can be changed by ordinary users`);
  return join(files, 'hook.js');
}

/** Prepares the managed hooks folder: created administrators-only, or refused if it exists and users can change it. */
export function prepareManagedHooksDir(directory: string, machine: Machine): void {
  const parent = dirname(directory);
  for (const folder of [parent, directory]) {
    if (!existsSync(folder)) {
      mkdirSync(folder);
      if (!machine.protect(folder)) throw new Error(`${folder} could not be restricted to administrators`);
    } else if (machine.userWritable(folder)) {
      throw new Error(`${folder} can be changed by ordinary users, so hooks there would not be safe for everyone; restrict it to administrators first`);
    }
  }
}
