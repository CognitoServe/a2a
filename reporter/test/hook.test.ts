import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { openEventQueue } from '../src/event-queue.js';
import { MAX_INPUT_BYTES } from '../src/input.js';
import { pipePathFor, proofFor } from '../src/ipc.js';
import { loadOrCreateSessionKey } from '../src/key-store.js';
import { windowsPowerShellEnv } from '../src/key-store-windows.js';
import { startReporter, type Reporter, type ReporterOptions } from '../src/reporter.js';
import { deriveSessionRef } from '../src/session-ref.js';
import { assertExcludes } from './helpers.js';

const WINDOWS = process.platform === 'win32';
// The production command: the launcher (Stage 1.6), which loads hook-main.js.
const HOOK = fileURLToPath(new URL('../src/hook.js', import.meta.url));
const TRACE = pathToFileURL(fileURLToPath(new URL('./hook-trace.js', import.meta.url))).href;
const ICACLS = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'icacls.exe');
const POWERSHELL = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const LIFETIME_MS = 2_000; // hook-main.ts
const MAX_DIAGNOSTICS_BYTES = 64 * 1024; // hook-main.ts

const BASE = mkdtempSync(join(tmpdir(), 'a2a-hook-test-'));
const reporters: Reporter[] = [];
after(async () => {
  await Promise.all(reporters.map((reporter) => reporter.close()));
  if (WINDOWS) {
    spawnSync(ICACLS, [BASE, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
  }
  rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let counter = 0;
const freshRoot = () => join(BASE, `case-${(counter += 1)}`, 'app');
const diagnosticsPath = (root: string) => join(root, 'reporter', 'hook-failures.log');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function start(root: string, options: Omit<ReporterOptions, 'root'> = {}): Promise<Reporter> {
  const started = await startReporter({ root, ...options });
  assert.ok(started.ok, `reporter failed: ${started.ok ? '' : JSON.stringify(started.error)}`);
  reporters.push(started.reporter);
  return started.reporter;
}

function payload(hookEventName: string, sessionId: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    session_id: sessionId,
    transcript_path: `C:\\Users\\someone\\.claude\\projects\\x\\${sessionId}.jsonl`,
    cwd: 'C:\\work\\secret-project',
    permission_mode: 'default',
    hook_event_name: hookEventName,
    ...extra,
  });
}

interface HookRun {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly ms: number;
}

interface HookOptions {
  /** Bytes to write; `null` writes nothing. */
  readonly input?: string | Buffer | null;
  /** Leave stdin open (stalled writer). */
  readonly keepOpen?: boolean;
  readonly args?: readonly string[];
  readonly trace?: string;
  /** Another copy of the executable to run (launcher path). */
  readonly hook?: string;
  /** Called after the input is written, while the hook runs. */
  readonly during?: () => Promise<void>;
}

/** Runs the real hook executable as Claude Code would: payload on stdin, nothing expected back. */
async function runHook(root: string, options: HookOptions = {}): Promise<HookRun> {
  const args = options.args ?? ['--root', root];
  const hook = options.hook ?? HOOK;
  const node = options.trace === undefined ? [hook, ...args] : ['--import', TRACE, hook, ...args];
  const begun = Date.now();
  const child = spawn(process.execPath, node, {
    env: options.trace === undefined ? process.env : { ...process.env, A2A_HOOK_TRACE: options.trace },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  child.stdin.on('error', () => undefined);
  const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
  const input = options.input === undefined ? '' : options.input;
  if (input !== null) {
    child.stdin.write(input);
  }
  if (options.during !== undefined) {
    await options.during();
  }
  if (!options.keepOpen) {
    child.stdin.end();
  }
  const code = await exited;
  child.stdin.destroy();
  return { code, stdout, stderr, ms: Date.now() - begun };
}

/** Every hook run must exit 0 and stay silent. */
function assertQuiet(run: HookRun): void {
  assert.equal(run.code, 0, 'exit code');
  assert.equal(run.stdout, '', 'stdout');
  assert.equal(run.stderr, '', 'stderr');
}

function diagnostics(root: string): string[] {
  return existsSync(diagnosticsPath(root))
    ? readFileSync(diagnosticsPath(root), 'utf8').split('\n').filter(Boolean)
    : [];
}

function reasons(root: string): string[] {
  return diagnostics(root).map((line) => {
    assert.match(line, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z [a-z_]+( kept)?$/, 'fixed format');
    return line.split(' ')[1] ?? '';
  });
}

function storedEvents(root: string) {
  const opened = openEventQueue({ root });
  assert.ok(opened.ok);
  const read = opened.queue.readBatch(1000);
  assert.ok(read.ok);
  return read.events;
}

/** A process on the reporter's pipe name that is not the reporter. */
async function impostor(root: string, behave: (socket: net.Socket) => void): Promise<{ received: () => string; close: () => Promise<void> }> {
  let received = '';
  const server = net.createServer((socket) => {
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      const first = received === '';
      received += chunk.toString('utf8');
      if (first) {
        behave(socket);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(pipePathFor(root), resolve));
  return { received: () => received, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** A root whose reporter has run and stopped: the owner-only reporter directory exists, no secret, no pipe. */
async function stoppedReporterRoot(): Promise<string> {
  const root = freshRoot();
  const reporter = await start(root);
  await reporter.close();
  return root;
}

/** Independent ACL inspection (Get-Acl), not the production check. */
function sddlOf(path: string): string {
  const result = spawnSync(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '(Get-Acl -LiteralPath $env:P).Sddl'], {
    env: { ...windowsPowerShellEnv(), P: path },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, 'Get-Acl failed');
  return result.stdout.trim();
}
const USER_SID = WINDOWS
  ? spawnSync(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value'], { encoding: 'utf8', windowsHide: true }).stdout.trim()
  : '';
/** The SIDs of all ACEs in an SDDL DACL, with their type (A = allow, D = deny). */
function aces(sddl: string): { type: string; sid: string }[] {
  const dacl = sddl.slice(sddl.indexOf('D:'));
  return [...dacl.matchAll(/\(([A-Z]+);[^;]*;[^;]*;[^;]*;[^;]*;([^)]+)\)/g)].map((m) => ({ type: m[1] ?? '', sid: m[2] ?? '' }));
}

/** A disposable copy of the compiled reporter modules, to damage without touching dist/. */
function moduleCopy(): string {
  const directory = join(BASE, `modules-${(counter += 1)}`);
  cpSync(dirname(HOOK), join(directory, 'src'), { recursive: true });
  writeFileSync(join(directory, 'package.json'), '{"type":"module"}\n');
  return join(directory, 'src');
}

// ---------------------------------------------------------------------------------------------------------

describe('hook entry point (real subprocesses)', { skip: !WINDOWS }, () => {
  describe('valid events', () => {
    it('delivers every supported event with only the derived session reference, silently and with exit 0', async () => {
      const root = freshRoot();
      const reporter = await start(root);
      const sessionId = randomUUID();
      const events = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Stop', 'StopFailure', 'SessionEnd'];
      const times: number[] = [];
      for (const name of events) {
        const run = await runHook(root, { input: payload(name, sessionId, { prompt: 'hello', tool_name: 'Bash', tool_input: { command: 'ls' } }) });
        assertQuiet(run);
        times.push(run.ms);
      }
      assert.equal(reporter.counters().accepted, events.length);
      const key = loadOrCreateSessionKey({ root });
      assert.ok(key.ok);
      const ref = deriveSessionRef(key.key, 'claude-code', sessionId);
      assert.ok(ref.ok);
      const stored = storedEvents(root);
      assert.equal(stored.length, events.length);
      assert.ok(stored.every((event) => event.session_ref === ref.sessionRef));
      assert.deepEqual(reasons(root), [], 'no diagnostics for delivered events');
      times.sort((a, b) => a - b);
      assert.ok((times[Math.floor(times.length / 2)] ?? Infinity) < 1_000, `median ${times.join(',')} ms`);
    });

    it('delivers Codex events with --provider codex under a Codex-scoped reference, silently and with exit 0', async () => {
      const root = freshRoot();
      const reporter = await start(root);
      const sessionId = randomUUID();
      const events = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'Stop', 'SessionEnd'];
      for (const name of events) {
        assertQuiet(await runHook(root, { args: ['--root', root, '--provider', 'codex'], input: payload(name, sessionId, { turn_id: randomUUID(), prompt: 'hello', last_assistant_message: 'done' }) }));
      }
      // A Claude-only event from a Codex hook is rejected, and an unknown provider argument sends nothing.
      assertQuiet(await runHook(root, { args: ['--root', root, '--provider', 'codex'], input: payload('StopFailure', sessionId) }));
      assertQuiet(await runHook(root, { args: ['--root', root, '--provider', 'other'], input: payload('Stop', sessionId) }));
      assert.equal(reporter.counters().accepted, events.length);
      const key = loadOrCreateSessionKey({ root });
      assert.ok(key.ok);
      const ref = deriveSessionRef(key.key, 'codex', sessionId);
      assert.ok(ref.ok);
      const stored = storedEvents(root);
      assert.deepEqual([...new Set(stored.map((e) => `${e.provider} ${e.session_ref}`))], [`codex ${ref.sessionRef}`]);
    });

    it('accepts an upper-case session ID (one canonical session reference) and a payload of exactly 1 MiB', async () => {
      const root = freshRoot();
      await start(root);
      const sessionId = randomUUID();
      assertQuiet(await runHook(root, { input: payload('Stop', sessionId.toUpperCase()) }));
      const base = payload('Stop', sessionId, { pad: '' });
      const exact = base.replace('"pad":""', `"pad":"${'x'.repeat(MAX_INPUT_BYTES - Buffer.byteLength(base))}"`);
      assert.equal(Buffer.byteLength(exact), MAX_INPUT_BYTES);
      assertQuiet(await runHook(root, { input: exact }));
      const stored = storedEvents(root);
      assert.equal(stored.length, 2);
      assert.equal(stored[0]?.session_ref, stored[1]?.session_ref);
    });

    it('handles 16 hooks at once', async () => {
      const root = freshRoot();
      const reporter = await start(root);
      const runs = await Promise.all(Array.from({ length: 16 }, () => runHook(root, { input: payload('PreToolUse', randomUUID()) })));
      runs.forEach(assertQuiet);
      assert.equal(reporter.counters().accepted, 16);
      assert.deepEqual(reasons(root), []);
    });
  });

  describe('oversized input', () => {
    it('rejects input over 1 MiB while it is still arriving, buffers nothing further, and exits 0', async () => {
      const root = freshRoot();
      const reporter = await start(root);
      let seenBeforeEnd: string[] = [];
      const big = Buffer.alloc(MAX_INPUT_BYTES + 1, 0x20); // whitespace: would be valid JSON padding
      const run = await runHook(root, {
        input: Buffer.concat([Buffer.from(payload('Stop', randomUUID()).slice(0, -1)), big]),
        during: async () => {
          for (const deadline = Date.now() + 1_500; diagnostics(root).length === 0 && Date.now() < deadline; ) {
            await sleep(20);
          }
          seenBeforeEnd = reasons(root);
        },
      });
      assertQuiet(run);
      assert.deepEqual(seenBeforeEnd, ['oversized_input'], 'recorded before stdin ended');
      assert.deepEqual(reasons(root), ['oversized_input'], 'recorded once');
      assert.equal(reporter.counters().accepted, 0);
      assert.equal(storedEvents(root).length, 0);
    });

    it('drains a large writer without breaking its pipe', async () => {
      const root = freshRoot();
      await start(root);
      const run = await runHook(root, { input: Buffer.alloc(4 * MAX_INPUT_BYTES, 0x20) });
      assertQuiet(run);
      assert.ok(run.ms < LIFETIME_MS + 1_000);
      assert.equal(storedEvents(root).length, 0);
    });
  });

  describe('malformed input', () => {
    const sessionId = randomUUID();
    const cases: [string, string | Buffer, string][] = [
      ['not JSON', 'not json', 'invalid_input'],
      ['empty input', '', 'invalid_input'],
      ['a JSON array', '[]', 'invalid_input'],
      ['truncated JSON', payload('Stop', sessionId).slice(0, 40), 'invalid_input'],
      ['invalid UTF-8', Buffer.from([0x7b, 0xff, 0xfe, 0x7d]), 'invalid_input'],
      ['a duplicate session_id', payload('Stop', sessionId).replace('{', `{"session_id":"${randomUUID()}",`), 'invalid_input'],
      ['a missing session_id', JSON.stringify({ hook_event_name: 'Stop' }), 'invalid_input'],
      ['a non-UUID session_id', payload('Stop', 'not-a-uuid'), 'invalid_input'],
      ['a numeric hook_event_name', JSON.stringify({ session_id: sessionId, hook_event_name: 7 }), 'invalid_input'],
      ['an unsupported event', payload('Notification', sessionId), 'unsupported_event'],
    ];
    for (const [name, input, reason] of cases) {
      it(`ignores ${name} (${reason}) and exits 0`, async () => {
        const root = await stoppedReporterRoot();
        assertQuiet(await runHook(root, { input }));
        assert.deepEqual(reasons(root), [reason]);
      });
    }

    it('exits 0 silently on invalid arguments, recording nothing', async () => {
      const root = await stoppedReporterRoot();
      for (const args of [['--root', 'relative\\app'], ['--root'], ['--root', root, 'extra'], ['--other', root]]) {
        assertQuiet(await runHook(root, { input: payload('Stop', randomUUID()), args }));
      }
      assert.deepEqual(reasons(root), []);
    });
  });

  describe('stalled stdin', () => {
    it('ends itself at the lifetime limit when stdin never ends', async () => {
      const root = await stoppedReporterRoot();
      for (const input of [payload('Stop', randomUUID()).slice(0, 30), null]) {
        const run = await runHook(root, { input, keepOpen: true });
        assertQuiet(run);
        assert.ok(run.ms >= LIFETIME_MS - 100 && run.ms < LIFETIME_MS + 1_500, `${run.ms} ms`);
      }
      assert.deepEqual(reasons(root), ['lifetime_exceeded', 'lifetime_exceeded']);
    });
  });

  describe('unavailable reporter', () => {
    it('exits 0 quickly and creates nothing when A2A was never set up', async () => {
      const root = freshRoot();
      const run = await runHook(root, { input: payload('Stop', randomUUID()) });
      assertQuiet(run);
      assert.ok(run.ms < LIFETIME_MS, `${run.ms} ms`);
      assert.equal(existsSync(root), false, 'no directory or diagnostics created');
    });

    it('records unavailable when the reporter is stopped or crashed (stale secret), and keeps the event for it', async () => {
      const root = await stoppedReporterRoot();
      assertQuiet(await runHook(root, { input: payload('Stop', randomUUID()) }));
      writeFileSync(join(root, 'reporter', 'ipc-secret'), `${randomBytes(32).toString('hex')}\n`); // as after a crash
      const run = await runHook(root, { input: payload('Stop', randomUUID()) });
      assertQuiet(run);
      assert.ok(run.ms < LIFETIME_MS, `${run.ms} ms`);
      assert.deepEqual(reasons(root), ['unavailable', 'unavailable']);
      assert.equal(storedEvents(root).length, 0);
      assert.equal(readdirSync(join(root, 'reporter', 'spool')).length, 2, 'kept until the reporter runs (D-085)');
    });
  });

  describe('IPC timeout', () => {
    it('gives up within the lifetime when the peer never answers', async () => {
      const root = await stoppedReporterRoot();
      writeFileSync(join(root, 'reporter', 'ipc-secret'), `${randomBytes(32).toString('hex')}\n`);
      const silent = await impostor(root, () => undefined);
      try {
        const run = await runHook(root, { input: payload('Stop', randomUUID()) });
        assertQuiet(run);
        assert.ok(run.ms < LIFETIME_MS + 500, `${run.ms} ms`);
      } finally {
        await silent.close();
      }
      assert.deepEqual(reasons(root), ['timeout']);
    });

    it('waits longer in a hook Claude Code runs in the background, and within its own limit (EXP-4.32)', async () => {
      const root = await stoppedReporterRoot();
      writeFileSync(join(root, 'reporter', 'ipc-secret'), `${randomBytes(32).toString('hex')}\n`);
      const silent = await impostor(root, () => undefined);
      try {
        const run = await runHook(root, { input: payload('SessionStart', randomUUID()) });
        assertQuiet(run);
        assert.ok(run.ms >= 2_900 && run.ms < 5_000, `${run.ms} ms`);
      } finally {
        await silent.close();
      }
      assert.deepEqual(reasons(root), ['timeout']);
    });
  });

  describe('unauthorized reporter', () => {
    it('sends no event data to a peer that cannot prove the secret', async () => {
      const root = await stoppedReporterRoot();
      writeFileSync(join(root, 'reporter', 'ipc-secret'), `${randomBytes(32).toString('hex')}\n`);
      const sessionId = randomUUID();
      const fake = await impostor(root, (socket) =>
        socket.write(`${JSON.stringify({ v: 1, type: 'challenge', nonce: 'a'.repeat(64), proof: proofFor(randomBytes(32), 'server', 'b'.repeat(64), 'a'.repeat(64)) })}\n`),
      );
      try {
        assertQuiet(await runHook(root, { input: payload('UserPromptSubmit', sessionId, { prompt: 'secret prompt' }) }));
      } finally {
        await fake.close();
      }
      assert.match(fake.received(), /^\{"v":1,"type":"hello","nonce":"[0-9a-f]{64}"\}\n$/);
      assertExcludes(fake.received(), [sessionId, 'UserPromptSubmit', 'secret prompt']);
      assert.deepEqual(reasons(root), ['server_unverified']);
    });
  });

  describe('queue rejection', () => {
    it('exits 0 when the reporter rejects the event; the reporter counts it, the hook does not', async () => {
      const root = freshRoot();
      const reporter = await start(root, { maxEvents: 1 });
      assertQuiet(await runHook(root, { input: payload('Stop', randomUUID()) }));
      assertQuiet(await runHook(root, { input: payload('Stop', randomUUID()) }));
      assert.equal(reporter.counters().accepted, 1);
      assert.equal(reporter.counters().rejected.queue_full, 1);
      assert.deepEqual(reasons(root), []);
      assert.equal(storedEvents(root).length, 1);
    });
  });

  describe('isolation from key and queue', () => {
    it('never touches the key store or the queue and spawns no process (traced real runs)', async () => {
      const root = freshRoot();
      await start(root);
      const stopped = await stoppedReporterRoot();
      const traces: string[] = [];
      for (const [target, input] of [[root, payload('Stop', randomUUID())], [stopped, payload('Stop', randomUUID())], [stopped, 'bad']] as const) {
        const trace = join(BASE, `trace-${(counter += 1)}.log`);
        writeFileSync(trace, '');
        assertQuiet(await runHook(target, { input, trace }));
        traces.push(readFileSync(trace, 'utf8'));
      }
      const all = traces.join('');
      assert.match(traces[0] ?? '', /fs openSync .*\\reporter\\ipc-secret/, 'the trace sees file access');
      for (const target of [root, stopped]) {
        for (const area of ['session-key', 'queue']) {
          assert.ok(!all.toLowerCase().includes(join(target, area).toLowerCase()), `no access to ${area}`);
        }
      }
      assert.doesNotMatch(all, /event-queue\.js|reporter\.js\b/, 'queue and reporter modules are not even loaded');
      assert.doesNotMatch(all, /^cp /m, 'no child process');
      assert.equal(storedEvents(root).length, 1);
    });
  });

  describe('diagnostics', () => {
    it('are bounded: nothing is appended once the file reaches 64 KiB', async () => {
      const root = await stoppedReporterRoot();
      writeFileSync(diagnosticsPath(root), 'x'.repeat(MAX_DIAGNOSTICS_BYTES));
      assertQuiet(await runHook(root, { input: payload('Stop', randomUUID()) }));
      assert.equal(statSync(diagnosticsPath(root)).size, MAX_DIAGNOSTICS_BYTES);
    });

    it('are never written outside an existing reporter directory', async () => {
      const root = freshRoot();
      mkdirSync(root, { recursive: true });
      assertQuiet(await runHook(root, { input: 'bad' }));
      assert.deepEqual(readdirSync(root), []);
    });
  });

  describe('sensitive data', () => {
    it('persists, records and prints no payload content or session IDs', async () => {
      const root = freshRoot();
      await start(root);
      const SECRETS = [['sk', 'ant', 'api03', 'SYNTHETICx0x0'].join('-'), 'postgres://admin:SYNTHETICpw@db.internal/prod', 'C:\\work\\secret-project'];
      const sessionIds = Array.from({ length: 4 }, () => randomUUID());
      const runs: HookRun[] = [];
      for (const sessionId of sessionIds) {
        const extra = { prompt: `use ${SECRETS[0]}`, tool_input: { command: `psql ${SECRETS[1]}` }, cwd: SECRETS[2] };
        runs.push(await runHook(root, { input: payload('UserPromptSubmit', sessionId, extra) }));
        runs.push(await runHook(root, { input: payload('Notification', sessionId, extra) })); // unsupported
        runs.push(await runHook(root, { input: payload('Stop', sessionId, extra).slice(0, -5) })); // malformed
      }
      runs.forEach(assertQuiet);
      assert.equal(storedEvents(root).length, sessionIds.length);
      const key = readFileSync(join(root, 'session-key', 'key.bin')).subarray(5, 37);
      const files = readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.name.endsWith('key.bin'))
        .map((entry) => readFileSync(join(entry.parentPath, entry.name)).toString('latin1'));
      const forbidden = [...SECRETS, ...sessionIds, ...sessionIds.map((id) => id.replaceAll('-', '')), 'secret-project', key];
      assertExcludes(files, forbidden);
      assert.deepEqual(reasons(root).sort(), [...Array(4).fill('invalid_input'), ...Array(4).fill('unsupported_event')].sort());
    });
  });

  describe('launcher: module-loading failures (R1)', () => {
    it('delivers through an intact copy (control for the damaged copies below)', async () => {
      const root = freshRoot();
      const reporter = await start(root);
      const copy = moduleCopy();
      assertQuiet(await runHook(root, { input: payload('Stop', randomUUID()), hook: join(copy, 'hook.js') }));
      assert.equal(reporter.counters().accepted, 1);
    });

    const damage: [string, (copy: string) => void][] = [
      ['hook-main.js missing', (copy) => rmSync(join(copy, 'hook-main.js'))],
      ['hook-main.js with a syntax error', (copy) => writeFileSync(join(copy, 'hook-main.js'), 'export const = ;\n')],
      ['a dependency missing', (copy) => rmSync(join(copy, 'reporter-client.js'))],
      ['a dependency throwing while it loads', (copy) => writeFileSync(join(copy, 'ipc.js'), `throw new Error('broken');\n${readFileSync(join(copy, 'ipc.js'), 'utf8')}`)],
      ['an empty hook-main.js', (copy) => writeFileSync(join(copy, 'hook-main.js'), '')],
    ];
    for (const [name, apply] of damage) {
      it(`exits 0 silently and promptly with ${name}`, async () => {
        const root = freshRoot();
        const reporter = await start(root);
        const copy = moduleCopy();
        apply(copy);
        const run = await runHook(root, { input: payload('Stop', randomUUID()), hook: join(copy, 'hook.js') });
        assertQuiet(run);
        assert.ok(run.ms < LIFETIME_MS + 1_000, `${run.ms} ms`);
        assert.equal(reporter.counters().accepted, 0);
      });
    }
  });

  describe('diagnostics file access (R3, independent Get-Acl inspection)', () => {
    it('is created owner-only although the parent directories grant others access', async () => {
      const root = await stoppedReporterRoot();
      assert.ok(aces(sddlOf(BASE)).some((ace) => ace.type === 'A' && ace.sid !== USER_SID), 'precondition: the temp directory grants someone other than the user');
      assertQuiet(await runHook(root, { input: 'bad' }));
      assert.deepEqual(reasons(root), ['invalid_input']);
      const sddl = sddlOf(diagnosticsPath(root));
      assert.match(sddl, new RegExp(`^O:${USER_SID}G:`), 'owned by the user');
      const entries = aces(sddl);
      assert.ok(entries.length > 0);
      assert.deepEqual(entries.filter((ace) => ace.type !== 'A' || ace.sid !== USER_SID), [], `only the user is granted access: ${entries.length} ACEs`);
    });
  });
});
