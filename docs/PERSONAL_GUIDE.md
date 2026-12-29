# The A2A dashboard and your history: guide, limits and release notes

A2A keeps your own Claude Code, Codex and Antigravity conversations on your computer, encrypted, and makes its dashboard from
them. Opening A2A opens the dashboard. It needs no server, no Docker and no account, and nothing of it is sent anywhere.

Without the app, the same pages open in a browser. The commands below are for that; they run in the A2A folder as
`node reporter/dist/src/a2a.js …` (shortened to `a2a …`).

## Requirements and compatibility

| | Supported | Notes |
|---|---|---|
| OS | Windows 10/11 | Key protected with DPAPI; notifications use Windows toasts. Other systems: not tested. |
| Node.js | 24.x (tested 24.5) | Uses the built-in `node:sqlite`. |
| Claude Code | CLI 2.x with hooks | Prompts, final messages, activity, approvals. Usage via its OpenTelemetry export. |
| Codex | CLI with hooks (trusted in `/hooks`) | Prompts, final messages, activity. Usage via `[otel]`. The desktop app's hook trust is the owner's step. |
| Antigravity | App 2.33.0 or CLI 1.5.22, or newer | Prompts, model and activity. Token counts with `usage enable` (app 2.39.0 or newer). It gives A2A no replies or permission requests. |
| Browser | Any current Chromium, Firefox or Edge | The page is served on 127.0.0.1 only. |

## Install and quick start

1. Build once: `cd reporter && npm ci && npm run build` (reproducible: `package-lock.json` is committed; `npm ci`
   installs exactly it; no runtime dependencies beyond Node).
2. Connect the agents' hooks if not done yet: `a2a hooks install --claude --codex --user --yes`.
3. `a2a start`, then `a2a personal on` (read what is kept), then `a2a personal on --yes`.
4. `a2a personal open` opens the page. Bookmark nothing: the link holds a per-run key; run `personal open` again
   after A2A restarts.

Optional:
- Notifications: `a2a notify on`, `a2a notify test`, settings in the page's Notifications view or `a2a notify set …`.
- Token usage: `a2a usage status`, then `a2a usage enable` to see the change and `--yes` to apply it. This edits
  the agents' own settings (exporter endpoint only) and is reversible with `a2a usage disable --yes`. For Antigravity it sets
  six environment variables of your Windows account; then close Antigravity completely and open it again.

## What the page offers

Conversations with prompts, final agent messages and timestamped activity; current task and per-turn summaries;
editable names and project labels; search over names, prompts, replies, projects, agents and activity with filters
(agent, project, state, dates, bookmarked) and jump-to-turn; bookmarks; Activity (where time went: working, waiting
for an approval, waiting for you, idle, not recorded; typical and slowest turns; per day, agent, model, project and
session; rules stated on the page); Usage (tokens, cache, cost where the agent reports
it); Notifications settings and history; export; deletion.

### The pages (D-075 to D-081, D-094)

- **Overview**: what needs you, what works, what finished, today's numbers and your calendar. *Pick up again* gives the agent's own resume command.
- **Live agents**: every open agent, grouped by what it needs. The page follows by itself.
- **Parallel activity**: one day, one line per session: when several agents worked at the same time.
- **Projects**: each project across agents, with branches, a timeline, potential overlaps and reports. Give folders their names here.
- **Activity history**: where time went, per day, agent, model, project and session.
- **Devices and connections**: connect agents, turn token usage on or off, GitHub, Slack and other services.
- **Settings**: monitoring, recording, start at sign-in, notifications, lock, delete.
- **GitHub** (from Projects, Devices and connections or Ctrl K): pull requests, issues, commits and CI of repositories you choose, read-only.
- **Library**: what you chose to keep, with categories, tags, search, export and import.
- **Token usage**: tokens, plus *Compare*, *Budgets* and *Recurring failures*. *Replay* is in each conversation.
- **Ctrl K** searches all of it. The bell keeps what A2A told you.
- **Slack, Discord, webhooks** (under the bell): off until you add a destination. Sends the notifications you choose, and a report
  when you press *Send* in it. Other services can check `X-A2A-Signature`: `sha256=` and the HMAC-SHA256, with your key, of the
  `X-A2A-Timestamp` value, a dot and the body.

## Privacy

