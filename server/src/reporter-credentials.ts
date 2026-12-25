/**
 * Reporter enrollment and credentials (D-037 §5, step 7d).
 *
 * - Enrollment codes: 128-bit random, single use, valid 15 minutes, bound to one user in one team; shown once,
 *   stored as SHA-256.
 * - The reporter generates its own 256-bit secret and sends it once over TLS with the code (enrollment) or with
 *   its current credential (rotation). The server stores only SHA-256(secret). Generating the secret on the
 *   device lets it write the secret to disk before the server accepts it, so a crash cannot lose a credential
 *   the server already holds.
 * - Credential: `Authorization: Bearer <reporter_id>.<secret>`, write-only (ingestion, heartbeat, rotation).
 *   After a rotation the previous secret stays valid for 10 minutes, for batches already in flight.
 * - Revocation takes effect on the next request: every request reads the credential row (no cache).
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { audit } from './audit.js';
import { fingerprint, SHOWN_NAME } from './accounts.js';
import type { Queryable } from './state.js';

export const ENROLLMENT_CODE_TTL_MS = 15 * 60 * 1000;
export const PREVIOUS_SECRET_MS = 10 * 60 * 1000;

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isReporterUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
/** 128-bit code, base64url (22 characters). */
export const isEnrollmentCode = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
/** 256-bit secret, base64url (43 characters). */
export const isReporterSecret = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export const isDeviceLabel = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() === value && [...value].length >= 1 && [...value].length <= 40 && !/[\p{Cc}\p{Cf}]/u.test(value);

/** A code for a device of `userId`, made by that person. */
export async function createEnrollmentCode(db: Queryable, teamId: string, userId: string): Promise<{ code: string; expiresAt: string }> {
  const code = randomBytes(16).toString('base64url');
  const result = await db.query<{ expires_at: string }>(
    `INSERT INTO enrollment_codes (code_hash, team_id, user_id, created_by, expires_at) VALUES ($1, $2, $3, $3, now() + make_interval(secs => $4))
     RETURNING to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at`,
    [sha256(code), teamId, userId, ENROLLMENT_CODE_TTL_MS / 1000],
  );
  await audit(db, userId, 'enrollment_code_created', userId, teamId);
  return { code, expiresAt: result.rows[0]?.expires_at ?? '' };
}

/**
 * Which account a usable code enrolls for: an opaque value, equal for the same user in the same team. The enroll
 * command asks first, to decide whether events recorded earlier may go to it. Does not use up the code.
 */
export async function enrollmentAccount(db: Queryable, code: string): Promise<string | undefined> {
  const row = (
    await db.query<{ account: string }>(
      `SELECT c.team_id::text || ':' || c.user_id::text AS account FROM enrollment_codes c JOIN memberships m ON m.team_id = c.team_id AND m.user_id = c.user_id
       WHERE c.code_hash = $1 AND c.used_at IS NULL AND c.expires_at > now() AND c.created_by = c.user_id`,
      [sha256(code)],
    )
  ).rows[0];
  return row === undefined ? undefined : fingerprint(row.account);
}

export type EnrollResult = { readonly ok: true } | { readonly ok: false; readonly code: 'invalid_enrollment_code' | 'reporter_already_enrolled' };

/**
 * Uses an enrollment code for `reporterId` with `secret`. The same installation may enroll again (after a
 * revocation, or to replace its secret) for the same user and team; an installation enrolled and active for
 * someone else is refused. The code is consumed in the same transaction.
 */
