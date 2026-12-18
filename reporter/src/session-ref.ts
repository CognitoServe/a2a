/**
 * Session reference derivation.
 *
 * session_ref = hex(HMAC-SHA256(key, "a2a:session_ref:v1" NUL provider NUL providerSessionId))
 *
 * The result is 64 lowercase hex characters. The same key and inputs always give the same reference;
 * without the key the provider session ID cannot be recovered or confirmed. The label and provider are
 * included so references are versioned and never collide across providers.
 */

import { createHmac } from 'node:crypto';

import { PROVIDERS, type Provider } from './event.js';
import { isSessionKey } from './session-key.js';

const DERIVATION_LABEL = 'a2a:session_ref:v1';
const MAX_PROVIDER_SESSION_ID_LENGTH = 256;

export type DeriveErrorCode = 'invalid_key' | 'invalid_provider' | 'invalid_session_id' | 'internal_error';

export type DeriveResult =
  | { readonly ok: true; readonly sessionRef: string }
  | { readonly ok: false; readonly error: { readonly code: DeriveErrorCode } };

/**
 * Derives the opaque session reference for a provider session ID. Never throws.
 * Invalid arguments give `invalid_key`, `invalid_provider` or `invalid_session_id`; a failure inside the
 * HMAC computation itself gives `internal_error`. The session ID is used exactly as given: any provider
 * specific canonicalization (such as lowercasing a UUID) is the caller's job.
 */
export function deriveSessionRef(key: unknown, provider: Provider, providerSessionId: unknown): DeriveResult {
  if (!isSessionKey(key)) {
    return fail('invalid_key');
  }
  if (typeof provider !== 'string' || !(PROVIDERS as readonly string[]).includes(provider)) {
    return fail('invalid_provider');
  }
  if (
    typeof providerSessionId !== 'string' ||
    providerSessionId.length === 0 ||
    providerSessionId.length > MAX_PROVIDER_SESSION_ID_LENGTH
  ) {
    return fail('invalid_session_id');
  }
  try {
    const sessionRef = createHmac('sha256', key)
      .update(`${DERIVATION_LABEL}\0${provider}\0${providerSessionId}`, 'utf8')
      .digest('hex');
    return { ok: true, sessionRef };
  } catch {
    return fail('internal_error');
  }
}

function fail(code: DeriveErrorCode): DeriveResult {
  return { ok: false, error: { code } };
}
