# Development

## Build the app
You need Windows 11 (x64), [Node.js 24](https://nodejs.org), Rust with the MSVC toolchain, and the Visual Studio C++ build tools.

```powershell
git clone https://github.com/CognitoServe/a2a.git
cd a2a
npm --prefix reporter ci
npm --prefix reporter run build
npm --prefix desktop ci
npm --prefix desktop run build
```

The installer is then in `desktop\src-tauri\target\release\bundle\nsis`. Install it as in [INSTALLATION.md](INSTALLATION.md). More about the
build, the test build and signing: [PACKAGING.md](PACKAGING.md). Releasing: [RELEASE.md](RELEASE.md).

To see the dashboard with invented data and without installing: `node docs/testing/unified-dashboard/demo.mjs`.

The rest of this page is about the team server, which is not part of the beta, and about checks.

## Local development stack (Stage 4.2)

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
3. **No sessions?** Only sessions that loaded the A2A hooks report. The command above covers that one session;
   other sessions stay invisible while the dashboard shows Connected, unless their project has the hooks
   installed (below). A session already running when project hooks are installed can start reporting mid-way
   (observed on the desktop app); it then shows "Start not observed". Closing
   the terminal instead of exiting Claude Code leaves a session in its last status (no `SessionEnd`).
4. **Desktop app (verified, EXP-4.4):** copy the printed settings file to
   `<project>\.claude\settings.local.json` (do not overwrite an existing one), start a new desktop session in
   that folder, and delete the copy afterwards. The path inside is valid for the current stack run only.
5. Stop with **Ctrl+C** in the stack's terminal. Every process stops and the database, reporter queue and
   settings file are deleted. Claude Code's own transcript of your test session stays under
   `~\.claude\projects\` as usual.

## Development mode for the dashboard (optional)
With the stack running, `cd dashboard; npm run dev` serves the dashboard with hot reload at
http://127.0.0.1:5173; its API calls go to the proxy on 8788, which holds the token.

## Checks
| Check | Command |
|---|---|
| Tests | `npm test` in `reporter`, `server` and `dashboard`; `cargo test` in `desktop/src-tauri` |
| Lint | `npm run lint` in `reporter` (covers all TypeScript and JavaScript); `cargo clippy` |
| Private files, secrets, pins | `node scripts/check-repo.mjs` |
| Containers, backup, key rotation | `bash deploy/check-deployment.sh` (own project, own volumes) |
| What an installer holds | `npm run verify` in `desktop` |

`.github/workflows/ci.yml` runs all of them on GitHub. This repository is public, and a push cannot be taken back, so let Git
check each commit before it exists: `git config core.hooksPath .githooks`.

**Your address in commits:** every commit shows its author's e-mail address to everyone. GitHub offers one that hides it
(*Settings, Emails, Keep my email addresses private*); use it in this repository only with
`git config user.email <number>+<name>@users.noreply.github.com`. Commits made before keep the old one.

## Automated live check
```powershell
cd D:\A2A
node server/dist/server/test/live/dashboard-live.js --cli "$HOME\.local\bin\claude.exe"
```
Starts its own stack on free ports, runs synthetic and real sessions, checks outages, a wrong token and token
leakage, prints sanitized JSON and deletes everything. Uses real Claude Code quota (2 short sessions).

## Keep history and monitor projects (D-032)
By default nothing is kept between runs. To keep it, stop any running stack and start:
```powershell
node server/dist/server/scripts/dev-stack.js --persist
```
Then, once per project whose sessions you want to see (CLI and desktop app):
```powershell
node server/dist/server/scripts/hooks.js install D:\path\to\project --yes
```
Start a new Claude Code session in that folder. `uninstall` with the same arguments removes only the A2A hooks;
without `--yes` neither command writes anything.

To monitor every session of your user (every project, terminal and desktop app) instead, use `--user` in place
of the folder: it changes your Claude Code user settings (`%USERPROFILE%\.claude\settings.json`, or
`CLAUDE_CONFIG_DIR`). Run it without `--yes` first to see what it would do. To check what is installed where:
```powershell
node server/dist/server/scripts/hooks.js status D:\path\to\project
```
Install refuses Claude Code older than 2.1.168 (the oldest verified) and refuses when another settings file has
A2A hooks with different commands (events would be reported twice); reinstall there first. After moving or
upgrading Node.js, run `status`: outdated entries are reported, and `install` again replaces them.

- Data is in `%USERPROFILE%\.a2a\local` (current user only): database, queue, session key, database password.
  Events older than 30 days are deleted. To erase everything, stop the stack and delete that folder.
- While the stack is stopped, installed hooks still run, exit silently and record nothing (those events are lost).
- `settings.local.json` contains paths with your user name; do not commit it.
- Activity from before the hooks were loaded is never captured (A2A does not read transcripts).

## Codex (D-036, D-039)
With the local stack running, add the hooks to one project (`--user` for all; without `--yes` it only shows the change):
```powershell
node reporter/dist/src/a2a.js hooks install --codex --project D:\path\to\project --root "$env:USERPROFILE\.a2a\local\reporter" --yes
```
Codex runs them after you trust the project and review the hooks (`/hooks` in Codex). `uninstall` removes them. What is
verified: `docs/V1_RELEASE.md`. Codex sessions never show Failed (Codex has no failure hook).

## Team mode (D-037)
To deploy with Docker, see `docs/DEPLOYMENT.md`; this section explains the settings and everyday use.

`A2A_MODE=team` is for a server reached over a network: dashboard sign-in (step 7c) and reporter enrollment
(step 7d), sharing levels, the audit log and rate limits (step 7e) work; the live end-to-end check is the `/a2a-live-check` skill, or `node server/dist/server/test/live/team-live.js` (real sessions, uses quota). The review findings of EXP-4.17 are fixed (EXP-4.18). Build the dashboard first (`npm run build` in
`dashboard/`): the server serves `dashboard/dist`. Settings, all checked at start-up:
- `A2A_RETENTION_DAYS` (default 30, both modes): activity received longer ago is deleted.
- No `A2A_DEV_TOKEN` (refused if set, even empty).
- Exactly one transport: `A2A_TLS_CERT` + `A2A_TLS_KEY` (absolute paths to PEM files; any `A2A_SERVER_HOST`
  address), or `A2A_TRUSTED_PROXY=<proxy IP>` with `A2A_SERVER_HOST` a loopback or private address and the proxy
  terminating TLS and sending `X-Forwarded-Proto: https`.
- `A2A_DATABASE_URL`, or `A2A_DATABASE_URL_FILE` (absolute path) to keep the password out of the environment.
- The database role must be an ordinary role (not superuser, no BYPASSRLS) that owns the A2A database, because team
  isolation relies on PostgreSQL row-level security; start-up refuses other roles before migrating.
Development mode and the local stack are unchanged; their data belongs to the built-in local team.

First admin, on the server host with the same database settings (prints one single-use link, valid 24 hours):
```powershell
node server/dist/server/scripts/admin.js bootstrap "<team name>" --url https://<server address>
```
Open the link, choose a login, display name and password. More teams: `add-team "<name>" --url ...`; more
people: `invite "<team>" [--admin] --url ...`, or “Invite a member” in the dashboard (team admins).
The server test suite's team-mode process test also needs `dashboard/dist`.

Reporting from a device to a team server:
1. In the dashboard, open “Devices” → “Enroll a device”; it shows a command with a single-use code (15 minutes).
2. On the device (reporter built), run it, adding `--ca <file>` if the server uses a private CA. It shows what it will do;
   `--yes` does it. Details, status and removal: `docs/V1_RELEASE.md`.
3. A revoked device keeps its events queued until it is enrolled again (`a2a.js status` shows it).
   Events recorded before a device joins a team (or for another team or user) are deleted unsent: the command asks
   first, or takes `--keep-queued` or `--discard-queued`. Enrolling again for the same team and user keeps them.

Admins remove a member under "Members" in the dashboard header: access and devices stop at once, and that member's
open codes and invitations for the team are cancelled. A team keeps at least one admin.

Each member chooses in the dashboard header what a team sees of their sessions: status, name, device label and folder labels (the
default), or nothing. The audit log is in the database (operators only):
`SELECT at, actor_user_id, action, target_id FROM audit_log ORDER BY at DESC;`
