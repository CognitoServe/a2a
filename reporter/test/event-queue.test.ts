import assert from 'node:assert/strict';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { createSecretKey, randomUUID } from 'node:crypto';
import fs, {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, mock } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { NormalizedEvent } from '../src/event.js';
import {
  MAX_BATCH_SIZE,
  MAX_RECORD_BYTES,
  openEventQueue,
  parseRecord,
  recordName,
  serializeRecord,
  type EventQueue,
  type EventQueueOptions,
} from '../src/event-queue.js';
import { isOwnerOnlySddl, windowsPowerShellEnv } from '../src/key-store-windows.js';
import { loadOrCreateSessionKey } from '../src/key-store.js';
import { normalizeClaudeCodeHookInput } from '../src/providers/claude-code-hook.js';
import { validateEvent } from '../src/validate.js';
import { syntheticEvent } from './event-queue-child.js';
import { TEST_KEY_MATERIAL, assertExcludes, assertNoOutput } from './helpers.js';

const WINDOWS = process.platform === 'win32';
const CHILD = fileURLToPath(new URL('./event-queue-child.js', import.meta.url));
const SYSTEM_ROOT = process.env['SystemRoot'] ?? 'C:\\Windows';
const POWERSHELL = join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const ICACLS = join(SYSTEM_ROOT, 'System32', 'icacls.exe');

// ---------------------------------------------------------------------------------------------------------
// Infrastructure

