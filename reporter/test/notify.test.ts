/** Desktop notifications (D-062): decisions, timing, history and toast text. No real toast is shown. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createNotifier, DEFAULT_SETTINGS, inQuietHours, parseNotifySettings, toastXml, type HistoryEntry, type NotifySettings } from '../src/notify.js';

function harness(settings: Partial<NotifySettings> = {}) {
  let clock = new Date('2026-12-24T10:00:00');
  const shown: string[] = [];
  let history: HistoryEntry[] = [];
  const current: NotifySettings = { ...DEFAULT_SETTINGS, enabled: true, ...settings };
  const notifier = createNotifier({
    settings: () => current,
    show: async (xml) => {
      shown.push(xml);
      return true;
    },
    linkFor: (ref) => (ref === null ? undefined : `http://127.0.0.1:8796/#session=${ref}`),
    history: { read: () => history, write: (e) => (history = [...e]) },
    now: () => clock,
  });
  const flush = () => new Promise((r) => setTimeout(r, 10));
  return { notifier, shown, history: () => history, advance: (ms: number) => (clock = new Date(clock.getTime() + ms)), flush };
}
const REF = 'a'.repeat(64);

describe('notifications', () => {
  it('are off by default and parse settings strictly', () => {
    assert.equal(DEFAULT_SETTINGS.enabled, false);
    assert.equal(parseNotifySettings({ quiet: { from: '25:00', to: '07:00' } }), undefined);
    assert.deepEqual(parseNotifySettings({ enabled: true, kinds: { finished: false, bogus: true }, cooldown_minutes: -1, stall_minutes: 'x' }), {
      ...DEFAULT_SETTINGS,
      enabled: true,
      kinds: { ...DEFAULT_SETTINGS.kinds, finished: false },
    });
    assert.equal(parseNotifySettings('x'), undefined);
  });

  it('say that A2A cannot record even when notifications are off, once, unless that kind is off or the hours are quiet (D-092)', async () => {
    const off = harness({ enabled: false });
    off.notifier.recording(true);
    off.notifier.event({ provider: 'codex', sessionRef: REF, type: 'permission_request' });
    off.notifier.recording(false);
    off.notifier.recording(false);
    await off.flush();
    assert.equal(off.shown.length, 1);
    assert.match(off.shown[0] as string, /your personal history is not being recorded/);
    off.advance(10 * 60_000);
    off.notifier.recording(true);
    off.notifier.recording(false);
    await off.flush();
    assert.equal(off.shown.length, 2, 'again after it had worked in between');
    const unwanted = harness({ enabled: true, kinds: { ...DEFAULT_SETTINGS.kinds, not_recording: false } });
    unwanted.notifier.recording(false);
    const quiet = harness({ enabled: false, quiet: { from: '09:00', to: '11:00' } });
    quiet.notifier.recording(false);
    await quiet.flush();
    assert.deepEqual([unwanted.shown.length, quiet.shown.length, quiet.history().map((e) => e.outcome)], [0, 0, ['quiet_hours']]);
    assert.equal(parseNotifySettings({ kinds: { finished: false } })?.kinds.not_recording, true, 'settings saved before this kind existed');
  });

  it('quiet hours cross midnight', () => {
    const q = { from: '22:00', to: '07:00' };
    assert.equal(inQuietHours(q, new Date('2026-12-24T23:30:00')), true);
    assert.equal(inQuietHours(q, new Date('2026-12-24T06:59:00')), true);
    assert.equal(inQuietHours(q, new Date('2026-12-24T07:00:00')), false);
    assert.equal(inQuietHours({ from: '09:00', to: '17:00' }, new Date('2026-12-24T12:00:00')), true);
    assert.equal(inQuietHours(null, new Date()), false);
  });

  it('notify observed events once per cooldown, per session, honouring kind and agent switches', async () => {
    const h = harness({ kinds: { ...DEFAULT_SETTINGS.kinds, finished: false }, providers: { 'claude-code': true, codex: false, antigravity: true } });
    h.notifier.event({ provider: 'claude-code', sessionRef: REF, type: 'permission_request', project: 'Shop' });
    h.notifier.event({ provider: 'claude-code', sessionRef: REF, type: 'permission_request' });
    h.notifier.event({ provider: 'claude-code', sessionRef: REF, type: 'agent_stop' });
    h.notifier.event({ provider: 'codex', sessionRef: 'b'.repeat(64), type: 'permission_request' });
    await h.flush();
    assert.equal(h.shown.length, 1);
    assert.match(h.shown[0] as string, /Claude Code · Shop: waiting for your approval/);
    assert.match(h.shown[0] as string, /launch="http:\/\/127\.0\.0\.1:8796\/#session=a{64}"/);
    h.advance(3 * 60_000);
    h.notifier.event({ provider: 'claude-code', sessionRef: REF, type: 'permission_request' });
    await h.flush();
    assert.equal(h.shown.length, 2, 'after the cooldown');
    assert.deepEqual(h.history().map((e) => [e.kind, e.basis, e.outcome]), [['approval', 'observed', 'shown'], ['approval', 'observed', 'shown']]);
  });

  it('tell about two budgets at the same time, each once per cooldown', async () => {
    const h = harness({});
    for (const id of ['one', 'two', 'one']) h.notifier.budget({ id, title: `Budget ${id}`, body: 'x' });
    await h.flush();
    assert.deepEqual(h.history().map((e) => [e.kind, e.title]), [['budget', 'Budget one'], ['budget', 'Budget two']]);
  });

  it('infer a stall only while a tool runs without a turn end, once, and say it cannot tell why', async () => {
    const h = harness({ stall_minutes: 10 });
    h.notifier.event({ provider: 'codex', sessionRef: REF, type: 'tool_use_start' });
    h.advance(9 * 60_000);
    h.notifier.tick();
    h.advance(2 * 60_000);
    h.notifier.tick();
    h.notifier.tick();
    await h.flush();
    assert.equal(h.shown.length, 1);
    assert.match(h.shown[0] as string, /no activity for 10 min.*cannot tell/s);
    assert.equal(h.history()[0]?.basis, 'inferred');
    h.notifier.event({ provider: 'codex', sessionRef: 'c'.repeat(64), type: 'tool_use_start' });
    h.notifier.event({ provider: 'codex', sessionRef: 'c'.repeat(64), type: 'agent_stop' });
    h.advance(20 * 60_000);
    h.notifier.tick();
    await h.flush();
    assert.equal(h.shown.filter((x) => x.includes('no activity')).length, 1, 'a finished turn is not a stall');
  });

  it('reports 3 tool failures in a row when a tool start comes before each, as real hooks send them (BUG-05)', async () => {
    const h = harness();
    for (let n = 0; n < 3; n += 1) {
      h.notifier.event({ provider: 'claude-code', sessionRef: REF, type: 'tool_use_start' });
      h.notifier.event({ provider: 'claude-code', sessionRef: REF, type: 'tool_use_failure' });
    }
    await h.flush();
    assert.equal(h.shown.filter((x) => x.includes('repeated tool failures')).length, 1);
  });

  it('report repeated tool failures, server loss and return, and keep quiet hours in the history only', async () => {
    const h = harness({ quiet: { from: '09:00', to: '11:00' } });
    for (let n = 0; n < 4; n += 1) h.notifier.event({ provider: 'claude-code', sessionRef: REF, type: 'tool_use_failure' });
    h.notifier.delivery(1, true);
    h.notifier.delivery(3, true);
    h.notifier.delivery(5, true);
    h.notifier.delivery(0, true);
    await h.flush();
    assert.equal(h.shown.length, 0, 'quiet hours');
    assert.deepEqual(h.history().map((e) => [e.kind, e.outcome]), [['failure', 'quiet_hours'], ['server_lost', 'quiet_hours'], ['server_back', 'quiet_hours']]);
  });

  it('never queue more than a few toasts in a burst, and cap the history', async () => {
    const h = harness({ cooldown_minutes: 0 });
    for (let n = 0; n < 250; n += 1) h.notifier.event({ provider: 'claude-code', sessionRef: n.toString(16).padStart(64, '0'), type: 'agent_stop' });
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(h.shown.length <= 4, `${h.shown.length} shown`);
    assert.equal(h.history().length, 200);
  });

  it('escape toast text and allow only local or https dashboard links', () => {
    const xml = toastXml('<b>&"x"</b>', "it's", 'javascript:alert(1)');
    assert.ok(xml.includes('&lt;b&gt;&amp;&quot;x&quot;&lt;/b&gt;') && xml.includes('it&apos;s'));
    assert.ok(!xml.includes('launch='));
    assert.ok(toastXml('a', 'b', 'https://localhost:8443/').includes('launch="https://localhost:8443/"'));
    assert.ok(!toastXml('a', 'b', 'http://evil.example/').includes('launch='));
  });
});
