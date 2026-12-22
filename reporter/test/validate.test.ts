import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { EVENT_FIELDS, EVENT_TYPES, type EventField } from '../src/event.js';
import { validateEvent, type ValidationResult } from '../src/validate.js';

const VALID = Object.freeze({
  schema_version: 1,
  event_id: '3f1c2a4e-9b7d-4c1e-8a2b-6d5e4f3a2b1c',
  provider: 'claude-code',
  session_ref: 'ce136df0d4a1b2c3e4f5061728394a5b6c7d8e9f00112233445566778899aabb',
  event_type: 'session_start',
  observed_at: '2026-12-18T13:50:13.413Z',
});

function withField(field: string, value: unknown): Record<string, unknown> {
  return { ...VALID, [field]: value };
}

function without(field: EventField): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...VALID };
  delete copy[field];
  return copy;
}

function errorsOf(result: ValidationResult): unknown {
  assert.equal(result.ok, false);
  return result.ok ? undefined : result.errors;
}

describe('valid events', () => {
  for (const eventType of EVENT_TYPES) {
    it(`accepts event_type ${eventType}`, () => {
      const input = withField('event_type', eventType);
      const result = validateEvent(input);
      assert.equal(result.ok, true);
      assert.deepEqual(result.ok && result.event, input);
    });
  }

  it('returns a new frozen object with exactly the schema fields', () => {
    const input = { ...VALID };
    const result = validateEvent(input);
    assert.ok(result.ok);
    assert.notEqual(result.event, input);
    assert.ok(Object.isFrozen(result.event));
    assert.deepEqual(Object.keys(result.event), [...EVENT_FIELDS]);
  });

  it('accepts an object with a null prototype', () => {
    const input = Object.assign(Object.create(null) as object, VALID);
    assert.equal(validateEvent(input).ok, true);
  });

  it('accepts a valid event parsed from JSON', () => {
    assert.equal(validateEvent(JSON.parse(JSON.stringify(VALID))).ok, true);
  });
});

describe('missing fields', () => {
  for (const field of EVENT_FIELDS) {
    it(`rejects a missing ${field}`, () => {
      assert.deepEqual(errorsOf(validateEvent(without(field))), [{ code: 'missing_field', field }]);
    });
  }

  it('reports every field of an empty object as missing', () => {
    assert.deepEqual(
      errorsOf(validateEvent({})),
      EVENT_FIELDS.map((field) => ({ code: 'missing_field', field })),
    );
  });

  it('treats a field set to undefined as an invalid value, not a valid event', () => {
    assert.deepEqual(errorsOf(validateEvent(withField('provider', undefined))), [
      { code: 'invalid_value', field: 'provider' },
    ]);
  });
});

describe('invalid inputs', () => {
  const nonObjects: [string, unknown][] = [
    ['undefined', undefined],
    ['null', null],
    ['a string', JSON.stringify(VALID)],
    ['a number', 1],
    ['a boolean', true],
    ['an array', [VALID]],
    ['a Date', new Date()],
    ['a Map', new Map(Object.entries(VALID))],
    ['a class instance', new (class Event {})()],
  ];
  for (const [name, input] of nonObjects) {
    it(`rejects ${name}`, () => {
      assert.deepEqual(errorsOf(validateEvent(input)), [{ code: 'invalid_input' }]);
    });
  }

  it('rejects a Proxy whose traps throw, without throwing', () => {
    const hostile = new Proxy(
      { ...VALID },
      {
        ownKeys() {
          throw new Error('trap');
        },
      },
    );
    assert.deepEqual(errorsOf(validateEvent(hostile)), [{ code: 'invalid_input' }]);
  });
});

