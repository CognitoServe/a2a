/**
 * Dashboard tests (Stages 4.1, 4.2): rendering, filtering, session selection, the loading, empty,
 * disconnected and error states, refreshing, reconnection, authorization errors and truncation, over the
 * synthetic fixtures with a fixed clock.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { App } from './App.tsx';
import type { ApiResult, SessionList, SessionStatus, SessionView, StatusApi } from './api/types.ts';
import { REFERENCE_TIME } from './fixtures/events.ts';
import { createFixtureApi, type FixtureData, type Scenario } from './fixtures/fixture-api.ts';
import responses from './fixtures/responses.json';
import { formatDuration, PROVIDER_LABEL, shortRef, STATUS_LABEL } from './format.ts';

const data = responses as FixtureData;
const NOW = Date.parse(REFERENCE_TIME);
const now = () => NOW;
const factory = (scenario: Scenario) => createFixtureApi({ scenario, now });
const count = (status: SessionStatus) => data.sessions.filter((s) => s.status === status).length;

function renderApp(options: { scenario?: Scenario; api?: StatusApi; refreshMs?: number } = {}) {
  return render(<App api={options.api ?? factory(options.scenario ?? 'fixtures')} now={now} tickMs={0} refreshMs={options.refreshMs ?? 0} initialView="history" />);
}

const cards = () => within(screen.getByRole('region', { name: 'Sessions list' })).queryAllByRole('button', { name: /^Session / });

afterEach(cleanup);

describe('people (team mode)', () => {
  const owned: StatusApi = {
    ...factory('fixtures'),
    listSessions: async () => ({ ok: true, data: { sessions: data.sessions.map((s, i) => ({ ...s, owner: i % 3 === 0 ? 'Ada' : 'Grace' })), next_cursor: null } }),
  };
  it('filters list and counters by person, and offers no person filter without owners', async () => {
    renderApp({ api: owned });
    const select = await screen.findByLabelText('Person');
    fireEvent.change(select, { target: { value: 'Ada' } });
    const adas = data.sessions.filter((_, i) => i % 3 === 0);
    expect(cards()).toHaveLength(adas.length);
    expect(screen.getByTestId('count-working').textContent).toBe(String(adas.filter((s) => s.status === 'working').length));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(cards()).toHaveLength(data.sessions.length);
    cleanup();
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    expect(screen.queryByLabelText('Person')).toBeNull();
  });
});

describe('repository and branch labels', () => {
  const sessions = data.sessions.map((s, i) => ({ ...s, repository: i % 3 === 0 ? 'Web shop' : i % 3 === 1 ? 'API' : null, branch: i % 3 === 0 ? 'fix/one' : null }));
  const labelled: StatusApi = {
    ...factory('fixtures'),
    listSessions: async () => ({ ok: true, data: { sessions, next_cursor: null } }),
    getSession: async (ref) => ({ ok: true, data: { session: sessions.find((s) => s.session_ref === ref) as (typeof sessions)[number] } }),
  };
  it('shows them on cards and details only where they exist, and filters list and counters', async () => {
    renderApp({ api: labelled });
    const select = await screen.findByLabelText('Repository');
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['All repositories', 'API', 'Web shop']);
    expect(cards()[0]?.textContent).toContain('Web shop');
    expect(cards()[0]?.textContent).toContain('This computer · fix/one');
    expect(cards()[1]?.textContent).toContain('API');
    expect(cards()[2]?.textContent).not.toMatch(/API|Web shop| · /);
    fireEvent.change(select, { target: { value: 'Web shop' } });
    const matching = sessions.filter((s) => s.repository === 'Web shop');
    expect(cards()).toHaveLength(matching.length);
    expect(screen.getByTestId('count-working').textContent).toBe(String(matching.filter((s) => s.status === 'working').length));
    fireEvent.click(cards()[0] as HTMLElement);
    expect((await screen.findByText('Branch')).parentElement?.textContent).toContain('fix/one');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(cards()).toHaveLength(sessions.length);
  });
});

describe('running sessions before ended ones', () => {
  it('lists running and waiting sessions first and the latest ten ended ones below, all on request', async () => {
    const base = data.sessions[0] as (typeof data.sessions)[number];
    const ref = (n: number) => n.toString(16).padStart(64, '0');
    const sessions = [
      { ...base, session_ref: ref(1), status: 'working' as const },
      { ...base, session_ref: ref(2), status: 'your_turn' as const },
      ...Array.from({ length: 12 }, (_, i) => ({ ...base, session_ref: ref(100 + i), status: 'ended' as const })),
    ];
    renderApp({ api: { ...factory('fixtures'), listSessions: async () => ({ ok: true, data: { sessions, next_cursor: null } }) } });
    const running = await screen.findByRole('list', { name: 'Running and waiting sessions' });
    expect(within(running).getAllByRole('button', { name: /^Session / })).toHaveLength(2);
    const ended = screen.getByRole('list', { name: 'Ended sessions' });
    expect(within(ended).getAllByRole('button', { name: /^Session / })).toHaveLength(10);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12 ended sessions' }));
    expect(within(ended).getAllByRole('button', { name: /^Session / })).toHaveLength(12);
  });
});

describe('no event for a long time', () => {
  it('says so under Working and Needs approval, never under other statuses, and keeps the status', async () => {
    const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
    const base = data.sessions[0] as (typeof data.sessions)[number];
    const sessions = [
      { ...base, session_ref: 'a'.repeat(64), status: 'working' as const, last_event_at: at(42) },
      { ...base, session_ref: 'b'.repeat(64), status: 'needs_approval' as const, last_event_at: at(11) },
      { ...base, session_ref: 'c'.repeat(64), status: 'working' as const, last_event_at: at(9) },
      { ...base, session_ref: 'd'.repeat(64), status: 'your_turn' as const, last_event_at: at(300) },
    ];
    renderApp({ api: { ...factory('fixtures'), listSessions: async () => ({ ok: true, data: { sessions, next_cursor: null } }) } });
    await waitFor(() => expect(cards()).toHaveLength(4));
    const texts = cards().map((c) => c.textContent ?? '');
    expect(texts[0]).toContain('No event for 42m 00s');
    expect(texts[0]).toContain('Working');
    expect(texts[0]).toContain('still working');
    expect(texts[1]).toContain('No event for 11m 00s: still waiting for approval');
    expect(texts[2]).not.toContain('No event for');
    expect(texts[3]).not.toContain('No event for');
  });
});

describe('rendering', () => {
  it('has no fixed minimum width, and stacks navigation above the content on narrow screens (BUG-07)', () => {
    const { container } = renderApp();
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).not.toMatch(/min-w-\[/);
    expect(root.className).toContain('flex-col');
    expect(root.className).toContain('md:flex-row');
  });

  it('shows the sidebar, the overview counters and every session card in API order', async () => {
    renderApp();
    expect(screen.getByRole('navigation', { name: 'Main' })).toHaveProperty('textContent', 'OverviewLive agentsActivity historyPersonal historyDevices and connectionsSettings');
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    for (const status of ['needs_approval', 'failed', 'lost_contact', 'your_turn', 'working', 'ended'] as const) {
      expect(screen.getByTestId(`count-${status}`).textContent).toBe(String(count(status)));
    }
    expect(screen.getByTestId('count-lost_contact').textContent).toBe('1');
    expect(cards().map((c) => c.getAttribute('aria-label'))).toEqual(data.sessions.map((s) => `Session ${shortRef(s.session_ref)}`));
    expect(screen.getByText(`${data.sessions.length} sessions`)).toBeTruthy();
  });

  it('shows each card’s status, elapsed time in status, provider and event count', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    for (const [i, session] of data.sessions.entries()) {
      const card = cards()[i] as HTMLElement;
      expect(card.textContent).toContain(STATUS_LABEL[session.status]);
      expect(card.textContent).toContain(`for ${formatDuration(NOW - Date.parse(session.status_since))}`);
      expect(card.textContent).toContain(PROVIDER_LABEL[session.provider]);
      expect(card.textContent).toContain(`${session.event_count} ${session.event_count === 1 ? 'event' : 'events'}`);
      expect(card.textContent?.includes('Start not observed')).toBe(session.start_missing);
    }
  });

  it('shows only what the API returned: no person, repository, branch or task', async () => {
    const { container } = renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    fireEvent.click(cards()[0] as HTMLElement);
    await screen.findByRole('list', { name: 'Event timeline' });
    // Navigation labels ("Personal history") are not session data.
    const navigation = container.querySelector('nav[aria-label="Main"]')?.textContent ?? '';
    // Nor is the owner's link to their own personal history viewer.
    const text = (container.textContent ?? '').replace(navigation, '').toLowerCase().replaceAll('(personal history)', '');
    for (const term of ['person', 'repository', 'branch', 'task:', 'prompt text', 'tool name', 'user name']) {
      expect(text.includes(term), term).toBe(false);
    }
  });
});

describe('filtering', () => {
  it('filters by status with the select and with the counters, and clears', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'working' } });
    expect(cards()).toHaveLength(count('working'));
    expect(cards().every((c) => c.textContent?.includes('Working'))).toBe(true);
    expect(screen.getByText(`${count('working')} sessions`)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Needs approval/ }));
    expect(cards()).toHaveLength(count('needs_approval'));
    expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('needs_approval');
    // Counters keep showing every status while a status filter is active.
    expect(screen.getByTestId('count-ended').textContent).toBe(String(count('ended')));

    fireEvent.click(screen.getByRole('button', { name: /Needs approval/ }));
    expect(cards()).toHaveLength(data.sessions.length);
  });

  it('shows the filtered-empty state for a status with no sessions', async () => {
    const withoutLost = { ...data, sessions: data.sessions.filter((s) => s.status !== 'lost_contact') };
    renderApp({ api: createFixtureApi({ data: withoutLost, now }) });
    await waitFor(() => expect(cards()).toHaveLength(withoutLost.sessions.length));
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'lost_contact' } });
    expect(cards()).toHaveLength(0);
    expect(screen.getByText('No sessions match these filters')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('region', { name: 'Sessions list' })).getByRole('button', { name: 'Clear filters' }));
    expect(cards()).toHaveLength(withoutLost.sessions.length);
  });

  it('searches by session reference prefix through the API, and ignores an invalid search with a hint', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const target = data.sessions[3] as SessionView;
    const prefix = target.session_ref.slice(0, 8);
    fireEvent.change(screen.getByLabelText('Session'), { target: { value: prefix.toUpperCase() } });
    const expected = data.sessions.filter((s) => s.session_ref.startsWith(prefix)).length;
    await waitFor(() => expect(cards()).toHaveLength(expected));
    expect(screen.getByRole('button', { name: `Session ${shortRef(target.session_ref)}` })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Session'), { target: { value: 'xyz' } });
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    expect(screen.getByText(/Not applied: enter 4 or more characters/)).toBeTruthy();
    expect(screen.getByLabelText('Session').getAttribute('aria-invalid')).toBe('true');
  });

  it('says "no match" rather than "no sessions" when a server-side filter finds nothing', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const missing = 'ffff'.repeat(4);
    expect(data.sessions.some((s) => s.session_ref.startsWith(missing))).toBe(false);
    fireEvent.change(screen.getByLabelText('Session'), { target: { value: missing } });
    expect(await screen.findByText('No sessions match these filters')).toBeTruthy();
    expect(screen.queryByText('No sessions yet')).toBeNull();
    fireEvent.click(within(screen.getByRole('region', { name: 'Sessions list' })).getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    expect((screen.getByLabelText('Session') as HTMLInputElement).value).toBe('');
  });

  it('filters by recent activity through the API', async () => {
    const api = factory('fixtures');
    renderApp({ api });
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const recent = await api.listSessions({ active_from: new Date(NOW - 3_600_000).toISOString(), limit: 200 });
    if (!recent.ok) throw new Error('fixture');
    expect(recent.data.sessions.length).toBeGreaterThan(0);
    expect(recent.data.sessions.length).toBeLessThan(data.sessions.length);
    fireEvent.change(screen.getByLabelText('Active'), { target: { value: '3600000' } });
    await waitFor(() => expect(cards()).toHaveLength(recent.data.sessions.length));
  });

  it('filters by provider through the API', async () => {
    const requested: (string | undefined)[] = [];
    const base = factory('fixtures');
    const api: StatusApi = { ...base, listSessions: (query) => (requested.push(query.provider), base.listSessions(query)) };
    renderApp({ api });
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'claude-code' } });
    await waitFor(() => expect(requested.at(-1)).toBe('claude-code'));
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.filter((s) => s.provider === 'claude-code').length));
    expect(requested[0]).toBeUndefined();
  });
});

describe('session selection', () => {
  it('opens the details panel with the session fields and its timeline', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const session = data.sessions.find((s) => s.start_missing) ?? data.sessions[0];
    if (session === undefined) throw new Error('no fixture');
    const index = data.sessions.indexOf(session);
    fireEvent.click(cards()[index] as HTMLElement);
    expect(cards()[index]?.getAttribute('aria-pressed')).toBe('true');
    const panel = screen.getByRole('complementary', { name: 'Session details' });
    const timeline = await within(panel).findByRole('list', { name: 'Event timeline' });
    expect(panel.textContent).toContain(session.session_ref);
    expect(panel.textContent).toContain('The start is not in the history.');
    expect(panel.textContent).toContain('Last contact');
    expect(cards()[index]?.textContent).toMatch(/First event (\d{4}-\d{2}-\d{2} )?\d{2}:\d{2}/);
    const started = data.sessions.findIndex((s) => !s.start_missing);
    expect(cards()[started]?.textContent).toMatch(/Started (\d{4}-\d{2}-\d{2} )?\d{2}:\d{2}/);
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(data.timelines[session.session_ref]?.length ?? -1);
    fireEvent.click(within(panel).getByRole('button', { name: 'Close details' }));
    expect(screen.queryByRole('complementary', { name: 'Session details' })).toBeNull();
  });

  it('shows dates with the zone, crossing midnight, and late receipt', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const ref = Object.keys(data.timelines).find((r) => data.timelines[r]?.some((e) => Date.parse(e.received_at) - Date.parse(e.observed_at) > 60_000));
    if (ref === undefined) throw new Error('no fixture');
    fireEvent.click(screen.getByRole('button', { name: `Session ${shortRef(ref)}` }));
    const panel = screen.getByRole('complementary', { name: 'Session details' });
    await within(panel).findByRole('list', { name: 'Event timeline' });
    expect(within(panel).getAllByTestId('timeline-date').map((d) => d.textContent)).toEqual(['2026-12-19 (UTC+05:30)', '2026-12-20 (UTC+05:30)']);
    expect(panel.textContent).toContain('received 1m 15s later');
    expect(panel.textContent?.match(/received \d[0-9dhms ]* later/g)).toHaveLength(1);
    expect(panel.textContent).toContain('2026-12-20 00:10:00 UTC+05:30');
  });

  it('shows history notes and silences without inventing activity', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const open = async (match: (events: readonly { note: string | null }[]) => boolean) => {
      const ref = Object.keys(data.timelines).find((r) => match(data.timelines[r] ?? []));
      if (ref === undefined) throw new Error('no fixture');
      fireEvent.click(screen.getByRole('button', { name: `Session ${shortRef(ref)}` }));
      const panel = screen.getByRole('complementary', { name: 'Session details' });
      await within(panel).findByRole('list', { name: 'Event timeline' });
      return panel;
    };
    let panel = await open((t) => t.some((e) => e.note === 'prompt_missing'));
    expect(within(panel).getAllByTestId('timeline-note').map((n) => n.textContent)).toEqual([
      'Not within an observed turn; status unchanged',
      'The start of this turn was not observed',
    ]);
    panel = await open((t) => t.some((e) => e.note === 'after_end'));
    expect(within(panel).getAllByTestId('timeline-note').map((n) => n.textContent)).toEqual(['Arrived after the session ended; status unchanged']);
    panel = await open((t) => t[0]?.note === 'start_missing');
    expect(within(panel).getAllByTestId('timeline-note')[0]?.textContent).toBe('Earlier events are not in the history (not observed, or deleted after the retention period)');
    // A session with a gap of 10 minutes or more on its first timeline page and no notes.
    const gap = (t: readonly { observed_at: string }[]) => t.slice(0, 20).map((e, i) => (i === 0 ? 0 : Date.parse(e.observed_at) - Date.parse(t[i - 1]?.observed_at ?? ''))).find((g) => g >= 600_000);
    const quiet = Object.values(data.timelines).find((t) => gap(t) !== undefined && t.every((e) => e.note === null)) ?? [];
    panel = await open((t) => t === quiet);
    expect(within(panel).getAllByTestId('timeline-silence').map((n) => n.textContent)).toEqual([`No events observed for ${formatDuration(gap(quiet) ?? 0)}`]);
    expect(within(panel).queryAllByTestId('timeline-note')).toHaveLength(0);
  });

  it('shows Lost contact as needing attention, not Ended, with the gaps in the timeline', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const lost = data.sessions.find((s) => s.status === 'lost_contact');
    if (lost === undefined) throw new Error('no fixture');
    expect(data.sessions.indexOf(lost)).toBe(data.sessions.findIndex((s) => s.status !== 'needs_approval' && s.status !== 'failed'));
    fireEvent.click(screen.getByRole('button', { name: `Session ${shortRef(lost.session_ref)}` }));
    const panel = screen.getByRole('complementary', { name: 'Session details' });
    await within(panel).findByRole('list', { name: 'Event timeline' });
    expect(panel.textContent).toContain('The agent may still be running; this is not Ended.');
    const lines = within(panel).getAllByTestId('timeline-contact').map((n) => n.textContent ?? '');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/Contact lost: nothing heard from the reporter after this$/);
    expect(lines[1]).toMatch(/Contact restored after 1m 40s$/);
    expect(lines[2]).toMatch(/Contact lost: nothing heard from the reporter since$/);
  });

  it('filters the timeline by event type, keeping statuses from the full history', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const [ref, timeline] = Object.entries(data.timelines).find(([, t]) => t.some((e) => e.event_type === 'tool_use_end') && t.length <= 50) ?? [];
    if (ref === undefined || timeline === undefined) throw new Error('no fixture');
    fireEvent.click(screen.getByRole('button', { name: `Session ${shortRef(ref)}` }));
    const panel = screen.getByRole('complementary', { name: 'Session details' });
    await within(panel).findByRole('list', { name: 'Event timeline' });
    fireEvent.change(within(panel).getByLabelText('Show'), { target: { value: 'tool_use_end' } });
    const ends = timeline.filter((e) => e.event_type === 'tool_use_end');
    await waitFor(() => expect(within(panel).getByRole('list', { name: 'Event timeline' }).querySelectorAll('li')).toHaveLength(ends.length));
    expect(within(panel).getByTestId('timeline-filtered').textContent).toContain('Statuses are those of the full history');
    expect(within(panel).queryAllByTestId('timeline-silence')).toHaveLength(0);
    expect(within(panel).queryAllByTestId('timeline-contact')).toHaveLength(0);
    const items = [...within(panel).getByRole('list', { name: 'Event timeline' }).querySelectorAll('li')];
    items.forEach((item, i) => expect(item.textContent).toContain(STATUS_LABEL[(ends[i] as { status_after: SessionStatus }).status_after]));
    expect(panel.textContent).toContain(`Showing ${ends.length} matching events of`);
  });

  it('pages a long timeline with "Load more events"', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const index = data.sessions.findIndex((s) => s.event_count > 40);
    const total = data.sessions[index]?.event_count ?? 0;
    fireEvent.click(cards()[index] as HTMLElement);
    const panel = screen.getByRole('complementary', { name: 'Session details' });
    const timeline = await within(panel).findByRole('list', { name: 'Event timeline' });
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(20);
    while (within(panel).queryByRole('button', { name: 'Load more events' }) !== null) {
      fireEvent.click(within(panel).getByRole('button', { name: 'Load more events' }));
      await waitFor(() => expect(within(panel).queryByRole('button', { name: 'Loading…' })).toBeNull());
    }
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(total);
    expect(panel.textContent).toContain(`Showing ${total} of ${total} events`);
  });

  it('shows Your turn as finished responding, never as success', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    fireEvent.click(cards()[data.sessions.findIndex((s) => s.status === 'your_turn')] as HTMLElement);
    const panel = screen.getByRole('complementary', { name: 'Session details' });
    await within(panel).findByRole('list', { name: 'Event timeline' });
    expect(panel.textContent).toContain('This does not mean the task succeeded.');
    expect((panel.textContent ?? '').toLowerCase()).not.toMatch(/succeeded\b(?!\.)|completed|success(?!ful)/);
  });
});

describe('states', () => {
  it('shows a loading state and unknown counters while loading', () => {
    renderApp({ scenario: 'loading' });
    expect(screen.getByText('Loading sessions…')).toBeTruthy();
    expect(screen.getByTestId('count-working').textContent).toBe('–');
  });

  it('shows an empty state when no session exists', async () => {
    renderApp({ scenario: 'empty' });
    expect(await screen.findByText('No sessions yet')).toBeTruthy();
    expect(screen.getByText(/Open the A2A app there: it shows whether Claude Code and Codex are connected/)).toBeTruthy();
    expect(screen.getByTestId('count-working').textContent).toBe('0');
  });

  it('shows a disconnected state without stale data', async () => {
    renderApp({ scenario: 'disconnected' });
    expect((await screen.findByRole('alert')).textContent).toContain('Cannot reach the A2A server');
    expect(cards()).toHaveLength(0);
    expect(screen.getByTestId('count-working').textContent).toBe('–');
  });

  it('shows an error state with the fixed error code', async () => {
    renderApp({ scenario: 'error' });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The server cannot read session data right now.');
    expect(alert.textContent).toContain('storage_unavailable');
  });
});

/** An API whose behaviour the test switches while the app is polling. */
function switchable() {
  /** `list-down`: only the session list fails, as when the panel has not refreshed yet. */
  let mode: 'ok' | 'down' | 'list-down' | 'unauthorized' = 'ok';
  let extra: SessionView[] = [];
  const base = factory('fixtures');
  const calls = { list: 0 };
  const api: StatusApi = {
    listDevices: base.listDevices,
    setSessionName: base.setSessionName,
    async listSessions(query) {
      calls.list += 1;
      if (mode === 'down' || mode === 'list-down') return { ok: false, kind: 'disconnected', reason: 'server' };
      if (mode === 'unauthorized') return { ok: false, kind: 'error', status: 401, code: 'unauthorized' };
      const result = await base.listSessions(query);
      return result.ok ? ({ ok: true, data: { ...result.data, sessions: [...extra, ...result.data.sessions] } } satisfies ApiResult<SessionList>) : result;
    },
    getSession: (ref) => (mode === 'down' ? Promise.resolve({ ok: false, kind: 'disconnected', reason: 'server' }) : base.getSession(ref)),
    listEvents: (ref, cursor) => (mode === 'down' ? Promise.resolve({ ok: false, kind: 'disconnected', reason: 'server' }) : base.listEvents(ref, cursor)),
  };
  return {
    api,
    calls,
    set: (next: typeof mode) => (mode = next),
    add: (session: SessionView) => (extra = [session, ...extra]),
  };
}

