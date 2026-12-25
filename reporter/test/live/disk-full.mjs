// A really full disk: personal history on a file system of 6 MB. Nothing that was stored may be damaged, and
// everything must work again once something else on the disk was deleted (D-084). Deleting history on a disk without a single free
// page may be refused: SQLite writes a journal first, and doing without it would risk the whole file. Linux only for want of a small disk on Windows; the store's code is the same:
//   docker run --rm --tmpfs /disk:size=6m -v "$PWD/reporter:/reporter:ro" <the image of Dockerfile> node /reporter/test/live/disk-full.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { openPersonalStore } from '../../dist/src/personal-store.js';

const file = '/disk/history.db';
const key = randomBytes(32);
const limits = { retentionDays: 30, maxBytes: 200 * 1024 * 1024 };
const ref = (i) => i.toString(16).padStart(64, '0');
writeFileSync('/disk/other', randomBytes(1024 * 1024)); // someone else's file
let store = await openPersonalStore(file, key, limits);
const add = (i) => {
  try {
    store.addPrompt({ provider: 'codex', sessionRef: ref(i), at: new Date(Date.now() - i).toISOString(), text: `Synthetic ${i} ${randomBytes(1500).toString('hex')}`, truncated: false });
    return undefined;
  } catch (error) {
    return error.message;
  }
};
let stored = 0;
let refused;
while (refused === undefined && stored < 5_000) if ((refused = add(stored)) === undefined) stored += 1;
assert.equal(refused, 'database or disk is full');
const all = () => store.stats().conversations;
assert.equal(all(), stored, 'the refused one left nothing behind');
assert.match(store.conversation(ref(stored - 1)).turns[0].prompt, new RegExp(`^Synthetic ${stored - 1} `));
store.close();

store = await openPersonalStore(file, key, limits);
assert.ok(store, 'opens while the disk is full');
assert.equal(all(), stored);
rmSync('/disk/other');
for (let i = 0; i < 100; i++) assert.equal(store.deleteConversation(ref(i)), true);
assert.equal(all(), stored - 100);
assert.equal(add(99_999), undefined, 'and writes again');
store.close();
assert.equal(new DatabaseSync(file).prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
console.log(`full after ${stored} conversations; none lost, all works again with some space`);
