/**
 * What the members of a workspace see together (D-080): a feed, projects, potential overlaps, handoffs and notes,
 * standups, opt-in usage counts and the workspace's history.
 *
 * - Everything about sessions starts from `loadIndexedSessions` with a viewer, so it can show no session that the
 *   session list would not: sharing levels and hidden projects apply everywhere.
 * - Texts are only what their author wrote and sent here. A handoff to one person is read by the two of them only;
 *   owners and admins get no exception.
 * - Read-only towards agents: accepting a handoff changes a word in the database, nothing on any computer.
 * All functions run inside a transaction scoped to the one team.
 */

import type pg from 'pg';

import { SHOWN_NAME, type Role } from './accounts.js';
import { audit } from './audit.js';
import { withTeams } from './scope.js';
import { loadIndexedSessions, type IndexedSession } from './session-index.js';
import type { Queryable } from './state.js';

export const POST_KINDS = ['handoff', 'summary', 'standup'] as const;
export type PostKind = (typeof POST_KINDS)[number];
export const NOTICES = ['handoff', 'post', 'overlap'] as const;
export type Notice = (typeof NOTICES)[number];

const DAY = 86_400_000;
/** Two people's sessions in one project count as "at the same time" when both had an event this recently. */
const OVERLAP_MS = 30 * 60_000;
export const USAGE_DAYS = 28;
const PROJECT_DAYS = 30;
const FEED_DAYS = 7;
const FEED_ITEMS = 60;
const FORMER = 'Former member';

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const iso = (ms: number) => new Date(ms).toISOString();

interface View {
  readonly teamId: string;
  readonly viewer: string;
  readonly now: number;
}

const names = async (db: Queryable, teamId: string) =>
  new Map((await db.query<{ id: string; name: string }>(`SELECT u.user_id::text AS id, ${SHOWN_NAME('m.team_id')} AS name FROM memberships m JOIN users u ON u.user_id = m.user_id WHERE m.team_id = $1`, [teamId])).rows.map((r) => [r.id, r.name]));

const visible = (db: Queryable, v: View, days: number) => loadIndexedSessions(db, [v.teamId], { viewer: v.viewer, activeFrom: iso(v.now - days * DAY) });

// ------------------------------------------------------------------------------------------------- overlaps

export interface Overlap {
  readonly repository: string;
  readonly me: boolean;
  readonly sessions: readonly { readonly owner: string; readonly me: boolean; readonly provider: string; readonly branch: string | null; readonly session_ref: string; readonly last_event_at: string }[];
}

/**
 * Projects where agents of two or more people were active within the last half hour, unless their branches are known to
 * differ. Inferred from labels people chose: equal names may be different folders, and no file is known.
 */
export function teamOverlaps(sessions: readonly IndexedSession[], now: number): Overlap[] {
  const active = sessions.filter((s) => s.repository !== null && s.owner_id !== null && s.status !== 'ended' && Math.abs(now - Date.parse(s.last_event_at)) <= OVERLAP_MS);
  const byProject = new Map<string, IndexedSession[]>();
  for (const s of active) byProject.set(s.repository as string, [...(byProject.get(s.repository as string) ?? []), s]);
  return [...byProject].flatMap(([repository, all]) => {
    const meeting = all.filter((s) => all.some((o) => o.owner_id !== s.owner_id && (o.branch === null || s.branch === null || o.branch === s.branch)));
    if (meeting.length === 0) return [];
    return [{ repository, me: meeting.some((s) => s.mine), sessions: meeting.map((s) => ({ owner: s.owner ?? FORMER, me: s.mine, provider: s.provider, branch: s.branch ?? null, session_ref: s.session_ref, last_event_at: s.last_event_at })) }];
  });
}

// ---------------------------------------------------------------------------------------------------- posts

