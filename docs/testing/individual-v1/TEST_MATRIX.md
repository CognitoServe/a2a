# A2A individual V1 — acceptance test matrix (2026-12-24)

Build: `main` after `716d203` plus this test run's fixes (reporter 0.1.0, Claude Code 2.1.168, Codex 0.179.0).
Status: PASS, FAIL (open defect), FIXED (failed, fixed and re-tested in this run, counted as pass), BLOCKED, N/A.
Methods: **L** live (real agent, real reporter or real deployment) · **S** synthetic data in an isolated viewer or
store · **A** automated test · **C** code review. Evidence paths are under this folder; `private/` screenshots
show real deployment metadata and are gitignored.

## Monitoring and connection (MON)
| ID | Feature | Criterion | Method | Expected | Actual | Status | Evidence | Bug |
|---|---|---|---|---|---|---|---|---|
| MON-01 | Claude Code discovery | Hooks installed and events arrive | L | 9/9 hooks, new events | 9/9; last event updated by the test sessions | PASS | TEST_REPORT §3 | |
| MON-02 | Codex discovery | Codex sessions report | L | hook events from `codex exec` | Agent answered twice (scratch folder, repo); no hook event (last 2026-12-23 18:59 UTC) | BLOCKED | TEST_REPORT §3 | |
| MON-03 | Agent detected before first prompt | Process counted with no prompt | L+A | counted | Overview "Detected agents 3" (process discovery); idle-before-prompt state in dashboard tests | PASS | private/DN01 | |
| MON-04 | Working state | Shown while a tool runs | L | Working | Live agents: "Working · Running a terminal command" | PASS | private/DN2x-live-agents-390 | |
| MON-05 | Waiting for input | Shown after a turn ends | L | Your turn | "Finished responding; waiting for you" | PASS | private/DN01 | |
| MON-06 | Waiting for approval | Shown on permission request | A+S | Needs approval | Unit tests and synthetic notifier pass; `claude -p` cannot raise an interactive approval | BLOCKED | — | |
| MON-07 | Observed failure | Tool failure observed | L | tool_use_failure in timeline | QUOKKAFAIL9 session: tool_use_failure:command | PASS | evidence/live-claude-code.json | |
| MON-08 | Session completion | Ended state | L | session_end, Ended | All 4 test sessions Ended | PASS | evidence/live-claude-code.json | |
| MON-09 | Concurrent sessions | Two at once stay separate | L | separate sessions | 2 pairs run in parallel; each word in exactly one conversation | PASS | evidence/live-claude-code.json | |
| MON-10 | Resumed session | `--resume` joins the session | L | same conversation, turn 2 | Turn 2 in the same conversation; server got 4 session_start | PASS | evidence/live-claude-code.json | |
| MON-11 | Reporter connectivity | Status reflects delivery | L | failing while server down, working after | "failing (4 attempts…)", then "working" | PASS | TEST_REPORT §11 | |
| MON-12 | Last event timestamps | Accurate per provider | L | CC recent, Codex stale | CC 04:27 UTC after tests; Codex 18:59 (correctly stale) | PASS | TEST_REPORT §3 | |
| MON-13 | Device enrollment UI | Page renders, no overflow | L | renders | Devices and connections renders at 4 widths; code creation not exercised | PASS | private/DN05 | |
| MON-14 | Troubleshooting text | Shown where needed | L | hints | `a2a status` lost-event and Codex trust hints; viewer header hint | PASS | V01 | |

