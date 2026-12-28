// What does Claude Code itself send? A separate receiver on a free port, given to these runs only (--settings).
// Prints event names, models, counts and arrival times; bodies are never kept.   node capture-claude.mjs <empty folder> <model,model,...>
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { parseOtlpLogs } from '../../../reporter/dist/src/personal-usage.js';
const [cwd, models] = process.argv.slice(2);
let seen = [], t0 = 0;
const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const names = (body.resourceLogs ?? []).flatMap((r) => (r.scopeLogs ?? []).flatMap((s) => (s.logRecords ?? []).map((l) => (l.attributes ?? []).find((a) => a.key === 'event.name')?.value?.stringValue)));
      seen.push({ after: Date.now() - t0, names, usage: parseOtlpLogs(body).map((u) => [u.model, u.input, u.cacheRead, u.cacheWrite, u.output, u.costUsd]) });
    } catch { seen.push({ after: Date.now() - t0, names: ['unreadable'] }); }
  });
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const endpoint = `http://127.0.0.1:${server.address().port}/v1/logs`;
const settings = JSON.stringify({ env: { CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'otlp', OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/json', OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: endpoint } });
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|OTEL|MCP_)/i.test(k)));
for (const model of models.split(',')) {
  seen = []; t0 = Date.now();
  const text = await new Promise((ok) => { let t = ''; const c = spawn('claude', ['-p', '--output-format', 'json', '--setting-sources', 'project', '--settings', settings, '--tools', '', '--model', model, '--', 'Reply with only the word: ok'], { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); c.stdout.on('data', (d) => (t += d)); c.on('close', () => ok(t)); });
  const exit = Date.now() - t0; await new Promise((r) => setTimeout(r, 1500));
  let r = {}; try { r = JSON.parse(text); } catch { /* shown as empty */ }
  const usage = seen.flatMap((s) => s.usage ?? []);
  console.log(model, `exit ${exit} ms, api ${r.duration_api_ms} ms |`, 'printed', JSON.stringify(Object.entries(r.modelUsage ?? {}).map(([m, u]) => [m, u.inputTokens, u.cacheReadInputTokens, u.cacheCreationInputTokens, u.outputTokens, u.costUSD])), '| sent', usage.length ? JSON.stringify(usage) : 'NO USAGE EVENT', '|', JSON.stringify(seen.map((s) => [s.after, ...s.names])));
}
server.close();
