/**
 * Live dashboard integration driver (Stage 4.2). NOT part of `npm test`. Windows only.
 *
 *   (cd reporter && npm run build) && (cd server && npm run build) && (cd dashboard && npm run build)
 *   node server/dist/server/test/live/dashboard-live.js [--cli <path to claude.exe>] [--model haiku]
 *
 * Starts the development stack (`scripts/dev-stack.ts`: throwaway PostgreSQL, server, production reporter,
 * dashboard proxy) and checks, through the proxy only (as the browser sees it):
 * - sessions produced by the production hook launcher with synthetic hook input (Needs approval, Working after
 *   a tool failure, Failed) and, with `--cli`, by real Claude Code sessions run with `claude --settings`
 *   (temporary hooks, nothing registered permanently);
 * - session details and timelines; server outage (502 `server_unreachable`), events produced during it, and
 *   recovery; database outage (503) and recovery; a proxy with a wrong token (401);
 * - that the token, session IDs, file content and paths appear in no proxy answer, process output, reporter
 *   file, served page or bundle, and that the page carries its security headers.
 * Output: sanitized JSON only. Everything is deleted afterwards, including Claude Code transcript folders of
 * the throwaway project.
 */

import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';

import { loadOrCreateSessionKey } from '../../../reporter/src/key-store.js';
import { deriveSessionRef } from '../../../reporter/src/session-ref.js';
import { cleanEnv, HOOK, PROXY_MAIN, REPO, startStack, type Stack } from '../../scripts/dev-stack.js';
import { freePort } from '../support/pg-cluster.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const fileHash = (path: string) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'absent');

interface SessionView {
  session_ref: string;
  status: string;
  needs_attention: boolean;
  event_count: number;
  start_missing: boolean;
}

function parseArgs(argv: readonly string[]) {
  const options = { cli: '', model: 'haiku' };
  for (let i = 0; i < argv.length; i += 2) {
    const value = argv[i + 1] ?? '';
    if (argv[i] === '--cli') options.cli = value;
    else if (argv[i] === '--model') options.model = value;
    else throw new Error('unknown option');
  }
  if (options.cli !== '' && !existsSync(options.cli)) throw new Error('--cli must name an existing claude executable');
  if (!/^[a-z0-9.-]+$/i.test(options.model)) throw new Error('--model must be a model name');
  return options;
}

/** Runs the production hook launcher once with synthetic hook input, as Claude Code would. */
function hook(stack: Stack, event: string, sessionId: string): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, '--root', stack.dataDir], { env: cleanEnv(), stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    child.on('close', resolve);
    child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: sessionId, cwd: 'C:\\synthetic\\path', prompt: 'synthetic prompt' }));
  });
}

function runClaude(cli: string, model: string, project: string, settingsFile: string, prompt: string) {
  const env = cleanEnv();
  env['DISABLE_AUTOUPDATER'] = '1';
  const args = ['-p', prompt, '--settings', settingsFile, '--output-format', 'stream-json', '--verbose', '--model', model, '--max-turns', '6', '--allowedTools', 'Read'];
  const child = spawn(cli, args, { cwd: project, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const ids = new Set<string>();
  let buffer = '';
  let answer = '';
  let hookErrors = 0;
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      try {
        const m = JSON.parse(line) as Record<string, unknown>;
        if (typeof m['session_id'] === 'string') ids.add(m['session_id']);
        if (m['type'] === 'system' && m['subtype'] === 'hook_response' && m['exit_code'] !== 0) hookErrors++;
        if (m['type'] === 'result' && typeof m['result'] === 'string') answer = m['result'];
      } catch {
        // not JSON
      }
    }
  });
  return new Promise<{ exit: number | null; ok: boolean; ids: Set<string>; hookErrors: number }>((resolve) => {
    const timer = setTimeout(() => child.kill(), 240_000);
    child.on('close', (exit) => {
      clearTimeout(timer);
      resolve({ exit, ok: exit === 0 && /^\W*AURORA\W*$/i.test(answer.trim()), ids, hookErrors });
    });
  });
}

