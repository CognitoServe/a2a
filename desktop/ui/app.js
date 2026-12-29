'use strict';
// The app's own page (D-094): first-run setup, and what to do while there is no dashboard. As soon as the reporter serves the
// dashboard, the window shows that instead. This page only calls the app's fixed commands; it never sees conversation content.

/** Using A2A with a team is not offered in the personal app. The code stays, for later. */
const TEAM = false;
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
const AGENTS = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const CONNECT = { 'claude-code': 'connect_claude', codex: 'connect_codex', antigravity: 'connect_antigravity' };
const USAGE = { 'claude-code': 'usage_claude', codex: 'usage_codex', antigravity: 'usage_antigravity' };

// Where setup stopped, so that closing the window or restarting resumes there. What is really configured always comes
// from the reporter; this only remembers the person's choices.
const saved = (() => { try { return JSON.parse(localStorage.getItem('a2a-setup')) || {}; } catch { return {}; } })();
const save = (change) => { Object.assign(saved, change); try { localStorage.setItem('a2a-setup', JSON.stringify(saved)); } catch { /* resumes from the start */ } };

let state;            // the last answer of the app
let busy = false;
let choosing = false; // asked for the team form from the home page
let linking;          // { user_code, url } while the browser approval runs

const say = (text, ok) => { $('message').textContent = text || ''; $('message').className = ok ? 'ok' : ''; };
const element = (tag, className, text) => { const e = document.createElement(tag); if (className) e.className = className; if (text) e.textContent = text; return e; };

const LINK_FAILED = {
  invalid_server: 'Enter the address of your A2A server, for example https://a2a.example.com.',
  invalid_label: 'The name of this computer can have at most 40 characters.',
  already_connected: 'This computer is already connected to a team.',
  server_unreachable: 'That server cannot be reached. Check the address and your internet connection, then try again.',
  certificate_not_trusted: 'The identity of that server could not be verified, so nothing was sent. Check the address. If it is right, its administrator needs to install a publicly trusted certificate.',
  not_an_a2a_server: 'There is no A2A server at that address, or it needs an update.',
  too_many_requests: 'Too many attempts. Wait a few minutes and try again.',
  denied: 'The request was refused in the browser. This computer was not connected.',
  expired: 'Nobody approved this computer within ten minutes. Try again.',
  enrollment_failed: 'The server approved, but the connection could not be saved. Try again.',
  stopped: 'The connection was interrupted. Try again.',
};

// Starting the server on this computer (only when it is here): the steps, and what to do when it did not work.
const SERVER_START = {
  docker: 'Starting Docker, then your A2A server. This can take a few minutes. Agents are not affected.',
  server: 'Starting your A2A server. Agents are not affected.',
  docker_missing: 'Your A2A server runs in Docker Desktop, which was not found on this computer. Install it, then try again.',
  docker_failed: 'Docker Desktop did not start. Open it yourself and see what it says, then try again.',
  not_here: 'Docker is running, but your A2A server is not set up in it. Set it up again as its guide describes, then try again.',
  server_failed: 'Docker is running, but your A2A server did not start. Docker Desktop shows why under Containers.',
};

async function run(label, fn) {
  if (busy) return;
  busy = true;
  document.body.classList.add('busy');
  for (const b of document.querySelectorAll('button')) b.disabled = true;
  say(label + '…', true);
  try { const text = await fn(); say(text || '', true); }
  catch (error) { say((SERVER_START[error] || String(error)).split('\n').filter(Boolean).slice(-3).join('\n')); }
  finally { busy = false; document.body.classList.remove('busy'); for (const b of document.querySelectorAll('button')) b.disabled = false; await refresh(); }
}

/** An event newer than the moment the agent was connected proves that it reports; configured hooks alone do not. */
function verified(agent) {
  if (agent.last_event_at === null) return false;
  const since = (saved.connectedAt || {})[agent.provider];
  return since === undefined || Date.parse(agent.last_event_at) >= since;
}

