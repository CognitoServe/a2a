/**
 * Usage beyond the totals (D-079): agents, models and sessions side by side, budgets, and failures that come back.
 * Every number says how sure it is. A number an agent does not give is "not reported", never zero.
 */

import { AGENT_COLOR, ago, api, axis, button, chartWidth, dur, el, field, fmt, json, NAME, page, plural, select, svgEl, table, usd, view, when } from './dom.js';
import { mark, openAt } from './conversations.js';

const MEANING: Record<string, string> = {
  Reported: 'The agent sent this number itself.',
  Observed: 'Counted by A2A from events the agent reported.',
  Calculated: 'Arithmetic on reported or observed numbers.',
  Estimated: 'The agent’s own estimate at API list prices. It is not a bill.',
  Unavailable: 'The agent does not give this to A2A, and A2A does not guess it.',
};
export const quality = (name: string) => { const s = el('span', 'quality ' + name.toLowerCase(), name); s.title = MEANING[name]; return s; };
const legend = (...names: string[]) => { const p = el('p', 'muted small keys'); for (const n of names) p.append(quality(n), ' ' + MEANING[n] + ' '); return p; };

const TABS: [string, string, () => Promise<unknown>][] = [];
/** The parts of the Usage page; the shown one is marked. */
export function tabs(current: string) {
  const nav = el('nav', 'tabs'); nav.setAttribute('aria-label', 'Usage');
  for (const [id, label, show] of TABS) { const b = button(label, show, id === current ? 'on' : ''); if (id === current) b.setAttribute('aria-current', 'page'); nav.append(b); }
  return nav;
}
export const addTab = (id: string, label: string, show: () => Promise<unknown>) => { if (!TABS.some(([t]) => t === id)) TABS.push([id, label, show]); };

const percent = (v: number | null) => (v === null ? 'not reported' : (v * 100).toFixed(v < 0.1 ? 1 : 0) + '%');
const rate = (v: number | null) => (v === null ? '–' : percent(v));
const number = (v: number | null) => (v === null ? 'not reported' : fmt(Math.round(v)));
const one = (v: number | null) => (v === null ? '–' : v.toFixed(1));

let days = 30;
const period = (again: () => Promise<unknown>) => { const s = select([['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']], String(days)); s.setAttribute('aria-label', 'Period'); s.onchange = () => { days = Number(s.value); void again(); }; return s; };

/** A table with one column per thing compared; each row says how sure its numbers are. */
function sideBySide(names: (string | Node)[], rows: [string, string, string[]][]) {
  const t = table(['', ...names.map(() => ''), 'How sure'], rows.map(([label, sure, cells]) => ({ cells: [label, ...cells, quality(sure)] })));
  t.classList.add('side'); const head = t.querySelectorAll('th'); names.forEach((n, i) => head[i + 1].replaceChildren(n)); return t;
}

/** One line per agent over the weeks; a week without a number leaves a gap. */
function weekLines(weeks, valueOf: (e) => number | null, label: string, format: (v: number) => string) {
  const agents = Object.keys(NAME).filter((a) => weeks.some((w) => w.providers[a] && valueOf(w.providers[a]) !== null));
  if (!agents.length) return el('p', 'muted', 'No agent reported token usage in the last 12 weeks.');
  const values = (a: string): (number | null)[] => weeks.map((w) => (w.providers[a] ? valueOf(w.providers[a]) : null));
  const max = Math.max(1e-9, ...agents.flatMap((a) => values(a).map((v) => v ?? 0))); const w = chartWidth(), h = 110; const x = (i: number) => ((i + 0.5) * w) / weeks.length; const y = (v: number) => h - 6 - (v / max) * (h - 16);
  const svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + (h + 18), class: 'chart lines', role: 'img', 'aria-label': label + ' per week, by agent' });
  svg.append(svgEl('line', { x1: 0, x2: w, y1: h - 6, y2: h - 6, class: 'base' }));
  for (const a of agents) {
    const v = values(a); let d = '';
    v.forEach((n, i) => { if (n !== null) d += (i > 0 && v[i - 1] !== null ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(n).toFixed(1); });
    const path = svgEl('path', { d }); path.style.stroke = AGENT_COLOR[a]; svg.append(path);
    v.forEach((n, i) => { if (n === null) return; const c = svgEl('circle', { cx: x(i), cy: y(n), r: 4 }); c.style.fill = AGENT_COLOR[a]; svg.append(c); });
  }
  weeks.forEach((week, i) => { const hit = svgEl('rect', { x: (i * w) / weeks.length, y: 0, width: w / weeks.length, height: h, class: 'hit' }); const tip = svgEl('title', {}); tip.textContent = 'Week of ' + week.week + ': ' + (agents.filter((a) => values(a)[i] !== null).map((a) => NAME[a] + ' ' + format(values(a)[i] as number)).join(', ') || 'not reported'); hit.append(tip); svg.append(hit); });
  axis(svg, weeks, (r) => 'week of ' + r.week, w, h);
  const keys = el('div', 'legend tight'); for (const a of agents) { const last = values(a).filter((v) => v !== null).at(-1) as number; const s = el('span', null, NAME[a] + ', latest ' + format(last)); s.style.setProperty('--c', AGENT_COLOR[a]); keys.append(s); }
  const box = el('div'); box.append(keys, svg); return box;
}

