/**
 * Token usage (D-061, D-090): what the agents themselves exported, by time, agent, model, project and session.
 * A number an agent does not give is shown as "–", a sum that lacks some as "12k+"; neither is ever shown as zero.
 */

import { agentBars, api, button, el, field, fmt, NAME, page, plural, select, table, view } from './dom.js';
import { mark, openAt } from './conversations.js';
import { quality, tabs } from './insights.js';
import { dayKey, dayName, todayKey } from './today.js';

const NONE = '–';
/** `+`: some requests lack the number, so the sum is incomplete. */
const known = (s, missing: number, value: number) => (missing >= s.requests ? NONE : fmt(value) + (missing ? '+' : ''));
const money = (v: number) => (v < 0 ? '−' : '') + '$' + Math.abs(v).toFixed(Math.abs(v) < 1 ? 4 : 2);
const input = (s) => s.input + s.cache_read + s.cache_write;
/** Every number of the page, once: its heading, what it means and how it reads for some requests. */
const NUMBERS: Record<string, [string, string, (s) => string]> = {
  total: ['Total', 'Input and output', (s) => (s.missing_input === s.requests && s.missing_output === s.requests ? NONE : fmt(s.total) + (s.missing_input || s.missing_output || s.missing_read ? '+' : ''))],
  input: ['Input', 'New, cached and cache creation together', (s) => (s.missing_input === s.requests ? NONE : fmt(input(s)) + (s.missing_input || s.missing_read ? '+' : ''))],
  fresh: ['New input', 'Neither read from nor written to the cache', (s) => known(s, s.missing_input, s.input)],
  cached: ['Cached input', 'Read from the cache', (s) => known(s, s.missing_read, s.cache_read)],
  creation: ['Cache creation', 'Input written to the cache', (s) => known(s, s.missing_write, s.cache_write)],
  output: ['Output', 'Reasoning included', (s) => known(s, s.missing_output, s.output)],
  reasoning: ['Reasoning', 'Part of output', (s) => known(s, s.missing_reasoning, s.reasoning)],
  hit: ['Cache hit', 'Share of input read from the cache', (s) => (s.missing_read === s.requests || !input(s) ? NONE : ((100 * s.cache_read) / input(s)).toFixed(1) + '%')],
  cost: ['Est. API cost', 'At API list prices, not a subscription charge', (s) => (s.api_cost === null ? NONE : money(s.api_cost) + (s.api_cost_requests < s.requests ? '+' : ''))],
  savings: ['Est. cache savings', 'Against the same tokens without a cache', (s) => (s.cache_savings === null ? NONE : money(s.cache_savings) + (s.savings_requests < s.requests ? '+' : ''))],
  requests: ['Requests', 'Requests to the model', (s) => String(s.requests)],
};
/** Some of the numbers, each with its name. */
export const named = (s, keys: string[]): [string, string][] => keys.map((k) => [NUMBERS[k][0], NUMBERS[k][2](s)]);
function numbers(s, keys: string[], cls = '') {
  const dl = el('dl', 'numbers ' + cls);
  for (const k of keys) { const [name, meaning, text] = NUMBERS[k]; const item = el('div'); item.title = meaning; item.append(el('dt', null, name), el('dd', null, text(s))); dl.append(item); }
  return dl;
}
const COLUMNS = ['total', 'input', 'cached', 'creation', 'output', 'reasoning', 'hit', 'cost', 'savings', 'requests'];
function breakdown(first: string[], rows, namesOf: (r) => string[], open?: (r) => unknown) {
  const t = table([...first, ...COLUMNS.map((k) => NUMBERS[k][0])], rows.map((r) => ({ cells: [...namesOf(r), ...COLUMNS.map((k) => NUMBERS[k][2](r))], ...(open ? { onclick: () => open(r) } : {}) })), 'figures');
  t.querySelectorAll('th').forEach((th, i) => { if (i >= first.length) th.title = NUMBERS[COLUMNS[i - first.length]][1]; });
  return t;
}

// The page's question. `model` and `project`: '' is all of them, '=' the requests without one, '=name' that one.
const ALL = { provider: '', model: '', project: '' };
const filter = { period: '30', from: '', to: '', ...ALL };
const PERIODS: [string, string][] = [['1', 'Today'], ['7', '7 days'], ['30', '30 days'], ['all', 'All time'], ['custom', 'Custom']];
const daysAgo = (n: number) => { const d = new Date(); return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - n)); };
/** First and last local day; empty: open. */
const range = () => (filter.period === 'all' ? ['', ''] : filter.period === 'custom' ? [filter.from, filter.to] : [daysAgo(Number(filter.period) - 1), todayKey()]);

