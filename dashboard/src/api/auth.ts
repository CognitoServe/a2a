/**
 * Dashboard sign-in client (D-037 step 7c). Team mode only: the A2A server serves the dashboard and the API on
 * one origin and keeps the login session in an `HttpOnly` cookie, so this code never sees a credential. Every
 * request that changes state carries `X-A2A: 1`, which the server requires (with Origin) against CSRF. Through
 * the development proxy these routes do not exist (404): the dashboard then runs without sign-in.
 */

import type { Provider } from './types.ts';

export type Role = 'owner' | 'admin' | 'member';
export type ProviderName = 'google' | 'github';

export interface Team {
  readonly team_id: string;
  readonly name: string;
  readonly role: Role;
  /** What the signed-in user shares with this team (D-010). */
  readonly sharing: Sharing;
}

export type Sharing = 'nothing' | 'status_only' | 'activity';

export interface Account {
  readonly user: { readonly login: string; readonly display_name: string; readonly email?: string | null; readonly has_password?: boolean };
  readonly teams: readonly Team[];
}

/** What this server offers people who are not signed in. */
export interface AuthOptions {
  readonly signup: 'open' | 'invite';
  readonly register: boolean;
  readonly email: boolean;
  readonly providers: readonly ProviderName[];
}

export interface InvitationInfo {
  readonly team_name: string;
  readonly role: Role;
  readonly email: string | null;
}
export interface Invitation {
  readonly invitation_id: string;
  readonly role: Role;
  readonly email: string | null;
  readonly max_uses: number;
  readonly uses: number;
  readonly expires_at: string;
  readonly created_by: string | null;
}
export interface Project {
  readonly repository: string;
  readonly shared: boolean;
}
/** A member of a workspace as its members may see them. Someone who shares nothing has a name and role only. */
export interface Person {
  readonly name: string;
  readonly role: Role;
  readonly me: boolean;
  readonly shares: boolean;
  readonly connected?: boolean;
  readonly last_seen_at?: string | null;
  readonly claude_code?: number;
  readonly codex?: number;
  readonly antigravity?: number;
  readonly working?: number;
  readonly needs_attention?: number;
}
/** What is new in a workspace for the reader, as far as they want to hear of it, and their choices (D-080). */
export interface TeamNotices {
  readonly handoffs: number;
  readonly posts: number;
  readonly overlaps: number;
  readonly notify: readonly string[];
  readonly share_usage: boolean;
}
export interface Overlap {
  readonly repository: string;
  readonly me: boolean;
  readonly sessions: readonly { readonly owner: string; readonly me: boolean; readonly provider: Provider; readonly branch: string | null; readonly session_ref: string; readonly last_event_at: string }[];
}
export interface TeamFeed {
  readonly feed: readonly { readonly at: string; readonly what: string; readonly who: string; readonly me: boolean; readonly provider: Provider | null; readonly repository: string | null; readonly session_ref: string | null; readonly title: string | null }[];
  readonly overlaps: readonly Overlap[];
  readonly projects: readonly { readonly repository: string; readonly sessions: number; readonly open: number; readonly people: readonly string[]; readonly providers: readonly Provider[]; readonly last_event_at: string }[];
}
/** A text its author wrote and shared. */
export interface Post {
  readonly post_id: string;
  readonly kind: 'handoff' | 'summary' | 'standup';
  readonly title: string;
  readonly body: string;
  readonly author: string;
  readonly mine: boolean;
  readonly recipient: string | null;
  readonly to_me: boolean;
  readonly repository: string | null;
  readonly session_ref: string | null;
  readonly state: string;
  readonly state_by: string | null;
  readonly i_answered: boolean;
  readonly created_at: string;
}
export interface SharedProject {
  readonly people: readonly { readonly name: string; readonly sessions: number; readonly last_event_at: string; readonly branches: readonly string[] }[];
  readonly days: readonly { readonly day: string; readonly provider: Provider; readonly sessions: number }[];
  readonly sessions: readonly { readonly session_ref: string; readonly owner: string; readonly provider: Provider; readonly status: string; readonly branch: string | null; readonly last_event_at: string }[];
  readonly overlaps: readonly Overlap[];
  readonly posts: readonly Post[];
}
export interface Standup {
  readonly people: readonly {
    readonly name: string;
    readonly me: boolean;
    readonly waiting: number;
    readonly projects: readonly { readonly repository: string | null; readonly sessions: number; readonly providers: readonly Provider[] }[];
    readonly notes: readonly { readonly kind: string; readonly title: string; readonly body: string; readonly repository: string | null }[];
  }[];
}
export interface TeamUsage {
  readonly days: number;
  readonly members: number;
  readonly sharing: number;
  readonly i_share: boolean;
  readonly usage: readonly { readonly name: string; readonly me: boolean; readonly provider: Provider; readonly day: string; readonly sessions: number; readonly prompts: number; readonly tool_runs: number; readonly failures: number }[];
}
export interface HistoryEntry {
  readonly at: string;
  readonly action: string;
  readonly actor: string | null;
  readonly person: string | null;
}
export interface SignIn {
  readonly session_id: string;
  readonly client: string | null;
  readonly created_at: string;
  readonly last_used_at: string;
  readonly current: boolean;
}

