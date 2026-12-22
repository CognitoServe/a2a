/**
 * Live end-to-end check of team mode (D-037 step 7f), run by the `/a2a-live-check` skill. NOT part of `npm test`: it
 * runs real Claude Code and Codex sessions, which use the signed-in accounts' quota. Windows only.
 *
 *   (cd dashboard && npm run build) && (cd reporter && npm run build) && (cd server && npm run build)
 *   node server/dist/server/test/live/team-live.js [--cli <path to claude.exe>] [--fail-after <step>]
 *
 * It first checks what it needs (builds up to date, both agents found) and says how to fix what is missing. Each phase
 * is a named step; a failure names its step. `--fail-after <step>` stops on purpose after that step, to test the
 * clean-up. The whole run is limited to 4 minutes. Afterwards it verifies that its temporary folder, PostgreSQL, reporter
 * processes and Claude Code project folders are gone and that the user's agent configuration is unchanged.
 *
 * Production components as their own processes: the server in team mode over TLS (generated certificate) with an
 * ordinary database role, `admin.js`, and for each user `a2a.js setup --project` in a project of their own (it enrolls,
 * starts the reporter and adds the hooks to that project's settings), taken off again with `a2a.js remove`. Accounts, devices, sharing and
 * revocation go through the HTTP API only. Two teams, three users:
 *   ada (admin, Team A): Claude Code; its credential is revoked while the agent works.
 *   grace (member, Team A): Claude Code.   bob (admin, Team B): Codex (`codex exec`; the project is trusted for
 *   that one run with `-c`, and the hooks with `--dangerously-bypass-hook-trust`).
 * grace's folder is a Git repository with a repository and branch label (D-040).
 * No user configuration is written (hashes compared). Prints one line per check; exit code 1 if any fails.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import https from 'node:https';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import { cleanEnv, missingBuilds, REPO, SERVER_MAIN } from '../../scripts/dev-stack.js';
import { describeEnrollment } from '../../../reporter/src/hook-install.js';
import { createAppDatabase } from '../support/app-role.js';
import { createCluster, freePort } from '../support/pg-cluster.js';
import { makeCertificate } from '../support/tls.js';

const STEPS = ['preflight', 'server', 'accounts', 'devices', 'agents', 'timelines', 'revocation', 'isolation', 'leaks', 'removal'] as const;
type Step = (typeof STEPS)[number];
const DEADLINE_MS = 240_000;
const option = (name: string) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};
/** The first match of `name` on PATH, or undefined. */
const onPath = (name: string) => spawnSync('where.exe', [name], { encoding: 'utf8', windowsHide: true }).stdout.split(/\r?\n/).find((line) => /\.(exe|cmd)$/i.test(line.trim()))?.trim();
const cli = option('--cli') ?? onPath('claude');
const failAfter = option('--fail-after');
const ADMIN = fileURLToPath(new URL('../../scripts/admin.js', import.meta.url));
const A2A = join(REPO, 'reporter', 'dist', 'src', 'a2a.js');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hash = (path: string) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'absent');
const USER_CONFIG = [join(homedir(), '.claude', 'settings.json'), join(homedir(), '.codex', 'config.toml'), join(homedir(), '.codex', 'hooks.json')];
let failed = 0;
let step: Step = 'preflight';
/** `hint`: what to look at when the check fails. */
const check = (name: string, ok: boolean, detail = '', hint = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} [${step}] ${name}${detail === '' ? '' : ` — ${detail}`}${!ok && hint !== '' ? `\n     → ${hint}` : ''}`);
};
const enter = (next: Step) => {
  if (failAfter === step) throw new Error(`stopped on purpose after "${step}" (--fail-after)`);
  step = next;
};

/** The newest file under `folder`, in ms. */
const newest = (folder: string): number =>
  Math.max(0, ...readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => statSync(join(f.parentPath, f.name)).mtimeMs));
/** What is missing before anything starts, each with the command that fixes it. */
function preflight(): string[] {
  const problems = missingBuilds().map((part) => `not built: ${part}`);
  for (const [part, src, built] of [['reporter', 'reporter/src', 'reporter/dist/src/a2a.js'], ['server', 'server/src', SERVER_MAIN], ['dashboard', 'dashboard/src', 'dashboard/dist/index.html']] as const) {
    const file = built.startsWith(REPO) ? built : join(REPO, built);
    if (existsSync(file) && newest(join(REPO, src)) > statSync(file).mtimeMs) problems.push(`${part} build is older than its source: cd ${part} && npm run build`);
  }
  if (cli === undefined || !existsSync(cli)) problems.push('Claude Code not found: install it, or pass --cli <path to claude.exe>');
  if (onPath('codex') === undefined) problems.push('Codex not found on PATH');
  if (failAfter !== undefined && !(STEPS as readonly string[]).includes(failAfter)) problems.push(`--fail-after takes one of: ${STEPS.join(', ')}`);
  return problems;
}
if (process.platform !== 'win32') throw new Error('team-live.js runs on Windows only');
const problems = preflight();
for (const problem of problems) check('ready to run', false, problem);
if (problems.length > 0) {
  console.log(`${problems.length} PROBLEM(S) BEFORE STARTING; nothing was started or changed`);
  process.exit(1);
}
check('ready to run', true, `${cli}; deadline ${DEADLINE_MS / 1000} s`);
const claudeCli = cli as string;
async function until(condition: () => boolean | Promise<boolean>, ms = 20_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await condition()) return true;
  return false;
}

interface Answer {
  readonly status: number;
  readonly text: string;
  readonly cookie: string | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly json: any;
}
interface Run {
  readonly code: number | null;
  readonly out: string;
}

const configBefore = USER_CONFIG.map(hash);
const work = mkdtempSync(join(tmpdir(), 'a2a-team-live-'));
const children: ChildProcess[] = [];
let output = '';
/** What `a2a.js` told its user: it names the files it changes, but must never print a secret. */
let commands = '';
const secrets: string[] = [];
const cluster = await createCluster();
const project = join(work, 'project');
mkdirSync(project);
const roots: string[] = [];
const a2a = (...args: string[]) => {
  const run = spawnSync(process.execPath, [A2A, ...args], { env: cleanEnv(), encoding: 'utf8', windowsHide: true });
  commands += run.stdout + run.stderr;
  return run;
};
let db: pg.Pool | undefined;

/** Starts a component and waits for `ready` in its stderr. */
async function component(script: string, args: string[], env: NodeJS.ProcessEnv, ready: RegExp): Promise<void> {
  const child = spawn(process.execPath, [script, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  children.push(child);
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => ((text += chunk.toString()), (output += chunk.toString())));
  if (!(await until(() => ready.test(text), 30_000))) throw new Error(`component did not start: ${text}`);
}
const agent = (command: string, args: string[], cwd: string) =>
  new Promise<Run>((resolve) => {
    const child = spawn(command, args, { cwd, env: { ...cleanEnv(), DISABLE_AUTOUPDATER: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 120_000 });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.resume();
    child.on('close', (code) => resolve({ code, out: out.trim() }));
  });

let cleaned: Promise<void> | undefined;
const timer = setTimeout(() => {
  failed++;
  console.log(`FAIL [${step}] did not finish within ${DEADLINE_MS / 1000} s; cleaning up\n     → a stuck agent or a hook that never delivered; rerun once, and if it repeats look at the step named here`);
  void cleanUp().then(() => finish());
}, DEADLINE_MS);

try {
  enter('server');
  const app = await createAppDatabase(cluster);
  const tls = makeCertificate(work);
  const port = await freePort();
  const url = `https://localhost:${port}`;
  const serverEnv = { ...cleanEnv(), A2A_DATABASE_URL: app.url };
  await component(SERVER_MAIN, [], { ...serverEnv, A2A_MODE: 'team', A2A_TLS_CERT: tls.certPath, A2A_TLS_KEY: tls.keyPath, A2A_SERVER_PORT: String(port) }, /team mode, TLS/);
  db = new pg.Pool({ connectionString: cluster.url(new URL(app.url).pathname.slice(1)) });
  const sql = db;

  const call = (path: string, options: { cookie?: string; bearer?: string; body?: unknown } = {}) =>
    new Promise<Answer>((resolve, reject) => {
      const { cookie, bearer, body } = options;
      const headers = {
        ...(cookie === undefined ? {} : { cookie }),
        ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
        ...(body === undefined ? {} : { 'content-type': 'application/json', origin: url, 'x-a2a': '1' }),
      };
      const request = https.request(`${url}/api${path}`, { ca: tls.cert, method: body === undefined ? 'GET' : 'POST', headers }, (response) => {
        let text = '';
        response.on('data', (chunk: Buffer) => (text += chunk.toString()));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, text, cookie: response.headers['set-cookie']?.[0]?.split(';')[0], json: JSON.parse(text) }));
      });
      request.on('error', reject);
      request.end(body === undefined ? undefined : JSON.stringify(body));
    });

  enter('accounts');
  // Accounts: the operator's command, then invitations.
  const operator = (...args: string[]) => /#invite=(\S+)/.exec(spawnSync(process.execPath, [ADMIN, ...args, '--url', url], { env: serverEnv, encoding: 'utf8', windowsHide: true }).stdout)?.[1] ?? '';
  const join_ = async (token: string, login: string) => {
    const password = `pw-${randomBytes(12).toString('hex')}`;
    const answer = await call('/v1/auth/accept', { body: { token, login, display_name: `${login} name`, password } });
    if (answer.status !== 200 || answer.cookie === undefined) throw new Error(`could not join: ${answer.text}`);
    secrets.push(token, password, answer.cookie.split('=')[1] ?? '');
    return { cookie: answer.cookie, team: answer.json.teams[0].team_id as string };
  };
  const ada = await join_(operator('bootstrap', 'Team A'), 'ada');
  const grace = await join_((await call('/v1/invitations', { cookie: ada.cookie, body: { team_id: ada.team, role: 'member' } })).json.token, 'grace');
  const bob = await join_(operator('add-team', 'Team B'), 'bob');
  check('two teams, three users', ada.team === grace.team && ada.team !== bob.team);

  enter('devices');
  // Devices: a code from the API and one setup command each.
  const device = async (user: { cookie: string; team: string }, label: string) => {
    const code = (await call('/v1/enrollment-codes', { cookie: user.cookie, body: { team_id: user.team } })).json.code as string;
    const root = join(work, label);
    const folder = join(project, label);
    mkdirSync(folder);
    roots.push(root);
    const set = a2a('setup', url, code, '--claude', '--codex', '--project', folder, '--label', label, '--ca', tls.certPath, '--root', root, '--yes');
    if (set.status !== 0) throw new Error(set.stdout + set.stderr);
    const saved = JSON.parse(readFileSync(join(root, 'reporter', 'credential'), 'utf8')) as { reporter_id: string; secret: string };
    secrets.push(code, saved.secret);
    return { root, folder, id: saved.reporter_id, credential: `${saved.reporter_id}.${saved.secret}` };
  };
  const [adaPc, gracePc, bobPc] = [await device(ada, 'ada-pc'), await device(grace, 'grace-pc'), await device(bob, 'bob-pc')];
  // grace labels her project, a Git repository, with its branch: only the name and the branch may arrive.
  const git = spawnSync('git', ['-C', gracePc.folder, 'init', '-b', 'live/check'], { windowsHide: true });
  const labelled = a2a('label', gracePc.folder, '--name', 'Live check', '--branch', '--root', gracePc.root, '--yes');
  check('folder labelled', git.status === 0 && labelled.status === 0, `git ${git.status}, a2a.js label ${labelled.status}`, 'is git on PATH? does a2a.js label work in that folder?');

  const list = async (cookie: string) => (await call('/v1/sessions', { cookie })).json.sessions as { session_ref: string; provider: string; owner: string; device: string; status: string; event_count: number; repository: string | null; branch: string | null }[];
  const timeline = async (cookie: string, ref: string) => ((await call(`/v1/sessions/${ref}/events`, { cookie })).json.events as { event_type: string }[]).map((e) => e.event_type);

  enter('agents');
  // Three agents at once; ada's device is revoked while her agent runs a command.
  const mark = `mark${randomBytes(4).toString('hex')}`;
  const claude = (folder: string, prompt: string, ...extra: string[]) => agent(claudeCli, ['-p', prompt, '--model', 'haiku', ...extra], folder);
  const adaRun = claude(adaPc.folder, `Use the Bash tool to run exactly: sleep 12 && echo ${mark}. Then reply with only the word DONE.`, '--allowedTools', 'Bash', '--max-turns', '4');
  const graceRun = claude(gracePc.folder, `Reply with only the word OK. (${mark})`, '--max-turns', '1');
  const bobRun = agent('codex', ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--dangerously-bypass-hook-trust', '-s', 'read-only', '-c', `projects={'${bobPc.folder}'={trust_level="trusted"}}`, `Reply with only the word OK. (${mark})`], bobPc.folder);
  const working = await until(async () => (await sql.query("SELECT 1 FROM events e JOIN session_reporters s USING (team_id, session_ref) WHERE s.reporter_id = $1 AND e.event_type = 'tool_use_start'", [adaPc.id])).rowCount === 1, 60_000);
  const revoked = await call(`/v1/reporters/${adaPc.id}/revoke`, { cookie: ada.cookie, body: {} });
  let adaDone = false;
  void adaRun.then(() => (adaDone = true));
  check('credential revoked while the agent was running a tool', working && revoked.status === 200 && !adaDone, '', 'no tool_use_start from ada within 60 s: the Bash tool may need approval, or the hook did not deliver (reporter hook-failures.log)');
  const [a, g, b] = await Promise.all([adaRun, graceRun, bobRun]);
  check('revocation did not affect the running agent', a.code === 0 && a.out.includes('DONE'), `exit ${a.code}, "${a.out.slice(0, 40)}"`);
  check('Claude Code session unaffected', g.code === 0 && g.out.includes('OK'), `exit ${g.code}, "${g.out.slice(0, 40)}"`, 'run claude -p by hand: signed in? quota left?');
  check('Codex session unaffected', b.code === 0 && b.out.includes('OK'), `exit ${b.code}, "${b.out.slice(-40)}"`, 'run codex exec by hand: signed in? quota left?');

  enter('timelines');

  await until(async () => (await list(grace.cookie)).some((s) => s.owner === 'grace name' && s.status === 'ended') && (await list(bob.cookie)).some((s) => s.status === 'ended'));
  const inA = await list(ada.cookie);
  const inB = await list(bob.cookie);
  const show = (s: (typeof inA)[number]) => `${s.provider} ${s.owner}/${s.device} ${s.status} ${s.event_count}`;
  check('Team A sees its two Claude Code sessions with owner and device', inA.length === 2 && inA.every((s) => s.provider === 'claude-code' && s.device === `${s.owner.split(' ')[0]}-pc`), inA.map(show).join('; '));
  check('Team B sees only its Codex session', inB.length === 1 && inB[0]?.provider === 'codex' && inB[0].owner === 'bob name', inB.map(show).join('; '));
  const refOf = (owner: string) => [...inA, ...inB].find((s) => s.owner === `${owner} name`)?.session_ref ?? '';
  const graceEvents = await timeline(ada.cookie, refOf('grace'));
  check('Claude Code timeline', graceEvents.join() === 'session_start,prompt_submit,agent_stop,session_end', graceEvents.join(' > '), 'a missing event: on a busy computer a hook can exceed its 2 s limit (hook-failures.log says lifetime_exceeded); rerun when idle');
  const graceCard = inA.find((s) => s.owner === 'grace name');
  check('repository and branch labels arrive, nothing else of the folder', graceCard?.repository === 'Live check' && graceCard.branch === 'live/check', `${graceCard?.repository} · ${graceCard?.branch}`);
  const bobEvents = await timeline(bob.cookie, refOf('bob'));
  check('Codex timeline', bobEvents[0] === 'session_start' && bobEvents.at(-1) === 'session_end', bobEvents.join(' > '));

  enter('revocation');
  // After the revocation: nothing more stored, the rest queued, the state reported, delivered after re-enrollment.
  const adaEvents = await timeline(ada.cookie, refOf('ada'));
  check('nothing stored after revocation', adaEvents.at(-1) === 'tool_use_start', adaEvents.join(' > '));
  check('status reports re-enrollment needed', describeEnrollment(adaPc.root).includes('re-enrollment needed'));
  const again = (await call('/v1/enrollment-codes', { cookie: ada.cookie, body: { team_id: ada.team } })).json.code as string;
  secrets.push(again);
  a2a('setup', url, again, '--claude', '--project', adaPc.folder, '--label', 'ada-pc', '--ca', tls.certPath, '--root', adaPc.root, '--yes');
  const resumed = await until(async () => (await timeline(ada.cookie, refOf('ada'))).at(-1) === 'session_end', 90_000);
  check('queued events delivered after re-enrollment, reporter not restarted', resumed, (await timeline(ada.cookie, refOf('ada'))).join(' > '));

  enter('isolation');
  // Cross-team attempts: every answer must equal the one for a session or device that does not exist.
  const missing = randomBytes(32).toString('hex');
  let same = true;
  for (const [viewer, foreign] of [[bob, refOf('ada')], [bob, refOf('grace')], [ada, refOf('bob')], [grace, refOf('bob')]] as const) {
    for (const path of ['', '/events', '/events?event_type=session_start']) {
      const [hidden, none] = [await call(`/v1/sessions/${foreign}${path}`, { cookie: viewer.cookie }), await call(`/v1/sessions/${missing}${path}`, { cookie: viewer.cookie })];
      same &&= hidden.status === 404 && hidden.text === none.text;
    }
    same &&= (await call(`/v1/sessions?ref=${foreign.slice(0, 32)}`, { cookie: viewer.cookie })).json.sessions.length === 0;
  }
  check('sessions of the other team are indistinguishable from missing ones', same);
  const cursor = (await call('/v1/sessions?limit=1', { cookie: ada.cookie })).json.next_cursor as string;
  const paged = await call(`/v1/sessions?cursor=${encodeURIComponent(cursor)}`, { cookie: bob.cookie });
  check('a cursor from the other team reveals nothing', paged.status === 400 || (paged.json.sessions as { owner: string }[]).every((s) => s.owner === 'bob name'), String(paged.status));
  const refused = [
    await call(`/v1/reporters/${gracePc.id}/revoke`, { cookie: bob.cookie, body: {} }),
    await call('/v1/enrollment-codes', { cookie: bob.cookie, body: { team_id: ada.team } }),
    await call('/v1/invitations', { cookie: bob.cookie, body: { team_id: ada.team, role: 'admin' } }),
    await call('/v1/sharing', { cookie: bob.cookie, body: { team_id: ada.team, sharing: 'nothing' } }),
    await call('/v1/invitations', { cookie: grace.cookie, body: { team_id: grace.team, role: 'admin' } }),
  ].map((r) => r.status);
  check('changes to the other team, and admin actions by a member, are refused', refused.every((s) => s === 404), refused.join());
  const reads = [await call('/v1/sessions', { bearer: bobPc.credential }), await call(`/v1/sessions/${refOf('bob')}`, { bearer: bobPc.credential }), await call('/v1/reporters', { bearer: bobPc.credential }), await call('/v1/sessions')].map((r) => r.status);
  check('a reporter credential, or none, cannot read', reads.join() === '403,403,401,401', reads.join());
  const forged = { schema_version: 1, event_id: '11111111-1111-4111-8111-111111111111', provider: 'codex', session_ref: refOf('grace'), event_type: 'agent_stop', observed_at: new Date().toISOString() };
  await call('/v1/events', { bearer: bobPc.credential, body: { events: [forged] } });
  const withTeam = await call('/v1/events', { bearer: bobPc.credential, body: { events: [forged], team_id: ada.team } });
  check('events forged for another team’s session never reach that team', withTeam.status === 400 && (await timeline(ada.cookie, refOf('grace'))).length === graceEvents.length);
  await call('/v1/sharing', { cookie: grace.cookie, body: { team_id: grace.team, sharing: 'nothing' } });
  check('“nothing” hides the session from the team’s admin, not from its owner', !(await list(ada.cookie)).some((s) => s.owner === 'grace name') && (await list(grace.cookie)).some((s) => s.owner === 'grace name'));

  const removed = await call(`/v1/teams/${ada.team}/members/remove`, { cookie: ada.cookie, body: { login: 'grace' } });
  const after = [await call('/v1/sessions', { cookie: grace.cookie }), await call('/v1/heartbeat', { bearer: gracePc.credential, body: { reporter_id: gracePc.id } })].map((r) => r.status);
  check('a removed member and their device lose access at once', removed.status === 200 && after.join() === '403,401', after.join());

  enter('leaks');
  // Leaks: the prompt marker, the user, paths and every secret, in the database, reporter files and output.
  const tables = (await sql.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")).rows.map((r) => String(r.table_name));
  let stored = '';
  for (const table of tables) stored += JSON.stringify((await sql.query(`SELECT * FROM ${table}`)).rows);
  // Searched except the key, the credential and labels.json, which holds the labelled folder's path by design (D-040).
  let files = '';
  for (const root of [adaPc.root, gracePc.root, bobPc.root]) {
    for (const f of readdirSync(root, { recursive: true, withFileTypes: true })) if (f.isFile() && f.name !== 'key.bin' && !f.name.startsWith('credential') && f.name !== 'labels.json') files += readFileSync(join(f.parentPath, f.name), 'latin1');
  }
  const terms = [mark, userInfo().username, project, project.replaceAll('\\', '/'), ...secrets].filter((t) => t !== '');
  const hits = (text: string) => terms.filter((t) => text.toLowerCase().includes(t.toLowerCase())).length;
  check('no leaks', hits(stored) + hits(files) + hits(output) + hits(cluster.logText()) === 0 && ![mark, ...secrets].some((s) => commands.includes(s)) && stored.length > 1000, `database ${hits(stored)}, reporter files ${hits(files)}, process output ${hits(output)}, PostgreSQL log ${hits(cluster.logText())}; ${terms.length} terms`);
  enter('removal');
  const off = [adaPc, gracePc, bobPc].map((d) => a2a('remove', '--project', d.folder, '--root', d.root, '--delete-data', '--yes').status);
  const left = readdirSync(project, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /^(settings\.local|hooks)\.json$/.test(f.name)).length;
  check('a2a.js remove takes hooks, reporters and data away', off.every((s) => s === 0) && left === 0 && [adaPc, gracePc, bobPc].every((d) => readdirSync(d.root).length === 0), `exit ${off.join()}, ${left} settings files left`);
  if (failAfter === 'removal') throw new Error('stopped on purpose after "removal" (--fail-after)');
} catch (error) {
  failed++;
  console.log(`FAIL [${step}] ${(error as Error).message}\n${(error as Error).stack?.split('\n').slice(1, 4).join('\n') ?? ''}`);
}
await cleanUp();
finish();

/** Removes only what this run made: its temporary folder, its reporters and processes, its PostgreSQL cluster. Runs once. */
function cleanUp(): Promise<void> {
  cleaned ??= (async () => {
    clearTimeout(timer);
    const was = step;
    for (const root of roots) a2a('stop', '--root', root);
    for (const child of children) child.kill();
    await db?.end().catch(() => {});
    await sleep(500);
    await cluster.destroy().catch(() => {});
    const transcripts = ['ada-pc', 'grace-pc', 'bob-pc'].map((label) => join(homedir(), '.claude', 'projects', join(project, label).replace(/[^A-Za-z0-9]/g, '-')));
    for (const folder of transcripts) rmSync(folder, { recursive: true, force: true });
    spawnSync('icacls', [work, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    // Verified, not assumed: anything left is named so that it can be removed by hand.
    step = 'removal';
    const processes = spawnSync('powershell.exe', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${dirname(project)}') -and $_.ProcessId -ne ${process.pid} -and $_.ProcessId -ne $PID }).Count`], { encoding: 'utf8', windowsHide: true }).stdout.trim();
    const left = [work, ...transcripts].filter((path) => existsSync(path));
    check('nothing of this run left behind', left.length === 0 && processes === '0', `${left.length} folder(s), ${processes} process(es) left${was === 'removal' ? '' : `; stopped in step ${was}`}`, `remove by hand: ${left.join(', ') || 'processes whose command line names the temporary folder'}`);
    check('user configuration unchanged', USER_CONFIG.map(hash).join() === configBefore.join(), '', 'compare ~/.claude/settings.json and ~/.codex with a backup; this run must never write there');
  })();
  return cleaned;
}

function finish(): never {
  console.log(failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`);
  process.exit(failed === 0 ? 0 : 1);
}
