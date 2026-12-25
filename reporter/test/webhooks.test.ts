/** Outgoing messages (D-081): which addresses are accepted, what is sent, retries, and that credentials stay inside. Nothing leaves this computer. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo, LookupFunction } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { createNotifier, DEFAULT_SETTINGS } from '../src/notify.js';
import { openPersonalStore, type PersonalStore } from '../src/personal-store.js';
import { startViewer } from '../src/personal-viewer.js';
import { checkAddress, createWebhooks, httpsPost, isPublicAddress, payload, signature, type Note, type Post, type PostAnswer } from '../src/webhooks.js';

const BASE = mkdtempSync(join(tmpdir(), 'a2a-webhooks-test-'));
const opened: PersonalStore[] = [];
after(() => {
  for (const s of opened) s.close();
  rmSync(BASE, { recursive: true, force: true, maxRetries: 5 });
});
const openStore = async () => {
  const s = await openPersonalStore(join(BASE, `h${opened.length}.db`), randomBytes(32), { retentionDays: 90, maxBytes: 50 * 1024 * 1024 });
  assert.ok(s !== undefined);
  opened.push(s);
  return s;
};
const SLACK = 'https://hooks.slack.com/services/T01/B01/SECRETPART';
const NOTE: Note = { at: '2026-12-24T10:00:00.000Z', kind: 'approval', basis: 'observed', provider: 'codex', agent: 'Codex', project: 'Shop <!channel> & more', what: 'waiting for your approval', body: 'The agent asked for permission.' };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits for something to happen, so that a busy computer does not fail a test. */
const until = async (happened: () => boolean) => {
  for (let i = 0; i < 1000 && !happened(); i += 1) await wait(5);
  assert.ok(happened(), 'did not happen within five seconds');
};
/** A service that gives these answers in turn, then 200. */
function service(answers: PostAnswer[] = []) {
  const got: { url: string; headers: Readonly<Record<string, string>>; body: string; anyAddress: boolean }[] = [];
  const post: Post = async (url, headers, body, anyAddress) => {
    got.push({ url, headers, body, anyAddress });
    return answers.shift() ?? { status: 200 };
  };
  return { got, post };
}
const add = (hooks: ReturnType<typeof createWebhooks>, more: Record<string, unknown> = {}) => {
  const added = hooks.add({ service: 'slack', name: 'Alerts', url: SLACK, kinds: ['approval'], agreed: true, ...more });
  assert.ok(typeof added !== 'string', String(added));
  return added;
};

