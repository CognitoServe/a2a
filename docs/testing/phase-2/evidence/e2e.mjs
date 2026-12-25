// Phase 2 end to end: real server over TLS with its own throwaway PostgreSQL, two people in separate headless Edge
// profiles, the real desktop app driven over DevTools, and synthetic agents through the installed hook command.
// Everything is isolated and removed at the end; it never opens or touches the person's own browser or data.
// The app under test is the test identity (tauri.test.conf.json), so an installed A2A is neither used nor disturbed; only
// the process started here is ever stopped.
// Usage: node e2e.mjs <A2ATest.exe> <new test folder>
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [exe, base, pictures] = process.argv.slice(2);
if (!exe || !base || existsSync(base) || !exe.endsWith('A2ATest.exe')) throw new Error('usage: node e2e.mjs <A2ATest.exe> <new folder>');
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const shots = pictures ?? join(here, '..', 'screenshots'); // a third argument keeps the committed ones
const from = (path) => import(pathToFileURL(join(repo, 'server/dist/server', path)).href);
const [{ buildApp }, { createPool }, { migrate }, { createCluster }, { createAppDatabase }, { makeCertificate }, { startFakeProvider }] = await Promise.all(
  ['src/app.js', 'src/db.js', 'src/migrate.js', 'test/support/pg-cluster.js', 'test/support/app-role.js', 'test/support/tls.js', 'test/support/fake-provider.js'].map(from),
);
const results = [];
const check = (name, ok, detail = '') => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === '' ? '' : `  [${detail}]`}`); console.log(results.at(-1)); };
/** A step that everything after it needs. */
const must = (name, ok, detail) => { check(name, ok, detail); if (!ok) throw new Error(name); };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function until(seconds, test) { for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(250)) { try { const v = await test(); if (v) return v; } catch { /* not yet */ } } return undefined; }

// ---- DevTools
class Page {
  static async open(url) { const p = new Page(); p.ws = new WebSocket(url); await new Promise((ok, no) => { p.ws.onopen = ok; p.ws.onerror = no; }); p.id = 0; p.wait = new Map(); p.ws.onmessage = (m) => { const d = JSON.parse(m.data); p.wait.get(d.id)?.(d); p.wait.delete(d.id); }; return p; }
  send(method, params = {}, sessionId) { return new Promise((ok) => { const n = ++this.id; this.wait.set(n, (d) => ok(d.result ?? { error: d.error })); this.ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) })); }); }
}
/** One tab: helpers by visible text and label, like a person. */
class Tab {
  constructor(page, session) { this.page = page; this.session = session; }
  send(m, p) { return this.page.send(m, p, this.session); }
  async js(expression) { const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'script failed'); return r.result?.value; }
  async go(url) { await this.send('Page.navigate', { url: 'about:blank' }); await sleep(150); await this.send('Page.navigate', { url }); await until(15, () => this.js("document.readyState==='complete' && !!document.querySelector('main')")); }
  text() { return this.js('document.body.innerText'); }
  sees(what, seconds = 15) { return until(seconds, async () => (await this.text()).includes(what)); }
  fill(label, value) { return until(10, () => this.js(`(()=>{const want=${JSON.stringify(label)};const l=[...document.querySelectorAll('label')].find(x=>x.innerText.trim().startsWith(want));const i=l&&(l.querySelector('input,select')||document.getElementById(l.htmlFor));if(!i)return false;const p=i.tagName==='SELECT'?HTMLSelectElement:HTMLInputElement;Object.getOwnPropertyDescriptor(p.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event(i.tagName==='SELECT'?'change':'input',{bubbles:true}));return true})()`)); }
  click(name) { return until(10, () => this.js(`(()=>{const want=${JSON.stringify(name)};const b=[...document.querySelectorAll('button,a,summary')].find(x=>x.offsetParent!==null&&!x.disabled&&(x.innerText.trim()===want||x.getAttribute('aria-label')===want));if(!b)return false;b.click();return true})()`)); }
  async shot(name) { await sleep(400); const r = await this.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(shots, name), Buffer.from(r.data, 'base64')); }
}

// ---- server
mkdirSync(base, { recursive: true });
const tls = makeCertificate(base);
const spki = spawnSync('openssl', ['x509', '-in', tls.certPath, '-pubkey', '-noout'], { encoding: 'utf8' }).stdout;
const { createHash, X509Certificate } = await import('node:crypto');
const pin = createHash('sha256').update(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
void spki;
const [cluster, provider] = await Promise.all([createCluster(), startFakeProvider()]);
const { url: databaseUrl } = await createAppDatabase(cluster);
const mail = [];
let app;
let port = 0;
async function startServer() {
  const pool = createPool(databaseUrl);
  await migrate(pool);
  const web = { dashboardDir: join(repo, 'dashboard/dist'), publicUrl: `https://localhost:${port || 1}`, signup: 'open', sendMail: async (m) => void mail.push(m), oauth: { google: { clientId: 'test', clientSecret: 'test-secret', endpoints: provider.google }, github: { clientId: 'test', clientSecret: 'test-secret', endpoints: provider.github } } };
  app = buildApp({ devToken: undefined, pool, transport: { kind: 'tls', cert: tls.cert, key: tls.key }, web });
  await app.listen({ host: '127.0.0.1', port });
  if (port === 0) { port = app.server.address().port; await app.close(); await startServer(); }
}
await startServer();
const site = `https://localhost:${port}`;
const mailTo = (address) => until(10, () => mail.find((m) => m.to === address && !m.used && (m.used = true)));
const linkIn = (m) => /https:\S+#[a-z]+=[\w-]+/.exec(m.text)[0];

