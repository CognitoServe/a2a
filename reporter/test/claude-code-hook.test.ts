import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MAX_INPUT_BYTES } from '../src/input.js';
import {
  extractClaudeCodeMetadata,
  normalizeClaudeCodeHookInput,
  type HookResult,
} from '../src/providers/claude-code-hook.js';
import { generateSessionKeyMaterial, importSessionKey } from '../src/session-key.js';
import { deriveSessionRef } from '../src/session-ref.js';
import { validateEvent } from '../src/validate.js';
import {
  INJECTED_FAILURE_MARKER,
  TEST_KEY_MATERIAL,
  assertExcludes,
  assertNoOutput,
  throwingProxy,
  withFailingCrypto,
} from './helpers.js';

const SESSION_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
/** HMAC-SHA256 known answer for TEST_KEY_MATERIAL and SESSION_ID (see session-ref.test.ts). */
const SESSION_ID_REF = 'cfe9cad87908109e65f311c1b9f7a5fbff39ea050e0c99023c5a9b6e73bf8a4c';
const NOW = new Date('2026-12-18T13:50:13.413Z');

function importKey(material: Uint8Array = TEST_KEY_MATERIAL) {
  const imported = importSessionKey(material);
  assert.ok(imported.ok);
  return imported.key;
}
const KEY = importKey();

// Synthetic credentials, assembled at runtime so no literal resembles a real secret.
const SYNTHETIC = 'SYNTHETICx0x0';
const SECRETS = {
  anthropicKey: ['sk', 'ant', 'api03', SYNTHETIC, 'AAAA'].join('-'),
  openaiKey: ['sk', 'proj', SYNTHETIC, 'BBBB'].join('-'),
  githubToken: `ghp_${SYNTHETIC}CCCCCCCCCCCCCCCCCCCCCC`,
  awsKeyId: `AKIA${SYNTHETIC}DD`,
  password: `hunter2-${SYNTHETIC}-pw`,
  bearer: `Bearer eyJ${SYNTHETIC}.eyJzdWIi.sig`,
  connection: `postgres://admin:${SYNTHETIC}pw@db.internal:5432/prod`,
  privateKey: `-----BEGIN PRIVATE KEY-----${SYNTHETIC}-----END PRIVATE KEY-----`,
};
const SENSITIVE_MARKERS = [
  ...Object.values(SECRETS),
  SYNTHETIC,
  SESSION_ID,
  SESSION_ID.replaceAll('-', ''),
  'C:/Users/someone',
  'secret-project',
  'Summarize the quarterly numbers',
];

/** Realistic hook payloads, including fields the reporter must discard. */
function payload(hookEventName: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const common = {
    session_id: SESSION_ID,
    transcript_path: 'C:/Users/someone/.claude/projects/secret-project/transcript.jsonl',
    cwd: 'C:/Users/someone/work/secret-project',
    permission_mode: 'default',
    hook_event_name: hookEventName,
  };
  const specific: Record<string, Record<string, unknown>> = {
    SessionStart: { source: 'startup' },
    UserPromptSubmit: { prompt: `Summarize the quarterly numbers. My key is ${SECRETS.anthropicKey}` },
    PreToolUse: {
      tool_name: 'Bash',
      tool_input: { command: `curl -H "Authorization: ${SECRETS.bearer}" https://api.example.com` },
    },
    PostToolUse: {
      tool_name: 'Read',
      tool_input: { file_path: 'C:/Users/someone/work/secret-project/.env' },
      tool_response: { file: { content: `OPENAI_API_KEY=${SECRETS.openaiKey}\nDB_PASSWORD=${SECRETS.password}` } },
    },
    Stop: { stop_hook_active: false },
    SessionEnd: { reason: 'other' },
    PostToolUseFailure: {
      tool_name: 'Bash',
      tool_input: { command: `psql ${SECRETS.connection}` },
      tool_use_id: 'toolu_01SYNTHETIC',
      error: `Exit code 2\nFATAL: password authentication failed for ${SECRETS.connection}`,
      is_interrupt: false,
      duration_ms: 4187,
    },
    PermissionRequest: {
      tool_name: 'Write',
      tool_input: { file_path: 'C:/Users/someone/work/secret-project/.env', content: `TOKEN=${SECRETS.githubToken}` },
      permission_suggestions: [
        { type: 'addRules', rules: [{ toolName: 'Write', ruleContent: SECRETS.awsKeyId }], behavior: 'allow' },
      ],
    },
    StopFailure: {
      error: 'rate_limit',
      error_details: `429 Too Many Requests for key ${SECRETS.anthropicKey}`,
      last_assistant_message: `API Error: Rate limit reached (${SECRETS.privateKey})`,
    },
  };
  return { ...common, ...specific[hookEventName], ...extra };
}

