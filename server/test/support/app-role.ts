/**
 * A database owned by an ordinary role (no SUPERUSER, no BYPASSRLS), as team mode requires (D-037 step 7b):
 * row-level security applies to it, unlike to the test cluster's superuser.
 */

import { randomBytes } from 'node:crypto';

import pg from 'pg';

import type { TestCluster } from './pg-cluster.js';

export async function createAppDatabase(cluster: TestCluster): Promise<{ readonly url: string; readonly role: string; readonly password: string }> {
  const suffix = randomBytes(6).toString('hex');
  const role = `a2a_app_${suffix}`;
  const database = `a2a_team_${suffix}`;
  const password = randomBytes(18).toString('hex');
  const client = new pg.Client({ connectionString: cluster.url() });
  await client.connect();
  try {
    await client.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}'`);
    await client.query(`CREATE DATABASE ${database} OWNER ${role}`);
  } finally {
    await client.end();
  }
  const url = new URL(cluster.url(database));
  url.username = role;
  url.password = password;
  return { url: url.toString(), role, password };
}
