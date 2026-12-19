# A2A dashboard (Stage 4.1 foundation)

Read-only session status views: sidebar, overview counters by status, session cards with elapsed time,
provider and status filters, and a session details panel with a paged event timeline.

**Stage 4.1 is not connected to a server.** All data comes from synthetic fixtures
(`src/fixtures/responses.json`) that match the agent status API (Stage 3.2, D-030). The dashboard makes no
network request, has no authentication and offers no agent controls.

## Requirements
Node.js 24 or later, npm.

## Start locally
```powershell
cd dashboard
npm install
npm run dev
```
Open http://127.0.0.1:5173. The dev server listens on the loopback address only. Use a desktop-width window
(at least 1100 px wide).

The **Preview state** selector in the sidebar (or `?state=` in the address: `fixtures`, `loading`, `empty`,
`disconnected`, `error`) shows the other UI states.

## Other commands
| Command | Purpose |
|---|---|
| `npm test` | Rendering, filtering, selection and state tests, plus the fixture contract test |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Type check and production build into `dist/` |
| `npm run preview` | Serve the production build at http://127.0.0.1:4173 |
| `npm run fixtures` | Regenerate `responses.json` from `src/fixtures/events.ts` with the server's own state engine |

The contract test (`src/fixtures/contract.test.ts`) imports the server's source (`../server/src`), so the
`server` package's dependencies must be installed (`cd server && npm install`) to run `npm test`.
