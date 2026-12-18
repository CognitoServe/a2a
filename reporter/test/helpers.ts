import assert from 'node:assert/strict';
import { mock } from 'node:test';

/** Runs `fn` and asserts it wrote nothing to the console, stdout or stderr. */
export function assertNoOutput(fn: () => void): void {
  const spies = [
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
    fn();
  } finally {
    mock.restoreAll();
  }
  for (const spy of spies) {
    assert.equal(spy.mock.callCount(), 0);
  }
}

/** Asserts that none of `markers` appears anywhere in the JSON form of `value`. */
export function assertExcludes(value: unknown, markers: readonly string[]): void {
  const text = JSON.stringify(value);
  for (const marker of markers) {
    assert.ok(!text.includes(marker), 'output contains a sensitive marker');
  }
}

/** Fixed, non-random 32-byte key material for deterministic tests. */
export const TEST_KEY_MATERIAL = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
