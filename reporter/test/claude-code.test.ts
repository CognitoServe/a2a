import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { EVENT_TYPES } from '../src/event.js';
import { CLAUDE_CODE_HOOK_EVENTS, claudeCodeEventType } from '../src/providers/claude-code.js';

describe('Claude Code hook event mapping', () => {
  it('maps the six observed hook events to the expected normalized types', () => {
    assert.deepEqual(
      CLAUDE_CODE_HOOK_EVENTS.map((name) => [name, claudeCodeEventType(name)]),
      [
        ['SessionStart', 'session_start'],
        ['UserPromptSubmit', 'prompt_submit'],
        ['PreToolUse', 'tool_use_start'],
        ['PostToolUse', 'tool_use_end'],
        ['Stop', 'agent_stop'],
        ['SessionEnd', 'session_end'],
      ],
    );
  });

  it('covers every normalized event type exactly once', () => {
    const mapped = CLAUDE_CODE_HOOK_EVENTS.map((name) => claudeCodeEventType(name));
    assert.deepEqual([...mapped].sort(), [...EVENT_TYPES].sort());
  });

  const unsupported: unknown[] = [
    'Notification',
    'SubagentStop',
    'PreCompact',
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
