/**
 * Level 1 dashboard behaviour (D-045 to D-049): views, grouping, activity wording, session names, devices and
 * the unmonitored count. Uses the fixture API, whose data the server's own code derives.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { DeviceHealth, SessionView, StatusApi } from './api/types.ts';
import { App } from './App.tsx';
import { createFixtureApi, type FixtureData } from './fixtures/fixture-api.ts';
import responses from './fixtures/responses.json';
import { describeActivity, describeEvent, sessionTitle } from './format.ts';
import { liveGroups, headline, overviewCounts, unmonitored } from './views.ts';

const data = responses as FixtureData;
const NOW = Date.parse(data.reference_time);
const now = () => NOW;
const api = () => createFixtureApi({ now });
const show = (options: { api?: StatusApi; view?: 'overview' | 'live' | 'history' | 'devices' | 'settings' } = {}) =>
  render(<App api={options.api ?? api()} now={now} tickMs={0} refreshMs={0} initialView={options.view ?? 'overview'} />);

afterEach(cleanup);

const base = data.sessions[0] as SessionView;
const at = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();
const make = (over: Partial<SessionView>): SessionView => ({ ...base, last_event_at: at(5), last_seen_at: at(5), ...over });

describe('activity wording', () => {
  it('says only what the status, event type and category show', () => {
    expect(describeActivity({ status: 'idle', last_event_type: 'session_start', last_activity: null })).toBe('Waiting for your first instruction');
    expect(describeActivity({ status: 'working', last_event_type: 'tool_use_start', last_activity: 'edit' })).toBe('Editing files');
    expect(describeActivity({ status: 'working', last_event_type: 'tool_use_start', last_activity: 'command' })).toBe('Running a terminal command');
    expect(describeActivity({ status: 'working', last_event_type: 'tool_use_end', last_activity: 'read' })).toBe('Working; last: reading files');
    expect(describeActivity({ status: 'working', last_event_type: 'prompt_submit', last_activity: 'read' })).toBe('Working on your instruction');
    expect(describeActivity({ status: 'working', last_event_type: 'tool_use_start', last_activity: null })).toBe('Working');
    expect(describeActivity({ status: 'needs_approval', last_event_type: 'permission_request', last_activity: 'create' })).toBe('Waiting for permission: writing a file');
    expect(describeActivity({ status: 'your_turn', last_event_type: 'agent_stop', last_activity: 'edit' })).toBe('Finished responding; waiting for you');
    expect(describeActivity({ status: 'lost_contact', last_event_type: 'tool_use_start', last_activity: 'edit' })).toMatch(/unknown/);
    expect(describeEvent({ event_type: 'tool_use_failure', activity: 'command' })).toBe('Failed while running a terminal command');
    expect(describeEvent({ event_type: 'agent_stop', activity: null })).toBe('Finished responding');
    expect(describeActivity({ status: 'ended', last_event_type: 'agent_exit', last_activity: null })).toBe('Closed: its process exited without reporting an end');
    expect(describeEvent({ event_type: 'agent_exit', activity: null })).toBe('Agent process exited (no end reported)');
  });

  it('titles a session by its name, else its folder label, else provider and short reference', () => {
    expect(sessionTitle({ ...base, name: 'Mine', repository: 'Repo' })).toBe('Mine');
    expect(sessionTitle({ ...base, name: null, repository: 'Repo' })).toBe('Repo');
    expect(sessionTitle({ ...base, name: null, repository: null, provider: 'codex' })).toBe(`Codex session ${base.session_ref.slice(0, 6)}`);
  });
});

describe('grouping and counters', () => {
  it('puts every open session in exactly one live group, and only recent ended ones', () => {
    const sessions = [
      make({ session_ref: 'a', status: 'needs_approval' }),
      make({ session_ref: 'b', status: 'failed' }),
      make({ session_ref: 'c', status: 'working' }),
      make({ session_ref: 'd', status: 'working', last_event_at: at(700) }),
      make({ session_ref: 'e', status: 'idle' }),
      make({ session_ref: 'f', status: 'your_turn' }),
      make({ session_ref: 'g', status: 'lost_contact' }),
      make({ session_ref: 'h', status: 'ended', last_event_at: at(3600) }),
      make({ session_ref: 'i', status: 'ended', last_event_at: at(90_000) }),
    ];
    const g = liveGroups(sessions, NOW);
    const refs = (list: readonly SessionView[]) => list.map((s) => s.session_ref);
    expect([refs(g.attention), refs(g.working), refs(g.waiting), refs(g.uncertain), refs(g.ended)]).toEqual([['a', 'b'], ['c'], ['e', 'f'], ['d', 'g'], ['h']]);
    const counts = overviewCounts(sessions, [], NOW);
    expect(counts).toEqual({ detected: undefined, monitored: 6, working: 2, waiting: 2, approval: 1, troubled: 2, recentlyEnded: 1 });
  });

  it('counts unmonitored agents per device and provider from fresh counts only', () => {
    const device = (over: Partial<DeviceHealth>): DeviceHealth => ({
      reporter_id: 'r',
      device: 'laptop',
      last_seen_at: at(5),
      claude_code_processes: 3,
      codex_processes: 1,
      processes_at: at(30),
      claude_code_monitored: 1,
      codex_monitored: 1,
      ...over,
    });
    expect(unmonitored([device({})], NOW)).toEqual([{ reporterId: 'r', device: 'laptop', provider: 'claude-code', count: 2 }]);
    expect(unmonitored([device({ processes_at: at(400) })], NOW)).toEqual([]);
    // One Antigravity app holds many conversations: it counts only while A2A is not connected to it (D-073).
    const quiet = { claude_code_processes: 0, claude_code_monitored: 0, antigravity_processes: 1 };
    expect(unmonitored([device({ ...quiet, antigravity_hooks: 'none' })], NOW)).toEqual([{ reporterId: 'r', device: 'laptop', provider: 'antigravity', count: 1 }]);
    expect(unmonitored([device({ ...quiet, antigravity_hooks: 'installed' })], NOW)).toEqual([]);
    expect(unmonitored([device({ claude_code_processes: 0, claude_code_monitored: 2 })], NOW)).toEqual([]);
    expect(overviewCounts([], [device({})], NOW).detected).toBe(4);
    expect(overviewCounts([], [device({ processes_at: null, claude_code_processes: null, codex_processes: null })], NOW).detected).toBeUndefined();
  });
});

describe('the Overview sentence', () => {
  const session = (status: SessionView['status'], last = 5) => ({ ...(data.sessions[0] as SessionView), status, last_event_at: at(last) });
  const say = (...sessions: SessionView[]) => headline(sessions, NOW);
  it('names the most urgent state first', () => {
    expect(say(session('working'), session('failed'), session('needs_approval'))).toEqual({ tone: 'needs_approval', text: '1 session needs your approval, 1 failed', detail: undefined });
    expect(say(session('working'), session('failed'), session('failed'))).toMatchObject({ tone: 'failed', text: '2 sessions failed' });
    expect(say(session('working'), session('your_turn'))).toMatchObject({ tone: 'working', text: '1 session is working, none needs approval' });
    expect(say(session('idle'), session('your_turn'), session('ended'))).toMatchObject({ tone: 'your_turn', text: '2 sessions are waiting for you' });
    expect(say(session('ended'))).toMatchObject({ tone: 'ended', text: 'No agent sessions are open' });
  });
  it('says so when a state is not known', () => {
    expect(say(session('working'), session('working', 900)).detail).toMatch(/^1 session is uncertain/);
    expect(say(session('your_turn'), session('lost_contact')).detail).toMatch(/uncertain/);
    expect(say(session('lost_contact'))).toMatchObject({ tone: 'lost_contact', text: '1 session is out of contact' });
  });
});

describe('devices and connections (D-056)', () => {
  it('shows each agent per computer: connected, approve in Codex, not connected with a command to copy, not running', async () => {
    const fixture = api();
    const base = { claude_code_processes: 0, codex_processes: 0, processes_at: at(20), claude_code_monitored: 0, codex_monitored: 0, integrations_at: at(20) };
    const connections: StatusApi = {
      ...fixture,
      listDevices: async () => ({
        ok: true,
        data: {
          devices: [
            { ...base, reporter_id: 'a', device: 'laptop', last_seen_at: at(5), claude_code_hooks: 'installed', claude_code_version: '2.1.168', claude_code_last_event_at: at(120), codex_hooks: 'installed', codex_version: '0.179.0', codex_last_event_at: null },
            { ...base, reporter_id: 'b', device: 'desk', last_seen_at: at(5), claude_code_hooks: 'none', claude_code_version: '2.1.168', codex_hooks: 'none', codex_version: null, antigravity_hooks: 'installed', antigravity_version: '2.42.0', antigravity_processes: 1 },
            { ...base, reporter_id: 'c', device: 'old pc', last_seen_at: at(600), claude_code_hooks: 'installed', codex_hooks: 'none' },
          ],
        },
      }),
    };
    show({ api: connections, view: 'settings' });
    fireEvent.click(await screen.findByRole('button', { name: 'See connections' }));
    const region = await screen.findByRole('list', { name: 'Devices' });
    await waitFor(() => expect(within(region).getAllByText('Connected').length).toBe(1));
    expect(within(region).getByText('Approve in Codex')).toBeTruthy();
    expect(within(region).getByText(/Settings > Hooks/)).toBeTruthy();
    expect(within(region).getByText('Not connected')).toBeTruthy();
    expect(within(region).getByText('Not on this computer')).toBeTruthy();
    expect(within(region).getAllByText('Reporter not running').length).toBe(2);
    // Antigravity (D-073): ready on the desk, unknown to the older reporters of the other two.
    expect(within(region).getByText(/no Antigravity session has started since · Antigravity 2\.42\.0/)).toBeTruthy();
    expect(within(region).getAllByText('Needs an update').length).toBe(2);
    expect(within(region).getByText('node reporter/dist/src/a2a.js connect --yes')).toBeTruthy();
    expect(within(region).getAllByRole('button', { name: 'Copy' }).length).toBe(3);
  });
});

describe('codex hooks not trusted (EXP-4.35)', () => {
  it('a running Codex without sessions says how to trust the hooks', async () => {
    const fixture = api();
    const codexOnly: StatusApi = {
      ...fixture,
      listDevices: async () => ({ ok: true, data: { devices: [{ reporter_id: 'r', device: 'laptop', last_seen_at: at(5), claude_code_processes: 0, codex_processes: 1, processes_at: at(20), claude_code_monitored: 0, codex_monitored: 0 }] } }),
    };
    show({ api: codexOnly, view: 'live' });
    const region = await screen.findByRole('region', { name: 'Detected but unmonitored' });
    await waitFor(() => expect(within(region).getByText('1 Codex process not monitored')).toBeTruthy());
    expect(within(region).getByText(/Settings > Hooks/)).toBeTruthy();
  });
});

describe('devices view (EXP-4.32)', () => {
  it('says when monitored sessions outnumber running processes, and explains both numbers once', async () => {
    const fixture = api();
    const stale: StatusApi = {
      ...fixture,
      listDevices: async () => ({ ok: true, data: { devices: [{ reporter_id: 'r', device: 'laptop', last_seen_at: at(5), claude_code_processes: 1, codex_processes: 0, processes_at: at(20), claude_code_monitored: 3, codex_monitored: 0 }] } }),
    };
    show({ api: stale, view: 'devices' });
    expect(await screen.findByText(/2 monitored sessions have no running process/)).toBeTruthy();
    expect(screen.getAllByText(/counts every agent program/)).toHaveLength(1);
  });
});

describe('views', () => {
  it('opens on the Overview with defined counters, and switches views from the sidebar', async () => {
    show();
    await screen.findByRole('heading', { name: 'Overview' });
    // Fixture device: 9 + 1 processes counted.
    await waitFor(() => expect(screen.getByTestId('overview-detected').textContent).toBe('10'));
    expect(screen.getByTestId('overview-approval').textContent).toBe(String(data.sessions.filter((s) => s.status === 'needs_approval').length));
    expect(screen.getByText(/monitored or not/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Devices and connections' }));
    await screen.findByRole('heading', { name: 'Devices and connections' });
    expect(screen.getByRole('button', { name: 'Devices and connections' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText(/never receives prompts, responses, commands/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Personal history' }));
    expect(screen.getByRole('heading', { name: 'Personal history on your computer' })).toBeTruthy();
    expect(screen.getByText(/never sent to this server or your team/)).toBeTruthy();
    expect(screen.getAllByText(/personal open/).length).toBeGreaterThan(0);
    expect(screen.getByRole('cell', { name: 'Codex desktop app' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open personal history' }).getAttribute('href')).toBe('http://127.0.0.1:8796/');
  });

  it('groups live agents, shows the idle and codex sessions, and the unmonitored count', async () => {
    show({ view: 'live' });
    const waiting = await screen.findByRole('region', { name: 'Idle or awaiting input' });
    expect(within(waiting).getAllByText('Waiting for your first instruction').length).toBe(1);
    const working = screen.getByRole('region', { name: 'Working now' });
    expect(within(working).getAllByText('Codex').length).toBeGreaterThan(0);
    const unmonitoredRegion = screen.getByRole('region', { name: 'Detected but unmonitored' });
    await waitFor(() => expect(within(unmonitoredRegion).getByText('1 Claude Code process not monitored')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'codex' } });
    expect(within(screen.getByRole('region', { name: 'Working now' })).queryAllByText('Claude Code')).toHaveLength(0);
    expect(within(screen.getByRole('region', { name: 'Detected but unmonitored' })).queryByText(/not monitored/)).toBeNull();
  });

  it('shows the named session by its name, and lets the owner rename it', async () => {
    show({ view: 'history' });
    const card = await screen.findByText('Billing service refactor');
    fireEvent.click(card.closest('button') as HTMLElement);
    const details = await screen.findByRole('complementary', { name: 'Session details' });
    fireEvent.click(await within(details).findByRole('button', { name: 'Rename' }));
    fireEvent.change(within(details).getByLabelText(/Your name for this session/), { target: { value: '  Payments  ' } });
    fireEvent.click(within(details).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(details).getByText('Payments')).toBeTruthy());
    // The owner can open its conversation in the personal history viewer on their own computer (D-057).
    const open = within(details).getByRole('link', { name: 'Open conversation (personal history)' });
    expect(open.getAttribute('href')).toMatch(/^http:\/\/127\.0\.0\.1:8796\/#session=[0-9a-f]{64}$/);
    expect(open.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('shows activity categories in the timeline', async () => {
    show({ view: 'history' });
    const card = await screen.findByText('Billing service refactor');
    fireEvent.click(card.closest('button') as HTMLElement);
    const details = await screen.findByRole('complementary', { name: 'Session details' });
    await waitFor(() => expect(within(details).getAllByText(/^(Started|Finished) (reading files|searching the codebase|editing files|running a terminal command|writing a file|using the web|using a tool|delegating to a sub-agent)$/).length).toBeGreaterThan(0));
  });

  it('offers no name editor on a teammate’s session', async () => {
    const fixture = api();
    const theirs: StatusApi = {
      ...fixture,
      getSession: async (ref) => {
        const r = await fixture.getSession(ref);
        return r.ok ? { ok: true, data: { session: { ...r.data.session, mine: false, name: null, last_activity: null } } } : r;
      },
    };
    show({ api: theirs, view: 'history' });
    const cards = await screen.findAllByRole('button', { name: /^Session / });
    fireEvent.click(cards[0] as HTMLElement);
    const details = await screen.findByRole('complementary', { name: 'Session details' });
    await within(details).findByText('Provider');
    expect(within(details).queryByRole('button', { name: /Rename|Name it/ })).toBeNull();
    expect(within(details).queryByRole('link', { name: /Open conversation/ })).toBeNull();
  });
});