const BASE = mkdtempSync(join(tmpdir(), 'a2a-event-queue-test-'));
after(() => {
  if (WINDOWS) {
    spawnSync(ICACLS, [BASE, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  }
  rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let counter = 0;
function freshRoot(): string {
  counter += 1;
  return join(BASE, `case-${counter}`, 'app');
}
const queueDir = (root: string) => join(root, 'queue');
const recordsDir = (root: string) => join(root, 'queue', 'records');
const quarantineDir = (root: string) => join(root, 'queue', 'quarantine');
const tmpDir = (root: string) => join(root, 'queue', 'tmp');

function powershell(script: string, env: Record<string, string> = {}): string {
  const result = spawnSync(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...windowsPowerShellEnv(), ...env },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, 'test PowerShell command failed');
  return result.stdout.trim();
}
const sddlOf = (path: string) => powershell('(Get-Acl -LiteralPath $env:P).Sddl', { P: path });
const USER_SID = WINDOWS ? powershell('[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value') : '';
function icacls(...args: string[]): void {
  assert.equal(spawnSync(ICACLS, args, { windowsHide: true }).status, 0, 'test icacls command failed');
}

function open(root: string, options: Omit<EventQueueOptions, 'root'> = {}): EventQueue {
  const opened = openEventQueue({ root, ...options });
  assert.ok(opened.ok, `open failed: ${opened.ok ? '' : opened.error.code}`);
  return opened.queue;
}

/** A validated event at a given offset (ms) from a fixed instant. */
function eventAt(offsetMs: number, overrides: Record<string, unknown> = {}): NormalizedEvent {
  const validated = validateEvent(
    syntheticEvent({ observed_at: new Date(Date.UTC(2026, 11, 18, 12, 0, 0) + offsetMs).toISOString(), ...overrides }),
  );
  assert.ok(validated.ok);
  return validated.event;
}

function enqueueAll(queue: EventQueue, events: readonly NormalizedEvent[]): void {
  for (const event of events) {
    assert.deepEqual(queue.enqueue(event), { ok: true, duplicate: false });
  }
}

function batch(queue: EventQueue, limit = MAX_BATCH_SIZE) {
  const result = queue.readBatch(limit);
  assert.ok(result.ok);
  return result;
}

function codeOf(result: { ok: boolean; error?: { code: string } }): string | undefined {
  assert.equal(result.ok, false);
  return result.error?.code;
}

/** Every file below `directory`, recursively. */
function allFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

interface ChildLine {
  id: string;
  outcome: string;
}

function runChild(args: string[]): { done: Promise<ChildLine[]>; started: Promise<void>; kill: () => void } {
  const child = spawn(process.execPath, [CHILD, ...args], {
    env: { ...process.env, A2A_QUEUE_CHILD: '1' },
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  let stdout = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
  /** Resolves at the child's first output (its first enqueue result) or when it exits. */
  const started = new Promise<void>((resolve) => {
    child.stdout.once('data', () => resolve());
    child.on('close', () => resolve());
  });
  const done = new Promise<ChildLine[]>((resolve) =>
    child.on('close', () =>
      resolve(
        stdout
          .split('\n')
          .filter((line) => /^E \S+ \S+$/.test(line))
          .map((line) => {
            const [, id = '', outcome = ''] = line.split(' ');
            return { id, outcome };
          }),
      ),
    ),
  );
  return { done, started, kill: () => child.kill() };
}

function withSpawnSync(replacement: unknown, fn: () => void): void {
  const replaced = mock.method(childProcess, 'spawnSync', replacement as typeof spawnSync);
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    replaced.mock.restore();
    syncBuiltinESMExports();
  }
}

// ---------------------------------------------------------------------------------------------------------

describe('record format', () => {
  it('round-trips an event with a checksum and only the six schema fields', () => {
    const event = eventAt(0);
    const text = serializeRecord(event);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    assert.deepEqual(Object.keys(parsed), ['record_version', 'event', 'checksum']);
    assert.deepEqual(Object.keys(parsed['event'] as object), [
      'schema_version',
      'event_id',
      'provider',
      'session_ref',
      'event_type',
      'observed_at',
    ]);
    assert.deepEqual(parseRecord(Buffer.from(text)), event);
    assert.ok(Buffer.byteLength(text) < MAX_RECORD_BYTES / 2);
  });

  it('names records by observation time and event ID', () => {
    const event = eventAt(1234);
    assert.equal(recordName(event), `20261218T120001234Z_${event.event_id}.json`);
  });
});

describe('openEventQueue: arguments and platform', () => {
  it('refuses platforms without implemented protection, creating nothing', () => {
    const root = freshRoot();
    assert.equal(codeOf(openEventQueue({ root, platform: 'linux' })), 'unsupported_platform');
    assert.equal(fs.existsSync(root), false);
  });

  it('refuses a relative root', () => {
    assert.equal(codeOf(openEventQueue({ root: 'relative\\app' })), 'invalid_location');
  });

  for (const maxEvents of [0, -1, 1.5, 2_000_000, Number.NaN, '10']) {
    it(`refuses maxEvents ${String(maxEvents)}`, () => {
      assert.equal(codeOf(openEventQueue({ root: freshRoot(), maxEvents: maxEvents as number })), 'invalid_argument');
    });
  }
});

describe('event queue on Windows', { skip: !WINDOWS }, () => {
  describe('persistence and retrieval', () => {
    it('returns queued events oldest first, without deleting them', () => {
      const root = freshRoot();
      const queue = open(root);
      const events = [eventAt(300), eventAt(100), eventAt(200)];
      enqueueAll(queue, events);
      const expected = [events[1], events[2], events[0]];
      assert.deepEqual(batch(queue).events, expected);
      assert.deepEqual(batch(queue).events, expected, 'reading does not delete');
      assert.deepEqual(batch(queue, 2).events, expected.slice(0, 2));
      assert.deepEqual(queue.status(), { ok: true, queued: 3, quarantined: 0, temporary: 0 });
    });

    it('orders events with the same observation time by event ID', () => {
      const queue = open(freshRoot());
      const events = [eventAt(0), eventAt(0), eventAt(0)];
      enqueueAll(queue, events);
      assert.deepEqual(
        batch(queue).events.map((event) => event.event_id),
        events.map((event) => event.event_id).sort(),
      );
    });

    it('returns frozen copies that validate', () => {
      const queue = open(freshRoot());
      enqueueAll(queue, [eventAt(0)]);
      const [event] = batch(queue).events;
      assert.ok(event !== undefined && Object.isFrozen(event) && validateEvent(event).ok);
    });

    for (const limit of [0, -1, 1.5, MAX_BATCH_SIZE + 1, Number.NaN]) {
      it(`refuses a batch limit of ${limit}`, () => {
        assert.equal(codeOf(open(freshRoot()).readBatch(limit)), 'invalid_argument');
      });
    }
  });

  describe('restart recovery', () => {
    it('keeps events across reopening and across processes', async () => {
      const root = freshRoot();
      const lines = await runChild([root, '20', '-', '-']).done;
      assert.equal(lines.length, 20);
      assert.ok(lines.every((line) => line.outcome === 'new'));
      const reopened = open(root);
      assert.deepEqual(new Set(batch(reopened).events.map((event) => event.event_id)), new Set(lines.map((l) => l.id)));
      assert.equal(batch(open(root)).events.length, 20, 'a second reopen sees the same events');
    });
  });

  describe('acknowledgement and deletion', () => {
    it('deletes only acknowledged events; repeating or unknown IDs are harmless', () => {
      const queue = open(freshRoot());
      const events = [eventAt(1), eventAt(2), eventAt(3), eventAt(4)];
      enqueueAll(queue, events);
      const acknowledged = [events[0]?.event_id ?? '', events[2]?.event_id ?? ''];
      assert.deepEqual(queue.acknowledge(acknowledged), { ok: true, removed: 2 });
      assert.deepEqual(batch(queue).events, [events[1], events[3]]);
      assert.deepEqual(queue.acknowledge(acknowledged), { ok: true, removed: 0 });
      assert.deepEqual(queue.acknowledge([randomUUID()]), { ok: true, removed: 0 });
      assert.deepEqual(queue.acknowledge([]), { ok: true, removed: 0 });
    });

    const invalid: [string, unknown][] = [
      ['an uppercase ID', ['0F8FAD5B-D9CB-469F-A165-70867728950E']],
      ['a non-UUID', ['../../x']],
      ['a wildcard', ['*']],
      ['a number', [1]],
      ['a string instead of an array', 'abc'],
      ['too many IDs', Array.from({ length: MAX_BATCH_SIZE + 1 }, () => randomUUID())],
    ];
    for (const [name, ids] of invalid) {
      it(`refuses ${name} and deletes nothing`, () => {
        const queue = open(freshRoot());
        enqueueAll(queue, [eventAt(0)]);
        assert.equal(codeOf(queue.acknowledge(ids as string[])), 'invalid_argument');
        assert.equal(batch(queue).events.length, 1);
      });
    }

    it('acknowledges events written by other processes', async () => {
      const root = freshRoot();
      const lines = await runChild([root, '5', '-', '-']).done;
      const queue = open(root);
      assert.deepEqual(queue.acknowledge(lines.map((line) => line.id)), { ok: true, removed: 5 });
      assert.equal(batch(queue).events.length, 0);
    });
  });

  describe('setting aside permanently rejected events (Stage 2.3)', () => {
    it('moves only the given records, unchanged, to quarantine; they are no longer read', () => {
      const root = freshRoot();
      const queue = open(root);
      const events = [eventAt(1), eventAt(2), eventAt(3)];
      enqueueAll(queue, events);
      const target = events[1];
      assert.ok(target !== undefined);
      const original = readFileSync(join(recordsDir(root), recordName(target)));
      assert.deepEqual(queue.setAside([target.event_id, randomUUID()]), { ok: true, moved: 1 });
      assert.deepEqual(batch(queue).events, [events[0], events[2]]);
      const aside = readdirSync(quarantineDir(root));
      assert.equal(aside.length, 1);
      assert.match(aside[0] ?? '', new RegExp(`^${recordName(target).replace('.', '\\.')}\\.[0-9a-f-]{36}\\.rejected$`));
      assert.deepEqual(readFileSync(join(quarantineDir(root), aside[0] ?? '')), original, 'content kept for recovery');
      const status = queue.status();
      assert.ok(status.ok);
      assert.deepEqual([status.queued, status.quarantined], [2, 1]);
      assert.deepEqual(queue.setAside([target.event_id]), { ok: true, moved: 0 }, 'repeating is harmless');
    });

    it('refuses invalid IDs and moves nothing', () => {
      const root = freshRoot();
      const queue = open(root);
      enqueueAll(queue, [eventAt(0)]);
      for (const ids of [['../x'], '*', Array.from({ length: MAX_BATCH_SIZE + 1 }, () => randomUUID())]) {
        assert.equal(codeOf(queue.setAside(ids as string[])), 'invalid_argument');
      }
      assert.equal(batch(queue).events.length, 1);
      assert.deepEqual(readdirSync(quarantineDir(root)), []);
    });
  });

  describe('duplicate events', () => {
    it('stores an event only once when it is enqueued twice', () => {
      const root = freshRoot();
      const queue = open(root);
      const event = eventAt(0);
      assert.deepEqual(queue.enqueue(event), { ok: true, duplicate: false });
      assert.deepEqual(queue.enqueue(event), { ok: true, duplicate: true });
      assert.equal(readdirSync(recordsDir(root)).length, 1);
    });

    it('treats a different observation time with the same event ID as a duplicate', () => {
      const root = freshRoot();
      const queue = open(root);
      const event = eventAt(0);
      enqueueAll(queue, [event]);
      assert.deepEqual(queue.enqueue({ ...event, observed_at: eventAt(5000).observed_at }), {
        ok: true,
        duplicate: true,
      });
      assert.deepEqual(batch(queue).events, [event]);
    });

    it('stores one copy when eight processes enqueue the same event at once', async () => {
      const root = freshRoot();
      open(root); // create the queue first so the children race only on the record
      const shared = eventAt(0);
      const barrier = join(BASE, `barrier-${counter++}`);
      const racers = Array.from({ length: 8 }, () => runChild([root, '0', barrier, JSON.stringify(shared)]));
      await new Promise((resolve) => setTimeout(resolve, 300));
      writeFileSync(barrier, 'go');
      const lines = (await Promise.all(racers.map((racer) => racer.done))).flat();
      const sharedLines = lines.filter((line) => line.id === shared.event_id);
      assert.equal(sharedLines.length, 8);
      assert.equal(sharedLines.filter((line) => line.outcome === 'new').length, 1);
      assert.equal(sharedLines.filter((line) => line.outcome === 'dup').length, 7);
      const ids = batch(open(root)).events.map((event) => event.event_id);
      assert.equal(ids.filter((id) => id === shared.event_id).length, 1);
    });

    it('quarantines a duplicate left by a race, delivers the first, and acknowledgement removes all copies', () => {
      const root = freshRoot();
      const queue = open(root);
      const event = eventAt(0);
      enqueueAll(queue, [event]);
      const later = validateEvent({ ...event, observed_at: eventAt(9000).observed_at });
      assert.ok(later.ok);
      writeFileSync(join(recordsDir(root), recordName(later.event)), serializeRecord(later.event));
      const read = batch(queue);
      assert.deepEqual(read.events, [event]);
      assert.equal(read.quarantined, 1);
      assert.equal(readdirSync(quarantineDir(root)).length, 1, 'the duplicate is kept, not deleted');
      assert.deepEqual(queue.acknowledge([event.event_id]), { ok: true, removed: 1 });
    });
  });

  describe('invalid events are rejected and nothing is written', () => {
    const SECRET = ['sk', 'ant', 'api03', 'SYNTHETICx0x0'].join('-');
    const invalid: [string, unknown][] = [
      ['a missing field', (() => { const e: Record<string, unknown> = syntheticEvent(); delete e['session_ref']; return e; })()],
      ['an extra raw-payload field', syntheticEvent({ prompt: `my key is ${SECRET}` })],
      ['a nested raw payload', syntheticEvent({ tool_input: { command: SECRET } })],
      ['a raw session ID as session_ref', syntheticEvent({ session_ref: '0f8fad5b-d9cb-469f-a165-70867728950e' })],
      ['an unsupported event type', syntheticEvent({ event_type: 'Notification' })],
      ['a raw Claude Code hook payload', { session_id: randomUUID(), hook_event_name: 'Stop', prompt: SECRET }],
      ['a key object', createSecretKey(TEST_KEY_MATERIAL)],
      ['key material', TEST_KEY_MATERIAL],
      ['a JSON string', JSON.stringify(syntheticEvent())],
      ['null', null],
    ];
    for (const [name, input] of invalid) {
      it(`rejects ${name}`, () => {
        const root = freshRoot();
        const queue = open(root);
        let result: ReturnType<EventQueue['enqueue']> | undefined;
        assertNoOutput(() => {
          result = queue.enqueue(input);
        });
        assert.deepEqual(result, { ok: false, error: { code: 'invalid_event' } });
        assert.deepEqual(allFiles(queueDir(root)), []);
        assertExcludes(result, [SECRET]);
      });
    }
  });

  describe('corrupted records do not block healthy records', () => {
    it('quarantines every kind of bad record, keeps them, and returns all healthy events', () => {
      const root = freshRoot();
      const queue = open(root);
      const healthy = [eventAt(10), eventAt(30), eventAt(50)];
      enqueueAll(queue, healthy);
      const sample = eventAt(20);
      const good = serializeRecord(sample);
      const flipped = good.replace(sample.session_ref, `c${sample.session_ref.slice(1)}`);
      const other = eventAt(40);
      const bad: [string, string | Buffer][] = [
        [recordName(eventAt(1)), '{not json'],
        [recordName(eventAt(2)), good.slice(0, 40)],
        [recordName(eventAt(3)), ''],
        [recordName(eventAt(4)), Buffer.from([0x7b, 0xff, 0xfe, 0x7d])],
        [recordName(eventAt(5)), JSON.stringify({ record_version: 1, event: JSON.parse(good).event })],
        [recordName(sample), flipped],
        [recordName(eventAt(6)), good.replace('"record_version":1', '"record_version":2')],
        [
          recordName(eventAt(7)),
          JSON.stringify({ ...JSON.parse(good), event: { ...JSON.parse(good).event, prompt: 'raw' } }),
        ],
        [recordName(other), good], // content of another event under this name
        [recordName(eventAt(8)), 'x'.repeat(MAX_RECORD_BYTES + 10)],
        ['desktop.ini', 'foreign file'],
        ['20261218T120000000Z_not-a-uuid.json', good],
      ];
      for (const [name, content] of bad) {
        writeFileSync(join(recordsDir(root), name), content);
      }
      mkdirSync(join(recordsDir(root), recordName(eventAt(9))));

      const read = batch(queue);
      assert.deepEqual(read.events, healthy);
      assert.equal(read.quarantined, bad.length + 1);
      assert.equal(read.unreadable, 0);
      assert.equal(readdirSync(quarantineDir(root)).length, bad.length + 1, 'bad records are moved, not deleted');
      assert.equal(readdirSync(recordsDir(root)).length, healthy.length);
      const again = batch(queue);
      assert.deepEqual([again.events, again.quarantined], [healthy, 0]);
    });

    it('fills a batch with healthy records after skipping bad ones', () => {
      const root = freshRoot();
      const queue = open(root);
      writeFileSync(join(recordsDir(root), recordName(eventAt(0))), 'bad');
      const healthy = [eventAt(1), eventAt(2)];
      enqueueAll(queue, healthy);
      assert.deepEqual(batch(queue, 2).events, healthy);
    });
  });

  describe('storage limits', () => {
    it('rejects events beyond maxEvents without evicting any, and accepts again after acknowledgement', () => {
      const root = freshRoot();
      const queue = open(root, { maxEvents: 5 });
      const events = Array.from({ length: 5 }, (_, i) => eventAt(i));
      enqueueAll(queue, events);
      const overflow = eventAt(99);
      assert.deepEqual(queue.enqueue(overflow), { ok: false, error: { code: 'queue_full' } });
      assert.deepEqual(batch(queue).events, events, 'nothing was evicted');
      assert.deepEqual(queue.enqueue(events[0]), { ok: true, duplicate: true }, 'duplicates are still recognised');
      assert.deepEqual(queue.acknowledge([events[0]?.event_id ?? '']), { ok: true, removed: 1 });
      assert.deepEqual(queue.enqueue(overflow), { ok: true, duplicate: false });
    });

    it('counts quarantined records and temporary files towards the limit', () => {
      const root = freshRoot();
      const queue = open(root, { maxEvents: 3 });
      writeFileSync(join(recordsDir(root), 'foreign.txt'), 'x');
      assert.equal(batch(queue).quarantined, 1);
      writeFileSync(join(tmpDir(root), 'left-over.tmp'), 'x');
      enqueueAll(queue, [eventAt(0)]);
      assert.deepEqual(queue.enqueue(eventAt(1)), { ok: false, error: { code: 'queue_full' } });
    });

    it('under concurrent writers, overshoots by less than the number of writers and loses nothing silently', async () => {
      const root = freshRoot();
      open(root);
      const barrier = join(BASE, `barrier-${counter++}`);
      const writers = Array.from({ length: 4 }, () => runChild([root, '10', barrier, '-', '20']));
      await new Promise((resolve) => setTimeout(resolve, 300));
      writeFileSync(barrier, 'go');
      const lines = (await Promise.all(writers.map((writer) => writer.done))).flat();
      assert.equal(lines.length, 40);
      const accepted = lines.filter((line) => line.outcome === 'new');
      assert.ok(lines.every((line) => line.outcome === 'new' || line.outcome === 'queue_full'));
      const stored = batch(open(root)).events.map((event) => event.event_id);
      assert.deepEqual(new Set(stored), new Set(accepted.map((line) => line.id)), 'every accepted event is stored');
      assert.ok(stored.length >= 20 && stored.length < 20 + 4, `stored ${stored.length}`);
    });
  });

  describe('process interruption during writes', () => {
    it('never leaves a partial or corrupt record when a writer is killed', async () => {
      let reported = 0;
      // Delays count from the writer's first write, so start-up time under load cannot make it a no-op.
      for (const delay of [0, 5, 50, 150, 400]) {
        const root = freshRoot();
        open(root);
        const writer = runChild([root, 'loop', '-', '-']);
        await writer.started;
        await new Promise((resolve) => setTimeout(resolve, delay));
        writer.kill();
        const lines = await writer.done;
        reported += lines.length;
        const queue = open(root, { staleTemporaryMs: 0 });
        const read = batch(queue);
        assert.equal(read.quarantined, 0, 'no corrupt record');
        assert.equal(read.unreadable, 0);
        const stored = new Set(read.events.map((event) => event.event_id));
        for (const line of lines.filter((l) => l.outcome === 'new')) {
          assert.ok(stored.has(line.id), 'an acknowledged write is never lost');
        }
        const status = queue.status();
        assert.ok(status.ok && status.temporary === 0, 'stale temporary files are removed on open');
      }
      assert.ok(reported > 0, 'the writers made progress before being killed');
    });

    it('keeps a fresh temporary file of a live writer, and never reads temporary files', () => {
      const root = freshRoot();
      open(root);
      writeFileSync(join(tmpDir(root), 'in-progress.tmp'), serializeRecord(eventAt(0)));
      const queue = open(root);
      assert.deepEqual(batch(queue).events, []);
      const status = queue.status();
      assert.ok(status.ok && status.temporary === 1);
    });
  });

  describe('access restrictions (independent Get-Acl inspection)', () => {
    it('restricts the queue to the current user and removes inherited access', () => {
      const root = freshRoot();
      const queue = open(root);
      enqueueAll(queue, [eventAt(0)]);
      assert.ok(
        [...sddlOf(root).matchAll(/\(A;[^;]*;[^;]*;[^;]*;[^;]*;([^)]+)\)/g)].some((ace) => ace[1] !== USER_SID),
        'precondition: the parent grants someone other than the user',
      );
      assert.match(sddlOf(queueDir(root)), new RegExp(`^O:${USER_SID}G:[^D]+D:PAI\\(A;OICI;FA;;;${USER_SID}\\)$`));
      const record = join(recordsDir(root), readdirSync(recordsDir(root))[0] ?? '');
      for (const path of [recordsDir(root), tmpDir(root), quarantineDir(root), record]) {
        assert.equal(isOwnerOnlySddl(sddlOf(path), USER_SID, false), true);
      }
    });

    it('shares the application directory with the key store without interference', () => {
      const root = freshRoot();
      assert.ok(loadOrCreateSessionKey({ root }).ok);
      const queue = open(root);
      enqueueAll(queue, [eventAt(0)]);
      assert.ok(loadOrCreateSessionKey({ root }).ok);
      assert.deepEqual(readdirSync(root).sort(), ['queue', 'session-key']);
    });
  });

  describe('storage failures fail closed with sanitized codes', () => {
    const weakened: [string, (root: string) => void][] = [
      ['Everyone granted read on the queue', (root) => icacls(queueDir(root), '/grant', '*S-1-1-0:(OI)(CI)(R)')],
      ['Users granted access to records', (root) => icacls(recordsDir(root), '/grant', '*S-1-5-32-545:(OI)(CI)(F)')],
      ['inheritance re-enabled on the queue', (root) => icacls(queueDir(root), '/inheritance:e')],
      ['a missing subdirectory', (root) => rmSync(tmpDir(root), { recursive: true })],
      ['a subdirectory replaced by a file', (root) => {
        rmSync(quarantineDir(root), { recursive: true });
        writeFileSync(quarantineDir(root), 'x');
      }],
    ];
    for (const [name, weaken] of weakened) {
      it(`refuses to open with ${name}`, () => {
        const root = freshRoot();
        enqueueAll(open(root), [eventAt(0)]);
        weaken(root);
        assert.equal(codeOf(openEventQueue({ root })), 'insecure_storage');
      });
    }

    it('refuses a queue directory or application directory that is a junction', () => {
      const target = freshRoot();
      open(target);
      const a = freshRoot();
      mkdirSync(a, { recursive: true });
      assert.equal(spawnSync('cmd.exe', ['/d', '/c', 'mklink', '/J', queueDir(a), queueDir(target)], { windowsHide: true }).status, 0);
      assert.equal(codeOf(openEventQueue({ root: a })), 'insecure_storage');
      const b = freshRoot();
      mkdirSync(join(b, '..'), { recursive: true });
      assert.equal(spawnSync('cmd.exe', ['/d', '/c', 'mklink', '/J', b, target], { windowsHide: true }).status, 0);
      assert.equal(codeOf(openEventQueue({ root: b })), 'insecure_storage');
    });

    it('reports verification_failed or storage_unavailable when PowerShell fails, creating nothing', () => {
      const failing = () => ({ status: 1, stdout: '', stderr: '' });
      const existing = freshRoot();
      open(existing);
      withSpawnSync(failing, () => assert.equal(codeOf(openEventQueue({ root: existing })), 'verification_failed'));
      const fresh = freshRoot();
      withSpawnSync(failing, () => assert.equal(codeOf(openEventQueue({ root: fresh })), 'storage_unavailable'));
      assert.deepEqual(readdirSync(fresh), [], 'no queue and no staging directory remain');
    });

    it('reports write_failed, stores nothing and leaves no temporary file when writing fails', () => {
      const root = freshRoot();
      const queue = open(root);
      const replaced = mock.method(fs, 'writeSync', () => {
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      });
      syncBuiltinESMExports();
      let result: ReturnType<EventQueue['enqueue']>;
      try {
        result = queue.enqueue(eventAt(0));
      } finally {
        replaced.mock.restore();
        syncBuiltinESMExports();
      }
      assert.deepEqual(result, { ok: false, error: { code: 'write_failed' } });
      assert.deepEqual(allFiles(queueDir(root)), []);
    });

    it('reports write_failed when publishing fails, leaving no temporary file', () => {
      const root = freshRoot();
      const queue = open(root);
      const replaced = mock.method(fs, 'linkSync', () => {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      });
      syncBuiltinESMExports();
      let result: ReturnType<EventQueue['enqueue']>;
      try {
        result = queue.enqueue(eventAt(0));
      } finally {
        replaced.mock.restore();
        syncBuiltinESMExports();
      }
      assert.deepEqual(result, { ok: false, error: { code: 'write_failed' } });
      assert.deepEqual(allFiles(queueDir(root)), []);
    });

    it('skips an unreadable record without quarantining it and still returns healthy records', () => {
      const root = freshRoot();
      const queue = open(root);
      const events = [eventAt(1), eventAt(2), eventAt(3)];
      enqueueAll(queue, events);
      const locked = join(recordsDir(root), recordName(events[1] as NormalizedEvent));
      icacls(locked, '/deny', `*${USER_SID}:(RD)`);
      try {
        const read = batch(queue);
        assert.deepEqual(read.events, [events[0], events[2]]);
        assert.deepEqual([read.unreadable, read.quarantined], [1, 0]);
      } finally {
        icacls(locked, '/remove:d', `*${USER_SID}`);
      }
      assert.deepEqual(batch(queue).events, events, 'the record is delivered once readable again');
    });

    it('reports read_failed, write_failed and delete_failed when the records directory disappears', () => {
      const root = freshRoot();
      const queue = open(root);
      renameSync(recordsDir(root), join(queueDir(root), 'moved-away'));
      assert.equal(codeOf(queue.readBatch(10)), 'read_failed');
      assert.equal(codeOf(queue.enqueue(eventAt(0))), 'write_failed');
      assert.equal(codeOf(queue.acknowledge([randomUUID()])), 'delete_failed');
      assert.equal(codeOf(queue.status()), 'read_failed');
    });
  });

  describe('concurrent writers', () => {
    it('stores every event from eight simultaneous writers exactly once', async () => {
      const root = freshRoot();
      const barrier = join(BASE, `barrier-${counter++}`);
      const writers = Array.from({ length: 8 }, () => runChild([root, '25', barrier, '-']));
      await new Promise((resolve) => setTimeout(resolve, 300));
      writeFileSync(barrier, 'go');
      const lines = (await Promise.all(writers.map((writer) => writer.done))).flat();
      assert.equal(lines.length, 200);
      assert.ok(lines.every((line) => line.outcome === 'new'));
      const read = batch(open(root));
      assert.deepEqual([read.events.length, read.quarantined, read.unreadable], [200, 0, 0]);
      assert.deepEqual(new Set(read.events.map((event) => event.event_id)), new Set(lines.map((line) => line.id)));
    });
  });

  describe('sensitive data leakage', () => {
    it('persists only the six schema fields of events normalized from secret-laden hook payloads', () => {
      const root = freshRoot();
      const keyResult = loadOrCreateSessionKey({ root });
      assert.ok(keyResult.ok);
      const queue = open(root);
      const SECRETS = [
        ['sk', 'ant', 'api03', 'SYNTHETICx0x0'].join('-'),
        `ghp_SYNTHETICx0x0CCCCCCCCCCCCCCCCCCCCCC`,
        'postgres://admin:SYNTHETICpw@db.internal:5432/prod',
        'C:/Users/someone/work/secret-project',
      ];
      const sessionId = randomUUID();
      for (const hookEventName of ['UserPromptSubmit', 'PreToolUse', 'PostToolUseFailure', 'StopFailure']) {
        const payload = {
          session_id: sessionId,
          hook_event_name: hookEventName,
          cwd: SECRETS[3],
          prompt: `use ${SECRETS[0]}`,
          tool_input: { command: `curl -H "Authorization: ${SECRETS[1]}"` },
          error: `failed for ${SECRETS[2]}`,
        };
        const normalized = normalizeClaudeCodeHookInput(JSON.stringify(payload), keyResult.key);
        assert.ok(normalized.ok);
        enqueueAll(queue, [normalized.event]);
      }
      const keyMaterial = readFileSync(join(root, 'session-key', 'key.bin')).subarray(5, 37);
      const contents = allFiles(queueDir(root)).map((file) => readFileSync(file));
      assert.equal(contents.length, 4);
      for (const content of contents) {
        const record = JSON.parse(content.toString('utf8')) as { event: object };
        assert.equal(Object.keys(record.event).length, 6);
      }
      assertExcludes(
        contents.map((content) => content.toString('utf8')),
        [...SECRETS, sessionId, sessionId.replaceAll('-', ''), keyMaterial],
      );
    });

    it('returns only fixed codes, never paths or input, and writes no output', () => {
      const root = freshRoot();
      const results: unknown[] = [];
      assertNoOutput(() => {
        results.push(openEventQueue({ root: 'relative' }));
        results.push(openEventQueue({ root, maxEvents: 0 }));
        const queue = open(root);
        results.push(queue.enqueue({ secret: 'SYNTHETIC-SECRET-91c2' }));
        results.push(queue.readBatch(0));
        results.push(queue.acknowledge(['SYNTHETIC-SECRET-91c2']));
        renameSync(recordsDir(root), join(queueDir(root), 'gone'));
        results.push(queue.readBatch(1));
      });
      for (const result of results) {
        const keys = Object.keys((result as { error?: object }).error ?? {});
        assert.deepEqual(keys, ['code']);
      }
      assertExcludes(results, ['SYNTHETIC-SECRET-91c2', root, process.env['USERNAME'] ?? 'unused-user-marker']);
    });
  });
});