function normalize(input: unknown, key: unknown = KEY): HookResult {
  return normalizeClaudeCodeHookInput(input, key, NOW);
}

function errorOf(result: HookResult) {
  assert.equal(result.ok, false);
  assert.ok(!('event' in result), 'a failed result must not carry an event');
  return result.ok ? undefined : result.error;
}

const EXPECTED_TYPES: [string, string][] = [
  ['SessionStart', 'session_start'],
  ['UserPromptSubmit', 'prompt_submit'],
  ['PreToolUse', 'tool_use_start'],
  ['PostToolUse', 'tool_use_end'],
  ['Stop', 'agent_stop'],
  ['SessionEnd', 'session_end'],
  ['PostToolUseFailure', 'tool_use_failure'],
  ['PermissionRequest', 'permission_request'],
  ['StopFailure', 'agent_turn_failure'],
];

/** Hook events added in Stage 1.3 (EXP-1.3). */
const STAGE_1_3_EVENTS = ['PostToolUseFailure', 'PermissionRequest', 'StopFailure'];

describe('valid hook payloads', () => {
  const expectedRef = deriveSessionRef(KEY, 'claude-code', SESSION_ID);
  assert.ok(expectedRef.ok);

  for (const [hookEventName, eventType] of EXPECTED_TYPES) {
    it(`normalizes ${hookEventName} to ${eventType}`, () => {
      const result = normalize(JSON.stringify(payload(hookEventName)));
      assert.ok(result.ok);
      const tool = ['tool_use_start', 'tool_use_end', 'tool_use_failure', 'permission_request'].includes(eventType);
      assert.deepEqual(Object.keys(result.event), ['schema_version', 'event_id', 'provider', 'session_ref', 'event_type', 'observed_at', ...(tool ? ['activity'] : [])]);
      if (tool) assert.equal(result.event.activity, { PreToolUse: 'command', PostToolUse: 'read', PostToolUseFailure: 'command', PermissionRequest: 'create' }[hookEventName]);
      assert.equal(result.event.schema_version, 1);
      assert.equal(result.event.provider, 'claude-code');
      assert.equal(result.event.event_type, eventType);
      assert.equal(result.event.session_ref, expectedRef.sessionRef);
      assert.equal(result.event.observed_at, NOW.toISOString());
      assert.equal(validateEvent(result.event).ok, true);
      assert.ok(Object.isFrozen(result.event));
    });
  }

  it('accepts UTF-8 bytes as input', () => {
    assert.equal(normalize(Buffer.from(JSON.stringify(payload('Stop')))).ok, true);
  });

  it('accepts a string that starts with a byte order mark', () => {
    assert.equal(normalize(`\uFEFF${JSON.stringify(payload('Stop'))}`).ok, true);
  });

  it('uses the current time when no time is given', () => {
    const before = Date.now();
    const result = normalizeClaudeCodeHookInput(JSON.stringify(payload('Stop')), KEY);
    const after = Date.now();
    assert.ok(result.ok);
    const observed = Date.parse(result.event.observed_at);
    assert.ok(observed >= before && observed <= after);
  });
});

