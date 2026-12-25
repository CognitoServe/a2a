/**
 * Transactional event storage with idempotent retries (Stage 2.2).
 *
 * `storeEvents` writes one batch of validated events, each with a distinct `event_id`, in a single transaction:
 * - `new`: inserted by this transaction;
 * - `duplicate`: already stored with identical content (a delivery retry; nothing changes);
 * - `conflict`: already stored with different content (the stored row is kept; the new one is refused).
 * The outcome is returned only after `COMMIT` succeeded; any failure rolls the whole batch back and throws, so
 * nothing is acknowledged that is not durably stored.
 *
 * Concurrency: `INSERT ... ON CONFLICT DO NOTHING` waits for a concurrent uncommitted insert of the same
 * `event_id` and then sees its outcome (EXP-2.2); rows are inserted in `event_id` order so overlapping batches
 * lock in the same order. A deadlock or serialization failure is retried a bounded number of times.
 */

import pg from 'pg';

import type { NormalizedEvent } from './schema.js';
import { setTeams } from './scope.js';
import { indexNewEvents, lockSessions } from './session-index.js';

/** `foreign`: the session belongs to another user, so nothing was stored (D-037 step 7e). */
export type StoreOutcome = 'new' | 'duplicate' | 'conflict' | 'foreign';

const MAX_ATTEMPTS = 3;
const RETRYABLE: ReadonlySet<string> = new Set(['40P01', '40001']);

const INPUT = 'unnest($1::uuid[], $2::smallint[], $3::text[], $4::text[], $5::text[], $6::timestamptz[], $8::text[], $9::text[], $10::text[])';

// $7 is the team: events are unique per team, so another team's event IDs are neither visible nor in conflict.
const INSERT = `INSERT INTO events (team_id, event_id, schema_version, provider, session_ref, event_type, observed_at, repository, branch, activity)
SELECT $7::uuid, i.* FROM ${INPUT} AS i ORDER BY 2
ON CONFLICT (team_id, event_id) DO NOTHING
RETURNING event_id::text`;

/** How far a device's clock may be ahead (PR-16). */
export const MAX_AHEAD_MS = 5 * 60 * 1000;

/**
 * Events dated later than MAX_AHEAD_MS from now get the time they arrived, in the order they were sent: a wrong clock must
 * not keep a session "just now" for days. Past times, such as events recorded offline, are always kept.
 */
export function notAhead(events: readonly NormalizedEvent[], arrived: number): NormalizedEvent[] {
  return events.map((e, i) => (Date.parse(e.observed_at) > arrived + MAX_AHEAD_MS ? { ...e, observed_at: new Date(arrived - (events.length - 1 - i)).toISOString() } : e));
}

// The time of an event that `notAhead` moved differs from the one a retry brings; it is still the same event.
const COMPARE = `SELECT i.event_id::text AS event_id,
  (e.schema_version, e.provider, e.session_ref, e.event_type, e.repository, e.branch, e.activity)
    IS NOT DISTINCT FROM (i.schema_version, i.provider, i.session_ref, i.event_type, i.repository, i.branch, i.activity)
    AND (e.observed_at = i.observed_at
      OR (i.observed_at > e.received_at + interval '${MAX_AHEAD_MS / 1000 - 60} seconds' AND e.observed_at <= e.received_at + interval '1 minute')) AS identical
FROM ${INPUT} AS i (event_id, schema_version, provider, session_ref, event_type, observed_at, repository, branch, activity)
JOIN events e ON e.team_id = $7::uuid AND e.event_id = i.event_id`;

/**
 * The shared validator accepts any `toISOString` year from 0000 to 9999, but PostgreSQL rejects year 0000
 * (1 BC; SQLSTATE 22008, EXP-2.2). Such an event must be rejected before the transaction, or it would make the
 * whole batch fail on every retry.
 */
export function isStorable(event: NormalizedEvent): boolean {
  return !event.observed_at.startsWith('0000-');
}

