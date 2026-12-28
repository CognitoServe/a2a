/**
 * The device command `a2a.js` (D-039) against a real TLS server: setup, status, stop, start and removal, with the
 * providers' configuration folders and the Startup folder redirected to a temporary directory. Windows only, like
 * the reporter storage.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { autostartFile } from '../../reporter/src/a2a.js';
import { requestStatus } from '../../reporter/src/reporter-client.js';
import { REPO } from '../scripts/dev-stack.js';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { decideDeviceRequest } from '../src/device-requests.js';
import { createEnrollmentCode } from '../src/reporter-credentials.js';
import { createAppDatabase } from './support/app-role.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';
import { createTeam, createUser } from './support/team.js';
import { makeCertificate } from './support/tls.js';

const WINDOWS = process.platform === 'win32';
const BASE = mkdtempSync(join(tmpdir(), 'a2a-device-test-'));
const root = join(BASE, 'data folder', 'app');
const claude = join(BASE, 'claude');
const codex = join(BASE, 'codex');
/** Without Antigravity's own CLI, which A2A would find there: these tests expect a computer that does not have it. */
const PATH = (process.env['PATH'] ?? '').split(delimiter).filter((dir) => dir !== '' && !existsSync(join(dir, 'agy.exe'))).join(delimiter);
const { Path: _path, ...inherited } = process.env;
const env = { ...inherited, PATH, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex, APPDATA: join(BASE, 'appdata'), LOCALAPPDATA: join(BASE, 'localappdata'), A2A_ANTIGRAVITY_DIR: join(BASE, 'gemini'), A2A_DEV_TOKEN: 'x'.repeat(43) };
/** The person's own agent settings: no test may ever touch them (WE-02: one did, before Antigravity's folder was redirected here). */
const OWN = [join(homedir(), '.claude', 'settings.json'), join(homedir(), '.codex', 'hooks.json'), join(homedir(), '.gemini', 'config', 'hooks.json')];
const testHooks = () => OWN.map((file) => existsSync(file) && readFileSync(file, 'utf8').includes('a2a-device-test-'));
const claudeFile = join(claude, 'settings.json');
const codexFile = join(codex, 'hooks.json');
const mine = { env: { SOME_TOKEN: 'secret-value' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } };
const tls = makeCertificate(BASE);

let cluster: TestCluster;
let pool: pg.Pool;
let admin: pg.Pool;
let app: FastifyInstance;
let url: string;
let code: () => Promise<string>;
let decide: (userCode: string, approve: boolean) => Promise<boolean>;

