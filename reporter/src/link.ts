/**
 * Connecting this computer to a workspace through the browser, and disconnecting it (D-070):
 *
 *   a2a.js link <https://server> [--label <name>] [--ca <PEM file>] [--progress]
 *   a2a.js unlink [--yes]
 *
 * `link` makes a 256-bit secret that never leaves this process except to the server over verified TLS, shows a short code
 * and an address to open, and waits until a signed-in person approves the code there. The one-time enrollment code the
 * server then returns is used at once, in this process: it is never printed, logged or passed as an argument.
 *
 * `unlink` ends the credential on the server if it answers, deletes it here, and keeps using A2A on this computer only.
 * Personal history is not touched.
 */

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { authorizationFor, checkCaPem, CREDENTIAL_FILE_NAME, isDeviceLabel, NEXT_CREDENTIAL_FILE_NAME, parseTeamServerUrl, readCredentials, tlsTarget, type Credential } from './credential.js';
import { enroll } from './enroll-main.js';
import { REPORTER_DIRECTORY_NAME } from './ipc.js';
import { setLocalOnly } from './local-only.js';
import { writeAtomically } from './reporter.js';
import { post, type ServerTarget } from './sender.js';

/** What `link` reports while it runs; with `--progress` one JSON object per line for the desktop app. Never a secret. */
export type LinkStep =
  | { readonly step: 'code'; readonly user_code: string; readonly url: string; readonly expires_in: number }
  | { readonly step: 'connected'; readonly workspace: string; readonly server: string }
  | { readonly step: 'failed'; readonly reason: LinkFailure };

export type LinkFailure = 'invalid_server' | 'invalid_label' | 'invalid_ca' | 'already_connected' | 'server_unreachable' | 'certificate_not_trusted' | 'not_an_a2a_server' | 'too_many_requests' | 'denied' | 'expired' | 'enrollment_failed';

/** The workspace's name as it was when this computer was connected; for display only. */
const WORKSPACE_FILE_NAME = 'workspace.json';

export function workspaceName(directory: string): string | null {
  try {
    const name = (JSON.parse(readFileSync(join(directory, WORKSPACE_FILE_NAME), 'utf8')) as Record<string, unknown>)['name'];
    return typeof name === 'string' && name.length <= 100 ? name : null;
  } catch {
    return null;
  }
}

const CERTIFICATE_ERRORS = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|HOSTNAME/;
const REQUEST_MS = 15_000;

