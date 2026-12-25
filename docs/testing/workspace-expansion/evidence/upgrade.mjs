// Upgrade from 0.2.1 with invented data: the reporter built from commit e1ee59d writes a history and undelivered
// events, the current reporter opens them. Then the same for the server's database (migrations 1 to 12, then all).
//   node upgrade.mjs <dist of the old reporter> <server/dist>     (the current reporter must be built too)
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [oldDist, serverDist] = process.argv.slice(2).map((p) => resolve(p));
const newDist = join(serverDist, '..', '..', 'reporter', 'dist');
const load = (dist, file) => import(pathToFileURL(join(dist, file)).href);
const protector = { protect: async (raw) => Buffer.from(raw).reverse().toString('base64'), unprotect: async (text) => Buffer.from(text, 'base64').reverse() };
const base = mkdtempSync(join(tmpdir(), 'a2a-upgrade-'));
const root = join(base, 'data');
mkdirSync(root);
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed += 1; console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail === '' ? '' : ` (${detail})`}`); };
const until = async (f, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await f().catch(() => false)) return true; return false; };
const hook = (dist, provider, payload) => new Promise((done) => {
  const child = spawn(process.execPath, [join(dist, 'src/hook.js'), '--root', root, ...(provider === 'claude-code' ? [] : ['--provider', provider])], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  child.stdin.end(JSON.stringify(payload));
  child.on('close', done);
});
const start = async (dist) => {
  const { startReporter } = await load(dist, 'src/reporter.js');
  const { requestPersonal } = await load(dist, 'src/reporter-client.js');
  const started = await startReporter({ root, personalKeyProtector: protector, personalViewerPort: 0, personalUsagePort: 0 });
  if (!started.ok) throw new Error('the reporter did not start');
  if (!(await until(async () => { const s = await requestPersonal('status', { root }); return s.ok && s.status.open === true; }))) throw new Error('the history did not open');
  return started.reporter;
};
const viewer = async (path) => {
  const { link } = JSON.parse(readFileSync(join(root, 'personal', 'viewer.json'), 'utf8'));
  const { origin } = new URL(link);
  return (await fetch(origin + path, { headers: { Authorization: `Bearer ${/[0-9a-f]{64}/.exec(link)[0]}`, Origin: origin } })).json();
};
const session = async (dist, provider, prompt) => {
  const common = { session_id: randomUUID(), cwd: base, ...(provider === 'codex' ? { turn_id: randomUUID() } : {}) };
  await hook(dist, provider, { ...common, hook_event_name: 'SessionStart', source: 'startup' });
  await hook(dist, provider, { ...common, hook_event_name: 'UserPromptSubmit', prompt });
  await hook(dist, provider, { ...common, hook_event_name: 'Stop', last_assistant_message: `Answer to ${prompt}` });
};
const queued = () => readdirSync(join(root, 'queue'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;

try {
  const { run } = await load(oldDist, 'src/a2a.js');
  await run(['personal', 'on', '--yes', '--root', root], { env: process.env, say: () => undefined, version: () => undefined, ask: async () => false });
  let reporter = await start(oldDist);
  await session(oldDist, 'claude-code', 'old basket question');
  await session(oldDist, 'codex', 'old mail question');
  const before = await viewer('/api/conversations');
  await reporter.close();
  const waiting = queued();
  check('0.2.1 wrote two conversations', before.conversations.length === 2, `${waiting} queue files`);

  reporter = await start(newDist);
  const after = await viewer('/api/conversations');
  check('The current version shows both', JSON.stringify(after.conversations.map((c) => c.session_ref).sort()) === JSON.stringify(before.conversations.map((c) => c.session_ref).sort()));
  const pages = await Promise.all(after.conversations.map((c) => viewer(`/api/conversations/${c.session_ref}`)));
  const text = JSON.stringify(pages);
  check('With their prompts and answers', ['old basket question', 'Answer to old basket question', 'old mail question', 'Answer to old mail question'].every((t) => text.includes(t)));
  check('Undelivered events are kept', queued() >= waiting, `${queued()} queue files`);
  const found = await viewer('/api/everything?q=basket');
  check('Search finds the old conversation', found.conversations.length === 1);
  await session(newDist, 'claude-code', 'new question');
  check('New sessions are added', (await viewer('/api/conversations')).conversations.length === 3);
  await reporter.close();
  const bytes = readdirSync(join(root, 'personal')).map((f) => readFileSync(join(root, 'personal', f)));
  check('No text is readable in the files', !bytes.some((b) => b.includes('basket question') || b.includes('new question')));

  const { createCluster } = await load(serverDist, 'server/test/support/pg-cluster.js');
  const { createPool } = await load(serverDist, 'server/src/db.js');
  const { migrate } = await load(serverDist, 'server/src/migrate.js');
  const cluster = await createCluster();
  const pool = createPool(await cluster.createDatabase());
  try {
    const all = join(serverDist, '..', 'migrations');
    const old = join(base, 'migrations');
    mkdirSync(old);
    for (const f of readdirSync(all).filter((f) => f < '0013')) copyFileSync(join(all, f), join(old, f));
    const first = await migrate(pool, pathToFileURL(`${old}/`));
    const [team, user] = [randomUUID(), randomUUID()];
    await pool.query("INSERT INTO teams (team_id, name) VALUES ($1, 'Old team')", [team]);
    await pool.query("INSERT INTO users (user_id, login, display_name, password_hash) VALUES ($1, 'kim', 'Kim', 'scrypt$invented')", [user]);
    await pool.query("INSERT INTO memberships (team_id, user_id, role) VALUES ($1, $2, 'owner')", [team, user]);
    const counts = async () => JSON.stringify((await pool.query('SELECT (SELECT count(*) FROM teams) AS teams, (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM memberships) AS members')).rows[0]);
    const rows = await counts();
    const second = await migrate(pool);
    check('Server database of 0.2.1 is brought up to date', first.ok && second.ok && second.applied.join() === '13,14', `migrations ${second.applied?.join(' and ')}`);
    check('Teams, people and memberships are unchanged', rows === (await counts()), rows);
  } finally {
    await pool.end();
    await cluster.destroy();
  }
} finally {
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
process.exitCode = failed === 0 ? 0 : 1;