// ---- browsers: one headless Edge, one isolated context per person
const edgePort = 9400 + Math.floor(Math.random() * 400);
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', `--remote-debugging-port=${edgePort}`, `--user-data-dir=${join(base, 'edge')}`, '--no-first-run', '--disable-extensions', '--hide-scrollbars', `--ignore-certificate-errors-spki-list=${pin}`, 'about:blank'], { stdio: 'ignore' });
const version = await until(20, async () => (await fetch(`http://127.0.0.1:${edgePort}/json/version`)).json());
const browser = await Page.open(version.webSocketDebuggerUrl);
async function person(width = 1280, height = 860) {
  const { browserContextId } = await browser.send('Target.createBrowserContext');
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const tab = new Tab(browser, sessionId);
  await tab.send('Page.enable'); await tab.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  return tab;
}

// ---- the desktop app
const root = join(base, 'root');
for (const d of ['claude', 'codex']) mkdirSync(join(base, d));
const env = { ...process.env, A2A_DESKTOP_ROOT: root, A2A_DESKTOP_NO_BROWSER: '1', CLAUDE_CONFIG_DIR: join(base, 'claude'), CODEX_HOME: join(base, 'codex'), A2A_ANTIGRAVITY_DIR: join(base, 'antigravity'), NODE_EXTRA_CA_CERTS: tls.certPath, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9333', WEBVIEW2_USER_DATA_FOLDER: join(base, 'webview'), PATH: `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}` };
const runtime = join(dirname(exe), 'runtime');
const cli = (...args) => spawnSync(join(runtime, 'node/node.exe'), [join(runtime, 'reporter/dist/src/a2a.js'), ...args, '--root', root], { env, encoding: 'utf8', windowsHide: true }).stdout ?? '';
const status = () => JSON.parse(cli('status', '--json').trim().split('\n').at(-1));
let desktop;
let appPid;
async function openApp() {
  const started = spawn(exe, [], { env, stdio: 'ignore', detached: true });
  started.unref();
  appPid = started.pid;
  const target = await until(40, async () => (await (await fetch('http://127.0.0.1:9333/json')).json()).find((t) => t.type === 'page' && t.url.includes('tauri')));
  desktop = new Tab(await Page.open(target.webSocketDebuggerUrl));
  await until(20, () => desktop.js("!!document.querySelector('section:not([hidden])')"));
}
const killApp = async () => { if (appPid !== undefined) spawnSync('taskkill', ['/PID', String(appPid), '/T', '/F'], { stdio: 'ignore' }); appPid = undefined; await sleep(1500); };
/** Runs an agent's hook events through the command that A2A installed in its settings. */
function agent(provider, events) {
  const session = randomUUID();
  const hook = join(runtime, 'reporter/dist/src/hook.js');
  for (const e of events) spawnSync(join(runtime, 'node/node.exe'), [hook, '--root', root, ...(provider === 'codex' ? ['--provider', 'codex'] : [])], { env, input: JSON.stringify({ session_id: session, cwd: 'D:\\demo\\shop', transcript_path: '', ...e }), windowsHide: true, timeout: 20000 });
  return session;
}
const SECRET = 'E2E-PRIVATE-PROMPT-7731';

let failed;
try {
  // 1. Ada creates an account by email.
  const ada = await person();
  await ada.go(site);
  check('the sign-in page offers Google, GitHub and an account', (await ada.sees('Continue with Google')) && (await ada.text()).includes('Continue with GitHub'));
  await ada.shot('P01-sign-in.png');
  await ada.click('Create an account'); await ada.fill('Email', 'ada@example.com'); await ada.click('Email me a link');
  check('registration answers with "check your email"', await ada.sees('Check your email'));
  await ada.go(linkIn(await mailTo('ada@example.com')));
  await ada.fill('Your name', 'Ada Example'); await ada.fill('Password', 'violet-harbour-93-lamp');
  await ada.shot('P02-finish-sign-up.png');
  await ada.click('Create account');
  check('the mailed link creates the account and signs in', await ada.sees('Create your workspace'));
  check('the token is gone from the address', !(await ada.js('location.href')).includes('register='));
  await ada.fill('Workspace name', 'Example Studio'); await ada.shot('P03-first-workspace.png'); await ada.click('Create workspace');
  must('the first workspace opens the dashboard', await ada.sees('Example Studio') && await ada.sees('Overview'));

  // 2. Session persistence, logout and login.
  await ada.go(site);
  check('the sign-in survives a reload', await ada.sees('Overview'));
  await ada.click('Sign out');
  check('signing out returns to sign-in', await ada.sees('Sign in to A2A'));
  await ada.go(site);
  check('and stays signed out', await ada.sees('Sign in to A2A'));
  await ada.fill('Email or login', 'ada@example.com'); await ada.fill('Password', 'wrong-password-000'); await ada.click('Sign in');
  check('a wrong password is refused in words', await ada.sees('Wrong name, email or password'));
  await ada.fill('Password', 'violet-harbour-93-lamp'); await ada.click('Sign in');
  check('the right one signs in', await ada.sees('Overview'));

  // 3. First-run onboarding in the desktop app.
  await openApp();
  must('first run starts at the welcome page', await desktop.sees('It only watches.', 20));
  await desktop.shot('D01-welcome.png');
  await desktop.click('Get started');
  await desktop.sees('How do you want to use A2A?'); await desktop.shot('D02-where.png');
  await desktop.fill('Address of your A2A server', 'https://localhost:1'); await desktop.click('Continue in the browser');
  check('an unreachable server is explained', await desktop.sees('cannot be reached', 40));
  await desktop.fill('Address of your A2A server', `localhost:${port}`); await desktop.fill('Name for this computer', 'Ada laptop'); await desktop.click('Continue in the browser');
  must('the app shows a code to compare', await desktop.sees('Approve this computer in your browser', 40));
  const code = await desktop.js("document.getElementById('code').textContent");
  await desktop.shot('D03-approve-code.png');
  const page = await desktop.js("document.getElementById('approve-url').textContent");
  check('the approval address is on the server that was entered', page === `${site}/#connect=${code}`, page);
  await ada.go(page);
  must('the browser shows the same code and computer', (await ada.sees(code)) && (await ada.text()).includes('Ada laptop'));
  await ada.shot('P04-approve-computer.png');
  await ada.click('Approve');
  check('approval sends the person back to the app', await ada.sees('Go back to the A2A app'));
  must('the app continues by itself', await desktop.sees('Connect your agents', 40));
  await desktop.shot('D04-agents.png');
  check('no hook exists before consent', !existsSync(join(base, 'claude/settings.json')) && !existsSync(join(base, 'codex/hooks.json')));
  check('private history is not ticked by default', (await desktop.js("document.getElementById('personal').checked")) === false);

  // 4. Interrupted onboarding resumes.
  await killApp(); await openApp();
  must('after a restart setup resumes at the agents, not at the beginning', await desktop.sees('Connect your agents', 30));
  check('nothing was turned on meanwhile', status().personal === false && status().agents.every((a) => a.hooks === 'none'));
  await desktop.js("document.getElementById('personal').click(); document.getElementById('autostart-first').checked && document.getElementById('autostart-first').click()");
  await desktop.click('Agree and connect');
  must('agents are connected after consent', await desktop.sees('Check that it works', 120), await desktop.text());
  check('configured is not shown as working', (await desktop.text()).includes('Set up, not heard from yet') && !(await desktop.text()).includes('Reporting'));
  await desktop.shot('D05-check-waiting.png');
  await until(40, () => cli('personal', 'status').includes('Recording. '));
  const claude = [{ hook_event_name: 'SessionStart', source: 'startup' }, { hook_event_name: 'UserPromptSubmit', prompt: `${SECRET}: add tests` }, { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: `D:\\${SECRET}.ts` } }];
  agent('claude-code', claude);
  check('a real event turns Claude Code to Reporting; Codex still waits for its approval', await until(30, async () => { const t = await desktop.text(); return t.includes('Reporting') && t.includes('Set up, not heard from yet'); }));
  await desktop.shot('D06-check-verified.png');
  await desktop.click('Finish, I will check later');
  must('the home page shows the team', await desktop.sees('Example Studio', 20));
  await desktop.shot('D07-home.png');
  await desktop.js("localStorage.clear(); location.reload()"); await sleep(1500);
  check('someone set up by an earlier version goes straight to the home page', await desktop.sees('Example Studio', 20) && !(await desktop.text()).includes('Get started'));

  // 5. Bob is invited by email and signs up with Google.
  await ada.go(site); await ada.sees('Overview'); await ada.click('Settings');
  await ada.fill('Or invite by email', 'bob@example.com'); await ada.click('Send');
  check('an invitation is sent by email', await ada.sees('Invitation sent to bob@example.com'));
  await ada.js("document.querySelector('section[aria-label=\"Invitations\"]').scrollIntoView()"); await ada.shot('P05-invitations.png');
  const invite = linkIn(await mailTo('bob@example.com'));
  const mallory = await person();
  provider.visitor = { id: 66, email: 'mallory@example.com', name: 'Mallory' };
  await mallory.go(invite); await mallory.click('Continue with GitHub');
  check('someone else with the link sees where it leads', await mallory.sees('Join “Example Studio” on A2A', 20));
  await mallory.click('Join');
  check('but cannot use an invitation for another address', await mallory.sees('This invitation is for another email address'));
  provider.visitor = { id: 7, email: 'bob@example.com', name: 'Bob Example' };
  const bob = await person();
  await bob.go(invite);
  check('an invited person is told why to sign in', await bob.sees('to accept the invitation'));
  await bob.click('Continue with Google');
  check('after Google the invitation goes on', await bob.sees('Join “Example Studio” on A2A', 20));
  await bob.shot('P06-join.png'); await bob.click('Join');
  must('Bob is in the workspace', await bob.sees('Overview'));

  // 6. Live collaboration and roles.
  await bob.click('Team');
  const row = (who) => bob.js(`document.querySelector('li[aria-label=${JSON.stringify(who)}]')?.innerText ?? ''`);
  check('Bob sees that Ada is connected and working', await until(20, async () => { const t = await row('Ada Example'); return t.includes('Connected') && t.includes('Claude Code: 1 session') && t.includes('1 working'); }), await row('Ada Example'));
  await bob.shot('P07-team.png');
  agent('codex', [{ hook_event_name: 'SessionStart', source: 'startup' }]);
  check('a new agent of Ada appears without a reload', await until(30, async () => (await row('Ada Example')).includes('Codex: 1 session')), await row('Ada Example'));
  await bob.click('Settings'); await bob.sees('What you share with');
  const settings = await bob.text();
  check('a member gets no management controls', !/Invite people|Delete workspace/i.test(settings));
  await bob.click('Overview');

  // 7. Privacy: nothing of the conversation reached the server.
  const dump = spawnSync('pg_dump', ['--data-only', cluster.url(new URL(databaseUrl).pathname.slice(1))], { encoding: 'utf8', maxBuffer: 1 << 28 });
  check('the database holds the activity but nothing of the prompt, file or folder', dump.status === 0 && dump.stdout.includes('tool_use_start') && !dump.stdout.includes(SECRET) && !dump.stdout.includes('demo'), dump.stderr);
  check('nor any raw secret or password', !dump.stdout.includes('violet-harbour') && !dump.stdout.includes(JSON.parse(readFileSync(join(root, 'reporter/credential'), 'utf8')).secret));
  await bob.click('Live agents'); await sleep(1500);
  check('and Bob\'s pages do not show it', !(await bob.text()).includes(SECRET));
  await bob.shot('P08-live.png');

  // 8. Ada stops sharing.
  await ada.fill('Share with Example Studio', 'nothing'); await sleep(800);
  await bob.click('Team');
  check('when Ada shares nothing, Bob sees only her name', await until(20, async () => (await row('Ada Example')).includes('Does not share')));
  await ada.fill('Share with Example Studio', 'status_only'); await sleep(500);
  await ada.go(site); await ada.sees('Overview'); await ada.click('Settings'); await ada.sees('What you share with'); await ada.shot('P09-settings.png');

  // 9. A second workspace is separate.
  await mallory.click('Not now'); await mallory.fill('Workspace name', 'Mallory Inc'); await mallory.click('Create workspace'); await mallory.sees('Overview');
  await mallory.click('Live agents'); await sleep(1000);
  const refs = await ada.js("fetch('/api/v1/sessions').then(r=>r.json()).then(j=>j.sessions.map(s=>s.session_ref))");
  const teamId = await ada.js("fetch('/api/v1/auth/me').then(r=>r.json()).then(j=>j.teams[0].team_id)");
  const foreign = await mallory.js(`Promise.all(['/api/v1/sessions/${refs[0]}','/api/v1/sessions/${refs[0]}/events','/api/v1/sessions?team_id=${teamId}','/api/v1/teams/${teamId}/people','/api/v1/teams/${teamId}/members'].map(u=>fetch(u).then(r=>r.status)))`);
  check('another workspace cannot read any of it', refs.length === 2 && foreign.every((s) => s === 404), JSON.stringify(foreign));

  // 10. Offline and recovery.
  await app.close();
  await desktop.js('refresh()');
  agent('claude-code', claude);
  check('while the server is away personal history goes on', await until(30, () => /Recording\. 2 conversations/.test(cli('personal', 'status')) || /Recording\. 3 conversations/.test(cli('personal', 'status'))), cli('personal', 'status'));
  check('and the app says that events wait', await until(90, async () => { await desktop.js('refresh()'); return (await desktop.text()).includes('cannot be reached right now'); }), JSON.stringify(status()));
  await desktop.shot('D08-offline.png');
  await ada.go('about:blank');
  await startServer();
  check('they arrive when it is back, without help', await until(120, () => status().waiting === 0 && status().delivery_failures === 0), JSON.stringify(status()));
  await ada.go(site); await ada.sees('Overview');
  const after = await ada.js("fetch('/api/v1/sessions').then(r=>r.json()).then(j=>j.sessions.length)");
  check('nothing was lost and the browser session survived the restart', after === 3, String(after));

  // 11. Revocation and reconnection.
  await ada.click('Settings'); await ada.click('Revoke Ada laptop'); await ada.sees('revoked');
  agent('claude-code', claude);
  check('a revoked computer is told in the app, with a way back', await until(90, async () => { await desktop.js('refresh()'); return (await desktop.text()).includes('no longer accepts this computer'); }), JSON.stringify(status()));
  await desktop.shot('D09-revoked.png');
  await desktop.click('Connect again'); await sleep(500); await desktop.click('Continue in the browser');
  await desktop.sees('Approve this computer in your browser', 40);
  await ada.go(await desktop.js("document.getElementById('approve-url').textContent")); await ada.sees('Ada Example'); await ada.click('Refuse');
  check('refusing in the browser connects nothing', await desktop.sees('was refused in the browser', 40));
  await desktop.click('Continue in the browser'); await desktop.sees('Approve this computer in your browser', 40);
  await ada.go(await desktop.js("document.getElementById('approve-url').textContent")); await ada.click('Approve');
  check('approving again reconnects without repeating setup', await until(60, async () => { await desktop.js('refresh()'); return (await desktop.text()).includes('Connected to “Example Studio”') && !(await desktop.text()).includes('no longer accepts'); }), await desktop.text());

  // 12. Disconnecting keeps personal history.
  await desktop.click('Disconnect this computer'); await sleep(300); await desktop.click('Disconnect this computer');
  check('disconnecting goes back to this computer only', await desktop.sees('On this computer only', 60));
  check('and keeps the personal history', /Recording\. \d+ conversations/.test(cli('personal', 'status')) && existsSync(join(root, 'personal/history.db')));
  const log = cluster.logText();
  check('no secret in the database log', !log.includes(SECRET) && !log.includes('violet-harbour'));
} catch (error) {
  failed = error;
  results.push(`FAIL  stopped: ${error.message}`); console.log(error);
} finally {
  await killApp();
  cli('stop');
  const real = spawnSync('powershell.exe', ['-NoProfile', '-Command', "(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').'A2A Test'"], { encoding: 'utf8' }).stdout.trim();
  check('no sign-in entry was left behind', real === '', real);
  edge.kill(); await app?.close().catch(() => {}); await provider.close(); await cluster.destroy();
  writeFileSync(join(here, 'e2e-results.txt'), `${results.join('\n')}\n${results.filter((r) => r.startsWith('PASS')).length} of ${results.length} pass\n`);
  console.log(`${results.filter((r) => r.startsWith('PASS')).length} of ${results.length} pass`);
  await sleep(1000); try { rmSync(join(base, 'edge'), { recursive: true, force: true, maxRetries: 5 }); } catch { /* left in the test folder */ }
}
process.exit(failed || results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
