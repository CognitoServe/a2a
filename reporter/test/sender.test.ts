/**
 * Unit tests for the delivery sender's pure parts (Stage 2.3): server URL restriction, token format, backoff
 * and response validation. Delivery itself is tested end to end against the real server and PostgreSQL in
 * `server/test/delivery.test.ts`.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import type { NormalizedEvent } from '../src/event.js';
import { backoffDelay, createSender, isValidToken, longestDelay, parseServerUrl, validateIngestionResponse } from '../src/sender.js';

function event(): NormalizedEvent {
  return {
    schema_version: 1,
    event_id: randomUUID(),
    provider: 'claude-code',
    session_ref: randomBytes(32).toString('hex'),
    event_type: 'agent_stop',
    observed_at: '2026-12-19T10:00:00.000Z',
  };
}

describe('parseServerUrl: loopback HTTP only', () => {
  it('accepts loopback hosts, mapping localhost to 127.0.0.1 (no name resolution)', () => {
    assert.deepEqual(parseServerUrl('http://127.0.0.1:8787'), { address: '127.0.0.1', port: 8787 });
    assert.deepEqual(parseServerUrl('http://localhost:9000/'), { address: '127.0.0.1', port: 9000 });
    assert.deepEqual(parseServerUrl('http://[::1]:8787'), { address: '::1', port: 8787 });
    assert.deepEqual(parseServerUrl('http://127.0.0.1'), { address: '127.0.0.1', port: 80 });
    // The WHATWG URL parser canonicalizes other spellings of 127.0.0.1 before the check.
    assert.deepEqual(parseServerUrl('http://127.1:8787'), { address: '127.0.0.1', port: 8787 });
  });

  for (const url of [
    'https://127.0.0.1:8787',
    'http://192.168.1.10:8787',
    'http://0.0.0.0:8787',
    'http://127.0.0.2:8787',
    'http://example.com:8787',
    'http://localhost.example.com',
    'http://user:pw@127.0.0.1:8787',
    'http://127.0.0.1:8787/v1/events',
    'http://127.0.0.1:8787/?x=1',
    'http://127.0.0.1:0',
    'file:///C:/x',
    '127.0.0.1:8787',
    '',
  ]) {
    it(`refuses ${url === '' ? 'an empty string' : url}`, () => {
      assert.equal(parseServerUrl(url), undefined);
    });
  }

  it('refuses non-strings', () => {
    for (const value of [undefined, null, 8787, {}]) {
      assert.equal(parseServerUrl(value), undefined);
    }
  });
});

describe('isValidToken', () => {
  it('matches the server token format (32–512 printable ASCII, no spaces)', () => {
    assert.ok(isValidToken('x'.repeat(32)));
    assert.ok(isValidToken('x'.repeat(512)));
    for (const value of ['x'.repeat(31), 'x'.repeat(513), `${'x'.repeat(32)} `, `${'x'.repeat(32)}é`, 1, undefined]) {
      assert.equal(isValidToken(value), false);
    }
  });

  it('is enforced when a sender is created', () => {
    const queue = { readBatch: () => ({ ok: true, events: [], quarantined: 0, unreadable: 0 }) as const, acknowledge: () => ({ ok: true, removed: 0 }) as const, setAside: () => ({ ok: true, moved: 0 }) as const };
    assert.throws(() => createSender({ queue, target: { address: '127.0.0.1', port: 1 }, token: 'short' }));
    assert.throws(() => createSender({ queue, target: { address: '127.0.0.1', port: 1 }, token: 'x'.repeat(32), batchSize: 1001 }));
  });
});

describe('backoffDelay: exponential with equal jitter', () => {
  it('tries a server on this computer again within seconds, any other within a minute', () => {
    for (const here of ['localhost', '127.0.0.1', '::1']) assert.equal(longestDelay(here, 60_000), 5_000);
    for (const elsewhere of ['a2a.example.com', '192.168.1.4', 'localhost.example.com', undefined]) assert.equal(longestDelay(elsewhere, 60_000), 60_000);
    assert.equal(longestDelay('localhost', 100), 100, 'never longer than asked for');
  });

  it('doubles per failure between half and all of the exponential delay, capped at the maximum', () => {
    assert.equal(backoffDelay(1, 1000, 60_000, () => 0), 500);
    assert.equal(backoffDelay(1, 1000, 60_000, () => 0.999999), 1000);
    assert.equal(backoffDelay(2, 1000, 60_000, () => 0), 1000);
    assert.equal(backoffDelay(4, 1000, 60_000, () => 0), 4000);
    assert.equal(backoffDelay(7, 1000, 60_000, () => 1), 60_000);
    assert.equal(backoffDelay(500, 1000, 60_000, () => 0), 30_000, 'large failure counts stay capped');
  });

  it('spreads retries over the jitter range', () => {
    const delays = new Set(Array.from({ length: 200 }, () => backoffDelay(5, 1000, 60_000, Math.random)));
    assert.ok([...delays].every((d) => d >= 8000 && d <= 16_000));
    assert.ok(delays.size > 50, 'delays differ between attempts');
  });
});

describe('validateIngestionResponse', () => {
  const events = [event(), event(), event()];
  const [a, b, c] = events.map((e) => e.event_id);
  const good = () => ({
    stored: true,
    accepted: 1,
    duplicates: 1,
    rejected: 1,
    results: [
      { index: 0, status: 'accepted', event_id: a },
      { index: 1, status: 'duplicate', event_id: b },
      { index: 2, status: 'rejected', errors: [{ code: 'conflicting_event_id' }, { code: 'invalid_value', field: 'observed_at' }] },
    ],
  });

  it('returns the stored and rejected IDs of a committed response', () => {
    assert.deepEqual(validateIngestionResponse(good(), events), { stored: [a, b], accepted: 1, duplicate: 1, rejected: [c] });
  });

  const broken: [string, (body: ReturnType<typeof good>) => unknown][] = [
    ['not an object', () => 'ok'],
    ['stored: false (Stage 2.1 server)', (body) => ({ ...body, stored: false })],
    ['an extra top-level key', (body) => ({ ...body, extra: 1 })],
    ['a missing count', ({ duplicates: _, ...rest }) => rest],
    ['fewer results than events', (body) => ({ ...body, results: body.results.slice(0, 2) })],
    ['more results than events', (body) => ({ ...body, results: [...body.results, body.results[0]] })],
    ['results out of order', (body) => ({ ...body, results: [body.results[1], body.results[0], body.results[2]] })],
    ['a wrong index', (body) => ({ ...body, results: [{ ...body.results[0], index: 5 }, body.results[1], body.results[2]] })],
    ['an acknowledgement for another event', (body) => ({ ...body, results: [{ index: 0, status: 'accepted', event_id: randomUUID() }, body.results[1], body.results[2]] })],
    ['an unknown status', (body) => ({ ...body, results: [{ index: 0, status: 'stored', event_id: a }, body.results[1], body.results[2]] })],
    ['a rejection without errors', (body) => ({ ...body, results: [body.results[0], body.results[1], { index: 2, status: 'rejected', errors: [] }] })],
    ['an error code with odd characters', (body) => ({ ...body, results: [body.results[0], body.results[1], { index: 2, status: 'rejected', errors: [{ code: 'x y' }] }] })],
    ['an extra key in a result', (body) => ({ ...body, results: [{ ...body.results[0], note: 'x' }, body.results[1], body.results[2]] })],
    ['counts that do not match', (body) => ({ ...body, accepted: 2 })],
  ];
  for (const [name, change] of broken) {
    it(`refuses ${name}`, () => {
      assert.equal(validateIngestionResponse(change(good()), events), undefined);
    });
  }
});

describe('heartbeat connections (D-056)', () => {
  it('sends only the fixed connection fields, whatever else the source object holds', async () => {
    const { createServer } = await import('node:http');
    const bodies: unknown[] = [];
    const server = createServer((request, response) => {
      let text = '';
      request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
      request.on('end', () => {
        if (request.url === '/v1/heartbeat') bodies.push(JSON.parse(text));
        response.writeHead(200, { 'content-type': 'application/json' }).end(request.url === '/v1/heartbeat' ? '{"recorded":true}' : '{"accepted":0,"duplicates":0}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const queue = { readBatch: () => ({ ok: true, events: [], quarantined: 0, unreadable: 0 }) as const, acknowledge: () => ({ ok: true, removed: 0 }) as const, setAside: () => ({ ok: true, moved: 0 }) as const };
    const reporterId = randomUUID();
    const leaky = { claude_code: { hooks: 'installed', version: '2.1.168', path: 'C:\\Users\\someone' }, codex: { hooks: 'managed', version: null, file: 'x' }, antigravity: { hooks: 'installed', version: '2.42.0', path: 'C:\\Users\\someone' }, user: 'someone' };
    const sender = createSender({
      queue,
      target: { address: '127.0.0.1', port },
      token: 'x'.repeat(32),
      reporterId,
      heartbeatIntervalMs: 20,
      processes: () => ({ claude_code: 1, codex: 0, antigravity: 1 }),
      integrations: () => leaky as never,
    });
    sender.start();
    for (let i = 0; i < 100 && bodies.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    await sender.stop();
    server.close();
    assert.deepEqual(bodies[0], {
      reporter_id: reporterId,
      processes: { claude_code: 1, codex: 0, antigravity: 1 },
      integrations: { claude_code: { hooks: 'installed', version: '2.1.168' }, codex: { hooks: 'managed', version: null }, antigravity: { hooks: 'installed', version: '2.42.0' } },
    });
  });
});
