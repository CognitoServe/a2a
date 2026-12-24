/**
 * Session index (V1 checkpoint 4, D-034): the derived state of every session, stored so that listing sessions
 * reads one row per session instead of every event (G-4).
 *
 * The index is a cache of the state engine, never a source of truth:
 * - It is updated in the same transaction that stores new events (`indexNewEvents`). When every new event of a
 *   session is later than its indexed last event, the engine's fold continues from the stored state; otherwise
 *   (late or out-of-order delivery) the session is recomputed from all its stored events.
 * - `reconcileSessionIndex` recomputes every session whose row is missing, has no events left, counts a
 *   different number of events, or was written by another engine version. The server runs it at start-up, so the
 *   index can always be rebuilt from the events. Retention recomputes the sessions it purges (`retention.ts`).
 * - Writers of one session (ingestion, reconciliation, retention) are serialized by a transaction-scoped advisory
 *   lock; each statement after it sees every committed event of the session (READ COMMITTED).
 * Lost contact is not stored: it depends on the current time and is applied when reading (`contact.ts`).
 * Every row belongs to one team (D-037 step 7b); every function works on one team, or reads the given teams.
 */

import { SHOWN_NAME } from './accounts.js';
import type pg from 'pg';

import type { NormalizedEvent } from './schema.js';
import { allTeamIds, LOCAL_TEAM_ID, withTeams } from './scope.js';
import { compareEvents, continueSummary, deriveSessionStates, loadEvents, type Queryable, type SessionSummary } from './state.js';

/** Bump when the state engine's rules change: every indexed session is then recomputed at start-up. */
export const ENGINE_VERSION = 3;
/** Sessions recomputed per transaction by `reconcileSessionIndex`. */
const RECONCILE_CHUNK = 200;
/** Advisory lock namespace (first key) for session index writers. */
const LOCK_NAMESPACE = 0x4132;

export interface IndexedSession extends SessionSummary {
  readonly team_id: string;
  readonly first_event_at: string;
  readonly last_received_at: string;
  /** Latest heartbeat or delivery of the session's reporter, if known. */
  readonly reporter_seen_at: string | null;
  /** Display name of the session's owner, and the label they gave the reporting device (team mode), or null. */
  readonly owner: string | null;
  readonly device: string | null;
  /** The reader owns the session (or development mode): owner-only Level 1 fields may be shown (D-047). */
  readonly mine: boolean;
  /** Internal: never sent to a client. */
  readonly owner_id: string | null;
  /** The owner chose to share activity categories with this workspace (D-069). */
  readonly shares_activity: boolean;
  /** The name the owner typed for the session, or null. */
  readonly name: string | null;
}

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const UPSERT = `INSERT INTO session_index (team_id, session_ref, provider, status, status_since, first_event_at, last_event_at,
    last_received_at, event_count, start_missing, engine_version, repository, branch, last_event_type, last_activity)
  VALUES ($11, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $12, $13, $14, $15)
  ON CONFLICT (team_id, session_ref) DO UPDATE SET provider = EXCLUDED.provider, status = EXCLUDED.status,
    status_since = EXCLUDED.status_since, first_event_at = EXCLUDED.first_event_at, last_event_at = EXCLUDED.last_event_at,
    last_received_at = EXCLUDED.last_received_at, event_count = EXCLUDED.event_count,
    start_missing = EXCLUDED.start_missing, engine_version = EXCLUDED.engine_version,
    repository = EXCLUDED.repository, branch = EXCLUDED.branch, last_event_type = EXCLUDED.last_event_type, last_activity = EXCLUDED.last_activity`;

/** Serializes writers of these sessions until the transaction ends. */
export async function lockSessions(db: Queryable, teamId: string, refs: readonly string[]): Promise<void> {
  // One order for every writer, so two transactions never wait on each other's locks.
  for (const ref of [...refs].sort()) {
    await db.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [LOCK_NAMESPACE, `${teamId}:${ref}`]);
  }
}

