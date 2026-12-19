// @vitest-environment node
/**
 * Dashboard proxy tests (Stage 4.2) against a fake upstream: token injection, request allow-list, header and
 * origin checks, upstream failure mapping, static file safety and absence of the token from every answer.
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createProxy, MAX_UPSTREAM_BYTES, parseServerUrl } from './proxy.ts';

const TOKEN = `dev-${randomBytes(24).toString('hex')}`;
const REF = 'a'.repeat(64);

interface Seen {
  method: string | undefined;
  url: string | undefined;
  headers: http.IncomingHttpHeaders;
}

let seen: Seen[] = [];
let reply: (res: http.ServerResponse) => void = (res) => {
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'set-cookie': 'x=1', 'x-upstream': 'secret-header' });
  res.end(JSON.stringify({ sessions: [], next_cursor: null }));
};
let upstream: http.Server;
let upstreamPort: number;
let proxy: http.Server;
let proxyPort: number;
let staticDir: string;

const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function request(path: string, options: { method?: string; headers?: Record<string, string>; port?: number } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const port = options.port ?? proxyPort;
    const req = http.request(
      { host: '127.0.0.1', port, path, method: options.method ?? 'GET', agent: false, headers: { host: `127.0.0.1:${port}`, ...options.headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function assertNoToken(answer: Answer): void {
  expect(`${JSON.stringify(answer.headers)}${answer.body}`).not.toContain(TOKEN);
}

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    reply(res);
  });
  upstreamPort = await listen(upstream);
  staticDir = mkdtempSync(join(tmpdir(), 'a2a-proxy-test-'));
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>A2A</title>');
  mkdirSync(join(staticDir, 'assets'));
  writeFileSync(join(staticDir, 'assets', 'app.js'), 'console.log(1)');
  writeFileSync(join(staticDir, '.env'), 'SECRET=1');
  writeFileSync(join(tmpdir(), 'a2a-proxy-outside.txt'), 'outside');
  proxy = createProxy({ token: TOKEN, upstream: { address: '127.0.0.1', port: upstreamPort }, staticDir });
  proxyPort = await listen(proxy);
});

afterAll(async () => {
  await new Promise((resolve) => proxy.close(resolve));
  await new Promise((resolve) => upstream.close(resolve));
  rmSync(staticDir, { recursive: true, force: true });
  rmSync(join(tmpdir(), 'a2a-proxy-outside.txt'), { force: true });
});

beforeEach(() => {
  seen = [];
  reply = (res) => {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'set-cookie': 'x=1', 'x-upstream': 'secret-header' });
    res.end(JSON.stringify({ sessions: [], next_cursor: null }));
  };
});

describe('forwarding', () => {
  it('forwards the three API routes with the token and the query unchanged', async () => {
    for (const path of ['/api/v1/sessions?status=working&limit=5', `/api/v1/sessions/${REF}`, `/api/v1/sessions/${REF}/events?cursor=abc`]) {
      const answer = await request(path);
      expect(answer.status).toBe(200);
      assertNoToken(answer);
    }
    expect(seen.map((s) => s.url)).toEqual(['/v1/sessions?status=working&limit=5', `/v1/sessions/${REF}`, `/v1/sessions/${REF}/events?cursor=abc`]);
    expect(seen.every((s) => s.headers.authorization === `Bearer ${TOKEN}` && s.method === 'GET')).toBe(true);
  });

  it('forwards no browser header: cookies, authorization and others are dropped', async () => {
    await request('/api/v1/sessions', { headers: { cookie: 'session=1', authorization: 'Bearer other', 'x-custom': 'v', 'user-agent': 'browser' } });
    const headers = seen[0]?.headers ?? {};
    expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(Object.keys(headers).sort()).toEqual(['accept', 'authorization', 'connection', 'host']);
  });

  it('drops upstream headers and sets its own', async () => {
    const answer = await request('/api/v1/sessions');
    expect(answer.headers['set-cookie']).toBeUndefined();
    expect(answer.headers['x-upstream']).toBeUndefined();
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.headers['x-content-type-options']).toBe('nosniff');
  });

  it('passes server errors through, including 401, without a token hint', async () => {
    for (const [status, code] of [[401, 'unauthorized'], [400, 'invalid_query'], [404, 'not_found'], [503, 'storage_unavailable']] as const) {
      reply = (res) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'www-authenticate': 'Bearer' });
        res.end(JSON.stringify({ error: code }));
      };
      const answer = await request('/api/v1/sessions');
      expect([answer.status, answer.body]).toEqual([status, JSON.stringify({ error: code })]);
      expect(answer.headers['www-authenticate']).toBeUndefined();
      assertNoToken(answer);
    }
  });

  it('answers HEAD without a body', async () => {
    const answer = await request('/api/v1/sessions', { method: 'HEAD' });
    expect([answer.status, answer.body]).toEqual([200, '']);
  });
});

describe('refusals', () => {
  it('refuses other methods and other API paths without contacting the server', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      const answer = await request('/api/v1/sessions', { method });
      expect([answer.status, answer.body]).toEqual([405, '{"error":"method_not_allowed"}']);
    }
    for (const path of ['/api/v1/events', '/api/health', '/api/v1/sessions/', `/api/v1/sessions/${REF.toUpperCase()}`, '/api/v1/sessions/../events', `/api/v1/sessions/${REF}/events/x`, '/api', '/api/v2/sessions', '/health', '/v1/sessions']) {
      const answer = await request(path);
      expect(answer.status, path).toBe(404);
    }
    expect(seen).toHaveLength(0);
  });

  it('refuses requests naming another host (DNS rebinding)', async () => {
    for (const host of ['evil.example', `evil.example:${0}`, `127.0.0.1:${upstreamPort}`, '127.0.0.1', `localhost.evil:${0}`]) {
      const answer = await request('/api/v1/sessions', { headers: { host: host.replace(':0', `:${proxyPort}`) } });
      expect([answer.status, answer.body]).toEqual([421, '{"error":"misdirected_request"}']);
    }
    const page = await request('/', { headers: { host: 'evil.example' } });
    expect(page.status).toBe(421);
    expect(seen).toHaveLength(0);
  });

  it('refuses API requests from other origins', async () => {
    const refused = [{ origin: 'http://evil.example' }, { origin: `http://127.0.0.1:${upstreamPort}` }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }];
    for (const headers of refused) {
      const answer = await request('/api/v1/sessions', { headers });
      expect([answer.status, answer.body]).toEqual([403, '{"error":"forbidden"}']);
    }
    expect(seen).toHaveLength(0);
    const allowed = await request('/api/v1/sessions', { headers: { origin: `http://127.0.0.1:${proxyPort}`, 'sec-fetch-site': 'same-origin' } });
    expect(allowed.status).toBe(200);
    expect(await request('/api/v1/sessions', { headers: { host: `localhost:${proxyPort}`, origin: `http://localhost:${proxyPort}` } })).toMatchObject({ status: 200 });
  });

  it('refuses overlong queries', async () => {
    expect((await request(`/api/v1/sessions?cursor=${'a'.repeat(3000)}`)).status).toBe(400);
    expect(seen).toHaveLength(0);
  });
});

describe('upstream failures', () => {
  it('maps refused connections, non-JSON and oversized answers to fixed 502 errors', async () => {
    const dead = http.createServer();
    const deadPort = await listen(dead);
    await new Promise((resolve) => dead.close(resolve));
    const other = createProxy({ token: TOKEN, upstream: { address: '127.0.0.1', port: deadPort } });
    const port = await listen(other);
    const unreachable = await request('/api/v1/sessions', { port });
    await new Promise((resolve) => other.close(resolve));
    expect([unreachable.status, unreachable.body]).toEqual([502, '{"error":"server_unreachable"}']);

    reply = (res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<html>${TOKEN}</html>`);
    };
    const html = await request('/api/v1/sessions');
    expect([html.status, html.body]).toEqual([502, '{"error":"bad_gateway"}']);

    reply = (res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('x'.repeat(MAX_UPSTREAM_BYTES + 10));
    };
    const big = await request('/api/v1/sessions');
    expect([big.status, big.body]).toEqual([502, '{"error":"bad_gateway"}']);
  });
});

describe('static files', () => {
  it('serves the dashboard with a restrictive content security policy', async () => {
    const page = await request('/');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.headers['content-security-policy']).toContain("connect-src 'self'");
    expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect((await request('/assets/app.js')).headers['content-type']).toBe('text/javascript; charset=utf-8');
  });

  it('never serves dotfiles or files outside the build directory', async () => {
    for (const path of ['/.env', '/%2eenv', '/../a2a-proxy-outside.txt', '/..%2fa2a-proxy-outside.txt', '/..%5ca2a-proxy-outside.txt', '/assets/..%2f..%2fa2a-proxy-outside.txt', '/%00', '/nope.js', '/%E0%A4%A']) {
      const answer = await request(path);
      expect(answer.status, path).toBeGreaterThanOrEqual(400);
      expect(answer.body).not.toContain('SECRET');
      expect(answer.body).not.toContain('outside');
    }
  });
});

describe('entry point', () => {
  const main = fileURLToPath(new URL('./main.ts', import.meta.url));
  const run = (env: Record<string, string>) =>
    new Promise<{ code: number | null; output: string }>((resolve) => {
      const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('A2A_')));
      const child = spawn(process.execPath, [main], { env: { ...clean, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      child.stdout.on('data', (c: Buffer) => (output += c.toString()));
      child.stderr.on('data', (c: Buffer) => (output += c.toString()));
      const timer = setTimeout(() => child.kill(), 5_000);
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve({ code, output });
      });
      child.stderr.once('data', () => {
        if (output.includes('listening')) child.kill();
      });
    });

  it('refuses invalid settings with fixed messages that never contain the values', async () => {
    const short = 'short-token';
    expect(await run({ A2A_DEV_TOKEN: short })).toEqual({ code: 2, output: 'a2a-dashboard-proxy: invalid settings (invalid_dev_token)\n' });
    expect(await run({})).toEqual({ code: 2, output: 'a2a-dashboard-proxy: invalid settings (invalid_dev_token)\n' });
    expect(await run({ A2A_DEV_TOKEN: TOKEN, A2A_SERVER_URL: 'http://example.com:8787' })).toEqual({ code: 2, output: 'a2a-dashboard-proxy: invalid settings (invalid_server_url)\n' });
    expect(await run({ A2A_DEV_TOKEN: TOKEN, A2A_DASHBOARD_PORT: '0' })).toEqual({ code: 2, output: 'a2a-dashboard-proxy: invalid settings (invalid_dashboard_port)\n' });
  });

  it('starts on loopback and prints only its address', async () => {
    const result = await run({ A2A_DEV_TOKEN: TOKEN, A2A_DASHBOARD_PORT: String(40000 + Math.floor(Math.random() * 20000)) });
    expect(result.output).toMatch(/^a2a-dashboard-proxy: listening on http:\/\/127\.0\.0\.1:\d+\n$/);
    expect(result.output).not.toContain(TOKEN);
  });

  it('accepts only loopback http server URLs', () => {
    expect(parseServerUrl('http://127.0.0.1:8787')).toEqual({ address: '127.0.0.1', port: 8787 });
    expect(parseServerUrl('http://localhost:1')).toEqual({ address: '127.0.0.1', port: 1 });
    for (const bad of ['https://127.0.0.1:8787', 'http://10.0.0.1:8787', 'http://user:pw@127.0.0.1:1', 'http://127.0.0.1:1/x', 'http://127.0.0.1:1?q', 7]) {
      expect(parseServerUrl(bad)).toBeUndefined();
    }
  });
});
