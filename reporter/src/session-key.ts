/**
 * Session key generation and import.
 *
 * The session key is a per-installation secret used only to derive opaque session references
 * (`src/session-ref.ts`). This module creates and validates key material; it does not store it.
 * Persistent storage requirements are defined in `docs/ARCHITECTURE.md` and are not implemented yet.
 *
 * Imported keys are held as Node.js `KeyObject`s, which copy the material and do not reveal it
 * through `String()`, `JSON.stringify` or `util.inspect`.
 */

import { KeyObject, createSecretKey, randomBytes } from 'node:crypto';

/** Session key length: 32 bytes (256 bits), the SHA-256 output length (RFC 2104 discourages shorter HMAC keys). */
export const SESSION_KEY_BYTES = 32;

export type ImportKeyErrorCode = 'invalid_key' | 'internal_error';

export type ImportKeyResult =
  | { readonly ok: true; readonly key: KeyObject }
  | { readonly ok: false; readonly error: { readonly code: ImportKeyErrorCode } };

/** Generates new key material from the operating system's cryptographically secure random source. */
export function generateSessionKeyMaterial(): Buffer {
  return randomBytes(SESSION_KEY_BYTES);
}

/**
 * Validates key material and wraps it as a secret `KeyObject`. Never throws.
 *
 * `invalid_key`: the material is not exactly `SESSION_KEY_BYTES` bytes, or is all zero (a sign of an
 * uninitialized buffer). `internal_error`: valid material that the crypto library failed to import.
 * The caller still owns `material`; the `KeyObject` holds its own copy, so a caller that owns a temporary
 * buffer should clear it (`fill(0)`) after import.
 */
export function importSessionKey(material: unknown): ImportKeyResult {
  if (!isValidKeyMaterial(material)) {
    return { ok: false, error: { code: 'invalid_key' } };
  }
  try {
    return { ok: true, key: createSecretKey(material) };
  } catch {
    return { ok: false, error: { code: 'internal_error' } };
  }
}

/** True if `key` is a secret `KeyObject` of the session key length. Never throws. */
export function isSessionKey(key: unknown): key is KeyObject {
  try {
    return key instanceof KeyObject && key.type === 'secret' && key.symmetricKeySize === SESSION_KEY_BYTES;
  } catch {
    return false;
  }
}

function isValidKeyMaterial(material: unknown): material is Uint8Array {
  try {
    return (
      material instanceof Uint8Array &&
      material.byteLength === SESSION_KEY_BYTES &&
      !material.every((byte) => byte === 0)
    );
  } catch {
    return false;
  }
}
