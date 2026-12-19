/**
 * Windows access protection for the session key store.
 *
 * Windows ignores POSIX modes (`mkdir(..., { mode: 0o700 })` keeps the inherited ACL), so the key directory
 * gets an explicit DACL: owner = current user, inheritance removed, one Allow entry for the current user.
 * ACLs are set and read through Windows PowerShell (`Set-Acl` / `Get-Acl`), a component of Windows, with
 * paths passed in environment variables (never interpolated into the command). The security descriptor is
 * checked as SDDL, which is independent of the display language.
 *
 * Nothing here sees key material. Failures return `false` / `'failed'` and never carry messages.
 */

import { spawnSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

/** Platform-specific protection of A2A's local storage (key store, event queue). */
export interface StorageProtection {
  /**
   * Restricts a newly created, still-empty directory (and what is later created in it) to the current user,
   * and confirms the result; `false` unless the directory is now owner-only.
   */
  restrictDirectory(directory: string): boolean;
  /** `'ok'` only if `directory` and `file` are owned by, and accessible only to, the current user. */
  verify(directory: string, file: string): 'ok' | 'insecure' | 'failed';
  /**
   * `'ok'` only if `directory` (which must not inherit access) and every path in `contents` (files or
   * directories inside it) are owned by, and accessible only to, the current user. One check for all.
   */
  verifyAll(directory: string, contents: readonly string[]): 'ok' | 'insecure' | 'failed';
}

const POWERSHELL_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

const RESTRICT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
  '$acl = New-Object System.Security.AccessControl.DirectorySecurity',
  '$acl.SetOwner($user)',
  '$acl.SetAccessRuleProtection($true, $false)',
  "$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($user, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')",
  '$acl.AddAccessRule($rule)',
  'Set-Acl -LiteralPath $env:A2A_KEY_STORE_DIR -AclObject $acl',
  '$dir = (Get-Acl -LiteralPath $env:A2A_KEY_STORE_DIR).Sddl',
  '[Console]::Out.Write((@{ user = $user.Value; dir = $dir } | ConvertTo-Json -Compress))',
].join('; ');

// Paths are separated by '|', which Windows does not allow in file names.
const INSPECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
  '$dir = (Get-Acl -LiteralPath $env:A2A_KEY_STORE_DIR).Sddl',
  "$paths = @($env:A2A_KEY_STORE_PATHS -split '\\|' | ForEach-Object { (Get-Acl -LiteralPath $_).Sddl })",
  '[Console]::Out.Write((ConvertTo-Json -InputObject @{ user = $user; dir = $dir; paths = $paths } -Compress))',
].join('; ');

export const windowsProtection: StorageProtection = {
  restrictDirectory(directory) {
    const report = parseReport(runPowerShell(RESTRICT_SCRIPT, { A2A_KEY_STORE_DIR: directory }));
    return report !== undefined && isOwnerOnlySddl(report.dir, report.user, true);
  },
  verify(directory, file) {
    return windowsProtection.verifyAll(directory, [file]);
  },
  verifyAll(directory, contents) {
    if (contents.length === 0 || contents.some((path) => path.includes('|'))) {
      return 'failed';
    }
    const report = parseReport(
      runPowerShell(INSPECT_SCRIPT, { A2A_KEY_STORE_DIR: directory, A2A_KEY_STORE_PATHS: contents.join('|') }),
    );
    if (report?.paths?.length !== contents.length) {
      return 'failed';
    }
    const { user, paths } = report;
    return isOwnerOnlySddl(report.dir, user, true) && paths.every((sddl) => isOwnerOnlySddl(sddl, user, false))
      ? 'ok'
      : 'insecure';
  },
};

interface AclReport {
  readonly user: string;
  readonly dir: string;
  readonly paths?: readonly string[];
}

/** Parses the JSON a script printed; `undefined` unless it has the expected shape. */
function parseReport(output: string | undefined): AclReport | undefined {
  if (output === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return undefined;
  }
  const { user, dir, paths } = parsed as Record<string, unknown>;
  if (typeof user !== 'string' || !isUserSid(user) || typeof dir !== 'string') {
    return undefined;
  }
  if (paths === undefined) {
    return { user, dir };
  }
  if (!Array.isArray(paths) || !paths.every((sddl): sddl is string => typeof sddl === 'string')) {
    return undefined;
  }
  return { user, dir, paths };
}

/** Returns stdout of a successful run, or `undefined` on any failure. Never throws. */
function runPowerShell(script: string, variables: Record<string, string>): string | undefined {
  try {
    const systemRoot = process.env['SystemRoot'];
    if (systemRoot === undefined || !isAbsolute(systemRoot)) {
      return undefined;
    }
    const executable = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const result = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, ...variables },
      encoding: 'utf8',
      maxBuffer: MAX_OUTPUT_BYTES,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: POWERSHELL_TIMEOUT_MS,
      windowsHide: true,
    });
    return result.status === 0 && result.error === undefined ? result.stdout : undefined;
  } catch {
    return undefined;
  }
}

const USER_SID = /^S-1-5-21(-\d{1,10}){4}$/;
const SDDL = /^O:([^:()]+)G:([^:()]+)D:([A-Z]*)((?:\([^()]*\))+)(S:.*)?$/;

function isUserSid(value: string): boolean {
  return USER_SID.test(value);
}

/**
 * True if an SDDL security descriptor is owned by `userSid` and its DACL grants access to nobody else:
 * every Allow entry names `userSid` (Deny entries only remove access and are permitted). A missing, empty
 * or null DACL (`NO_ACCESS_CONTROL`) and object-specific or conditional entries are rejected. With
 * `requireProtected`, the DACL must not inherit from its parent (`P` flag).
 */
export function isOwnerOnlySddl(sddl: string, userSid: string, requireProtected: boolean): boolean {
  const match = SDDL.exec(sddl);
  if (match === null) {
    return false;
  }
  const [, owner, , flags = '', aces = ''] = match;
  if (owner !== userSid || (requireProtected && !flags.includes('P'))) {
    return false;
  }
  let allowsUser = false;
  for (const ace of aces.slice(1, -1).split(')(')) {
    const fields = ace.split(';');
    if (fields.length !== 6) {
      return false;
    }
    const [type, , , objectType, inheritedObjectType, sid] = fields;
    if (objectType !== '' || inheritedObjectType !== '') {
      return false;
    }
    if (type === 'A' && sid === userSid) {
      allowsUser = true;
    } else if (type !== 'D') {
      return false;
    }
  }
  return allowsUser;
}
