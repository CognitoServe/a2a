/** Google Antigravity (D-073): payloads as documented, real hook processes, the hooks file, compatibility and history. */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { run } from '../src/a2a.js';
import { addAntigravityHooks, antigravityCompatibility, antigravityHooks, findAntigravityHooks, removeAntigravityHooks } from '../src/antigravity-app.js';
import { openEventQueue } from '../src/event-queue.js';
import { hookStates } from '../src/integrations.js';
import { loadOrCreateSessionKey } from '../src/key-store.js';
import type { KeyProtector } from '../src/personal-key.js';
import { openPersonalStore } from '../src/personal-store.js';
import { HISTORY_FILE_NAME, PERSONAL_DIRECTORY_NAME, PERSONAL_KEY_FILE_NAME } from '../src/personal-settings.js';
import { summarizeConversation } from '../src/personal-summary.js';
import { createClosedAppTracker } from '../src/process-exit.js';
import { createTurnTracker, extractAntigravityMetadata } from '../src/providers/antigravity.js';
import { requestPersonal } from '../src/reporter-client.js';
import { startReporter, type Reporter } from '../src/reporter.js';
import { createSender } from '../src/sender.js';
import { deriveSessionRef } from '../src/session-ref.js';

const HOOK = fileURLToPath(new URL('../src/hook.js', import.meta.url));
const BASE = mkdtempSync(join(tmpdir(), 'a2a-antigravity-test-'));
const running: Reporter[] = [];
after(async () => {
  for (const r of running) await r.close();
  rmSync(BASE, { recursive: true, force: true, maxRetries: 5 });
});

const SECRET = 'SECRET-MARKER-51c7';
/** A payload with every documented field; anything A2A must not take carries the marker. */
const payload = (event: string, conversationId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  hookEventName: event,
  conversationId,
  rootConversationId: conversationId,
  workspacePaths: [`C:\\work\\${SECRET}`],
  cwd: `C:\\work\\${SECRET}`,
  transcriptPath: `C:\\Users\\x\\${SECRET}\\transcript.jsonl`,
  artifactDirectoryPath: `C:\\Users\\x\\${SECRET}`,
  modelName: 'Gemini 3.5 Pro (High)',
  ...extra,
});
const tool = (name: string, extra: Record<string, unknown> = {}) => ({ stepIdx: 4, toolCall: { id: 'x', name, args: { CommandLine: SECRET, TargetFile: SECRET } }, result: SECRET, error: '', ...extra });

function hook(root: string, input: unknown, launch?: { file: string; args: string[]; verbatim?: boolean }): Promise<{ code: number | null; out: string; ms: number }> {
  return new Promise((resolve) => {
    const begun = Date.now();
    const child = launch === undefined
      ? spawn(process.execPath, [HOOK, '--root', root, '--provider', 'antigravity'], { windowsHide: true })
      : spawn(launch.file, launch.args, { windowsHide: true, ...(launch.verbatim === true ? { windowsVerbatimArguments: true } : {}) });
    let out = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString()));
    child.stderr.on('data', (c: Buffer) => (out += c.toString()));
    child.stdin.on('error', () => undefined);
    child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
    child.on('close', (code) => resolve({ code, out, ms: Date.now() - begun }));
  });
}

async function start(name: string, recording = false): Promise<{ root: string; reporter: Reporter }> {
  const root = join(BASE, name);
  mkdirSync(root, { recursive: true });
  if (recording) assert.equal(await run(['personal', 'on', '--yes', '--root', root], { env: process.env, say: () => undefined, version: () => undefined, ask: async () => false }), 0);
  const started = await startReporter({ root, personalKeyProtector: protector, personalViewerPort: 0, personalUsagePort: 0 });
  assert.ok(started.ok);
  running.push(started.reporter);
  for (let i = 0; i < 40 && recording; i += 1) {
    const answer = await requestPersonal('status', { root });
    if (answer.ok && answer.status['open'] === true) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { root, reporter: started.reporter };
}

/** A stand-in for DPAPI, as in personal.test.ts. */
const protector: KeyProtector = {
  protect: async (raw) => Buffer.from(raw).reverse().toString('base64'),
  unprotect: async (text) => Buffer.from(text, 'base64').reverse(),
};

const queueDir = (root: string) => join(root, 'queue');
const stored = (root: string) => {
  const opened = openEventQueue({ root });
  assert.ok(opened.ok);
  const read = opened.queue.readBatch(1000);
  assert.ok(read.ok);
  return [...read.events].sort((x, y) => x.observed_at.localeCompare(y.observed_at));
};

/** Every byte under a folder. */
const everything = (dir: string): Buffer => Buffer.concat(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name))));