export async function compareView(chosen: string[] = []) {
  mark(null); const here = view('usage', () => compareView(chosen));
  const [c, list] = await Promise.all([api('/api/compare?days=' + days), api('/api/conversations?limit=60')]);
  if (!here()) return;
  const { box, panel } = page('Compare', period(() => compareView(chosen))); box.append(tabs('compare'));
  if (!c.providers.length) { panel('Nothing to compare yet', el('p', null, 'No activity was recorded in this period.')); return; }
  const p = c.providers;
  panel('Agents', sideBySide(p.map((x) => NAME[x.provider]), [
    ['Sessions', 'Observed', p.map((x) => String(x.sessions))],
    ['Prompts per session', 'Calculated', p.map((x) => one(x.prompts_per_session))],
    ['Observed activity', 'Calculated', p.map((x) => dur(x.active_ms))],
    ['Activity per prompt', 'Calculated', p.map((x) => (x.active_per_prompt_ms === null ? '–' : dur(x.active_per_prompt_ms)))],
    ['Tool runs', 'Observed', p.map((x) => String(x.tool_runs))],
    ['Tool runs that failed', 'Calculated', p.map((x) => rate(x.tool_failure_rate))],
    ['Tokens', 'Reported', p.map((x) => (x.tokens ? fmt(x.tokens.total) + (x.tokens.incomplete ? ' (some missing)' : '') : 'not reported'))],
    ['Tokens per prompt', 'Calculated', p.map((x) => number(x.tokens_per_prompt))],
    ['Input served from cache', 'Calculated', p.map((x) => percent(x.cache_share))],
    ['API-equivalent cost', 'Estimated', p.map((x) => (x.tokens ? usd(x.tokens.cost_usd) : 'not reported'))],
  ]), el('p', 'muted small', 'These numbers describe different work, so they do not say which agent is better. Tokens per prompt counts only sessions that reported usage.'), legend('Reported', 'Observed', 'Calculated', 'Estimated'));

  if (c.models.length) panel('Models', table(['Model', 'Agent', 'Sessions', 'Tokens', 'Per request', 'Output share', 'API-equivalent cost'], c.models.map((m) => ({ cells: [m.model || 'Not reported', NAME[m.provider], String(m.sessions), m.tokens ? fmt(m.tokens.total) : 'not reported', number(m.tokens_per_request), percent(m.output_share), m.tokens ? usd(m.tokens.cost_usd) : 'not reported'] }))));

  panel('Token efficiency, last 12 weeks', el('h2', null, 'Tokens per prompt'), weekLines(c.weeks, (e) => e.tokens_per_prompt, 'Tokens per prompt', (v) => fmt(Math.round(v))),
    el('h2', null, 'Input served from cache'), weekLines(c.weeks, (e) => e.cache_share, 'Input served from cache', (v) => percent(v)),
    el('p', 'muted small', 'Calculated from what the agents report. A longer task uses more tokens per prompt, so a rise is not a fault.'));

  // ---------- sessions
  const options: [string, string][] = [['', 'Choose a session'], ...list.conversations.map((s) => [s.session_ref, (s.title || 'Untitled').slice(0, 60) + ' · ' + NAME[s.provider]] as [string, string])];
  const picks = [0, 1, 2, 3].map((i) => { const s = select(options, chosen[i] || ''); s.onchange = () => compareView(picks.map((x) => x.value).filter(Boolean)); return s; });
  const row = el('div', 'inline'); picks.slice(0, Math.min(4, Math.max(2, chosen.length + 1))).forEach((s, i) => row.append(field('Session ' + (i + 1), s)));
  const section = panel('Sessions', row);
  if (chosen.length < 2) { section.append(el('p', 'muted small', 'Choose two to four of your latest sessions to see them side by side.')); return; }
  const { sessions } = await api('/api/compare?sessions=' + chosen.join(','));
  const a = (f: (x) => string) => sessions.map((s) => (s.activity ? f(s.activity) : 'no events kept'));
  section.append(sideBySide(sessions.map((s) => button(s.title || 'Untitled', () => openAt(s.session_ref), 'link')), [
    ['Agent and project', 'Observed', sessions.map((s) => [NAME[s.provider], s.project].filter(Boolean).join(' · '))],
    ['Models', 'Reported', sessions.map((s) => s.models.join(', ') || 'not reported')],
    ['Prompts', 'Observed', a((x) => String(x.prompts))],
    ['First to last event', 'Calculated', a((x) => dur(x.duration_ms))],
    ['Observed activity', 'Calculated', a((x) => dur(x.active_ms))],
    ['Waiting for you', 'Calculated', a((x) => dur(x.waiting_for_you_ms))],
    ['Tool runs', 'Observed', a((x) => x.tool_runs + (x.tool_runs ? ' (' + Object.entries(x.tools).map(([k, n]) => n + ' ' + k).join(', ') + ')' : ''))],
    ['Failures', 'Observed', a((x) => x.tool_failures + ' tool, ' + x.turn_failures + ' turn')],
    ['Tokens', 'Reported', sessions.map((s) => (s.tokens ? fmt(s.tokens.total) : 'not reported'))],
    ['Tokens per prompt', 'Calculated', sessions.map((s) => number(s.tokens_per_prompt))],
    ['API-equivalent cost', 'Estimated', sessions.map((s) => (s.tokens ? usd(s.tokens.cost_usd) : 'not reported'))],
  ]));
  section.scrollIntoView({ block: 'start' });
}

