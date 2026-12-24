/** Connection state for the dashboard (D-056): read from the agents' settings files, fixed values only. */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { run } from '../src/a2a.js';
import { hookStates } from '../src/integrations.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-integrations-test-'));
after(() => rmSync(BASE, { recursive: true, force: true, maxRetries: 5 }));

describe('hookStates and connect', () => {
  it('reports none, then installed after hooks are added; connect refuses on a computer that is not enrolled', async () => {
    const env = { ...process.env, CLAUDE_CONFIG_DIR: join(BASE, 'claude'), CODEX_HOME: join(BASE, 'codex'), ProgramData: join(BASE, 'pd'), ProgramFiles: join(BASE, 'pf'), A2A_ANTIGRAVITY_DIR: join(BASE, 'gemini'), LOCALAPPDATA: join(BASE, 'localappdata') };
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
    mkdirSync(env.CODEX_HOME, { recursive: true });
    const root = join(BASE, 'a2a');
    assert.deepEqual(hookStates(root, env), { claude_code: 'none', codex: 'none', antigravity: 'none' });
    const lines: string[] = [];
    const io = { env, say: (line: string) => lines.push(line), version: (provider: string) => (provider === 'codex' ? '0.179.0' : '2.1.168'), ask: async () => false };
    assert.equal(await run(['hooks', 'install', '--claude', '--codex', '--user', '--yes', '--root', root], io), 0, lines.join('\n'));
    assert.deepEqual(hookStates(root, env), { claude_code: 'installed', codex: 'installed', antigravity: 'none' });
    assert.deepEqual(hookStates(join(BASE, 'other'), env), { claude_code: 'none', codex: 'none', antigravity: 'none' }, 'another data folder is not this reporter');
    assert.equal(await run(['connect', '--root', root], io), 1);
    assert.ok(lines.some((line) => line.includes('not connected to an A2A server yet')));
  });

  it('connect works in local-only use, and --no-autostart leaves the Startup folder alone (D-066)', async () => {
    const env = { ...process.env, CLAUDE_CONFIG_DIR: join(BASE, 'claude2'), CODEX_HOME: join(BASE, 'codex2'), APPDATA: join(BASE, 'appdata2'), ProgramData: join(BASE, 'pd'), ProgramFiles: join(BASE, 'pf'), A2A_ANTIGRAVITY_DIR: join(BASE, 'gemini'), LOCALAPPDATA: join(BASE, 'localappdata') };
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
    const root = join(BASE, 'a2a-local');
    mkdirSync(join(root, 'reporter'), { recursive: true }); // normally created owner-only by the reporter
    const lines: string[] = [];
    const io = { env, say: (line: string) => lines.push(line), version: (provider: string) => (provider === 'codex' ? undefined : '2.1.168'), ask: async () => false };
    assert.equal(await run(['local-only', 'on', '--root', root], io), 0, lines.join('\n'));
    lines.length = 0;
    assert.equal(await run(['connect', '--no-autostart', '--root', root], io), 0, lines.join('\n'));
    assert.ok(lines.includes('Would start the reporter.'), lines.join('\n'));
    assert.ok(!lines.some((line) => /Codex/.test(line) && /Would add/.test(line)), 'only agents found here');
    assert.equal(existsSync(join(env.APPDATA, 'Microsoft')), false, 'no Startup script');
    assert.deepEqual(hookStates(root, env), { claude_code: 'none', codex: 'none', antigravity: 'none' }, 'nothing changed without --yes');
  });
});