- Stored only in `~/.a2a/personal/history.db`. Conversation texts, titles, the library, tokens and addresses are encrypted
  (AES-256-GCM) with a key protected by Windows for your user. Not encrypted, but in a folder only your user may open: times,
  tool categories, model names, token counts, and project, branch and repository names.
- Versions up to 0.2.1 encrypted the texts with a fixed key by mistake (D-074). The first start of a newer version repairs
  the history. Delete older copies of `history.db`: they can be read by anyone who has them.
- Conversations are never sent to the A2A server, your team or any other service. What you add under the bell gets only
  notification lines and the reports you send. GitHub is asked only for repositories you choose. No AI summarisation: summaries are rules over what
  was recorded.
- Not recorded: hidden reasoning, intermediate agent messages, tool inputs and outputs, files, transcripts.
  Conversations from before recording was turned on cannot be recovered (A2A does not read transcript files).
- Pausing stops collection; existing history stays until you delete it. Deleting a conversation removes its turns,
  activity, usage, bookmark and search entries.
- Notifications never contain conversation text.

## Security limits (what this does not protect against)

- Anyone who can run programs as your Windows user can read the history (that is what the key protection allows).
- If usage is enabled, a program that can read your agents' settings can send false usage numbers (it cannot read anything).
- The page link carries a per-run key; anyone you give the link to while A2A runs can read your history.
- This code has had internal reviews (`docs/SECURITY_REVIEW_2026-12.md`), not an independent security audit.

## Backup and restore

- Stop A2A (`a2a stop`), copy `~/.a2a/personal/history.db` and keep it on this computer and user: the key does
  not travel. To restore, stop A2A, copy the file back, start A2A.
- `a2a personal open` → Export gives a readable JSON copy (decrypted; handle it as private).

## Upgrade

`git pull`, `npm ci && npm run build` in `reporter/`, `a2a stop`, `a2a start`. The store migrates in place
(schema 1 → 5 so far); copy `history.db` first, as above. A downgrade cannot open a newer store.

## Uninstall

`a2a personal delete --all --yes` (history and its key), `a2a usage disable --yes` if enabled, `a2a notify off`,
then `a2a remove --yes` for hooks and the reporter (see `docs/RELEASE.md`).

## Troubleshooting

| Symptom | Check |
|---|---|
| Page says "locked" | Run `a2a personal open` again (new key per run). |
| "Recording" but nothing appears | `a2a status`; the page's agent line shows when events last arrived; Codex hooks must be trusted in `/hooks`. |
| No usage | `a2a usage status`; the agents send usage only after `usage enable --yes` and a restart of the agent. Close Antigravity completely, and open a new terminal for `agy`. Usage from a time when A2A was not running is lost. |
| No notification | `a2a notify status`, quiet hours, Windows Focus / notification settings for PowerShell. |
| Search misses a word | Search matches whole words only (the index stores hashed words, not text). |

## Release notes (local, unpublished)

- Blocks 1–3: full conversation view; summaries; names and projects.
- Block 4: token usage from the agents' own telemetry (opt-in; plan limits unavailable).
- Block 5: desktop notifications (off by default).
- Block 6: search with filters, bookmarks, jump-to-turn.
- Block 7: activity analytics (no scores).
- Time on the Activity page (D-091): clock time without double counting, slowest turns, filters, unknown time apart.
- Block 8: narrow-screen layout fixes; Block 9: baselines and a test-timing fix; Block 10: review fixes.

## Known issues

- Whole-word search only; no fuzzy or prefix search.
- Sessions recorded before the activity timeline existed show no activity analytics.
- Writes take ~5.5 ms each; fine for hooks, slow for bulk import (none exists).
- The team dashboard was not checked visually in this round (self-signed certificate in the test browser).
- Toasts were shown by PowerShell without error; whether Windows displayed them needs the owner's eyes.
- Not tested on macOS or Linux.

## Release checklist

- [ ] `npm test` in `reporter/` and `npx vitest run` in `dashboard/` pass.
- [ ] Staged diff scanned for personal identifiers and secrets.
- [ ] `history.db` backed up before upgrading a real install.
- [ ] Manual check: page opens, search finds a known word, a turn jump works, Activity and Usage render.
- [ ] `a2a notify test` shows a toast.
- [ ] Owner decisions recorded: usage export, notifications default.
