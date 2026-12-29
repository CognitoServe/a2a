/** The personal library (D-077): what the person chose to keep. Nothing is added by itself, and nothing leaves this computer. */

import { ago, api, button, checkbox, copyButton, dialog, download, el, facts, fail, field, json, markdown, Missing, page, plural, select, view } from './dom.js';
import { mark, openAt } from './conversations.js';

export const KINDS: [string, string][] = [['prompt', 'Prompt'], ['snippet', 'Code snippet'], ['solution', 'Solution'], ['finding', 'Research finding'], ['discovery', 'Technical discovery']];
export const kindName = (kind: string) => (KINDS.find(([k]) => k === kind) || [kind, kind])[1];
const filter = { q: '', kind: '', tag: '', project: '', bookmarked: '' };
/** Code keeps its spacing; the rest is read as Markdown. */
const bodyOf = (item) => (item.kind === 'snippet' ? el('pre', 'code', item.body) : markdown(item.body));
const star = (item, done: () => unknown) => {
  const b = button(item.bookmarked ? '★' : '☆', async () => { await api('/api/library/' + item.id, json('PATCH', { bookmarked: !item.bookmarked })); await done(); }, 'icon star' + (item.bookmarked ? ' set' : ''));
  b.title = item.bookmarked ? 'Remove bookmark' : 'Bookmark'; b.setAttribute('aria-label', b.title + ': ' + item.title); b.setAttribute('aria-pressed', String(item.bookmarked)); return b;
};

/** The form for a new item, or for a changed one when `item.id` is set. */
export async function editItem(item: { id?: string; kind?: string; title?: string; body?: string; tags?: string[]; project?: string | null; source?: unknown; bookmarked?: boolean }, done?: (saved) => unknown) {
  const [{ tags, projects }, seen] = await Promise.all([api('/api/library?kind=none'), api('/api/projects?days=90')]);
  const kind = select(KINDS, item.kind || 'finding');
  const title = el('input'); title.maxLength = 120; title.value = item.title || '';
  const body = el('textarea'); body.rows = 12; body.value = item.body || ''; body.spellcheck = false;
  const tag = el('input'); tag.value = (item.tags || []).join(', '); tag.placeholder = 'for example: postgres, performance';
  const project = el('input'); project.value = item.project || ''; project.maxLength = 60; project.setAttribute('list', 'library-projects');
  const names = el('datalist'); names.id = 'library-projects'; for (const n of new Set([...projects, ...seen.projects.map((p) => p.project)])) { const o = el('option'); o.value = n; names.append(o); }
  const marked = checkbox('Bookmark it', item.bookmarked);
  const error = el('p', 'error small'); error.setAttribute('role', 'alert');
  const row = el('div', 'inline'); row.append(field('Category', kind), field('Project (optional)', project));
  const save = button('Save', async () => {
    error.textContent = '';
    const value = { kind: kind.value, title: title.value, body: body.value, tags: tag.value.split(',').map((t) => t.trim()).filter(Boolean), project: project.value.trim(), source: item.source || null, bookmarked: marked.box.checked };
    try { const saved = await api('/api/library' + (item.id ? '/' + item.id : ''), json(item.id ? 'PUT' : 'POST', value)); d.close(); await done?.(saved); } catch (e: any) { if (e instanceof Missing) throw e; error.textContent = e.message || 'It could not be saved.'; }
  }, 'primary');
  const d = dialog(item.id ? 'Change item' : 'Save to library', field('Title', title), row, field('Text', body), field('Tags, separated by commas', tag), ...(tags.length ? [el('p', 'muted small', 'Used before: ' + tags.slice(0, 12).join(', '))] : []), names, marked.row, error, save);
  title.focus();
}

