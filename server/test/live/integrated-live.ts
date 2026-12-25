/**
 * All parts together (workspace expansion, Block 10). Not part of `npm test`; uses no account and no quota:
 *
 *   (cd reporter && npm run build) && (cd server && npm run build)
 *   node server/dist/server/test/live/integrated-live.js
 *
 * Real: the hook processes, the reporter with its personal history and viewer, the server, PostgreSQL. Invented: the
 * payloads, built from each agent's documented fields. Three agents one after the other, then all at once in one
 * project, then with the server gone, then after a restart of the reporter. Everything lives in a temporary folder.
 * Prints results only; exits 1 if a check fails.
 */

import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { run as command } from '../../../reporter/src/a2a.js';
import type { KeyProtector } from '../../../reporter/src/personal-key.js';
import { requestPersonal } from '../../../reporter/src/reporter-client.js';
import { startReporter, type Reporter } from '../../../reporter/src/reporter.js';
import { buildApp } from '../../src/app.js';
import { createPool } from '../../src/db.js';
import { migrate } from '../../src/migrate.js';
import { createCluster, freePort } from '../support/pg-cluster.js';

const HOOK = fileURLToPath(new URL('../../../../../reporter/dist/src/hook.js', import.meta.url));
const PROVIDERS = ['claude-code', 'codex', 'antigravity'] as const;
type Provider = (typeof PROVIDERS)[number];
const SECRET = `SECRET-${randomBytes(6).toString('hex')}`;
const WORDS = `quartz-${randomBytes(4).toString('hex')}`;
const base = mkdtempSync(join(tmpdir(), 'a2a-integrated-'));
const root = join(base, 'data');
const folder = join(base, 'shop');
mkdirSync(root);
mkdirSync(join(folder, '.git'), { recursive: true });
writeFileSync(join(folder, '.git', 'HEAD'), 'ref: refs/heads/fix/basket\n');

const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail: unknown = '') => void results.push([name, ok, String(detail)]);
const until = async (happened: () => Promise<boolean>, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await happened().catch(() => false)) return true;
  return false;
};

const times: number[] = [];
const noise: string[] = [];
const ids: string[] = [];
function hook(provider: Provider, payload: Record<string, unknown>): Promise<void> {
  return new Promise((resolve) => {
    const begun = performance.now();
    const child = spawn(process.execPath, [HOOK, '--root', root, ...(provider === 'claude-code' ? [] : ['--provider', provider])], { windowsHide: true });
    let out = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString()));
    child.stderr.on('data', (c: Buffer) => (out += c.toString()));
    child.stdin.on('error', () => undefined);
    child.stdin.end(JSON.stringify(payload));
    child.on('close', (code) => {
      times.push(performance.now() - begun);
      if (code !== 0 || out !== '') noise.push(`${provider} ${code} ${out.slice(0, 80)}`);
      resolve();
    });
  });
}

/** One whole session. Returns how many events the server must get. */
async function session(provider: Provider): Promise<number> {
  const id = randomUUID();
  ids.push(id);
  const prompt = `Fix the basket ${WORDS}`;
  if (provider === 'antigravity') {
    const p = (event: string, extra: Record<string, unknown> = {}) => hook(provider, { hookEventName: event, conversationId: id, rootConversationId: id, workspacePaths: [folder], cwd: folder, transcriptPath: `C:\\${SECRET}\\t.jsonl`, modelName: 'Gemini 3.5 Pro (High)', ...extra });
    const tool = (name: string, error = '') => p('PostToolUse', { stepIdx: 2, toolCall: { id: 'x', name, args: { CommandLine: SECRET } }, result: SECRET, error });
    await p('SessionStart');
    await p('PreInvocation', { invocationNum: 0, initialNumSteps: 1, lastUserInput: prompt });
    await tool('edit_file');
    await tool('run_command', SECRET);
    await p('Stop', { executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true });
    return 5;
  }
  const turn = provider === 'codex' ? { turn_id: randomUUID() } : {};
  const p = (event: string, extra: Record<string, unknown> = {}) => hook(provider, { session_id: id, hook_event_name: event, cwd: folder, transcript_path: `C:\\${SECRET}\\t.jsonl`, permission_mode: 'default', ...turn, ...extra });
  const tool = { tool_name: provider === 'codex' ? 'apply_patch' : 'Edit', tool_input: { file_path: SECRET, command: SECRET } };
  await p('SessionStart', { source: 'startup' });
  await p('UserPromptSubmit', { prompt });
  await p('PreToolUse', tool);
  await p('PostToolUse', { ...tool, tool_response: SECRET });
  await p('Stop', { last_assistant_message: `Fixed ${WORDS}.` });
  return 5;
}

const protector: KeyProtector = { protect: async (raw) => Buffer.from(raw).reverse().toString('base64'), unprotect: async (text) => Buffer.from(text, 'base64').reverse() };
const cluster = await createCluster();
const url = await cluster.createDatabase();
const pool = createPool(url);
await migrate(pool);
const port = await freePort();
const token = randomBytes(32).toString('hex');
const listen = async () => {
  const app = buildApp({ devToken: token, pool: createPool(url) }); // it closes its own pool
  await app.listen({ host: '127.0.0.1', port });
  return app;
};
let app = await listen();
let reporter: Reporter | undefined;
const startOne = async () => {
  const started = await startReporter({ root, personalKeyProtector: protector, personalViewerPort: 0, personalUsagePort: 0, delivery: { serverUrl: `http://127.0.0.1:${port}`, token, pollIntervalMs: 250, baseDelayMs: 250, maxDelayMs: 1000 } });
  if (!started.ok) throw new Error('the reporter did not start');
  reporter = started.reporter;
  if (!(await until(async () => { const s = await requestPersonal('status', { root }); return s.ok && s.status['open'] === true; }, 20_000))) throw new Error('the history did not open');
};
/** A request to the viewer, as its page makes it. */
const viewer = async (path: string, init: RequestInit = {}): Promise<any> => {
  const { link } = JSON.parse(readFileSync(join(root, 'personal', 'viewer.json'), 'utf8')) as { link: string };
  const { origin, hash, search } = new URL(link);
  const key = /[0-9a-f]{64}/.exec(hash + search)?.[0] ?? '';
  const answer = await fetch(origin + path, { ...init, headers: { Authorization: `Bearer ${key}`, Origin: origin } });
  return answer.headers.get('content-type')?.includes('json') === true ? answer.json() : answer.text();
};
const stored = async () => Number((await pool.query<{ n: string }>('SELECT count(*) AS n FROM events')).rows[0]?.n);

