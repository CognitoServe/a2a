# A2A V1 with a team server: guide and readiness (record of 2026-12-21)

> A record from before the desktop app. The commands still work, but they are for the team server, which is not part of the beta.
> For the app: [INSTALLATION.md](INSTALLATION.md). For releasing it: [RELEASE.md](RELEASE.md).

**State on 2026-12-21: the reduced V1 scope is complete, with the limitations below; not released.** Codex's `/hooks` review
is untested, which the project owner accepted on 2026-12-21.

Moved to V1.1 or later (decided 2026-12-21): alerts, task descriptions, "full detail" sharing.

Server deployment, backup, restore and upgrade: `docs/DEPLOYMENT.md`. Local stack for development: `docs/DEVELOPMENT.md`.

## Set up a device (Windows)
Needs Node.js 24 or later and this repository. Build once:
```powershell
npm --prefix reporter ci
```
```powershell
npm --prefix reporter run build
```
In the dashboard open **Devices → Enroll a device** and copy the command. It looks like this:
```powershell
node reporter/dist/src/a2a.js setup https://<server> <code> --label "laptop" --claude --codex --user
```
It first shows what it would do and changes nothing. Add `--yes` to do it: it enrolls the device, starts the reporter in the
background and adds the hooks. Choices:
- `--claude`, `--codex` or both.
- `--user` monitors every session of your Windows user. `--project <folder>` monitors only sessions in that folder.
- `--autostart` starts the reporter whenever you sign in (one script in your Startup folder). Without it, run
  `a2a.js start` after a restart; until then agents work normally and nothing is recorded.
- `--ca <PEM file>` if the server's certificate is from a private CA.

**Codex** runs new hooks only after you review them: start `codex`, enter `/hooks` and trust the A2A entries. Hooks in a
project folder also need that project to be trusted in Codex. Use either `--user` or `--project` for Codex, not both: it would report
every event twice (`a2a.js` refuses where it can tell).

Check it with `node reporter/dist/src/a2a.js status`. New sessions are monitored; sessions already open may not be.

## Repository and branch labels (optional)
Nothing about folders is sent unless you name one:
```powershell
node reporter/dist/src/a2a.js label <folder> --name "Web shop" --yes
```
Sessions in that folder then show "Web shop" to everyone who can see your sessions. Add `--branch` to share the current
branch too; branch names can reveal what you work on. `--remove` stops it. The folder path itself is never sent.

## Remove it
```powershell
node reporter/dist/src/a2a.js remove --delete-data --yes
```
Takes away the hooks from your user settings, the start-up script, the reporter, and its key, credential, folder labels and queue. Other
settings and hooks are kept. Hooks added with `--project` need `--project <folder>` too. Without `--yes` it only shows what it
would do. Then revoke the device in the dashboard.

## Provider compatibility

| Provider | Version | State | Evidence |
|---|---|---|---|
| Claude Code CLI, `-p` | 2.1.168, 2.1.353 | Verified, hooks installed by `a2a.js` | EXP-2.4, EXP-4.21 |
| Claude Code CLI, interactive | 2.1.168 | Verified: two at once, approval, end of turn | EXP-4.26 |
| Claude Code desktop | 2.1.352, 2.1.353 | Verified with project hooks | EXP-0.2.7, EXP-4.4 |
| Codex CLI, `codex exec` | 0.179.0 | Verified, hooks installed in a trusted project | EXP-4.11, EXP-4.21 |
| Codex CLI, interactive | 0.179.0 | Verified: approval, cancel, idle, exit. The `/hooks` review itself is **not verified** | EXP-4.22 |
| Codex desktop app, IDE extension | – | **Not verified**; Codex's documentation does not say whether they run hooks | EXP-4.21 |
| Reporter on macOS or Linux | – | **Not supported**: the key storage exists for Windows only | D-019 |

Older versions than 2.1.168 and 0.179.0 are refused at installation. Codex has no failure hook, so its sessions never show
Failed.