export interface Post {
  readonly post_id: string;
  readonly kind: PostKind;
  readonly title: string;
  readonly body: string;
  readonly author: string;
  readonly mine: boolean;
  /** The one person a handoff is for, or null: the whole workspace. */
  readonly recipient: string | null;
  readonly to_me: boolean;
  readonly repository: string | null;
  /** Only when the reader can see that session anyway. */
  readonly session_ref: string | null;
  readonly state: string;
  readonly state_by: string | null;
  /** The reader accepted, declined or finished it. */
  readonly i_answered: boolean;
  readonly created_at: string;
}

/**
 * SQL: a handoff sent to `user` (a parameter) since they joined. Someone who left, or was removed, and is invited back
 * starts anew: what was sent to them in the earlier membership stays hidden (PR-17).
 */
const SENT_TO = (user: string) => `(recipient_id = ${user} AND team_posts.created_at >= (SELECT m.created_at FROM memberships m WHERE m.team_id = team_posts.team_id AND m.user_id = ${user}))`;

/** The posts `viewer` may read: those for everyone, and handoffs they wrote or were sent. */
async function loadPosts(db: Queryable, v: View, where = '', values: readonly unknown[] = []): Promise<Post[]> {
  const rows = (
    await db.query<{ post_id: string; kind: PostKind; title: string; body: string; author_id: string; recipient_id: string | null; repository: string | null; session_ref: string | null; state: string; state_by: string | null; created_at: string }>(
      `SELECT post_id::text AS post_id, kind, title, body, author_id::text AS author_id, recipient_id::text AS recipient_id, repository, session_ref, state, state_by::text AS state_by, ${ISO('created_at')} AS created_at
       FROM team_posts WHERE team_id = $1 AND (recipient_id IS NULL OR ${SENT_TO('$2')} OR author_id = $2) ${where} ORDER BY created_at DESC, post_id LIMIT 200`,
      [v.teamId, v.viewer, ...values],
    )
  ).rows;
  const who = await names(db, v.teamId);
  const refs = rows.flatMap((r) => r.session_ref ?? []);
  const seen = new Set(refs.length === 0 ? [] : (await loadIndexedSessions(db, [v.teamId], { viewer: v.viewer, refs })).map((s) => s.session_ref));
  return rows.map(({ author_id, recipient_id, ...r }) => ({
    ...r,
    author: who.get(author_id) ?? FORMER,
    mine: author_id === v.viewer,
    recipient: recipient_id === null ? null : (who.get(recipient_id) ?? FORMER),
    to_me: recipient_id === v.viewer,
    session_ref: r.session_ref !== null && seen.has(r.session_ref) ? r.session_ref : null,
    state_by: r.state_by === null ? null : (who.get(r.state_by) ?? FORMER),
    i_answered: r.state_by === v.viewer,
  }));
}

export interface NewPost {
  readonly kind: PostKind;
  readonly title: string;
  readonly body: string;
  readonly repository?: string | undefined;
  readonly recipient?: string | undefined;
  readonly sessionRef?: string | undefined;
}

export async function sharePost(pool: pg.Pool, teamId: string, author: string, post: NewPost): Promise<'shared' | 'not_found'> {
  return withTeams(pool, [teamId], async (client) => {
    if (post.recipient !== undefined && (post.recipient === author || (await client.query('SELECT 1 FROM memberships WHERE team_id = $1 AND user_id = $2', [teamId, post.recipient])).rowCount !== 1)) return 'not_found';
    // Only the author's own session: a reference must not vouch for someone else's work.
    if (post.sessionRef !== undefined && (await client.query('SELECT 1 FROM session_owners WHERE team_id = $1 AND session_ref = $2 AND user_id = $3', [teamId, post.sessionRef, author])).rowCount !== 1) return 'not_found';
    await client.query('INSERT INTO team_posts (team_id, author_id, recipient_id, kind, title, body, repository, session_ref) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
      teamId, author, post.recipient ?? null, post.kind, post.title, post.body, post.repository ?? null, post.sessionRef ?? null,
    ]);
    // What two people hand to each other is not part of the history that owners and admins read.
    await audit(client, author, 'post_shared', null, post.recipient === undefined ? teamId : null);
    return 'shared';
  });
}

