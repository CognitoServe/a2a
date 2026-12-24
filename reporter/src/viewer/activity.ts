/** Activity: observed events and the times measured between them (D-064). */

import { $, api, dur, el, fail, NAME, simpleBars, table, view, when } from './dom.js';
import { mark, openAt } from './conversations.js';

export async function activityView(opts?: object) {
  mark(null); view('activity');
  const o = Object.assign({ days: 7, idle: 5, quiet: 15 }, opts || {});
  const d = $('detail'); const a = await api('/api/activity?days=' + o.days + '&idle=' + o.idle + '&quiet=' + o.quiet);
  const box = el('div', 'usage'); d.replaceChildren(box);
  const head = el('div', 'bar'); head.append(el('h1', null, 'Activity'));
  const sel = el('select'); for (const n of [1, 7, 30, 90]) { const op = el('option', null, n === 1 ? 'Last 24 hours' : 'Last ' + n + ' days'); op.value = String(n); sel.append(op); } sel.value = String(o.days);
  sel.onchange = () => activityView(Object.assign({}, o, { days: Number(sel.value) })).catch(fail); head.append(sel); box.append(head);
  box.append(el('p', 'muted small', 'From events the agents reported (observed) and times measured between them (derived). Time is not work done: an agent can be busy or idle without events, and A2A cannot tell which. Active time counts gaps of at most ' + a.idle_minutes + ' min between events.'));
  if (!a.sessions.length) { box.append(el('div', 'task', 'No activity recorded in this period.')); return; }
  const t = a.totals; const cards = el('div', 'cards');
  const failures = t.tool_failures + t.turn_failures;
  for (const [label, value, sub] of [['Sessions', String(t.sessions), t.turns + ' prompts'], ['Observed active time', dur(t.active_ms), 'derived'], ['Waiting for you', dur(t.waiting_for_you_ms), 'turn end → your next prompt'], ['Waiting for approval', dur(t.waiting_for_approval_ms), 'permission request → next event'], ['Tool runs', String(Object.values<number>(t.tools).reduce((x, y) => x + y, 0)), 'observed'], ['Failures', String(failures), t.tool_failures + ' tool, ' + t.turn_failures + ' turn; ' + t.repeated_failure_runs + (t.repeated_failure_runs === 1 ? ' run' : ' runs') + ' of 3+'], ['Prompts sent mid-turn', String(t.unfinished_turns), 'a prompt arrived before the previous turn ended (yours, or a background-task notice)']]) {
    const c = el('div', 'card'); c.append(el('div', 'muted small', label), el('div', 'big', value), el('div', 'muted small', sub)); cards.append(c);
  }
  box.append(cards);
  const sec = (title, ...children) => { const s = el('section', 'task'); s.append(el('h2', null, title), ...children); box.append(s); };
  sec('Observed active time per day', simpleBars(a.daily, (r) => r.active_ms, (r) => r.day, (r) => r.day + ': ' + dur(r.active_ms) + ', ' + r.sessions + ' sessions, ' + r.events + ' events'));
  sec('Tool activity (observed)', table(['Category', 'Runs'], Object.entries<number>(t.tools).sort((x, y) => y[1] - x[1]).map(([k, n]) => ({ cells: [k, String(n)] }))));
  sec('By project', table(['Project', 'Sessions', 'Prompts', 'Active', 'Failures'], a.projects.map((p) => ({ cells: [p.project || 'No project', String(p.sessions), String(p.turns), dur(p.active_ms), String(p.tool_failures)] }))));
  const quietNote = (s) => s.no_activity_for_ms ? 'No event for ' + dur(s.no_activity_for_ms) + ' (inferred; it may be running a long command)' : '';
  sec('Sessions', table(['Session', 'Agent', 'Length', 'Active', 'Waiting for you', 'Approval wait', 'Tools', 'Failures', 'Mid-turn prompts', 'Note'], a.sessions.map((s) => ({ cells: [s.title || 'Untitled', NAME[s.provider], dur(s.duration_ms), dur(s.active_ms), dur(s.waiting_for_you_ms), dur(s.waiting_for_approval_ms), String(Object.values<number>(s.tools).reduce((x, y) => x + y, 0)), String(s.tool_failures + s.turn_failures) + (s.repeated_failure_runs ? ' (' + s.repeated_failure_runs + (s.repeated_failure_runs === 1 ? ' run' : ' runs') + ' of 3+)' : ''), String(s.unfinished_turns), quietNote(s)], onclick: () => openAt(s.session_ref).catch(fail) }))),
    el('p', 'muted small', '"No event" appears when the last event is a tool start, permission request or prompt older than ' + a.quiet_minutes + ' min.'));
  if (a.agent_reports.length) {
    const list = el('div');
    for (const r of a.agent_reports) {
      const item = el('div', 'rep'); item.append(el('div', 't', (r.title || 'Untitled') + ' · ' + NAME[r.provider] + ' · ' + when(r.last_at)));
      for (const x of r.reported) item.append(el('div', 'small', 'Says: ' + x));
      for (const x of r.problems) item.append(el('div', 'small bad', 'Mentions: ' + x));
      item.onclick = () => openAt(r.session_ref).catch(fail); list.append(item);
    }
    sec('What the agents report (their own words, not verified)', list);
  }
}
