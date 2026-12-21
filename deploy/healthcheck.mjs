// Container health check: does the server in this container answer over TLS? The certificate names the public host,
// not localhost, so it is not verified here; the request stays inside the container and carries nothing.
import { get } from 'node:https';

const request = get({ host: '127.0.0.1', port: 8443, path: '/health', rejectUnauthorized: false, timeout: 4000 }, (response) => {
  response.resume();
  process.exit(response.statusCode === 200 ? 0 : 1);
});
request.on('timeout', () => request.destroy());
request.on('error', () => process.exit(1));
