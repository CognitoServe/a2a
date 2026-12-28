// Test hook for the empty test folder only: writes the event name and keyed tags of the two conversation IDs, nothing else,
// so they can be compared with the telemetry's. Prints nothing, so it decides nothing.
//   node hook-tag.mjs <folder for results>
import { createHmac } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2];
let text = '';
process.stdin.on('data', (d) => (text += d));
process.stdin.on('end', () => {
  try {
    const p = JSON.parse(text);
    const tag = (id) => (id ? createHmac('sha256', readFileSync(join(out, 'tag.key'), 'utf8')).update(String(id).toLowerCase()).digest('hex').slice(0, 12) : null);
    const event = /^[A-Za-z]{1,40}$/.test(p.hookEventName) ? p.hookEventName : null;
    appendFileSync(join(out, 'hooks.jsonl'), JSON.stringify({ kind: 'hook', time: new Date().toISOString(), event, conversation: tag(p.conversationId), root: tag(p.rootConversationId) }) + '\n');
  } catch { /* a test hook must never get in the way */ }
});
