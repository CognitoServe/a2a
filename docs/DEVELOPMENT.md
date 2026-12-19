# Local development stack (Stage 4.2)

Runs a throwaway PostgreSQL cluster, the A2A server, the reporter and the dashboard proxy together on this
machine, for manual testing of the live dashboard. Windows only (the reporter's storage protection is).
Nothing is registered permanently: Claude Code hooks are applied per invocation with `claude --settings`.

## Prerequisites
- Node.js 24 or later.
- PostgreSQL 18 binaries on `PATH` (`initdb`, `pg_ctl`, `psql`), for example
  `C:\Program Files\PostgreSQL\18\bin`. No PostgreSQL service is used or needed.
- Claude Code (`claude`) for capturing real sessions.

## Build (once, and after code changes)
```powershell
cd D:\A2A\reporter; npm install; npm run build
cd D:\A2A\server; npm install; npm run build
cd D:\A2A\dashboard; npm install; npm run build
```

## Start
```powershell
cd D:\A2A
node server/dist/server/scripts/dev-stack.js
```
It prints the dashboard address and a `claude --settings "<path>"` command. Ports: server 8787, dashboard
8788 (override with `$env:A2A_SERVER_PORT` / `$env:A2A_DASHBOARD_PORT` before starting). The development token
and the database password are random per run and never printed.

## Use
1. Open http://127.0.0.1:8788 in a browser. The dashboard refreshes every 2 seconds.
2. In another terminal, in any project folder, run the printed command, for example
   `claude --settings "C:\Users\<user>\AppData\Local\Temp\a2a-dev-XXXXXX\a2a-hooks.settings.json"`.
   That one Claude Code session reports to the stack; other sessions are unaffected. Work in it and watch its
   status change (Working, Needs approval, Your turn, Ended).
3. Stop with **Ctrl+C** in the stack's terminal. Every process stops and the database, reporter queue and
   settings file are deleted. Claude Code's own transcript of your test session stays under
   `~\.claude\projects\` as usual.

## Development mode for the dashboard (optional)
With the stack running, `cd dashboard; npm run dev` serves the dashboard with hot reload at
http://127.0.0.1:5173; its API calls go to the proxy on 8788, which holds the token.

## Automated live check
```powershell
cd D:\A2A
node server/dist/server/test/live/dashboard-live.js --cli "$HOME\.local\bin\claude.exe"
```
Starts its own stack on free ports, runs synthetic and real sessions, checks outages, a wrong token and token
leakage, prints sanitized JSON and deletes everything. Uses real Claude Code quota (2 short sessions).
