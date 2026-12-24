/**
 * The personal viewer with invented data, for looking at its pages and taking screenshots. Everything lives in a new
 * temporary folder that is removed on exit, or in the folder given third, which is kept and used again (writing the
 * invented history takes half a minute). No reporter runs and nothing of the person's is read.
 * `node dist/test/live/viewer-preview.js [port] [data|empty] [folder]` prints the address.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Provider } from '../../src/event.js';
import { DEFAULT_SETTINGS, parseNotifySettings, type NotifySettings } from '../../src/notify.js';
import { openPersonalStore } from '../../src/personal-store.js';
import { startViewer } from '../../src/personal-viewer.js';

const [port = '8896', mode = 'data', keep] = process.argv.slice(2);
const dir = keep ?? mkdtempSync(join(tmpdir(), 'a2a-viewer-preview-'));
mkdirSync(dir, { recursive: true });
const seeded = existsSync(join(dir, 'history.db'));
// A fixed key is fine here: there is nothing real to protect.
const opened = await openPersonalStore(join(dir, 'history.db'), Buffer.alloc(32, 7), { retentionDays: 90, maxBytes: 200 * 1024 * 1024 });
if (opened === undefined) throw new Error('store');
const store = opened;

/** The same invented history each time. */
let seed = 7;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
const TASKS: [string, string][] = [
  ['Fix the rounding error in the basket total', 'Fixed the rounding in `basket.ts`: totals are now summed in cents.\n\n- 14 tests pass\n- The invoice view uses the same helper'],
  ['Add a filter for archived orders', 'Added the filter and its test. The query uses the existing index.'],
  ['Explain why the nightly export is slow', 'The export reads each order twice. Loading the lines in one query should bring it from minutes to seconds.'],
  ['Write the release notes for 2.4', 'Drafted the release notes. Two entries still need a link to the documentation.'],
  ['Move the settings page to the new form components', 'Moved three of the five forms. The address form is blocked: it needs a decision about optional fields.'],
  ['Review the retry logic of the mail queue', 'The retry has no upper limit. I added a cap of five tries with a growing pause.'],
  ['Upgrade the date library', 'Upgraded and replaced the two removed calls. All tests pass.'],
  ['Plan the search page', 'Planned four steps, starting with the index.'],
];
const PROJECTS: [string, string[]][] = [['Web shop', ['main', 'fix/basket-rounding', 'feature/archive']], ['Mail service', ['main', 'fix/retry-cap']], ['Handbook', ['main']]];
const MODELS: Record<string, string[]> = { 'claude-code': ['claude-opus-5-6', 'claude-sonnet-5-6'], codex: ['gpt-6-codex'], antigravity: ['gemini-4-pro'] };
let n = 0;