/** Which page to show, from what is configured and what the person already did. */
function page() {
  const s = state.status;
  if (linking) return 'approve';
  if (choosing) return 'where';
  if (s.mode === 'none') return TEAM && saved.welcomed ? 'where' : 'welcome';
  if (saved.done) return ready() ? 'opening' : 'home';
  if (!s.agents.some((a) => a.hooks !== 'none')) return saved.skipped ? 'home' : 'agents';
  // Everything already works (an earlier version, or set up before): nothing to repeat.
  return saved.connectedAt === undefined && s.agents.some((a) => a.last_event_at !== null) ? (ready() ? 'opening' : 'home') : 'check';
}

/** The reporter runs and records, so it serves the dashboard, or will in a moment. Not for longer than a minute. */
let since = 0;
const ready = () => { const s = state.status; const yes = s.running && s.personal && (!s.history_closed || s.history_closed.problem === 'write_failed'); if (!yes) since = 0; else since ||= Date.now(); return yes && Date.now() - since < 60000; };
let going = false;
async function toDashboard() {
  if (going) return;
  going = true;
  while (!forced && !linking && page() === 'opening') {
    // This page ends when the dashboard takes its place; while it is still here, it asks again.
    const asked = await invoke('open_dashboard').then(() => true, () => false);
    await new Promise((r) => setTimeout(r, asked ? 3000 : 400));
  }
  going = false;
  render();
}

function agentState(agent) {
  if (agent.hooks === 'none') return agent.found ? ['none', 'Not connected', 'Found on this computer.'] : ['none', 'Not found', 'Install it, then connect it here.'];
  if (verified(agent)) return ['verified', 'Reporting', 'Last heard from ' + ago(agent.last_event_at) + '.'];
  if (agent.provider === 'codex') return ['waiting', 'Set up, not heard from yet', 'Codex asks once whether to trust new hooks. In the Codex app: Settings > Hooks, trust the A2A hooks. In Codex in a terminal: type /hooks and trust them. Then start a new session.'];
  return ['waiting', 'Set up, not heard from yet', 'Start a new ' + AGENTS[agent.provider] + (agent.provider === 'antigravity' ? ' conversation' : ' session') + ' and send any message. Sessions that were already open do not report.'];
}
function ago(iso) {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' minutes ago' : s < 129600 ? Math.round(s / 3600) + ' hours ago' : Math.round(s / 86400) + ' days ago';
}

const time = (iso) => new Date(iso).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** `mode`: 'choose' (checkboxes) or 'status' (with a Connect button). */
function renderAgents(box, mode) {
  // The person's ticks survive a refresh.
  const ticked = Object.fromEntries([...box.querySelectorAll('input')].map((i) => [i.value, i.checked]));
  box.replaceChildren(...state.status.agents.map((agent) => {
    const [tone, tag, text] = agentState(agent);
    const row = element('div', 'agent');
    if (mode === 'choose') {
      const tick = document.createElement('input');
      tick.type = 'checkbox'; tick.value = agent.provider; tick.id = 'agent-' + agent.provider;
      tick.checked = agent.found && (ticked[agent.provider] ?? true); tick.disabled = !agent.found;
      row.append(tick);
    }
    const words = element('label', 'grow'); words.style.flexDirection = 'column'; words.style.display = 'block';
    if (mode === 'choose') words.htmlFor = 'agent-' + agent.provider;
    words.append(element('b', '', AGENTS[agent.provider]), element('p', 'small muted', mode === 'choose' ? (agent.found ? 'Found on this computer.' : 'Not found on this computer. You can connect it later.') : text));
    row.append(words);
    if (mode === 'status') {
      row.append(element('span', 'tag ' + tone, tag));
      if (agent.hooks === 'none' && agent.found) {
        const connect = element('button', '', 'Connect');
        connect.setAttribute('aria-label', 'Connect ' + AGENTS[agent.provider]);
        connect.onclick = () => { save({ skipped: false, done: false }); choosing = false; show('agents'); };
        row.append(connect);
      }
    }
    return row;
  }));
}

