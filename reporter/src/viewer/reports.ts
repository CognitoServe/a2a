/** Daily and weekly reports (D-076): shown first, then copied, saved or sent to a destination by the person (D-081). */

import { api, checkbox, copyButton, dialog, download, el, fail, field, markdown, select, token } from './dom.js';
import { sendReport } from './webhooks.js';

const pad = (n: number) => String(n).padStart(2, '0');

export async function openReport({ period = 'day', project = '' }: { period?: 'day' | 'week'; project?: string } = {}) {
  const now = new Date(); const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  const { projects } = await api('/api/projects?days=90');
  const kind = select([['day', 'One day'], ['week', 'A week (from Monday)']], period);
  const date = el('input'); date.type = 'date'; date.value = today; date.max = today;
  const where = select([['', 'All projects'], ...projects.map((p) => [p.project, p.project] as [string, string])], project);
  const words = checkbox('Include session names and the agents’ own words');
  const preview = el('div', 'preview'); preview.tabIndex = 0; let text = '';
  const query = () => new URLSearchParams({ period: kind.value, date: date.value || today, project: where.value, words: words.box.checked ? '1' : '', format: 'markdown' }).toString();
  const load = async () => {
    const r = await fetch('/api/report?' + query(), { headers: { Authorization: 'Bearer ' + token() } });
    if (!r.ok) throw new Error('The report could not be made (' + r.status + ').');
    text = await r.text(); preview.replaceChildren(markdown(text));
  };
  for (const c of [kind, date, where, words.box]) c.onchange = () => { sending?.reset(); return load().catch((e) => preview.replaceChildren(el('p', 'error', e.message))); };
  const sending = await sendReport(() => ({ period: kind.value, date: date.value || today, project: where.value }), () => (words.box.checked ? 'Untick “Include session names” first: they are never sent.' : undefined));
  const row = el('div', 'inline'); row.append(field('Covers', kind), field('Day in it', date), field('Project', where));
  const save = el('button', null, 'Save as Markdown'); save.type = 'button';
  save.onclick = () => download('/api/report?' + query(), 'a2a-' + (kind.value === 'day' ? 'daily' : 'weekly') + '-report-' + (date.value || today) + '.md').catch(fail);
  const buttons = el('div', 'bar'); buttons.append(copyButton(() => text), save);
  dialog('Report', row, words.row, el('p', 'muted small', 'Without this option the report has only counts, times, agents and project names. Read it before you share it. A2A sends it only where you say, and never with session names.'), preview, buttons, ...(sending ? [sending.box] : []));
  await load();
}
