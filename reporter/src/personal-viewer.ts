/**
 * The personal history viewer (Level 2, D-053): a small web page served by the reporter on 127.0.0.1 only, for the
 * person whose computer it is. It is the only way history leaves the store, and it never leaves the computer.
 *
 * - A random 256-bit token per run is required on every API request (`Authorization: Bearer`). The link that
 *   `a2a.js personal open` prints carries it in the URL fragment, which browsers never send to a server; the page moves it to
 *   this origin's localStorage (see below) and removes it from the address bar. The token ends after `IDLE_MS` without a
 *   request, after `MAX_AGE_MS` in any case, and when the person locks the viewer; then a new one is made, the old one opens
 *   nothing in any browser, and `personal open` (or the desktop app) gives the new link (PR-19).
 * - `Host` must be this loopback address (no DNS rebinding); requests that change something must also come from this
 *   origin. No CORS headers, so other web pages cannot read responses.
 * - It listens on `VIEWER_PORT` when that is free, so the dashboard can link to a conversation (D-057); the page keeps
 *   the run's token in this origin's own storage (origins include the port, cookies would not), and a link without a
 *   valid token shows only how to unlock it. Any other free port is used when that one is taken.
 * - Static files hold no data. A strict Content-Security-Policy allows only this origin's own script and styles; text
 *   is shown with `textContent` only.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { isProvider } from './event.js';
import type { PersonalStore } from './personal-store.js';
import { deriveStatus, summarizeStored, type SessionSummary } from './personal-summary.js';
import { VIEWER_ASSETS, viewerScript } from './personal-viewer-assets.js';
import type { UsageFilter } from './usage-report.js';
import { answerWorkspace, latestOf, SEEN, type Answer, type ViewerAccess, type WorkspaceRequest } from './workspace.js';

const IDLE_MS = 12 * 60 * 60_000;
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const SESSION_REF = /^[0-9a-f]{64}$/;
/** The viewer's preferred port (the dashboard links here); another free port is used when it is taken. */
export const VIEWER_PORT = 8796;
/** First path parts answered by `workspace.ts`. */
const WORKSPACE = new Set(['today', 'live', 'recovery', 'unread', 'seen', 'everything', 'projects', 'project', 'report', 'folders', 'compare', 'patterns', 'budgets', 'library', 'github', 'github-repos', 'github-token', 'github-read', 'github-link', 'webhooks']);
const BODY_BYTES = 256 * 1024;
const IMPORT_BYTES = 32 * 1024 * 1024;
const integer = (value: string | null, min: number, max: number): number | undefined => {
  if (value === null || !/^\d{1,9}$/.test(value)) return undefined;
  const n = Number(value);
  return n >= min && n <= max ? n : undefined;
};
/** The Usage page's question: local days `from` and `to` (both included), agent, model and project; empty model or project: none. */
function usageFilter(params: URLSearchParams): UsageFilter | undefined {
  const midnight = (name: string, plus: number) => {
    const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(params.get(name) ?? '') ?? [];
    const day = new Date(Number(y), Number(m) - 1, Number(d) + plus);
    return Number.isNaN(day.getTime()) ? undefined : day.toISOString();
  };
  const [from, to, provider, model, project] = [midnight('from', 0), midnight('to', 1), params.get('provider'), params.get('model'), params.get('project')];
  if ((params.has('from') && from === undefined) || (params.has('to') && to === undefined) || (provider !== null && !isProvider(provider))) return undefined;
  if ((model ?? '').length > 100 || (project ?? '').length > 100) return undefined;
  return {
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(provider === null ? {} : { provider }),
    ...(model === null ? {} : { model: model === '' ? null : model }),
    ...(project === null ? {} : { project: project === '' ? null : project }),
  };
}
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
} as const;

export interface Viewer {
  /** `http://127.0.0.1:<port>/#<token>`, with the token valid now. */
  readonly link: string;
  close(): Promise<void>;
}

/** `onRenew` stores the link when the token changes; `now` is for tests. */
export interface ViewerSession {
  readonly onRenew?: (link: string) => void;
  readonly now?: () => number;
}

/** Desktop notification settings and history (D-062): no conversation content. */
export interface NotificationAccess {
  read(): object;
  /** Validates and saves; false when invalid. */
  save(value: unknown): boolean;
  history(): readonly object[];
}