describe('extractAntigravityMetadata', () => {
  const id = randomUUID();
  it('maps each registered event and derives the tool category, never the tool name', () => {
    assert.deepEqual(extractAntigravityMetadata(payload('SessionStart', id)), { hookEventName: 'SessionStart', sessionId: id, model: 'Gemini 3.5 Pro (High)' });
    assert.deepEqual(extractAntigravityMetadata(payload('PreInvocation', id, { invocationNum: 0, initialNumSteps: 3 })), { hookEventName: 'UserPromptSubmit', sessionId: id, model: 'Gemini 3.5 Pro (High)', turn: 'step-3' });
    assert.equal((extractAntigravityMetadata(payload('PreInvocation', id, { invocationNum: 2, initialNumSteps: 9 })) as { hookEventName: string }).hookEventName, 'Invocation');
    for (const [name, activity] of [['read_file', 'read'], ['view_file', 'read'], ['edit_file', 'edit'], ['write_file', 'create'], ['run_command', 'command'], ['search_web', 'web'], ['invoke_subagent', 'delegate'], ['mcp_github_create_issue', 'other'], [`${SECRET}`, 'other']] as const) {
      const result = extractAntigravityMetadata(payload('PostToolUse', id, tool(name)));
      assert.deepEqual(result, { hookEventName: 'PostToolUse', sessionId: id, model: 'Gemini 3.5 Pro (High)', activity }, name);
    }
    assert.equal((extractAntigravityMetadata(payload('PostToolUse', id, tool('run_command', { error: SECRET }))) as { hookEventName: string }).hookEventName, 'PostToolUseFailure');
  });

  it('tells a failed turn from a finished or cancelled one', () => {
    const stop = (terminationReason: string) => (extractAntigravityMetadata(payload('Stop', id, { terminationReason, executionNum: 0, error: SECRET })) as { hookEventName: string }).hookEventName;
    assert.equal(stop('NO_TOOL_CALL'), 'Stop');
    assert.equal(stop('USER_CANCELED'), 'Stop');
    assert.equal(stop('ERROR'), 'StopFailure');
  });

  it('counts a subagent\'s tools for its root conversation and ignores its own turns', () => {
    const child = { rootConversationId: id };
    assert.equal((extractAntigravityMetadata(payload('PostToolUse', randomUUID(), { ...tool('run_command'), ...child })) as { sessionId: string }).sessionId, id);
    for (const [event, extra] of [['SessionStart', {}], ['PreInvocation', { invocationNum: 0 }], ['Stop', { terminationReason: 'NO_TOOL_CALL' }]] as const) {
      assert.equal(extractAntigravityMetadata(payload(event, randomUUID(), { ...extra, ...child })), 'ignored', event);
    }
  });

  it('refuses what it does not know, and drops a model name that is not one', () => {
    assert.equal(extractAntigravityMetadata(payload('PreToolUse', id, tool('run_command'))), 'unsupported');
    assert.equal(extractAntigravityMetadata(payload('Stop', 'not-a-uuid')), 'invalid');
    assert.equal(extractAntigravityMetadata(payload('Stop', id, { rootConversationId: SECRET })), 'invalid');
    assert.equal(extractAntigravityMetadata(payload('PreInvocation', id)), 'invalid');
    assert.equal(extractAntigravityMetadata({}), 'invalid');
    assert.deepEqual(extractAntigravityMetadata(payload('SessionStart', id, { modelName: 'x'.repeat(500) })), { hookEventName: 'SessionStart', sessionId: id });
    assert.deepEqual(extractAntigravityMetadata(payload('SessionStart', id, { modelName: 'C:\\Users\\x' })), { hookEventName: 'SessionStart', sessionId: id });
  });

  it('opens a turn at a later model call only after the previous turn was seen to end', () => {
    const turns = createTurnTracker(2);
    assert.equal(turns.opensTurn('a'), false);
    turns.saw('a', 'UserPromptSubmit');
    assert.equal(turns.opensTurn('a'), false);
    turns.saw('a', 'Stop');
    assert.equal(turns.opensTurn('a'), true);
    turns.saw('b', 'Stop');
    turns.saw('c', 'Stop');
    assert.equal(turns.opensTurn('a'), false, 'bounded');
  });

  it('closes conversations only after two scans in a row find no Antigravity program', () => {
    const open = createClosedAppTracker();
    open.saw('a');
    assert.deepEqual(open.scan(1), []);
    assert.deepEqual(open.scan(0), []);
    assert.deepEqual(open.scan(1), []);
    assert.deepEqual(open.scan(0), []);
    assert.deepEqual(open.scan(0), ['a']);
    assert.deepEqual(open.scan(0), []);
  });
});

