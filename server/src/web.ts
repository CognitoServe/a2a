/**
 * Team-mode web surface (D-037 step 7c): dashboard sign-in routes, login-session cookies, CSRF checks,
 * security headers, and the built dashboard served from the same origin as the API.
 *
 * - Cookie `__Host-a2a`: 256-bit random, `HttpOnly; Secure; SameSite=Strict; Path=/`; stored only as SHA-256.
 * - Every state-changing request here must come from this origin: `X-A2A: 1`, `Origin: https://<Host>`, and
 *   `Sec-Fetch-Site` absent or `same-origin`; otherwise 403 `forbidden`.
 * - Sign-in failures are one fixed 401 `invalid_credentials`, with an account lockout (`accounts.ts`) and a
 *   growing delay per source address, kept in memory only (addresses are never stored or logged).
 * - Pages and API answers carry a strict CSP, `nosniff`, `no-referrer`, `DENY` framing and `no-store`.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';

import {
  acceptInvitation,
  changePassword,
  BROWSER_KNOWN_MS,
  checkPassword,
  rememberBrowser,
  createInvitation,
  endSession,
  isDisplayName,
  isLogin,
  isRole,
  isSecret,
  isSharing,
  parseEmail,
  setSharing,
  resolveSession,
  REMEMBER_MAX_MS,
  SESSION_MAX_MS,
  sha256,
  startSession,
  type Role,
  type SignedIn,
} from './accounts.js';
import { classifyDatabaseError } from './db.js';
import { MAX_PASSWORD_LENGTH } from './passwords.js';
import {
  createEnrollmentCode,
  enrollmentAccount,
  enrollReporter,
  isDeviceLabel,
  isEnrollmentCode,
  isReporterSecret,
  isReporterUuid,
  listReporters,
  resolveReporter,
  revokeReporter,
  rotateReporterSecret,
  type ReporterIdentity,
} from './reporter-credentials.js';
import { audit } from './audit.js';
import { mails, type SendMail } from './mail.js';
import { ENDPOINTS, type OAuthClient, type OAuthEndpoints, type OAuthProvider } from './oauth.js';
import { createRateLimiter, type RateLimiter, RateLimitedError, REQUESTS_PER_MINUTE, ROTATIONS_PER_MINUTE, sourceKey } from './rate-limit.js';
import { describeClient } from './signup.js';
import { registerAccountRoutes } from './web-accounts.js';
import { registerTeamRoutes } from './web-team.js';
import { registerWorkspaceRoutes } from './web-workspaces.js';
import { withTeams, type Scope } from './scope.js';

export const COOKIE = '__Host-a2a';
/** Marks a browser that signed in before (`rememberBrowser`): not a sign-in, and never readable by the page. */
export const BROWSER_COOKIE = '__Host-a2a-browser';
export const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Growing delay for repeated sign-in failures from one address: none for the first 3, then 0.25 s doubling to 8 s. */
export function failureDelayMs(failures: number): number {
  return failures < 3 ? 0 : Math.min(8_000, 250 * 2 ** (failures - 3));
}
const SOURCE_WINDOW_MS = 15 * 60 * 1000;
const MAX_SOURCES = 10_000;
/** Sign-ins and new accounts being processed at once for one address, waiting out a delay included. */
const MAX_PER_SOURCE = 3;

export interface WebOptions {
  readonly pool: pg.Pool;
  /** The clock; replaceable in tests. */
  readonly now?: (() => number) | undefined;
  /** Built dashboard (`dashboard/dist`); without it only the API is served. */
  readonly dashboardDir?: string | undefined;
  /** Waits before answering a throttled sign-in; replaceable in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Pool for deletions that may touch many rows; defaults to `pool`. */
  readonly maintenance?: pg.Pool | undefined;
  /** The address people use (`https://host[:port]`): in mailed links and provider callbacks. */
  readonly publicUrl?: string | undefined;
  /** `open`: anyone may create an account and workspaces; `invite` (default): only people with an invitation. */
  readonly signup?: 'open' | 'invite';
  readonly sendMail?: SendMail | undefined;
  readonly oauth?: Partial<Readonly<Record<OAuthProvider, OAuthClient & { readonly endpoints?: OAuthEndpoints }>>> | undefined;
}

