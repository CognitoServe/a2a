import assert from 'node:assert/strict';
import childProcess, { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, mock } from 'node:test';
import { fileURLToPath } from 'node:url';

import { openEventQueue } from '../src/event-queue.js';
import {
  MAX_FRAME_BYTES,
  createLineReader,
  parseSecret,
  pipeNameFor,
  pipePathFor,
  proofFor,
  type Counters,
} from '../src/ipc.js';
import { isOwnerOnlySddl, isRestrictedPipeSddl, windowsPowerShellEnv } from '../src/key-store-windows.js';
import { loadOrCreateSessionKey } from '../src/key-store.js';
import { sendEvent as sendNow, requestStatus, requestStop, type ClientOptions, type EventMetadata } from '../src/reporter-client.js';
import { REJECTION_REASONS, loadCounters, startReporter, type Reporter, type ReporterOptions } from '../src/reporter.js';
import { deriveSessionRef } from '../src/session-ref.js';
import { assertExcludes } from './helpers.js';

const WINDOWS = process.platform === 'win32';
const MAIN = fileURLToPath(new URL('../src/reporter-main.js', import.meta.url));
const CLIENT_CHILD = fileURLToPath(new URL('./reporter-client-child.js', import.meta.url));
const SYSTEM_ROOT = process.env['SystemRoot'] ?? 'C:\\Windows';
const POWERSHELL = join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const ICACLS = join(SYSTEM_ROOT, 'System32', 'icacls.exe');

// ---------------------------------------------------------------------------------------------------------
// Infrastructure

