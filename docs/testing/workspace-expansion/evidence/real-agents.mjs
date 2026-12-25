// Real Claude Code and Codex sessions at the same time, with an Antigravity conversation made of documented payloads
// (a real one needs the owner's consent). Uses the signed-in accounts: one short turn each. Everything A2A writes is in a
// temporary folder; the agents' own settings are only compared (hash). Codex gets trust for this one run only.
//   node real-agents.mjs <claude.exe> <codex.exe>
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const [claude, codex] = process.argv.slice(2);
const dist = new URL('../../../../reporter/dist/src/', import.meta.url);
const { startReporter } = await import(new URL('reporter.js', dist));
const { requestPersonal } = await import(new URL('reporter-client.js', dist));
const { hookSet, addHooks } = await import(new URL('hook-install.js', dist));
const { run } = await import(new URL('a2a.js', dist));
const hookFile = decodeURIComponent(new URL('hook.js', dist).pathname.slice(1));
const protector = { protect: async (raw) => Buffer.from(raw).reverse().toString('base64'), unprotect: async (text) => Buffer.from(text, 'base64').reverse() };

const base = mkdtempSync(join(tmpdir(), 'a2a-real-'));
const root = join(base, 'data');
const project = join(base, 'project');
for (const d of [root, join(project, '.claude'), join(project, '.codex')]) mkdirSync(d, { recursive: true });
const secret = `SECRET-${randomUUID()}`;
writeFileSync(join(project, 'notes.txt'), `AURORA BOREALIS\nnote=${secret}\n`);
writeFileSync(join(project, '.claude', 'settings.json'), JSON.stringify(addHooks({}, hookSet('claude-code', root, hookFile))));
writeFileSync(join(project, '.codex', 'hooks.json'), JSON.stringify(addHooks({}, hookSet('codex', root, hookFile))));
const own = ['.claude/settings.json', '.codex/hooks.json', '.codex/config.toml', '.gemini/config/hooks.json'].map((f) => join(homedir(), f));
const hashes = () => own.map((f) => (existsSync(f) ? createHash('sha256').update(readFileSync(f)).digest('hex') : 'absent')).join();
const before = hashes();

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed += 1; console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail === '' ? '' : ` (${detail})`}`); };
const env = Object.fromEntries(Object.entries(process.env).filter(([n]) => !/^(CLAUDE|ANTHROPIC|A2A_)/i.test(n)));
const agent = (file, args) => new Promise((done) => {
  const child = spawn(file, args, { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (out += c));
  const timer = setTimeout(() => child.kill(), 120_000);
  child.on('close', (code) => { clearTimeout(timer); done({ code, out }); });
});
const antigravity = async (id) => {
  for (const p of [{ hookEventName: 'SessionStart' }, { hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 1, lastUserInput: 'Invented question' }, { hookEventName: 'Stop', executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true }]) {
    await new Promise((done) => {
      const child = spawn(process.execPath, [hookFile, '--root', root, '--provider', 'antigravity'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
      child.stdin.end(JSON.stringify({ conversationId: id, rootConversationId: id, workspacePaths: [project], cwd: project, modelName: 'Gemini 3.5 Pro (High)', ...p }));
      child.on('close', done);
    });
  }
};

let reporter;
try {
  await run(['personal', 'on', '--yes', '--root', root], { env: process.env, say: () => undefined, version: () => undefined, ask: async () => false });
  const started = await startReporter({ root, personalKeyProtector: protector, personalViewerPort: 0, personalUsagePort: 0 });
  if (!started.ok) throw new Error('the reporter did not start');
  reporter = started.reporter;
  for (let i = 0; i < 100; i += 1) { const s = await requestPersonal('status', { root }); if (s.ok && s.status.open === true) break; await new Promise((r) => setTimeout(r, 100)); }

  const prompt = 'Read the file notes.txt in the current folder and reply with only its first word.';
  // `codex exec` refuses tools that need an approval, so its question needs none.
  const [c, x] = await Promise.all([
    agent(claude, ['-p', prompt, '--model', 'haiku', '--max-turns', '4', '--allowedTools', 'Read', '--setting-sources', 'project', '--no-session-persistence']),
    agent(codex, ['exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--sandbox', 'read-only', '--dangerously-bypass-hook-trust', '-c', `projects={'${project}'={trust_level="trusted"}}`, 'Reply with only the word AURORA.']),
    antigravity(randomUUID()),
  ]);
  check('Claude Code answered as usual', c.code === 0 && /AURORA/.test(c.out), `exit ${c.code}`);
  check('Codex answered as usual', x.code === 0 && /AURORA/.test(x.out), `exit ${x.code}${/usage limit/i.test(x.out) ? ', usage limit reached' : ''}`);
  if (process.env.SHOW !== undefined) console.log(x.out);
  await new Promise((r) => setTimeout(r, 2_000));

  const { link } = JSON.parse(readFileSync(join(root, 'personal', 'viewer.json'), 'utf8'));
  const { origin } = new URL(link);
  const viewer = async (path) => (await fetch(origin + path, { headers: { Authorization: `Bearer ${/[0-9a-f]{64}/.exec(link)[0]}`, Origin: origin } })).json();
  const { conversations } = await viewer('/api/conversations');
  for (const [provider, reply] of [['claude-code', true], ['codex', true], ['antigravity', false]]) {
    const mine = conversations.filter((v) => v.provider === provider);
    const page = mine[0] === undefined ? undefined : await viewer(`/api/conversations/${mine[0].session_ref}`);
    const turn = page?.turns[0];
    check(`${provider}: one conversation with its prompt${reply ? ' and answer' : ', and the answer marked as unavailable'}`, mine.length === 1 && page.turns.length === 1 && turn.prompt !== null && (reply ? /AURORA/.test(turn.response ?? '') : turn.response === null && turn.response_status === 'unavailable'), `${mine.length} conversations`);
    if (page !== undefined) console.log(`      ${page.timeline?.map((e) => e.type + (e.activity ? `:${e.activity}` : '')).join(' ') ?? ''}`);
  }
  check('Nothing refused by the reporter', Object.values(reporter.counters().rejected).every((n) => n === 0));
  await reporter.close();
  reporter = undefined;
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name)));
  check('The file content the agents read, the prompt and the answer are not readable in A2A\'s files', ![secret, 'notes.txt', 'AURORA', 'Invented question'].some((t) => files.some((f) => f.includes(t))), `${files.length} files`);
  check('The agents\' own settings are unchanged', hashes() === before);
} finally {
  await reporter?.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
process.exitCode = failed === 0 ? 0 : 1;