## Personal history (HIS)
| ID | Feature | Criterion | Method | Expected | Actual | Status | Evidence | Bug |
|---|---|---|---|---|---|---|---|---|
| HIS-01 | Exact prompts | Stored verbatim | L | identical | identical for 5 prompts | PASS | evidence/live-claude-code.json | |
| HIS-02 | Final responses | Final message stored | L | identical | identical, incl. Markdown | PASS | evidence/live-claude-code.json | |
| HIS-03 | Order | Chronological | L | ordered | timeline ordered = true for all | PASS | evidence/live-claude-code.json | |
| HIS-04 | Multiple turns | Turns 1..n | L | 2 turns | 2 turns, both final | PASS | evidence/live-claude-code.json | |
| HIS-05 | Concurrent isolation | No cross-talk | L | 1 match per word | 1 match each | PASS | evidence/live-claude-code.json | |
| HIS-06 | Activity timeline | Events per turn | L+S | start→prompt→tools→stop→end | as expected | PASS | V03 | |
| HIS-07 | Timestamps | Prompt/response times | L | plausible, ordered | prompt < response for every turn | PASS | evidence/live-claude-code.json | |
| HIS-08 | Failed and interrupted turns | Shown as such | L+S | failed / quiet | tool failure live; turn failure and quiet (no final message) synthetic | PASS | V04, V06 | |
| HIS-09 | Markdown | Rendered safely | L+S | headings, lists, quotes | rendered; tables shown as preformatted text | PASS | V02 | BUG-08 |
| HIS-10 | Code blocks | Monospace, scrollable | S | code block | rendered, horizontal scroll on phones | PASS | V02, V21-390 | |
| HIS-11 | Long responses | Wrap, no overflow | S | no overflow | 60 paragraphs, no overflow | PASS | V04 | |
| HIS-12 | Pagination | Earlier turns on request | S | 30 + "Load earlier" | 30 shown, button present | PASS | V05 | |
| HIS-13 | Persistence after restart | Survives reporter restart | L | still there | conversation and custom name kept | PASS | TEST_REPORT §4 | |
| HIS-14 | Pause and resume | Nothing recorded while paused | L | 0 matches | 0 matches; resumed; settings restored | PASS | TEST_REPORT §4 | |
| HIS-15 | Session deletion | Gone from list and search | L | 0 matches | DELETE 200 ×4, 0 matches | PASS | evidence/live-deletion.txt | |
| HIS-16 | Dashboard → viewer | Safe handoff | L | no token in dashboard | Personal page gives the local command; no token passes the server | PASS | private/DN04 | |

## Task summary and naming (SUM)
| ID | Feature | Criterion | Method | Expected | Actual | Status | Evidence | Bug |
|---|---|---|---|---|---|---|---|---|
| SUM-01 | Current task | Objective shown | L+S | objective | summary has objective, latest_instruction | PASS | V02 | |
| SUM-02 | Original vs latest instruction | Both shown | S+A | both | shown; instruction_changed in tests | PASS | V02 | |
| SUM-03 | Observed activity | Counts from events | L+S | counts | "1 read, 1 search, 1 edit, 2 command…" | PASS | V02 | |
| SUM-04 | Agent claims | Labelled unverified | S | label | "A2A did not verify them"; "Says tests passed (not verified by A2A)" | PASS | V02 | |
| SUM-05 | Reported failures | Problems listed | S | listed | "Mentions a problem" (keyword heuristic) | PASS | V02 | |
| SUM-06 | Attention indicators | Clear, not duplicated | S | one label | label repeated twice in list | FIXED | V01 | BUG-02 |
| SUM-07 | Changed objectives | Flagged | A | flag | unit tests pass | PASS | personal-summary tests | |
| SUM-08 | Automatic titles | From first prompt | L | title | "Reply with exactly the single word ZEBRAQUILL7…" | PASS | evidence/live-claude-code.json | |
| SUM-09 | Manual rename | Saved | L+S | new name ✎ | saved | PASS | T02 | |
| SUM-10 | Reset name | Back to automatic | S | automatic title | restored | PASS | T03 | |
| SUM-11 | Project labels | Set and reset | L+S | label shown | "release-notes" then removed | PASS | T02, T03 | |
| SUM-12 | Persistence | After restart | L | kept | custom name kept after restart | PASS | TEST_REPORT §4 | |

