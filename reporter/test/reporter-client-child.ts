/**
 * Child process for reporter tests (not a test file itself).
 * Usage (with A2A_REPORTER_CHILD=1): node reporter-client-child.js <root> <count|loop> <barrier|->
 * Sends `count` events (`loop`: until killed), one at a time, and prints one line per result:
 * `R new` / `R dup` / `R <error code>`. Prints no session IDs or other input.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';

import { sendEvent } from '../src/reporter-client.js';

const [root, countText, barrier] = process.argv.slice(2);
if (process.env['A2A_REPORTER_CHILD'] === '1' && root !== undefined && countText !== undefined) {
  if (barrier !== undefined && barrier !== '-') {
    const deadline = Date.now() + 20_000;
    while (!existsSync(barrier) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  const loop = countText === 'loop';
  const count = loop ? 0 : Number(countText);
  for (let i = 0; loop || i < count; i += 1) {
    const result = await sendEvent({ hookEventName: 'PreToolUse', sessionId: randomUUID() }, { root, timeoutMs: 5_000 });
    process.stdout.write(`R ${result.ok ? (result.duplicate ? 'dup' : 'new') : result.code}\n`);
  }
}
