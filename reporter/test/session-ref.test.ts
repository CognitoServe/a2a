import assert from 'node:assert/strict';
import { createSecretKey } from 'node:crypto';
import { describe, it } from 'node:test';

import { generateSessionKeyMaterial, importSessionKey } from '../src/session-key.js';
import { deriveSessionRef, type DeriveResult } from '../src/session-ref.js';
import {
  INJECTED_FAILURE_MARKER,
  TEST_KEY_MATERIAL,
  assertExcludes,
  throwingProxy,
  withFailingCrypto,
} from './helpers.js';

const SESSION_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const OTHER_SESSION_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

function key(material: Uint8Array = TEST_KEY_MATERIAL) {
  const imported = importSessionKey(material);
  assert.ok(imported.ok);
  return imported.key;
}

function refOf(result: DeriveResult): string {
  assert.ok(result.ok);
  return result.sessionRef;
}

describe('deriveSessionRef', () => {
  it('matches the documented construction (known-answer test)', () => {
    // HMAC-SHA256(key = bytes 0x01..0x20, "a2a:session_ref:v1\0claude-code\0" + SESSION_ID)
    assert.equal(
      refOf(deriveSessionRef(key(), 'claude-code', SESSION_ID)),
      'cfe9cad87908109e65f311c1b9f7a5fbff39ea050e0c99023c5a9b6e73bf8a4c',
    );
  });

  it('returns 64 lowercase hex characters', () => {
    assert.match(refOf(deriveSessionRef(key(), 'claude-code', SESSION_ID)), /^[0-9a-f]{64}$/);
  });

  it('is stable for the same key and session ID', () => {
    const first = refOf(deriveSessionRef(key(), 'claude-code', SESSION_ID));
    const second = refOf(deriveSessionRef(key(Buffer.from(TEST_KEY_MATERIAL)), 'claude-code', SESSION_ID));
    assert.equal(first, second);
  });

  it('differs for different keys', () => {
    const refs = new Set(
      Array.from({ length: 50 }, () =>
        refOf(deriveSessionRef(key(generateSessionKeyMaterial()), 'claude-code', SESSION_ID)),
      ),
    );
    refs.add(refOf(deriveSessionRef(key(), 'claude-code', SESSION_ID)));
    assert.equal(refs.size, 51);
  });

  it('differs for different session IDs', () => {
    assert.notEqual(
      refOf(deriveSessionRef(key(), 'claude-code', SESSION_ID)),
      refOf(deriveSessionRef(key(), 'claude-code', OTHER_SESSION_ID)),
    );
  });

  it('does not contain the session ID or key material in any common encoding', () => {
    const result = deriveSessionRef(key(), 'claude-code', SESSION_ID);
    assert.ok(result.ok);
    assertExcludes(result, [SESSION_ID, SESSION_ID.replaceAll('-', ''), TEST_KEY_MATERIAL]);
  });

  it('uses the session ID exactly as given (canonicalization is the caller\'s job)', () => {
    assert.notEqual(
      refOf(deriveSessionRef(key(), 'claude-code', SESSION_ID)),
      refOf(deriveSessionRef(key(), 'claude-code', SESSION_ID.toUpperCase())),
    );
  });
});

describe('deriveSessionRef: invalid keys', () => {
  const invalidKeys: [string, unknown][] = [
    ['undefined', undefined],
    ['null', null],
    ['raw key bytes (not imported)', TEST_KEY_MATERIAL],
    ['a string', TEST_KEY_MATERIAL.toString('hex')],
    ['a 16-byte secret key', createSecretKey(TEST_KEY_MATERIAL.subarray(0, 16))],
    ['a 64-byte secret key', createSecretKey(Buffer.concat([TEST_KEY_MATERIAL, TEST_KEY_MATERIAL]))],
    ['an object whose inspection throws', throwingProxy()],
  ];
  for (const [name, invalidKey] of invalidKeys) {
    it(`rejects ${name}`, () => {
      assert.deepEqual(deriveSessionRef(invalidKey, 'claude-code', SESSION_ID), {
        ok: false,
        error: { code: 'invalid_key' },
      });
    });
  }
});

describe('deriveSessionRef: invalid inputs', () => {
  const invalidIds: [string, unknown][] = [
    ['an empty string', ''],
    ['undefined', undefined],
    ['a number', 1],
    ['an object', { id: SESSION_ID }],
    ['an over-long string', 'a'.repeat(257)],
  ];
  for (const [name, sessionId] of invalidIds) {
    it(`rejects a session ID that is ${name}`, () => {
      assert.deepEqual(deriveSessionRef(key(), 'claude-code', sessionId), {
        ok: false,
        error: { code: 'invalid_session_id' },
      });
    });
  }

  it('rejects an unknown provider', () => {
    assert.deepEqual(deriveSessionRef(key(), 'other' as 'claude-code', SESSION_ID), {
      ok: false,
      error: { code: 'invalid_provider' },
    });
  });
});

describe('deriveSessionRef: providers', () => {
  it('gives the same session ID different references for Claude Code and Codex', () => {
    const a = deriveSessionRef(key(), 'claude-code', SESSION_ID);
    const b = deriveSessionRef(key(), 'codex', SESSION_ID);
    assert.ok(a.ok && b.ok);
    assert.notEqual(a.sessionRef, b.sessionRef);
  });
});

describe('deriveSessionRef: internal failures', () => {
  it('reports an HMAC failure as internal_error, not invalid_key, without its message', () => {
    withFailingCrypto('createHmac', () => {
      const result = deriveSessionRef(key(), 'claude-code', SESSION_ID);
      assert.deepEqual(result, { ok: false, error: { code: 'internal_error' } });
      assertExcludes(result, [INJECTED_FAILURE_MARKER, SESSION_ID, TEST_KEY_MATERIAL]);
    });
  });
});
