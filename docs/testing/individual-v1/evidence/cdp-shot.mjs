// Drives an isolated headless Edge (throwaway profile) over the DevTools protocol: steps from a JSON file, screenshots
// to files, and every console error or page exception collected. No dependencies (Node 24 WebSocket).
// Usage: node cdp-shot.mjs steps.json outDir [--spki=<base64 hash>]   (the SPKI pin trusts exactly one test certificate)
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const [stepsFile, outDir, ...rest] = process.argv.slice(2);
const spki = rest.find((a) => a.startsWith('--spki='))?.slice(7);
const steps = JSON.parse(readFileSync(stepsFile, 'utf8'));
mkdirSync(outDir, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'a2a-edge-'));
const port = 9300 + Math.floor(Math.random() * 500);
const args = ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', '--hide-scrollbars', ...(spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : []), 'about:blank'];
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', args, { stdio: 'ignore' });
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let target;
for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((ok) => ws.addEventListener('open', ok));
let id = 0; const waiting = new Map(); const log = [];
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
  if (msg.method === 'Runtime.exceptionThrown') log.push({ kind: 'exception', text: msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text });
  if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) log.push({ kind: `console.${msg.params.type}`, text: msg.params.args.map((a) => a.value ?? a.description).join(' ') });
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') log.push({ kind: 'log.error', text: msg.params.entry.text, url: msg.params.entry.url?.replace(/#.*/, '#…') });
});
const send = (method, params = {}) => new Promise((ok) => { const n = ++id; waiting.set(n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
const results = [];
let size = [1920, 1080];
for (const step of steps) {
  if (step.viewport) { size = step.viewport; await send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: size[0] < 500 }); }
  if (step.media) await send('Emulation.setEmulatedMedia', { media: step.media });
  if (step.url) { await send('Page.navigate', { url: step.url }); await sleep(step.wait ?? 1500); }
  if (step.eval) { const r = await send('Runtime.evaluate', { expression: step.eval, awaitPromise: true, returnByValue: true }); results.push({ step: step.name ?? step.eval.slice(0, 60), value: r.result?.result?.value ?? r.result?.exceptionDetails?.text }); await sleep(step.wait ?? 800); }
  if (step.shot) { const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!step.full }); writeFileSync(join(outDir, step.shot), Buffer.from(r.result.data, 'base64')); results.push({ shot: step.shot, viewport: size.join('x') }); }
}
writeFileSync(join(outDir, stepsFile.replace(/.*[\\/]/, "").replace(".json", "-log.json")), JSON.stringify({ results, console: log }, null, 1));
console.log(JSON.stringify({ results, console: log }, null, 1));
ws.close(); edge.kill(); await sleep(800); try { rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(0);