describe('session references', () => {
  it('are stable across events of one session with the same key', () => {
    const refs = new Set(
      EXPECTED_TYPES.map(([name]) => {
        const result = normalize(JSON.stringify(payload(name)));
        assert.ok(result.ok);
        return result.event.session_ref;
      }),
    );
    assert.equal(refs.size, 1);
  });

  it('differ when a different key is used', () => {
    const input = JSON.stringify(payload('Stop'));
    const first = normalize(input, KEY);
    const second = normalize(input, importKey(generateSessionKeyMaterial()));
    assert.ok(first.ok && second.ok);
    assert.notEqual(first.event.session_ref, second.event.session_ref);
  });

  it('are the same for lowercase, uppercase and mixed-case spellings of one session ID', () => {
    const mixed = [...SESSION_ID].map((c, i) => (i % 2 === 0 ? c.toUpperCase() : c)).join('');
    for (const spelling of [SESSION_ID, SESSION_ID.toUpperCase(), mixed]) {
      const result = normalize(JSON.stringify(payload('Stop', { session_id: spelling })));
      assert.ok(result.ok);
      assert.equal(result.event.session_ref, SESSION_ID_REF);
    }
  });

  it('differ for different sessions with the same key', () => {
    const first = normalize(JSON.stringify(payload('Stop')));
    const second = normalize(JSON.stringify(payload('Stop', { session_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7' })));
    assert.ok(first.ok && second.ok);
    assert.notEqual(first.event.session_ref, second.event.session_ref);
  });
});

describe('event IDs', () => {
  it('are unique RFC 9562 version 4 UUIDs', () => {
    const input = JSON.stringify(payload('PreToolUse'));
    const ids = new Set<string>();
    for (let i = 0; i < 10_000; i += 1) {
      const result = normalize(input);
      assert.ok(result.ok);
      assert.match(result.event.event_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      ids.add(result.event.event_id);
    }
    assert.equal(ids.size, 10_000);
  });
});

describe('malformed and oversized input', () => {
  const cases: [string, unknown, string][] = [
    ['empty input', '', 'invalid_json'],
    ['truncated JSON', JSON.stringify(payload('Stop')).slice(0, -1), 'invalid_json'],
    ['a JSON array', JSON.stringify([payload('Stop')]), 'not_an_object'],
    ['JSON null', 'null', 'not_an_object'],
    ['invalid UTF-8', Buffer.from([0x7b, 0xc3, 0x28, 0x7d]), 'invalid_encoding'],
    ['a non-string, non-bytes input', payload('Stop'), 'invalid_input'],
    [
      'input over 1 MiB',
      JSON.stringify(payload('UserPromptSubmit', { prompt: 'x'.repeat(MAX_INPUT_BYTES) })),
      'input_too_large',
    ],
  ];
  for (const [name, input, code] of cases) {
    it(`rejects ${name}`, () => {
      assert.deepEqual(errorOf(normalize(input)), { code });
    });
  }
});

describe('session identifiers', () => {
  it('rejects a missing session_id', () => {
    const input = payload('Stop');
    delete input['session_id'];
    assert.deepEqual(errorOf(normalize(JSON.stringify(input))), { code: 'missing_field', field: 'session_id' });
  });

  const invalidIds: [string, unknown][] = [
    ['null', null],
    ['a number', 12345],
    ['a boolean', true],
    ['an empty string', ''],
    ['an object', { id: SESSION_ID }],
    ['an array', [SESSION_ID]],
    ['not a UUID', 'session-1'],
    ['a UUID without hyphens', SESSION_ID.replaceAll('-', '')],
    ['a UUID with surrounding whitespace', ` ${SESSION_ID} `],
    ['a UUID with a trailing newline', `${SESSION_ID}\n`],
    ['a UUID with an appended path', `${SESSION_ID}/../x`],
    ['an over-long string', 'a'.repeat(10_000)],
    ['a synthetic secret', SECRETS.githubToken],
  ];
  for (const [name, sessionId] of invalidIds) {
    it(`rejects a session_id that is ${name}`, () => {
      const result = normalize(JSON.stringify(payload('Stop', { session_id: sessionId })));
      assert.deepEqual(errorOf(result), { code: 'invalid_field', field: 'session_id' });
      assertExcludes(result, SENSITIVE_MARKERS);
    });
  }
});

describe('hook event names', () => {
  it('rejects a missing hook_event_name', () => {
    const input = payload('Stop');
    delete input['hook_event_name'];
    assert.deepEqual(errorOf(normalize(JSON.stringify(input))), { code: 'missing_field', field: 'hook_event_name' });
  });

  for (const name of [
    'Notification',
    'SubagentStop',
    'PreCompact',
    'stop',
    '',
    'toString',
    '__proto__',
    'PermissionDenied',
    'PostToolBatch',
    'stopfailure',
    'PostToolUseFailure\n',
  ]) {
    it(`rejects unsupported hook_event_name ${JSON.stringify(name)}`, () => {
      assert.deepEqual(errorOf(normalize(JSON.stringify(payload('Stop', { hook_event_name: name })))), {
        code: 'unsupported_event',
        field: 'hook_event_name',
      });
    });
  }

  for (const value of [null, 1, ['Stop'], { name: 'Stop' }]) {
    it(`rejects hook_event_name ${JSON.stringify(value)}`, () => {
      assert.deepEqual(errorOf(normalize(JSON.stringify(payload('Stop', { hook_event_name: value })))), {
        code: 'invalid_field',
        field: 'hook_event_name',
      });
    });
  }
});

describe('unknown and nested fields', () => {
  it('ignores unknown top-level fields and copies none of them', () => {
    const result = normalize(
      JSON.stringify(payload('Stop', { future_field: 'x', model: 'some-model', agent_id: 'abc', extra: [1, 2] })),
    );
    assert.ok(result.ok);
    assert.equal(Object.keys(result.event).length, 6);
  });

  it('ignores deeply nested fields', () => {
    let nested: unknown = { password: SECRETS.password };
    for (let i = 0; i < 200; i += 1) {
      nested = { level: nested };
    }
    const result = normalize(JSON.stringify(payload('PreToolUse', { tool_input: nested })));
    assert.ok(result.ok);
    assertExcludes(result, SENSITIVE_MARKERS);
  });

  it('does not read nested look-alike fields', () => {
    const input = payload('Stop');
    delete input['session_id'];
    input['meta'] = { session_id: SESSION_ID, hook_event_name: 'Stop' };
    assert.deepEqual(errorOf(normalize(JSON.stringify(input))), { code: 'missing_field', field: 'session_id' });
  });

  it('ignores a __proto__ key and does not pick up fields through it', () => {
    const text = `{"__proto__":{"session_id":"${SESSION_ID}"},"hook_event_name":"Stop"}`;
    assert.deepEqual(errorOf(normalize(text)), { code: 'missing_field', field: 'session_id' });
    assert.equal(normalize(`{"__proto__":{"x":1},${JSON.stringify(payload('Stop')).slice(1)}`).ok, true);
  });

  it('accepts valid nesting at the largest depth that fits in 1 MiB', () => {
    const prefix = `${JSON.stringify(payload('PreToolUse')).slice(0, -1)},"tool_input":`;
    const depth = Math.floor((MAX_INPUT_BYTES - prefix.length - 1) / 2);
    const text = `${prefix}${'['.repeat(depth)}${']'.repeat(depth)}}`;
    assert.ok(Buffer.byteLength(text) <= MAX_INPUT_BYTES && Buffer.byteLength(text) >= MAX_INPUT_BYTES - 2);
    const result = normalize(text);
    assert.ok(result.ok);
    assert.equal(result.event.event_type, 'tool_use_start');
  });
});

describe('duplicate allow-listed fields', () => {
  const OTHER_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const body = JSON.stringify(payload('Stop')).slice(1, -1);
  const rejected: [string, string, string][] = [
    ['two valid session IDs', `{${body},"session_id":"${OTHER_ID}"}`, 'session_id'],
    ['an invalid then a valid session ID', `{"session_id":"not-valid",${body}}`, 'session_id'],
    ['an escaped duplicate session_id', `{${body},"session\\u005fid":"${OTHER_ID}"}`, 'session_id'],
    ['two hook event names', `{"hook_event_name":"SessionStart",${body}}`, 'hook_event_name'],
  ];
  for (const [name, text, field] of rejected) {
    it(`rejects ${name} and produces no event`, () => {
      const result = normalize(text);
      assert.deepEqual(errorOf(result), { code: 'duplicate_field', field });
      assertExcludes(result, [...SENSITIVE_MARKERS, OTHER_ID]);
    });
  }

  it('accepts duplicates of other or nested fields', () => {
    const text = `{${body},"cwd":"x","cwd":"y","meta":{"session_id":"a","session_id":"b"}}`;
    assert.equal(normalize(text).ok, true);
  });
});

describe('extractClaudeCodeMetadata', () => {
  it('returns only the allow-listed metadata', () => {
    const result = extractClaudeCodeMetadata(payload('PostToolUse'));
    assert.ok(result.ok);
    assert.deepEqual(Object.keys(result.metadata).sort(), ['activity', 'hookEventName', 'sessionId']);
  });

  it('keeps only a category from the tool name, never the name (D-045)', () => {
    const cases: [unknown, string | undefined][] = [['Read', 'read'], ['Grep', 'search'], ['Edit', 'edit'], ['apply_patch', 'edit'], ['Write', 'create'], ['Bash', 'command'], ['WebFetch', 'web'], ['Task', 'delegate'], ['mcp__secret_server__leak', 'other'], ['toString', 'other'], ['__proto__', 'other'], ['', undefined], [42, undefined], ['x'.repeat(201), undefined]];
    for (const [tool_name, activity] of cases) {
      const result = normalize(JSON.stringify(payload('PreToolUse', { tool_name })));
      assert.ok(result.ok, String(tool_name));
      assert.equal(result.event.activity, activity, String(tool_name));
      assert.ok(!JSON.stringify(result.event).includes('secret_server'));
    }
    const start = normalize(JSON.stringify(payload('SessionStart', { tool_name: 'Edit' })));
    assert.ok(start.ok);
    assert.equal(start.event.activity, undefined, 'only tool and permission events carry an activity');
  });

  it('rejects accessor properties without invoking them', () => {
    let calls = 0;
    const input = payload('Stop');
    Object.defineProperty(input, 'session_id', {
      enumerable: true,
      get() {
        calls += 1;
        return SESSION_ID;
      },
    });
    assert.deepEqual(extractClaudeCodeMetadata(input), {
      ok: false,
      error: { code: 'invalid_field', field: 'session_id' },
    });
    assert.equal(calls, 0);
  });

  it('rejects non-object payloads', () => {
    for (const value of [null, undefined, 'x', 1, []]) {
      assert.deepEqual(extractClaudeCodeMetadata(value), { ok: false, error: { code: 'not_an_object' } });
    }
  });
});

describe('invalid cryptographic keys', () => {
  const invalidKeys: [string, unknown][] = [
    ['undefined', undefined],
    ['null', null],
    ['raw bytes', TEST_KEY_MATERIAL],
    ['a hex string', TEST_KEY_MATERIAL.toString('hex')],
    ['an object', { key: TEST_KEY_MATERIAL }],
  ];
  for (const [name, key] of invalidKeys) {
    it(`produces no event with ${name} as key`, () => {
      // Called directly: the `normalize` helper's default parameter would replace `undefined`.
      const result = normalizeClaudeCodeHookInput(JSON.stringify(payload('Stop')), key, NOW);
      assert.deepEqual(errorOf(result), { code: 'invalid_key' });
    });
  }
});

describe('Stage 1.3 events', () => {
  it('keeps a tool failure distinct from an agent turn failure', () => {
    const tool = normalize(JSON.stringify(payload('PostToolUseFailure')));
    const turn = normalize(JSON.stringify(payload('StopFailure')));
    assert.ok(tool.ok && turn.ok);
    assert.equal(tool.event.event_type, 'tool_use_failure');
    assert.equal(turn.event.event_type, 'agent_turn_failure');
  });

  it('maps an interrupted tool failure to tool_use_failure, not to an agent failure', () => {
    const result = normalize(JSON.stringify(payload('PostToolUseFailure', { is_interrupt: true })));
    assert.ok(result.ok);
    assert.equal(result.event.event_type, 'tool_use_failure');
  });

  for (const error of ['rate_limit', 'model_not_found', 'server_error', 'unknown', 'not-a-documented-value']) {
    it(`maps StopFailure with error ${JSON.stringify(error)} to agent_turn_failure without copying the error`, () => {
      const result = normalize(JSON.stringify(payload('StopFailure', { error })));
      assert.ok(result.ok);
      assert.equal(result.event.event_type, 'agent_turn_failure');
      assert.equal(Object.keys(result.event).length, 6);
      assertExcludes(result, [error, ...SENSITIVE_MARKERS]);
    });
  }

  it('produces the same session_ref for new and existing events of one session', () => {
    const refs = new Set(
      ['SessionStart', ...STAGE_1_3_EVENTS, 'Stop'].map((name) => {
        const result = normalize(JSON.stringify(payload(name)));
        assert.ok(result.ok);
        return result.event.session_ref;
      }),
    );
    assert.deepEqual([...refs], [SESSION_ID_REF]);
  });

  for (const name of STAGE_1_3_EVENTS) {
    describe(`malformed ${name} payloads`, () => {
      it('rejects a missing session_id', () => {
        const input = payload(name);
        delete input['session_id'];
        assert.deepEqual(errorOf(normalize(JSON.stringify(input))), { code: 'missing_field', field: 'session_id' });
      });

      it('rejects an invalid session_id', () => {
        const result = normalize(JSON.stringify(payload(name, { session_id: SECRETS.password })));
        assert.deepEqual(errorOf(result), { code: 'invalid_field', field: 'session_id' });
        assertExcludes(result, SENSITIVE_MARKERS);
      });

      it('rejects truncated JSON', () => {
        assert.deepEqual(errorOf(normalize(JSON.stringify(payload(name)).slice(0, -2))), { code: 'invalid_json' });
      });

      it('rejects input over 1 MiB', () => {
        const big = JSON.stringify(payload(name, { padding: SECRETS.password + 'x'.repeat(MAX_INPUT_BYTES) }));
        const result = normalize(big);
        assert.deepEqual(errorOf(result), { code: 'input_too_large' });
        assertExcludes(result, SENSITIVE_MARKERS);
      });

      it('rejects a duplicated hook_event_name', () => {
        const text = `{"hook_event_name":"Stop",${JSON.stringify(payload(name)).slice(1)}`;
        assert.deepEqual(errorOf(normalize(text)), { code: 'duplicate_field', field: 'hook_event_name' });
      });

      it('rejects the event name in the wrong case', () => {
        const result = normalize(JSON.stringify(payload(name, { hook_event_name: name.toLowerCase() })));
        assert.deepEqual(errorOf(result), { code: 'unsupported_event', field: 'hook_event_name' });
      });
    });
  }
});

describe('fail-closed edge cases', () => {
  it('produces no event for an invalid observation time', () => {
    const result = normalizeClaudeCodeHookInput(JSON.stringify(payload('Stop')), KEY, new Date(Number.NaN));
    assert.deepEqual(errorOf(result), { code: 'internal_error' });
  });
});

describe('internal failures produce internal_error, no event and no exception details', () => {
  const input = JSON.stringify(payload('UserPromptSubmit'));
  const sensitive = [...SENSITIVE_MARKERS, INJECTED_FAILURE_MARKER, TEST_KEY_MATERIAL];

  for (const method of ['randomUUID', 'createHmac'] as const) {
    it(`when crypto.${method} throws`, () => {
      withFailingCrypto(method, () => {
        let result: HookResult | undefined;
        assertNoOutput(() => {
          result = normalize(input);
        });
        assert.ok(result !== undefined);
        assert.deepEqual(errorOf(result), { code: 'internal_error' });
        assertExcludes(result, sensitive);
      });
    });
  }

  it('when the observation time throws on conversion', () => {
    const now = new Date(NOW);
    now.toISOString = () => {
      throw new Error(`injected failure ${INJECTED_FAILURE_MARKER} ${SESSION_ID}`);
    };
    const result = normalizeClaudeCodeHookInput(input, KEY, now);
    assert.deepEqual(errorOf(result), { code: 'internal_error' });
    assertExcludes(result, sensitive);
  });

  it('when the observation time converts to a non-timestamp', () => {
    const now = new Date(NOW);
    now.toISOString = () => SECRETS.password;
    const result = normalizeClaudeCodeHookInput(input, KEY, now);
    assert.deepEqual(errorOf(result), { code: 'internal_error' });
    assertExcludes(result, sensitive);
  });

  it('when the extractor is given an object whose inspection throws', () => {
    const result = extractClaudeCodeMetadata(throwingProxy());
    assert.deepEqual(result, { ok: false, error: { code: 'internal_error' } });
    assertExcludes(result, sensitive);
  });

  it('as invalid_input when the raw input is an object whose inspection throws', () => {
    const result = normalize(throwingProxy());
    assert.deepEqual(errorOf(result), { code: 'invalid_input' });
    assertExcludes(result, sensitive);
  });
});

describe('sensitive information never appears in outputs or errors', () => {
  const inputs: [string, unknown][] = [
    ...EXPECTED_TYPES.map(([name]): [string, unknown] => [`valid ${name}`, JSON.stringify(payload(name))]),
    [
      'secrets in every discarded field',
      JSON.stringify(
        payload('PostToolUse', {
          api_key: SECRETS.anthropicKey,
          password: SECRETS.password,
          token: SECRETS.githubToken,
          credentials: { aws_access_key_id: SECRETS.awsKeyId, private_key: SECRETS.privateKey },
          env: { DATABASE_URL: SECRETS.connection },
        }),
      ),
    ],
    ['secret as unsupported event name', JSON.stringify(payload('Stop', { hook_event_name: SECRETS.password }))],
    ['secret as session_id', JSON.stringify(payload('Stop', { session_id: SECRETS.anthropicKey }))],
    ['secret in malformed JSON', `{"password":"${SECRETS.password}"`],
    ['secret in a non-object', `["${SECRETS.bearer}"]`],
    [
      'secret in oversized input',
      JSON.stringify(payload('UserPromptSubmit', { prompt: SECRETS.privateKey + 'x'.repeat(MAX_INPUT_BYTES) })),
    ],
  ];

  for (const [name, input] of inputs) {
    it(`for ${name}`, () => {
      let result: HookResult | undefined;
      assertNoOutput(() => {
        result = normalize(input);
      });
      assertExcludes(result, SENSITIVE_MARKERS);
    });
  }

  it('for an invalid key', () => {
    let result: HookResult | undefined;
    assertNoOutput(() => {
      result = normalize(JSON.stringify(payload('UserPromptSubmit')), TEST_KEY_MATERIAL);
    });
    assertExcludes(result, [...SENSITIVE_MARKERS, TEST_KEY_MATERIAL]);
  });
});

describe('Codex payloads (EXP-4.11 shapes)', () => {
  const SECRET = ['sk', 'proj', 'SYNTHETICx0x0'].join('-');
  /** Field set observed from Codex CLI 0.179.0, with synthetic values that must never leak. */
  const codex = (hookEventName: string, sessionId = '019b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d') =>
    JSON.stringify({
      session_id: sessionId,
      turn_id: '019b3c4d-0000-7000-8000-000000000000',
      transcript_path: null,
      cwd: `C:\\Users\\someone\\${SECRET}`,
      hook_event_name: hookEventName,
      model: 'gpt-x',
      permission_mode: 'default',
      prompt: `deploy with ${SECRET}`,
      tool_name: 'Bash',
      tool_input: { command: `echo ${SECRET}` },
      tool_response: SECRET,
      last_assistant_message: SECRET,
      stop_hook_active: false,
    });
  const expected: [string, string][] = [
    ['SessionStart', 'session_start'],
    ['UserPromptSubmit', 'prompt_submit'],
    ['PreToolUse', 'tool_use_start'],
    ['PermissionRequest', 'permission_request'],
    ['PostToolUse', 'tool_use_end'],
    ['Stop', 'agent_stop'],
    ['Interrupt', 'agent_stop'],
    ['SessionEnd', 'session_end'],
  ];
  for (const [name, type] of expected) {
    it(`normalizes Codex ${name} to ${type} with provider codex and nothing else`, () => {
      const result = normalizeClaudeCodeHookInput(codex(name), KEY, NOW, 'codex');
      assert.ok(result.ok);
      assert.equal(result.event.provider, 'codex');
      assert.equal(result.event.event_type, type);
      const ref = deriveSessionRef(KEY, 'codex', '019b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d');
      assert.ok(ref.ok);
      assert.equal(result.event.session_ref, ref.sessionRef);
      assertExcludes(JSON.stringify(result), [SECRET, 'someone', '019b3c4d', 'gpt-x', 'Bash']);
    });
  }
  it('rejects Claude-only and unmapped Codex events', () => {
    for (const name of ['StopFailure', 'PostToolUseFailure', 'PostModelRequest', 'PreCompact', 'SubagentStart']) {
      const result = normalizeClaudeCodeHookInput(codex(name), KEY, NOW, 'codex');
      assert.deepEqual(result, { ok: false, error: { code: 'unsupported_event', field: 'hook_event_name' } }, name);
    }
  });
  it('keeps the Claude Code event set for Claude Code payloads', () => {
    assert.equal(normalizeClaudeCodeHookInput(codex('StopFailure'), KEY, NOW).ok, true);
  });
});
