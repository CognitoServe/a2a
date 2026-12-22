/**
 * Durable local event queue: one file per normalized event.
 *
 * Layout (`<root>` defaults to `%USERPROFILE%\.a2a`, D-019):
 *   <root>/queue/               owner-only directory (same protection as the key store)
 *   <root>/queue/records/       <observed_at>_<event_id>.json — one published record per event
 *   <root>/queue/tmp/           records being written (never read)
 *   <root>/queue/quarantine/    corrupt, foreign or duplicate records, and events the server permanently
 *                               rejected (`setAside`), moved aside (never deleted here)
 *
 * Writes are atomic: a record is written to `tmp/` (exclusive create, fsync) and then published with a hard
 * link, which fails if the name already exists, so concurrent writers never overwrite each other and a
 * reader never sees a partial record. Records are read in file-name order (observed_at, then event_id) and
 * deleted only by `acknowledge`. Only events that pass `validateEvent` are written, and only their six
 * schema fields plus a checksum: never raw payloads or keys. Results carry fixed codes only.
 *
 * Ordering, overflow and durability: see docs/ARCHITECTURE.md ("Local event queue").
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
  type Stats,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { EVENT_FIELDS, LABEL_FIELDS, OPTIONAL_FIELDS, type NormalizedEvent } from './event.js';
import { defaultKeyStoreRoot, protectionFor } from './key-store.js';
import type { StorageProtection } from './key-store-windows.js';
import { validateEvent } from './validate.js';

export const DEFAULT_MAX_EVENTS = 10_000;
export const MAX_MAX_EVENTS = 1_000_000;
export const MAX_BATCH_SIZE = 1_000;
/** Upper bound for one record file; a valid record is about 330 bytes. */
export const MAX_RECORD_BYTES = 1024;
export const DEFAULT_STALE_TEMPORARY_MS = 60_000;
const RECORD_VERSION = 1;

export type QueueErrorCode =
  | 'unsupported_platform'
  | 'invalid_location'
  | 'invalid_argument'
  | 'insecure_storage'
  | 'verification_failed'
  | 'storage_unavailable'
  | 'invalid_event'
  | 'queue_full'
  | 'write_failed'
  | 'read_failed'
  | 'delete_failed'
  | 'internal_error';

type Failure = { readonly ok: false; readonly error: { readonly code: QueueErrorCode } };

export interface EventQueueOptions {
  /** Application data directory; defaults to `defaultKeyStoreRoot()`. Must be absolute. */
  readonly root?: string;
  /** Defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /** Maximum number of stored entries (records, quarantined records and temporary files together). */
  readonly maxEvents?: number;
  /** Temporary files older than this are removed when the queue is opened. */
  readonly staleTemporaryMs?: number;
}

export interface EventQueue {
  /** Stores a validated event. A record with the same event_id already queued makes this a no-op. */
  enqueue(event: unknown): { readonly ok: true; readonly duplicate: boolean } | Failure;
  /** Returns up to `limit` queued events, oldest first, without deleting them. */
  readBatch(limit: number):
    | {
        readonly ok: true;
        readonly events: readonly NormalizedEvent[];
        /** Records moved to quarantine during this read (corrupt, foreign or duplicate). */
        readonly quarantined: number;
        /** Records that could not be read this time (left in place). */
        readonly unreadable: number;
      }
    | Failure;
  /** Deletes the records of the given event IDs. Unknown IDs are ignored; repeating is harmless. */
  acknowledge(eventIds: readonly string[]): { readonly ok: true; readonly removed: number } | Failure;
  /**
   * Moves the records of the given event IDs, unchanged, to quarantine as `<record name>.<uuid>.rejected`
   * (Stage 2.3: events the server permanently rejected). They are no longer read or delivered, still count
   * towards `maxEvents`, and are never deleted here. Unknown IDs are ignored.
   */
  setAside(eventIds: readonly string[]): { readonly ok: true; readonly moved: number } | Failure;
  status():
    | { readonly ok: true; readonly queued: number; readonly quarantined: number; readonly temporary: number }
    | Failure;
}

export type OpenQueueResult = { readonly ok: true; readonly queue: EventQueue } | Failure;

const UUID_V4 = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const EVENT_ID = new RegExp(`^${UUID_V4}$`);
const RECORD_NAME = new RegExp(`^(\\d{8}T\\d{9}Z)_(${UUID_V4})\\.json$`);
export const QUEUE_DIRECTORY = 'queue';