/** Every hour, day or week of the period, also those without usage. */
function slots(u): { key: string; day: string }[] {
  const [from, to] = range(); const start = from ? new Date(from + 'T00:00:00') : new Date(u.series[0].at + 'T00:00:00');
  const end = Math.min(Date.now(), to ? new Date(to + 'T23:59:59').getTime() : Infinity);
  const [y, m, d] = [start.getFullYear(), start.getMonth(), start.getDate() - (u.bucket === 'week' ? (start.getDay() + 6) % 7 : 0)];
  const out = new Map<string, string>();
  for (let i = 0; i < 2000; i++) {
    const at = u.bucket === 'hour' ? new Date(y, m, d, i) : new Date(y, m, d + i * (u.bucket === 'week' ? 7 : 1));
    if (at.getTime() > end) break;
    const hour = String(at.getHours()).padStart(2, '0');
    if (u.bucket === 'hour') out.set(dayKey(at) + ' ' + hour, hour + ':00'); else out.set(dayKey(at), (u.bucket === 'week' ? 'Week of ' : '') + dayName(dayKey(at)));
  }
  return [...out].map(([key, day]) => ({ key, day }));
}

/** What the numbers leave out: sessions without usage, and history that is no longer kept. */
function coverage(u, keptDays: number) {
  const lines = u.coverage.filter((c) => c.with_usage < c.sessions).map((c) => NAME[c.provider] + ': ' + c.with_usage + ' of ' + plural(c.sessions, 'session') + ' reported usage' + (c.since ? ', the first on ' + dayName(dayKey(new Date(c.since))) : '') + '.');
  const box = el('div');
  if (lines.length) { const list = el('ul'); for (const l of lines) list.append(el('li', null, l)); box.append(el('p', 'warn', 'Partial: some sessions in this period are not counted.'), list, el('p', 'muted small', 'An agent sends usage only from sessions started after its export was turned on, and A2A cannot fetch it later. The usage of the other sessions is unknown, not zero.')); }
  const [from] = range();
  if (!from || from < daysAgo(keptDays)) box.append(el('p', 'muted small', 'A2A keeps history for ' + plural(keptDays, 'day') + ' on this computer. Usage older than that is deleted and not counted.'));
  return box.childElementCount ? box : null;
}

let asked = 0;
async function fill(body: HTMLElement, choices: (u) => void) {
  const mine = ++asked; const [from, to] = range(); const q = new URLSearchParams();
  if (from && to && from > to) { body.replaceChildren(el('p', 'warn', 'The first day is after the last day.')); return; }
  if (from) q.set('from', from); if (to) q.set('to', to); if (filter.provider) q.set('provider', filter.provider);
  if (filter.model) q.set('model', filter.model.slice(1)); if (filter.project) q.set('project', filter.project.slice(1));
  const [u, st] = await Promise.all([api('/api/usage?' + q), api('/api/status')]);
  if (mine !== asked) return; // A later choice is on its way.
  choices(u); body.replaceChildren();
  const panel = (name: string | null, ...children: (Node | string | null)[]) => { const s = el('section', 'task'); if (name) s.append(el('h2', null, name)); s.append(...children.filter((c) => c !== null)); body.append(s); };
  const partial = coverage(u, st.retention_days);
  if (!u.choices.models.length) {
    panel('No usage recorded yet', el('p', null, st.usage_port ? 'A2A is listening for usage on 127.0.0.1:' + st.usage_port + '. Claude Code and Codex send it from their next new session, Antigravity after it was closed and opened again.' : 'A2A is not listening for usage. Run "a2a usage enable" in a terminal to see the change it makes to the agents\' settings, then add --yes to apply it. If you did that already, its port may be in use.'), partial);
    return;
  }
  if (!u.total.requests) { panel(null, el('p', null, 'No agent reported usage for this choice.'), partial); return; }

  const t = u.total;
  panel(null, numbers(t, ['total', 'input', 'output', 'cost', 'savings'], 'main'), numbers(t, ['fresh', 'cached', 'creation', 'reasoning', 'hit', 'requests']),
    el('p', 'muted small', '“+”: incomplete, because some requests did not report the number or their model has no known price. “–”: not reported at all. Costs are estimates at API list prices, not a subscription charge.'), partial);
  const by = new Map<string, Record<string, number>>(); for (const r of u.series) by.set(r.at, { ...by.get(r.at), [r.provider]: r.total });
  panel({ hour: 'Tokens per hour', day: 'Tokens per day', week: 'Tokens per week' }[u.bucket as 'day'], agentBars(slots(u), (s) => by.get(s.key) || {}, 'Tokens', fmt, u.bucket, 'no usage reported'));
  const choose = (change) => usageView(change);
  panel('By agent', breakdown(['Agent'], u.providers, (r) => [NAME[r.provider]], (r) => choose({ provider: r.provider })),
    ...(u.surfaces.length > 1 ? [el('h2', null, 'Antigravity by program'), breakdown(['Program'], u.surfaces, (r) => [{ app: 'Desktop app', cli: 'CLI' }[r.surface as 'app'] || 'Not known'])] : []));
  panel('By model', breakdown(['Model', 'Agent'], u.models, (r) => [r.model || 'Not reported', NAME[r.provider]], (r) => choose({ provider: r.provider, model: '=' + (r.model || '') })));
  panel('By project', breakdown(['Project', 'Sessions'], u.projects, (r) => [r.project || 'No project', String(r.sessions)], (r) => choose({ project: '=' + (r.project || '') })));

  const median = u.sessions.length >= 5 ? u.sessions[Math.floor(u.sessions.length / 2)].total : 0;
  const high = (s) => (median > 0 && s.total > 3 * median ? ' · over 3× the median session' : '');
  const list = el('div');
  const show = (n: number) => list.replaceChildren(breakdown(['Session', 'Agent', 'Project'], u.sessions.slice(0, n), (s) => [(s.title || 'Untitled') + high(s), NAME[s.provider], s.project || ''], (s) => openAt(s.session_ref)),
    ...(n < u.sessions.length ? [button('Show all ' + u.sessions.length, () => show(u.sessions.length))] : u.session_count > n ? [el('p', 'muted small', 'The ' + n + ' highest of ' + u.session_count + ' sessions.')] : []));
  show(10); panel('Sessions, highest first', list, el('p', 'muted small', 'Open a session to see its usage per turn.'));

  const about = el('details', 'task'); about.append(el('summary', null, 'About these numbers'));
  const line = (name: string, text: string) => { const p = el('p'); p.append(quality(name), ' ' + text); about.append(p); };
  line('Reported', 'Token counts are the ones the agents export themselves (OpenTelemetry). They stay on this computer and are deleted with their conversations. Claude Code gives no reasoning tokens, Antigravity no cache creation.');
  line('Calculated', 'New input of Codex is its reported input minus the cached part. Total is input plus output. Reasoning is part of output and is not added again.');
  line('Estimated', 'What the same requests would cost at public API list prices. It is not what a Claude, ChatGPT or Google subscription charges. Claude Code sends its own estimate. For Codex and Antigravity, A2A uses the providers’ standard prices as read on ' + dayName(u.prices_read) + ' ' + u.prices_read.slice(0, 4) + '; a model without a known price has no estimate. Antigravity’s “gemini-4-helium” is taken to be the “gemini-helium” of Google’s price list.');
  line('Unavailable', 'Subscription limits: none of the agents reports its 5-hour, weekly or plan limits, and A2A does not guess them.');
  body.append(about);
}