export type AuthState = { readonly mode: 'development' } | { readonly mode: 'signed_out' } | { readonly mode: 'signed_in'; readonly account: Account } | { readonly mode: 'unreachable' };

/** Fixed messages for the codes the sign-in routes return; anything else is shown as a generic failure. */
export const AUTH_MESSAGE: Readonly<Record<string, string>> = {
  invalid_credentials: 'Wrong name, email or password, or the account is locked for 15 minutes after repeated failures.',
  invalid_enrollment_code: 'This enrollment code is invalid, already used or expired.',
  not_found: 'Not found, or not yours to change.',
  invalid_invitation: 'This invitation is invalid, already used or expired. Ask for a new one.',
  invalid_login: 'Logins are 3–64 characters: lower-case letters, digits, “.”, “_” or “-”, starting with a letter or digit.',
  invalid_display_name: 'Display names are 1–80 characters: no “@”, control characters, unusual letter forms, or double or surrounding spaces.',
  login_taken: 'That login is taken.',
  already_member: 'You are already a member of that team.',
  last_owner: 'A workspace needs an owner. Make someone else an owner first, or delete the workspace.',
  invitation_for_other_address: 'This invitation is for another email address. Sign in with the account that uses it, or ask for a new invitation.',
  invalid_link: 'This link is invalid, already used or expired. Ask for a new one.',
  invalid_email: 'That does not look like an email address.',
  email_unavailable: 'The email could not be sent. This server may not be set up for email; ask its administrator.',
  signup_closed: 'This server is by invitation only. Ask a workspace owner for an invitation.',
  recent_sign_in_required: 'Confirm that it is you first.',
  last_sign_in_method: 'This is your only way to sign in. Set a password first.',
  invalid_workspace_name: 'Workspace names are 1–60 characters, without control characters or extra spaces.',
  name_mismatch: 'The name does not match.',
  workspace_limit: 'You already own ten workspaces.',
  device_request_expired: 'This code is unknown or expired. Start again in the A2A app.',
  account_exists: 'An account with this email address already exists. Sign in the way you did before, then connect Google or GitHub under Settings.',
  identity_in_use: 'That Google or GitHub account already belongs to another A2A account.',
  expired: 'The sign-in took too long or was started in another browser. Try again.',
  cancelled: 'The sign-in was cancelled.',
  provider: 'Google or GitHub did not confirm who you are, or has no verified email address for you. Try again, or sign in another way.',
  unreachable: 'The A2A server cannot be reached. Check your connection and try again. Your agents and your personal history are not affected.',
  storage_unavailable: 'The A2A server is busy. Try again in a moment.',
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
  readonly role: Role;
}

