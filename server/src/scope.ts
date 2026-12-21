/**
 * Team scope (D-037 step 7b): which teams a request may read and which one it may write to.
 *
 * Every data query runs in a transaction that names its teams in the setting `a2a.team_ids`
 * (`withTeams`). PostgreSQL row-level security (migration 0004) then hides and refuses every other team's rows,
 * and every query also filters by team explicitly, so neither layer alone has to be right.
 */

import type pg from 'pg';

import type { Queryable } from './state.js';

/** The team of development mode and of all data stored before teams existed. */
export const LOCAL_TEAM_ID = '00000000-0000-4000-8000-000000000001';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface Scope {
  /** Teams whose data may be read (a dashboard user's teams). */
  readonly readTeams: readonly string[];
  /** The one team new data is stored for (a reporter's team); absent for read-only credentials. */
  readonly writeTeam: string | undefined;
  /**
   * The enrolled reporter installation a credential belongs to (team mode, D-037 step 7d). Its contact records
   * use this ID; a request naming another `reporter_id` is refused.
   */
  readonly reporterId?: string;
  /**
   * Team mode: the signed-in user (reads are limited to what others share with them), or the owner of the
   * reporter (sessions it reports belong to them). Absent in development, which has no users.
   */
  readonly userId?: string;
}

/** Development mode: the development token reads and writes the local team. */
export const LOCAL_SCOPE: Scope = Object.freeze({ readTeams: Object.freeze([LOCAL_TEAM_ID]), writeTeam: LOCAL_TEAM_ID });

/** Names `teamIds` for row-level security for the rest of the current transaction. */
export async function setTeams(db: Queryable, teamIds: readonly string[]): Promise<void> {
  if (!teamIds.every((id) => UUID.test(id))) throw new Error('invalid team id');
  await db.query("SELECT set_config('a2a.team_ids', $1, true)", [`{${teamIds.join(',')}}`]);
}

/** Runs `run` in one transaction scoped to `teamIds`. Throws on database failure (after rolling back). */
export async function withTeams<T>(pool: pg.Pool, teamIds: readonly string[], run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let healthy = false;
  try {
    await client.query('BEGIN');
    await setTeams(client, teamIds);
    const result = await run(client);
    await client.query('COMMIT');
    healthy = true;
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release(!healthy);
  }
}

/** Every team (the `teams` table has no row-level security): for maintenance across teams only. */
export async function allTeamIds(db: Queryable): Promise<string[]> {
  return (await db.query<{ team_id: string }>('SELECT team_id::text AS team_id FROM teams ORDER BY 1')).rows.map((row) => row.team_id);
}

/** True when the connected role is exempt from row-level security (superuser or BYPASSRLS). */
export async function roleBypassesRls(db: Queryable): Promise<boolean> {
  const result = await db.query<{ bypass: boolean }>('SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user');
  return result.rows[0]?.bypass !== false;
}
