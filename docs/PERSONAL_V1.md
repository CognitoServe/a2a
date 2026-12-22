# Personal V1: one developer, one laptop

Status of each capability for the personal workflow, from code and recorded evidence (audit of 2026-12-22, `d07ce87`).
Updated as each block of the personal V1 mandate completes.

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
| Overview: running vs history | DF (usability) | — | Ended sessions share one list with running ones; no "running" count |
| `a2a.js` setup, status, start, stop, remove | VC | EXP-4.21, 4.24 | Status does not explain lost events or uncovered folders |
| Start at sign-in (`--autostart`) | NL | EXP-4.21 (script run by hand) | No real sign-in tested |
| Events lost while reporter stopped | VC | EXP-4.26 | Counted in `a2a.js status` |
| Docker deployment, backup, restore, upgrade | VC | EXP-4.19, 4.23 | Docker Desktop only |
| Linux server, second Windows PC | UN (untested) | — | |

## Personal setup path
Docker on the laptop (`docs/DEPLOYMENT.md`, certificate for `localhost`), one account, then `a2a.js setup ... --user`.
The local development stack (`docs/DEVELOPMENT.md`) also works but is a development tool.
