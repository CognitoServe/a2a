// What the installation guide and the test plan promise and no other script here tries, in an installed test copy with invented data:
// naming a folder, pausing, deleting, and keeping the history longer.   node documented.mjs <test installer> <new folder>
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const [installer, folder] = process.argv.slice(2).map((p) => resolve(p));
if (!basename(installer).startsWith('A2A Test_') || existsSync(folder)) throw new Error('needs the test installer and a new folder');
const root = join(folder, 'a2a');
const own = { A2A_DESKTOP_ROOT: root, CLAUDE_CONFIG_DIR: join(folder, 'claude'), CODEX_HOME: join(folder, 'codex'), A2A_ANTIGRAVITY_DIR: join(folder, 'antigravity') };
for (const d of [...Object.values(own), join(folder, 'shop')]) mkdirSync(d, { recursive: true });
const env = { ...process.env, ...own };
const program = join(folder, 'program');
const run = (file, args, input) => spawnSync(join(program, 'runtime/node/node.exe'), [join(program, 'runtime/reporter/dist/src', file), ...args, '--root', root], { env, encoding: 'utf8', input });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok) => { console.log(ok ? 'ok  ' : 'FAIL', name); if (!ok) failed++; };

spawnSync(installer, ['/S', `/D=${program}`], { env, windowsVerbatimArguments: true });
run('a2a.js', ['local-only', 'on']); run('a2a.js', ['start']); run('a2a.js', ['personal', 'on', '--yes']);
const call = async (path, method = 'GET', body, headers = {}) => {
  const link = new URL(JSON.parse(readFileSync(join(root, 'personal/viewer.json'), 'utf8')).link);
  const r = await fetch(link.origin + path, { method, headers: { Authorization: `Bearer ${link.hash.slice(1)}`, Origin: link.origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const until = async (test) => { for (let i = 0; i < 60; i++) { if (await test().catch(() => false)) return true; await sleep(250); } return false; };
check('installed, and the history is open', await until(async () => (await call('/api/status')).body.recording));
const talk = (words, cwd) => { const session_id = randomUUID(); for (const e of [{ hook_event_name: 'UserPromptSubmit', prompt: words }, { hook_event_name: 'Stop', last_assistant_message: 'Done.' }]) run('hook.js', [], JSON.stringify({ session_id, cwd, ...e })); };
const list = async () => { const b = (await call('/api/conversations?limit=100')).body; return b.conversations ?? b; };
const titled = (words) => async () => (await list()).some((c) => c.title?.startsWith(words));

const named = await call('/api/folders', 'PUT', { folder: join(folder, 'shop'), project: 'Shop', branch: false, agreed: true });
talk('Sort the shelves', join(folder, 'shop'));
check('a session in a named folder is under its project', named.status === 200 && (await until(async () => (await list()).some((c) => c.title?.startsWith('Sort') && c.project === 'Shop'))));
await call('/api/recording/pause', 'POST'); talk('Count while paused', folder); await sleep(2000);
await call('/api/recording/resume', 'POST'); talk('Count after resuming', folder);
check('what was sent during a pause is not in the history, what came after is', (await until(titled('Count after'))) && !(await titled('Count while')()));
const ref = (await list()).find((c) => c.title.startsWith('Sort')).session_ref;
const gone = await call(`/api/conversations/${ref}`, 'DELETE');
check('one conversation deleted, the others stay', gone.status < 300 && !(await titled('Sort')()) && (await titled('Count after')()));
const longer = run('a2a.js', ['personal', 'on', '--retention-days', '90', '--yes']);
check('the history is kept for 90 days, nothing lost', longer.status === 0 && /90 days/.test(run('a2a.js', ['personal', 'status']).stdout) && (await until(titled('Count after'))));
run('a2a.js', ['stop']);
spawnSync(join(program, 'uninstall.exe'), ['/S', `_?=${program}`], { env, windowsVerbatimArguments: true });
console.log(failed === 0 ? 'ALL OK' : `${failed} FAILED`); process.exit(failed === 0 ? 0 : 1);
