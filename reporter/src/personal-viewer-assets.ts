/** Static files of A2A's dashboard on this computer (D-094). They contain no data; the page fetches it with the run's token. */

import { readFileSync } from 'node:fs';

/** The sidebar: a page's id, its name and its icon; the first of each group stands a little apart. */
const NAV: readonly (readonly [id: string, name: string, icon: string, group?: true])[] = [
  ['overview', 'Overview', 'M2.75 3.75h4.5v4h-4.5zM8.75 3.75h4.5v2.5h-4.5zM8.75 8.25h4.5v4h-4.5zM2.75 9.75h4.5v2.5h-4.5z'],
  ['live', 'Live agents', 'M1.75 8.25h2.5l2-4.5 3.25 8.5 2-4h2.75'],
  ['usage', 'Token usage', 'M3 13V8.5M6.35 13V5M9.7 13V7M13 13V3'],
  ['parallel', 'Parallel activity', 'M2.5 4h6.5M6 8h7.5M3.5 12h6'],
  ['convos', 'Conversations', 'M3.5 3h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3 2.5V11H3.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z', true],
  ['projects', 'Projects', 'M2.25 4.25a1 1 0 0 1 1-1h3l1.5 1.75h5a1 1 0 0 1 1 1v5.75a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1z'],
  ['activity', 'Activity history', 'M2.75 4.25h10.5M2.75 8h10.5M2.75 11.75h6.5'],
  ['library', 'Library', 'M4.25 2.75h7.5v10.5L8 10.5l-3.75 2.75z'],
  ['devices', 'Devices and connections', 'M3.25 3.25h9.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1ZM6 13.25h4M8 10.75v2.5', true],
  ['settings', 'Settings', 'M2.75 5h5M11.75 5h1.5M2.75 11h1.5M8.25 11h5M9.75 6.75a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5ZM6.25 12.75a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5Z'],
];
const navigation = NAV.map(([id, name, icon, group]) => `<button id="nav-${id}" type="button"${group ? ' class="group"' : ''}><svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="${icon}"/></svg>${name}</button>`).join('');

const INDEX = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>A2A</title>
<link rel="stylesheet" href="/app.css">
<script type="module" src="/viewer/app.js"></script>
</head>
<body>
<div class="side">
  <div class="brand"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6.5" cy="12" r="3.75"/><circle cx="17.5" cy="12" r="3.75" fill="currentColor"/><path d="M10.25 12h3.5"/></svg><strong>A2A</strong></div>
  <nav aria-label="Main">${navigation}</nav>
  <div id="foot"></div>
</div>
<div class="content">
<header>
  <div><h1 id="title">A2A</h1><p id="intro" class="muted"></p></div>
  <div class="right"><button id="palette" type="button" class="searchbox"><span>Search<i> everything</i></span><kbd>Ctrl K</kbd></button><button id="refresh" type="button" class="icon" aria-label="Refresh this page" title="Refresh this page"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11.5A8 8 0 0 0 5.8 7L4 9M4 4.5V9h4.5M4 12.5A8 8 0 0 0 18.2 17l1.8-2M20 19.5V15h-4.5"/></svg></button><button id="notify" type="button" class="icon" aria-label="Notifications"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9M10.2 20a2 2 0 0 0 3.6 0"/></svg><span id="unread" hidden></span></button><span id="rec" class="rec"></span><button id="toggle" type="button" hidden></button></div>
</header>
<main class="solo">
  <aside>
    <div class="find">
      <input id="search" type="search" placeholder="Search names, prompts, replies, projects" aria-label="Search personal history" autocomplete="off">
      <details id="filters"><summary>Filters and sorting</summary>
        <div class="fgrid">
          <select id="f-provider" aria-label="Agent"><option value="">Any agent</option><option value="claude-code">Claude Code</option><option value="codex">Codex</option><option value="antigravity">Antigravity</option></select>
          <select id="f-project" aria-label="Project"><option value="">Any project</option></select>
          <select id="f-state" aria-label="State"><option value="">Any state</option><option value="working">Working</option><option value="needs_approval">Needs approval</option><option value="your_turn">Your turn</option><option value="failed">Failed</option><option value="quiet">Quiet</option><option value="ended">Ended</option></select>
          <select id="f-sort" aria-label="Sort"><option value="relevance">Best match first</option><option value="date">Newest first</option></select>
          <label>From <input id="f-from" type="date"></label><label>To <input id="f-to" type="date"></label>
          <label class="check"><input id="f-bookmarked" type="checkbox"> Bookmarked only</label>
        </div>
      </details>
    </div>
    <ul id="list" aria-label="Conversations"></ul>
    <button id="more" type="button" hidden>Load more conversations</button>
  </aside>
  <section id="detail"><p class="muted">Loading…</p></section>