/** What the route modules share. */
export interface WebKit {
  readonly app: FastifyInstance;
  readonly pool: pg.Pool;
  readonly maintenance: pg.Pool;
  readonly publicUrl: string | undefined;
  readonly signup: 'open' | 'invite';
  readonly sendMail: SendMail | undefined;
  readonly oauth: Partial<Readonly<Record<OAuthProvider, OAuthClient & { readonly endpoints: OAuthEndpoints }>>>;
  readonly fail: (reply: FastifyReply, status: number, error: WebError) => FastifyReply;
  readonly guarded: (reply: FastifyReply, run: () => Promise<unknown>) => Promise<unknown>;
  /** A state-changing route for this origin's pages only. */
  readonly post: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => void;
  /** The same, for signed-in people; `recent`: signed in or password confirmed within the last minutes. */
  readonly postSignedIn: (path: string, handler: (user: SignedIn, request: FastifyRequest, reply: FastifyReply) => Promise<unknown>, options?: { readonly recent?: boolean }) => void;
  readonly getSignedIn: (path: string, handler: (user: SignedIn, request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => void;
  readonly signedIn: (request: FastifyRequest) => Promise<{ user: SignedIn; secret: string } | undefined>;
  readonly perSource: (request: FastifyRequest, run: () => Promise<unknown>) => Promise<unknown>;
  /** Starts a login session in this reply's cookie and answers with the account. */
  readonly signIn: (request: FastifyRequest, reply: FastifyReply, userId: string, remember: boolean) => Promise<ReturnType<typeof accountView> | undefined>;
  readonly clearCookie: (reply: FastifyReply) => void;
  /** Counts one mail to `email`; false when that address got enough. Whoever asks, and for whatever. */
  readonly mayMailTo: (email: string) => boolean;
  /** Counts one mail of the whole server; false when it sent enough. Password resets have a limit of their own (PR-09). */
  readonly maySend: (purpose: MailPurpose) => boolean;
}

/** `reset`: mails that give someone their account back or warn them about it. */
export type MailPurpose = 'reset' | 'other';

export const accountView = (user: SignedIn) => ({
  user: { login: user.login, display_name: user.displayName, email: user.email, has_password: user.hasPassword },
  teams: user.memberships.map((m) => ({ team_id: m.team_id, name: m.team_name, role: m.role, sharing: m.sharing })),
});

export interface Web {
  /** The read scope of a request's login-session cookie, or undefined (no cookie, or not valid). */
  readonly sessionScope: (request: FastifyRequest) => Promise<Scope | undefined>;
}

export type WebError =
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'not_found'
  | 'malformed_request'
  | 'invalid_credentials'
  | 'invalid_invitation'
  | 'invalid_login'
  | 'invalid_display_name'
  | 'login_taken'
  | 'already_member'
  | 'last_owner'
  | 'invitation_for_other_address'
  | 'invalid_link'
  | 'invalid_email'
  | 'email_unavailable'
  | 'signup_closed'
  | 'recent_sign_in_required'
  | 'last_sign_in_method'
  | 'invalid_workspace_name'
  | 'name_mismatch'
  | 'workspace_limit'
  | 'device_request_expired'
  | 'password_too_short'
  | 'password_too_long'
  | 'password_too_common'
  | 'invalid_enrollment_code'
  | 'reporter_already_enrolled'
  | 'storage_unavailable'
  | 'internal_error';

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** A JSON object with exactly the allowed keys, all strings (absent optional keys allowed). */
export function fields(body: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, string> | undefined {
  if (!isObject(body)) return undefined;
  const keys = Object.keys(body);
  if (!required.every((key) => keys.includes(key)) || keys.some((key) => !required.includes(key) && !optional.includes(key))) return undefined;
  // No text the server takes contains a zero character, and the database refuses it (PR-10).
  if (!keys.every((key) => typeof body[key] === 'string' && (body[key] as string).length <= 1024 && !(body[key] as string).includes('\0'))) return undefined;
  return body as Record<string, string>;
}

export function cookieValue(header: string | undefined, name: string = COOKIE): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) {
      const value = part.slice(at + 1).trim();
      return isSecret(value) ? value : undefined;
    }
  }
  return undefined;
}

