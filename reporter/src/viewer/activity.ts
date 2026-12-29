/**
 * Activity history: where time went (D-091) and what the agents did (D-064), from the events they reported and the times between
 * them. Time is not work done, and unknown time is not idle time.
 */

import { type BarPart, button, dur, el, keepCurrent, NAME, page, plural, span, stackedBars, table, view, when } from './dom.js';
import { mark, openAt } from './conversations.js';
import { filtered, keptNote, newFilter, slots, type Filter } from './filters.js';
import { quality } from './insights.js';

const NONE = '–';
const length = (ms: number | null) => (ms === null ? NONE : span(ms));
/** The state colours of the whole viewer. */
const STATES: readonly BarPart[] = [
  ['working_ms', 'Agent working', 'var(--working)'],
  ['approval_ms', 'Waiting for approval', 'var(--approval)'],
  ['waiting_ms', 'Waiting for you', 'var(--turn)'],
  ['idle_ms', 'Idle', 'var(--line-strong)'],
  ['unknown_ms', 'Not recorded', 'var(--lost)'],
];
const COLUMNS: [string, string, (r) => string][] = [
  ['Working', 'An agent was in a turn', (r) => dur(r.working_ms)],
  // Antigravity tells A2A nothing about permission requests: that is unknown, not zero.
  ['For approval', 'From a permission request to the next event; “–”: the agent does not report requests', (r) => (r.provider === 'antigravity' ? NONE : dur(r.approval_ms))],
  ['For you', 'From the end of a turn to your next prompt', (r) => dur(r.waiting_ms)],
  ['Turns', 'Turns that ended and were recorded throughout', (r) => String(r.turns)],
  ['Typical turn', 'The median', (r) => length(r.typical_ms)],
  ['Slowest turn', 'Without waits for approval', (r) => length(r.slowest_ms)],
  ['Tool runs', 'Observed', (r) => String(r.tool_runs)],
  ['Failures', 'Failed tools and failed turns', (r) => String(r.failures)],
];
function breakdown(first: string[], rows, namesOf: (r) => string[], open: (r) => unknown) {
  const t = table([...first, ...COLUMNS.map(([name]) => name)], rows.map((r) => ({ cells: [...namesOf(r), ...COLUMNS.map(([, , text]) => text(r))], onclick: () => open(r) })), 'times');
  t.querySelectorAll('th').forEach((th, i) => { const column = COLUMNS[i - first.length]; if (column) th.title = column[1]; });
  return t;
}
function numbers(items: [string, string, string][], cls = '') {
  const dl = el('dl', 'numbers ' + cls);
  for (const [name, value, meaning] of items) { const item = el('div'); item.title = meaning; item.append(el('dt', null, name), el('dd', null, value)); dl.append(item); }
  return dl;
}

const filter = newFilter();

