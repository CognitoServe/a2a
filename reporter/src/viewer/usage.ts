/** Usage: the token counts the agents export (D-061). */

import { $, api, bars, el, fail, fmt, NAME, nothingReported, split, SUM_HEAD, sumCells, table, usd, view } from './dom.js';
import { mark, openAt } from './conversations.js';
import { tabs } from './insights.js';

function fillDays(daily) {
  const byDay = new Map(daily.map((d) => [d.day, d])); const out: any[] = []; const today = new Date();
  for (let i = 29; i >= 0; i--) { const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i); const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); out.push(byDay.get(key) || { day: key, total: 0, input: 0, cache_read: 0, cache_write: 0, output: 0, requests: 0 }); }
  return out;
}
export async function usageView(projectFilter?: string) {
  mark(null); view('usage');
  const d = $('detail'); const u = await api('/api/usage'); const st = await api('/api/status');
  const box = el('div', 'usage'); d.replaceChildren(box);
  const head = el('div', 'bar'); head.append(el('h1', null, 'Usage')); box.append(head, tabs('usage'));
  box.append(el('p', 'muted small', 'Token counts the agents themselves export (OpenTelemetry), kept only on this computer and deleted with their conversations. Input excludes cache reads and writes; Codex input is calculated as its reported input minus cached tokens. Thinking is part of output.'));
  if (!u.providers.length) {
    const empty = el('div', 'task'); empty.append(el('h2', null, 'No usage recorded yet'), el('p', null, st.usage_port ? 'A2A is listening for usage on 127.0.0.1:' + st.usage_port + '. Claude Code and Codex send it from their next new session, Antigravity after it was closed and opened again.' : 'A2A is not listening for usage. Run "a2a usage enable" in a terminal to see the change it makes to the agents\' settings, then add --yes to apply it. If you did that already, its port may be in use.')); box.append(empty); return;
  }
  const p = u.periods; const days = fillDays(u.daily); const active = days.filter((x) => x.total > 0); const high = active.reduce((a, b) => (b.total > (a ? a.total : -1) ? b : a), null);
  const cards = el('div', 'cards');
  for (const [label, s, extra] of [['Today', p.today], ['Yesterday', p.yesterday], ['Last 7 days', p.last_7_days], ['Last 30 days', p.last_30_days], ['Daily average (30 days)', { total: Math.round(p.last_30_days.total / 30), requests: null }, active.length + (active.length === 1 ? ' active day' : ' active days')], ['Highest day', high || { total: 0 }, high ? high.day : 'none']]) {
    const c = el('div', 'card'); c.append(el('div', 'muted small', label), el('div', 'big', nothingReported(s) ? 'not reported' : fmt(s.total)), el('div', 'muted small', extra || (s.requests + (s.requests === 1 ? ' request' : ' requests')))); cards.append(c);
  }
  box.append(cards);
  const sec = (title, ...children) => { const s = el('section', 'task'); s.append(el('h2', null, title), ...children); box.append(s); };
  sec('Last 30 days: where the tokens went', split(p.last_30_days), el('p', 'muted small', p.last_30_days.total ? 'Cache read is input served from the prompt cache. ' + (p.last_30_days.missing_input + p.last_30_days.missing_output ? (p.last_30_days.missing_input + p.last_30_days.missing_output) + ' request numbers were not reported and are not counted as zero.' : 'Every request reported all numbers.') : 'No usage in the last 30 days.'));
  sec('Daily (last 30 days)', bars(days, 'day', (r) => r.day));
  sec('Weekly (weeks starting Monday)', bars(u.weekly, 'week', (r) => 'week of ' + r.week));
  sec('By agent', table(['Agent', ...SUM_HEAD, 'API-equivalent estimate'], u.providers.map((r) => ({ cells: [NAME[r.provider], ...sumCells(r), r.provider === 'claude-code' ? usd(r.cost_usd) : 'not reported'] }))),
    el('p', 'muted small', "Cost is Claude Code's own estimate at API list prices for " + (u.providers.find((x) => x.provider === 'claude-code') || { cost_requests: 0 }).cost_requests + ' requests. It is not what a Pro, Max or ChatGPT subscription charges you. Codex reports no cost, and A2A has no verified price for its models, so none is shown. Antigravity reports no cost either.'));
  if (u.surfaces.length) sec('Antigravity by program', table(['Program', ...SUM_HEAD], u.surfaces.map((r) => ({ cells: [{ app: 'Desktop app', cli: 'CLI' }[r.surface] || 'Not known', ...sumCells(r)] }))), el('p', 'muted small', "A subagent's tokens count for its main conversation. A request that failed is counted as a request; its tokens are unknown."));
  sec('By model', table(['Agent', 'Model', ...SUM_HEAD], u.models.map((r) => ({ cells: [NAME[r.provider], r.model || 'not reported', ...sumCells(r)] }))));
  sec('By project', table(['Project', 'Sessions', ...SUM_HEAD], u.projects.map((r) => ({ cells: [r.project || 'No project', String(r.sessions), ...sumCells(r)], onclick: () => usageView(r.project === null ? '' : r.project).catch(fail) }))), el('p', 'muted small', 'Choose a project to list only its sessions.'));
  const sessions = u.sessions.filter((s) => projectFilter === undefined || (s.project || '') === projectFilter);
  const totals = u.sessions.map((s) => s.total).sort((a, b) => a - b); const median = totals.length ? totals[Math.floor(totals.length / 2)] : 0;
  const flag = (s) => totals.length >= 5 && median > 0 && s.total > 3 * median ? ' · over 3× your median session' : '';
  const title = projectFilter === undefined ? 'Sessions by usage' : 'Sessions in ' + (projectFilter || 'no project');
  const clear = el('button', null, 'Show all sessions'); clear.type = 'button'; clear.onclick = () => usageView().catch(fail);
  sec(title, ...(projectFilter === undefined ? [] : [clear]), table(['Session', 'Agent', 'Project', 'Turns', 'Avg per turn', ...SUM_HEAD], sessions.map((s) => ({ cells: [(s.title || 'Untitled') + flag(s), NAME[s.provider], s.project || '', String(s.turns), s.turns ? fmt(Math.round(s.total / s.turns)) : '', ...sumCells(s)], onclick: () => openAt(s.session_ref).catch(fail) }))), el('p', 'muted small', 'Open a session to see usage per turn.'));
  sec('Plan limits', el('p', null, 'Unavailable. None of the agents reports subscription limits in its telemetry, and A2A does not guess them from token counts. Claude Code shows its 5-hour and weekly limits only to its own status line.'));
}
