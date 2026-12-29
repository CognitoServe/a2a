/** Settings (D-094): monitoring, recording, notifications, privacy. What only the app can change is asked of the app. */

import { api, button, checkbox, el, facts, page, view } from './dom.js';
import { deleteAll, lock, mark, status } from './conversations.js';
import { APP_ONLY, changer } from './devices.js';
import { act, ask, inApp } from './native.js';
import { notificationsView } from './notifications.js';

export async function settingsView() {
  mark(null); const here = view('settings', settingsView);
  const [s, app] = await Promise.all([api('/api/status'), inApp ? ask('state').catch(() => null) : null]);
  if (!here()) return;
  const { panel } = page('Settings');
  const note = el('p', 'muted small'); note.setAttribute('role', 'status');
  const change = changer(note, settingsView);

  if (app) {
    const signIn = checkbox('Start A2A when I sign in to Windows', app.autostart);
    signIn.box.onchange = () => change('Saving', async () => void (await ask('set_autostart', { on: signIn.box.checked })), signIn.box);
    const row = el('div', 'inline'); row.append(button('Stop monitoring', () => change('Stopping', async () => { await act('stop'); await ask('open_home'); })), button('Exit A2A', () => ask('exit_app')));
    panel('Monitoring', el('p', null, 'On. Closing this window keeps monitoring in the background (the A2A icon beside the clock). Stopping or exiting never affects your agents.'), signIn.row, row, note);
  } else panel('Monitoring', el('p', null, 'On.'), el('p', 'muted small', APP_ONLY));

  panel('Recording', facts([['History', s.problem ? 'Not saving: the disk is full, or another program holds the file. A2A keeps trying.' : s.recording ? 'Recording' : 'Paused: nothing is kept'], ['Kept', s.conversations + (s.conversations === 1 ? ' conversation, ' : ' conversations, ') + s.turns + (s.turns === 1 ? ' turn, ' : ' turns, ') + (s.bytes / 1_048_576).toFixed(1) + ' MB of ' + s.max_megabytes + ' MB'], ['For', s.retention_days + ' days, then deleted']]),
    button(s.recording ? 'Pause recording' : 'Resume recording', async () => { await api('/api/recording/' + (s.recording ? 'pause' : 'resume'), { method: 'POST' }); await status(); await settingsView(); }),
    el('p', 'muted small', 'Conversations from before recording was turned on are not here. A2A does not read the agents’ own transcript files.'));

  panel('Notifications', el('p', null, 'When an agent waits for you, finishes or fails. They never show conversation text.'), button('Notification settings', notificationsView));

  if (app && app.status.mode === 'team') {
    const host = new URL(app.status.server.url).host; const unlink = button('Stop sending to this server', () => { if (confirm('A2A will no longer send agent states to ' + host + '. Your history on this computer stays. To send again you have to connect this computer anew.')) void change('Disconnecting', async () => void (await act('unlink'))); });
    panel('Server', el('p', null, 'This computer also sends agent states to ' + host + ': which agent works, waits or failed, the kind of work, and names you gave to sessions, folders and this computer. Never prompts, answers, file names or token usage. Nothing on these pages needs the server.'), unlink);
  }

  panel('Privacy', el('p', null, 'Your prompts and the agents’ answers are encrypted on this computer with a key that only your Windows account can use. Token counts, times, and model and project names are not encrypted, but their folder is limited to your account. Prompts, answers and token usage are never sent to a server.'),
    el('p', 'muted small', inApp ? 'Lock hides these pages until you open them again.' : 'Anyone using this browser can open this page until you lock it. It locks by itself after 12 hours without use.'),
    (() => { const row = el('div', 'inline'); row.append(button('Lock now', lock), button('Delete all history', deleteAll, 'danger')); return row; })());

  if (app) { const more = el('details', 'task'); const text = el('pre'); more.append(el('summary', null, 'Details'), text); more.ontoggle = async () => { if (more.open) text.textContent = await ask('details').catch(String); }; const box = panel(null, more); box.replaceWith(more); more.after(el('p', 'muted small', 'A2A ' + app.version)); }
}
