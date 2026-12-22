/** Activity categories (D-045): the mapping, and the category surviving the queue and the wire (EXP-4.31 regression). */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { NormalizedEvent } from '../src/event.js';
import { parseRecord, serializeRecord } from '../src/event-queue.js';
import { activityOf } from '../src/providers/activity.js';
import { wireEvent } from '../src/sender.js';

const EVENT: NormalizedEvent = Object.freeze({
  schema_version: 1,
  event_id: '3f1c2a4e-9b7d-4c1e-8a2b-6d5e4f3a2b1c',
  provider: 'claude-code',
  session_ref: 'ce136df0d4a1b2c3e4f5061728394a5b6c7d8e9f00112233445566778899aabb',
  event_type: 'tool_use_start',
  observed_at: '2026-12-18T13:50:13.413Z',
  activity: 'edit',
});

describe('activity categories', () => {
  it('maps known tools, sends unknown ones as other, and nothing for no name', () => {
    assert.equal(activityOf('Read'), 'read');
    assert.equal(activityOf('Grep'), 'search');
    assert.equal(activityOf('Edit'), 'edit');
    assert.equal(activityOf('Write'), 'create');
    assert.equal(activityOf('Bash'), 'command');
    assert.equal(activityOf('WebFetch'), 'web');
    assert.equal(activityOf('Task'), 'delegate');
    assert.equal(activityOf('mcp__private__thing'), 'other');
    assert.equal(activityOf('toString'), 'other');
    assert.equal(activityOf(''), undefined);
    assert.equal(activityOf(42), undefined);
  });

  it('survive a queue record unchanged (regression: the record dropped them)', () => {
    assert.deepEqual(parseRecord(Buffer.from(serializeRecord(EVENT))), EVENT);
    const { activity: _none, ...plain } = EVENT;
    assert.deepEqual(parseRecord(Buffer.from(serializeRecord(plain as NormalizedEvent))), plain);
  });

  it('are sent to the server (regression: the payload dropped them), and nothing else is added', () => {
    assert.deepEqual(wireEvent(EVENT), { ...EVENT });
    const { activity: _none, ...plain } = EVENT;
    assert.deepEqual(Object.keys(wireEvent(plain as NormalizedEvent)), Object.keys(plain));
  });
});
