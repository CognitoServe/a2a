// The one dashboard in the installed app (D-094): every page of the sidebar, live changes, token usage, stopping and starting.
// Test build, own folders and invented data only. PATH holds Windows alone, so there is no Docker, Node.js or server.
//   node installed.mjs <test installer> <new folder> [pictures folder]
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { seed } from './demo.mjs';

const [setup, folder, pictures] = process.argv.slice(2).map((p) => resolve(p));
if (!basename(setup).startsWith('A2A Test_') || existsSync(folder)) throw new Error('needs the test installer and a new folder');
const own = { A2A_DESKTOP_ROOT: join(folder, 'a2a'), CLAUDE_CONFIG_DIR: join(folder, 'claude'), CODEX_HOME: join(folder, 'codex'), A2A_ANTIGRAVITY_DIR: join(folder, 'antigravity') };
for (const d of Object.values(own)) mkdirSync(d, { recursive: true });
if (pictures) mkdirSync(pictures, { recursive: true });
const windows = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot};${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`;
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'path')), ...own, PATH: windows, A2A_DESKTOP_NO_BROWSER: '1', WEBVIEW2_USER_DATA_FOLDER: join(folder, 'web'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9347' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let failed = 0;
let last = performance.now();
const check = (name, ok, more = '') => { const now = performance.now(); console.log(`${ok ? 'ok  ' : 'FAIL'} ${((now - last) / 1000).toFixed(1).padStart(5)} s  ${name} ${more}`); last = now; if (!ok) failed++; };

const program = join(folder, 'program'); spawnSync(setup, ['/S', `/D=${program}`], { env, windowsVerbatimArguments: true });
const exe = join(program, 'A2ATest.exe'); const node = join(program, 'runtime/node/node.exe'); const dist = join(program, 'runtime/reporter/dist/src');
const cli = (...a) => spawnSync(node, [join(dist, 'a2a.js'), ...a, '--root', own.A2A_DESKTOP_ROOT], { env, encoding: 'utf8' }).stdout.trim();
const hook = (event) => { const r = spawnSync(node, [join(dist, 'hook.js'), '--root', own.A2A_DESKTOP_ROOT], { env, encoding: 'utf8', input: JSON.stringify({ cwd: 'D:\\demo\\web-shop', transcript_path: '', ...event }) }); return r.status === 0 && r.stdout === ''; };

const targets = () => fetch('http://127.0.0.1:9347/json').then((r) => r.json()).then((l) => l.filter((x) => x.type === 'page')).catch(() => []);
let page; const errors = [];
async function attach() {
  let found; for (let i = 0; i < 100 && !found; i++) { [found] = await targets(); if (!found) await sleep(200); }
  const ws = new WebSocket(found.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r)); let n = 0; const wait = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) wait.get(d.id)?.(d.result); else if (d.method === 'Runtime.exceptionThrown') errors.push(String(d.params.exceptionDetails.exception?.description).slice(0, 200)); };
  const send = (method, params = {}) => new Promise((r) => { wait.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Runtime.enable'); const run = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value;
  const until = async (expression, seconds = 40) => { for (let i = 0; i < seconds * 10; i++) { if (await run(`(() => { try { return Boolean(${expression}) } catch { return false } })()`)) return true; await sleep(100); } return false; };
  page = { send, run, until, shot: async (name) => { if (pictures) writeFileSync(join(pictures, name + '.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); } };
}
const text = `document.getElementById('detail').innerText`; const at = (url) => `location.href.startsWith('${url}')`;
const go = async (id) => { await page.run(`document.getElementById('nav-${id}').click()`); await page.until(`document.getElementById('nav-${id}').classList.contains('on') && ${text} !== 'Loading…'`); await sleep(150); };
const press = (label) => page.run(`[...document.querySelectorAll('#detail button, dialog button')].find((b) => b.textContent === ${JSON.stringify(label)})?.click()`);

// ---------- setup, without a team, ends in the dashboard
let app = spawn(exe, [], { env, stdio: 'ignore' }); await attach();
await page.until(`!document.getElementById('s-welcome').hidden`); check('setup offers no team', !(await page.run(`/team/i.test(document.body.innerText)`))); await page.shot('setup-1');
await page.run(`document.getElementById('welcome-next').click()`); check('setup goes straight to the agents', await page.until(`!document.getElementById('s-agents').hidden`));
await page.run(`for (const i of document.querySelectorAll('#agent-choices input')) { i.disabled = false; i.checked = i.value === 'claude-code'; } document.getElementById('personal').click(); document.getElementById('usage-first').click(); document.getElementById('autostart-first').checked = false`); await page.shot('setup-2');
await page.run(`document.getElementById('agents-next').click()`); await page.until(`!document.getElementById('s-check').hidden`, 60); const first = randomUUID(); const quiet = hook({ session_id: first, hook_event_name: 'UserPromptSubmit', prompt: 'Show the order date on the invoice.' });
await page.run(`document.getElementById('check-done').click()`); check('then the dashboard opens in the same window', (await page.until(at('http://127.0.0.1:'))) && (await page.until(`${text}.includes('order date')`))); check('hooks stay silent', quiet);

// ---------- a history to look at
app.kill(); cli('stop'); const load = (name) => import(pathToFileURL(join(dist, name)));
{ const { openPersonalStore } = await load('personal-store.js'); const { dpapiProtector, loadOrCreatePersonalKey } = await load('personal-key.js'); const personal = join(own.A2A_DESKTOP_ROOT, 'personal'); const key = await loadOrCreatePersonalKey(personal, dpapiProtector, () => false); const store = await openPersonalStore(join(personal, 'history.db'), key, { retentionDays: 30, maxBytes: 200 * 1024 * 1024 }); seed(store); store.close(); }
cli('start'); for (let i = 0; i < 60 && !/Recording/.test(cli('personal', 'status')); i++) await sleep(300);
const began = performance.now(); app = spawn(exe, [], { env, stdio: 'ignore' }); await attach();
check('A2A opens directly in the dashboard, on Overview', (await page.until(`document.getElementById('title').textContent === 'Overview' && document.querySelector('.hero')`)), `${((performance.now() - began) / 1000).toFixed(1)} s`);

// ---------- every page
const PAGES = { overview: ['Overview', 'needs your approval'], live: ['Live agents', 'Working now'], usage: ['Token usage', 'Tokens per day'], parallel: ['Parallel activity', 'Two or more at once'], convos: ['Conversations', ''], projects: ['Projects', 'Web shop'], activity: ['Activity history', 'Time per day'], library: ['Library', ''], devices: ['Devices and connections', 'Agents on this computer'], settings: ['Settings', 'Monitoring'] };
check('the sidebar has exactly these ten pages', (await page.run(`[...document.querySelectorAll('.side nav button')].map((b) => b.textContent).join()`)) === Object.values(PAGES).map(([t]) => t).join());
for (const [id, [title, part]] of Object.entries(PAGES)) {
  const t = performance.now(); await go(id); if (id === 'convos') { await page.run(`document.querySelector('#list li[data-ref]').click()`); await page.until(`document.querySelector('.turn')`); }
  const ok = await page.run(`document.getElementById('title').textContent === ${JSON.stringify(title)} && ${text}.includes(${JSON.stringify(part)}) && !document.querySelector('#detail > .cut') && document.documentElement.scrollWidth <= innerWidth`);
  check(`page ${title}`, ok && (await targets()).length === 1, `${(performance.now() - t - 150).toFixed(0)} ms`); if (id === 'devices') await sleep(300); await page.shot(`page-${id}`);
}
check('no team anywhere on these pages', !(await page.run(`/\\bteam\\b|invit|workspace/i.test(document.body.innerText)`)));

// ---------- features that lived in the history window before
for (const id of ['overview', 'usage', 'convos', 'projects', 'library', 'settings']) { await go(id); const title = await page.run(`document.getElementById('title').textContent`); await page.run(`document.getElementById('refresh').click()`); check(`refresh: ${id} again, in place`, (await page.until(`!document.getElementById('refresh').hasAttribute('aria-busy')`)) && (await page.run(`document.getElementById('title').textContent === ${JSON.stringify(title)} && !${text}.includes('Loading…') && ${text}.length > 20`))); }
await go('usage'); for (const [tab, part] of [['Compare', 'agent'], ['Budgets', 'udget'], ['Recurring failures', 'failure']]) { await press(tab); check(`Token usage: ${tab}`, await page.until(`${text}.includes(${JSON.stringify(part)}) && document.querySelector('.tabs .on').textContent === '${tab}'`)); }
await go('projects'); await press('GitHub'); check('Projects: GitHub', await page.until(`document.querySelector('.title')?.textContent === 'GitHub'`)); await go('projects'); await page.run(`document.querySelector('.pcard').click()`); check('Projects: one project', await page.until(`${text}.includes('By agent')`));
await page.run(`document.getElementById('notify').click()`); check('notifications and their settings', await page.until(`${text}.includes('What to notify')`));
await page.run(`document.getElementById('palette').click()`); check('search everything', await page.until(`document.querySelector('dialog.palette')`)); await page.run(`document.querySelector('dialog.palette').close()`);
await go('overview'); await press('Daily report'); check('daily report', await page.until(`document.querySelector('dialog[open]')?.innerText.length > 100`)); await page.run(`document.querySelector('dialog[open]')?.close()`);
await go('convos'); await page.run(`document.querySelector('#list li[data-ref]').click()`); await page.until(`document.querySelector('.turn')`); await press('Replay'); check('replay', await page.until(`document.querySelector('dialog[open]')`)); await page.run(`document.querySelector('dialog[open]')?.close()`);

// ---------- live, without touching the page
await go('live'); const session = randomUUID(); const seen = performance.now(); hook({ session_id: session, hook_event_name: 'UserPromptSubmit', prompt: 'Rename the discount field everywhere.' });
check('Live agents shows a new session by itself', await page.until(`[...document.querySelectorAll('.scard.working')].some((c) => c.innerText.includes('discount field'))`, 20), `${((performance.now() - seen) / 1000).toFixed(1)} s`);
hook({ session_id: session, hook_event_name: 'PermissionRequest', tool_name: 'Bash' }); check('… that it needs approval', await page.until(`[...document.querySelectorAll('.scard.needs_approval')].some((c) => c.innerText.includes('discount field'))`, 20));
hook({ session_id: session, hook_event_name: 'Stop', last_assistant_message: 'Renamed in nine files.' }); check('… and that it is finished', await page.until(`[...document.querySelectorAll('.rows li')].some((c) => c.innerText.includes('discount field') && c.innerText.includes('Your turn'))`, 20));
await go('usage'); await page.run(`[...document.querySelectorAll('.periods button')][0].click()`); await sleep(600); const requests = `Number([...document.querySelectorAll('.numbers div')].find((d) => d.innerText.startsWith('Requests')).querySelector('dd').textContent)`; const before = await page.run(requests);
const settings = JSON.parse(readFileSync(join(own.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8')); // The person's own A2A may hold the usual port; then this copy listens on another one.
const { requestPersonal } = await load('reporter-client.js'); const port = (await requestPersonal('status', { root: own.A2A_DESKTOP_ROOT })).status.usage_port;
if (port === null) console.log('--   Token usage: not tried here, the usual port belongs to the person’s own A2A (see demo.mjs and README.md)');
else {
const address = Object.values(settings.env).find((v) => String(v).endsWith('/v1/logs')).replace(/:\d+\//, `:${port}/`); const s = (stringValue) => ({ stringValue });
const sent = await fetch(address, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ attributes: Object.entries({ 'event.name': 'api_request', 'session.id': session, 'event.timestamp': new Date().toISOString(), request_id: 'req_demo_1', model: 'claude-sonnet-4-6', input_tokens: '1200', output_tokens: '340', cache_read_tokens: '0', cache_creation_tokens: '0' }).map(([key, v]) => ({ key, value: s(v) })) }] }] }] }) }).then((r) => r.status);
check('Token usage counts a new request by itself', sent === 200 && (await page.until(`${requests} === ${before + 1}`, 20)));
}

// ---------- the app's own switches, asked for from the dashboard
const refused = async (command, args = '{}') => page.run(`window.__TAURI__.core.invoke('${command}', ${args}).then(() => 'done', (e) => String(e))`);
for (const command of ['link', 'open_team_dashboard', 'cancel_link', 'plugin:opener|open_url', 'plugin:event|emit', 'plugin:window|close']) { const said = await refused(command, `{ server: 'https://example.com', label: '', url: 'https://example.com', event: 'x' }`); check(`the dashboard may not ask for ${command}`, /not allowed/i.test(said), said === 'done' ? said : ''); }
check('nor for an unknown action', /unknown action/.test(await refused('action', `{ name: 'delete' }`)));
await page.run(`location.href = 'http://127.0.0.1:9347/json'`); await sleep(500); await page.run(`window.open('https://example.com')`); await sleep(500); check('the window goes nowhere else, and no second one opens', (await page.run(`document.getElementById('title') !== null`)) && (await targets()).length === 1);
const gone = async (tries = 40) => { for (let i = 0; i < tries; i++) { if (JSON.parse(readFileSync(join(own.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8')).env === undefined) return true; await sleep(200); } return false; };
await go('devices'); await page.run(`location.reload()`); check('the page stays after it is loaded again', await page.until(`document.getElementById('title')?.textContent === 'Devices and connections' && ${text}.includes('Token usage')`));
const old = await page.run('localStorage.getItem("a2a-token")'); await page.run(`document.querySelector('#detail input[type=checkbox]').click()`); check('token usage switched off here: only A2A\'s settings are gone, and the page stays where it is', (await page.until(`localStorage.getItem('a2a-token') === '${old}' && document.getElementById('title').textContent === 'Devices and connections' && !document.querySelector('#detail input[type=checkbox]').checked && !document.querySelector('#detail input[type=checkbox]').disabled`)) && (await gone()));
await page.run(`document.querySelector('#detail input[type=checkbox]').click()`); await go('library'); await sleep(4000); check('going to another page while a change is saved: it stays there', (await page.run(`document.getElementById('title').textContent`)) === 'Library' && !(await gone(1)));
await go('settings'); await press('Lock now'); check('locked', await page.until(`document.querySelector('main.locked')`)); await press('Open again'); await page.run(`[...document.querySelectorAll('main button')].find((b) => b.textContent === 'Open again')?.click()`); check('and opened again', await page.until(`document.getElementById('title')?.textContent === 'Settings' && ${text}.includes('Privacy')`));
await press('Stop monitoring'); check('Stop monitoring leads to the start page', (await page.until(`${at('http://tauri.localhost')} && !document.getElementById('s-home').hidden && document.getElementById('toggle').textContent === 'Start monitoring'`)) && !JSON.parse(cli('status', '--json').split('\n').pop()).running); await page.shot('stopped');
await page.run(`document.getElementById('toggle').click()`); check('Start monitoring leads back to the dashboard', await page.until(`${at('http://127.0.0.1:')} && document.querySelector('.hero, .task')`, 60));
spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${node}' } | Stop-Process -Force`], { env }); await sleep(500); check('after a crash of the reporter the dashboard comes back by itself', (await page.until(`${text}.includes('Connecting') || ${at('http://tauri.localhost')}`, 20)) && (await page.until(`${at('http://127.0.0.1:')} && document.querySelector('.hero, .task')`, 60)));

