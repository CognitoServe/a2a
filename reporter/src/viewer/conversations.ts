/** Conversations: the list with search and filters (D-063), and one conversation with its turns (D-057, D-059). */

import { $, ago, api, brief, button, checkbox, clock, copyButton, dialog, download, el, fail, fmt, markdown, NAME, span, STATE, tokText, usd, view, when } from './dom.js';

import { githubItems } from './github.js';
import { saveButton } from './library.js';
import { openReplay } from './replay.js';

/** One line at the foot of the sidebar: a dot, what it is about, how it is, since when. */
const health = (dot: string, title: string, state: string, detail: string) => { const d = el('div', 'health ' + dot); d.append(el('span', 'faint', title), el('span', 'how', state), el('span', 'faint', detail)); return d; };
/** The recording state in the header, and the foot of the sidebar. */
export async function status() {
  const s = await api('/api/status');
  const rec = $('rec'); rec.className = 'rec ' + (s.recording ? 'on' : 'off'); rec.textContent = s.problem ? 'Not saving' : s.recording ? 'Recording' : 'Paused';
  rec.title = s.problem ? 'A2A cannot write your history: the disk is full, or another program holds the file. A2A keeps trying. Your agents are not affected.' : '';
  const t = $('toggle'); t.hidden = Boolean(s.problem); t.textContent = s.recording ? 'Pause recording' : 'Resume recording';
  t.onclick = async () => { await api('/api/recording/' + (s.recording ? 'pause' : 'resume'), { method: 'POST' }).catch(fail); await status(); };
  const heard = Object.values<string | null>(s.last_event_at || {}).filter(Boolean).sort() as string[];
  $('foot').replaceChildren(
    health('good', 'This computer', 'Monitoring', 'Updated ' + new Date().toLocaleTimeString()),
    health(heard.length ? 'good' : 'wait', 'Your agents', heard.length ? heard.length + (heard.length === 1 ? ' agent reports' : ' agents report') : 'None heard from yet', heard.length ? 'Last heard ' + ago(heard.at(-1)) : 'See Devices and connections'));
}

// ---------- list
let selected: string | null = null; let shown = 0;
function item(c) {
  const li = el('li'); li.tabIndex = 0; li.setAttribute('aria-selected', String(c.session_ref === selected)); li.dataset.ref = c.session_ref;
  const st = el('div', 'small'); if (c.state) st.append(el('span', 'st ' + c.state.state, STATE[c.state.state])); // The badge says it; the reason is in the conversation (BUG-02).
  li.append(el('div', 't', (c.title || (c.turns ? 'Untitled: no prompt recorded' : 'Activity only, no prompt recorded')) + (c.custom_title ? ' ✎' : '') + (c.bookmarked ? ' ★' : '')), st, el('div', 'muted small', NAME[c.provider] + (c.project ? ' · ' + c.project : '') + ' · ' + c.turns + (c.turns === 1 ? ' turn · ' : ' turns · ') + brief(c.last_at)));
  li.onclick = () => open(c.session_ref).catch(fail); li.onkeydown = (e) => { if (e.key === 'Enter') open(c.session_ref).catch(fail); };
  return li;
}
export async function list(more = false) {
  const offset = more ? shown : 0;
  const { conversations } = await api('/api/conversations?limit=100&offset=' + offset);
  const ul = $('list'); if (!more) { ul.replaceChildren(); shown = 0; }
  if (!more && conversations.length === 0) ul.append(el('li', 'muted', 'Nothing recorded yet. Start a session in one of your agents; its prompts appear here.'));
  for (const c of conversations) ul.append(item(c));
  shown += conversations.length;
  $('more').hidden = conversations.length < 100;
}
$('more').onclick = () => (filtering(filterValues()) ? search(null, true) : list(true)).catch(fail);
export const mark = (ref: string | null = selected) => { selected = ref; for (const li of $('list').children) if (li.dataset.ref) li.setAttribute('aria-selected', String(li.dataset.ref === selected)); };