describe('Antigravity hook process', () => {
  it('reports a whole conversation silently, with two turns under either way of numbering', async () => {
    for (const second of [0, 3]) {
      const { root, reporter } = await start(`lifecycle-${second}`);
      const id = randomUUID();
      const steps = [
        payload('SessionStart', id),
        payload('PreInvocation', id, { invocationNum: 0, initialNumSteps: 1, lastUserInput: SECRET }),
        payload('PostToolUse', id, tool('run_command')),
        payload('PreInvocation', id, { invocationNum: 1, initialNumSteps: 4, lastUserInput: SECRET }),
        payload('PostToolUse', id, tool('edit_file', { error: SECRET })),
        payload('Stop', id, { executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true }),
        payload('PreInvocation', id, { invocationNum: second, initialNumSteps: 9, lastUserInput: SECRET }),
        payload('Stop', id, { executionNum: 0, terminationReason: 'ERROR', error: SECRET }),
      ];
      for (const step of steps) {
        const result = await hook(root, step);
        assert.deepEqual([result.code, result.out], [0, ''], 'no answer to Antigravity');
      }
      const events = stored(root);
      assert.deepEqual(events.map((e) => [e.event_type, e.activity]), [
        ['session_start', undefined],
        ['prompt_submit', undefined],
        ['tool_use_end', 'command'],
        ['tool_use_failure', 'edit'],
        ['agent_stop', undefined],
        ['prompt_submit', undefined],
        ['agent_turn_failure', undefined],
      ]);
      const key = loadOrCreateSessionKey({ root });
      assert.ok(key.ok);
      const ref = deriveSessionRef(key.key, 'antigravity', id);
      assert.ok(ref.ok);
      assert.ok(events.every((e) => e.provider === 'antigravity' && e.session_ref === ref.sessionRef));
      const bytes = everything(root);
      for (const secret of [SECRET, id, 'Gemini']) assert.equal(bytes.includes(secret), false, `${secret} is nowhere on disk while recording is off`);
      assert.deepEqual([...new Set(Object.values(reporter.counters().rejected))], [0]);
    }
  });

  it('stays silent and exits 0 for bad input, an unknown event and a missing reporter', async () => {
    const root = join(BASE, 'silent');
    mkdirSync(root);
    for (const input of ['', '{', '[]', 'x'.repeat(100), JSON.stringify(payload('PreToolUse', randomUUID(), tool('run_command'))), JSON.stringify(payload('Stop', randomUUID()))]) {
      const result = await hook(root, input);
      assert.deepEqual([result.code, result.out], [0, '']);
      assert.ok(result.ms < 5_000, `${result.ms} ms`);
    }
  });

  it('keeps prompts, the model and tool counts in the encrypted history only, and says the reply is not available', async () => {
    const { root, reporter } = await start('history', true);
    const id = randomUUID();
    await hook(root, payload('SessionStart', id));
    await hook(root, payload('PreInvocation', id, { invocationNum: 0, initialNumSteps: 1, lastUserInput: 'Rename the test fixture' }));
    await hook(root, payload('PreInvocation', id, { invocationNum: 1, initialNumSteps: 3, lastUserInput: 'Rename the test fixture' }));
    await hook(root, payload('PostToolUse', id, tool('run_command')));
    await hook(root, payload('PostToolUse', id, tool('edit_file', { error: 'x' })));
    await hook(root, payload('Stop', id, { terminationReason: 'NO_TOOL_CALL' }));
    await hook(root, payload('PreInvocation', id, { invocationNum: 0, initialNumSteps: 8, lastUserInput: 'Now run it' }));
    await reporter.close();
    running.splice(running.indexOf(reporter), 1);
    const directory = join(root, PERSONAL_DIRECTORY_NAME);
    const key = await protector.unprotect(readFileSync(join(directory, PERSONAL_KEY_FILE_NAME), 'utf8').split('\n')[1] ?? '');
    assert.ok(key !== undefined);
    const store = await openPersonalStore(join(directory, HISTORY_FILE_NAME), key, { retentionDays: 30, maxBytes: 50 * 1024 * 1024 });
    assert.ok(store !== undefined);
    try {
      const list = store.conversations();
      assert.equal(list.length, 1);
      const page = store.conversation(list[0]!.session_ref);
      assert.ok(page !== undefined);
      assert.equal(page.conversation.provider, 'antigravity');
      assert.deepEqual(page.turns.map((t) => [t.prompt, t.response, t.response_status, t.model]), [
        ['Rename the test fixture', null, 'unavailable', 'Gemini 3.5 Pro (High)'],
        ['Now run it', null, 'missing', null],
      ]);
      const summary = summarizeConversation(page);
      assert.equal(summary.turns[0]?.outcome, 'ended');
      assert.deepEqual(summary.turns[0]?.observed.tools, { command: 1, edit: 1 });
      assert.equal(summary.turns[0]?.observed.tool_failures, 1);
      assert.equal(summary.state, 'working');
    } finally {
      store.close();
    }
    const bytes = everything(root);
    for (const text of ['Rename the test fixture', 'Now run it', SECRET]) assert.equal(bytes.includes(text), false, `${text} is not readable on disk`);
    assert.equal(everything(queueDir(root)).includes('Gemini'), false, 'the model is not queued for the server');
  });
});

