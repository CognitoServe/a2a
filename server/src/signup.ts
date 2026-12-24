/**
 * Account lifecycle by email and provider (D-068): sign-up, password reset, address confirmation, Google and GitHub
 * accounts, and the list of login sessions.
 *
 * - Sign-up is email first: nothing is created, and no password is asked for, until the mailed link is opened. So nobody
 *   can prepare an account with someone else's address and a password they know.
 * - Whether an address has an account is told only to that address, by mail.
 * - A provider sign-in never joins an existing account by address alone. The person signs in as before and connects the
 *   provider in Settings; otherwise control of an address at a provider would be enough to take over an account.
 */

import { randomBytes, randomUUID } from 'node:crypto';

import type pg from 'pg';

import { isLogin, newSecret, replacePassword, sha256, type SignedIn } from './accounts.js';
import { audit } from './audit.js';
import type { ExternalUser, OAuthProvider } from './oauth.js';
import { hashPassword, passwordProblem, type PasswordProblem } from './passwords.js';
import { withTeams } from './scope.js';
import type { Queryable } from './state.js';

export type TokenPurpose = 'register' | 'reset' | 'email';
export const TOKEN_TTL_MS: Readonly<Record<TokenPurpose, number>> = { register: 24 * 60 * 60 * 1000, reset: 30 * 60 * 1000, email: 24 * 60 * 60 * 1000 };
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export async function createEmailToken(db: Queryable, purpose: TokenPurpose, email: string, userId: string | null): Promise<string> {
  const token = newSecret();
  await db.query('INSERT INTO email_tokens (token_hash, purpose, email, user_id, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))', [sha256(token), purpose, email, userId, TOKEN_TTL_MS[purpose] / 1000]);
  return token;
}

export async function userByEmail(db: Queryable, email: string): Promise<string | undefined> {
  return (await db.query<{ user_id: string }>('SELECT user_id::text AS user_id FROM users WHERE email = $1', [email])).rows[0]?.user_id;
}

/** Takes a token out of use; undefined when it is unknown, used or expired. Call inside the transaction that acts on it. */
async function useToken(client: Queryable, token: string, purpose: TokenPurpose): Promise<{ email: string; user_id: string | null } | undefined> {
  return (
    await client.query<{ email: string; user_id: string | null }>(
      'UPDATE email_tokens SET used_at = now() WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now() RETURNING email, user_id::text AS user_id',
      [sha256(token), purpose],
    )
  ).rows[0];
}

/** Looks at a token without using it, so that a weak password does not cost the person their link. */
async function peekToken(db: Queryable, token: string, purpose: TokenPurpose): Promise<{ email: string; user_id: string | null } | undefined> {
  return (await db.query<{ email: string; user_id: string | null }>('SELECT email, user_id::text AS user_id FROM email_tokens WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()', [sha256(token), purpose])).rows[0];
}

/**
 * A free login name made from the display name. Never from the address: owners and admins see login names, and the person
 * did not agree to show even part of their address.
 */
async function freeLogin(client: Queryable, displayName: string): Promise<string> {
  const letters = displayName.normalize('NFKD').toLowerCase().replace(/\s+/g, '.').replace(/[^a-z0-9.]/g, '').replace(/^\.+|\.+$/g, '').slice(0, 40);
  const base = letters.length >= 3 ? letters : 'user';
  for (let attempt = 0; ; attempt++) {
    const login = attempt === 0 ? base : `${base}-${randomBytes(3).toString('hex')}`;
    if (isLogin(login) && ((await client.query('SELECT 1 FROM users WHERE login = $1', [login])).rowCount ?? 0) === 0) return login;
    if (attempt > 20) throw new Error('no free login name');
  }
}

export type SignupResult = { readonly ok: true; readonly userId: string } | { readonly ok: false; readonly code: 'invalid_link' | PasswordProblem };

/** Creates the account of a mailed sign-up link. */
export async function completeSignup(pool: pg.Pool, token: string, displayName: string, password: string): Promise<SignupResult> {
  const pending = await peekToken(pool, token, 'register');
  if (pending === undefined) return { ok: false, code: 'invalid_link' };
  const problem = passwordProblem(password, pending.email.split('@')[0] ?? pending.email, displayName);
  if (problem !== undefined) return { ok: false, code: problem };
  const passwordHash = await hashPassword(password);
  return withTeams<SignupResult>(pool, [], async (client) => {
    const used = await useToken(client, token, 'register');
    if (used === undefined) return { ok: false, code: 'invalid_link' };
    const userId = randomUUID();
    const created = await client.query('INSERT INTO users (user_id, login, display_name, password_hash, email) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING', [userId, await freeLogin(client, displayName), displayName, passwordHash, used.email]);
    if ((created.rowCount ?? 0) === 0) return { ok: false, code: 'invalid_link' }; // the address got an account meanwhile
    await client.query("UPDATE email_tokens SET used_at = now() WHERE purpose = 'register' AND email = $1 AND used_at IS NULL", [used.email]);
    await audit(client, userId, 'account_created', userId);
    return { ok: true, userId };
  });
}