describe('invalid field types and values', () => {
  const cases: [EventField, unknown][] = [
    ['schema_version', 3],
    ['schema_version', 0],
    ['schema_version', '1'],
    ['schema_version', 1.5],
    ['schema_version', null],
    ['event_id', 42],
    ['event_id', ''],
    ['event_id', 'not-a-uuid'],
    ['event_id', '3F1C2A4E-9B7D-4C1E-8A2B-6D5E4F3A2B1C'], // uppercase
    ['event_id', '3f1c2a4e-9b7d-1c1e-8a2b-6d5e4f3a2b1c'], // version 1
    ['event_id', ` ${VALID.event_id}`],
    ['provider', 'openai-codex'],
    ['provider', 'Claude Code'],
    ['provider', 1],
    ['provider', null],
    ['session_ref', 'ce136df0'], // too short
    ['session_ref', '9f2b1c4e-5d6a-4b7c-8e9f-0a1b2c3d4e5f'], // raw provider session ID (UUID)
    ['session_ref', '9f2b1c4e5d6a4b7c8e9f0a1b2c3d4e5f'], // 32 hex characters
    ['session_ref', VALID.session_ref.toUpperCase()],
    ['session_ref', `${VALID.session_ref}0`], // 65 characters
    ['session_ref', 123],
    ['event_type', 7],
    ['event_type', null],
    ['event_type', ['session_start']],
    ['observed_at', '2026-12-18T13:50:13Z'], // no milliseconds
    ['observed_at', '2026-12-18T13:50:13.413+05:00'], // not UTC
    ['observed_at', '2026-12-18 13:50:13.413Z'],
    ['observed_at', '2026-02-30T00:00:00.000Z'], // impossible date
    ['observed_at', '2026-12-18T24:00:00.000Z'],
    ['observed_at', 1766065813413], // epoch milliseconds
    ['observed_at', ''],
  ];
  for (const [field, value] of cases) {
    it(`rejects ${field} = ${JSON.stringify(value)}`, () => {
      assert.deepEqual(errorsOf(validateEvent(withField(field, value))), [{ code: 'invalid_value', field }]);
    });
  }

  it('reports all invalid fields together', () => {
    const input = { ...VALID, schema_version: 'x', provider: 'x', observed_at: 'x' };
    assert.deepEqual(errorsOf(validateEvent(input)), [
      { code: 'invalid_value', field: 'schema_version' },
      { code: 'invalid_value', field: 'provider' },
      { code: 'invalid_value', field: 'observed_at' },
    ]);
  });

  it('rejects an accessor property without invoking it', () => {
    let calls = 0;
    const input: Record<string, unknown> = { ...VALID };
    Object.defineProperty(input, 'event_id', {
      enumerable: true,
      get() {
        calls += 1;
        return VALID.event_id;
      },
    });
    assert.deepEqual(errorsOf(validateEvent(input)), [{ code: 'invalid_value', field: 'event_id' }]);
    assert.equal(calls, 0);
  });
});

describe('unsupported event types', () => {
  const unsupported = [
    'SessionStart',
    'Stop',
    'Notification',
    'subagent_stop',
    'SESSION_START',
    '',
    'toString',
    'StopFailure',
    'PostToolUseFailure',
    'PermissionRequest',
    'permission_denied',
    'tool_failure',
    'agent_failure',
    'TOOL_USE_FAILURE',
  ];
  for (const eventType of unsupported) {
    it(`rejects event_type ${JSON.stringify(eventType)}`, () => {
      assert.deepEqual(errorsOf(validateEvent(withField('event_type', eventType))), [
        { code: 'unsupported_event_type', field: 'event_type' },
      ]);
    });
  }
});

