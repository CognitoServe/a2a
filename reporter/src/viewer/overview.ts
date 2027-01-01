/** Overview (D-075, D-094): what the agents do and need now, what happened since midnight, the sessions to go back to, and the calendar. */

import { $, ago, api, button, clock, current, dayKey, dayName, dur, el, fail, facts, NAME, page, plural, STATE, svgEl, view } from './dom.js';
import { budgetsView, budgetText } from './insights.js';
import { openReport } from './reports.js';
import { mark, openAt, resume, showFiltered } from './conversations.js';
import { named, usageView } from './usage.js';

/** Sessions as rows: state, name, where, when. The whole row opens the conversation. */
export function sessionRows(rows, { actions = true } = {}) {
  const ul = el('ul', 'rows');
  for (const r of rows) {
    const li = el('li');
    const main = button('', () => openAt(r.session_ref), 'row'); main.dataset.key = r.session_ref;
    const text = el('span', 'rowtext');
    text.append(el('span', 't', r.title || 'Untitled: no prompt recorded'), el('span', 'muted small', [NAME[r.provider], r.project && (r.branch ? r.project + ' (' + r.branch + ')' : r.project), ago(r.last_at)].filter(Boolean).join(' · ')));
    main.append(el('span', 'st ' + r.state.state, STATE[r.state.state]), text);
    li.append(main);
    if (actions) { const b = button('Pick up again', () => resume(r.session_ref), 'quiet-button'); b.setAttribute('aria-label', 'Pick up again: ' + (r.title || 'untitled session')); li.append(b); }
    ul.append(li);
  }
  return ul;
}

/** What is known about a day of the calendar; a number nobody reported is unknown, never zero. */
export function dayFacts(d): [string, string][] {
  const tokens = d.usage ? named(d.usage, ['total'])[0][1] : '–';
  return [['Prompts', String(d.prompts)], ['Sessions', String(d.sessions)], ['Tokens', tokens === '–' ? 'Unknown' : tokens + (d.without_usage.length && !tokens.endsWith('+') ? '+' : '')], ['Active agents', d.agents.map((a) => NAME[a]).join(', ')]];
}

/** Keeps the day's tooltip at its square while the page scrolls under it. */
let follow = () => {};
document.addEventListener('scroll', () => follow(), { capture: true, passive: true });

/** The tooltip of the calendar: at once, above its square or below it, and always inside the window. */
function dayTip() {
  const tip = el('div', 'caltip'); tip.setAttribute('role', 'tooltip'); tip.setAttribute('aria-hidden', 'true'); tip.hidden = true; // a square's own label says the same
  const hide = () => { tip.hidden = true; follow = () => {}; };
  const show = (square: Element, name: string, rows: [string, string][]) => {
    tip.replaceChildren(el('strong', null, name), rows.length ? facts(rows) : el('div', 'muted', 'Nothing recorded')); tip.hidden = false;
    follow = () => {
      const at = square.getBoundingClientRect(); const { width, height } = tip.getBoundingClientRect(); const edge = 8;
      tip.style.left = Math.max(edge, Math.min(at.left + at.width / 2 - width / 2, document.documentElement.clientWidth - width - edge)) + 'px';
      tip.style.top = (at.top - height - edge >= edge ? at.top - height - edge : at.bottom + edge) + 'px';
    };
    follow();
  };
  return { tip, show, hide };
}