const setCookie = (reply: FastifyReply, value: string, remember = false) =>
  reply.header('set-cookie', `${COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${(remember ? REMEMBER_MAX_MS : SESSION_MAX_MS) / 1000}`);
const clearCookie = (reply: FastifyReply) => reply.header('set-cookie', `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`);

export function registerWeb(app: FastifyInstance, options: WebOptions): Web {
  const { pool } = options;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const fail = (reply: FastifyReply, status: number, error: WebError) => reply.code(status).send({ error });
  /** After a sign-in: gives this browser its own limit for wrong passwords (`checkPassword`). */
  async function knowBrowser(request: FastifyRequest, reply: FastifyReply, userId: string): Promise<void> {
    const secret = await rememberBrowser(pool, userId, cookieValue(request.headers.cookie, BROWSER_COOKIE));
    if (secret !== undefined) reply.header('set-cookie', `${BROWSER_COOKIE}=${secret}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${BROWSER_KNOWN_MS / 1000}`);
  }
  const sources = new Map<string, { failures: number; since: number }>();
  const inProgress = new Map<string, number>();
  /** Runs a request that checks or hashes a password, unless its address already has several in progress. */
  async function perSource(request: FastifyRequest, run: () => Promise<unknown>): Promise<unknown> {
    const source = sourceKey(request.ip);
    const running = inProgress.get(source) ?? 0;
    if (running >= MAX_PER_SOURCE) throw new RateLimitedError();
    inProgress.set(source, running + 1);
    try {
      return await run();
    } finally {
      const left = (inProgress.get(source) ?? 1) - 1;
      if (left > 0) inProgress.set(source, left);
      else inProgress.delete(source);
    }
  }
  const requests = createRateLimiter(REQUESTS_PER_MINUTE);
  const rotations = createRateLimiter(ROTATIONS_PER_MINUTE);
  // Unknown logins cost an attacker nothing to try, so their audit entries are capped.
  const unknownLogins = createRateLimiter(60);

  app.addHook('onSend', async (_request, reply) => {
    reply.header('content-security-policy', CSP);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('cross-origin-resource-policy', 'same-origin');
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
  });

  /** Requests that change state must come from a page of this origin. */
  function sameOrigin(request: FastifyRequest): boolean {
    const site = request.headers['sec-fetch-site'];
    return request.headers['x-a2a'] === '1' && request.headers.origin === `https://${request.headers.host ?? ''}` && (site === undefined || site === 'same-origin');
  }

  async function signedIn(request: FastifyRequest): Promise<{ user: SignedIn; secret: string } | undefined> {
    const secret = cookieValue(request.headers.cookie);
    if (secret === undefined) return undefined;
    const user = await resolveSession(pool, secret);
    if (user === undefined) return undefined;
    // Keyed by a valid session only, so invented cookies cannot fill the limiter.
    if (!requests.take(createHash('sha256').update(secret, 'utf8').digest('base64'))) throw new RateLimitedError();
    return { user, secret };
  }

  /** Runs a handler; a database failure becomes a fixed 503 or 500. */
  async function guarded(reply: FastifyReply, run: () => Promise<unknown>): Promise<unknown> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof RateLimitedError) return fail(reply, 429, 'rate_limited');
      const code = classifyDatabaseError(error);
      return fail(reply, code === 'storage_unavailable' ? 503 : 500, code);
    }
  }

  const post = (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    app.post(path, async (request, reply) => (sameOrigin(request) ? guarded(reply, () => handler(request, reply)) : fail(reply, 403, 'forbidden')));

  const me = accountView;
  const maintenance = options.maintenance ?? pool;
  const mayInvite = createRateLimiter(1, Date.now, 30);
  const mailsPerAddress = createRateLimiter(3 / 60, Date.now, 3);
  const mailsInAll: Readonly<Record<MailPurpose, RateLimiter>> = { reset: createRateLimiter(10, Date.now, 100), other: createRateLimiter(10, Date.now, 100) };
  const mailWarnings = createRateLimiter(1 / 60, Date.now, 1);

  const kit: WebKit = {
    app,
    pool,
    maintenance,
    publicUrl: options.publicUrl,
    signup: options.signup ?? 'invite',
    sendMail: options.publicUrl === undefined ? undefined : options.sendMail,
    oauth: options.publicUrl === undefined ? {} : Object.fromEntries(Object.entries(options.oauth ?? {}).map(([provider, client]) => [provider, { ...client, endpoints: client.endpoints ?? ENDPOINTS[provider as OAuthProvider] }])),
    fail,
    guarded,
    post,
    postSignedIn: (path, handler, { recent = false } = {}) =>
      post(path, async (request, reply) => {
        const session = await signedIn(request);
        if (session === undefined) return fail(reply, 401, 'unauthorized');
        if (recent && !session.user.recent) return fail(reply, 403, 'recent_sign_in_required');
        return handler(session.user, request, reply);
      }),
    getSignedIn: (path, handler) =>
      app.get(path, async (request, reply) =>
        guarded(reply, async () => {
          const session = await signedIn(request);
          return session === undefined ? fail(reply, 401, 'unauthorized') : handler(session.user, request, reply);
        }),
      ),
    signedIn,
    perSource,
    async signIn(request, reply, userId, remember) {
      const secret = await withTeams(pool, [], async (client) => {
        await audit(client, userId, 'login', userId);
        return startSession(client, userId, { remember, client: describeClient(request.headers['user-agent']) });
      });
      setCookie(reply, secret, remember);
      await knowBrowser(request, reply, userId);
      const user = await resolveSession(pool, secret);
      return user === undefined ? undefined : me(user);
    },
    clearCookie,
    mayMailTo: (email) => mailsPerAddress.take(email),
    maySend(purpose) {
      if (mailsInAll[purpose].take('')) return true;
      if (mailWarnings.take(purpose)) process.stderr.write(`a2a-server: mail limit reached (${purpose}); mails are being dropped\n`);
      return false;
    },
  };

  app.get('/v1/auth/me', async (request, reply) =>
    guarded(reply, async () => {
      const session = await signedIn(request);
      return session === undefined ? fail(reply, 401, 'unauthorized') : me(session.user);
    }),
  );

  post('/v1/auth/login', (request, reply) => perSource(request, async () => {
    // `login` is a login name or the account's address; `remember` is "Keep me signed in".
    const body = fields(request.body, ['login', 'password'], ['remember']);
    if (body === undefined) return fail(reply, 400, 'malformed_request');
    const source = sourceKey(request.ip);
    const login = body['login']?.trim().toLowerCase() ?? '';
    const password = body['password'] ?? '';
    const userId = (isLogin(login) || parseEmail(login) !== undefined) && password.length <= MAX_PASSWORD_LENGTH * 4 ? await checkPassword(pool, login, password, {
      source,
      browser: cookieValue(request.headers.cookie, BROWSER_COOKIE),
      onUnknown: async () => {
        if (unknownLogins.take('')) await audit(pool, null, 'login_failed', null);
      },
    }) : undefined;
    if (userId === undefined) {
      const now = Date.now();
      const seen = sources.get(source);
      const failures = seen !== undefined && now - seen.since < SOURCE_WINDOW_MS ? seen.failures : 0;
      if (sources.size >= MAX_SOURCES && !sources.has(source)) sources.delete(sources.keys().next().value as string);
      sources.set(source, { failures: failures + 1, since: failures === 0 ? now : (seen?.since ?? now) });
      await sleep(failureDelayMs(failures + 1));
      return fail(reply, 401, 'invalid_credentials');
    }
    sources.delete(source);
    return (await kit.signIn(request, reply, userId, body['remember'] === 'yes')) ?? fail(reply, 500, 'internal_error');
  }));

  post('/v1/auth/logout', async (request, reply) => {
    const secret = cookieValue(request.headers.cookie);
    if (secret !== undefined) await endSession(pool, secret);
    clearCookie(reply);
    return { signed_out: true };
  });

  post('/v1/auth/accept', (request, reply) => perSource(request, async () => {
    const session = await signedIn(request);
    const body = session === undefined ? fields(request.body, ['token', 'login', 'display_name', 'password']) : fields(request.body, ['token']);
    if (body === undefined) return fail(reply, 400, 'malformed_request');
    const token = body['token'];
    if (!isSecret(token)) return fail(reply, 400, 'invalid_invitation');
    let result;
    if (session !== undefined) {
      result = await acceptInvitation(pool, token, { existingUserId: session.user.userId });
    } else {
      const login = body['login'] ?? '';
      const displayName = body['display_name'] ?? '';
      if (!isLogin(login)) return fail(reply, 400, 'invalid_login');
      if (!isDisplayName(displayName)) return fail(reply, 400, 'invalid_display_name');
      result = await acceptInvitation(pool, token, { login, displayName, password: body['password'] ?? '' });
    }
    if (!result.ok) return fail(reply, result.code === 'invalid_invitation' ? 400 : result.code === 'login_taken' || result.code === 'already_member' ? 409 : result.code === 'invitation_for_other_address' ? 403 : 400, result.code);
    let secret = session?.secret;
    if (secret === undefined) {
      secret = await startSession(pool, result.userId, { client: describeClient(request.headers['user-agent']) });
      setCookie(reply, secret);
      await knowBrowser(request, reply, result.userId);
    }
    const user = await resolveSession(pool, secret);
    return user === undefined ? fail(reply, 500, 'internal_error') : me(user);
  }));

  post('/v1/auth/password', async (request, reply) => {
    const session = await signedIn(request);
    if (session === undefined) return fail(reply, 401, 'unauthorized');
    const body = fields(request.body, ['current_password', 'new_password']);
    if (body === undefined) return fail(reply, 400, 'malformed_request');
    const result = await changePassword(pool, session.user, body['current_password'] ?? '', body['new_password'] ?? '');
    if (!result.ok) return fail(reply, result.code === 'invalid_credentials' ? 401 : result.code === 'recent_sign_in_required' ? 403 : 400, result.code);
    // Every session was revoked, this one included; continue in a new one.
    setCookie(reply, await startSession(pool, session.user.userId, { client: describeClient(request.headers['user-agent']) }));
    await knowBrowser(request, reply, session.user.userId);
    return { changed: true };
  });

  const roleIn = (user: SignedIn, teamId: unknown): Role | undefined => user.memberships.find((m) => m.team_id === teamId)?.role;
  // Members cannot invite; admins invite members; owners invite anyone (D-069).
  post('/v1/invitations', async (request, reply) => {
    const session = await signedIn(request);
    if (session === undefined) return fail(reply, 401, 'unauthorized');
    const body = fields(request.body, ['team_id', 'role'], ['email', 'uses', 'days']);
    const [role, uses, days] = [body?.['role'], body?.['uses'] ?? '1', body?.['days'] ?? '1'];
    if (body === undefined || !isRole(role) || !/^(?:[1-9]|[1-4]\d|50)$/.test(uses) || !['1', '7', '30'].includes(days)) return fail(reply, 400, 'malformed_request');
    const teamId = body['team_id'] ?? '';
    const own = roleIn(session.user, teamId);
    // A team the user does not manage is answered like one that does not exist.
    if (own === undefined || own === 'member') return fail(reply, 404, 'not_found');
    if (own !== 'owner' && role !== 'member') return fail(reply, 403, 'forbidden');
    // A link several people can use grants the least.
    if (uses !== '1' && role !== 'member') return fail(reply, 400, 'malformed_request');
    const ttlMs = Number(days) * 24 * 60 * 60 * 1000;
    if (!mayInvite.take(session.user.userId)) throw new RateLimitedError();
    if (body['email'] === undefined) {
      const created = await withTeams(pool, [], (client) => createInvitation(client, teamId, role, session.user.userId, { maxUses: Number(uses), ttlMs }));
      return { token: created.token, expires_at: created.expiresAt };
    }
    const email = parseEmail(body['email']);
    if (email === undefined || uses !== '1') return fail(reply, 400, 'invalid_email');
    if (kit.sendMail === undefined) return fail(reply, 409, 'email_unavailable');
    if (!kit.mayMailTo(email) || !kit.maySend('other')) throw new RateLimitedError();
    const created = await withTeams(pool, [], (client) => createInvitation(client, teamId, role, session.user.userId, { email, ttlMs }));
    const team = session.user.memberships.find((m) => m.team_id === teamId)?.team_name ?? '';
    try {
      await kit.sendMail(mails.invitation(email, session.user.displayName, team, `${kit.publicUrl}/#invite=${created.token}`));
    } catch {
      await pool.query('UPDATE invitations SET used_at = now() WHERE token_hash = $1', [sha256(created.token)]);
      return fail(reply, 502, 'email_unavailable');
    }
    // The link is not returned: opening it proves the address, so only that mailbox may ever have it.
    return { sent: true, expires_at: created.expiresAt };
  });

  const adminOf = (user: SignedIn) => user.memberships.filter((m) => m.role !== 'member').map((m) => m.team_id);

  // What the signed-in user shares with one of their teams (D-010): their own choice only, never an admin's.
  post('/v1/sharing', async (request, reply) => {
    const session = await signedIn(request);
    if (session === undefined) return fail(reply, 401, 'unauthorized');
    const body = fields(request.body, ['team_id', 'sharing']);
    if (body === undefined || !isSharing(body['sharing'])) return fail(reply, 400, 'malformed_request');
    const teamId = body['team_id'];
    if (!session.user.memberships.some((m) => m.team_id === teamId)) return fail(reply, 404, 'not_found');
    await setSharing(pool, session.user.userId, teamId as string, body['sharing']);
    return { sharing: body['sharing'] };
  });

  // Enrollment codes (D-037 §5, step 7d): for the signed-in person only. A device reports in its owner's name, so nobody
  // else, an admin or owner included, can make one for them (PR-04, D-084).
  post('/v1/enrollment-codes', async (request, reply) => {
    const session = await signedIn(request);
    if (session === undefined) return fail(reply, 401, 'unauthorized');
    const body = fields(request.body, ['team_id'], ['login']);
    if (body === undefined) return fail(reply, 400, 'malformed_request');
    if (body['login'] !== undefined && body['login'] !== session.user.login) return fail(reply, 403, 'forbidden');
    const teamId = body['team_id'] ?? '';
    if (roleIn(session.user, teamId) === undefined) return fail(reply, 404, 'not_found');
    const created = await withTeams(pool, [], (client) => createEnrollmentCode(client, teamId, session.user.userId));
    return { code: created.code, expires_at: created.expiresAt };
  });

  app.get('/v1/reporters', async (request, reply) =>
    guarded(reply, async () => {
      const session = await signedIn(request);
      if (session === undefined) return fail(reply, 401, 'unauthorized');
      return { reporters: await listReporters(pool, session.user.userId, adminOf(session.user)) };
    }),
  );

  post('/v1/reporters/:reporter_id/revoke', async (request, reply) => {
    const session = await signedIn(request);
    if (session === undefined) return fail(reply, 401, 'unauthorized');
    const reporterId = (request.params as Record<string, unknown>)['reporter_id'];
    if (!isReporterUuid(reporterId) || !(await withTeams(pool, [], (client) => revokeReporter(client, reporterId, session.user.userId, adminOf(session.user))))) return fail(reply, 404, 'not_found');
    return { revoked: true };
  });

  registerAccountRoutes(kit);
  registerWorkspaceRoutes(kit);
  registerTeamRoutes(kit, options.now ?? Date.now);

  // Open to anyone, so limited per address. The codes are too long to guess; this bounds the work.
  const enrolling = createRateLimiter(30);
  const enrollLimit = async (request: FastifyRequest, reply: FastifyReply) => (enrolling.take(sourceKey(request.ip)) ? undefined : fail(reply, 429, 'rate_limited'));
  // Called by the reporter's enroll command, not a browser: no cookie, and the code is the credential.
  app.post('/v1/reporter/enroll/check', { onRequest: enrollLimit }, async (request, reply) =>
    guarded(reply, async () => {
      const code = fields(request.body, ['code'])?.['code'];
      if (code === undefined) return fail(reply, 400, 'malformed_request');
      const account = isEnrollmentCode(code) ? await enrollmentAccount(pool, code) : undefined;
      return account === undefined ? fail(reply, 400, 'invalid_enrollment_code') : { account };
    }),
  );
  app.post('/v1/reporter/enroll', { onRequest: enrollLimit }, async (request, reply) =>
    guarded(reply, async () => {
      const body = fields(request.body, ['code', 'reporter_id', 'secret'], ['label']);
      if (body === undefined || !isReporterUuid(body['reporter_id']) || !isReporterSecret(body['secret']) || (body['label'] !== undefined && !isDeviceLabel(body['label']))) {
        return fail(reply, 400, 'malformed_request');
      }
      if (!isEnrollmentCode(body['code'])) return fail(reply, 400, 'invalid_enrollment_code');
      const client = await pool.connect();
      try {
        const result = await enrollReporter(client, { code: body['code'], reporterId: body['reporter_id'], secret: body['secret'], label: body['label'] });
        return result.ok ? { enrolled: true } : fail(reply, result.code === 'reporter_already_enrolled' ? 409 : 400, result.code);
      } finally {
        client.release();
      }
    }),
  );

  // The reporter replaces its own secret with one it generated (and saved first); the old one lasts 10 minutes.
  const rotating = new WeakMap<FastifyRequest, ReporterIdentity>();
  // Authenticated before the body is read, like ingestion.
  const authenticateReporter = async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const match = /^Bearer ([\x21-\x7e]+)$/i.exec(request.headers.authorization ?? '');
      const reporter = match === null ? undefined : await resolveReporter(pool, match[1] ?? '');
      if (reporter === undefined) {
        reply.header('www-authenticate', 'Bearer');
        return fail(reply, 401, 'unauthorized');
      }
      if (!rotations.take(reporter.reporterId)) return fail(reply, 429, 'rate_limited');
      rotating.set(request, reporter);
    } catch (error) {
      const code = classifyDatabaseError(error);
      return fail(reply, code === 'storage_unavailable' ? 503 : 500, code);
    }
  };
  // The device disconnects itself ("Disconnect this computer"): its credential stops working at once.
  app.post('/v1/reporter/leave', { onRequest: authenticateReporter }, async (request, reply) =>
    guarded(reply, async () => {
      const reporter = rotating.get(request) as ReporterIdentity;
      return { left: await withTeams(pool, [], (client) => revokeReporter(client, reporter.reporterId, reporter.userId, [])) };
    }),
  );
  app.post(
    '/v1/reporter/rotate',
    { onRequest: authenticateReporter },
    async (request, reply) =>
      guarded(reply, async () => {
        const body = fields(request.body, ['secret']);
        if (body === undefined || !isReporterSecret(body['secret'])) return fail(reply, 400, 'malformed_request');
        const secret = body['secret'];
        const reporter = rotating.get(request) as ReporterIdentity;
        return (await withTeams(pool, [], (client) => rotateReporterSecret(client, reporter.reporterId, secret, reporter.userId))) ? { rotated: true } : fail(reply, 401, 'unauthorized');
      }),
  );

  const root = options.dashboardDir === undefined ? undefined : normalize(options.dashboardDir).replace(/[\\/]+$/, '');
  app.route({
    method: ['GET', 'HEAD'],
    url: '/*',
    handler: async (request, reply) => {
      const pathname = (request.url.split('?')[0] ?? '/').replace(/^$/, '/');
      if (root === undefined || pathname.startsWith('/v1/') || pathname.startsWith('/api/')) return fail(reply, 404, 'not_found');
      let decoded: string;
      try {
        decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
      } catch {
        return fail(reply, 400, 'malformed_request');
      }
      const relative = normalize(decoded).replace(/^[\\/]+/, '');
      const file = join(root, relative);
      if (decoded.includes('\0') || relative.split(/[\\/]/).some((part) => part === '..' || part.startsWith('.')) || !file.startsWith(root + sep)) {
        return fail(reply, 404, 'not_found');
      }
      let body: Buffer;
      try {
        body = await readFile(file);
      } catch {
        return fail(reply, 404, 'not_found');
      }
      return reply.type(CONTENT_TYPES[extname(file)] ?? 'application/octet-stream').send(body);
    },
  });

  return {
    async sessionScope(request) {
      const session = await signedIn(request);
      return session === undefined ? undefined : { readTeams: session.user.memberships.map((m) => m.team_id), writeTeam: undefined, userId: session.user.userId };
    },
  };
}