export async function enrollReporter(db: Queryable & { query: Queryable['query'] }, input: { code: string; reporterId: string; secret: string; label: string | undefined }): Promise<EnrollResult> {
  await db.query('BEGIN');
  try {
    const code = (
      await db.query<{ team_id: string; user_id: string }>(
        `SELECT c.team_id::text AS team_id, c.user_id::text AS user_id FROM enrollment_codes c JOIN memberships m ON m.team_id = c.team_id AND m.user_id = c.user_id
         WHERE c.code_hash = $1 AND c.used_at IS NULL AND c.expires_at > now() AND c.created_by = c.user_id FOR UPDATE OF c`,
        [sha256(input.code)],
      )
    ).rows[0];
    if (code === undefined) {
      await db.query('ROLLBACK');
      return { ok: false, code: 'invalid_enrollment_code' };
    }
    const existing = (
      await db.query<{ team_id: string; user_id: string; active: boolean }>(
        'SELECT team_id::text AS team_id, user_id::text AS user_id, revoked_at IS NULL AS active FROM reporter_credentials WHERE reporter_id = $1 FOR UPDATE',
        [input.reporterId],
      )
    ).rows[0];
    if (existing !== undefined && existing.active && (existing.team_id !== code.team_id || existing.user_id !== code.user_id)) {
      await db.query('ROLLBACK');
      return { ok: false, code: 'reporter_already_enrolled' };
    }
    await db.query(
      `INSERT INTO reporter_credentials (reporter_id, team_id, user_id, label, secret_hash) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (reporter_id) DO UPDATE SET team_id = EXCLUDED.team_id, user_id = EXCLUDED.user_id, label = EXCLUDED.label,
         secret_hash = EXCLUDED.secret_hash, previous_hash = NULL, previous_valid_until = NULL, enrolled_at = now(), rotated_at = now(), revoked_at = NULL`,
      [input.reporterId, code.team_id, code.user_id, input.label ?? null, sha256(input.secret)],
    );
    await db.query('UPDATE enrollment_codes SET used_at = now() WHERE code_hash = $1', [sha256(input.code)]);
    await audit(db, code.user_id, 'reporter_enrolled', input.reporterId, code.team_id);
    await db.query('COMMIT');
    return { ok: true };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export interface ReporterIdentity {
  readonly reporterId: string;
  readonly teamId: string;
  readonly userId: string;
}

/** Parses `<reporter_id>.<secret>`; `undefined` for anything else (including the development token's format). */
export function parseReporterCredential(credential: string): { reporterId: string; secret: string } | undefined {
  const at = credential.indexOf('.');
  const reporterId = credential.slice(0, at);
  const secret = credential.slice(at + 1);
  return at > 0 && isReporterUuid(reporterId) && isReporterSecret(secret) ? { reporterId, secret } : undefined;
}

/** The identity of a valid, unrevoked reporter credential whose owner is still in the team (current secret, or the previous one for 10 minutes). */
export async function resolveReporter(db: Queryable, credential: string): Promise<ReporterIdentity | undefined> {
  const parsed = parseReporterCredential(credential);
  if (parsed === undefined) return undefined;
  const row = (
    await db.query<{ team_id: string; user_id: string; secret_hash: Buffer; previous_hash: Buffer | null; previous_valid: boolean }>(
      `SELECT c.team_id::text AS team_id, c.user_id::text AS user_id, c.secret_hash, c.previous_hash, coalesce(c.previous_valid_until > now(), false) AS previous_valid
       FROM reporter_credentials c JOIN memberships m ON m.team_id = c.team_id AND m.user_id = c.user_id
       WHERE c.reporter_id = $1 AND c.revoked_at IS NULL`,
      [parsed.reporterId],
    )
  ).rows[0];
  if (row === undefined) return undefined;
  const presented = sha256(parsed.secret);
  const current = timingSafeEqual(presented, row.secret_hash);
  const previous = row.previous_hash !== null && row.previous_valid && timingSafeEqual(presented, row.previous_hash);
  return current || previous ? { reporterId: parsed.reporterId, teamId: row.team_id, userId: row.user_id } : undefined;
}

/** Replaces the secret of an authenticated reporter; the current one stays valid for 10 minutes. */
export async function rotateReporterSecret(db: Queryable, reporterId: string, secret: string, userId: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE reporter_credentials SET
       previous_hash = CASE WHEN secret_hash = $2 THEN previous_hash ELSE secret_hash END,
       previous_valid_until = CASE WHEN secret_hash = $2 THEN previous_valid_until ELSE now() + make_interval(secs => $3) END,
       secret_hash = $2, rotated_at = now()
     WHERE reporter_id = $1 AND revoked_at IS NULL`,
    [reporterId, sha256(secret), PREVIOUS_SECRET_MS / 1000],
  );
  const rotated = (result.rowCount ?? 0) === 1;
  if (rotated) await audit(db, userId, 'reporter_rotated', reporterId);
  return rotated;
}

export interface ReporterListing {
  readonly reporter_id: string;
  readonly team_id: string;
  readonly owner: string;
  readonly label: string | null;
  readonly enrolled_at: string;
  readonly rotated_at: string;
  readonly revoked_at: string | null;
  readonly mine: boolean;
}

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Reporters the user may see: their own, and every reporter of the teams they administer. */
export async function listReporters(db: Queryable, userId: string, adminOf: readonly string[]): Promise<ReporterListing[]> {
  const result = await db.query<ReporterListing>(
    `SELECT c.reporter_id::text AS reporter_id, c.team_id::text AS team_id, ${SHOWN_NAME('c.team_id')} AS owner, c.label,
            ${ISO('c.enrolled_at')} AS enrolled_at, ${ISO('c.rotated_at')} AS rotated_at,
            CASE WHEN c.revoked_at IS NULL THEN NULL ELSE ${ISO('c.revoked_at')} END AS revoked_at, c.user_id = $1 AS mine
     FROM reporter_credentials c JOIN users u ON u.user_id = c.user_id
     WHERE (c.user_id = $1 AND c.team_id IN (SELECT team_id FROM memberships WHERE user_id = $1)) OR c.team_id = ANY($2::uuid[])
     ORDER BY c.enrolled_at DESC, c.reporter_id`,
    [userId, adminOf],
  );
  return result.rows;
}

/** Revokes a reporter the user owns or administers; false if there is none they may revoke (or it already is). */
export async function revokeReporter(db: Queryable, reporterId: string, userId: string, adminOf: readonly string[]): Promise<boolean> {
  const result = await db.query<{ team_id: string }>(
    `UPDATE reporter_credentials SET revoked_at = now()
     WHERE reporter_id = $1 AND revoked_at IS NULL
       AND ((user_id = $2 AND team_id IN (SELECT team_id FROM memberships WHERE user_id = $2)) OR team_id = ANY($3::uuid[])) RETURNING team_id::text AS team_id`,
    [reporterId, userId, adminOf],
  );
  const revoked = (result.rowCount ?? 0) === 1;
  if (revoked) await audit(db, userId, 'reporter_revoked', reporterId, result.rows[0]?.team_id ?? null);
  return revoked;
}
