# A2A dashboard

Read-only session status views: sidebar with connection status, overview counters by status, session cards
with elapsed time, provider and status filters, and a session details panel with a paged event timeline.
Data refreshes every 2 seconds from the A2A server through the local **dashboard proxy**
(`proxy/`), which holds the development token on the server side: the token is never in the bundle, a URL,
browser storage or a log. The dashboard has no agent controls.

## Run with the whole local stack
See `docs/DEVELOPMENT.md`: one command starts PostgreSQL, the server, the reporter and this dashboard.

## Run the proxy alone
```powershell
npm install
npm run build
$env:A2A_DEV_TOKEN = '<the server token>'; npm start
```
Serves `dist/` and the API at http://127.0.0.1:8788 (`A2A_DASHBOARD_PORT`), forwarding to
`A2A_SERVER_URL` (default http://127.0.0.1:8787, loopback only). `npm run dev` (http://127.0.0.1:5173) uses
the running proxy for API calls.

## Other commands
| Command | Purpose |
|---|---|
| `npm test` | UI, HTTP client, proxy and fixture contract tests |
| `npm run typecheck` | TypeScript check (browser code and proxy) |
| `npm run build` | Type check and production build into `dist/` |
| `npm run fixtures` | Regenerate the test fixtures from `src/fixtures/events.ts` with the server's own code |

The contract test imports the server's source (`../server/src`), so the `server` package's dependencies must
be installed to run `npm test`. Synthetic fixtures are used by tests only.
