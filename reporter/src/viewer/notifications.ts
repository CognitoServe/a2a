/** The notification centre (D-062, D-075): everything A2A told the person, what is new since they last looked, and the settings. */

import { api, button, el, json, NAME, page, table, view, when } from './dom.js';
import { mark, openAt } from './conversations.js';
import { setUnread } from './overview.js';
import { destinations } from './webhooks.js';

const KIND_LABEL: Record<string, string> = { approval: 'Waiting for approval (observed)', finished: 'Finished its turn, waiting for you (observed)', failure: 'Turn failed, or 3 tool failures in a row (observed)', stalled: 'No activity for a while (inferred)', server_lost: 'Cannot reach the A2A server (inferred after 3 failed tries)', server_back: 'Server reachable again (observed)', budget: 'A budget of yours is near or reached (observed)', not_recording: 'A2A cannot record your history (observed; also shown when notifications are off)' };
const KIND_SHORT: Record<string, string> = { approval: 'Approval', finished: 'Finished', failure: 'Failure', stalled: 'No activity', server_lost: 'Server', server_back: 'Server', budget: 'Budget', not_recording: 'Recording' };
const OUTCOME = { shown: 'shown', quiet_hours: 'quiet hours', failed: 'not shown' };

export async function notificationsView() {
  mark(null); const here = view('notify', notificationsView);
  const [data, { dashboard_url: server }] = await Promise.all([api('/api/notifications'), api('/api/status')]); if (!here()) return; const s = data.settings;
  const { box, panel } = page('Notifications');
  box.append(el('p', 'muted small', 'Notifications never show conversation text: only the agent, what happened and the project label you chose.'));

  const entries = [...data.history].reverse(); const fresh = entries.filter((e) => e.at > data.seen).length;
  const body = el('div');
  const draw = (kind: string) => {
    const rows = entries.filter((e) => !kind || KIND_SHORT[e.kind] === kind);
    body.replaceChildren(rows.length ? table(['When', 'About', 'Notification', 'Basis', 'Windows'], rows.map((e) => {
      const title = el('span', null, e.title); if (e.at > data.seen) title.prepend(el('span', 'new', 'New'));
      return { cells: [when(e.at), KIND_SHORT[e.kind] || e.kind, title, e.basis, OUTCOME[e.outcome] || e.outcome], onclick: e.session_ref ? () => openAt(e.session_ref) : undefined };
    }), 'wide') : el('p', 'muted', s.enabled ? 'No notifications yet.' : 'Notifications are off, so nothing is collected here. Turn them on below.'));
  };
  const filter = el('select'); filter.setAttribute('aria-label', 'Show');
  for (const [value, label] of [['', 'All notifications'], ...[...new Set(entries.map((e) => KIND_SHORT[e.kind] || e.kind))].map((k) => [k, k])]) { const o = el('option', null, label); o.value = value; filter.append(o); }
  filter.onchange = () => draw(filter.value);
  panel(fresh ? fresh + ' new since you last looked' : 'Nothing new since you last looked', ...(entries.length ? [filter] : []), body);
  draw('');
  if (fresh) await api('/api/seen', json('POST', {}));
  setUnread(0);

  const check = (label: string, value: boolean) => { const l = el('label', 'opt'); const c = el('input'); c.type = 'checkbox'; c.checked = value; l.append(c, el('span', null, label)); return [l, c]; };
  const [onL, onC] = check('Notifications on', s.enabled);
  const kinds: Record<string, any> = {}; const kb = el('div', 'opts'); for (const k of Object.keys(KIND_LABEL)) { const [l, c] = check(KIND_LABEL[k], s.kinds[k]); kinds[k] = c; if (server || !k.startsWith('server_')) kb.append(l); }
  const provs: Record<string, any> = {}; const pb = el('div', 'opts'); for (const p of Object.keys(NAME)) { const [l, c] = check(NAME[p], s.providers[p]); provs[p] = c; pb.append(l); }
  const num = (label: string, value: number, min: number, max: number) => { const l = el('label', 'opt'); const i = el('input', 'num'); i.type = 'number'; i.min = String(min); i.max = String(max); i.value = String(value); l.append(el('span', null, label), i); return [l, i]; };
  const [cdL, cd] = num('Same notification for a session at most every (minutes)', s.cooldown_minutes, 0, 1440);
  const [stL, st] = num('"No activity" after (minutes)', s.stall_minutes, 2, 1440);
  const time = (value, label: string) => { const i = el('input', 'num'); i.type = 'time'; i.value = value || ''; i.setAttribute('aria-label', label); return i; };
  const qf = time(s.quiet && s.quiet.from, 'Quiet hours from'); const qt = time(s.quiet && s.quiet.to, 'Quiet hours to');
  const ql = el('div', 'opt'); ql.append(el('span', null, 'Quiet hours (kept here, not shown by Windows), from'), qf, el('span', null, 'to'), qt);
  const note = el('span', 'muted small'); note.setAttribute('role', 'status');
  const checked = (map: Record<string, any>) => Object.fromEntries(Object.entries(map).map(([k, c]) => [k, c.checked]));
  const save = button('Save', async () => {
    const value = { enabled: onC.checked, kinds: checked(kinds), providers: checked(provs), cooldown_minutes: Number(cd.value), stall_minutes: Number(st.value), quiet: qf.value && qt.value ? { from: qf.value, to: qt.value } : null };
    note.textContent = await api('/api/notifications', json('PUT', value)).then(() => 'Saved. The reporter uses it at once.', () => 'Not saved: check the numbers (cooldown 0–1440, no activity 2–1440).');
  });
  panel('Slack, Discord and other services', el('p', 'muted small', 'Sends the notifications you choose elsewhere, for example to your phone. Agents, timing and quiet hours are those below.'), await destinations(s.enabled));
  panel('Settings', onL, el('h2', null, 'What to notify'), kb, el('h2', null, 'Agents'), pb, el('h2', null, 'Timing'), cdL, stL, ql, save, note);
}
