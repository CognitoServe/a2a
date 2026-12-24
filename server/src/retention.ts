/**
 * Automatic retention (V1 checkpoint 8, D-038): the server deletes stored activity once it is older than
 * `A2A_RETENTION_DAYS` (default 30), at start-up and then every hour.
 *
 * - Age counts from `received_at`, the server's own clock: a device with a wrong clock can neither shorten nor
 *   extend how long its events are kept.
 * - Sessions are purged a few at a time, each group in one transaction holding the same per-session locks as
 *   ingestion. The session index is recomputed in that transaction, so it never disagrees with the events, and a
 *   session that receives an event during the purge keeps its owner (and so its sharing choice).
 * - A session with no events left disappears entirely: index, owner and reporter rows go with it. So does the last
 *   contact time of a reporter not heard from for that long.
 * The audit log and ended access have their own periods (`audit.ts`, `accounts.ts`).
 */

import type pg from 'pg';

import { allTeamIds, withTeams } from './scope.js';
import { lockSessions, recomputeSessions } from './session-index.js';

/** Sessions purged per transaction: ingestion for them waits that long at most. */
const PURGE_CHUNK = 50;

const EXPIRED = `received_at < now() - make_interval(days => $2)`;
const WITHOUT_EVENTS = (table: string) =>
  `SELECT s.session_ref FROM ${table} s WHERE s.team_id = $1 AND NOT EXISTS (SELECT 1 FROM events e WHERE e.team_id = s.team_id AND e.session_ref = s.session_ref)`;

/**
 * Deletes everything older than `days` in every team; `stop` ends it between two groups of sessions. Returns the number of events deleted. Throws on database failure.
 */
export async function purgeExpiredActivity(pool: pg.Pool, days: number, stop?: AbortSignal): Promise<number> {
  const teams = await withTeams(pool, [], (client) => allTeamIds(client));
  let deleted = 0;
  for (const teamId of teams) {
    const refs = await withTeams(pool, [teamId], async (client) => {
      await client.query('DELETE FROM contact_gaps WHERE team_id = $1 AND restored_at < now() - make_interval(days => $2)', [teamId, days]);
      await client.query('DELETE FROM team_posts WHERE team_id = $1 AND created_at < now() - make_interval(days => $2)', [teamId, days]);
      const found = await client.query<{ session_ref: string }>(
        `SELECT session_ref FROM events WHERE team_id = $1 AND ${EXPIRED}
         UNION ${WITHOUT_EVENTS('session_owners')} UNION ${WITHOUT_EVENTS('session_reporters')} ORDER BY 1`,
        [teamId, days],
      );
      return found.rows.map((row) => row.session_ref);
    });
    for (let start = 0; start < refs.length && stop?.aborted !== true; start += PURGE_CHUNK) {
      const chunk = refs.slice(start, start + PURGE_CHUNK);
      deleted += await withTeams(pool, [teamId], async (client) => {
        await lockSessions(client, teamId, chunk);
        const events = await client.query(`DELETE FROM events WHERE team_id = $1 AND ${EXPIRED} AND session_ref = ANY($3::text[])`, [teamId, days, chunk]);
        for (const table of ['session_owners', 'session_reporters', 'session_names']) {
          await client.query(`DELETE FROM ${table} WHERE team_id = $1 AND session_ref = ANY($2::text[]) AND session_ref IN (${WITHOUT_EVENTS(table)})`, [teamId, chunk]);
        }
        await recomputeSessions(client, teamId, chunk);
        return events.rowCount ?? 0;
      });
    }
    await withTeams(pool, [teamId], (client) =>
      client.query(
        `DELETE FROM reporters r WHERE r.team_id = $1 AND r.last_seen_at < now() - make_interval(days => $2)
           AND NOT EXISTS (SELECT 1 FROM session_reporters s WHERE s.team_id = r.team_id AND s.reporter_id = r.reporter_id)`,
        [teamId, days],
      ),
    );
  }
  return deleted;
}
