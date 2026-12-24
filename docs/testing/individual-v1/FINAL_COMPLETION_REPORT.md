# A2A individual V1 — final completion report

**Date:** 24 December 2026 · **Branch:** `main` (local; nothing pushed) · **Scope:** complete product acceptance test

## 1. Verdict
**A2A is ready for personal use with Claude Code on this computer. It is not production-ready, and Codex support is
unverified.** Every feature planned for individual V1 works with real Claude Code sessions. Four things still stop a
wider release: Codex sends no hook events until its hooks are trusted; token-usage export has never run live; nobody
has seen a Windows notification on screen; and the server test suite is unreliable on a loaded computer.

## 2. Results at a glance
| Measure | Result |
|---|---|
| Acceptance tests | **122** |
| Passed | **113** (103 first time, 10 after a fix and re-test) |
| Failed and still open | **0** |
| Blocked (owner action or not re-measured) | **9** |
| Acceptance pass rate | **92.6 %** (blocked tests counted as not passed) |
| Feature completion | **about 85 %** |
| Reporter tests | **684 / 684** (22.8 min) |
| Dashboard tests | **83 / 83** |
| Server tests | **391 / 393** on the final run; failures are load timeouts (BUG-10) |
| Dependency audit | **0 vulnerabilities** (reporter, server, dashboard) |
| Bugs found / fixed / open | **10 / 8 / 2** (0 Critical, 0 High, 3 Medium fixed, 2 Low open) |
| Screenshots | **33 committed** (synthetic data) + 54 private (real deployment, not committed) |

## 3. What was proven, and how
| Area | Proof |
|---|---|
| Real Claude Code sessions | 4 sessions with unique words (2 pairs in parallel, 1 resumed). Prompts and replies stored word for word, in order, each word in exactly one conversation. `evidence/live-claude-code.json` |
| Pause, restart, delete | Nothing recorded while paused; custom name survived a reporter restart; 4 deletions → 0 search matches; your 5 real conversations untouched. `evidence/live-deletion.txt` |
| Privacy boundary | 6 test words: **0 matches** in the server database dump, server and database logs, reporter queue and the encrypted history file. |
| Server outage | Server stopped: reporter queued 4–6 events and said "failing"; after restart, queue drained in 9 s; 0 duplicate events. |
| Viewer security | 15 probes: 401 without/with a wrong token, 421 foreign host, 403 foreign origin, oversized body refused. `evidence/security-probe.json` |
| Usage receiver attack | Before fix: 80,000 fake records → 49 fake conversations, real one deleted. After: none. `evidence/usage-abuse-before.json`, `-after.json` |
| Analytics accuracy | Activity figures matched hand-computed values from synthetic events (1.3 h active, 23 min waiting, 82 tool runs). |
| Layout | Viewer and dashboard checked at 1920, 1366, 768 and 390 px wide, with no horizontal overflow after fixes. |

## 4. Bugs fixed
| ID | Severity | What was wrong | Fix |
|---|---|---|---|
| BUG-01 | Medium | Any local program could create fake conversations and delete real history through the usage receiver | Usage only for known conversations, no future dates, capped |
| BUG-05 | Medium | "3 tool failures in a row" was never counted or notified | Tool starts no longer reset the count |
| BUG-07 | Medium | Dashboard cut off below 960 px | Responsive layout |
| BUG-02, 03, 04, 06 | Low | Repeated label, half-width charts, favicon errors, missing days in Activity chart | Fixed |
| BUG-09 | Low | Three outdated or timing-sensitive server tests | Tests corrected (no product change) |

Open: **BUG-08** (Markdown tables show as plain text), **BUG-10** (server suite unreliable under memory pressure).

## 5. Security
Internal review only; **not an independent audit**. The acceptance test found one Medium issue, now fixed (S-5 =
BUG-01). It also corrected an earlier review statement that was wrong (S-3). One Low residual risk is accepted: a
program that knows a real session ID can add fake token counts to it, up to a cap. Details:
`docs/SECURITY_REVIEW_2026-12.md` (addendum).

## 6. What still needs you
1. **Codex:** in Codex run `/hooks`, trust A2A's hooks, run one short prompt, then check `a2a status`.
2. **Notifications:** run `node reporter/dist/src/a2a.js notify test` and say whether a toast appears.
3. **Token usage (optional):** decide whether to run `a2a usage enable --yes` (it changes the agents' telemetry settings).
4. **Approval state:** trigger a permission prompt in an interactive Claude Code session; the dashboard should show
   "Needs approval".

## 7. Commits (local only)
| Commit | Content |
|---|---|
| `477be51` | Bug fixes and regression tests |
| `aee326e` | Test report, matrix, bug report, readiness, screenshots and evidence |
| this commit | Final completion report, security review addendum, illustrated PDF report |
Earlier this programme: `493cc4e`, `2ec97bf`, `4a4e3c5`, `811efed`, `c2dde11`, `997ec33`, `45a5646`, `0518b1f`, `716d203`.

## 8. Documents
`TEST_REPORT.md` (method and results by area) · `TEST_MATRIX.md` (all 122 tests) · `BUG_REPORT.md` (each bug with
reproduction, cause, fix) · `RELEASE_READINESS.md` (verdict and numbers) · `A2A_Acceptance_Report.pdf` (all of
the above, illustrated) · `docs/SECURITY_REVIEW_2026-12.md`.
