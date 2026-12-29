/** Devices and connections (D-094): the agents on this computer, their token usage, and the services the person connected. */

import { ago, api, button, checkbox, dialog, el, facts, NAME, page, plural, view, when } from './dom.js';
import { mark } from './conversations.js';
import { githubView } from './github.js';
import { act, ask, inApp } from './native.js';
import { notificationsView } from './notifications.js';

const SHORT: Record<string, string> = { 'claude-code': 'claude', codex: 'codex', antigravity: 'antigravity' };
export const APP_ONLY = 'Open the A2A app to change this: from the Start menu, or its icon beside the clock.';

/** One change by the app, said beside the button while it runs. `box`: cannot be ticked again meanwhile, and goes back if it failed. */
export function changer(note: HTMLElement, after: () => unknown) {
  return async (doing: string, work: () => Promise<string | void>, box?: HTMLInputElement) => {
    if (box) box.disabled = true;
    note.className = 'muted small'; note.textContent = doing + '…';
    try {
      const said = await work();
      if (note.isConnected) await after(); // else the person went to another page meanwhile
      if (said) alert(said);
    } catch (e) { if (box) { box.disabled = false; box.checked = !box.checked; } note.className = 'error small'; note.textContent = String((e as any)?.message ?? e).split('\n').filter(Boolean).slice(-2).join(' '); }
  };
}

/** Points the agents' own usage numbers at A2A; says which agent was left alone because its telemetry goes elsewhere. */
export async function usageOn(providers: string[]) {
  const alone: string[] = [];
  for (const p of providers) if (/: (left alone|cannot be read|not available)/.test(await act('usage_' + SHORT[p]))) alone.push(NAME[p]);
  return alone.length ? 'Token usage of ' + alone.join(' and ') + ' is not recorded: its telemetry settings are already used for something else, or could not be read. A2A left them as they were.' : providers.includes('antigravity') ? 'Close Antigravity completely and open it again, so that it reports token usage.' : undefined;
}

function stateOf(a): [string, string, string] {
  if (a.hooks === 'none') return a.found ? ['', 'Not connected', 'Found on this computer.'] : ['', 'Not found', 'Install it, then connect it here.'];
  if (a.last_event_at) return ['good', 'Reporting', 'Last heard from ' + ago(a.last_event_at) + '.'];
  return ['wait', 'Set up, not heard from yet', a.provider === 'codex' ? 'Codex asks once whether to trust new hooks. In the Codex app: Settings > Hooks, trust the A2A hooks. In Codex in a terminal: type /hooks and trust them. Then start a new session.' : 'Start a new ' + NAME[a.provider] + (a.provider === 'antigravity' ? ' conversation' : ' session') + ' and send any message. Sessions that were already open do not report.'];
}

