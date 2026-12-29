// The report over many invented events: how long it takes, and the longest time it holds up everything else (hooks wait then).
// node perf.mjs [events] — after `npm run build` in reporter/.
import { DatabaseSync } from 'node:sqlite'; import { mkdtempSync, rmSync } from 'node:fs'; import { join } from 'node:path'; import { tmpdir } from 'node:os';
import { openPersonalStore } from '../../../reporter/dist/src/personal-store.js';
const total = Number(process.argv[2] ?? 100000); const dir = mkdtempSync(join(tmpdir(), 'a2a-time-perf-')); const file = join(dir, 'h.db'); const key = Buffer.alloc(32, 5); const limits = { retentionDays: 90, maxBytes: 500 * 1024 * 1024 };
const ref = (n) => n.toString(16).padStart(64, '0'); const agents = ['claude-code', 'codex', 'antigravity'];
let s = await openPersonalStore(file, key, limits); const sessions = 400; for (let n = 0; n < sessions; n++) s.addPrompt({ provider: agents[n % 3], sessionRef: ref(n), at: new Date().toISOString(), text: `Session ${n}`, truncated: false }); s.close();
const db = new DatabaseSync(file); db.exec('BEGIN'); const ev = db.prepare('INSERT INTO timeline (session_ref, at, type, activity) VALUES (?, ?, ?, ?)'); const us = db.prepare("INSERT INTO usage (session_ref, provider, at, request_key, model, input, cache_read, cache_write, output) VALUES (?, ?, ?, ?, 'claude-opus-5-6', 10, 10, 10, 10)");
const start = Date.now() - 85 * 86400e3; let made = 0; // One session in ten is very long.
for (let n = 0; made < total; n++) { const x = n % sessions; const at0 = start + (n * 7919 % 1220) * 100 * 60e3; let at = at0; const step = (type, a) => { ev.run(ref(x), new Date((at += 20e3)).toISOString(), type, a ?? null); made++; }; step('prompt_submit'); for (let k = 0; k < (x % 10 ? 8 : 60); k++) { step('tool_use_start', 'command'); if (k % 9 === 0) step('permission_request'); step('tool_use_end', 'command'); } us.run(ref(x), agents[x % 3], new Date(at).toISOString(), `${n}`); step('agent_stop'); }
db.exec('COMMIT'); db.close(); s = await openPersonalStore(file, key, limits);
const gaps = Array.from({ length: 50 }, (_, i) => ({ from: new Date(start + i * 86400e3 * 1.5).toISOString(), to: new Date(start + i * 86400e3 * 1.5 + 8 * 3600e3).toISOString() }));
console.log(made, 'events'); const from = (d) => new Date(Date.now() - d * 86400e3).toISOString();
for (const [name, filter] of [['all time', {}], ['30 days', { from: from(30) }], ['one day', { from: from(1) }], ['codex, all time', { provider: 'codex' }], ['all time again', {}]]) {
  let longest = 0, last = performance.now(); const t = setInterval(() => { const n = performance.now(); longest = Math.max(longest, n - last); last = n; }, 1); const began = performance.now();
  const r = await s.timeReport(filter, gaps); const took = performance.now() - began; await new Promise((ok) => setTimeout(ok, 5)); clearInterval(t); console.log(`${name}: ${Math.round(took)} ms, longest pause ${Math.round(longest)} ms, ${r.session_count} sessions, ${r.counts.turns} turns`);
}
console.log('memory:', Math.round(process.memoryUsage().rss / 1048576), 'MB'); s.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
