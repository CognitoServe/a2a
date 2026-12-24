/**
 * Sign-in tests (D-037 step 7c): development mode skips sign-in; team mode shows the sign-in form, accepts an
 * invitation from the page fragment (and removes it), signs out, returns to sign-in when the session ends, and
 * lets admins create an invitation link. Also the HTTP client's CSRF header and cookie policy.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAuthApi, type Account, type AuthApi, type AuthOptions, type AuthResult, type AuthState } from './api/auth.ts';
import type { StatusApi } from './api/types.ts';
import { REFERENCE_TIME } from './fixtures/events.ts';
import { createFixtureApi } from './fixtures/fixture-api.ts';
import { Root } from './Root.tsx';

const now = () => Date.parse(REFERENCE_TIME);
const TOKEN = 'A'.repeat(43);
const ACCOUNT: Account = { user: { login: 'ada', display_name: 'Ada L.' }, teams: [{ team_id: 't1', name: 'Team A', role: 'owner', sharing: 'status_only' }] };
const OPEN: AuthOptions = { signup: 'open', register: true, email: true, providers: ['google', 'github'] };

type Answers = Readonly<Record<string, unknown>>;
/** `act` and `read` answer from a table of paths; a value of `{ error }` is a refusal, and unknown paths fail. */
function answering(answers: Answers, seen: [string, unknown][] = []) {
  const answer = async <T,>(path: string, body?: unknown): Promise<AuthResult<T>> => {
    seen.push([path, body]);
    const value = answers[path];
    if (typeof value === 'object' && value !== null && 'error' in value) return { ok: false, code: String(value.error) };
    return value === undefined ? { ok: false, code: 'not_found' } : { ok: true, data: value as T };
  };
  return { act: answer, read: (path: string) => answer(path) } as Pick<AuthApi, 'act' | 'read'>;
}

