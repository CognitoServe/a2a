/**
 * Reporter contact and Lost contact (V1 checkpoint 3, D-033).
 *
 * The reporter sends a heartbeat every 30 s and names itself (a random installation UUID) on every delivery.
 * A session's last contact is the latest of: the server receipt time of its latest event, and the latest
 * heartbeat or delivery of the reporter that most recently delivered its events. A session that is not Ended
 * is Lost contact once its last contact is at least `CONTACT_TIMEOUT_MS` old; the next event or heartbeat
 * restores the status derived from its events.
 *
 * What it means: the A2A server has not heard from the reporter that watches the session. It does not mean
 * the agent stopped (a heartbeat proves the reporter is alive, not the agent), and Lost contact is never
 * Ended. All contact times are the server's clock.
 */

import type pg from 'pg';

import { setTeams } from './scope.js';
import type { Queryable, SessionSummary, StoredEvent } from './state.js';

/** Three missed 30 s heartbeats. */
export const CONTACT_TIMEOUT_MS = 90_000;
/** Contact gaps returned per session, most recent first. */
export const MAX_CONTACT_GAPS = 50;

export type ContactState<T extends SessionSummary = SessionSummary> = T & {
  /** Server time of the latest contact for this session (event or heartbeat of its reporter). */
  readonly last_seen_at: string;
};

export interface ContactGap {
  /** Last contact before the gap. */
  readonly lost_at: string;
  /** First contact after it; `null` while contact is still lost. */
  readonly restored_at: string | null;
}

export const later = (a: string | undefined, b: string | undefined) => (a === undefined ? b : b === undefined || a >= b ? a : b);

/** Latest contact per session: its latest received event, or its reporter's latest contact if later. */
export function lastContacts(events: readonly Pick<StoredEvent, 'session_ref' | 'received_at'>[], reporterSeen: ReadonlyMap<string, string>): Map<string, string> {
  const contacts = new Map<string, string>();
  for (const event of events) {
    contacts.set(event.session_ref, later(contacts.get(event.session_ref), event.received_at) as string);
  }
  for (const [ref, seen] of reporterSeen) {
    if (contacts.has(ref)) contacts.set(ref, later(contacts.get(ref), seen) as string);
  }
  return contacts;
}

/** Applies Lost contact at `now` (ms). Ended sessions never become Lost contact. */
export function withContact<T extends SessionSummary>(states: readonly T[], contacts: ReadonlyMap<string, string>, now: number): ContactState<T>[] {
  return states.map((state) => {
    const seen = contacts.get(state.session_ref) ?? state.last_event_at;
    const lost = state.status !== 'ended' && now - Date.parse(seen) >= CONTACT_TIMEOUT_MS;
    return lost ? { ...state, status: 'lost_contact', status_since: seen, last_seen_at: seen } : { ...state, last_seen_at: seen };
  });
}

/**
 * The contact gaps that concern one session: stored gaps of its reporter that ended after the session's first
 * event was received and, for an Ended session, began before it ended; plus the current gap if it is Lost
 * contact. Oldest first.
 */
export function sessionGaps(stored: readonly { lost_at: string; restored_at: string }[], firstReceived: string, state: ContactState): ContactGap[] {
  const gaps: ContactGap[] = stored
    .filter((gap) => gap.restored_at > firstReceived && (state.status !== 'ended' || gap.lost_at < state.status_since))
    .sort((a, b) => (a.lost_at < b.lost_at ? -1 : 1));
  if (state.status === 'lost_contact') gaps.push({ lost_at: state.last_seen_at, restored_at: null });
  return gaps;
}

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * Records contact from `reporterId` now (server time), opening no gap for a new reporter and recording one
 * when its previous contact is older than the timeout; and makes it the reporter of `sessionRefs`.
 * Throws on database failure.
 */
export async function recordContact(pool: pg.Pool, teamId: string, reporterId: string, sessionRefs: readonly string[]): Promise<void> {
  const client = await pool.connect();
  let healthy = false;
  try {
    await client.query('BEGIN');
    await setTeams(client, [teamId]);
    // Concurrent contacts may both see the old time; the gap key makes the second insert a no-op.
    const inserted = await client.query('INSERT INTO reporters (team_id, reporter_id, last_seen_at) VALUES ($2, $1, now()) ON CONFLICT DO NOTHING', [reporterId, teamId]);
    if (inserted.rowCount === 0) {
      await client.query(
        `INSERT INTO contact_gaps (team_id, reporter_id, lost_at, restored_at)
         SELECT team_id, reporter_id, last_seen_at, now() FROM reporters
         WHERE team_id = $3 AND reporter_id = $1 AND last_seen_at < now() - make_interval(secs => $2)
         ON CONFLICT DO NOTHING`,
        [reporterId, CONTACT_TIMEOUT_MS / 1000, teamId],
      );
      await client.query('UPDATE reporters SET last_seen_at = greatest(last_seen_at, now()) WHERE team_id = $2 AND reporter_id = $1', [reporterId, teamId]);
    }
    if (sessionRefs.length > 0) {
      await client.query(
        `INSERT INTO session_reporters (team_id, session_ref, reporter_id) SELECT $3::uuid, ref, $2::uuid
         FROM (SELECT DISTINCT unnest($1::text[]) AS ref) AS refs
         ON CONFLICT (team_id, session_ref) DO UPDATE SET reporter_id = EXCLUDED.reporter_id`,
        [sessionRefs, reporterId, teamId],
      );
    }
    await client.query('COMMIT');
    healthy = true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release(!healthy);
  }
}

/** Latest contact of each session's reporter, for sessions of `teamIds` (all, or the given ones). */
export async function loadReporterSeen(db: Queryable, teamIds: readonly string[], sessionRefs?: readonly string[]): Promise<Map<string, string>> {
  const sql = `SELECT s.session_ref, ${ISO('r.last_seen_at')} AS seen FROM session_reporters s
    JOIN reporters r ON r.team_id = s.team_id AND r.reporter_id = s.reporter_id WHERE s.team_id = ANY($1::uuid[])`;
  const result =
    sessionRefs === undefined
      ? await db.query<{ session_ref: string; seen: string }>(sql, [teamIds])
      : await db.query<{ session_ref: string; seen: string }>(`${sql} AND s.session_ref = ANY($2::text[])`, [teamIds, sessionRefs]);
  return new Map(result.rows.map((row) => [row.session_ref, row.seen]));
}

/** The most recent contact gaps of a session's reporter, within `teamIds`. */
export async function loadReporterGaps(db: Queryable, teamIds: readonly string[], sessionRef: string): Promise<{ lost_at: string; restored_at: string }[]> {
  const result = await db.query<{ lost_at: string; restored_at: string }>(
    `SELECT ${ISO('g.lost_at')} AS lost_at, ${ISO('g.restored_at')} AS restored_at
     FROM contact_gaps g JOIN session_reporters s ON s.team_id = g.team_id AND s.reporter_id = g.reporter_id
     WHERE g.team_id = ANY($2::uuid[]) AND s.session_ref = $1 ORDER BY g.lost_at DESC LIMIT ${MAX_CONTACT_GAPS}`,
    [sessionRef, teamIds],
  );
  return result.rows;
}
