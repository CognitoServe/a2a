// Runs one invented prompt with the installed agy in an empty folder and writes only status, times and counts.
//   node run.mjs <folder for results> <label> <telemetry: on|off|dead> [agy arguments ...] -- <prompt>
// The variables are given to this one process only. The reply is compared with the word asked for and then dropped.
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [out, label, telemetry, ...rest] = process.argv.slice(2);
const split = rest.indexOf('--');
const args = rest.slice(0, split).map((a) => (a === '@last' ? readFileSync(join(out, 'last.id'), 'utf8') : a));
const prompt = rest.slice(split + 1).join(' ');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/OTEL/i.test(k)));
if (telemetry !== 'off') Object.assign(env, {
  ANTIGRAVITY_OTEL_ENABLED: 'true', ANTIGRAVITY_OTEL_LOGS_EXPORTER: 'otlp', ANTIGRAVITY_OTEL_TRACES_EXPORTER: 'none',
  ANTIGRAVITY_OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json', ANTIGRAVITY_OTEL_EXPORTER_OTLP_COMPRESSION: 'none',
  ANTIGRAVITY_OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${telemetry === 'dead' ? 8899 : 8897}/test-secret`,
});
const work = join(out, 'work');
mkdirSync(work, { recursive: true });
const started = new Date();
const child = spawn('agy', ['--no-server', '--output-format', 'json', ...args, '--print', prompt], { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let text = '';
let errors = 0;
child.stdout.on('data', (d) => (text += d));
child.stderr.on('data', (d) => (errors += d.length));
const timer = setTimeout(() => child.kill(), 240_000);
child.on('close', (code) => {
  clearTimeout(timer);
  let r = {};
  try { r = JSON.parse(text); } catch { /* reported as status null */ }
  if (r.conversation_id) writeFileSync(join(out, 'last.id'), r.conversation_id);
  const record = {
    kind: 'run', label, telemetry, started: started.toISOString(), seconds: (Date.now() - started) / 1000, code, status: r.status ?? null, limit: /quota/i.test(r.error ?? ''), stderr_bytes: errors,
    conversation: r.conversation_id ? createHmac('sha256', readFileSync(join(out, 'tag.key'), 'utf8')).update(r.conversation_id.toLowerCase()).digest('hex').slice(0, 12) : null,
    turns: r.num_turns ?? null, api_seconds: r.duration_seconds ?? null, usage: r.usage ?? null, answered: r.response ? /\bok\b/i.test(r.response) : false,
  };
  appendFileSync(join(out, 'runs.jsonl'), JSON.stringify(record) + '\n');
  console.log(label, telemetry, record.seconds.toFixed(1) + 's', 'exit', code, r.status, record.limit ? 'LIMIT' : '', record.conversation, JSON.stringify(record.usage));
});
