/** Search, filters and bookmarks (D-063): local, whole words, nothing left behind after deletion. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { openPersonalStore, type PersonalStore } from '../src/personal-store.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-search-test-'));
const opened: PersonalStore[] = [];
after(() => {
  for (const s of opened) s.close();
  rmSync(BASE, { recursive: true, force: true, maxRetries: 5 });
});
const ref = (n: number) => n.toString(16).padStart(64, '0');
const at = (daysAgo: number, sec = 0) => new Date(Date.now() - daysAgo * 86_400_000 + sec * 1000).toISOString();

async function store(name: string) {
  const s = await openPersonalStore(join(BASE, name), randomBytes(32), { retentionDays: 365, maxBytes: 500 * 1024 * 1024 });
  assert.ok(s !== undefined);
  opened.push(s);
  return s;
}

describe('search and filters', () => {
  it('finds names, prompts, replies, projects, agents and activity; filters; sorts; pages; bookmarks', async () => {
    const s = await store('find.db');
    s.addPrompt({ provider: 'claude-code', sessionRef: ref(1), at: at(5), text: 'Fix the invoice rounding bug', truncated: false });
    s.addResponse({ provider: 'claude-code', sessionRef: ref(1), at: at(5, 30), text: 'Rounding fixed in billing.ts', truncated: false });
    s.addPrompt({ provider: 'codex', sessionRef: ref(2), at: at(1), text: 'Write release notes', truncated: false });
    s.addResponse({ provider: 'codex', sessionRef: ref(2), at: at(1, 20), text: 'Release notes mention the invoice change', truncated: false });
    s.addEvent({ provider: 'codex', sessionRef: ref(2), at: at(1, 5), type: 'tool_use_start', activity: 'command' });
    s.addPrompt({ provider: 'claude-code', sessionRef: ref(3), at: at(0), text: 'Unrelated question', truncated: false });
    s.setProject(ref(3), 'Invoice tools');
    s.rename(ref(2), 'Release work');

    const relevance = s.find({ q: 'invoice' });
    assert.deepEqual(new Set(relevance.results.map((r) => r.conversation.session_ref)), new Set([ref(1), ref(2), ref(3)]));
    assert.deepEqual(relevance.terms, ['invoice']);
    const byRef = Object.fromEntries(relevance.results.map((r) => [r.conversation.session_ref, r]));
    assert.deepEqual(byRef[ref(1)]?.matched, ['your prompt', 'name'], 'its automatic name holds the word too');
    assert.deepEqual(byRef[ref(2)]?.matched, ['agent message']);
    assert.deepEqual(byRef[ref(3)]?.matched, ['project']);
    assert.equal(byRef[ref(1)]?.hits[0]?.seq, 1);
    assert.match(byRef[ref(1)]?.hits[0]?.snippet ?? '', /invoice/);
    assert.deepEqual(s.find({ q: 'invoice', sort: 'date' }).results.map((r) => r.conversation.session_ref), [ref(3), ref(2), ref(1)]);
    assert.deepEqual(s.find({ q: 'release work' }).results.map((r) => r.matched.includes('name')), [true], 'custom name');
    assert.deepEqual(s.find({ q: 'codex' }).results.map((r) => r.conversation.session_ref), [ref(2)], 'agent name');
    assert.deepEqual(s.find({ q: 'command' }).results.map((r) => r.conversation.session_ref), [ref(2)], 'activity category');
    assert.deepEqual(s.find({ q: 'invoice', provider: 'codex' }).results.map((r) => r.conversation.session_ref), [ref(2)]);
    assert.deepEqual(s.find({ project: 'Invoice tools' }).results.map((r) => r.conversation.session_ref), [ref(3)]);
    assert.deepEqual(s.find({ from: at(2) }).results.map((r) => r.conversation.session_ref), [ref(3), ref(2)]);
    assert.deepEqual(s.find({ to: at(3) }).results.map((r) => r.conversation.session_ref), [ref(1)]);
    assert.deepEqual(s.find({ q: 'invo' }).total, 0, 'whole words only');
    assert.equal(s.setBookmark(ref(1), true), true);
    assert.deepEqual(s.find({ bookmarked: true }).results.map((r) => r.conversation.session_ref), [ref(1)]);
    assert.equal(s.conversationInfo(ref(1))?.bookmarked, true);
    const page1 = s.find({ q: 'invoice', limit: 2 });
    const page2 = s.find({ q: 'invoice', limit: 2, offset: 2 });
    assert.deepEqual([page1.total, page1.results.length, page2.results.length], [3, 2, 1]);
    assert.deepEqual(s.find({ state: (c) => c.provider === 'codex' }).total, 1);

    assert.equal(s.deleteConversation(ref(1)), true);
    assert.equal(s.find({ q: 'rounding' }).total, 0, 'deleted text is not found');
    assert.equal(s.find({ bookmarked: true }).total, 0);
    s.deleteAll();
    assert.equal(s.find({ q: 'invoice' }).total, 0);
  });

  it('stays fast on a large history (1,000 conversations, 10,000 turns)', async () => {
    const s = await store('large.db');
    const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];
    for (let c = 0; c < 1000; c += 1) {
      for (let t = 0; t < 10; t += 1) {
        s.addPrompt({ provider: c % 2 ? 'codex' : 'claude-code', sessionRef: ref(1000 + c), at: at(c % 60, t), text: `${words[(c + t) % 8]} task ${c} step ${t} ${'context '.repeat(20)}`, truncated: false });
      }
    }
    const started = performance.now();
    const found = s.find({ q: 'charlie' });
    const filtered = s.find({ provider: 'codex', from: at(10) });
    const elapsed = performance.now() - started;
    assert.ok(found.total > 0 && filtered.total > 0);
    assert.ok(elapsed < 1500, `${Math.round(elapsed)} ms`);
    console.log(`find on 1,000 conversations: ${Math.round(elapsed)} ms for 2 queries`);
  });
});