/** Whether the queue under `root` holds events; true when that cannot be told. Reads names only, changes nothing. */
export function hasQueuedEvents(root: string): boolean {
  try {
    return readdirSync(join(root, QUEUE_DIRECTORY, 'records')).length > 0;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}
const SUBDIRECTORIES = ['records', 'tmp', 'quarantine'] as const;
const STAGING_PREFIX = '.queue.staging-';

/** Opens (creating on first use) the queue and verifies its access protection. Never throws. */
export function openEventQueue(options: EventQueueOptions = {}): OpenQueueResult {
  try {
    const protection = protectionFor(options.platform ?? process.platform);
    if (protection === undefined) {
      return fail('unsupported_platform');
    }
    const root = options.root ?? defaultKeyStoreRoot();
    if (root === undefined || !isAbsolute(root)) {
      return fail('invalid_location');
    }
    const maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
    const staleTemporaryMs = options.staleTemporaryMs ?? DEFAULT_STALE_TEMPORARY_MS;
    if (!isIntegerIn(maxEvents, 1, MAX_MAX_EVENTS) || !isIntegerIn(staleTemporaryMs, 0, 86_400_000)) {
      return fail('invalid_argument');
    }

    const rootStats = lstatOrMissing(root);
    if (rootStats === INACCESSIBLE) {
      return fail('storage_unavailable');
    }
    if (rootStats !== MISSING && !isRealDirectory(rootStats)) {
      return fail('insecure_storage');
    }
    const directory = join(root, QUEUE_DIRECTORY);
    if (lstatOrMissing(directory) === MISSING && !create(root, directory, protection)) {
      return fail('storage_unavailable');
    }

    const paths = {
      records: join(directory, 'records'),
      tmp: join(directory, 'tmp'),
      quarantine: join(directory, 'quarantine'),
    };
    for (const path of [directory, paths.records, paths.tmp, paths.quarantine]) {
      const stats = lstatOrMissing(path);
      if (stats === INACCESSIBLE) {
        return fail('storage_unavailable');
      }
      if (stats === MISSING || !isRealDirectory(stats)) {
        return fail('insecure_storage');
      }
    }
    const access = protection.verifyAll(directory, [paths.records, paths.tmp, paths.quarantine]);
    if (access !== 'ok') {
      return fail(access === 'insecure' ? 'insecure_storage' : 'verification_failed');
    }

    removeStaleTemporaryFiles(paths.tmp, staleTemporaryMs);
    return { ok: true, queue: createQueue(paths, maxEvents) };
  } catch {
    return fail('internal_error');
  }
}

interface QueuePaths {
  readonly records: string;
  readonly tmp: string;
  readonly quarantine: string;
}

function createQueue(paths: QueuePaths, maxEvents: number): EventQueue {
  return {
    enqueue(input) {
      try {
        const validated = validateEvent(input);
        if (!validated.ok) {
          return fail('invalid_event');
        }
        const event = validated.event;
        let names: string[];
        let stored: number;
        try {
          names = readdirSync(paths.records);
          stored = names.length + readdirSync(paths.quarantine).length + readdirSync(paths.tmp).length;
        } catch {
          return fail('write_failed');
        }
        if (names.some((name) => name.endsWith(`_${event.event_id}.json`))) {
          return { ok: true, duplicate: true };
        }
        if (stored >= maxEvents) {
          return fail('queue_full');
        }
        const content = Buffer.from(serializeRecord(event), 'utf8');
        if (content.length > MAX_RECORD_BYTES) {
          return fail('internal_error');
        }
        return publish(paths, recordName(event), content);
      } catch {
        return fail('internal_error');
      }
    },

    readBatch(limit) {
      try {
        if (!isIntegerIn(limit, 1, MAX_BATCH_SIZE)) {
          return fail('invalid_argument');
        }
        let names: string[];
        try {
          names = readdirSync(paths.records).sort();
        } catch {
          return fail('read_failed');
        }
        const events: NormalizedEvent[] = [];
        const seen = new Set<string>();
        let quarantined = 0;
        let unreadable = 0;
        for (const name of names) {
          if (events.length >= limit) {
            break;
          }
          const outcome = readRecord(join(paths.records, name), name);
          if (outcome === GONE) {
            continue; // acknowledged or quarantined concurrently
          }
          if (outcome === UNREADABLE) {
            unreadable += 1;
            continue;
          }
          if (outcome === BAD || seen.has(outcome.event_id)) {
            if (quarantine(paths, name)) {
              quarantined += 1;
            } else {
              unreadable += 1;
            }
            continue;
          }
          seen.add(outcome.event_id);
          events.push(outcome);
        }
        return { ok: true, events, quarantined, unreadable };
      } catch {
        return fail('internal_error');
      }
    },

    acknowledge(eventIds) {
      try {
        if (
          !Array.isArray(eventIds) ||
          eventIds.length > MAX_BATCH_SIZE ||
          !eventIds.every((id) => typeof id === 'string' && EVENT_ID.test(id))
        ) {
          return fail('invalid_argument');
        }
        const wanted = new Set(eventIds);
        let names: string[];
        try {
          names = readdirSync(paths.records);
        } catch {
          return fail('delete_failed');
        }
        let removed = 0;
        let failed = 0;
        for (const name of names) {
          const id = RECORD_NAME.exec(name)?.[2];
          if (id === undefined || !wanted.has(id)) {
            continue;
          }
          try {
            unlinkSync(join(paths.records, name));
            removed += 1;
          } catch (error) {
            if (codeOfError(error) !== 'ENOENT') {
              failed += 1;
            }
          }
        }
        return failed > 0 ? fail('delete_failed') : { ok: true, removed };
      } catch {
        return fail('internal_error');
      }
    },

    setAside(eventIds) {
      try {
        if (
          !Array.isArray(eventIds) ||
          eventIds.length > MAX_BATCH_SIZE ||
          !eventIds.every((id) => typeof id === 'string' && EVENT_ID.test(id))
        ) {
          return fail('invalid_argument');
        }
        const wanted = new Set(eventIds);
        let names: string[];
        try {
          names = readdirSync(paths.records);
        } catch {
          return fail('write_failed');
        }
        let moved = 0;
        let failed = 0;
        for (const name of names) {
          const id = RECORD_NAME.exec(name)?.[2];
          if (id === undefined || !wanted.has(id)) {
            continue;
          }
          try {
            renameSync(join(paths.records, name), join(paths.quarantine, `${name}.${randomUUID()}.rejected`));
            moved += 1;
          } catch (error) {
            if (codeOfError(error) !== 'ENOENT') {
              failed += 1;
            }
          }
        }
        return failed > 0 ? fail('write_failed') : { ok: true, moved };
      } catch {
        return fail('internal_error');
      }
    },

    status() {
      try {
        return {
          ok: true,
          queued: readdirSync(paths.records).length,
          quarantined: readdirSync(paths.quarantine).length,
          temporary: readdirSync(paths.tmp).length,
        };
      } catch {
        return fail('read_failed');
      }
    },
  };
}

/** Writes `content` to a temporary file and publishes it under `name` with a hard link. */
function publish(
  paths: QueuePaths,
  name: string,
  content: Buffer,
): { readonly ok: true; readonly duplicate: boolean } | Failure {
  const temporary = join(paths.tmp, `${randomUUID()}.tmp`);
  try {
    const fd = openSync(temporary, 'wx');
    try {
      let written = 0;
      while (written < content.length) {
        written += writeSync(fd, content, written, content.length - written);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temporary, join(paths.records, name));
    } catch (error) {
      return codeOfError(error) === 'EEXIST' ? { ok: true, duplicate: true } : fail('write_failed');
    }
    return { ok: true, duplicate: false };
  } catch {
    return fail('write_failed');
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      // Removed on a later open once stale.
    }
  }
}