/** One square per day that is still kept, darker to brighter by prompts sent; a day tells its numbers and opens its conversations. */
export function calendar(days, keptDays: number) {
  const weeks = Math.max(4, Math.min(26, Math.ceil(keptDays / 7) + 1)); const size = 13; const gap = 3; const left = 30;
  const by = new Map<string, any>(days.map((d) => [d.day, d]));
  const now = new Date(); const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7) - (weeks - 1) * 7);
  const max = Math.max(1, ...days.map((d) => d.prompts || 0));
  const width = left + weeks * (size + gap); const height = 18 + 7 * (size + gap);
  const svg = svgEl('svg', { viewBox: '0 0 ' + width + ' ' + height, width, height, class: 'cal', role: 'group', 'aria-label': 'Activity per day; arrow keys move between days. The same days are listed under "Days as a list"' });
  const { tip, show, hide } = dayTip(); const squares: any[] = [];
  for (const [i, name] of [[0, 'Mon'], [2, 'Wed'], [4, 'Fri']] as [number, string][]) { const t = svgEl('text', { x: 0, y: 18 + i * (size + gap) + 10, class: 'axis' }); t.textContent = name; svg.append(t); }
  let month = -1; let labelled = -9;
  for (let w = 0; w < weeks; w++) {
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + w * 7 + i); if (d > now) continue;
      if (i === 0 && d.getMonth() !== month) { month = d.getMonth(); if (w - labelled >= 3) { labelled = w; const t = svgEl('text', { x: left + w * (size + gap), y: 11, class: 'axis' }); t.textContent = d.toLocaleDateString([], { month: 'short' }); svg.append(t); } }
      const key = dayKey(d); const n = by.get(key); const level = !n ? 0 : Math.max(1, Math.ceil(((n.prompts || 0) / max) * 4));
      const rect = svgEl('rect', { x: left + w * (size + gap), y: 18 + i * (size + gap), width: size, height: size, rx: 3, class: 'l' + level });
      const rows = n ? dayFacts(n) : []; const open = () => showFiltered({ from: key, to: key }).catch(fail);
      rect.setAttribute('role', n ? 'button' : 'img'); rect.setAttribute('aria-label', dayName(key) + ': ' + (rows.map(([k, v]) => k + ' ' + v).join(', ') || 'nothing recorded'));
      rect.setAttribute('tabindex', '-1'); rect.dataset.key = 'day-' + key;
      // A finger opens the day at once; only a mouse or pen hovers.
      rect.onpointerenter = (e: PointerEvent) => { if (e.pointerType !== 'touch') show(rect, dayName(key), rows); };
      rect.onpointerleave = hide; rect.onblur = hide;
      rect.onfocus = () => { for (const s of squares) s.setAttribute('tabindex', s === rect ? '0' : '-1'); if (rect.matches(':focus-visible')) show(rect, dayName(key), rows); };
      const at = squares.push(rect) - 1;
      rect.onkeydown = (e: KeyboardEvent) => {
        const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[e.key];
        if (step) { e.preventDefault(); squares[at + step]?.focus(); } else if (e.key === 'Escape') hide(); else if (n && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); }
      };
      if (n) { rect.classList.add('has'); rect.onclick = open; }
      svg.append(rect);
    }
  }
  squares.at(-1)?.setAttribute('tabindex', '0'); // one stop for the Tab key, at today
  const box = el('div', 'calbox'); box.append(svg, tip);
  const key = el('div', 'calkey small muted'); key.append('Fewer prompts'); for (let i = 1; i <= 4; i++) key.append(el('i', 'l' + i)); key.append('More'); box.append(key);
  if (days.length) {
    const list = el('details'); list.append(el('summary', null, 'Days as a list')); const ul = el('ul', 'daylist');
    for (const d of [...days].reverse().slice(0, 60)) { const li = el('li'); li.append(button(dayName(d.day) + ': ' + plural(d.prompts, 'prompt') + ', ' + plural(d.sessions, 'session'), () => showFiltered({ from: d.day, to: d.day }), 'link')); ul.append(li); }
    list.append(ul); box.append(list);
  }
  return box;
}

export const totalsLine = (t) => [plural(t.sessions, 'session'), plural(t.prompts, 'prompt'), plural(t.tool_runs, 'tool run'), plural(t.failures, 'failure'), dur(t.active_ms) + ' of observed activity'].join(', ');

const place = (r) => [r.project && (r.branch ? r.project + ' (' + r.branch + ')' : r.project), NAME[r.provider]].filter(Boolean).join(' · ');
/** Sessions as cards, for what happens now or needs the person; lit in the colour of the state when it does. */
export function sessionCards(rows) {
  const ul = el('ul', 'scards');
  for (const r of rows) {
    const li = el('li', 'scard ' + r.state.state); const main = button('', () => openAt(r.session_ref), 'open'); main.dataset.key = r.session_ref;
    const top = el('span', 'top'); top.append(el('span', 'st ' + r.state.state, STATE[r.state.state]), el('span', 'muted', ago(r.last_at)));
    main.append(top, el('span', 't', r.title || 'Untitled: no prompt recorded'), el('span', 'muted small', place(r)), el('span', 'why', r.state.attention || (r.state.state === 'working' ? 'Last event at ' + clock(r.last_at) : r.state.reason)));
    const foot = el('div', 'foot'); foot.append(el('span', null, plural(r.turns, 'turn')));
    if (r.state.state !== 'working') { const b = button('Pick up again', () => resume(r.session_ref), 'quiet-button'); b.setAttribute('aria-label', 'Pick up again: ' + (r.title || 'untitled session')); foot.append(b); }
    li.append(main, foot); ul.append(li);
  }
  return ul;
}