/** The author takes a post back; owners and admins may remove one that everyone can read. */
export async function deletePost(pool: pg.Pool, teamId: string, actor: string, role: Role, postId: string): Promise<boolean> {
  return withTeams(pool, [teamId], async (client) => {
    const gone = await client.query<{ recipient_id: string | null }>('DELETE FROM team_posts WHERE team_id = $1 AND post_id = $2 AND (author_id = $3 OR ($4 AND recipient_id IS NULL)) RETURNING recipient_id', [teamId, postId, actor, role !== 'member']);
    if (gone.rowCount !== 1) return false;
    await audit(client, actor, 'post_deleted', null, gone.rows[0]?.recipient_id === null ? teamId : null);
    return true;
  });
}

/**
 * Answers a handoff: its recipient accepts or declines; one for everyone is accepted by whoever takes it first. Who
 * accepted it, or its author, marks it done.
 */
export async function answerHandoff(pool: pg.Pool, teamId: string, actor: string, postId: string, answer: 'accepted' | 'declined' | 'done'): Promise<boolean> {
  const rule = {
    accepted: `state = 'open' AND author_id <> $3 AND (${SENT_TO('$3')} OR recipient_id IS NULL)`,
    declined: `state = 'open' AND ${SENT_TO('$3')}`,
    done: "state = 'accepted' AND (state_by = $3 OR author_id = $3)",
  }[answer];
  return withTeams(pool, [teamId], async (client) => {
    const changed = await client.query<{ recipient_id: string | null }>(`UPDATE team_posts SET state = $4, state_by = $3, state_at = now() WHERE team_id = $1 AND post_id = $2 AND kind = 'handoff' AND ${rule} RETURNING recipient_id`, [teamId, postId, actor, answer]);
    if (changed.rowCount !== 1) return false;
    await audit(client, actor, `handoff_${answer}`, null, changed.rows[0]?.recipient_id === null ? teamId : null);
    return true;
  });
}

// --------------------------------------------------------------------------------------- feed and projects

const FEED_EVENTS = ['session_start', 'permission_request', 'agent_turn_failure', 'session_end'];

export async function teamFeed(pool: pg.Pool, v: View) {
  return withTeams(pool, [v.teamId], async (client) => {
    const sessions = await visible(client, v, PROJECT_DAYS);
    const byRef = new Map(sessions.map((s) => [s.session_ref, s]));
    const events = (
      await client.query<{ session_ref: string; type: string; at: string }>(
        `SELECT session_ref, event_type AS type, ${ISO('observed_at')} AS at FROM events
         WHERE team_id = $1 AND session_ref = ANY($2::text[]) AND event_type = ANY($3::text[]) AND observed_at BETWEEN $4::timestamptz AND $5::timestamptz
         ORDER BY observed_at DESC LIMIT ${FEED_ITEMS}`,
        [v.teamId, [...byRef.keys()], FEED_EVENTS, iso(v.now - FEED_DAYS * DAY), iso(v.now + 5 * 60_000)],
      )
    ).rows;
    const posts = await loadPosts(client, v, 'AND created_at >= $3::timestamptz', [iso(v.now - FEED_DAYS * DAY)]);
    const feed = [
      ...events.map((e) => {
        const s = byRef.get(e.session_ref) as IndexedSession;
        return { at: e.at, what: e.type, who: s.owner ?? FORMER, me: s.mine, provider: s.provider as string | null, repository: s.repository ?? null, session_ref: s.session_ref as string | null, title: null as string | null };
      }),
      ...posts.map((p) => ({ at: p.created_at, what: p.kind as string, who: p.author, me: p.mine, provider: null, repository: p.repository, session_ref: p.session_ref, title: p.title as string | null })),
    ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, FEED_ITEMS);

    const projects = new Map<string, { sessions: number; open: number; people: Set<string>; providers: Set<string>; last_event_at: string }>();
    for (const s of sessions) {
      if (s.repository == null) continue;
      const p = projects.get(s.repository) ?? { sessions: 0, open: 0, people: new Set<string>(), providers: new Set<string>(), last_event_at: '' };
      projects.set(s.repository, p);
      p.sessions += 1;
      if (s.status !== 'ended') p.open += 1;
      p.people.add(s.owner ?? FORMER);
      p.providers.add(s.provider);
      if (s.last_event_at > p.last_event_at) p.last_event_at = s.last_event_at;
    }
    return {
      feed,
      overlaps: teamOverlaps(sessions, v.now),
      projects: [...projects].map(([repository, p]) => ({ repository, ...p, people: [...p.people].sort(), providers: [...p.providers].sort() })).sort((a, b) => (a.last_event_at < b.last_event_at ? 1 : -1)),
    };
  });
}

