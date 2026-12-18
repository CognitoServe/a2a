/**
 * Persistent session key storage: one 32-byte key per user per installation.
 *
 * Layout: `<root>/session-key/key.bin`. The `session-key` directory and the key file inside it are created
 * together and appear atomically: the key is written into a private staging directory, which is then
 * renamed to `session-key`. A rename never replaces an existing directory, so concurrent first runs agree on
 * one key (the losers load the winner's). Therefore:
 * - `session-key` absent            → first-time initialization (`created: true`);
 * - `session-key` present, key gone → unexpected key loss (`key_missing`), never regenerated;
 * - key unreadable or malformed     → `key_inaccessible` / `key_corrupt`, never replaced.
 * Every load re-checks that the directory and file are real (not links), have one hard link and are
 * accessible only to the current user (platform protection), and fails closed otherwise.
 *
 * Key file format (69 bytes): "A2AK" | version 0x01 | 32 key bytes | SHA-256 of the preceding 37 bytes.
 * Buffers that hold key material and are owned here are cleared after use. Results carry a fixed code only:
 * never key material, paths or system messages. Nothing is logged.
 */

import { createHash, randomUUID, timingSafeEqual, type KeyObject } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
  type Stats,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { generateSessionKeyMaterial, importSessionKey, SESSION_KEY_BYTES } from './session-key.js';
import { windowsProtection, type StorageProtection } from './key-store-windows.js';

export type KeyStoreErrorCode =
  | 'unsupported_platform'
  | 'invalid_location'
  | 'key_missing'
  | 'key_corrupt'
  | 'key_inaccessible'
  | 'insecure_storage'
  | 'verification_failed'
  | 'initialization_failed'
  | 'internal_error';

export type KeyStoreResult =
  | { readonly ok: true; readonly key: KeyObject; readonly created: boolean }
  | { readonly ok: false; readonly error: { readonly code: KeyStoreErrorCode } };

