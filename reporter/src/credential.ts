/**
 * Team-mode reporter credential (D-037 §5 and §8, step 7d), stored in the owner-only reporter directory:
 *
 * - `credential`: the server's https:// address, the installation's reporter ID, its 256-bit secret, an optional
 *   device label, an optional extra CA certificate (PEM, recorded at enrollment), and when the secret was saved.
 * - `credential.next`: a secret written *before* the server is asked to accept it (enrollment or rotation), so
 *   a crash between the two can never lose a secret the server already holds. It replaces `credential` once the
 *   server confirms, or when the current secret is refused while the next one is accepted.
 *
 * The secret is generated on this device and sent only to the server, inside TLS. It is never printed, logged or
 * put into a hook command. Certificates are always verified (Node's CA store, plus the recorded CA if any); there
 * is no option to turn verification off.
 */

import { randomBytes, X509Certificate } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync, renameSync } from 'node:fs';
import { join } from 'node:path';

import { removeFile, writeAtomically } from './reporter.js';

export const CREDENTIAL_FILE_NAME = 'credential';
export const NEXT_CREDENTIAL_FILE_NAME = 'credential.next';
const CREDENTIAL_VERSION = 1;
const MAX_FILE_BYTES = 64 * 1024;
export const ROTATE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

export interface Credential {
  /** `https://host[:port]`, no path. */
  readonly server_url: string;
  readonly reporter_id: string;
  readonly secret: string;
  readonly label: string | null;
  /** Extra trusted CA certificate (PEM) for a private CA, or null for Node's CA store only. */
  readonly ca: string | null;
  readonly saved_at: string;
  /** Opaque value the server gives for the user and team; tells a re-enrollment from a change of account. */
  readonly account: string | null;
  /** Events recorded before this time are not for this account: deleted unsent. Null: send everything. */
  readonly deliver_from: string | null;
}

export interface TlsTarget {
  readonly host: string;
  readonly port: number;
  readonly ca: string | null;
}

const REPORTER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
export const isAccount = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
/** `toISOString` format, as in events, so that times compare as text. */
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

export const newReporterSecret = () => randomBytes(32).toString('base64url');

/** `https://` with a host name or address, an optional port, and nothing else. */
export function parseTeamServerUrl(value: unknown): { origin: string; host: string; port: number } | undefined {
  if (typeof value !== 'string' || value.length > 256) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.pathname !== '/' || url.hostname === '') return undefined;
  const port = url.port === '' ? 443 : Number(url.port);
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  return { origin: url.origin, host, port };
}

/** A PEM file with at least one certificate, as recorded at enrollment; `undefined` if it is not one. */
export function checkCaPem(text: string): string | undefined {
  if (text.length > MAX_FILE_BYTES || !text.includes('-----BEGIN CERTIFICATE-----')) return undefined;
  try {
    new X509Certificate(text);
    return text;
  } catch {
    return undefined;
  }
}

export const isDeviceLabel = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() === value && [...value].length >= 1 && [...value].length <= 40 && !/[\p{Cc}\p{Cf}]/u.test(value);

function parse(text: string): Credential | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const ok =
    v['credential_version'] === CREDENTIAL_VERSION &&
    parseTeamServerUrl(v['server_url'])?.origin === v['server_url'] &&
    typeof v['reporter_id'] === 'string' &&
    REPORTER_ID.test(v['reporter_id']) &&
    typeof v['secret'] === 'string' &&
    SECRET.test(v['secret']) &&
    (v['label'] === null || isDeviceLabel(v['label'])) &&
    (v['ca'] === null || (typeof v['ca'] === 'string' && checkCaPem(v['ca']) !== undefined)) &&
    typeof v['saved_at'] === 'string' &&
    !Number.isNaN(Date.parse(v['saved_at'])) &&
    (v['account'] === null || isAccount(v['account'])) &&
    (v['deliver_from'] === null || (typeof v['deliver_from'] === 'string' && ISO_TIME.test(v['deliver_from'])));
  return ok
    ? { server_url: v['server_url'] as string, reporter_id: v['reporter_id'] as string, secret: v['secret'] as string, label: v['label'] as string | null, ca: v['ca'] as string | null, saved_at: v['saved_at'] as string, account: v['account'] as string | null, deliver_from: v['deliver_from'] as string | null }
    : undefined;
}

function readBounded(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    if (size > MAX_FILE_BYTES) return undefined;
    const buffer = Buffer.alloc(size);
    const length = size === 0 ? 0 : readSync(fd, buffer, 0, size, 0);
    return buffer.subarray(0, length).toString('utf8');
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The saved credential and a pending next one, each `undefined` when missing or malformed. Never throws. */
export function readCredentials(directory: string): { current: Credential | undefined; next: Credential | undefined } {
  const load = (name: string) => {
    const text = readBounded(join(directory, name));
    return text === undefined ? undefined : parse(text);
  };
  return { current: load(CREDENTIAL_FILE_NAME), next: load(NEXT_CREDENTIAL_FILE_NAME) };
}

const serialize = (credential: Credential) => `${JSON.stringify({ credential_version: CREDENTIAL_VERSION, ...credential })}\n`;

export function writeNextCredential(directory: string, credential: Credential): boolean {
  return writeAtomically(directory, NEXT_CREDENTIAL_FILE_NAME, serialize(credential));
}

/** Makes `credential.next` the credential. */
export function promoteNextCredential(directory: string): boolean {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      renameSync(join(directory, NEXT_CREDENTIAL_FILE_NAME), join(directory, CREDENTIAL_FILE_NAME));
      return true;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  return false;
}

export function discardNextCredential(directory: string): void {
  removeFile(join(directory, NEXT_CREDENTIAL_FILE_NAME));
}

export function tlsTarget(credential: Credential): TlsTarget {
  const url = parseTeamServerUrl(credential.server_url) as { host: string; port: number };
  return { host: url.host, port: url.port, ca: credential.ca };
}

export const authorizationFor = (credential: Credential) => `${credential.reporter_id}.${credential.secret}`;
