# Personal V1: one developer, one laptop

Status of each capability for the personal workflow, from code and recorded evidence (audit of 2026-12-22, `d07ce87`).
Updated as each block of the personal V1 mandate completes. Level 1 (discovery, Idle, activity categories, session
names, command-center dashboard) builds on this: `docs/LEVEL_1.md`.

Classes: **VC** verified complete · **NL** implemented, not live-verified · **DF** defective · **MI** missing · **UN** unsupported.

## Matrix

| Area | Class | Evidence | Note |
|---|---|---|---|
| Claude Code CLI `-p` monitored | VC | EXP-2.4, 4.21, 4.25 | |
| Claude Code CLI interactive | VC | EXP-4.26 | Two at once |
| Claude Code desktop app | VC (project hooks) | EXP-0.2.7, 4.4 | All-projects install not tried with the desktop app |
| Codex `exec` and interactive | VC | EXP-4.11, 4.22, 4.25 | `/hooks` review untested (accepted) |
| Codex desktop app, IDE extension | UN | EXP-4.21 | Not known whether they run hooks |
| Several sessions at once, same provider | VC | EXP-4.22 (two Codex), 4.25 (two Claude Code) | |
| Why a running session does not appear | VC | EXP-4.26 | `a2a.js status`: hook coverage, lost events and causes |
| Running agents without hooks | UN | D-042 | Would need process listing (new data collection) |
| Reporter heartbeat, Lost contact, recovery | VC | EXP-4.8, 4.21 | |
| Agent killed while reporter runs | VC (limited) | EXP-4.26, D-042 | Keeps its last status; after 10 min a note says no event arrived |
| Cancel in Claude Code (Esc) | NL | — | Unknown whether any hook fires |
| Hooks never block agents | VC | EXP-0.2.5, 1.5.3, 4.21, 4.25 | 2 s limit; a busy PC can lose an event (EXP-4.23) |
| Timeline: labels, local time with zone, receipt delay, gaps, missing-data notes | VC | EXP-4.6, 4.7 | |
| Card: start time, last observed activity; details: last contact | VC | D-042, EXP-4.27 | |
| Search, filters, pagination | VC | EXP-4.9, 4.23 | Filters are on loaded sessions (up to 1,000) |
| History survives restarts, duplicates, reordering | VC | EXP-2.4, 4.5, 4.9 | |
| 30-day retention | VC (auto) | EXP-4.19 | 30 real days not passed |
| Repository and branch labels (opt-in) | VC | EXP-4.23 | |
| Overview: running vs history | VC | EXP-4.28 | Running and waiting first; latest 10 ended, all on request |
| `a2a.js` setup, status, start, stop, remove | VC | EXP-4.21, 4.24, 4.29 | Status: coverage, lost events, delivery health |
| Start at sign-in (`--autostart`) | NL | EXP-4.21 (script run by hand) | No real sign-in tested |
| Events lost while reporter stopped | VC | EXP-4.26 | Counted in `a2a.js status` |
| Docker deployment, backup, restore, upgrade | VC | EXP-4.19, 4.23 | Docker Desktop only |
| Linux server, second Windows PC | UN (untested) | — | |

## Personal setup path
Docker on the laptop (`docs/DEPLOYMENT.md`, certificate for `localhost`), one account, then `a2a.js setup ... --user`.
The local development stack (`docs/DEVELOPMENT.md`) also works but is a development tool.

## Manual acceptance test on your laptop (about 25 minutes)
Do it in a test folder first; every step can be undone with step 9.
1. **Server:** follow `docs/DEPLOYMENT.md` on Docker Desktop with a certificate for `localhost`; create your account
   with `admin.js bootstrap`; sign in at `https://localhost:8443`. Expect the empty state to say how to check coverage.
2. **Device:** in the dashboard, Devices, create a code; run `node reporter/dist/src/a2a.js setup https://localhost:8443
   <code> --claude --codex --project <test folder> --ca deploy\tls\server.crt --autostart` (add `--yes` after reading
   the preview). Then `a2a.js status`: Reporter running, Delivery working, coverage per provider, no lost events.
3. **Codex trust:** start `codex` in the folder, enter `/hooks`, trust the A2A entries. *(Never tested by me.)*
4. **Two agents at once:** start Claude Code and Codex in the folder. Both appear under "Running and waiting" with your
   name and device, their start time and last activity. Ask Claude Code to write a file: **Needs approval**; approve:
   **Working**, then **Your turn**. Exit one: it moves to "Ended". Open details: timeline with local date and zone.
5. **Closed window:** start Claude Code, ask for a file, and close the terminal at the approval prompt. The session stays
   **Needs approval**; after 10 minutes the card adds "No event for …".
6. **Server outage:** `docker compose stop server`; keep working; `a2a.js status` says Delivery failing and events wait;
   `docker compose start server`: the missed events arrive once, in order.
7. **Reporter stopped:** `a2a.js stop`; after 90 s open sessions show **Lost contact**, agents keep working; use an
   agent; `a2a.js status` counts the lost events and why; `a2a.js start` recovers.
8. **Sign-in start:** sign out of Windows and in again; `a2a.js status` shows the reporter running. *(Never tested by me.)*
9. **Remove:** `a2a.js remove --project <test folder> --yes`; check your own `.claude`/`.codex` settings are unchanged.
For every new session of your user instead of one folder, use `--user` in step 2 (it changes your user settings).

## Release candidate verdict (2026-12-22)
Personal V1 is a release candidate for one developer on Windows with Docker Desktop: blocks 1–5 verified (EXP-4.26 to
4.30). Open, all needing you or another machine: the sign-in start, Codex `/hooks` review and Codex re-run (usage limit)
from the manual test above; a Linux host and a second PC (untested, not claimed).