export async function devicesView() {
  mark(null); const here = view('devices', devicesView);
  const [s, app, gh, hooks] = await Promise.all([api('/api/status'), inApp ? ask('state').catch(() => null) : null, api('/api/github').catch(() => null), api('/api/webhooks').catch(() => null)]);
  if (!here()) return;
  const { panel } = page('Devices and connections');
  const note = el('p', 'muted small'); note.setAttribute('role', 'status');
  const change = changer(note, devicesView);
  const agents = app ? app.status.agents : Object.keys(NAME).map((provider) => ({ provider, found: true, hooks: s.last_event_at[provider] ? 'set' : 'unknown', last_event_at: s.last_event_at[provider] }));

  const connect = (a) => {
    const usage = app.status.usage;
    const list = el('ul'); for (const t of ['A2A adds its hooks to the settings of ' + NAME[a.provider] + '. Your other settings stay, and uninstalling A2A removes the hooks.', 'The agent then tells A2A when a session starts, works, waits for permission, finishes or fails, and what kind of work it was. Your prompts and its answers are kept in your encrypted history on this computer.', ...(a.provider === 'antigravity' ? ['Antigravity does not tell A2A its replies, permission requests or when a session closes, so those stay empty for it.'] : []), ...(usage ? ['You record token usage, so its telemetry settings also get an address on this computer.' + (a.provider === 'antigravity' ? ' For Antigravity these are environment variables of your Windows account.' : '')] : [])]) list.append(el('li', null, t));
    const d = dialog('Connect ' + NAME[a.provider], list, button('Agree and connect', () => { d.close(); return change('Connecting ' + NAME[a.provider], async () => { await act('connect_' + SHORT[a.provider]); return usage ? usageOn([a.provider]) : undefined; }); }, 'primary'));
  };
  const rows = el('div');
  for (const a of agents) {
    const [tone, tag, text] = stateOf(a); const row = el('div', 'folder'); const words = el('span'); words.append(el('strong', null, NAME[a.provider]), el('span', 'muted small line', text));
    row.append(words, el('span', 'tag ' + tone, tag)); if (app && a.hooks === 'none' && a.found) row.append(button('Connect', () => connect(a))); rows.append(row);
  }
  panel('Agents on this computer', rows, note, ...(app ? [] : [el('p', 'muted small', APP_ONLY)]));

  const connected = agents.filter((a) => a.hooks !== 'none').map((a) => a.provider);
  if (app) {
    const usage = checkbox('Record token usage of the connected agents', app.status.usage); usage.box.disabled = !connected.length && !app.status.usage;
    usage.box.onchange = () => change('Saving', async () => (usage.box.checked ? usageOn(connected) : void (await act('usage_off'))), usage.box);
    panel('Token usage', usage.row, el('p', 'muted small', 'Adds an address on this computer to the agents’ own telemetry settings. A2A keeps the numbers, the model and the time, not the text. It starts with each agent’s next new session.'));
  }

  const link = (name: string, text: string, open: () => unknown) => { const row = el('div', 'folder'); const words = el('span'); words.append(el('strong', null, name), el('span', 'muted small line', text)); row.append(words, button('Open', open)); return row; };
  const repos = gh ? gh.status.repos.length : 0; const channels = hooks?.channels?.length ?? 0;
  const services = el('div'); services.append(
    link('GitHub', repos ? plural(repos, 'repository', 'repositories') + (gh.status.login ? ', connected as ' + gh.status.login : ', public only') + '. Read-only.' : 'Not connected. Shows pull requests, issues and CI runs beside your sessions. Read-only.', () => githubView()),
    link('Slack, Discord and other services', channels ? plural(channels, 'destination') + ' for notifications.' : 'None. Sends the notifications you choose elsewhere, never conversation text.', notificationsView));
  panel('Connected services', services);

  if (app) panel('This computer', facts([['Monitoring', app.status.running ? 'On' : 'Off'], ['Your data', app.status.mode === 'team' ? 'Conversations and token usage stay on this computer. Agent states also go to your server ' + new URL(app.status.server.url).host + ' (see Settings).' : 'Everything stays on this computer. Nothing is sent anywhere.'], ...missed(app.status)]));
}

/** Times and events A2A missed: said here, not hidden. */
export function missed(s): [string, string][] {
  const gap = (s.gaps || []).filter((g) => g.reason === 'not_running' && Date.now() - Date.parse(g.to) < 86_400_000).pop();
  return [
    ...(s.history_closed ? [['Not recording since', when(s.history_closed.since) + (s.history_closed.problem === 'write_failed' ? ': A2A cannot write your history (the disk is full, or another program holds the file). It keeps trying.' : ': A2A cannot open your history. Settings, Details says why.')] as [string, string]] : []),
    ...(gap ? [['Last gap', when(gap.from) + ' to ' + when(gap.to) + ': the computer was off, or A2A was not running.'] as [string, string]] : []),
    ...(s.texts_lost ? [['Texts not kept', plural(s.texts_lost, 'prompt or reply', 'prompts and replies') + ' of the last 7 days: A2A did not answer in time, was not running, or could not write its history.'] as [string, string]] : []),
    ...(s.events_lost ? [['Not recorded', plural(s.events_lost, 'event') + ' of the last 7 days. Some sessions can show an old state.'] as [string, string]] : []),
  ];
}
