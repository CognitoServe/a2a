/** Projects (D-076): every project across agents, one project in detail, and which folders belong to which project. */

import { ago, agentBars, api, button, checkbox, dur, el, field, fmt, json, NAME, page, plural, select, table, usd, view, when } from './dom.js';
import { EVENT, mark, openAt, showFiltered } from './conversations.js';
import { githubItems, githubView } from './github.js';
import { openReport } from './reports.js';
import { sessionRows } from './overview.js';

const PERIODS: [string, string][] = [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']];
let days = 30;
const period = (again: () => Promise<unknown>) => { const s = select(PERIODS, String(days)); s.setAttribute('aria-label', 'Period'); s.onchange = () => { days = Number(s.value); void again(); }; return s; };

export async function projectsView() {
  mark(null); const here = view('projects', projectsView);
  const [p, folders] = await Promise.all([api('/api/projects?days=' + days), api('/api/folders').catch(() => null)]);
  if (!here()) return;
  const { box, panel } = page('Projects', button('GitHub', () => githubView()), button('Report', () => openReport({ period: 'week' })), period(projectsView));
  if (!p.projects.length) panel('No project yet', el('p', null, 'Give a folder a project name below. Sessions that work in it are then grouped here, whichever agent runs them. You can also set a project in a single conversation.'));
  else {
    const cards = el('div', 'pcards');
    for (const x of p.projects) {
      const c = button('', () => projectView(x.project), 'pcard');
      c.append(el('span', 't', x.project), el('span', null, x.providers.map((a) => NAME[a]).join(', ')), el('span', 'muted small', plural(x.sessions, 'session') + ' · ' + plural(x.prompts, 'prompt') + ' · ' + dur(x.active_ms) + ' observed'), el('span', 'muted small', 'Last activity ' + ago(x.last_at)));
      if (x.overlaps) c.append(el('span', 'warnline', plural(x.overlaps, 'potential overlap')));
      cards.append(c);
    }
    box.append(cards);
  }
  if (p.unassigned) panel('Without a project', el('p', null, plural(p.unassigned.sessions, 'session') + ' in this period ran in folders without a project name.'), button('Show conversations', () => showFiltered({})));
  if (folders) panel('Folders', foldersBody(folders));
}

function foldersBody(state) {
  const box = el('div');
  const draw = (s) => {
    const list = el('div');
    if (s.folders === null) { box.replaceChildren(el('p', 'error', 'The file with your folder names cannot be read, so nothing is changed. Its place: .a2a\\reporter\\labels.json')); return; }
    if (!s.folders.length) list.append(el('p', 'muted', 'No folder has a project name.'));
    for (const f of s.folders) {
      const row = el('div', 'folder'); const text = el('span'); text.append(el('strong', null, f.repository), ' ' + f.folder, el('div', 'muted small', f.branch ? 'Name and current branch are recorded' : 'Only the name is recorded'));
      row.append(text, button('Remove', async () => { if (confirm('Stop naming sessions in ' + f.folder + '? Sessions that already carry the name keep it.')) draw(await api('/api/folders', json('PUT', { folder: f.folder, project: null }))); }));
      list.append(row);
    }
    const folder = el('input'); folder.placeholder = 'C:\\Users\\you\\code\\shop'; folder.spellcheck = false;
    const name = el('input'); name.maxLength = 40; name.placeholder = 'Shop';
    const branch = checkbox('Also record the current Git branch');
    const agree = checkbox(s.shared
      ? 'I agree: this name, and the branch if chosen, is recorded with sessions in this folder and sent to my A2A server, where everyone who may see my sessions sees it'
      : 'I agree: this name, and the branch if chosen, is recorded with sessions in this folder. It stays on this computer');
    const note = el('p', 'error small'); note.setAttribute('role', 'alert');
    const add = button('Add folder', async () => {
      note.textContent = '';
      await api('/api/folders', json('PUT', { folder: folder.value.trim(), project: name.value.trim(), branch: branch.box.checked, agreed: agree.box.checked })).then(draw, (e) => { note.textContent = e.message; });
    });
    const row = el('div', 'inline'); row.append(field('Folder', folder), field('Project name', name));
    box.replaceChildren(list, el('h2', null, 'Add a folder'), row, branch.row, agree.row,
      el('p', 'muted small', 'The folder’s path is kept only on this computer. Branch names can reveal what you work on. A2A reads the branch from the folder’s own .git/HEAD file and no source files. It applies from the next event on.'), note, add);
  };
  draw(state);
  return box;
}

const tokens = (t) => (t === null ? 'not reported' : fmt(t.total) + (t.incomplete ? ' (some missing)' : ''));

export async function projectView(name: string) {
  mark(null); const here = view('projects', () => projectView(name));
  const p = await api('/api/project?days=' + days + '&name=' + encodeURIComponent(name)).catch(async (e) => { if (days < 90) { days = 90; return api('/api/project?days=90&name=' + encodeURIComponent(name)); } throw e; });
  if (!here()) return;
  const { box, panel } = page(name, button('Report', () => openReport({ period: 'week', project: name })), button('Conversations', () => showFiltered({ project: name })), period(() => projectView(name)));
  box.prepend(button('← All projects', projectsView, 'back'));

  const cards = el('div', 'cards'); const t = p.totals;
  for (const [label, value, sub] of [['Sessions', String(t.sessions), plural(t.prompts, 'prompt')], ['Observed activity', dur(t.active_ms), dur(t.waiting_for_you_ms) + ' waiting for you'], ['Tool runs', String(t.tool_runs), plural(t.failures, 'failure')], ['Tokens', p.tokens ? fmt(p.tokens.total) : '–', p.tokens ? 'reported by the agents' : 'none reported']]) {
    const c = el('div', 'card'); c.append(el('div', 'muted small', label), el('div', 'big', value), el('div', 'muted small', sub)); cards.append(c);
  }
  box.append(cards);

  if (p.overlaps.length) {
    const list = el('ul', 'rows');
    for (const o of p.overlaps.slice(0, 8)) {
      const li = el('li'); const text = el('span', 'rowtext'); text.style.padding = '10px 0';
      const names = el('span', 't'); o.sessions.forEach((s, i) => { if (i) names.append(' and '); names.append(button(s.title || 'Untitled', () => openAt(s.session_ref), 'link')); });
      text.append(names, el('span', 'muted small', o.sessions.map((s) => NAME[s.provider]).join(' and ') + ' · ' + (o.branch ? 'both on ' + o.branch : 'branch not known for both') + ' · ' + when(o.from) + ' to ' + new Date(o.to).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })));
      li.append(text); list.append(li);
    }
    panel('Potential overlaps (inferred)', list, el('p', 'muted small', 'These sessions changed files in this project within half an hour of each other. A2A does not know which files, so this is a hint to check, not a conflict it found.'));
  }

  panel('Prompts per day', agentBars(p.daily, (d) => d.prompts, 'Prompts'));
  panel('By agent', table(['Agent', 'Sessions', 'Prompts', 'Tool runs', 'Failures', 'Observed activity', 'Tokens', 'API-equivalent estimate'], p.providers.map((x) => ({ cells: [NAME[x.provider], String(x.sessions), String(x.prompts), String(x.tool_runs), String(x.failures), dur(x.active_ms), tokens(x.tokens), x.tokens && x.tokens.cost_usd !== null ? usd(x.tokens.cost_usd) : 'not reported'] }))));
  const gh = await api('/api/github').catch(() => null); const tied = gh ? gh.status.repos.filter((r) => r.project === name).map((r) => r.repo) : [];
  if (tied.length) panel('GitHub: ' + tied.join(', '), githubItems({ ...gh, items: gh.items.filter((i) => tied.includes(i.repo) && i.kind !== 'commit').slice(0, 8) }, () => projectView(name)), button('Open GitHub page', () => githubView(tied[0])));
  if (p.branches.length) panel('Branches', table(['Branch', 'Sessions', 'Last activity'], p.branches.map((b) => ({ cells: [b.branch, String(b.sessions), ago(b.last_at)] }))));
  panel('Sessions', sessionRows(p.sessions.filter((s) => s.row).slice(0, 20).map((s) => s.row)), ...(p.sessions.length > 20 ? [button('All ' + p.sessions.length + ' sessions', () => showFiltered({ project: name }))] : []));

  const list = el('ol', 'tl'); let day = '';
  const shown = p.timeline.slice(0, 60);
  for (const e of shown) {
    const d = new Date(e.at).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }); if (d !== day) { day = d; list.append(el('li', 'day', d)); }
    const li = el('li'); const tm = el('time', null, new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })); tm.dateTime = e.at;
    li.append(tm, el('span', e.type.includes('failure') ? 'fail' : e.type === 'permission_request' ? 'perm' : null, EVENT[e.type] || e.type), button(e.title || 'Untitled', () => openAt(e.session_ref), 'link'), el('span', 'muted', NAME[e.provider])); list.append(li);
  }
  panel('Timeline', list, ...(p.timeline.length > shown.length ? [el('p', 'muted small', 'The latest ' + shown.length + ' events. The conversations have all of them.')] : []));

}
