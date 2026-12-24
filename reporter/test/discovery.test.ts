/** Agent process discovery (D-048): counts only, bounded, never failing the reporter. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { scanAgents, startDiscovery, type AgentCounts } from '../src/discovery.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('agent discovery', () => {
  it('reports the latest successful scan while fresh, and nothing after 3 minutes', async () => {
    let time = 1_000_000;
    const results: (AgentCounts | undefined)[] = [{ claude_code: 2, codex: 1, antigravity: 0 }];
    const discovery = startDiscovery(60_000, async () => results.shift(), () => time);
    await tick();
    assert.deepEqual(discovery.latest(), { claude_code: 2, codex: 1, antigravity: 0 });
    time += 3 * 60_000;
    assert.deepEqual(discovery.latest(), { claude_code: 2, codex: 1, antigravity: 0 });
    time += 1;
    assert.equal(discovery.latest(), undefined);
    discovery.stop();
  });

  it('survives a failing or rejecting scan', async () => {
    const discovery = startDiscovery(60_000, async () => {
      throw new Error('boom');
    });
    await tick();
    assert.equal(discovery.latest(), undefined);
    discovery.stop();
  });

  it('runs one scan at a time', async () => {
    let running = 0;
    let most = 0;
    let release: () => void = () => {};
    const discovery = startDiscovery(5, () => {
      running++;
      most = Math.max(most, running);
      return new Promise((resolve) => {
        release = () => {
          running--;
          resolve({ claude_code: 0, codex: 0, antigravity: 0 });
        };
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(most, 1);
    release();
    discovery.stop();
  });

  it('returns two small counts from a real scan on Windows, and undefined elsewhere', { timeout: 30_000 }, async () => {
    const counts = await scanAgents();
    if (process.platform !== 'win32') {
      assert.equal(counts, undefined);
      return;
    }
    assert.ok(counts !== undefined, 'scan failed');
    assert.deepEqual(Object.keys(counts).sort(), ['antigravity', 'claudePids', 'claude_code', 'codex']);
    for (const n of [counts.claude_code, counts.codex]) assert.ok(Number.isInteger(n) && n >= 0 && n <= 64);
    // This test runs inside Claude Code or beside it; every ID is a positive integer and none is sent (sender.ts copies two counts).
    for (const pid of counts.claudePids) assert.ok(Number.isSafeInteger(pid) && pid > 0);
    assert.ok(counts.claudePids.size >= counts.claude_code);
  });
});