export type AuthResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly code: string };

export interface AuthApi {
  state(): Promise<AuthState>;
  options(): Promise<AuthOptions>;
  login(login: string, password: string, remember?: boolean): Promise<AuthResult<Account>>;
  accept(token: string, account?: { login: string; display_name: string; password: string }): Promise<AuthResult<Account>>;
  logout(): Promise<void>;
  /** Every other route that changes something: `path` below `/api/v1`, string values only. */
  act<T = unknown>(path: string, body: Readonly<Record<string, string>>): Promise<AuthResult<T>>;
  /** Every other route that reads: the answer's `field`. */
  read<T>(path: string, field?: string): Promise<AuthResult<T>>;
  invite(teamId: string, role: Role, options?: { email?: string; uses?: string; days?: string }): Promise<AuthResult<{ token?: string; sent?: boolean; expires_at: string }>>;
  enrollmentCode(teamId: string): Promise<AuthResult<{ code: string; expires_at: string }>>;
  setSharing(teamId: string, sharing: Sharing): Promise<AuthResult<unknown>>;
  devices(): Promise<AuthResult<readonly Device[]>>;
  /** Owners and admins only. */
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

  async function read<T>(path: string, field?: string): Promise<AuthResult<T>> {
    try {
      const response = await doFetch(`/api/v1${path}`, { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
      const data: unknown = await response.json().catch(() => undefined);
      const value = field === undefined ? data : isObject(data) && Array.isArray(data[field]) ? data[field] : undefined;
      if (response.ok && isObject(data) && value !== undefined) return { ok: true, data: value as T };
      return { ok: false, code: isObject(data) && typeof data['error'] === 'string' ? data['error'] : 'internal_error' };
    } catch {
      return { ok: false, code: 'unreachable' };
    }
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
    async options() {
      const result = await read<AuthOptions>('/auth/options');
      const usable = result.ok && Array.isArray(result.data.providers) ? result.data : undefined;
      return usable ?? { signup: 'invite', register: false, email: false, providers: [] };
    },
    login: (login, password, remember = false) => send('/api/v1/auth/login', { login, password, ...(remember ? { remember: 'yes' } : {}) }, isAccount),
    accept: (token, account) => send('/api/v1/auth/accept', account === undefined ? { token } : { token, ...account }, isAccount),
    async logout() {
      await send('/api/v1/auth/logout', {}, (v): v is unknown => true);
    },
    act: <T,>(path: string, body: Readonly<Record<string, string>>) => send(`/api/v1${path}`, body, (v): v is T => isObject(v)),
    read,
    invite: (teamId, role, options = {}) =>
      send('/api/v1/invitations', { team_id: teamId, role, ...options }, (v): v is { token?: string; sent?: boolean; expires_at: string } => isObject(v) && typeof v['expires_at'] === 'string'),
    enrollmentCode: (teamId) =>
      send('/api/v1/enrollment-codes', { team_id: teamId }, (v): v is { code: string; expires_at: string } => isObject(v) && typeof v['code'] === 'string' && typeof v['expires_at'] === 'string'),
    setSharing: (teamId, sharing) => send('/api/v1/sharing', { team_id: teamId, sharing }, (v): v is unknown => isObject(v)),
    devices: () => read<readonly Device[]>('/reporters', 'reporters'),
    members: (teamId) => read<readonly Member[]>(`/teams/${encodeURIComponent(teamId)}/members`, 'members'),
    removeMember: (teamId, login) => send(`/api/v1/teams/${encodeURIComponent(teamId)}/members/remove`, { login }, (v): v is unknown => isObject(v)),
    revokeDevice: (reporterId) => send(`/api/v1/reporters/${encodeURIComponent(reporterId)}/revoke`, {}, (v): v is unknown => isObject(v)),
  };
}