try {
  if ((await command(['personal', 'on', '--yes', '--root', root], { env: process.env, say: () => undefined, version: () => undefined, ask: async () => false })) !== 0) throw new Error('personal on');
  await startOne();
  const named = await viewer('/api/folders', { method: 'PUT', body: JSON.stringify({ folder, project: 'Shop', branch: true, agreed: true }) });
  check('A folder gets a project name after agreement', named.folders?.length === 1);

  let expected = 0;
  for (const provider of PROVIDERS) {
    const before = expected;
    expected += await session(provider);
    check(`${provider} alone: every event reaches the server`, await until(async () => (await stored()) === expected, 15_000), `${(await stored()) - before} events`);
  }
  expected += (await Promise.all([...PROVIDERS, ...PROVIDERS].map(session))).reduce((a, b) => a + b, 0);
  check('Six sessions of three agents at once: every event once', await until(async () => (await stored()) === expected, 20_000), `${await stored()} of ${expected}`);

  await app.close();
  const offline = (await Promise.all(PROVIDERS.map(session))).reduce((a, b) => a + b, 0);
  const kept = await viewer('/api/today');
  check('Server gone: hooks and personal history go on', noise.length === 0 && kept.totals.sessions === 12, `${kept.totals.sessions} sessions today`);
  await reporter?.close();
  await startOne();
  app = await listen();
  expected += offline;
  check('Reporter restarted, server back: waiting events arrive, none twice', await until(async () => (await stored()) === expected, 30_000), `${await stored()} of ${expected}`);

  const rows = (await pool.query<{ provider: string; repository: string | null; branch: string | null; n: string }>('SELECT provider, repository, branch, count(DISTINCT session_ref) AS n FROM events GROUP BY 1, 2, 3 ORDER BY 1')).rows;
  check('Server: four sessions per agent, with the name and branch the person chose', rows.length === 3 && rows.every((r) => r.n === '4' && r.repository === 'Shop' && r.branch === 'fix/basket'));
  const { projects } = await viewer('/api/projects?days=7');
  check('One project across three agents', projects.length === 1 && projects[0].project === 'Shop' && projects[0].providers.length === 3 && projects[0].sessions === 12);
  const page = await viewer('/api/project?name=Shop&days=7');
  check('Sessions editing at the same time are a potential overlap', page.overlaps.length > 0, `${page.overlaps.length} found`);
  const found = await viewer(`/api/everything?q=${WORDS}`);
  check('Search finds the prompts', found.conversations.length === 8, `${found.conversations.length} of at most 8`);
  const compared = JSON.stringify(await viewer('/api/compare?days=7'));
  check('Comparison names every agent, and no tokens nobody reported', PROVIDERS.every((p) => compared.includes(p)) && !/"tokens":\d/.test(compared));
  const day = new Date();
  const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  const report = (await viewer(`/api/report?period=day&date=${date}&format=markdown`)) as string;
  check('Daily report counts them and holds no conversation text', report.includes('12 sessions') && !report.includes(WORDS));

  const tables = (await pool.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'")).rows;
  let dump = '';
  for (const { t } of tables) dump += JSON.stringify((await pool.query(`SELECT * FROM "${t}"`)).rows);
  const paths = [folder, JSON.stringify(folder).slice(1, -1)];
  check('Server database: no prompt, reply, path, tool data, model or agent session ID', ![SECRET, WORDS, 'Gemini', ...ids, ...paths].some((x) => dump.includes(x)), `${tables.length} tables`);
  await reporter?.close();
  reporter = undefined;
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => ({ name: join(e.parentPath, e.name).slice(root.length + 1), bytes: readFileSync(join(e.parentPath, e.name)) }));
  const readable = Object.entries({ 'tool data': [SECRET], conversation: [WORDS], 'model outside the history': ['Gemini'], 'session ID': ids }).flatMap(([what, texts]) => files.filter((f) => texts.some((x) => f.bytes.includes(x)) && !(what.startsWith('model') && f.name === join('personal', 'history.db'))).map((f) => `${what} in ${f.name}`));
  check('Files of A2A: no prompt, reply, tool data or agent session ID readable; the model only in the history file', readable.length === 0, readable.join(', ') || `${files.length} files`);
  check('No hook wrote anything or failed', noise.length === 0, noise[0] ?? `${times.length} hook processes`);
  times.sort((a, b) => a - b);
  const at = (q: number) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * q))] ?? 0);
  results.push(['Hook process time, ms (up to six at once)', true, `median ${at(0.5)}, 95% ${at(0.95)}, longest ${at(1)}`]);
} finally {
  await reporter?.close();
  await app.close().catch(() => undefined);
  await pool.end();
  await cluster.destroy();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
for (const [name, ok, detail] of results) console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail === '' ? '' : ` (${detail})`}`);
process.exit(results.every(([, ok]) => ok) ? 0 : 1);
