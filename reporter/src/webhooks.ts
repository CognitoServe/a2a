/**
 * Outgoing messages to Slack, Discord or another service the person chose (D-081). Sent by the reporter on this computer;
 * the A2A server takes no part.
 *
 * - Off until the person adds a destination. Its address is a credential: it is kept encrypted with the personal
 *   history, never shown again, never logged, and never part of an error text.
 * - What can be sent: A2A's own notification lines (never conversation text), a test, and a report without session names
 *   that the person read and sent by hand. In notifications, project names only if the person allows them for that
 *   destination; a report names its projects, and the page says so before sending.
 * - Only HTTPS with a valid certificate. Redirects are not followed. For services other than Slack and Discord, an address
 *   on this computer or a private network is refused when the connection is made, so a changed DNS answer does not help.
 * - At most four tries in about three minutes, a short queue, and nothing kept over a restart.
 */

import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

import type { Provider } from './event.js';
import { KINDS, type Kind } from './notify.js';
import type { PersonalStore } from './personal-store.js';

const VAULT_NAME = 'webhooks';
export const MAX_CHANNELS = 10;
const TIMEOUT_MS = 10_000;
/** Waits before the second, third and fourth try. */
export const RETRY_MS: readonly number[] = [5_000, 30_000, 120_000];
const MAX_WAITING = 20;
const DISCORD_TEXT = 2000;
const LONG_TEXT = 4000;

export const SERVICES = ['slack', 'discord', 'other'] as const;
export type Service = (typeof SERVICES)[number];
type Outcome = 'sent' | 'refused' | 'gone' | 'limited' | 'unreachable' | 'private_address';

export interface Channel {
  readonly id: string;
  readonly name: string;
  readonly service: Service;
  readonly kinds: readonly Kind[];
  readonly project_names: boolean;
  readonly paused: boolean;
  readonly last: { readonly at: string; readonly outcome: Outcome } | null;
}
interface Stored extends Channel {
  readonly url: string;
  /** Signs messages to other services, so that the receiver can tell them from forged ones. */
  readonly secret: string | null;
}
/** What the page may know: never the address or the secret. */
export type ChannelView = Channel & { readonly host: string };

/** One notification, as A2A worded it. `project` is separate so that it can be left out. */
export interface Note {
  readonly at: string;
  readonly kind: Kind;
  readonly basis: 'observed' | 'inferred';
  readonly provider: Provider | null;
  readonly agent: string | null;
  readonly project: string | null;
  readonly what: string;
  readonly body: string;
}

// ------------------------------------------------------------------------------------------------ destinations

const PRIVATE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
// Tunnels that carry an IPv4 address inside, test networks, overlay identifiers and documentation (IANA special-purpose registry).
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) PRIVATE.addSubnet(net, bits, 'ipv6');
const GLOBAL6 = new BlockList();
GLOBAL6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !PRIVATE.check(address, 'ipv4');
  return family === 6 && GLOBAL6.check(address, 'ipv6') && !PRIVATE.check(address, 'ipv6');
}

/** The checked address, or a text that says what is wrong (without repeating it: it may hold a credential). */
export function checkAddress(service: Service, value: unknown): { readonly url: string } | string {
  if (typeof value !== 'string' || value.length > 2000) return 'Paste the address the service gave you.';
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return 'This is not an address. It starts with https://.';
  }
  if (url.protocol !== 'https:') return 'The address must start with https://.';
  if (url.username !== '' || url.password !== '' || url.hash !== '') return 'The address must not contain a user name, a password or a #.';
  if (service === 'slack') return url.host === 'hooks.slack.com' && /^\/services\/\w+\/\w+\/\w+$/.test(url.pathname) && url.search === '' ? { url: url.href } : 'A Slack address looks like https://hooks.slack.com/services/…';
  if (service === 'discord') return (url.host === 'discord.com' || url.host === 'discordapp.com') && /^\/api\/webhooks\/\d+\/[\w-]+$/.test(url.pathname) && url.search === '' ? { url: url.href } : 'A Discord address looks like https://discord.com/api/webhooks/…';
  // Node connects to a literal address without asking the lookup below, so these are refused here.
  if (isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0) return 'Use the name of the service, not a number address.';
  const host = url.hostname.replace(/\.+$/, '');
  if (!host.includes('.') || /\.(local|localhost|internal|lan|home|corp|intranet|private|home\.arpa)$/i.test(host)) return 'Addresses on this computer or a private network are not possible.';
  return { url: url.href };
}

// ------------------------------------------------------------------------------------------------ one request

export interface PostAnswer {
  /** 0 when there was no answer. */
  readonly status: number;
  readonly retryAfterMs?: number;
  readonly privateAddress?: boolean;
}
export type Post = (url: string, headers: Readonly<Record<string, string>>, body: string, anyAddress: boolean) => Promise<PostAnswer>;

class PrivateAddress extends Error {}
/** The system's lookup, refusing any answer with an address that is not public. */
const publicLookup: LookupFunction = (host, options, done) =>
  dnsLookup(host, { ...options, all: true }, (error, found) => {
    if (error !== null) return done(error, '', 0);
    const first = found[0];
    if (first === undefined || !found.every((a) => isPublicAddress(a.address))) return done(new PrivateAddress('private address'), '', 0);
    return options.all === true ? done(null, found) : done(null, first.address, first.family);
  });

