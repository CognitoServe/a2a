/**
 * Dashboard accounts (D-037 §6, step 7c): invitations, sign-in with lockout, login sessions and memberships.
 * Secrets are random, shown once and stored only as SHA-256 (tokens) or scrypt (passwords). Every failure to
 * sign in looks the same to the client (`invalid_credentials`).
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type pg from 'pg';

import { audit } from './audit.js';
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

export type Role = 'admin' | 'member';
export const isRole = (value: unknown): value is Role => value === 'admin' || value === 'member';

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();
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

/** What a member shares with a team (D-010). */
export type Sharing = 'nothing' | 'status_only';
export const isSharing = (value: unknown): value is Sharing => value === 'nothing' || value === 'status_only';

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
  readonly memberships: readonly Membership[];
}

/** Creates a single-use invitation to `teamId` with `role`; returns the token (shown once). */
export async function createInvitation(db: Queryable, teamId: string, role: Role, createdBy: string | undefined): Promise<{ token: string; expiresAt: string }> {
  const token = newSecret();
  const result = await db.query<{ expires_at: string }>(
    `INSERT INTO invitations (token_hash, team_id, role, created_by, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
     RETURNING to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at`,
    [sha256(token), teamId, role, createdBy ?? null, INVITATION_TTL_MS / 1000],
  );
  await audit(db, createdBy ?? null, 'invitation_created', teamId);
  return { token, expiresAt: result.rows[0]?.expires_at ?? '' };
}

