/**
 * When the reporter was not watching (D-085): a sign of life each minute, and the times without one. Times and a fixed
 * reason only. A gap is stated as a gap; nothing is made up for it.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ALIVE_FILE_NAME = 'alive.json';
export const GAPS_FILE_NAME = 'gaps.json';
const BEAT_MS = 60_000;
/** A pause between two beats longer than this: the computer slept. */
const ASLEEP_MS = 3 * BEAT_MS;
const MAX_GAPS = 50;

/** `stopped`: ended properly. `not_running`: ended without a word (computer switched off, crash, ended from outside). */
export type GapReason = 'stopped' | 'not_running' | 'asleep';
export interface Gap {
  readonly from: string;
  readonly to: string;
  readonly reason: GapReason;
}
const REASONS: readonly unknown[] = ['stopped', 'not_running', 'asleep'];
const isTime = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value));

const read = (directory: string, name: string): unknown => {
  try {
    return JSON.parse(readFileSync(join(directory, name), 'utf8'));
  } catch {
    return undefined;
  }
};

/** Recorded gaps, oldest first. Never throws. */
export function readGaps(directory: string): Gap[] {
  const value = read(directory, GAPS_FILE_NAME);
  return Array.isArray(value) ? value.filter((g): g is Gap => typeof g === 'object' && g !== null && isTime(g.from) && isTime(g.to) && REASONS.includes(g.reason)) : [];
}

/** Records the gap since the last run, then beats. `clock` is for tests. */
export function startHealth(directory: string, write: (name: string, content: string) => boolean, clock: () => number = Date.now) {
  const add = (from: number, to: number, reason: GapReason) => {
    const gaps = [...readGaps(directory), { from: new Date(from).toISOString(), to: new Date(to).toISOString(), reason }].slice(-MAX_GAPS);
    write(GAPS_FILE_NAME, `${JSON.stringify(gaps)}\n`);
  };
  let last = clock();
  const sign = (stopped: boolean) => write(ALIVE_FILE_NAME, `${JSON.stringify({ at: new Date(last).toISOString(), stopped })}\n`);
  const before = read(directory, ALIVE_FILE_NAME) as { at?: unknown; stopped?: unknown } | undefined;
  if (isTime(before?.at) && last - Date.parse(before.at) > BEAT_MS) add(Date.parse(before.at), last, before.stopped === true ? 'stopped' : 'not_running');
  sign(false);
  const beat = () => {
    const now = clock();
    if (now - last > ASLEEP_MS) add(last, now, 'asleep');
    last = now;
    sign(false);
  };
  const timer = setInterval(beat, BEAT_MS);
  timer.unref();
  return {
    beat,
    stop() {
      clearInterval(timer);
      last = clock();
      sign(true);
    },
  };
}