## Usage intelligence (USE)
| ID | Feature | Criterion | Method | Expected | Actual | Status | Evidence | Bug |
|---|---|---|---|---|---|---|---|---|
| USE-01 | Accepted fields | Counts, model, ids only | C+A | identity dropped | parser keeps counts, model, session/request ids, cost; drops email/account/org | PASS | TEST_REPORT §6 | |
| USE-02 | Exporter destination | 127.0.0.1:8797 | C | local only | endpoint is 127.0.0.1; receiver binds 127.0.0.1 | PASS | TEST_REPORT §6 | |
| USE-03 | No content transmitted | Prompts not exported | C | prompt logging off | Claude prompt logging stays off; Codex `log_user_prompt = false` | PASS | TEST_REPORT §6 | |
| USE-04 | Provider accounting | Codex input − cached | A | correct | unit tests pass | PASS | personal-usage tests | |
| USE-05 | Input/output/cache | Summed correctly | S+A | sums | independent sums in tests; synthetic report consistent | PASS | V13 | |
| USE-06 | Duplicates | Same request once | A | once | 'duplicate' returned | PASS | personal-usage tests | |
| USE-07 | Per session/project/provider/model | Breakdowns | S | tables | shown | PASS | V13 | |
| USE-08 | Daily and weekly | Charts | S | 30 days, 12 weeks | shown; charts drew at fixed width | FIXED | V13 | BUG-03 |
| USE-09 | Cost estimate | Claude estimate only | S | labelled estimate; Codex none | as expected | PASS | V13 | |
| USE-10 | Missing data | Counted, not zeroed | A | missing counted | tests pass | PASS | personal-usage tests | |
| USE-11 | Deletion | With conversation | A | removed | tests pass | PASS | personal-usage tests | |
| USE-12 | Live telemetry | Real agent export | L | records | not enabled (needs owner approval to edit agent settings) | BLOCKED | — | |
| USE-13 | Receiver abuse | Fabricated exports harmless | S | no effect on history | before: 49 fake conversations, real one evicted, 4.46 T fake tokens; after: none | FIXED | evidence/usage-abuse-*.json | BUG-01 |
| USE-14 | Receiver exhaustion | Bounded | S | bounded | 80,000 records in 15 s, store 76 KB after fix; 64-connection cap | FIXED | evidence/usage-abuse-after.json | BUG-01 |

## Notifications (NOT)
| ID | Feature | Criterion | Method | Expected | Actual | Status | Evidence | Bug |
|---|---|---|---|---|---|---|---|---|
| NOT-01 | On/off | Settings respected | A+S | respected | tests pass; settings page | PASS | V14 | |
| NOT-02 | Completion | Notified | S+A | entry | "finished its turn" | PASS | V14 | |
| NOT-03 | Approval | Notified | S+A | entry | "waiting for your approval" | PASS | V14 | |
| NOT-04 | Failure | Turn failure and 3 in a row | S+A | entry | turn failure yes; "3 in a row" never fired with real event order | FIXED | V14 | BUG-05 |
| NOT-05 | Inactivity | After a quiet period | A | entry | tests pass | PASS | notify tests | |
| NOT-06 | Duplicates, cooldown, quiet hours | Suppressed or logged | A | as set | tests pass | PASS | notify tests | |
| NOT-07 | Preferences and history UI | Editable, listed | S | page | shown | PASS | V14 | |
| NOT-08 | Privacy | No conversation text | S+C | agent + event + label only | as expected | PASS | V14 | |
| NOT-09 | Windows displays toast | Visible on screen | L | toast visible | command says "shown"; 5 screen captures show no toast | BLOCKED | private/N0* | |
| NOT-10 | Preferences restored | Unchanged | L | unchanged | settings file never created; `notify test` only | PASS | — | |

## Search (SRCH)
| ID | Feature | Criterion | Method | Expected | Actual | Status | Evidence | Bug |
|---|---|---|---|---|---|---|---|---|
| SRCH-01 | By prompt | Found | L | 1 | 1 | PASS | evidence/live-claude-code.json | |
| SRCH-02 | By response | Found | L | 1 | MARMOTRESUME5 (response) found | PASS | evidence/live-claude-code.json | |
| SRCH-03 | By title | Found | S | matched name | "Matched: …, name" | PASS | V07 | |
| SRCH-04 | By project, provider | Filters | S+A | filtered | provider=codex → 2 conversations | PASS | V10 | |
| SRCH-05 | Activity, date, state filters | Filters | A | filtered | tests pass | PASS | personal-search tests | |
| SRCH-06 | Bookmarks | Filter | S | 1 | 1 (★) | PASS | V11 | |
| SRCH-07 | Highlighting | Marks | S | marks | 3 `<mark>` | PASS | V07 | |
| SRCH-08 | Jump to turn | Scrolls to turn | S | turn visible | from result and from link `#session…&turn=3` | PASS | V08, V16 | |
| SRCH-09 | Empty results | Explained | S | message | whole-word explanation shown | PASS | V09 | |
| SRCH-10 | Whole-word limit | Documented | S+C | documented | in empty message and guide | PASS | V09 | |
| SRCH-11 | Deleted disappear | Not found | L | 0 | 0 | PASS | evidence/live-deletion.txt | |

