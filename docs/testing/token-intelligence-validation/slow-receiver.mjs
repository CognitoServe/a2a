// Is a request lost when the receiver answers late, just as Claude Code exits? The receiver runs in a worker whose
// event loop is held up for a while when the first export arrives.   node slow-receiver.mjs <empty folder> <ms,ms,...>
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'; import { createServer } from 'node:http'; import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { parseOtlpLogs } from '../../../reporter/dist/src/personal-usage.js';
if (!isMainThread) {
  const hold = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); let first = true;
  const s = createServer((q, r) => { const c = []; q.on('data', (d) => c.push(d)); q.on('end', () => { r.writeHead(200, { 'Content-Type': 'application/json' }).end('{}'); try { parentPort.postMessage({ usage: parseOtlpLogs(JSON.parse(Buffer.concat(c).toString())).length }); } catch { parentPort.postMessage({ usage: -1 }); } }); q.on('aborted', () => parentPort.postMessage({ aborted: true })); });
  s.on('connection', () => { if (first) { first = false; parentPort.postMessage({ connected: true }); hold(workerData); } });
  s.listen(0, '127.0.0.1', () => parentPort.postMessage({ port: s.address().port }));
} else {
  const [cwd, list] = process.argv.slice(2); const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|OTEL|MCP_)/i.test(k)));
  await Promise.all(list.split(',').map(async (ms) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: Number(ms) }); const seen = []; const port = await new Promise((ok) => w.on('message', (m) => (m.port ? ok(m.port) : seen.push(m))));
    const settings = JSON.stringify({ env: { CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'otlp', OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json', OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `http://127.0.0.1:${port}/v1/logs` } });
    const t = Date.now(); const out = await new Promise((ok) => { let x = ''; const c = spawn('claude', ['-p', '--output-format', 'json', '--setting-sources', 'project', '--strict-mcp-config', '--settings', settings, '--tools', '', '--model', 'haiku', '--', 'Reply with only the word: ok'], { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); c.stdout.on('data', (d) => (x += d)); c.on('close', () => ok(x)); });
    const took = Date.now() - t; await new Promise((r) => setTimeout(r, Number(ms) + 2000)); let r = {}; try { r = JSON.parse(out); } catch { /* shown below */ }
    console.log(`held up ${ms} ms: run ${took} ms, failed ${r.is_error}, usage events received ${seen.reduce((a, m) => a + Math.max(0, m.usage ?? 0), 0)}, ${JSON.stringify(seen)}`); await w.terminate();
  }));
}
