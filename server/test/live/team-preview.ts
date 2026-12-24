/**
 * Serves the dashboard in team mode with an invented workspace, for looking at pages and taking screenshots:
 *
 *   node dist/server/test/live/team-preview.js [port]     (needs dashboard/dist; Ctrl+C deletes everything)
 *
 * A throwaway PostgreSQL cluster and certificate, on 127.0.0.1 only. Sign in as `kim` (owner), `ravi`, `lena` or `tom`
 * with the password printed at the start. No real person, project or session is in it.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { acceptInvitation, createInvitation, setSharing, type Role } from '../../src/accounts.js';
import { buildApp } from '../../src/app.js';
import { createPool } from '../../src/db.js';
import { migrate } from '../../src/migrate.js';
import { createEnrollmentCode, enrollReporter } from '../../src/reporter-credentials.js';
import { answerHandoff, setTeamPreferences, sharePost, teamPosts } from '../../src/team-space.js';
import { createWorkspace } from '../../src/workspaces.js';
import { createAppDatabase } from '../support/app-role.js';
import { event } from '../support/fixtures.js';
import { createCluster } from '../support/pg-cluster.js';
import { createTeam } from '../support/team.js';
import { makeCertificate } from '../support/tls.js';

const port = Number(process.argv[2] ?? 8944);
const PASSWORD = 'violet-harbour-93-lamp';
const directory = mkdtempSync(join(tmpdir(), 'a2a-team-preview-'));
const { cert, key } = makeCertificate(directory);
const cluster = await createCluster();
const { url } = await createAppDatabase(cluster);
const pool = createPool(url);
await migrate(pool);
const app = buildApp({ devToken: undefined, pool, transport: { kind: 'tls', cert, key }, web: { publicUrl: `https://127.0.0.1:${port}`, signup: 'open', dashboardDir: fileURLToPath(new URL('../../../../../dashboard/dist', import.meta.url)) } });
const stop = async () => {
  await app.close();
  await pool.end();
  await cluster.destroy();
  rmSync(directory, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.stdin.on('end', () => void stop()).resume();

const first = await createTeam(pool, 'Seed');
async function person(teamId: string, login: string, displayName: string, role: Role = 'member') {
  const { token } = await createInvitation(pool, teamId, role, undefined);
  const result = await acceptInvitation(pool, token, { login, displayName, password: PASSWORD });
  if (!result.ok) throw new Error(result.code);
  return result.userId;
}
const kim = await person(first, 'kim', 'Kim Alder');
const team = (await createWorkspace(pool, kim, 'Harbour Studio'))?.teamId as string;
await pool.query('DELETE FROM memberships WHERE team_id = $1', [first]);
const [ravi, lena, tom] = [await person(team, 'ravi', 'Ravi Moss', 'admin'), await person(team, 'lena', 'Lena Birch'), await person(team, 'tom', 'Tom Reed')];

let seed = 7;
const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
const flushes: (() => Promise<void>)[] = [];
const refOf: Record<string, string> = {};
async function device(userId: string, label: string) {
  const [reporterId, secret] = [randomUUID(), randomBytes(32).toString('base64url')];
  const { code } = await createEnrollmentCode(pool, team, userId, userId);
  await enrollReporter(pool, { code, reporterId, secret, label });
  const send = async (events: unknown[]) => {
    const r = await app.inject({ method: 'POST', url: '/v1/events', headers: { authorization: `Bearer ${reporterId}.${secret}`, 'content-type': 'application/json' }, payload: JSON.stringify({ events }) });
    if (r.statusCode !== 200) throw new Error(r.body);
  };
  // Sent together at the end: the server's limit on requests applies here too.
  const waiting: unknown[] = [];
  flushes.push(async () => {
    for (let i = 0; i < waiting.length; i += 90) await send(waiting.slice(i, i + 90));
  });
  /** One session that began `minutes` ago: turns with tools, then `last` events. */
  return async (minutes: number, provider: string, repository: string, branch: string | undefined, turns: number, last: string[], name?: string) => {
    const session_ref = randomBytes(32).toString('hex');
    if (name !== undefined) refOf[name] = session_ref;
    let t = Date.now() - minutes * 60_000;
    const make = (event_type: string, activity?: string) => event({ session_ref, provider, event_type, observed_at: new Date(Math.min(t, Date.now() - 1000)).toISOString(), schema_version: 2, repository, ...(branch === undefined ? {} : { branch }), ...(activity === undefined ? {} : { activity }) });
    const events: unknown[] = provider === 'antigravity' ? [] : [make('session_start')];
    for (let i = 0; i < turns; i += 1) {
      t += 20_000;
      events.push(make('prompt_submit'));
      for (let k = 0; k < 2 + random() * 5; k += 1) {
        t += 15_000;
        if (provider !== 'antigravity') events.push(make('tool_use_start', 'edit'));
        events.push(make(random() < 0.08 ? 'tool_use_failure' : 'tool_use_end', 'edit'));
      }
      t += 10_000;
      if (i < turns - 1 || last.length === 0) events.push(make('agent_stop'));
    }
    for (const type of last) {
      t += 20_000;
      events.push(make(type));
    }
    waiting.push(...events);
  };
}
const people = [[await device(kim, 'Studio desktop'), 'claude-code'], [await device(ravi, 'Laptop'), 'codex'], [await device(lena, 'Laptop'), 'antigravity'], [await device(tom, 'Workstation'), 'claude-code']] as const;
const PROJECTS = [['Booking site', 'main'], ['Booking site', 'fix/calendar'], ['Handbook', 'main'], ['Mail service', 'feature/retries']] as const;
for (let day = 27; day > 0; day -= 1) {
  for (const [run, provider] of people) {
    if (random() < 0.45) continue;
    const [repository, branch] = PROJECTS[Math.floor(random() * PROJECTS.length)] as (typeof PROJECTS)[number];
    await run(day * 1440 + Math.floor(random() * 200), random() < 0.75 ? provider : 'claude-code', repository, branch, 1 + Math.floor(random() * 4), provider === 'antigravity' ? [] : [random() < 0.1 ? 'agent_turn_failure' : 'agent_stop', 'session_end']);
  }
}
await people[0][0](9, 'claude-code', 'Booking site', 'main', 2, [], 'kim');
await people[1][0](7, 'codex', 'Booking site', 'main', 1, ['permission_request']);
await people[2][0](12, 'antigravity', 'Handbook', undefined, 2, []);
await people[3][0](90, 'claude-code', 'Mail service', 'feature/retries', 3, ['agent_turn_failure'], 'tom');