/** Sets a new password from a mailed reset link; ends every session. */
export async function resetPassword(pool: pg.Pool, token: string, password: string): Promise<SignupResult> {
  const pending = await peekToken(pool, token, 'reset');
  const user = pending?.user_id == null ? undefined : (await pool.query<{ login: string; display_name: string }>('SELECT login, display_name FROM users WHERE user_id = $1', [pending.user_id])).rows[0];
  if (user === undefined) return { ok: false, code: 'invalid_link' };
  const problem = passwordProblem(password, user.login, user.display_name);
  if (problem !== undefined) return { ok: false, code: problem };
  const passwordHash = await hashPassword(password);
  return withTeams<SignupResult>(pool, [], async (client) => {
    const used = await useToken(client, token, 'reset');
    // The address must still be the account's: a link mailed to an address given up since must not work.
    if (used?.user_id == null || (await userByEmail(client, used.email)) !== used.user_id) return { ok: false, code: 'invalid_link' };
    await replacePassword(client, used.user_id, passwordHash);
    return { ok: true, userId: used.user_id };
  });
}

/** Makes the address of a mailed confirmation link the account's; returns the previous one, to be told. */
export async function confirmEmail(pool: pg.Pool, token: string, userId: string): Promise<{ readonly email: string; readonly previous: string | null } | undefined> {
  return withTeams(pool, [], async (client) => {
    const pending = await peekToken(client, token, 'email');
    // Only while signed in to the account that asked: someone else's click must not attach their address to it.
    if (pending === undefined || pending.user_id !== userId || (await useToken(client, token, 'email')) === undefined) return undefined;
    const previous = (await client.query<{ email: string | null }>('SELECT email FROM users WHERE user_id = $1 FOR UPDATE', [userId])).rows[0]?.email ?? null;
    if ((await userByEmail(client, pending.email)) !== undefined) return undefined;
    await client.query('UPDATE users SET email = $2 WHERE user_id = $1', [userId, pending.email]);
    await client.query("UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", [userId]);
    await audit(client, userId, 'email_confirmed', userId);
    return { email: pending.email, previous };
  });
}

// ------------------------------------------------------------------------------------------------ providers

export interface OAuthStart {
  readonly state: string;
  /** Goes into a cookie of the browser that started; the callback must come from the same browser. */
  readonly browser: string;
  readonly verifier: string;
}

export async function startOAuth(db: Queryable, provider: OAuthProvider, options: { linkUserId?: string | undefined; invitation?: string | undefined; remember: boolean }): Promise<OAuthStart> {
  const start = { state: newSecret(), browser: newSecret(), verifier: newSecret() };
  await db.query('INSERT INTO oauth_states (state_hash, browser_hash, provider, verifier, link_user_id, invitation_hash, remember, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(secs => $8))', [
    sha256(start.state),
    sha256(start.browser),
    provider,
    start.verifier,
    options.linkUserId ?? null,
    options.invitation === undefined ? null : sha256(options.invitation),
    options.remember,
    OAUTH_STATE_TTL_MS / 1000,
  ]);
  return start;
}

export interface OAuthState {
  readonly provider: OAuthProvider;
  readonly verifier: string;
  readonly link_user_id: string | null;
  readonly invitation_hash: Buffer | null;
  readonly remember: boolean;
}

/** Ends a sign-in in progress; undefined when unknown, expired, already used, or started in another browser. */
export async function takeOAuthState(db: Queryable, provider: OAuthProvider, state: string, browser: string): Promise<OAuthState | undefined> {
  return (
    await db.query<OAuthState>(
      'DELETE FROM oauth_states WHERE state_hash = $1 AND browser_hash = $2 AND provider = $3 AND expires_at > now() RETURNING provider, verifier, link_user_id::text AS link_user_id, invitation_hash, remember',
      [sha256(state), sha256(browser), provider],
    )
  ).rows[0];
}

const cleanName = (value: string): string => {
  const name = [...value.normalize('NFKC').replace(/[\p{Cc}\p{Cf}@]/gu, '').replace(/\s+/g, ' ').trim()].slice(0, 80).join('').trim();
  return name === '' ? 'New user' : name;
};

export type ProviderSignIn = { readonly ok: true; readonly userId: string } | { readonly ok: false; readonly code: 'account_exists' | 'signup_closed' | 'identity_in_use' };

