# Multi-provider developer workspace: progress and evidence

Started 2026-12-24. Built and tested locally; applied to the owner's server and app as 0.2.2 on 2026-12-25, with their
approval. Nothing is pushed or published, and no agent settings were changed. The illustrated report, item by item:
`A2A_0.2.2_Development_Report.pdf` (made by `evidence/build-report.py`). States: **done**, **in progress**, **not started**, **blocked** (with reason).

| Block | State |
|---|---|
| 1 Antigravity integration | done; tested with live conversations (EXP-4.57, EXP-4.58); failed commands are not told to hooks |
| 2 Daily developer workspace | done; the tray menu itself was not looked at in an installed app |
| 3 Project intelligence | done |
| 4 GitHub integration | done; a private repository with a real token was not tested (needs the owner's token) |
| 5 Personal knowledge library | done |
| 6 Resource and performance intelligence | done |
| 7 Team collaboration | done |
| 8 External integrations | done; not tested with real Slack or Discord accounts (needs the owner's) |
| 9 Design consistency | done |
| 10 Integrated validation | done; what could not be tested is listed below |

## Bugs found

| ID | Severity | Bug | State |
|---|---|---|---|
| WE-01 | **Critical** | Personal history was encrypted with 32 zero bytes instead of the person's key, in every version up to 0.2.1: the reporter cleared the key buffer that the store was still using. Anyone who could copy `history.db` could read it. | Fixed (D-074). Existing histories are encrypted again when the new version first opens them. The owner's app was updated and repaired on 2026-12-25. Seven older history copies were deleted at their request; the backup made just before the update can still be read with the zero key. |
| WE-02 | High (test isolation) | On 2026-12-24 the server test `device-command` connected Antigravity in the owner's real `~/.gemini/config/hooks.json`: its environment redirected Claude Code's and Codex's folders, not the new one. For about an hour the file held two A2A groups that pointed to deleted test folders; such a hook prints nothing, records nothing and exits 0. | Fixed: the file held only those groups and was moved away (whether an empty one existed before is not known), the folder is redirected, and the test fails if any of the person's own agent settings ever name a test folder. |
| WE-03 | Medium (wording) | The viewer's banner said that the observed activity is encrypted too. Conversation texts are; times, tool categories, model, project and branch names are not. They are in a folder only the person's Windows account may open. | Fixed: the banner and the guide say what is encrypted and what is not. |
| WE-04 | Low (accessibility) | Table rows that open a conversation could be used with the mouse only. | Fixed: the first cell is a button. |
| WE-05 | Low | Below 900 px the open page could be scrolled out of the navigation, and the search button read only "Ctrl K". | Fixed. |
| WE-06 | Low | The desktop app's own window still had the look from before the redesign. | Fixed: same tokens, checked by a test. |
| WE-07 | Test only | Workspace tests failed before noon (they used times in the future, which the store refuses) and then hung; about 1 server run in 200 failed because a random hexadecimal password contained the login "ada". | Fixed. |
| WE-08 | Medium | Live Antigravity: a message sent while the agent was still working was recorded with the previous message's text, or not at all when Antigravity took it into the running turn (EXP-4.58). | Fixed (D-082) and checked live beside the installed version; installed with 0.2.3 on 2026-12-25. What 0.2.2 recorded wrongly on 2026-12-25 stays as it is. |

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

Automated, whole reporter suite for this block: 713/713.

## Block 3: projects

| Check | Result |
|---|---|
| A folder name is refused without the explicit agreement, for relative, network and missing folders, and with slashes | pass |
| Overlap: same project and time yes; other project, other branch, or hours apart no; always worded as potential | pass |
| Report without names has no session title or agent text; day and week limits; one project | pass |
| Project list, one project, folders and report dialog seen in the browser | pass |

## Block 4: GitHub

| Check | Result |
|---|---|
| Classic tokens, other text and header injection refused before any request | pass |
| Token absent from every answer and unreadable in the database file | pass |
| Only GET, only `api.github.com`, no redirect followed, one request function in the source | pass |
| Items with foreign links or missing fields are dropped; e-mail addresses and commit bodies are never kept | pass |
| No permission, not found, hourly limit, offline: each told apart; known data stays | pass |
| Associations: branch, number and time rules; confirmed only by the person; dismissed ones do not return | pass |
| Live, without an account, against GitHub's sample repository (EXP-4.55) | pass |
| **Private repository with a real token** | **not tested**: needs a token of the owner |

Blocks 3 and 4 together, whole reporter suite: 721/721.

## Block 5: library

| Check | Result |
|---|---|
| Save, change, bookmark, filter, search, delete; limits and wrong input explained | pass |
| Title, text, tags and project unreadable in the database file | pass |
| Export and import again adds nothing twice; broken items counted, not stored | pass |
| Stays when all history is deleted in the viewer | pass |
| Every changing route refuses another origin | pass |

## Block 6: resources

| Check | Result |
|---|---|
| Unreported numbers stay unknown in comparisons, budgets and trends | pass |
| Averages use measured sessions only; Antigravity's models are listed without tokens | pass |
| Budget at 80% and reached: one alert each per period; unmeasurable budgets refused with the reason | pass |
| Recurring failures need three in two sessions | pass |
| Report compares with the period before and names models | pass |
| Compare, budgets, failures and replay seen in the browser | pass |

Blocks 3 to 6 together, whole reporter suite in five parallel parts: 727 passed, 1 failed. The failure was the timing
test "serves no request before protection is verified (F2)" (a connection closed after 10.8 s, limit 9 s) while server
builds ran beside it; alone it passed twice. It has failed under load before (EXP-4.46), so it is recorded as load, not as fixed.

## Block 7: team

| Check | Result |
|---|---|
| Another workspace's member gets 404 on every read and change; row-level security on the new table | pass |
| A handoff to one person is invisible to everyone else, owners included, in lists, feed, standup and history | pass |
| Sessions, overlaps and projects follow each person's existing sharing choice | pass |
| Usage appears only after the person turns it on, and goes when they turn it off | pass |
| Nothing is stored without the confirmation field; control and direction characters, long text and unknown fields refused | pass |
| The form holds back texts that look like credentials; shows the exact text and readers before sending | pass |
| Text of others is shown as text; Markdown export escapes it | pass |
| All seven pages, form and settings at 1360 px, activity at 420 px, no console errors besides the 401 before signing in | pass |

Automated: server 434/434 (two tests first still expected 13 migrations), dashboard 108/108.

`server/test/live/team-preview.ts` serves the dashboard with an invented workspace for this kind of check.

## Block 8: Slack, Discord, webhooks

| Check | Result |
|---|---|
| Look-alike hosts, HTTP, other ports, user names, number addresses in four spellings, local names refused; the refusal does not repeat the address | pass |
| Private, link-local, metadata, mapped and tunnel addresses recognized; a name that leads to this computer is refused when connecting | pass |
| Real HTTPS connection: unknown certificate refused, redirect not followed, long answer not read | pass |
| Address unreadable in the database file and absent from every answer | pass |
| No project name unless allowed; Slack and Discord mentions made harmless; report never with session names | pass |
| Four tries at most, in order; 400 not repeated; 404 pauses; long waits dropped; stops when removed or closed | pass |
| Off, quiet hours and agent choices respected | pass |
| Pages at 1360 and 420 px | pass |
| **Real Slack and Discord channels** | **not tested**: needs the owner's accounts |

Whole reporter suite: 740 passed, 1 failed: the new retry test waited a fixed 80 ms and the computer was busy. It now waits for the
result; it passed three times at once, and in the final run (Block 10).

## Block 9: design

Changed: open tabs are marked by a line only, bookmarks and budget bars no longer use state colours, days instead of midnight times
for periods, no Markdown signs in library previews, a report says before sending that it names projects, WE-03 to WE-05.

| Check | Result |
|---|---|
| 12 viewer pages at 1360 px and at 420 px, and 11 without history: no control without a name, nothing wider than the page, no console error | pass |
| Text on every surface it is used on: lowest contrast 4.7:1 (WCAG AA asks for 4.5:1) | pass |
| Viewer and dashboard use the same values (`tokens.test.ts`) | pass |
| Every new page and dialog looked at | pass |

Screenshots, all with invented people, projects and conversations: `screenshots/viewer-*.png`, `screenshots/team-*.png`.

## Block 10: everything together (2026-12-25)

| Suite | Result |
|---|---|
| Reporter | 741/741 |
| Server | 434/434 (nine were cancelled in the first run by WE-07; that part was run again after the fix) |
| Dashboard, type checks | 108/108, clean |
| Desktop shell | 1/1 |
| Known vulnerabilities in dependencies (`npm audit`, three packages) | 0; no dependency was added |

| Area | What was done | Result |
|---|---|---|
| Three agents, alone and at once | `integrated-live.ts`: real hook processes, reporter, server and database; documented payloads | 17/17, `evidence/integrated-results.txt` |
| Real agents | Claude Code 2.1.168 and Codex 0.179.0 at the same time, one short turn each (`evidence/real-agents.mjs`) | 8/8, `evidence/real-agents-results.txt`: prompts and answers recorded, agents unaffected, their settings unchanged |
| Projects, search, comparison, report | in the same integrated run | pass |
| Offline | server gone, reporter restarted, server back: 60 of 60 events, none twice | pass |
| Upgrade of data | the reporter of 0.2.1 writes, the current one opens; server database from migration 12 to 14 | 9/9, `evidence/upgrade-results.txt` |
| Upgrade of the app | real installer 0.2.0 to a test build (called 0.2.2) of the current code, uninstall, reinstall, deletion of data; own test identity. Run before the new look of the app window (WE-06), which changes only its style sheet and page | 20/20, `evidence/installer-upgrade-results.txt` |
| Accounts, workspaces, isolation, revocation | the real app and two people in separate browsers, TLS server; run again with the new look, before one label's layout was corrected (that was looked at in a browser) | 51/51, `evidence/desktop-e2e-results.txt` |
| Privacy | server database, files and logs searched for prompts, answers, paths, tool data, session IDs, secrets | none found; what the history file keeps readable is WE-03 |
| Speed | 200 conversations, 2,000 turns, 12,000 events, measured three times. Twice: pages up to 122 ms, search up to 500 ms, saving a prompt 4.4 ms (median), no slower as the history grows. Once, about four times slower throughout: pages up to 517 ms, search 1.3 s, saving a prompt 4.9 ms and 7.1 ms at the end; cause not found. A hook process (up to six at once): median 158, 279 and 311 ms in three runs, longest 484 ms | usable; `evidence/performance-results.txt` |

**Security review of all changes since 0.2.1** (by the author, not an independent audit): outgoing requests exist in three places
only (server, GitHub, destinations), all with certificate checks; no HTML is built from text; SQL is assembled from fixed names
only; every changing route needs token and origin or session; new tables have row-level security. Found and fixed: WE-01, WE-02, WE-03.
Open: none known in security. One wrong text, found for the report: `a2a status` says that an agent without hooks reports "only in
folders set up with --project", also when it is not connected at all. A report sent to a destination names its projects; the page says so before sending.

### Not tested

| What | Why |
|---|---|
| Antigravity IDE and CLI | only the app was used in the live tests |
| A private GitHub repository | needs a token of the owner |
| Real Slack and Discord channels | need the owner's accounts |
| The tray menu by eye | its texts and data are tested; the menu needs mouse control of the desktop |
| Codex using a tool in the real run | `codex exec` refuses tools that need an approval; not bypassed |
| A second, clean computer; Linux; macOS | not available |

**Public launch: not ready.** The software passes its tests, but hosting, domain, mail, sign-in clients, code signing, publisher name, privacy
notice and an independent security review are still open. The owner's own installation was updated to 0.2.2 on 2026-12-25, and the app to 0.2.3 the same day (WE-08); WE-01 is repaired
there; the one backup made just before the update still opens with the zero key.
