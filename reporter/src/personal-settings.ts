/**
 * Level 2 personal history settings (docs/LEVEL_2.md). Loaded by the hook process, so this module stays small and
 * loads nothing heavy: no database, no key.
 *
 * Personal history is off unless `<root>\personal\settings.json` says `"enabled": true`. Everything it collects stays in
 * that owner-only folder and is never sent to the A2A server.
 */

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';

export const PERSONAL_DIRECTORY_NAME = 'personal';
export const SETTINGS_FILE_NAME = 'settings.json';
export const PERSONAL_KEY_FILE_NAME = 'key.dpapi';
export const HISTORY_FILE_NAME = 'history.db';
export const VIEWER_FILE_NAME = 'viewer.json';
/** The secret of the address the agents send token usage to; there only while usage is turned on (D-083). */
export const USAGE_TOKEN_FILE_NAME = 'usage-token';
const MAX_SETTINGS_BYTES = 4_096;

/** Longest text kept per prompt or response, in UTF-8 bytes; longer text is cut and marked. */
export const MAX_TEXT_BYTES = 256 * 1024;

export interface PersonalSettings {
  readonly enabled: boolean;
  /** Recording paused from the viewer: the store stays open for reading, nothing new is kept (D-054). */
  readonly paused: boolean;
  readonly retentionDays: number;
  readonly maxMegabytes: number;
}

export const DEFAULT_SETTINGS: PersonalSettings = { enabled: false, paused: false, retentionDays: 30, maxMegabytes: 200 };

/** Whether prompts and replies are kept now. */
export const isRecording = (settings: PersonalSettings | undefined): boolean => settings?.enabled === true && !settings.paused;

export const isRetentionDays = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 3650;
export const isMaxMegabytes = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 10 && (value as number) <= 10_000;

/** The settings, `DEFAULT_SETTINGS` (off) if the file is missing, `undefined` if it is unreadable or invalid. Never throws. */
export function readPersonalSettings(root: string): PersonalSettings | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(join(root, PERSONAL_DIRECTORY_NAME, SETTINGS_FILE_NAME), 'r');
  } catch (error) {
    return (error as { code?: unknown }).code === 'ENOENT' ? DEFAULT_SETTINGS : undefined;
  }
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile() || stats.size > MAX_SETTINGS_BYTES) return undefined;
    const bytes = Buffer.alloc(stats.size);
    if (readSync(fd, bytes, 0, stats.size, 0) !== stats.size) return undefined;
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort().join(',');
    if ((keys !== 'enabled,max_megabytes,retention_days,settings_version' && keys !== 'enabled,max_megabytes,paused,retention_days,settings_version') || record['settings_version'] !== 1) return undefined;
    const { enabled, paused = false, retention_days: retentionDays, max_megabytes: maxMegabytes } = record;
    if (typeof enabled !== 'boolean' || typeof paused !== 'boolean' || !isRetentionDays(retentionDays) || !isMaxMegabytes(maxMegabytes)) return undefined;
    return { enabled, paused, retentionDays, maxMegabytes };
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

export function serializeSettings(settings: PersonalSettings): string {
  return `${JSON.stringify({ settings_version: 1, enabled: settings.enabled, paused: settings.paused, retention_days: settings.retentionDays, max_megabytes: settings.maxMegabytes })}\n`;
}

/** Cuts `text` to at most `maxBytes` UTF-8 bytes on a character boundary. */
export function truncateUtf8(text: string, maxBytes: number = MAX_TEXT_BYTES): { readonly text: string; readonly truncated: boolean } {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return { text, truncated: false };
  let end = maxBytes;
  // Step back over continuation bytes (10xxxxxx) so no character is split.
  while (end > 0 && ((bytes[end] as number) & 0xc0) === 0x80) end -= 1;
  return { text: bytes.subarray(0, end).toString('utf8'), truncated: true };
}