before(async () => {
  for (const folder of [join(BASE, 'data folder'), claude, codex]) mkdirSync(folder);
  writeFileSync(claudeFile, `${JSON.stringify(mine, null, 2)}\n`);
  cluster = await createCluster();
  const created = await createAppDatabase(cluster);
  pool = createPool(created.url);
  admin = new pg.Pool({ connectionString: cluster.url(new URL(created.url).pathname.slice(1)) });
  assert.ok((await migrate(pool)).ok);
  const team = await createTeam(pool, 'Team A');
  const user = await createUser(pool, team, 'ada');
  code = async () => (await createEnrollmentCode(pool, team, user.userId)).code;
  decide = (userCode, approve) => decideDeviceRequest(pool, userCode, user.userId, approve ? team : undefined);
  app = buildApp({ devToken: undefined, pool, transport: { kind: 'tls', cert: tls.cert, key: tls.key }, web: {} });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(typeof address === 'object' && address !== null);
  url = `https://localhost:${address.port}`;
});
after(async () => {
  await a2a('stop');
  await app?.close();
  await admin?.end();
  await cluster?.destroy();
  if (WINDOWS) spawnSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'icacls.exe'), [BASE, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The built command itself (`npm run build` in reporter/), as a user runs it. */
const a2a = (...args: string[]) =>
  new Promise<{ code: number | null; text: string }>((resolve) => {
    const child = spawn(process.execPath, [join(REPO, 'reporter', 'dist', 'src', 'a2a.js'), ...args, '--root', root], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (text += chunk.toString()));
    child.on('close', (code) => resolve({ code, text }));
  });
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as { hooks: Record<string, unknown> };

describe('device command', { skip: !WINDOWS }, () => {
  it('shows what setup would do, and does nothing, without --yes', async () => {
    const c = await code();
    const preview = await a2a('setup', url, c, '--claude', '--codex', '--user', '--ca', tls.certPath, '--autostart');
    assert.equal(preview.code, 0, preview.text);
    assert.match(preview.text, /Would enroll this device/);
    assert.match(preview.text, /Would add the Claude Code hooks \(9 events\)/);
    assert.match(preview.text, /Would add the Codex hooks \(8 events\)/);
    assert.match(preview.text, /Nothing was changed/);
    assert.ok(!preview.text.includes(c));
    assert.deepEqual([existsSync(root), existsSync(codexFile), existsSync(autostartFile(env) ?? '')], [false, false, false]);
    assert.deepEqual(json(claudeFile), mine);
  });

  it('does not use the enrollment code when a settings file has a problem', async () => {
    writeFileSync(codexFile, '{ broken');
    const refused = await a2a('setup', url, await code(), '--claude', '--codex', '--user', '--ca', tls.certPath, '--yes');
    assert.equal(refused.code, 1);
    assert.match(refused.text, /left unchanged/);
    assert.equal(existsSync(root), false);
    assert.deepEqual(json(claudeFile), mine);
    assert.equal((await admin.query('SELECT 1 FROM enrollment_codes WHERE used_at IS NOT NULL')).rowCount, 0);
    rmSync(codexFile);
  });

  it('sets up, monitors, stops, starts and removes everything it added, and nothing else', { timeout: 120_000 }, async () => {
    const c = await code();
    const done = await a2a('setup', url, c, '--claude', '--codex', '--user', '--label', 'laptop', '--ca', tls.certPath, '--autostart', '--yes');
    assert.equal(done.code, 0, done.text);
    assert.match(done.text, /Reporter: started/);
    assert.match(done.text, /type \/hooks, trust the A2A entries/);
    assert.ok(!done.text.includes(c) && !done.text.includes('secret-value'));
    assert.deepEqual([Object.keys(json(claudeFile).hooks).length, Object.keys(json(codexFile).hooks).length], [9, 8]);

    // The installed command itself, run as Codex runs it on Windows, reaches the server through the reporter.
    const command = (json(codexFile).hooks['SessionStart'] as { hooks: { command: string }[] }[])[0]?.hooks[0]?.command ?? '';
    const input = JSON.stringify({ session_id: randomUUID(), hook_event_name: 'SessionStart', source: 'startup' });
    const hook = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { input, encoding: 'utf8', windowsHide: true });
    assert.deepEqual([hook.status, hook.stdout], [0, '']);
    let stored = 0;
    for (const deadline = Date.now() + 20_000; stored === 0 && Date.now() < deadline; ) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      stored = (await admin.query("SELECT 1 FROM events WHERE provider = 'codex'")).rowCount ?? 0;
    }
    assert.equal(stored, 1);

    const status = await a2a('status');
    assert.match(status.text, /Reporter: running; \d+ events waiting/);
    assert.match(status.text, /as "laptop"/);
    assert.match(status.text, /Start at sign-in: on/);
    assert.match(status.text, /installed for 9 of 9 events[\s\S]*installed for 8 of 8 events/);
    assert.match(status.text, /Claude Code: every new session of this user reports[\s\S]*Codex: every new session of this user reports, once you trusted/);
    assert.match(status.text, /Events lost in the last 7 days: none recorded/);
    assert.match(status.text, /Delivery: working/);

    assert.match((await a2a('stop')).text, /stopped/);
    assert.equal((await requestStatus({ root })).ok, false);
    assert.match((await a2a('stop')).text, /not running/);
    // The person turned monitoring off: what happens now is neither kept nor called lost (D-085).
    const lost = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { input, encoding: 'utf8', windowsHide: true });
    assert.deepEqual([lost.status, lost.stdout], [0, '']);
    assert.match((await a2a('status')).text, /Reporter: not running[\s\S]*Events lost in the last 7 days: none recorded/);
    assert.equal(existsSync(join(root, 'reporter', 'spool')) ? readdirSync(join(root, 'reporter', 'spool')).length : 0, 0);
    // The start-up script, run as Windows runs it.
    const script = autostartFile(env) ?? '';
    assert.equal(spawnSync('cmd.exe', ['/d', '/s', '/c', `""${script}""`], { windowsHide: true, windowsVerbatimArguments: true, stdio: 'ignore' }).status, 0);
    assert.match((await a2a('start')).text, /already running/);
    assert.equal(existsSync(join(root, 'reporter', 'stopped')), false, 'starting at sign-in turns monitoring on again');

    assert.match((await a2a('remove')).text, /Would stop the reporter[\s\S]*Nothing was changed/);
    assert.equal((await requestStatus({ root })).ok, true);
    writeFileSync(join(root, 'not-ours.txt'), 'keep');
    const removed = await a2a('remove', '--yes');
    assert.equal(removed.code, 0, removed.text);
    assert.match(removed.text, /Reporter: stopped[\s\S]*Kept in/);
    assert.deepEqual(json(claudeFile), mine);
    assert.deepEqual([existsSync(codexFile), existsSync(script), existsSync(join(root, 'session-key'))], [false, false, true]);
    assert.match((await a2a('remove', '--delete-data', '--yes')).text, /Deleted for good/);
    assert.deepEqual(readdirSync(root), ['not-ours.txt']);
  });

  it('adds the hooks for all projects beside existing ones, once, and takes only its own away', async () => {
    const project = join(BASE, 'project');
    mkdirSync(project);
    const before = [claudeFile, codexFile].map((file) => {
      writeFileSync(file, `${JSON.stringify(mine, null, 2)}\n`);
      return readFileSync(file, 'utf8');
    });
    const both = ['--claude', '--codex'];
    const installed = await a2a('hooks', 'install', ...both, '--user', '--yes');
    assert.equal(installed.code, 0, installed.text);
    assert.ok(!installed.text.includes('secret-value'));
    for (const file of [claudeFile, codexFile]) {
      const now = JSON.parse(readFileSync(file, 'utf8')) as typeof mine;
      assert.deepEqual([now.env, now.hooks.Stop[0], now.hooks.Stop.length], [mine.env, mine.hooks.Stop[0], 2]);
    }
    const once = readFileSync(codexFile, 'utf8');
    assert.match((await a2a('hooks', 'install', ...both, '--user', '--yes')).text, /nothing to install[\s\S]*nothing to install/);
    assert.equal(readFileSync(codexFile, 'utf8'), once);
    // Codex would run a second copy; Claude Code runs identical hooks once.
    const second = await a2a('hooks', 'install', '--codex', '--project', project, '--yes');
    assert.deepEqual([second.code, /report its events twice/.test(second.text), existsSync(join(project, '.codex'))], [1, true, false]);
    assert.match((await a2a('hooks', 'install', '--claude', '--project', project)).text, /runs identical hooks once/);
    assert.equal((await a2a('hooks', 'uninstall', ...both, '--user', '--yes')).code, 0);
    assert.deepEqual([claudeFile, codexFile].map((file) => readFileSync(file, 'utf8')), before);
  });

  it('labels a folder: both providers send the name and branch, and never the path', { timeout: 120_000 }, async () => {
    const shop = join(BASE, 'client-acme-secret');
    const file = join(root, 'reporter', 'labels.json');
    mkdirSync(join(shop, '.git'), { recursive: true });
    mkdirSync(join(shop, 'src'));
    writeFileSync(join(shop, '.git', 'HEAD'), 'ref: refs/heads/fix/one\n');
    for (const args of [[shop], [shop, '--name', 'a/b'], [shop, '--name', 'x', '--remove'], [shop, '--remove', '--branch'], [join(BASE, 'missing'), '--name', 'x'], ['\\\\localhost\\c$', '--name', 'x']]) {
      assert.notEqual((await a2a('label', ...args, '--yes')).code, 0, args.join(' '));
    }
    const preview = await a2a('label', shop, '--name', 'Web shop', '--branch');
    assert.match(preview.text, /Would label[\s\S]*Everyone who can see your sessions[\s\S]*every branch you create later[\s\S]*Nothing was changed/);
    assert.equal(existsSync(file), false);

    const enrolled = await a2a('setup', url, await code(), '--claude', '--codex', '--user', '--ca', tls.certPath, '--yes');
    assert.equal(enrolled.code, 0, enrolled.text);
    assert.equal((await a2a('label', shop, '--name', 'Web shop', '--branch', '--yes')).code, 0);
    assert.match((await a2a('status')).text, /client-acme-secret: "Web shop" and the current branch/);

    const send = (settings: string, session: string, event: string, cwd: string) => {
      const command = (json(settings).hooks[event] as { hooks: { command: string }[] }[]).at(-1)?.hooks[0]?.command ?? '';
      const input = JSON.stringify({ session_id: session, hook_event_name: event, cwd, prompt: 'private words', repository: 'forged' });
      const hook = settings === codexFile
        ? spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { input, encoding: 'utf8', windowsHide: true })
        : spawnSync(command, { input, encoding: 'utf8', windowsHide: true, shell: true });
      assert.deepEqual([hook.status, hook.stdout, hook.stderr], [0, '', '']);
    };
    const [one, two, three] = [randomUUID(), randomUUID(), randomUUID()];
    const since = (await admin.query<{ now: Date }>('SELECT now()')).rows[0]?.now;
    send(claudeFile, one, 'SessionStart', join(shop, 'src'));
    send(codexFile, two, 'SessionStart', shop);
    send(claudeFile, three, 'SessionStart', BASE);
    await a2a('label', shop, '--remove', '--yes');
    assert.match((await a2a('status')).text, /Folder labels: none/);
    send(claudeFile, one, 'Stop', shop);

    const stored = () => admin.query('SELECT provider, event_type, schema_version, repository, branch FROM events WHERE received_at >= $1 ORDER BY observed_at', [since]);
    for (const deadline = Date.now() + 20_000; (await stored()).rowCount !== 4 && Date.now() < deadline; ) await new Promise((resolve) => setTimeout(resolve, 200));
    const labelled = { schema_version: 2, repository: 'Web shop', branch: 'fix/one' };
    const plain = { schema_version: 1, repository: null, branch: null };
    assert.deepEqual((await stored()).rows, [
      { provider: 'claude-code', event_type: 'session_start', ...labelled },
      { provider: 'codex', event_type: 'session_start', ...labelled },
      { provider: 'claude-code', event_type: 'session_start', ...plain },
      { provider: 'claude-code', event_type: 'agent_stop', ...plain },
    ]);
    // A session keeps the label it already sent.
    const index = await admin.query("SELECT status, repository, branch FROM session_index WHERE last_received_at >= $1 AND repository IS NOT NULL ORDER BY event_count DESC", [since]);
    assert.deepEqual(index.rows[0], { status: 'your_turn', repository: 'Web shop', branch: 'fix/one' });
    // Neither the path nor any other payload text is anywhere in the database or in the device's data folder.
    const tables = (await admin.query<{ t: string }>("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'")).rows;
    let everything = '';
    for (const { t } of tables) everything += JSON.stringify((await admin.query(`SELECT * FROM "${t}"`)).rows);
    await a2a('stop');
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) if (entry.isFile()) everything += readFileSync(join(entry.parentPath, entry.name), 'utf8');
    for (const term of ['client-acme', 'private words', 'forged']) assert.ok(!everything.includes(term), term);
    assert.equal((await a2a('remove', '--delete-data', '--yes')).code, 0);
    assert.equal(existsSync(file), false);
  });

  it('connects by approval in the browser, keeps every secret out of its output and arguments, and disconnects (D-070)', { timeout: 180_000 }, async () => {
    /** Runs `link --progress`, answers the code it shows, and returns its steps. */
    const link = (approve: boolean, ...args: string[]) =>
      new Promise<{ code: number | null; steps: Record<string, unknown>[]; text: string; args: string }>((resolve) => {
        const child = spawn(process.execPath, [join(REPO, 'reporter', 'dist', 'src', 'a2a.js'), 'link', url, '--label', 'Desk', '--progress', ...args, '--root', root], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        let text = '';
        let answered = false;
        for (const stream of [child.stdout, child.stderr]) {
          stream.on('data', (chunk: Buffer) => {
            text += chunk.toString();
            const shown = /"user_code":"([A-Z-]{9})"/.exec(text)?.[1];
            if (shown !== undefined && !answered) {
              answered = true;
              void decide(shown, approve);
            }
          });
        }
        child.on('close', (exit) => resolve({ code: exit, steps: text.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>), text, args: child.spawnargs.join(' ') }));
      });
    const state = async () => JSON.parse((await a2a('status', '--json')).text) as { mode: string; server: { credential: string; label: string; workspace: string } | null; running: boolean; agents: { provider: string; found: boolean; hooks: string; last_event_at: string | null }[] };

    const untrusted = await link(true);
    assert.deepEqual([untrusted.code, untrusted.steps], [1, [{ step: 'failed', reason: 'certificate_not_trusted' }]], 'an unknown certificate is never accepted');
    assert.match((await a2a('local-only', 'on')).text, /Local-only use: on/);
    assert.equal((await state()).mode, 'local');
    const denied = await link(false, '--ca', tls.certPath);
    assert.deepEqual([denied.code, denied.steps.at(-1)], [1, { step: 'failed', reason: 'denied' }]);
    assert.equal((await state()).mode, 'local', 'a refusal changes nothing');

    const linked = await link(true, '--ca', tls.certPath);
    assert.deepEqual([linked.code, linked.steps.at(-1)], [0, { step: 'connected', workspace: 'Team A', server: url }], linked.text);
    assert.match(String(linked.steps[0]?.['url']), /^https:\/\/localhost:\d+\/#connect=[A-Z]{4}-[A-Z]{4}$/);
    const saved = readFileSync(join(root, 'reporter', 'credential'), 'utf8');
    const secret = (JSON.parse(saved) as { secret: string }).secret;
    assert.ok(!linked.text.includes(secret) && !linked.args.includes(secret) && !/[A-Za-z0-9_-]{22,}/.test(linked.text), 'nothing secret is shown');
    assert.equal((await link(true, '--ca', tls.certPath)).steps[0]?.['reason'], 'already_connected');

    // Connected is not yet verified: that takes an event.
    assert.equal((await a2a('connect', '--no-autostart', '--yes')).code, 0);
    const configured = await state();
    assert.deepEqual([configured.mode, configured.running, configured.server?.label, configured.server?.workspace], ['team', true, 'Desk', 'Team A']);
    assert.deepEqual(configured.agents.map((a) => [a.provider, a.found, a.hooks, a.last_event_at]), [['claude-code', true, 'installed', null], ['codex', true, 'installed', null], ['antigravity', false, 'none', null]]);
    assert.deepEqual(testHooks(), [false, false, false], "the person's own agent settings are never touched");
    const command = (json(codexFile).hooks['SessionStart'] as { hooks: { command: string }[] }[])[0]?.hooks[0]?.command ?? '';
    spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { input: JSON.stringify({ session_id: randomUUID(), hook_event_name: 'SessionStart', source: 'startup' }), encoding: 'utf8', windowsHide: true });
    const verified = (await state()).agents.find((a) => a.provider === 'codex')?.last_event_at;
    assert.ok(verified != null && Date.now() - Date.parse(verified) < 60_000, 'now it is');

    assert.match((await a2a('unlink')).text, /Would disconnect[\s\S]*Nothing was changed/i);
    assert.match((await a2a('unlink', '--yes')).text, /no longer accepts this computer/);
    assert.equal((await state()).mode, 'local');
    assert.equal(existsSync(join(root, 'reporter', 'credential')), false);
    assert.equal((await admin.query('SELECT 1 FROM reporter_credentials WHERE revoked_at IS NULL AND label = $1', ['Desk'])).rowCount, 0);
    assert.equal((await a2a('remove', '--delete-data', '--yes')).code, 0);
  });

  it('leaves local-only use when it joins a server, and refuses local-only use while enrolled (D-066)', { timeout: 120_000 }, async () => {
    const flag = join(root, 'reporter', 'local-only.json');
    assert.match((await a2a('local-only', 'on')).text, /Local-only use: on/);
    assert.equal(existsSync(flag), true);
    const joined = await a2a('setup', url, await code(), '--claude', '--codex', '--user', '--ca', tls.certPath, '--keep-queued', '--yes');
    assert.equal(joined.code, 0, joined.text);
    assert.match(joined.text, /Local-only use: off/);
    assert.equal(existsSync(flag), false);
    const refused = await a2a('local-only', 'on');
    assert.equal(refused.code, 1);
    assert.match(refused.text, /reports to an A2A server/);
    assert.equal(existsSync(flag), false);
    assert.equal((await a2a('remove', '--delete-data', '--yes')).code, 0);
  });

  it('says when delivery fails because the server is down, and that events wait (D-043)', { timeout: 120_000 }, async () => {
    const done = await a2a('setup', url, await code(), '--codex', '--project', BASE, '--ca', tls.certPath, '--yes');
    assert.equal(done.code, 0, done.text);
    await app.close();
    const command = (json(join(BASE, '.codex', 'hooks.json')).hooks['SessionStart'] as { hooks: { command: string }[] }[])[0]?.hooks[0]?.command ?? '';
    const input = JSON.stringify({ session_id: randomUUID(), hook_event_name: 'SessionStart', source: 'startup' });
    const hook = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { input, encoding: 'utf8', windowsHide: true });
    assert.deepEqual([hook.status, hook.stdout], [0, '']);
    let text = '';
    for (const deadline = Date.now() + 30_000; !/Delivery: failing/.test(text) && Date.now() < deadline; ) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      text = (await a2a('status', '--project', BASE)).text;
    }
    assert.match(text, /Reporter: running; 1 events waiting/);
    assert.match(text, /Delivery: failing \(\d+ attempts in a row; seen this run: network\)\. Events wait in the queue/);
    assert.equal((await a2a('remove', '--project', BASE, '--delete-data', '--yes')).code, 0);
  });

  it('refuses unclear commands', async () => {
    for (const args of [['setup', url, 'c', '--claude', '--user', '--project', BASE], ['hooks', 'install', '--user'], ['remove', '--user'], ['start', 'x'], ['toString'], ['stop', '--yes']]) {
      assert.equal((await a2a(...args)).code, 2, args.join(' '));
    }
  });
});