/** One POST. `trust` is for tests: a certificate authority and a lookup of their own. */
export const httpsPost =
  (trust: { readonly ca?: string; readonly lookup?: LookupFunction } = {}): Post =>
  (url, headers, body, anyAddress) =>
    new Promise((resolve) => {
      const lookup = trust.lookup ?? (anyAddress ? undefined : publicLookup);
      const call = request(
        url,
        { method: 'POST', agent: false, rejectUnauthorized: true, headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'A2A' }, signal: AbortSignal.timeout(TIMEOUT_MS), ...(lookup === undefined ? {} : { lookup }), ...(trust.ca === undefined ? {} : { ca: trust.ca }) },
        (response) => {
          const after = Number(response.headers['retry-after']);
          resolve({ status: response.statusCode ?? 0, ...(Number.isFinite(after) && after > 0 ? { retryAfterMs: after * 1000 } : {}) });
          response.destroy(); // The answer's text is not needed, and not trusted.
        },
      );
      call.on('error', (error) => resolve({ status: 0, ...(error instanceof PrivateAddress ? { privateAddress: true } : {}) }));
      call.end(body);
    });

const outcomeOf = ({ status, privateAddress }: PostAnswer): Outcome =>
  status >= 200 && status < 300 ? 'sent' : privateAddress === true ? 'private_address' : status === 404 || status === 410 ? 'gone' : status === 429 ? 'limited' : status === 0 || status >= 500 ? 'unreachable' : 'refused';

// ------------------------------------------------------------------------------------------------ what is sent

const shorten = (text: string, max: number) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 60);
  return `${cut.slice(0, Math.max(cut.lastIndexOf('\n'), max - 400))}\n\n(Shortened. The whole report is in A2A on the sender’s computer.)`;
};
/** Slack reads `&`, `<` and `>` as its own; escaped, a name can neither mention anyone nor become a link. */
const slackText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

type Message = { readonly type: 'notification'; readonly note: Note } | { readonly type: 'test' } | { readonly type: 'report'; readonly title: string; readonly markdown: string };