export async function teamProject(pool: pg.Pool, v: View, repository: string) {
  return withTeams(pool, [v.teamId], async (client) => {
    const sessions = (await visible(client, v, PROJECT_DAYS)).filter((s) => s.repository === repository).sort((a, b) => (a.last_event_at < b.last_event_at ? 1 : -1));
    const posts = await loadPosts(client, v, 'AND repository = $3', [repository]);
    if (sessions.length === 0 && posts.length === 0) return undefined;
    const days = (
      await client.query<{ day: string; provider: string; sessions: number }>(
        `SELECT to_char(observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, provider, count(DISTINCT session_ref)::int AS sessions FROM events
         WHERE team_id = $1 AND session_ref = ANY($2::text[]) AND observed_at BETWEEN $3::timestamptz AND $4::timestamptz GROUP BY 1, 2 ORDER BY 1, 2`,
        [v.teamId, sessions.map((s) => s.session_ref), iso(v.now - PROJECT_DAYS * DAY), iso(v.now + 5 * 60_000)],
      )
    ).rows;
    const people = new Map<string, { sessions: number; last_event_at: string; branches: Set<string> }>();
    for (const s of sessions) {
      const p = people.get(s.owner ?? FORMER) ?? { sessions: 0, last_event_at: s.last_event_at, branches: new Set<string>() };
      people.set(s.owner ?? FORMER, p);
      p.sessions += 1;
      if (s.branch != null) p.branches.add(s.branch);
    }
    return {
      repository,
      people: [...people].map(([name, p]) => ({ name, sessions: p.sessions, last_event_at: p.last_event_at, branches: [...p.branches] })),
      days,
      sessions: sessions.slice(0, 50).map((s) => ({ session_ref: s.session_ref, owner: s.owner ?? FORMER, provider: s.provider, status: s.status, branch: s.branch ?? null, last_event_at: s.last_event_at })),
      overlaps: teamOverlaps(sessions, v.now),
      posts,
    };
  });
}

// -------------------------------------------------------------------------------------- standup and usage

interface Person {
  readonly me: boolean;
  readonly projects: Map<string | null, { sessions: number; providers: Set<string> }>;
  waiting: number;
  readonly notes: { kind: PostKind; title: string; body: string; repository: string | null }[];
}

