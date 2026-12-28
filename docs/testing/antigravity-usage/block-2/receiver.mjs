// Block 2 test receiver for Antigravity's OpenTelemetry export. Loopback only, never connected to A2A.
//   node receiver.mjs <port> <folder for results> [canary word ...]
// The request body stays in memory. Written down: the approved usage fields, the NAMES of other attributes, sizes, and whether
// a canary word (an invented word in the test's prompt or reply) was anywhere in the body. Identifiers are stored as keyed tags.
import { createHmac, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const [port, out, ...canaries] = process.argv.slice(2);
const keyFile = join(out, 'tag.key'); // deleted after the experiment
if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString('hex'));
const key = readFileSync(keyFile, 'utf8');
export const tag = (id) => createHmac('sha256', key).update(String(id).toLowerCase()).digest('hex').slice(0, 12);
const write = (record) => appendFileSync(join(out, 'events.jsonl'), JSON.stringify(record) + '\n');

const NUMBERS = {
  input: 'gen_ai.usage.input_tokens', cached: 'gen_ai.usage.cache_read.input_tokens', cache_creation: 'gen_ai.usage.cache_creation.input_tokens',
  output: 'gen_ai.usage.output_tokens', thinking: 'antigravity.usage.thinking_output_tokens', response_output: 'antigravity.usage.response_output_tokens',
};
const WORDS = { model: 'gen_ai.response.model', request_model: 'gen_ai.request.model', error: 'error.type', operation: 'gen_ai.operation.name' };
const TAGS = { request: 'gen_ai.response.id', conversation: 'gen_ai.conversation.id', trajectory: 'antigravity.trajectory_id' };
const value = (v) => v?.stringValue ?? v?.intValue ?? v?.doubleValue ?? v?.boolValue;
const word = (v) => (typeof v === 'string' && /^[A-Za-z0-9._:/@-]{1,100}$/.test(v) ? v : v === undefined ? null : 'unexpected');
const number = (v) => (/^\d{1,10}$/.test(String(v)) ? Number(v) : null);

// GET /refuse/<n>: answer 503 to the next n log requests; /refuse-usage/<n>: only to those that hold a usage event.
// This shows whether they are sent again.
let refuse = 0;
let refuseUsage = 0;
createServer((request, response) => {
  const reply = (status, text = '{}') => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(text); };
  const control = /^\/(refuse|refuse-usage)\/(\d)$/.exec(request.url);
  if (request.method === 'GET' && control) { if (control[1] === 'refuse') refuse = Number(control[2]); else refuseUsage = Number(control[2]); return reply(200); }
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    const logs = request.url.endsWith('/v1/logs');
    const status = logs && refuse > 0 ? (refuse--, 503) : logs && refuseUsage > 0 && body.includes('antigravity.gen_ai.usage') ? (refuseUsage--, 503) : 200;
    reply(status);
    const received = new Date().toISOString();
    write({ kind: 'request', received, path: request.url.replace(/^\/[^/]+/, '/<secret>'), type: request.headers['content-type'] ?? null, encoding: request.headers['content-encoding'] ?? null, bytes: body.length, status, canary: canaries.some((c) => body.toLowerCase().includes(c.toLowerCase())) });
    let parsed;
    try { parsed = JSON.parse(body); } catch { return; }
    for (const resource of parsed.resourceLogs ?? []) {
      const about = new Map((resource.resource?.attributes ?? []).map((a) => [a.key, value(a.value)]));
      const surface = word(about.get('antigravity.surface'));
      const version = word(about.get('service.version'));
      const program = word(about.get('antigravity.ide.name'));
      const service = word(about.get('service.name'));
      for (const scope of resource.scopeLogs ?? []) for (const log of scope.logRecords ?? []) {
        const a = new Map((log.attributes ?? []).map((x) => [x.key, value(x.value)]));
        const name = word(a.get('event.name') ?? value(log.body));
        if (name !== 'antigravity.gen_ai.usage') { write({ kind: 'other', name, attributes: [...a.keys()].sort(), resource: [...about.keys()].sort() }); continue; }
        const time = /^\d{1,20}$/.test(String(log.timeUnixNano)) ? new Date(Number(BigInt(log.timeUnixNano) / 1_000_000n)).toISOString() : null;
        write({
          kind: 'usage', received, answered: status, time, surface, program, service, version,
          ...Object.fromEntries(Object.entries(WORDS).map(([k, n]) => [k, word(a.get(n))])),
          ...Object.fromEntries(Object.entries(TAGS).map(([k, n]) => [k, a.has(n) ? tag(a.get(n)) : null])),
          ...Object.fromEntries(Object.entries(NUMBERS).map(([k, n]) => [k, number(a.get(n))])),
          attributes: [...a.keys()].sort(),
        });
      }
    }
  });
}).listen(Number(port), '127.0.0.1', () => console.log('listening on 127.0.0.1:' + port));
setTimeout(() => process.exit(0), 5 * 3600_000).unref();
