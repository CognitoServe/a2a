import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { EVENT_TYPES, REPORTER_EVENT_TYPES } from '../src/event.js';
import { CLAUDE_CODE_HOOK_EVENTS, claudeCodeEventType } from '../src/providers/claude-code.js';

describe('Claude Code hook event mapping', () => {
  it('maps the nine observed hook events to the expected normalized types', () => {
    assert.deepEqual(
      CLAUDE_CODE_HOOK_EVENTS.map((name) => [name, claudeCodeEventType(name)]),
      [
        ['SessionStart', 'session_start'],
        ['UserPromptSubmit', 'prompt_submit'],
        ['PreToolUse', 'tool_use_start'],
        ['PostToolUse', 'tool_use_end'],
        ['Stop', 'agent_stop'],
        ['SessionEnd', 'session_end'],
        ['PostToolUseFailure', 'tool_use_failure'],
        ['PermissionRequest', 'permission_request'],
        ['StopFailure', 'agent_turn_failure'],
      ],
    );
  });

  it('keeps tool failure and agent turn failure distinct', () => {
    assert.equal(claudeCodeEventType('PostToolUseFailure'), 'tool_use_failure');
    assert.equal(claudeCodeEventType('StopFailure'), 'agent_turn_failure');
    assert.notEqual(claudeCodeEventType('PostToolUseFailure'), claudeCodeEventType('StopFailure'));
    assert.notEqual(claudeCodeEventType('StopFailure'), claudeCodeEventType('Stop'));
  });

  it('covers every hook-derived event type exactly once, and never a reporter-observed one (D-051)', () => {
    const mapped = CLAUDE_CODE_HOOK_EVENTS.map((name) => claudeCodeEventType(name));
    assert.deepEqual([...mapped].sort(), EVENT_TYPES.filter((t) => !REPORTER_EVENT_TYPES.includes(t)).sort());
    assert.equal(claudeCodeEventType('AgentExit'), undefined);
  });

  const unsupported: unknown[] = [
    'Notification',
    'SubagentStop',
    'PreCompact',
    'PermissionDenied',
    'PostToolBatch',
    'SubagentStopFailure',
    'stopfailure',
    'postToolUseFailure',
    'PERMISSIONREQUEST',
    'StopFailure ',
    'tool_use_failure',
    'agent_turn_failure',
    'sessionstart',
    'session_start',
    '',
    'toString',
    '__proto__',
    'constructor',
    undefined,
    null,
    42,
    {},
  ];
  for (const name of unsupported) {
    it(`returns undefined for ${String(JSON.stringify(name))}`, () => {
      assert.equal(claudeCodeEventType(name), undefined);
    });
  }
});
