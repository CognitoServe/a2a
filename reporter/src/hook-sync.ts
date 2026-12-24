import type { Provider } from './event.js';

/** Hooks registered synchronously, where the event could otherwise be lost or overtaken (D-023, EXP-4.11). The others are `async`. */
export const SYNC: Readonly<Record<Provider, readonly string[]>> = {
  'claude-code': ['Stop', 'StopFailure', 'SessionEnd'],
  codex: ['SessionStart', 'Stop', 'Interrupt', 'SessionEnd'],
  // Antigravity has no background hooks: it waits for each one.
  antigravity: ['SessionStart', 'PreInvocation', 'PostToolUse', 'Stop'],
};