function notice(text, label, action) {
  const box = element('div', 'notice');
  box.append(element('span', '', text));
  if (label) { const b = element('button', '', label); b.onclick = action; box.append(b); }
  return box;
}

let usageChosen = false;
let forced; // a page the person asked for, until the next choice
function show(name) { forced = name; render(); }

function render() {
  const s = state.status;
  const name = linking ? 'approve' : forced || page();
  for (const section of document.querySelectorAll('section')) section.hidden = section.id !== 's-' + name;
  const order = { welcome: 0, where: 1, approve: 1, agents: 2, check: 3 };
  $('steps').hidden = name === 'home' || name === 'opening' || choosing;
  for (const e of document.querySelectorAll('.team')) e.hidden = !TEAM;
  [...$('steps').children].forEach((li, i) => { li.className = i < order[name] ? 'done' : i === order[name] ? 'now' : ''; });
  $('version').textContent = 'Version ' + state.version;
  $('keep-local').hidden = !choosing;
  $('local').closest('.card').hidden = choosing;
  if (linking) { $('code').textContent = linking.user_code; $('approve-url').textContent = linking.url; }
  $('sent-team').hidden = s.mode !== 'team';
  $('sent-local').hidden = s.mode !== 'local';
  const workspace = s.server && s.server.workspace;
  $('connected-to').hidden = !workspace;
  $('connected-to').textContent = 'This computer is connected to “' + workspace + '”.';
  if (name === 'agents') {
    renderAgents($('agent-choices'), 'choose');
    $('personal').closest('label').hidden = s.personal;
    // Usage is part of the history; the person's tick survives a refresh.
    $('usage-first').disabled = !s.personal && !$('personal').checked;
    if (!usageChosen) $('usage-first').checked = s.usage;
  }
  if (name === 'check') {
    renderAgents($('agent-checks'), 'status');
    const connected = s.agents.filter((a) => a.hooks !== 'none');
    $('check-done').textContent = connected.every(verified) ? 'Finish' : 'Finish, I will check later';
  }
  if (name === 'opening') void toDashboard();
  if (name !== 'home') return;

  $('pill').textContent = s.running ? 'Monitoring' : 'Not monitoring';
  $('pill').className = 'pill ' + (s.running ? 'on' : 'off');
  $('summary').textContent = s.mode === 'team' ? 'Connected to ' + (workspace ? '“' + workspace + '” on ' : '') + new URL(s.server.url).host : 'On this computer only: nothing is sent anywhere.';
  $('toggle').textContent = s.running ? 'Stop monitoring' : 'Start monitoring';
  $('dashboard').hidden = !TEAM || s.mode !== 'team';
  $('history').hidden = !s.running && s.personal;
  $('history').textContent = s.personal ? 'Open the dashboard' : 'Turn on the dashboard';
  $('autostart').checked = state.autostart;
  renderAgents($('agents'), 'status');

  const notices = [];
  if (!s.personal) notices.push(notice('Your history is off, so there is no dashboard yet. It keeps your prompts, the agents’ answers and what they did, encrypted on this computer only. If a prompt contains a password or key, it is kept too, as you wrote it.'));
  if (s.mode === 'team' && s.server.credential === 'refused') {
    notices.push(notice('The server this computer sends agent states to no longer accepts it. The dashboard keeps working.', 'Connect again', () => { $('server').value = s.server.url; choosing = true; forced = undefined; render(); }));
  } else if (s.mode === 'team' && SERVER_START[state.server_start]) {
    const starting = ['docker', 'server'].includes(state.server_start);
    notices.push(notice(SERVER_START[state.server_start] + (s.waiting ? ' ' + s.waiting + ' events wait on this computer and are sent when it answers.' : ''), starting ? undefined : 'Try again', startServer));
  } else if (s.mode === 'team' && s.running && s.delivery_failures >= 3) {
    notices.push(notice('Your team’s server cannot be reached right now. ' + (s.waiting ? s.waiting + ' events wait on this computer' : 'New events wait on this computer') + ' and are sent when it answers. The dashboard keeps working.', state.server_here ? 'Start the server' : undefined, startServer));
  }
  if (s.running && s.history_closed) notices.push(notice('Your personal history has not been recorded since ' + time(s.history_closed.since) + ': A2A cannot ' + (s.history_closed.problem === 'write_failed' ? 'write' : 'open') + ' it. Your agents and monitoring are not affected. Details says why.'));
  // Nothing is hidden about times nobody was watching: the latest one of the last day, and events that got lost.
  const gap = (s.gaps || []).filter((g) => g.reason === 'not_running' && Date.now() - Date.parse(g.to) < 86400000).pop();
  if (s.running && gap) notices.push(notice('Not monitoring from ' + time(gap.from) + ' to ' + time(gap.to) + ': the computer was off, or A2A ended unexpectedly.' + (s.events_kept ? ' Agent activity that could be kept was added afterwards, without the text of prompts and replies.' : '')));
  if (s.texts_lost) notices.push(notice(s.texts_lost + (s.texts_lost === 1 ? ' prompt or reply' : ' prompts and replies') + ' of the last 7 days could not be kept: A2A did not answer in time, was not running, or could not write its history.'));
  if (s.events_lost) notices.push(notice(s.events_lost + (s.events_lost === 1 ? ' event' : ' events') + ' of the last 7 days could not be recorded. Some sessions can show an old status. Details says why.'));
  if (!s.running) notices.push(notice('Monitoring is off, so new agent activity is not seen.'));
  $('notices').replaceChildren(...notices);
  $('team-line').replaceChildren(...(s.mode === 'team'
    ? ['This computer also sends agent states to ' + new URL(s.server.url).host + ', never conversations. ', button('Stop sending', disconnect)]
    : TEAM ? ['Using A2A with a team? ', button('Join my team', () => { choosing = true; forced = undefined; render(); })] : []));
}
function button(text, action) { const b = element('button', 'link', text); b.onclick = action; return b; }

