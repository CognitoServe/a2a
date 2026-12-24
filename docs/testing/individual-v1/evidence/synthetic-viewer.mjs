// Isolated personal viewer filled with SYNTHETIC conversations, for acceptance screenshots (never the real history).
// Usage: node synthetic-viewer.mjs [port]   — prints the viewer link; Ctrl+C to stop; the temp store is removed on exit.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dist = new URL('../../../../reporter/dist/src/', import.meta.url);
const { openPersonalStore } = await import(new URL('personal-store.js', dist));
const { startViewer } = await import(new URL('personal-viewer.js', dist));
const { createNotifier, parseNotifySettings, DEFAULT_SETTINGS } = await import(new URL('notify.js', dist));
const port = Number(process.argv[2] ?? 8896);
const dir = mkdtempSync(join(tmpdir(), 'a2a-synthetic-'));
const st = await openPersonalStore(join(dir, 'h.db'), randomBytes(32), { retentionDays: 30, maxBytes: 200 * 1024 * 1024 });
const ref = (name) => createHash('sha256').update(name).digest('hex');
const H = 3600_000, now = Date.now();
const at = (ms) => new Date(now - ms).toISOString();
let req = 0;
function convo(name, provider, project, startMs, turns, opts = {}) {
  const r = ref(name);
  let t = startMs;
  st.addEvent({ provider, sessionRef: r, at: at(t), type: 'session_start', project });
  for (const turn of turns) {
    t -= 20_000;
    st.addEvent({ provider, sessionRef: r, at: at(t), type: 'prompt_submit', project });
    st.addPrompt({ provider, sessionRef: r, at: at(t), text: turn.prompt, truncated: false });
    for (const [kind, ok] of turn.tools ?? []) {
      t -= 15_000;
      st.addEvent({ provider, sessionRef: r, at: at(t), type: 'tool_use_start', activity: kind });
      t -= 10_000;
      st.addEvent({ provider, sessionRef: r, at: at(t), type: ok ? 'tool_use_end' : 'tool_use_failure', activity: kind });
    }
    if (turn.approval) { t -= 5000; st.addEvent({ provider, sessionRef: r, at: at(t), type: 'permission_request', activity: 'command' }); t -= 30_000; }
    t -= 20_000;
    st.addUsage({ provider, sessionRef: r, at: at(t), requestKey: `syn:${req++}`, model: provider === 'codex' ? 'gpt-synthetic' : 'claude-synthetic', promptId: null, input: 1200 + req * 37, inputCalculated: provider === 'codex', cacheRead: 9000, cacheWrite: 400, output: 300 + req * 11, reasoning: provider === 'codex' ? 40 : null, costUsd: provider === 'codex' ? null : 0.012 * (req % 5 + 1) });
    if (turn.fail) st.addEvent({ provider, sessionRef: r, at: at(t), type: 'agent_turn_failure' });
    else if (turn.response !== undefined) {
      st.addResponse({ provider, sessionRef: r, at: at(t), text: turn.response, truncated: false });
      st.addEvent({ provider, sessionRef: r, at: at(t), type: 'agent_stop' });
    }
  }
  if (opts.ended) st.addEvent({ provider, sessionRef: r, at: at(t - 5000), type: 'session_end' });
  if (opts.title) st.rename(r, opts.title);
  if (opts.bookmark) st.setBookmark(r, true);
  return r;
}
const md = `Here is the plan for the **checkout total** bug:

1. Read \`cart.ts\` and find the rounding.
2. Add a failing test.
3. Fix it.

| Step | Status |
|------|--------|
| Read | done |
| Test | done |

\`\`\`ts
export function total(items: Item[]): number {
  return Math.round(items.reduce((a, i) => a + i.price * i.qty, 0) * 100) / 100;
}
\`\`\`

> Note: values are synthetic test data.

<script>alert('xss')</script> [unsafe link](javascript:alert(1)) <img src=x onerror=alert(2)>`;
const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of a long synthetic answer about the lighthouse refactor, kept to check scrolling and wrapping of very long responses without overflow.`).join('\n\n');
const many = Array.from({ length: 70 }, (_, i) => ({ prompt: `Synthetic step ${i + 1}: rename variable v${i} to count${i}`, response: `Renamed v${i} to count${i} in synthetic file ${i % 7}.ts.`, tools: [['edit', true]] }));
const a = convo('alpha', 'claude-code', 'demo-shop', 26 * H, [
  { prompt: 'Fix the checkout total rounding bug in the demo shop', response: md, tools: [['read', true], ['search', true], ['edit', true], ['command', true]] },
  { prompt: 'Now run the tests and tell me the result', response: 'All 42 synthetic tests pass. The rounding fix is in place.', tools: [['command', true]], approval: true },
], { ended: true, bookmark: true });
convo('beta', 'codex', 'docs-site', 50 * H, [
  { prompt: 'Write a lighthouse section for the docs site', response: long, tools: [['read', true], ['edit', true]] },
  { prompt: 'Build the site', fail: true, tools: [['command', false], ['command', false], ['command', false]] },
], { ended: true, title: 'Docs lighthouse section' });
convo('gamma', 'claude-code', 'demo-shop', 2 * H, many, {});
convo('delta', 'claude-code', 'docs-site', 0.3 * H, [{ prompt: 'Check the broken link report for the pelican page', tools: [['search', true], ['read', true]] }], {});
convo('epsilon', 'codex', null, 120 * H, [{ prompt: 'Summarise the synthetic changelog', response: 'The synthetic changelog has three entries: one fix, one feature and one note.' }], { ended: true });
const history = [];
const settingsFile = join(dir, 'notifications.json');
writeFileSync(settingsFile, JSON.stringify({ ...DEFAULT_SETTINGS, enabled: true }));
const notifier = createNotifier({ settings: () => parseNotifySettings(JSON.parse(readFileSync(settingsFile, 'utf8'))) ?? DEFAULT_SETTINGS, show: async () => true, history: { read: () => history, write: (e) => { history.length = 0; history.push(...e); } } });
notifier.event({ provider: 'claude-code', sessionRef: a, type: 'permission_request', project: 'demo-shop' });
notifier.event({ provider: 'claude-code', sessionRef: a, type: 'agent_stop', project: 'demo-shop' });
notifier.event({ provider: 'codex', sessionRef: ref('beta'), type: 'agent_turn_failure', project: 'docs-site' });
await new Promise((ok) => setTimeout(ok, 300));
let paused = false;
const token = randomBytes(32).toString('hex');
const viewer = await startViewer(() => st, token, () => ({ enabled: true, paused, recording: !paused, problem: null, conversations: st.stats().conversations, bytes: st.stats().bytes, retention_days: 30, max_megabytes: 200 }), (p) => { paused = p; return true; }, port, {
  read: () => JSON.parse(readFileSync(settingsFile, 'utf8')),
  save: (v) => { const p = parseNotifySettings(v); if (p === undefined) return false; writeFileSync(settingsFile, JSON.stringify(p)); return true; },
  history: () => notifier.history(),
});
if (viewer === undefined) { console.error('viewer did not start'); process.exit(1); }
writeFileSync(join(tmpdir(), 'a2a-synthetic-link.txt'), viewer.link);
console.log(viewer.link);
const stop = async () => { await viewer.close(); st.close(); rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