/** The JSON for one service. */
export function payload(service: Service, message: Message, names: boolean, id: string = randomUUID()): string {
  const note = message.type === 'notification' ? message.note : undefined;
  const project = names ? (note?.project ?? null) : null;
  const line = note === undefined ? 'A2A test: this destination works.' : [`${[note.agent, project].filter((x) => x !== null).join(' · ')}${note.agent === null ? '' : ': '}${note.what}`, note.body].join('\n');
  const report = message.type === 'report' ? message : undefined;
  if (service === 'slack') {
    const text = report === undefined ? line : shorten(report.markdown, LONG_TEXT).replace(/^#+ (.*)$/gm, '$1').replace(/^( *)- /gm, '$1• ');
    return JSON.stringify({ text: slackText(text), mrkdwn: false, unfurl_links: false, unfurl_media: false });
  }
  if (service === 'discord') {
    const quiet = { allowed_mentions: { parse: [] } };
    return JSON.stringify(report === undefined ? { content: line.slice(0, DISCORD_TEXT), flags: 4, ...quiet } : { embeds: [{ description: shorten(report.markdown, LONG_TEXT) }], ...quiet });
  }
  return JSON.stringify({
    version: 1,
    id,
    type: message.type,
    ...(note === undefined ? {} : { at: note.at, kind: note.kind, basis: note.basis, agent: note.provider, project }),
    ...(report === undefined ? { text: line } : { title: report.title, markdown: report.markdown }),
  });
}

/** `sha256=` and the HMAC of `<timestamp>.<body>`, so that an old message cannot be passed off as new. */
export const signature = (secret: string, timestamp: string, body: string) => `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

// ------------------------------------------------------------------------------------------------ the destinations

export interface Webhooks {
  list(): ChannelView[];
  /** Adds one; a text says why not. The signing secret is shown this once. */
  add(value: unknown): { readonly channel: ChannelView; readonly secret: string | null } | string;
  change(id: string, value: unknown): string | undefined;
  remove(id: string): boolean;
  /** One try, now. */
  test(id: string): Promise<Outcome | undefined>;
  report(id: string, title: string, markdown: string): Promise<Outcome | undefined>;
  /** Hands a notification to every destination that wants its kind. Never throws, never waits. */
  notify(note: Note): void;
  close(): void;
}

export interface WebhookOptions {
  readonly store: () => PersonalStore | undefined;
  readonly post?: Post;
  readonly retryMs?: readonly number[];
}

export function createWebhooks({ store, post = httpsPost(), retryMs = RETRY_MS }: WebhookOptions): Webhooks {
  const waiting = new Map<string, { readonly body: string; tries: number }[]>();
  const timers = new Map<string, NodeJS.Timeout>();
  let closed = false;

  const read = (): Stored[] => {
    try {
      return JSON.parse(store()?.vault.get(VAULT_NAME) ?? '[]') as Stored[];
    } catch {
      return [];
    }
  };
  const write = (all: readonly Stored[]) => store()?.vault.set(VAULT_NAME, all.length === 0 ? null : JSON.stringify(all));
  const find = (id: string) => read().find((c) => c.id === id);
  const view = ({ url, secret: _, ...c }: Stored): ChannelView => ({ ...c, host: new URL(url).host });
  const update = (id: string, change: Partial<Stored>) => write(read().map((c) => (c.id === id ? { ...c, ...change } : c)));

  const send = async (channel: Stored, body: string): Promise<PostAnswer & { outcome: Outcome }> => {
    const at = new Date().toISOString();
    const signed = channel.secret === null ? {} : { 'X-A2A-Timestamp': at, 'X-A2A-Signature': signature(channel.secret, at, body) };
    // Slack and Discord are known by their certificates; the address check is for free addresses.
    const answer = await post(channel.url, signed, body, channel.service !== 'other').catch((): PostAnswer => ({ status: 0 }));
    const outcome = outcomeOf(answer);
    // The person may have removed it, or closed the history, meanwhile. A destination that is gone is not tried again.
    update(channel.id, { last: { at, outcome }, ...(outcome === 'gone' ? { paused: true } : {}) });
    return { ...answer, outcome };
  };

  /** Sends what waits for one destination, one at a time and in order. */
  const work = async (id: string): Promise<void> => {
    const queue = waiting.get(id);
    const next = queue?.[0];
    const channel = find(id);
    if (closed || queue === undefined || next === undefined || channel === undefined || channel.paused) return void waiting.delete(id);
    const { outcome, retryAfterMs = 0 } = await send(channel, next.body);
    const wait = retryMs[next.tries];
    const again = (outcome === 'limited' || outcome === 'unreachable') && wait !== undefined && !closed;
    next.tries += 1;
    if (!again) {
      queue.shift();
      return work(id);
    }
    // The service may ask for a longer pause; more than five minutes is not worth keeping a notification for.
    if (retryAfterMs > 5 * 60_000) return void waiting.delete(id);
    const timer = setTimeout(() => void work(id).catch(() => waiting.delete(id)), Math.max(wait, retryAfterMs));
    timer.unref();
    timers.set(id, timer);
  };

  const choices = (v: Record<string, unknown>): Pick<Channel, 'name' | 'kinds' | 'project_names'> | string => {
    const name = typeof v['name'] === 'string' ? v['name'].trim() : '';
    if (name === '' || name.length > 40 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name)) return 'Give it a name of at most 40 characters.';
    const kinds = v['kinds'];
    if (!Array.isArray(kinds) || !kinds.every((k) => (KINDS as readonly unknown[]).includes(k))) return 'Choose what to send.';
    return { name, kinds: KINDS.filter((k) => kinds.includes(k)), project_names: v['project_names'] === true };
  };
  const now = async (id: string, message: Message) => {
    const channel = find(id);
    return channel === undefined ? undefined : (await send(channel, payload(channel.service, message, channel.project_names))).outcome;
  };

  return {
    list: () => read().map(view),
    add(value) {
      const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
      const service = SERVICES.find((s) => s === v['service']);
      if (service === undefined) return 'Choose a service.';
      if (v['agreed'] !== true) return 'Confirm what is sent first.';
      const chosen = choices(v);
      if (typeof chosen === 'string') return chosen;
      const address = checkAddress(service, v['url']);
      if (typeof address === 'string') return address;
      const all = read();
      if (all.length >= MAX_CHANNELS) return `At most ${MAX_CHANNELS} destinations.`;
      const channel: Stored = { id: randomUUID(), service, ...chosen, paused: false, last: null, url: address.url, secret: service === 'other' ? randomBytes(32).toString('base64url') : null };
      write([...all, channel]);
      return { channel: view(channel), secret: channel.secret };
    },
    change(id, value) {
      const channel = find(id);
      if (channel === undefined) return 'It was removed.';
      const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
      const chosen = choices({ ...channel, ...v });
      if (typeof chosen === 'string') return chosen;
      update(id, { ...chosen, paused: typeof v['paused'] === 'boolean' ? v['paused'] : channel.paused });
      return undefined;
    },
    remove(id) {
      if (find(id) === undefined) return false;
      write(read().filter((c) => c.id !== id));
      waiting.delete(id);
      clearTimeout(timers.get(id));
      return true;
    },
    test: (id) => now(id, { type: 'test' }),
    report: (id, title, markdown) => now(id, { type: 'report', title, markdown }),
    notify(note) {
      try {
        for (const channel of read()) {
          if (closed || channel.paused || !channel.kinds.includes(note.kind)) continue;
          const queue = waiting.get(channel.id);
          const item = { body: payload(channel.service, { type: 'notification', note }, channel.project_names), tries: 0 };
          if (queue === undefined) {
            waiting.set(channel.id, [item]);
            void work(channel.id).catch(() => waiting.delete(channel.id));
          } else if (queue.length < MAX_WAITING) queue.push(item);
        }
      } catch {
        // Never affects the event.
      }
    },
    close() {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      waiting.clear();
    },
  };
}
