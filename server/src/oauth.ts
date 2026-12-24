/**
 * Sign-in with Google and GitHub (D-068): the OAuth 2.0 authorization code flow with PKCE (RFC 7636) and a single-use
 * `state` bound to the browser that started it.
 *
 * The provider's answer to the server is read directly over verified TLS from fixed addresses: who the person is comes
 * from the provider's own user endpoint, called with the access token just received. So no token has to be parsed or
 * verified here. The access token is used for that call and forgotten; none is stored.
 */

import { createHash } from 'node:crypto';

export const OAUTH_PROVIDERS = ['google', 'github'] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];
export const isOAuthProvider = (value: unknown): value is OAuthProvider => value === 'google' || value === 'github';

export interface OAuthClient {
  readonly clientId: string;
  readonly clientSecret: string;
}
export interface OAuthEndpoints {
  readonly authorize: string;
  readonly token: string;
  readonly user: string;
  /** GitHub only: the addresses of the account, with their verified state. */
  readonly emails?: string;
}
export const ENDPOINTS: Readonly<Record<OAuthProvider, OAuthEndpoints>> = {
  google: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', user: 'https://openidconnect.googleapis.com/v1/userinfo' },
  github: { authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', user: 'https://api.github.com/user', emails: 'https://api.github.com/user/emails' },
};
const SCOPES: Readonly<Record<OAuthProvider, string>> = { google: 'openid email profile', github: 'read:user user:email' };

export interface ExternalUser {
  /** The provider's permanent account ID. */
  readonly subject: string;
  /** An address the provider says it verified; without one the sign-in is refused. */
  readonly email: string;
  readonly name: string;
}

const TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 256 * 1024;

export function authorizeUrl(endpoints: OAuthEndpoints, provider: OAuthProvider, client: OAuthClient, redirectUri: string, state: string, verifier: string): string {
  const url = new URL(endpoints.authorize);
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES[provider],
    state,
    code_challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url'),
    code_challenge_method: 'S256',
    // Lets a person choose which account, instead of silently using the browser's current one.
    prompt: 'select_account',
  }).toString();
  return url.toString();
}

async function readJson(url: string, init: RequestInit): Promise<unknown> {
  const answer = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!answer.ok) {
    await answer.body?.cancel();
    return undefined;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of answer.body ?? []) {
    size += (chunk as Uint8Array).length;
    if (size > MAX_ANSWER_BYTES) return undefined;
    chunks.push(chunk as Uint8Array);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** Exchanges the code and reads who signed in; undefined when the provider refuses, answers oddly or verified no address. */
export async function fetchExternalUser(endpoints: OAuthEndpoints, provider: OAuthProvider, client: OAuthClient, redirectUri: string, code: string, verifier: string): Promise<ExternalUser | undefined> {
  const token = text(
    record(
      await readJson(endpoints.token, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: client.clientId, client_secret: client.clientSecret, code_verifier: verifier }).toString(),
      }),
    )['access_token'],
  );
  if (token === undefined) return undefined;
  const headers = { accept: 'application/json', authorization: `Bearer ${token}`, 'user-agent': 'a2a-server' };
  const profile = record(await readJson(endpoints.user, { headers }));
  if (provider === 'google') {
    const [subject, email] = [text(profile['sub']), text(profile['email'])];
    if (subject === undefined || email === undefined || profile['email_verified'] !== true) return undefined;
    return { subject, email, name: text(profile['name']) ?? '' };
  }
  const id = profile['id'];
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || endpoints.emails === undefined) return undefined;
  const addresses = await readJson(endpoints.emails, { headers });
  const primary = (Array.isArray(addresses) ? addresses : []).map(record).find((a) => a['primary'] === true && a['verified'] === true);
  const email = text(primary?.['email']);
  return email === undefined ? undefined : { subject: String(id), email, name: text(profile['name']) ?? text(profile['login']) ?? '' };
}