function fakeAuth(initial: AuthState, overrides: Partial<AuthApi> = {}): AuthApi {
  return {
    ...answering({}),
    state: async () => initial,
    options: async () => ({ signup: 'invite', register: false, email: false, providers: [] }),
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

afterEach(() => {
  cleanup();
  localStorage.clear();
});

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
    fireEvent.change(await screen.findByLabelText('Email or login'), { target: { value: ' ada ' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Ada L.');
    expect(login).toHaveBeenCalledWith('ada', 'correct horse battery', false);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('form', { name: 'Sign in' });
    expect(logout).toHaveBeenCalledOnce();
  });

  it('shows a fixed message for a failed sign-in and clears the password', async () => {
    show(fakeAuth({ mode: 'signed_out' }, { login: async () => ({ ok: false, code: 'invalid_credentials' }) }));
    fireEvent.change(await screen.findByLabelText('Email or login'), { target: { value: 'ada' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong password here' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Wrong name, email or password/);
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
    await screen.findByText(/Add this workspace to your account/);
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
    fireEvent.click(await screen.findByRole('button', { name: 'Create an invitation link' }));
    expect(((await screen.findByLabelText('Invitation link')) as HTMLInputElement).value).toBe(`https://a2a.test/#invite=${'B'.repeat(43)}`);
    expect(invite).toHaveBeenCalledWith('t1', 'member', { uses: '1', days: '7' });
  });

  it('offers no invitations to members', async () => {
    show(fakeAuth({ mode: 'signed_in', account: { ...ACCOUNT, teams: [{ team_id: 't1', name: 'Team A', role: 'member', sharing: 'status_only' }] } }));
    await openSettings();
    await screen.findByLabelText('Share with Team A');
    expect(screen.queryByRole('button', { name: 'Create an invitation link' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create an invitation link' })).toBeNull();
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

  it('shows a teammate and their device on cards; the reader\'s own sessions do not repeat their name', async () => {
    const base = createFixtureApi({ now });
    const api: StatusApi = {
      ...base,
      listSessions: async (q) => {
        const r = await base.listSessions(q);
        return r.ok ? { ok: true, data: { ...r.data, sessions: r.data.sessions.map((s, i) => (i === 0 ? { ...s, owner: 'Grace', device: 'desktop', mine: false } : i === 1 ? { ...s, owner: 'Ada L.', device: 'laptop' } : s)) } } : r;
      },
    };
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }), { api });
    const texts = () => [...document.querySelectorAll('button[aria-label^="Session"]')].map((b) => b.textContent ?? '');
    await waitFor(() => expect(texts().some((t) => t.includes('Grace') && t.includes('desktop'))).toBe(true));
    expect(texts().some((t) => t.includes('laptop'))).toBe(true);
    expect(texts().some((t) => t.includes('Ada L.'))).toBe(false);
  });
});

describe('members', () => {
  it('lets an admin remove another member after a second click, and shows a refusal', async () => {
    let members = [{ login: 'grace', display_name: 'Grace', role: 'member' as const }, { login: ACCOUNT.user.login, display_name: 'Me', role: 'owner' as const }];
    const removeMember = vi.fn<AuthApi['removeMember']>().mockResolvedValueOnce({ ok: false, code: 'last_owner' }).mockImplementationOnce(async () => {
      members = members.slice(1);
      return { ok: true, data: {} };
    });
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }, { members: async () => ({ ok: true, data: members }), removeMember }));
    await openSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove grace' }));
    expect(removeMember).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: `Remove ${ACCOUNT.user.login}` })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing grace' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/needs an owner/);
    fireEvent.click(screen.getByRole('button', { name: 'Remove grace' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing grace' }));
    await waitFor(() => expect(screen.queryByText('Grace')).toBeNull());
    expect(removeMember).toHaveBeenLastCalledWith('t1', 'grace');
  });

  it('tells a user without a workspace to ask for an invitation', async () => {
    show(fakeAuth({ mode: 'signed_in', account: { ...ACCOUNT, teams: [] } }));
    await screen.findByText('You are not in a workspace');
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
    await screen.findByText('laptop');
    fireEvent.click(screen.getByRole('button', { name: 'Enroll a device' }));
    expect(((await screen.findByLabelText('Enrollment command')) as HTMLInputElement).value).toBe(`node reporter/dist/src/a2a.js setup https://a2a.test ${'C'.repeat(22)} --label "<device name>" --autostart --yes`);
    fireEvent.click(screen.getByRole('button', { name: 'Revoke laptop' }));
    await screen.findByText('revoked');
    expect(revokeDevice).toHaveBeenCalledWith(device.reporter_id);
  });
});

describe('accounts', () => {
  const register = async (auth: AuthApi, hash = '') => {
    show(auth, { hash });
    fireEvent.click(await screen.findByRole('button', { name: 'Create an account' }));
  };

  it('asks for the address first and says the same whatever the server knows', async () => {
    const seen: [string, unknown][] = [];
    await register(fakeAuth({ mode: 'signed_out' }, { options: async () => OPEN, ...answering({ '/auth/register': { sent: true } }, seen) }));
    expect(screen.queryByLabelText(/Password/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Email me a link' }));
    await screen.findByText('Check your email');
    expect(seen).toEqual([['/auth/register', { email: 'ada@example.com' }]]);
  });

  it('finishes sign-up from the mailed link, then goes on with the invitation opened before', async () => {
    const auth = (state: AuthState) => fakeAuth(state, { options: async () => OPEN, ...answering({ '/auth/register/complete': { ...ACCOUNT, teams: [] }, '/invitations/inspect': { team_name: 'Team B', role: 'member', email: null } }) });
    show(auth({ mode: 'signed_out' }), { hash: `#invite=${TOKEN}` });
    await screen.findByText(/to accept the invitation/);
    cleanup();
    show(auth({ mode: 'signed_out' }), { hash: `#register=${'R'.repeat(43)}` });
    fireEvent.change(await screen.findByLabelText(/^Your name/), { target: { value: 'Ada L.' } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'a long enough password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await screen.findByText('Join “Team B” on A2A');
  });

  it('offers only what the server has, and explains a failed provider sign-in', async () => {
    show(fakeAuth({ mode: 'signed_out' }), { hash: '#sign-in-failed=account_exists' });
    expect((await screen.findByRole('alert')).textContent).toMatch(/Sign in the way you did before/);
    expect(screen.queryByRole('button', { name: /Google|Create an account|Forgot/ })).toBeNull();
    cleanup();
    show(fakeAuth({ mode: 'signed_out' }, { options: async () => OPEN }));
    await screen.findByRole('button', { name: 'Continue with Google' });
    await screen.findByRole('button', { name: 'Forgot password' });
  });

  it('asks for the password again before a sensitive change, then goes on by itself', async () => {
    let proven = false;
    const act = vi.fn(async (path: string) => {
      if (path === '/auth/confirm') proven = true;
      return path === '/auth/delete' && !proven ? { ok: false, code: 'recent_sign_in_required' } : { ok: true, data: {} };
    });
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }, { act: act as unknown as AuthApi['act'] }));
    await openSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete account' }));
    const confirm = screen.getByRole('button', { name: 'Delete my account' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
    fireEvent.click(confirm);
    fireEvent.change(await screen.findByLabelText('Confirm your password to continue'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await screen.findByRole('form', { name: 'Sign in' });
    expect(act.mock.calls.map(([path]) => path).filter((path) => path.startsWith('/auth/'))).toEqual(['/auth/delete', '/auth/confirm', '/auth/delete']);
  });
});

describe('workspaces', () => {
  const TWO: Account = { ...ACCOUNT, teams: [...ACCOUNT.teams, { team_id: 't2', name: 'Team B', role: 'member', sharing: 'nothing' }] };

  it('reads one workspace at a time and switches between them', async () => {
    const base = createFixtureApi({ now });
    const asked: (string | undefined)[] = [];
    const api: StatusApi = { ...base, listSessions: async (q) => { asked.push(q.team_id); return base.listSessions(q); } };
    show(fakeAuth({ mode: 'signed_in', account: TWO }), { api });
    await waitFor(() => expect(asked.at(-1)).toBe('t1'));
    fireEvent.change(await screen.findByLabelText('Workspace'), { target: { value: 't2' } });
    await waitFor(() => expect(asked.at(-1)).toBe('t2'));
    await openSettings();
    await screen.findByLabelText('Share with Team B');
    expect(screen.queryByRole('button', { name: 'Delete workspace' })).toBeNull();
  });

  it('shows teammates only as far as each shares', async () => {
    const people = [
      { name: 'Ada L.', role: 'owner', me: true, shares: true, connected: true, last_seen_at: REFERENCE_TIME, claude_code: 1, codex: 0, working: 1, needs_attention: 0 },
      { name: 'Grace', role: 'member', me: false, shares: false },
    ];
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }, answering({ '/teams/t1/people': people })));
    fireEvent.click(await screen.findByRole('button', { name: 'Team' }));
    expect((await screen.findByRole('listitem', { name: 'Ada L.' })).textContent).toMatch(/ConnectedClaude Code: 1 session1 working/);
    expect(screen.getByRole('listitem', { name: 'Grace' }).textContent).toBe('GracememberDoes not share with this workspace.');
  });

  it('needs the typed name to delete, and lets a new account create its first workspace', async () => {
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }));
    await openSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete workspace' }));
    const last = screen.getByRole('button', { name: 'Delete for good' }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText('Type Team A to confirm'), { target: { value: 'team a' } });
    expect(last.disabled).toBe(true);
    cleanup();
    const states: AuthState[] = [{ mode: 'signed_in', account: { ...ACCOUNT, teams: [] } }, { mode: 'signed_in', account: ACCOUNT }];
    show(fakeAuth(states[0] as AuthState, { state: async () => states.shift() as AuthState, options: async () => OPEN, ...answering({ '/workspaces': { team_id: 't1' } }) }));
    fireEvent.change(await screen.findByLabelText('Workspace name'), { target: { value: 'Team A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await screen.findByRole('heading', { name: 'Overview' });
  });
});

describe('connecting a computer', () => {
  it('survives signing in, shows the code and a warning, and approves for one workspace', async () => {
    const seen: [string, unknown][] = [];
    const auth = fakeAuth({ mode: 'signed_out' }, answering({ '/device/request': { user_code: 'BCDF-GHJK', label: 'Laptop' }, '/device/decide': { decided: true } }, seen));
    show(auth, { hash: '#connect=BCDF-GHJK' });
    await screen.findByText(/to connect your computer/);
    fireEvent.change(screen.getByLabelText('Email or login'), { target: { value: 'ada' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByLabelText('Code')).textContent).toBe('BCDF-GHJK');
    await screen.findByText(/Approve only if you started this yourself/);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByText(/Go back to the A2A app/);
    expect(localStorage.getItem('a2a-pending'), 'a reload does not offer the used code again').toBeNull();
    expect(seen.at(-1)).toEqual(['/device/decide', { user_code: 'BCDF-GHJK', decision: 'approve', team_id: 't1' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Open the dashboard' }));
    await screen.findByRole('heading', { name: 'Overview' });
    expect(localStorage.getItem('a2a-pending')).toBeNull();
  });

  it('says so when the code is unknown or expired', async () => {
    show(fakeAuth({ mode: 'signed_in', account: ACCOUNT }, answering({ '/device/request': { error: 'device_request_expired' } })), { hash: '#connect=BCDF-GHJK' });
    expect((await screen.findByRole('alert')).textContent).toMatch(/unknown or expired/);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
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
