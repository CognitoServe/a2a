import assert from 'node:assert/strict';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import crypto, { createSecretKey } from 'node:crypto';
import fs, {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, mock } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  KEY_DIRECTORY_NAME,
  KEY_FILE_BYTES,
  KEY_FILE_NAME,
  decodeKeyFile,
  defaultKeyStoreRoot,
  encodeKeyFile,
  loadOrCreateSessionKey,
  type KeyStoreResult,
} from '../src/key-store.js';
import { isOwnerOnlySddl, windowsPowerShellEnv } from '../src/key-store-windows.js';
import { deriveSessionRef } from '../src/session-ref.js';
import { CHILD_SESSION_ID } from './key-store-child.js';
import { TEST_KEY_MATERIAL, assertExcludes, assertNoOutput } from './helpers.js';

const WINDOWS = process.platform === 'win32';
const CHILD = fileURLToPath(new URL('./key-store-child.js', import.meta.url));
const SYSTEM_ROOT = process.env['SystemRoot'] ?? 'C:\\Windows';
const POWERSHELL = join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const ICACLS = join(SYSTEM_ROOT, 'System32', 'icacls.exe');

// ---------------------------------------------------------------------------------------------------------
// Test infrastructure: isolated temporary directories, independent ACL inspection, child processes.

const BASE = mkdtempSync(join(tmpdir(), 'a2a-key-store-test-'));
after(() => {
  if (WINDOWS) {
    spawnSync(ICACLS, [BASE, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  }
  rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let counter = 0;
/** A fresh, not yet existing store root inside the test's temporary directory. */
function freshRoot(): string {
  counter += 1;
  return join(BASE, `case-${counter}`, 'app');
}
const keyDirectoryOf = (root: string) => join(root, KEY_DIRECTORY_NAME);
const keyFileOf = (root: string) => join(root, KEY_DIRECTORY_NAME, KEY_FILE_NAME);

function powershell(script: string, env: Record<string, string> = {}): string {
  const result = spawnSync(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...windowsPowerShellEnv(), ...env },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, 'test PowerShell command failed');
  return result.stdout.trim();
}
const sddlOf = (path: string) => powershell('(Get-Acl -LiteralPath $env:P).Sddl', { P: path });
const USER_SID = WINDOWS ? powershell('[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value') : '';

function icacls(...args: string[]): void {
  const result = spawnSync(ICACLS, args, { windowsHide: true, encoding: 'utf8' });
  assert.equal(result.status, 0, 'test icacls command failed');
}

interface ChildOutcome {
  ok: boolean;
  created?: boolean;
  ref?: string;
  code?: string;
  stdout: string;
}

function runChild(root: string, barrier?: string): Promise<ChildOutcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, barrier === undefined ? [CHILD, root] : [CHILD, root, barrier], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', () => {
      try {
        resolve({ ...(JSON.parse(stdout) as Omit<ChildOutcome, 'stdout'>), stdout });
      } catch {
        reject(new Error('child produced no result'));
      }
    });
  });
}

function refOf(result: KeyStoreResult): string {
  assert.ok(result.ok);
  const derived = deriveSessionRef(result.key, 'claude-code', CHILD_SESSION_ID);
  assert.ok(derived.ok);
  return derived.sessionRef;
}

function codeOf(result: KeyStoreResult): string | undefined {
  assert.equal(result.ok, false);
  assert.ok(!('key' in result), 'a failed result must not carry a key');
  return result.ok ? undefined : result.error.code;
}

/** Key material read independently from a store's file (tests only). */
function storedMaterial(root: string): Buffer {
  const content = readFileSync(keyFileOf(root));
  const material = decodeKeyFile(Buffer.concat([content, Buffer.alloc(1)]), content.length);
  assert.ok(material !== undefined);
  return Buffer.from(material);
}

function initialized(): { root: string; result: KeyStoreResult; material: Buffer } {
  const root = freshRoot();
  const result = loadOrCreateSessionKey({ root });
  assert.ok(result.ok && result.created);
  return { root, result, material: storedMaterial(root) };
}

