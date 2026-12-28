/**
 * Windows access protection for A2A's local storage and IPC (key store, event queue, reporter pipe).
 *
 * Windows ignores POSIX modes (`mkdir(..., { mode: 0o700 })` keeps the inherited ACL), so the key directory
 * gets an explicit DACL: owner = current user, inheritance removed, one Allow entry for the current user.
 * ACLs are set and read through Windows PowerShell (`Set-Acl` / `Get-Acl`), a component of Windows, with
 * paths passed in environment variables (never interpolated into the command). The security descriptor is
 * checked as SDDL, which is independent of the display language.
 *
 * Nothing here sees key material. Failures return `false` / `'failed'` and never carry messages.
 */

import { spawn, spawnSync } from 'node:child_process';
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
  /** As `verifyAll`, without blocking the event loop (for checks while the reporter serves hooks). */
  verifyAllAsync?(directory: string, contents: readonly string[]): Promise<'ok' | 'insecure' | 'failed'>;
  /**
   * Replaces the DACL of a named pipe this process is serving with a Deny entry for NETWORK (remote logons)
   * followed by one Allow entry for the current user (inheritance removed), then reads it back over a second
   * connection; `true` only if it is exactly that (`isRestrictedPipeSddl`). The pipe's default DACL grants
   * Everyone and Anonymous read access (EXP-1.5.1), and the user's own Allow entry also matches the user's
   * remote (SMB) logons (EXP-1.5.2), so neither is relied on.
   * Asynchronous, so that the server keeps handling (and can tell apart) the check's own two connections.
   */
  restrictPipe(pipeName: string): Promise<boolean>;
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

// Two client connections: one replaces the DACL, a second one reads the result independently.
const RESTRICT_PIPE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Core',
  '$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
  "function Open-A2APipe($rights) { $p = New-Object System.IO.Pipes.NamedPipeClientStream('.', $env:A2A_PIPE_NAME, [System.IO.Pipes.PipeAccessRights]$rights, 'None', 'Identification', 'None'); $p.Connect(5000); return $p }",
  "$p = Open-A2APipe 'ReadData, ReadPermissions, ChangePermissions'",
  '$sd = New-Object System.IO.Pipes.PipeSecurity',
  '$sd.SetAccessRuleProtection($true, $false)',
  "$network = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-2')",
  "$sd.AddAccessRule((New-Object System.IO.Pipes.PipeAccessRule($network, 'FullControl', 'Deny')))",
  "$sd.AddAccessRule((New-Object System.IO.Pipes.PipeAccessRule($user, 'FullControl', 'Allow')))",
  // An OWNER RIGHTS entry replaces the owner's implicit READ_CONTROL and WRITE_DAC, which Windows would
  // otherwise grant even to the owner's NETWORK logons despite the Deny entry (EXP-1.5.2).
  "$ownerRights = New-Object System.Security.Principal.SecurityIdentifier('S-1-3-4')",
  "$sd.AddAccessRule((New-Object System.IO.Pipes.PipeAccessRule($ownerRights, 'ReadPermissions', 'Allow')))",
  'try { $p.SetAccessControl($sd) } finally { $p.Dispose() }',
  "$q = Open-A2APipe 'ReadData, ReadPermissions'",
  "try { $sddl = $q.GetAccessControl().GetSecurityDescriptorSddlForm('Owner, Group, Access') } finally { $q.Dispose() }",
  '[Console]::Out.Write((@{ user = $user.Value; dir = $sddl } | ConvertTo-Json -Compress))',
].join('; ');

const PIPE_NAME = /^a2a-reporter-[0-9a-f]{32}$/;

