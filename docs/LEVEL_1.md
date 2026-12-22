# Level 1 — Command center

Status: **implemented, 2026-12-22.** Product direction (D-050): A2A is observation-only, permanently. Level 1 adds
discovery, Idle and uncertain states, human-readable activity, recognizable sessions and the command-center
dashboard to Level 0 (`docs/PERSONAL_V1.md`). Decisions D-045 to D-050; evidence EXP-4.31.

## What Level 1 adds

| Block | What | Where |
|---|---|---|
| A Discovery | Claude Code and Codex agent processes counted per device every 60 s (counts only); shown as "Detected but unmonitored" when more run than report | `reporter/src/discovery.ts`, heartbeat `processes`, `GET /v1/devices` (D-048) |
| B States | **Idle** ("Waiting for your first instruction") after a start with no turn; lifecycle, activity, connectivity, coverage and availability shown separately | `server/src/state.ts` (D-046) |
| C Activity | Category per tool and permission event: read, search, edit, create, command, web, delegate, other; timeline rows such as "Started editing files" | `reporter/src/providers/activity.ts`, `events.activity` (D-045) |
| D Identity | Owner-given session names (up to 60 characters); titles fall back to folder label, then provider and short reference; filters by provider, status, project, device and person | `POST /v1/sessions/:ref/name`, `session_names` (D-047) |
| E Dashboard | Overview, Live agents, Activity history, Devices and connections, Settings; grouped live view; defined counters; system health in the sidebar | `dashboard/src/components/Views.tsx`, `views.ts` (D-049) |
| F Team | Level 1 fields are the owner's only; teammates see nothing new at any sharing level | `server/src/sessions.ts`, `app.ts` (D-047) |

## Privacy boundary

Level 1 never collects or persists prompts, responses, transcripts, commands, tool arguments or outputs, file
contents, filesystem paths, secrets or provider payloads. New data, all derived on the device:

- **Activity category:** one of eight fixed words, mapped in the hook process from the tool name; the tool name is
  discarded there and only the category crosses the local IPC to the reporter (an MCP tool `mcp__server__tool`
  becomes `other`).
- **Process counts:** two integers 0–64 per device, from one PowerShell query; executable paths are compared inside
  that PowerShell process and never reach the reporter.
- **Session name:** typed by the owner in the dashboard; stored on the server, owner-only, purged with the session.

No command line, window title, process ID, user name or process memory is read.

## Provider compatibility

| Capability | Claude Code CLI | Claude Code desktop app | Codex CLI | Codex desktop app / IDE |
|---|---|---|---|---|
| Lifecycle events (start, turn, tools, permission, end) | Yes (hooks) | Yes (same hooks) | Yes (hooks; trust with `/hooks` once) | Not verified |
| Idle after start | Yes | Yes (same hooks; not re-run) | Expected when `SessionStart` arrives before the first prompt (not verified live) | — |
| Activity categories | Yes (`tool_name`) | Yes | Yes for tools whose name is in the table (shell, apply_patch, web_search); others are `other` | — |
| Process counts | `claude.exe` (native install) | Its sessions run as `claude.exe` and are counted; the app itself is not | `codex.exe` | The app (`WindowsApps`) is not counted; its agent process is, if it runs as `codex.exe` |
| Not supported | Claude Code run through `node.exe` (npm install) is not counted | — | — | — |

Discovery is Windows-only; other platforms send no counts and the dashboard says counts are unavailable. Run one
reporter per computer: two reporters on one computer both count the same processes.

Live status of each row (EXP-4.31): Claude Code CLI verified in real sessions; Codex blocked by the account's usage
limit during validation (unit-tested mapping only); the Claude Code desktop app uses the same hooks and was verified
for Level 0, not re-run for Level 1.

## Manual testing

1. Build: `npm run build` in `reporter/`, `server/` and `dashboard/`.
2. Start a throwaway stack: `node server/dist/server/scripts/dev-stack.js`, then open the printed dashboard address.
3. Start `claude --settings <printed settings file>` and leave it without a prompt: Live agents → "Idle or awaiting
   input" shows it as Idle, "Waiting for your first instruction".
4. Ask it to read a file, then to edit one: the card says "Reading files" / "Editing files" while each tool runs;
   the timeline shows "Started reading files", "Finished editing files" and so on.
5. Open the session's details, choose **Name it**, enter a name: the card title changes; teammates never see it.
6. Start a second `claude` without `--settings` (no hooks): within about a minute "Detected but unmonitored" shows
   one more Claude Code process on this device.
7. Stop the stack's reporter (or the server): within 90 s the session moves to "Disconnected or uncertain" (Lost
   contact), never to Ended; restarting restores it.

## Acceptance evidence

See EXP-4.31 in `docs/EXPERIMENTS.md` (automated suites and the real-session scenarios, with blocked ones marked).

## Next levels

- **Level 2 — individual detailed transparency:** opt-in, individual-only prompts, responses, task context and
  searchable history. Not started; requires its own privacy and architecture review (storage location, encryption,
  retention, redaction tests, no teammate visibility by default) before any design is approved.
- **Team expansion:** SSO, shared workspaces and authorized read-only teammate observability, after individual mode
  is complete. Nothing in any level lets anyone send prompts to, approve for, control or stop another person's agent.

## Upgrading a running deployment

Level 1 needs the new server image (database migration 0010, engine version 3) and a restarted reporter. Follow
"Upgrade and rollback" in `docs/DEPLOYMENT.md` (backup first; a newer database is refused by an older server, so
rolling back means restoring that backup). Then restart each device's reporter with `node a2a.js stop` and
`node a2a.js start`, so it sends categories and process counts. Until then the dashboard shows no categories and
"process count not available". The upgrade of a deployment with Level 1 data was not run in this validation.

## Stabilization (EXP-4.32)

- A Claude Code session whose window is killed now ends with "Agent process exited (no end reported)" once the
  reporter sees its process gone (D-051). Codex sessions closed that way still stay open until their reporter restarts
  and nothing more arrives; the Devices view then shows more monitored sessions than running processes and says why.
- Background Claude Code hooks have 8 s instead of 2 s, so a busy start no longer loses `SessionStart`.
- Team controls moved to Settings; the header shows only the signed-in person (D-052).