/** Everything that must never appear in a result, error or child output. */
function sensitive(root: string, material: Buffer): (string | Uint8Array)[] {
  return [material, readFileSync(keyFileOf(root)), root, keyFileOf(root), process.env['USERNAME'] ?? 'unused-user-marker'];
}

// ---------------------------------------------------------------------------------------------------------

describe('defaultKeyStoreRoot', () => {
  it('uses %USERPROFILE%\\.a2a on Windows (not %LOCALAPPDATA%, see EXP-1.4.1)', () => {
    assert.equal(
      defaultKeyStoreRoot({ USERPROFILE: 'C:\\Users\\someone', LOCALAPPDATA: 'C:\\x' }, 'win32'),
      'C:\\Users\\someone\\.a2a',
    );
  });

  it('uses $HOME/.a2a elsewhere', () => {
    assert.equal(defaultKeyStoreRoot({ HOME: '/home/someone' }, 'linux')?.replaceAll('\\', '/'), '/home/someone/.a2a');
  });

  for (const [name, env] of [
    ['an unset variable', {}],
    ['an empty variable', { USERPROFILE: '' }],
    ['a relative path', { USERPROFILE: 'Users\\someone' }],
  ] as const) {
    it(`returns undefined for ${name}`, () => {
      assert.equal(defaultKeyStoreRoot(env, 'win32'), undefined);
    });
  }
});

describe('key file format', () => {
  it('round-trips 32 key bytes in a 69-byte file', () => {
    const content = encodeKeyFile(TEST_KEY_MATERIAL);
    assert.equal(content.length, KEY_FILE_BYTES);
    assert.equal(KEY_FILE_BYTES, 69);
    const decoded = decodeKeyFile(Buffer.concat([content, Buffer.alloc(1)]), content.length);
    assert.ok(decoded?.equals(TEST_KEY_MATERIAL));
  });
});

describe('isOwnerOnlySddl', () => {
  const user = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
  const other = 'S-1-5-21-1111111111-2222222222-3333333333-1002';
  const accepted: [string, string, boolean][] = [
    ['a protected directory with one entry', `O:${user}G:${user}D:PAI(A;OICI;FA;;;${user})`, true],
    ['an inherited file entry', `O:${user}G:${user}D:AI(A;ID;FA;;;${user})`, false],
    ['a deny entry for someone else', `O:${user}G:${user}D:PAI(D;;FA;;;${other})(A;OICI;FA;;;${user})`, true],
    ['a deny entry for the user', `O:${user}G:${user}D:PAI(D;;CC;;;${user})(A;OICI;FA;;;${user})`, true],
  ];
  for (const [name, sddl, protectedDacl] of accepted) {
    it(`accepts ${name}`, () => assert.equal(isOwnerOnlySddl(sddl, user, protectedDacl), true));
  }
  const rejected: [string, string, boolean][] = [
    ['an unprotected directory', `O:${user}G:${user}D:AI(A;OICI;FA;;;${user})`, true],
    ['another owner', `O:${other}G:${user}D:PAI(A;OICI;FA;;;${user})`, true],
    ['Administrators as owner', `O:BAG:${user}D:PAI(A;OICI;FA;;;${user})`, true],
    ['an entry for another user', `O:${user}G:${user}D:PAI(A;OICI;FA;;;${user})(A;OICI;FR;;;${other})`, true],
    ['an entry for Everyone', `O:${user}G:${user}D:PAI(A;OICI;FA;;;${user})(A;;FR;;;WD)`, true],
    ['an entry for SYSTEM', `O:${user}G:${user}D:PAI(A;OICI;FA;;;${user})(A;;FA;;;SY)`, true],
    ['an inherited entry for Administrators', `O:${user}G:${user}D:AI(A;ID;FA;;;${user})(A;ID;FA;;;BA)`, false],
    ['a null DACL', `O:${user}G:${user}D:NO_ACCESS_CONTROL`, true],
    ['an empty DACL', `O:${user}G:${user}D:P`, true],
    ['only deny entries', `O:${user}G:${user}D:P(D;;FA;;;${other})`, true],
    ['an object entry', `O:${user}G:${user}D:P(OA;;FA;bf967aba-0de6-11d0-a285-00aa003049e2;;${user})`, true],
    ['a callback entry', `O:${user}G:${user}D:P(XA;;FA;;;${user};(x))`, true],
    ['an audit-only descriptor', `O:${user}G:${user}S:(AU;SA;FA;;;WD)`, true],
    ['garbage', 'not an sddl', true],
  ];
  for (const [name, sddl, protectedDacl] of rejected) {
    it(`rejects ${name}`, () => assert.equal(isOwnerOnlySddl(sddl, user, protectedDacl), false));
  }
});

