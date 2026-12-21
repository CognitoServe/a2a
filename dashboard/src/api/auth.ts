/**
 * Dashboard sign-in client (D-037 step 7c). Team mode only: the A2A server serves the dashboard and the API on
 * one origin and keeps the login session in an `HttpOnly` cookie, so this code never sees a credential. Every
 * request that changes state carries `X-A2A: 1`, which the server requires (with Origin) against CSRF. Through
 * the development proxy these routes do not exist (404): the dashboard then runs without sign-in.
 */

export interface Team {
  readonly team_id: string;
  readonly name: string;
  readonly role: 'admin' | 'member';
  /** What the signed-in user shares with this team (D-010). */
  readonly sharing: Sharing;
}

export type Sharing = 'nothing' | 'status_only';

export interface Account {
  readonly user: { readonly login: string; readonly display_name: string };
  readonly teams: readonly Team[];
}

export type AuthState = { readonly mode: 'development' } | { readonly mode: 'signed_out' } | { readonly mode: 'signed_in'; readonly account: Account } | { readonly mode: 'unreachable' };

/** Fixed messages for the codes the sign-in routes return; anything else is shown as a generic failure. */
export const AUTH_MESSAGE: Readonly<Record<string, string>> = {
  invalid_credentials: 'Wrong login or password, or the account is locked for 15 minutes after repeated failures.',
  invalid_enrollment_code: 'This enrollment code is invalid, already used or expired.',
  not_found: 'Not found, or not yours to change.',
  invalid_invitation: 'This invitation is invalid, already used or expired. Ask an admin for a new one.',
  invalid_login: 'Logins are 3–64 characters: lower-case letters, digits, “.”, “_” or “-”, starting with a letter or digit.',
  invalid_display_name: 'Display names are 1–80 characters: no “@”, control characters, unusual letter forms, or double or surrounding spaces.',
  login_taken: 'That login is taken.',
  already_member: 'You are already a member of that team.',
  last_admin: 'A team needs at least one admin. Make someone else an admin first.',
  password_too_short: 'Passwords need at least 12 characters.',
  password_too_long: 'Passwords can have at most 256 characters.',
  password_too_common: 'That password is too common or contains your login or name.',
  forbidden: 'The request was refused.',
  rate_limited: 'Too many requests. Wait a minute and try again.',
  unauthorized: 'Your session has ended. Sign in again.',
};

/** An enrolled reporter installation (D-037 step 7d): the owner's own, or any of a team the user administers. */
export interface Device {
  readonly reporter_id: string;
  readonly team_id: string;
  readonly owner: string;
  readonly label: string | null;
  readonly enrolled_at: string;
  readonly rotated_at: string;
  readonly revoked_at: string | null;
  readonly mine: boolean;
}

export interface Member {
  readonly login: string;
  readonly display_name: string;
  readonly role: 'admin' | 'member';
}

export type AuthResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly code: string };

export interface AuthApi {
  state(): Promise<AuthState>;
  login(login: string, password: string): Promise<AuthResult<Account>>;
  accept(token: string, account?: { login: string; display_name: string; password: string }): Promise<AuthResult<Account>>;
  logout(): Promise<void>;
  invite(teamId: string, role: 'admin' | 'member'): Promise<AuthResult<{ token: string; expires_at: string }>>;
  enrollmentCode(teamId: string): Promise<AuthResult<{ code: string; expires_at: string }>>;
  setSharing(teamId: string, sharing: Sharing): Promise<AuthResult<unknown>>;
  devices(): Promise<AuthResult<readonly Device[]>>;
  /** Admins only. */
  members(teamId: string): Promise<AuthResult<readonly Member[]>>;
  removeMember(teamId: string, login: string): Promise<AuthResult<unknown>>;
  revokeDevice(reporterId: string): Promise<AuthResult<unknown>>;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isAccount = (value: unknown): value is Account => isObject(value) && isObject(value['user']) && Array.isArray(value['teams']);

export function createAuthApi(options: { readonly fetch?: typeof fetch } = {}): AuthApi {
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  async function send<T>(path: string, body: unknown, valid: (value: unknown) => value is T): Promise<AuthResult<T>> {
    let response: Response;
    try {
      response = await doFetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-a2a': '1' },
        body: JSON.stringify(body),
      });
    } catch {
      return { ok: false, code: 'unreachable' };
    }
    const data: unknown = await response.json().catch(() => undefined);
    if (response.ok && valid(data)) return { ok: true, data };
    return { ok: false, code: isObject(data) && typeof data['error'] === 'string' ? data['error'] : 'internal_error' };
  }

  return {
    async state() {
      let response: Response;
      try {
        response = await doFetch('/api/v1/auth/me', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
      } catch {
        return { mode: 'unreachable' };
      }
      if (response.status === 404) return { mode: 'development' };
      if (response.status === 401) return { mode: 'signed_out' };
      const data: unknown = await response.json().catch(() => undefined);
      return response.ok && isAccount(data) ? { mode: 'signed_in', account: data } : { mode: 'unreachable' };
    },
    login: (login, password) => send('/api/v1/auth/login', { login, password }, isAccount),
    accept: (token, account) => send('/api/v1/auth/accept', account === undefined ? { token } : { token, ...account }, isAccount),
    async logout() {
      await send('/api/v1/auth/logout', {}, (v): v is unknown => true);
    },
    invite: (teamId, role) =>
      send('/api/v1/invitations', { team_id: teamId, role }, (v): v is { token: string; expires_at: string } => isObject(v) && typeof v['token'] === 'string' && typeof v['expires_at'] === 'string'),
    enrollmentCode: (teamId) =>
      send('/api/v1/enrollment-codes', { team_id: teamId }, (v): v is { code: string; expires_at: string } => isObject(v) && typeof v['code'] === 'string' && typeof v['expires_at'] === 'string'),
    setSharing: (teamId, sharing) => send('/api/v1/sharing', { team_id: teamId, sharing }, (v): v is unknown => isObject(v)),
    async devices() {
      try {
        const response = await doFetch('/api/v1/reporters', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
        const data: unknown = await response.json().catch(() => undefined);
        if (response.ok && isObject(data) && Array.isArray(data['reporters'])) return { ok: true, data: data['reporters'] as Device[] };
        return { ok: false, code: isObject(data) && typeof data['error'] === 'string' ? data['error'] : 'internal_error' };
      } catch {
        return { ok: false, code: 'unreachable' };
      }
    },
    async members(teamId) {
      try {
        const response = await doFetch(`/api/v1/teams/${encodeURIComponent(teamId)}/members`, { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
        const data: unknown = await response.json().catch(() => undefined);
        if (response.ok && isObject(data) && Array.isArray(data['members'])) return { ok: true, data: data['members'] as Member[] };
        return { ok: false, code: isObject(data) && typeof data['error'] === 'string' ? data['error'] : 'internal_error' };
      } catch {
        return { ok: false, code: 'unreachable' };
      }
    },
    removeMember: (teamId, login) => send(`/api/v1/teams/${encodeURIComponent(teamId)}/members/remove`, { login }, (v): v is unknown => isObject(v)),
    revokeDevice: (reporterId) => send(`/api/v1/reporters/${encodeURIComponent(reporterId)}/revoke`, {}, (v): v is unknown => isObject(v)),
  };
}