/** Signs in, connects (`link_user_id`) or creates the account of a provider's user. `mayCreate`: open sign-up. */
export async function signInExternal(pool: pg.Pool, state: OAuthState, external: ExternalUser, email: string, mayCreate: boolean): Promise<ProviderSignIn> {
  return withTeams<ProviderSignIn>(pool, [], async (client) => {
    const known = (await client.query<{ user_id: string }>('SELECT user_id::text AS user_id FROM identities WHERE provider = $1 AND subject = $2', [state.provider, external.subject])).rows[0]?.user_id;
    if (state.link_user_id !== null) {
      if (known === state.link_user_id) return { ok: true, userId: known };
      if (known !== undefined) return { ok: false, code: 'identity_in_use' };
      const linked = await client.query('INSERT INTO identities (provider, subject, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [state.provider, external.subject, state.link_user_id]);
      if ((linked.rowCount ?? 0) === 0) return { ok: false, code: 'identity_in_use' };
      await audit(client, state.link_user_id, 'identity_linked', state.link_user_id);
      return { ok: true, userId: state.link_user_id };
    }
    if (known !== undefined) return { ok: true, userId: known };
    if ((await userByEmail(client, email)) !== undefined) return { ok: false, code: 'account_exists' };
    if (!mayCreate) {
      const invited =
        state.invitation_hash !== null &&
        ((await client.query('SELECT 1 FROM invitations WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() AND (email IS NULL OR email = $2)', [state.invitation_hash, email])).rowCount ?? 0) > 0;
      if (!invited) return { ok: false, code: 'signup_closed' };
    }
    const userId = randomUUID();
    await client.query('INSERT INTO users (user_id, login, display_name, password_hash, email) VALUES ($1, $2, $3, NULL, $4)', [userId, await freeLogin(client, cleanName(external.name)), cleanName(external.name), email]);
    await client.query('INSERT INTO identities (provider, subject, user_id) VALUES ($1, $2, $3)', [state.provider, external.subject, userId]);
    await audit(client, userId, 'account_created', userId);
    return { ok: true, userId };
  });
}

export async function listIdentities(db: Queryable, userId: string): Promise<OAuthProvider[]> {
  return (await db.query<{ provider: OAuthProvider }>('SELECT provider FROM identities WHERE user_id = $1 ORDER BY provider', [userId])).rows.map((row) => row.provider);
}

/** Disconnects a provider, unless it is the only way left to sign in. */
export async function unlinkIdentity(pool: pg.Pool, userId: string, provider: OAuthProvider): Promise<'unlinked' | 'not_found' | 'last_sign_in_method'> {
  return withTeams(pool, [], async (client) => {
    const user = (await client.query<{ has_password: boolean }>('SELECT password_hash IS NOT NULL AS has_password FROM users WHERE user_id = $1 FOR UPDATE', [userId])).rows[0];
    const linked = await listIdentities(client, userId);
    if (!linked.includes(provider)) return 'not_found';
    if (user?.has_password !== true && linked.length === 1) return 'last_sign_in_method';
    await client.query('DELETE FROM identities WHERE user_id = $1 AND provider = $2', [userId, provider]);
    await audit(client, userId, 'identity_unlinked', userId);
    return 'unlinked';
  });
}

// ------------------------------------------------------------------------------------------------- sessions

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export interface SessionListing {
  readonly session_id: string;
  readonly client: string | null;
  readonly created_at: string;
  readonly last_used_at: string;
  readonly current: boolean;
}

export async function listSessions(db: Queryable, user: SignedIn): Promise<SessionListing[]> {
  return (
    await db.query<SessionListing>(
      `SELECT session_id::text AS session_id, client, ${ISO('created_at')} AS created_at, ${ISO('last_used_at')} AS last_used_at, session_id = $2::uuid AS current FROM login_sessions
       WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() AND last_used_at > now() - make_interval(secs => idle_seconds) ORDER BY last_used_at DESC LIMIT 50`,
      [user.userId, user.sessionId],
    )
  ).rows;
}

/** Ends one of the user's sessions, or with `others` every one except the current. */
export async function revokeSessions(pool: pg.Pool, user: SignedIn, target: string | 'others'): Promise<number> {
  return withTeams(pool, [], async (client) => {
    const ended =
      target === 'others'
        ? await client.query('UPDATE login_sessions SET revoked_at = now() WHERE user_id = $1 AND session_id <> $2 AND revoked_at IS NULL', [user.userId, user.sessionId])
        : await client.query('UPDATE login_sessions SET revoked_at = now() WHERE user_id = $1 AND session_id = $2 AND revoked_at IS NULL', [user.userId, target]);
    if ((ended.rowCount ?? 0) > 0) await audit(client, user.userId, 'session_revoked', user.userId);
    return ended.rowCount ?? 0;
  });
}

/** Records that this session's person proved again who they are (their password). */
export async function markRecent(db: Queryable, sessionId: string): Promise<void> {
  await db.query('UPDATE login_sessions SET authenticated_at = now() WHERE session_id = $1', [sessionId]);
}

/** "Edge on Windows": enough to recognise a sign-in, from fixed lists only, so no client text is stored. */
export function describeClient(userAgent: string | undefined): string | undefined {
  if (userAgent === undefined) return undefined;
  const pick = (names: readonly (readonly [RegExp, string])[]) => names.find(([pattern]) => pattern.test(userAgent))?.[1];
  const browser = pick([[/Edg(e|A|iOS)?\//, 'Edge'], [/OPR\//, 'Opera'], [/Firefox\/|FxiOS\//, 'Firefox'], [/Chrome\/|CriOS\//, 'Chrome'], [/Safari\//, 'Safari']]) ?? 'Browser';
  const system = pick([[/Windows/, 'Windows'], [/Android/, 'Android'], [/iPhone|iPad/, 'iOS'], [/Mac OS X/, 'macOS'], [/Linux/, 'Linux']]);
  return system === undefined ? browser : `${browser} on ${system}`;
}
