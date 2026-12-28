// Real sessions of the three agents, at the same time, through the hooks and the receiver of the installed A2A.
// Invented prompts in an empty folder. Writes only session IDs (to the scratch folder, for compare.mjs) and what each
// agent itself reported about its tokens; replies are dropped.   node live.mjs <scratch folder>
import { execFileSync, spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs'; import { join } from 'node:path';
const out = process.argv[2], cwd = join(out, 'work');
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|OTEL|MCP_)/i.test(k)));
// The variables `usage enable` set for the Windows user; this process may be older than they are. Never printed.
const user = Object.fromEntries([...execFileSync('reg', ['query', 'HKCU\\Environment'], { encoding: 'utf8' }).matchAll(/^\s+(ANTIGRAVITY_OTEL_\w+)\s+REG_\w+\s+(.*?)\r?$/gm)].map((m) => [m[1], m[2]]));
const run = (cmd, args, env = base) => new Promise((ok) => { let text = ''; const c = spawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); c.stdout.on('data', (d) => (text += d)); const t = setTimeout(() => c.kill(), 240_000); c.on('close', (code) => { clearTimeout(t); ok({ code, text }); }); c.on('error', () => ok({ code: -1, text: '' })); });
const results = []; const add = (r) => { results.push(r); const { session, ...shown } = r; console.log(JSON.stringify(shown)); };
async function claude(label, args, prompt) {
  const { code, text } = await run('claude', ['-p', '--output-format', 'json', ...args, '--', prompt]); let r = {}; try { r = JSON.parse(text); } catch { /* reported as no session */ }
  add({ provider: 'claude-code', label, code, session: r.session_id ?? null, cost: r.total_cost_usd ?? null, models: Object.fromEntries(Object.entries(r.modelUsage ?? {}).map(([m, u]) => [m, { input: u.inputTokens, read: u.cacheReadInputTokens, write: u.cacheCreationInputTokens, output: u.outputTokens, cost: u.costUSD, thinking: u.thinkingTokens }])) }); return r.session_id;
}
async function codex(label, args, prompt) {
  const { code, text } = await run('codex', ['exec', ...args, prompt]); const events = text.split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const session = events.find((e) => e.type === 'thread.started')?.thread_id ?? null; const usage = events.filter((e) => e.type === 'turn.completed').at(-1)?.usage ?? null; add({ provider: 'codex', label, code, session, usage }); return session;
}
async function agy(label, args, prompt) {
  const { code, text } = await run('agy', ['--output-format', 'json', ...args, '--print', prompt], { ...base, ...user }); let r = {}; try { r = JSON.parse(text); } catch { /* reported as no session */ }
  add({ provider: 'antigravity', label, code, status: r.status ?? null, session: r.conversation_id ?? null, usage: r.usage ?? null }); return r.conversation_id;
}
const started = new Date().toISOString();
await Promise.all([
  (async () => {
    const s = await claude('tool use, Haiku', ['--model', 'haiku', '--allowedTools', 'Read'], 'Read notes.txt and reply with only the second word of its first line.');
    if (s) { await claude('second turn', ['--model', 'haiku', '--resume', s], 'Think it through: what is 17 * 23 + 5? Reply with only the number.'); await claude('third turn, other model', ['--model', 'claude-sonnet-5-6', '--resume', s], 'Reply with only the word: ok'); }
    await claude('with a subagent', ['--model', 'haiku', '--allowedTools', 'Read', 'Task', 'Agent', '--agents', JSON.stringify({ counter: { description: 'Counts the words of a file', prompt: 'Read the named file and answer with its number of words.', tools: ['Read'], model: 'haiku' } })], 'Use the counter agent to count the words in notes.txt, then reply with only the number.');
  })(),
  (async () => {
    const s = await codex('tool use, high effort', ['--json', '--skip-git-repo-check', '-s', 'read-only', '-c', 'model_reasoning_effort="high"'], 'Read notes.txt, then work out how many different letters its first word has. Reply with only the number.');
    if (s) await codex('second turn', ['resume', '--json', '--skip-git-repo-check', s], 'Reply with only the word: ok');
    await codex('other model', ['--json', '--skip-git-repo-check', '-s', 'read-only', '-m', 'gpt-6-luna'], 'Reply with only the word: ok');
  })(),
  (async () => {
    const s = await agy('tool use', [], 'Read notes.txt and reply with only the second word of its first line.');
    if (s) await agy('second turn', ['--conversation', s], 'What is 17 * 23 + 5? Reply with only the number.');
    await agy('high effort', ['--effort', 'high'], 'How many primes are there between 100 and 130? Reply with only the number.');
  })(),
]);
writeFileSync(join(out, 'live.json'), JSON.stringify({ started, results }));
