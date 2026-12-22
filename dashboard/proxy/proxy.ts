/**
 * Local dashboard proxy (Stage 4.2). Serves the built dashboard and forwards its read-only API calls to the
 * A2A server, adding the development token on the server side, so the token never reaches the browser: not
 * in the bundle, a URL, browser storage, a response or a log.
 *
 * Rules:
 * - Listens on loopback only. Requests must name this proxy in `Host` (127.0.0.1, localhost or [::1] with its
 *   port), which defeats DNS rebinding; API requests from another origin (`Origin`, `Sec-Fetch-Site`) are
 *   refused, so other web pages cannot read session data through the proxy's credentials.
 * - Only `GET`/`HEAD` and only the three status API routes are forwarded, rewritten from `/api/v1/...` to
 *   `/v1/...` with the query string unchanged (the server validates it). Nothing from the browser request is
 *   forwarded except the path and query: no cookies, no `Authorization`, no other header.
 * - Upstream answers are passed through only if they are JSON and at most 2 MiB; their headers are dropped.
 *   An unreachable or timed-out server gives 502 `server_unreachable`; anything else unexpected 502
 *   `bad_gateway`. Every error body is a fixed `{ "error": code }`.
 * - Nothing is logged.
 */

import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

export const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024;
export const UPSTREAM_TIMEOUT_MS = 5_000;
const MAX_QUERY_LENGTH = 2_048;

/** Same rules as the server's `A2A_DEV_TOKEN` (32–512 printable ASCII characters, no spaces). */
export const isValidToken = (value: unknown): value is string => typeof value === 'string' && /^[\x21-\x7e]{32,512}$/.test(value);

export interface Upstream {
  readonly address: string;
  readonly port: number;
}

/** `http://` on a loopback address only, like the reporter's `A2A_SERVER_URL` (no TLS yet). */
export function parseServerUrl(value: unknown): Upstream | undefined {
  if (typeof value !== 'string' || value.length > 64) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.pathname !== '/') return undefined;
  const address = url.hostname === '127.0.0.1' || url.hostname === 'localhost' ? '127.0.0.1' : url.hostname === '[::1]' ? '::1' : undefined;
  const port = url.port === '' ? 80 : Number(url.port);
  return address !== undefined && Number.isInteger(port) && port >= 1 && port <= 65_535 ? { address, port } : undefined;
}

export interface ProxyOptions {
  readonly token: string;
  readonly upstream: Upstream;
  /** Directory of the built dashboard (`dist/`); without it only the API is served. */
  readonly staticDir?: string | undefined;
}

const API_ROUTE = /^\/api(\/v1\/(?:devices|sessions(?:\/[0-9a-f]{64}(?:\/events)?)?))$/;
/** The one write the dashboard makes (Level 1, D-047): the owner's name for a session. */
const NAME_ROUTE = /^\/api(\/v1\/sessions\/[0-9a-f]{64}\/name)$/;
const MAX_NAME_BODY = 1024;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

function common(res: http.ServerResponse): void {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('cross-origin-resource-policy', 'same-origin');
}

function json(res: http.ServerResponse, status: number, body: string, head: boolean): void {
  common(res);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
  res.end(head ? undefined : body);
}

const fail = (res: http.ServerResponse, status: number, code: string, head = false) => json(res, status, JSON.stringify({ error: code }), head);

/** The `Host` values that name this proxy. */
function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}

type UpstreamAnswer = { readonly kind: 'ok'; readonly status: number; readonly body: Buffer } | { readonly kind: 'unreachable' } | { readonly kind: 'bad' };

function forward(options: ProxyOptions, path: string, payload?: Buffer): Promise<UpstreamAnswer> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (answer: UpstreamAnswer) => {
      if (!settled) {
        settled = true;
        resolve(answer);
      }
    };
    const request = http.request(
      {
        host: options.upstream.address,
        port: options.upstream.port,
        method: payload === undefined ? 'GET' : 'POST',
        path,
        agent: false,
        headers: { authorization: `Bearer ${options.token}`, accept: 'application/json', connection: 'close', ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(payload.length) }) },
        timeout: UPSTREAM_TIMEOUT_MS,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_UPSTREAM_BYTES) {
            request.destroy();
            done({ kind: 'bad' });
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          const type = response.headers['content-type'] ?? '';
          done(/^application\/json\b/.test(type) ? { kind: 'ok', status: response.statusCode ?? 502, body: Buffer.concat(chunks) } : { kind: 'bad' });
        });
        response.on('error', () => done({ kind: 'unreachable' }));
      },
    );
    request.on('timeout', () => {
      request.destroy();
      done({ kind: 'unreachable' });
    });
    request.on('error', () => done({ kind: 'unreachable' }));
    request.end(payload);
  });
}