describe('Antigravity messages that waited (EXP-4.58)', () => {
  const read = async (root: string) => {
    const directory = join(root, PERSONAL_DIRECTORY_NAME);
    const key = await protector.unprotect(readFileSync(join(directory, PERSONAL_KEY_FILE_NAME), 'utf8').split('\n')[1] ?? '');
    assert.ok(key !== undefined);
    const store = await openPersonalStore(join(directory, HISTORY_FILE_NAME), key, { retentionDays: 30, maxBytes: 50 * 1024 * 1024 });
    assert.ok(store !== undefined);
    return store;
  };
  const stop = (id: string, message: string, idle = true) => payload('Stop', id, { executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: idle, lastUserInput: message });
  const begin = (id: string, message: string, steps: number) => payload('PreInvocation', id, { invocationNum: 0, initialNumSteps: steps, lastUserInput: message });

  it('keeps the message that belongs to each turn, in the order and with the values of a real conversation', async () => {
    const { root, reporter } = await start('waiting', true);
    const id = randomUUID();
    await hook(root, payload('SessionStart', id));
    await hook(root, begin(id, 'Write about blue', 10));
    await hook(root, stop(id, 'Write about blue', false));
    await hook(root, begin(id, 'Write about blue', 11)); // the waiting message, not yet named
    await hook(root, stop(id, 'What should I bring'));
    await hook(root, begin(id, 'continue', 13));
    await hook(root, stop(id, 'continue'));
    await hook(root, begin(id, 'continue', 15)); // really the same message twice
    await hook(root, stop(id, 'continue'));
    await hook(root, begin(id, 'continue', 17)); // no end seen: unknown, so not claimed
    await reporter.close();
    running.splice(running.indexOf(reporter), 1);
    const store = await read(root);
    try {
      const ref = store.conversations()[0]!.session_ref;
      assert.deepEqual(store.conversation(ref)!.turns.map((t) => t.prompt), ['Write about blue', 'What should I bring', 'continue', 'continue', null]);
      assert.deepEqual(store.search('bring').map((h) => h.seq), [2]);
      assert.deepEqual(store.search('blue').map((h) => h.seq), [1]);
    } finally {
      store.close();
    }
  });

  it('keeps both messages when Antigravity takes a waiting one into the running turn', async () => {
    const { root, reporter } = await start('merged', true);
    const id = randomUUID();
    await hook(root, begin(id, 'Write about herons', 1));
    await hook(root, stop(id, 'Say lantern', false));
    await hook(root, begin(id, 'Say lantern', 6)); // another waiting message, not yet named
    await hook(root, stop(id, 'Thank you'));
    await reporter.close();
    running.splice(running.indexOf(reporter), 1);
    const store = await read(root);
    try {
      assert.deepEqual(store.conversation(store.conversations()[0]!.session_ref)!.turns.map((t) => t.prompt), ['Write about herons\n\nSay lantern', 'Thank you']);
      assert.deepEqual([store.search('herons').length, store.search('lantern').length], [1, 1]);
    } finally {
      store.close();
    }
  });

  it('never gives a message to an earlier turn when the start of its own turn was missed', async () => {
    const { root, reporter } = await start('missed', true);
    const id = randomUUID();
    await hook(root, begin(id, 'First message', 1));
    await hook(root, stop(id, 'First message'));
    await hook(root, stop(id, 'Second message')); // its PreInvocation never arrived
    await reporter.close();
    running.splice(running.indexOf(reporter), 1);
    const store = await read(root);
    try {
      assert.deepEqual(store.conversation(store.conversations()[0]!.session_ref)!.turns.map((t) => t.prompt), ['First message']);
    } finally {
      store.close();
    }
  });
});

