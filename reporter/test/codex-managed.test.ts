/** Computer-wide (managed) Codex hooks (EXP-4.35, D-055): administrator only, administrators-only files, no review. */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { run } from '../src/a2a.js';
import { windowsMachine, type Machine } from '../src/codex-managed.js';

const WINDOWS = process.platform === 'win32';
const BASE = mkdtempSync(join(tmpdir(), 'a2a-managed-test-'));
after(() => rmSync(BASE, { recursive: true, force: true, maxRetries: 5 }));
let counter = 0;

function setup(machine: Partial<Machine> = {}) {
  const dir = join(BASE, `case-${(counter += 1)}`);
  const env = { ...process.env, ProgramData: join(dir, 'ProgramData'), ProgramFiles: join(dir, 'Program Files'), CODEX_HOME: join(dir, 'codex-home') };
  mkdirSync(env.ProgramData, { recursive: true });
  mkdirSync(env.ProgramFiles, { recursive: true });
  const protectedDirs: string[] = [];
  const lines: string[] = [];
  const fake: Machine = {
    elevated: () => true,
    protect: (folder) => (protectedDirs.push(folder), true),
    userWritable: () => false,
    ...machine,
  };
  const io = { env, say: (line: string) => lines.push(line), version: () => '0.179.0', ask: async () => false, machine: fake };
  const root = join(dir, 'a2a');
  const a2a = (...args: string[]) => run([...args, '--root', root], io);
  const hooksFile = join(env.ProgramData, 'OpenAI', 'Codex', 'hooks.json');
  const program = join(env.ProgramFiles, 'A2A', 'reporter');
  return { a2a, lines, hooksFile, program, protectedDirs };
}

describe('managed Codex hooks', () => {
  it('installs for every user: program copied to Program Files, hooks without a data folder, folders restricted', async () => {
    const t = setup();
    assert.equal(await t.a2a('hooks', 'install', '--codex', '--managed'), 0);
    assert.equal(existsSync(t.hooksFile), false, 'nothing written without --yes');
    assert.equal(await t.a2a('hooks', 'install', '--codex', '--managed', '--yes'), 0, t.lines.join('\n'));
    const hooks = JSON.parse(readFileSync(t.hooksFile, 'utf8')) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
    assert.equal(Object.keys(hooks.hooks).length, 8);
    const command = hooks.hooks['SessionStart']?.[0]?.hooks[0]?.command ?? '';
    assert.ok(command.includes('A2A/reporter/dist/src/hook.js" --provider codex'), command);
    assert.ok(!command.includes('--root'), 'each user uses their own data folder');
    assert.ok(existsSync(join(t.program, 'dist', 'src', 'hook.js')) && existsSync(join(t.program, 'package.json')));
    assert.ok(t.protectedDirs.some((d) => d.endsWith(join('OpenAI', 'Codex'))) && t.protectedDirs.some((d) => d.endsWith('A2A')));
    assert.ok(t.lines.some((line) => line.includes('nobody needs to review them')));
    assert.equal(await t.a2a('hooks', 'uninstall', '--codex', '--managed', '--yes'), 0);
    assert.equal(existsSync(t.hooksFile), false);
    assert.equal(existsSync(t.program), false);
  });

  it('refuses without administrator rights, for Claude Code, and where ordinary users could change what runs', async () => {
    const notAdmin = setup({ elevated: () => false });
    assert.equal(await notAdmin.a2a('hooks', 'install', '--codex', '--managed', '--yes'), 1);
    assert.ok(notAdmin.lines.some((line) => line.includes('Run as administrator')));
    assert.equal(existsSync(notAdmin.hooksFile), false);
    assert.equal(existsSync(notAdmin.program), false);

    const claude = setup();
    assert.equal(await claude.a2a('hooks', 'install', '--claude', '--managed', '--yes'), 2);

    const writable = setup({ userWritable: (path) => path.includes(join('OpenAI', 'Codex')) });
    mkdirSync(join(writable.hooksFile, '..'), { recursive: true });
    assert.equal(await writable.a2a('hooks', 'install', '--codex', '--managed', '--yes'), 1);
    assert.ok(writable.lines.some((line) => line.includes('can be changed by ordinary users')));
    assert.equal(existsSync(writable.hooksFile), false);

    const node = setup({ userWritable: (path) => path === join(process.execPath, '..') });
    assert.equal(await node.a2a('hooks', 'install', '--codex', '--managed', '--yes'), 1);
    assert.ok(node.lines.some((line) => line.includes('Node.js')));
  });

  it('reads Windows permissions: a user-modifiable folder is writable, Program Files is not', { skip: !WINDOWS }, () => {
    const mine = mkdtempSync(join(BASE, 'acl-'));
    assert.equal(windowsMachine.userWritable(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32')), false);
    assert.equal(windowsMachine.userWritable(process.env['ProgramFiles'] ?? 'C:\\Program Files'), false);
    assert.equal(typeof windowsMachine.userWritable(mine), 'boolean');
    assert.equal(windowsMachine.userWritable(join(mine, 'missing')), true, 'unknown counts as unsafe');
  });
});
