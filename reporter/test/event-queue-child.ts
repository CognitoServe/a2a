/**
 * Child process for event-queue tests (not a test file itself).
 * Usage (with A2A_QUEUE_CHILD=1): node event-queue-child.js <root> <count|loop> <barrier|-> <sharedEventJson|->
 * [maxEvents]. Enqueues `count` new synthetic events (`loop`: until killed), then the shared event if given, and
 * prints one line per enqueue: `E <event_id> <new|dup|error code>`. Prints nothing sensitive.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';

import { openEventQueue } from '../src/event-queue.js';

export function syntheticEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 1,
    event_id: randomUUID(),
    provider: 'claude-code',
    session_ref: 'ab'.repeat(32),
    event_type: 'tool_use_start',
    observed_at: new Date().toISOString(),
    ...overrides,
  };
}

const [root, countText, barrier, shared, maxText] = process.argv.slice(2);
if (process.env['A2A_QUEUE_CHILD'] === '1' && root !== undefined && countText !== undefined) {
  if (barrier !== undefined && barrier !== '-') {
    const deadline = Date.now() + 20_000;
    while (!existsSync(barrier) && Date.now() < deadline) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  const opened = openEventQueue(maxText === undefined ? { root } : { root, maxEvents: Number(maxText) });
  if (!opened.ok) {
    process.stdout.write(`O ${opened.error.code}\n`);
  } else {
    const loop = countText === 'loop';
    const count = loop ? 0 : Number(countText);
    const report = (event: Record<string, unknown>) => {
      const result = opened.queue.enqueue(event);
      const outcome = result.ok ? (result.duplicate ? 'dup' : 'new') : result.error.code;
      process.stdout.write(`E ${String(event['event_id'])} ${outcome}\n`);
    };
    for (let i = 0; loop || i < count; i += 1) {
      report(syntheticEvent());
    }
    if (shared !== undefined && shared !== '-') {
      report(JSON.parse(shared) as Record<string, unknown>);
    }
  }
}
