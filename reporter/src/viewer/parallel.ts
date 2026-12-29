/**
 * Parallel activity (D-094): when several agents worked at the same time, on one day. The same times as Activity history
 * (D-091), drawn per session, and the overlaps in one project that Projects already finds.
 */

import { api, button, current, dayKey, dayName, dur, el, field, NAME, page, plural, select, table, todayKey, view } from './dom.js';
import { mark, openAt } from './conversations.js';
import { projectView } from './projects.js';

const chosen = { day: '', provider: '', project: '' };
const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const PHASE: Record<string, string> = { working: 'Agent working', approval: 'Waiting for approval', waiting: 'Waiting for you' };
type Stretch = { from: number; to: number; count: number };

/** When how many sessions worked: one stretch for each change of the number. */
function together(lanes): Stretch[] {
  const steps = lanes.flatMap((l) => l.phases.filter((p) => p.state === 'working').flatMap((p) => [[p.from, 1], [p.to, -1]])).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Stretch[] = []; let count = 0; let at = 0;
  for (const [t, change] of steps) { if (t > at && count > 0) { const last = out.at(-1); if (last && last.to === at && last.count === count) last.to = t; else out.push({ from: at, to: t, count }); } count += change; at = t; }
  return out;
}

export async function parallelView(change: Partial<typeof chosen> = {}) {
  Object.assign(chosen, change); mark(null); const here = view('parallel', () => parallelView());
  const day = chosen.day || todayKey(); const q = new URLSearchParams({ from: day, to: day });
  if (chosen.provider) q.set('provider', chosen.provider); if (chosen.project) q.set('project', chosen.project.slice(1));
  await current(here, async () => { const [a, p] = await Promise.all([api('/api/activity?' + q), api('/api/projects?days=7')]); return { lanes: a.lanes, total: a.total, projects: a.choices.projects, overlaps: p.projects.filter((x) => x.overlaps).map((x) => ({ project: x.project, overlaps: x.overlaps })) }; }, (a) => {
    const { box, panel } = page('Parallel activity');
    const move = (n: number) => { const d = new Date(day + 'T00:00:00'); d.setDate(d.getDate() + n); const key = dayKey(d); return parallelView({ day: key >= todayKey() ? '' : key }); };
    const date = el('input'); date.type = 'date'; date.value = day; date.max = todayKey(); date.onchange = () => date.value && parallelView({ day: date.value === todayKey() ? '' : date.value });
    const before = button('←', () => move(-1)); before.setAttribute('aria-label', 'The day before'); before.dataset.key = 'before';
    const next = button('→', () => move(1)); next.setAttribute('aria-label', 'The next day'); next.dataset.key = 'next'; next.disabled = day === todayKey();
    const agent = select([['', 'All agents'], ...Object.entries(NAME)], chosen.provider); agent.onchange = () => parallelView({ provider: agent.value });
    const project = select([['', 'All projects'], ...a.projects.map((n) => ['=' + (n || ''), n || 'No project'] as [string, string])], chosen.project); project.onchange = () => parallelView({ project: project.value });
    const row = el('div', 'inline filters'); row.append(before, field('Day', date), next, field('Agent', agent), field('Project', project)); box.append(row);

    if (!a.lanes.length) { panel(null, el('p', null, 'No activity recorded on ' + dayName(day, true) + ' for this choice.')); }
    else {
      const stretches = together(a.lanes); const most = stretches.reduce((m, s) => (s.count > m.count ? s : m), { from: 0, to: 0, count: 0 });
      const numbers = el('dl', 'numbers main');
      for (const [name, value, meaning] of [['Two or more at once', dur(a.total.overlap_ms), 'Part of the working time'], ['Most at once', most.count > 1 ? most.count + ' at ' + time(most.from) : String(most.count), 'Sessions with an agent working'], ['Agents working', dur(a.total.working_ms), 'Clock time: each minute counts once'], ['Sessions', String(a.lanes.length), 'With recorded activity on this day']]) { const item = el('div'); item.title = meaning; item.append(el('dt', null, name), el('dd', null, value)); numbers.append(item); }

      const HOUR = 3_600_000; const all = a.lanes.flatMap((l) => l.phases);
      // Whole hours of the local clock, also where it is half an hour beside UTC.
      const start = new Date(Math.min(...all.map((p) => p.from))).setMinutes(0, 0, 0); const end = new Date(Math.max(...all.map((p) => p.to)) - 1).setMinutes(60, 0, 0);
      const left = (ms: number) => ((ms - start) / (end - start)) * 100 + '%';
      const bar = (from: number, to: number, cls: string, title: string) => { const b = el('i', cls); b.style.left = left(from); b.style.width = 'max(2px,' + ((to - from) / (end - start)) * 100 + '%)'; b.title = title + ', ' + time(from) + ' to ' + time(to); return b; };
      const lanes = el('div', 'lanes'); lanes.setAttribute('role', 'group'); lanes.setAttribute('aria-label', 'Sessions over the day; the same as a table below');
      const line = (label: Node, bars: Node[], cls = '') => { const l = el('div', 'lane ' + cls); const track = el('div', 'track'); track.append(...bars); l.append(label, track); lanes.append(l); };
      line(el('strong', null, 'Two or more at once'), stretches.filter((s) => s.count > 1).map((s) => bar(s.from, s.to, 'many', s.count + ' working')), 'sum');
      const ordered = [...a.lanes].sort((x, y) => x.phases[0].from - y.phases[0].from);
      for (const l of ordered) { const name = button('', () => openAt(l.session_ref), 'lanename'); name.dataset.key = l.session_ref; name.append(el('span', 't', l.title || 'Untitled'), el('span', 'muted small', [NAME[l.provider], l.project].filter(Boolean).join(' · '))); line(name, l.phases.map((p) => bar(p.from, p.to, p.state, PHASE[p.state]))); }
      const hours = (end - start) / HOUR; const each = Math.ceil(hours / 8);
      line(el('span'), Array.from({ length: Math.floor(hours / each) + 1 }, (_, i) => { const t = el('time', null, time(start + i * each * HOUR)); t.style.left = left(start + i * each * HOUR); return t; }), 'hours');
      const legend = el('div', 'legend tight'); for (const [state, color] of [['working', 'var(--working)'], ['approval', 'var(--approval)'], ['waiting', 'var(--turn)']]) { const s = el('span', null, PHASE[state]); s.style.setProperty('--c', color); legend.append(s); }
      const list = el('details'); const sum = (l, state: string) => l.phases.reduce((n, p) => n + (p.state === state ? p.to - p.from : 0), 0);
      list.append(el('summary', null, 'As a table'), table(['Session', 'Agent', 'Project', 'First', 'Last', 'Working'], ordered.map((l) => ({ cells: [l.title || 'Untitled', NAME[l.provider], l.project || '', time(l.phases[0].from), time(l.phases.at(-1).to), dur(sum(l, 'working'))], onclick: () => openAt(l.session_ref) }))));
      panel(dayName(day, true), numbers, legend, lanes, list, el('p', 'muted small', 'From the events the agents reported. Working means that an agent was in a turn, not that anything was achieved.' + (a.lanes.length === 60 ? ' The 60 sessions with the most work are shown.' : '')));
    }
    if (a.overlaps.length) {
      const list = el('div'); for (const o of a.overlaps) { const item = button('', () => projectView(o.project), 'rep'); item.append(el('span', 't', o.project), el('span', 'small', plural(o.overlaps, 'potential overlap') + ' in the last 7 days')); list.append(item); }
      panel('In the same project at the same time', list, el('p', 'muted small', 'Two sessions changed files in one project within half an hour of each other. A2A does not know which files, so this is a hint to check, not a conflict it found.'));
    }
  });
}
