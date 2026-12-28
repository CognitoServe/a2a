// Compares the usage page's numbers (this build's usage-report.ts) with what the agents printed themselves (live.mjs).
// The installed A2A's history is opened read-only; only usage numbers, model names and the session's keyed reference are read.
//   node compare.mjs <scratch folder>
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const src = (f) => import(new URL(`../../../reporter/dist/src/${f}`, import.meta.url));
const { reportUsage } = await src('usage-report.js');
const { deriveSessionRef } = await src('session-ref.js');
const { loadOrCreateSessionKey } = await src('key-store.js');
const { estimate } = await src('api-prices.js');

const root = join(homedir(), '.a2a');
const loaded = loadOrCreateSessionKey({ root });
const key = loaded.key;
if (!key) throw new Error('no key');
const db = new DatabaseSync(join(root, 'personal/history.db'), { readOnly: true });
const kept = new Map();
const q = (s) => {
  if (!kept.has(s)) kept.set(s, db.prepare(s));
  return kept.get(s);
};
const { started, results } = JSON.parse(readFileSync(join(process.argv[2], 'live.json'), 'utf8'));

// All three print running totals for the whole session, so the last run of each session counts.
const sessions = new Map();
for (const r of results) if (r.session) sessions.set(r.session, { ...r, runs: (sessions.get(r.session)?.runs ?? 0) + 1 });
const report = await reportUsage(q, () => ({ title: null, last_at: '' }), { from: started });

let bad = 0;
const same = (name, ours, theirs) => {
  const ok = ours === theirs || (typeof ours === 'number' && !Number.isInteger(theirs) && Math.abs(ours - theirs) < 1e-6);
  if (!ok) bad += 1;
  return `${name} ${ours}${ok ? ' =' : ` DIFFERS FROM ${theirs}`}`;
};
const sum = (list, k) => list.reduce((a, x) => a + (x[k] ?? 0), 0);

for (const [id, r] of sessions) {
  const ref = deriveSessionRef(key, r.provider, id).sessionRef;
  const row = report.sessions.find((s) => s.session_ref === ref);
  console.log(`\n${r.provider}: ${r.label} (${r.runs} run${r.runs > 1 ? 's' : ''}), ${row?.requests ?? 0} requests`);
  if (!row) {
    bad += 1;
    console.log('  NOT FOUND');
    continue;
  }
  const rows = q('SELECT provider, model, at, input, cache_read, cache_write, output, reasoning, cost_usd, request_key FROM usage WHERE session_ref = ?').all(ref);
  const allInput = row.input + row.cache_read + row.cache_write;
  const line = (...parts) => console.log('  ' + parts.join(', '));
  if (r.provider === 'claude-code') {
    for (const [model, m] of Object.entries(r.models)) {
      const mine = rows.filter((x) => x.model === model);
      line(model, same('new', sum(mine, 'input'), m.input), same('cached', sum(mine, 'cache_read'), m.read), same('creation', sum(mine, 'cache_write'), m.write), same('output', sum(mine, 'output'), m.output), same('cost', sum(mine, 'cost_usd'), m.cost), `reasoning: agent printed ${m.thinking}, stored ${mine.every((x) => x.reasoning === null) ? 'not reported' : sum(mine, 'reasoning')}`);
    }
    line(same('session cost on the page', row.api_cost, Math.round(r.cost * 1e6) / 1e6));
  } else if (r.provider === 'codex') {
    line(same('input', allInput, r.usage.input_tokens), same('cached', row.cache_read, r.usage.cached_input_tokens), same('creation', row.cache_write, r.usage.cache_write_input_tokens), same('output', row.output, r.usage.output_tokens), same('reasoning', row.reasoning, r.usage.reasoning_output_tokens));
  } else {
    line(same('new', row.input, r.usage.input_tokens), same('cached', row.cache_read, r.usage.cache_read_tokens), same('output', row.output, r.usage.output_tokens), same('reasoning', row.reasoning, r.usage.thinking_tokens));
  }
  const cost = rows.reduce((a, x) => a + (estimate(x).cost ?? 0), 0);
  line(same('total', row.total, allInput + row.output), same('distinct requests', new Set(rows.map((x) => x.request_key)).size, row.requests), `cache hit ${((100 * row.cache_read) / allInput).toFixed(1)}%`, `est. cost $${cost.toFixed(6)}`, `est. savings $${row.cache_savings} (known for ${row.savings_requests} of ${row.requests})`);
}

const all = await reportUsage(q, () => ({ title: null, last_at: '' }), {});
const sql = db.prepare('SELECT count(*) n, count(DISTINCT request_key) k, sum(coalesce(input,0)+coalesce(cache_read,0)+coalesce(cache_write,0)+coalesce(output,0)) t FROM usage').get();
// The whole history is the person's own: only whether it agrees is printed, never the numbers.
const agrees = (name, ours, theirs) => { if (ours !== theirs) bad += 1; return `${name} ${ours === theirs ? 'equal' : 'DIFFERENT'}`; };
console.log('\nwhole history against SQL: ' + [agrees('requests', all.total.requests, sql.n), agrees('distinct requests', sql.k, sql.n), agrees('tokens', all.total.total, sql.t), ...['providers', 'models', 'series', 'sessions', 'projects'].map((p) => agrees(`sum of ${p}`, all[p].reduce((a, r) => a + r.total, 0), sql.t))].join(', '));
// Every agent and period again, and every local day, added up by SQL alone.
const T = 'coalesce(input,0)+coalesce(cache_read,0)+coalesce(cache_write,0)+coalesce(output,0)'; let checked = 0, wrong = 0; const midnight = (ago) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ago).toISOString(); };
for (const from of [midnight(0), midnight(1), midnight(6), midnight(29), undefined]) for (const provider of [undefined, 'claude-code', 'codex', 'antigravity']) {
  const mine = await reportUsage(q, () => ({ title: null, last_at: '' }), { ...(from ? { from } : {}), ...(provider ? { provider } : {}) }); const where = `at >= '${from ?? ''}'${provider ? ` AND provider = '${provider}'` : ''}`; const want = db.prepare(`SELECT count(*) n, coalesce(sum(${T}),0) t, coalesce(sum(cache_read),0) r FROM usage WHERE ${where}`).get();
  checked += 1; if (mine.total.requests !== want.n || mine.total.total !== want.t || mine.total.cache_read !== want.r) wrong += 1;
  if (mine.bucket === 'day') for (const d of db.prepare(`SELECT date(at, 'localtime') d, sum(${T}) t FROM usage WHERE ${where} GROUP BY 1`).all()) { checked += 1; if (mine.series.filter((x) => x.at === d.d).reduce((a, x) => a + x.total, 0) !== d.t) wrong += 1; }
}
console.log(`periods, agents and local days compared with SQL: ${checked}, different: ${wrong}`); bad += wrong;
console.log(bad ? `\n${bad} DIFFERENCES` : '\nno differences');