// ---------- one conversation
export const EVENT: Record<string, string> = { not_kept: 'Later events were not kept for a while', session_start: 'Session started', session_end: 'Session ended', prompt_submit: 'Prompt sent', tool_use_start: 'Tool started', tool_use_end: 'Tool finished', tool_use_failure: 'Tool failed', permission_request: 'Permission asked', agent_stop: 'Turn finished', agent_turn_failure: 'Turn failed' };
const startOf = (t) => t.prompt_at || t.response_at || '';
const OUTCOME: Record<string, [string, string]> = { completed: ['Completed', 'ok'], ended: ['Turn ended', 'ok'], no_message: ['Ended, no message from the agent', 'warn'], failed: ['Failed (reported by the agent)', 'bad'], interrupted: ['Ended without a final message', 'warn'], running: ['Running, or stopped before it finished', 'warn'] };
const toolText = (o) => { const parts = Object.entries(o.tools).map(([k, n]) => n + ' ' + k); if (o.tool_failures) parts.push(o.tool_failures + ' failed'); if (o.permissions) parts.push(o.permissions + (o.permissions === 1 ? ' permission request' : ' permission requests')); return parts.length ? parts.join(', ') : 'no tool activity'; };
function taskPanel(s) {
  const box = el('section', 'task ' + s.state); box.setAttribute('aria-label', 'Current task');
  const head = el('div'); head.append(el('span', 'st ' + s.state, STATE[s.state])); if (s.attention) head.append(el('span', 'attn', s.attention));
  box.append(el('h2', null, 'Current task'), head, el('p', 'small', s.reason));
  const dl = el('dl'); const row = (k, v) => { if (v === null || v === undefined || v === '') return; const dd = el('dd'); if (typeof v === 'string') dd.textContent = v; else dd.append(v); dl.append(el('dt', null, k), dd); };
  if (s.instruction_changed) { row('You first asked', s.objective); row('Latest instruction', s.latest_instruction); }
  else row('You asked', s.latest_instruction || 'No prompt was recorded for this session.');
  row('Last observed', s.last_activity ? s.last_activity.text + ' · ' + when(s.last_activity.at) : 'No activity observed.');
  row('Tokens (exported by the agent)', tokText(s.tokens) + (s.tokens && s.tokens.cost_usd !== null ? ' · API-equivalent estimate ' + usd(s.tokens.cost_usd) : ''));
  row('Observed in total', toolText(s.observed) + ' · ' + s.turns.length + (s.turns.length === 1 ? ' turn' : ' turns') + ' · ' + span(s.duration_ms));
  if (s.reported.length) { const ul = el('ul'); for (const r of s.reported) ul.append(el('li', null, r.text)); const v = el('div'); v.append(ul, el('div', 'claim', "The agent's own words from its final messages; A2A did not verify them.")); row('Agent reports', v); }
  if (s.problems.length) { const ul = el('ul'); for (const p of s.problems) ul.append(el('li', null, p)); row('Problems it mentions', ul); }
  box.append(dl);
  return box;
}
function turnStrip(ts, model) {
  const strip = el('div', 'strip'); if (!ts) return strip;
  const [label, cls] = OUTCOME[ts.outcome];
  strip.append(el('span', cls, label + (ts.started_at && ts.ended_at ? ' · ' + span(Date.parse(ts.ended_at) - Date.parse(ts.started_at)) : '')), el('span', null, 'Observed: ' + toolText(ts.observed)));
  if (model) strip.append(el('span', null, 'Model: ' + model));
  if (ts.claims_tests_passed) strip.append(el('span', 'warn', 'Says tests passed (not verified by A2A)'));
  if (ts.problems.length) strip.append(el('span', 'bad', 'Mentions a problem'));
  if (ts.tokens) strip.append(el('span', null, 'Tokens: ' + fmt(ts.tokens.total) + (ts.tokens.cost_usd !== null ? ' · est. ' + usd(ts.tokens.cost_usd) : '')));
  return strip;
}
function timelineFor(t, next, events) {
  const from = startOf(t); const until = next ? startOf(next) : '\uffff';
  return events.filter((e) => e.at >= from && e.at < until && e.type !== 'prompt_submit');
}
function eventList(events) {
  const ol = el('ol', 'tl');
  for (const e of events) {
    const li = el('li'); const tm = el('time', null, clock(e.at)); tm.dateTime = e.at;
    li.append(tm, el('span', e.type.includes('failure') ? 'fail' : e.type === 'permission_request' ? 'perm' : null, (EVENT[e.type] || e.type) + (e.activity ? ' · ' + e.activity : '')));
    ol.append(li);
  }
  return ol;
}
function turnView(t, isLast, ended, events, ts, conversation) {
  const save = (kind: string, text: string, part: Node) => saveButton(kind, text, part, { session_ref: conversation.session_ref, seq: t.seq }, conversation.project);
  const box = el('article', 'turn'); box.id = 'turn-' + t.seq; box.append(turnStrip(ts, t.model));
  const p = el('div', 'part'); const pl = el('div', 'label'); pl.append(el('span', 'you', 'You wrote'), el('span', null, when(t.prompt_at)));
  p.append(pl, t.damaged?.includes('prompt') ? el('p', 'state fail', 'This prompt was kept, but its stored copy is damaged and cannot be read.') : t.prompt === null ? el('p', 'muted', 'No prompt recorded for this turn. It may have started without a typed prompt (for example after a background task), or its prompt was not observed.') : el('div', 'prompt', t.prompt));
  if (t.prompt !== null) pl.append(save('prompt', t.prompt, p));
  if (t.prompt_truncated) p.append(el('div', 'cut', 'Cut at 256 KB.'));
  const r = el('div', 'part'); const rl = el('div', 'label'); rl.append(el('span', 'agent', "Agent's final message"), el('span', null, when(t.response_at)));
  r.append(rl);
  if (t.response !== null) {
    const raw = el('button', null, 'Show as text'); raw.type = 'button'; let plain = false;
    const body = el('div'); body.append(markdown(t.response));
    raw.onclick = () => { plain = !plain; raw.textContent = plain ? 'Show formatted' : 'Show as text'; body.replaceChildren(plain ? el('pre', null, t.response) : markdown(t.response)); };
    rl.append(raw, save('solution', t.response, body)); r.append(body);
    if (t.response_truncated) r.append(el('div', 'cut', 'Cut at 256 KB.'));
  } else if (t.damaged?.includes('response')) r.append(el('p', 'state fail', 'This message was kept, but its stored copy is damaged and cannot be read.'));
  else if (t.response_status === 'unavailable') r.append(el('p', 'state', 'The turn ended. Antigravity does not give its replies to A2A; read this one in Antigravity.'));
  else if (t.response_status === 'none') r.append(el('p', 'state', 'The agent reported no final message for this turn.'));
  else if (t.response_status === 'failed') r.append(el('p', 'state fail', 'The turn failed, as reported by the agent. There is no final message.'));
  else if (isLast && !ended) r.append(el('p', 'state wait', 'Running, or stopped before it finished. A final message appears here if the agent sends one.'));
  else r.append(el('p', 'state wait', 'Ended without a final message: it was interrupted, or its message was not observed.'));
  const counts = Object.entries(t.activity);
  if (counts.length) { const chips = el('div', 'chips'); for (const [k, n] of counts) chips.append(el('span', 'chip', k + ' × ' + n)); r.append(chips); }
  if (events.length) {
    const failed = events.filter((e) => e.type.includes('failure')).length;
    const d = el('details'); d.append(el('summary', null, 'Activity: ' + events.length + (events.length === 1 ? ' event' : ' events') + (failed ? ', ' + failed + ' failed' : '')), eventList(events)); r.append(d);
  }
  box.append(p, r);
  return box;
}
export let current: any = null;
async function open(ref: string, before?: number) {
  const page = await api('/api/conversations/' + ref + '?limit=30' + (before ? '&before=' + before : ''));
  const d = $('detail');
  if (!before) {
    view('convos', () => Promise.all([open(ref), search()]));
    selected = ref; mark(); current = { ref, conversation: page.conversation, turns: [], timeline: [], ended: page.ended };
    d.replaceChildren();
    const c = page.conversation;
    const bar = el('div', 'bar');
    const exp = el('button', null, 'Export'); exp.type = 'button'; exp.onclick = () => download('/api/export?session=' + ref, 'a2a-conversation.json').catch(fail);
    const del = el('button', 'danger', 'Delete conversation'); del.type = 'button';
    del.onclick = async () => { if (confirm('Delete this conversation from this computer? This cannot be undone.')) { await api('/api/conversations/' + ref, { method: 'DELETE' }).catch(fail); selected = null; d.replaceChildren(el('p', 'muted', 'Conversation deleted.')); await refresh(); } };
    const save = async (field, value) => { await api('/api/conversations/' + ref + '/' + field, { method: 'PUT', body: JSON.stringify({ value }) }).catch(fail); await list(); await open(ref); };
    const ren = el('button', null, 'Rename'); ren.type = 'button';
    ren.onclick = () => { const v = prompt('Name for this session (only on this computer):', c.title || ''); if (v !== null && v.trim()) save('name', v.trim().slice(0, 80)); };
    const proj = el('button', null, c.project ? 'Edit project' : 'Set project'); proj.type = 'button';
    proj.onclick = () => { const v = prompt('Project label for this session (only on this computer; empty to clear):', c.project_source === 'custom' ? c.project : ''); if (v !== null) save('project', v.trim() ? v.trim().slice(0, 60) : null); };
    const extra: Node[] = [button('Pick up again', () => resume(ref)), button('Replay', () => openReplay(c.title || 'Untitled', current.turns, current.timeline, EVENT))];
    const star = el('button', null, c.bookmarked ? '★ Bookmarked' : '☆ Bookmark'); star.type = 'button'; star.setAttribute('aria-pressed', String(c.bookmarked));
    star.onclick = async () => { await api('/api/conversations/' + ref + '/bookmark', { method: 'PUT', body: JSON.stringify({ value: !c.bookmarked }) }).catch(fail); c.bookmarked = !c.bookmarked; star.textContent = c.bookmarked ? '★ Bookmarked' : '☆ Bookmark'; star.setAttribute('aria-pressed', String(c.bookmarked)); };
    extra.push(star);
    if (c.custom_title) { const reset = el('button', null, 'Use automatic name'); reset.type = 'button'; reset.onclick = () => save('name', null); extra.push(reset); }
    bar.append(el('h2', 'title', c.title || 'Untitled: no prompt recorded'), ren, ...extra, proj, exp, del);
    const origin = el('div', 'muted small', c.custom_title ? 'Your name for this session' + (c.auto_title ? ' · automatic: ' + c.auto_title : '') : c.auto_title ? 'Named automatically from your first prompt' : 'No prompt recorded, so no automatic name');
    const meta = el('div', 'meta');
    meta.append(el('span', 'badge', NAME[c.provider]), ...(c.project ? [el('span', null, 'Project ' + c.project + (c.project_source === 'custom' ? ' (your label)' : ''))] : []), el('span', null, 'Session ' + ref.slice(0, 12)), el('span', null, 'Started ' + when(c.first_at)), el('span', null, 'Last activity ' + when(c.last_at)), el('span', null, c.turns + (c.turns === 1 ? ' turn' : ' turns')), el('span', page.ended ? null : 'ok', page.ended ? 'Session ended' : 'Session not reported ended'));
    if (page.timeline_capped) meta.append(el('span', 'warn', 'Activity list full: of later events only the newest is kept'));
    const summary = await api('/api/conversations/' + ref + '/summary').catch(() => null);
    current.summary = summary; current.bySeq = new Map((summary ? summary.turns : []).map((x) => [x.seq, x]));
    const task = summary ? taskPanel(summary) : el('div');
    const gh = await api('/api/github?session=' + ref).catch(() => null);
    if (gh && gh.items.length) task.append(el('h2', null, 'On GitHub'), githubItems(gh, () => open(ref)));
    d.append(bar, origin, meta, task, el('div', null), el('div', null));
  }
  current.turns = page.turns.concat(current.turns); current.has_earlier = page.has_earlier;
  current.timeline = page.timeline.concat(current.timeline.filter((e) => !page.timeline.some((p) => p.at === e.at && p.type === e.type)));
  const [, , , , earlierBox, turnsBox] = d.children;
  earlierBox.replaceChildren();
  if (page.has_earlier) { const b = el('button', null, 'Load earlier turns'); b.type = 'button'; b.onclick = () => open(ref, current.turns[0].seq).catch(fail); earlierBox.append(b); }
  turnsBox.replaceChildren();
  const lead = current.turns.length && !page.has_earlier ? current.timeline.filter((e) => e.at < startOf(current.turns[0])) : [];
  if (lead.length) { const pre = el('details'); pre.append(el('summary', null, 'Before the first turn: ' + lead.length + (lead.length === 1 ? ' event' : ' events')), eventList(lead)); turnsBox.append(pre); }
  if (!current.turns.length) turnsBox.append(el('p', 'muted', 'No prompt or final message was recorded for this session. Activity observed:'), eventList(current.timeline));
  current.turns.forEach((t, i) => turnsBox.append(turnView(t, i === current.turns.length - 1, current.ended, timelineFor(t, current.turns[i + 1], current.timeline), current.bySeq.get(t.seq), current.conversation)));
  if (!before && turnsBox.lastElementChild) turnsBox.lastElementChild.scrollIntoView({ block: 'end' });
}
let timer: ReturnType<typeof setTimeout>;
$('search').oninput = (e) => { clearTimeout(timer); timer = setTimeout(() => search(e.target.value).catch(fail), 250); };
// ---------- search and filters (D-063)
let findOffset = 0;
const filterValues = () => ({ q: $('search').value.trim(), provider: $('f-provider').value, project: $('f-project').value, state: $('f-state').value, from: $('f-from').value, to: $('f-to').value, bookmarked: $('f-bookmarked').checked ? '1' : '', sort: $('f-sort').value });
const filtering = (f) => f.q || f.provider || f.project || f.state || f.from || f.to || f.bookmarked;
function highlighted(text, terms) {
  const box = el('div', 't snip'); const set = new Set(terms);
  let last = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}_]+/gu)) {
    if (!set.has(m[0].normalize('NFKC').toLowerCase())) continue;
    if (m.index > last) box.append(document.createTextNode(text.slice(last, m.index)));
    box.append(el('mark', null, m[0])); last = m.index + m[0].length;
  }
  box.append(document.createTextNode(text.slice(last)));
  return box;
}
export async function search(_: unknown = null, more = false) {
  const f = filterValues();
  if (!filtering(f)) { await list(); return; }
  findOffset = more ? findOffset : 0;
  const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v)); params.set('offset', String(findOffset)); params.set('limit', '30');
  const r = await api('/api/find?' + params.toString());
  const ul = $('list'); if (!more) ul.replaceChildren();
  if (!more) ul.append(el('li', 'muted small', r.total + (r.total === 1 ? ' conversation' : ' conversations') + (f.q ? ' match' : '')));
  if (r.total === 0) ul.append(el('li', 'muted', f.q ? 'No matches. Search finds whole words in names, projects, agents, activity, your prompts and the agents’ final messages.' : 'No conversations match these filters.'));
  for (const x of r.results) {
    const li = item(x.conversation);
    if (x.matched.length) li.append(el('div', 'muted small', 'Matched: ' + x.matched.join(', ')));
    for (const h of x.hits) {
      const s = highlighted(h.snippet, r.terms); s.tabIndex = 0; s.title = 'Open this turn';
      s.onclick = (e) => { e.stopPropagation(); openAt(h.session_ref, h.seq).catch(fail); };
      li.append(el('div', 'muted small', (h.kind === 'prompt' ? 'You wrote' : 'Agent') + ' · turn ' + h.seq), s);
    }
    ul.append(li);
  }
  findOffset += r.results.length;
  $('more').hidden = findOffset >= r.total;
  }
