/** Destinations for notifications and reports (D-081): Slack, Discord or another service. Addresses go in and never come back. */

import { ago, api, button, checkbox, dialog, el, field, json, select } from './dom.js';

const SERVICE: Record<string, string> = { slack: 'Slack', discord: 'Discord', other: 'Another service' };
const HINT: Record<string, string> = { slack: 'In Slack: your app’s settings, Incoming Webhooks, Add New Webhook. The address starts with https://hooks.slack.com/services/.', discord: 'In Discord: the channel’s settings, Integrations, Webhooks. The address starts with https://discord.com/api/webhooks/.', other: 'Any public https:// address that takes JSON. A2A signs each message with a key you get once. Addresses on this computer or a private network are refused.' };
const KIND: Record<string, string> = { approval: 'Waiting for approval', failure: 'Failures', finished: 'Finished its turn', stalled: 'No activity', budget: 'Budgets', server_lost: 'Server lost', server_back: 'Server back' };
export const OUTCOME: Record<string, string> = { sent: 'sent', refused: 'the service refused the message', gone: 'the service no longer knows this address; paused', limited: 'the service asked to slow down', unreachable: 'the service could not be reached', private_address: 'the address leads to a private network, so nothing was sent' };

function choices(channel?) {
  const kinds = Object.entries(KIND).map(([id, label]) => ({ id, ...checkbox(label, channel ? channel.kinds.includes(id) : id === 'approval' || id === 'failure') }));
  const names = checkbox('Include project names', channel ? channel.project_names : false);
  const box = el('div', 'opts'); box.append(...kinds.map((k) => k.row));
  return { box, names, value: () => ({ kinds: kinds.filter((k) => k.box.checked).map((k) => k.id), project_names: names.box.checked }) };
}

function openAdd(done: () => unknown) {
  const service = select(Object.entries(SERVICE), 'slack'); const name = el('input'); name.maxLength = 40; name.placeholder = 'For example: my alerts';
  const url = el('input'); url.type = 'password'; url.autocomplete = 'off'; url.spellcheck = false;
  const hint = el('p', 'muted small', HINT.slack); service.onchange = () => { hint.textContent = HINT[service.value]; };
  const what = choices(); const agreed = checkbox('Send these to this service. Everyone who can read there can read them.');
  const note = el('p', 'error small'); note.setAttribute('role', 'alert');
  const row = el('div', 'inline'); row.append(field('Service', service), field('Name', name));
  const add = button('Add', async () => {
    note.textContent = '';
    try {
      const { secret } = await api('/api/webhooks', json('POST', { service: service.value, name: name.value, url: url.value, agreed: agreed.box.checked, ...what.value() }));
      url.value = '';
      if (secret) { const key = el('input'); key.readOnly = true; key.value = secret; key.onclick = () => key.select(); const head = el('div', 'bar'); head.append(el('h2', null, 'Signing key')); d.replaceChildren(head, el('p', null, 'Keep this key where the service checks messages. It is shown only now.'), field('Key', key), el('p', 'muted small', 'X-A2A-Signature is sha256= and the HMAC-SHA256 of the X-A2A-Timestamp value, a dot and the body.'), button('Done', () => d.close())); }
      else d.close();
      await done();
    } catch (e: any) { note.textContent = e.message; }
  }, 'primary');
  const d = dialog('Add a destination', row, field('Address (kept encrypted, not shown again)', url), hint, el('h3', null, 'What to send'), what.box, what.names.row, el('p', 'muted small', 'Never conversation text, file names or commands.'), agreed.row, note, add);
}

function openEdit(channel, done: () => unknown) {
  const what = choices(channel); const note = el('p', 'error small'); note.setAttribute('role', 'alert');
  const d = dialog(channel.name, el('h3', null, 'What to send'), what.box, what.names.row, note, button('Save', async () => {
    try { await api('/api/webhooks/' + channel.id, json('PATCH', what.value())); d.close(); await done(); } catch (e: any) { note.textContent = e.message; }
  }, 'primary'));
}

/** The list, for the Notifications page. */
export async function destinations(on: boolean) {
  const box = el('div');
  const draw = async () => {
    const { channels } = await api('/api/webhooks');
    const rows = channels.map((c) => {
      const row = el('div', 'folder dest'); const state = el('span', c.last && c.last.outcome !== 'sent' ? 'warn small' : 'muted small', c.last ? 'Last: ' + OUTCOME[c.last.outcome] + ', ' + ago(c.last.at) : 'Nothing sent yet'); state.setAttribute('role', 'status');
      const text = el('div'); text.append(el('strong', null, c.name), el('div', 'muted small', [SERVICE[c.service] + (c.service === 'other' ? ' (' + c.host + ')' : ''), c.paused ? 'Paused' : c.kinds.map((k) => KIND[k]).join(', ') || 'Reports only', c.project_names ? 'with project names' : 'without project names'].join(' · ')), state);
      const remove = button('Remove', async () => { if (remove.textContent === 'Remove') { remove.textContent = 'Remove for good?'; return; } await api('/api/webhooks/' + c.id, { method: 'DELETE' }); await draw(); });
      const bar = el('div', 'bar'); bar.append(button('Test', async () => { state.className = 'muted small'; state.textContent = 'Sending a test…'; await api('/api/webhooks/' + c.id + '/test', json('POST', {})); await draw(); }), button('Change', () => openEdit(c, draw)), button(c.paused ? 'Resume' : 'Pause', async () => { await api('/api/webhooks/' + c.id, json('PATCH', { paused: !c.paused })); await draw(); }), remove);
      row.append(text, bar); return row;
    });
    box.replaceChildren(...rows, ...(channels.length ? [] : [el('p', 'muted', 'None. A2A sends nothing to other services unless you add one here.')]),
      ...(channels.length && !on ? [el('p', 'warn small', 'Notifications are off, so only tests and reports are sent.')] : []), button('Add a destination', () => openAdd(draw)));
  };
  await draw();
  return box;
}

/** "Send to…" for a report: one click names the destination, the next one sends exactly this kind of report. */
export async function sendReport(query: () => { period: string; date: string; project: string }, ready: () => string | undefined) {
  const { channels } = await api('/api/webhooks').catch(() => ({ channels: [] }));
  if (!channels.length) return undefined;
  const box = el('div', 'sendto'); const to = select(channels.map((c) => [c.id, c.name] as [string, string]), channels[0].id); to.setAttribute('aria-label', 'Send to');
  const note = el('span', 'muted small'); note.setAttribute('role', 'status'); let armed = false;
  const reset = () => { armed = false; go.textContent = 'Send…'; };
  const go = button('Send…', async () => {
    const problem = ready(); if (problem) { reset(); note.textContent = problem; return; }
    if (!armed) { armed = true; go.textContent = 'Send the report above to ' + to.selectedOptions[0].textContent + '?'; note.textContent = 'It names your projects, but no sessions and nothing you or an agent wrote.'; return; }
    reset(); note.textContent = 'Sending…';
    note.textContent = await api('/api/webhooks/' + to.value + '/report', json('POST', { ...query(), agreed: true })).then(({ outcome }) => 'Result: ' + OUTCOME[outcome] + '.', (e) => e.message);
  });
  to.onchange = reset; box.append(to, go, note);
  return { box, reset };
}
