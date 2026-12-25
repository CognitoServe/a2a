// How long the viewer's pages take with a large invented history: 200 conversations, 2,000 turns, 12,000 events in 90 days.
//   node performance.mjs
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dist = new URL('../../../../reporter/dist/src/', import.meta.url);
const { openPersonalStore } = await import(new URL('personal-store.js', dist));
const { startViewer } = await import(new URL('personal-viewer.js', dist));
const dir = mkdtempSync(join(tmpdir(), 'a2a-perf-'));
const file = join(dir, 'history.db');
const store = await openPersonalStore(file, randomBytes(32), { retentionDays: 90, maxBytes: 200 * 1024 * 1024 });
const DAY = 86_400_000;
const now = Date.now();
const words = 'basket total rounding mail queue retry export index filter archive settings form release notes library date'.split(' ');
const text = (n) => Array.from({ length: n }, () => words[Math.floor(Math.random() * words.length)]).join(' ');
let begun = performance.now();
const writes = [];
for (let c = 0; c < 200; c += 1) {
  const sessionRef = randomBytes(32).toString('hex');
  const provider = ['claude-code', 'codex', 'antigravity'][c % 3];
  let t = now - 60_000 - ((200 - c) / 200) * 89 * DAY;
  const next = () => new Date((t += 4_000)).toISOString();
  const project = ['Shop', 'Mail', 'Handbook', undefined][c % 4];
  const event = (type, activity) => store.addEvent({ provider, sessionRef, at: next(), type, ...(activity ? { activity } : {}), ...(project ? { project } : {}) });
  for (let turn = 0; turn < 10; turn += 1) {
    const one = performance.now();
    store.addPrompt({ provider, sessionRef, at: next(), text: text(60), truncated: false });
    writes.push(performance.now() - one);
    event('prompt_submit');
    for (let i = 0; i < 2; i += 1) { event('tool_use_start', 'edit'); event(i === 1 && turn % 3 === 0 ? 'tool_use_failure' : 'tool_use_end', 'edit'); }
    if (provider !== 'antigravity') store.addResponse({ provider, sessionRef, at: next(), text: text(120), truncated: false });
    event('agent_stop');
  }
}
const sorted = [...writes].sort((a, b) => a - b);
const mean = (list) => (list.reduce((a, b) => a + b, 0) / list.length).toFixed(1);
console.log(`one prompt, mean: first quarter ${mean(writes.slice(0, 500))} ms, last quarter ${mean(writes.slice(-500))} ms`);
console.log(`written in ${((performance.now() - begun) / 1000).toFixed(0)} s; one prompt: median ${sorted[1000].toFixed(1)} ms, 99% ${sorted[1980].toFixed(1)} ms; file ${(statSync(file).size / 1048576).toFixed(0)} MB`);
const token = 'a'.repeat(64);
const viewer = await startViewer(() => store, token, () => ({}), () => false, 0);
const origin = new URL(viewer.link).origin;
for (const path of ['/api/today', '/api/conversations', '/api/projects?days=30', '/api/project?name=Shop&days=30', '/api/activity?days=30', '/api/compare?days=30', '/api/patterns?days=30', '/api/everything?q=basket', '/api/report?period=week&date=' + new Date(now).toISOString().slice(0, 10)]) {
  const ms = [];
  let status = 0;
  for (let i = 0; i < 5; i += 1) { begun = performance.now(); const r = await fetch(origin + path, { headers: { Authorization: `Bearer ${token}` } }); await r.text(); status = r.status; ms.push(performance.now() - begun); }
  console.log(`${status} ${path.padEnd(48)} first ${ms[0].toFixed(0)} ms, then ${Math.max(...ms.slice(1)).toFixed(0)} ms at most`);
}
await viewer.close();
store.close();
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