const BASE = mkdtempSync(join(tmpdir(), 'a2a-reporter-test-'));
const children = new Set<ChildProcess>();
after(() => {
  for (const child of children) {
    child.kill();
  }
  if (WINDOWS) {
    spawnSync(ICACLS, [BASE, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  }
  rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let counter = 0;
function freshRoot(): string {
  counter += 1;
  return join(BASE, `case-${counter}`, 'app');
}
const reporterDir = (root: string) => join(root, 'reporter');
const secretPath = (root: string) => join(root, 'reporter', 'ipc-secret');
const countersPath = (root: string) => join(root, 'reporter', 'counters.json');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function powershell(script: string, env: Record<string, string> = {}): string {
  const result = spawnSync(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...windowsPowerShellEnv(), ...env },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, 'test PowerShell command failed');
  return result.stdout.trim();
}
const USER_SID = WINDOWS ? powershell('[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value') : '';
const sddlOf = (path: string) => powershell('(Get-Acl -LiteralPath $env:P).Sddl', { P: path });
function icacls(...args: string[]): void {
  assert.equal(spawnSync(ICACLS, args, { windowsHide: true }).status, 0, 'test icacls command failed');
}

/** Reads a pipe's DACL independently of the reporter, over a client connection that sends nothing. */
function pipeSddl(root: string): string {
  return powershell(
    [
      'Add-Type -AssemblyName System.Core',
      "$p = New-Object System.IO.Pipes.NamedPipeClientStream('.', $env:N, [System.IO.Pipes.PipeAccessRights]'ReadData, ReadPermissions', 'None', 'Identification', 'None')",
      '$p.Connect(3000)',
      "try { $p.GetAccessControl().GetSecurityDescriptorSddlForm('Owner, Group, Access') } finally { $p.Dispose() }",
    ].join('; '),
    { N: pipeNameFor(root) },
  );
}

// Opens a pipe while impersonating a restricted token whose restricting SIDs are the groups any other local
// interactive user also holds (Everyone, Users, Authenticated Users, INTERACTIVE), but not this user's SID.
const OTHER_PRINCIPAL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Core
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class A2ART {
  [StructLayout(LayoutKind.Sequential)] public struct SA { public IntPtr Sid; public uint Attributes; }
  [DllImport("advapi32.dll", SetLastError=true)] public static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t);
  [DllImport("advapi32.dll", SetLastError=true)] public static extern bool CreateRestrictedToken(IntPtr t, uint f, uint nd, IntPtr d, uint np, IntPtr p, uint nr, SA[] r, out IntPtr nt);
  [DllImport("advapi32.dll", SetLastError=true)] public static extern bool DuplicateToken(IntPtr t, int level, out IntPtr d);
  [DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess();
}
'@
$arr = foreach ($v in 'S-1-1-0','S-1-5-32-545','S-1-5-11','S-1-5-4') {
  $s = New-Object System.Security.Principal.SecurityIdentifier($v); $b = New-Object byte[] ($s.BinaryLength); $s.GetBinaryForm($b, 0)
  $h = [Runtime.InteropServices.Marshal]::AllocHGlobal($b.Length); [Runtime.InteropServices.Marshal]::Copy($b, 0, $h, $b.Length)
  $x = New-Object A2ART+SA; $x.Sid = $h; $x }
$tok = [IntPtr]::Zero; $rt = [IntPtr]::Zero; $imp = [IntPtr]::Zero
if (-not [A2ART]::OpenProcessToken([A2ART]::GetCurrentProcess(), 0x000F01FF, [ref]$tok)) { throw 'open' }
if (-not [A2ART]::CreateRestrictedToken($tok, 0, 0, [IntPtr]::Zero, 0, [IntPtr]::Zero, [uint32]$arr.Count, [A2ART+SA[]]$arr, [ref]$rt)) { throw 'restrict' }
if (-not [A2ART]::DuplicateToken($rt, 2, [ref]$imp)) { throw 'dup' }
$out = foreach ($dir in 'InOut','In','Out') {
  $ctx = [System.Security.Principal.WindowsIdentity]::Impersonate($imp)
  try { $p = New-Object System.IO.Pipes.NamedPipeClientStream('.', $env:N, [System.IO.Pipes.PipeDirection]$dir); $p.Connect(2000); $p.Dispose(); "$dir=opened" }
  catch { "$dir=denied" } finally { $ctx.Undo() } }
[Console]::Out.Write($out -join ',')
`;
function otherPrincipalAccess(pipeName: string): string {
  const file = join(BASE, 'other-principal.ps1');
  writeFileSync(file, OTHER_PRINCIPAL_SCRIPT);
  const result = spawnSync(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], {
    env: { ...process.env, N: pipeName },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, 'other-principal script failed');
  return result.stdout.trim();
}

// Effective rights (Windows AuthZ access check, MAXIMUM_ALLOWED) on the pipe's actual security descriptor for
// synthetic principals: this user or another user, each with the groups of a local (INTERACTIVE) or a remote
// (NETWORK) logon. This checks the ACL's effect; it is not a remote connection.
const EFFECTIVE_RIGHTS_SCRIPT = String.raw`# Effective rights on a pipe via Windows AuthZ (AuthzAccessCheck, MAXIMUM_ALLOWED) for synthetic SID sets.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Core
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class A2AAuthz {
  [StructLayout(LayoutKind.Sequential)] public struct LUID { public uint Low; public int High; }
  [StructLayout(LayoutKind.Sequential)] public struct SA { public IntPtr Sid; public uint Attributes; }
  [StructLayout(LayoutKind.Sequential)] public struct REQ { public uint DesiredAccess; public IntPtr Self; public IntPtr Types; public uint TypesLength; public IntPtr Opt; }
  [StructLayout(LayoutKind.Sequential)] public struct REPLY { public uint Length; public IntPtr Granted; public IntPtr Sacl; public IntPtr Error; }
  [DllImport("authz.dll", SetLastError=true)] static extern bool AuthzInitializeResourceManager(uint f, IntPtr a, IntPtr b, IntPtr c, string n, out IntPtr rm);
  [DllImport("authz.dll", SetLastError=true)] static extern bool AuthzInitializeContextFromSid(uint f, byte[] sid, IntPtr rm, IntPtr exp, LUID id, IntPtr arg, out IntPtr ctx);
  [DllImport("authz.dll", SetLastError=true)] static extern bool AuthzAddSidsToContext(IntPtr ctx, SA[] sids, uint n, IntPtr r, uint rn, out IntPtr nctx);
  [DllImport("authz.dll", SetLastError=true)] static extern bool AuthzAccessCheck(uint f, IntPtr ctx, ref REQ req, IntPtr audit, byte[] sd, IntPtr opt, uint optn, ref REPLY reply, IntPtr res);
  public static uint Granted(byte[] sd, byte[] principal, byte[][] groups) {
    IntPtr rm, ctx, ctx2; LUID id = new LUID();
    if (!AuthzInitializeResourceManager(1, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, "a2a", out rm)) throw new Exception("rm " + Marshal.GetLastWin32Error());
    if (!AuthzInitializeContextFromSid(2, principal, rm, IntPtr.Zero, id, IntPtr.Zero, out ctx)) throw new Exception("ctx " + Marshal.GetLastWin32Error());
    SA[] sa = new SA[groups.Length];
    for (int i = 0; i < groups.Length; i++) { IntPtr p = Marshal.AllocHGlobal(groups[i].Length); Marshal.Copy(groups[i], 0, p, groups[i].Length); sa[i].Sid = p; sa[i].Attributes = 0x7; }
    if (!AuthzAddSidsToContext(ctx, sa, (uint)sa.Length, IntPtr.Zero, 0, out ctx2)) throw new Exception("add " + Marshal.GetLastWin32Error());
    REQ req = new REQ(); req.DesiredAccess = 0x02000000;
    REPLY reply = new REPLY(); reply.Length = 1; reply.Granted = Marshal.AllocHGlobal(4); reply.Error = Marshal.AllocHGlobal(4);
    if (!AuthzAccessCheck(0, ctx2, ref req, IntPtr.Zero, sd, IntPtr.Zero, 0, ref reply, IntPtr.Zero)) throw new Exception("check " + Marshal.GetLastWin32Error());
    return (uint)Marshal.ReadInt32(reply.Granted);
  }
}
'@
function Bin($v) { $s = New-Object System.Security.Principal.SecurityIdentifier($v); $b = New-Object byte[] ($s.BinaryLength); $s.GetBinaryForm($b, 0); ,$b }
$p = New-Object System.IO.Pipes.NamedPipeClientStream('.', $env:N, [System.IO.Pipes.PipeAccessRights]'ReadData, ReadPermissions', 'None', 'Identification', 'None')
$p.Connect(3000)
try { $sd = $p.GetAccessControl().GetSecurityDescriptorBinaryForm() } finally { $p.Dispose() }
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$everyoneLocal = @('S-1-1-0', 'S-1-5-32-545', 'S-1-5-11', 'S-1-5-4')        # Everyone, Users, Authenticated Users, INTERACTIVE
$everyoneRemote = @('S-1-1-0', 'S-1-5-32-545', 'S-1-5-11', 'S-1-5-2')       # ... NETWORK instead of INTERACTIVE
$sets = [ordered]@{
  user_local   = @($user, ($everyoneLocal))
  user_network = @($user, ($everyoneRemote))
  other_local  = @('S-1-5-21-1-2-3-1001', ($everyoneLocal))
  other_network = @('S-1-5-21-1-2-3-1001', ($everyoneRemote))
}
$out = foreach ($k in $sets.Keys) { $g = @($sets[$k][1] | ForEach-Object { Bin $_ }); '{0}=0x{1:x}' -f $k, [A2AAuthz]::Granted($sd, (Bin $sets[$k][0]), [byte[][]]$g) }
[Console]::Out.Write($out -join ',')
`;
function effectiveRights(pipeName: string): Record<string, number> {
  const file = join(BASE, 'effective-rights.ps1');
  writeFileSync(file, EFFECTIVE_RIGHTS_SCRIPT);
  const result = spawnSync(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], {
    env: { ...process.env, N: pipeName },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, 'effective-rights script failed');
  return Object.fromEntries(result.stdout.trim().split(',').map((pair) => {
    const [name = '', mask = ''] = pair.split('=');
    return [name, Number.parseInt(mask, 16)];
  }));
}
const FILE_DATA_RIGHTS = 0x1 | 0x2 | 0x4; // read data, write data, create pipe instance

const open: Reporter[] = [];
after(async () => {
  await Promise.all(open.map((reporter) => reporter.close()));
});
/**
 * Waits longer than a hook does: every event is flushed to disk before it is answered, and a busy test computer's disk can
 * stand still for more than a second (EXP-4.83). A real hook keeps such an event and hands it over later; a test would lose it.
 */
const sendEvent = (metadata: EventMetadata, options: ClientOptions) => sendNow(metadata, { timeoutMs: 15_000, ...options });

async function start(root: string, options: Omit<ReporterOptions, 'root'> = {}): Promise<Reporter> {
  const started = await startReporter({ root, ...options });
  assert.ok(started.ok, `start failed: ${started.ok ? '' : JSON.stringify(started.error)}`);
  open.push(started.reporter);
  return started.reporter;
}
async function startFailure(root: string, options: Omit<ReporterOptions, 'root'> = {}) {
  const started = await startReporter({ root, ...options });
  if (started.ok) {
    await started.reporter.close(); // never leave an unexpected reporter running
  }
  assert.equal(started.ok, false);
  return started.ok ? undefined : started.error;
}

/** Resolves with the connection error code, or 'connected'. */
function probe(root: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(pipePathFor(root));
    socket.on('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.on('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'));
  });
}

const event = (hookEventName = 'PreToolUse', sessionId: string = randomUUID()) => ({ hookEventName, sessionId });

function storedEvents(root: string) {
  const opened = openEventQueue({ root });
  assert.ok(opened.ok);
  const read = opened.queue.readBatch(1000);
  assert.ok(read.ok);
  return read.events;
}

function rejected(counters: Counters, nonZeroOnly = true): Record<string, number> {
  return Object.fromEntries(Object.entries(counters.rejected).filter(([, n]) => !nonZeroOnly || n > 0));
}

interface RawOptions {
  /** The first line to send; `null` sends nothing. Defaults to a valid hello. */
  readonly hello?: string | Buffer | null;
  /** Builds the request line from the challenge. */
  readonly request?: (ctx: { clientNonce: string; serverNonce: string; secret: Buffer }) => string | Buffer;
  /** Close the connection right after sending this instead of waiting for a response. */
  readonly closeAfter?: 'hello' | 'request';
  readonly waitMs?: number;
}

/** Speaks the protocol by hand so that malformed and hostile requests can be sent. */
function raw(root: string, options: RawOptions = {}): Promise<Record<string, unknown>[]> {
  const clientNonce = randomBytes(32).toString('hex');
  return new Promise((resolve) => {
    const frames: Record<string, unknown>[] = [];
    const socket = net.connect(pipePathFor(root));
    let buffer = '';
    const done = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(frames);
    };
    const timer = setTimeout(done, options.waitMs ?? 4_000);
    socket.on('error', done);
    socket.on('close', done);
    socket.on('connect', () => {
      const hello = options.hello === undefined ? `${JSON.stringify({ v: 1, type: 'hello', nonce: clientNonce })}\n` : options.hello;
      if (hello !== null) {
        socket.write(hello);
      }
      if (options.closeAfter === 'hello') {
        setTimeout(done, 100);
      }
    });
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const frame = JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>;
        buffer = buffer.slice(newline + 1);
        frames.push(frame);
        if (frame['type'] === 'challenge' && options.request !== undefined) {
          const secret = parseSecret(readFileSync(secretPath(root)));
          assert.ok(secret !== undefined);
          socket.write(options.request({ clientNonce, serverNonce: String(frame['nonce']), secret }));
          if (options.closeAfter === 'request') {
            setTimeout(done, 100);
          }
        }
        newline = buffer.indexOf('\n');
      }
    });
  });
}

const eventLine = (ctx: { clientNonce: string; serverNonce: string; secret: Buffer }, fields: Record<string, unknown> = {}) =>
  `${JSON.stringify({
    v: 1,
    type: 'event',
    proof: proofFor(ctx.secret, 'client', ctx.clientNonce, ctx.serverNonce),
    hook_event_name: 'Stop',
    session_id: randomUUID(),
    ...fields,
  })}\n`;

function startChild(root: string) {
  const child = spawn(process.execPath, [MAIN, '--root', root], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  children.add(child);
  let stderr = '';
  let stdout = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
  const ready = new Promise<string>((resolve) => {
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.includes('\n')) {
        resolve(stderr.split('\n')[0] ?? '');
      }
    });
    child.on('close', () => resolve(stderr.split('\n')[0] ?? ''));
  });
  const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
  return { child, ready, exited, output: () => ({ stdout, stderr }) };
}

function runClients(root: string, count: string, processes: number, barrier = '-') {
  return Array.from({ length: processes }, () => {
    const child = spawn(process.execPath, [CLIENT_CHILD, root, count, barrier], {
      env: { ...process.env, A2A_REPORTER_CHILD: '1' },
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    children.add(child);
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    const done = new Promise<string[]>((resolve) =>
      child.on('close', () => resolve(stdout.split('\n').filter((line) => line.startsWith('R ')).map((line) => line.slice(2)))),
    );
    return { done, kill: () => child.kill() };
  });
}

/** Replaces the pipe DACL check's PowerShell child (recognised by its environment); other spawns are untouched. */
function withPipeCheckReplaced<T>(
  replace: (original: typeof spawn, args: [string, string[], object]) => ChildProcess,
  fn: () => Promise<T>,
): Promise<T> {
  const original = childProcess.spawn;
  const replaced = mock.method(childProcess, 'spawn', ((...args: Parameters<typeof spawn>) => {
    const options = args[2] as { env?: Record<string, string> } | undefined;
    if (options?.env?.['A2A_PIPE_NAME'] !== undefined) {
      return replace(original, args as [string, string[], object]);
    }
    return original(...(args as [string, string[], object]));
  }) as unknown as typeof spawn);
  syncBuiltinESMExports();
  return fn().finally(() => {
    replaced.mock.restore();
    syncBuiltinESMExports();
  });
}

/** Makes the check fail (a real child that exits with 1). `onCheck` runs when the check would start. */
function withPipeRestrictionFailing<T>(fn: () => Promise<T>, onCheck: () => void = () => undefined): Promise<T> {
  return withPipeCheckReplaced((original) => {
    onCheck();
    return original(process.execPath, ['-e', 'process.exit(1)'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  }, fn);
}

/** Runs the real check, but only after `delayMs`, to hold the reporter in its start-up window. */
function withPipeRestrictionDelayed<T>(delayMs: number, fn: () => Promise<T>): Promise<T> {
  const script =
    "const [ms, exe, ...rest] = process.argv.slice(1); setTimeout(() => { const r = require('node:child_process').spawnSync(exe, rest, { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }, Number(ms));";
  return withPipeCheckReplaced(
    (original, [executable, args, options]) => original(process.execPath, ['-e', script, String(delayMs), executable, ...args], options),
    fn,
  );
}

// ---------------------------------------------------------------------------------------------------------

describe('IPC primitives', () => {
  it('accepts only the exact restricted pipe DACL: Deny NETWORK first, OWNER RIGHTS entry, user (F1)', () => {
    const user = 'S-1-5-21-1-2-3-1001';
    const deny = '(D;;0x1f019f;;;NU)';
    const ownerRights = '(A;;0x120000;;;OW)';
    const allow = `(A;;0x1f019f;;;${user})`;
    assert.equal(isRestrictedPipeSddl(`O:${user}G:${user}D:P${deny}${ownerRights}${allow}`, user), true);
    assert.equal(isRestrictedPipeSddl(`O:${user}G:S-1-5-21-9-9-9-513D:P${deny}${ownerRights}${allow}`, user), true, 'any group');
    for (const bad of [
      `O:${user}G:${user}D:P${allow}`, // owner-only but no Deny NETWORK (Stage 1.5.1)
      `O:${user}G:${user}D:P${deny}${allow}`, // no OWNER RIGHTS entry: implicit owner rights remain
      `O:${user}G:${user}D:P${ownerRights}${allow}${deny}`, // Deny after Allow
      `O:${user}G:${user}D:P(D;;FR;;;NU)${ownerRights}${allow}`, // partial Deny
      `O:${user}G:${user}D:P${deny}(A;;0x1f019f;;;OW)${allow}`, // OWNER RIGHTS with more than read-permissions
      `O:${user}G:${user}D:${deny}${ownerRights}${allow}`, // not protected
      `O:${user}G:${user}D:P${deny}${ownerRights}${allow}(A;;FR;;;WD)`, // extra Allow
      `O:BAG:${user}D:P${deny}${ownerRights}${allow}`, // other owner
      `O:${user}G:${user}D:P${deny}${ownerRights}${allow}S:(ML;;NW;;;LW)`, // trailing parts
    ]) {
      assert.equal(isRestrictedPipeSddl(bad, user), false, bad);
    }
  });

  it('client returns invalid_argument for bad options and never rejects (F3)', async () => {
    const bad: unknown[] = [
      { root: 5 },
      { root: {} },
      { root: '' },
      { root: 'relative\\app' },
      { root: 'C:\\a\0b' },
      { root: ['C:\\a'] },
      { timeoutMs: '5' },
      { timeoutMs: 0 },
      { timeoutMs: 1.5 },
      null,
      'C:\\a',
    ];
    for (const options of bad) {
      const results = await Promise.all([
        sendNow(event(), options as never).catch(() => 'rejected'),
        requestStatus(options as never).catch(() => 'rejected'),
      ]);
      assert.deepEqual(results, [{ ok: false, code: 'invalid_argument' }, { ok: false, code: 'invalid_argument' }], JSON.stringify(options));
    }
    for (const metadata of [null, 'x', { hookEventName: 1, sessionId: 'x' }, {}]) {
      assert.deepEqual(await sendEvent(metadata as never, { root: 'C:\\a' }).catch(() => 'rejected'), { ok: false, code: 'invalid_argument' });
    }
  });

  it('derives a fixed pipe name per root that reveals nothing about the user or path', () => {
    const name = pipeNameFor('C:\\Users\\someone\\.a2a');
    assert.match(name, /^a2a-reporter-[0-9a-f]{32}$/);
    assert.equal(pipeNameFor('c:\\users\\SOMEONE\\.a2a\\'), name, 'case and trailing separator do not matter');
    assert.notEqual(pipeNameFor('C:\\Users\\other\\.a2a'), name);
    assert.equal(pipePathFor('C:\\x'), `\\\\.\\pipe\\${pipeNameFor('C:\\x')}`);
  });

  it('binds proofs to the side and both nonces', () => {
    const secret = randomBytes(32);
    const [a, b] = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
    const server = proofFor(secret, 'server', a, b);
    assert.notEqual(proofFor(secret, 'client', a, b), server);
    assert.notEqual(proofFor(secret, 'server', b, a), server);
    assert.notEqual(proofFor(randomBytes(32), 'server', a, b), server);
  });

  it('bounds lines', () => {
    const reader = createLineReader();
    assert.deepEqual(reader.push(Buffer.from('ab\ncd')), [Buffer.from('ab')]);
    assert.deepEqual(reader.push(Buffer.from('e\n')), [Buffer.from('cde')]);
    assert.equal(createLineReader().push(Buffer.alloc(MAX_FRAME_BYTES + 1, 0x61)), 'oversized');
    assert.equal(createLineReader().push(Buffer.from(`${'a'.repeat(MAX_FRAME_BYTES + 1)}\n`)), 'oversized');
  });

  it('accepts only a well-formed secret file', () => {
    const hex = randomBytes(32).toString('hex');
    assert.ok(parseSecret(Buffer.from(`${hex}\n`))?.equals(Buffer.from(hex, 'hex')));
    for (const bad of [hex, `${hex}\n\n`, `${hex.toUpperCase()}\n`, `${hex.slice(1)}x\n`, '']) {
      assert.equal(parseSecret(Buffer.from(bad)), undefined);
    }
  });
});

describe('startReporter: arguments and platform', () => {
  it('refuses unsupported platforms and bad options without creating anything', async () => {
    const root = freshRoot();
    assert.deepEqual(await startFailure(root, { platform: 'linux' }), { code: 'unsupported_platform' });
    assert.deepEqual(await startFailure('relative'), { code: 'invalid_location' });
    for (const options of [{ maxConnections: 3 }, { requestTimeoutMs: 1 }, { countersFlushMs: 1.5 }] as const) {
      assert.deepEqual(await startFailure(root, options), { code: 'invalid_argument' });
    }
    assert.equal(existsSync(root), false);
  });
});

describe('reporter on Windows', { skip: !WINDOWS }, () => {
  describe('start-up and shutdown', () => {
    it('starts, serves, refuses a second instance, and shuts down cleanly', async () => {
      const root = freshRoot();
      const reporter = await start(root);
      assert.equal(existsSync(secretPath(root)), true);
      assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false });
      assert.deepEqual(await startFailure(root), { code: 'already_running' });
      assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false }, 'the first one still serves');

      await reporter.close();
      assert.equal(existsSync(secretPath(root)), false, 'the secret is removed');
      assert.equal(await probe(root), 'ENOENT', 'the pipe is gone');
      assert.deepEqual(await sendEvent(event(), { root }), { ok: false, code: 'unavailable' });
      const saved = loadCounters(countersPath(root));
      assert.equal(saved?.accepted, 2, 'counters are saved at shutdown');

      const restarted = await start(root);
      assert.equal(restarted.counters().accepted, 2, 'counters survive a restart');
      assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false });
      await restarted.close();
      assert.equal(storedEvents(root).length, 3);
    });

    it('lets an open request finish during shutdown', async () => {
      const root = freshRoot();
      const reporter = await start(root);
      const pending = raw(root, { request: (ctx) => eventLine(ctx) });
      await sleep(50);
      const [frames] = await Promise.all([pending, reporter.close()]);
      assert.deepEqual(frames.at(-1), { v: 1, type: 'result', ok: true, duplicate: false });
      assert.equal(storedEvents(root).length, 1);
    });

    it('runs as a process and reports only fixed status lines', async () => {
      const root = freshRoot();
      const first = startChild(root);
      assert.equal(await first.ready, 'a2a-reporter: ready');
      const second = startChild(root);
      assert.equal(await second.ready, 'a2a-reporter: start-up failed (already_running)');
      assert.equal(await second.exited, 1);
      assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false });
      first.child.kill();
      await first.exited;
      assert.equal(first.output().stdout, '');
      assert.equal(first.output().stderr, 'a2a-reporter: ready\n');
    });
  });

  describe('owner-restricted IPC', () => {
    it('restricts the pipe to the current user (independent Get-AccessControl read)', async () => {
      const root = freshRoot();
      await start(root);
      const sddl = pipeSddl(root);
      assert.ok(isRestrictedPipeSddl(sddl, USER_SID), 'exact restricted DACL');
      assert.match(sddl, new RegExp(`D:P\\(D;;0x1f019f;;;NU\\)\\(A;;0x120000;;;OW\\)\\(A;;0x1f019f;;;${USER_SID}\\)$`), 'F1 DACL');
      assert.ok(isRestrictedPipeSddl(sddl, USER_SID));
      assert.doesNotMatch(sddl, /;;;(WD|AN|BA|SY)\)/);
    });

    it('gives remote (NETWORK) logons, even of this user, no access: effective rights via AuthZ (F1)', async () => {
      // Control: under the default DACL a remote logon of this user and another local user do get access.
      const controlRoot = freshRoot();
      const control = net.createServer((socket) => socket.destroy());
      await new Promise<void>((resolve) => control.listen(pipePathFor(controlRoot), resolve));
      try {
        const before = effectiveRights(pipeNameFor(controlRoot));
        assert.notEqual((before['user_network'] ?? 0) & FILE_DATA_RIGHTS, 0);
        assert.equal(before['other_local'], 0x120089, 'Everyone read');
      } finally {
        control.close();
      }
      const root = freshRoot();
      await start(root);
      const rights = effectiveRights(pipeNameFor(root));
      assert.equal(rights['user_local'], 0x1f019f, 'this user, local logon: full control');
      assert.equal(rights['user_network'], 0, 'this user, remote logon: nothing, not even implicit owner rights');
      assert.equal(rights['other_local'], 0);
      assert.equal(rights['other_network'], 0);
      assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false }, 'local use unaffected');
    });

    it('refuses a principal without this user SID in every access mode (and the check detects access)', async () => {
      // Control: a pipe with the default DACL (Everyone and Anonymous read) is readable by that principal.
      const controlRoot = freshRoot();
      const control = net.createServer((socket) => socket.destroy());
      await new Promise<void>((resolve) => control.listen(pipePathFor(controlRoot), resolve));
      try {
        assert.equal(otherPrincipalAccess(pipeNameFor(controlRoot)), 'InOut=denied,In=opened,Out=denied');
      } finally {
        control.close();
      }
      const root = freshRoot();
      await start(root);
      assert.equal(otherPrincipalAccess(pipeNameFor(root)), 'InOut=denied,In=denied,Out=denied');
      assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false }, 'the user still can');
    });

    it('keeps the secret in the owner-only reporter directory', async () => {
      const root = freshRoot();
      await start(root);
      assert.match(sddlOf(reporterDir(root)), new RegExp(`^O:${USER_SID}G:[^D]+D:PAI\\(A;OICI;FA;;;${USER_SID}\\)$`));
      for (const path of [secretPath(root), countersPath(root), join(reporterDir(root), 'reporter-id')]) {
        assert.equal(isOwnerOnlySddl(sddlOf(path), USER_SID, false), true);
      }
      assert.deepEqual(readdirSync(reporterDir(root)).sort(), ['alive.json', 'counters.json', 'ipc-secret', 'live.json', 'reporter-id', 'spool']);
      // The installation ID is a random UUID and survives a restart (D-033).
      const id = readFileSync(join(reporterDir(root), 'reporter-id'), 'utf8');
      assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\n$/);
    });

    it('rejects requests with a wrong, reflected or missing proof and stores nothing', async () => {
      const root = freshRoot();
      const reporter = await start(root);
      const proofs: ((ctx: { clientNonce: string; serverNonce: string; secret: Buffer }) => string)[] = [
        () => randomBytes(32).toString('hex'),
        (ctx) => proofFor(ctx.secret, 'server', ctx.clientNonce, ctx.serverNonce),
        (ctx) => proofFor(randomBytes(32), 'client', ctx.clientNonce, ctx.serverNonce),
        (ctx) => proofFor(ctx.secret, 'client', ctx.serverNonce, ctx.clientNonce),
      ];
      for (const proof of proofs) {
        const frames = await raw(root, { request: (ctx) => eventLine(ctx, { proof: proof(ctx) }) });
        assert.deepEqual(frames.at(-1), { v: 1, type: 'result', ok: false, code: 'unauthorized' });
      }
      assert.deepEqual(rejected(reporter.counters()), { unauthorized: 4 });
      assert.equal(storedEvents(root).length, 0);
    });

    it('never sends event data to a process impersonating the reporter', async () => {
      const root = freshRoot();
      const reporter = await start(root);
      await reporter.close();
      writeFileSync(secretPath(root), `${randomBytes(32).toString('hex')}\n`); // a stale secret, as after a crash
      const sessionId = randomUUID();
      const behaviours: ((socket: net.Socket, hello: Record<string, unknown>) => void)[] = [
        (socket) => socket.write(`${JSON.stringify({ v: 1, type: 'challenge', nonce: 'a'.repeat(64), proof: 'b'.repeat(64) })}\n`),
        (socket, hello) =>
          socket.write(
            `${JSON.stringify({ v: 1, type: 'challenge', nonce: 'a'.repeat(64), proof: proofFor(randomBytes(32), 'server', String(hello['nonce']), 'a'.repeat(64)) })}\n`,
          ),
        (socket) => socket.write(`${JSON.stringify({ v: 1, type: 'result', ok: true, duplicate: false })}\n`),
        (socket) => socket.end(),
      ];
      for (const behave of behaviours) {
        let received = '';
        const impostor = net.createServer((socket) => {
          socket.on('data', (chunk: Buffer) => {
            const first = received === '';
            received += chunk.toString('utf8');
            if (first) {
              behave(socket, JSON.parse(received) as Record<string, unknown>);
            }
          });
          socket.on('error', () => undefined);
        });
        await new Promise<void>((resolve) => impostor.listen(pipePathFor(root), resolve));
        try {
          const result = await sendEvent(event('Stop', sessionId), { root });
          assert.equal(result.ok, false);
          // A peer that closes without a frame is indistinguishable from no reporter at all.
          assert.ok(['server_unverified', 'unavailable'].includes(result.ok ? '' : result.code));
        } finally {
          await new Promise((resolve) => impostor.close(resolve));
        }
        assert.match(received, /^\{"v":1,"type":"hello","nonce":"[0-9a-f]{64}"\}\n$/, 'only the hello was sent');
        assertExcludes(received, [sessionId, 'Stop']);
      }
    });
  });

  describe('event persistence', () => {
    it('normalizes and persists events with the derived session reference', async () => {
      const root = freshRoot();
      await start(root);
      const sessionId = randomUUID();
      const names = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Stop', 'StopFailure', 'SessionEnd'];
      for (const name of names) {
        assert.deepEqual(await sendEvent(event(name, sessionId), { root }), { ok: true, duplicate: false });
      }
      assert.deepEqual(await sendEvent(event('Stop', sessionId.toUpperCase()), { root }), { ok: true, duplicate: false });
      const key = loadOrCreateSessionKey({ root });
      assert.ok(key.ok);
      const ref = deriveSessionRef(key.key, 'claude-code', sessionId);
      assert.ok(ref.ok);
      const events = storedEvents(root);
      assert.equal(events.length, 10);
      assert.ok(events.every((e) => e.session_ref === ref.sessionRef && e.provider === 'claude-code'));
      assert.deepEqual(
        [...new Set(events.map((e) => e.event_type))].sort(),
        ['agent_stop', 'agent_turn_failure', 'permission_request', 'prompt_submit', 'session_end', 'session_start', 'tool_use_end', 'tool_use_failure', 'tool_use_start'],
      );
    });

    it('reports status with counters and queue size', async () => {
      const root = freshRoot();
      await start(root);
      await sendEvent(event(), { root });
      await sendEvent(event('Nope'), { root });
      const status = await requestStatus({ root });
      assert.ok(status.ok);
      assert.equal(status.queued, 1);
      assert.equal(status.counters.accepted, 1);
      assert.equal(status.counters.rejected.unsupported_event, 1);
    });
  });

  describe('stop request', () => {
    it('is passed on once with the run’s secret, and refused by a reporter that does not offer it', async () => {
      const root = freshRoot();
      let stops = 0;
      await start(root, { onStopRequest: () => (stops += 1) });
      assert.deepEqual(await requestStop({ root }), { ok: true });
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(stops, 1);
      const other = freshRoot();
      await start(other);
      assert.deepEqual(await requestStop({ root: other }), { ok: false, code: 'malformed_request' });
      assert.ok((await requestStatus({ root: other })).ok);
      assert.deepEqual(await requestStop({ root: freshRoot() }), { ok: false, code: 'unavailable' });
    });
  });

  describe('concurrent clients', () => {
    it('accepts 60 simultaneous in-process requests (below the default limit of 64)', async () => {
      const root = freshRoot();
      // Both sides are patient: this is about being accepted, not about how fast a busy computer is. On GitHub's, 60 events took 6 s, and the
      // reporter turned the last ones away after its usual 2 s (EXP-4.80). A hook keeps such an event and hands it over later.
      const reporter = await start(root, { requestTimeoutMs: 20_000 });
      const results = await Promise.all(Array.from({ length: 60 }, () => sendEvent(event(), { root, timeoutMs: 20_000 })));
      assert.deepEqual([...new Set(results.map((r) => (r.ok ? `ok:${r.duplicate}` : r.code)))], ['ok:false']);
      assert.equal(reporter.counters().accepted, 60);
      assert.deepEqual(rejected(reporter.counters()), {});
      assert.equal(storedEvents(root).length, 60);
    });

    it('accepts events from 8 client processes at once', async () => {
      const root = freshRoot();
      const reporter = await start(root, { requestTimeoutMs: 20_000 });
      const barrier = join(BASE, `barrier-${counter++}`);
      const clients = runClients(root, '25', 8, barrier);
      await sleep(300);
      writeFileSync(barrier, 'go');
      const lines = (await Promise.all(clients.map((c) => c.done))).flat();
      assert.equal(lines.length, 200);
      assert.ok(lines.every((line) => line === 'new'), [...new Set(lines)].join(','));
      assert.equal(reporter.counters().accepted, 200);
      assert.equal(storedEvents(root).length, 200);
    });

    it('makes room for a request when only silent connections fill it, and counts the one it drops (PR-13)', async () => {
      const root = freshRoot();
      const reporter = await start(root, { maxConnections: 4, requestTimeoutMs: 3_000 });
      const idle = Array.from({ length: 4 }, () => raw(root, { hello: null, waitMs: 1_500 }));
      await sleep(300);
      assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false });
      await Promise.all(idle);
      await sleep(100);
      assert.deepEqual(rejected(reporter.counters()), { connection_limit: 1 });
      assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false }, 'serves again afterwards');
    });
  });

  describe('malformed and oversized requests', () => {
    const SECRET = ['sk', 'ant', 'api03', 'SYNTHETICx0x0'].join('-');
    it('rejects each kind with a fixed code, stores nothing and counts every one', async () => {
      const root = freshRoot();
      const reporter = await start(root, { requestTimeoutMs: 500 });
      const cases: [RawOptions, string][] = [
        [{ hello: 'not json\n' }, 'malformed_request'],
        [{ hello: '{"v":1,"type":"hello"}\n' }, 'malformed_request'],
        [{ hello: `{"v":2,"type":"hello","nonce":"${'a'.repeat(64)}"}\n` }, 'malformed_request'],
        [{ hello: `{"v":1,"type":"hello","nonce":"${'A'.repeat(64)}"}\n` }, 'malformed_request'],
        [{ hello: `{"v":1,"type":"hello","nonce":"${'a'.repeat(64)}","extra":1}\n` }, 'malformed_request'],
        [{ hello: Buffer.from([0x7b, 0xff, 0x7d, 0x0a]) }, 'malformed_request'],
        [{ hello: 'x'.repeat(MAX_FRAME_BYTES + 1) }, 'oversized_request'],
        [{ hello: `${'x'.repeat(MAX_FRAME_BYTES + 1)}\n` }, 'oversized_request'],
        [{ request: (ctx) => eventLine(ctx, { prompt: `use ${SECRET}` }) }, 'malformed_request'],
        [{ request: (ctx) => eventLine(ctx, { tool_input: { command: SECRET } }) }, 'malformed_request'],
        [{ request: (ctx) => eventLine(ctx).replace('"hook_event_name":"Stop"', '"hook_event_name":"Stop","hook_event_name":"Stop"') }, 'malformed_request'],
        [{ request: (ctx) => eventLine(ctx, { type: 'other' }) }, 'malformed_request'],
        [{ request: (ctx) => `${JSON.stringify({ v: 1, type: 'status' })}\n${ctx.clientNonce}` }, 'malformed_request'],
        [
          {
            request: (ctx) =>
              `${JSON.stringify({ v: 1, type: 'status', proof: proofFor(ctx.secret, 'client', ctx.clientNonce, ctx.serverNonce), session_id: randomUUID() })}\n`,
          },
          'malformed_request',
        ],
        [{ request: (ctx) => eventLine(ctx, { session_id: 'not-a-uuid' }) }, 'invalid_metadata'],
        [{ request: (ctx) => eventLine(ctx, { session_id: 7 }) }, 'invalid_metadata'],
        [{ request: (ctx) => eventLine(ctx, { hook_event_name: 'Notification' }) }, 'unsupported_event'],
        [{ request: (ctx) => eventLine(ctx, { provider: 'claude-code' }) }, 'malformed_request'],
        [{ request: (ctx) => eventLine(ctx, { provider: 'other' }) }, 'malformed_request'],
        [{ request: (ctx) => eventLine(ctx, { provider: 'codex', hook_event_name: 'StopFailure' }) }, 'unsupported_event'],
        [{ request: (ctx) => eventLine(ctx, { session_id: SECRET.repeat(40) }) }, 'oversized_request'],
        [{ hello: null }, 'timeout'],
      ];
      for (const [options, code] of cases) {
        const frames = await raw(root, options);
        assert.deepEqual(frames.at(-1), { v: 1, type: 'result', ok: false, code }, code);
      }
      await raw(root, { hello: '{"v":1,', closeAfter: 'hello' });
      await sleep(100);
      assert.deepEqual(rejected(reporter.counters()), {
        malformed_request: 14,
        oversized_request: 3,
        invalid_metadata: 2,
        unsupported_event: 2,
        timeout: 1,
        incomplete_request: 1,
      });
      assert.equal(reporter.counters().accepted, 0);
      assert.equal(storedEvents(root).length, 0);
      assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false }, 'still serving');
    });
  });

  describe('reporter crashes and restarts', () => {
    it('keeps every acknowledged event when killed under load, and restarts cleanly', async () => {
      const root = freshRoot();
      const first = startChild(root);
      assert.equal(await first.ready, 'a2a-reporter: ready');
      const clients = runClients(root, 'loop', 4);
      await sleep(1_500);
      first.child.kill(); // TerminateProcess: no shutdown code runs
      await first.exited;
      await sleep(300);
      for (const client of clients) {
        client.kill();
      }
      const lines = (await Promise.all(clients.map((c) => c.done))).flat();
      const acknowledged = lines.filter((line) => line === 'new').length;
      assert.ok(acknowledged > 0, 'clients made progress');
      assert.ok(lines.every((line) => ['new', 'unavailable', 'protocol_error', 'server_unverified', 'timeout'].includes(line)), [...new Set(lines)].join(','));

      assert.equal(await probe(root), 'ENOENT', 'the pipe disappears with the process');
      assert.equal(existsSync(secretPath(root)), true, 'a crash leaves the old secret behind');
      const stale = readFileSync(secretPath(root), 'latin1');
      assert.deepEqual(await sendEvent(event(), { root }), { ok: false, code: 'unavailable' });

      const stored = storedEvents(root).length;
      assert.ok(stored >= acknowledged && stored <= acknowledged + 4, `stored ${stored}, acknowledged ${acknowledged}`);

      const second = startChild(root);
      assert.equal(await second.ready, 'a2a-reporter: ready');
      assert.notEqual(readFileSync(secretPath(root), 'latin1'), stale, 'a fresh secret');
      const status = await requestStatus({ root });
      assert.ok(status.ok);
      assert.equal(status.queued, stored);
      assert.ok(status.counters.accepted <= stored, 'counters are saved at most once per flush interval');
      assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false });
      second.child.kill();
      await second.exited;
    });

    it('restarts from zero, visibly, when the saved counters are corrupt', async () => {
      const root = freshRoot();
      const reporter = await start(root);
      await sendEvent(event(), { root });
      await reporter.close();
      writeFileSync(countersPath(root), '{"counters_version":1,"accepted":"x"}');
      const restarted = await start(root);
      assert.equal(restarted.counters().accepted, 0);
      assert.equal(restarted.counters().resets, 1);
    });
  });

  describe('fail closed at start-up', () => {
    const assertNothingServed = async (root: string) => {
      assert.equal(await probe(root), 'ENOENT', 'nothing listening');
      assert.equal(existsSync(secretPath(root)), false, 'no secret written');
    };

    it('when the session key is corrupt', async () => {
      const root = freshRoot();
      assert.ok(loadOrCreateSessionKey({ root }).ok);
      writeFileSync(join(root, 'session-key', 'key.bin'), Buffer.alloc(69, 1));
      assert.deepEqual(await startFailure(root), { code: 'key_store_failed', cause: 'key_corrupt' });
      await assertNothingServed(root);
    });

    it('when the queue is not owner-only', async () => {
      const root = freshRoot();
      assert.ok(openEventQueue({ root }).ok);
      icacls(join(root, 'queue'), '/grant', '*S-1-1-0:(OI)(CI)(R)');
      assert.deepEqual(await startFailure(root), { code: 'queue_failed', cause: 'insecure_storage' });
      await assertNothingServed(root);
    });

    it('when the reporter directory is not owner-only', async () => {
      const root = freshRoot();
      await (await start(root)).close();
      icacls(reporterDir(root), '/grant', '*S-1-5-32-545:(OI)(CI)(R)');
      assert.deepEqual(await startFailure(root), { code: 'storage_failed' });
      await assertNothingServed(root);
    });

    it('when the pipe cannot be restricted', async () => {
      const root = freshRoot();
      const first = await start(root);
      await sendEvent(event(), { root });
      await first.close();
      let secretDuringCheck: boolean | undefined;
      const error = await withPipeRestrictionFailing(
        () => startFailure(root),
        () => (secretDuringCheck = existsSync(secretPath(root))),
      );
      assert.deepEqual(error, { code: 'ipc_insecure' });
      assert.equal(secretDuringCheck, false, 'no secret exists until the pipe is restricted');
      await assertNothingServed(root);
      assert.equal(loadCounters(countersPath(root))?.accepted, 1, 'a failed start leaves saved counters intact');
      const again = await start(root); // and starts normally afterwards
      assert.equal(again.counters().accepted, 1);
    });

    it('restricts the pipe before any other start-up work after listening (F2)', async () => {
      const root = freshRoot();
      let duringCheck: { counters: boolean; secret: boolean; listening: boolean } | undefined;
      const error = await withPipeRestrictionFailing(
        () => startFailure(root),
        () => (duringCheck = { counters: existsSync(countersPath(root)), secret: existsSync(secretPath(root)), listening: true }),
      );
      assert.deepEqual(error, { code: 'ipc_insecure' });
      assert.deepEqual(duringCheck, { counters: false, secret: false, listening: true }, 'no counters or secret yet');
      assert.equal(existsSync(countersPath(root)), false, 'nothing written after a failed check');
    });

    it('serves no request before protection is verified and closes connections made during start-up (F2)', async () => {
      const root = freshRoot();
      // 4 s, not 1.5 s: under a loaded full-suite run the two connections below could arrive after protection completed
      // (then they are ordinary connections, closed only by the request timeout), which failed this test once (EXP-4.46).
      const outcome = await withPipeRestrictionDelayed(4_000, async () => {
        const starting = startReporter({ root, requestTimeoutMs: 60_000 });
        let reachable = 'ENOENT';
        for (const deadline = Date.now() + 90_000; reachable !== 'connected' && Date.now() < deadline; ) {
          await sleep(20);
          reachable = await probe(root);
        }
        assert.equal(reachable, 'connected', 'listening, protection still pending');
        assert.equal(existsSync(secretPath(root)), false);
        const opened = Date.now();
        const idle = raw(root, { hello: null, waitMs: 80_000 }).then((frames) => ({ frames, after: Date.now() - opened }));
        const refused = await raw(root);
        const started = await starting;
        const ready = Date.now() - opened;
        return { started, ready, idle: await idle, refused };
      });
      assert.ok(outcome.started.ok);
      open.push(outcome.started.reporter);
      assert.deepEqual(outcome.refused.at(-1), { v: 1, type: 'result', ok: false, code: 'unavailable' }, 'a hello before ready');
      assert.deepEqual(outcome.idle.frames, [], 'closed by the reporter at ready, not by the 60 s request timeout');
      assert.ok(outcome.idle.after < outcome.ready + 2_000, `closed after ${outcome.idle.after} ms, ready after ${outcome.ready} ms`);
      assert.deepEqual(rejected(outcome.started.reporter.counters()), {}, 'start-up connections are not counted');
      // Not the usual 1 s: a busy computer missed it once (EXP-4.80), and how fast it answers is not the question here.
      assert.deepEqual(await sendEvent(event(), { root, timeoutMs: 15_000 }), { ok: true, duplicate: false });
    });

    it('when the pipe name is already taken by another process', async () => {
      const root = freshRoot();
      const squatter = net.createServer((socket) => socket.destroy());
      await new Promise<void>((resolve) => squatter.listen(pipePathFor(root), resolve));
      try {
        assert.deepEqual(await startFailure(root), { code: 'already_running' });
        assert.equal(existsSync(secretPath(root)), false);
      } finally {
        squatter.close();
      }
    });
  });

  describe('queue failures', () => {
    it('returns and counts queue_full without evicting', async () => {
      const root = freshRoot();
      const reporter = await start(root, { maxEvents: 3 });
      for (let i = 0; i < 3; i += 1) {
        assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false });
      }
      assert.deepEqual(await sendEvent(event(), { root }), { ok: false, code: 'queue_full' });
      assert.deepEqual(await sendEvent(event(), { root }), { ok: false, code: 'queue_full' });
      assert.deepEqual(rejected(reporter.counters()), { queue_full: 2 });
      assert.equal(storedEvents(root).length, 3);
    });

    it('returns and counts write_failed when the queue becomes unwritable, and keeps serving', async () => {
      const root = freshRoot();
      const reporter = await start(root);
      renameSync(join(root, 'queue', 'records'), join(root, 'queue', 'moved'));
      assert.deepEqual(await sendEvent(event(), { root }), { ok: false, code: 'write_failed' });
      renameSync(join(root, 'queue', 'moved'), join(root, 'queue', 'records'));
      assert.deepEqual(await sendEvent(event(), { root }), { ok: true, duplicate: false });
      assert.deepEqual(rejected(reporter.counters()), { write_failed: 1 });
    });
  });

  describe('sensitive data', () => {
    it('stores, returns and prints no session IDs, payload secrets, IPC secret or key material', async () => {
      const root = freshRoot();
      const child = startChild(root);
      assert.equal(await child.ready, 'a2a-reporter: ready');
      const ipcSecret = readFileSync(secretPath(root), 'latin1').slice(0, 64);
      const SECRETS = [['sk', 'ant', 'api03', 'SYNTHETICx0x0'].join('-'), 'postgres://admin:SYNTHETICpw@db.internal/prod'];
      const sessionIds = Array.from({ length: 5 }, () => randomUUID());
      const results: unknown[] = [];
      for (const sessionId of sessionIds) {
        results.push(await sendEvent(event('UserPromptSubmit', sessionId), { root }));
        results.push(await raw(root, { request: (ctx) => eventLine(ctx, { session_id: sessionId, prompt: SECRETS[0] }) }));
        results.push(await raw(root, { request: (ctx) => eventLine(ctx, { session_id: `${sessionId}x`, cwd: SECRETS[1] }) }));
      }
      const status = await requestStatus({ root });
      results.push(status);
      child.child.kill();
      await child.exited;

      const key = readFileSync(join(root, 'session-key', 'key.bin')).subarray(5, 37);
      const files = readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name));
      const contents = files.filter((file) => !file.endsWith('key.bin')).map((file) => readFileSync(file).toString('latin1'));
      assert.equal(storedEvents(root).length, 5);
      const forbidden = [...SECRETS, ...sessionIds, ...sessionIds.map((id) => id.replaceAll('-', '')), key];
      assertExcludes(contents, forbidden);
      assertExcludes(results, [...forbidden, ipcSecret]);
      assertExcludes(child.output(), [...forbidden, ipcSecret, root]);
      const others = files.filter((file) => !file.endsWith('ipc-secret')).map((file) => readFileSync(file).toString('latin1'));
      assertExcludes(others, [ipcSecret]);
      assert.equal(child.output().stdout, '');
    });

    it('contains no logging or console output in the reporter, client or IPC code', () => {
      // Under \`node --test\` stdout is the runner's own channel, so this is checked in the compiled source;
      // the process-level check is the child reporter's output above.
      for (const name of ['reporter.js', 'reporter-client.js', 'ipc.js']) {
        const source = readFileSync(fileURLToPath(new URL(`../src/${name}`, import.meta.url)), 'utf8');
        assert.doesNotMatch(source, /console\.|process\.(stdout|stderr)|debuglog/, name);
      }
    });
  });

  describe('counters', () => {
    it('have exactly the fixed reasons and are saved after the flush interval', async () => {
      const root = freshRoot();
      const reporter = await start(root, { countersFlushMs: 100 });
      assert.deepEqual(Object.keys(reporter.counters().rejected), [...REJECTION_REASONS]);
      await sendEvent(event('Nope'), { root });
      for (const deadline = Date.now() + 10_000; loadCounters(countersPath(root))?.rejected.unsupported_event !== 1 && Date.now() < deadline; ) await sleep(50);
      assert.equal(loadCounters(countersPath(root))?.rejected.unsupported_event, 1);
      const saved = JSON.parse(readFileSync(countersPath(root), 'utf8')) as Record<string, unknown>;
      assert.deepEqual(Object.keys(saved), ['counters_version', 'accepted', 'duplicate', 'resets', 'rejected']);
    });
  });
});


describe('activity category over IPC (D-045, EXP-4.31 regression)', { skip: !WINDOWS }, () => {
  it('stores the category with a tool event, drops it on other events, and rejects an unknown one', async () => {
    const root = freshRoot();
    await start(root);
    const session = randomUUID();
    assert.deepEqual(await sendEvent({ ...event('PreToolUse', session), activity: 'edit' }, { root }), { ok: true, duplicate: false });
    assert.deepEqual(await sendEvent({ ...event('SessionStart', session), activity: 'edit' }, { root }), { ok: true, duplicate: false });
    assert.deepEqual(await sendEvent({ ...event('PreToolUse', session), activity: 'Bash' }, { root }), { ok: false, code: 'invalid_argument' });
    const stored = storedEvents(root);
    assert.deepEqual(stored.map((e) => [e.event_type, e.activity]), [['tool_use_start', 'edit'], ['session_start', undefined]]);
  });
});