async function serveStatic(res: http.ServerResponse, root: string, pathname: string, head: boolean): Promise<void> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  } catch {
    return fail(res, 400, 'malformed_request', head);
  }
  const relative = normalize(decoded).replace(/^[\\/]+/, '');
  const file = join(root, relative);
  if (decoded.includes('\0') || relative.split(/[\\/]/).some((part) => part === '..' || part.startsWith('.')) || !file.startsWith(root + sep)) {
    return fail(res, 404, 'not_found', head);
  }
  let body: Buffer;
  try {
    body = await readFile(file);
  } catch {
    return fail(res, 404, 'not_found', head);
  }
  common(res);
  if (extname(file) === '.html') res.setHeader('content-security-policy', CSP);
  res.writeHead(200, { 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream', 'content-length': body.length });
  res.end(head ? undefined : body);
}

export function createProxy(options: ProxyOptions): http.Server {
  if (!isValidToken(options.token)) throw new Error('invalid token');
  const root = options.staticDir === undefined ? undefined : normalize(options.staticDir).replace(/[\\/]+$/, '');
  const server = http.createServer(async (req, res) => {
    try {
      const head = req.method === 'HEAD';
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      if (!allowedHosts(port).has(req.headers.host ?? '')) {
        return fail(res, 421, 'misdirected_request', head);
      }
      if (req.method === 'POST' && NAME_ROUTE.test((req.url ?? '').split('?')[0] ?? '')) {
        // Same origin only, with the dashboard's own header; a small JSON body, forwarded as is.
        const site = req.headers['sec-fetch-site'];
        const origin = req.headers.origin;
        if (req.headers['x-a2a'] !== '1' || origin === undefined || !allowedHosts(port).has(origin.replace(/^http:\/\//, '')) || (site !== undefined && site !== 'same-origin')) {
          return fail(res, 403, 'forbidden');
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += (chunk as Buffer).length;
          if (size > MAX_NAME_BODY) return fail(res, 413, 'payload_too_large');
          chunks.push(chunk as Buffer);
        }
        const route = NAME_ROUTE.exec(req.url ?? '');
        const answer = await forward(options, route?.[1] ?? '', Buffer.concat(chunks));
        if (answer.kind === 'unreachable') return fail(res, 502, 'server_unreachable');
        if (answer.kind === 'bad') return fail(res, 502, 'bad_gateway');
        return json(res, answer.status, answer.body.toString('utf8'), false);
      }
      if (req.method !== 'GET' && !head) {
        res.setHeader('allow', 'GET, HEAD');
        return fail(res, 405, 'method_not_allowed');
      }
      const raw = req.url ?? '/';
      const queryAt = raw.indexOf('?');
      const pathname = queryAt < 0 ? raw : raw.slice(0, queryAt);
      const query = queryAt < 0 ? '' : raw.slice(queryAt);
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        const origin = req.headers.origin;
        const site = req.headers['sec-fetch-site'];
        if ((origin !== undefined && !allowedHosts(port).has(origin.replace(/^http:\/\//, ''))) || (site !== undefined && site !== 'same-origin' && site !== 'none')) {
          return fail(res, 403, 'forbidden', head);
        }
        const route = API_ROUTE.exec(pathname);
        if (route === null) return fail(res, 404, 'not_found', head);
        if (query.length > MAX_QUERY_LENGTH || query.includes('#')) return fail(res, 400, 'invalid_query', head);
        const answer = await forward(options, `${route[1] ?? ''}${query}`);
        if (answer.kind === 'unreachable') return fail(res, 502, 'server_unreachable', head);
        if (answer.kind === 'bad') return fail(res, 502, 'bad_gateway', head);
        return json(res, answer.status, answer.body.toString('utf8'), head);
      }
      if (root === undefined) return fail(res, 404, 'not_found', head);
      return await serveStatic(res, root, pathname, head);
    } catch {
      if (!res.headersSent) fail(res, 500, 'internal_error');
      else res.destroy();
    }
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  return server;
}
