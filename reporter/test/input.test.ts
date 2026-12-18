import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { MAX_INPUT_BYTES, parseHookInput, type ParseResult } from '../src/input.js';
import { assertExcludes, assertNoOutput } from './helpers.js';

/** A JSON object whose UTF-8 encoding is exactly `bytes` long. */
function jsonOfSize(bytes: number): string {
  const prefix = '{"pad":"';
  const suffix = '"}';
  return prefix + 'a'.repeat(bytes - prefix.length - suffix.length) + suffix;
}

function codeOf(result: ParseResult): string | undefined {
  assert.equal(result.ok, false);
  return result.ok ? undefined : result.error.code;
}

describe('parseHookInput: valid input', () => {
  it('parses a JSON object from a string', () => {
    const result = parseHookInput('{"hook_event_name":"Stop","n":1}');
    assert.ok(result.ok);
    assert.deepEqual(result.value, { hook_event_name: 'Stop', n: 1 });
  });

  it('parses a JSON object from UTF-8 bytes', () => {
    const result = parseHookInput(Buffer.from('{"a":"é"}', 'utf8'));
    assert.ok(result.ok);
    assert.deepEqual(result.value, { a: 'é' });
  });

  it('parses UTF-8 bytes that start with a byte order mark', () => {
    assert.equal(parseHookInput(Buffer.from('\uFEFF{"a":1}', 'utf8')).ok, true);
  });

  it('accepts input of exactly 1 MiB', () => {
    const text = jsonOfSize(MAX_INPUT_BYTES);
    assert.equal(Buffer.byteLength(text), MAX_INPUT_BYTES);
    assert.equal(parseHookInput(text).ok, true);
    assert.equal(parseHookInput(Buffer.from(text)).ok, true);
  });
});

describe('parseHookInput: oversized input', () => {
  it('rejects a string of 1 MiB + 1 byte', () => {
    assert.equal(codeOf(parseHookInput(jsonOfSize(MAX_INPUT_BYTES + 1))), 'input_too_large');
  });

  it('rejects bytes of 1 MiB + 1 byte', () => {
    assert.equal(codeOf(parseHookInput(Buffer.from(jsonOfSize(MAX_INPUT_BYTES + 1)))), 'input_too_large');
  });

  it('counts UTF-8 bytes, not characters', () => {
    const text = `{"a":"${'é'.repeat(MAX_INPUT_BYTES / 2)}"}`; // fewer characters than bytes
    assert.ok(text.length < MAX_INPUT_BYTES);
    assert.equal(codeOf(parseHookInput(text)), 'input_too_large');
  });

  it('does not parse oversized input at all', () => {
    const parse = mock.method(JSON, 'parse');
    try {
      parseHookInput(jsonOfSize(MAX_INPUT_BYTES + 1));
      parseHookInput(Buffer.alloc(MAX_INPUT_BYTES + 1, 0x20));
      assert.equal(parse.mock.callCount(), 0);
    } finally {
      mock.restoreAll();
    }
  });
});

describe('parseHookInput: malformed input', () => {
  const malformed: [string, string][] = [
    ['empty input', ''],
    ['whitespace only', '   '],
    ['truncated JSON', '{"hook_event_name":"Stop"'],
    ['trailing garbage', '{"a":1} x'],
    ['single quotes', "{'a':1}"],
    ['two concatenated objects', '{}{}'],
  ];
  for (const [name, text] of malformed) {
    it(`rejects ${name}`, () => {
      assert.equal(codeOf(parseHookInput(text)), 'invalid_json');
    });
  }

  const nonObjects = ['null', '[]', '[{"a":1}]', '"text"', '42', 'true'];
  for (const text of nonObjects) {
    it(`rejects top-level JSON ${text}`, () => {
      assert.equal(codeOf(parseHookInput(text)), 'not_an_object');
    });
  }

  it('rejects invalid UTF-8 bytes', () => {
    assert.equal(codeOf(parseHookInput(Buffer.from([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]))), 'invalid_encoding');
  });

  const nonInputs: [string, unknown][] = [
    ['undefined', undefined],
    ['null', null],
    ['a number', 1],
    ['an object', { hook_event_name: 'Stop' }],
    ['an array of bytes', [0x7b, 0x7d]],
  ];
  for (const [name, input] of nonInputs) {
    it(`rejects ${name} as input`, () => {
      assert.equal(codeOf(parseHookInput(input)), 'invalid_input');
    });
  }

  it('handles deeply nested JSON within the size limit without throwing', () => {
    const depth = MAX_INPUT_BYTES / 2 - 1;
    const text = `{"a":${'['.repeat(depth)}${']'.repeat(depth)}}`.slice(0, MAX_INPUT_BYTES);
    assert.doesNotThrow(() => parseHookInput(text));
  });
});

describe('parseHookInput: privacy', () => {
  const MARKER = 'SYNTHETIC-SECRET-91c2';

  it('never echoes input in errors and writes no output', () => {
    const inputs: unknown[] = [
      `{"password":"${MARKER}"`,
      `["${MARKER}"]`,
      `"${MARKER}"`,
      Buffer.from(`{"token":"${MARKER}`),
      `{"a":"${MARKER}${'x'.repeat(MAX_INPUT_BYTES)}"}`,
    ];
    assertNoOutput(() => {
      for (const input of inputs) {
        const result = parseHookInput(input);
        assert.equal(result.ok, false);
        assertExcludes(result, [MARKER]);
      }
    });
  });
});