## Known limitations
- Codex's `/hooks` review, which every Codex user has to do once, was never tested with the A2A hooks. It stores a lasting
  trust entry in the user's Codex settings that `a2a.js remove` does not take away.
- Statuses come from hooks. An agent process that is killed while the reporter runs keeps its last status; after 10 minutes
  without an event, Working and Needs approval carry a note saying so (D-042).
- Claude Code 2.1.168 does not send a permission event in every case.
- Events are lost while the reporter is not running. While only the server is unreachable they wait (up to 10,000).
- Repository and branch appear only for folders someone labelled. A session inside another repository within a labelled
  folder (such as a worktree) shows no branch; label that folder as well. Task descriptions are not part of V1.
- Sharing has two levels, "status, name, device and labels" and "nothing". The server enforces them, not the reporter.
- Cancelling a turn in Claude Code is untested: A2A has no event for it there, so the session may keep its last status until
  the next prompt or its end.
- Roles cannot be changed later; people cannot leave a team themselves; an unused invitation cannot be cancelled except by
  removing its maker or waiting for it to expire.
- Anyone who knows a login name can keep that account locked (10 attempts in 15 minutes).
- The dashboard needs a window at least 1,100 pixels wide (checked at 1,280 with details open, EXP-4.28).

## Acceptance checklist
Done = verified with recorded evidence. Real = with real agents; Auto = automated tests.

| # | Feature | State |
|---|---|---|
| 1 | One-command install and clean removal | Done on Windows for one project and for all projects (Real, Auto; EXP-4.24); a clean second PC is untested |
| 2 | Claude Code and Codex hooks | Partly: see the table above |
| 3–5 | Common event format, no sensitive content, offline queue | Done (Real, Auto) |
| 6 | Heartbeat every 30 s | Done (Real, Auto) |
| 7 | Agents unaffected by failures | Done (Real, Auto) |
| 8–9 | Ingestion, deduplication, status | Done (Real, Auto) |
| 10 | History, 30-day retention | Done (Auto; 30 real days have not passed) |
| 11 | One-command Docker deployment | Done on Docker Desktop; Linux host untested |
| 12, 14 | Live list, timeline | Done (Real, browser) |
| 13 | Cards | Person, device, agent, status, time: done. Repository/branch: done, optional (Real, Auto). Task: V1.1 |
| 15 | Filters | Done: person, repository, agent, status (Auto, browser) |
| 16–17 | Teams, invitations, removal, roles | Done (Real, Auto) |
| 18 | Sharing levels | "Nothing" and "status only": done, enforced by the server. "Full detail": V1.1 |
| 19–21 | Alerts | V1.1 |

## Open before a general release
No known blocker for the reduced scope. To be done, or stated as limitations:

1. A Linux host for the server; a second clean Windows PC for a device; a real sign-in with `--autostart`.
2. An independent security review. Image scan done (EXP-4.30): the remaining findings are Debian base packages without
   fixes yet; rebuild when Debian publishes them.
3. An upgrade between two released versions (between two commits it is verified with data, EXP-4.23, EXP-4.30).

## Manual test (about 15 minutes)
1. Deploy with `docs/DEPLOYMENT.md`; create the first admin; sign in.
2. Set up a device with `--project <test folder>`; check `status`.
3. Start `codex` in that folder, enter `/hooks` and trust the A2A entries. Then start Claude Code and Codex there together. Both appear with your name and device; a permission question shows
   **Needs approval**, a finished answer **Your turn**, closing the session **Ended**.
4. Stop the server (`docker compose stop server`), keep working, start it: the missed events arrive once, in order.
5. `a2a.js stop`: after 90 seconds open sessions show **Lost contact**; the agent keeps working. `a2a.js start` recovers.
6. Invite a second person. Choose "Nothing" as your sharing: they no longer see your sessions, you still do.
7. Remove the device; check that your other settings and hooks are unchanged.