function session(provider: Provider, startedMinutesAgo: number, turns: number, end: 'stop' | 'approval' | 'failed' | 'working' | 'quiet') {
  const ref = (n += 1).toString(16).padStart(64, '0');
  const id = `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
  const [project, branches] = pick(PROJECTS);
  const where = random() < 0.12 ? {} : { project, branch: pick(branches) };
  const model = pick(MODELS[provider] as string[]);
  let t = Date.now() - startedMinutesAgo * 60_000;
  const step = (minutes: number) => new Date((t += minutes * 60_000)).toISOString();
  const event = (minutes: number, type: string, activity?: string) => store.addEvent({ provider, sessionRef: ref, at: step(minutes), type, model, ...(activity === undefined ? {} : { activity }), ...where });
  for (let i = 0; i < turns; i += 1) {
    const [ask, said] = pick(TASKS);
    const last = i === turns - 1;
    store.addPrompt({ provider, sessionRef: ref, sessionId: id, at: step(0.2 + random() * 3), text: ask, truncated: false });
    event(0.01, 'prompt_submit');
    const tools = 2 + Math.floor(random() * 7);
    for (let k = 0; k < tools; k += 1) {
      const kind = pick(['read', 'edit', 'command', 'search', 'edit', 'test']);
      event(0.2 + random(), 'tool_use_start', kind);
      event(0.1 + random() * 1.5, random() < 0.09 ? 'tool_use_failure' : 'tool_use_end', kind);
    }
    if (provider !== 'antigravity') {
      const cached = Math.round(20_000 + random() * 90_000);
      for (let k = 0; k < 1 + Math.floor(tools / 2); k += 1) {
        store.addUsage({ provider, sessionRef: ref, at: new Date(t).toISOString(), requestKey: `${n}-${i}-${k}`, model, promptId: null, input: Math.round(900 + random() * 5000), inputCalculated: provider === 'codex', cacheRead: cached, cacheWrite: provider === 'codex' ? 0 : Math.round(random() * 9000), output: Math.round(400 + random() * 3500), reasoning: null, costUsd: provider === 'claude-code' ? 0.03 + random() * 0.12 : null });
      }
    }
    if (last && end === 'approval') return event(0.3, 'permission_request');
    if (last && end === 'failed') return event(0.3, 'agent_turn_failure');
    if (last && (end === 'working' || end === 'quiet')) return event(0.1, 'tool_use_start', 'command');
    event(0.2, 'agent_stop');
    // Antigravity gives no reply text; the ended turn says so.
    if (provider !== 'antigravity') store.addResponse({ provider, sessionRef: ref, at: new Date(t).toISOString(), text: said, truncated: false });
  }
}

if (mode !== 'empty' && !seeded) {
  const agents: Provider[] = ['claude-code', 'codex', 'claude-code', 'antigravity', 'codex'];
  for (let day = 70; day >= 1; day -= 1) {
    const weekday = new Date(Date.now() - day * 86_400_000).getDay();
    const count = weekday === 0 || weekday === 6 ? (random() < 0.25 ? 1 : 0) : Math.floor(random() * 4.4);
    for (let i = 0; i < count; i += 1) session(pick(agents), day * 1440 + Math.floor(random() * 400) - 200, 1 + Math.floor(random() * 5), random() < 0.08 ? 'failed' : 'stop');
  }
  session('claude-code', 95, 3, 'stop');
  session('codex', 80, 2, 'failed');
  session('codex', 55, 2, 'stop');
  session('antigravity', 40, 2, 'stop');
  session('claude-code', 24, 2, 'approval');
  session('claude-code', 9, 1, 'working');
}

const agoIso = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const history = mode === 'empty' ? [] : [
  { at: agoIso(900), kind: 'finished', basis: 'observed', provider: 'codex', session_ref: '1'.padStart(64, '0'), title: 'Codex · Mail service: finished its turn', body: '', outcome: 'quiet_hours' },
  { at: agoIso(62), kind: 'failure', basis: 'observed', provider: 'codex', session_ref: '2'.padStart(64, '0'), title: 'Codex · Web shop: turn failed', body: '', outcome: 'shown' },
  { at: agoIso(30), kind: 'finished', basis: 'observed', provider: 'antigravity', session_ref: '3'.padStart(64, '0'), title: 'Antigravity · Handbook: finished its turn', body: '', outcome: 'shown' },
  { at: agoIso(3), kind: 'approval', basis: 'observed', provider: 'claude-code', session_ref: '4'.padStart(64, '0'), title: 'Claude Code · Web shop: waiting for your approval', body: '', outcome: 'shown' },
];
let settings: NotifySettings = DEFAULT_SETTINGS;
const viewer = await startViewer(
  () => store,
  'ab'.repeat(32),
  () => ({ recording: true, retention_days: 90, max_megabytes: 200, usage_port: 8797, dashboard_url: null, last_event_at: { 'claude-code': agoIso(1), codex: agoIso(20), antigravity: agoIso(30) } }),
  () => true,
  Number(port),
  { read: () => settings, save: (value) => { const next = parseNotifySettings(value); if (next === undefined) return false; settings = next; return true; }, history: () => history },
);
if (viewer === undefined) throw new Error('viewer');
process.stdout.write(`${viewer.link}\n`);
process.on('exit', () => { store.close(); if (keep === undefined) rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0));
process.stdin.on('end', () => process.exit(0)).resume();
