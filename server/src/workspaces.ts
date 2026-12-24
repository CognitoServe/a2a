/**
 * Workspaces (teams) and their members (D-069): creating, leaving and deleting them, roles, invitations and which
 * projects a member hides.
 *
 * Roles: an owner manages everything; an admin manages members and their invitations, never owners, admins or roles; a
 * member manages only themselves. A workspace always keeps at least one owner. Every rule is checked here, inside the
 * transaction that locks the memberships, not only in the routes.
 */

import { randomUUID } from 'node:crypto';

import type pg from 'pg';

import type { Role } from './accounts.js';
import { audit } from './audit.js';
import { allTeamIds, setTeams, withTeams } from './scope.js';
import type { Queryable } from './state.js';

/** Bounds what one account can create on an open server. */
export const MAX_OWNED_WORKSPACES = 10;

export const isWorkspaceName = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() === value && [...value].length >= 1 && [...value].length <= 60 && !/[\p{Cc}\p{Cf}]|\s\s/u.test(value) && value.normalize('NFKC') === value;

const manages = (actor: Role, target: Role) => actor === 'owner' || (actor === 'admin' && target === 'member');

export async function createWorkspace(pool: pg.Pool, userId: string, name: string): Promise<{ teamId: string } | undefined> {
  const teamId = randomUUID();
  return withTeams(pool, [teamId], async (client) => {
    // Locks the account, so parallel requests cannot pass the limit together.
    await client.query('SELECT 1 FROM users WHERE user_id = $1 FOR UPDATE', [userId]);
    const owned = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM memberships WHERE user_id = $1 AND role = 'owner'", [userId]);
    if ((owned.rows[0]?.n ?? 0) >= MAX_OWNED_WORKSPACES) return undefined;
    await client.query('INSERT INTO teams (team_id, name) VALUES ($1, $2)', [teamId, name]);
    await client.query("INSERT INTO memberships (team_id, user_id, role, sharing) VALUES ($1, $2, 'owner', 'status_only')", [teamId, userId]);
    await audit(client, userId, 'team_created', teamId, teamId);
    return { teamId };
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

interface LockedMember {
  readonly user_id: string;
  readonly role: Role;
  readonly login: string;
}
/** Locks the team's memberships, so two people cannot remove or demote each other at the same time. */
async function lockMembers(client: Queryable, teamId: string): Promise<LockedMember[]> {
  return (
    await client.query<LockedMember>(
      'SELECT m.user_id::text AS user_id, m.role, u.login FROM memberships m JOIN users u ON u.user_id = m.user_id WHERE m.team_id = $1 ORDER BY m.user_id FOR UPDATE OF m',
      [teamId],
    )
  ).rows;
}
const lastOwner = (members: readonly LockedMember[], userId: string) => members.some((m) => m.user_id === userId && m.role === 'owner') && members.filter((m) => m.role === 'owner').length === 1;

/** Ends one membership: access, devices, and codes and invitations that could bring the person back. */
async function endMembership(client: Queryable, teamId: string, userId: string): Promise<void> {
  const values = [teamId, userId];
  await client.query('DELETE FROM memberships WHERE team_id = $1 AND user_id = $2', values);
  await client.query('UPDATE reporter_credentials SET revoked_at = now() WHERE team_id = $1 AND user_id = $2 AND revoked_at IS NULL', values);
  await client.query('UPDATE enrollment_codes SET used_at = now() WHERE team_id = $1 AND (user_id = $2 OR created_by = $2) AND used_at IS NULL', values);
  await client.query('UPDATE invitations SET used_at = now() WHERE team_id = $1 AND created_by = $2 AND used_at IS NULL', values);
  await client.query('DELETE FROM device_requests WHERE team_id = $1 AND user_id = $2', values);
}

/**
 * Removes a member on behalf of someone who manages them. Their sessions stay stored until retention but are no longer
 * shown. The last owner cannot be removed.
 */
export async function removeMember(pool: pg.Pool, actorId: string, teamId: string, login: string): Promise<'removed' | 'not_found' | 'forbidden' | 'last_owner'> {
  return withTeams(pool, [teamId], async (client) => {
    const members = await lockMembers(client, teamId);
    const actor = members.find((m) => m.user_id === actorId);
    const target = members.find((m) => m.login === login);
    if (actor === undefined || actor.role === 'member' || target === undefined) return 'not_found';
    if (lastOwner(members, target.user_id)) return 'last_owner';
    if (target.user_id !== actorId && !manages(actor.role, target.role)) return 'forbidden';
    await endMembership(client, teamId, target.user_id);
    await audit(client, actorId, 'member_removed', target.user_id, teamId);
    return 'removed';
  });
}

/** Leaves a workspace; with `deleteActivity` also deletes what this person's devices reported to it. */
export async function leaveWorkspace(pool: pg.Pool, userId: string, teamId: string, deleteActivity: boolean): Promise<'left' | 'not_found' | 'last_owner'> {
  return withTeams(pool, [teamId], async (client) => {
    const members = await lockMembers(client, teamId);
    if (!members.some((m) => m.user_id === userId)) return 'not_found';
    if (lastOwner(members, userId)) return 'last_owner';
    await endMembership(client, teamId, userId);
    if (deleteActivity) await deleteUserActivity(client, teamId, userId);
    await audit(client, userId, 'member_left', teamId, teamId);
    return 'left';
  });
}

/** Gives a member another role; owners only. */
export async function setRole(pool: pg.Pool, actorId: string, teamId: string, login: string, role: Role): Promise<'changed' | 'not_found' | 'forbidden' | 'last_owner'> {
  return withTeams(pool, [teamId], async (client) => {
    const members = await lockMembers(client, teamId);
    const actor = members.find((m) => m.user_id === actorId);
    const target = members.find((m) => m.login === login);
    if (actor === undefined || target === undefined) return 'not_found';
    if (actor.role !== 'owner') return 'forbidden';
    if (role !== 'owner' && lastOwner(members, target.user_id)) return 'last_owner';
    if (target.role === role) return 'changed';
    await client.query('UPDATE memberships SET role = $3 WHERE team_id = $1 AND user_id = $2', [teamId, target.user_id, role]);
    // An invitation carries its creator's authority only while they have it.
    if (role === 'member') await client.query('UPDATE invitations SET used_at = now() WHERE team_id = $1 AND created_by = $2 AND used_at IS NULL', [teamId, target.user_id]);
    if (role === 'admin') await client.query("UPDATE invitations SET used_at = now() WHERE team_id = $1 AND created_by = $2 AND role <> 'member' AND used_at IS NULL", [teamId, target.user_id]);
    await audit(client, actorId, `role_${role}`, target.user_id, teamId);
    return 'changed';
  });
}

/** Deletes everything `userId`'s devices reported to the team. Run inside a transaction scoped to the team. */
export async function deleteUserActivity(client: Queryable, teamId: string, userId: string): Promise<void> {
  const values = [teamId, userId];
  const owned = 'SELECT session_ref FROM session_owners WHERE team_id = $1 AND user_id = $2';
  for (const table of ['events', 'session_index', 'session_reporters', 'session_names']) {
    await client.query(`DELETE FROM ${table} WHERE team_id = $1 AND session_ref IN (${owned})`, values);
  }
  await client.query('DELETE FROM session_owners WHERE team_id = $1 AND user_id = $2', values);
  await client.query('DELETE FROM team_posts WHERE team_id = $1 AND author_id = $2', values);
  const devices = 'SELECT reporter_id FROM reporter_credentials WHERE team_id = $1 AND user_id = $2';
  await client.query(`DELETE FROM contact_gaps WHERE team_id = $1 AND reporter_id IN (${devices})`, values);
  await client.query(`DELETE FROM reporters WHERE team_id = $1 AND reporter_id IN (${devices})`, values);
  await client.query('DELETE FROM hidden_projects WHERE team_id = $1 AND user_id = $2', values);
}

/** Every table with a team's rows, children first. */
const TEAM_TABLES = ['team_posts', 'events', 'session_index', 'session_reporters', 'session_names', 'session_owners', 'contact_gaps', 'reporters', 'hidden_projects', 'invitations', 'enrollment_codes', 'device_requests', 'reporter_credentials', 'memberships', 'teams'];

/** Deletes a workspace and everything stored for it. Run inside a transaction scoped to the team. */
async function deleteTeamRows(client: Queryable, teamId: string): Promise<void> {
  for (const table of TEAM_TABLES) await client.query(`DELETE FROM ${table} WHERE team_id = $1`, [teamId]);
}

/** Owners only, and only with the workspace's exact name typed. `pool` should allow long statements. */
export async function deleteWorkspace(pool: pg.Pool, actorId: string, teamId: string, typedName: string): Promise<'deleted' | 'not_found' | 'forbidden' | 'name_mismatch'> {
  const allowed = await withTeams(pool, [teamId], async (client) => {
    const row = (await client.query<{ role: Role; name: string }>('SELECT m.role, t.name FROM memberships m JOIN teams t ON t.team_id = m.team_id WHERE m.team_id = $1 AND m.user_id = $2', [teamId, actorId])).rows[0];
    if (row === undefined) return 'not_found' as const;
    if (row.role !== 'owner') return 'forbidden' as const;
    if (row.name !== typedName) return 'name_mismatch' as const;
    // Committed first: devices stop being accepted before their data goes, so nothing arrives in between.
    await client.query('UPDATE reporter_credentials SET revoked_at = now() WHERE team_id = $1 AND revoked_at IS NULL', [teamId]);
    return undefined;
  });
  if (allowed !== undefined) return allowed;
  await withTeams(pool, [teamId], async (client) => {
    await deleteTeamRows(client, teamId);
    await audit(client, actorId, 'team_deleted', teamId);
  });
  return 'deleted';
}

/**
 * Deletes an account and everything it owns: its activity in every workspace (ones it left too), devices, sign-ins and
 * the workspaces it is alone in. Refused while it is the last owner of a workspace that has other members; their names
 * are returned. The audit log keeps only the random account ID, for its year.
 */
export async function deleteAccount(pool: pg.Pool, userId: string): Promise<{ readonly deleted: true } | { readonly deleted: false; readonly blockedBy: readonly string[] }> {
  const blockedBy = await withTeams(pool, [], async (client) => {
    const blocked = await blockingWorkspaces(client, userId);
    if (blocked.length === 0) {
      await client.query('UPDATE reporter_credentials SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
      await client.query('UPDATE login_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    }
    return blocked;
  });
  if (blockedBy.length > 0) return { deleted: false, blockedBy };
  return withTeams(pool, [], async (client) => {
    const teams = await allTeamIds(client);
    await setTeams(client, teams);
    for (const { team_id: teamId } of (await client.query<{ team_id: string }>('SELECT team_id::text AS team_id FROM memberships WHERE user_id = $1 ORDER BY team_id', [userId])).rows) await lockMembers(client, teamId);
    const blocked = await blockingWorkspaces(client, userId); // someone may have joined meanwhile
    if (blocked.length > 0) return { deleted: false, blockedBy: blocked };
    const alone = (
      await client.query<{ team_id: string }>(
        'SELECT m.team_id::text AS team_id FROM memberships m WHERE m.user_id = $1 AND NOT EXISTS (SELECT 1 FROM memberships o WHERE o.team_id = m.team_id AND o.user_id <> $1)',
        [userId],
      )
    ).rows.map((row) => row.team_id);
    for (const teamId of alone) await deleteTeamRows(client, teamId);
    const touched = await client.query<{ team_id: string }>(
      'SELECT team_id::text AS team_id FROM session_owners WHERE user_id = $1 UNION SELECT team_id::text FROM reporter_credentials WHERE user_id = $1 UNION SELECT team_id::text FROM hidden_projects WHERE user_id = $1 UNION SELECT team_id::text FROM team_posts WHERE author_id = $1',
      [userId],
    );
    for (const { team_id: teamId } of touched.rows) await deleteUserActivity(client, teamId, userId);
    await client.query('DELETE FROM reporter_credentials WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM enrollment_codes WHERE user_id = $1 OR created_by = $1', [userId]);
    await client.query('DELETE FROM invitations WHERE created_by = $1', [userId]);
    await client.query('DELETE FROM memberships WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM login_sessions WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM users WHERE user_id = $1', [userId]);
    await audit(client, null, 'account_deleted', userId);
    return { deleted: true };
  });
}

async function blockingWorkspaces(client: Queryable, userId: string): Promise<string[]> {
  return (
    await client.query<{ name: string }>(
      `SELECT t.name FROM memberships m JOIN teams t ON t.team_id = m.team_id
       WHERE m.user_id = $1 AND m.role = 'owner'
         AND EXISTS (SELECT 1 FROM memberships o WHERE o.team_id = m.team_id AND o.user_id <> $1)
         AND NOT EXISTS (SELECT 1 FROM memberships o WHERE o.team_id = m.team_id AND o.user_id <> $1 AND o.role = 'owner') ORDER BY t.name`,
      [userId],
    )
  ).rows.map((row) => row.name);
}

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export interface InvitationListing {
  readonly invitation_id: string;
  readonly role: Role;
  readonly email: string | null;
  readonly max_uses: number;
  readonly uses: number;
  readonly created_at: string;
  readonly expires_at: string;
  readonly created_by: string | null;
}

/** Invitations of a team that still work. The links themselves cannot be shown again: only hashes are stored. */
export async function listInvitations(db: Queryable, teamId: string): Promise<InvitationListing[]> {
  return (
    await db.query<InvitationListing>(
      `SELECT i.invitation_id::text AS invitation_id, i.role, i.email, i.max_uses, i.uses, ${ISO('i.created_at')} AS created_at, ${ISO('i.expires_at')} AS expires_at, u.display_name AS created_by
       FROM invitations i LEFT JOIN users u ON u.user_id = i.created_by
       WHERE i.team_id = $1 AND i.used_at IS NULL AND i.expires_at > now() ORDER BY i.created_at DESC`,
      [teamId],
    )
  ).rows;
}

/** Admins may revoke invitations of members, owners any. */
export async function revokeInvitation(pool: pg.Pool, actorId: string, actorRole: Role, teamId: string, invitationId: string): Promise<boolean> {
  return withTeams(pool, [], async (client) => {
    const result = await client.query("UPDATE invitations SET used_at = now() WHERE team_id = $1 AND invitation_id = $2 AND used_at IS NULL AND ($3 OR role = 'member')", [teamId, invitationId, actorRole === 'owner']);
    if ((result.rowCount ?? 0) === 0) return false;
    await audit(client, actorId, 'invitation_revoked', teamId, teamId);
    return true;
  });
}

/** The team and role of an invitation that still works, for the page that asks whether to join. */
export async function describeInvitation(db: Queryable, tokenHash: Buffer): Promise<{ team_name: string; role: Role; email: string | null; expires_at: string } | undefined> {
  return (
    await db.query<{ team_name: string; role: Role; email: string | null; expires_at: string }>(
      `SELECT t.name AS team_name, i.role, i.email, ${ISO('i.expires_at')} AS expires_at FROM invitations i JOIN teams t ON t.team_id = i.team_id
       WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.expires_at > now()`,
      [tokenHash],
    )
  ).rows[0];
}

/** The member's own project labels in a team, and whether the team sees sessions that carry them. */
export async function listOwnProjects(pool: pg.Pool, teamId: string, userId: string): Promise<{ repository: string; shared: boolean }[]> {
  return withTeams(pool, [teamId], async (client) =>
    (
      await client.query<{ repository: string; shared: boolean }>(
        `SELECT p.repository, bool_and(p.shared) AS shared FROM (
           SELECT DISTINCT i.repository, true AS shared FROM session_index i JOIN session_owners o ON o.team_id = i.team_id AND o.session_ref = i.session_ref
             WHERE i.team_id = $1 AND o.user_id = $2 AND i.repository IS NOT NULL
           UNION ALL SELECT repository, false FROM hidden_projects WHERE team_id = $1 AND user_id = $2) p
         GROUP BY p.repository ORDER BY lower(p.repository), p.repository`,
        [teamId, userId],
      )
    ).rows,
  );
}

export async function setProjectShared(pool: pg.Pool, teamId: string, userId: string, repository: string, shared: boolean): Promise<void> {
  await withTeams(pool, [teamId], async (client) => {
    if (shared) await client.query('DELETE FROM hidden_projects WHERE team_id = $1 AND user_id = $2 AND repository = $3', [teamId, userId, repository]);
    else await client.query('INSERT INTO hidden_projects (team_id, user_id, repository) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [teamId, userId, repository]);
  });
}
