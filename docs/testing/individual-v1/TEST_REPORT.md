# A2A individual V1 — acceptance test report (2026-12-24)

Scope: the whole individual V1 product (reporter, server, dashboard, local personal viewer), tested on the real
deployment and real agents where possible. No features were added; confirmed defects were fixed with regression tests.
Per-test results: `TEST_MATRIX.md`. Defects: `BUG_REPORT.md`. Verdict: `RELEASE_READINESS.md`.

**How evidence was gathered.** Screenshots come from an isolated headless Edge (throwaway profile) driven over the
DevTools protocol (`evidence/cdp-shot.mjs`). Viewer screenshots use a separate viewer on port 8896 filled with
synthetic conversations (`evidence/synthetic-viewer.mjs`), never the real history. Dashboard screenshots trust exactly
the deployment's own certificate (`--ignore-certificate-errors-spki-list` with its SPKI hash) and show real deployment
metadata, so they are in the gitignored `screenshots/private/`. Live agent results were read from the real viewer API
only for the test conversations, found by their unique words (`evidence/live-check.mjs`), which were deleted after.

## 1. Baseline
- `main` at `716d203`, clean; reporter 0.1.0; server image built 2026-12-23 14:40 UTC (rebuilt in this run).
- Backups before any change: `~/.a2a-backups/history-before-acceptance.db`, `personal-settings-before-acceptance.json`,
  `a2a-before-acceptance.dump` (`pg_dump -Fc`, 330 KB).
- Health: reporter running, delivery working, server and database healthy; Claude Code hooks 9/9, Codex 8/8.

## 3. Monitoring
- Claude Code 2.1.168, `claude -p --model haiku`, scratch folder, synthetic prompts: four sessions (two pairs run in
  parallel, one resumed with `--resume`). The server received category-only Level 1 events for all four (4
  `session_start` in the window); dashboard Live agents showed Working / waiting states for open sessions.
- Codex 0.179.0, `codex exec`, run in a scratch folder and in this repository: answered both times, sent **no** hook
  event (last Codex event 2026-12-23 18:59 UTC). Blocked on the owner's `/hooks` review; A2A does not change Codex's
  configuration. Codex compatibility is not claimed.

## 4. Personal history (live)
- Prompts and final messages stored verbatim (5 prompts, including a Markdown answer with a code block); timelines
  ordered; each unique word in exactly one conversation; the resumed session's turn 2 joined the same conversation;
  the failed `ls` produced `tool_use_failure:command`.