describe('destinations', () => {
  it('accepts only addresses of the service, over HTTPS, and never repeats a refused one', () => {
    assert.deepEqual(checkAddress('slack', ` ${SLACK} `), { url: SLACK });
    assert.deepEqual(checkAddress('discord', 'https://discord.com/api/webhooks/123/ab-C_d'), { url: 'https://discord.com/api/webhooks/123/ab-C_d' });
    assert.deepEqual(checkAddress('other', 'https://hooks.example.com:8443/x?key=1'), { url: 'https://hooks.example.com:8443/x?key=1' });
    for (const [kind, url] of [
      ['slack', 'https://hooks.slack.com.evil.test/services/T/B/SECRETPART'], ['slack', 'http://hooks.slack.com/services/T/B/SECRETPART'], ['slack', 'https://evil.test/services/T/B/SECRETPART'], ['slack', 'https://hooks.slack.com:444/services/T/B/SECRETPART'],
      ['discord', 'https://discord.com/api/users/SECRETPART'], ['discord', 'https://discord.com/api/webhooks/1/../../SECRETPART'],
      ['other', 'https://user:SECRETPART@example.com/'], ['other', 'https://localhost/SECRETPART'], ['other', 'https://127.0.0.1/SECRETPART'], ['other', 'https://0x7f.1/SECRETPART'], ['other', 'https://2130706433/SECRETPART'], ['other', 'https://[::1]/SECRETPART'], ['other', 'https://[::ffff:10.0.0.1]/SECRETPART'], ['other', 'https://nas.local/SECRETPART'], ['other', 'https://intranet/SECRETPART'], ['other', 'file:///C:/SECRETPART'], ['other', 'SECRETPART'], ['other', 7],
    ] as const) {
      const answer = checkAddress(kind, url);
      assert.equal(typeof answer, 'string', String(url));
      assert.ok(!(answer as string).includes('SECRETPART'));
    }
  });

  it('knows public from private addresses', () => {
    for (const a of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(isPublicAddress(a), true, a);
    for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:0:1::', 'x']) assert.equal(isPublicAddress(a), false, a);
  });

  it('needs the confirmation and a name, stops at ten, and keeps addresses encrypted and out of every answer', async () => {
    const s = await openStore();
    const hooks = createWebhooks({ store: () => s, post: service().post });
    assert.match(String(hooks.add({ service: 'slack', name: 'x', url: SLACK, kinds: [] })), /Confirm/);
    assert.match(String(hooks.add({ service: 'slack', name: ' ', url: SLACK, kinds: [], agreed: true })), /name/);
    assert.match(String(hooks.add({ service: 'slack', name: 'x', url: SLACK, kinds: ['prompt'], agreed: true })), /Choose/);
    const { channel, secret } = add(hooks);
    assert.equal(secret, null);
    const other = add(hooks, { service: 'other', url: 'https://hooks.example.com/SECRETPART' });
    assert.ok((other.secret ?? '').length > 40);
    assert.deepEqual([channel.host, channel.project_names], ['hooks.slack.com', false]);
    const seen = JSON.stringify([channel, other.channel, hooks.list()]);
    assert.ok(!seen.includes('SECRETPART') && !seen.includes(other.secret as string));
    assert.ok(!readFileSync(join(BASE, `h${opened.length - 1}.db`)).includes('SECRETPART'));
    for (let i = 0; i < 8; i += 1) add(hooks);
    assert.match(String(hooks.add({ service: 'slack', name: 'x', url: SLACK, kinds: [], agreed: true })), /At most 10/);
    assert.equal(hooks.remove(channel.id), true);
    assert.equal(hooks.remove(channel.id), false);
  });
});

describe('what is sent', () => {
  it('leaves the project out unless allowed, and cannot mention anyone', () => {
    const slack = JSON.parse(payload('slack', { type: 'notification', note: NOTE }, true)) as { text: string; mrkdwn: boolean };
    assert.equal(slack.text, 'Codex · Shop &lt;!channel&gt; &amp; more: waiting for your approval\nThe agent asked for permission.');
    assert.equal(slack.mrkdwn, false);
    const discord = JSON.parse(payload('discord', { type: 'notification', note: { ...NOTE, project: '@everyone' } }, true)) as { allowed_mentions: unknown };
    assert.deepEqual(discord.allowed_mentions, { parse: [] });
    for (const kind of ['slack', 'discord', 'other'] as const) assert.ok(!payload(kind, { type: 'notification', note: NOTE }, false).includes('Shop'), kind);
    assert.deepEqual(JSON.parse(payload('other', { type: 'notification', note: NOTE }, false, 'id-1')), { version: 1, id: 'id-1', type: 'notification', at: NOTE.at, kind: 'approval', basis: 'observed', agent: 'codex', project: null, text: 'Codex: waiting for your approval\nThe agent asked for permission.' });
  });

  it('shortens a long report for Slack and Discord and says so', () => {
    const markdown = `# Weekly report\n\n${'- one line of the report\n'.repeat(400)}`;
    const slack = JSON.parse(payload('slack', { type: 'report', title: 'Weekly report', markdown }, false)) as { text: string };
    assert.ok(slack.text.length <= 4100 && slack.text.startsWith('Weekly report\n') && slack.text.includes('• one line') && slack.text.endsWith('sender’s computer.)'));
    const discord = JSON.parse(payload('discord', { type: 'report', title: 'Weekly report', markdown }, false)) as { embeds: { description: string }[] };
    assert.ok((discord.embeds[0]?.description.length ?? 9999) <= 4096);
    assert.equal((JSON.parse(payload('other', { type: 'report', title: 'Weekly report', markdown }, false)) as { markdown: string }).markdown, markdown);
  });

  it('signs messages to other services', async () => {
    const s = await openStore();
    const { got, post } = service();
    const hooks = createWebhooks({ store: () => s, post });
    const { channel, secret } = add(hooks, { service: 'other', url: 'https://hooks.example.com/x' });
    assert.equal(await hooks.test(channel.id), 'sent');
    const { headers, body, anyAddress } = got[0] as (typeof got)[number];
    assert.equal(headers['X-A2A-Signature'], signature(secret as string, headers['X-A2A-Timestamp'] as string, body));
    assert.equal(anyAddress, false);
    assert.equal(await hooks.test('nope'), undefined);
  });
});

describe('delivery', () => {
  it('sends only chosen kinds, not while paused, and nothing while the history is closed', async () => {
    const s = await openStore();
    let store: PersonalStore | undefined = s;
    const { got, post } = service();
    const hooks = createWebhooks({ store: () => store, post });
    const { channel } = add(hooks);
    hooks.notify({ ...NOTE, kind: 'finished' });
    hooks.notify(NOTE);
    await until(() => hooks.list()[0]?.last?.outcome === 'sent');
    assert.equal(got.length, 1);
    assert.equal(hooks.change(channel.id, { paused: true }), undefined);
    hooks.notify(NOTE);
    assert.equal(hooks.change(channel.id, { paused: false }), undefined);
    store = undefined;
    hooks.notify(NOTE);
    await wait(5);
    assert.equal(got.length, 1);
    assert.deepEqual(hooks.list(), []);
  });

  it('tries four times at most, in order, and only when trying again can help', async () => {
    const s = await openStore();
    const { got, post } = service([{ status: 0 }, { status: 503 }, { status: 429, retryAfterMs: 1 }, { status: 500 }]);
    const hooks = createWebhooks({ store: () => s, post, retryMs: [1, 1, 1] });
    const { channel } = add(hooks);
    hooks.notify({ ...NOTE, what: 'first' });
    hooks.notify({ ...NOTE, what: 'second' });
    await until(() => got.length === 5 && hooks.list()[0]?.last?.outcome === 'sent');
    assert.deepEqual(got.map((g) => /first|second/.exec(g.body)?.[0]), ['first', 'first', 'first', 'first', 'second']);
    assert.equal(hooks.list()[0]?.last?.outcome, 'sent');
    got.length = 0;
    const refused = service([{ status: 400 }]);
    const again = createWebhooks({ store: () => s, post: refused.post, retryMs: [1, 1, 1] });
    again.notify(NOTE);
    await until(() => again.list()[0]?.last?.outcome === 'refused');
    await wait(20);
    assert.deepEqual([refused.got.length, again.list()[0]?.last?.outcome], [1, 'refused']);
    assert.equal(channel.id, again.list()[0]?.id);
  });

  it('pauses a destination the service no longer knows, and drops the queue when told to wait long', async () => {
    const s = await openStore();
    const { got, post } = service([{ status: 404 }]);
    const hooks = createWebhooks({ store: () => s, post, retryMs: [1] });
    add(hooks);
    hooks.notify(NOTE);
    hooks.notify(NOTE);
    await until(() => hooks.list()[0]?.paused === true);
    await wait(20);
    assert.deepEqual([got.length, hooks.list()[0]?.paused, hooks.list()[0]?.last?.outcome], [1, true, 'gone']);
    const slow = service([{ status: 429, retryAfterMs: 3_600_000 }]);
    const s2 = await openStore();
    const limited = createWebhooks({ store: () => s2, post: slow.post, retryMs: [1] });
    add(limited);
    limited.notify(NOTE);
    await until(() => limited.list()[0]?.last?.outcome === 'limited');
    await wait(20);
    assert.deepEqual([slow.got.length, limited.list()[0]?.last?.outcome], [1, 'limited']);
  });

  it('stops when removed or closed between two tries, and never keeps more than a short queue', async () => {
    const s = await openStore();
    const { got, post } = service(Array.from({ length: 50 }, () => ({ status: 503 })));
    const hooks = createWebhooks({ store: () => s, post, retryMs: [300, 300, 300] });
    const { channel } = add(hooks);
    for (let i = 0; i < 50; i += 1) hooks.notify(NOTE);
    await until(() => hooks.list()[0]?.last?.outcome === 'unreachable');
    hooks.remove(channel.id);
    await wait(400);
    assert.equal(got.length, 1);
    add(hooks);
    hooks.notify(NOTE);
    await until(() => hooks.list()[0]?.last?.outcome === 'unreachable');
    hooks.close();
    await wait(400);
    assert.equal(got.length, 2);
  });

  it('follows the notification settings: off, quiet hours and agents', async () => {
    const forwarded: Note[] = [];
    let settings = { ...DEFAULT_SETTINGS, cooldown_minutes: 0 };
    const notifier = createNotifier({ settings: () => settings, show: async () => true, forward: (n) => forwarded.push(n), now: () => new Date('2026-12-24T10:00:00') });
    const event = () => notifier.event({ provider: 'codex', sessionRef: 'a'.repeat(64), type: 'permission_request', project: 'Shop' });
    event();
    settings = { ...settings, enabled: true, quiet: { from: '09:00', to: '11:00' } };
    event();
    settings = { ...settings, quiet: null, providers: { ...settings.providers, codex: false } };
    event();
    assert.equal(forwarded.length, 0);
    settings = { ...settings, providers: { ...settings.providers, codex: true } };
    event();
    assert.deepEqual([forwarded[0]?.what, forwarded[0]?.project, forwarded[0]?.agent], ['waiting for your approval', 'Shop', 'Codex']);
    assert.ok(!('session_ref' in (forwarded[0] as object)));
  });
});

describe('the connection', () => {
  const openssl = ['openssl', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe'].find((c) => (!c.includes('\\') || existsSync(c)) && spawnSync(c, ['version'], { windowsHide: true }).status === 0);
  it('checks the certificate, follows no redirect, reads no long answer and refuses private addresses', { skip: openssl === undefined ? 'needs OpenSSL' : false }, async () => {
    const [crt, key] = [join(BASE, 'h.crt'), join(BASE, 'h.key')];
    assert.equal(spawnSync(openssl as string, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=a2a-test', '-addext', 'subjectAltName=DNS:hooks.example.com', '-keyout', key, '-out', crt], { windowsHide: true }).status, 0);
    const seen: string[] = [];
    const server = createServer({ cert: readFileSync(crt), key: readFileSync(key) }, (request, response) => {
      let body = '';
      request.on('data', (c) => (body += c)).on('end', () => {
        seen.push(`${request.method} ${request.url} ${body}`);
        if (request.url === '/moved') return void response.writeHead(302, { Location: '/elsewhere' }).end();
        if (request.url === '/slow') return void response.writeHead(429, { 'Retry-After': '7' }).end();
        response.writeHead(200);
        response.write('x'.repeat(100_000));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const local: LookupFunction = (_host, options, done) => (options.all === true ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4));
    const ca = readFileSync(crt, 'utf8');
    const url = (path: string) => `https://hooks.example.com:${port}${path}`;
    try {
      const trusted = httpsPost({ ca, lookup: local });
      assert.deepEqual(await trusted(url('/ok'), {}, '{"a":1}', false), { status: 200 });
      assert.deepEqual(await trusted(url('/moved'), {}, '{}', false), { status: 302 });
      assert.deepEqual(await trusted(url('/slow'), {}, '{}', false), { status: 429, retryAfterMs: 7000 });
      assert.deepEqual(seen, ['POST /ok {"a":1}', 'POST /moved {}', 'POST /slow {}']);
      assert.deepEqual(await httpsPost({ lookup: local })(url('/ok'), {}, '{}', false), { status: 0 }, 'an unknown certificate');
      // The real lookup answers a loopback address for this name; the connection is refused before it is made.
      assert.deepEqual(await httpsPost({ ca })(`https://localhost:${port}/ok`, {}, '{}', false), { status: 0, privateAddress: true });
      assert.equal(seen.length, 3);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});

describe('the routes', () => {
  it('need token and origin, send a report only when confirmed, and never with session names', async () => {
    const s = await openStore();
    const now = new Date();
    s.addPrompt({ provider: 'codex', sessionRef: 'a'.repeat(64), at: now.toISOString(), text: 'Fix the secret basket', truncated: false });
    s.addEvent({ provider: 'codex', sessionRef: 'a'.repeat(64), at: now.toISOString(), type: 'prompt_submit', project: 'Shop' });
    const { got, post } = service();
    const token = 'e'.repeat(64);
    const viewer = await startViewer(() => s, token, () => ({}), () => false, 0, undefined, { webhooks: createWebhooks({ store: () => s, post }) });
    assert.ok(viewer !== undefined);
    const origin = new URL(viewer.link).origin;
    const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { Authorization: `Bearer ${token}`, Origin: origin }) => {
      const r = await fetch(origin + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, body: (await r.json()) as Record<string, any> };
    };
    const item = { service: 'slack', name: 'Alerts', url: SLACK, kinds: [], agreed: true };
    assert.equal((await call('POST', '/api/webhooks', item, { Origin: origin })).status, 401);
    assert.equal((await call('POST', '/api/webhooks', item, { Authorization: `Bearer ${token}`, Origin: 'https://evil.test' })).status, 403);
    const added = await call('POST', '/api/webhooks', item);
    const id = added.body['channel'].id as string;
    assert.ok(!JSON.stringify([added.body, (await call('GET', '/api/webhooks')).body]).includes('SECRETPART'));
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    assert.equal((await call('POST', `/api/webhooks/${id}/report`, { period: 'day', date })).status, 400);
    assert.equal(got.length, 0);
    assert.deepEqual((await call('POST', `/api/webhooks/${id}/report`, { period: 'day', date, agreed: true, words: true })).body, { outcome: 'sent' });
    assert.match(got[0]?.body ?? '', /Daily report.*Shop/s);
    assert.ok(!(got[0]?.body ?? '').includes('basket'));
    assert.equal((await call('POST', `/api/webhooks/${id}/other`, {})).status, 404);
    assert.equal((await call('PATCH', `/api/webhooks/${id}`, { name: '' })).status, 400);
    assert.equal((await call('DELETE', `/api/webhooks/${id}`)).status, 200);
    assert.equal((await call('POST', `/api/webhooks/${id}/test`, {})).status, 404);
    await viewer.close();
  });
});
