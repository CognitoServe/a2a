/** Static files of the personal history viewer. They contain no data; the page fetches it with the run's token. */

const INDEX = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>A2A personal history</title>
<link rel="stylesheet" href="/app.css">
<script src="/app.js" defer></script>
</head>
<body>
<header>
  <div><span class="dot"></span><strong>A2A</strong> <span class="muted">Personal history</span></div>
  <div class="right"><span id="rec" class="rec"></span><button id="toggle" type="button" hidden></button><span id="status" class="muted small"></span></div>
</header>
<p class="notice">Only on this computer. Exact prompts and each turn's final agent message, encrypted at rest, never sent to the A2A server or your team. Recorded from Claude Code and Codex sessions whose A2A hooks run (Codex: after you trust them). Not kept: tool output, intermediate messages.</p>
<main>
  <aside>
    <input id="search" type="search" placeholder="Search whole words" aria-label="Search personal history" autocomplete="off">
    <ul id="list" aria-label="Conversations"></ul>
    <button id="delete-all" class="danger" type="button">Delete all history</button>
  </aside>
  <section id="detail" aria-live="polite"><p class="muted">Choose a conversation.</p></section>
</main>
</body>
</html>
`;

const CSS = `:root{color-scheme:dark;--bg:#070b16;--panel:#0d1424;--line:#1c2740;--text:#d6deeb;--muted:#7d8aa5;--cyan:#22d3ee;--amber:#fbbf24;--red:#f87171}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,Segoe UI,sans-serif}
header{display:flex;justify-content:space-between;align-items:center;padding:12px 20px;border-bottom:1px solid var(--line)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--cyan);margin-right:8px}
.muted{color:var(--muted)}.small{font-size:12px}
.right{display:flex;gap:12px;align-items:center}.rec{font-size:12px;font-weight:600}.rec.on{color:var(--cyan)}.rec.off{color:var(--amber)}
.notice{margin:0;padding:8px 20px;font-size:12px;color:var(--muted);border-bottom:1px solid var(--line)}
main{display:grid;grid-template-columns:320px 1fr;height:calc(100vh - 90px)}
aside{border-right:1px solid var(--line);display:flex;flex-direction:column;min-height:0}
input{margin:12px;padding:8px 10px;background:var(--panel);border:1px solid var(--line);border-radius:6px;color:var(--text)}
input:focus,button:focus-visible,li:focus-visible{outline:2px solid var(--cyan);outline-offset:1px}
ul{list-style:none;margin:0;padding:0 8px;overflow:auto;flex:1}
li{padding:8px 10px;border-radius:6px;cursor:pointer;border:1px solid transparent}
li:hover{background:var(--panel)}li[aria-selected=true]{border-color:rgba(34,211,238,.5);background:var(--panel)}
li .t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
button{background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:6px;padding:6px 10px;cursor:pointer;font:inherit}
button:hover{border-color:var(--cyan)}.danger{color:var(--red)}aside .danger{margin:12px}
section{overflow:auto;padding:16px 24px}
.bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px}.bar h1{font-size:16px;margin:0 auto 0 0}
.turn{border:1px solid var(--line);border-radius:8px;margin-bottom:12px;background:var(--panel)}
.part{padding:10px 14px}.part+.part{border-top:1px solid var(--line)}
.label{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);display:flex;gap:8px}
.label .you{color:var(--cyan)}
pre{white-space:pre-wrap;word-break:break-word;margin:6px 0 0;font:13px/1.5 ui-monospace,Consolas,monospace}
.cut{color:var(--amber);font-size:12px}.chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
.chip{font-size:11px;border:1px solid var(--line);border-radius:10px;padding:0 8px;color:var(--muted)}
@media (max-width:800px){main{grid-template-columns:1fr;height:auto}aside{border-right:0;max-height:40vh}}
`;

const JS = `'use strict';
(() => {
  if (location.hash.length > 1) { sessionStorage.setItem('a2a-token', location.hash.slice(1)); history.replaceState(null, '', '/'); }
  const token = sessionStorage.getItem('a2a-token') || '';
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const when = (iso) => iso ? new Date(iso).toLocaleString() : '';
  const api = async (path, init = {}) => {
    const r = await fetch(path, { ...init, headers: { Authorization: 'Bearer ' + token, ...(init.headers || {}) } });
    if (r.status === 401) throw new Error('This link has expired. Run "node a2a.js personal open" again.');
    if (r.status === 503) throw new Error('Personal history is off on this computer.');
    if (!r.ok) throw new Error('Request failed (' + r.status + ').');
    return r.json();
  };
  let selected = null;
  const fail = (e) => { $('detail').replaceChildren(el('p', 'cut', e.message)); };
  async function status() {
    const s = await api('/api/status');
    const rec = $('rec'); rec.className = 'rec ' + (s.recording ? 'on' : 'off'); rec.textContent = s.recording ? '● Recording' : '❚❚ Paused';
    const t = $('toggle'); t.hidden = false; t.textContent = s.recording ? 'Pause recording' : 'Resume recording';
    t.onclick = async () => { await api('/api/recording/' + (s.recording ? 'pause' : 'resume'), { method: 'POST' }).catch(fail); await status(); };
    $('status').textContent = s.conversations + (s.conversations === 1 ? ' conversation, ' : ' conversations, ') + s.turns + (s.turns === 1 ? ' turn, ' : ' turns, ') + (s.bytes / 1048576).toFixed(1) + ' MB of ' + s.max_megabytes + ' MB, kept ' + s.retention_days + ' days';
  }
  async function list() {
    const { conversations } = await api('/api/conversations');
    const ul = $('list'); ul.replaceChildren();
    if (conversations.length === 0) ul.append(el('li', 'muted', 'Nothing recorded yet.'));
    for (const c of conversations) {
      const li = el('li'); li.tabIndex = 0; li.setAttribute('aria-selected', String(c.session_ref === selected));
      li.append(el('div', 't', c.title || 'Untitled conversation'), el('div', 'muted small', (c.provider === 'codex' ? 'Codex' : 'Claude Code') + ' · ' + c.turns + (c.turns === 1 ? ' turn · ' : ' turns · ') + when(c.last_at)));
      li.onclick = () => open(c.session_ref); li.onkeydown = (e) => { if (e.key === 'Enter') open(c.session_ref); };
      ul.append(li);
    }
  }
  async function open(ref) {
    selected = ref;
    const { conversation, turns } = await api('/api/conversations/' + ref);
    const d = $('detail'); d.replaceChildren();
    const bar = el('div', 'bar');
    const exp = el('button', null, 'Export'); exp.type = 'button'; exp.onclick = () => download(ref);
    const del = el('button', 'danger', 'Delete conversation'); del.type = 'button';
    del.onclick = async () => { if (confirm('Delete this conversation from this computer? This cannot be undone.')) { await api('/api/conversations/' + ref, { method: 'DELETE' }); selected = null; d.replaceChildren(el('p', 'muted', 'Deleted.')); await refresh(); } };
    bar.append(el('h1', null, conversation.title || 'Untitled conversation'), el('span', 'muted small', 'Session ' + ref.slice(0, 8)), exp, del);
    d.append(bar);
    for (const t of turns) {
      const box = el('article', 'turn');
      const p = el('div', 'part'); const pl = el('div', 'label'); pl.append(el('span', 'you', 'You wrote'), el('span', null, when(t.prompt_at)));
      p.append(pl, t.prompt === null ? el('p', 'muted', 'Prompt not observed.') : el('pre', null, t.prompt));
      if (t.prompt_truncated) p.append(el('div', 'cut', 'Cut at 256 KB.'));
      const r = el('div', 'part'); const rl = el('div', 'label'); rl.append(el('span', null, "Agent's final message"), el('span', null, when(t.response_at)));
      r.append(rl, t.response !== null ? el('pre', null, t.response) : el('p', 'muted', t.response_status === 'none' ? 'The agent reported no final message.' : 'No final message observed.'));
      if (t.response_truncated) r.append(el('div', 'cut', 'Cut at 256 KB.'));
      const counts = Object.entries(t.activity);
      if (counts.length) { const chips = el('div', 'chips'); for (const [k, n] of counts) chips.append(el('span', 'chip', k + ' × ' + n)); r.append(chips); }
      box.append(p, r); d.append(box);
    }
    if (!$('search').value.trim()) await list(); // keep search results in place
  }
  async function download(ref) {
    const r = await fetch('/api/export' + (ref ? '?session=' + ref : ''), { headers: { Authorization: 'Bearer ' + token } });
    const url = URL.createObjectURL(await r.blob()); const a = el('a'); a.href = url; a.download = 'a2a-personal-history.json'; a.click(); URL.revokeObjectURL(url);
  }
  let timer;
  $('search').oninput = (e) => { clearTimeout(timer); timer = setTimeout(() => search(e.target.value).catch(fail), 250); };
  async function search(q) {
    if (!q.trim()) { await list(); return; }
    const { hits } = await api('/api/search?q=' + encodeURIComponent(q));
    const ul = $('list'); ul.replaceChildren();
    if (hits.length === 0) ul.append(el('li', 'muted', 'No matches.'));
    for (const h of hits) {
      const li = el('li'); li.tabIndex = 0;
      li.append(el('div', 't', h.snippet), el('div', 'muted small', (h.kind === 'prompt' ? 'You wrote' : 'Agent') + ' · ' + when(h.at)));
      li.onclick = () => open(h.session_ref).catch(fail); ul.append(li);
    }
  }
  $('delete-all').onclick = async () => {
    if (confirm('Delete all personal history on this computer? This cannot be undone.')) { await api('/api/conversations', { method: 'DELETE', headers: { 'X-Confirm': 'delete-all' } }).catch(fail); selected = null; $('detail').replaceChildren(el('p', 'muted', 'All history deleted.')); await refresh(); }
  };
  async function refresh() { await Promise.all([status(), list()]); }
  refresh().catch(fail);
})();
`;

export const VIEWER_ASSETS: Readonly<Record<string, { readonly type: string; readonly body: string }>> = {
  '/': { type: 'text/html; charset=utf-8', body: INDEX },
  '/app.css': { type: 'text/css; charset=utf-8', body: CSS },
  '/app.js': { type: 'text/javascript; charset=utf-8', body: JS },
};