describe('Antigravity hooks file', () => {
  const other = { mine: { enabled: false, PreToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: 'check.cmd' }] }], Stop: [{ type: 'command', command: 'beep' }] } };

  it('adds one group, keeps everything else, and takes only its own out again', () => {
    const hooks = antigravityHooks('C:\\data\\a2a', 'C:\\app\\hook.js', 'C:\\app\\node.exe');
    const added = addAntigravityHooks(other, hooks);
    assert.deepEqual(Object.keys(added), ['mine', 'a2a']);
    assert.equal(added['mine'], other.mine);
    assert.deepEqual(Object.keys(added['a2a'] as object).sort(), ['PostToolUse', 'PreInvocation', 'SessionStart', 'Stop'], 'no PreToolUse: A2A is never asked for a decision');
    assert.deepEqual(addAntigravityHooks(added, hooks), added, 'again changes nothing');
    assert.deepEqual(findAntigravityHooks(added, hooks).current.length, 4);
    assert.deepEqual(removeAntigravityHooks(added, hooks), other);
    // A handler the person put in A2A's group stays, and so does a second installation's group.
    const shared = { a2a: { ...(added['a2a'] as object), Stop: [...((added['a2a'] as Record<string, unknown[]>)['Stop'] ?? []), { type: 'command', command: 'beep' }] } };
    assert.deepEqual(removeAntigravityHooks(shared, hooks), { a2a: { Stop: [{ type: 'command', command: 'beep' }] } });
    const second = antigravityHooks('C:\\data\\b', 'C:\\app\\hook.js', 'C:\\app\\node.exe');
    const both = addAntigravityHooks(added, second);
    assert.equal(Object.keys(both).length, 3);
    assert.equal(findAntigravityHooks(both, hooks).foreign, 4);
    assert.deepEqual(removeAntigravityHooks(both, second), added);
  });

  it('installs, reports and removes through the command, with a preview first', async () => {
    const env = { ...process.env, A2A_ANTIGRAVITY_DIR: join(BASE, 'config'), CLAUDE_CONFIG_DIR: join(BASE, 'c'), CODEX_HOME: join(BASE, 'x'), LOCALAPPDATA: join(BASE, 'l'), ProgramData: join(BASE, 'pd'), ProgramFiles: join(BASE, 'pf') };
    const file = join(env.A2A_ANTIGRAVITY_DIR, 'hooks.json');
    const root = join(BASE, 'data');
    const lines: string[] = [];
    let versions: Record<string, string | null> = { app: '2.42.0', ide: '2.9.0' };
    const io = { env, say: (line: string) => lines.push(line), version: () => undefined, ask: async () => false, antigravity: () => versions };
    const a2a = (...args: string[]) => run([...args, '--root', root], io);
    assert.equal(await a2a('hooks', 'install', '--antigravity', '--user'), 0, lines.join('\n'));
    assert.equal(existsSync(file), false, 'a preview writes nothing');
    mkdirSync(env.A2A_ANTIGRAVITY_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify(other));
    assert.equal(await a2a('hooks', 'install', '--antigravity', '--user', '--yes'), 0, lines.join('\n'));
    assert.equal(hookStates(root, env).antigravity, 'installed');
    const written = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    assert.deepEqual(written['mine'], other.mine);
    writeFileSync(file, JSON.stringify({ ...written, a2a: { ...(written['a2a'] as object), enabled: false } }));
    assert.equal(hookStates(root, env).antigravity, 'none', 'a group the person turned off is not connected');
    assert.equal(await a2a('hooks', 'uninstall', '--antigravity', '--user', '--yes'), 0, lines.join('\n'));
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), other);

    versions = { app: '2.30.1' };
    assert.equal(await a2a('hooks', 'install', '--antigravity', '--user', '--yes'), 1);
    assert.match(lines.join('\n'), /2\.30\.1 is older than 2\.33\.0/);
    versions = { app: '2.42.0' };
    writeFileSync(file, '{ not json');
    assert.equal(await a2a('hooks', 'install', '--antigravity', '--user', '--yes'), 1);
    assert.equal(readFileSync(file, 'utf8'), '{ not json', 'an unreadable file is left alone');
  });

  it('checks versions per program and says what it could not check', () => {
    assert.equal(antigravityCompatibility({ app: '2.33.0', cli: '1.5.22' }).problem, undefined);
    assert.match(antigravityCompatibility({ app: '2.42.0', cli: '1.5.21' }).problem ?? '', /CLI 1\.5\.21/);
    assert.equal(antigravityCompatibility({}).notes.length, 1);
    assert.equal(antigravityCompatibility({ app: null, ide: '2.9.0' }).notes.length, 2);
  });

  it('refuses paths cmd.exe would change', () => {
    assert.throws(() => antigravityHooks('C:\\100%\\a2a', HOOK));
  });

  it('writes a command that cmd.exe runs, for plain paths and for paths with spaces and an ampersand', { skip: process.platform !== 'win32' }, async () => {
    const { root } = await start('spaces & more');
    const copy = join(BASE, 'node copy');
    mkdirSync(copy);
    const node = join(copy, 'node.exe');
    copyFileSync(process.execPath, node);
    const commands = [antigravityHooks(root, HOOK, node).command];
    const short = await start('plain');
    const plain = antigravityHooks(short.root, HOOK, process.execPath);
    if (!/["]/.test(plain.command)) commands.push(plain.command);
    const cmd = process.env['ComSpec'] ?? 'cmd.exe';
    for (const [command, dir] of [[commands[0] as string, root], ...(commands[1] === undefined ? [] : [[commands[1], short.root]])] as [string, string][]) {
      const before = stored(dir).length;
      const ways = [
        { file: cmd, args: ['/c', command], verbatim: true },
        { file: cmd, args: ['/d', '/s', '/c', `"${command}"`], verbatim: true },
        { file: cmd, args: ['/C', `"${command}"`], verbatim: true },
      ];
      for (const [i, way] of ways.entries()) {
        const result = await hook(dir, payload('SessionStart', randomUUID()), way);
        assert.deepEqual([result.code, result.out], [0, ''], `way ${i}: ${command}`);
        assert.equal(stored(dir).length, before + i + 1, `way ${i} delivered: ${command}`);
      }
    }
  });
});