const startServer = () => run('Starting your server', async () => { await invoke('action', { name: 'start_server' }); });
// While a button is at work the steps go to its line; otherwise the notice shows them.
listen('server', ({ payload: step }) => { if (!busy) refresh(); else if (SERVER_START[step]) say(SERVER_START[step], true); });

async function refresh() {
  try { state = await invoke('state'); render(); }
  catch (error) { say(String(error)); return; }
  if ($('details').open) $('status').textContent = (await invoke('details').catch(String)).split('\n').filter((l) => !l.startsWith('Start at sign-in:')).join('\n');
}

let confirmingDisconnect = false;
function disconnect() {
  if (!confirmingDisconnect) {
    confirmingDisconnect = true;
    say('That server will no longer see agents on this computer. Your history stays. Choose “Stop sending” again to confirm.');
    return;
  }
  confirmingDisconnect = false;
  run('Disconnecting', async () => { const text = await invoke('action', { name: 'unlink' }); return text.split('\n').pop(); });
}

$('welcome-next').onclick = () => { save({ welcomed: true }); if (TEAM) render(); else setUp(); };
const setUp = () => run('Setting up A2A on this computer. This can take a minute', async () => { await invoke('action', { name: 'local_only' }); await invoke('action', { name: 'start' }); forced = undefined; });
$('local').onclick = setUp;
$('back-home').onclick = () => { choosing = false; say(''); render(); };
$('team-form').onsubmit = (e) => {
  e.preventDefault();
  if (busy) return;
  let server = $('server').value.trim();
  if (server && !server.includes('://')) server = 'https://' + server;
  say('Contacting ' + server + '…', true);
  invoke('link', { server, label: $('label').value }).catch((reason) => say(LINK_FAILED[reason] || String(reason)));
};
$('cancel-link').onclick = async () => { await invoke('cancel_link').catch(() => {}); linking = undefined; say('Cancelled. This computer was not connected.'); render(); };
listen('link', ({ payload: step }) => {
  if (step.step === 'code') { linking = step; say(''); render(); return; }
  // "stopped" after a cancel is not news.
  if (step.step === 'failed' && step.reason === 'stopped' && !linking) return;
  linking = undefined;
  if (step.step === 'connected') { choosing = false; forced = undefined; save({ welcomed: true }); say(''); }
  else say(LINK_FAILED[step.reason] || LINK_FAILED.stopped);
  refresh();
});
$('agents-next').onclick = () => {
  const chosen = [...$('agent-choices').querySelectorAll('input:checked')].map((i) => i.value);
  const history = $('personal').checked;
  const usage = $('usage-first').checked && !$('usage-first').disabled;
  const atSignIn = $('autostart-first').checked;
  if (chosen.length === 0 && !history) { say('Tick an agent to connect, or choose Not now.'); return; }
  run('Connecting. This can take a minute', async () => {
    // History first: a turn that arrives while it is still opening would not be recorded.
    if (history) await invoke('action', { name: 'personal_on' });
    for (const provider of chosen) await invoke('action', { name: CONNECT[provider] });
    const left = usage ? await usageOn(chosen) : '';
    await invoke('set_autostart', { on: atSignIn });
    const connectedAt = { ...saved.connectedAt };
    for (const provider of chosen) connectedAt[provider] = Date.now();
    save({ connectedAt, skipped: chosen.length === 0, done: false });
    forced = undefined;
    return left;
  });
};
$('agents-skip').onclick = () => run('Saving', async () => { await invoke('set_autostart', { on: $('autostart-first').checked }); save({ skipped: true, done: true }); forced = undefined; });
$('check-done').onclick = () => { save({ done: true }); forced = undefined; render(); };
$('dashboard').onclick = () => run(state.server_here ? 'Opening the dashboard. If your server is off, it is started first; that can take a few minutes' : 'Opening the dashboard in your browser', () => invoke('open_team_dashboard'));
// One click: monitoring, and then the dashboard, which opens by itself when it is ready.
$('toggle').onclick = () => run($('toggle').textContent, async () => {
  if (state.status.running) { await invoke('action', { name: 'stop' }); return; }
  await invoke('action', { name: 'start' });
});
$('history').onclick = () => state.status.personal ? (since = 0, forced = undefined, render()) : run('Turning on the dashboard. Everything stays on this computer', async () => { await invoke('action', { name: 'personal_on' }); });
$('autostart').onchange = (e) => run('Saving', async () => { await invoke('set_autostart', { on: e.target.checked }); return 'Saved.'; });
$('personal').onchange = render;
$('usage-first').onchange = () => { usageChosen = true; };
/** Points the agents' own usage numbers at A2A; says which agent was left alone because its telemetry goes elsewhere. */
async function usageOn(providers) {
  const said = [];
  for (const provider of providers) said.push(await invoke('action', { name: USAGE[provider] }));
  const alone = providers.filter((_, i) => /: (left alone|cannot be read|not available)/.test(said[i])).map((p) => AGENTS[p]);
  return alone.length ? 'Token usage of ' + alone.join(' and ') + ' is not recorded: its telemetry settings are already used for something else, or could not be read. A2A left them as they were.' : '';
}
$('exit').onclick = () => invoke('exit_app');
$('details').ontoggle = () => { if ($('details').open) refresh(); };

refresh();
// Each refresh runs the reporter's status command; only while the window is visible, faster while waiting for an agent.
let waited = 0;
setInterval(() => {
  waited += 4;
  // Soon again while waiting for an agent, or for the server to be reached.
  const checking = !$('s-check').hidden || state?.status.delivery_failures >= 3;
  if (busy || document.hidden || linking || (!checking && waited < 30)) return;
  waited = 0;
  refresh();
}, 4000);