for (const flush of flushes) await flush();

const share = (author: string, post: Parameters<typeof sharePost>[3]) => sharePost(pool, team, author, post);
await share(tom, { kind: 'handoff', title: 'Retry limit in the mail queue', repository: 'Mail service', recipient: kim, sessionRef: refOf['tom'], body: 'Done: the queue stops after five tries and keeps the message.\nLeft: the delay between tries is still fixed. It should grow.\nWatch out: two tests use the real clock and are slow.' });
await share(lena, { kind: 'summary', title: 'Handbook chapters are in the new order', repository: 'Handbook', body: 'All chapters moved. Old links redirect. The glossary still needs an owner.' });
await share(ravi, { kind: 'standup', title: 'Calendar', repository: 'Booking site', body: 'Yesterday: found why weeks start on the wrong day.\nToday: fix and tests.\nBlocked: nothing.' });
await share(ravi, { kind: 'handoff', title: 'Month view needs a second look', repository: 'Booking site', body: 'Works in Chrome and Edge. Not checked in Safari.' });
const open = (await teamPosts(pool, { teamId: team, viewer: lena, now: Date.now() })).posts.find((p) => p.title.startsWith('Month'));
await answerHandoff(pool, team, lena, open?.post_id as string, 'accepted');
await pool.query("UPDATE memberships SET team_seen_at = now() - interval '1 day' WHERE team_id = $1", [team]);
for (const user of [ravi, tom]) await setTeamPreferences(pool, team, user, { shareUsage: true });
await setSharing(pool, lena, team, 'activity');
await app.listen({ host: '127.0.0.1', port });
console.log(`https://127.0.0.1:${port}  password: ${PASSWORD}`);
