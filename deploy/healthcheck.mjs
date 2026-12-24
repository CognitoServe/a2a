// Container health check: does the server in this container answer over TLS? The certificate names the public host,
// not localhost, so it is not verified here; the request stays inside the container and carries nothing.
// Behind a proxy the server talks plain HTTP and refuses everyone else (403): that refusal shows it is running.
import http from 'node:http';
import https from 'node:https';

const proxied = Boolean(process.env.A2A_TRUSTED_PROXY);
const options = { host: proxied ? process.env.A2A_SERVER_HOST : '127.0.0.1', port: 8443, path: '/health', rejectUnauthorized: false, timeout: 4000 };
const request = (proxied ? http : https).get(options, (response) => {
  response.resume();
  process.exit(response.statusCode === (proxied ? 403 : 200) ? 0 : 1);
});
request.on('timeout', () => request.destroy());
request.on('error', () => process.exit(1));