const GONE: unique symbol = Symbol('gone');
const UNREADABLE: unique symbol = Symbol('unreadable');
const BAD: unique symbol = Symbol('bad');

/** Reads and fully checks one record. */
function readRecord(path: string, name: string): NormalizedEvent | typeof GONE | typeof UNREADABLE | typeof BAD {
  const match = RECORD_NAME.exec(name);
  if (match === null) {
    return lstatOrMissing(path) === MISSING ? GONE : BAD;
  }
  const stats = lstatOrMissing(path);
  if (stats === MISSING) {
    return GONE;
  }
  if (stats === INACCESSIBLE) {
    return UNREADABLE;
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    return BAD;
  }
  const buffer = Buffer.alloc(MAX_RECORD_BYTES + 1);
  let length: number;
  try {
    const fd = openSync(path, 'r');
    try {
      if (!fstatSync(fd).isFile()) {
        return BAD;
      }
      length = readSync(fd, buffer, 0, buffer.length, 0);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return codeOfError(error) === 'ENOENT' ? GONE : UNREADABLE;
  }
  if (length > MAX_RECORD_BYTES) {
    return BAD;
  }
  const event = parseRecord(buffer.subarray(0, length));
  if (event === undefined || recordName(event) !== name) {
    return BAD;
  }
  return event;
}

/** Serialized record: the event's fields in schema order and a SHA-256 checksum of that serialization. */
export function serializeRecord(event: NormalizedEvent): string {
  const canonical = canonicalEvent(event);
  return `${JSON.stringify({ record_version: RECORD_VERSION, event: JSON.parse(canonical) as unknown, checksum: digest(canonical) })}\n`;
}

/** Parses and fully validates a record; `undefined` if it is malformed in any way. */
export function parseRecord(content: Buffer): NormalizedEvent | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content));
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const keys = Object.keys(parsed);
  if (keys.length !== 3 || !['record_version', 'event', 'checksum'].every((key) => keys.includes(key))) {
    return undefined;
  }
  const record = parsed as { record_version: unknown; event: unknown; checksum: unknown };
  if (record.record_version !== RECORD_VERSION || typeof record.checksum !== 'string') {
    return undefined;
  }
  const validated = validateEvent(record.event);
  if (!validated.ok || digest(canonicalEvent(validated.event)) !== record.checksum) {
    return undefined;
  }
  return validated.event;
}

