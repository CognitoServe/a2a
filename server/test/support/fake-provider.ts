/** A loopback stand-in for Google and GitHub: issues codes for scripted people and checks PKCE like the real ones. */

import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';

import type { OAuthEndpoints } from '../../src/oauth.js';

export interface Person {
  readonly id: number;
  readonly email: string;
  readonly verified?: boolean;
  readonly name?: string;
}

export interface FakeProvider {
  readonly google: OAuthEndpoints;
  readonly github: OAuthEndpoints;
  /** What the provider does when a person agrees: a code for the challenge in the authorize URL. */
  agree(authorizeUrl: string, person: Person): { code: string; state: string };
  /** The secrets clients sent, to check that they are sent to the token endpoint only. */
  readonly seen: string[];
  /** Who agrees at once when a real browser is sent to the authorize page; without one it answers 404. */
  visitor: Person | undefined;
  /** While true, every request fails, as in an outage. */
  down: boolean;
  close(): Promise<void>;
}

export async function startFakeProvider(): Promise<FakeProvider> {
  const codes = new Map<string, { person: Person; challenge: string; redirect: string }>();
  const tokens = new Map<string, Person>();
  const seen: string[] = [];
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const send = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      if (fake.down) return send(503, {});
      if (request.url?.startsWith('/authorize?') === true && fake.visitor !== undefined) {
        const url = `http://provider${request.url}`;
        const { code, state } = fake.agree(url, fake.visitor);
        return response.writeHead(302, { location: `${new URL(url).searchParams.get('redirect_uri')}?${new URLSearchParams({ code, state }).toString()}` }).end();
      }
      if (request.url === '/token') {
        const form = new URLSearchParams(body);
        seen.push(form.get('client_secret') ?? '');
        const grant = codes.get(form.get('code') ?? '');
        codes.delete(form.get('code') ?? '');
        const verified = grant !== undefined && createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === grant.challenge && form.get('redirect_uri') === grant.redirect;
        if (!verified) return send(400, { error: 'invalid_grant' });
        const token = randomBytes(12).toString('hex');
        tokens.set(token, grant.person);
        return send(200, { access_token: token });
      }
      const person = tokens.get((request.headers.authorization ?? '').replace('Bearer ', ''));
      if (person === undefined) return send(401, {});
      if (request.url === '/google') return send(200, { sub: String(person.id), email: person.email, email_verified: person.verified ?? true, name: person.name });
      if (request.url === '/github') return send(200, { id: person.id, login: `gh${person.id}`, name: person.name ?? null });
      if (request.url === '/emails') return send(200, [{ email: person.email, primary: true, verified: person.verified ?? true }]);
      return send(404, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
  const fake: FakeProvider = {
    google: { authorize: `${base}/authorize`, token: `${base}/token`, user: `${base}/google` },
    github: { authorize: `${base}/authorize`, token: `${base}/token`, user: `${base}/github`, emails: `${base}/emails` },
    agree(authorizeUrl, person) {
      const query = new URL(authorizeUrl).searchParams;
      const code = randomBytes(12).toString('hex');
      codes.set(code, { person, challenge: query.get('code_challenge') ?? '', redirect: query.get('redirect_uri') ?? '' });
      return { code, state: query.get('state') ?? '' };
    },
    seen,
    visitor: undefined,
    down: false,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  return fake;
}
