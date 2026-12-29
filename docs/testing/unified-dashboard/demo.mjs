// An invented working day in a history of its own, to look at the dashboard without anyone's real data (D-094).
//   node demo.mjs [port]    prints the link; Ctrl+C ends it and removes the history. `seed` also fills the test app's history.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIN = 60_000; const DAY = 1440 * MIN;
const hash = (text) => createHash('sha256').update(text).digest('hex');

export function seed(store, now = Date.now()) {
  let request = 0;
  /** `ago`: minutes before now at which it begins. Turns: [question, answer | 'fail' | 'approval' | undefined (still working), minutes, tool runs]. */
  const session = (name, provider, project, branch, ago, turns, { pause = 4, ended = false } = {}) => {
    const sessionRef = hash(name); let at = now - ago * MIN; const iso = () => new Date(at).toISOString(); const base = { provider, sessionRef };
    store.addEvent({ ...base, at: iso(), type: 'session_start', project, branch });
    for (const [prompt, answer, minutes, tools] of turns) {
      at += 5_000; const turnKey = provider === 'antigravity' ? 'step-' + (1 + turns.findIndex((t) => t[0] === prompt)) : randomUUID(); const step = (minutes * MIN) / (tools + 1); const input = 900 + ((request * 137) % 700);
      store.addEvent({ ...base, at: iso(), type: 'prompt_submit', project, branch }); store.addPrompt({ ...base, at: iso(), text: prompt, truncated: false, turnKey, sessionId: randomUUID() });
      for (let i = 0; i < tools; i++) {
        at += step * 0.4; const activity = ['read', 'search', 'edit', 'command'][(i + tools) % 4]; store.addEvent({ ...base, at: iso(), type: 'tool_use_start', activity });
        at += step * 0.6; store.addEvent({ ...base, at: iso(), type: answer === 'fail' && i > tools - 3 ? 'tool_use_failure' : 'tool_use_end', activity });
        store.addUsage({ ...base, at: iso(), requestKey: `demo:${request++}`, model: { 'claude-code': 'claude-sonnet-demo', codex: 'gpt-demo', antigravity: 'gemini-demo' }[provider], promptId: null, input, inputCalculated: provider === 'codex', cacheRead: 21_000 + i * 900, cacheWrite: provider === 'claude-code' ? 1_100 : null, output: 420 + i * 35, reasoning: null, costUsd: provider === 'claude-code' ? 0.021 + i * 0.001 : null, durationMs: 4_000 });
      }
      at += step * 0.5;
      if (answer === 'approval') store.addEvent({ ...base, at: iso(), type: 'permission_request', activity: 'command' });
      else if (answer === 'fail') { store.addEvent({ ...base, at: iso(), type: 'agent_turn_failure' }); }
      else if (answer !== undefined) { store.addEvent({ ...base, at: iso(), type: 'agent_stop' }); store.addResponse({ ...base, at: iso(), text: provider === 'antigravity' ? null : answer, truncated: false, turnKey }); }
      at += pause * MIN;
    }
    if (ended) store.addEvent({ ...base, at: iso(), type: 'session_end' });
  };
  // Today, within the last hours: some of it at the same time.
  session('invoice', 'claude-code', 'Billing service', 'fix/invoice-dates', 170, [['Invoices of the last day of a month get the wrong period. Find out why and fix it.', 'The period used the server time zone. It now uses the customer’s. Two tests cover the last day of a month.', 18, 9], ['Add the same check to credit notes.', 'Credit notes use the same function now. All 38 tests pass.', 14, 7]], { ended: true });
  session('search', 'codex', 'Web shop', 'feature/search', 160, [['Build the search results page from the design in docs/search.md.', 'The page lists results with filters. Sorting is not done yet.', 32, 14], ['Add sorting by price and by name.', 'Both work, also with the filters. I added a test for each.', 21, 8]]);
  session('photos', 'antigravity', 'Web shop', 'main', 95, [['Compress the product photos and keep their names.', 'done', 16, 6]]);
  session('payments', 'claude-code', 'Billing service', 'feature/retry', 40, [['Retry a failed card payment three times, with a longer wait each time.', 'The retries are in place. The third failure sends a message to the customer.', 12, 6], ['Run the payment tests against the test bank.', 'approval', 3, 2]]);
  session('nightly', 'claude-code', 'Reports', 'main', 52, [['The nightly export takes an hour. Make it faster.', 'fail', 11, 6]]);
  session('catalog', 'claude-code', 'Web shop', 'feature/catalog', 14, [['Move the catalog pages to the new form components.', undefined, 13, 11]], { pause: 0 });
  session('docs', 'codex', 'Handbook', 'main', 9, [['Write the chapter about returns from the notes in returns.md.', undefined, 8, 6]], { pause: 0 });
  // Earlier days.
  for (let d = 1; d <= 24; d++) {
    if (d % 7 === 5 || d % 11 === 0) continue;
    const topics = [['Billing service', 'Tidy up the tax rules'], ['Web shop', 'Fix the mobile menu'], ['Handbook', 'Update the setup guide'], ['Reports', 'Add a chart of weekly orders']];
    for (let i = 0; i <= d % 3; i++) { const [project, topic] = topics[(d + i) % 4]; session(`day ${d} ${i}`, ['claude-code', 'codex', 'antigravity'][(d + i) % 3], project, 'main', (d * DAY) / MIN + i * 25, [[`${topic}, part ${d}.`, 'Done. The tests pass.', 9 + ((d * 5) % 17), 4 + (d % 5)], ['Look for the same problem elsewhere.', 'Two more places had it. Both are changed.', 6 + (d % 9), 3]], { ended: true }); }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = new URL('../../../reporter/dist/src/', import.meta.url);
  const { openPersonalStore } = await import(new URL('personal-store.js', dist)); const { startViewer } = await import(new URL('personal-viewer.js', dist)); const { DEFAULT_SETTINGS } = await import(new URL('notify.js', dist));
  const folder = mkdtempSync(join(tmpdir(), 'a2a-demo-')); const store = await openPersonalStore(join(folder, 'history.db'), randomBytes(32), { retentionDays: 30, maxBytes: 200 * 1024 * 1024 }); seed(store);
  let paused = false; const heard = new Date().toISOString();
  const viewer = await startViewer(() => store, randomBytes(32).toString('hex'), () => ({ enabled: true, paused, recording: !paused, retention_days: 30, max_megabytes: 200, last_event_at: { 'claude-code': heard, codex: heard, antigravity: heard } }), (p) => { paused = p; return true; }, Number(process.argv[2] ?? 8896), { read: () => DEFAULT_SETTINGS, save: () => true, history: () => [] });
  console.log(viewer.link);
  const end = async () => { await viewer.close(); store.close(); rmSync(folder, { recursive: true, force: true }); process.exit(0); }; process.on('SIGINT', end); process.on('SIGTERM', end);
}