/** The values of $1 to $10. */
function parameters(events: readonly NormalizedEvent[], teamId: string): unknown[] {
  return [
    events.map((e) => e.event_id),
    events.map((e) => e.schema_version),
    events.map((e) => e.provider),
    events.map((e) => e.session_ref),
    events.map((e) => e.event_type),
    events.map((e) => e.observed_at),
    teamId,
    events.map((e) => e.repository ?? null),
    events.map((e) => e.branch ?? null),
    events.map((e) => e.activity ?? null),
  ];
}

/**
 * Makes `userId` the owner of the sessions that have none, and returns those owned by someone else. A concurrent
 * first report waits here for the other transaction, then sees its owner.
 */
async function claimSessions(client: pg.PoolClient, teamId: string, userId: string, refs: readonly string[]): Promise<Set<string>> {
  await client.query(
    'INSERT INTO session_owners (team_id, session_ref, user_id) SELECT $1::uuid, ref, $2::uuid FROM unnest($3::text[]) AS ref ORDER BY ref ON CONFLICT DO NOTHING',
    [teamId, userId, refs],
  );
  const foreign = await client.query<{ session_ref: string }>('SELECT session_ref FROM session_owners WHERE team_id = $1 AND user_id <> $2 AND session_ref = ANY($3::text[])', [teamId, userId, refs]);
  return new Set(foreign.rows.map((row) => row.session_ref));
}

/**
 * Stores `events` for `teamId`. `ownerId` (team mode) is the reporting user: their new sessions become theirs, and
 * events for another user's session are not stored (`foreign`).
 * Throws on any database failure (the caller maps it with `classifyDatabaseError`).
 */
export async function storeEvents(pool: pg.Pool, teamId: string, events: readonly NormalizedEvent[], ownerId?: string): Promise<Map<string, StoreOutcome>> {
  if (new Set(events.map((e) => e.event_id)).size !== events.length) {
    throw new Error('event_id values must be distinct');
  }
  for (let attempt = 1; ; attempt++) {
    try {
      return await storeOnce(pool, teamId, events, ownerId);
    } catch (error) {
      const retryable = error instanceof pg.DatabaseError && error.code !== undefined && RETRYABLE.has(error.code);
      if (!retryable || attempt >= MAX_ATTEMPTS) {
        throw error;
      }
    }
  }
}

async function storeOnce(pool: pg.Pool, teamId: string, batch: readonly NormalizedEvent[], ownerId: string | undefined): Promise<Map<string, StoreOutcome>> {
  const client = await pool.connect();
  let healthy = false;
  try {
    await client.query('BEGIN');
    await setTeams(client, [teamId]);
    const refs = [...new Set(batch.map((e) => e.session_ref))];
    // Before anything else: retention holds the same locks, so it never deletes the owner of a session being reported.
    await lockSessions(client, teamId, refs);
    const foreign = ownerId === undefined ? new Set<string>() : await claimSessions(client, teamId, ownerId, refs);
    const received = batch.filter((e) => !foreign.has(e.session_ref));
    const events = notAhead(received, Date.now());
    const inserted = new Set((await client.query<{ event_id: string }>(INSERT, parameters(events, teamId))).rows.map((row) => row.event_id));
    const outcomes = new Map<string, StoreOutcome>();
    const existing = received.filter((e) => !inserted.has(e.event_id));
    if (existing.length > 0) {
      for (const row of (await client.query<{ event_id: string; identical: boolean }>(COMPARE, parameters(existing, teamId))).rows) {
        outcomes.set(row.event_id, row.identical ? 'duplicate' : 'conflict');
      }
      if (outcomes.size !== existing.length) {
        // A row that was neither inserted nor found cannot occur without deletes; refuse to guess.
        throw new Error('stored row not found');
      }
    }
    for (const id of inserted) {
      outcomes.set(id, 'new');
    }
    for (const e of batch) {
      if (foreign.has(e.session_ref)) outcomes.set(e.event_id, 'foreign');
    }
    // Same transaction: the session index never disagrees with committed events (D-034).
    await indexNewEvents(client, teamId, events.filter((e) => inserted.has(e.event_id)));
    await client.query('COMMIT');
    healthy = true;
    return outcomes;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    // A connection that failed mid-transaction is destroyed rather than returned to the pool.
    client.release(!healthy);
  }
}
