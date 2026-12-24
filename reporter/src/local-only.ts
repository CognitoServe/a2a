/**
 * Local-only use (D-066): a person without a team server. The reporter then keeps no events for delivery, so its queue
 * never fills (10,000 events) and personal history, notifications and the agent status keep working. Nothing is sent
 * anywhere. The flag is a small file in the owner-only reporter folder; enrolling with a server removes it.
 */

import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const LOCAL_ONLY_FILE_NAME = 'local-only.json';

export function isLocalOnly(reporterDirectory: string): boolean {
  return existsSync(join(reporterDirectory, LOCAL_ONLY_FILE_NAME));
}

/** Returns whether the change was made. The folder must exist (the reporter or `setup` creates it, owner-only). */
export function setLocalOnly(reporterDirectory: string, on: boolean): boolean {
  const file = join(reporterDirectory, LOCAL_ONLY_FILE_NAME);
  try {
    if (on) writeFileSync(file, `${JSON.stringify({ local_only_version: 1, local_only: true })}\n`, { flag: 'w' });
    else rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** Re-read at most every `ttlMs`, so a change by `a2a.js local-only` applies within seconds and a hook costs no disk read. */
export function localOnlyReader(reporterDirectory: string, ttlMs = 2_000, now: () => number = Date.now): () => boolean {
  let value = isLocalOnly(reporterDirectory);
  let readAt = now();
  return () => {
    if (now() - readAt >= ttlMs) {
      value = isLocalOnly(reporterDirectory);
      readAt = now();
    }
    return value;
  };
}
