/** The filters of Token usage and Activity: period, agent, model and project. */

import { $, api, button, dayKey, dayName, el, fail, field, Locked, NAME, plural, select, todayKey } from './dom.js';

// `model` and `project`: '' is all of them, '=' what has none, '=name' that one.
const ALL = { provider: '', model: '', project: '' };
export const newFilter = () => ({ period: '30', from: '', to: '', ...ALL });
export type Filter = ReturnType<typeof newFilter>;
const PERIODS: [string, string][] = [['1', 'Today'], ['7', '7 days'], ['30', '30 days'], ['all', 'All time'], ['custom', 'Custom']];
export const daysAgo = (n: number) => { const d = new Date(); return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - n)); };
/** First and last local day; empty: open. */
export const range = (f: Filter) => (f.period === 'all' ? ['', ''] : f.period === 'custom' ? [f.from, f.to] : [daysAgo(Number(f.period) - 1), todayKey()]);

/** Every hour, day or week of the period, also those with nothing in them. */
export function slots(f: Filter, bucket: string, firstKey: string): { key: string; day: string }[] {
  const [from, to] = range(f); const start = from ? new Date(from + 'T00:00:00') : new Date(firstKey.slice(0, 10) + 'T00:00:00');
  const end = Math.min(Date.now(), to ? new Date(to + 'T23:59:59').getTime() : Infinity);
  const [y, m, d] = [start.getFullYear(), start.getMonth(), start.getDate() - (bucket === 'week' ? (start.getDay() + 6) % 7 : 0)];
  const out = new Map<string, string>();
  for (let i = 0; i < 2000; i++) {
    const at = bucket === 'hour' ? new Date(y, m, d, i) : new Date(y, m, d + i * (bucket === 'week' ? 7 : 1));
    if (at.getTime() > end) break;
    const hour = String(at.getHours()).padStart(2, '0');
    if (bucket === 'hour') out.set(dayKey(at) + ' ' + hour, hour + ':00'); else out.set(dayKey(at), (bucket === 'week' ? 'Week of ' : '') + dayName(dayKey(at)));
  }
  return [...out].map(([key, day]) => ({ key, day }));
}

/** Says so when the period reaches further back than what is kept. */
export function keptNote(f: Filter, keptDays: number) {
  const [from] = range(f);
  return from && from >= daysAgo(keptDays) ? null : el('p', 'muted small', 'A2A keeps history for ' + plural(keptDays, 'day') + ' on this computer. Anything older is deleted and not counted.');
}

/**
 * The row of controls and the place below it. `path` is asked with the filters, `draw` fills the place with the answer.
 * An answer that a later choice has overtaken is dropped.
 */
export function filtered(f: Filter, path: string, draw: (body: HTMLElement, answer, status) => void) {
  const body = el('div'); let asked = 0; let last = '';
  const run = async (again = false) => {
    const mine = ++asked; const [from, to] = range(f); const q = new URLSearchParams();
    if (from && to && from > to) { body.replaceChildren(el('p', 'warn', 'The first day is after the last day.')); return; }
    if (from) q.set('from', from); if (to) q.set('to', to); if (f.provider) q.set('provider', f.provider);
    if (f.model) q.set('model', f.model.slice(1)); if (f.project) q.set('project', f.project.slice(1));
    try {
      const [answer, status] = await Promise.all([api(path + '?' + q), api('/api/status')]);
      if (mine !== asked) return;
      const now = JSON.stringify(answer); if (again && now === last) return; last = now;
      const d = $('detail'); const top = d.scrollTop;
      choices(answer); body.replaceChildren(); draw(body, answer, status); if (again) d.scrollTop = top;
    } catch (e: any) { if (e instanceof Locked) fail(e); else if (mine === asked && !again) body.replaceChildren(el('p', 'cut', e.message)); }
  };
  const periods = el('div', 'periods'); periods.setAttribute('role', 'group'); periods.setAttribute('aria-label', 'Period');
  const days = (['from', 'to'] as const).map((k) => { const i = el('input'); i.type = 'date'; i.value = f[k]; i.max = todayKey(); i.onchange = () => { f[k] = i.value; void run(); }; return field(k === 'from' ? 'First day' : 'Last day', i); });
  const marked = () => { [...periods.children].forEach((b, i) => { const on = PERIODS[i][0] === f.period; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); for (const d of days) d.hidden = f.period !== 'custom'; };
  for (const [id, label] of PERIODS) periods.append(button(label, () => { if (id === 'custom' && !f.from && !f.to) { [f.from, f.to] = [range(f)[0] || daysAgo(29), todayKey()]; days.forEach((d, i) => { d.querySelector('input').value = i ? f.to : f.from; }); } f.period = id; marked(); return run(); }));
  const pick = (key: 'provider' | 'model' | 'project') => { const s = select([], ''); s.onchange = () => { f[key] = s.value; if (key === 'provider') f.model = ''; void run(); }; return s; };
  const [agent, model, project] = [pick('provider'), pick('model'), pick('project')];
  const clear = button('Clear filters', () => { Object.assign(f, ALL); return run(); });
  const options = (s, all: string, values: [string, string][], value: string) => { s.replaceChildren(...select([['', all], ...values], '').children); if (value && !values.some(([v]) => v === value)) s.append(...select([[value, value.slice(1)]], '').children); s.value = value; };
  const choices = (answer) => {
    options(agent, 'All agents', Object.entries(NAME), f.provider);
    const names = [...new Set<string>(answer.choices.models.filter((m) => !f.provider || m.provider === f.provider).map((m) => m.model || ''))];
    options(model, 'All models', names.map((n) => ['=' + n, n || 'Not reported']), f.model);
    options(project, 'All projects', answer.choices.projects.map((n) => ['=' + (n || ''), n || 'No project']), f.project);
    clear.hidden = !f.provider && !f.model && !f.project;
  };
  const row = el('div', 'inline filters'); row.append(periods, ...days, field('Agent', agent), field('Model', model), field('Project', project), clear);
  marked(); choices({ choices: { models: [], projects: [] } });
  return { row, body, run, again: () => run(true) };
}