</main>
</div>
</body>
</html>
`;

/**
 * The dashboard's design system (D-072, docs/DESIGN.md) in plain CSS: the same tokens under the same names, which a
 * dashboard test compares. Colour means state; `--c1` to `--c4` are for chart series only and never for states.
 */
const CSS = `:root{color-scheme:dark;
--canvas:#0b0c10;--surface:#121419;--raised:#191c23;--control:#1f232b;--line:rgb(226 232 245 / .075);--line-strong:rgb(226 232 245 / .15);
--ink:#f4f2ed;--body:#cfd2d9;--muted:#9aa0ac;--faint:#858c99;
--approval:#f3b750;--failed:#ff8a7e;--lost:#b9a3f8;--turn:#78d3a4;--idle:#b3bdcc;--working:#84b6ff;--ended:#8f96a3;
--c1:#c9722e;--c2:#5b93e8;--c3:#3fa88f;--c4:#a779d9;
--display:'Segoe UI Variable Display','Segoe UI',system-ui,sans-serif;--mono:'Cascadia Mono',ui-monospace,Consolas,monospace;
--panel-shadow:inset 0 1px 0 rgb(255 255 255 / .045),0 1px 2px rgb(0 0 0 / .35)}
*{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:rgb(226 232 245 / .16) transparent}
body{margin:0;height:100vh;display:flex;overflow:hidden;background:var(--canvas);color:var(--body);font:14px/1.45 'Segoe UI Variable Text','Segoe UI',system-ui,sans-serif;-webkit-font-smoothing:antialiased}
[hidden]{display:none!important}
.muted{color:var(--muted)}.small{font-size:12.5px;line-height:18px}.ok{color:var(--turn)}.warn,.cut{color:var(--approval)}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
summary{cursor:pointer;color:var(--muted);width:fit-content;border-radius:4px}summary:hover{color:var(--body)}

button,a.btn{display:inline-flex;align-items:center;justify-content:center;min-height:34px;padding:0 14px;border:1px solid var(--line-strong);border-radius:8px;background:var(--control);color:var(--ink);font:500 14px/20px inherit;font-family:inherit;white-space:nowrap;text-decoration:none;cursor:pointer;transition:background-color .12s}
button:hover,a.btn:hover{background:color-mix(in srgb,var(--control) 88%,white)}
button.danger{border-color:color-mix(in srgb,var(--failed) 35%,transparent);background:none;color:var(--failed)}button.danger:hover{background:color-mix(in srgb,var(--failed) 10%,transparent)}
input,select{min-height:34px;padding:0 12px;border:1px solid var(--line-strong);border-radius:8px;background-color:var(--surface);color:var(--ink);font:inherit}
input::placeholder{color:var(--faint)}input[type=checkbox]{min-height:0;margin:0;accent-color:var(--ink)}
select{appearance:none;padding-right:32px;text-overflow:ellipsis;background-image:url(/chevron.svg);background-repeat:no-repeat;background-position:right 8px center}option{background:var(--control);color:var(--ink)}

.side{flex:none;display:flex;flex-direction:column;width:240px;overflow-y:auto;background:var(--surface);border-right:1px solid var(--line)}
.brand{flex:none;display:flex;align-items:center;gap:10px;height:76px;padding:0 20px}.brand svg{width:24px;height:24px;color:var(--ink)}.brand strong{font:600 20px/28px var(--display);letter-spacing:-.02em;color:var(--ink)}
.side nav{display:flex;flex-direction:column;gap:2px;padding:0 12px}.side nav button{justify-content:flex-start;gap:10px;min-height:36px;padding:0 10px;border-color:transparent;background:none;color:var(--muted);font-weight:400;outline-offset:-2px}
.side nav button:hover{background:var(--raised);color:var(--body)}.side nav svg{flex:none;width:16px;height:16px;color:var(--faint)}.side nav .group{margin-top:20px}
.side nav button.on{background:var(--control);color:var(--ink);font-weight:600;box-shadow:var(--panel-shadow)}.side nav button.on svg{color:var(--ink)}
#foot{display:flex;flex-direction:column;gap:16px;margin-top:auto;padding:20px;border-top:1px solid var(--line);font-size:12.5px;line-height:18px}#foot:empty{display:none}.faint{color:var(--faint)}
.health{position:relative;display:grid;padding-left:18px;font-variant-numeric:tabular-nums}.health::before{content:'';position:absolute;left:0;top:5px;width:8px;height:8px;border-radius:50%;background:var(--ended)}.health.good::before{background:var(--turn)}.health.wait::before{background:var(--approval)}.health .how{color:var(--body);font-weight:500}
.content{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
header{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:8px 24px;min-height:76px;padding:12px 32px;border-bottom:1px solid var(--line)}header h1{margin:0;font:600 20px/28px var(--display);letter-spacing:-.02em}header p{margin:0}.searchbox i{font-style:normal}
.right{display:flex;align-items:center;gap:10px;margin-left:auto}
.rec{display:inline-flex;align-items:center;gap:8px;font-size:12.5px;font-weight:500;margin-right:4px}.rec::before{content:'';width:8px;height:8px;border-radius:50%;background:currentColor}
.rec.on{color:var(--turn)}.rec.off{color:var(--approval)}.rec.off::before{border-radius:1px;background:linear-gradient(90deg,currentColor 3px,transparent 3px 5px,currentColor 5px)}
main{flex:1;min-height:0;display:grid;grid-template-columns:344px minmax(0,1fr)}
aside{display:flex;flex-direction:column;min-height:0;background:var(--surface);border-right:1px solid var(--line)}
.find{padding:14px 14px 10px}#search{width:100%}#filters{margin-top:10px;font-size:14px}
.fgrid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}.fgrid>*{min-width:0;width:100%}.fgrid label{color:var(--muted);font-size:12.5px}.fgrid label input[type=date]{width:100%;padding:0 8px;margin-top:2px}.fgrid .check{display:flex;gap:8px;align-items:center;grid-column:1/-1;font-size:14px}
ul#list{list-style:none;margin:0;padding:0 8px 8px;overflow:auto;flex:1}
#list li{padding:10px 12px;border-radius:8px}#list li[data-ref]{cursor:pointer}#list li[data-ref]:hover{background:var(--raised)}#list li:focus-visible{outline-offset:-2px}
#list li[aria-selected=true]{background:var(--control);box-shadow:var(--panel-shadow)}
#list .t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600;color:var(--ink)}#list li>.small{margin-top:3px}
#list .snip{font-weight:400;font-size:12.5px;line-height:18px;color:var(--body);cursor:pointer;margin:2px 0 4px;white-space:normal;text-overflow:clip;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}#list .snip:hover{color:var(--ink)}
mark{background:rgb(226 232 245 / .2);color:var(--ink);border-radius:3px}
#more{margin:6px 14px}

