/** Static files of the personal history viewer. They contain no data; the page fetches it with the run's token. */

import { parseMarkdown } from './personal-markdown.js';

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
  <div><span class="dot"></span><strong>A2A</strong> <span class="muted">Personal history</span> <a id="dash" class="back small" hidden>← Team dashboard</a></div>
  <div class="right"><button id="activity" type="button">Activity</button><button id="usage" type="button">Usage</button><button id="notify" type="button">Notifications</button><span id="rec" class="rec"></span><button id="toggle" type="button" hidden></button><span id="status" class="muted small"></span></div>
</header>
<div class="notice"><span>Only on this computer. Your exact prompts, each turn's final agent message and the activity A2A observed; encrypted at rest, never sent to the A2A server or your team.</span> <span id="arrivals"></span></div>
<main>
  <aside>
    <input id="search" type="search" placeholder="Search names, prompts, replies, projects" aria-label="Search personal history" autocomplete="off">
    <details id="filters"><summary class="small">Filters and sorting</summary>
      <div class="fgrid">
        <select id="f-provider" aria-label="Agent"><option value="">Any agent</option><option value="claude-code">Claude Code</option><option value="codex">Codex</option></select>
        <select id="f-project" aria-label="Project"><option value="">Any project</option></select>
        <select id="f-state" aria-label="State"><option value="">Any state</option><option value="working">Working</option><option value="needs_approval">Needs approval</option><option value="your_turn">Your turn</option><option value="failed">Failed</option><option value="quiet">Quiet</option><option value="ended">Ended</option></select>
        <select id="f-sort" aria-label="Sort"><option value="relevance">Best match first</option><option value="date">Newest first</option></select>
        <label class="small">From <input id="f-from" type="date"></label><label class="small">To <input id="f-to" type="date"></label>
        <label class="small"><input id="f-bookmarked" type="checkbox"> Bookmarked only</label>
      </div>
    </details>
    <ul id="list" aria-label="Conversations"></ul>
    <button id="more" type="button" hidden>Load more conversations</button>
    <p class="muted small pad">Conversations from before recording was turned on were not recorded. A2A does not read the agents' own transcript files, so it cannot recover them.</p>
    <button id="delete-all" class="danger" type="button">Delete all history</button>
  </aside>
  <section id="detail" aria-live="polite"><p class="muted">Choose a conversation.</p></section>