// ---------- budgets
const MEASURE: Record<string, string> = { tokens: 'Tokens', prompts: 'Prompts', cost: 'API-equivalent cost ($)' };
const EACH: Record<string, string> = { day: 'per day', week: 'per week', month: 'per month' };
const amount = (b, n: number) => (b.measure === 'cost' ? '$' + n.toFixed(2) : fmt(n));
const budgetLabel = (b) => [b.provider ? NAME[b.provider] : 'All agents', b.project, MEASURE[b.measure].toLowerCase().replace(' ($)', '').replace('api', 'API') + ' ' + EACH[b.period]].filter(Boolean).join(' · ');
/** One line for the Today page. */
export const budgetText = (b) => (b.state === 'over' ? 'Reached: ' : 'Near: ') + budgetLabel(b) + ', ' + amount(b, b.used) + ' of ' + amount(b, b.limit) + '.';

export async function budgetsView() {
  mark(null); const here = view('usage', budgetsView);
  const [{ budgets }, { projects }] = await Promise.all([api('/api/budgets'), api('/api/projects?days=90')]);
  if (!here()) return;
  const { box, panel } = page('Budgets'); box.append(tabs('budgets'));
  const plain = (b) => ({ id: b.id, measure: b.measure, period: b.period, limit: b.limit, provider: b.provider, project: b.project });
  const save = async (next) => { await api('/api/budgets', json('PUT', { budgets: next })); await budgetsView(); };
  const list = el('div');
  for (const b of budgets) {
    const row = el('div', 'budget'); const share = b.used === null ? 0 : Math.min(1, b.used / b.limit);
    const name = budgetLabel(b);
    const bar = el('div', 'meter ' + b.state); const fill = el('span'); fill.style.width = (share * 100).toFixed(1) + '%'; bar.append(fill);
    bar.setAttribute('role', 'meter'); bar.setAttribute('aria-label', name); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', String(b.limit)); bar.setAttribute('aria-valuenow', String(b.used ?? 0));
    const state = b.state === 'over' ? 'Reached' : b.state === 'near' ? 'Near the budget' : b.state === 'unknown' ? 'Unknown: nothing was reported' : '';
    const text = el('div', 'budgettext'); text.append(el('strong', null, name), el('span', null, b.used === null ? 'not reported' : amount(b, b.used) + ' of ' + amount(b, b.limit) + ' (' + Math.round((b.used / b.limit) * 100) + '%)'));
    const foot = el('div', 'muted small', [state, 'since ' + new Date(b.since).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }), b.not_counted.length ? b.not_counted.map((p) => NAME[p]).join(' and ') + ' reported no ' + b.measure + ', so not counted' : ''].filter(Boolean).join(' · '));
    const main = el('div'); main.append(text, bar, foot); row.append(main, button('Remove', () => save(budgets.filter((x) => x.id !== b.id).map(plain)))); list.append(row);
  }
  const measure = select(Object.entries(MEASURE), 'tokens'); const span = select(Object.entries(EACH), 'day');
  const provider = select([['', 'All agents'], ...Object.entries(NAME)], ''); const project = select([['', 'All projects'], ...projects.map((p) => [p.project, p.project] as [string, string])], '');
  const limit = el('input'); limit.type = 'number'; limit.min = '1'; limit.step = 'any'; limit.placeholder = 'for example 5000000';
  const error = el('p', 'error small'); error.setAttribute('role', 'alert');
  const form = el('div', 'inline'); form.append(field('Count', measure), field('Period', span), field('Budget', limit), field('Agent', provider), field('Project', project));
  const add = button('Add budget', async () => { error.textContent = ''; try { await save([...budgets.map(plain), { measure: measure.value, period: span.value, limit: Number(limit.value), provider: provider.value || null, project: project.value || null }]); } catch (e: any) { error.textContent = e.message; } }, 'primary');
  panel(budgets.length ? plural(budgets.length, 'budget') : 'No budget yet', ...(budgets.length ? [list] : [el('p', null, 'Set an amount of tokens, prompts or estimated cost, and A2A tells you at 80% and when it is reached.')]), el('h2', null, 'Add a budget'), form, error, add,
    el('p', 'muted small', 'A budget only informs you: A2A never stops or limits an agent. Alerts appear on the Today page, and as notifications if you turned those on. Budgets are your own numbers, not the limits of your subscription.'));
  panel('Subscription limits', quality('Unavailable'), el('p', null, 'None of the agents gives A2A its 5-hour, weekly or plan limits, and A2A does not guess them from token counts. Look them up in the agent itself.'));
}