.st{display:inline-flex;align-items:center;gap:6px;padding:2px 10px 2px 6px;margin-left:-6px;border-radius:99px;font-size:12.5px;line-height:18px;font-weight:500;color:var(--s);background:color-mix(in srgb,var(--s) 10%,transparent)}
.st::before{content:'';box-sizing:border-box;width:12px;height:12px;border-radius:50%;font:700 10px/12px var(--display);text-align:center}
.working{--s:var(--working)}.needs_approval{--s:var(--approval)}.failed{--s:var(--failed)}.your_turn{--s:var(--turn)}.quiet{--s:var(--lost)}.ended,.empty{--s:var(--ended)}
.st.needs_approval,.st.failed{font-weight:600;background:color-mix(in srgb,var(--s) 16%,transparent)}.st.ended,.st.empty{background:none}
.st.working::before{width:6px;height:6px;margin:3px;background:var(--s);box-shadow:0 0 0 2px var(--surface),0 0 0 3.5px color-mix(in srgb,var(--s) 45%,transparent)}
.st.needs_approval::before,.st.failed::before{background:var(--s);color:var(--canvas)}.st.needs_approval::before{content:'!'}.st.failed::before{content:'×'}
.st.your_turn::before{content:'↩';font-size:13px}.st.quiet::before{border:1.75px dashed var(--s)}.st.empty::before{border:1.75px solid var(--s)}
.st.ended::before{width:8px;height:8px;margin:2px;border-radius:2px;background:var(--s)}

