# Release readiness — A2A individual V1 (2026-12-24)

## Verdict
**Ready for personal use with Claude Code on this computer. Not production-ready, and not ready for Codex.**
Codex sends no hook events until its hooks are trusted, token usage has never run live, Windows notifications have
not been seen on screen, and the server test suite is not reliable on a loaded machine. The security review is
internal; A2A has not been independently audited.

## Numbers
| Measure | Value | How it is counted |
|---|---|---|
| Acceptance tests | 122 | TEST_MATRIX.md, all areas except the automated-suite rows |
| Passed | 113 (103 first time + 10 fixed in this run) | FIXED counts as passed only after its re-test |
| Failed (open) | 0 | |
| Blocked | 9 | MON-02, MON-06, USE-12, NOT-09, UX-07, REL-08, REL-12, PERF-02, PERF-05 |
| Acceptance pass rate | 92.6 % (113 / 122) | blocked tests count as not passed |
| Feature coverage | 92.6 % (113 / 122 run to a result); 100 % of areas have live or synthetic evidence | |
| Feature completion | about 85 % | every planned individual-V1 feature works for Claude Code; Codex hooks and live usage are unproven |

Automated: reporter 684/684, dashboard 83/83, type checks and builds pass, 0 dependency vulnerabilities; server
391/393 on the final run (BUG-10, load timeouts; none failed twice in four runs).

## Bugs
| Severity | Found | Fixed | Open |
|---|---|---|---|
| Critical | 0 | 0 | 0 |
| High | 0 | 0 | 0 |
| Medium | 3 (BUG-01, 05, 07) | 3 | 0 |
| Low | 7 (BUG-02, 03, 04, 06, 08, 09, 10) | 5 | 2 (BUG-08 tables, BUG-10 test timing) |

## Remaining risks
- **Usage receiver (residual of BUG-01):** unauthenticated on 127.0.0.1. After the fix it cannot create
  conversations or push real history out, but a local process that knows a real session id can add made-up token
  counts to it (at most 20,000 rows). Exporter authentication would need agent setting changes (owner approval).
- **Lost hook events during reporter restarts:** a few seconds per restart; agents are not affected.
- **Codex:** unverified until its hooks are trusted.

## Owner checks (only what needs you)
1. **Codex hooks:** in Codex run `/hooks` and trust A2A's hooks; then run any short `codex exec` and check
   `node reporter/dist/src/a2a.js status` shows a new "Last Codex event".
2. **Windows notifications:** run `node reporter/dist/src/a2a.js notify test` and say whether a toast appears (check
   Focus Assist / Do not disturb if not).
3. **Token usage (optional):** decide whether to run `node reporter/dist/src/a2a.js usage enable --yes`; it edits the
   agents' telemetry settings. After one Claude Code session, the Usage page should show its tokens.
4. **Approval state:** in an interactive Claude Code session, trigger a permission prompt and check the dashboard
   shows "Needs approval".
