/** Repository and branch labels (D-040): folder matching, branch reading, and what must never leave the device. */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

import type { NormalizedEvent } from '../src/event.js';
import { parseRecord, serializeRecord, MAX_RECORD_BYTES } from '../src/event-queue.js';
import { labelsFor, LABELS_FILE_NAME, normalizeFolder, readLabels, serializeLabels, type FolderLabel } from '../src/labels.js';
import { isBranchName, isRepositoryLabel, validateEvent } from '../src/validate.js';

const WINDOWS = process.platform === 'win32';
const BASE = mkdtempSync(join(tmpdir(), 'a2a-labels-test-'));
after(() => rmSync(BASE, { recursive: true, force: true, maxRetries: 5 }));

let n = 0;
let root: string;
let shop: string;
beforeEach(() => {
  root = join(BASE, String((n += 1)), 'data');
  shop = join(BASE, String(n), 'client-acme');
  mkdirSync(join(root, 'reporter'), { recursive: true });
  mkdirSync(join(shop, 'src', 'deep'), { recursive: true });
});

const file = () => join(root, 'reporter', LABELS_FILE_NAME);
const label = (...labels: FolderLabel[]) => writeFileSync(file(), serializeLabels(labels));
const repo = (folder: string, head: string) => {
  mkdirSync(join(folder, '.git'), { recursive: true });
  writeFileSync(join(folder, '.git', 'HEAD'), head);
};
const at = (cwd: unknown) => labelsFor(root, { cwd });

describe('folder labels', () => {
  it('apply to the folder and what is in it, and to nothing beside it', async () => {
    label({ folder: shop, repository: 'Web shop', branch: false });
    for (const cwd of [shop, join(shop, 'src', 'deep'), `${shop}${WINDOWS ? '\\' : '/'}`, join(shop, 'src', '..')]) assert.deepEqual(await at(cwd), { repository: 'Web shop' });
    for (const cwd of [`${shop}-two`, join(shop, '..'), 'client-acme', '', 7, null, undefined, `${shop}\0`]) assert.deepEqual(await at(cwd), {});
    if (WINDOWS) for (const cwd of [shop.toUpperCase(), shop.replaceAll('\\', '/'), `\\\\?\\${shop}`]) assert.deepEqual(await at(cwd), { repository: 'Web shop' });
  });

  it('the closest labelled folder wins', async () => {
    label({ folder: join(shop, 'src'), repository: 'Inner', branch: false }, { folder: shop, repository: 'Outer', branch: false });
    assert.deepEqual([await at(join(shop, 'src', 'deep')), await at(shop)], [{ repository: 'Inner' }, { repository: 'Outer' }]);
  });

  it('without labels, or with a file that cannot be understood, nothing of the payload is read', async () => {
    let reads = 0;
    const payload = new Proxy({ cwd: shop }, { getOwnPropertyDescriptor: (t, k) => ((reads += 1), Reflect.getOwnPropertyDescriptor(t, k)), get: () => ((reads += 1), shop) });
    assert.deepEqual(await labelsFor(root, payload), {});
    const good = { folder: shop, repository: 'Web shop', branch: false };
    for (const text of ['', '{', 'null', '[]', '{"version":2,"labels":[]}', JSON.stringify({ version: 1, labels: [good, { ...good, repository: shop }] }), JSON.stringify({ version: 1, labels: [{ ...good, folder: 'relative' }] }), JSON.stringify({ version: 1, labels: Array(201).fill(good) }), ' '.repeat(300 * 1024)]) {
      writeFileSync(file(), text);
      assert.equal(readLabels(root), undefined);
      assert.deepEqual(await labelsFor(root, payload), {});
    }
    assert.equal(reads, 0);
  });
});

