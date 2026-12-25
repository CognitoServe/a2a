/**
 * The key that encrypts personal history (Level 2): 32 random bytes, kept on disk only as Windows DPAPI output for the
 * current user (`ProtectedData`, scope CurrentUser), in the owner-only personal folder. Another Windows account, or a
 * copy of the disk without this user's credentials, cannot unprotect it; malware running as this user can.
 * Deleting the key file makes the history unreadable.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { runPowerShellBytes } from './key-store-windows.js';
import { HISTORY_FILE_NAME, PERSONAL_KEY_FILE_NAME } from './personal-settings.js';

const HEADER = 'a2a-personal-key v1';
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Protects and unprotects key bytes; replaced in tests. */
export interface KeyProtector {
  protect(raw: Buffer): Promise<string | undefined>;
  unprotect(protectedBase64: string): Promise<Buffer | undefined>;
}

/** Bytes in, bytes out, through the helper's own pipes: the key is never in its command line or environment (PR-24). */
const SCRIPT = (method: 'Protect' | 'Unprotect') =>
  `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Security; $m = New-Object System.IO.MemoryStream; [Console]::OpenStandardInput().CopyTo($m); $b = $m.ToArray(); ` +
  `$r = [System.Security.Cryptography.ProtectedData]::${method}($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
  `$o = [Console]::OpenStandardOutput(); $o.Write($r, 0, $r.Length); $o.Flush(); [Array]::Clear($b, 0, $b.Length); [Array]::Clear($m.GetBuffer(), 0, $m.GetBuffer().Length); [Array]::Clear($r, 0, $r.Length)`;

export const dpapiProtector: KeyProtector = {
  async protect(raw) {
    const output = await runPowerShellBytes(SCRIPT('Protect'), {}, raw);
    return output !== undefined && output.length > raw.length ? output.toString('base64') : undefined;
  },
  async unprotect(protectedBase64) {
    const raw = await runPowerShellBytes(SCRIPT('Unprotect'), {}, Buffer.from(protectedBase64, 'base64'));
    return raw?.length === 32 ? raw : undefined;
  },
};

/**
 * The key, created on first use. `undefined` if it cannot be read, unprotected or created. `missing` if there is a history
 * but no key: a new key could never open it, and would hide that restoring the old key file brings it back (PR-14).
 * Never rejects.
 */
export async function loadOrCreatePersonalKey(
  directory: string,
  protector: KeyProtector,
  write: (name: string, content: string) => boolean,
): Promise<Buffer | 'missing' | undefined> {
  try {
    const file = join(directory, PERSONAL_KEY_FILE_NAME);
    if (existsSync(file)) {
      const [header, body, rest] = readFileSync(file, 'utf8').split('\n');
      if (header !== HEADER || body === undefined || !BASE64.test(body) || (rest !== undefined && rest !== '')) return undefined;
      return await protector.unprotect(body);
    }
    if (existsSync(join(directory, HISTORY_FILE_NAME))) return 'missing';
    const raw = randomBytes(32);
    const protectedKey = await protector.protect(raw);
    if (protectedKey === undefined) return undefined;
    // Check the round trip before anything is encrypted with it.
    const back = await protector.unprotect(protectedKey);
    if (back === undefined || !back.equals(raw)) return undefined;
    back.fill(0);
    return write(PERSONAL_KEY_FILE_NAME, `${HEADER}\n${protectedKey}\n`) ? raw : undefined;
  } catch {
    return undefined;
  }
}