/** Per person: which projects their agents worked on between two moments, what waits, and what they wrote. */
export async function standup(pool: pg.Pool, v: View, from: string, to: string) {
  return withTeams(pool, [v.teamId], async (client) => {
    const indexed = await loadIndexedSessions(client, [v.teamId], { viewer: v.viewer, activeFrom: from, activeTo: to });
    // A long session spans days it did nothing on, so the events decide.
    const active = new Set(
      (await client.query<{ session_ref: string }>('SELECT DISTINCT session_ref FROM events WHERE team_id = $1 AND session_ref = ANY($2::text[]) AND observed_at BETWEEN $3::timestamptz AND $4::timestamptz', [v.teamId, indexed.map((s) => s.session_ref), from, to])).rows.map((r) => r.session_ref),
    );
    const posts = await loadPosts(client, v, 'AND recipient_id IS NULL AND created_at BETWEEN $3::timestamptz AND $4::timestamptz', [from, to]);
    const people = new Map<string, Person>();
    const person = (name: string, me: boolean) => {
      const found: Person = people.get(name) ?? { me, projects: new Map(), waiting: 0, notes: [] };
      people.set(name, found);
      return found;
    };
    for (const s of indexed) {
      if (!active.has(s.session_ref)) continue;
      const p = person(s.owner ?? FORMER, s.mine);
      const project = p.projects.get(s.repository ?? null) ?? { sessions: 0, providers: new Set<string>() };
      p.projects.set(s.repository ?? null, project);
      project.sessions += 1;
      project.providers.add(s.provider);
      if (s.status === 'needs_approval' || s.status === 'failed') p.waiting += 1;
    }
    for (const n of [...posts].reverse()) person(n.author, n.mine).notes.push({ kind: n.kind, title: n.title, body: n.body, repository: n.repository });
    return {
      people: [...people].sort(([a], [b]) => a.localeCompare(b)).map(([name, p]) => ({
        name, me: p.me, waiting: p.waiting, notes: p.notes,
        projects: [...p.projects].map(([repository, x]) => ({ repository, sessions: x.sessions, providers: [...x.providers].sort() })).sort((a, b) => b.sessions - a.sessions),
      })),
    };
  });
}

/**
 * Counts per person, agent and UTC day, for members who opted in, and always the reader's own. Counts of events the
 * server already has: tokens and costs stay on each person's computer.
 */
export async function teamUsage(pool: pg.Pool, v: View) {
  return withTeams(pool, [v.teamId], async (client) => {
    const members = (await client.query<{ id: string; share_usage: boolean; sharing: string }>('SELECT user_id::text AS id, share_usage, sharing FROM memberships WHERE team_id = $1', [v.teamId])).rows;
    const shares = new Set(members.filter((m) => m.share_usage && m.sharing !== 'nothing').map((m) => m.id));
    const sessions = (await visible(client, v, USAGE_DAYS)).filter((s) => s.owner_id !== null && (s.mine || shares.has(s.owner_id)));
    const owner = new Map(sessions.map((s) => [s.session_ref, s]));
    const rows = (
      await client.query<{ session_ref: string; day: string; prompts: number; tool_runs: number; failures: number }>(
        `SELECT session_ref, to_char(observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
           count(*) FILTER (WHERE event_type = 'prompt_submit')::int AS prompts,
           count(*) FILTER (WHERE CASE WHEN provider = 'antigravity' THEN event_type IN ('tool_use_end', 'tool_use_failure') ELSE event_type = 'tool_use_start' END)::int AS tool_runs,
           count(*) FILTER (WHERE event_type IN ('tool_use_failure', 'agent_turn_failure'))::int AS failures
         FROM events WHERE team_id = $1 AND session_ref = ANY($2::text[]) AND observed_at BETWEEN $3::timestamptz AND $4::timestamptz GROUP BY 1, 2`,
        [v.teamId, [...owner.keys()], iso(v.now - USAGE_DAYS * DAY), iso(v.now + 5 * 60_000)],
      )
    ).rows;
    const usage = new Map<string, { name: string; me: boolean; provider: string; day: string; sessions: number; prompts: number; tool_runs: number; failures: number }>();
    for (const r of rows) {
      const s = owner.get(r.session_ref) as IndexedSession;
      const key = `${s.owner_id}|${s.provider}|${r.day}`;
      const u = usage.get(key) ?? { name: s.owner ?? FORMER, me: s.mine, provider: s.provider, day: r.day, sessions: 0, prompts: 0, tool_runs: 0, failures: 0 };
      usage.set(key, u);
      u.sessions += 1;
      u.prompts += r.prompts;
      u.tool_runs += r.tool_runs;
      u.failures += r.failures;
    }
    return { days: USAGE_DAYS, members: members.length, sharing: shares.size, i_share: shares.has(v.viewer), usage: [...usage.values()].sort((a, b) => (a.day + a.name < b.day + b.name ? -1 : 1)) };
  });
}

