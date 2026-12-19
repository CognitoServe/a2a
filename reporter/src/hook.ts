/**
 * Hook launcher (Stage 1.6, R1): the command a Claude Code hook runs, `node dist/src/hook.js [--root <abs>]`.
 *
 * It only loads the hook entry point (`hook-main.js`). If that module or one of its imports is missing,
 * unreadable or broken, the failure is swallowed and the process exits 0 with no output, so a damaged
 * installation never reports errors to the agent. Once loaded, `hook-main.js` handles everything else.
 * This file deliberately imports nothing, so that it has no failure modes of its own beyond Node itself.
 */

try {
  await import('./hook-main.js');
} catch {
  process.exit(0);
}
