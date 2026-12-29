// The nine steps from installer to first recorded session, in the real app, as a new person clicks them (EXP-4.78).
// Test build only, own folders only, invented conversation only. PATH holds Windows alone: no Node.js, Docker, Python or Rust.
//   node journey.mjs <test installer> <new folder> [pictures folder]
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const [setup, folder, pictures] = process.argv.slice(2).map((p) => resolve(p));
if (!basename(setup).startsWith('A2A Test_') || existsSync(folder)) throw new Error('needs the test installer and a new folder');
const own = { A2A_DESKTOP_ROOT: join(folder, 'a2a'), CLAUDE_CONFIG_DIR: join(folder, 'claude'), CODEX_HOME: join(folder, 'codex'), A2A_ANTIGRAVITY_DIR: join(folder, 'antigravity') };
for (const d of Object.values(own)) mkdirSync(d, { recursive: true });
writeFileSync(join(own.CLAUDE_CONFIG_DIR, 'settings.json'), '{\n  "model": "opus"\n}\n');
const windows = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot};${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`;
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'path')), ...own, PATH: windows, WEBVIEW2_USER_DATA_FOLDER: join(folder, 'web'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9346' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const began = performance.now(); let last = began; let failed = 0;
const step = (name, ok = true) => { const now = performance.now(); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${((now - last) / 1000).toFixed(1)} s`); if (!ok) failed++; last = now; };
const has = (name) => spawnSync('where.exe', [name], { env }).status === 0;
console.log('on PATH:', ['node', 'docker', 'python', 'cargo', 'git'].filter(has).join(', ') || 'none of node, docker, python, cargo, git');

const program = join(folder, 'program');
spawnSync(setup, ['/S', `/D=${program}`], { env, windowsVerbatimArguments: true });
const exe = join(program, 'A2ATest.exe'); const node = join(program, 'runtime', 'node', 'node.exe'); const dist = join(program, 'runtime', 'reporter', 'dist', 'src');
step('2 install', existsSync(exe));

