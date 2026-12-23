/** Connection state for the dashboard (D-056): read from the agents' settings files, fixed values only. */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { run } from '../src/a2a.js';
import { hookStates } from '../src/integrations.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-integrations-test-'));
after(() => rmSync(BASE, { recursive: true, force: true, maxRetries: 5 }));

describe('hookStates and connect', () => {
  it('reports none, then installed after hooks are added; connect refuses on a computer that is not enrolled', async () => {
    const env = { ...process.env, CLAUDE_CONFIG_DIR: join(BASE, 'claude'), CODEX_HOME: join(BASE, 'codex'), ProgramData: join(BASE, 'pd'), ProgramFiles: join(BASE, 'pf') };
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
    mkdirSync(env.CODEX_HOME, { recursive: true });
    const root = join(BASE, 'a2a');
    assert.deepEqual(hookStates(root, env), { claude_code: 'none', codex: 'none' });
    const lines: string[] = [];
    const io = { env, say: (line: string) => lines.push(line), version: (provider: string) => (provider === 'codex' ? '0.179.0' : '2.1.168'), ask: async () => false };
    assert.equal(await run(['hooks', 'install', '--claude', '--codex', '--user', '--yes', '--root', root], io), 0, lines.join('\n'));
    assert.deepEqual(hookStates(root, env), { claude_code: 'installed', codex: 'installed' });
    assert.deepEqual(hookStates(join(BASE, 'other'), env), { claude_code: 'none', codex: 'none' }, 'another data folder is not this reporter');
    assert.equal(await run(['connect', '--root', root], io), 1);
    assert.ok(lines.some((line) => line.includes('not connected to an A2A server yet')));
  });
});
