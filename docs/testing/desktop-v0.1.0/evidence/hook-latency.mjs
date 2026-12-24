// Compares the real hook's run time on two Node.js executables, alternating, with no reporter for the data folder.
// Usage: node hook-latency.mjs <node A> <node B> [runs]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const [a, b, runs = '30'] = process.argv.slice(2);
const root = mkdtempSync(join(tmpdir(), 'a2a-latency-'));
const hook = resolve(import.meta.dirname, '../../../../reporter/dist/src/hook.js');
const input = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: '00000000-0000-4000-8000-000000000001', tool_name: 'Read', tool_input: {} });
const times = { [a]: [], [b]: [] };
for (let i = 0; i <= Number(runs); i += 1) for (const node of i % 2 ? [a, b] : [b, a]) {
  const start = performance.now();
  const r = spawnSync(node, [hook, '--root', root], { input });
  if (r.status !== 0) throw new Error(`exit ${r.status}`);
  if (i > 0) times[node].push(performance.now() - start);
}
for (const node of [a, b]) { const t = times[node].sort((x, y) => x - y); console.log(spawnSync(node, ['--version']).stdout.toString().trim(), 'median', Math.round(t[t.length >> 1]), 'ms, p90', Math.round(t[Math.floor(t.length * 0.9)]), 'ms'); }
rmSync(root, { recursive: true, force: true });
