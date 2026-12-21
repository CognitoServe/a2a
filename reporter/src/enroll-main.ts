/**
 * Enrolls this reporter installation with an A2A team server (D-037 §5, step 7d):
 *
 *   node reporter/dist/src/enroll-main.js <https://server> <enrollment code> [--label <device label>]
 *        [--ca <PEM file>] [--keep-queued | --discard-queued] [--root <absolute path>]
 *
 * The code comes from the dashboard ("Enroll a device"): single use, valid 15 minutes. This command generates a
 * 256-bit secret, writes it to the owner-only reporter directory (`credential.next`) *before* sending it, sends
 * the code, the installation's reporter ID and the secret over verified TLS, and on success makes it the
 * credential. The running reporter picks it up for its next request; no restart is needed.
 *
 * Events recorded earlier: enrolling again for the same user, team and server keeps sending what is queued. For any
 * other account (a first enrollment included), events recorded before now are deleted unsent, unless the person at
 * the terminal answers yes or passes `--keep-queued`: they were not recorded for this team.
 *
 * If the server's answer is lost, the secret stays in `credential.next`: the server may already hold it, and the
 * reporter tries it.
 *
 * Prints one fixed line, never the code, the secret or a path. Exit codes: 0 enrolled, 1 refused or failed,
 * 2 bad arguments.
 */

import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';

import { checkCaPem, CREDENTIAL_FILE_NAME, discardNextCredential, isAccount, isDeviceLabel, NEXT_CREDENTIAL_FILE_NAME, newReporterSecret, parseTeamServerUrl, promoteNextCredential, readCredentials, writeNextCredential } from './credential.js';
import { hasQueuedEvents } from './event-queue.js';
import { REPORTER_DIRECTORY_NAME } from './ipc.js';
import { defaultKeyStoreRoot, protectionFor } from './key-store.js';
import { loadOrCreateReporterId, openReporterDirectory, REPORTER_ID_FILE_NAME } from './reporter.js';
import { post } from './sender.js';

const USAGE = 'usage: enroll-main.js <https://server> <enrollment code> [--label <device label>] [--ca <PEM file>] [--keep-queued | --discard-queued] [--root <absolute path>]';

export interface EnrollResult {
  readonly code: number;
  readonly line: string;
}

const done = (code: number, line: string): EnrollResult => ({ code, line: `a2a-enroll: ${line}\n` });

/** TLS failures that mean "this server's certificate is not trusted", as opposed to an unreachable server. */
const CERTIFICATE_ERRORS = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS_CERT_ALTNAME_INVALID|HOSTNAME/;

const json = (body: Buffer): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(body.toString('utf8'));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
/** The server's fixed error code, or ''. */
const errorOf = (body: Buffer): string => {
  const error = json(body)['error'];
  return typeof error === 'string' && /^[a-z_]{1,64}$/.test(error) ? error : '';
};