function canonicalEvent(event: NormalizedEvent): string {
  return JSON.stringify(Object.fromEntries([...EVENT_FIELDS, ...[...LABEL_FIELDS, ...OPTIONAL_FIELDS].filter((field) => event[field] !== undefined)].map((field) => [field, event[field]])));
}

function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** `<observed_at without separators>_<event_id>.json`; sorts by observation time, then event_id. */
export function recordName(event: NormalizedEvent): string {
  return `${event.observed_at.replace(/[-:.]/g, '')}_${event.event_id}.json`;
}

function quarantine(paths: QueuePaths, name: string): boolean {
  try {
    renameSync(join(paths.records, name), join(paths.quarantine, `${randomUUID()}.bad`));
    return true;
  } catch {
    return false;
  }
}

/** Creates the queue directory atomically: restricted staging directory, then rename into place. */
function create(root: string, directory: string, protection: StorageProtection): boolean {
  try {
    mkdirSync(root, { recursive: true });
  } catch {
    return false;
  }
  const staging = join(root, `${STAGING_PREFIX}${randomUUID()}`);
  try {
    mkdirSync(staging);
  } catch {
    return false;
  }
  try {
    if (!protection.restrictDirectory(staging)) {
      return false;
    }
    for (const name of SUBDIRECTORIES) {
      mkdirSync(join(staging, name));
    }
    try {
      renameSync(staging, directory);
    } catch {
      // Another process created the queue first (Windows reports EPERM); use theirs.
      return lstatOrMissing(directory) !== MISSING;
    }
    return true;
  } catch {
    return false;
  } finally {
    try {
      rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // A leftover staging directory is never used.
    }
  }
}

function removeStaleTemporaryFiles(directory: string, staleMs: number): void {
  const cutoff = Date.now() - staleMs;
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      const path = join(directory, name);
      const stats = lstatSync(path);
      if (stats.isFile() && stats.mtimeMs <= cutoff) {
        unlinkSync(path);
      }
    } catch {
      // Best effort.
    }
  }
}

const MISSING: unique symbol = Symbol('missing');
const INACCESSIBLE: unique symbol = Symbol('inaccessible');

function lstatOrMissing(path: string): Stats | typeof MISSING | typeof INACCESSIBLE {
  try {
    return lstatSync(path);
  } catch (error) {
    return codeOfError(error) === 'ENOENT' ? MISSING : INACCESSIBLE;
  }
}

function isRealDirectory(stats: Stats): boolean {
  return stats.isDirectory() && !stats.isSymbolicLink();
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function codeOfError(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
}

function fail(code: QueueErrorCode): Failure {
  return { ok: false, error: { code } };
}
