// Repeats short Claude Code runs through the installed A2A and checks, by count only, that each request was stored.
//   node repeat-claude.mjs <scratch folder> <sessions at once> <turns per session>
import { spawn } from 'node:child_process'; import { DatabaseSync } from 'node:sqlite'; import { homedir } from 'node:os'; import { join } from 'node:path';
import { deriveSessionRef } from '../../../reporter/dist/src/session-ref.js'; import { loadOrCreateSessionKey } from '../../../reporter/dist/src/key-store.js';
const [out, sessions, turns] = process.argv.slice(2); const root = join(homedir(), '.a2a'); const { key } = loadOrCreateSessionKey({ root });
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|OTEL|MCP_)/i.test(k)));
const run = (args) => new Promise((ok) => { let t = ''; const c = spawn('claude', ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', ...args, '--', 'Reply with only the word: ok'], { cwd: join(out, 'work'), env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); c.stdout.on('data', (d) => (t += d)); c.on('close', () => { try { ok(JSON.parse(t)); } catch { ok({}); } }); });
const db = new DatabaseSync(join(root, 'personal/history.db'), { readOnly: true });
const results = await Promise.all(Array.from({ length: Number(sessions) }, async () => {
  let last = {}, failed = 0; const times = [];
  for (let i = 0; i < Number(turns); i++) { const t = Date.now(); last = await run([...(last.session_id ? ['--resume', last.session_id] : []), '--model', i % 2 ? 'claude-sonnet-5-6' : 'haiku']); times.push(Date.now() - t); if (last.is_error !== false) failed += 1; }
  return { last, times, failed };
}));
await new Promise((r) => setTimeout(r, 3000));
const sum = (f) => (l) => l.reduce((a, x) => a + f(x), 0);
for (const { last, times, failed } of results) {
  const ref = deriveSessionRef(key, 'claude-code', last.session_id ?? '').sessionRef;
  const rows = ref ? db.prepare('SELECT model, input, cache_read r, cache_write w, output o FROM usage WHERE session_ref = ? ORDER BY at').all(ref) : [];
  const printed = sum((u) => u.inputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens + u.outputTokens)(Object.values(last.modelUsage ?? {})); const stored = sum((x) => x.input + x.r + x.w + x.o)(rows);
  console.log(`${rows.length} of ${turns} requests stored, ${failed} runs failed; tokens printed ${printed}, stored ${stored} ${printed === stored ? 'EQUAL' : 'DIFFERENT'}; run times ${times.join(' ')} ms; stored models ${rows.map((x) => x.model.split('-')[1]).join(' ')}`);
}