// --------------------------------------------------------------------------- notices, preferences, history

/** What is new for the viewer, as far as they want to be told, with the posts and who a handoff can go to. */
export async function teamPosts(pool: pg.Pool, v: View) {
  return withTeams(pool, [v.teamId], async (client) => {
    const people = [...(await names(client, v.teamId))].filter(([id]) => id !== v.viewer).map(([member_id, name]) => ({ member_id, name }));
    return { posts: await loadPosts(client, v), people };
  });
}

export async function teamNotices(pool: pg.Pool, v: View) {
  return withTeams(pool, [v.teamId], async (client) => {
    const own = (await client.query<{ notify: Notice[]; share_usage: boolean; seen: string }>(`SELECT notify, share_usage, ${ISO('team_seen_at')} AS seen FROM memberships WHERE team_id = $1 AND user_id = $2`, [v.teamId, v.viewer])).rows[0];
    if (own === undefined) return undefined;
    const wants = (n: Notice) => own.notify.includes(n);
    const counts = (
      await client.query<{ handoffs: number; posts: number }>(
        `SELECT count(*) FILTER (WHERE ${SENT_TO('$2')} AND state = 'open')::int AS handoffs,
           count(*) FILTER (WHERE recipient_id IS NULL AND author_id <> $2 AND created_at > $3::timestamptz)::int AS posts FROM team_posts WHERE team_id = $1`,
        [v.teamId, v.viewer, own.seen],
      )
    ).rows[0] ?? { handoffs: 0, posts: 0 };
    const overlaps = wants('overlap') ? teamOverlaps(await visible(client, v, 1), v.now).filter((o) => o.me).length : 0;
    return { handoffs: wants('handoff') ? counts.handoffs : 0, posts: wants('post') ? counts.posts : 0, overlaps, notify: own.notify, share_usage: own.share_usage };
  });
}

export async function setTeamPreferences(pool: pg.Pool, teamId: string, userId: string, change: { readonly notify?: readonly Notice[]; readonly shareUsage?: boolean; readonly seen?: boolean }): Promise<void> {
  await withTeams(pool, [teamId], async (client) => {
    await client.query(
      'UPDATE memberships SET notify = coalesce($3::text[], notify), share_usage = coalesce($4::boolean, share_usage), team_seen_at = CASE WHEN $5 THEN now() ELSE team_seen_at END WHERE team_id = $1 AND user_id = $2',
      [teamId, userId, change.notify ?? null, change.shareUsage ?? null, change.seen === true],
    );
    // A personal choice, like the sharing level: recorded, but not part of the workspace's history.
    if (change.shareUsage !== undefined) await audit(client, userId, change.shareUsage ? 'usage_shared' : 'usage_private', teamId);
  });
}

/** Owners and admins: who changed what in the workspace. Never a text, an address or a session. */
export async function workspaceHistory(pool: pg.Pool, teamId: string) {
  return withTeams(pool, [teamId], async (client) => {
    const rows = await client.query<{ at: string; action: string; actor: string | null; person: string | null }>(
      `SELECT ${ISO('l.at')} AS at, l.action, CASE WHEN l.actor_user_id IS NULL THEN NULL ELSE coalesce(a.display_name, 'Deleted account') END AS actor,
         CASE WHEN l.action ~ '^(member_removed|role_|enrollment_)' AND l.target_id IS DISTINCT FROM l.actor_user_id THEN coalesce(p.display_name, 'Deleted account') END AS person
       FROM audit_log l LEFT JOIN users a ON a.user_id = l.actor_user_id LEFT JOIN users p ON p.user_id = l.target_id
       WHERE l.team_id = $1 ORDER BY l.at DESC, l.audit_id DESC LIMIT 200`,
      [teamId],
    );
    return rows.rows;
  });
}