## Activity analytics (ACT)
| ID | Feature | Criterion | Method | Expected (hand-computed) | Actual | Status | Evidence | Bug |
|---|---|---|---|---|---|---|---|---|
| ACT-01 | Duration and active time | Correct | S | 70 turns × 65 s ≈ 1.3 h | 1.3 h | PASS | V12 | |
| ACT-02 | Waiting for you | Correct | S | 69 × 20 s = 23 min (+ others) | 23 min (session), 24 min total | PASS | V12 | |
| ACT-03 | Waiting for approval | Correct | S | 50 s ≈ 1 min | 1 min | PASS | V12 | |
| ACT-04 | Tool categories | Counts | S | 82 runs | 82 (edit 72, command 5, read 3, search 2) | PASS | V12 | |
| ACT-05 | Failures | Counts and runs of 3+ | S+A | 3 tool, 1 turn, 1 run | run counted 0 | FIXED | V12 | BUG-05 |
| ACT-06 | Mid-turn prompts, inactivity note | Correct | A | tests | pass | PASS | activity tests | |
| ACT-07 | Daily activity | Every day on the axis | S | 7 days | quiet days omitted, axis not time | FIXED | V12 | BUG-06 |
| ACT-08 | Project and session comparison | Tables | S | 3 projects, 5 sessions | as expected | PASS | V12 | |
| ACT-09 | Not productivity | Disclaimer | S | stated | "Time is not work done" | PASS | V12 | |

## Visual and usability (UX)
| ID | Feature | Criterion | Method | Expected | Actual | Status | Evidence | Bug |
|---|---|---|---|---|---|---|---|---|
| UX-01 | Viewer at 1920/1366/768/390 | No overflow, readable | S | no overflow | none on list, conversation, activity, usage | PASS | V20–V23 | |
| UX-02 | Dashboard at 1920/1366 | No overflow | L | none | none | PASS | private/DN* | |
| UX-03 | Dashboard at 768/390 | Usable | L | usable | fixed 960 px minimum cut content off | FIXED | private/D2x vs DN2x | BUG-07 |
| UX-04 | Console errors | None | S+L | none | favicon 404 on every load (viewer, dashboard) | FIXED | logs | BUG-04 |
| UX-05 | Loading, empty, error states | Present | S | present | Loading…, empty search, locked page | PASS | V09, V30, V31 | |
| UX-06 | Keyboard | Reachable controls | S+L | focusable | list items focusable with Enter; dashboard 0 unlabeled buttons | PASS | logs | |
| UX-07 | Colour contrast | Measured | — | ratio check | not measured instrumentally | BLOCKED | — | |

## Reliability and recovery (REL)
| ID | Feature | Criterion | Method | Expected | Actual | Status | Evidence | Bug |
|---|---|---|---|---|---|---|---|---|
| REL-01 | Reporter restart | Data and service back | L | running, data kept | running in 4 s; history kept | PASS | TEST_REPORT §11 | |
| REL-02 | Server restart (image rebuild) | Healthy, nothing lost | L | healthy | healthy in 12 s; 0 queued | PASS | TEST_REPORT §11 | |
| REL-03 | Network loss and buffering | Queue then replay | L | queued, drained | 4–6 queued, 0 within 9 s of restart | PASS | TEST_REPORT §11 | |
| REL-04 | Duplicate prevention | No duplicate events | L | 0 | 0 duplicate event_ids | PASS | TEST_REPORT §11 | |
| REL-05 | Agent exit, missing end events | Shown honestly | A+S | exit / quiet | tests pass; quiet state synthetic | PASS | V06 | |
| REL-06 | Migration | v1→v5 | A | migrates | tests pass (real migration done in Block 6) | PASS | personal tests | |
| REL-07 | Backup | Before changes | L | copies | history, settings and pg_dump copied | PASS | TEST_REPORT §1 | |
| REL-08 | Restore | Restore works | — | restored | not run against real data | BLOCKED | — | |
| REL-09 | Retention | Old data purged | A | purged | tests pass | PASS | personal tests | |
| REL-10 | Corruption | Refused, not overwritten | S | refused | garbage file refused and kept; wrong key refused | PASS | TEST_REPORT §11 | |
| REL-11 | Startup race (F2) | Stable | A | passes | passes in full suite | PASS | TEST_REPORT §14 | |
| REL-12 | Install and uninstall | Works live | A | works | automated only; live uninstall would change real agent settings | BLOCKED | — | |

