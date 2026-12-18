/**
 * Bounded parsing of raw hook input.
 *
 * The size limit is checked before any decoding or JSON parsing. Errors carry a fixed code only;
 * the input and parser messages (which can quote input) are discarded. Nothing is logged.
 */

/** Maximum accepted raw hook input: 1 MiB of UTF-8. */
export const MAX_INPUT_BYTES = 1024 * 1024;

export type ParseErrorCode =
  | 'invalid_input'
  | 'input_too_large'
  | 'invalid_encoding'
  | 'invalid_json'
  | 'not_an_object';

export type ParseResult =
  | { readonly ok: true; readonly value: object }
  | { readonly ok: false; readonly error: { readonly code: ParseErrorCode } };

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Parses raw hook input (UTF-8 bytes or a string) into a JSON object. Never throws. */
export function parseHookInput(input: unknown): ParseResult {
  try {
    return parse(input);
  } catch {
    return fail('invalid_input');
  }
}

function parse(input: unknown): ParseResult {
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
    text = input;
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
  return { ok: true, value };
}

function fail(code: ParseErrorCode): ParseResult {
  return { ok: false, error: { code } };
}
