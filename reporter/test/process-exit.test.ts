/** Agent process exit (D-051): registry reading and the conditions under which an exit is concluded. */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { createExitTracker, openUnreported, readClaudeRegistry } from '../src/process-exit.js';

const dir = mkdtempSync(join(tmpdir(), 'a2a-registry-'));
after(() => rmSync(dir, { recursive: true, force: true }));

describe('Claude Code session registry', () => {
  it('reads only pid, sessionId and startedAt of well-formed files whose name is the pid', () => {
    const a = randomUUID();
    writeFileSync(join(dir, '100.json'), JSON.stringify({ pid: 100, sessionId: a.toUpperCase(), startedAt: 1_700_000_000_000, cwd: 'C:\\private', name: 'secret title' }));
    writeFileSync(join(dir, '101.json'), JSON.stringify({ pid: 999, sessionId: randomUUID() })); // name and pid differ
    writeFileSync(join(dir, '102.json'), JSON.stringify({ pid: 102, sessionId: 'not-a-uuid' }));
    writeFileSync(join(dir, '103.json'), 'not json');
    writeFileSync(join(dir, '104.json'), JSON.stringify({ pid: 104, sessionId: randomUUID(), pad: 'x'.repeat(70_000) })); // too large
    writeFileSync(join(dir, '105.key'), 'ignored');
    mkdirSync(join(dir, '106.json'));
    const entries = readClaudeRegistry(dir);
    assert.deepEqual(entries, [{ pid: 100, sessionId: a, startedAt: 1_700_000_000_000 }]);
    assert.deepEqual(Object.keys(entries[0] ?? {}).sort(), ['pid', 'sessionId', 'startedAt']);
  });

  it('returns nothing for a missing folder', () => {
    assert.deepEqual(readClaudeRegistry(join(dir, 'missing')), []);
  });
});

describe('sessions that were open before A2A could see them (D-087)', () => {
  const now = 1_800_000_000_000;
  const entry = (pid: number, startedAt?: number) => ({ pid, sessionId: randomUUID(), ...(startedAt === undefined ? {} : { startedAt }) });

  it('reports an open one A2A has no event of, with the time it really started', () => {
    const open = entry(1, now - 3_600_000);
    assert.deepEqual(openUnreported([open], new Set([1]), () => false, now), [{ sessionId: open.sessionId, startedAt: open.startedAt }]);
  });

  it('leaves out known ones, ended ones, one without a start time and one that has only just started', () => {
    const known = entry(1, now - 3_600_000);
    const entries = [known, entry(2, now - 3_600_000), entry(3), entry(4, now - 5_000)];
    assert.deepEqual(openUnreported(entries, new Set([1, 3, 4]), (id) => id === known.sessionId, now), []);
  });

  it('concludes nothing without a process list', () => {
    assert.deepEqual(openUnreported([entry(1, now - 3_600_000)], undefined, () => false, now), []);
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
