// SEC probes: the synthetic viewer (link in temp) and the real usage receiver on 8797 (only requests it must refuse).
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const link = readFileSync(join(tmpdir(), 'a2a-synthetic-link.txt'), 'utf8').trim();
const u = new URL(link); const token = link.split('#')[1];
const raw = (port, path, { method = 'GET', headers = {}, body } = {}) => new Promise((ok) => {
  const r = request({ host: '127.0.0.1', port, path, method, headers }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => ok({ status: res.statusCode, csp: res.headers['content-security-policy'] ? 'yes' : 'no', cors: res.headers['access-control-allow-origin'] ?? 'none', body: b.slice(0, 80) })); });
  r.on('error', (e) => ok({ status: 'error ' + e.code })); if (body) r.write(body); r.end(); });
const V = Number(u.port); const A = { Authorization: `Bearer ${token}` };
const results = {
  'no token': (await raw(V, '/api/conversations')).status,
  'wrong token': (await raw(V, '/api/conversations', { headers: { Authorization: 'Bearer ' + '0'.repeat(64) } })).status,
  'token in query only': (await raw(V, `/api/conversations?token=${token}`)).status,
  'valid token': (await raw(V, '/api/conversations', { headers: A })).status,
  'DNS rebinding Host': (await raw(V, '/api/conversations', { headers: { ...A, Host: 'evil.example' } })).status,
  'POST from foreign Origin': (await raw(V, '/api/recording/pause', { method: 'POST', headers: { ...A, Origin: 'http://evil.example', 'Content-Type': 'application/json' }, body: '{}' })).status,
  'DELETE without token': (await raw(V, '/api/conversations', { method: 'DELETE' })).status,
  'oversized rename body (1 MB)': (await raw(V, '/api/conversations/' + 'a'.repeat(64) + '/name', { method: 'PUT', headers: { ...A, Origin: u.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(1_000_000) }) })).status,
  'bad session ref': (await raw(V, '/api/conversations/../../etc', { headers: A })).status,
  'static CSP header': (await raw(V, '/')).csp,
  'CORS header on API': (await raw(V, '/api/status', { headers: A })).cors,
  'usage receiver GET': (await raw(8797, '/v1/logs')).status,
  'usage receiver browser Origin': (await raw(8797, '/v1/logs', { method: 'POST', headers: { Origin: 'http://evil.example', 'Content-Type': 'application/json' }, body: '{}' })).status,
  'usage receiver foreign Host': (await raw(8797, '/v1/logs', { method: 'POST', headers: { Host: 'evil.example:8797', 'Content-Type': 'application/json' }, body: '{}' })).status,
  'usage receiver protobuf': (await raw(8797, '/v1/logs', { method: 'POST', headers: { 'Content-Type': 'application/x-protobuf' }, body: 'x' })).status,
};
console.log(JSON.stringify(results, null, 1));
