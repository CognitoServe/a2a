/**
 * Account routes (D-068): sign-up by email, password reset, Google and GitHub, email address, sign-ins, deletion.
 * Everything here answers the same whether or not an address has an account.
 */

import { audit } from './audit.js';
import { checkPassword, isDisplayName, isSecret, parseEmail, type SignedIn } from './accounts.js';
import { mails, type Mail } from './mail.js';
import { authorizeUrl, fetchExternalUser, isOAuthProvider } from './oauth.js';
import { createRateLimiter, RateLimitedError, sourceKey } from './rate-limit.js';
import {
  completeSignup,
  confirmEmail,
  createEmailToken,
  listIdentities,
  listSessions,
  markRecent,
  OAUTH_STATE_TTL_MS,
  resetPassword,
  revokeSessions,
  signInExternal,
  startOAuth,
  takeOAuthState,
  unlinkIdentity,
  userByEmail,
} from './signup.js';
import { withTeams } from './scope.js';
import { fields, type MailPurpose, type WebKit } from './web.js';
import { deleteAccount } from './workspaces.js';

/** Bound to the callback only. `Lax`, because the provider's redirect back is a navigation from another site. */
const OAUTH_COOKIE = '__Secure-a2a-oauth';
const oauthPath = (provider: string) => `/api/v1/auth/oauth/${provider}/callback`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function registerAccountRoutes(kit: WebKit): void {
  const { app, pool, fail, post, postSignedIn, getSignedIn, guarded, perSource, publicUrl, sendMail, oauth } = kit;
  // An office or school shares one address, so these leave room for a group that starts together.
  const mailsPerSource = createRateLimiter(0.5, Date.now, 20);
  const attempts = createRateLimiter(30);
  const canRegister = kit.signup === 'open' && sendMail !== undefined;

  /**
   * Prepares and sends mail after the answer, so neither the answer nor its timing depends on the address. A failure is
   * reported on stderr without the address.
   */
  function mailLater(email: string, purpose: MailPurpose, prepare: () => Promise<Mail | undefined>): void {
    if (sendMail === undefined || !kit.mayMailTo(email)) return;
    setImmediate(() => {
      // The server's own limit counts mails that are really sent, so addresses without an account cannot use it up (PR-09).
      prepare().then(async (mail) => (mail === undefined || !kit.maySend(purpose) ? undefined : sendMail(mail))).catch(() => process.stderr.write('a2a-server: mail not sent\n'));
    });
  }

  app.get('/v1/auth/options', async () => ({ signup: kit.signup, register: canRegister, email: sendMail !== undefined, providers: Object.keys(oauth) }));

  post('/v1/auth/register', async (request, reply) => {
    const body = fields(request.body, ['email']);
    if (body === undefined) return fail(reply, 400, 'malformed_request');
    if (!canRegister) return fail(reply, 403, 'signup_closed');
    const email = parseEmail(body['email']);
    if (email === undefined) return fail(reply, 400, 'invalid_email');
    if (!mailsPerSource.take(sourceKey(request.ip))) throw new RateLimitedError();
    mailLater(email, 'other', async () =>
      (await userByEmail(pool, email)) === undefined ? mails.register(email, `${publicUrl}/#register=${await createEmailToken(pool, 'register', email, null)}`) : mails.alreadyRegistered(email, publicUrl ?? ''),
    );
    return { sent: true };
  });

  post('/v1/auth/register/complete', (request, reply) => perSource(request, async () => {
    const body = fields(request.body, ['token', 'display_name', 'password']);
    if (body === undefined) return fail(reply, 400, 'malformed_request');
    if (!isSecret(body['token'])) return fail(reply, 400, 'invalid_link');
    if (!isDisplayName(body['display_name'])) return fail(reply, 400, 'invalid_display_name');
    const result = await completeSignup(pool, body['token'], body['display_name'], body['password'] ?? '');
    if (!result.ok) return fail(reply, 400, result.code);
    return (await kit.signIn(request, reply, result.userId, false)) ?? fail(reply, 500, 'internal_error');
  }));

  post('/v1/auth/forgot', async (request, reply) => {
    const email = parseEmail(fields(request.body, ['email'])?.['email']);
    if (email === undefined) return fail(reply, 400, 'invalid_email');
    if (sendMail === undefined) return fail(reply, 409, 'email_unavailable');
    if (!mailsPerSource.take(sourceKey(request.ip))) throw new RateLimitedError();
    mailLater(email, 'reset', async () => {
      const userId = await userByEmail(pool, email);
      return userId === undefined ? undefined : mails.reset(email, `${publicUrl}/#reset=${await createEmailToken(pool, 'reset', email, userId)}`);
    });
    return { sent: true };
  });

  // Does not sign in: the person proves the new password on the next form, and other sign-ins have ended.
  post('/v1/auth/reset', (request, reply) => perSource(request, async () => {
    const body = fields(request.body, ['token', 'password']);
    if (body === undefined) return fail(reply, 400, 'malformed_request');
    if (!isSecret(body['token'])) return fail(reply, 400, 'invalid_link');
    const result = await resetPassword(pool, body['token'], body['password'] ?? '');
    if (!result.ok) return fail(reply, 400, result.code);
    kit.clearCookie(reply);
    return { reset: true };
  }));

  /** Confirms the password again, for actions that need a recent sign-in. */
  postSignedIn('/v1/auth/confirm', (user, request, reply) => perSource(request, async () => {
    const password = fields(request.body, ['password'])?.['password'];
    if (password === undefined) return fail(reply, 400, 'malformed_request');
    if (!user.hasPassword) return fail(reply, 403, 'recent_sign_in_required');
    if ((await checkPassword(pool, user.login, password, { signedInUser: user.userId })) !== user.userId) return fail(reply, 401, 'invalid_credentials');
    await markRecent(pool, user.sessionId);
    return { confirmed: true };
  }));

  postSignedIn('/v1/auth/email', async (user, request, reply) => {
    const email = parseEmail(fields(request.body, ['email'])?.['email']);
    if (email === undefined) return fail(reply, 400, 'invalid_email');
    if (sendMail === undefined) return fail(reply, 409, 'email_unavailable');
    if (!mailsPerSource.take(sourceKey(request.ip))) throw new RateLimitedError();
    mailLater(email, 'other', async () => ((await userByEmail(pool, email)) === undefined ? mails.confirm(email, `${publicUrl}/#email=${await createEmailToken(pool, 'email', email, user.userId)}`) : undefined));
    return { sent: true };
  }, { recent: true });

  postSignedIn('/v1/auth/email/confirm', async (user, request, reply) => {
    const token = fields(request.body, ['token'])?.['token'];
    const changed = isSecret(token) ? await confirmEmail(pool, token, user.userId) : undefined;
    if (changed === undefined) return fail(reply, 400, 'invalid_link');
    const { previous } = changed;
    if (previous !== null) mailLater(previous, 'reset', async () => mails.changed(previous, 'The email address of your A2A account was changed to another one.'));
    return { email: changed.email };
  });

  getSignedIn('/v1/auth/account', async (user) => ({ sessions: await listSessions(pool, user), identities: await listIdentities(pool, user.userId) }));

  postSignedIn('/v1/auth/sessions/revoke', async (user, request, reply) => {
    const target = fields(request.body, ['session_id'])?.['session_id'];
    if (target === undefined || (target !== 'others' && !UUID.test(target))) return fail(reply, 400, 'malformed_request');
    const ended = await revokeSessions(pool, user, target);
    return ended === 0 && target !== 'others' ? fail(reply, 404, 'not_found') : { ended };
  });

  // Asks for a typed confirmation and a recent sign-in. `workspaces` names the ones that need another owner first.
  postSignedIn('/v1/auth/delete', async (user, request, reply) => {
    if (fields(request.body, ['confirm'])?.['confirm'] !== 'DELETE') return fail(reply, 400, 'malformed_request');
    const result = await deleteAccount(kit.maintenance, user.userId);
    if (!result.deleted) return reply.code(409).send({ error: 'last_owner', workspaces: result.blockedBy });
    kit.clearCookie(reply);
    return { deleted: true };
  }, { recent: true });

  // ---------------------------------------------------------------------------------------------- providers

  const oauthCookie = (provider: string, value: string, seconds: number) => `${OAUTH_COOKIE}=${value}; Path=${oauthPath(provider)}; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;

  /** Starts a provider sign-in, or with `link` connects the provider to the signed-in account. The page then goes to `url`. */
  post('/v1/auth/oauth/start', async (request, reply) => {
    const body = fields(request.body, ['provider'], ['invitation', 'remember', 'link']);
    const provider = body?.['provider'];
    const invitation = body?.['invitation'];
    if (body === undefined || !isOAuthProvider(provider) || (invitation !== undefined && !isSecret(invitation))) return fail(reply, 400, 'malformed_request');
    const client = oauth[provider];
    if (client === undefined) return fail(reply, 404, 'not_found');
    if (!attempts.take(sourceKey(request.ip))) throw new RateLimitedError();
    let linkTo: SignedIn | undefined;
    if (body['link'] === 'yes') {
      linkTo = (await kit.signedIn(request))?.user;
      if (linkTo === undefined) return fail(reply, 401, 'unauthorized');
      // Otherwise a stolen session could be turned into lasting access.
      if (!linkTo.recent) return fail(reply, 403, 'recent_sign_in_required');
    }
    const started = await startOAuth(pool, provider, { linkUserId: linkTo?.userId, invitation, remember: body['remember'] === 'yes' });
    reply.header('set-cookie', oauthCookie(provider, started.browser, OAUTH_STATE_TTL_MS / 1000));
    return { url: authorizeUrl(client.endpoints, provider, client, `${publicUrl}${oauthPath(provider)}`, started.state, started.verifier) };
  });

  app.get('/v1/auth/oauth/:provider/callback', async (request, reply) =>
    guarded(reply, async () => {
      const provider = (request.params as Record<string, unknown>)['provider'];
      const client = isOAuthProvider(provider) ? oauth[provider] : undefined;
      if (!isOAuthProvider(provider) || client === undefined) return fail(reply, 404, 'not_found');
      const back = (fragment: string) => {
        reply.header('set-cookie', [...[reply.getHeader('set-cookie') ?? []].flat().map(String), oauthCookie(provider, '', 0)]);
        return reply.redirect(`/#${fragment}`, 303);
      };
      if (!attempts.take(sourceKey(request.ip))) return back('sign-in-failed=rate_limited');
      const query = request.query as Record<string, unknown>;
      const browser = (request.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${OAUTH_COOKIE}=`))?.slice(OAUTH_COOKIE.length + 1);
      const { state: stateParam, code } = query;
      const state = isSecret(stateParam) && isSecret(browser) ? await takeOAuthState(pool, provider, stateParam, browser) : undefined;
      if (state === undefined) return back('sign-in-failed=expired');
      if (typeof code !== 'string' || code === '' || code.length > 2048) return back('sign-in-failed=cancelled');
      const external = await fetchExternalUser(client.endpoints, provider, client, `${publicUrl}${oauthPath(provider)}`, code, state.verifier).catch(() => undefined);
      const email = parseEmail(external?.email);
      if (external === undefined || email === undefined) return back('sign-in-failed=provider');
      const result = await signInExternal(pool, state, external, email, kit.signup === 'open');
      if (!result.ok) return back(`sign-in-failed=${result.code}`);
      if (state.link_user_id !== null) {
        // Connected; the session that asked goes on.
        return back('connected');
      }
      await kit.signIn(request, reply, result.userId, state.remember);
      return back('signed-in');
    }),
  );

  postSignedIn('/v1/auth/oauth/unlink', async (user, request, reply) => {
    const provider = fields(request.body, ['provider'])?.['provider'];
    if (!isOAuthProvider(provider)) return fail(reply, 400, 'malformed_request');
    const result = await unlinkIdentity(pool, user.userId, provider);
    return result === 'unlinked' ? { unlinked: true } : fail(reply, result === 'not_found' ? 404 : 409, result);
  }, { recent: true });

  /** The name shown to teammates. */
  postSignedIn('/v1/auth/profile', async (user, request, reply) => {
    const name = fields(request.body, ['display_name'])?.['display_name'];
    if (!isDisplayName(name)) return fail(reply, 400, 'invalid_display_name');
    await withTeams(pool, [], async (client) => {
      await client.query('UPDATE users SET display_name = $2 WHERE user_id = $1', [user.userId, name]);
      await audit(client, user.userId, 'profile_changed', user.userId);
    });
    return { display_name: name };
  });
}
