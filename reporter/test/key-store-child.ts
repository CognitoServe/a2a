/**
 * Child process for key-store tests (not a test file itself). Loads or creates the key under the given
 * root and prints only the outcome and a session reference derived from a fixed synthetic session ID —
 * never key material. An optional barrier file makes concurrent children start together.
 */
import { existsSync } from 'node:fs';

import { loadOrCreateSessionKey } from '../src/key-store.js';
import { deriveSessionRef } from '../src/session-ref.js';

export const CHILD_SESSION_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

const [root, barrier] = process.argv.slice(2);
if (root !== undefined) {
  if (barrier !== undefined) {
    const deadline = Date.now() + 20_000;
    while (!existsSync(barrier) && Date.now() < deadline) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  const result = loadOrCreateSessionKey({ root });
  if (result.ok) {
    const derived = deriveSessionRef(result.key, 'claude-code', CHILD_SESSION_ID);
    process.stdout.write(
      JSON.stringify({ ok: true, created: result.created, ref: derived.ok ? derived.sessionRef : null }),
    );
  } else {
    process.stdout.write(JSON.stringify({ ok: false, code: result.error.code }));
  }
}
