// The window opens the dashboard at the very moment the reporter writes a new address for it (EXP-4.79).
//   node reopen.mjs <folder of an installed test app from installed.mjs> [rounds] [crash]
// With `crash`: the reporter is ended by force instead, again and again; the start page then offers
// "Start monitoring" (A2A itself waits longer after each crash), and the window follows.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';

const folder = resolve(process.argv[2]); const rounds = Number(process.argv[3] ?? 6); const crash = process.argv[4] === 'crash'; const program = join(folder, 'program');
const own = { A2A_DESKTOP_ROOT: join(folder, 'a2a'), CLAUDE_CONFIG_DIR: join(folder, 'claude'), CODEX_HOME: join(folder, 'codex'), A2A_ANTIGRAVITY_DIR: join(folder, 'antigravity') };
const env = { ...process.env, ...own, A2A_DESKTOP_NO_BROWSER: '1', WEBVIEW2_USER_DATA_FOLDER: join(folder, 'web'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9348' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const args = (...a) => [join(program, 'runtime/reporter/dist/src/a2a.js'), ...a, '--root', own.A2A_DESKTOP_ROOT]; const node = join(program, 'runtime/node/node.exe');
spawnSync(node, args('start'), { env }); await sleep(3000);
const app = spawn(join(program, 'A2ATest.exe'), [], { env, stdio: 'ignore' }); let target; for (let i = 0; i < 80 && !target; i++) { await sleep(200); target = await fetch('http://127.0.0.1:9348/json').then((r) => r.json()).then((l) => l.find((x) => x.type === 'page')).catch(() => undefined); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r)); let n = 0; const wait = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); wait.get(d.id)?.(d.result); };
const run = async (expression) => (await new Promise((r) => { wait.set(++n, r); ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } })); }))?.result?.value;
const until = async (x, seconds) => { for (let i = 0; i < seconds * 10; i++) { if (await run(`(() => { try { return Boolean(${x}) } catch { return false } })()`)) return true; await sleep(100); } return false; };
const dashboard = `location.href.startsWith('http://127.0.0.1:') && document.querySelector('.hero, .task')`; await until(dashboard, 20); let failed = 0;
for (let i = 0; i < rounds; i++) {
  const t = performance.now();
  if (crash) {
    const { pid } = JSON.parse(spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-Process node | Where-Object { $_.Path -eq '${node}' } | Select-Object -First 1 @{ n = 'pid'; e = { $_.Id } } | ConvertTo-Json`], { encoding: 'utf8' }).stdout); process.kill(pid); await until('!(' + dashboard + ') || document.body.innerText.includes("Connecting")', 12);
    if (await until(`location.href.startsWith('http://tauri.localhost') && document.getElementById('toggle').textContent === 'Start monitoring' && !document.getElementById('s-home').hidden`, 30)) await run(`document.getElementById('toggle').click()`);
  } else {
    // While the history is opened anew, its address file is gone for a moment. Here it comes and goes for two seconds, so that some
    // reads of the app fall into such a moment.
    await run(`window.__TAURI__.core.invoke('open_home')`); const file = join(own.A2A_DESKTOP_ROOT, 'personal/viewer.json');
    while (performance.now() - t < 2000) { try { renameSync(file, file + '.away'); } catch { /* being read */ } await sleep(3); try { renameSync(file + '.away', file); } catch { /* as above */ } await sleep(2 + (i % 4)); }
    if (existsSync(file + '.away')) renameSync(file + '.away', file);
  }
  const ok = await until(crash ? `(${dashboard}) && !document.body.innerText.includes('Connecting')` : dashboard, crash ? 45 : 12); console.log(ok ? 'ok  ' : 'FAIL', `round ${i + 1}: ${((performance.now() - t) / 1000).toFixed(1)} s`, ok ? '' : await run('location.href.split("#")[0] + document.body.innerText.slice(0, 300)')); if (!ok) { failed++; await run('location.reload()'); await until(dashboard, 20); }
}
app.kill(); spawnSync(node, args('stop'), { env }); console.log(failed === 0 ? 'ALL OK' : `${failed} of ${rounds} FAILED`); process.exit(failed === 0 ? 0 : 1);