function draw(body: HTMLElement, a, st) {
  const panel = (name: string | null, ...children: (Node | string | null)[]) => { const s = el('section', 'task'); if (name) s.append(el('h2', null, name)); s.append(...children.filter((c) => c !== null)); body.append(s); };
  const kept = keptNote(filter, st.retention_days);
  const missed = a.not_recording_ms >= 60_000 ? el('p', 'muted small', 'A2A was not recording for ' + dur(a.not_recording_ms) + ' of this period, nights and other quiet hours included: it was not running, the computer slept, your history could not be opened, or recording was paused. What happened then is unknown, not idle.') : null;
  if (!a.session_count) { panel(null, el('p', null, 'No activity recorded for this choice.'), missed, kept); return; }

  const c = a.counts; const failures = c.tool_failures + c.turn_failures;
  panel(null,
    numbers(STATES.map(([key, name]) => [name, key === 'approval_ms' && a.providers.every((p) => p.provider === 'antigravity') ? NONE : dur(a.total[key]), { working_ms: 'At least one agent was in a turn', approval_ms: 'From a permission request to the next event', waiting_ms: 'From the end of a turn to your next prompt', idle_ms: 'The rest between the first and last activity of each day', unknown_ms: 'Between the first and last activity of each day' }[key as 'idle_ms']]), 'main'),
    numbers([
      ['Typical turn', length(c.typical_ms), 'The median of ' + plural(c.turns, 'turn')], ['Slowest turn', length(c.slowest_ms), 'Without waits for approval'],
      ['Two or more at once', dur(a.total.overlap_ms), 'Part of the working time'], ['Sessions', String(a.session_count), 'Observed'], ['Prompts', String(c.prompts), 'Observed'],
      ['Sent mid-turn', String(c.mid_turn_prompts), 'A prompt arrived before the previous turn ended (yours, or a background-task notice)'], ['Tool runs', String(c.tool_runs), 'Observed'],
      ['Failures', String(failures), plural(c.tool_failures, 'tool') + ', ' + plural(c.turn_failures, 'turn') + '; ' + plural(c.repeated_failure_runs, 'run') + ' of 3 or more in a row'],
    ]),
    el('p', 'muted small', 'Clock time: when sessions run at the same time, each minute counts once. Time is not work done.'), missed, kept);

  const by = new Map<string, Record<string, number>>(a.series.map((s) => [s.at, s]));
  if (a.series.length) panel({ hour: 'Time per hour', day: 'Time per day', week: 'Time per week' }[a.bucket as 'day'], stackedBars(slots(filter, a.bucket, a.series[0].at), (s) => by.get(s.key) || {}, STATES, 'Time per ' + a.bucket + ', by what was going on', dur, 'nothing recorded').box);

  if (a.slowest.length) {
    panel('Slowest turns', table(['Session', 'Agent', 'Model', 'Project', 'Ended', 'Time'], a.slowest.map((t) => ({ cells: [t.title || 'Untitled', NAME[t.provider], t.model || 'Not reported', t.project || '', when(t.at), span(t.ms)], onclick: () => openAt(t.session_ref) }))),
      el('p', 'muted small', 'From the prompt to the end of the turn, without waits for approval.' + (c.unmeasured ? ' ' + plural(c.unmeasured, 'prompt') + ' left out: the turn did not end, or A2A was not recording during it.' : '')));
  }
  const choose = (change: Partial<Filter>) => activityView(change);
  panel('By agent', breakdown(['Agent'], a.providers, (r) => [NAME[r.provider]], (r) => choose({ provider: r.provider })));
  panel('By model', breakdown(['Model', 'Agent'], a.models, (r) => [r.model || 'Not reported', NAME[r.provider]], (r) => choose({ provider: r.provider, model: '=' + (r.model || '') })));
  panel('By project', breakdown(['Project', 'Sessions'], a.projects, (r) => [r.project || 'No project', String(r.sessions)], (r) => choose({ project: '=' + (r.project || '') })));

  const note = (s) => (s.no_activity_for_ms ? ' · no event for ' + dur(s.no_activity_for_ms) + ', maybe a long command' : '') + (s.repeated_failure_runs ? ' · ' + plural(s.repeated_failure_runs, 'run') + ' of 3+ failures' : '');
  const list = el('div');
  const show = (n: number) => list.replaceChildren(breakdown(['Session', 'Agent', 'Project'], a.sessions.slice(0, n), (s) => [(s.title || 'Untitled') + note(s), NAME[s.provider], s.project || ''], (s) => openAt(s.session_ref)),
    ...(n < a.sessions.length ? [button('Show all ' + a.sessions.length, () => show(a.sessions.length))] : a.session_count > n ? [el('p', 'muted small', 'The ' + n + ' with the most work of ' + a.session_count + ' sessions.')] : []));
  show(10); panel('Sessions, most work first', list);

  const tools = Object.entries<number>(c.tools).sort((x, y) => y[1] - x[1]);
  if (tools.length) panel('Tool activity', table(['Category', 'Runs'], tools.map(([k, n]) => ({ cells: [k, String(n)] }))));
  if (a.agent_reports.length) {
    const words = el('div');
    for (const r of a.agent_reports) {
      const item = button('', () => openAt(r.session_ref), 'rep'); item.append(el('span', 't', (r.title || 'Untitled') + ' · ' + NAME[r.provider] + ' · ' + when(r.last_at)));
      for (const x of r.reported) item.append(el('span', 'small', 'Says: ' + x));
      for (const x of r.problems) item.append(el('span', 'small bad', 'Mentions: ' + x));
      words.append(item);
    }
    panel('What the agents report', el('p', 'muted small', 'Their own words, not verified.'), words);
  }

  const about = el('details', 'task'); about.append(el('summary', null, 'About these times'));
  const line = (name: string, text: string) => { const p = el('p'); p.append(quality(name), ' ' + text); about.append(p); };
  line('Observed', 'Prompts, tool runs, permission requests, failures and turn ends, with the time each arrived. They stay on this computer.');
  line('Calculated', 'Working: from a prompt to the end of its turn. If a turn has no recorded end, the time after its last event counts for at most 5 minutes. Waiting for approval: from the request to the next event, so it includes the run of the approved command when the agent does not report its start.');
  line('Calculated', 'Waiting for you: from the end of a turn to your next prompt, if that came within 30 minutes. After longer waits you were probably away, and that time is idle. Idle: the rest between the first and the last activity of each day.');
  line('Calculated', 'Totals count every minute once, as work if any session worked, else as a wait for approval, else as a wait for you. The rows of a table can add up to more, because sessions overlap.');
  line('Unavailable', 'Whether you were at the computer, and what an agent did while it sent no events. Antigravity does not report permission requests, so its waits for approval count as work. A2A keeps the last 50 times it was not running or could not open your history, and the last 50 pauses; pauses before version 0.2.10 are not known. The model of a turn comes from its token usage, so it is “Not reported” where usage is.');
  body.append(about);
}

/** Opens the page; `change` sets some of the filters, the others stay as they were left. */
export async function activityView(change: Partial<Filter> = {}) {
  Object.assign(filter, change); mark(null); const here = view('activity', () => activityView());
  const { box } = page('Activity history'); const { row, body, run, again } = filtered(filter, '/api/activity', draw);
  box.append(row, body);
  await run(); if (here()) keepCurrent(again);
}
