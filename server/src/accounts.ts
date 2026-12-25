/**
 * Dashboard accounts (D-037 §6, step 7c): invitations, sign-in with lockout, login sessions and memberships.
 * Secrets are random, shown once and stored only as SHA-256 (tokens) or scrypt (passwords). Every failure to
 * sign in looks the same to the client (`invalid_credentials`).
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type pg from 'pg';

import { audit } from './audit.js';
import { createRateLimiter } from './rate-limit.js';
import { dummyHash, hashPassword, inHashingSlot, passwordProblem, verifyPassword, type PasswordProblem } from './passwords.js';
import { setTeams, withTeams } from './scope.js';
import type { Queryable } from './state.js';

export const INVITATION_TTL_MS = 24 * 60 * 60 * 1000;
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
export const SESSION_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const LOCKOUT_FAILURES = 10;
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
/** `last_used_at` is written at most this often per session. */
const TOUCH_MS = 60 * 1000;

/** Owners manage everything, admins manage members and invitations, members only themselves (D-069). */
export type Role = 'owner' | 'admin' | 'member';
export const isRole = (value: unknown): value is Role => value === 'owner' || value === 'admin' || value === 'member';

export const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();
/** SHA-256 in hexadecimal: names something to a client without giving its database IDs. */
export const fingerprint = (value: string) => sha256(value).toString('hex');
/** 256-bit random, URL- and cookie-safe. */
export const newSecret = () => randomBytes(32).toString('base64url');
export const isSecret = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export const LOGIN_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/;
export const isLogin = (value: unknown): value is string => typeof value === 'string' && LOGIN_PATTERN.test(value);
/**
 * No control or invisible characters, look-alike compatibility forms (NFKC) or double spaces, and no `@`: the
 * dashboard adds ` @login` to equal names (`SHOWN_NAME`), so a name must not be able to contain that itself.
 */
export const isDisplayName = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() === value && [...value].length >= 1 && [...value].length <= 80 && !/[\p{Cc}\p{Cf}@]|\s\s/u.test(value) && value.normalize('NFKC') === value;

/** SQL: the display name of user `u` in the team `team` (a column), with ` @login` when another member has the same name. */
export const SHOWN_NAME = (team: string) => `CASE WHEN EXISTS (
    SELECT 1 FROM memberships same JOIN users other ON other.user_id = same.user_id
    WHERE same.team_id = ${team} AND other.user_id <> u.user_id AND lower(other.display_name) = lower(u.display_name))
  THEN u.display_name || ' @' || u.login ELSE u.display_name END`;

/** What a member shares with a team (D-010). `activity` adds activity categories to the status; it is never a default. */
export type Sharing = 'nothing' | 'status_only' | 'activity';
export const isSharing = (value: unknown): value is Sharing => value === 'nothing' || value === 'status_only' || value === 'activity';

/** Lower-cased address, or undefined for anything that is not a plain `name@domain`. */
export function parseEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(email) ? email : undefined;
}

export interface Membership {
  readonly team_id: string;
  readonly team_name: string;
  readonly role: Role;
  readonly sharing: Sharing;
}

export interface SignedIn {
  readonly userId: string;
  readonly login: string;
  readonly displayName: string;
  /** Always an address the person proved to control. */
  readonly email: string | null;
  readonly hasPassword: boolean;
  /** This login session, as named in the list of sessions. */
  readonly sessionId: string;
  /** Signed in (or confirmed the password) within the last minutes: enough for actions that need a fresh proof. */
  readonly recent: boolean;
  readonly memberships: readonly Membership[];
}

export interface InvitationOptions {
  /** Only an account with this address may use it. */
  readonly email?: string | undefined;
  readonly maxUses?: number;
  readonly ttlMs?: number;
}

/** Creates an invitation to `teamId` with `role`, single use unless `maxUses` says otherwise; returns the token (shown once). */
export async function createInvitation(db: Queryable, teamId: string, role: Role, createdBy: string | undefined, options: InvitationOptions = {}): Promise<{ token: string; expiresAt: string }> {
  const token = newSecret();
  const result = await db.query<{ expires_at: string }>(
    `INSERT INTO invitations (token_hash, team_id, role, created_by, expires_at, email, max_uses)
     VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5), $6, $7)
     RETURNING to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at`,
    [sha256(token), teamId, role, createdBy ?? null, (options.ttlMs ?? INVITATION_TTL_MS) / 1000, options.email ?? null, options.maxUses ?? 1],
  );
  await audit(db, createdBy ?? null, 'invitation_created', teamId, teamId);
  return { token, expiresAt: result.rows[0]?.expires_at ?? '' };
}

