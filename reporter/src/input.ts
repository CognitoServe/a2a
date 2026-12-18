/**
 * Bounded parsing of raw hook input.
 *
 * The size limit is checked before any decoding or JSON parsing. Errors carry a fixed code only (and, for a
 * duplicate key, one caller-supplied key name); the input and parser messages (which can quote input) are
 * discarded. Nothing is logged.
 */

/** Maximum accepted raw hook input: 1 MiB of UTF-8, counted before any byte order mark is removed. */
export const MAX_INPUT_BYTES = 1024 * 1024;

export type ParseErrorCode =
  | 'invalid_input'
  | 'input_too_large'
  | 'invalid_encoding'
  | 'invalid_json'
  | 'not_an_object'
  | 'duplicate_key';

export type ParseResult<K extends string = string> =
  | { readonly ok: true; readonly value: object }
  | { readonly ok: false; readonly error: { readonly code: ParseErrorCode; readonly key?: K } };

const BYTE_ORDER_MARK = '\uFEFF';

// `ignoreBOM: false` (the default, stated explicitly) removes exactly one leading byte order mark.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

/**
 * Parses raw hook input (UTF-8 bytes or a string) into a JSON object. Never throws.
 *
 * One leading byte order mark is ignored for both input types (RFC 8259 §8.1); any further one is invalid
 * JSON. If `uniqueKeys` is given, the input is rejected when any of those keys occurs more than once at the
 * top level of the object, because `JSON.parse` would silently keep only the last value.
 */
export function parseHookInput<K extends string>(input: unknown, uniqueKeys: readonly K[] = []): ParseResult<K> {
  try {
    return parse(input, uniqueKeys);
  } catch {
    return fail('invalid_input');
  }
}

function parse<K extends string>(input: unknown, uniqueKeys: readonly K[]): ParseResult<K> {
  let text: string;
  if (input instanceof Uint8Array) {
    if (input.byteLength > MAX_INPUT_BYTES) {
      return fail('input_too_large');
    }
    try {
      text = utf8.decode(input);
    } catch {
      return fail('invalid_encoding');
    }
  } else if (typeof input === 'string') {
    // Every UTF-16 code unit needs at least one UTF-8 byte, so the length check is a cheap lower bound.
    if (input.length > MAX_INPUT_BYTES || Buffer.byteLength(input, 'utf8') > MAX_INPUT_BYTES) {
      return fail('input_too_large');
    }
    text = input.startsWith(BYTE_ORDER_MARK) ? input.slice(1) : input;
  } else {
    return fail('invalid_input');
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return fail('invalid_json');
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail('not_an_object');
  }

  const duplicate = findDuplicateTopLevelKey(text, uniqueKeys);
  if (duplicate !== undefined) {
    return { ok: false, error: { code: 'duplicate_key', key: duplicate } };
  }
  return { ok: true, value };
}

const QUOTE = 0x22; // "
const BACKSLASH = 0x5c; // \
const COLON = 0x3a; // :
const OPEN_OBJECT = 0x7b; // {
const CLOSE_OBJECT = 0x7d; // }
const OPEN_ARRAY = 0x5b; // [
const CLOSE_ARRAY = 0x5d; // ]

/**
 * Returns the first of `keys` that occurs more than once as a key of the top-level object, if any.
 *
 * Precondition: `JSON.parse` has accepted `text` and its value is an object. Under that precondition a
 * linear scan is enough: string tokens are skipped as a whole (honouring backslash escapes), so brackets
 * inside strings are not counted; nesting depth is tracked with brackets; and at depth 1 a string token
 * followed by a colon is a key. Key tokens containing escapes are decoded with `JSON.parse`, so an escaped
 * spelling of a key counts as that key. Runs in time linear in the input length.
 */
function findDuplicateTopLevelKey<K extends string>(text: string, keys: readonly K[]): K | undefined {
  if (keys.length === 0) {
    return undefined;
  }
  const seen = new Set<string>();
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charCodeAt(i);
    if (char === QUOTE) {
      const start = i;
      i += 1;
      while (i < text.length && text.charCodeAt(i) !== QUOTE) {
        i += text.charCodeAt(i) === BACKSLASH ? 2 : 1;
      }
      if (depth === 1 && nextNonWhitespace(text, i + 1) === COLON) {
        const token = text.slice(start, i + 1);
        const key = token.includes('\\') ? (JSON.parse(token) as string) : token.slice(1, -1);
        const match = keys.find((candidate) => candidate === key);
        if (match !== undefined) {
          if (seen.has(match)) {
            return match;
          }
          seen.add(match);
        }
      }
    } else if (char === OPEN_OBJECT || char === OPEN_ARRAY) {
      depth += 1;
    } else if (char === CLOSE_OBJECT || char === CLOSE_ARRAY) {
      depth -= 1;
    }
  }
  return undefined;
}

/** Returns the character code of the first non-whitespace character at or after `index` (JSON whitespace). */
function nextNonWhitespace(text: string, index: number): number {
  let i = index;
  while (i < text.length) {
    const char = text.charCodeAt(i);
    if (char !== 0x20 && char !== 0x09 && char !== 0x0a && char !== 0x0d) {
      return char;
    }
    i += 1;
  }
  return -1;
}

function fail(code: ParseErrorCode): { readonly ok: false; readonly error: { readonly code: ParseErrorCode } } {
  return { ok: false, error: { code } };
}