/** Opens the page; `change` sets some of the filters, the others stay as they were left. */
export async function usageView(change: Partial<typeof filter> = {}) {
  Object.assign(filter, change); mark(null); view('usage');
  const { box } = page('Token usage'); box.append(tabs('usage'));
  const body = el('div'); const again = () => fill(body, choices);
  const periods = el('div', 'periods'); periods.setAttribute('role', 'group'); periods.setAttribute('aria-label', 'Period');
  const days = (['from', 'to'] as const).map((k) => { const i = el('input'); i.type = 'date'; i.value = filter[k]; i.max = todayKey(); i.onchange = () => { filter[k] = i.value; void run(); }; return field(k === 'from' ? 'First day' : 'Last day', i); });
  const run = () => again().catch((e) => body.replaceChildren(el('p', 'cut', e.message)));
  const marked = () => { [...periods.children].forEach((b, i) => { const on = PERIODS[i][0] === filter.period; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); for (const d of days) d.hidden = filter.period !== 'custom'; };
  for (const [id, label] of PERIODS) periods.append(button(label, () => { if (id === 'custom' && !filter.from && !filter.to) { [filter.from, filter.to] = [range()[0] || daysAgo(29), todayKey()]; days.forEach((d, i) => { d.querySelector('input').value = i ? filter.to : filter.from; }); } filter.period = id; marked(); return run(); }));
  const pick = (key: 'provider' | 'model' | 'project') => { const s = select([], ''); s.onchange = () => { filter[key] = s.value; if (key === 'provider') filter.model = ''; void run(); }; return s; };
  const [agent, model, project] = [pick('provider'), pick('model'), pick('project')];
  const clear = button('Clear filters', () => { Object.assign(filter, ALL); return run(); });
  const options = (s, all: string, values: [string, string][], value: string) => { s.replaceChildren(...select([['', all], ...values], '').children); if (value && !values.some(([v]) => v === value)) s.append(...select([[value, value.slice(1)]], '').children); s.value = value; };
  const choices = (u) => {
    options(agent, 'All agents', Object.entries(NAME), filter.provider);
    const names = [...new Set<string>(u.choices.models.filter((m) => !filter.provider || m.provider === filter.provider).map((m) => m.model || ''))];
    options(model, 'All models', names.map((n) => ['=' + n, n || 'Not reported']), filter.model);
    options(project, 'All projects', u.choices.projects.map((n) => ['=' + (n || ''), n || 'No project']), filter.project);
    clear.hidden = !filter.provider && !filter.model && !filter.project;
  };
  const row = el('div', 'inline filters'); row.append(periods, ...days, field('Agent', agent), field('Model', model), field('Project', project), clear);
  box.append(row, body); marked(); choices({ choices: { models: [], projects: [] } });
  await again();
}
