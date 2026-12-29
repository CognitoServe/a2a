// The installed Activity page against the database, read-only, yes or no only: no amount, title, project or link is printed.
import { DatabaseSync } from 'node:sqlite'; import { homedir } from 'node:os'; import { join } from 'node:path'; import { readFileSync } from 'node:fs';
import { reportTime } from '../../../reporter/dist/src/time-report.js'; import { readGaps } from '../../../reporter/dist/src/health.js';
const root = join(homedir(), '.a2a'); const l = new URL(JSON.parse(readFileSync(join(root, 'personal/viewer.json'), 'utf8')).link); const db = new DatabaseSync(join(root, 'personal/history.db'), { readOnly: true });
const get = async (p, token = l.hash.slice(1)) => { const t = performance.now(); const r = await fetch(l.origin + p, { headers: { Authorization: `Bearer ${token}` } }); return { status: r.status, ms: Math.round(performance.now() - t), body: await r.json().catch(() => null) }; };
const key = (ago) => { const d = new Date(); const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ago); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; }; const at = (k) => new Date(`${k}T00:00:00`).toISOString();
// Up to yesterday, so that sessions at work now change nothing between the two answers.
for (const [name, q, f] of [['all until yesterday', '', {}], ['yesterday', `&from=${key(1)}`, { from: at(key(1)) }], ['Claude Code', '&provider=claude-code', { provider: 'claude-code' }], ['Codex', '&provider=codex', { provider: 'codex' }], ['Antigravity', '&provider=antigravity', { provider: 'antigravity' }]]) {
  const a = await get(`/api/activity?to=${key(1)}${q}`); const r = await reportTime((s) => db.prepare(s), { conversationInfo: () => ({ title: null, last_at: '' }) }, { ...f, to: at(key(0)) }, readGaps(join(root, 'reporter')));
  console.log(`${name}: ${a.status}, ${a.ms} ms, equals the database: ${JSON.stringify([a.body.total, a.body.counts, a.body.series]) === JSON.stringify([r.total, r.counts, r.series])}; has something in it: ${a.body.session_count > 0}`);
}
console.log('today:', (await get(`/api/activity?from=${key(0)}`)).status, '| wrong filter:', (await get('/api/activity?from=yesterday')).status, '| without the token:', (await get('/api/activity', '')).status, '| script of the page:', (await fetch(`${l.origin}/viewer/filters.js`)).status);
