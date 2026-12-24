'use strict';
// The status window. It only calls the app's fixed commands; it never sees conversation content.
const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);
const say = (text, ok) => { $('message').textContent = text || ''; $('message').className = ok ? 'ok' : ''; };
let busy = false;
let joining = false; // a local-only user asked for the team form

async function run(label, fn) {
  if (busy) return;
  busy = true;
  for (const b of document.querySelectorAll('button')) b.disabled = true;
  say(label + '…', true);
  try { const text = await fn(); say(text ? lastLines(text) : 'Done.', true); }
  catch (error) { say(lastLines(String(error))); }
  finally { busy = false; for (const b of document.querySelectorAll('button')) b.disabled = false; await refresh(); }
}
const lastLines = (text) => text.split('\n').filter(Boolean).slice(-3).join('\n');
// Plain words after connecting; the command-line details stay under Details.
const CONNECTED = 'Agents connected. Claude Code reports to A2A from its next session. Codex asks you once to trust A2A\'s hooks (Codex app: Settings > Hooks; Codex CLI: /hooks).';

// After a reinstall the hooks are gone (uninstalling removes them): say so instead of looking fine.
const notConnected = (status) => /: not installed/.test(status) && !/: installed/.test(status);

function summary(status) {
  if (notConnected(status)) return 'Your agents are not connected: click "Connect agents found here".';
  if (/Local-only use: on/.test(status)) return 'On this computer only: nothing is sent anywhere.';
  const server = (status.split('\n').find((l) => l.startsWith('Server:')) || '').replace('Server: ', '');
  return server ? 'Team server: ' + server.split(';')[0] : '';
}

async function refresh() {
  let s;
  try { s = await invoke('state'); } catch (error) { say(String(error)); return; }
  $('version').textContent = 'Version ' + s.version;
  $('welcome').hidden = s.configured && !joining;
  $('home').hidden = !$('welcome').hidden;
  $('join-later').hidden = !/Local-only use: on/.test(s.status);
  $('pill').textContent = s.running ? 'Monitoring' : 'Not monitoring';
  $('pill').className = 'pill ' + (s.running ? 'on' : 'off');
  $('summary').textContent = summary(s.status);
  $('toggle').textContent = s.running ? 'Stop monitoring' : 'Start monitoring';
  $('autostart').checked = s.autostart;
  $('status').textContent = s.status.split('\n').filter((l) => !l.startsWith('Start at sign-in:')).join('\n');
}

$('local').onclick = () => run('Setting up A2A on this computer. This can take a minute', async () => {
  await invoke('action', { name: 'local_only' });
  await invoke('set_autostart', { on: $('autostart-first').checked });
  joining = false;
  return CONNECTED;
});
$('show-join').onclick = () => { joining = true; refresh(); };
$('join').onclick = () => run('Joining your team. This can take a minute', async () => {
  await invoke('join_team', { server: $('server').value, code: $('code').value });
  await invoke('action', { name: 'personal_on' });
  await invoke('set_autostart', { on: $('autostart-first').checked });
  joining = false;
  return 'Joined. ' + CONNECTED;
});
$('toggle').onclick = () => run($('toggle').textContent, () => invoke('action', { name: $('toggle').textContent.startsWith('Stop') ? 'stop' : 'start' }));
$('connect').onclick = () => run('Connecting agents', async () => { await invoke('action', { name: 'connect' }); return CONNECTED; });
$('history').onclick = () => run('Opening personal history', () => invoke('open_history'));
$('autostart').onchange = (e) => run('Saving', async () => { await invoke('set_autostart', { on: e.target.checked }); return 'Saved.'; });
$('exit').onclick = () => invoke('exit_app');
refresh();
// Each refresh runs the reporter's status command; only while the window is visible, every 30 s.
setInterval(() => { if (!busy && !document.hidden) refresh(); }, 30000);