#detail{overflow:auto;padding:24px 32px 40px}#detail>*{max-width:62rem;margin-inline:auto}#detail>.usage{max-width:105rem;margin-inline:0}
h1,h2{color:var(--ink)}
.bar{display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap}.bar{margin-bottom:16px}.bar .title{flex:1 1 100%;font:600 20px/28px var(--display);letter-spacing:-.02em;margin:0;text-wrap:balance}.usage .bar{justify-content:flex-end}.usage .bar .title{flex:1}.bar+.small{margin-top:12px}#detail>p.muted:only-child{margin-top:30vh;text-align:center}
.meta{display:flex;gap:4px 16px;flex-wrap:wrap;font-size:12.5px;line-height:18px;color:var(--muted);margin:4px 0 20px}.meta .ok{color:inherit}.badge{color:var(--body);font-weight:600}
.task,.turn,.card{border:1px solid var(--line);border-radius:14px;background:var(--surface);box-shadow:var(--panel-shadow)}
.task{padding:18px 20px;margin-bottom:20px}.task h2{font-size:15px;line-height:22px;font-weight:600;margin:0 0 10px}.task h2:not(:first-child){margin-top:20px}.task p{margin:8px 0}.task>:last-child{margin-bottom:0}
.task.needs_approval,.task.failed{border-color:color-mix(in srgb,var(--s) 26%,var(--surface));background:radial-gradient(120% 150% at 0 0,color-mix(in srgb,var(--s) 11%,transparent),transparent 62%),var(--surface)}
.task dl{display:grid;grid-template-columns:184px minmax(0,1fr);margin:14px 0 0}.task dt,.task dd{padding:8px 0;border-top:1px solid var(--line)}.task dt{color:var(--muted);padding-right:16px}.task dd{margin:0;overflow-wrap:anywhere}
.task ul{margin:0;padding-left:18px}.claim{color:var(--faint);font-size:12.5px;margin-top:4px}.attn{color:var(--muted);margin-left:10px}
.turn{margin:0 0 16px;overflow:hidden}.turn.flash{outline:2px solid var(--ink);outline-offset:2px}
.strip{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:12.5px;line-height:18px;color:var(--faint);padding:9px 20px;border-bottom:1px solid var(--line)}.strip .ok,.strip .warn{color:var(--body)}.strip .bad{color:var(--failed)}
.part{padding:16px 20px 18px}.part+.part{border-top:1px solid var(--line)}.part:has(.you){background:var(--raised)}
.label{display:flex;gap:10px;align-items:center;font-size:12.5px;line-height:18px;color:var(--faint)}.label .you,.label .agent{font-weight:600;color:var(--ink)}.label button{margin-left:auto;min-height:26px;padding:0 10px;font-size:12.5px}
.prompt,.md{margin-top:8px;max-width:76ch;font-size:15px;line-height:1.6;color:var(--body);overflow-wrap:anywhere}.prompt{white-space:pre-wrap;color:var(--ink)}
pre{white-space:pre-wrap;word-break:break-word;margin:8px 0 0;font:350 13px/1.6 var(--mono)}
.md>:first-child{margin-top:0}.md p{margin:10px 0}.md h1,.md h2,.md h3,.md h4,.md h5,.md h6{font-size:15px;line-height:1.5;font-weight:600;color:var(--ink);margin:18px 0 6px}.md strong{color:var(--ink);font-weight:600}
.md ul,.md ol{margin:10px 0;padding-left:24px}.md li{margin:4px 0}.md li::marker{color:var(--faint)}.md blockquote{margin:10px 0;padding:8px 14px;border-radius:8px;background:var(--raised);color:var(--muted)}
.md code{font:350 13px var(--mono);background:var(--control);border-radius:5px;padding:2px 5px;color:var(--ink)}
.md pre{background:var(--canvas);border:1px solid var(--line);border-radius:8px;padding:12px 14px;overflow:auto;white-space:pre}.md pre code{padding:0;background:none;color:var(--body)}
.md a{color:var(--ink);text-decoration-color:var(--faint);text-underline-offset:3px}.md a:hover{text-decoration-color:currentColor}.md hr{border:0;border-top:1px solid var(--line)}
.lang{font-size:12.5px;color:var(--faint);margin:10px 0 -4px}.state{margin:8px 0 0;color:var(--muted)}.state.fail{color:var(--failed)}
.chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:14px}.chip{font-size:12.5px;line-height:18px;border-radius:99px;padding:2px 10px;background:var(--control);color:var(--muted)}
#detail details{margin:12px 0;font-size:12.5px;line-height:18px}
ol.tl{list-style:none;margin:8px 0 0;padding:0}ol.tl li{display:flex;align-items:baseline;gap:12px;padding:3px 0}ol.tl time{color:var(--faint);font-variant-numeric:tabular-nums;min-width:84px}ol.tl .fail{color:var(--failed)}ol.tl .perm{color:var(--approval)}
main.locked{display:block;overflow:auto}body:has(main.locked) :is(nav,#foot,.searchbox,.icon,.rec,#toggle,header p),.rec:empty{display:none}.center{max-width:560px;margin:12vh auto;padding:0 20px;text-align:center}.center h2{font:600 20px/28px var(--display);letter-spacing:-.02em}
.center code{display:block;margin:16px 0;padding:12px;background:var(--surface);border:1px solid var(--line);border-radius:8px;font:350 13px/1.5 var(--mono);color:var(--ink)}

.usage>p{max-width:76ch}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:18px 0 20px}.cards:has(:nth-child(7)){grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}.card{padding:14px 16px}.big{font:600 24px/32px var(--display);letter-spacing:-.01em;color:var(--ink);font-variant-numeric:tabular-nums}
.legend{display:flex;flex-wrap:wrap;gap:4px 18px;color:var(--body)}.legend span::before{content:'';display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:8px;background:var(--c)}
.chart{display:block;width:100%;height:auto;max-height:200px}.chart rect{stroke:var(--surface);stroke-width:1}.chart rect.hit{fill:transparent;stroke:none}.chart rect.hit:hover{fill:rgb(226 232 245 / .05)}.chart .axis{fill:var(--faint);font-size:12px}
.task:has(.utable){overflow-x:auto}button.cell{min-height:0;padding:0;border:0;border-radius:4px;background:none;box-shadow:none;color:inherit;font:inherit;text-align:left;white-space:normal}.utable{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}.utable th{color:var(--faint);font-size:12.5px;text-align:left;font-weight:400;padding:6px 16px 6px 0}.utable td{border-top:1px solid var(--line);padding:9px 16px 9px 0}
.figures td:nth-child(2){white-space:nowrap}.figures :is(th,td):nth-last-child(-n+10){text-align:right;white-space:nowrap;padding-right:0;padding-left:16px}
.times td:nth-child(2){white-space:nowrap}.times :is(th,td):nth-last-child(-n+8){text-align:right;white-space:nowrap;padding-right:0;padding-left:16px}
.task .numbers{display:flex;flex-wrap:wrap;gap:12px 40px;margin:0 0 14px}.task .numbers :is(dt,dd){padding:0;border:0}.numbers dt{font-size:12.5px;line-height:18px}.numbers dd{color:var(--ink);font-variant-numeric:tabular-nums}.numbers.main dd{font:600 24px/32px var(--display);letter-spacing:-.01em}
.periods{display:flex;flex-wrap:wrap;gap:2px}.periods button{border-color:transparent;background:none;color:var(--muted);padding:0 12px}.periods button:hover{background:var(--raised);color:var(--body)}.periods button.on{background:var(--control);color:var(--ink);font-weight:600;box-shadow:var(--panel-shadow)}
.filters{margin:14px 0 18px}.inline.filters .field{flex:0 1 180px}
.utable td:first-child{color:var(--ink)}.utable tr.click{cursor:pointer}.utable tr.click:hover{background:var(--raised)}
.rep{border-top:1px solid var(--line);padding:10px 0;cursor:pointer}.rep:hover .t{color:var(--ink)}.rep .bad{color:var(--failed)}
.opts{display:grid;gap:2px}.opt{display:flex;gap:10px;align-items:center;margin:6px 0}.num{width:96px;padding:0 8px}
.solo aside{display:none}main.solo{grid-template-columns:minmax(0,1fr)}
.searchbox{gap:14px;padding:0 8px 0 12px;background:var(--canvas);color:var(--muted);font-weight:400}kbd{font:500 12px/18px inherit;font-family:inherit;padding:0 6px;border-radius:5px;background:var(--control);color:var(--muted)}
button.icon{position:relative;width:36px;padding:0;border-color:transparent;background:none;color:var(--muted)}button.icon:hover,button.icon.on{background:var(--control);color:var(--ink)}button.icon svg{width:20px;height:20px}#refresh[aria-busy=true] svg{animation:turn .8s linear infinite}@keyframes turn{to{transform:rotate(360deg)}}
#unread{position:absolute;top:-1px;right:-3px;min-width:17px;padding:0 4px;border-radius:9px;background:var(--approval);color:var(--canvas);font-size:11px;line-height:17px;font-weight:700;text-align:center}
.pageside{align-self:center;margin-right:auto}.twocol{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(0,1fr);gap:20px;align-items:start;margin-top:14px}
.rows{list-style:none;margin:0;padding:0}.task .rows{padding:0}.rows li{display:flex;align-items:center;gap:8px;border-top:1px solid var(--line)}.rows li:first-child{border-top:0}
button.row{flex:1;min-width:0;justify-content:flex-start;gap:16px;min-height:0;padding:11px 10px;margin-left:-10px;border-color:transparent;background:none;text-align:left;font-weight:400;white-space:normal}button.row:hover{background:var(--raised)}
.row .st{flex:none;width:168px;margin-left:0;justify-content:flex-start;background:none}.rowtext{display:grid;gap:2px;min-width:0}.rowtext .t{font-weight:600;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.quiet-button{min-height:30px;padding:0 10px;font-size:12.5px;border-color:transparent;background:none;color:var(--muted)}.quiet-button:hover{color:var(--ink)}
.strong{border-color:var(--line-strong);background:var(--raised)}.strong button.row:hover{background:var(--control)}
.twocol .task dl{grid-template-columns:minmax(0,1fr) auto;margin:0}.twocol .task dl dd{text-align:right;color:var(--ink);font-variant-numeric:tabular-nums}.twocol .task dl :nth-child(-n+2){border-top:0}
button.rep{display:grid;justify-content:stretch;justify-items:start;gap:3px;width:100%;min-height:0;padding:10px 0;text-align:left;white-space:normal;border-width:1px 0 0;border-color:var(--line);border-radius:0;background:none;font-weight:400;color:var(--body)}button.rep:first-child{border-top:0}button.rep .t{font-weight:600;color:var(--ink)}
.cal{display:block;max-width:100%;height:auto}.cal .axis{fill:var(--faint);font-size:10.5px}.cal .has{cursor:pointer}.cal .has:hover,.cal rect:focus-visible{stroke:var(--ink)}.cal rect:focus-visible{outline:none;stroke-width:2}
.caltip{position:fixed;z-index:5;width:max-content;max-width:min(300px,calc(100vw - 16px));padding:9px 12px;border:1px solid var(--line-strong);border-radius:10px;background:var(--raised);color:var(--body);font-size:12.5px;box-shadow:var(--panel-shadow),0 8px 24px rgb(0 0 0 / .45);pointer-events:none}.caltip strong{color:var(--ink)}.task .caltip dl{grid-template-columns:auto 1fr;gap:2px 14px;margin:5px 0 0}.task .caltip dl>*{padding:0;border:0}
.l0{fill:var(--control)}.l1{--l:28%}.l2{--l:50%}.l3{--l:75%}.l4{--l:100%}.l1,.l2,.l3,.l4{fill:color-mix(in srgb,var(--c2) var(--l),var(--control));background:color-mix(in srgb,var(--c2) var(--l),var(--control))}
.calkey{display:flex;align-items:center;gap:4px;margin-top:8px}.calkey i{width:11px;height:11px;border-radius:3px}.calkey i:first-of-type{margin-left:4px}.calkey i:last-of-type{margin-right:4px}
.daylist{list-style:none;max-height:220px;overflow:auto;padding:0!important}button.link{min-height:26px;padding:0;border:0;background:none;color:var(--body);font-size:12.5px;font-weight:400;text-align:left;white-space:normal}button.link:hover{color:var(--ink);text-decoration:underline}
.new{margin-right:8px;padding:1px 7px;border-radius:99px;background:color-mix(in srgb,var(--approval) 16%,transparent);color:var(--approval);font-size:12px;font-weight:600}
dialog{width:min(680px,calc(100vw - 32px));max-height:min(80vh,820px);overflow:auto;padding:20px 22px;border:1px solid var(--line-strong);border-radius:14px;background:var(--surface);color:var(--body);box-shadow:var(--panel-shadow),0 24px 60px rgb(0 0 0 / .55)}dialog::backdrop{background:rgb(5 6 9 / .66)}
dialog .bar{align-items:center;justify-content:space-between}dialog .bar h2{margin:0;font:600 20px/28px var(--display);letter-spacing:-.02em}dialog h3{margin:22px 0 0;font-size:15px;color:var(--ink)}dialog p{margin:10px 0}dialog>.bar:first-child{margin-bottom:14px}dialog>.bar:not(:first-child){margin-top:14px}dialog .opts{grid-template-columns:repeat(auto-fill,minmax(210px,1fr))}.dest>div:first-child{flex:1;min-width:0}.sendto{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px;padding-top:12px;border-top:1px solid var(--line)}@media (max-width:720px){.folder.dest{flex-direction:column;align-items:stretch}}
.copyline{display:flex;gap:8px;align-items:center}.copyline code{flex:1;min-width:0;overflow-wrap:anywhere;padding:9px 12px;border:1px solid var(--line);border-radius:8px;background:var(--canvas);color:var(--ink);font:350 13px/1.5 var(--mono)}
pre.context{max-height:280px;overflow:auto;margin:0 0 12px;padding:12px 14px;border:1px solid var(--line);border-radius:8px;background:var(--canvas)}
.palette{margin-top:12vh;padding:12px}.palette input{width:100%;min-height:44px;font-size:16px}.palette ul{list-style:none;margin:8px 0 0;padding:0;max-height:52vh;overflow:auto}.palette p{margin:8px 10px 2px}
.palette li[role=option]{display:flex;justify-content:space-between;align-items:baseline;gap:16px;padding:8px 10px;border-radius:8px;cursor:pointer}.palette li[aria-selected=true]{background:var(--control)}.palette .t{color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.palette li .small{flex:none}.palette .group{padding:10px 10px 4px;color:var(--faint);font-size:12.5px}
.pcards{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px;margin:18px 0 20px}button.pcard{display:grid;align-content:start;justify-content:stretch;justify-items:start;gap:4px;padding:18px 20px;border-color:var(--line);border-radius:14px;background:var(--surface);box-shadow:var(--panel-shadow);text-align:left;font-weight:400;white-space:normal;color:var(--body)}button.pcard:hover{background:var(--raised)}
.pcard .t{font:600 17px/24px var(--display);color:var(--ink)}.pcard .warnline{color:var(--approval);font-size:12.5px;margin-top:4px}
.back{border:0;background:none;padding:0;min-height:0;color:var(--muted);margin-bottom:8px}.back:hover{background:none;color:var(--ink)}
.legend em{font-style:normal;margin-left:auto}.legend.tight{margin:0 0 8px;font-size:12.5px}.field{display:grid;gap:5px;margin:12px 0}.field>span{color:var(--muted);font-size:12.5px}.field input:not([type=checkbox]),.field select,.field textarea{width:100%}.inline{display:flex;flex-wrap:wrap;gap:10px;align-items:end}.inline .field{margin:0;flex:1 1 200px}
.folder{display:flex;align-items:center;gap:12px;border-top:1px solid var(--line);padding:9px 0}.folder:first-child{border-top:0}.folder>span{flex:1;min-width:0;overflow-wrap:anywhere}.folder strong{margin-right:8px;color:var(--ink);font-weight:600}
.error{color:var(--failed)}.preview{max-height:min(38vh,340px);overflow:auto;padding:4px 18px 16px;border:1px solid var(--line);border-radius:8px;background:var(--canvas);margin:14px 0}
.usage>.bar+.task{margin-top:18px}.gh{display:grid;grid-template-columns:104px minmax(0,1fr);gap:4px 16px;border-top:1px solid var(--line);padding:11px 0}.gh:first-child{border-top:0}.gh a{color:var(--ink);font-weight:600;text-decoration:none}.gh a:hover{text-decoration:underline}.gh>:nth-child(n+3){grid-column:2}
.tag{justify-self:start;align-self:start;padding:1px 9px;border-radius:99px;background:var(--control);color:var(--muted);font-size:12.5px;line-height:18px}.tag.good{color:var(--turn)}.tag.bad{color:var(--failed)}.tag.busy{color:var(--working)}
.assoc{display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px;font-size:12.5px;line-height:18px;color:var(--muted)}.assoc strong{color:var(--body);font-weight:600}.assoc .guess{border-bottom:1px dashed var(--faint)}.assoc button.link{color:var(--ink)}
.steps{margin:8px 0;padding-left:20px}.steps li{margin:5px 0}
textarea{min-height:120px;padding:10px 12px;border:1px solid var(--line-strong);border-radius:8px;background:var(--canvas);color:var(--ink);font:350 13px/1.55 var(--mono);resize:vertical}button.primary{border-color:transparent;background:var(--ink);color:var(--canvas)}button.primary:hover{background:var(--body)}
.lib button.row{padding-block:13px}.peek{color:var(--body);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.lib .rowtext{min-width:0;overflow:hidden}button.star{font-size:17px}button.star.set{color:var(--ink)}.preview pre.code{margin-top:14px;white-space:pre-wrap}dialog dl{display:grid;grid-template-columns:120px minmax(0,1fr);gap:6px 12px;margin:14px 0}dialog dt{color:var(--muted)}dialog dd{margin:0;overflow-wrap:anywhere}
.label button+button{margin-left:0}
.tabs{display:flex;flex-wrap:wrap;gap:4px;margin:12px 0 18px;border-bottom:1px solid var(--line)}.tabs button{min-height:36px;padding:0 12px;border:0;border-bottom:2px solid transparent;border-radius:0;background:none;color:var(--muted)}.tabs button:hover{color:var(--ink)}.tabs button.on{background:none;font-weight:600;color:var(--ink);border-bottom-color:var(--ink)}
.quality{display:inline-block;padding:0 8px;border:1px solid var(--line-strong);border-radius:99px;color:var(--muted);font-size:12px;line-height:18px;white-space:nowrap;cursor:help}.quality.reported,.quality.observed{color:var(--body)}.quality.estimated,.quality.unavailable{border-style:dashed}.keys{line-height:26px}
.side td:first-child{color:var(--muted)}.side td:not(:first-child):not(:last-child){color:var(--ink)}.side th button.link{color:var(--ink);font-weight:600}.side td,.side th{vertical-align:top}
.lines path{fill:none;stroke-width:2;stroke-linejoin:round}.lines circle{stroke:var(--surface);stroke-width:2}.lines .base{stroke:var(--line-strong)}
.budget{display:flex;gap:20px;align-items:center;border-top:1px solid var(--line);padding:14px 0}.budget:first-child{border-top:0;padding-top:4px}.budget>div{flex:1;min-width:0}.budgettext{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 16px}.budgettext strong{color:var(--ink);font-weight:600}
.meter{height:8px;margin:8px 0;border-radius:4px;background:var(--control);overflow:hidden}.meter span{display:block;height:100%;border-radius:4px;background:var(--muted)}.meter.near span{background:var(--approval)}.meter.over span{background:var(--failed)}.attention{color:var(--approval)}
.pattern{border-top:1px solid var(--line);padding:12px 0}.pattern:first-child{border-top:0;padding-top:2px}.pattern strong{color:var(--ink);font-weight:600}.pattern .small{margin:2px 0}
.replaynow{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px;min-height:28px;margin-top:14px}.replaynow strong{color:var(--ink);font-size:17px}.replaynow .fail{color:var(--failed)}.replaynow time{color:var(--muted);font-variant-numeric:tabular-nums}.scrub{width:100%;margin:12px 0;accent-color:var(--ink)}.replaybar{display:flex;flex-wrap:wrap;gap:8px}.replaybar .primary{min-width:76px}
.hero{--lit:var(--s);margin-bottom:28px;border:1px solid color-mix(in srgb,var(--lit) 26%,var(--surface));border-radius:14px;background:radial-gradient(120% 150% at 0 0,color-mix(in srgb,var(--lit) 11%,transparent),transparent 62%),var(--surface);box-shadow:var(--panel-shadow)}
.heroline{padding:24px 24px 20px}.hero p{margin:0}.hero p.big{font-size:28px;line-height:34px;letter-spacing:-.02em;text-wrap:balance}.heroline p+p{margin-top:4px}
.hero dl{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin:0;border-top:1px solid var(--line)}.hero dl div{padding:16px 24px}.hero dl div+div{border-left:1px solid var(--line)}.hero dt.st{height:20px;padding:0;margin:0;gap:8px;background:none;color:var(--body);font-size:14px;line-height:20px;font-weight:400}.hero dd{margin:4px 0 0;font:600 28px/34px var(--display);color:var(--ink);font-variant-numeric:tabular-nums}.hero .zero :is(dt,dd){color:var(--faint)}.hero dt.your_turn::before{color:var(--s)}.hero .zero dt::before{opacity:.45}
.herofoot{display:flex;flex-wrap:wrap;gap:4px 24px;padding:12px 24px;border-top:1px solid var(--line);color:var(--muted)}.herofoot b{color:var(--body);font-weight:600;font-variant-numeric:tabular-nums}
.cardsection{margin-bottom:28px}.cardsection h2,.grouphead h2{margin:0;font-size:15px;line-height:22px;font-weight:600}.grouphead{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 12px}.grouphead .none{color:var(--muted)}.hint{margin-left:auto;font-size:12.5px;color:var(--faint)}.groups{display:grid;gap:32px;margin-top:20px}.groups .task{margin:12px 0 0;padding:4px 20px}.twocol{margin-top:0}
.scards{list-style:none;margin:12px 0 0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}@media (min-width:1600px){.scards{grid-template-columns:repeat(3,minmax(0,1fr))}}@media (max-width:900px){.scards{grid-template-columns:minmax(0,1fr)}.hero dl{grid-template-columns:repeat(2,minmax(0,1fr))}}.scard{display:flex;flex-direction:column;border:1px solid var(--line);border-radius:14px;background:var(--surface);box-shadow:var(--panel-shadow)}.scard:has(.open:hover){background:var(--raised)}
.scard.needs_approval,.scard.failed{border-color:color-mix(in srgb,var(--s) 26%,var(--surface));background:radial-gradient(120% 150% at 0 0,color-mix(in srgb,var(--s) 11%,transparent),transparent 62%),var(--surface)}
button.open{flex:1;flex-direction:column;align-items:stretch;justify-content:flex-start;gap:0;padding:16px 16px 12px;border:0;border-radius:14px 14px 0 0;background:none;text-align:left;font-weight:400;white-space:normal;color:var(--body)}button.open:hover{background:none}.open .top{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}.open .top .st{margin-left:0}.open .t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15px;line-height:22px;font-weight:600;color:var(--ink)}.open .why{margin-top:12px}
.foot{display:flex;align-items:center;justify-content:space-between;min-height:42px;margin:0 16px;border-top:1px solid var(--line);font-size:12.5px;color:var(--faint)}.foot .quiet-button{margin-right:-10px}
.lanes{margin:18px 0 12px}.lane{display:grid;grid-template-columns:240px minmax(0,1fr);gap:4px 20px;align-items:center;min-height:46px;border-top:1px solid var(--line)}.lane strong{font-weight:600;color:var(--ink)}button.lanename{display:grid;justify-content:stretch;gap:0;min-height:0;padding:5px 0;border:0;background:none;text-align:left;font-weight:400;overflow:hidden}.lanename span{overflow:hidden;text-overflow:ellipsis}.lanename .t{font-weight:600}.lanename:hover .t{text-decoration:underline;text-underline-offset:3px}
.track{position:relative;height:14px;border-radius:4px;background:var(--canvas)}.track i{position:absolute;top:0;bottom:0;border-radius:3px}.track .working{background:var(--working)}.track .approval{background:var(--approval)}.track .waiting{background:color-mix(in srgb,var(--turn) 45%,transparent)}.track .many{background:var(--ink)}
.lane.hours{min-height:28px}.lane.hours .track{height:18px;margin-right:36px;background:none}.lane.hours time{position:absolute;font-size:12px;line-height:18px;color:var(--faint);white-space:nowrap}.lane:not(.hours) .track{margin-right:36px}
.folder .line{display:block;margin-top:2px}.folder>.tag{flex:none;align-self:center}.usage>:first-child{margin-top:0}.tag.wait{color:var(--approval)}
ol.replay{min-height:230px}ol.replay .now{color:var(--ink);font-weight:600}ol.replay .later{opacity:.55}
@media (max-width:1180px){.twocol{grid-template-columns:minmax(0,1fr)}}
@media (max-width:900px){.row .st{width:auto}button.row{flex-wrap:wrap;gap:6px 12px}.searchbox i,.searchbox kbd{display:none}body{height:auto;min-height:100vh;flex-direction:column;overflow:visible}.side{width:auto;border-right:0;border-bottom:1px solid var(--line)}.brand{height:auto;padding:14px 20px 10px}.side nav{flex-direction:row;overflow-x:auto;padding-bottom:8px}.side nav button{flex:none}.side nav .group{margin-top:0}#foot{display:none}header{padding:12px 16px}main{grid-template-columns:minmax(0,1fr)}aside{border-right:0;border-bottom:1px solid var(--line);max-height:46vh}#detail{padding:20px 16px 32px}.right{margin-left:0}.lane{grid-template-columns:minmax(0,1fr)}.lane.hours>span{display:none}table.wide{min-width:620px}.task dl{grid-template-columns:minmax(0,1fr)}.task dd{border-top:0;padding-top:0}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}#refresh[aria-busy=true]{opacity:.5}}
@media (forced-colors:active){.meter,.meter span,.splitbar span,.legend span::before,.st::before,.rec::before,#arrivals .ok::before{forced-color-adjust:none}.tabs button:not(.on){border-bottom-color:Canvas}.side nav button.on,.tabs button.on{border-color:Highlight}.track i{forced-color-adjust:none}}
`;

const CHEVRON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="none" stroke="#9aa0ac" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m4.5 6.5 3.5 3.5 3.5-3.5"/></svg>`;

/** The viewer's browser modules (`src/viewer/`) and the two shared ones they import, by the address they are served at. */
const SCRIPTS = ['activity', 'app', 'conversations', 'dom', 'devices', 'filters', 'github', 'insights', 'library', 'live', 'native', 'notifications', 'overview', 'palette', 'parallel', 'projects', 'replay', 'reports', 'settings', 'usage', 'webhooks'];
const SHARED = ['personal-markdown'];
const scripts = new Map<string, string>([...SCRIPTS.map((name) => [`/viewer/${name}.js`, `./viewer/${name}.js`] as const), ...SHARED.map((name) => [`/${name}.js`, `./${name}.js`] as const)]);
const loaded = new Map<string, string>();

/** One of the viewer's own scripts; undefined for any other path. Only the names above are ever read. */
export function viewerScript(path: string): string | undefined {
  const file = scripts.get(path);
  if (file === undefined) return undefined;
  const body = loaded.get(path) ?? readFileSync(new URL(file, import.meta.url), 'utf8');
  loaded.set(path, body);
  return body;
}
export const VIEWER_SCRIPTS: readonly string[] = [...scripts.keys()];

export const VIEWER_ASSETS: Readonly<Record<string, { readonly type: string; readonly body: string }>> = {
  '/': { type: 'text/html; charset=utf-8', body: INDEX },
  '/app.css': { type: 'text/css; charset=utf-8', body: CSS },
  '/chevron.svg': { type: 'image/svg+xml', body: CHEVRON },
};
