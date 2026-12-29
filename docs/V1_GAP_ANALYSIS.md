# A2A V1 — Gap analysis and implementation plan

> Audit of 2026-12-20, kept as a record. Current state: `docs/V1_RELEASE.md`.

Date: 2026-12-20. Baseline: commit `71a0376` plus uncommitted Stages 4.3/4.4 (reviewed separately). Read-only
audit; no code changed for this document.

**Legend:** LV = implemented and live-verified · AT = implemented, automatically tested only · PI = partially
implemented · MI = missing · DF = defective · BL = blocked by a provider limitation.

## 1. Findings by area

| Area | Class | Evidence | Gap |
|---|---|---|---|
| Claude Code CLI hooks (9 events, hybrid sync/async) | LV | `reporter/src/hook.ts`, `hook-main.ts`, `providers/claude-code*.ts`; EXP-1.6, 1.6.1, 2.4, 4.2, 4.3 (2.1.168, 2.1.353) | `PermissionRequest` not sent in every case on 2.1.168 (EXP-1.3) |
| Claude Code desktop | LV | EXP-0.2.7, EXP-4.4 (real desktop session, project hooks); 2026-12-20 audit: this desktop session (app 19.39161.4) began reporting after `hooks.js install` added project hooks **mid-session** (hot reload) | `SessionEnd` on 2.1.353 unverified; "start not observed" for sessions hooked mid-way |
| Codex | MI | Codex CLI 0.179.0 installed; `codex features list` reports `hooks stable true`; no adapter | Hook mechanism, payloads, session ID and events not investigated (Stage 5) |
| Install / uninstall | AT (+1 live run) | `server/scripts/hooks.ts`, `test/local-stack.test.ts` (6); EXP-4.5; user's own install produced events | No provider version check; no user-level (all projects) option; no installed-hooks status/diagnostic command |
| Session identification | LV | HMAC `session_ref` (D-015), `session-ref.ts`; refs match real IDs (EXP-4.4) | No reconciliation across key resets (new key = new refs, by design) |
| Delivery, dedup, ordering | LV | `sender.ts`, `store.ts`; outage/duplicate checks EXP-2.4, 4.2, 4.3 | Large bursts and long outages (>10k queued) not live-tested |
| Queue durability | AT | `event-queue.ts` (10,000 events, 1 KiB records, `queue_full`); EXP-1.4.2 | No directory `fsync` on Windows; full queue drops new events (counted only) |
| State engine | AT + LV | `state.ts`, `state.test.ts` (81); live transitions EXP-4.3/4.4 | **Lost contact never derived** (no heartbeat) |
| Status API + cursors | AT | `sessions.ts`, `sessions.test.ts` (26) | Every list request reads **all** events (O(total events)); no event-type/date filters; no `received_at` |
| Dashboard rendering / refresh | LV | `dashboard/src`, 45 tests; browser checks EXP-4.2, 4.3 | Times shown as local clock **without date or timezone** (DF for history); no search; no session start time; counters truncate at ~1024 px (EXP-4.3) |
| Activity history | PI | Events persisted with `observed_at` and `received_at`; timeline API | `received_at` not exposed; no gap/incomplete markers beyond "Start not observed"; no history filters |
| Persistence across restarts | LV | `dev-stack --persist`, `local-store.ts`; EXP-4.5 restart + hard kill | Only in the dev stack; production server has no retention job |
| Retention (30 days) | PI | `purgeExpiredEvents` in persistent dev stack only | Not in the server; not configurable |
| Sensitive data | LV | Six-field schema; allow-list adapter; leakage scans 0 hits (EXP-2.4, 4.2–4.4) | `.claude/settings.local.json` written by installer contains user paths (gitignored, documented) |
| Heartbeats / Lost contact | MI | No heartbeat event or endpoint | Killed/closed sessions stay in last status forever (observed EXP-4.3 run C) |
| Authentication | PI | One shared development token (D-025), proxy holds it (P-020) | No enrollment, per-reporter credentials, rotation or dashboard login |
| Authorization / teams | MI | — | No team model; any token holder reads everything |
| Transport security | MI | Loopback-only binding enforced | No TLS; must stay loopback |
| Deployment | MI | Dev stack only | No Docker Compose, no production config, no upgrade guidance |
| Developer / device / project metadata | MI (by design) | Not collected | Needs an approved, opt-in metadata schema |

## 2. Defects (reproducible)