describe('loadOrCreateSessionKey: location and platform', () => {
  it('refuses platforms without implemented protection, creating nothing', () => {
    const root = freshRoot();
    for (const platform of ['linux', 'darwin'] as const) {
      assert.equal(codeOf(loadOrCreateSessionKey({ root, platform })), 'unsupported_platform');
    }
    assert.equal(existsSync(root), false);
  });

  it('refuses a relative root', () => {
    assert.equal(codeOf(loadOrCreateSessionKey({ root: 'relative\\app' })), 'invalid_location');
  });
});

describe('loadOrCreateSessionKey on Windows', { skip: !WINDOWS }, () => {
  it('works from PowerShell 7, whose modules Windows PowerShell finds but cannot load (EXP-4.70)', () => {
    const base = mkdtempSync(join(tmpdir(), 'a2a-ps7-'));
    const before = process.env['PSModulePath'];
    try {
      const module = join(base, 'modules', 'Microsoft.PowerShell.Security');
      mkdirSync(module, { recursive: true });
      writeFileSync(join(module, 'Microsoft.PowerShell.Security.psd1'), "@{ ModuleVersion='7.0.0.0'; CompatiblePSEditions=@('Core'); PowerShellVersion='7.0'; CmdletsToExport=@('Get-Acl','Set-Acl') }");
      process.env['PSModulePath'] = `${join(base, 'modules')};${before ?? ''}`;
      assert.equal(loadOrCreateSessionKey({ root: join(base, 'root') }).ok, true);
    } finally {
      if (before === undefined) delete process.env['PSModulePath'];
      else process.env['PSModulePath'] = before;
      rmSync(base, { recursive: true, force: true });
    }
  });

  describe('first-time initialization', () => {
    it('creates the key once and reports created only the first time', () => {
      const root = freshRoot();
      const first = loadOrCreateSessionKey({ root });
      assert.ok(first.ok);
      assert.equal(first.created, true);
      assert.deepEqual(readdirSync(root), [KEY_DIRECTORY_NAME]);
      assert.deepEqual(readdirSync(keyDirectoryOf(root)), [KEY_FILE_NAME]);
      assert.equal(readFileSync(keyFileOf(root)).length, KEY_FILE_BYTES);
      const second = loadOrCreateSessionKey({ root });
      assert.ok(second.ok);
      assert.equal(second.created, false);
      assert.equal(refOf(second), refOf(first));
    });

    it('creates the store inside an existing, empty application directory', () => {
      const root = freshRoot();
      mkdirSync(root, { recursive: true });
      const result = loadOrCreateSessionKey({ root });
      assert.ok(result.ok && result.created);
    });

    it('stores a random key that is not all zero', () => {
      const { material } = initialized();
      assert.equal(material.length, 32);
      assert.ok(!material.every((byte) => byte === 0));
    });
  });

  describe('actual access restrictions (independent Get-Acl inspection)', () => {
    it('removes inherited access: only the current user, as owner, has access to directory and file', () => {
      const { root } = initialized();
      const parentSddl = sddlOf(root);
      // The parent grants other principals (for example SYSTEM and Administrators) by inheritance; the
      // key directory must not.
      assert.ok(
        [...parentSddl.matchAll(/\(A;[^;]*;[^;]*;[^;]*;[^;]*;([^)]+)\)/g)].some((ace) => ace[1] !== USER_SID),
        'precondition: the parent directory grants someone other than the user',
      );
      const dirSddl = sddlOf(keyDirectoryOf(root));
      assert.match(dirSddl, new RegExp(`^O:${USER_SID}G:[^D]+D:PAI\\(A;OICI;FA;;;${USER_SID}\\)$`));
      const fileSddl = sddlOf(keyFileOf(root));
      assert.match(fileSddl, new RegExp(`^O:${USER_SID}G:[^D]+D:AI\\(A;ID;FA;;;${USER_SID}\\)$`));
    });

    it('does not rely on POSIX modes (mkdir mode 0o700 alone keeps inherited access)', () => {
      const directory = join(BASE, `mode-${counter++}`);
      mkdirSync(directory, { mode: 0o700 });
      assert.equal(isOwnerOnlySddl(sddlOf(directory), USER_SID, true), false);
    });
  });

  describe('persistence across processes and restarts', () => {
    it('reuses the same key in later processes', async () => {
      const root = freshRoot();
      const first = await runChild(root);
      const second = await runChild(root);
      const third = await runChild(root);
      assert.deepEqual([first.ok, first.created], [true, true]);
      assert.deepEqual([second.ok, second.created], [true, false]);
      assert.deepEqual([third.ok, third.created], [true, false]);
      assert.equal(second.ref, first.ref);
      assert.equal(third.ref, first.ref);
      assert.equal(refOf(loadOrCreateSessionKey({ root })), first.ref);
      assertExcludes([first.stdout, second.stdout, third.stdout], sensitive(root, storedMaterial(root)));
    });

    it('gives different references for different installations', async () => {
      const [a, b] = await Promise.all([runChild(freshRoot()), runChild(freshRoot())]);
      assert.ok(a.ok && b.ok);
      assert.notEqual(a.ref, b.ref);
    });
  });

  describe('concurrent initialization', () => {
    it('lets exactly one of eight simultaneous first runs create the key; all agree on it', async () => {
      const root = freshRoot();
      const barrier = join(BASE, `barrier-${counter++}`);
      const children = Array.from({ length: 8 }, () => runChild(root, barrier));
      await new Promise((resolve) => setTimeout(resolve, 500));
      writeFileSync(barrier, 'go');
      const outcomes = await Promise.all(children);
      assert.ok(outcomes.every((outcome) => outcome.ok), 'every process obtained the key');
      assert.equal(outcomes.filter((outcome) => outcome.created).length, 1);
      assert.equal(new Set(outcomes.map((outcome) => outcome.ref)).size, 1);
      assert.equal(refOf(loadOrCreateSessionKey({ root })), outcomes[0]?.ref);
      assert.deepEqual(readdirSync(root), [KEY_DIRECTORY_NAME], 'no staging directory is left behind');
    });
  });

  describe('interrupted initialization', () => {
    it('ignores a leftover staging directory, even one holding a key', () => {
      const root = freshRoot();
      const staging = join(root, '.session-key.staging-00000000-0000-4000-8000-000000000000');
      mkdirSync(staging, { recursive: true });
      writeFileSync(join(staging, KEY_FILE_NAME), encodeKeyFile(TEST_KEY_MATERIAL));
      mkdirSync(join(root, '.session-key.staging-11111111-1111-4111-8111-111111111111'));
      const result = loadOrCreateSessionKey({ root });
      assert.ok(result.ok && result.created);
      const stagedRef = deriveSessionRef(createSecretKey(TEST_KEY_MATERIAL), 'claude-code', CHILD_SESSION_ID);
      assert.ok(stagedRef.ok);
      assert.notEqual(refOf(result), stagedRef.sessionRef);
    });

    it('never leaves a corrupt or missing key when a first run is killed at any point', async (t) => {
      const outcomes: string[] = [];
      for (const delay of [0, 150, 300, 450, 600, 750, 900, 1100, 1400]) {
        const root = freshRoot();
        const child = spawn(process.execPath, [CHILD, root], { stdio: 'ignore', windowsHide: true });
        const exited = new Promise((resolve) => child.on('close', resolve));
        await new Promise((resolve) => setTimeout(resolve, delay));
        child.kill();
        await exited;
        const committed = existsSync(keyDirectoryOf(root));
        const result = loadOrCreateSessionKey({ root });
        assert.ok(result.ok, `load after a kill at ${delay} ms must succeed`);
        assert.equal(result.created, !committed);
        assert.equal(refOf(loadOrCreateSessionKey({ root })), refOf(result));
        outcomes.push(committed ? 'after-commit' : 'before-commit');
      }
      // Both interruption windows should normally be exercised; report what happened.
      t.diagnostic(`kill outcomes: ${outcomes.join(', ')}`);
      assert.ok(outcomes.includes('before-commit'));
    });
  });

  describe('missing keys are never regenerated', () => {
    it('reports a deleted key file as key_missing, repeatedly, without recreating it', () => {
      const { root } = initialized();
      unlinkSync(keyFileOf(root));
      assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'key_missing');
      assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'key_missing');
      assert.deepEqual(readdirSync(keyDirectoryOf(root)), []);
    });
  });

  describe('corrupted keys are never replaced', () => {
    const variants: [string, (valid: Buffer) => Buffer][] = [
      ['an empty file', () => Buffer.alloc(0)],
      ['a truncated file', (valid) => valid.subarray(0, KEY_FILE_BYTES - 1)],
      ['an over-long file', (valid) => Buffer.concat([valid, Buffer.from([0])])],
      ['a wrong magic', (valid) => Buffer.concat([Buffer.from('XXXX'), valid.subarray(4)])],
      ['a wrong version', (valid) => Buffer.concat([valid.subarray(0, 4), Buffer.from([2]), valid.subarray(5)])],
      ['a flipped key bit', (valid) => Buffer.from(valid.map((byte, i) => (i === 10 ? byte ^ 1 : byte)))],
      ['a flipped checksum bit', (valid) => Buffer.from(valid.map((byte, i) => (i === 60 ? byte ^ 1 : byte)))],
      ['an all-zero key with a valid checksum', () => encodeKeyFile(Buffer.alloc(32))],
      ['random bytes of the right length', () => crypto.randomBytes(KEY_FILE_BYTES)],
    ];
    for (const [name, corrupt] of variants) {
      it(`reports ${name} as key_corrupt and leaves the file untouched`, () => {
        const { root } = initialized();
        const corrupted = corrupt(readFileSync(keyFileOf(root)));
        writeFileSync(keyFileOf(root), corrupted);
        assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'key_corrupt');
        assert.ok(readFileSync(keyFileOf(root)).equals(corrupted));
      });
    }
  });

  describe('inaccessible and insecure storage fails closed', () => {
    it('reports a key the user may not read as key_inaccessible and leaves it untouched', () => {
      const { root } = initialized();
      const before = readFileSync(keyFileOf(root));
      icacls(keyFileOf(root), '/deny', `*${USER_SID}:(RD)`);
      try {
        assertNoOutput(() => assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'key_inaccessible'));
      } finally {
        icacls(keyFileOf(root), '/remove:d', `*${USER_SID}`);
      }
      assert.ok(readFileSync(keyFileOf(root)).equals(before));
      assert.ok(loadOrCreateSessionKey({ root }).ok, 'the original key loads again once access is restored');
    });

    const weakened: [string, (root: string) => void][] = [
      ['read access granted to Everyone', (root) => icacls(keyDirectoryOf(root), '/grant', '*S-1-1-0:(OI)(CI)(R)')],
      ['read access granted to Users', (root) => icacls(keyFileOf(root), '/grant', '*S-1-5-32-545:(R)')],
      ['inheritance re-enabled on the directory', (root) => icacls(keyDirectoryOf(root), '/inheritance:e')],
    ];
    for (const [name, weaken] of weakened) {
      it(`reports ${name} as insecure_storage and does not use or replace the key`, () => {
        const { root } = initialized();
        const before = readFileSync(keyFileOf(root));
        weaken(root);
        assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'insecure_storage');
        assert.ok(readFileSync(keyFileOf(root)).equals(before));
      });
    }

    it('rejects a second hard link to the key file', () => {
      const { root } = initialized();
      const copy = join(BASE, `hardlink-${counter++}.bin`);
      linkSync(keyFileOf(root), copy);
      try {
        assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'insecure_storage');
      } finally {
        unlinkSync(copy);
      }
      assert.ok(loadOrCreateSessionKey({ root }).ok);
    });

    it('rejects a key directory that is a junction', () => {
      const { root: target } = initialized();
      const root = freshRoot();
      mkdirSync(root, { recursive: true });
      const made = spawnSync('cmd.exe', ['/d', '/c', 'mklink', '/J', keyDirectoryOf(root), keyDirectoryOf(target)], {
        windowsHide: true,
      });
      assert.equal(made.status, 0);
      assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'insecure_storage');
    });

    it('rejects an application directory that is a junction', () => {
      const { root: target } = initialized();
      const root = freshRoot();
      mkdirSync(join(root, '..'), { recursive: true });
      const made = spawnSync('cmd.exe', ['/d', '/c', 'mklink', '/J', root, target], { windowsHide: true });
      assert.equal(made.status, 0);
      assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'insecure_storage');
    });

    it('rejects a key file that is a symbolic link', (t) => {
      const { root } = initialized();
      const real = join(BASE, `real-${counter++}.bin`);
      writeFileSync(real, readFileSync(keyFileOf(root)));
      unlinkSync(keyFileOf(root));
      try {
        symlinkSync(real, keyFileOf(root), 'file');
      } catch {
        t.skip('creating symbolic links is not permitted for this user');
        return;
      }
      assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'insecure_storage');
    });

    it('rejects a key directory that is a file, and a key file that is a directory', () => {
      const a = freshRoot();
      mkdirSync(a, { recursive: true });
      writeFileSync(keyDirectoryOf(a), 'x');
      assert.equal(codeOf(loadOrCreateSessionKey({ root: a })), 'insecure_storage');
      const b = freshRoot();
      mkdirSync(keyFileOf(b), { recursive: true });
      assert.equal(codeOf(loadOrCreateSessionKey({ root: b })), 'insecure_storage');
    });

    it('reports an empty key directory as key_missing', () => {
      const root = freshRoot();
      mkdirSync(keyDirectoryOf(root), { recursive: true });
      assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'key_missing');
    });
  });

  describe('protection check failures fail closed', () => {
    function withSpawnSync(replacement: typeof spawnSync, fn: () => void): void {
      const replaced = mock.method(childProcess, 'spawnSync', replacement);
      syncBuiltinESMExports();
      try {
        fn();
      } finally {
        replaced.mock.restore();
        syncBuiltinESMExports();
      }
    }
    const failing = (() => ({ status: 1, stdout: '', stderr: '', error: undefined })) as unknown as typeof spawnSync;
    const throwing = (() => {
      throw new Error('spawn failed');
    }) as unknown as typeof spawnSync;
    const garbage = (() => ({ status: 0, stdout: 'not json', stderr: '' })) as unknown as typeof spawnSync;

    for (const [name, replacement] of [
      ['fails', failing],
      ['cannot start', throwing],
      ['returns garbage', garbage],
    ] as const) {
      it(`reports verification_failed for an existing key when PowerShell ${name}`, () => {
        const { root } = initialized();
        withSpawnSync(replacement, () => assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'verification_failed'));
        assert.ok(loadOrCreateSessionKey({ root }).ok);
      });

      it(`creates nothing when PowerShell ${name} during initialization`, () => {
        const root = freshRoot();
        withSpawnSync(replacement, () =>
          assert.equal(codeOf(loadOrCreateSessionKey({ root })), 'initialization_failed'),
        );
        assert.deepEqual(readdirSync(root), [], 'no key directory and no staging directory remain');
      });
    }
  });

  describe('key leakage prevention', () => {
    it('never exposes key material, paths or the user name in results, errors or output', () => {
      const { root, result, material } = initialized();
      const secrets = sensitive(root, material);
      const results: KeyStoreResult[] = [result];
      assertNoOutput(() => {
        results.push(loadOrCreateSessionKey({ root }));
        writeFileSync(keyFileOf(root), Buffer.concat([readFileSync(keyFileOf(root)), Buffer.from([1])]));
        results.push(loadOrCreateSessionKey({ root }));
        unlinkSync(keyFileOf(root));
        results.push(loadOrCreateSessionKey({ root }));
      });
      assert.deepEqual(
        results.map((r) => (r.ok ? 'ok' : r.error.code)),
        ['ok', 'ok', 'key_corrupt', 'key_missing'],
      );
      assertExcludes(results, secrets);
    });

    it('never passes key material to PowerShell', () => {
      const calls: unknown[] = [];
      const real = childProcess.spawnSync;
      const replaced = mock.method(childProcess, 'spawnSync', ((...args: Parameters<typeof spawnSync>) => {
        calls.push(args);
        return real(...args);
      }) as typeof spawnSync);
      syncBuiltinESMExports();
      let root: string;
      try {
        root = freshRoot();
        assert.ok(loadOrCreateSessionKey({ root }).ok);
        assert.ok(loadOrCreateSessionKey({ root }).ok);
      } finally {
        replaced.mock.restore();
        syncBuiltinESMExports();
      }
      assert.ok(calls.length >= 3);
      const material = storedMaterial(root);
      assertExcludes(calls, [material, readFileSync(keyFileOf(root))]);
    });

    it('clears the generated, written and read key buffers it owns', () => {
      const generated: Buffer[] = [];
      const written: Buffer[] = [];
      const read: Buffer[] = [];
      const realRandomBytes = crypto.randomBytes;
      const realWriteSync = fs.writeSync;
      const realReadSync = fs.readSync;
      const mocks = [
        mock.method(crypto, 'randomBytes', ((size: number) => {
          const bytes = realRandomBytes(size);
          generated.push(bytes);
          return bytes;
        }) as typeof crypto.randomBytes),
        mock.method(fs, 'writeSync', ((fd: number, buffer: Buffer, ...rest: unknown[]) => {
          written.push(buffer);
          return (realWriteSync as (...args: unknown[]) => number)(fd, buffer, ...rest);
        }) as typeof fs.writeSync),
        mock.method(fs, 'readSync', ((fd: number, buffer: Buffer, ...rest: unknown[]) => {
          read.push(buffer);
          return (realReadSync as (...args: unknown[]) => number)(fd, buffer, ...rest);
        }) as typeof fs.readSync),
      ];
      syncBuiltinESMExports();
      let root: string;
      try {
        root = freshRoot();
        assert.ok(loadOrCreateSessionKey({ root }).ok);
        assert.ok(loadOrCreateSessionKey({ root }).ok);
      } finally {
        for (const replaced of mocks) {
          replaced.mock.restore();
        }
        syncBuiltinESMExports();
      }
      const keyBuffers = generated.filter((bytes) => bytes.length === 32);
      const fileBuffers = (buffers: Buffer[]) =>
        buffers.filter((b) => b.length === KEY_FILE_BYTES || b.length === KEY_FILE_BYTES + 1);
      assert.equal(keyBuffers.length, 1, 'one key was generated');
      assert.ok(fileBuffers(written).length >= 1 && fileBuffers(read).length >= 2, 'the key file was written and read');
      for (const buffer of [...keyBuffers, ...fileBuffers(written), ...fileBuffers(read)]) {
        assert.ok(buffer.every((byte) => byte === 0), 'a key buffer was not cleared');
      }
      assert.ok(!storedMaterial(root).every((byte) => byte === 0), 'the stored key itself is intact');
    });
  });
});