export interface KeyStoreOptions {
  /** Application data directory; defaults to `defaultKeyStoreRoot()`. Must be absolute. */
  readonly root?: string;
  /** Defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
}

export const KEY_DIRECTORY_NAME = 'session-key';
export const KEY_FILE_NAME = 'key.bin';
const STAGING_PREFIX = '.session-key.staging-';

const MAGIC = Buffer.from('A2AK', 'ascii');
const FORMAT_VERSION = 1;
const HEADER_BYTES = MAGIC.length + 1;
const CHECKSUM_BYTES = 32;
export const KEY_FILE_BYTES = HEADER_BYTES + SESSION_KEY_BYTES + CHECKSUM_BYTES;

const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 50;

/**
 * The per-user application data directory. Windows: `%USERPROFILE%\.a2a`, not `%LOCALAPPDATA%`, because
 * processes started by a packaged (MSIX) app such as Claude Desktop have new `%LOCALAPPDATA%` folders
 * redirected into the package's private storage (EXP-1.4.1), which would give desktop and terminal hooks
 * different keys. Other platforms: `$HOME/.a2a`. `undefined` if the variable is unset or not absolute.
 */
export function defaultKeyStoreRoot(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const home = platform === 'win32' ? env['USERPROFILE'] : env['HOME'];
  return home !== undefined && home !== '' && isAbsolute(home) ? join(home, '.a2a') : undefined;
}

/** Storage protection for a platform; `undefined` where none is implemented (macOS and Linux, for now). */
export function protectionFor(platform: NodeJS.Platform): StorageProtection | undefined {
  return platform === 'win32' ? windowsProtection : undefined;
}

/** Loads the session key, creating it on first use. Never throws; fails closed. */
export function loadOrCreateSessionKey(options: KeyStoreOptions = {}): KeyStoreResult {
  try {
    const protection = protectionFor(options.platform ?? process.platform);
    if (protection === undefined) {
      return fail('unsupported_platform');
    }
    const root = options.root ?? defaultKeyStoreRoot();
    if (root === undefined || !isAbsolute(root)) {
      return fail('invalid_location');
    }
    const rootStats = lstatOrMissing(root);
    if (rootStats === INACCESSIBLE) {
      return fail('key_inaccessible');
    }
    if (rootStats !== MISSING && !isRealDirectory(rootStats)) {
      return fail('insecure_storage');
    }
    const keyDirectory = join(root, KEY_DIRECTORY_NAME);
    const directoryStats = lstatOrMissing(keyDirectory);
    if (directoryStats === INACCESSIBLE) {
      return fail('key_inaccessible');
    }
    if (directoryStats === MISSING) {
      return initialize(root, keyDirectory, protection);
    }
    return load(keyDirectory, protection, false);
  } catch {
    return fail('internal_error');
  }
}

function load(keyDirectory: string, protection: StorageProtection, created: boolean): KeyStoreResult {
  const directoryStats = lstatOrMissing(keyDirectory);
  if (directoryStats === MISSING) {
    return fail('key_missing');
  }
  if (directoryStats === INACCESSIBLE) {
    return fail('key_inaccessible');
  }
  if (!isRealDirectory(directoryStats)) {
    return fail('insecure_storage');
  }
  const keyFile = join(keyDirectory, KEY_FILE_NAME);
  const fileStats = lstatOrMissing(keyFile);
  if (fileStats === MISSING) {
    return fail('key_missing');
  }
  if (fileStats === INACCESSIBLE) {
    return fail('key_inaccessible');
  }
  if (!fileStats.isFile() || fileStats.isSymbolicLink()) {
    return fail('insecure_storage');
  }

  const access = protection.verify(keyDirectory, keyFile);
  if (access !== 'ok') {
    return fail(access === 'insecure' ? 'insecure_storage' : 'verification_failed');
  }

  const content = Buffer.alloc(KEY_FILE_BYTES + 1); // one spare byte detects over-long files
  try {
    let fd: number;
    try {
      fd = openSync(keyFile, 'r');
    } catch {
      return fail('key_inaccessible');
    }
    let length: number;
    try {
      const stats = fstatSync(fd);
      if (!stats.isFile() || stats.nlink !== 1) {
        return fail('insecure_storage');
      }
      length = readSync(fd, content, 0, content.length, 0);
    } catch {
      return fail('key_inaccessible');
    } finally {
      closeSync(fd);
    }
    const material = decodeKeyFile(content, length);
    if (material === undefined) {
      return fail('key_corrupt');
    }
    const imported = importSessionKey(material);
    if (!imported.ok) {
      return fail(imported.error.code === 'invalid_key' ? 'key_corrupt' : 'internal_error');
    }
    return { ok: true, key: imported.key, created };
  } finally {
    content.fill(0);
  }
}

function initialize(root: string, keyDirectory: string, protection: StorageProtection): KeyStoreResult {
  try {
    mkdirSync(root, { recursive: true });
  } catch {
    return fail('initialization_failed');
  }
  const staging = join(root, `${STAGING_PREFIX}${randomUUID()}`);
  try {
    mkdirSync(staging);
  } catch {
    return fail('initialization_failed');
  }
  try {
    // The directory is restricted before any key material is written into it.
    if (!protection.restrictDirectory(staging)) {
      return fail('initialization_failed');
    }
    const stagedFile = join(staging, KEY_FILE_NAME);
    if (!writeNewKeyFile(stagedFile) || protection.verify(staging, stagedFile) !== 'ok') {
      return fail('initialization_failed');
    }
    for (let attempt = 1; ; attempt += 1) {
      try {
        renameSync(staging, keyDirectory);
        return load(keyDirectory, protection, true);
      } catch {
        // Windows reports both "another process won" and a transient lock (for example an anti-virus
        // scan of the new file) as EPERM, so look at the outcome instead of the error.
        if (lstatOrMissing(keyDirectory) !== MISSING) {
          return load(keyDirectory, protection, false);
        }
        if (attempt >= RENAME_ATTEMPTS) {
          return fail('initialization_failed');
        }
        sleep(RENAME_RETRY_MS);
      }
    }
  } finally {
    removeQuietly(staging);
  }
}

/** Writes a new key file, exclusively, and flushes it to disk. Clears every buffer it owns. */
function writeNewKeyFile(file: string): boolean {
  const material = generateSessionKeyMaterial();
  const content = encodeKeyFile(material);
  material.fill(0);
  try {
    const fd = openSync(file, 'wx');
    try {
      let written = 0;
      while (written < content.length) {
        written += writeSync(fd, content, written, content.length - written);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    return false;
  } finally {
    content.fill(0);
  }
}

export function encodeKeyFile(material: Uint8Array): Buffer {
  const content = Buffer.alloc(KEY_FILE_BYTES);
  MAGIC.copy(content, 0);
  content[MAGIC.length] = FORMAT_VERSION;
  content.set(material, HEADER_BYTES);
  checksum(content).copy(content, HEADER_BYTES + SESSION_KEY_BYTES);
  return content;
}

/** Returns a view of the key bytes inside `content`, or `undefined` if the file is malformed. */
export function decodeKeyFile(content: Buffer, length: number): Buffer | undefined {
  if (length !== KEY_FILE_BYTES || !content.subarray(0, MAGIC.length).equals(MAGIC)) {
    return undefined;
  }
  if (content[MAGIC.length] !== FORMAT_VERSION) {
    return undefined;
  }
  const expected = checksum(content);
  const stored = content.subarray(HEADER_BYTES + SESSION_KEY_BYTES, KEY_FILE_BYTES);
  const valid = timingSafeEqual(expected, stored);
  expected.fill(0);
  return valid ? content.subarray(HEADER_BYTES, HEADER_BYTES + SESSION_KEY_BYTES) : undefined;
}

function checksum(content: Buffer): Buffer {
  return createHash('sha256').update(content.subarray(0, HEADER_BYTES + SESSION_KEY_BYTES)).digest();
}

const MISSING: unique symbol = Symbol('missing');
const INACCESSIBLE: unique symbol = Symbol('inaccessible');

function lstatOrMissing(path: string): Stats | typeof MISSING | typeof INACCESSIBLE {
  try {
    return lstatSync(path);
  } catch (error) {
    return (error as { code?: unknown }).code === 'ENOENT' ? MISSING : INACCESSIBLE;
  }
}

function isRealDirectory(stats: Stats): boolean {
  return stats.isDirectory() && !stats.isSymbolicLink();
}

function removeQuietly(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Best effort; a leftover staging directory is never mistaken for the key directory.
  }
}

function sleep(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function fail(code: KeyStoreErrorCode): KeyStoreResult {
  return { ok: false, error: { code } };
}
