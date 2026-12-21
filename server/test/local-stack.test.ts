/** Persistent local storage and the project hook installer (D-032). Windows only, like the reporter storage. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import pg from 'pg';

import { addHooks, changeHooks, claudeConfigDir, codexConfigDir, compareVersions, describeFile, hookSet, MIN_VERSION, removeHooks, type Target } from '../../reporter/src/hook-install.js';
import { HOOK } from '../scripts/dev-stack.js';
import { status } from '../scripts/hooks.js';
import { openLocalCluster } from '../scripts/local-store.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { purgeExpiredActivity } from '../src/retention.js';
import { reconcileSessionIndex } from '../src/session-index.js';

const scratch = mkdtempSync(join(tmpdir(), 'a2a-local-test-'));
after(() => {
  spawnSync('icacls', [scratch, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const data = 'C:\\Users\\someone\\.a2a\\local\\reporter';
const set = hookSet('claude-code', data, HOOK);
const elsewhereSet = hookSet('claude-code', 'C:\\another\\reporter', HOOK);
const other = { type: 'command', command: 'echo mine' };
const original = { permissions: { allow: ['Read'] }, hooks: { Stop: [{ hooks: [other] }], Notification: [{ matcher: 'x', hooks: [other] }] } };

describe('hook merging', () => {
  test('install keeps other settings and hooks, is idempotent, and uninstall restores the original', () => {
    const once = addHooks(original, set);
    assert.deepEqual(addHooks(once, set), once);
    const hooks = once['hooks'] as Record<string, { hooks: unknown[] }[]>;
    assert.equal(Object.keys(hooks).length, 10);
    assert.equal(hooks['Stop']?.length, 2);
    assert.deepEqual(once['permissions'], original.permissions);
    assert.deepEqual(removeHooks(once, set), original);
  });

  test('removes only its own command from a shared group', () => {
    const [ours] = (addHooks({}, set)['hooks'] as Record<string, { hooks: unknown[] }[]>)['Stop']![0]!.hooks;
    assert.deepEqual(removeHooks({ hooks: { Stop: [{ hooks: [other, ours] }] } }, set), { hooks: { Stop: [{ hooks: [other] }] } });
    const elsewhere = addHooks({}, elsewhereSet);
    assert.equal(removeHooks(elsewhere, set), elsewhere);
  });
});

describe('hook installer files', () => {
  const project = join(scratch, 'project');
  const config = join(scratch, 'claude-config');
  const file = join(project, '.claude', 'settings.local.json');
  const userFile = join(config, 'settings.json');
  mkdirSync(project);
  mkdirSync(config);
  const opts = (write: boolean, version: string | undefined = MIN_VERSION['claude-code']) => ({ set, configDir: config, write, version });
  const here: Target = { kind: 'project', project };
  const user: Target = { kind: 'user' };

  test('writes nothing without approval; installs and removes a file it created', () => {
    const dry = changeHooks('install', here, opts(false));
    assert.deepEqual([dry.changed, dry.written, dry.events.length], [true, false, 9]);
    assert.equal(existsSync(file), false);
    changeHooks('install', here, opts(true));
    assert.equal(Object.keys((JSON.parse(readFileSync(file, 'utf8')) as { hooks: object }).hooks).length, 9);
    assert.equal(changeHooks('install', here, opts(true)).changed, false, 'idempotent');
    const removed = changeHooks('uninstall', here, opts(true));
    assert.equal(removed.events.length, 9);
    assert.equal(existsSync(file), false);
  });

  test('leaves a file it cannot understand unchanged', () => {
    mkdirSync(join(project, '.claude'), { recursive: true });
    for (const text of ['{ not json', '[]', '{"hooks":[]}', '{"hooks":{"Stop":{}}}']) {
      writeFileSync(file, text);
      assert.throws(() => changeHooks('install', here, opts(true)), /unchanged/);
      assert.equal(readFileSync(file, 'utf8'), text);
    }
    rmSync(file);
  });

  test('refuses user-level settings through a project path, and missing folders', () => {
    assert.throws(() => changeHooks('install', { kind: 'project', project: homedir() }, opts(true)), /user-level/);
    assert.throws(() => changeHooks('install', { kind: 'project', project: config }, opts(true)), /user-level/);
    assert.throws(() => changeHooks('install', { kind: 'project', project: join(scratch, 'absent') }, opts(true)), /does not exist/);
    assert.equal(claudeConfigDir({ CLAUDE_CONFIG_DIR: config }), config);
    assert.equal(claudeConfigDir({ CLAUDE_CONFIG_DIR: 'relative' }), join(homedir(), '.claude'));
  });

  test('installs for the user only when asked, keeps every other user setting, and uninstall restores them', () => {
    const mine = { env: { SOME_TOKEN: 'secret-value' }, model: 'x', hooks: { Stop: [{ hooks: [other] }] } };
    writeFileSync(userFile, JSON.stringify(mine, null, 2) + '\n');
    const installed = changeHooks('install', user, opts(true));
    assert.deepEqual([installed.file, installed.written], [userFile, true]);
    const after = JSON.parse(readFileSync(userFile, 'utf8')) as typeof mine;
    assert.deepEqual([after.env, after.model], [mine.env, mine.model]);
    assert.match(describeFile(userFile, set), /^installed for 9 of 9 events$/);
    const removed = changeHooks('uninstall', user, opts(true));
    assert.deepEqual(removed.notes, []);
    assert.deepEqual(JSON.parse(readFileSync(userFile, 'utf8')), mine);
    // A user settings file is never deleted, even when nothing else is left.
    writeFileSync(userFile, '{}');
    changeHooks('install', user, opts(true));
    changeHooks('uninstall', user, opts(true));
    assert.deepEqual(JSON.parse(readFileSync(userFile, 'utf8')), {});
    rmSync(userFile);
  });

  test('refuses an older Claude Code, and only notes a missing CLI', () => {
    assert.throws(() => changeHooks('install', here, opts(true, '2.1.99')), /older than 2\.1\.168/);
    assert.equal(existsSync(file), false);
    assert.equal(compareVersions('2.10.0', '2.9.9') > 0, true);
    const noCli = changeHooks('install', here, { ...opts(false), version: undefined });
    assert.match(noCli.notes.join(), /not found on PATH/);
  });

  test('refuses hooks that would report twice, allows identical ones, and reports what uninstall leaves', () => {
    const stale = addHooks({}, set);
    const stop = (stale['hooks'] as Record<string, { hooks: { command: string }[] }[]>)['Stop']![0]!.hooks[0]!;
    stop.command = stop.command.replace(/^"[^"]+"/, '"C:/old/node.exe"');
    writeFileSync(userFile, JSON.stringify(stale));
    assert.match(describeFile(userFile, set), /outdated or partial/);
    assert.throws(() => changeHooks('install', here, opts(true)), /reported twice/);
    assert.equal(existsSync(file), false);
    writeFileSync(userFile, JSON.stringify(addHooks({}, set)));
    const both = changeHooks('install', here, opts(true));
    assert.match(both.notes.join(), /runs identical hooks once/);
    const left = changeHooks('uninstall', here, opts(true));
    assert.match(left.notes.join(), /still has A2A hooks/);
    writeFileSync(userFile, JSON.stringify(addHooks(addHooks({}, set), elsewhereSet)));
    const foreign = changeHooks('uninstall', user, opts(true));
    assert.match(foreign.notes.join(' '), /9 A2A hook entries for another data folder were left in place/);
    assert.match(foreign.notes.join(' '), /standard JSON formatting/);
    rmSync(userFile);
  });

  test('status reports versions, launcher, stack and every settings file without contents', () => {
    writeFileSync(userFile, JSON.stringify({ env: { SOME_TOKEN: 'secret-value' }, ...addHooks({}, set) }));
    const lines = status(project, data, config, '2.1.100');
    assert.match(lines[0] ?? '', /2\.1\.100 \(older than 2\.1\.168: not supported\)/);
    assert.equal(lines[1], 'Hook launcher: present');
    assert.match(lines[2] ?? '', /^Local stack: not running/);
    assert.equal(lines[3], 'Team server: not enrolled (development mode, or run a2a.js setup)');
    assert.match(lines[4] ?? '', /settings\.json: installed for 9 of 9 events$/);
    assert.match(lines.at(-1) ?? '', /settings\.local\.json: no file$/);
    assert.equal(lines.join('\n').includes('secret-value'), false);
    rmSync(userFile);
  });
});

describe('Codex hooks file', () => {
  const codexHome = join(scratch, 'codex');
  const file = join(codexHome, 'hooks.json');
  const codex = hookSet('codex', data, HOOK);
  const opts = (version: string | undefined = MIN_VERSION.codex) => ({ set: codex, configDir: codexHome, write: true, version });
  mkdirSync(codexHome);

  test('is created and deleted again, or keeps the hooks that were there', () => {
    assert.equal(changeHooks('install', { kind: 'user' }, opts()).file, file);
    const hooks = (JSON.parse(readFileSync(file, 'utf8')) as { hooks: Record<string, { hooks: { command: string; async?: boolean }[] }[]> }).hooks;
    assert.deepEqual(Object.keys(hooks).sort(), ['Interrupt', 'PermissionRequest', 'PostToolUse', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit']);
    assert.match(hooks['SessionStart']?.[0]?.hooks[0]?.command ?? '', /^& ".*hook\.js" --root "C:\/Users\/someone\/\.a2a\/local\/reporter" --provider codex$/);
    assert.deepEqual([hooks['SessionStart']?.[0]?.hooks[0]?.async, hooks['PreToolUse']?.[0]?.hooks[0]?.async], [undefined, true]);
    assert.equal(changeHooks('install', { kind: 'user' }, opts()).changed, false);
    changeHooks('uninstall', { kind: 'user' }, opts());
    assert.equal(existsSync(file), false);
    const mine = { hooks: { Stop: [{ hooks: [other] }] } };
    writeFileSync(file, `${JSON.stringify(mine, null, 2)}\n`);
    changeHooks('install', { kind: 'user' }, opts());
    changeHooks('uninstall', { kind: 'user' }, opts());
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), mine);
    rmSync(file);
  });

  test('refuses older versions and paths PowerShell would change, and never mixes the providers up', () => {
    assert.throws(() => changeHooks('install', { kind: 'user' }, opts('0.178.9')), /Codex 0\.178\.9 is older/);
    assert.throws(() => hookSet('codex', 'C:\\Users\\o$x', HOOK), /cannot be used/);
    const both = addHooks(addHooks({}, set), codex);
    assert.deepEqual(removeHooks(both, codex), addHooks({}, set));
    assert.deepEqual(removeHooks(both, set), addHooks({}, codex));
    assert.equal(codexConfigDir({ CODEX_HOME: codexHome }), codexHome);
  });
});

describe('persistent storage', () => {
  test('keeps history across restarts, refuses a second user and deletes only expired events', { timeout: 600_000 }, async () => {
    const root = join(scratch, 'local');
    const query = async (url: string, text: string) => {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        return (await client.query(text)).rows as Record<string, unknown>[];
      } finally {
        await client.end();
      }
    };
    await assert.rejects(openLocalCluster('relative'), /absolute/);
    assert.equal(existsSync('relative'), false);
    let cluster = await openLocalCluster(root);
    try {
      let url = await cluster.createDatabase();
      const pool = createPool(url);
      assert.ok((await migrate(pool)).ok);
      await pool.end();
      const [gone, kept, reporter] = ['a'.repeat(64), 'b'.repeat(64), '11111111-1111-4111-8111-111111111111'];
      await query(url, `INSERT INTO contact_gaps VALUES ('${reporter}', now() - interval '32 days', now() - interval '31 days', '00000000-0000-4000-8000-000000000001'), ('${reporter}', now() - interval '1 day', now(), '00000000-0000-4000-8000-000000000001')`);
      await query(url, `INSERT INTO session_reporters VALUES ('${gone}', '${reporter}', '00000000-0000-4000-8000-000000000001'), ('${kept}', '${reporter}', '00000000-0000-4000-8000-000000000001')`);
      await query(
        url,
        `INSERT INTO events (team_id, event_id, schema_version, provider, session_ref, event_type, observed_at, received_at) VALUES
          ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 1, 'claude-code', '${gone}', 'session_start', now() - interval '31 days', now() - interval '31 days'),
          ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 1, 'claude-code', '${kept}', 'session_start', now() - interval '31 days', now() - interval '31 days'),
          ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003', 1, 'claude-code', '${kept}', 'prompt_submit', now() - interval '29 days', now() - interval '29 days')`,
      );
      const indexPool = createPool(url);
      assert.equal(await reconcileSessionIndex(indexPool), 2, 'rows inserted directly are indexed by reconciliation');
      await indexPool.end();
      await assert.rejects(openLocalCluster(root), /already using/);
      const password = cluster.password;
      await cluster.destroy();

      cluster = await openLocalCluster(root);
      assert.equal(cluster.password, password);
      url = await cluster.createDatabase();
      const purgePool = createPool(url);
      assert.equal(await purgeExpiredActivity(purgePool, 30), 2);
      await purgePool.end();
      assert.deepEqual(await query(url, 'SELECT event_type FROM events'), [{ event_type: 'prompt_submit' }]);
      assert.deepEqual(await query(url, 'SELECT count(*)::int AS n FROM contact_gaps'), [{ n: 1 }]);
      assert.deepEqual(await query(url, 'SELECT session_ref FROM session_reporters'), [{ session_ref: kept }]);
      // The index follows the purge: the emptied session is gone, the other recomputed from what remains.
      assert.deepEqual(await query(url, 'SELECT session_ref, status, event_count, start_missing FROM session_index'), [
        { session_ref: kept, status: 'working', event_count: 1, start_missing: true },
      ]);
    } finally {
      await cluster.destroy();
    }
  });
});
