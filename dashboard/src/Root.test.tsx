/**
 * Sign-in tests (D-037 step 7c): development mode skips sign-in; team mode shows the sign-in form, accepts an
 * invitation from the page fragment (and removes it), signs out, returns to sign-in when the session ends, and
 * lets admins create an invitation link. Also the HTTP client's CSRF header and cookie policy.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAuthApi, type Account, type AuthApi, type AuthState } from './api/auth.ts';
import type { StatusApi } from './api/types.ts';
import { REFERENCE_TIME } from './fixtures/events.ts';
import { createFixtureApi } from './fixtures/fixture-api.ts';
import { Root } from './Root.tsx';

const now = () => Date.parse(REFERENCE_TIME);
const TOKEN = 'A'.repeat(43);
const ACCOUNT: Account = { user: { login: 'ada', display_name: 'Ada L.' }, teams: [{ team_id: 't1', name: 'Team A', role: 'admin', sharing: 'status_only' }] };

function fakeAuth(initial: AuthState, overrides: Partial<AuthApi> = {}): AuthApi {
  return {
    state: async () => initial,
    login: async () => ({ ok: true, data: ACCOUNT }),
    accept: async () => ({ ok: true, data: ACCOUNT }),
    logout: async () => {},
    invite: async () => ({ ok: true, data: { token: 'B'.repeat(43), expires_at: '2026-12-21T00:00:00.000Z' } }),
    enrollmentCode: async () => ({ ok: true, data: { code: 'C'.repeat(22), expires_at: '2026-12-20T10:15:00.000Z' } }),
    devices: async () => ({ ok: true, data: [] }),
    members: async () => ({ ok: true, data: [] }),
    removeMember: async () => ({ ok: true, data: {} }),
    setSharing: async () => ({ ok: true, data: {} }),
    revokeDevice: async () => ({ ok: true, data: {} }),
    ...overrides,
  };
}

const show = (auth: AuthApi, options: { hash?: string; clearHash?: () => void; api?: StatusApi } = {}) =>
  render(<Root api={options.api ?? createFixtureApi({ now })} auth={auth} hash={options.hash ?? ''} clearHash={options.clearHash ?? (() => {})} origin="https://a2a.test" now={now} tickMs={0} refreshMs={0} />);

afterEach(cleanup);

/** Team controls live in Settings (Dashboard V2). */
async function openSettings() {
  fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
}