const total = JSON.parse(cli('status', '--json').split('\n').pop()); check('all of it without a server', total.mode === 'local' && total.server === null); check('no script errors', errors.length === 0, errors.join(' | '));
// ---------- closing the window, opening it again as the tray and the Start menu do, uninstalling
spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${app.pid}).CloseMainWindow()`], { env }); let closed = false; for (let i = 0; i < 40 && !closed; i++) { await sleep(250); closed = (await targets()).length === 0; }
check('closing the window keeps A2A and monitoring running', closed && app.exitCode === null && JSON.parse(cli('status', '--json').split('\n').pop()).running); spawn(exe, [], { env, stdio: 'ignore' }); await attach(); check('opened again: the dashboard, on Overview', await page.until(`document.getElementById('title').textContent === 'Overview' && document.querySelector('.hero')`));
app.kill(); cli('stop'); writeFileSync(join(program, 'runtime/reporter/dist/src/viewer/of-an-older-version.js'), ''); spawnSync(join(program, 'uninstall.exe'), ['/S'], { env }); for (let i = 0; i < 100 && existsSync(program); i++) await sleep(300);
check('uninstalled: the program is gone, with a file an older version left; the history stays', !existsSync(program) && existsSync(join(own.A2A_DESKTOP_ROOT, 'personal/history.db')) && !readFileSync(join(own.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8').includes('hook.js')); console.log(failed === 0 ? 'ALL OK' : `${failed} FAILED`); process.exit(failed === 0 ? 0 : 1);