/** Opens a conversation, at one turn if given. */
export async function openAt(ref: string, seq?: number | null) {
  await open(ref);
  if (seq === null || seq === undefined) return;
  for (let n = 0; n < 40 && !document.getElementById('turn-' + seq) && current.has_earlier; n++) await open(ref, current.turns[0].seq);
  const t = document.getElementById('turn-' + seq); if (t) { const d = $('detail'); d.scrollTop = t.offsetTop - d.offsetTop - 8; t.classList.add('flash'); }
}
for (const id of ['f-provider', 'f-project', 'f-state', 'f-from', 'f-to', 'f-bookmarked', 'f-sort']) $(id).onchange = () => search().catch(fail);
export async function fillProjects() {
  const { conversations } = await api('/api/conversations?limit=500');
  const names = [...new Set<string>(conversations.map((c) => c.project).filter(Boolean))].sort();
  const sel = $('f-project'); const keep = sel.value; sel.replaceChildren(el('option', null, 'Any project')); sel.firstChild.value = '';
  for (const n of names) { const o = el('option', null, n); o.value = n; sel.append(o); }
  sel.value = keep;
}
export async function deleteAll() {
  const also = checkbox('Also delete my library, budgets, notification destinations and GitHub connection');
  const go = button('Delete all history', async () => {
    await api('/api/conversations', { method: 'DELETE', headers: { 'X-Confirm': also.box.checked ? 'delete-everything' : 'delete-all' } });
    box.close(); selected = null;
    $('detail').replaceChildren(el('p', 'muted', also.box.checked ? 'All history, the library and everything saved beside it were deleted.' : 'All history was deleted. Your library, budgets, notification destinations and GitHub connection are still here.')); await refresh();
  });
  go.classList.add('danger');
  const box = dialog('Delete all history',
    el('p', null, 'This deletes every conversation on this computer: prompts, replies, timelines and token usage. It cannot be undone.'),
    el('p', 'muted small', 'Unless you tick the box, your library, budgets, notification destinations and GitHub connection stay. Backups you made, exported files and the agents’ own transcripts are not touched.'),
    also.row, go);
}