/** A small JSON request body, or undefined (too large or not JSON). */
function readJson(request: IncomingMessage, max: number, done: (value: unknown) => void): void {
  let body = '';
  let failed = false;
  request.setEncoding('utf8');
  request.on('data', (chunk: string) => {
    body += chunk;
    if (body.length > max && !failed) {
      failed = true;
      done(undefined);
      request.destroy();
    }
  });
  request.on('end', () => {
    if (failed) return;
    try {
      done(JSON.parse(body) as unknown);
    } catch {
      done(undefined);
    }
  });
  request.on('error', () => undefined);
}

export async function startViewer(
  store: () => PersonalStore | undefined,
  firstToken: string,
  status: () => object,
  setPaused: (paused: boolean) => boolean,
  port = VIEWER_PORT,
  notifications?: NotificationAccess,
  access: ViewerAccess = {},
  session: ViewerSession = {},
): Promise<Viewer | undefined> {
  const now = session.now ?? Date.now;
  let origin = '';
  let token = firstToken;
  let madeAt = now();
  let usedAt = madeAt;
  /** Ends every open viewer page: the token they hold opens nothing any more. */
  const renew = () => {
    token = randomBytes(32).toString('hex');
    madeAt = now();
    usedAt = madeAt;
    session.onRenew?.(`${origin}/#${token}`);
  };
  const expire = () => {
    if (now() - usedAt > IDLE_MS || now() - madeAt > MAX_AGE_MS) renew();
  };
  const expiry = setInterval(expire, 60_000);
  expiry.unref();
  // Summaries (D-059) are derived from content, so they live only here, in memory: recomputed when the conversation
  // changes (or each minute, for time-based states), dropped on any deletion, never written or sent.
  let usageCache: { readonly key: string; readonly value: Promise<object> } | undefined;
  let activityCache: { readonly key: string; readonly value: Promise<object> } | undefined;
  const summaries = new Map<string, { readonly key: string; readonly value: SessionSummary }>();
  const summaryOf = async (history: PersonalStore, ref: string): Promise<SessionSummary | undefined> => {
    const found = history.conversation(ref, { limit: 1 });
    if (found === undefined) {
      summaries.delete(ref);
      return undefined;
    }
    const key = `${found.conversation.last_at}|${found.conversation.turns}|${found.conversation.last_event?.at}|${found.usage.length}|${found.ended}|${history.stats().changes}|${Math.floor(Date.now() / 60_000)}`;
    const cached = summaries.get(ref);
    if (cached?.key === key) return cached.value;
    const value = await summarizeStored((page) => history.conversation(ref, page));
    if (value === undefined) return undefined;
    summaries.delete(ref);
    summaries.set(ref, { key, value });
    if (summaries.size > 64) summaries.delete(summaries.keys().next().value as string);
    return value;
  };
  const server: Server = createServer((request, response) => {
    try {
      handle(request, response);
    } catch {
      send(response, 500, { error: 'internal_error' });
    }
  });

  function handle(request: IncomingMessage, response: ServerResponse): void {
    if (request.headers.host !== origin.slice('http://'.length)) return send(response, 421, { error: 'wrong_host' });
    const url = new URL(request.url ?? '/', origin);
    const asset = VIEWER_ASSETS[url.pathname];
    if (request.method === 'GET' && asset !== undefined) {
      response.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': asset.type });
      response.end(asset.body);
      return;
    }
    const script = request.method === 'GET' ? viewerScript(url.pathname) : undefined;
    if (script !== undefined) {
      response.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/javascript; charset=utf-8' });
      response.end(script);
      return;
    }
    // Browsers ask for an icon on every load; there is none, and a 404 is a console error each time (BUG-04).
    if (request.method === 'GET' && url.pathname === '/favicon.ico') {
      response.writeHead(204, SECURITY_HEADERS);
      response.end();
      return;
    }
    if (!url.pathname.startsWith('/api/')) return send(response, 404, { error: 'not_found' });
    expire();
    const expected = Buffer.from(`Bearer ${token}`);
    const presented = Buffer.from(request.headers.authorization ?? '');
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) return send(response, 401, { error: 'unauthorized' });
    if (request.method !== 'GET' && request.headers.origin !== origin) return send(response, 403, { error: 'wrong_origin' });
    usedAt = now();
    if (request.method === 'POST' && url.pathname === '/api/lock') {
      renew();
      return send(response, 200, {});
    }
    const history = store();
    if (history === undefined) return send(response, 503, { error: 'personal_history_off' });

    const [, , resource, ref] = url.pathname.split('/');
    if (request.method === 'GET' && url.pathname === '/api/status') return send(response, 200, { ...status(), ...history.stats() });
    if (request.method === 'POST' && (url.pathname === '/api/recording/pause' || url.pathname === '/api/recording/resume')) {
      return send(response, setPaused(url.pathname.endsWith('pause')) ? 200 : 409, status());
    }
    if (request.method === 'GET' && url.pathname === '/api/conversations') {
      const now = Date.now();
      const conversations = history.conversations(integer(url.searchParams.get('limit'), 1, 500) ?? 100, integer(url.searchParams.get('offset'), 0, 1_000_000) ?? 0);
      return send(response, 200, {
        conversations: conversations.map((c) => ({ ...c, state: deriveStatus({ lastTurnStatus: c.last_turn_status, lastEvent: c.last_event, lastAt: c.last_at, ended: c.ended, now }) })),
      });
    }
    const parts = url.pathname.split('/');
    if (request.method === 'GET' && parts.length === 5 && parts[2] === 'conversations' && SESSION_REF.test(parts[3] ?? '') && parts[4] === 'summary') {
      void summaryOf(history, parts[3] as string).then(
        (summary) => (summary === undefined ? send(response, 404, { error: 'not_found' }) : send(response, 200, summary)),
        () => send(response, 500, { error: 'internal_error' }), // the history was closed meanwhile
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/find') {
      // Search and filters (D-063): everything stays in this process; states use the same rules as the list.
      const p = url.searchParams;
      const provider = p.get('provider');
      const state = p.get('state');
      const day = (v: string | null) => (v !== null && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`).toISOString() : undefined);
      const to = day(p.get('to'));
      const now = Date.now();
      const found = history.find({
        q: (p.get('q') ?? '').slice(0, 500),
        ...(isProvider(provider) ? { provider } : {}),
        ...(p.get('project') !== null ? { project: (p.get('project') as string).slice(0, 100) } : {}),
        ...(day(p.get('from')) !== undefined ? { from: day(p.get('from')) as string } : {}),
        ...(to !== undefined ? { to: new Date(Date.parse(to) + 86_400_000).toISOString() } : {}),
        ...(p.get('bookmarked') === '1' ? { bookmarked: true } : {}),
        ...(state !== null && state !== '' ? { state: (c) => deriveStatus({ lastTurnStatus: c.last_turn_status, lastEvent: c.last_event, lastAt: c.last_at, ended: c.ended, now }).state === state } : {}),
        sort: p.get('sort') === 'date' ? 'date' : 'relevance',
        offset: integer(p.get('offset'), 0, 1_000_000) ?? 0,
        limit: integer(p.get('limit'), 1, 100) ?? 30,
      });
      return send(response, 200, {
        ...found,
        results: found.results.map((r) => ({ ...r, conversation: { ...r.conversation, state: deriveStatus({ lastTurnStatus: r.conversation.last_turn_status, lastEvent: r.conversation.last_event, lastAt: r.conversation.last_at, ended: r.conversation.ended, now }) } })),
      });
    }
    if (request.method === 'PUT' && parts.length === 5 && parts[2] === 'conversations' && SESSION_REF.test(parts[3] ?? '') && parts[4] === 'bookmark') {
      const target = parts[3] as string;
      readJson(request, 256, (value) => {
        const on = (value as { value?: unknown } | undefined)?.value;
        return typeof on === 'boolean' && history.setBookmark(target, on) ? send(response, 200, { bookmarked: on }) : send(response, 400, { error: 'invalid_value' });
      });
      return;
    }
    if (request.method === 'PUT' && parts.length === 5 && parts[2] === 'conversations' && SESSION_REF.test(parts[3] ?? '') && (parts[4] === 'name' || parts[4] === 'project')) {
      // The person's own name or project label (D-060): a small JSON body, `{ "value": "…" }`, or `null` to reset.
      const target = parts[3] as string;
      const field = parts[4];
      let body = '';
      let tooLarge = false;
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => {
        body += chunk;
        if (body.length > 2048) {
          tooLarge = true;
          request.destroy();
        }
      });
      request.on('end', () => {
        if (tooLarge) return;
        let value: unknown;
        try {
          value = (JSON.parse(body) as { value?: unknown }).value;
        } catch {
          return send(response, 400, { error: 'invalid_body' });
        }
        if (value !== null && typeof value !== 'string') return send(response, 400, { error: 'invalid_body' });
        const done = field === 'name' ? history.rename(target, value) : history.setProject(target, value);
        return done ? send(response, 200, history.conversationInfo(target) ?? {}) : send(response, 400, { error: 'invalid_value' });
      });
      request.on('error', () => send(response, 400, { error: 'invalid_body' }));
      return;
    }
    if (url.pathname === '/api/notifications' && notifications !== undefined) {
      if (request.method === 'GET') return send(response, 200, { settings: notifications.read(), history: notifications.history().slice(-200), seen: history.vault.get(SEEN) ?? '' });
      if (request.method === 'PUT') {
        readJson(request, 4096, (value) => (value !== undefined && notifications.save(value) ? send(response, 200, { settings: notifications.read() }) : send(response, 400, { error: 'invalid_settings' })));
        return;
      }
    }
    if (request.method === 'GET' && url.pathname === '/api/activity') {
      // Observed events and the times between them (D-064, D-091), recomputed like the usage report below.
      const filter = usageFilter(url.searchParams);
      if (filter === undefined) return send(response, 400, { error: 'invalid_filter' });
      const key = `${url.search}|${history.timelineStamp()}|${history.usageStamp()}|${history.stats().conversations}|${Math.floor(Date.now() / 60_000)}`;
      if (activityCache?.key !== key) {
        const value = history.timeReport(filter, access.gaps?.()).then((report) => {
          // The agent's own words for the most recent sessions (decrypted here only, never stored).
          const agent_reports = [...report.sessions].sort((a, b) => b.last_at.localeCompare(a.last_at)).slice(0, 15).flatMap((s) => {
            const summary = latestOf(history)(s.session_ref);
            return summary === undefined || (summary.reported.length === 0 && summary.problems.length === 0)
              ? []
              : [{ session_ref: s.session_ref, title: s.title, provider: s.provider, last_at: s.last_at, reported: summary.reported.slice(-1).map((r) => r.text), problems: summary.problems }];
          });
          return { ...report, agent_reports };
        });
        activityCache = { key, value };
      }
      activityCache.value.then((report) => send(response, 200, report), () => {
        activityCache = undefined;
        send(response, 503, { error: 'personal_history_off' });
      });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/usage') {
      const filter = usageFilter(url.searchParams);
      if (filter === undefined) return send(response, 400, { error: 'invalid_filter' });
      // Recomputed only when the question, the usage or the conversations changed, or the minute moved on.
      const stats = history.stats();
      const key = `${url.search}|${history.usageStamp()}|${stats.conversations}|${stats.turns}|${Math.floor(Date.now() / 60_000)}`;
      if (usageCache?.key !== key) usageCache = { key, value: history.usageReport(filter) };
      usageCache.value.then((report) => send(response, 200, report), () => {
        // The history was closed or deleted meanwhile.
        usageCache = undefined;
        send(response, 503, { error: 'personal_history_off' });
      });
      return;
    }
    const ask: Omit<WorkspaceRequest, 'body'> = { method: request.method ?? '', path: url.pathname, params: url.searchParams };
    if (WORKSPACE.has(resource ?? '')) {
      const reply = async (body: unknown) => {
        const current = store(); // The body may have arrived after history was closed.
        if (current === undefined) return send(response, 503, { error: 'personal_history_off' });
        const answer = await answerWorkspace({ ...access, history: current, summaryOf: (one) => summaryOf(current, one), notifications }, { ...ask, body });
        sendAnswer(response, answer ?? { status: 404, body: { error: 'not_found' } });
      };
      const failed = () => send(response, 500, { error: 'internal_error' });
      if (request.method === 'GET' || request.method === 'DELETE') void reply(undefined).catch(failed);
      else readJson(request, url.pathname === '/api/library/import' ? IMPORT_BYTES : BODY_BYTES, (value) => (value === undefined ? send(response, 400, { error: 'invalid_body' }) : void reply(value).catch(failed)));
      return;
    }
    if (parts.length > 4) return send(response, 404, { error: 'not_found' });
    if (request.method === 'GET' && url.pathname === '/api/search') return send(response, 200, { hits: history.search((url.searchParams.get('q') ?? '').slice(0, 500)) });
    if (resource === 'conversations' && ref !== undefined && SESSION_REF.test(ref)) {
      if (request.method === 'GET') {
        const before = integer(url.searchParams.get('before'), 1, 1_000_000_000);
        const found = history.conversation(ref, { ...(before === undefined ? {} : { before }), limit: integer(url.searchParams.get('limit'), 1, 200) ?? 30 });
        return found === undefined ? send(response, 404, { error: 'not_found' }) : send(response, 200, found);
      }
      if (request.method === 'DELETE') {
        summaries.delete(ref);
        return send(response, history.deleteConversation(ref) ? 200 : 404, {});
      }
    }
    if (request.method === 'DELETE' && url.pathname === '/api/conversations' && (request.headers['x-confirm'] === 'delete-all' || request.headers['x-confirm'] === 'delete-everything')) {
      history.deleteAll(request.headers['x-confirm'] === 'delete-everything');
      summaries.clear();
      return send(response, 200, {});
    }
    if (request.method === 'GET' && url.pathname === '/api/export') {
      const only = url.searchParams.get('session');
      if (only !== null && !SESSION_REF.test(only)) return send(response, 400, { error: 'invalid_value' });
      const refs = only === null ? allRefs(history) : [only];
      response.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="a2a-personal-history${only === null ? '' : `-${only.slice(0, 8)}`}.json"`,
      });
      void writeExport(response, refs, store);
      return;
    }
    send(response, 404, { error: 'not_found' });
  }

  const listen = (on: number) =>
    new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(on, '127.0.0.1', () => resolve(true));
    });
  const listening = (port !== 0 && (await listen(port))) || (await listen(0));
  const address = server.address();
  if (!listening || address === null || typeof address === 'string') {
    server.close();
    return undefined;
  }
  origin = `http://127.0.0.1:${address.port}`;
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.maxHeadersCount = 50;
  return {
    get link() {
      return `${origin}/#${token}`;
    },
    close: () =>
      new Promise((resolve) => {
        clearInterval(expiry);
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** Every conversation there is, newest first; a list of references is small whatever the size of the history. */
function allRefs(history: PersonalStore): string[] {
  const refs: string[] = [];
  for (let page = history.conversations(1000); page.length > 0; page = history.conversations(1000, refs.length)) refs.push(...page.map((c) => c.session_ref));
  return [...new Set(refs)];
}

/**
 * The whole export, one conversation at a time, so that its size does not matter (PR-18). `count` at the end says how many
 * there are: a file without it was cut off. `usage` is what the agents reported; `*_capped` marks what the store itself limits.
 */
async function writeExport(response: ServerResponse, refs: readonly string[], store: () => PersonalStore | undefined): Promise<void> {
  try {
    response.write(`{\n"export_version": 2,\n"exported_at": ${JSON.stringify(new Date().toISOString())},\n"conversations": [`);
    let count = 0;
    for (const ref of refs) {
      const found = store()?.conversation(ref); // deleted meanwhile: left out
      if (found === undefined) continue;
      const { conversation, turns, timeline, usage, timeline_capped } = found;
      // Waits for the browser, and lets the hooks' requests through in between: after each turn, which can be 512 KB.
      const write = async (text: string) => {
        const room = response.write(text);
        await new Promise<void>((resolve) => {
          if (room || response.destroyed) return void setImmediate(resolve);
          const go = () => {
            response.off('drain', go).off('close', go);
            resolve();
          };
          response.on('drain', go).on('close', go);
        });
      };
      await write(`${count === 0 ? '' : ','}\n${JSON.stringify({ ...conversation, timeline, usage, timeline_capped, usage_capped: usage.length >= 20_000 }).slice(0, -1)},"turns":[`);
      for (const [i, turn] of turns.entries()) {
        if (response.destroyed) return;
        await write(`${i === 0 ? '' : ','}${JSON.stringify(turn)}`);
      }
      if (response.destroyed) return;
      await write(']}');
      count += 1;
    }
    response.end(`\n],\n"count": ${count},\n"not_included": ["library (has its own export)", "budgets, notification destinations and GitHub connection (settings)"]\n}\n`);
  } catch {
    response.destroy(); // an incomplete file, never one that looks complete
  }
}

function sendAnswer(response: ServerResponse, { status, body, file }: Answer): void {
  if (file === undefined) return send(response, status, body);
  response.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${file}"` });
  response.end(typeof body === 'string' ? body : JSON.stringify(body, null, 2));
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}
