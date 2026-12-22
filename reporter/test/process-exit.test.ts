/** Agent process exit (D-051): registry reading and the conditions under which an exit is concluded. */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { createExitTracker, readClaudeRegistry } from '../src/process-exit.js';

const dir = mkdtempSync(join(tmpdir(), 'a2a-registry-'));
after(() => rmSync(dir, { recursive: true, force: true }));

describe('Claude Code session registry', () => {
  it('reads only pid and sessionId of well-formed files whose name is the pid', () => {
    const a = randomUUID();
    writeFileSync(join(dir, '100.json'), JSON.stringify({ pid: 100, sessionId: a.toUpperCase(), cwd: 'C:\\private', name: 'secret title' }));
    writeFileSync(join(dir, '101.json'), JSON.stringify({ pid: 999, sessionId: randomUUID() })); // name and pid differ
    writeFileSync(join(dir, '102.json'), JSON.stringify({ pid: 102, sessionId: 'not-a-uuid' }));
    writeFileSync(join(dir, '103.json'), 'not json');
    writeFileSync(join(dir, '104.json'), JSON.stringify({ pid: 104, sessionId: randomUUID(), pad: 'x'.repeat(70_000) })); // too large
    writeFileSync(join(dir, '105.key'), 'ignored');
    mkdirSync(join(dir, '106.json'));
    const entries = readClaudeRegistry(dir);
    assert.deepEqual(entries, [{ pid: 100, sessionId: a }]);
    assert.deepEqual(Object.keys(entries[0] ?? {}).sort(), ['pid', 'sessionId']);
  });

  it('returns nothing for a missing folder', () => {
    assert.deepEqual(readClaudeRegistry(join(dir, 'missing')), []);
  });
});

describe('exit tracker', () => {
  const s = randomUUID();

  it('reports a seen session once its live process is gone, once', () => {
    const t = createExitTracker();
    t.saw(s);
    assert.deepEqual(t.scan([{ pid: 7, sessionId: s }], new Set([7])), []);
    // The file stays behind after a kill: still no second report.
    assert.deepEqual(t.scan([{ pid: 7, sessionId: s }], new Set([8])), [s]);
    assert.deepEqual(t.scan([{ pid: 7, sessionId: s }], new Set([8])), []);
  });

  it('never concludes from a file alone, an unseen session, or a failed process scan', () => {
    const t = createExitTracker();
    t.saw(s);
    // Left-over file of a process that was already gone when first seen: never bound, never reported.
    assert.deepEqual(t.scan([{ pid: 7, sessionId: s }], new Set()), []);
    assert.deepEqual(t.scan([{ pid: 7, sessionId: s }], new Set()), []);
    const u = createExitTracker();
    assert.deepEqual(u.scan([{ pid: 9, sessionId: s }], new Set([9])), []);
    assert.deepEqual(u.scan([], new Set()), [], 'a session that never reported through this reporter');
    const v = createExitTracker();
    v.saw(s);
    v.scan([{ pid: 9, sessionId: s }], new Set([9]));
    assert.deepEqual(v.scan([{ pid: 9, sessionId: s }], undefined), [], 'no process list: nothing concluded');
  });

  it('forgets a session that reported its own end, and follows a resumed session to its new process', () => {
    const t = createExitTracker();
    t.saw(s);
    t.scan([{ pid: 7, sessionId: s }], new Set([7]));
    t.ended(s);
    assert.deepEqual(t.scan([], new Set()), []);
    t.saw(s);
    t.scan([{ pid: 7, sessionId: s }], new Set([7]));
    assert.deepEqual(t.scan([{ pid: 7, sessionId: s }], new Set()), [s]);
    // Resumed in a new process: bound again, reported again when that one exits.
    t.scan([{ pid: 7, sessionId: s }, { pid: 12, sessionId: s }], new Set([12]));
    assert.deepEqual(t.scan([{ pid: 12, sessionId: s }], new Set()), [s]);
  });

  it('keeps at most the configured number of sessions', () => {
    const t = createExitTracker(2);
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of ids) t.saw(id);
    t.scan(ids.map((sessionId, i) => ({ pid: i + 1, sessionId })), new Set([1, 2, 3]));
    assert.deepEqual(t.scan([], new Set()).sort(), ids.slice(1).sort());
  });
});