/** Recomputes the given sessions from their stored events (the caller holds their locks). */
export async function recomputeSessions(db: Queryable, teamId: string, refs: readonly string[]): Promise<void> {
  if (refs.length === 0) return;
  const events = await loadEvents(db, [teamId], refs);
  const states = new Map(deriveSessionStates(events).map((state) => [state.session_ref, state]));
  const bounds = new Map<string, { first: string; received: string }>();
  for (const event of events) {
    const current = bounds.get(event.session_ref);
    bounds.set(event.session_ref, {
      first: current === undefined || event.observed_at < current.first ? event.observed_at : current.first,
      received: current === undefined || event.received_at > current.received ? event.received_at : current.received,
    });
  }
  for (const ref of refs) {
    const state = states.get(ref);
    const bound = bounds.get(ref);
    if (state === undefined || bound === undefined) {
      await db.query('DELETE FROM session_index WHERE team_id = $1 AND session_ref = $2', [teamId, ref]);
      continue;
    }
    await db.query(UPSERT, [ref, state.provider, state.status, state.status_since, bound.first, state.last_event_at, bound.received, state.events, state.start_missing, ENGINE_VERSION, teamId, state.repository, state.branch, state.last_event_type, state.last_activity]);
  }
}

interface StoredRow extends SessionSummary {
  readonly first_event_at: string;
  readonly engine_version: number;
}

/**
 * Brings the index up to date with `inserted`, the events this transaction has just stored. Must run inside
 * that transaction, after `lockSessions` for their sessions; throws on database failure (the caller rolls back, so
 * events and index never diverge).
 */
export async function indexNewEvents(db: Queryable, teamId: string, inserted: readonly NormalizedEvent[]): Promise<void> {
  const bySession = new Map<string, NormalizedEvent[]>();
  for (const event of inserted) {
    bySession.set(event.session_ref, [...(bySession.get(event.session_ref) ?? []), event]);
  }
  if (bySession.size === 0) return;
  const rows = await db.query<StoredRow>(
    `SELECT session_ref, provider, status, ${ISO('status_since')} AS status_since, ${ISO('first_event_at')} AS first_event_at,
       ${ISO('last_event_at')} AS last_event_at, event_count AS events, start_missing, engine_version, repository, branch, last_event_type, last_activity
     FROM session_index WHERE team_id = $2 AND session_ref = ANY($1::text[])`,
    [[...bySession.keys()], teamId],
  );
  const stored = new Map(rows.rows.map((row) => [row.session_ref, row]));
  const full: string[] = [];
  for (const [ref, events] of bySession) {
    const row = stored.get(ref);
    const ordered = [...events].sort(compareEvents);
    const first = ordered[0];
    // Only strictly later events continue the fold; an equal millisecond could order before the last event.
    if (row === undefined || row.engine_version !== ENGINE_VERSION || first === undefined || first.observed_at <= row.last_event_at) {
      full.push(ref);
      continue;
    }
    const next = continueSummary(row, ordered);
    // `now()` is this transaction's start: the `received_at` of the events it inserted.
    await db.query(
      `UPDATE session_index SET status = $2, status_since = $3, last_event_at = $4, event_count = $5, start_missing = $6,
         repository = $8, branch = $9, last_event_type = $10, last_activity = $11, last_received_at = greatest(last_received_at, now())
       WHERE team_id = $7 AND session_ref = $1`,
      [ref, next.status, next.status_since, next.last_event_at, next.events, next.start_missing, teamId, next.repository, next.branch, next.last_event_type, next.last_activity],
    );
  }
  await recomputeSessions(db, teamId, full);
}

/**
 * Recomputes every session whose index row disagrees with its events, team by team. Returns the number
 * recomputed. Safe to run while events are being ingested. Throws on database failure.
 */
export async function reconcileSessionIndex(pool: pg.Pool): Promise<number> {
  const teams = await withTeams(pool, [], (client) => allTeamIds(client));
  let total = 0;
  for (const teamId of teams) {
    const refs = await withTeams(pool, [teamId], async (client) =>
      (
        await client.query<{ session_ref: string }>(
          `SELECT coalesce(e.session_ref, i.session_ref) AS session_ref
           FROM (SELECT session_ref, count(*)::int AS n FROM events WHERE team_id = $2 GROUP BY session_ref) e
           FULL JOIN (SELECT * FROM session_index WHERE team_id = $2) i ON i.session_ref = e.session_ref
           WHERE e.session_ref IS NULL OR i.session_ref IS NULL OR i.event_count <> e.n OR i.engine_version <> $1
           ORDER BY 1`,
          [ENGINE_VERSION, teamId],
        )
      ).rows.map((row) => row.session_ref),
    );
    for (let start = 0; start < refs.length; start += RECONCILE_CHUNK) {
      const chunk = refs.slice(start, start + RECONCILE_CHUNK);
      await withTeams(pool, [teamId], async (client) => {
        await lockSessions(client, teamId, chunk);
        await recomputeSessions(client, teamId, chunk);
      });
    }
    total += refs.length;
  }
  return total;
}