// ---------- failures
export async function patternsView() {
  mark(null); const here = view('usage', patternsView);
  const r = await api('/api/patterns?days=' + days);
  if (!here()) return;
  const { box, panel } = page('Recurring failures', period(patternsView)); box.append(tabs('patterns'));
  if (!r.patterns.length) panel('Nothing recurring', el('p', null, 'No kind of failure came back three times or more in at least two sessions.'));
  else {
    const list = el('div');
    for (const p of r.patterns) {
      const item = el('div', 'pattern'); const names = el('div', 'assoc');
      for (const s of p.sessions) names.append(button((s.title || 'Untitled') + ' (' + s.failures + ')', () => openAt(s.session_ref), 'link'));
      item.append(el('strong', null, (p.activity === null ? 'Turns that failed' : 'Failed: ' + p.activity) + ' · ' + NAME[p.provider] + (p.project ? ' · ' + p.project : '')),
        el('div', 'small', plural(p.failures, 'failure') + ' in ' + plural(p.session_count, 'session') + (p.rate === null ? '' : ', ' + rate(p.rate) + ' of ' + p.runs + (p.activity === null ? ' prompts' : ' runs')) + ', last ' + ago(p.last_at)), names);
      list.append(item);
    }
    panel(plural(r.patterns.length, 'recurring kind') + ' of failure', list);
  }
  if (r.in_a_row.length) panel('Three or more failures in a row', table(['Session', 'Agent', 'Times', 'Last activity'], r.in_a_row.slice(0, 20).map((s) => ({ cells: [s.title || 'Untitled', NAME[s.provider], String(s.runs), when(s.last_at)], onclick: () => openAt(s.session_ref) }))));
  box.append(el('p', 'muted small', 'Observed: A2A sees what kind of tool failed, not the error. A failing test run can be part of normal work.'));
}