describe('modes', () => {
  it('shows the dashboard without sign-in in development mode', async () => {
    show(fakeAuth({ mode: 'development' }));
    await screen.findByRole('heading', { name: 'Overview' });
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('signs in, shows the account, and signs out', async () => {
    const login = vi.fn(async () => ({ ok: true as const, data: ACCOUNT }));
    const logout = vi.fn(async () => {});
    show(fakeAuth({ mode: 'signed_out' }, { login, logout }));
    fireEvent.change(await screen.findByLabelText('Login'), { target: { value: ' ada ' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Ada L.');
    expect(login).toHaveBeenCalledWith('ada', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('form', { name: 'Sign in' });
    expect(logout).toHaveBeenCalledOnce();
  });

  it('shows a fixed message for a failed sign-in and clears the password', async () => {
    show(fakeAuth({ mode: 'signed_out' }, { login: async () => ({ ok: false, code: 'invalid_credentials' }) }));
    fireEvent.change(await screen.findByLabelText('Login'), { target: { value: 'ada' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong password here' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Wrong login or password/);
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
  });

  it('returns to sign-in when the API says the session ended', async () => {
    const api: StatusApi = {
      listSessions: async () => ({ ok: false, kind: 'error', status: 401, code: 'unauthorized' }),
      getSession: async () => ({ ok: false, kind: 'error', status: 401, code: 'unauthorized' }),
      listEvents: async () => ({ ok: false, kind: 'error', status: 401, code: 'unauthorized' }),
      listDevices: async () => ({ ok: false, kind: 'error', status: 401, code: 'unauthorized' }),
      setSessionName: async () => ({ ok: false, kind: 'error', status: 401, code: 'unauthorized' }),
    };
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }), { api });
    await screen.findByRole('form', { name: 'Sign in' });
  });
});

describe('invitations', () => {
  it('reads the invitation from the fragment, removes it, and creates the account', async () => {
    const clearHash = vi.fn();
    const accept = vi.fn(async () => ({ ok: true as const, data: ACCOUNT }));
    show(fakeAuth({ mode: 'signed_out' }, { accept }), { hash: `#invite=${TOKEN}`, clearHash });
    await screen.findByRole('form', { name: 'Accept invitation' });
    expect(clearHash).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByLabelText('Login'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText(/^Display name/), { target: { value: ' Ada L. ' } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'a long enough password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await screen.findByText('Ada L.');
    expect(accept).toHaveBeenCalledWith(TOKEN, { login: 'ada', display_name: 'Ada L.', password: 'a long enough password' });
  });

  it('adds a team to a signed-in account without asking for a new one, and ignores malformed fragments', async () => {
    const accept = vi.fn(async () => ({ ok: true as const, data: ACCOUNT }));
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }, { accept }), { hash: `#invite=${TOKEN}` });
    await screen.findByText(/Add this team to your account/);
    expect(screen.queryByLabelText('Login')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await screen.findByRole('button', { name: 'Sign out' });
    expect(accept).toHaveBeenCalledWith(TOKEN, undefined);
    cleanup();
    show(fakeAuth({ mode: 'signed_out' }), { hash: '#invite=short' });
    await screen.findByRole('form', { name: 'Sign in' });
  });

  it('lets an admin create a single-use link, shown once', async () => {
    const invite = vi.fn(async () => ({ ok: true as const, data: { token: 'B'.repeat(43), expires_at: '2026-12-21T00:00:00.000Z' } }));
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }, { invite }));
    await openSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Invite a member' }));
    expect(((await screen.findByLabelText('Invitation link')) as HTMLInputElement).value).toBe(`https://a2a.test/#invite=${'B'.repeat(43)}`);
    expect(invite).toHaveBeenCalledWith('t1', 'member');
  });

  it('offers no invitations to members', async () => {
    show(fakeAuth({ mode: 'signed_in', account: { ...ACCOUNT, teams: [{ team_id: 't1', name: 'Team A', role: 'member', sharing: 'status_only' }] } }));
    await openSettings();
    await screen.findByLabelText('Share with Team A');
    expect(screen.queryByRole('button', { name: 'Invite a member' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Invite a member' })).toBeNull();
  });
});

describe('sharing', () => {
  it('changes the level only once the server accepted it', async () => {
    const setSharing = vi.fn<AuthApi['setSharing']>().mockResolvedValueOnce({ ok: false, code: 'rate_limited' }).mockResolvedValueOnce({ ok: true, data: {} });
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }, { setSharing }));
    await openSettings();
    const select = (await screen.findByLabelText('Share with Team A')) as HTMLSelectElement;
    expect(select.value).toBe('status_only');
    fireEvent.change(select, { target: { value: 'nothing' } });
    expect((await screen.findByRole('alert')).textContent).toMatch(/Too many requests/);
    expect(select.value).toBe('status_only');
    fireEvent.change(select, { target: { value: 'nothing' } });
    await waitFor(() => expect(select.value).toBe('nothing'));
    expect(setSharing).toHaveBeenLastCalledWith('t1', 'nothing');
  });

  it('shows the owner and device on cards when the API gives them', async () => {
    const base = createFixtureApi({ now });
    const api: StatusApi = {
      ...base,
      listSessions: async (q) => {
        const r = await base.listSessions(q);
        return r.ok ? { ok: true, data: { ...r.data, sessions: r.data.sessions.map((s, i) => (i === 0 ? { ...s, owner: 'Grace', device: 'desktop' } : s)) } } : r;
      },
    };
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }), { api });
    await waitFor(() => expect([...document.querySelectorAll('button[aria-label^="Session"]')].some((b) => b.textContent?.includes('Grace · desktop'))).toBe(true));
  });
});