describe('unexpected fields', () => {
  const forbidden = [
    'prompt',
    'transcript_path',
    'cwd',
    'tool_name',
    'tool_input',
    'tool_response',
    'session_id',
    'hook_event_name',
    'payload',
    'extra',
  ];
  for (const field of forbidden) {
    it(`rejects an event with an extra ${field} field`, () => {
      assert.deepEqual(errorsOf(validateEvent(withField(field, 'x'))), [{ code: 'unknown_field' }]);
    });
  }

  it('rejects an own __proto__ key from JSON input', () => {
    const input: unknown = JSON.parse(`{"__proto__":{"x":1},${JSON.stringify(VALID).slice(1)}`);
    assert.deepEqual(errorsOf(validateEvent(input)), [{ code: 'unknown_field' }]);
  });

  it('rejects a symbol key', () => {
    const input = { ...VALID, [Symbol('extra')]: 'x' };
    assert.deepEqual(errorsOf(validateEvent(input)), [{ code: 'unknown_field' }]);
  });

  it('rejects a non-enumerable extra field', () => {
    const input = { ...VALID };
    Object.defineProperty(input, 'prompt', { value: 'x', enumerable: false });
    assert.deepEqual(errorsOf(validateEvent(input)), [{ code: 'unknown_field' }]);
  });

  it('rejects an object whose prototype carries extra fields', () => {
    const input = Object.assign(Object.create({ prompt: 'x' }) as object, VALID);
    assert.deepEqual(errorsOf(validateEvent(input)), [{ code: 'invalid_input' }]);
  });
});

describe('privacy of validation output', () => {
  const MARKER = 'SENSITIVE-MARKER-7f3a';

  const sensitiveInputs: [string, unknown][] = [
    ['in every field', Object.fromEntries(EVENT_FIELDS.map((field) => [field, MARKER]))],
    ['as an unknown field name', withField(MARKER, 'x')],
    ['as an unknown field value', withField('prompt', MARKER)],
    ['as an unsupported event type', withField('event_type', MARKER)],
    ['as a session_ref', withField('session_ref', MARKER)],
    ['as a non-object input', MARKER],
  ];
  for (const [name, input] of sensitiveInputs) {
    it(`does not echo input values ${name}`, () => {
      const result = validateEvent(input);
      assert.equal(result.ok, false);
      assert.ok(!JSON.stringify(result).includes(MARKER));
    });
  }

  it('writes nothing to the console, stdout or stderr', () => {
    const targets = [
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
      for (const [, input] of sensitiveInputs) {
        validateEvent(input);
      }
      validateEvent(VALID);
      validateEvent(null);
    } finally {
      mock.restoreAll();
    }
    for (const target of targets) {
      assert.equal(target.mock.callCount(), 0);
    }
  });
});

describe('schema field set', () => {
  it('is exactly the six approved fields', () => {
    assert.deepEqual(
      [...EVENT_FIELDS],
      ['schema_version', 'event_id', 'provider', 'session_ref', 'event_type', 'observed_at'],
    );
  });

  it('has exactly the ten normalized event types', () => {
    assert.deepEqual(
      [...EVENT_TYPES],
      [
        'session_start',
        'prompt_submit',
        'tool_use_start',
        'tool_use_end',
        'agent_stop',
        'session_end',
        'tool_use_failure',
        'permission_request',
        'agent_turn_failure',
        'agent_exit',
      ],
    );
    assert.equal(new Set(EVENT_TYPES).size, 10);
  });
});

describe('activity category (Level 1, D-045)', () => {
  it('accepts a known category on tool and permission events only, and keeps it', () => {
    for (const event_type of ['tool_use_start', 'tool_use_end', 'tool_use_failure', 'permission_request']) {
      const result = validateEvent({ ...VALID, event_type, activity: 'edit' });
      assert.equal(result.ok, true, event_type);
      assert.equal(result.ok ? result.event.activity : undefined, 'edit');
    }
    const plain = validateEvent({ ...VALID, event_type: 'tool_use_start' });
    assert.equal(plain.ok && !('activity' in plain.event), true);
  });

  it('rejects an unknown category, a tool name, or a category on another event type', () => {
    for (const [event_type, activity] of [
      ['tool_use_start', 'Bash'],
      ['tool_use_start', 'testing'],
      ['tool_use_start', ''],
      ['tool_use_start', 1],
      ['tool_use_start', null],
      ['session_start', 'read'],
      ['prompt_submit', 'command'],
    ] as const) {
      assert.deepEqual(errorsOf(validateEvent({ ...VALID, event_type, activity })), [{ code: 'invalid_value', field: 'activity' }], `${event_type} ${String(activity)}`);
    }
  });
});
