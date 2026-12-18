/**
 * Runtime validation for normalized events.
 *
 * Privacy rules:
 * - Never logs or prints anything.
 * - Errors carry only a fixed code and, where relevant, a known schema field name. They never contain
 *   input values or the names of unexpected fields, because both are input-derived and may be sensitive.
 * - Accessor properties are never invoked; only own data properties are read.
 * - On success a new frozen object holding exactly the schema fields is returned, not the input.
 */

import {
  EVENT_FIELDS,
  EVENT_TYPES,
  PROVIDERS,
  SCHEMA_VERSION,
  type EventField,
  type EventType,
  type NormalizedEvent,
  type Provider,
} from './event.js';

export type ValidationErrorCode =
  | 'invalid_input'
  | 'missing_field'
  | 'invalid_value'
  | 'unsupported_event_type'
  | 'unknown_field';

export interface ValidationError {
  readonly code: ValidationErrorCode;
  /** Present for field-specific errors; always one of the schema's own field names. */
  readonly field?: EventField;
}

export type ValidationResult =
  | { readonly ok: true; readonly event: NormalizedEvent }
  | { readonly ok: false; readonly errors: readonly ValidationError[] };

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SESSION_REF = /^[0-9a-f]{64}$/;
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const ALLOWED_FIELDS: ReadonlySet<string> = new Set(EVENT_FIELDS);

/** Validates untrusted input against the normalized event schema. Never throws. */
export function validateEvent(input: unknown): ValidationResult {
  try {
    return validate(input);
  } catch {
    // For example a Proxy whose traps throw. Details are discarded on purpose.
    return { ok: false, errors: [{ code: 'invalid_input' }] };
  }
}

function validate(input: unknown): ValidationResult {
  if (!isPlainObject(input)) {
    return { ok: false, errors: [{ code: 'invalid_input' }] };
  }

  const errors: ValidationError[] = [];

  if (Reflect.ownKeys(input).some((key) => typeof key !== 'string' || !ALLOWED_FIELDS.has(key))) {
    errors.push({ code: 'unknown_field' });
  }

  const values = new Map<EventField, unknown>();
  for (const field of EVENT_FIELDS) {
    const descriptor = Object.getOwnPropertyDescriptor(input, field);
    if (descriptor === undefined) {
      errors.push({ code: 'missing_field', field });
    } else if (!('value' in descriptor)) {
      errors.push({ code: 'invalid_value', field }); // accessor property: not read
    } else {
      values.set(field, descriptor.value);
    }
  }

  const schemaVersion = values.get('schema_version');
  if (values.has('schema_version') && schemaVersion !== SCHEMA_VERSION) {
    errors.push({ code: 'invalid_value', field: 'schema_version' });
  }

  const eventId = values.get('event_id');
  if (values.has('event_id') && !matches(eventId, UUID_V4)) {
    errors.push({ code: 'invalid_value', field: 'event_id' });
  }

  const provider = values.get('provider');
  if (values.has('provider') && !isProvider(provider)) {
    errors.push({ code: 'invalid_value', field: 'provider' });
  }

  const sessionRef = values.get('session_ref');
  if (values.has('session_ref') && !matches(sessionRef, SESSION_REF)) {
    errors.push({ code: 'invalid_value', field: 'session_ref' });
  }

  const eventType = values.get('event_type');
  if (values.has('event_type')) {
    if (typeof eventType !== 'string') {
      errors.push({ code: 'invalid_value', field: 'event_type' });
    } else if (!isEventType(eventType)) {
      errors.push({ code: 'unsupported_event_type', field: 'event_type' });
    }
  }

  const observedAt = values.get('observed_at');
  if (values.has('observed_at') && !isUtcTimestamp(observedAt)) {
    errors.push({ code: 'invalid_value', field: 'observed_at' });
  }

  if (
    errors.length > 0 ||
    typeof eventId !== 'string' ||
    !isProvider(provider) ||
    typeof sessionRef !== 'string' ||
    !isEventType(eventType) ||
    typeof observedAt !== 'string'
  ) {
    return { ok: false, errors };
  }

  const event: NormalizedEvent = Object.freeze({
    schema_version: SCHEMA_VERSION,
    event_id: eventId,
    provider,
    session_ref: sessionRef,
    event_type: eventType,
    observed_at: observedAt,
  });
  return { ok: true, event };
}

function isPlainObject(value: unknown): value is object {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function isProvider(value: unknown): value is Provider {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);
}

function isEventType(value: unknown): value is EventType {
  return typeof value === 'string' && (EVENT_TYPES as readonly string[]).includes(value);
}

/** Accepts only real UTC instants in the exact form produced by `Date.prototype.toISOString`. */
function isUtcTimestamp(value: unknown): value is string {
  if (!matches(value, UTC_TIMESTAMP)) {
    return false;
  }
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString() === value;
}