export async function lock() { await api('/api/lock', { method: 'POST' }).catch(() => {}); await api('/api/status').catch((e) => fail(e, true)); }

export const missing = () => $('detail').replaceChildren(el('p', 'muted', 'This session has no personal history on this computer: it ran on another computer, before recording was on, or it was deleted.'));

export async function refresh() { await Promise.all([status(), $('search').value.trim() ? Promise.resolve() : list()]); }
/** New conversations appear by themselves in a list that nobody searches, filters or has scrolled through. */
export const refreshList = async () => { if (!document.querySelector('main.solo') && shown <= 100 && !filtering(filterValues()) && !$('list').contains(document.activeElement)) await list(); };

/** The list, filtered to the days from `from` to `to` (a day of the calendar) or to a project. */
export async function showFiltered(filter: { from?: string; to?: string; project?: string; q?: string }) {
  view('convos', () => search()); mark(null); current = null;
  await fillProjects();
  $('search').value = filter.q || ''; $('f-from').value = filter.from || ''; $('f-to').value = filter.to || ''; $('f-project').value = filter.project || '';
  for (const id of ['f-provider', 'f-state']) $(id).value = '';
  $('f-bookmarked').checked = false; $('filters').open = Boolean(filter.from || filter.to || filter.project);
  $('detail').replaceChildren(el('p', 'muted', 'Choose a conversation.'));
  await search();
}

/** What a person needs to go on with a session in the agent itself (D-075). A2A starts nothing and sends the agent nothing. */
export async function resume(ref: string) {
  const r = await api('/api/recovery/' + ref);
  const command = el('div', 'copyline'); command.append(el('code', null, r.command || r.picker), copyButton(() => r.command || r.picker));
  const text = el('pre', 'context', r.context);
  dialog('Pick up again',
    el('p', null, r.command ? 'Run this in the project’s folder to return to the session in ' + NAME[r.provider] + ':' : 'This session was recorded before A2A kept session IDs. This opens the agent’s own list of sessions:'),
    command,
    ...(r.provider === 'antigravity' ? [el('p', 'muted small', 'For conversations of the Antigravity CLI. In the app, choose the conversation from its list.')] : []),
    el('h3', null, 'Where it stands'), el('p', 'muted small', 'To give a new session the same background. Read it before you paste it anywhere.'), text,
    copyButton(() => r.context, 'Copy as text'));
}
