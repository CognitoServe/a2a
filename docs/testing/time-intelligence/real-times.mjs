// The report over the real event times of this computer against a second calculation. Reads types and times only, read-only;
// no titles, prompts or replies, and it prints only whether both agree.   node real-times.mjs
import { DatabaseSync } from 'node:sqlite'; import { join } from 'node:path'; import { homedir } from 'node:os';
import { reportTime } from '../../../reporter/dist/src/time-report.js'; import { readGaps } from '../../../reporter/dist/src/health.js'; import { readdirSync } from 'node:fs';
const root = join(homedir(), '.a2a'); const db = new DatabaseSync(join(root, 'personal', 'history.db'), { readOnly: true }); db.exec('BEGIN');
const gaps = readGaps(join(root, 'reporter')); const store = { conversationInfo: (r) => ({ title: null, last_at: '' }) }; const now = Date.now();
const same = (name, a, b) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log(`${ok ? 'equal    ' : 'DIFFERENT'} ${name}`); if (!ok) process.exitCode = 1; };
const r = await reportTime((q) => db.prepare(q), store, {}, gaps, now);
// Turn lengths again: prompt to the next stop with nothing in between that ends or restarts it, less each request's wait.
const conv = new Set(db.prepare('SELECT session_ref FROM conversations').all().map((c) => c.session_ref)); const lengths = []; let prompts = 0; const by = Map.groupBy(db.prepare('SELECT session_ref, at, type FROM timeline ORDER BY at, id').all(), (e) => e.session_ref); const work = [];
for (const [ref, list] of by) { if (!conv.has(ref)) continue; const t = list.map((e) => Date.parse(e.at));
  list.forEach((e, i) => { if (e.type !== 'prompt_submit') return; prompts++; const j = list.findIndex((x, k) => k > i && ['prompt_submit', 'agent_stop', 'agent_turn_failure', 'session_end', 'agent_exit'].includes(x.type)); if (j < 0 || !list[j].type.startsWith('agent_') || list[j].type === 'agent_exit') return;
    let wait = 0; for (let k = i; k < j; k++) if (list[k].type === 'permission_request') wait += t[k + 1] - t[k]; else work.push([t[k], t[k + 1]]); if (!gaps.some((g) => Date.parse(g.from) < t[j] && Date.parse(g.to) > t[i])) lengths.push(t[j] - t[i] - wait); }); }
lengths.sort((a, b) => a - b); const m = lengths.length; same('prompts', r.counts.prompts, prompts); same('turns with a known length', r.counts.turns, m); same('slowest turns', r.slowest.map((s) => s.ms), lengths.slice(-10).reverse()); same('typical turn', r.counts.typical_ms, m ? (lengths[Math.floor(m / 2)] + lengths[Math.floor((m - 1) / 2)]) / 2 : null);
const sum = (list) => list.reduce((a, d) => a + d.working_ms, 0); same('days add up to the total', sum(r.series), r.total.working_ms); same('no day has more than 25 hours', r.series.every((d) => d.working_ms + d.approval_ms + d.waiting_ms + d.idle_ms + d.unknown_ms <= 25 * 3600e3), true);
// Clock time of the finished turns alone, merged by hand, can only be less than all work; with unknown time removed it must fit in.
work.sort((a, b) => a[0] - b[0]); let merged = 0, end = 0; for (const [a, b] of work) { if (b > end) { merged += b - Math.max(a, end); end = b; } } const gap = r.not_recording_ms; same('finished turns fit in the working time', merged <= r.total.working_ms + gap + 1, true);
for (const p of r.providers) { const f = await reportTime((q) => db.prepare(q), store, { provider: p.provider }, gaps, now); same(`${p.provider}: filter and row`, [f.total.working_ms, f.counts.turns, f.counts.typical_ms], [p.working_ms, p.turns, p.typical_ms]); } db.exec('ROLLBACK'); db.close();
