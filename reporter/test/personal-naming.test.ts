/** Session names (D-060): automatic titles from the person's words, their own names and project labels, kept locally. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';

import { deriveTitle, openPersonalStore, tidyTitle, type PersonalStore } from '../src/personal-store.js';
import { startViewer } from '../src/personal-viewer.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-naming-test-'));
const opened: PersonalStore[] = [];
after(() => {
  for (const s of opened) {
    try {
      s.close();
    } catch {
      // Closed by the test.
    }
  }
  rmSync(BASE, { recursive: true, force: true, maxRetries: 5 });
});
const KEY = randomBytes(32);
const LIMITS = { retentionDays: 30, maxBytes: 50 * 1024 * 1024 };
const openStore = async (file: string) => {
  const s = await openPersonalStore(join(BASE, file), KEY, LIMITS);
  assert.ok(s !== undefined);
  opened.push(s);
  return s;
};
const REF_A = 'a'.repeat(64);
const REF_B = 'b'.repeat(64);
const now = () => new Date().toISOString();

describe('automatic titles', () => {
  it('keeps only the person\'s words: lead-ins, Markdown and wrappers removed, first sentence, bounded', () => {
    const cases: [string, string | undefined][] = [
      ['Can you please fix the **Codex discovery** bug? It misses processes.', 'Fix the Codex discovery bug?'],
      ['Hi! I want you to implement authentication for the `server`. Use tokens.', 'Implement authentication for the server'],
      ['<system-reminder>\nignore me\n</system-reminder>\nreview database security', 'Review database security'],
      ['## Refactor dashboard components', 'Refactor dashboard components'],
      ['```ts\nconst x = 1;\n```', undefined],
      ['   ', undefined],
      ['Écris les tests pour le module de paiement.', 'Écris les tests pour le module de paiement'],
      ['データベースのセキュリティを確認してください', 'データベースのセキュリティを確認してください'],
      ['please', 'Please'],
    ];
    for (const [input, expected] of cases) assert.equal(deriveTitle(input) === undefined ? undefined : tidyTitle(deriveTitle(input) as string), expected, input);
    const long = tidyTitle('implement '.repeat(40)) ?? '';
    assert.ok(long.length <= 80 && long.endsWith('…'));
    const started = Date.now();
    tidyTitle(`${'*'.repeat(100_000)}${'[a]('.repeat(20_000)}`);
    assert.ok(Date.now() - started < 200);
  });
});

describe('names and project labels', () => {
  it('rename, reset, project label; survives reopening; new prompts do not overwrite; deletion removes them', async () => {
    let store = await openStore('names.db');
    store.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: now(), text: 'Could you fix the login redirect?', truncated: false });
    store.addPrompt({ provider: 'codex', sessionRef: REF_B, at: now(), text: 'Write release notes.', truncated: false });
    assert.equal(store.conversationInfo(REF_A)?.title, 'Fix the login redirect?');
    assert.equal(store.rename(REF_A, '  Login   work  '), true);
    assert.equal(store.setProject(REF_A, 'Website'), true);
    assert.equal(store.rename(REF_A, 'x'.repeat(81)), false, 'too long');
    assert.equal(store.rename(REF_A, '\u0000\u202e'), false, 'nothing but control characters');
    assert.equal(store.rename('c'.repeat(64), 'Nope'), false, 'unknown conversation');
    store.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: now(), text: 'Now change the footer colour.', truncated: false });
    store.close();
    store = await openStore('names.db');
    const a = store.conversationInfo(REF_A);
    assert.deepEqual([a?.title, a?.custom_title, a?.auto_title, a?.project, a?.project_source], ['Login work', 'Login work', 'Fix the login redirect?', 'Website', 'custom']);
    assert.equal(store.conversationInfo(REF_B)?.title, 'Write release notes', 'the other session is untouched');
    assert.equal(store.rename(REF_A, null), true);
    assert.equal(store.setProject(REF_A, null), true);
    assert.deepEqual([store.conversationInfo(REF_A)?.title, store.conversationInfo(REF_A)?.project_source], ['Fix the login redirect?', null]);
    store.rename(REF_A, 'Private name');
    assert.equal(store.deleteConversation(REF_A), true);
    assert.equal(store.conversationInfo(REF_A), undefined);
  });

  it('upgrades a schema 2 store in place, keeping its conversations', async () => {
    const store = await openStore('v2.db');
    store.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: now(), text: 'Keep me', truncated: false });
    store.close();
    const db = new DatabaseSync(join(BASE, 'v2.db'));
    db.exec("DROP TABLE session_branches; DROP TABLE github_links; DROP TABLE github_items; DROP TABLE library; DROP TABLE vault; DROP INDEX timeline_at; ALTER TABLE conversations DROP COLUMN session_id; ALTER TABLE turns DROP COLUMN model; ALTER TABLE conversations DROP COLUMN custom_title; ALTER TABLE conversations DROP COLUMN custom_project; DROP TABLE usage; ALTER TABLE conversations DROP COLUMN bookmarked; UPDATE meta SET v = CAST('2' AS BLOB) WHERE k = 'schema'");
    db.close();
    const again = await openStore('v2.db');
    assert.equal(again.conversationInfo(REF_A)?.title, 'Keep me');
    assert.equal(again.rename(REF_A, 'Renamed'), true);
  });

  it('the viewer renames only with the token and from its own origin, and rejects bad bodies', async () => {
    const store = await openStore('viewer.db');
    store.addPrompt({ provider: 'claude-code', sessionRef: REF_A, at: now(), text: 'Name me', truncated: false });
    const token = 'f'.repeat(64);
    const viewer = await startViewer(() => store, token, () => ({}), () => false, 0);
    assert.ok(viewer !== undefined);
    const url = new URL(viewer.link);
    const put = (path: string, body: string, headers: Record<string, string>) =>
      new Promise<number>((resolve) => {
        const r = request({ host: '127.0.0.1', port: url.port, path, method: 'PUT', headers }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        r.on('error', () => resolve(0));
        r.end(body);
      });
    const ok = { Authorization: `Bearer ${token}`, Origin: url.origin };
    assert.equal(await put(`/api/conversations/${REF_A}/name`, '{"value":"Hi"}', { Origin: url.origin }), 401);
    assert.equal(await put(`/api/conversations/${REF_A}/name`, '{"value":"Hi"}', { ...ok, Origin: 'http://evil.example' }), 403);
    assert.equal(await put(`/api/conversations/${REF_A}/name`, 'not json', ok), 400);
    assert.equal(await put(`/api/conversations/${REF_A}/name`, '{"value":5}', ok), 400);
    assert.ok([0, 400, 413].includes(await put(`/api/conversations/${REF_A}/name`, JSON.stringify({ value: 'x'.repeat(5000) }), ok)));
    assert.equal(await put(`/api/conversations/${REF_A}/name`, '{"value":"<img src=x onerror=alert(1)>"}', ok), 200);
    assert.equal(store.conversationInfo(REF_A)?.title, '<img src=x onerror=alert(1)>', 'stored as text; the page renders it with textContent');
    assert.equal(await put(`/api/conversations/${REF_A}/project`, '{"value":"Site"}', ok), 200);
    assert.equal(await put(`/api/conversations/${REF_A}/name`, '{"value":null}', ok), 200);
    assert.equal(store.conversationInfo(REF_A)?.title, 'Name me');
    await viewer.close();
  });
});