| ID | Severity | Observed vs expected | First failing component |
|---|---|---|---|
| G-1 | High (fixed for reporter silence, EXP-4.8; agent killed with reporter alive remains) | A killed or closed session shows Working/Your turn indefinitely; expected Lost contact after a defined timeout | Missing heartbeat (reporter → server → state engine) |
| G-2 | Medium (fixed, EXP-4.6) | Timeline and status times show `HH:MM:SS` local time with no date or zone; multi-day history is ambiguous | `dashboard/src/format.ts` `formatClock` |
| G-3 | Medium (fixed, EXP-4.6) | `docs/DEVELOPMENT.md`, `dev-stack.ts` and the empty-state text (uncommitted, Stage 4.3/4.4) say already-running sessions do not load hooks; this audit observed a running desktop session start reporting after project hooks were added | Documentation/UI text |
| G-4 | Medium (fixed, EXP-4.9) | List endpoint cost grows with all stored events; 2 s refresh multiplies it | `loadSessionStates` in `sessions.ts` / `state.ts` |
| G-5 | Low | Six counter labels truncate at ~1024 px with the details panel open | Dashboard layout |

## 3. Ordered implementation plan (one checkpoint each)

| # | Pri | Checkpoint | Verification |
|---|---|---|---|
| 1 | P0 | Fix G-3 text; add dates + explicit timezone (UTC offset) to all timestamps; expose `received_at` and show "received late" where it differs materially (G-2) | UI tests; browser check on a real session |
| 2 | P0 | (done, EXP-4.7) History completeness markers: start not observed, events after Ended, turn without prompt, long silence; no inferred activity | State-engine tests from real recorded sequences |
| 3 | P1 | (done, EXP-4.8) Heartbeats: reporter sends a heartbeat every 30 s listing live sessions it has seen (refs only); server derives Lost contact after 90 s without heartbeat or event; recovery on next event (decision D-required) | Unit tests; live: kill agent, kill reporter, brief network loss |
| 4 | P1 | (done, EXP-4.9) Session index (incremental per-session state table) to bound list cost (G-4), plus history filters: provider, status, event type, date range, ref search | API tests incl. cursor stability; 100k-event load test |
| 5 | P1 | (done, EXP-4.10; real user-level run pending approval) Installer hardening: version check, `status` command, optional user-level install with explicit approval, uninstall report | Real CLI + desktop session with installed hooks |
| 6 | P1 | (done for `codex exec`, EXP-4.11; install and TUI/desktop pending) Codex investigation (EXP) then adapter through the same reporter and privacy rules | Real Codex sessions, leakage scan |
| 7 | P2 | (design accepted: D-037, docs/TEAM_SECURITY_DESIGN.md; steps 7a–7f pending) Team security design (enrollment, per-reporter credentials, dashboard login, team scoping, TLS) — design for approval first | Security review; cross-team read tests |
| 8 | P2 | (done, EXP-4.19; Linux host pending) Server-side configurable retention job; Docker Compose deployment with persistent PostgreSQL | Fresh-deployment test from docs |

## 4. Regression and live-validation matrix

| Requirement | Automated | Live |
|---|---|---|
| Lifecycle events → statuses | `state.test.ts`, `sessions.test.ts` | `dashboard-live.js --cli` (CLI), desktop session with installed hooks |
| Outages (server, DB, reporter) | `sender` tests, live driver | live driver; reporter kill during real session |
| Duplicates / reordering | `store.test.ts`, `state.test.ts` | replay in live probe |
| Lost contact | new heartbeat tests | kill agent / reporter, wait timeout, recover |
| Leakage | adapter + validator tests | marker/secret scan over API, DB rows, reporter files, process output, bundle |
| Agent isolation | `hook.test.ts` (exit 0, no output, 2 s lifetime) | stack stopped while agent runs |
| Install / uninstall | `local-stack.test.ts` | real CLI and desktop session; settings restored byte-identical |
| Codex | adapter tests from recorded fixtures | real Codex sessions |
| Team isolation | cross-team API tests | two reporters, two dashboards |
| Deployment | — | fresh Docker Compose deploy (done on Docker Desktop, EXP-4.19) |

## 5. Decisions requiring approval
1. **Heartbeat design** (checkpoint 3): new event or endpoint, 30 s interval, 90 s Lost-contact timeout, and
   which sessions a heartbeat vouches for.
2. **Session index table** (checkpoint 4): stored derived state, a change to D-029 "derived on read".
3. **Optional metadata schema** (developer, device label, project): opt-in, hashed or labelled values only;
   design before implementation.
4. **Team security architecture** (checkpoint 7).
5. Review and commit of the uncommitted Stage 4.3/4.4 work (D-032) before new changes.