export type AcceptResult =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly code: 'invalid_invitation' | 'invitation_for_other_address' | 'login_taken' | 'already_member' | PasswordProblem };

/**
 * Uses an invitation: either for a new account (`account` given) or for the signed-in user `existingUserId`.
 * The invitation is consumed in the same transaction that creates the membership, so it works once.
 */
export async function acceptInvitation(
  pool: pg.Pool,
  token: string,
  target: { readonly existingUserId: string } | { readonly login: string; readonly displayName: string; readonly password: string },
): Promise<AcceptResult> {
  if ('password' in target) {
    const problem = passwordProblem(target.password, target.login, target.displayName);
    if (problem !== undefined) return { ok: false, code: problem };
  }
  // Checked before hashing, so that only the holder of an invitation can cause that work. It is hashed before the
  // transaction: scrypt takes a while and must not hold the invitation's row lock.
  const usable = await pool.query('SELECT 1 FROM invitations WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()', [sha256(token)]);
  if (usable.rowCount === 0) return { ok: false, code: 'invalid_invitation' };
  const passwordHash = 'password' in target ? await hashPassword(target.password) : undefined;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const invitation = (
      await client.query<{ team_id: string; role: Role; email: string | null }>(
        'SELECT team_id::text AS team_id, role, email FROM invitations WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE',
        [sha256(token)],
      )
    ).rows[0];
    if (invitation === undefined) {
      await client.query('ROLLBACK');
      return { ok: false, code: 'invalid_invitation' };
    }
    let userId: string;
    if ('existingUserId' in target) {
      userId = target.existingUserId;
      if (invitation.email !== null && ((await client.query('SELECT 1 FROM users WHERE user_id = $1 AND email = $2', [userId, invitation.email])).rowCount ?? 0) === 0) {
        await client.query('ROLLBACK');
        return { ok: false, code: 'invitation_for_other_address' };
      }
      const member = await client.query('SELECT 1 FROM memberships WHERE team_id = $1 AND user_id = $2', [invitation.team_id, userId]);
      if ((member.rowCount ?? 0) > 0) {
        await client.query('ROLLBACK');
        return { ok: false, code: 'already_member' };
      }
    } else {
      userId = randomUUID();
      // A mailed invitation proves the address: its link was sent there and nowhere else.
      if (invitation.email !== null && ((await client.query('SELECT 1 FROM users WHERE email = $1', [invitation.email])).rowCount ?? 0) > 0) {
        await client.query('ROLLBACK');
        return { ok: false, code: 'invitation_for_other_address' };
      }
      const inserted = await client.query('INSERT INTO users (user_id, login, display_name, password_hash, email) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (login) DO NOTHING', [
        userId,
        target.login,
        target.displayName,
        passwordHash,
        invitation.email,
      ]);
      if ((inserted.rowCount ?? 0) === 0) {
        await client.query('ROLLBACK');
        return { ok: false, code: 'login_taken' };
      }
    }
    // Someone who comes back to a team starts by sharing nothing if sessions of theirs are still stored there: the
    // default would show the team what they may have chosen to hide before they left (their choice ended with the
    // old membership). They can share again with one click.
    await setTeams(client, [invitation.team_id]);
    await client.query(
      `INSERT INTO memberships (team_id, user_id, role, sharing)
       SELECT $1, $2, $3, CASE WHEN EXISTS (SELECT 1 FROM session_owners WHERE team_id = $1 AND user_id = $2) THEN 'nothing' ELSE 'status_only' END`,
      [invitation.team_id, userId, invitation.role],
    );
    await client.query('UPDATE invitations SET uses = uses + 1, used_at = CASE WHEN uses + 1 >= max_uses THEN now() END WHERE token_hash = $1', [sha256(token)]);
    await audit(client, userId, 'invitation_accepted', invitation.team_id, invitation.team_id);
    await client.query('COMMIT');
    return { ok: true, userId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** Who is trying a password (D-084): decides which limit counts the attempt, never whether the password is needed. */
export interface PasswordAttempt {
  /** The network address (`sourceKey`); kept in memory only. */
  readonly source?: string;
  /** The secret of a browser that signed in before (`rememberBrowser`). */
  readonly browser?: string | undefined;
  /** Confirming the password within a login session of this user. */
  readonly signedInUser?: string;
  readonly onUnknown?: () => Promise<void>;
}

/** One address may try one account this often: half the account's own limit, so one address alone cannot lock it. */
export const SOURCE_ATTEMPTS = 5;
const perWindow = (attempts: number) => createRateLimiter((attempts * 60_000) / LOCKOUT_WINDOW_MS, Date.now, attempts);
const sourceAttempts = perWindow(SOURCE_ATTEMPTS);
const sessionAttempts = perWindow(LOCKOUT_FAILURES);

/**
 * Checks a login name (or address) and password. An account without a password never matches. Unknown accounts, wrong passwords and locked accounts all return undefined and
 * take about as long (one scrypt). Every attempt is counted *before* its password is checked, so simultaneous attempts
 * cannot get past a limit. Within LOCKOUT_WINDOW_MS an account admits:
 * - LOCKOUT_FAILURES attempts without a success from browsers it does not know, all addresses together, and
 *   SOURCE_ATTEMPTS of them from one address; then it is locked for them, even for the right password;
 * - LOCKOUT_FAILURES from each browser that signed in before, and from each signed-in user confirming their password.
 *   Strangers cannot use these up, so they cannot lock the owner out (PR-06).
 * Failures of a known account are audited, which these limits bound; `onUnknown` is called for a login that has no account.
 * Throws `RateLimitedError`, counting nothing, when too many passwords are being checked.
 */
export async function checkPassword(db: Queryable, login: string, password: string, by: PasswordAttempt = {}): Promise<string | undefined> {
  const dummy = await dummyHash();
  return inHashingSlot(async () => {
    const known = await knownAttempt(db, login, by);
    if (known !== undefined) {
      const matches = await verifyPassword(password, known.admitted ? (known.hash ?? dummy) : dummy);
      if (matches && known.admitted && known.hash !== null) {
        await known.succeeded();
        return known.userId;
      }
      if (known.admitted) await audit(db, null, 'login_failed', known.userId);
      return undefined;
    }
    // By account, not by what was typed: a login name and an address must not count separately.
    const account = (await db.query<{ user_id: string }>('SELECT user_id::text AS user_id FROM users WHERE login = $1 OR email = $1', [login])).rows[0]?.user_id;
    const pair = `${account ?? login}|${by.source ?? ''}`;
    if (by.source !== undefined && !sourceAttempts.take(pair)) {
      await verifyPassword(password, dummy);
      return undefined;
    }
    const attempt = (
      await db.query<{ user_id: string; password_hash: string | null; attempts: number }>(
        `UPDATE users SET
           failed_logins = CASE WHEN failures_since >= now() - make_interval(secs => $2) THEN failed_logins + 1 ELSE 1 END,
           failures_since = CASE WHEN failures_since >= now() - make_interval(secs => $2) THEN failures_since ELSE now() END,
           locked_until = CASE WHEN failures_since >= now() - make_interval(secs => $2) AND failed_logins + 1 >= $3 THEN now() + make_interval(secs => $2) END
         WHERE (login = $1 OR email = $1) AND (locked_until IS NULL OR locked_until <= now())
         RETURNING user_id::text AS user_id, password_hash, failed_logins AS attempts`,
        [login, LOCKOUT_WINDOW_MS / 1000, LOCKOUT_FAILURES],
      )
    ).rows[0];
    const matches = await verifyPassword(password, attempt?.password_hash ?? dummy);
    if (attempt === undefined) {
      if (account === undefined) await by.onUnknown?.();
      return undefined;
    }
    if (matches) {
      if (by.source !== undefined) sourceAttempts.charge(pair, -SOURCE_ATTEMPTS);
      await db.query('UPDATE users SET failed_logins = 0, failures_since = NULL, locked_until = NULL WHERE user_id = $1', [attempt.user_id]);
      return attempt.user_id;
    }
    await audit(db, null, 'login_failed', attempt.user_id);
    if (attempt.attempts >= LOCKOUT_FAILURES) await audit(db, null, 'account_locked', attempt.user_id);
    return undefined;
  });
}

interface KnownAttempt {
  readonly userId: string;
  readonly hash: string | null;
  readonly admitted: boolean;
  readonly succeeded: () => Promise<void>;
}

/** The attempt when it comes from the account's own session or a browser it knows; undefined for everyone else. */
async function knownAttempt(db: Queryable, login: string, by: PasswordAttempt): Promise<KnownAttempt | undefined> {
  if (by.signedInUser !== undefined) {
    const userId = by.signedInUser;
    const admitted = sessionAttempts.take(userId);
    const hash = (await db.query<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE user_id = $1', [userId])).rows[0]?.password_hash ?? null;
    return { userId, hash, admitted, succeeded: async () => sessionAttempts.charge(userId, -LOCKOUT_FAILURES) };
  }
  if (by.browser === undefined) return undefined;
  const hash = sha256(by.browser);
  // One statement, so attempts at the same time are all counted.
  const row = (
    await db.query<{ user_id: string; password_hash: string | null; attempts: number }>(
      `UPDATE known_browsers b SET
         failed_logins = CASE WHEN b.failures_since >= now() - make_interval(secs => $3) THEN b.failed_logins + 1 ELSE 1 END,
         failures_since = CASE WHEN b.failures_since >= now() - make_interval(secs => $3) THEN b.failures_since ELSE now() END
       FROM users u WHERE u.user_id = b.user_id AND b.browser_hash = $1 AND (u.login = $2 OR u.email = $2) AND b.last_used_at > now() - make_interval(secs => $4)
       RETURNING u.user_id::text AS user_id, u.password_hash, b.failed_logins AS attempts`,
      [hash, login, LOCKOUT_WINDOW_MS / 1000, BROWSER_KNOWN_MS / 1000],
    )
  ).rows[0];
  if (row === undefined) return undefined;
  return {
    userId: row.user_id,
    hash: row.password_hash,
    admitted: row.attempts <= LOCKOUT_FAILURES,
    succeeded: async () => void (await db.query('UPDATE known_browsers SET failed_logins = 0, failures_since = NULL, last_used_at = now() WHERE browser_hash = $1', [hash])),
  };
}

export const BROWSER_KNOWN_MS = 180 * 24 * 60 * 60 * 1000;
const MAX_KNOWN_BROWSERS = 20;

/**
 * Remembers the browser that just signed in as `userId`; returns the secret for its cookie, or undefined when `current`
 * already is one. The newest MAX_KNOWN_BROWSERS are kept.
 */
export async function rememberBrowser(db: Queryable, userId: string, current: string | undefined): Promise<string | undefined> {
  if (current !== undefined) {
    const seen = await db.query('UPDATE known_browsers SET last_used_at = now() WHERE browser_hash = $1 AND user_id = $2 AND last_used_at > now() - make_interval(secs => $3)', [sha256(current), userId, BROWSER_KNOWN_MS / 1000]);
    if ((seen.rowCount ?? 0) > 0) return undefined;
  }
  const secret = newSecret();
  await db.query('INSERT INTO known_browsers (browser_hash, user_id) VALUES ($1, $2)', [sha256(secret), userId]);
  await db.query(
    'DELETE FROM known_browsers WHERE user_id = $1 AND browser_hash NOT IN (SELECT browser_hash FROM known_browsers WHERE user_id = $1 ORDER BY last_used_at DESC, created_at DESC LIMIT $2)',
    [userId, MAX_KNOWN_BROWSERS],
  );
  return secret;
}

export interface SessionOptions {
  /** Coarse description of the browser, for the person's own list of sign-ins. */
  readonly client?: string | undefined;
  /** "Keep me signed in": ends after 30 idle days or 90 days instead of 12 idle hours or 7 days. */
  readonly remember?: boolean;
}

export const REMEMBER_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
export const REMEMBER_MAX_MS = 90 * 24 * 60 * 60 * 1000;
/** Actions such as deleting the account need a sign-in or password check at most this old. */
export const RECENT_MS = 10 * 60 * 1000;

/** Starts a login session for `userId`; returns the cookie value (stored only as SHA-256). */
export async function startSession(db: Queryable, userId: string, options: SessionOptions = {}): Promise<string> {
  const secret = newSecret();
  const [max, idle] = options.remember === true ? [REMEMBER_MAX_MS, REMEMBER_IDLE_MS] : [SESSION_MAX_MS, SESSION_IDLE_MS];
  await db.query('INSERT INTO login_sessions (session_hash, user_id, expires_at, idle_seconds, client) VALUES ($1, $2, now() + make_interval(secs => $3), $4, $5)', [
    sha256(secret),
    userId,
    max / 1000,
    idle / 1000,
    options.client ?? null,
  ]);
  return secret;
}

/** The signed-in user of a session cookie, or undefined if it is unknown, revoked, idle too long or expired. */
export async function resolveSession(db: Queryable, secret: string): Promise<SignedIn | undefined> {
  const row = (
    await db.query<{ user_id: string; login: string; display_name: string; email: string | null; has_password: boolean; session_id: string; recent: boolean; touch: boolean }>(
      `SELECT u.user_id::text AS user_id, u.login, u.display_name, u.email, u.password_hash IS NOT NULL AS has_password, s.session_id::text AS session_id,
         s.authenticated_at > now() - make_interval(secs => $3) AS recent, s.last_used_at < now() - make_interval(secs => $2) AS touch
       FROM login_sessions s JOIN users u ON u.user_id = s.user_id
       WHERE s.session_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND s.last_used_at > now() - make_interval(secs => s.idle_seconds)`,
      [sha256(secret), TOUCH_MS / 1000, RECENT_MS / 1000],
    )
  ).rows[0];
  if (row === undefined) return undefined;
  if (row.touch) await db.query('UPDATE login_sessions SET last_used_at = now() WHERE session_hash = $1', [sha256(secret)]);
  const memberships = (
    await db.query<Membership>(
      'SELECT m.team_id::text AS team_id, t.name AS team_name, m.role, m.sharing FROM memberships m JOIN teams t ON t.team_id = m.team_id WHERE m.user_id = $1 ORDER BY t.name, m.team_id',
      [row.user_id],
    )
  ).rows;
  return { userId: row.user_id, login: row.login, displayName: row.display_name, email: row.email, hasPassword: row.has_password, sessionId: row.session_id, recent: row.recent, memberships };
}

export async function endSession(db: Queryable, secret: string): Promise<void> {
  await db.query('UPDATE login_sessions SET revoked_at = now() WHERE session_hash = $1 AND revoked_at IS NULL', [sha256(secret)]);
}

/**
 * Changes a password after checking the current one, or sets the first one of an account that signs in with a provider
 * (which needs a recent sign-in instead). Revokes every session of the user.
 */
export async function changePassword(
  pool: pg.Pool,
  user: SignedIn,
  current: string,
  next: string,
): Promise<{ ok: true } | { ok: false; code: 'invalid_credentials' | 'recent_sign_in_required' | PasswordProblem }> {
  if (!user.hasPassword) {
    if (!user.recent) return { ok: false, code: 'recent_sign_in_required' };
  } else if ((await checkPassword(pool, user.login, current, { signedInUser: user.userId })) !== user.userId) return { ok: false, code: 'invalid_credentials' };
  const problem = passwordProblem(next, user.login, user.displayName);
  if (problem !== undefined) return { ok: false, code: problem };
  const passwordHash = await hashPassword(next);
  await withTeams(pool, [], (client) => replacePassword(client, user.userId, passwordHash));
  return { ok: true };
}

/** Stores a new password hash, ends the lockout and every session, and cancels mailed reset links. */
export async function replacePassword(client: Queryable, userId: string, passwordHash: string): Promise<void> {
  await client.query('UPDATE users SET password_hash = $2, failed_logins = 0, failures_since = NULL, locked_until = NULL WHERE user_id = $1', [userId, passwordHash]);
  await client.query('UPDATE login_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  await client.query('DELETE FROM known_browsers WHERE user_id = $1', [userId]);
  await client.query("UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND purpose = 'reset' AND used_at IS NULL", [userId]);
  await audit(client, userId, 'password_changed', userId);
}

/** Sets what `userId` shares with a team they belong to; applies to past sessions too, from the next read. */
export async function setSharing(pool: pg.Pool, userId: string, teamId: string, sharing: Sharing): Promise<void> {
  await withTeams(pool, [], async (client) => {
    const changed = await client.query('UPDATE memberships SET sharing = $3 WHERE user_id = $1 AND team_id = $2 AND sharing <> $3', [userId, teamId, sharing]);
    if ((changed.rowCount ?? 0) > 0) await audit(client, userId, `sharing_${sharing}`, teamId);
  });
}

/** Deletes ended login sessions, and used or expired invitations and enrollment codes. */
export async function purgeEndedAccess(db: Queryable): Promise<void> {
  await db.query('DELETE FROM login_sessions WHERE expires_at < now() OR revoked_at IS NOT NULL OR last_used_at < now() - make_interval(secs => idle_seconds)');
  await db.query('DELETE FROM invitations WHERE expires_at < now() OR used_at IS NOT NULL');
  await db.query('DELETE FROM enrollment_codes WHERE expires_at < now() OR used_at IS NOT NULL');
  await db.query('DELETE FROM email_tokens WHERE expires_at < now() OR used_at IS NOT NULL');
  await db.query('DELETE FROM oauth_states WHERE expires_at < now()');
  await db.query('DELETE FROM device_requests WHERE expires_at < now()');
  await db.query('DELETE FROM known_browsers WHERE last_used_at < now() - make_interval(secs => $1)', [BROWSER_KNOWN_MS / 1000]);
}
