// Regenerates src/fixtures/responses.json from src/fixtures/events.ts with the server's own code.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
const result = spawnSync(process.execPath, [vitest, 'run', 'src/fixtures/contract.test.ts'], {
  stdio: 'inherit',
  env: { ...process.env, A2A_UPDATE_FIXTURES: '1' },
});
process.exitCode = result.status ?? 1;