describe('older A2A servers', () => {
  it('get the heartbeat they know after refusing the longer one', async () => {
    const bodies: Record<string, unknown>[] = [];
    const server = http.createServer((request, response) => {
      let text = '';
      request.on('data', (c: Buffer) => (text += c.toString()));
      request.on('end', () => {
        const body = JSON.parse(text) as Record<string, Record<string, unknown>>;
        bodies.push(body);
        const known = Object.keys(body['processes'] ?? {}).length === 2 && Object.keys(body['integrations'] ?? {}).length === 2;
        response.writeHead(known ? 200 : 400, { 'content-type': 'application/json' }).end(known ? '{"recorded":true}' : '{"error":"malformed_heartbeat"}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const agent = { hooks: 'installed' as const, version: null };
    const sender = createSender({
      queue: { readBatch: () => ({ ok: true, events: [], quarantined: 0, unreadable: 0 }) as const, acknowledge: () => ({ ok: true, removed: 0 }) as const, setAside: () => ({ ok: true, moved: 0 }) as const },
      target: { address: '127.0.0.1', port: (server.address() as { port: number }).port },
      token: 'x'.repeat(32),
      reporterId: randomUUID(),
      heartbeatIntervalMs: 30,
      processes: () => ({ claude_code: 1, codex: 0, antigravity: 1 }),
      integrations: () => ({ claude_code: agent, codex: agent, antigravity: agent }),
    });
    sender.start();
    for (let i = 0; i < 100 && bodies.length < 3; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    await sender.stop();
    server.close();
    assert.equal(Object.keys(bodies[0]?.['processes'] as object).length, 3);
    for (const body of bodies.slice(1, 3)) assert.deepEqual(body['processes'], { claude_code: 1, codex: 0 });
  });
});

