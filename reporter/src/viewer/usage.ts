/**
 * Token usage (D-061, D-090): what the agents themselves exported, by time, agent, model, project and session.
 * A number an agent does not give is shown as "–", a sum that lacks some as "12k+"; neither is ever shown as zero.
 */

import { agentBars, button, dayKey, dayName, el, fmt, NAME, page, plural, table, view, keepCurrent } from './dom.js';
import { mark, openAt } from './conversations.js';
import { quality, tabs } from './insights.js';
import { filtered, keptNote, newFilter, slots, type Filter } from './filters.js';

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

const filter = newFilter();

/** What the numbers leave out: sessions without usage, and history that is no longer kept. */
function coverage(u, keptDays: number) {
  const lines = u.coverage.filter((c) => c.with_usage < c.sessions).map((c) => NAME[c.provider] + ': ' + c.with_usage + ' of ' + plural(c.sessions, 'session') + ' reported usage' + (c.since ? ', the first on ' + dayName(dayKey(new Date(c.since))) : '') + '.');
  const box = el('div');
  if (lines.length) { const list = el('ul'); for (const l of lines) list.append(el('li', null, l)); box.append(el('p', 'warn', 'Partial: some sessions in this period are not counted.'), list, el('p', 'muted small', 'An agent sends usage only from sessions started after its export was turned on, and A2A cannot fetch it later. The usage of the other sessions is unknown, not zero.')); }
  const kept = keptNote(filter, keptDays); if (kept) box.append(kept);
  return box.childElementCount ? box : null;
}

function draw(body: HTMLElement, u, st) {
  const panel = (name: string | null, ...children: (Node | string | null)[]) => { const s = el('section', 'task'); if (name) s.append(el('h2', null, name)); s.append(...children.filter((c) => c !== null)); body.append(s); };
  const partial = coverage(u, st.retention_days);
  if (!u.choices.models.length) {
    panel('No usage recorded yet', el('p', null, st.usage_port ? 'A2A is listening for usage on 127.0.0.1:' + st.usage_port + '. Claude Code and Codex send it from their next new session, Antigravity after it was closed and opened again.' : 'A2A is not listening for usage. Tick “Record token usage” under Devices and connections (its icon is in the taskbar\'s notification area). If it is ticked already, another program may be using its port.'), partial);
    return;
  }
  if (!u.total.requests) { panel(null, el('p', null, 'No agent reported usage for this choice.'), partial); return; }

  const t = u.total;
  panel(null, numbers(t, ['total', 'input', 'output', 'cost', 'savings'], 'main'), numbers(t, ['fresh', 'cached', 'creation', 'reasoning', 'hit', 'requests']),
    el('p', 'muted small', '“+”: incomplete, because some requests did not report the number or their model has no known price. “–”: not reported at all. Costs are estimates at API list prices, not a subscription charge.'), partial);
  const by = new Map<string, Record<string, number>>(); for (const r of u.series) by.set(r.at, { ...by.get(r.at), [r.provider]: r.total });
  panel({ hour: 'Tokens per hour', day: 'Tokens per day', week: 'Tokens per week' }[u.bucket as 'day'], agentBars(slots(filter, u.bucket, u.series[0].at), (s) => by.get(s.key) || {}, 'Tokens', fmt, u.bucket, 'no usage reported'));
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
export async function usageView(change: Partial<Filter> = {}) {
  Object.assign(filter, change); mark(null); const here = view('usage', () => usageView());
  const { box } = page('Token usage'); const { row, body, run, again } = filtered(filter, '/api/usage', draw);
  box.append(tabs('usage'), row, body);
  await run(); if (here()) keepCurrent(again);
}
