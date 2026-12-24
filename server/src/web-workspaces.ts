/** Workspace and device-connection routes (D-069, D-070). The rules live in `workspaces.ts` and `device-requests.ts`. */

import { isRole, isSecret, sha256, type SignedIn } from './accounts.js';
import { claimDeviceRequest, decideDeviceRequest, DEVICE_POLL_SECONDS, DEVICE_REQUEST_TTL_MS, findDeviceRequest, parseUserCode, startDeviceRequest } from './device-requests.js';
import { createRateLimiter, RateLimitedError, sourceKey } from './rate-limit.js';
import { isDeviceLabel } from './reporter-credentials.js';
import { fields, type WebKit } from './web.js';
import { createWorkspace, deleteWorkspace, describeInvitation, isWorkspaceName, leaveWorkspace, listInvitations, listMembers, listOwnProjects, removeMember, revokeInvitation, setProjectShared, setRole } from './workspaces.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function registerWorkspaceRoutes(kit: WebKit): void {
  const { app, pool, fail, post, postSignedIn, getSignedIn, guarded } = kit;
  /** The path's team if the user belongs to it; anything else is answered like a team that does not exist. */
  const teamOf = (user: SignedIn, request: { readonly params: unknown }) => user.memberships.find((m) => m.team_id === (request.params as Record<string, unknown>)['team_id']);

  postSignedIn('/v1/workspaces', async (user, request, reply) => {
    const name = fields(request.body, ['name'])?.['name'];
    if (!isWorkspaceName(name)) return fail(reply, 400, 'invalid_workspace_name');
    // On an invitation-only server, only people who already own a workspace may add one.
    if (kit.signup !== 'open' && !user.memberships.some((m) => m.role === 'owner')) return fail(reply, 403, 'signup_closed');
    const created = await createWorkspace(pool, user.userId, name);
    return created === undefined ? fail(reply, 409, 'workspace_limit') : { team_id: created.teamId, name };
  });

  getSignedIn('/v1/teams/:team_id/members', async (user, request, reply) => {
    const team = teamOf(user, request);
    return team === undefined || team.role === 'member' ? fail(reply, 404, 'not_found') : { members: await listMembers(pool, team.team_id) };
  });
  postSignedIn('/v1/teams/:team_id/members/remove', async (user, request, reply) => {
    const login = fields(request.body, ['login'])?.['login'];
    if (login === undefined) return fail(reply, 400, 'malformed_request');
    const team = teamOf(user, request);
    if (team === undefined || team.role === 'member') return fail(reply, 404, 'not_found');
    const result = await removeMember(pool, user.userId, team.team_id, login);
    return result === 'removed' ? { removed: true } : fail(reply, result === 'last_owner' ? 409 : result === 'forbidden' ? 403 : 404, result);
  });
  postSignedIn('/v1/teams/:team_id/members/role', async (user, request, reply) => {
    const body = fields(request.body, ['login', 'role']);
    if (body === undefined || !isRole(body['role'])) return fail(reply, 400, 'malformed_request');
    const team = teamOf(user, request);
    if (team === undefined || team.role === 'member') return fail(reply, 404, 'not_found');
    // Making someone an owner cannot be undone alone: they could remove you.
    if (body['role'] === 'owner' && !user.recent) return fail(reply, 403, 'recent_sign_in_required');
    const result = await setRole(pool, user.userId, team.team_id, body['login'] ?? '', body['role']);
    return result === 'changed' ? { role: body['role'] } : fail(reply, result === 'last_owner' ? 409 : result === 'forbidden' ? 403 : 404, result);
  });
  postSignedIn('/v1/teams/:team_id/leave', async (user, request, reply) => {
    const body = fields(request.body, ['delete_activity']);
    if (body === undefined || !['yes', 'no'].includes(body['delete_activity'] ?? '')) return fail(reply, 400, 'malformed_request');
    const team = teamOf(user, request);
    if (team === undefined) return fail(reply, 404, 'not_found');
    const result = await leaveWorkspace(kit.maintenance, user.userId, team.team_id, body['delete_activity'] === 'yes');
    return result === 'left' ? { left: true } : fail(reply, result === 'last_owner' ? 409 : 404, result);
  });
  postSignedIn('/v1/teams/:team_id/delete', async (user, request, reply) => {
    const name = fields(request.body, ['name'])?.['name'];
    if (name === undefined) return fail(reply, 400, 'malformed_request');
    const team = teamOf(user, request);
    if (team === undefined) return fail(reply, 404, 'not_found');
    const result = await deleteWorkspace(kit.maintenance, user.userId, team.team_id, name);
    return result === 'deleted' ? { deleted: true } : fail(reply, result === 'forbidden' ? 403 : result === 'name_mismatch' ? 400 : 404, result);
  }, { recent: true });

  // ------------------------------------------------------------------------------------------- invitations

  getSignedIn('/v1/teams/:team_id/invitations', async (user, request, reply) => {
    const team = teamOf(user, request);
    return team === undefined || team.role === 'member' ? fail(reply, 404, 'not_found') : { invitations: await listInvitations(pool, team.team_id) };
  });
  postSignedIn('/v1/teams/:team_id/invitations/revoke', async (user, request, reply) => {
    const id = fields(request.body, ['invitation_id'])?.['invitation_id'];
    if (id === undefined || !UUID.test(id)) return fail(reply, 400, 'malformed_request');
    const team = teamOf(user, request);
    if (team === undefined || team.role === 'member') return fail(reply, 404, 'not_found');
    return (await revokeInvitation(pool, user.userId, team.role, team.team_id, id)) ? { revoked: true } : fail(reply, 404, 'not_found');
  });
  /** What an invitation link is for, shown before joining. Holding the link is the permission to see it. */
  const lookups = createRateLimiter(20);
  post('/v1/invitations/inspect', async (request, reply) => {
    if (!lookups.take(sourceKey(request.ip))) throw new RateLimitedError();
    const token = fields(request.body, ['token'])?.['token'];
    const found = isSecret(token) ? await describeInvitation(pool, sha256(token)) : undefined;
    return found ?? fail(reply, 400, 'invalid_invitation');
  });

  // ---------------------------------------------------------------------------------------------- projects

  getSignedIn('/v1/teams/:team_id/projects', async (user, request, reply) => {
    const team = teamOf(user, request);
    return team === undefined ? fail(reply, 404, 'not_found') : { projects: await listOwnProjects(pool, team.team_id, user.userId) };
  });
  postSignedIn('/v1/teams/:team_id/projects', async (user, request, reply) => {
    const body = fields(request.body, ['repository', 'shared']);
    const repository = body?.['repository'] ?? '';
    if (body === undefined || [...repository].length < 1 || [...repository].length > 40 || /[\p{Cc}\p{Cs}]/u.test(repository) || !['yes', 'no'].includes(body['shared'] ?? '')) return fail(reply, 400, 'malformed_request');
    const team = teamOf(user, request);
    if (team === undefined) return fail(reply, 404, 'not_found');
    await setProjectShared(pool, team.team_id, user.userId, repository, body['shared'] === 'yes');
    return { repository, shared: body['shared'] === 'yes' };
  });

  // ------------------------------------------------------------------------------------- device connection

  // Per network address, which an office shares: room for 30 people connecting at once.
  const starts = createRateLimiter(3, Date.now, 30);
  const claims = createRateLimiter(600);
  const codes = createRateLimiter(10);

  // Called by the desktop app, not a browser: no cookie. The body carries only the hash of the app's secret.
  app.post('/v1/device/start', async (request, reply) =>
    guarded(reply, async () => {
      if (!starts.take(sourceKey(request.ip))) throw new RateLimitedError();
      const body = fields(request.body, ['challenge'], ['label']);
      if (body === undefined || !isSecret(body['challenge']) || (body['label'] !== undefined && !isDeviceLabel(body['label']))) return fail(reply, 400, 'malformed_request');
      const code = await startDeviceRequest(pool, body['challenge'], body['label']);
      return code === undefined ? fail(reply, 429, 'rate_limited') : { user_code: code, expires_in: DEVICE_REQUEST_TTL_MS / 1000, interval: DEVICE_POLL_SECONDS };
    }),
  );
  app.post('/v1/device/claim', async (request, reply) =>
    guarded(reply, async () => {
      if (!claims.take(sourceKey(request.ip))) throw new RateLimitedError();
      const secret = fields(request.body, ['secret'])?.['secret'];
      if (!isSecret(secret)) return fail(reply, 400, 'malformed_request');
      const claim = await claimDeviceRequest(pool, secret);
      return claim.state === 'approved' ? { state: claim.state, code: claim.code, label: claim.label, team_name: claim.teamName } : { state: claim.state };
    }),
  );
  postSignedIn('/v1/device/request', async (user, request, reply) => {
    if (!codes.take(user.userId)) throw new RateLimitedError();
    const code = parseUserCode(fields(request.body, ['user_code'])?.['user_code']);
    const found = code === undefined ? undefined : await findDeviceRequest(pool, code);
    return found === undefined ? fail(reply, 404, 'device_request_expired') : { user_code: code, label: found.label };
  });
  postSignedIn('/v1/device/decide', async (user, request, reply) => {
    if (!codes.take(user.userId)) throw new RateLimitedError();
    const body = fields(request.body, ['user_code', 'decision'], ['team_id']);
    const code = parseUserCode(body?.['user_code']);
    const approve = body?.['decision'] === 'approve';
    if (body === undefined || code === undefined || (!approve && body['decision'] !== 'deny')) return fail(reply, 400, 'malformed_request');
    if (approve && !user.memberships.some((m) => m.team_id === body['team_id'])) return fail(reply, 404, 'not_found');
    return (await decideDeviceRequest(pool, code, user.userId, approve ? body['team_id'] : undefined)) ? { decided: true } : fail(reply, 404, 'device_request_expired');
  });
}
