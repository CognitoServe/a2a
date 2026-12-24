# Multi-provider developer workspace: progress and evidence

Started 2026-12-24. Everything here is built and tested locally only: nothing is pushed, published, or applied to the
owner's server, app, data or agent settings. States: **done**, **in progress**, **not started**, **blocked** (with reason).

| Block | State |
|---|---|
| 1 Antigravity integration | done, except a live session (blocked, below) |
| 2 Daily developer workspace | done; the tray menu itself was not looked at in an installed app |
| 3 Project intelligence | not started |
| 4 GitHub integration | not started |
| 5 Personal knowledge library | not started |
| 6 Resource and performance intelligence | not started |
| 7 Team collaboration | not started |
| 8 External integrations | not started |
| 9 Design consistency | not started |
| 10 Integrated validation | not started |

## Bugs found

| ID | Severity | Bug | State |
|---|---|---|---|
| WE-01 | **Critical** | Personal history was encrypted with 32 zero bytes instead of the person's key, in every version up to 0.2.1: the reporter cleared the key buffer that the store was still using. Anyone who could copy `history.db` could read it. | Fixed (D-074). Existing histories are encrypted again when the new version first opens them. **The owner's installed app still has it until it is updated, and copies made before then (backups) stay readable.** |
| WE-02 | High (test isolation) | On 2026-12-24 the server test `device-command` connected Antigravity in the owner's real `~/.gemini/config/hooks.json`: its environment redirected Claude Code's and Codex's folders, not the new one. For about an hour the file held two A2A groups that pointed to deleted test folders; such a hook prints nothing, records nothing and exits 0. | Fixed: the groups were removed (nothing else was in the file, which did not exist or was empty before), the folder is redirected, and the test fails if any of the person's own agent settings ever name a test folder. |

## Block 1: Antigravity

What A2A supports, by Antigravity's own documentation of its hooks (`docs/hooks`, read 2026-12-24):

| | App | CLI (`agy`) | IDE |
|---|---|---|---|
| Found on the computer, with version | yes | yes | yes |
| Oldest accepted version | 2.33.0 | 1.5.22 | no documented minimum; connected with a note |
| Session start, prompt, tool activity, turn end, failed turn | yes | yes | not tested |
| Model name, prompts (personal history only) | yes | yes | not tested |
| Final reply, token usage, permission requests, session end | **not given to hooks** | **not given to hooks** | **not given to hooks** |

A closed session is noticed only when no Antigravity program runs any more (two scans, one minute apart).

| Check | Result |
|---|---|
| Payloads with every documented field: only allow-listed fields used; paths, transcript path, arguments, results, prompt and conversation ID nowhere on disk while recording is off | pass |
| Real hook processes for a whole conversation: no output, exit code 0, about 200 ms each | pass |
| Two turns under either reading of `invocationNum` | pass |
| Subagent tools counted for the conversation, subagent turns ignored | pass |
| Hooks file: other groups kept, second install changes nothing, removal restores the file, unreadable file left alone, group switched off by the person reported as not connected | pass |
| The command run by `cmd.exe` in three quoting styles, with and without spaces and `&` in the path | pass |
| Prompt, model and tool counts in the encrypted history; none in the server queue | pass |
| An older server refuses the longer heartbeat once, then gets the one it knows | pass |
| **Live session in the Antigravity app** | **blocked**: needs the hooks in the owner's settings or a trusted folder in the owner's running app, and the owner's account and quota. The CLI is not installed here. |

Automated: reporter 660/660, server 424/424 (3 failures of the first run were WE-02), dashboard 97/97.

## Block 2: daily workspace

| Feature | Where |
|---|---|
| Daily briefing, attention overview, recent sessions, activity calendar | *Today*, the viewer's first page |
| Session recovery | *Pick up again*: the agent's own resume command to copy, and a written context |
| Global search and command palette | Ctrl K: pages, actions, projects and conversations in one list |
| Notification centre | the bell: history with what is new, a filter, and the existing settings |
| Tray live monitoring | sessions by agent, project and state in the tray menu; counts in its tooltip |

| Check | Result |
|---|---|
| Order of attention (approval, failure, quiet), only the last two days; counts from midnight only | pass |
| Resume command per agent; an ID that is not a UUID is never kept; the ID is not readable in the file and goes with its conversation | pass |
| Every new route refuses a missing token and, for changes, another origin; only listed scripts are served | pass |
| Tray file: counts, order, ended and long quiet sessions leave, no session reference | pass |
| Upgrade from schemas 1, 2, 5 and 6 | pass |
| Pages at 1360 and 760 px, palette and dialogs, no console errors (Edge, invented data) | pass |
| Desktop shell compiles; tray texts (1 Rust test) | pass |

`reporter/test/live/viewer-preview.ts` serves the viewer with invented data for this kind of check.