export interface IndexFilter {
  readonly refs?: readonly string[];
  readonly provider?: string;
  /** Hexadecimal prefix of `session_ref`. */
  readonly refPrefix?: string;
  /** Sessions with an event at or after this time. */
  readonly activeFrom?: string;
  /** Sessions with an event at or before this time. */
  readonly activeTo?: string;
  /**
   * Team mode: the signed-in user. Leaves out sessions of others who share nothing with the team, hide the session's
   * project (D-069), or are no longer
   * its members (D-010), and sessions with no known owner, except in the local team (development data has none).
   * Every session read goes through this query first.
   */
  readonly viewer?: string;
}

/**
 * Indexed sessions of `teamIds` matching `filter`, with their reporter's latest contact. Run inside a transaction
 * scoped to the same teams. Throws on database failure.
 */
export async function loadIndexedSessions(db: Queryable, teamIds: readonly string[], filter: IndexFilter = {}): Promise<IndexedSession[]> {
  const where: string[] = ['i.team_id = ANY($1::uuid[])'];
  const values: unknown[] = [teamIds];
  const add = (sql: (n: string) => string, value: unknown) => {
    values.push(value);
    where.push(sql(`$${values.length}`));
  };
  if (filter.refs !== undefined) add((n) => `i.session_ref = ANY(${n}::text[])`, filter.refs);
  if (filter.provider !== undefined) add((n) => `i.provider = ${n}`, filter.provider);
  if (filter.refPrefix !== undefined) add((n) => `starts_with(i.session_ref, ${n})`, filter.refPrefix);
  if (filter.activeFrom !== undefined) add((n) => `i.last_event_at >= ${n}::timestamptz`, filter.activeFrom);
  if (filter.activeTo !== undefined) add((n) => `i.first_event_at <= ${n}::timestamptz`, filter.activeTo);
  if (filter.viewer !== undefined) add((n) => `(o.user_id = ${n}::uuid OR (m.sharing <> 'nothing' AND NOT EXISTS (
      SELECT 1 FROM hidden_projects h WHERE h.team_id = i.team_id AND h.user_id = o.user_id AND h.repository = i.repository)) OR (o.user_id IS NULL AND i.team_id = '${LOCAL_TEAM_ID}'))`, filter.viewer);
  const mine = filter.viewer === undefined ? 'true' : `(o.user_id = $${values.length}::uuid OR (o.user_id IS NULL AND i.team_id = '${LOCAL_TEAM_ID}'))`;
  const result = await db.query<IndexedSession>(
    `SELECT i.team_id::text AS team_id, i.session_ref, i.provider, i.status, ${ISO('i.status_since')} AS status_since, ${ISO('i.first_event_at')} AS first_event_at,
       ${ISO('i.last_event_at')} AS last_event_at, ${ISO('i.last_received_at')} AS last_received_at, i.event_count AS events,
       i.start_missing, i.repository, i.branch, i.last_event_type, i.last_activity, ${mine} AS mine, o.user_id::text AS owner_id, coalesce(m.sharing = 'activity', false) AS shares_activity, n.name, ${ISO('r.last_seen_at')} AS reporter_seen_at, ${SHOWN_NAME('i.team_id')} AS owner, c.label AS device
     FROM session_index i
     LEFT JOIN session_reporters s ON s.team_id = i.team_id AND s.session_ref = i.session_ref
     LEFT JOIN reporters r ON r.team_id = s.team_id AND r.reporter_id = s.reporter_id
     LEFT JOIN session_owners o ON o.team_id = i.team_id AND o.session_ref = i.session_ref
     LEFT JOIN memberships m ON m.team_id = o.team_id AND m.user_id = o.user_id
     LEFT JOIN users u ON u.user_id = o.user_id
     LEFT JOIN session_names n ON n.team_id = i.team_id AND n.session_ref = i.session_ref
     LEFT JOIN reporter_credentials c ON c.reporter_id = s.reporter_id AND c.team_id = o.team_id AND c.user_id = o.user_id
     WHERE ${where.join(' AND ')}
     ORDER BY i.team_id, i.session_ref`,
    values,
  );
  // A session can be stored in two of the reader's teams (its device was enrolled for another team while it ran). It
  // is one session: the part with the latest event is shown, everywhere the same.
  const latest = new Map<string, IndexedSession>();
  for (const row of result.rows) {
    const other = latest.get(row.session_ref);
    if (other === undefined || row.last_event_at > other.last_event_at) latest.set(row.session_ref, row);
  }
  return [...latest.values()];
}
