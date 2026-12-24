// Feeds a synthetic Claude Code conversation to the INSTALLED hook command (as Claude Code would run it), for the
// desktop lifecycle test. Synthetic text only. Usage: node synthetic-session.mjs <install dir> <data root> [label]
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const [installDir, root, label = 'Desktop test'] = process.argv.slice(2);
const node = join(installDir, 'runtime', 'node', 'node.exe');
const hook = join(installDir, 'runtime', 'reporter', 'dist', 'src', 'hook.js');
const session = randomUUID();
const cwd = 'D:\\demo\\billing-service';
const events = [
  { hook_event_name: 'SessionStart', source: 'startup' },
  { hook_event_name: 'UserPromptSubmit', prompt: `${label}: add input validation to the invoice endpoint and write tests.` },
  { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: {} },
  { hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_response: {} },
  { hook_event_name: 'Stop', last_assistant_message: 'Added validation for **amount** and **currency**, with 4 new tests. All tests pass.' },
];
let failures = 0;
for (const e of events) {
  const r = spawnSync(node, [hook, '--root', root], { input: JSON.stringify({ session_id: session, cwd, transcript_path: '', ...e }), encoding: 'utf8', timeout: 15000 });
  if (r.status !== 0 || r.stdout !== '') failures += 1;
}
console.log(JSON.stringify({ session, events: events.length, failures }));