export const windowsProtection: StorageProtection = {
  async restrictPipe(pipeName) {
    if (!PIPE_NAME.test(pipeName)) {
      return false;
    }
    const report = parseReport(await runPowerShellAsync(RESTRICT_PIPE_SCRIPT, { A2A_PIPE_NAME: pipeName }));
    return report !== undefined && isRestrictedPipeSddl(report.dir, report.user);
  },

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

  async verifyAllAsync(directory, contents) {
    if (contents.length === 0 || contents.some((path) => path.includes('|'))) {
      return 'failed';
    }
    const report = parseReport(await runPowerShellAsync(INSPECT_SCRIPT, { A2A_KEY_STORE_DIR: directory, A2A_KEY_STORE_PATHS: contents.join('|') }));
    if (report?.paths?.length !== contents.length) {
      return 'failed';
    }
    const { user, paths } = report;
    return isOwnerOnlySddl(report.dir, user, true) && paths.every((sddl) => isOwnerOnlySddl(sddl, user, false)) ? 'ok' : 'insecure';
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

/** As `runPowerShell`, without blocking the event loop. Never rejects. */
export const runPowerShellAsync = async (script: string, variables: Record<string, string>): Promise<string | undefined> => (await runPowerShellBytes(script, variables))?.toString('utf8');

/**
 * As `runPowerShellAsync`, with bytes in and out. Secrets go through `input` and the answer only: environment variables
 * can be read by other programs of the same user while the helper runs (PR-24). Pieces of the answer are cleared.
 */
export function runPowerShellBytes(script: string, variables: Record<string, string>, input?: Buffer): Promise<Buffer | undefined> {
  return new Promise((resolve) => {
    try {
      const systemRoot = process.env['SystemRoot'];
      if (systemRoot === undefined || !isAbsolute(systemRoot)) {
        resolve(undefined);
        return;
      }
      const executable = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        env: { ...windowsPowerShellEnv(), ...variables },
        stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
        timeout: POWERSHELL_TIMEOUT_MS,
        windowsHide: true,
      });
      const chunks: Buffer[] = [];
      let length = 0;
      child.stdout?.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        length += chunk.length;
        if (length > MAX_OUTPUT_BYTES) child.kill();
      });
      child.on('error', () => resolve(undefined));
      child.on('close', (code) => {
        const output = code === 0 && length <= MAX_OUTPUT_BYTES ? Buffer.concat(chunks) : undefined;
        for (const chunk of chunks) chunk.fill(0);
        resolve(output);
      });
      child.stdin?.on('error', () => undefined); // the helper ended early: its exit code tells
      child.stdin?.end(input);
    } catch {
      resolve(undefined);
    }
  });
}

/**
 * The environment for Windows PowerShell. Under PowerShell 7 this process has that version's module folder in
 * `PSModulePath`, in which Windows PowerShell finds `Get-Acl` and others but cannot load them (EXP-4.70). Without the
 * variable it uses its own.
 */
export const windowsPowerShellEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));

/** Returns stdout of a successful run, or `undefined` on any failure. Never throws. */
function runPowerShell(script: string, variables: Record<string, string>): string | undefined {
  try {
    const systemRoot = process.env['SystemRoot'];
    if (systemRoot === undefined || !isAbsolute(systemRoot)) {
      return undefined;
    }
    const executable = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const result = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...windowsPowerShellEnv(), ...variables },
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
/**
 * `true` only if the pipe is owned by `userSid` and its DACL is exactly: protected; Deny NETWORK full control;
 * Allow OWNER RIGHTS read-permissions; Allow `userSid` full control. Windows evaluates entries in order, so a
 * token holding the NETWORK SID gets nothing, and because an OWNER RIGHTS entry exists the owner's implicit
 * READ_CONTROL / WRITE_DAC are not granted outside the entries (EXP-1.5.2: effective rights checked by AuthZ).
 */
export function isRestrictedPipeSddl(sddl: string, userSid: string): boolean {
  const match = /^O:([^:()]+)G:([^:()]+)(D:.*)$/.exec(sddl);
  return (
    isUserSid(userSid) &&
    match !== null &&
    match[1] === userSid &&
    match[3] === `D:P(D;;0x1f019f;;;NU)(A;;0x120000;;;OW)(A;;0x1f019f;;;${userSid})`
  );
}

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
