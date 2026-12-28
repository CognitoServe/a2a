/** Today (D-075): what needs the person, what happened since midnight, the sessions to go back to, and the calendar. */

import { $, ago, api, button, dur, el, fail, facts, NAME, page, plural, STATE, svgEl, view } from './dom.js';
import { budgetsView, budgetText } from './insights.js';
import { openReport } from './reports.js';
import { mark, openAt, resume, showFiltered } from './conversations.js';
import { named, usageView } from './usage.js';

/** Sessions as rows: state, name, where, when. The whole row opens the conversation. */
export function sessionRows(rows, { actions = true } = {}) {
  const ul = el('ul', 'rows');
  for (const r of rows) {
    const li = el('li');
    const main = button('', () => openAt(r.session_ref), 'row');
    const text = el('span', 'rowtext');
    text.append(el('span', 't', r.title || 'Untitled: no prompt recorded'), el('span', 'muted small', [NAME[r.provider], r.project && (r.branch ? r.project + ' (' + r.branch + ')' : r.project), ago(r.last_at)].filter(Boolean).join(' · ')));
    main.append(el('span', 'st ' + r.state.state, STATE[r.state.state]), text);
    li.append(main);
    if (actions) { const b = button('Pick up again', () => resume(r.session_ref), 'quiet-button'); b.setAttribute('aria-label', 'Pick up again: ' + (r.title || 'untitled session')); li.append(b); }
    ul.append(li);
  }
  return ul;
}

export const dayKey = (d: Date) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
export const dayName = (key: string, long = false) => new Date(key + 'T00:00:00').toLocaleDateString([], long ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'short', day: 'numeric', month: 'short' });
export const todayKey = () => dayKey(new Date());

/** One square per day that is still kept, darker to brighter by prompts sent; a day opens its conversations. */
export function calendar(days, keptDays: number) {
  const weeks = Math.max(4, Math.min(26, Math.ceil(keptDays / 7) + 1)); const size = 13; const gap = 3; const left = 30;
  const by = new Map<string, any>(days.map((d) => [d.day, d]));
  const now = new Date(); const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7) - (weeks - 1) * 7);
  const max = Math.max(1, ...days.map((d) => d.prompts || 0));
  const width = left + weeks * (size + gap); const height = 18 + 7 * (size + gap);
  const svg = svgEl('svg', { viewBox: '0 0 ' + width + ' ' + height, width, height, class: 'cal', role: 'img', 'aria-label': 'Activity per day; the same days are listed under "Days as a list"' });
  for (const [i, name] of [[0, 'Mon'], [2, 'Wed'], [4, 'Fri']] as [number, string][]) { const t = svgEl('text', { x: 0, y: 18 + i * (size + gap) + 10, class: 'axis' }); t.textContent = name; svg.append(t); }
  let month = -1; let labelled = -9;
  for (let w = 0; w < weeks; w++) {
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + w * 7 + i); if (d > now) continue;
      if (i === 0 && d.getMonth() !== month) { month = d.getMonth(); if (w - labelled >= 3) { labelled = w; const t = svgEl('text', { x: left + w * (size + gap), y: 11, class: 'axis' }); t.textContent = d.toLocaleDateString([], { month: 'short' }); svg.append(t); } }
      const key = dayKey(d); const n = by.get(key); const level = !n ? 0 : Math.max(1, Math.ceil(((n.prompts || 0) / max) * 4));
      const rect = svgEl('rect', { x: left + w * (size + gap), y: 18 + i * (size + gap), width: size, height: size, rx: 3, class: 'l' + level });
      const tip = svgEl('title', {}); tip.textContent = dayName(key) + ': ' + (n ? plural(n.prompts, 'prompt') + ', ' + plural(n.sessions, 'session') : 'nothing recorded'); rect.append(tip);
      if (n) { rect.classList.add('has'); rect.onclick = () => showFiltered({ from: key, to: key }).catch(fail); }
      svg.append(rect);
    }
  }
  const box = el('div', 'calbox'); box.append(svg);
  const key = el('div', 'calkey small muted'); key.append('Fewer prompts'); for (let i = 1; i <= 4; i++) key.append(el('i', 'l' + i)); key.append('More'); box.append(key);
  if (days.length) {
    const list = el('details'); list.append(el('summary', null, 'Days as a list')); const ul = el('ul', 'daylist');
    for (const d of [...days].reverse().slice(0, 60)) { const li = el('li'); li.append(button(dayName(d.day) + ': ' + plural(d.prompts, 'prompt') + ', ' + plural(d.sessions, 'session'), () => showFiltered({ from: d.day, to: d.day }), 'link')); ul.append(li); }
    list.append(ul); box.append(list);
  }
  return box;
}