export type AcceptResult =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly code: 'invalid_invitation' | 'login_taken' | 'already_member' | PasswordProblem };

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
      await client.query<{ team_id: string; role: Role }>(
        'SELECT team_id::text AS team_id, role FROM invitations WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE',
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
      const member = await client.query('SELECT 1 FROM memberships WHERE team_id = $1 AND user_id = $2', [invitation.team_id, userId]);
      if ((member.rowCount ?? 0) > 0) {
        await client.query('ROLLBACK');
        return { ok: false, code: 'already_member' };
      }
    } else {
      userId = randomUUID();
      const inserted = await client.query('INSERT INTO users (user_id, login, display_name, password_hash) VALUES ($1, $2, $3, $4) ON CONFLICT (login) DO NOTHING', [
        userId,
        target.login,
        target.displayName,
        passwordHash,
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
    await client.query('UPDATE invitations SET used_at = now() WHERE token_hash = $1', [sha256(token)]);
    await audit(client, userId, 'invitation_accepted', invitation.team_id);
    await client.query('COMMIT');
    return { ok: true, userId };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Checks a login and password. Unknown accounts, wrong passwords and locked accounts all return undefined and
 * take about as long (one scrypt). Every attempt is counted, in one statement, *before* its password is checked, so
 * simultaneous attempts cannot get past the limit: LOCKOUT_FAILURES attempts without a success within
 * LOCKOUT_WINDOW_MS lock the account for LOCKOUT_WINDOW_MS, even for the right password. Failures of a known account
 * are audited until it is locked, which bounds them; `onUnknown` is called for a login that has no account.
 * Throws `RateLimitedError`, counting nothing, when too many passwords are being checked.
 */
export async function checkPassword(db: Queryable, login: string, password: string, onUnknown?: () => Promise<void>): Promise<string | undefined> {
  const dummy = await dummyHash();
  return inHashingSlot(async () => {
    const attempt = (
      await db.query<{ user_id: string; password_hash: string; attempts: number }>(
        `UPDATE users SET
           failed_logins = CASE WHEN failures_since >= now() - make_interval(secs => $2) THEN failed_logins + 1 ELSE 1 END,
           failures_since = CASE WHEN failures_since >= now() - make_interval(secs => $2) THEN failures_since ELSE now() END,
           locked_until = CASE WHEN failures_since >= now() - make_interval(secs => $2) AND failed_logins + 1 >= $3 THEN now() + make_interval(secs => $2) END
         WHERE login = $1 AND (locked_until IS NULL OR locked_until <= now())
         RETURNING user_id::text AS user_id, password_hash, failed_logins AS attempts`,
        [login, LOCKOUT_WINDOW_MS / 1000, LOCKOUT_FAILURES],
      )
    ).rows[0];
    const matches = await verifyPassword(password, attempt?.password_hash ?? dummy);
    if (attempt === undefined) {
      if (onUnknown !== undefined && (await db.query('SELECT 1 FROM users WHERE login = $1', [login])).rowCount === 0) await onUnknown();
      return undefined;
    }
    if (matches) {
      await db.query('UPDATE users SET failed_logins = 0, failures_since = NULL, locked_until = NULL WHERE user_id = $1', [attempt.user_id]);
      return attempt.user_id;
    }
    await audit(db, null, 'login_failed', attempt.user_id);
    if (attempt.attempts >= LOCKOUT_FAILURES) await audit(db, null, 'account_locked', attempt.user_id);
    return undefined;
  });
}

/** Starts a login session for `userId`; returns the cookie value (stored only as SHA-256). */
export async function startSession(db: Queryable, userId: string): Promise<string> {
  const secret = newSecret();
  await db.query('INSERT INTO login_sessions (session_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))', [sha256(secret), userId, SESSION_MAX_MS / 1000]);
  return secret;
}

/** The signed-in user of a session cookie, or undefined if it is unknown, revoked, idle too long or expired. */
export async function resolveSession(db: Queryable, secret: string): Promise<SignedIn | undefined> {
  const row = (
    await db.query<{ user_id: string; login: string; display_name: string; touch: boolean }>(
      `SELECT u.user_id::text AS user_id, u.login, u.display_name, s.last_used_at < now() - make_interval(secs => $3) AS touch
       FROM login_sessions s JOIN users u ON u.user_id = s.user_id
       WHERE s.session_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND s.last_used_at > now() - make_interval(secs => $2)`,
      [sha256(secret), SESSION_IDLE_MS / 1000, TOUCH_MS / 1000],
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
  return { userId: row.user_id, login: row.login, displayName: row.display_name, memberships };
}

export async function endSession(db: Queryable, secret: string): Promise<void> {
  await db.query('UPDATE login_sessions SET revoked_at = now() WHERE session_hash = $1 AND revoked_at IS NULL', [sha256(secret)]);
}

/** Changes a password after checking the current one; revokes every session of the user. */
export async function changePassword(
  pool: pg.Pool,
  user: SignedIn,
  current: string,
  next: string,
): Promise<{ ok: true } | { ok: false; code: 'invalid_credentials' | PasswordProblem }> {
  if ((await checkPassword(pool, user.login, current)) === undefined) return { ok: false, code: 'invalid_credentials' };
  const problem = passwordProblem(next, user.login, user.displayName);
  if (problem !== undefined) return { ok: false, code: problem };
  const passwordHash = await hashPassword(next);
  await withTeams(pool, [], async (client) => {
    await client.query('UPDATE users SET password_hash = $2 WHERE user_id = $1', [user.userId, passwordHash]);
    await client.query('UPDATE login_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [user.userId]);
    await audit(client, user.userId, 'password_changed', user.userId);
  });
  return { ok: true };
}

/** Sets what `userId` shares with a team they belong to; applies to past sessions too, from the next read. */
export async function setSharing(pool: pg.Pool, userId: string, teamId: string, sharing: Sharing): Promise<void> {
  await withTeams(pool, [], async (client) => {
    const changed = await client.query('UPDATE memberships SET sharing = $3 WHERE user_id = $1 AND team_id = $2 AND sharing <> $3', [userId, teamId, sharing]);
    if ((changed.rowCount ?? 0) > 0) await audit(client, userId, `sharing_${sharing}`, teamId);
  });
}

export interface Member {
  readonly login: string;
  readonly display_name: string;
  readonly role: Role;
}

export async function listMembers(db: Queryable, teamId: string): Promise<Member[]> {
  return (
    await db.query<Member>('SELECT u.login, u.display_name, m.role FROM memberships m JOIN users u ON u.user_id = m.user_id WHERE m.team_id = $1 ORDER BY lower(u.display_name), u.login', [teamId])
  ).rows;
}

/**
 * Removes a member from a team, on behalf of an admin of it: their access and their devices' end with the next
 * request, and enrollment codes and invitations that could bring them back are cancelled. Their sessions stay stored
 * until retention but are no longer shown. The last admin cannot be removed.
 */
export async function removeMember(pool: pg.Pool, adminId: string, teamId: string, login: string): Promise<'removed' | 'not_found' | 'last_admin'> {
  return withTeams(pool, [], async (client) => {
    // Locks the team's memberships, so two admins cannot remove each other at the same time.
    const members = (
      await client.query<{ user_id: string; role: Role; login: string }>(
        'SELECT m.user_id::text AS user_id, m.role, u.login FROM memberships m JOIN users u ON u.user_id = m.user_id WHERE m.team_id = $1 ORDER BY m.user_id FOR UPDATE OF m',
        [teamId],
      )
    ).rows;
    const target = members.find((m) => m.login === login);
    if (target === undefined || !members.some((m) => m.user_id === adminId && m.role === 'admin')) return 'not_found';
    if (target.role === 'admin' && members.filter((m) => m.role === 'admin').length === 1) return 'last_admin';
    const values = [teamId, target.user_id];
    await client.query('DELETE FROM memberships WHERE team_id = $1 AND user_id = $2', values);
    await client.query('UPDATE reporter_credentials SET revoked_at = now() WHERE team_id = $1 AND user_id = $2 AND revoked_at IS NULL', values);
    await client.query('UPDATE enrollment_codes SET used_at = now() WHERE team_id = $1 AND (user_id = $2 OR created_by = $2) AND used_at IS NULL', values);
    await client.query('UPDATE invitations SET used_at = now() WHERE team_id = $1 AND created_by = $2 AND used_at IS NULL', values);
    await audit(client, adminId, 'member_removed', target.user_id);
    return 'removed';
  });
}

/** Deletes ended login sessions, and used or expired invitations and enrollment codes. */
export async function purgeEndedAccess(db: Queryable): Promise<void> {
  await db.query('DELETE FROM login_sessions WHERE expires_at < now() OR revoked_at IS NOT NULL OR last_used_at < now() - make_interval(secs => $1)', [SESSION_IDLE_MS / 1000]);
  await db.query('DELETE FROM invitations WHERE expires_at < now() OR used_at IS NOT NULL');
  await db.query('DELETE FROM enrollment_codes WHERE expires_at < now() OR used_at IS NOT NULL');
}