describe('branch', () => {
  const share = () => label({ folder: shop, repository: 'Web shop', branch: true });
  const branch = async (cwd = shop) => (await at(cwd)).branch;

  it('is read only when chosen', async () => {
    repo(shop, 'ref: refs/heads/main\n');
    label({ folder: shop, repository: 'Web shop', branch: false });
    assert.deepEqual(await at(shop), { repository: 'Web shop' });
    share();
    assert.deepEqual(await at(join(shop, 'src')), { repository: 'Web shop', branch: 'main' });
  });

  it('is left out, and the repository kept, when HEAD is anything but a plain branch', async () => {
    share();
    assert.deepEqual(await at(shop), { repository: 'Web shop' }, 'no repository');
    for (const head of ['0123456789abcdef0123456789abcdef01234567\n', 'ref: refs/tags/v1\n', 'ref: refs/heads/', `ref: refs/heads/${'a'.repeat(81)}\n`, `ref: refs/heads/${'a'.repeat(400)}\n`, 'ref: refs/heads/with space\n', 'ref: refs/heads/main\nsecret\n', 'token=abc', '']) {
      repo(shop, head);
      assert.deepEqual(await at(shop), { repository: 'Web shop' }, JSON.stringify(head.slice(0, 40)));
    }
  });

  it('is never that of another repository', async () => {
    share();
    repo(shop, 'ref: refs/heads/main\n');
    repo(join(shop, 'src'), 'ref: refs/heads/private-client\n');
    assert.deepEqual(await at(join(shop, 'src', 'deep')), { repository: 'Web shop' });
    assert.equal(await branch(), 'main');
  });

  it('follows real Git: a new repository, a switch and a worktree', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', shop, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore', windowsHide: true });
    share();
    git('init', '-b', 'trunk');
    assert.equal(await branch(), 'trunk');
    git('commit', '--allow-empty', '-m', 'x');
    git('checkout', '-b', 'fix/one');
    assert.equal(await branch(), 'fix/one');
    const tree = join(shop, 'trees', 'two');
    git('worktree', 'add', '-b', 'fix/two', tree);
    assert.equal(await branch(tree), undefined, 'inside the labelled folder but not its branch');
    label({ folder: tree, repository: 'Web shop', branch: true });
    assert.equal(await branch(tree), 'fix/two');
    git('checkout', '--detach');
    share();
    assert.equal(await branch(), undefined);
  });

  it('never follows a pointer to another computer', { skip: !WINDOWS }, async () => {
    share();
    // The administrative share of this computer: readable, so only the refusal keeps the branch out.
    const real = join(BASE, String(n), 'elsewhere');
    mkdirSync(real);
    writeFileSync(join(real, 'HEAD'), 'ref: refs/heads/leak\n');
    writeFileSync(join(shop, '.git'), `gitdir: ${real}\n`);
    assert.equal(await branch(), 'leak', 'a local pointer is followed');
    for (const target of [`\\\\localhost\\${real.replace(':', '$')}`, `//localhost/${real.replace(':', '$')}`, `\\\\?\\${real}`]) {
      writeFileSync(join(shop, '.git'), `gitdir: ${target}\n`);
      assert.equal(await branch(), undefined, target);
    }
  });
});

describe('labels in events', () => {
  const v1 = { schema_version: 1, event_id: randomUUID(), provider: 'codex', session_ref: 'a'.repeat(64), event_type: 'agent_stop', observed_at: '2026-12-21T10:00:00.000Z' };
  const v2 = { ...v1, schema_version: 2, repository: 'Web shop' };

  it('are accepted in version 2 only, the branch only with a repository', () => {
    for (const good of [v1, v2, { ...v2, branch: 'fix/one' }]) {
      const result = validateEvent(good);
      assert.ok(result.ok);
      assert.deepEqual(result.event, good);
    }
    const errors = (input: unknown) => {
      const result = validateEvent(input);
      return result.ok ? [] : result.errors;
    };
    assert.deepEqual(errors({ ...v1, repository: 'Web shop' }), [{ code: 'unknown_field' }]);
    assert.deepEqual(errors({ ...v1, schema_version: 2, branch: 'main' }), [{ code: 'missing_field', field: 'repository' }]);
    assert.deepEqual(errors({ ...v2, repository: 'C:\\work' }), [{ code: 'invalid_value', field: 'repository' }]);
    assert.deepEqual(errors({ ...v2, branch: undefined }), [{ code: 'invalid_value', field: 'branch' }]);
    assert.deepEqual(errors({ ...v2, cwd: 'x' }), [{ code: 'unknown_field' }]);
  });

  it('cannot be a path, an address or hidden text', () => {
    for (const bad of ['', ' x', 'a/b', 'a\\b', 'https://host/x', 'x'.repeat(41), 'a\nb', 'a\u202eb', 'a\u200bb', '\ud800', 'a\u2028b', 5, null]) assert.equal(isRepositoryLabel(bad), false, JSON.stringify(bad));
    for (const good of ['Web shop', 'büro', '商店', 'x'.repeat(40), '😀'.repeat(40)]) assert.equal(isRepositoryLabel(good), true, good);
    for (const bad of ['', 'a b', 'a\n', 'é', 'x'.repeat(81), "a';--", undefined]) assert.equal(isBranchName(bad), false, String(bad));
  });

  it('survive the queue at their largest, and a record without them is unchanged', () => {
    const largest = { ...v2, repository: '😀'.repeat(40), branch: 'b'.repeat(80), event_type: 'permission_request' } as unknown as NormalizedEvent;
    const record = Buffer.from(serializeRecord(largest));
    assert.ok(record.length <= MAX_RECORD_BYTES, String(record.length));
    assert.deepEqual(parseRecord(record), largest);
    assert.deepEqual(Object.keys((JSON.parse(serializeRecord(v1 as NormalizedEvent)) as { event: object }).event), Object.keys(v1));
  });
});

it('normalizeFolder accepts absolute paths only', () => {
  for (const bad of ['x', '', undefined, 'a'.repeat(5000)]) assert.equal(normalizeFolder(bad), undefined);
});