export async function enroll(args: readonly string[], env: Readonly<Record<string, string | undefined>> = process.env, platform: NodeJS.Platform = process.platform, askToKeep: () => Promise<boolean> = async () => false): Promise<EnrollResult> {
  const [url, code, ...rest] = args;
  let label: string | undefined;
  let caFile: string | undefined;
  let root: string | undefined;
  let keep: boolean | undefined;
  for (let i = 0; i < rest.length; i += 2) {
    if (rest[i] === '--keep-queued' || rest[i] === '--discard-queued') {
      if (keep !== undefined) return done(2, USAGE);
      keep = rest[i--] === '--keep-queued'; // takes no value
      continue;
    }
    const [flag, value] = [rest[i], rest[i + 1]];
    if (value === undefined) return done(2, USAGE);
    if (flag === '--label' && label === undefined) label = value;
    else if (flag === '--ca' && caFile === undefined) caFile = value;
    else if (flag === '--root' && root === undefined) root = value;
    else return done(2, USAGE);
  }
  const server = parseTeamServerUrl(url);
  if (server === undefined) return done(2, 'the server address must be https://<host>[:port] (no path)');
  if (code === undefined || !/^[A-Za-z0-9_-]{22}$/.test(code)) return done(2, 'the enrollment code is not in the expected format');
  if (label !== undefined && !isDeviceLabel(label)) return done(2, 'device labels are 1–40 characters without control characters');
  let ca: string | null = null;
  if (caFile !== undefined) {
    let text: string | undefined;
    try {
      text = isAbsolute(caFile) ? readFileSync(caFile, 'utf8') : undefined;
    } catch {
      text = undefined;
    }
    ca = text === undefined ? null : (checkCaPem(text) ?? null);
    if (ca === null) return done(2, '--ca must be an absolute path to a PEM certificate file');
  }
  const dataRoot = root ?? defaultKeyStoreRoot(env, platform);
  if (dataRoot === undefined || !isAbsolute(dataRoot)) return done(2, USAGE);
  const protection = protectionFor(platform);
  if (protection === undefined) return done(1, 'failed (unsupported_platform)');

  const directory = join(dataRoot, REPORTER_DIRECTORY_NAME);
  if (!openReporterDirectory(dataRoot, directory, protection)) return done(1, 'failed (storage_failed)');
  const reporterId = loadOrCreateReporterId(directory);
  if (reporterId === undefined) return done(1, 'failed (storage_failed)');

  // Which account the code is for. Nothing is written or used up yet, so every failure here leaves no trace.
  const target = { address: server.host, port: server.port, tls: { ca } };
  let tlsError = '';
  const send = (path: string, body: unknown) => {
    tlsError = '';
    return post(target, undefined, path, Buffer.from(JSON.stringify(body), 'utf8'), 15_000, new AbortController().signal, (error) => (tlsError = error));
  };
  const checked = await send('/v1/reporter/enroll/check', { code });
  if (!checked.ok) {
    return done(1, CERTIFICATE_ERRORS.test(tlsError) ? 'failed (certificate_not_trusted: pass the server’s CA with --ca)' : `failed (${checked.reason === 'timeout' ? 'timeout' : 'server_unreachable'})`);
  }
  const account = json(checked.body)['account'];
  if (checked.status !== 200 || !isAccount(account)) return done(1, `refused (${errorOf(checked.body) || `http_${checked.status}`})`);

  const saved = readCredentials(directory);
  const same = [saved.current, saved.next].find((c) => c !== undefined && c.account === account && c.server_url === server.origin);
  let deliverFrom: string | null = same?.deliver_from ?? null;
  if (keep === true) deliverFrom = null;
  else if (keep === false) deliverFrom = new Date().toISOString();
  else if (same === undefined) {
    const now = new Date().toISOString();
    deliverFrom = hasQueuedEvents(dataRoot) && (await askToKeep()) ? null : now;
  }

  const secret = newReporterSecret();
  const credential = { server_url: server.origin, reporter_id: reporterId, secret, label: label ?? null, ca, saved_at: new Date().toISOString(), account, deliver_from: deliverFrom };
  if (!writeNextCredential(directory, credential)) return done(1, 'failed (storage_failed)');
  const files = [join(directory, REPORTER_ID_FILE_NAME), join(directory, NEXT_CREDENTIAL_FILE_NAME)];
  if (protection.verifyAll(directory, files) !== 'ok') {
    discardNextCredential(directory);
    return done(1, 'failed (insecure_storage)');
  }
  const response = await send('/v1/reporter/enroll', { code, reporter_id: reporterId, secret, ...(label === undefined ? {} : { label }) });
  if (!response.ok) {
    if (tlsError === 'ECONNREFUSED' || CERTIFICATE_ERRORS.test(tlsError)) {
      discardNextCredential(directory); // never reached the server
      return done(1, 'failed (server_unreachable)');
    }
    return done(1, 'no answer: the server may have accepted this device. The reporter tries it; if `a2a.js status` does not show this server as accepted, enroll again with a new code');
  }
  if (response.status !== 200) {
    // A server error can follow a commit too, so only a clear refusal discards the secret.
    if (response.status < 500) discardNextCredential(directory);
    return done(1, `refused (${errorOf(response.body) || `http_${response.status}`})`);
  }
  if (!promoteNextCredential(directory) || protection.verifyAll(directory, [join(directory, CREDENTIAL_FILE_NAME)]) !== 'ok') {
    // The server holds this secret; the running reporter still finds it in credential.next.
    return done(1, 'enrolled, but the credential could not be moved into place (storage_failed)');
  }
  return done(0, `enrolled with ${server.origin}${label === undefined ? '' : ` as "${label}"`}; the reporter delivers there from its next request`);
}

export async function askAtTerminal(): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await prompt.question('Events recorded before now are waiting on this device. Send them to this team too? If not, they are deleted. [y/N] ')).trim());
  } finally {
    prompt.close();
  }
}

if (process.argv[1] !== undefined && /enroll-main\.js$/.test(process.argv[1])) {
  const result = await enroll(process.argv.slice(2), process.env, process.platform, askAtTerminal);
  process.stderr.write(result.line);
  process.exitCode = result.code;
}