## Security and privacy (SEC)
| ID | Feature | Criterion | Method | Expected | Actual | Status | Evidence | Bug |
|---|---|---|---|---|---|---|---|---|
| SEC-01 | Viewer without or with wrong token | Refused | S | 401 | 401, 401, query token 401 | PASS | evidence/security-probe.json | |
| SEC-02 | Token rotation | New token each start | C+A | random per start | `randomBytes(32)` at each open | PASS | TEST_REPORT §12 | |
| SEC-03 | Origin / Host | Refused | S+L | 403 / 421 | 403 foreign Origin (also seen live), 421 foreign Host | PASS | evidence/security-probe.json | |
| SEC-04 | Team and cross-user isolation | Enforced | A | tests | server suite | PASS | TEST_REPORT §14 | |
| SEC-05 | Malicious Markdown / XSS | Inert | S | no script | 0 scripts, 0 js links, 0 handlers; shown as text | PASS | V02 | |
| SEC-06 | Oversized requests | Refused | S | refused | 1 MB rename reset; 9 MB usage 413 (tests) | PASS | evidence/security-probe.json | |
| SEC-07 | Usage receiver abuse | Harmless | S | no effect | fixed | FIXED | evidence/usage-abuse-*.json | BUG-01 |
| SEC-08 | Encryption and search index | No plaintext | L | 0 matches | 0 matches of test words in history.db | PASS | TEST_REPORT §12 | |
| SEC-09 | Nothing private on server | 0 matches | L | 0 | 0 in pg_dump, server log, db log, reporter queue | PASS | TEST_REPORT §12 | |
| SEC-10 | Export | Token required | C+S | 401 without token | every /api/ path needs the token | PASS | evidence/security-probe.json | |
| SEC-11 | Diagnostic logs | No content | L | 0 | 0 matches in ~/.a2a outside personal/ | PASS | TEST_REPORT §12 | |
| SEC-12 | Dependencies | No known vulnerabilities | A | 0 | 0 in reporter, server, dashboard | PASS | TEST_REPORT §14 | |

## Performance (PERF)
| ID | Feature | Criterion | Method | Expected | Actual | Status | Evidence | Bug |
|---|---|---|---|---|---|---|---|---|
| PERF-01 | Reporter at rest | ≤ baseline | L | ≤ 3% CPU, ≤ 115 MB | 0.1% CPU, 108 MB, 293 handles | PASS | TEST_REPORT §13 | |
| PERF-02 | Hook latency | ≤ baseline | — | p95 ≤ 150 ms | not re-measured (baseline p95 132 ms) | BLOCKED | EXP-4.46 | |
| PERF-03 | Abuse load | Bounded | S | fast refusal | 80,000 records in 14.6 s (was 937 s and evicting) | PASS | evidence/usage-abuse-after.json | |
| PERF-04 | Store growth | Small | L | MB scale | real history 1.4 MB | PASS | TEST_REPORT §13 | |
| PERF-05 | Large-history queries | ≤ baseline | — | baseline | not re-measured (EXP-4.46) | BLOCKED | EXP-4.46 | |

## Automated (AUTO)
| ID | Suite | Command | Status | Evidence |
|---|---|---|---|---|
| AUTO-01 | Reporter | `node --test --test-concurrency=1 dist/test/*.test.js` | PASS 684/684 (22.8 min) | TEST_REPORT §14 |
| AUTO-02 | Server | `node --test --test-concurrency=1 "dist/server/test/**/*.test.js"` | FAIL 391/393 (load timeouts, BUG-10; no test failed in two of four runs) | TEST_REPORT §14 |
| AUTO-03 | Dashboard | `npx vitest run` | PASS 83/83 | TEST_REPORT §14 |
| AUTO-04 | Type checks and builds | `tsc`, `npm run build`, image build | PASS | TEST_REPORT §14 |
| AUTO-05 | Dependency audit | `npm audit` ×3 | PASS 0 | TEST_REPORT §14 |
