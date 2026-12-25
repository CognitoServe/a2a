/** Test helpers for team mode: teams, accounts and login sessions created directly in the database. */

import { randomBytes, randomUUID } from 'node:crypto';

import type pg from 'pg';

import { acceptInvitation, createInvitation, startSession, type Role } from '../../src/accounts.js';

export async function createTeam(pool: pg.Pool, name: string): Promise<string> {
  const teamId = randomUUID();
  await pool.query('INSERT INTO teams (team_id, name) VALUES ($1, $2)', [teamId, name]);
  return teamId;
}

/** A new account in `teamId` with `role` (its password has digits only: hexadecimal can contain a login such as "ada", which is refused); returns its user ID, login and a login-session cookie value. */
export async function createUser(pool: pg.Pool, teamId: string, login: string, role: Role = 'member'): Promise<{ userId: string; login: string; cookie: string }> {
  const { token } = await createInvitation(pool, teamId, role, undefined);
  const result = await acceptInvitation(pool, token, { login, displayName: `${login} name`, password: `pw-${BigInt(`0x${randomBytes(12).toString('hex')}`)}` });
  if (!result.ok) throw new Error(result.code);
  return { userId: result.userId, login, cookie: await startSession(pool, result.userId) };
}

/** Adds an existing user to another team. */
export async function addMember(pool: pg.Pool, teamId: string, userId: string, role: Role = 'member'): Promise<void> {
  await pool.query('INSERT INTO memberships (team_id, user_id, role) VALUES ($1, $2, $3)', [teamId, userId, role]);
}