export const totalsLine = (t) => [plural(t.sessions, 'session'), plural(t.prompts, 'prompt'), plural(t.tool_runs, 'tool run'), plural(t.failures, 'failure'), dur(t.active_ms) + ' of observed activity'].join(', ');

export async function todayView() {
  mark(null); view('today');
  const [t, s] = await Promise.all([api('/api/today'), api('/api/status')]);
  setUnread(t.unread);
  const { box, panel } = page('Today', button('Daily report', () => openReport()), el('span', 'muted pageside', new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })));
  const grid = el('div', 'twocol'); const left = el('div'); const right = el('div'); grid.append(left, right); box.append(grid);
  const into = (target: HTMLElement, name: string, ...children: (Node | string)[]) => { const p = panel(name, ...children); target.append(p); return p; };

  if (!t.recent.length) {
    into(left, 'Nothing recorded yet', el('p', null, 'Start a session in Claude Code, Codex or Antigravity. What needs you, and what happened today, appears here.'));
  } else {
    if (t.attention.length) into(left, 'Needs you', sessionRows(t.attention)).classList.add('strong');
    if (t.budgets.length) into(left, 'Budgets', ...t.budgets.map((b) => el('p', b.state === 'over' ? 'attention' : null, budgetText(b))), button('See budgets', budgetsView));
    else into(left, 'Needs you', el('p', 'muted', 'Nothing is waiting for an approval, and nothing has failed or gone quiet in the last two days.'));
    if (t.working.length) into(left, 'Working now', sessionRows(t.working, { actions: false }));
    if (t.your_turn.length) into(left, 'Finished, waiting for your next instruction', sessionRows(t.your_turn));
    const listed = new Set([...t.attention, ...t.working, ...t.your_turn].map((r) => r.session_ref));
    const recent = t.recent.filter((r) => !listed.has(r.session_ref));
    if (recent.length) into(left, 'Earlier sessions', sessionRows(recent));
  }

  const none = t.totals.sessions === 0;
  into(right, 'Since midnight',
    none ? el('p', 'muted', 'No activity yet today.') : facts([['Sessions', String(t.totals.sessions)], ['Prompts', String(t.totals.prompts)], ['Tool runs', String(t.totals.tool_runs)], ['Failures', String(t.totals.failures)], ['Observed activity', dur(t.totals.active_ms)], ['Waiting for you', dur(t.totals.waiting_for_you_ms)]]),
    ...(t.previous ? [el('p', 'muted small', 'Last active day, ' + dayName(t.previous.day) + ': ' + totalsLine(t.previous.totals) + '.')] : []));
  into(right, 'Tokens today',
    t.usage.requests ? facts(named(t.usage, ['total', 'input', 'output', 'hit', 'cost'])) : el('p', 'muted', 'No agent has reported token usage today.'),
    button('Open token usage', () => usageView({ period: t.usage.requests ? '1' : '30', provider: '', model: '', project: '' })));
  if (t.reported.length) {
    const list = el('div');
    for (const r of t.reported) { const item = button('', () => openAt(r.session_ref), 'rep'); item.append(el('span', 't', r.title || 'Untitled'), el('span', 'small', r.text)); list.append(item); }
    into(right, 'What the agents reported', list, el('p', 'muted small', 'Their own words from the last message of each session. A2A did not verify them.'));
  }
  into(right, 'Activity calendar', calendar(t.calendar, s.retention_days), el('p', 'muted small', 'History is kept for ' + plural(s.retention_days, 'day') + ' on this computer.'));
}

export function setUnread(n: number) {
  const b = $('unread'); b.hidden = n === 0; b.textContent = n > 99 ? '99+' : String(n);
  $('notify').setAttribute('aria-label', n ? 'Notifications, ' + n + ' new' : 'Notifications');
}
