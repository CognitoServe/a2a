/** Routes of the shared part of a workspace (D-080). The rules live in `team-space.ts`; every route needs membership. */

import type { SignedIn } from './accounts.js';
import { createRateLimiter, RateLimitedError } from './rate-limit.js';
import { answerHandoff, deletePost, NOTICES, POST_KINDS, setTeamPreferences, sharePost, standup, teamFeed, teamNotices, teamPosts, teamProject, teamUsage, workspaceHistory, type Notice, type PostKind } from './team-space.js';
import { fields, isObject, type WebKit } from './web.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAX_RANGE_MS = 8 * 86_400_000;

/** Text a person typed: no control or invisible formatting characters except, where allowed, tabs and line breaks. */
const isText = (value: unknown, max: number, lines: boolean): value is string =>
  typeof value === 'string' && value.trim() !== '' && [...value].length <= max && !(lines ? /(?![\t\n])[\p{Cc}\p{Cs}\u202A-\u202E\u2066-\u2069]/u : /[\p{Cc}\p{Cs}\u202A-\u202E\u2066-\u2069]/u).test(value);

export function registerTeamRoutes(kit: WebKit, now: () => number): void {
  const { pool, fail, postSignedIn, getSignedIn } = kit;
  const teamOf = (user: SignedIn, request: { readonly params: unknown }) => user.memberships.find((m) => m.team_id === (request.params as Record<string, unknown>)['team_id']);
  const shares = createRateLimiter(10, Date.now, 20);

  /** A read for members; `run` gets the query, which must have exactly the named keys. */
  const get = (path: string, keys: readonly string[], run: (view: { teamId: string; viewer: string; now: number }, query: Record<string, string>) => Promise<unknown>) =>
    getSignedIn(`/v1/teams/:team_id/${path}`, async (user, request, reply) => {
      const team = teamOf(user, request);
      if (team === undefined) return fail(reply, 404, 'not_found');
      const query = fields({ ...(request.query as object) }, keys);
      if (query === undefined) return fail(reply, 400, 'malformed_request');
      const answer = await run({ teamId: team.team_id, viewer: user.userId, now: now() }, query);
      return answer === 'malformed' ? fail(reply, 400, 'malformed_request') : (answer ?? fail(reply, 404, 'not_found'));
    });

  get('feed', [], (view) => teamFeed(pool, view));
  get('shared-project', ['name'], async (view, q) => (isText(q['name'], 40, false) ? teamProject(pool, view, q['name'] as string) : 'malformed'));
  get('posts', [], (view) => teamPosts(pool, view));
  get('usage', [], (view) => teamUsage(pool, view));
  get('notices', [], (view) => teamNotices(pool, view));
  get('standup', ['from', 'to'], async (view, q) => {
    const [from, to] = [q['from'] as string, q['to'] as string];
    const length = MOMENT.test(from) && MOMENT.test(to) ? Date.parse(to) - Date.parse(from) : Number.NaN;
    return length > 0 && length <= MAX_RANGE_MS ? standup(pool, view, from, to) : 'malformed';
  });
  getSignedIn('/v1/teams/:team_id/history', async (user, request, reply) => {
    const team = teamOf(user, request);
    return team === undefined || team.role === 'member' ? fail(reply, 404, 'not_found') : { history: await workspaceHistory(pool, team.team_id) };
  });

  // `agreed` is the person's confirmation that this exact text goes to these people.
  postSignedIn('/v1/teams/:team_id/posts', async (user, request, reply) => {
    const b = request.body;
    const allowed = ['kind', 'title', 'body', 'agreed', 'repository', 'recipient', 'session_ref'];
    if (!isObject(b) || Object.keys(b).some((key) => !allowed.includes(key)) || b['agreed'] !== 'yes') return fail(reply, 400, 'malformed_request');
    const { kind, title, body, repository, recipient, session_ref: sessionRef } = b;
    if (!(POST_KINDS as readonly unknown[]).includes(kind) || !isText(title, 120, false) || !isText(body, 4000, true)) return fail(reply, 400, 'malformed_request');
    if (repository !== undefined && !isText(repository, 40, false)) return fail(reply, 400, 'malformed_request');
    if (recipient !== undefined && (kind !== 'handoff' || typeof recipient !== 'string' || !UUID.test(recipient))) return fail(reply, 400, 'malformed_request');
    if (sessionRef !== undefined && (typeof sessionRef !== 'string' || !/^[0-9a-f]{64}$/.test(sessionRef))) return fail(reply, 400, 'malformed_request');
    const team = teamOf(user, request);
    if (team === undefined) return fail(reply, 404, 'not_found');
    if (!shares.take(user.userId)) throw new RateLimitedError();
    const result = await sharePost(pool, team.team_id, user.userId, { kind: kind as PostKind, title: title.trim(), body: body.trim(), repository, recipient, sessionRef });
    return result === 'shared' ? { shared: true } : fail(reply, 404, 'not_found');
  });
  postSignedIn('/v1/teams/:team_id/posts/delete', async (user, request, reply) => {
    const id = fields(request.body, ['post_id'])?.['post_id'];
    if (id === undefined || !UUID.test(id)) return fail(reply, 400, 'malformed_request');
    const team = teamOf(user, request);
    return team !== undefined && (await deletePost(pool, team.team_id, user.userId, team.role, id)) ? { deleted: true } : fail(reply, 404, 'not_found');
  });
  postSignedIn('/v1/teams/:team_id/posts/answer', async (user, request, reply) => {
    const body = fields(request.body, ['post_id', 'answer']);
    const answer = body?.['answer'];
    if (body === undefined || !UUID.test(body['post_id'] ?? '') || (answer !== 'accepted' && answer !== 'declined' && answer !== 'done')) return fail(reply, 400, 'malformed_request');
    const team = teamOf(user, request);
    return team !== undefined && (await answerHandoff(pool, team.team_id, user.userId, body['post_id'] as string, answer)) ? { state: answer } : fail(reply, 404, 'not_found');
  });

  postSignedIn('/v1/teams/:team_id/preferences', async (user, request, reply) => {
    const body = fields(request.body, [], ['notify', 'share_usage', 'seen']);
    const notify = body?.['notify']?.split(',').filter((n) => n !== '');
    const usage = body?.['share_usage'];
    if (body === undefined || Object.keys(body).length === 0 || notify?.some((n) => !(NOTICES as readonly string[]).includes(n)) || (usage !== undefined && usage !== 'yes' && usage !== 'no') || (body['seen'] !== undefined && body['seen'] !== 'yes')) return fail(reply, 400, 'malformed_request');
    const team = teamOf(user, request);
    if (team === undefined) return fail(reply, 404, 'not_found');
    await setTeamPreferences(pool, team.team_id, user.userId, {
      ...(notify === undefined ? {} : { notify: [...new Set(notify)] as Notice[] }),
      ...(usage === undefined ? {} : { shareUsage: usage === 'yes' }),
      seen: body['seen'] === 'yes',
    });
    return { saved: true };
  });
}
