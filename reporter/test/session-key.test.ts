import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, it } from 'node:test';

import {
  SESSION_KEY_BYTES,
  generateSessionKeyMaterial,
  importSessionKey,
  isSessionKey,
} from '../src/session-key.js';
import { TEST_KEY_MATERIAL } from './helpers.js';

describe('session key generation', () => {
  it('generates 32 bytes of key material', () => {
    const material = generateSessionKeyMaterial();
    assert.equal(material.byteLength, SESSION_KEY_BYTES);
    assert.equal(SESSION_KEY_BYTES, 32);
  });

  it('generates different material each time', () => {
    const samples = new Set(Array.from({ length: 100 }, () => generateSessionKeyMaterial().toString('hex')));
    assert.equal(samples.size, 100);
  });

  it('generates material that imports as a valid key', () => {
    const imported = importSessionKey(generateSessionKeyMaterial());
    assert.ok(imported.ok);
    assert.ok(isSessionKey(imported.key));
  });
});

describe('session key import', () => {
  it('accepts 32 bytes as a Buffer or Uint8Array', () => {
    assert.equal(importSessionKey(TEST_KEY_MATERIAL).ok, true);
    assert.equal(importSessionKey(new Uint8Array(TEST_KEY_MATERIAL)).ok, true);
  });

  const invalid: [string, unknown][] = [
    ['undefined', undefined],
    ['null', null],
    ['a hex string', TEST_KEY_MATERIAL.toString('hex')],
    ['a number', 42],
    ['an array of numbers', [...TEST_KEY_MATERIAL]],
    ['empty bytes', Buffer.alloc(0)],
    ['16 bytes', TEST_KEY_MATERIAL.subarray(0, 16)],
    ['31 bytes', TEST_KEY_MATERIAL.subarray(0, 31)],
    ['33 bytes', Buffer.concat([TEST_KEY_MATERIAL, Buffer.from([1])])],
    ['64 bytes', Buffer.concat([TEST_KEY_MATERIAL, TEST_KEY_MATERIAL])],
    ['32 zero bytes', Buffer.alloc(32)],
    ['a DataView', new DataView(new ArrayBuffer(32))],
  ];
  for (const [name, material] of invalid) {
    it(`rejects ${name}`, () => {
      assert.deepEqual(importSessionKey(material), { ok: false, error: { code: 'invalid_key' } });
    });
  }

  it('copies the material, so later changes to the source buffer have no effect', () => {
    const source = Buffer.from(TEST_KEY_MATERIAL);
    const imported = importSessionKey(source);
    assert.ok(imported.ok);
    source.fill(0xaa);
    assert.ok(imported.key.export().equals(TEST_KEY_MATERIAL));
  });

  it('does not reveal key material through String, JSON or inspect', () => {
    const imported = importSessionKey(TEST_KEY_MATERIAL);
    assert.ok(imported.ok);
    const hex = TEST_KEY_MATERIAL.toString('hex');
    const base64 = TEST_KEY_MATERIAL.toString('base64');
    for (const text of [String(imported.key), JSON.stringify(imported), inspect(imported, { depth: 10 })]) {
      assert.ok(!text.includes(hex));
      assert.ok(!text.includes(base64));
    }
  });
});

describe('isSessionKey', () => {
  it('rejects non-key values and keys of the wrong kind or size', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const short = importSessionKey(TEST_KEY_MATERIAL.subarray(0, 16));
    assert.equal(short.ok, false);
    for (const value of [undefined, null, TEST_KEY_MATERIAL, 'key', privateKey, publicKey]) {
      assert.equal(isSessionKey(value), false);
    }
  });
});