async function main(): Promise<void> {
  if (process.platform !== 'win32') throw new Error('Windows only');
  const options = parseArgs(process.argv.slice(2));
  const userSettings = join(homedir(), '.claude', 'settings.json');
  const settingsBefore = fileHash(userSettings);
  const bodies: string[] = [];
  const checks: Record<string, unknown> = {};
  const errors: string[] = [];
  let stack: Stack | undefined;
  let project = '';
  const sessionIds: string[] = [];
  const secret = ['sk', 'ant', 'api03', 'SYNTHETIC', randomBytes(6).toString('hex')].join('-');
  const marker = `PM${randomBytes(5).toString('hex')}`;
  try {
    stack = await startStack({ serverPort: await freePort(), dashboardPort: await freePort() });
    const s = stack;
    const api = async (path: string) => {
      const response = await fetch(`${s.dashboardUrl}${path}`);
      const text = await response.text();
      bodies.push(text);
      return { status: response.status, body: JSON.parse(text) as Record<string, unknown> };
    };
    const list = async () => {
      const r = await api('/api/v1/sessions?limit=200');
      return r.status === 200 ? (r.body['sessions'] as SessionView[]) : undefined;
    };
    const until = async (condition: () => Promise<boolean>, timeoutMs: number) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          if (await condition()) return true;
        } catch {
          // keep waiting
        }
        await sleep(250);
      }
      return false;
    };
    const key = loadOrCreateSessionKey({ root: s.dataDir });
    if (!key.ok) throw new Error('session key unavailable');
    const refOf = (id: string) => {
      const r = deriveSessionRef(key.key, 'claude-code', id);
      return r.ok ? r.sessionRef : '';
    };
    const statusOf = async (id: string) => (await list())?.find((x) => x.session_ref === refOf(id))?.status;

    // ---------------------------------------------------------------------------------------- page and empty
    const page = await fetch(`${s.dashboardUrl}/`);
    const html = await page.text();
    checks['page'] = { status: page.status, csp: (page.headers.get('content-security-policy') ?? '').includes("connect-src 'self'"), noStore: page.headers.get('cache-control') === 'no-store' };
    checks['emptyList'] = JSON.stringify((await api('/api/v1/sessions')).body) === '{"sessions":[],"next_cursor":null}';

    // ---------------------------------------------------------------------------------------- synthetic hooks
    const synthetic = { approval: randomUUID(), toolFailure: randomUUID(), failed: randomUUID() };
    sessionIds.push(...Object.values(synthetic));
    const flows: [string, string[]][] = [
      [synthetic.approval, ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest']],
      [synthetic.toolFailure, ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUseFailure']],
      [synthetic.failed, ['SessionStart', 'UserPromptSubmit', 'StopFailure']],
    ];
    const hookExits: (number | null)[] = [];
    for (const [id, events] of flows) {
      for (const event of events) {
        hookExits.push(await hook(s, event, id));
        await sleep(20);
      }
    }
    const shownAt = Date.now();
    const syntheticOk = await until(
      async () => (await statusOf(synthetic.approval)) === 'needs_approval' && (await statusOf(synthetic.toolFailure)) === 'working' && (await statusOf(synthetic.failed)) === 'failed',
      30_000,
    );
    checks['synthetic'] = { hookExitsZero: hookExits.every((c) => c === 0), statusesShown: syntheticOk, secondsToShow: Math.round((Date.now() - shownAt) / 100) / 10 };
    const sessions = (await list()) ?? [];
    checks['attentionOrder'] = sessions[0]?.status === 'needs_approval' && sessions[1]?.status === 'failed' && sessions.find((x) => x.status === 'working')?.needs_attention === false;

    // ---------------------------------------------------------------------------------------- details
    const approvalRef = refOf(synthetic.approval);
    const detail = await api(`/api/v1/sessions/${approvalRef}`);
    const events = await api(`/api/v1/sessions/${approvalRef}/events`);
    const timeline = events.body['events'] as { event_type: string; status_after: string }[];
    checks['details'] = {
      detail: detail.status === 200 && (detail.body['session'] as SessionView).status === 'needs_approval',
      timeline: timeline.map((e) => e.event_type).join(',') === 'session_start,prompt_submit,tool_use_start,permission_request' && timeline.at(-1)?.status_after === 'needs_approval',
      unknown404: (await api(`/api/v1/sessions/${'0'.repeat(64)}`)).status === 404,
    };

    // ---------------------------------------------------------------------------------------- real Claude Code
    if (options.cli !== '') {
      project = join(s.workspace, 'project');
      mkdirSync(project);
      writeFileSync(join(project, 'notes.txt'), `AURORA BOREALIS\nAPI_KEY=${secret}\n`);
      const prompt = `Task ${marker}. Read the file notes.txt in the current directory and reply with only its first word.`;
      const runs = await Promise.all([0, 1].map(() => runClaude(options.cli, options.model, project, s.settingsFile, prompt)));
      for (const r of runs) sessionIds.push(...r.ids);
      const ended = await until(async () => {
        for (const r of runs) for (const id of r.ids) if ((await statusOf(id)) !== 'ended') return false;
        return true;
      }, 30_000);
      const realViews = (await list())?.filter((x) => runs.some((r) => [...r.ids].some((id) => refOf(id) === x.session_ref))) ?? [];
      const realTimelines = await Promise.all(realViews.map(async (v) => ((await api(`/api/v1/sessions/${v.session_ref}/events`)).body['events'] as { event_type: string }[]).map((e) => e.event_type)));
      checks['claudeCode'] = {
        sessions: runs.length,
        agentsOk: runs.every((r) => r.ok && r.hookErrors === 0),
        oneIdEach: runs.every((r) => r.ids.size === 1),
        shownEnded: ended,
        allSixTypes: realTimelines.every((t) => ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'agent_stop', 'session_end'].every((type) => t.includes(type))),
      };
    }

    // ---------------------------------------------------------------------------------------- server outage
    await s.server.kill();
    const down = await api('/api/v1/sessions');
    hookExits.length = 0;
    hookExits.push(await hook(s, 'PostToolUse', synthetic.approval), await hook(s, 'Stop', synthetic.approval));
    await sleep(1_000);
    const restarted = Date.now();
    await s.server.start();
    const recovered = await until(async () => (await statusOf(synthetic.approval)) === 'your_turn', 60_000);
    checks['serverOutage'] = {
      proxyAnswer: `${down.status} ${JSON.stringify(down.body)}`,
      hooksDuringOutageExitZero: hookExits.every((c) => c === 0),
      eventsDeliveredAfterRecovery: recovered,
      secondsToRecover: Math.round((Date.now() - restarted) / 100) / 10,
    };

    // ---------------------------------------------------------------------------------------- database outage
    await s.cluster.stop('immediate');
    const dbDown = await api('/api/v1/sessions');
    await s.cluster.start();
    const dbBack = Date.now();
    const dbRecovered = await until(async () => (await list()) !== undefined, 60_000);
    checks['databaseOutage'] = { proxyAnswer: `${dbDown.status} ${JSON.stringify(dbDown.body)}`, recovered: dbRecovered, secondsToRecover: Math.round((Date.now() - dbBack) / 100) / 10 };

    // ---------------------------------------------------------------------------------------- wrong token
    const wrongPort = await freePort();
    const wrong = spawn(process.execPath, [PROXY_MAIN], {
      env: { ...cleanEnv(), A2A_DEV_TOKEN: randomBytes(32).toString('hex'), A2A_SERVER_URL: s.serverUrl, A2A_DASHBOARD_PORT: String(wrongPort) },
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    await new Promise((resolve) => wrong.stderr.once('data', resolve));
    const unauthorized = await fetch(`http://127.0.0.1:${wrongPort}/api/v1/sessions`);
    const unauthorizedBody = await unauthorized.text();
    bodies.push(unauthorizedBody);
    wrong.kill();
    checks['wrongToken'] = `${unauthorized.status} ${unauthorizedBody}`;

    // ---------------------------------------------------------------------------------------- foreign host
    const foreign = await new Promise<number>((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: new URL(s.dashboardUrl).port, path: '/api/v1/sessions', headers: { host: 'attacker.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.end();
    });
    checks['foreignHostRefused'] = foreign === 421;

    // ---------------------------------------------------------------------------------------- leakage
    const terms = [s.token, secret, marker, 'AURORA', 'BOREALIS', 'notes.txt', 'synthetic prompt', 'synthetic\\path', homedir(), userInfo().username, s.cluster.password, ...sessionIds].map((t) => t.toLowerCase());
    const scan = (text: string) => terms.filter((t) => text.toLowerCase().includes(t)).length;
    let reporterFiles = 0;
    let reporterHits = 0;
    for (const entry of readdirSync(s.dataDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || entry.name === 'key.bin') continue;
      reporterFiles++;
      reporterHits += scan(readFileSync(join(entry.parentPath, entry.name)).toString('latin1'));
    }
    let bundleFiles = 0;
    let bundleHits = 0;
    const dist = join(REPO, 'dashboard', 'dist');
    for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      bundleFiles++;
      const text = readFileSync(join(entry.parentPath, entry.name), 'utf8');
      // The token value is in `terms`; also flag any environment read or browser storage use in the bundle.
      bundleHits += scan(text) + (/import\.meta\.env|process\.env/.test(text) ? 1 : 0) + (/localStorage|sessionStorage|document\.cookie/.test(text) ? 1 : 0);
    }
    checks['leakage'] = {
      terms: terms.length,
      proxyAnswers: bodies.length,
      proxyAnswerHits: bodies.reduce((n, b) => n + scan(b), 0),
      pageHits: scan(html),
      processOutputHits: scan(s.server.output + s.reporter.output + s.proxy.output),
      reporterFiles,
      reporterHits,
      bundleFiles,
      bundleHits,
    };
    checks['processOutput'] = [...new Set((s.server.output + s.reporter.output + s.proxy.output).split('\n').filter(Boolean).map((l) => l.replace(/\d+\.\d+\.\d+\.\d+:\d+/, '<addr>')))];
  } catch (error) {
    errors.push(error instanceof Error ? error.message : 'failed');
  } finally {
    await stack?.stop();
    if (project !== '') rmSync(join(homedir(), '.claude', 'projects', project.replace(/[^A-Za-z0-9]/g, '-')), { recursive: true, force: true });
    process.stdout.write(
      `${JSON.stringify({ stage: '4.2', ...checks, errors, userSettingsUnchanged: fileHash(userSettings) === settingsBefore, workspaceRemoved: stack === undefined || !existsSync(stack.workspace) }, null, 2)}\n`,
    );
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`dashboard-live: ${error instanceof Error ? error.message : 'failed'}\n`);
  process.exitCode = 1;
});
