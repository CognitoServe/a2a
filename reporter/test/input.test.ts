import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { MAX_INPUT_BYTES, parseHookInput, type ParseResult } from '../src/input.js';
import { INJECTED_FAILURE_MARKER, assertExcludes, assertNoOutput, throwingProxy } from './helpers.js';

const BOM = '\uFEFF';
const UNIQUE = ['session_id', 'hook_event_name'] as const;

/** A JSON object whose UTF-8 encoding is exactly `bytes` long. */
function jsonOfSize(bytes: number): string {
  const prefix = '{"pad":"';
  const suffix = '"}';
  return prefix + 'a'.repeat(bytes - prefix.length - suffix.length) + suffix;
}

/** `{"a":[[...[]...]]}` with `depth` nested arrays. */
function nestedArrays(depth: number): string {
  return `{"a":${'['.repeat(depth)}${']'.repeat(depth)}}`;
}

/** The largest `nestedArrays` depth that fits in `MAX_INPUT_BYTES`. */
const MAX_NESTING = (MAX_INPUT_BYTES - '{"a":}'.length) / 2;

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

  it('accepts input of exactly 1 MiB', () => {
    const text = jsonOfSize(MAX_INPUT_BYTES);
    assert.equal(Buffer.byteLength(text), MAX_INPUT_BYTES);
    assert.equal(parseHookInput(text).ok, true);
    assert.equal(parseHookInput(Buffer.from(text)).ok, true);
  });
});

