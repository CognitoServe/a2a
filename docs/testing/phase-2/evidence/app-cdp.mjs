// Drives the INSTALLED app's own window over DevTools (test launches set WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=
// --remote-debugging-port=9333), so no mouse or keyboard input touches the desktop.
// Usage: node app-cdp.mjs <url part> [--eval <js>] [--wait <ms>] [--shot <png>]
import { writeFileSync } from 'node:fs';
const [match, ...rest] = process.argv.slice(2);
const targets = await (await fetch('http://127.0.0.1:9333/json')).json();
const page = targets.find((t) => t.type === 'page' && t.url.includes(match));
if (!page) { console.log(`no page: ${match}`); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
let id = 0;
const send = (method, params = {}) => new Promise((ok) => { const n = ++id; const on = (m) => { const d = JSON.parse(m.data); if (d.id === n) { ws.removeEventListener('message', on); ok(d.result ?? d.error); } }; ws.addEventListener('message', on); ws.send(JSON.stringify({ id: n, method, params })); });
for (let i = 0; i < rest.length; i += 2) {
  const [flag, value] = [rest[i], rest[i + 1]];
  if (flag === '--eval') console.log(JSON.stringify((await send('Runtime.evaluate', { expression: value, awaitPromise: true, returnByValue: true })).result?.value ?? null));
  if (flag === '--wait') await new Promise((r) => setTimeout(r, Number(value)));
  if (flag === '--shot') { writeFileSync(value, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); console.log(`saved ${value}`); }
}
ws.close();
