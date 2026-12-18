import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';
import { inspect } from 'node:util';

/** Runs `fn` and asserts it wrote nothing to the console, stdout or stderr. Restores only its own spies. */
export function assertNoOutput(fn: () => void): void {
  const spies = [
    mock.method(console, 'log'),
    mock.method(console, 'info'),
    mock.method(console, 'warn'),
    mock.method(console, 'error'),
    mock.method(console, 'debug'),
    mock.method(console, 'trace'),
    mock.method(process.stdout, 'write'),
    mock.method(process.stderr, 'write'),
  ];
  try {
    fn();
  } finally {
    for (const spy of spies) {
      spy.mock.restore();
    }
  }
  for (const spy of spies) {
    assert.equal(spy.mock.callCount(), 0);
  }
}

/**
 * The complete value and the encodings in which a leaked copy of it could appear: as is, lower and upper
 * case, JSON-escaped, URL-encoded, and the hex, base64 and base64url forms of its UTF-8 bytes. Byte values
 * (key material) are checked as hex (both cases), base64 and base64url.
 */
export function encodingsOf(value: string | Uint8Array): string[] {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
  const hex = bytes.toString('hex');
  const forms = [hex, hex.toUpperCase(), bytes.toString('base64'), bytes.toString('base64url')];
  if (typeof value === 'string') {
    forms.push(value, value.toLowerCase(), value.toUpperCase(), JSON.stringify(value).slice(1, -1));
    forms.push(encodeURIComponent(value));
  }
  return [...new Set(forms)];
}

/**
 * Asserts that no complete sensitive value, in any form from `encodingsOf`, appears in the JSON, `inspect`
 * (including hidden properties) or string form of `value`.
 */
export function assertExcludes(value: unknown, sensitive: readonly (string | Uint8Array)[]): void {
  const texts = [JSON.stringify(value) ?? '', inspect(value, { depth: Infinity, showHidden: true }), String(value)];
  for (const item of sensitive) {
    for (const form of encodingsOf(item)) {
      for (const text of texts) {
        assert.ok(!text.includes(form), 'output contains a sensitive value');
      }
    }
  }
}

/** A marker placed in injected exception messages; it must never reach a result. */
export const INJECTED_FAILURE_MARKER = 'INJECTED-FAILURE-7d1e';

/**
 * Runs `fn` while `node:crypto`'s `method` throws an error whose message contains `INJECTED_FAILURE_MARKER`.
 * `syncBuiltinESMExports` makes the replacement visible to modules that import the function by name.
 */
export function withFailingCrypto(
  method: 'randomUUID' | 'createHmac' | 'createSecretKey',
  fn: () => void,
): void {
  const replaced = mock.method(crypto, method, () => {
    throw new Error(`injected failure ${INJECTED_FAILURE_MARKER}`);
  });
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    replaced.mock.restore();
    syncBuiltinESMExports();
  }
  assert.ok(replaced.mock.callCount() > 0, 'the injected failure was not reached');
}

/** An object whose every inspection throws, for exercising catch-all branches. */
export function throwingProxy(): object {
  const fail = (): never => {
    throw new Error(`injected failure ${INJECTED_FAILURE_MARKER}`);
  };
  return new Proxy(
    {},
    {
      getPrototypeOf: fail,
      getOwnPropertyDescriptor: fail,
      ownKeys: fail,
      get: fail,
      has: fail,
    },
  );
}

/** Fixed, non-random 32-byte key material for deterministic tests. */
export const TEST_KEY_MATERIAL = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