- Pause: with recording paused, a session's word was not recorded (0 matches); resumed; `settings.json` back to
  `paused:false`. (A first pause attempt without the viewer's Origin was refused with 403, as designed.)
- Restart: after renaming a test conversation and restarting the reporter, the conversation and custom name were kept.
- Deletion: four test conversations deleted (DELETE 200); 0 search matches afterwards; the 5 real conversations untouched.

## 6. Usage intelligence
- Accepted fields (code review of `personal-usage.ts`): token counts, model, session and request ids, prompt id, and
  Claude Code's `cost_usd`; identity attributes (email, account, organisation) are ignored. The exporter endpoint and
  receiver are 127.0.0.1:8797. `a2a usage enable` leaves Claude Code prompt logging off and writes Codex
  `log_user_prompt = false`, so no conversation text is exported.
- Live telemetry: **blocked** — enabling it edits the agents' settings and needs the owner's approval.
- Receiver abuse: **BUG-01** (fabricated exports created conversations and evicted real history), fixed and re-tested.

## 7. Notifications
- Synthetic notifier fed approval, finished and failure events: three history entries, none with conversation text.
- **BUG-05:** "3 tool failures in a row" never fired with real event order; fixed.
- `a2a notify test` printed "A test notification was shown", but five captures of the screen corner (0.5–8 s) showed
  no toast. Windows display is **not confirmed** (possibly Focus Assist); owner check needed. Notification settings
  were never changed (no settings file exists; notifications stay off).

## 8–9. Search and activity
- Search, filters, bookmarks, highlighting, jump-to-turn (from results and from a `#session=…&turn=3` link) and empty
  results verified on synthetic data; live words found by prompt and by response and gone after deletion.
- Activity numbers checked against hand-computed values from the synthetic events (see matrix ACT-01–04).
  **BUG-05** (runs of 3+) and **BUG-06** (quiet days missing from the daily chart) fixed.

## 10. Visual audit
- Viewer: list, conversation, activity and usage at 1920, 1366, 768 and 390 px: no horizontal overflow, no console
  errors after **BUG-04**. **BUG-02** and **BUG-03** fixed. Markdown tables render as preformatted text (**BUG-08**, open).
- Dashboard: all six pages at 1920 px; Overview, Live agents and Devices at 1366/768/390 px. **BUG-07** (content cut
  off below 960 px) fixed and verified on the rebuilt image. Contrast was not measured with a tool.

## 11. Reliability
- Server image rebuilt and recreated: healthy in 12 s, queue 0.
- Server stopped: the reporter queued 4–6 events and reported "failing"; after start the queue drained within 9 s.
  0 duplicate `event_id`s on the server.
- Reporter restarted: running in 4 s, history intact. Hook events of open sessions during the few seconds of each
  restart can be lost (known, documented in EXP-4.49).
- Corruption: a garbage `history.db` is refused and left untouched; a store opened with the wrong key is refused.
- Restore and live uninstall were not run against real data (blocked).

## 12. Security and privacy
- Probes (`evidence/security-probe.json`): no token, wrong token or token in the query → 401; foreign Host → 421;
  foreign Origin on a state change → 403; 1 MB body refused; no CORS headers; CSP on static files; the real usage
  receiver refuses GET, browser Origins, foreign Hosts and protobuf.
- Test words (6) searched in the server `pg_dump` (1.8 MB), server and database logs, the reporter folder outside
  `personal/`, and `history.db` itself: **0 matches everywhere** (history is encrypted; the search index holds HMACs).
- Token rotation: a new random 32-byte token at each viewer start (code review; covered by tests).
- Security review: internal, following the project's `/a2a-security-review` checklist for the changed areas; it is not
  an independent audit. New finding BUG-01 fixed; residual risk recorded in `BUG_REPORT.md`.

## 13. Performance
- Reporter at rest (60 s, live): 0.1 % of one core, 108 MB working set, 293 handles (baseline 3.0 %, 115 MB, 293).
- Abuse load after BUG-01: 80,000 records refused in 14.6 s (937 s and evicting before).
- Real history file: 1.4 MB. Hook latency and large-store query times were not re-measured (baselines in EXP-4.46).

## 14. Automated suites (final build)
| Suite | Command | Result | Time |
|---|---|---|---|
| Reporter | `node --test --test-concurrency=1 dist/test/*.test.js` | 684/684 | 22.8 min |
| Server | 4 full runs: `npm test`; parallel ×2; `--test-concurrency=1` | 391, 392, 382, 391 of 393 | 4–12 min |
| Dashboard | `npx vitest run` | 83/83 | 13 s |
| Type checks, builds | `tsc` ×2, `npm run build` (dashboard), `docker compose build server` | pass | — |
| Dependencies | `npm audit` in reporter, server, dashboard | 0 vulnerabilities | — |
The F2 start-up test (widened window, EXP-4.46) passed in the full reporter run.

Server suite detail: run 1 found two test defects and run 2 a third (BUG-09, fixed; each fixed test then passed). The
remaining failures changed every run (runs 3–4: request timeouts, `storage_unavailable`, a reporter that did not start
within the wait) while only 1.2–2.4 GB of 16 GB RAM was free; no test failed in two runs and each of the 393 passed in
at least one run on the final code. Recorded as BUG-10 (open, Low): the suite is not reliable on a loaded machine.

## Screenshot index
Version: `main` after `716d203` plus this run's fixes; captured 2026-12-24 with an isolated headless Edge. All files in
`screenshots/` show only synthetic data from `evidence/synthetic-viewer.mjs`. `screenshots/private/` (gitignored, 54
files) holds dashboard and notification captures of the real deployment.

| File | Test | Feature | Expected | Actual | Status |
|---|---|---|---|---|---|
| V01-list-1920 | HIS, MON-14 | Conversation list | states, hints | shown; one status label (BUG-02 fixed) | PASS |
| V02-conversation-markdown-task-1920 | HIS-09, SUM-01–05, SEC-05 | Markdown, task summary, XSS | rendered, claims labelled, scripts inert | as expected; table as text (BUG-08) | PASS |
| V03-conversation-timeline-1920 | HIS-06 | Timeline | events in order | as expected | PASS |
| V04-long-response-failed-turn-1920 | HIS-08, HIS-11 | Long answer, failed turn | wraps; Failed | as expected | PASS |
| V05-paginated-70-turns-1920 | HIS-12 | Pagination | 30 + Load earlier | as expected | PASS |
| V06-working-session-1920 | HIS-08 | Quiet, no final message | quiet state | as expected | PASS |
| V07-search-highlight-1920 | SRCH-03, 07 | Search highlight | marks | 3 marks | PASS |
| V08-search-jump-to-turn-1920 | SRCH-08 | Jump to turn | turn visible | as expected | PASS |
| V09-search-empty-1920 | SRCH-09, 10 | Empty result | explanation | as expected | PASS |
| V10-filter-provider-codex-1920 | SRCH-04 | Provider filter | 2 Codex | 2 | PASS |
| V11-filter-bookmarked-1920 | SRCH-06 | Bookmarks | 1 | 1 | PASS |
| V12-activity-1920 | ACT-01–09 | Activity | hand-computed values; 7 days; 1 run of 3+ | as expected after BUG-05/06 | FIXED |
| V13-usage-1920 | USE-05–09 | Usage | totals, full-width charts | as expected after BUG-03 | FIXED |
| V14-notifications-1920 | NOT-01–08 | Settings and history | 3 entries, no content | as expected | PASS |
| V15-recording-paused-1920 | HIS-14 | Pause | Paused | as expected | PASS |
| V16-link-jump-turn3-1920 | SRCH-08 | Link to a turn | turn 3 | as expected | PASS |
| V20–V23-*-1366/768/390 | UX-01 | Responsive viewer | no overflow | none | PASS |
| V30-locked-no-token-1366, V31-wrong-token-1366 | SEC-01, UX-05 | Locked page | locked, instructions | as expected | PASS |
| T01–T03 | SUM-09–11 | Rename, project, reset | saved, then restored | as expected | PASS |
| private/D2x-*-768/390 vs DN2x-*, DF* | UX-03 | Dashboard narrow | usable | cut off before, usable after (BUG-07) | FIXED |
| private/N01, N02-* | NOT-09 | Windows toast | visible | not visible | BLOCKED |
