// Acceptance test SEC-USAGE: can a local process fabricate usage, create conversations or evict real history?
// Runs against a temporary store and a receiver on a random port; never touches the real history.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dist = new URL('../../../../reporter/dist/src/', import.meta.url);
const { openPersonalStore } = await import(new URL('personal-store.js', dist));
const { startUsageReceiver } = await import(new URL('personal-usage.js', dist));
const dir = mkdtempSync(join(tmpdir(), 'a2a-abuse-'));
const st = await openPersonalStore(join(dir, 'h.db'), randomBytes(32), { retentionDays: 30, maxBytes: 2 * 1024 * 1024 });
const ref = (id) => id.padEnd(64, '0');
st.addPrompt({ provider: 'claude-code', sessionRef: ref('aa'), at: new Date(Date.now() - 3600_000).toISOString(), text: 'synthetic real conversation', truncated: false });
const rx = await startUsageReceiver((records) => { for (const r of records) { try { st.addUsage({ ...r, sessionRef: ref(r.sessionId.replace(/-/g, '').slice(0, 12)) }); } catch {} } }, 0);
const s = (k, v) => ({ key: k, value: { stringValue: v } });
const fake = (n, future) => ({ resourceLogs: [{ scopeLogs: [{ logRecords: Array.from({ length: n }, (_, i) => ({ attributes: [s('event.name', 'api_request'), s('session.id', `f${String(i % 50).padStart(11, '0')}`), s('event.timestamp', future ? '2099-01-01T00:00:00Z' : new Date().toISOString()), s('request_id', `req_${randomBytes(8).toString('hex')}`), s('input_tokens', '999999999'), s('output_tokens', '999999999')] })) }] }] });
const post = (body) => new Promise((ok) => { const r = request({ host: '127.0.0.1', port: rx.port, path: '/v1/logs', method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); }); r.on('error', () => ok(0)); r.end(JSON.stringify(body)); });
const before = st.stats();
let codes = new Set();
const t0 = Date.now();
for (let k = 0; k < 40; k++) codes.add(await post(fake(2000, k % 2 === 0)));
const after = st.stats();
const real = st.conversation(ref('aa')) !== undefined;
const report = st.usageReport();
console.log(JSON.stringify({ requests: 40 * 2000, http: [...codes], ms: Date.now() - t0, conversations_before: before.conversations, conversations_after: after.conversations, bytes_after: after.bytes, real_conversation_still_present: real, fabricated_output_tokens: report.providers[0]?.output ?? 0 }));
await rx.close(); st.close(); rmSync(dir, { recursive: true, force: true });
