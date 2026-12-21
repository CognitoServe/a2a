/**
 * Team-mode administration on the server host (D-037 step 7c). Uses the server's database settings
 * (`A2A_DATABASE_URL` or `A2A_DATABASE_URL_FILE`) and applies pending migrations first.
 *
 *   node server/dist/server/scripts/admin.js bootstrap <team name> --url https://<server>
 *       First team and its first admin; refused once any account exists.
 *   node server/dist/server/scripts/admin.js add-team <team name> --url https://<server>
 *       Another team; prints an invitation for its first admin.
 *   node server/dist/server/scripts/admin.js invite <team name> [--admin] --url https://<server>
 *       An invitation to an existing team.
 *
 * Each prints one single-use invitation link, valid 24 hours, on stdout and nothing else secret. The token is in
 * the link's fragment (after `#`), which browsers do not send to servers or proxies. There are no default accounts.
 */

import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createInvitation, type Role } from '../src/accounts.js';
import { audit } from '../src/audit.js';
import { loadDatabaseUrl } from '../src/config.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { roleBypassesRls, withTeams } from '../src/scope.js';

const USAGE = 'usage: admin.js (bootstrap|add-team|invite) <team name> [--admin] --url https://<server>';

export interface AdminResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const isTeamName = (value: string | undefined): value is string => value !== undefined && value.trim() === value && value.length >= 1 && value.length <= 100 && !/[\p{Cc}]/u.test(value);

function parseUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || (url.pathname !== '/' && url.pathname !== '')) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export async function runAdmin(args: readonly string[], env: Readonly<Record<string, string | undefined>>): Promise<AdminResult> {
  const fail = (message: string): AdminResult => ({ code: 1, stdout: '', stderr: `a2a-admin: ${message}\n` });
  const [command, team, ...rest] = args;
  let admin = false;
  let origin: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--admin' && command === 'invite') admin = true;
    else if (rest[i] === '--url' && origin === undefined) origin = parseUrl(rest[++i]);
    else return fail(USAGE);
  }
  if ((command !== 'bootstrap' && command !== 'add-team' && command !== 'invite') || !isTeamName(team)) return fail(USAGE);
  if (origin === undefined) return fail('--url must be the server’s https:// address (no path)');
  const database = loadDatabaseUrl(env);
  if (!database.ok) return fail(`failed (${database.code})`);
  const pool = createPool(database.url, 'maintenance');
  try {
    // Like the server: a role that skips row-level security must not create or change the schema.
    if (await roleBypassesRls(pool)) return fail('failed (database_role_bypasses_rls)');
    const migrated = await migrate(pool);
    if (!migrated.ok) return fail(`failed (${migrated.code})`);
    let teamId: string;
    let role: Role = 'admin';
    if (command === 'invite') {
      const found = await pool.query<{ team_id: string }>('SELECT team_id::text AS team_id FROM teams WHERE name = $1', [team]);
      if (found.rowCount !== 1) return fail('no team has that name');
      teamId = found.rows[0]?.team_id ?? '';
      role = admin ? 'admin' : 'member';
    } else {
      if (command === 'bootstrap' && ((await pool.query('SELECT 1 FROM users LIMIT 1')).rowCount ?? 0) > 0) {
        return fail('accounts already exist; use add-team or invite');
      }
      if (((await pool.query('SELECT 1 FROM teams WHERE name = $1', [team])).rowCount ?? 0) > 0) return fail('a team with that name exists');
      teamId = randomUUID();
    }
    const invitation = await withTeams(pool, [], async (client) => {
      if (command !== 'invite') {
        await client.query('INSERT INTO teams (team_id, name) VALUES ($1, $2)', [teamId, team]);
        await audit(client, null, 'team_created', teamId);
      }
      return createInvitation(client, teamId, role, undefined);
    });
    return {
      code: 0,
      stdout: `${origin}/#invite=${invitation.token}\n`,
      stderr: `a2a-admin: single-use ${role} invitation to "${team}", valid until ${invitation.expiresAt}\n`,
    };
  } catch {
    return fail('failed (database_unavailable)');
  } finally {
    await pool.end().catch(() => {});
  }
}

if (process.argv[1] !== undefined && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  const result = await runAdmin(process.argv.slice(2), process.env);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
