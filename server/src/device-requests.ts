/**
 * Connecting a computer from the desktop app without copying a code (D-070), like the OAuth device flow (RFC 8628):
 *
 * 1. The app makes a 256-bit secret, keeps it, and sends its SHA-256. The server answers with a short code.
 * 2. The app shows the code and opens the browser at `/#connect=<code>`. The person signs in there, checks that both
 *    show the same code, picks a workspace and approves.
 * 3. The app, asking with its secret, receives one enrollment code (`reporter-credentials.ts`) and enrolls with it.
 *
 * The short code alone gives nobody anything: only the holder of the secret can collect the result, once. A request
 * lives 10 minutes. The app never holds a login session, and the credential it ends up with can only report.
 */

import { randomInt } from 'node:crypto';

import type pg from 'pg';

import { sha256 } from './accounts.js';
import { audit } from './audit.js';
import { createEnrollmentCode } from './reporter-credentials.js';
import { withTeams } from './scope.js';
import type { Queryable } from './state.js';

export const DEVICE_REQUEST_TTL_MS = 10 * 60 * 1000;
export const DEVICE_POLL_SECONDS = 3;
/** Requests nobody approved yet, for the whole server: anyone can start one. */
export const MAX_PENDING_REQUESTS = 2_000;

/** No vowels, no look-alikes: 8 letters are 34 bits, guessed against a rate limit within 10 minutes. */
const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
const newUserCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('').replace(/^(.{4})/, '$1-');
/** The code as typed or linked, in its canonical form; undefined when it cannot be one. */
export function parseUserCode(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 16) return undefined;
  const letters = value.toUpperCase().replace(/[\s-]/g, '');
  return /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/.test(letters) ? `${letters.slice(0, 4)}-${letters.slice(4)}` : undefined;
}

export async function startDeviceRequest(db: Queryable, challenge: string, label: string | undefined): Promise<string | undefined> {
  const pending = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM device_requests WHERE state = 'pending' AND expires_at > now()");
  if ((pending.rows[0]?.n ?? 0) >= MAX_PENDING_REQUESTS) return undefined;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newUserCode();
    const stored = await db.query('INSERT INTO device_requests (secret_hash, code_hash, label, expires_at) VALUES ($1, $2, $3, now() + make_interval(secs => $4)) ON CONFLICT DO NOTHING', [Buffer.from(challenge, 'base64url'), sha256(code), label ?? null, DEVICE_REQUEST_TTL_MS / 1000]);
    if ((stored.rowCount ?? 0) === 1) return code;
  }
  return undefined;
}

export async function findDeviceRequest(db: Queryable, code: string): Promise<{ label: string | null } | undefined> {
  return (await db.query<{ label: string | null }>("SELECT label FROM device_requests WHERE code_hash = $1 AND state = 'pending' AND expires_at > now()", [sha256(code)])).rows[0];
}

/** Approves (for one of the user's own teams; the caller checks) or denies a pending request, once. */
export async function decideDeviceRequest(pool: pg.Pool, code: string, userId: string, teamId: string | undefined): Promise<boolean> {
  return withTeams(pool, [], async (client) => {
    const decided = await client.query(
      "UPDATE device_requests SET state = $2, user_id = $3, team_id = $4 WHERE code_hash = $1 AND state = 'pending' AND expires_at > now()",
      teamId === undefined ? [sha256(code), 'denied', null, null] : [sha256(code), 'approved', userId, teamId],
    );
    if ((decided.rowCount ?? 0) === 0) return false;
    await audit(client, userId, teamId === undefined ? 'device_denied' : 'device_approved', teamId ?? null, teamId ?? null);
    return true;
  });
}

export type DeviceClaim =
  | { readonly state: 'pending' }
  | { readonly state: 'denied' }
  | { readonly state: 'expired' }
  | { readonly state: 'approved'; readonly code: string; readonly label: string | null; readonly teamName: string };

/** What became of the request of this secret. An approval is handed out once, as an enrollment code. */
export async function claimDeviceRequest(pool: pg.Pool, secret: string): Promise<DeviceClaim> {
  return withTeams<DeviceClaim>(pool, [], async (client) => {
    const row = (
      await client.query<{ state: 'pending' | 'approved' | 'denied'; label: string | null; user_id: string; team_id: string; team_name: string | null; member: boolean }>(
        `SELECT d.state, d.label, d.user_id::text AS user_id, d.team_id::text AS team_id, t.name AS team_name,
           EXISTS (SELECT 1 FROM memberships m WHERE m.team_id = d.team_id AND m.user_id = d.user_id) AS member
         FROM device_requests d LEFT JOIN teams t ON t.team_id = d.team_id WHERE d.secret_hash = $1 AND d.expires_at > now() FOR UPDATE OF d`,
        [sha256(secret)],
      )
    ).rows[0];
    if (row === undefined) return { state: 'expired' };
    if (row.state === 'pending') return { state: 'pending' };
    await client.query('DELETE FROM device_requests WHERE secret_hash = $1', [sha256(secret)]);
    if (row.state === 'denied' || !row.member) return { state: 'denied' };
    const { code } = await createEnrollmentCode(client, row.team_id, row.user_id, row.user_id);
    return { state: 'approved', code, label: row.label, teamName: row.team_name ?? '' };
  });
}