const open = async (part) => { for (let i = 0; i < 120; i++) { const p = await fetch('http://127.0.0.1:9346/json').then((r) => r.json()).then((l) => l.find((x) => x.type === 'page' && x.url.includes(part))).catch(() => undefined); if (p) return connect(p.webSocketDebuggerUrl); await sleep(250); } throw new Error(`no window: ${part}`); };
async function connect(url) {
  const ws = new WebSocket(url); await new Promise((ok) => (ws.onopen = ok)); let n = 0; const waiting = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result); };
  const send = (method, params = {}) => new Promise((ok) => { waiting.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
  const run = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
  const until = async (expression, seconds = 90) => { for (let i = 0; i < seconds * 5; i++) { if (await run(expression)) return true; await sleep(200); } return false; };
  const shot = async (name) => { if (pictures) { mkdirSync(pictures, { recursive: true }); writeFileSync(join(pictures, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); } };
  return { run, until, shot, send };
}
const shown = (id) => `!document.getElementById('s-${id}').hidden`; const click = (id) => `document.getElementById('${id}').click()`;

const app = spawn(exe, [], { env, stdio: 'ignore' }); const main = await open('tauri.localhost');
step('first window', await main.until(shown('welcome'))); await main.shot('setup-1-welcome.png');
await main.run(click('welcome-next')); await main.until(shown('where')); await main.shot('setup-2-where.png'); await main.run(click('local'));
step('3 personal mode chosen and set up', await main.until(shown('agents')));
step(`4 agents found by themselves: ${await main.run(`state.status.agents.filter((a) => a.found).map((a) => a.provider).join(', ')`)}`, await main.run(`state.status.agents.some((a) => a.found)`));
const usageLocked = await main.run(`document.getElementById('usage-first').disabled`);
// Only the two whose settings live in the test's own folders. Antigravity's usage setting belongs to the whole Windows account.
await main.run(`for (const i of document.querySelectorAll('#agent-choices input')) { i.disabled = false; i.checked = i.value !== 'antigravity'; } ${click('personal')}; ${click('usage-first')}; document.getElementById('autostart-first').checked = false`);
step(`5 to 7 choices ticked; usage waits for history: ${usageLocked}`, usageLocked && (await main.run(`document.getElementById('usage-first').checked && !document.getElementById('usage-first').disabled`))); await main.shot('setup-3-agents.png');
await main.run(click('agents-next')); const ready = await main.until(shown('check'));
step('5 to 8 connected, history and usage on, monitoring', ready); await main.shot('setup-4-check.png');
const claude = JSON.parse(readFileSync(join(own.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8')); const codex = existsSync(join(own.CODEX_HOME, 'config.toml')) ? readFileSync(join(own.CODEX_HOME, 'config.toml'), 'utf8') : '';
step(`   Claude Code: hooks ${claude.hooks !== undefined}, usage ${claude.env?.CLAUDE_CODE_ENABLE_TELEMETRY === '1'}, own setting kept ${claude.model === 'opus'}; Codex: usage ${codex.includes('[otel]')}`, claude.hooks !== undefined && claude.env?.CLAUDE_CODE_ENABLE_TELEMETRY === '1' && claude.model === 'opus' && codex.includes('[otel]'));

const session = randomUUID(); let quiet = true;
for (const e of [{ hook_event_name: 'SessionStart', source: 'startup' }, { hook_event_name: 'UserPromptSubmit', prompt: 'Add input validation to the invoice endpoint and write tests.' }, { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: {} }, { hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_response: {} }, { hook_event_name: 'Stop', last_assistant_message: 'Added validation for **amount** and **currency**, with 4 new tests.' }]) {
  const r = spawnSync(node, [join(dist, 'hook.js'), '--root', own.A2A_DESKTOP_ROOT], { env, input: JSON.stringify({ session_id: session, cwd: 'D:\\demo\\billing-service', transcript_path: '', ...e }), encoding: 'utf8' }); quiet &&= r.status === 0 && r.stdout === '';
}
step(`   an invented Claude Code session through the installed hooks, which stay silent: ${quiet}`, quiet);
step('9 the app hears the agent', await main.until(`document.getElementById('agent-checks').innerText.includes('Reporting')`)); await main.shot('setup-5-reporting.png');
await main.run(click('check-done')); await main.until(shown('home')); step(`   main page; usage switch shown and on: ${await main.run(`!document.getElementById('usage').closest('label').hidden && document.getElementById('usage').checked`)}`, await main.run(`document.getElementById('usage').checked`)); await main.shot('home.png');
await main.run(click('history')); const viewer = await open('127.0.0.1'); const seen = await viewer.until(`document.body.innerText.includes('invoice endpoint')`, 20); step('9 first session in the history window', seen); if (!seen) console.log(await viewer.run('document.title + " | " + location.pathname + " | " + document.body.innerText.slice(0, 700)')); await viewer.shot('history-first-session.png');
console.log(`installer to first recorded session: ${((performance.now() - began) / 1000).toFixed(0)} s, without the time a person reads`);

// The switch on the main page takes its settings out again, and puts them back.
await main.run(`(() => { const u = document.getElementById('usage'); u.checked = false; u.onchange({ target: u }); })()`); await main.until(`!busy && !state.status.usage`);
const off = JSON.parse(readFileSync(join(own.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8')); step('usage switched off again: only A2A\'s entries are gone', off.env === undefined && off.model === 'opus' && off.hooks !== undefined && !readFileSync(join(own.CODEX_HOME, 'config.toml'), 'utf8').includes('[otel]'));

// As after a restart of Windows: everything ended without a word, then only the sign-in entry's command.
app.kill(); const cli = (...a) => { const r = spawnSync(node, [join(dist, 'a2a.js'), ...a, '--root', own.A2A_DESKTOP_ROOT], { env, encoding: 'utf8' }); return r.stdout.trim(); }; const status = () => JSON.parse(cli('status', '--json').split('\n').pop());
spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${node}' } | Stop-Process -Force`], { env }); await sleep(1500); const down = !status().running;
const again = spawn(exe, ['--hidden'], { env, stdio: 'ignore' }); let up = false; for (let i = 0; i < 60 && !up; i++) { await sleep(500); up = status().running; }
step('ended by force, then started as at sign-in: monitoring again', down && up); const s = status(); step(`   history open: ${s.history_closed === null}`, s.personal && s.history_closed === null); again.kill(); cli('stop');
console.log(failed === 0 ? 'ALL OK' : `${failed} FAILED`); process.exit(failed === 0 ? 0 : 1);
