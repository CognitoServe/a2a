/**
 * Events a hook could not hand over because the reporter was not there or did not answer (D-085). The hook writes one
 * small file per event into `<root>/reporter/spool`; the reporter takes them in, with their own times, as soon as it runs.
 *
 * A file holds only what a hook would have sent over the pipe: event name, session ID, provider, labels, activity
 * category, model name, time and an event ID. Never a prompt, a reply, a path or a tool's input. The folder inherits the
 * reporter folder's owner-only access, and the reporter makes it: a hook never creates a folder.
 * The event ID also travels with the live request, so an event whose answer got lost is not counted twice.
 */

import { appendFileSync, closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export const SPOOL_DIRECTORY = 'spool';
/** Written by `a2a.js stop`, removed by `start`: the person turned monitoring off, so nothing is kept and nothing counts as lost. */
export const STOPPED_FILE_NAME = 'stopped';
export const MAX_SPOOLED = 5_000;
export const MAX_SPOOL_AGE_MS = 7 * 86_400_000;
const MAX_FILE_BYTES = 2_048;
const NAME = /^\d{13}-[0-9a-f-]{36}\.json$/;

/** Keeps one event for later; false if it could not be kept. Never throws and never waits. */
export function keepEvent(reporterDirectory: string, eventId: string, at: number, event: object): boolean {
  const directory = join(reporterDirectory, SPOOL_DIRECTORY);
  let temporary: string | undefined;
  try {
    const stats = lstatSync(directory, { throwIfNoEntry: false });
    if (stats === undefined || !stats.isDirectory() || stats.isSymbolicLink() || readdirSync(directory).length >= MAX_SPOOLED) return false;
    const content = JSON.stringify({ v: 1, event_id: eventId, at: new Date(at).toISOString(), ...event });
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) return false;
    const name = `${String(at).padStart(13, '0')}-${eventId}`;
    temporary = join(directory, `${name}.tmp`);
    const fd = openSync(temporary, 'wx');
    try {
      writeSync(fd, content);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, join(directory, `${name}.json`));
    return true;
  } catch {
    if (temporary !== undefined) remove(temporary);
    return false;
  }
}

/** What was lost, with its time and a fixed reason, one line each: written by the hooks and the reporter, read by `status`. */
export const FAILURES_FILE_NAME = 'hook-failures.log';
export const MAX_FAILURES_BYTES = 64 * 1024;

/** Notes prompts or replies that the reporter could not keep (D-095). Never throws. */
export function noteLostTexts(reporterDirectory: string, texts: number): void {
  try {
    appendFileSync(join(reporterDirectory, FAILURES_FILE_NAME), `${new Date().toISOString()} text_lost\n`.repeat(texts));
  } catch {
    // The status says that nothing is being kept, as long as that lasts.
  }
}

/** Keeps the newer half of a full list: a full one would hide every later loss. */
export function trimFailures(reporterDirectory: string): void {
  const file = join(reporterDirectory, FAILURES_FILE_NAME);
  try {
    const text = readFileSync(file, 'utf8');
    if (text.length < (MAX_FAILURES_BYTES * 3) / 4) return;
    const half = text.slice(-MAX_FAILURES_BYTES / 2);
    writeFileSync(file, half.slice(half.indexOf('\n') + 1));
  } catch {
    // None yet, or in use: next time.
  }
}

export const isStopped = (reporterDirectory: string): boolean => existsSync(join(reporterDirectory, STOPPED_FILE_NAME));

/** The oldest kept events, at most `limit`; `content` is undefined for a file that is no event. Never throws. */
export function keptEvents(reporterDirectory: string, limit: number): { readonly path: string; readonly content: Buffer | undefined }[] {
  const directory = join(reporterDirectory, SPOOL_DIRECTORY);
  let names: string[];
  try {
    names = readdirSync(directory).sort();
  } catch {
    return [];
  }
  const found: { path: string; content: Buffer | undefined }[] = [];
  for (const name of names) {
    if (found.length >= limit) break;
    const path = join(directory, name);
    try {
      const stats = lstatSync(path);
      // A temporary file is a hook at work; an old one belongs to a hook that was ended.
      if (name.endsWith('.tmp') && Date.now() - stats.mtimeMs < 60_000) continue;
      found.push({ path, content: NAME.test(name) && stats.isFile() && stats.size <= MAX_FILE_BYTES ? readFileSync(path) : undefined });
    } catch {
      // Gone or in use: seen again next time.
    }
  }
  return found;
}

export function remove(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Seen again next time; its event ID keeps it from counting twice.
  }
}
