/**
 * Password hashing and policy (D-037 §6): scrypt from `node:crypto` (N=2^17, r=8, p=1, 16-byte salt, 32-byte
 * key), stored as `scrypt$17$8$1$<salt>$<key>` (base64url). No dependency.
 */

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

import { RateLimitedError } from './rate-limit.js';

const LOG_N = 17;
const R = 8;
const P = 1;
const KEY_BYTES = 32;
/** scrypt needs 128 * N * r bytes (128 MiB at these parameters); allow twice that. */
const MAX_MEM = 2 * 128 * 2 ** LOG_N * R;
/**
 * Hashing slots: at most this many at once (256 MiB, and half of Node's worker threads), and this many waiting.
 * Anyone who can reach the server can ask for a hash (sign-in), so more are refused (`RateLimitedError`, 429).
 */
const MAX_HASHING = 2;
const MAX_WAITING = 16;

export const MIN_PASSWORD_LENGTH = 12;
/** Bounds the work an unauthenticated request can cause. */
export const MAX_PASSWORD_LENGTH = 256;

function derive(password: string, salt: Buffer, logN: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFC'), salt, KEY_BYTES, { N: 2 ** logN, r, p, maxmem: MAX_MEM }, (error, key) => (error === null ? resolve(key) : reject(error)));
  });
}

let hashing = 0;
const waiting: (() => void)[] = [];
/** Runs `run` in a hashing slot, or throws `RateLimitedError` without running it. Not reentrant. */
export async function inHashingSlot<T>(run: () => Promise<T>): Promise<T> {
  if (hashing >= MAX_HASHING) {
    if (waiting.length >= MAX_WAITING) throw new RateLimitedError();
    await new Promise<void>((resolve) => waiting.push(resolve)); // the finished run hands over its slot
  } else {
    hashing++;
  }
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next === undefined) hashing--;
    else next();
  }
}

/** Hashes a new password in a hashing slot. */
export const hashPassword = (password: string): Promise<string> => inHashingSlot(() => hash(password));

async function hash(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, LOG_N, R, P);
  return `scrypt$${LOG_N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

const STORED = /^scrypt\$(\d{1,2})\$(\d{1,2})\$(\d{1,2})\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/;

/** True when `password` matches `stored`. A malformed stored value never matches. Call inside `inHashingSlot`. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const match = STORED.exec(stored);
  if (match === null) return false;
  const [logN, r, p] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (logN < 14 || logN > 20 || r < 1 || r > 16 || p < 1 || p > 4) return false;
  const key = await derive(password, Buffer.from(match[4] ?? '', 'base64url'), logN, r, p);
  return timingSafeEqual(key, Buffer.from(match[5] ?? '', 'base64url'));
}

/** A valid hash of a random password: unknown accounts are checked against it so they take as long as real ones. */
let dummy: Promise<string> | undefined;
export function dummyHash(): Promise<string> {
  dummy ??= hash(randomBytes(24).toString('base64url'));
  return dummy;
}

/** Short list of the most common passwords of at least 12 characters (lower-cased comparison). */
const COMMON = new Set([
  '123456789012', '1234567890123', '12345678901234', '123456123456', '111111111111', '000000000000', 'qwertyuiopas',
  'qwertyuiop12', 'qwerty123456', '1q2w3e4r5t6y', '1qaz2wsx3edc', 'passwordpassword', 'password1234', 'password12345',
  'password123456', 'password123!', 'passw0rd1234', 'administrator', 'admin1234567', 'adminadminadmin', 'changeme1234',
  'letmein12345', 'welcome12345', 'iloveyou1234', 'abcdefghijkl', 'abc123456789', 'aaaaaaaaaaaa', 'trustno1trustno1',
  'football1234', 'baseball1234', 'superman1234', 'monkey123456', 'dragon123456', 'sunshine1234', 'princess1234',
  'starwars1234', 'whatever1234', 'qazwsxedcrfv', 'zaq12wsxcde3', 'asdfghjkl123', 'asdfasdfasdf', 'zxcvbnm12345',
  'correcthorsebatterystaple', 'thisismypassword', 'mypassword123', 'p@ssw0rd1234', 'p@ssword1234', 'secret123456',
]);

export type PasswordProblem = 'password_too_short' | 'password_too_long' | 'password_too_common';

/** Why `password` is not acceptable for an account with this login and display name, or undefined. */
export function passwordProblem(password: string, login: string, displayName: string): PasswordProblem | undefined {
  const length = [...password].length;
  if (length < MIN_PASSWORD_LENGTH) return 'password_too_short';
  if (length > MAX_PASSWORD_LENGTH) return 'password_too_long';
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password) || lower.includes(login.toLowerCase()) || (displayName.length >= 4 && lower.includes(displayName.toLowerCase()))) {
    return 'password_too_common';
  }
  return undefined;
}