/** Saves a part of a conversation: the selected text when there is a selection inside it, otherwise all of it. */
export function saveButton(kind: string, text: string, box: Node, source: { session_ref: string; seq: number }, project: string | null) {
  const b = button('Save to library', () => {
    const chosen = getSelection(); const part = chosen && !chosen.isCollapsed && box.contains(chosen.anchorNode) && box.contains(chosen.focusNode) ? chosen.toString() : text;
    const first = part.trim().split('\n')[0].replace(/^[#>*\-\s]+/, '');
    return editItem({ kind, title: first.length > 80 ? first.slice(0, 79) + '…' : first, body: part.slice(0, 64 * 1024), project, source });
  });
  b.onmousedown = (e) => e.preventDefault(); // Pressing the button must not clear the selection.
  return b;
}

export async function openItem(id: string) {
  const item = await api('/api/library/' + id); const again = async () => { d.close(); await libraryView(); };
  const source = item.source ? button('Open the conversation', async () => { d.close(); await openAt(item.source.session_ref, item.source.seq).catch((e) => { if (!(e instanceof Missing)) throw e; fail(new Error('That conversation has been deleted. The saved item stays in your library.')); }); }, 'link') : null;
  const buttons = el('div', 'bar');
  buttons.append(copyButton(() => item.body, 'Copy text'), button('Change', () => { d.close(); return editItem(item, () => libraryView()); }), button('Delete', async () => { if (confirm('Delete "' + item.title + '" from your library?')) { await api('/api/library/' + id, { method: 'DELETE' }); await again(); } }, 'danger'));
  const text = el('div', 'preview'); text.tabIndex = 0; text.append(bodyOf(item));
  const d = dialog(item.title, facts([['Category', kindName(item.kind)], ['Project', item.project], ['Tags', item.tags.join(', ')], ['Saved', ago(item.created_at)], ['From', source]]), text, buttons);
}

export async function libraryView() {
  mark(null); const here = view('library', libraryView);
  const [all, r] = await Promise.all([api('/api/library?kind=none'), api('/api/library?' + new URLSearchParams(filter))]);
  if (!here()) return;
  const file = el('input'); file.type = 'file'; file.accept = '.json,application/json'; file.hidden = true;
  const note = el('p', 'small'); note.setAttribute('role', 'status');
  file.onchange = async () => {
    const chosen = file.files[0]; if (!chosen) return;
    try {
      let value; try { value = JSON.parse(await chosen.text()); } catch { throw new Error('This file is not an A2A library export.'); }
      const done = await api('/api/library/import', json('POST', value)); await libraryView();
      (document.getElementById('library-note') as HTMLElement).textContent = plural(done.added, 'item') + ' added, ' + done.skipped + ' already there' + (done.invalid ? ', ' + done.invalid + ' not usable' : '') + '.';
    } catch (e: any) { note.className = 'error small'; note.textContent = e.message; }
  };
  note.id = 'library-note';
  const { box, panel } = page('Library', button('Import', () => file.click()), ...(all.total ? [button('Export', () => download('/api/library/export', 'a2a-library.json'))] : []), button('New item', () => editItem({}, () => libraryView()), 'primary'));
  box.append(file, note);
  if (!all.total) {
    panel('Nothing saved yet', el('p', null, 'Keep what you want to find again: a prompt that worked, a snippet, a solution, a finding. Use “Save to library” in any conversation, or make a new item here.'), el('p', 'muted small', 'Your library is encrypted on this computer. It stays when conversations are deleted, and it is never sent anywhere.'));
    return;
  }
  const search = el('input'); search.type = 'search'; search.value = filter.q; search.placeholder = 'Whole words or their beginnings';
  const pick = (label, key, options) => { const s = select([['', label], ...options], filter[key]); s.onchange = () => { filter[key] = s.value; void libraryView().catch(fail); }; return s; };
  search.onchange = () => { filter.q = search.value; void libraryView().catch(fail); };
  const only = checkbox('Bookmarked only', filter.bookmarked === '1'); only.box.onchange = () => { filter.bookmarked = only.box.checked ? '1' : ''; void libraryView().catch(fail); };
  const pair = (v: string): [string, string] => [v, v];
  const filters = el('div', 'inline'); filters.append(field('Search', search), field('Category', pick('All', 'kind', KINDS)), field('Tag', pick('All', 'tag', all.tags.map(pair))), field('Project', pick('All', 'project', all.projects.map(pair))), only.row);
  const list = el('ul', 'rows lib');
  for (const item of r.items.slice(0, 200)) {
    const li = el('li'); const b = button('', () => openItem(item.id), 'row'); const text = el('span', 'rowtext');
    text.append(el('span', 't', item.title), el('span', 'muted small', [kindName(item.kind), item.project, ...item.tags.map((t) => '#' + t), ago(item.updated_at)].filter(Boolean).join(' · ')), el('span', 'peek', item.body.replace(/\*\*|`+|^\s*(#+|[-*]) /gm, '').replace(/\s+/g, ' ').slice(0, 180)));
    b.append(text); li.append(b, copyButtonFor(item.id), star(item, libraryView)); list.append(li);
  }
  const filtered = Object.values(filter).some(Boolean);
  panel(filtered ? r.items.length + ' of ' + plural(all.total, 'item') : plural(all.total, 'item'), filters, r.items.length ? list : el('p', 'muted', 'Nothing matches these filters.'),
    ...(filtered ? [button('Clear filters', () => { for (const k of Object.keys(filter)) filter[k] = ''; return libraryView(); })] : []), ...(r.items.length > 200 ? [el('p', 'muted small', 'The latest 200 are shown. Search to find older ones.')] : []));
}
/** The list has only the beginning of a long text, so the whole one is fetched when it is copied. */
function copyButtonFor(id: string) {
  const b = button('Copy', async () => { await navigator.clipboard.writeText((await api('/api/library/' + id)).body); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); }, 'quiet-button');
  return b;
}
