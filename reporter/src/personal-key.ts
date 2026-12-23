/**
 * The key that encrypts personal history (Level 2): 32 random bytes, kept on disk only as Windows DPAPI output for the
 * current user (`ProtectedData`, scope CurrentUser), in the owner-only personal folder. Another Windows account, or a
 * copy of the disk without this user's credentials, cannot unprotect it; malware running as this user can.
 * Deleting the key file makes the history unreadable.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { runPowerShellAsync } from './key-store-windows.js';
import { PERSONAL_KEY_FILE_NAME } from './personal-settings.js';

const HEADER = 'a2a-personal-key v1';
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Protects and unprotects key bytes; replaced in tests. */
export interface KeyProtector {
  protect(raw: Buffer): Promise<string | undefined>;
  unprotect(protectedBase64: string): Promise<Buffer | undefined>;
}

const SCRIPT = (method: 'Protect' | 'Unprotect') =>
  `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Security; $b = [Convert]::FromBase64String($env:A2A_DPAPI_INPUT); ` +
  `[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::${method}($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser))`;

export const dpapiProtector: KeyProtector = {
  async protect(raw) {
    const output = (await runPowerShellAsync(SCRIPT('Protect'), { A2A_DPAPI_INPUT: raw.toString('base64') }))?.trim();
    return output !== undefined && BASE64.test(output) ? output : undefined;
  },
  async unprotect(protectedBase64) {
    const output = (await runPowerShellAsync(SCRIPT('Unprotect'), { A2A_DPAPI_INPUT: protectedBase64 }))?.trim();
    if (output === undefined || !BASE64.test(output)) return undefined;
    const raw = Buffer.from(output, 'base64');
    return raw.length === 32 ? raw : undefined;
  },
};

/** The key, created on first use. `undefined` if it cannot be read, unprotected or created. Never rejects. */
export async function loadOrCreatePersonalKey(
  directory: string,
  protector: KeyProtector,
  write: (name: string, content: string) => boolean,
): Promise<Buffer | undefined> {
  try {
    const file = join(directory, PERSONAL_KEY_FILE_NAME);
    if (existsSync(file)) {
      const [header, body, rest] = readFileSync(file, 'utf8').split('\n');
      if (header !== HEADER || body === undefined || !BASE64.test(body) || (rest !== undefined && rest !== '')) return undefined;
      return await protector.unprotect(body);
    }
    const raw = randomBytes(32);
    const protectedKey = await protector.protect(raw);
    if (protectedKey === undefined) return undefined;
    // Check the round trip before anything is encrypted with it.
    const back = await protector.unprotect(protectedKey);
    if (back === undefined || !back.equals(raw)) return undefined;
    return write(PERSONAL_KEY_FILE_NAME, `${HEADER}\n${protectedKey}\n`) ? raw : undefined;
  } catch {
    return undefined;
  }
}