describe('parseHookInput: byte order mark', () => {
  it('ignores one leading BOM in UTF-8 bytes and in a string, with the same result', () => {
    const fromBytes = parseHookInput(Buffer.from(`${BOM}{"a":1}`, 'utf8'));
    const fromString = parseHookInput(`${BOM}{"a":1}`);
    assert.ok(fromBytes.ok && fromString.ok);
    assert.deepEqual(fromBytes.value, { a: 1 });
    assert.deepEqual(fromString.value, { a: 1 });
  });

  const misplaced: [string, string][] = [
    ['two leading BOMs', `${BOM}${BOM}{"a":1}`],
    ['a BOM after whitespace', ` ${BOM}{"a":1}`],
    ['a BOM after the object', `{"a":1}${BOM}`],
  ];
  for (const [name, text] of misplaced) {
    it(`rejects ${name} for both input types`, () => {
      assert.equal(codeOf(parseHookInput(text)), 'invalid_json');
      assert.equal(codeOf(parseHookInput(Buffer.from(text, 'utf8'))), 'invalid_json');
    });
  }

  it('counts the BOM towards the size limit for both input types', () => {
    const text = BOM + jsonOfSize(MAX_INPUT_BYTES - 2); // the BOM is 3 UTF-8 bytes
    assert.equal(Buffer.byteLength(text), MAX_INPUT_BYTES + 1);
    assert.equal(codeOf(parseHookInput(text)), 'input_too_large');
    assert.equal(codeOf(parseHookInput(Buffer.from(text, 'utf8'))), 'input_too_large');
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
      parse.mock.restore();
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
});

describe('parseHookInput: deep nesting', () => {
  it('parses valid nesting at the largest depth that fits in 1 MiB', () => {
    const text = nestedArrays(MAX_NESTING);
    assert.equal(Buffer.byteLength(text), MAX_INPUT_BYTES);
    for (const input of [text, Buffer.from(text)]) {
      const result = parseHookInput(input, UNIQUE);
      assert.ok(result.ok);
      let level: unknown = (result.value as { a: unknown }).a;
      let depth = 0;
      while (Array.isArray(level) && level.length > 0) {
        level = level[0];
        depth += 1;
      }
      assert.ok(Array.isArray(level) && level.length === 0);
      assert.equal(depth + 1, MAX_NESTING);
    }
  });

  it('rejects unbalanced deep nesting as invalid JSON', () => {
    assert.equal(codeOf(parseHookInput(nestedArrays(MAX_NESTING).slice(0, -2))), 'invalid_json');
  });

  it('rejects deep nesting over 1 MiB as too large', () => {
    assert.equal(codeOf(parseHookInput(nestedArrays(MAX_NESTING + 1))), 'input_too_large');
  });
});

describe('parseHookInput: duplicate top-level keys', () => {
  function duplicateOf(text: string): string | undefined {
    const result = parseHookInput(text, UNIQUE);
    assert.equal(result.ok, false);
    assert.equal(result.ok ? undefined : result.error.code, 'duplicate_key');
    return result.ok ? undefined : result.error.key;
  }

  const rejected: [string, string, string][] = [
    ['session_id twice', '{"session_id":"a","session_id":"b"}', 'session_id'],
    ['hook_event_name twice', '{"hook_event_name":"Stop","x":1,"hook_event_name":"Stop"}', 'hook_event_name'],
    ['an escaped spelling', '{"session_id":"a","session\\u005fid":"b"}', 'session_id'],
    ['whitespace around the colon', '{ "session_id" : 1 ,\n\t"session_id"\r\n: 2 }', 'session_id'],
    ['values that are objects', '{"session_id":{"x":[1]},"session_id":[{}]}', 'session_id'],
    ['strings with escaped quotes and backslashes', '{"p":"\\\\","session_id":"\\"","q":"\\\\\\"","session_id":1}', 'session_id'],
    ['three occurrences', '{"session_id":1,"session_id":2,"session_id":3}', 'session_id'],
  ];
  for (const [name, text, key] of rejected) {
    it(`rejects ${name}`, () => {
      assert.equal(duplicateOf(text), key);
    });
  }

  const accepted: [string, string][] = [
    ['each key once', '{"session_id":"a","hook_event_name":"Stop"}'],
    ['duplicates of other keys', '{"x":1,"x":2,"session_id":"a"}'],
    ['duplicates inside a nested object', '{"a":{"session_id":1,"session_id":2},"session_id":"x"}'],
    ['duplicates inside an array', '{"a":[{"session_id":1},{"session_id":2}],"session_id":"x"}'],
    ['the key name inside a string value', '{"p":"\\"session_id\\":1,","session_id":"x"}'],
    ['brackets inside string values', '{"p":"{{[[","session_id":1,"q":"]]}}","r":"\\"{"}'],
    ['the key name as a value', '{"x":"session_id","session_id":1,"y":["session_id"]}'],
    ['a key that only starts like an allow-listed key', '{"session_id":1,"session_id_2":2,"session":3}'],
  ];
  for (const [name, text] of accepted) {
    it(`accepts ${name}`, () => {
      assert.equal(parseHookInput(text, UNIQUE).ok, true);
    });
  }

  it('finds exactly the top-level duplicates in generated objects with tricky strings', () => {
    const tricky = ['"', '\\', '{', '}', '[', ']', ':', ',', '"session_id":', '\u2028', 'é'];
    for (let i = 0; i < tricky.length; i += 1) {
      const value = { session_id: tricky.slice(0, i + 1).join(''), nested: { session_id: tricky }, list: tricky };
      const once = JSON.stringify(value);
      assert.equal(parseHookInput(once, UNIQUE).ok, true);
      const twice = `${once.slice(0, -1)},"session_id":${JSON.stringify(tricky[i])}}`;
      assert.equal(duplicateOf(twice), 'session_id');
    }
  });

  it('checks no keys when none are given', () => {
    assert.equal(parseHookInput('{"session_id":"a","session_id":"b"}').ok, true);
  });

  it('handles 1 MiB with many top-level keys', () => {
    const entries = Array.from({ length: 90_000 }, (_, i) => `"k${i}":0`);
    const text = `{${entries.join(',')},"session_id":1,"session_id":2}`;
    const bytes = Buffer.byteLength(text);
    assert.ok(bytes <= MAX_INPUT_BYTES && bytes > 0.9 * MAX_INPUT_BYTES);
    assert.equal(duplicateOf(text), 'session_id');
  });
});

describe('parseHookInput: internal failures', () => {
  it('returns invalid_input, without the exception message, when an internal call throws', () => {
    const byteLength = mock.method(Buffer, 'byteLength', () => {
      throw new Error(`injected failure ${INJECTED_FAILURE_MARKER}`);
    });
    try {
      const result = parseHookInput('{"a":1}');
      assert.deepEqual(result, { ok: false, error: { code: 'invalid_input' } });
      assertExcludes(result, [INJECTED_FAILURE_MARKER]);
      assert.equal(byteLength.mock.callCount(), 1);
    } finally {
      byteLength.mock.restore();
    }
  });

  it('returns invalid_input for an input whose inspection throws', () => {
    const result = parseHookInput(throwingProxy());
    assert.deepEqual(result, { ok: false, error: { code: 'invalid_input' } });
    assertExcludes(result, [INJECTED_FAILURE_MARKER]);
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
      `{"${MARKER}":1,"session_id":1,"session_id":"${MARKER}"}`,
    ];
    assertNoOutput(() => {
      for (const input of inputs) {
        const result = parseHookInput(input, UNIQUE);
        assert.equal(result.ok, false);
        assertExcludes(result, [MARKER]);
      }
    });
  });
});