describe('live refresh', () => {
  it('refreshes sessions periodically and shows new ones', async () => {
    const live = switchable();
    renderApp({ api: live.api, refreshMs: 20 });
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const first = data.sessions[0] as SessionView;
    live.add({ ...first, session_ref: 'b'.repeat(64), status: 'failed', needs_attention: true });
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length + 1));
    expect(screen.getByTestId('count-failed').textContent).toBe(String(count('failed') + 1));
    expect(within(screen.getByRole('status', { name: 'Connection' })).getByText('Connected')).toBeTruthy();
  });

  it('shows disconnection without stale data, keeps retrying and recovers', async () => {
    const live = switchable();
    renderApp({ api: live.api, refreshMs: 20 });
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    fireEvent.click(cards()[0] as HTMLElement);
    const panelBefore = screen.getByRole('complementary', { name: 'Session details' });
    await within(panelBefore).findByRole('list', { name: 'Event timeline' });
    // Regression: the details panel kept showing older data until its own refresh failed.
    live.set('list-down');
    expect((await screen.findAllByRole('alert'))[0]?.textContent).toContain('Cannot reach the A2A server');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(within(panelBefore).queryByRole('list', { name: 'Event timeline' })).toBeNull();
    live.set('down');
    expect(cards()).toHaveLength(0);
    expect(screen.getByTestId('count-working').textContent).toBe('–');
    expect(within(screen.getByRole('status', { name: 'Connection' })).getByText('Disconnected')).toBeTruthy();
    const before = live.calls.list;
    await waitFor(() => expect(live.calls.list).toBeGreaterThan(before + 2));
    live.set('ok');
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const panel = screen.getByRole('complementary', { name: 'Session details' });
    await within(panel).findByRole('list', { name: 'Event timeline' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reports a rejected token as an authorization error, not a disconnection', async () => {
    const live = switchable();
    live.set('unauthorized');
    renderApp({ api: live.api, refreshMs: 20 });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The server rejected the dashboard’s credentials.');
    expect(alert.textContent).toContain('A2A_DEV_TOKEN');
    expect(within(screen.getByRole('status', { name: 'Connection' })).getByText('Not authorized')).toBeTruthy();
    live.set('ok');
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
  });

  it('keeps the selected session and its loaded timeline pages while refreshing', async () => {
    renderApp({ refreshMs: 20 });
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    const index = data.sessions.findIndex((s) => s.event_count > 40);
    fireEvent.click(cards()[index] as HTMLElement);
    const panel = screen.getByRole('complementary', { name: 'Session details' });
    const timeline = await within(panel).findByRole('list', { name: 'Event timeline' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Load more events' }));
    await waitFor(() => expect(within(timeline).getAllByRole('listitem')).toHaveLength(40));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(40);
    expect(cards()[index]?.getAttribute('aria-pressed')).toBe('true');
  });

  // Renders 1,000 cards: 1–6 s depending on machine load (EXP-4.3, EXP-4.8).
  it('indicates truncated results', { timeout: 30_000 }, async () => {
    const many: SessionView[] = Array.from({ length: 1001 }, (_, i) => ({ ...(data.sessions[0] as SessionView), session_ref: i.toString(16).padStart(64, '0') }));
    const api = createFixtureApi({ now, data: { ...data, sessions: many } });
    renderApp({ api });
    await waitFor(() => expect(cards()).toHaveLength(1000));
    expect(screen.getByRole('note').textContent).toContain('Results truncated: only the first 1,000 sessions are loaded');
    expect(screen.getByText('1000+ sessions (truncated)')).toBeTruthy();
  });

  it('shows no truncation notice for complete results', async () => {
    renderApp();
    await waitFor(() => expect(cards()).toHaveLength(data.sessions.length));
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('fixture API', () => {
  it('fixes the time shift at creation, so every call agrees on the same instants', async () => {
    let clock = NOW;
    const api = createFixtureApi({ now: () => clock });
    const listed = await api.listSessions({});
    clock += 9_000;
    const first = listed.ok ? listed.data.sessions[0] : undefined;
    const detail = await api.getSession(first?.session_ref ?? '');
    expect(detail.ok && detail.data.session).toEqual(first);
  });
});

describe('formatting', () => {
  it('formats elapsed time compactly and never negative', () => {
    expect([0, 45_000, 245_000, 3_720_000, 97_200_000, -5_000].map(formatDuration)).toEqual(['0s', '45s', '4m 05s', '1h 02m', '1d 3h', '0s']);
  });
});