describe('members', () => {
  it('lets an admin remove another member after a second click, and shows a refusal', async () => {
    let members = [{ login: 'grace', display_name: 'Grace', role: 'member' as const }, { login: ACCOUNT.user.login, display_name: 'Me', role: 'admin' as const }];
    const removeMember = vi.fn<AuthApi['removeMember']>().mockResolvedValueOnce({ ok: false, code: 'last_admin' }).mockImplementationOnce(async () => {
      members = members.slice(1);
      return { ok: true, data: {} };
    });
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }, { members: async () => ({ ok: true, data: members }), removeMember }));
    await openSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Members' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove grace' }));
    expect(removeMember).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: `Remove ${ACCOUNT.user.login}` })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing grace' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/at least one admin/);
    fireEvent.click(screen.getByRole('button', { name: 'Remove grace' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing grace' }));
    await waitFor(() => expect(screen.queryByText('Grace')).toBeNull());
    expect(removeMember).toHaveBeenLastCalledWith('t1', 'grace');
  });

  it('tells a user without a team to ask for an invitation', async () => {
    show(fakeAuth({ mode: 'signed_in', account: { ...ACCOUNT, teams: [] } }));
    await screen.findByText('You are not in a team');
  });
});

describe('devices', () => {
  it('creates an enrollment command with a single-use code, lists devices and revokes one', async () => {
    let revoked = false;
    const device = { reporter_id: '11111111-1111-4111-8111-111111111111', team_id: 't1', owner: 'Ada L.', label: 'laptop', enrolled_at: '2026-12-20T09:00:00.000Z', rotated_at: '2026-12-20T09:00:00.000Z', mine: true };
    const revokeDevice = vi.fn(async () => {
      revoked = true;
      return { ok: true as const, data: {} };
    });
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }, { devices: async () => ({ ok: true, data: [{ ...device, revoked_at: revoked ? '2026-12-20T09:30:00.000Z' : null }] }), revokeDevice }));
    await openSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Devices' }));
    await screen.findByText('laptop');
    fireEvent.click(screen.getByRole('button', { name: 'Enroll a device' }));
    expect(((await screen.findByLabelText('Enrollment command')) as HTMLInputElement).value).toBe(`node reporter/dist/src/a2a.js setup https://a2a.test ${'C'.repeat(22)} --label "<device name>" --claude --codex --user`);
    fireEvent.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    await screen.findByText('revoked');
    expect(revokeDevice).toHaveBeenCalledWith(device.reporter_id);
  });
});

describe('sign-in client', () => {
  it('sends state changes with the CSRF header and the same-origin cookie, and reads modes from /auth/me', async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const answers: Record<string, [number, unknown]> = { '/api/v1/auth/me': [404, { error: 'not_found' }], '/api/v1/auth/login': [401, { error: 'invalid_credentials' }] };
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push([String(input), init]);
      const [status, body] = answers[String(input)] ?? [500, {}];
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }) as typeof globalThis.fetch;
    const auth = createAuthApi({ fetch });
    expect(await auth.state()).toEqual({ mode: 'development' });
    answers['/api/v1/auth/me'] = [401, { error: 'unauthorized' }];
    expect(await auth.state()).toEqual({ mode: 'signed_out' });
    expect(await auth.login('ada', 'pw')).toEqual({ ok: false, code: 'invalid_credentials' });
    const [path, init] = calls.at(-1)!;
    expect([path, init?.method, init?.credentials, (init?.headers as Record<string, string>)['x-a2a']]).toEqual(['/api/v1/auth/login', 'POST', 'same-origin', '1']);
    expect(calls.every(([p]) => !p.includes('pw') && !p.includes('?'))).toBe(true);
  });
});