/** The answer to "do I need to do anything?": one sentence in the colour of the state it is about, over its counts. */
function hero(t) {
  const c = t.counts; const parts = [c.needs_approval && plural(c.needs_approval, 'session needs', 'sessions need') + ' your approval', c.failed && c.failed + ' failed'].filter(Boolean).join(', ');
  const [tone, text] = parts ? [c.needs_approval ? 'needs_approval' : 'failed', parts] : c.working ? ['working', c.working + (c.working === 1 ? ' agent is working' : ' agents are working')] : c.your_turn ? ['your_turn', plural(c.your_turn, 'session waits', 'sessions wait') + ' for your next instruction'] : ['ended', 'No agent is active'];
  const s = el('section', 'hero ' + tone); s.setAttribute('aria-label', 'Overview counts'); const head = el('div', 'heroline'); head.append(el('p', 'big', text)); if (c.quiet) head.append(el('p', 'muted', plural(c.quiet, 'session') + ' stopped without a final message.')); s.append(head);
  const dl = el('dl');
  for (const [state, label, n, meaning] of [['needs_approval', 'Needs approval', c.needs_approval, 'Waiting for a permission decision'], ['working', 'Working', c.working, 'An event arrived in the last minutes'], ['your_turn', 'Your turn', c.your_turn, 'Finished their last turn, in the last two days'], ['failed', 'Failed or quiet', c.failed + c.quiet, 'The last turn failed, or activity stopped without a final message']] as [string, string, number, string][]) {
    const d = el('div', n ? null : 'zero'); d.title = meaning; d.append(el('dt', 'st ' + state, label), el('dd', null, String(n))); dl.append(d);
  }
  const foot = el('div', 'herofoot'); const x = t.totals;
  for (const [label, value] of [['Sessions today', String(x.sessions)], ['Prompts', String(x.prompts)], ['Tool runs', String(x.tool_runs)], ['Failures', String(x.failures)], ['Observed activity', dur(x.active_ms)], ['Waiting for you', dur(x.waiting_for_you_ms)]]) { const e = el('span', null, label + ' '); e.append(el('b', null, value)); foot.append(e); }
  s.append(dl, foot); return s;
}

export async function overviewView() {
  mark(null); const here = view('overview', overviewView);
  await current(here, async () => { const [t, s] = await Promise.all([api('/api/today'), api('/api/status')]); return { ...t, retention_days: s.retention_days }; }, (t) => {
    setUnread(t.unread);
    const { box, panel } = page('Overview', el('span', 'muted pageside', new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })), button('Daily report', () => openReport()));
    box.append(hero(t));
    const listed = new Set([...t.attention, ...t.working].map((r) => r.session_ref));
    const section = (title: string, rows) => { const s = el('section', 'cardsection'); s.append(el('h2', null, title), sessionCards(rows)); box.append(s); };
    const urgent = t.attention.filter((r) => r.state.state !== 'quiet'); const quiet = t.attention.filter((r) => r.state.state === 'quiet');
    if (urgent.length) section('Needs your attention', urgent);
    if (t.working.length) section('Working now', t.working);
    const grid = el('div', 'twocol'); const left = el('div'); const right = el('div'); grid.append(left, right); box.append(grid);
    const into = (target: HTMLElement, name: string, ...children: (Node | string)[]) => { const p = panel(name, ...children); target.append(p); return p; };

    if (t.budgets.length) into(left, 'Budgets', ...t.budgets.map((b) => el('p', b.state === 'over' ? 'attention' : null, budgetText(b))), button('See budgets', budgetsView));
    if (!t.recent.length) into(left, 'Nothing recorded yet', el('p', null, 'Start a session in Claude Code, Codex or Antigravity. What needs you, and what happened today, appears here.'));
    if (t.your_turn.length) into(left, 'Finished, waiting for your next instruction', sessionRows(t.your_turn));
    if (quiet.length) into(left, 'Quiet, no final message', sessionRows(quiet));
    for (const r of t.your_turn) listed.add(r.session_ref);
    const recent = t.recent.filter((r) => !listed.has(r.session_ref) && r.state.state !== 'quiet');
    if (recent.length) into(left, 'Earlier sessions', sessionRows(recent));

    into(right, 'Tokens today',
      t.usage.requests ? facts(named(t.usage, ['total', 'input', 'output', 'hit', 'cost'])) : el('p', 'muted', 'No agent has reported token usage today.'),
      button('Open token usage', () => usageView({ period: t.usage.requests ? '1' : '30', provider: '', model: '', project: '' })));
    if (t.reported.length) {
      const list = el('div');
      for (const r of t.reported) { const item = button('', () => openAt(r.session_ref), 'rep'); item.append(el('span', 't', r.title || 'Untitled'), el('span', 'small', r.text)); list.append(item); }
      into(right, 'What the agents reported', list, el('p', 'muted small', 'Their own words from the last message of each session. A2A did not verify them.'));
    }
    into(right, 'Activity calendar', calendar(t.calendar, t.retention_days),
      ...(t.previous ? [el('p', 'muted small', 'Last active day, ' + dayName(t.previous.day) + ': ' + totalsLine(t.previous.totals) + '.')] : []),
      el('p', 'muted small', 'History is kept for ' + plural(t.retention_days, 'day') + ' on this computer.'));
  });
}

export function setUnread(n: number) {
  const b = $('unread'); b.hidden = n === 0; b.textContent = n > 99 ? '99+' : String(n);
  $('notify').setAttribute('aria-label', n ? 'Notifications, ' + n + ' new' : 'Notifications');
}