</main>
</body>
</html>
`;

const USAGE_CSS = `.usage .cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin:12px 0 16px}
.card{border:1px solid var(--line);border-radius:10px;background:var(--panel);padding:10px 12px}.big{font-size:22px;font-weight:700;margin:2px 0}
.splitbar{display:flex;height:14px;border-radius:7px;overflow:hidden;background:var(--line);margin:6px 0}.splitbar span{display:block;height:100%}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px}.legend span::before{content:'';display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px;background:var(--c)}
.chart{width:100%;height:auto;max-height:200px}.chart .axis{fill:var(--muted);font-size:10px}
.utable{width:100%;border-collapse:collapse;font-size:12px}.utable th{color:var(--muted);text-align:left;font-weight:500;border-bottom:1px solid var(--line);padding:4px 6px}
.utable td{border-bottom:1px solid var(--line);padding:5px 6px}.utable tr.click{cursor:pointer}.utable tr.click:hover{background:rgba(34,211,238,.06)}
#usage,#notify,#activity{margin-right:10px}.rep{border-bottom:1px solid var(--line);padding:6px 0;cursor:pointer}.rep .bad{color:var(--red)}#filters{margin:0 12px 8px}#filters summary{cursor:pointer;color:var(--muted)}
.fgrid{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px}.fgrid select,.fgrid input{margin:0;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:6px;padding:4px}
.fgrid label{display:flex;gap:4px;align-items:center}.snip{font-weight:400;font-size:12px;color:var(--text);cursor:pointer;margin:2px 0 4px;white-space:normal!important;overflow:hidden;text-overflow:clip!important;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
mark{background:rgba(34,211,238,.25);color:inherit;border-radius:2px}.turn.flash{outline:2px solid var(--cyan);outline-offset:2px}.opts{display:grid;gap:4px;margin-bottom:8px}.opt{display:flex;gap:8px;align-items:center;margin:4px 0}
.opt input[type=checkbox]{margin:0}.num{margin:0;width:90px;padding:4px 6px}`;

const CSS = `:root{color-scheme:dark;--bg:#070b16;--panel:#0d1424;--line:#1c2740;--text:#d6deeb;--muted:#7d8aa5;--cyan:#22d3ee;--amber:#fbbf24;--red:#f87171;--green:#34d399}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 system-ui,Segoe UI,sans-serif}
a.back{margin-left:14px;color:var(--cyan);text-decoration:none}a.back:hover{text-decoration:underline}
header{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px 16px;padding:12px 20px;border-bottom:1px solid var(--line)}
header button{white-space:nowrap}header .on{border-color:rgba(34,211,238,.6);color:var(--cyan)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--cyan);margin-right:8px}
.muted{color:var(--muted)}.small{font-size:12px}.pad{padding:0 14px;margin:8px 0}
.right{display:flex;gap:8px 12px;align-items:center;flex-wrap:wrap}.rec{font-size:12px;font-weight:600}.rec.on{color:var(--cyan)}.rec.off{color:var(--amber)}
.notice{display:flex;flex-wrap:wrap;gap:4px 16px;padding:8px 20px;font-size:12px;color:var(--muted);border-bottom:1px solid var(--line)}
#arrivals{display:flex;flex-wrap:wrap;gap:4px 16px}.ok{color:var(--green)}.warn{color:var(--amber)}
main{display:grid;grid-template-columns:330px 1fr;height:calc(100vh - 92px)}
aside{border-right:1px solid var(--line);display:flex;flex-direction:column;min-height:0}
input{margin:12px;padding:8px 10px;background:var(--panel);border:1px solid var(--line);border-radius:6px;color:var(--text)}
input:focus,button:focus-visible,li:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid var(--cyan);outline-offset:1px}
ul#list{list-style:none;margin:0;padding:0 8px;overflow:auto;flex:1}
#list li{padding:8px 10px;border-radius:6px;cursor:pointer;border:1px solid transparent}
#list li:hover{background:var(--panel)}#list li[aria-selected=true]{border-color:rgba(34,211,238,.5);background:var(--panel)}
#list .t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
button{background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:6px;padding:6px 10px;cursor:pointer;font:inherit}
button:hover{border-color:var(--cyan)}.danger{color:var(--red)}aside button{margin:6px 12px}
section{overflow:auto;padding:16px 24px}
.bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:4px}.bar h1{font-size:17px;margin:0 auto 0 0}
.meta{display:flex;gap:6px 14px;flex-wrap:wrap;font-size:12px;color:var(--muted);margin-bottom:14px}
.badge{font-size:11px;font-weight:700;border:1px solid var(--line);border-radius:4px;padding:0 6px;color:var(--text)}
.turn{border:1px solid var(--line);border-radius:10px;margin-bottom:14px;background:var(--panel)}
.part{padding:12px 16px}.part+.part{border-top:1px solid var(--line)}
.label{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);display:flex;gap:10px;align-items:center}
.label .you{color:var(--cyan)}.label .agent{color:var(--text)}.label button{margin-left:auto;padding:1px 8px;font-size:11px;text-transform:none;letter-spacing:0}
pre,.prompt{white-space:pre-wrap;word-break:break-word;margin:6px 0 0;font:13px/1.55 ui-monospace,Consolas,monospace}
.prompt{font:14px/1.55 system-ui,Segoe UI,sans-serif}
.md{margin-top:6px;overflow-wrap:anywhere}.md p{margin:6px 0}.md h1,.md h2,.md h3,.md h4,.md h5,.md h6{font-size:14px;margin:12px 0 4px}
.md ul,.md ol{margin:6px 0;padding-left:22px}.md blockquote{margin:6px 0;padding-left:10px;border-left:2px solid var(--line);color:var(--muted)}
.md code{font:12.5px ui-monospace,Consolas,monospace;background:#0a1020;border:1px solid var(--line);border-radius:4px;padding:0 4px}
.md pre{background:#0a1020;border:1px solid var(--line);border-radius:6px;padding:10px 12px;overflow:auto;white-space:pre}
.md pre code{border:0;padding:0;background:none}.md a{color:var(--cyan)}.md hr{border:0;border-top:1px solid var(--line)}
.lang{font-size:10px;color:var(--muted);text-transform:uppercase;margin-top:8px}
.cut{color:var(--amber);font-size:12px}.state{font-size:13px;margin-top:6px}.state.fail{color:var(--red)}.state.wait{color:var(--amber)}
.chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.chip{font-size:11px;border:1px solid var(--line);border-radius:10px;padding:0 8px;color:var(--muted)}
details{margin-top:8px;font-size:12px}summary{cursor:pointer;color:var(--muted)}
ol.tl{list-style:none;margin:6px 0 0;padding:0 0 0 10px;border-left:1px solid var(--line)}
ol.tl li{display:flex;gap:10px;padding:1px 0}ol.tl time{color:var(--muted);font-variant-numeric:tabular-nums;min-width:70px}
ol.tl .fail{color:var(--red)}ol.tl .perm{color:var(--amber)}
main.locked{display:block;height:auto}.task{border:1px solid rgba(34,211,238,.35);border-radius:10px;background:var(--panel);padding:12px 16px;margin-bottom:16px}
.task h2{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:0 0 8px}
.task dl{display:grid;grid-template-columns:150px 1fr;gap:6px 14px;margin:8px 0 0}.task dt{color:var(--muted);font-size:12px}.task dd{margin:0}
.task ul{margin:0;padding-left:18px}.claim{color:var(--muted);font-size:11px}
.st{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600}.st::before{content:'';width:8px;height:8px;border-radius:50%;background:currentColor}
.st.working{color:var(--cyan)}.st.needs_approval,.st.quiet{color:var(--amber)}.st.failed{color:var(--red)}.st.your_turn{color:var(--green)}.st.ended,.st.empty{color:var(--muted)}
.attn{color:var(--amber);font-size:12px;margin-left:8px}.strip{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;color:var(--muted);padding:8px 16px;border-bottom:1px solid var(--line)}
.strip .bad{color:var(--red)}.strip .ok{color:var(--green)}.strip .warn{color:var(--amber)}
.center{max-width:560px;margin:60px auto;text-align:center}.center code{display:block;margin:12px 0;padding:10px;background:var(--panel);border:1px solid var(--line);border-radius:6px;font:13px ui-monospace,Consolas,monospace;color:var(--cyan)}
@media (max-width:800px){main{grid-template-columns:1fr;height:auto}aside{border-right:0;max-height:45vh}#status{flex-basis:100%;order:9}header{padding:10px 12px}#usage,#notify,#activity{margin-right:0}}
`;

const JS = `'use strict';
(() => {
  const parseMarkdown = ${parseMarkdown.toString()};
  const HEX = /^[0-9a-f]{64}$/;
  let wanted = null; let wantedTurn = null;
  const hash = location.hash.slice(1);
  if (HEX.test(hash)) localStorage.setItem('a2a-token', hash);
  else if (hash.startsWith('session=') && HEX.test(hash.slice(8, 72))) { wanted = hash.slice(8, 72); const m = /^&turn=(\\d{1,9})$/.exec(hash.slice(72)); if (m) wantedTurn = Number(m[1]); }
  if (hash) history.replaceState(null, '', '/');
  // A new link opened in this tab (unlock or a session from the dashboard) changes only the fragment: start again.
  window.addEventListener('hashchange', () => location.reload());
  const token = () => localStorage.getItem('a2a-token') || '';
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const when = (iso) => iso ? new Date(iso).toLocaleString() : '';
  const clock = (iso) => iso ? new Date(iso).toLocaleTimeString() : '';
  const ago = (iso) => { const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000); return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 129600 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' days ago'; };
  const NAME = { 'claude-code': 'Claude Code', codex: 'Codex' };
  class Locked extends Error {}
  class Missing extends Error {}
  const api = async (path, init = {}) => {
    const r = await fetch(path, { ...init, headers: { Authorization: 'Bearer ' + token(), ...(init.headers || {}) } });
    if (r.status === 401) { localStorage.removeItem('a2a-token'); throw new Locked(); }
    if (r.status === 404) throw new Missing('Not found.');
    if (r.status === 503) throw new Error('Personal history is off on this computer. Turn it on with: node reporter/dist/src/a2a.js personal on');
    if (!r.ok) throw new Error('Request failed (' + r.status + ').');
    return r.json();
  };
  const fail = (e) => {
    if (e instanceof Locked) {
      const box = el('div', 'center');
      box.append(el('h2', null, 'Personal history is locked'), el('p', 'muted', 'Only the person signed in to this computer can open it. In the A2A folder, run:'), el('code', null, 'node reporter/dist/src/a2a.js personal open'), el('p', 'muted small', 'The link changes every time A2A starts. After opening it once, links from the A2A dashboard work in this browser until A2A restarts.'));
      const main = document.querySelector('main'); main.className = 'locked'; main.replaceChildren(box);
      return;
    }
    $('detail').replaceChildren(el('p', 'cut', e.message));
  };

  // ---------- Markdown, built with textContent only
  function inlines(parent, parts) {
    for (const p of parts) {
      if (p.t === 'text') parent.append(document.createTextNode(p.text));
      else if (p.t === 'code') parent.append(el('code', null, p.text));
      else if (p.t === 'b') parent.append(el('strong', null, p.text));
      else if (p.t === 'i') parent.append(el('em', null, p.text));
      else if (p.t === 'link' && /^https?:\\/\\//i.test(p.href)) { const a = el('a', null, p.text); a.href = p.href; a.rel = 'noopener noreferrer'; a.target = '_blank'; a.title = p.href; parent.append(a); }
      else parent.append(document.createTextNode(p.text));
    }
    return parent;
  }
  function markdown(text) {
    const root = el('div', 'md');
    for (const b of parseMarkdown(text)) {
      if (b.t === 'code') { if (b.lang) root.append(el('div', 'lang', b.lang)); const pre = el('pre'); pre.append(el('code', null, b.text)); root.append(pre); }
      else if (b.t === 'pre') root.append(el('pre', null, b.text));
      else if (b.t === 'h') root.append(inlines(el('h' + Math.min(6, Math.max(1, b.level))), b.inl));
      else if (b.t === 'p') root.append(inlines(el('p'), b.inl));
      else if (b.t === 'quote') root.append(inlines(el('blockquote'), b.inl));
      else if (b.t === 'hr') root.append(el('hr'));
      else if (b.t === 'ul' || b.t === 'ol') { const list = el(b.t); for (const item of b.items) list.append(inlines(el('li'), item)); root.append(list); }
    }
    return root;
  }

  // ---------- header
  async function status() {
    const s = await api('/api/status');
    if (typeof s.dashboard_url === 'string' && (s.dashboard_url.startsWith('https://') || s.dashboard_url.startsWith('http://'))) { const d = $('dash'); d.href = s.dashboard_url; d.hidden = false; }
    const rec = $('rec'); rec.className = 'rec ' + (s.recording ? 'on' : 'off'); rec.textContent = s.recording ? '● Recording' : '❚❚ Paused';
    const t = $('toggle'); t.hidden = false; t.textContent = s.recording ? 'Pause recording' : 'Resume recording';
    t.onclick = async () => { await api('/api/recording/' + (s.recording ? 'pause' : 'resume'), { method: 'POST' }).catch(fail); await status(); };
    $('status').textContent = s.conversations + (s.conversations === 1 ? ' conversation, ' : ' conversations, ') + s.turns + (s.turns === 1 ? ' turn, ' : ' turns, ') + (s.bytes / 1048576).toFixed(1) + ' MB of ' + s.max_megabytes + ' MB, kept ' + s.retention_days + ' days';
    const arrivals = $('arrivals'); arrivals.replaceChildren();
    for (const p of ['claude-code', 'codex']) {
      const at = s.last_event_at && s.last_event_at[p];
      arrivals.append(at ? el('span', 'ok', NAME[p] + ': events arriving (' + ago(at) + ')') : el('span', 'warn', NAME[p] + (p === 'codex' ? ': no events yet. Codex runs A2A\\'s hooks only after you trust them once (Codex app: Settings > Hooks; CLI: /hooks).' : ': no events yet.')));
    }
  }

  // ---------- list
  let selected = null; let shown = 0;
  function item(c) {
    const li = el('li'); li.tabIndex = 0; li.setAttribute('aria-selected', String(c.session_ref === selected)); li.dataset.ref = c.session_ref;
    const st = el('div', 'small'); if (c.state) st.append(el('span', 'st ' + c.state.state, STATE[c.state.state])); // The badge says it; the reason is in the conversation (BUG-02).
    li.append(el('div', 't', (c.title || (c.turns ? 'Untitled: no prompt recorded' : 'Activity only, no prompt recorded')) + (c.custom_title ? ' ✎' : '') + (c.bookmarked ? ' ★' : '')), st, el('div', 'muted small', NAME[c.provider] + (c.project ? ' · ' + c.project : '') + ' · ' + c.turns + (c.turns === 1 ? ' turn · ' : ' turns · ') + when(c.last_at)));
    li.onclick = () => open(c.session_ref).catch(fail); li.onkeydown = (e) => { if (e.key === 'Enter') open(c.session_ref).catch(fail); };
    return li;
  }
  async function list(more) {
    const offset = more ? shown : 0;
    const { conversations } = await api('/api/conversations?limit=100&offset=' + offset);
    const ul = $('list'); if (!more) { ul.replaceChildren(); shown = 0; }
    if (!more && conversations.length === 0) ul.append(el('li', 'muted', 'Nothing recorded yet. Start a Claude Code or Codex session; its prompts appear here.'));
    for (const c of conversations) ul.append(item(c));
    shown += conversations.length;
    $('more').hidden = conversations.length < 100;
  }
  $('more').onclick = () => list(true).catch(fail);
  const mark = () => { for (const li of $('list').children) if (li.dataset.ref) li.setAttribute('aria-selected', String(li.dataset.ref === selected)); };

  // ---------- one conversation
  const EVENT = { session_start: 'Session started', session_end: 'Session ended', prompt_submit: 'Prompt sent', tool_use_start: 'Tool started', tool_use_end: 'Tool finished', tool_use_failure: 'Tool failed', permission_request: 'Permission asked', agent_stop: 'Turn finished', agent_turn_failure: 'Turn failed' };
  const startOf = (t) => t.prompt_at || t.response_at || '';
  const STATE = { working: 'Working', needs_approval: 'Needs approval', your_turn: 'Your turn', failed: 'Failed', ended: 'Ended', quiet: 'Quiet, no final message', empty: 'Nothing recorded' };
  const OUTCOME = { completed: ['Completed', 'ok'], no_message: ['Ended, no message from the agent', 'warn'], failed: ['Failed (reported by the agent)', 'bad'], interrupted: ['Ended without a final message', 'warn'], running: ['Running, or stopped before it finished', 'warn'] };
  const span = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? s + ' s' : s < 3600 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h'; };
  const toolText = (o) => { const parts = Object.entries(o.tools).map(([k, n]) => n + ' ' + k); if (o.tool_failures) parts.push(o.tool_failures + ' failed'); if (o.permissions) parts.push(o.permissions + (o.permissions === 1 ? ' permission request' : ' permission requests')); return parts.length ? parts.join(', ') : 'no tool activity'; };
  function taskPanel(s) {
    const box = el('section', 'task'); box.setAttribute('aria-label', 'Current task');
    const head = el('div'); head.append(el('span', 'st ' + s.state, STATE[s.state])); if (s.attention) head.append(el('span', 'attn', '⚠ ' + s.attention));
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
  function turnStrip(ts) {
    const strip = el('div', 'strip'); if (!ts) return strip;
    const [label, cls] = OUTCOME[ts.outcome];
    strip.append(el('span', cls, label + (ts.started_at && ts.ended_at ? ' · ' + span(Date.parse(ts.ended_at) - Date.parse(ts.started_at)) : '')), el('span', null, 'Observed: ' + toolText(ts.observed)));
    if (ts.claims_tests_passed) strip.append(el('span', 'warn', 'Says tests passed (not verified by A2A)'));
    if (ts.problems.length) strip.append(el('span', 'bad', 'Mentions a problem'));
    if (ts.tokens) strip.append(el('span', null, 'Tokens: ' + fmt(ts.tokens.total) + (ts.tokens.cost_usd !== null ? ' · est. ' + usd(ts.tokens.cost_usd) : '')));
    return strip;
  }
  function timelineFor(t, next, events) {
    const from = startOf(t); const until = next ? startOf(next) : '\\uffff';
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
  function turnView(t, isLast, ended, events, ts) {
    const box = el('article', 'turn'); box.id = 'turn-' + t.seq; box.append(turnStrip(ts));
    const p = el('div', 'part'); const pl = el('div', 'label'); pl.append(el('span', 'you', 'You wrote'), el('span', null, when(t.prompt_at)));
    p.append(pl, t.prompt === null ? el('p', 'muted', 'No prompt recorded for this turn. It may have started without a typed prompt (for example after a background task), or its prompt was not observed.') : el('div', 'prompt', t.prompt));
    if (t.prompt_truncated) p.append(el('div', 'cut', 'Cut at 256 KB.'));
    const r = el('div', 'part'); const rl = el('div', 'label'); rl.append(el('span', 'agent', "Agent's final message"), el('span', null, when(t.response_at)));
    r.append(rl);
    if (t.response !== null) {
      const raw = el('button', null, 'Show as text'); raw.type = 'button'; let plain = false;
      const body = el('div'); body.append(markdown(t.response));
      raw.onclick = () => { plain = !plain; raw.textContent = plain ? 'Show formatted' : 'Show as text'; body.replaceChildren(plain ? el('pre', null, t.response) : markdown(t.response)); };
      rl.append(raw); r.append(body);
      if (t.response_truncated) r.append(el('div', 'cut', 'Cut at 256 KB.'));
    } else if (t.response_status === 'none') r.append(el('p', 'state', 'The agent reported no final message for this turn.'));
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
  let current = null;
  async function open(ref, before) {
    const page = await api('/api/conversations/' + ref + '?limit=30' + (before ? '&before=' + before : ''));
    const d = $('detail');
    if (!before) {
      if (typeof view === 'function') view(null);
      selected = ref; mark(); current = { ref, turns: [], timeline: [], ended: page.ended };
      d.replaceChildren();
      const c = page.conversation;
      const bar = el('div', 'bar');
      const exp = el('button', null, 'Export'); exp.type = 'button'; exp.onclick = () => download(ref).catch(fail);
      const del = el('button', 'danger', 'Delete conversation'); del.type = 'button';
      del.onclick = async () => { if (confirm('Delete this conversation from this computer? This cannot be undone.')) { await api('/api/conversations/' + ref, { method: 'DELETE' }).catch(fail); selected = null; d.replaceChildren(el('p', 'muted', 'Conversation deleted.')); await refresh(); } };
      const save = async (field, value) => { await api('/api/conversations/' + ref + '/' + field, { method: 'PUT', body: JSON.stringify({ value }) }).catch(fail); await list(); await open(ref); };
      const ren = el('button', null, 'Rename'); ren.type = 'button';
      ren.onclick = () => { const v = prompt('Name for this session (only on this computer):', c.title || ''); if (v !== null && v.trim()) save('name', v.trim().slice(0, 80)); };
      const proj = el('button', null, c.project ? 'Edit project' : 'Set project'); proj.type = 'button';
      proj.onclick = () => { const v = prompt('Project label for this session (only on this computer; empty to clear):', c.project_source === 'custom' ? c.project : ''); if (v !== null) save('project', v.trim() ? v.trim().slice(0, 60) : null); };
      const extra = [];
      const star = el('button', null, c.bookmarked ? '★ Bookmarked' : '☆ Bookmark'); star.type = 'button'; star.setAttribute('aria-pressed', String(c.bookmarked));
      star.onclick = async () => { await api('/api/conversations/' + ref + '/bookmark', { method: 'PUT', body: JSON.stringify({ value: !c.bookmarked }) }).catch(fail); c.bookmarked = !c.bookmarked; star.textContent = c.bookmarked ? '★ Bookmarked' : '☆ Bookmark'; star.setAttribute('aria-pressed', String(c.bookmarked)); };
      extra.push(star);
      if (c.custom_title) { const reset = el('button', null, 'Use automatic name'); reset.type = 'button'; reset.onclick = () => save('name', null); extra.push(reset); }
      bar.append(el('h1', null, c.title || 'Untitled: no prompt recorded'), ren, ...extra, proj, exp, del);
      const origin = el('div', 'muted small', c.custom_title ? 'Your name for this session' + (c.auto_title ? ' · automatic: ' + c.auto_title : '') : c.auto_title ? 'Named automatically from your first prompt' : 'No prompt recorded, so no automatic name');
      const meta = el('div', 'meta');
      meta.append(el('span', 'badge', NAME[c.provider]), ...(c.project ? [el('span', null, 'Project ' + c.project + (c.project_source === 'custom' ? ' (your label)' : ''))] : []), el('span', null, 'Session ' + ref.slice(0, 12)), el('span', null, 'Started ' + when(c.first_at)), el('span', null, 'Last activity ' + when(c.last_at)), el('span', null, c.turns + (c.turns === 1 ? ' turn' : ' turns')), el('span', page.ended ? null : 'ok', page.ended ? 'Session ended' : 'Session not reported ended'));
      if (page.timeline_capped) meta.append(el('span', 'warn', 'Activity list full: later events not kept'));
      const summary = await api('/api/conversations/' + ref + '/summary').catch(() => null);
      current.summary = summary; current.bySeq = new Map((summary ? summary.turns : []).map((x) => [x.seq, x]));
      d.append(bar, origin, meta, summary ? taskPanel(summary) : el('div'), el('div', null), el('div', null));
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
    current.turns.forEach((t, i) => turnsBox.append(turnView(t, i === current.turns.length - 1, current.ended, timelineFor(t, current.turns[i + 1], current.timeline), current.bySeq.get(t.seq))));
    if (!before && turnsBox.lastElementChild) turnsBox.lastElementChild.scrollIntoView({ block: 'end' });
  }
  async function download(ref) {
    const r = await fetch('/api/export' + (ref ? '?session=' + ref : ''), { headers: { Authorization: 'Bearer ' + token() } });
    if (!r.ok) throw new Error('Export failed (' + r.status + ').');
    const url = URL.createObjectURL(await r.blob()); const a = el('a'); a.href = url; a.download = 'a2a-personal-history.json'; a.click(); URL.revokeObjectURL(url);
  }
  let timer;
  $('search').oninput = (e) => { clearTimeout(timer); timer = setTimeout(() => search(e.target.value).catch(fail), 250); };
  // ---------- search and filters (D-063)
  let findOffset = 0;
  const filterValues = () => ({ q: $('search').value.trim(), provider: $('f-provider').value, project: $('f-project').value, state: $('f-state').value, from: $('f-from').value, to: $('f-to').value, bookmarked: $('f-bookmarked').checked ? '1' : '', sort: $('f-sort').value });
  const filtering = (f) => f.q || f.provider || f.project || f.state || f.from || f.to || f.bookmarked;
  function highlighted(text, terms) {
    const box = el('div', 't snip'); const set = new Set(terms);
    let last = 0;
    for (const m of text.matchAll(/[\\p{L}\\p{N}_]+/gu)) {
      if (!set.has(m[0].normalize('NFKC').toLowerCase())) continue;
      if (m.index > last) box.append(document.createTextNode(text.slice(last, m.index)));
      box.append(el('mark', null, m[0])); last = m.index + m[0].length;
    }
    box.append(document.createTextNode(text.slice(last)));
    return box;
  }
  async function search(_, more) {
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
    $('more').onclick = () => (filtering(filterValues()) ? search(null, true) : list(true)).catch(fail);
  }
  async function openAt(ref, seq) {
    await open(ref);
    for (let n = 0; n < 40 && !document.getElementById('turn-' + seq) && current.has_earlier; n++) await open(ref, current.turns[0].seq);
    const t = document.getElementById('turn-' + seq); if (t) { const d = $('detail'); d.scrollTop = t.offsetTop - d.offsetTop - 8; t.classList.add('flash'); }
  }
  for (const id of ['f-provider', 'f-project', 'f-state', 'f-from', 'f-to', 'f-bookmarked', 'f-sort']) $(id).onchange = () => search().catch(fail);
  async function fillProjects() {
    const { conversations } = await api('/api/conversations?limit=500');
    const names = [...new Set(conversations.map((c) => c.project).filter(Boolean))].sort();
    const sel = $('f-project'); const keep = sel.value; sel.replaceChildren(el('option', null, 'Any project')); sel.firstChild.value = '';
    for (const n of names) { const o = el('option', null, n); o.value = n; sel.append(o); }
    sel.value = keep;
  }
  fillProjects().catch(() => {});
  $('delete-all').onclick = async () => {
    if (confirm('Delete all personal history on this computer? This cannot be undone.')) { await api('/api/conversations', { method: 'DELETE', headers: { 'X-Confirm': 'delete-all' } }).catch(fail); selected = null; $('detail').replaceChildren(el('p', 'muted', 'All history deleted.')); await refresh(); }
  };

  // ---------- usage (D-061)
  const fmt = (n) => n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e4 ? (n / 1e3).toFixed(1) + 'k' : String(n);
  const usd = (v) => v === null || v === undefined ? 'not reported' : '$' + v.toFixed(v < 1 ? 4 : 2);
  const tokText = (t) => !t ? 'no usage exported' : fmt(t.total) + ' tokens (input ' + fmt(t.input) + ' · cache read ' + fmt(t.cache_read) + ' · cache write ' + fmt(t.cache_write) + ' · output ' + fmt(t.output) + ')' + (t.incomplete ? ' · ' + t.incomplete + ' with missing numbers' : '');
  const PARTS = [['input', 'Input', 'var(--cyan)'], ['cache_read', 'Cache read', 'var(--green)'], ['cache_write', 'Cache write', 'var(--amber)'], ['output', 'Output', '#a78bfa']];
  const SVG = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
  function split(s) {
    const box = el('div', 'split'); const bar = el('div', 'splitbar'); const legend = el('div', 'legend small');
    for (const [k, label, color] of PARTS) {
      const share = s.total ? s[k] / s.total : 0;
      const seg = el('span'); seg.style.width = (share * 100).toFixed(2) + '%'; seg.style.background = color; seg.title = label + ': ' + fmt(s[k]); bar.append(seg);
      const item = el('span', null, label + ' ' + fmt(s[k]) + ' (' + Math.round(share * 100) + '%)'); item.style.setProperty('--c', color); legend.append(item);
    }
    box.append(bar, legend); return box;
  }
  // The drawing is as wide as the panel, so wide screens are filled instead of a small centred chart (BUG-03).
  const chartWidth = () => Math.max(320, Math.min(1800, ($('detail').clientWidth || 680) - 70));
  function bars(rows, keyName, labelOf) {
    const max = Math.max(1, ...rows.map((r) => r.total)); const w = chartWidth(), h = 140, gap = 2; const bw = rows.length ? (w / rows.length) - gap : 0;
    const svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + (h + 18), class: 'chart', role: 'img', 'aria-label': 'Tokens per ' + keyName });
    rows.forEach((r, i) => {
      let y = h;
      for (const [k, label, color] of PARTS) {
        const bh = (r[k] / max) * h; if (bh <= 0) continue; y -= bh;
        const rect = svgEl('rect', { x: i * (bw + gap), y, width: Math.max(1, bw), height: bh, fill: color.startsWith('var') ? getComputedStyle(document.documentElement).getPropertyValue(color.slice(4, -1)).trim() : color });
        const tip = svgEl('title', {}); tip.textContent = labelOf(r) + ': ' + fmt(r.total) + ' tokens (' + label + ' ' + fmt(r[k]) + ')'; rect.append(tip); svg.append(rect);
      }
    });
    if (rows.length) { for (const [i, anchor] of [[0, 'start'], [rows.length - 1, 'end']]) { const t = svgEl('text', { x: anchor === 'start' ? 0 : w, y: h + 14, 'text-anchor': anchor, class: 'axis' }); t.textContent = labelOf(rows[i]); svg.append(t); } }
    return svg;
  }
  function table(headers, rows) {
    const t = el('table', 'utable'); const head = el('tr'); for (const h of headers) head.append(el('th', null, h)); t.append(head);
    for (const r of rows) { const tr = el('tr'); for (const c of r.cells) { const td = el('td'); if (typeof c === 'string') td.textContent = c; else td.append(c); tr.append(td); } if (r.onclick) { tr.className = 'click'; tr.onclick = r.onclick; } t.append(tr); }
    return t;
  }
  const sumCells = (s) => [fmt(s.total), fmt(s.input), fmt(s.cache_read), fmt(s.cache_write), fmt(s.output), String(s.requests)];
  const SUM_HEAD = ['Total', 'Input', 'Cache read', 'Cache write', 'Output', 'Requests'];
  function fillDays(daily) {
    const byDay = new Map(daily.map((d) => [d.day, d])); const out = []; const today = new Date();
    for (let i = 29; i >= 0; i--) { const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i); const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); out.push(byDay.get(key) || { day: key, total: 0, input: 0, cache_read: 0, cache_write: 0, output: 0, requests: 0 }); }
    return out;
  }
  // Which view the header shows as current, and a loading line while a view is fetched.
  function view(id) { for (const b of ['activity', 'usage', 'notify']) $(b).classList.toggle('on', b === id); if (id) $('detail').replaceChildren(el('p', 'muted', 'Loading…')); }
  async function usageView(projectFilter) {
    selected = null; mark(); view('usage');
    const d = $('detail'); const u = await api('/api/usage'); const st = await api('/api/status');
    const box = el('div', 'usage'); d.replaceChildren(box);
    const head = el('div', 'bar'); head.append(el('h1', null, 'Usage intelligence')); box.append(head);
    box.append(el('p', 'muted small', 'Token counts the agents themselves export (OpenTelemetry), kept only on this computer and deleted with their conversations. Input excludes cache reads and writes; Codex input is calculated as its reported input minus cached tokens.'));
    if (!u.providers.length) {
      const empty = el('div', 'task'); empty.append(el('h2', null, 'No usage recorded yet'), el('p', null, st.usage_port ? 'A2A is listening for usage on 127.0.0.1:' + st.usage_port + '. Claude Code and Codex only send it once their telemetry export points here: run "a2a usage enable" in a terminal to see the change, then add --yes to apply it.' : 'The usage receiver is not running (its port may be in use).')); box.append(empty); return;
    }
    const p = u.periods; const days = fillDays(u.daily); const active = days.filter((x) => x.total > 0); const high = active.reduce((a, b) => (b.total > (a ? a.total : -1) ? b : a), null);
    const cards = el('div', 'cards');
    for (const [label, s, extra] of [['Today', p.today], ['Yesterday', p.yesterday], ['Last 7 days', p.last_7_days], ['Last 30 days', p.last_30_days], ['Daily average (30 days)', { total: Math.round(p.last_30_days.total / 30), requests: null }, active.length + (active.length === 1 ? ' active day' : ' active days')], ['Highest day', high || { total: 0 }, high ? high.day : 'none']]) {
      const c = el('div', 'card'); c.append(el('div', 'muted small', label), el('div', 'big', fmt(s.total)), el('div', 'muted small', extra || (s.requests + (s.requests === 1 ? ' request' : ' requests')))); cards.append(c);
    }
    box.append(cards);
    const sec = (title, ...children) => { const s = el('section', 'task'); s.append(el('h2', null, title), ...children); box.append(s); };
    sec('Last 30 days: where the tokens went', split(p.last_30_days), el('p', 'muted small', p.last_30_days.total ? 'Cache read is input served from the prompt cache. ' + (p.last_30_days.missing_input + p.last_30_days.missing_output ? (p.last_30_days.missing_input + p.last_30_days.missing_output) + ' request numbers were not reported and are not counted as zero.' : 'Every request reported all numbers.') : 'No usage in the last 30 days.'));
    sec('Daily (last 30 days)', bars(days, 'day', (r) => r.day));
    sec('Weekly (weeks starting Monday)', bars(u.weekly, 'week', (r) => 'week of ' + r.week));
    sec('By agent', table(['Agent', ...SUM_HEAD, 'API-equivalent estimate'], u.providers.map((r) => ({ cells: [NAME[r.provider], ...sumCells(r), r.provider === 'claude-code' ? usd(r.cost_usd) : 'not reported'] }))),
      el('p', 'muted small', "Cost is Claude Code's own estimate at API list prices for " + (u.providers.find((x) => x.provider === 'claude-code') || { cost_requests: 0 }).cost_requests + ' requests. It is not what a Pro, Max or ChatGPT subscription charges you. Codex reports no cost, and A2A has no verified price for its models, so none is shown.'));
    sec('By model', table(['Agent', 'Model', ...SUM_HEAD], u.models.map((r) => ({ cells: [NAME[r.provider], r.model || 'not reported', ...sumCells(r)] }))));
    sec('By project', table(['Project', 'Sessions', ...SUM_HEAD], u.projects.map((r) => ({ cells: [r.project || 'No project', String(r.sessions), ...sumCells(r)], onclick: () => usageView(r.project === null ? '' : r.project).catch(fail) }))), el('p', 'muted small', 'Choose a project to list only its sessions.'));
    const sessions = u.sessions.filter((s) => projectFilter === undefined || (s.project || '') === projectFilter);
    const totals = u.sessions.map((s) => s.total).sort((a, b) => a - b); const median = totals.length ? totals[Math.floor(totals.length / 2)] : 0;
    const flag = (s) => totals.length >= 5 && median > 0 && s.total > 3 * median ? ' · over 3× your median session' : '';
    const title = projectFilter === undefined ? 'Sessions by usage' : 'Sessions in ' + (projectFilter || 'no project');
    const clear = el('button', null, 'Show all sessions'); clear.type = 'button'; clear.onclick = () => usageView().catch(fail);
    sec(title, ...(projectFilter === undefined ? [] : [clear]), table(['Session', 'Agent', 'Project', 'Turns', 'Avg per turn', ...SUM_HEAD], sessions.map((s) => ({ cells: [(s.title || 'Untitled') + flag(s), NAME[s.provider], s.project || '', String(s.turns), s.turns ? fmt(Math.round(s.total / s.turns)) : '', ...sumCells(s)], onclick: () => { location.hash = 'session=' + s.session_ref; } }))), el('p', 'muted small', 'Open a session to see usage per turn.'));
    sec('Plan limits', el('p', null, 'Unavailable. Neither agent reports subscription limits in its telemetry, and A2A does not guess them from token counts. Claude Code shows its 5-hour and weekly limits only to its own status line.'));
  }
  $('usage').onclick = () => usageView().catch(fail);
  // ---------- notifications (D-062)
  const KIND_LABEL = { approval: 'Waiting for approval (observed)', finished: 'Finished its turn, waiting for you (observed)', failure: 'Turn failed, or 3 tool failures in a row (observed)', stalled: 'No activity for a while (inferred)', server_lost: 'Cannot reach the A2A server (inferred after 3 failed tries)', server_back: 'Server reachable again (observed)' };
  async function notificationsView() {
    selected = null; mark(); view('notify');
    const d = $('detail'); const data = await api('/api/notifications'); const s = data.settings;
    const box = el('div', 'usage'); d.replaceChildren(box);
    const head = el('div', 'bar'); head.append(el('h1', null, 'Notifications')); box.append(head);
    box.append(el('p', 'muted small', 'Windows notifications about your agents. They never show conversation text: only the agent, what happened and the repository label you chose. Clicking one opens this history when it is unlocked in your browser.'));
    const form = el('section', 'task');
    const check = (label, value) => { const l = el('label', 'opt'); const c = el('input'); c.type = 'checkbox'; c.checked = value; l.append(c, el('span', null, label)); return [l, c]; };
    const [onL, onC] = check('Notifications on', s.enabled);
    form.append(el('h2', null, 'Settings'), onL);
    const kinds = {}; const kb = el('div', 'opts'); for (const k of Object.keys(KIND_LABEL)) { const [l, c] = check(KIND_LABEL[k], s.kinds[k]); kinds[k] = c; kb.append(l); }
    const provs = {}; const pb = el('div', 'opts'); for (const p of ['claude-code', 'codex']) { const [l, c] = check(NAME[p], s.providers[p]); provs[p] = c; pb.append(l); }
    const num = (label, value, min, max) => { const l = el('label', 'opt'); const i = el('input'); i.type = 'number'; i.min = String(min); i.max = String(max); i.value = String(value); i.className = 'num'; l.append(el('span', null, label), i); return [l, i]; };
    const [cdL, cd] = num('Same notification for a session at most every (minutes)', s.cooldown_minutes, 0, 1440);
    const [stL, st] = num('"No activity" after (minutes)', s.stall_minutes, 2, 1440);
    const time = (value) => { const i = el('input'); i.type = 'time'; i.value = value || ''; i.className = 'num'; return i; };
    const qf = time(s.quiet && s.quiet.from); const qt = time(s.quiet && s.quiet.to);
    const ql = el('label', 'opt'); ql.append(el('span', null, 'Quiet hours (kept in the history, not shown), from'), qf, el('span', null, 'to'), qt);
    const save = el('button', null, 'Save'); save.type = 'button'; const note = el('span', 'muted small');
    save.onclick = async () => {
      const body = { enabled: onC.checked, kinds: Object.fromEntries(Object.entries(kinds).map(([k, c]) => [k, c.checked])), providers: Object.fromEntries(Object.entries(provs).map(([k, c]) => [k, c.checked])), cooldown_minutes: Number(cd.value), stall_minutes: Number(st.value), quiet: qf.value && qt.value ? { from: qf.value, to: qt.value } : null };
      const r = await fetch('/api/notifications', { method: 'PUT', headers: { Authorization: 'Bearer ' + token() }, body: JSON.stringify(body) });
      note.textContent = r.ok ? 'Saved. The reporter uses it at once.' : 'Not saved: check the numbers (cooldown 0–1440, no activity 2–1440).';
    };
    form.append(el('h2', null, 'What to notify'), kb, el('h2', null, 'Agents'), pb, el('h2', null, 'Timing'), cdL, stL, ql, save, note);
    box.append(form);
    const hist = el('section', 'task'); hist.append(el('h2', null, 'Recent notifications'));
    if (!data.history.length) hist.append(el('p', 'muted', 'None yet.'));
    else hist.append(table(['When', 'Basis', 'Notification', 'Result'], data.history.slice().reverse().map((e) => ({ cells: [when(e.at), e.basis, e.title, e.outcome === 'shown' ? 'shown' : e.outcome === 'quiet_hours' ? 'quiet hours' : 'not shown'], onclick: e.session_ref ? () => { location.hash = 'session=' + e.session_ref; } : undefined }))));
    box.append(hist);
  }
  $('notify').onclick = () => notificationsView().catch(fail);
  // ---------- activity (D-064)
  const dur = (msv) => { const m = Math.round(msv / 60000); return m < 60 ? m + ' min' : (m / 60).toFixed(1) + ' h'; };
  function simpleBars(rows, valueOf, labelOf, tipOf) {
    const max = Math.max(1, ...rows.map(valueOf)); const w = chartWidth(), h = 120, gap = 3; const bw = rows.length ? (w / rows.length) - gap : 0;
    const svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + (h + 18), class: 'chart', role: 'img', 'aria-label': 'Observed active time per day' });
    rows.forEach((r, i) => { const bh = (valueOf(r) / max) * h; const rect = svgEl('rect', { x: i * (bw + gap), y: h - bh, width: Math.max(1, bw), height: Math.max(0, bh), rx: 2 }); rect.style.fill = 'var(--cyan)'; const t = svgEl('title', {}); t.textContent = tipOf(r); rect.append(t); svg.append(rect); });
    if (rows.length) for (const [i, anchor] of [[0, 'start'], [rows.length - 1, 'end']]) { const t = svgEl('text', { x: anchor === 'start' ? 0 : w, y: h + 14, 'text-anchor': anchor, class: 'axis' }); t.textContent = labelOf(rows[i]); svg.append(t); }
    return svg;
  }
  async function activityView(opts) {
    selected = null; mark(); view('activity');
    const o = Object.assign({ days: 7, idle: 5, quiet: 15 }, opts || {});
    const d = $('detail'); const a = await api('/api/activity?days=' + o.days + '&idle=' + o.idle + '&quiet=' + o.quiet);
    const box = el('div', 'usage'); d.replaceChildren(box);
    const head = el('div', 'bar'); head.append(el('h1', null, 'Activity'));
    const sel = el('select'); for (const n of [1, 7, 30, 90]) { const op = el('option', null, n === 1 ? 'Last 24 hours' : 'Last ' + n + ' days'); op.value = String(n); sel.append(op); } sel.value = String(o.days);
    sel.onchange = () => activityView(Object.assign({}, o, { days: Number(sel.value) })).catch(fail); head.append(sel); box.append(head);
    box.append(el('p', 'muted small', 'From events the agents reported (observed) and times measured between them (derived). Time is not work done: an agent can be busy or idle without events, and A2A cannot tell which. Active time counts gaps of at most ' + a.idle_minutes + ' min between events.'));
    if (!a.sessions.length) { box.append(el('div', 'task', 'No activity recorded in this period.')); return; }
    const t = a.totals; const cards = el('div', 'cards');
    const failures = t.tool_failures + t.turn_failures;
    for (const [label, value, sub] of [['Sessions', String(t.sessions), t.turns + ' prompts'], ['Observed active time', dur(t.active_ms), 'derived'], ['Waiting for you', dur(t.waiting_for_you_ms), 'turn end → your next prompt'], ['Waiting for approval', dur(t.waiting_for_approval_ms), 'permission request → next event'], ['Tool runs', String(Object.values(t.tools).reduce((x, y) => x + y, 0)), 'observed'], ['Failures', String(failures), t.tool_failures + ' tool, ' + t.turn_failures + ' turn; ' + t.repeated_failure_runs + (t.repeated_failure_runs === 1 ? ' run' : ' runs') + ' of 3+'], ['Prompts sent mid-turn', String(t.unfinished_turns), 'a prompt arrived before the previous turn ended (yours, or a background-task notice)']]) {
      const c = el('div', 'card'); c.append(el('div', 'muted small', label), el('div', 'big', value), el('div', 'muted small', sub)); cards.append(c);
    }
    box.append(cards);
    const sec = (title, ...children) => { const s = el('section', 'task'); s.append(el('h2', null, title), ...children); box.append(s); };
    sec('Observed active time per day', simpleBars(a.daily, (r) => r.active_ms, (r) => r.day, (r) => r.day + ': ' + dur(r.active_ms) + ', ' + r.sessions + ' sessions, ' + r.events + ' events'));
    sec('Tool activity (observed)', table(['Category', 'Runs'], Object.entries(t.tools).sort((x, y) => y[1] - x[1]).map(([k, n]) => ({ cells: [k, String(n)] }))));
    sec('By project', table(['Project', 'Sessions', 'Prompts', 'Active', 'Failures'], a.projects.map((p) => ({ cells: [p.project || 'No project', String(p.sessions), String(p.turns), dur(p.active_ms), String(p.tool_failures)] }))));
    const quietNote = (s) => s.no_activity_for_ms ? 'No event for ' + dur(s.no_activity_for_ms) + ' (inferred; it may be running a long command)' : '';
    sec('Sessions', table(['Session', 'Agent', 'Length', 'Active', 'Waiting for you', 'Approval wait', 'Tools', 'Failures', 'Mid-turn prompts', 'Note'], a.sessions.map((s) => ({ cells: [s.title || 'Untitled', NAME[s.provider], dur(s.duration_ms), dur(s.active_ms), dur(s.waiting_for_you_ms), dur(s.waiting_for_approval_ms), String(Object.values(s.tools).reduce((x, y) => x + y, 0)), String(s.tool_failures + s.turn_failures) + (s.repeated_failure_runs ? ' (' + s.repeated_failure_runs + (s.repeated_failure_runs === 1 ? ' run' : ' runs') + ' of 3+)' : ''), String(s.unfinished_turns), quietNote(s)], onclick: () => { location.hash = 'session=' + s.session_ref; } }))),
      el('p', 'muted small', '"No event" appears when the last event is a tool start, permission request or prompt older than ' + a.quiet_minutes + ' min.'));
    if (a.agent_reports.length) {
      const list = el('div');
      for (const r of a.agent_reports) {
        const item = el('div', 'rep'); item.append(el('div', 't', (r.title || 'Untitled') + ' · ' + NAME[r.provider] + ' · ' + when(r.last_at)));
        for (const x of r.reported) item.append(el('div', 'small', 'Says: ' + x));
        for (const x of r.problems) item.append(el('div', 'small bad', 'Mentions: ' + x));
        item.onclick = () => { location.hash = 'session=' + r.session_ref; }; list.append(item);
      }
      sec('What the agents report (their own words, not verified)', list);
    }
  }
  $('activity').onclick = () => activityView().catch(fail);


  async function refresh() { await Promise.all([status(), $('search').value.trim() ? Promise.resolve() : list()]); }
  const missing = () => $('detail').replaceChildren(el('p', 'muted', 'This session has no personal history on this computer: it ran on another computer, before recording was on, or it was deleted.'));
  refresh().then(() => (wanted ? (wantedTurn !== null ? openAt(wanted, wantedTurn) : open(wanted)).catch((e) => (e instanceof Missing ? missing() : fail(e))) : undefined)).catch(fail);
  setInterval(() => { if (!document.hidden) status().catch(() => {}); }, 30000);
})();
`;

export const VIEWER_ASSETS: Readonly<Record<string, { readonly type: string; readonly body: string }>> = {
  '/': { type: 'text/html; charset=utf-8', body: INDEX },
  '/app.css': { type: 'text/css; charset=utf-8', body: CSS + USAGE_CSS },
  '/app.js': { type: 'text/javascript; charset=utf-8', body: JS },
};