const json = (body: Buffer): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(body.toString('utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export interface LinkOptions {
  readonly server: string;
  readonly root: string;
  readonly label?: string | undefined;
  readonly caFile?: string | undefined;
  /** PEM text of `caFile`, already read. */
  readonly ca?: string | undefined;
  readonly env: NodeJS.ProcessEnv;
  readonly report: (step: LinkStep) => void;
  readonly signal?: AbortSignal;
}

/** True when the server refuses the stored credential (revoked, or the membership ended). */
export function credentialRefused(stats: Readonly<Record<string, unknown>> | undefined): boolean {
  return stats?.['credential'] === 'refused';
}

export async function link(options: LinkOptions, stats: Readonly<Record<string, unknown>> | undefined): Promise<boolean> {
  const failed = (reason: LinkFailure): false => {
    options.report({ step: 'failed', reason });
    return false;
  };
  const server = parseTeamServerUrl(options.server);
  if (server === undefined) return failed('invalid_server');
  if (options.label !== undefined && !isDeviceLabel(options.label)) return failed('invalid_label');
  const ca = options.ca === undefined ? null : (checkCaPem(options.ca) ?? undefined);
  if (ca === undefined) return failed('invalid_ca');
  // A working connection is ended on purpose (`unlink`), never replaced on the way. A refused one may be.
  const saved = readCredentials(join(options.root, REPORTER_DIRECTORY_NAME));
  if ((saved.current ?? saved.next) !== undefined && !credentialRefused(stats)) return failed('already_connected');

  const target: ServerTarget = { address: server.host, port: server.port, tls: { ca } };
  const stop = options.signal ?? new AbortController().signal;
  let tlsError = '';
  const send = (path: string, body: unknown) => {
    tlsError = '';
    return post(target, undefined, path, Buffer.from(JSON.stringify(body), 'utf8'), REQUEST_MS, stop, (error) => (tlsError = error));
  };
  const secret = randomBytes(32).toString('base64url');
  const started = await send('/v1/device/start', { challenge: createHash('sha256').update(secret, 'utf8').digest('base64url'), ...(options.label === undefined ? {} : { label: options.label }) });
  if (!started.ok) return failed(CERTIFICATE_ERRORS.test(tlsError) ? 'certificate_not_trusted' : 'server_unreachable');
  if (started.status === 429) return failed('too_many_requests');
  const answer = json(started.body);
  const [code, expiresIn, interval] = [answer['user_code'], answer['expires_in'], answer['interval']];
  // The code goes into an address that gets opened, so its shape is checked, not trusted.
  if (started.status !== 200 || typeof code !== 'string' || !/^[A-Z]{4}-[A-Z]{4}$/.test(code) || typeof expiresIn !== 'number' || typeof interval !== 'number') return failed('not_an_a2a_server');
  options.report({ step: 'code', user_code: code, url: `${server.origin}/#connect=${code}`, expires_in: Math.min(3600, Math.max(0, expiresIn)) });

  const deadline = Date.now() + Math.min(3600, expiresIn) * 1000;
  const wait = Math.min(30, Math.max(1, interval)) * 1000;
  while (Date.now() < deadline && !stop.aborted) {
    await sleep(wait, undefined, { signal: stop }).catch(() => {});
    if (stop.aborted) break;
    // A dropped connection while waiting is retried until the request expires.
    const asked = await send('/v1/device/claim', { secret });
    if (!asked.ok || asked.status === 429 || asked.status >= 500) continue;
    const claim = json(asked.body);
    if (claim['state'] === 'pending') continue;
    if (claim['state'] !== 'approved' || typeof claim['code'] !== 'string') return failed(claim['state'] === 'denied' ? 'denied' : 'expired');
    // Events recorded before now were not recorded for this workspace: they are never sent to it.
    const enrolled = await enroll(
      [server.origin, claim['code'], ...(options.label === undefined ? [] : ['--label', options.label]), ...(options.caFile === undefined ? [] : ['--ca', options.caFile]), '--root', options.root],
      options.env,
    );
    if (enrolled.code !== 0) return failed('enrollment_failed');
    setLocalOnly(join(options.root, REPORTER_DIRECTORY_NAME), false);
    const workspace = typeof claim['team_name'] === 'string' ? claim['team_name'].replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 100) : '';
    writeAtomically(join(options.root, REPORTER_DIRECTORY_NAME), WORKSPACE_FILE_NAME, `${JSON.stringify({ name: workspace })}\n`);
    options.report({ step: 'connected', workspace, server: server.origin });
    return true;
  }
  return failed('expired');
}

/** Tells the server to end `credential`; false when it did not answer (its owner can still remove the device there). */
async function endOnServer(credential: Credential): Promise<boolean> {
  const { host, port, ca } = tlsTarget(credential);
  const answer = await post({ address: host, port, tls: { ca } }, authorizationFor(credential), '/v1/reporter/leave', Buffer.from('{}'), REQUEST_MS, new AbortController().signal);
  return answer.ok && (answer.status === 200 || answer.status === 401);
}

/** Disconnects this computer. Returns whether the server confirmed it, or undefined when nothing was connected. */
export async function unlink(root: string): Promise<boolean | undefined> {
  const directory = join(root, REPORTER_DIRECTORY_NAME);
  const { current, next } = readCredentials(directory);
  const credentials = [current, next].filter((c): c is Credential => c !== undefined);
  if (credentials.length === 0) return undefined;
  // Local-only first, so that nothing recorded from now on waits for a server.
  if (!setLocalOnly(directory, true)) throw new Error('the setting could not be saved');
  let confirmed = false;
  for (const credential of credentials) confirmed = (await endOnServer(credential)) || confirmed;
  for (const name of [NEXT_CREDENTIAL_FILE_NAME, CREDENTIAL_FILE_NAME, WORKSPACE_FILE_NAME]) rmSync(join(directory, name), { force: true, maxRetries: 5, retryDelay: 100 });
  return confirmed;
}
