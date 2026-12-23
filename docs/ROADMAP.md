# Roadmap

Each stage is complete only when all its acceptance criteria are met with recorded evidence
(`docs/EXPERIMENTS.md` or test results). Stages run in order; each step within a stage needs approval.
Feature numbers (F1–F21) refer to `docs/PRODUCT.md`.

## Product levels (revised 2026-12-22)
A2A stays an observation-only agent observability and transparency platform. There is no control level: remote
prompts, agent control, permission management and session termination are never built (`docs/PRODUCT.md`).
- **Level 0 — basic monitoring** (Stages 0–9 below, V1 and personal V1; `docs/PERSONAL_V1.md`).
- **Level 1 — command center** (`docs/LEVEL_1.md`): agent process discovery, Idle and uncertain states,
  human-readable activity categories, recognizable named sessions, filters, and the command-center dashboard.
- **Level 2 — individual detailed transparency** (in progress: history, summaries, names, token usage; D-053–D-061):
  opt-in, for the individual only, prompts, responses, task context and searchable history, kept on infrastructure
  the individual controls, never visible to teammates by default.
- **Team expansion** (after individual mode is complete): SSO, shared workspaces, and authorized read-only
  teammate observability.

**Cross-cutting rule:** privacy enforcement and failure isolation begin with the first reporter
implementation (Stage 1) and are re-tested in every later stage.

Targets marked *TBD* are not yet approved and must be set before that stage starts.

## Stage 0 — Technical discovery
Goal: establish verified facts about the environment and agent hook mechanisms.
- [x] 0.1 Environment inspected and documented (EXP-0.1).
- [x] 0.2.1 Synchronous Claude Code `SessionStart` hook delivers valid JSON to a local process (EXP-0.2.1, approved).
- [x] 0.2.2 Asynchronous `SessionStart` delivery (EXP-0.2.2, approved). Non-blocking behaviour and reliability unverified.
- [x] 0.2.3 Multiple lifecycle event capture (EXP-0.2.3, approved). SessionEnd not captured.
- [x] 0.2.4 Sequential event delivery reliability, 5 runs (EXP-0.2.4, approved; preliminary).
- [x] 0.2.5 Hook failure isolation (EXP-0.2.5, approved; preliminary).
- [x] 0.2.6 Non-blocking behaviour and performance (EXP-0.2.6, approved).
- [x] 0.2.7 Claude Code Desktop hook compatibility (EXP-0.2.7, approved).
- [x] Reporter technology approved: Node.js, TypeScript strict, `node:test`, npm (D-012). Server stack undecided.
- Stage 0 declared complete by external review. Not performed, carried forward to be scheduled separately:
  - [ ] Timeouts; teardown reliability (incl. SessionEnd); event-to-status mapping experiments.
  - [ ] Codex hook/event mechanism documented and verified with one experiment.

## Stage 1 — Local reporter (F1–F7, Claude Code first)
Steps:
- [x] 1.1 Reporter project initialization and versioned event schema with runtime validation (approved).
- [x] 1.2 Input validation and privacy enforcement: bounded parsing, allow-list extraction, HMAC session
      references, event IDs, fail-closed errors (approved; security audit PASS WITH CONDITIONS).
- [x] 1.2.2 Security audit remediation: session ID case, duplicate keys, error codes, BOM, stronger tests;
      future requirements R1–R7 documented (approved).
- [x] 1.3 Claude Code event normalization: live session_id format check; tool failure, permission request and
      agent turn failure events (approved).
- [x] 1.4.1 Persistent session key storage (Windows): atomic creation, owner-only ACL, fail-closed loading
      (approved).
- [x] 1.4.2 Durable local event queue: atomic one-file-per-event records, batch read, explicit
      acknowledgement, quarantine, bounded storage (approved).
- [x] 1.5.1 Persistent local reporter process: key and queue loaded once, owner-restricted named pipe,
      mutual authentication, R8 counters (approved with documented limitations).
- [x] 1.5.2 IPC security remediation: Deny NETWORK and OWNER RIGHTS pipe DACL, restriction right after
      listen, client argument validation (approved with documented limitations).
- [x] 1.5.3 Lightweight hook entry point: bounded stdin, 2 s lifetime, silent exit 0, authenticated IPC,
      bounded delivery-failure diagnostics (approved with conditions).
- [x] 1.6 Live Claude Code integration: hook launcher, live `-p` sessions end to end (conditionally
      approved; desktop sessions pending).
- [x] 1.6.1 Hook registration strategy: async vs. sync vs. hybrid, 5 sessions each; hybrid adopted (D-023,
      approved).

Stage acceptance criteria:
- One command installs the reporter; one command uninstalls it and leaves no hooks, files or settings behind (verified on a clean machine).
- Selected Claude Code events are captured into a persistent local queue (F5).
- 100% of queued records pass the secret-removal and privacy tests; zero raw payload fields persisted (automated tests, F4).
- Heartbeat emitted every 30 s ± *TBD* tolerance (F6, test).
- Failure injection (reporter crash, disk full, queue locked, timeout) produces no change in agent output or exit code in any tested case (F7).
- Added latency per hook invocation below a measured, approved threshold (*TBD*).

## Stage 2 — Event ingestion (F8, F10)
- [x] Server accepts authenticated reporter submissions; unauthenticated requests are rejected (Stage 2.1 tests).
- [x] Invalid or oversized events are rejected without crashing the server (Stage 2.1 tests).
- [x] Deduplication: replaying the same batch creates no duplicate events (Stage 2.2 tests; EXP-2.4 live, 0
      duplicates in 216 events).
- [x] Events queued during a server outage are delivered after recovery (Stage 2.3 tests; EXP-2.4 live:
      server, database and reporter outages; loopback development only).
- [x] Event history is retained for 30 days by default and purged after (EXP-4.19, awaiting review; tested with
      aged rows, not real elapsed time).
- **Carried forward from EXP-2.4 (not yet verified live):** desktop and interactive sessions, permission
      prompts, tool failures and `StopFailure` through the full pipeline, graceful (signal) shutdowns, events
      produced while no reporter runs (known loss, Stage 1.5.3). Re-run `server/test/live/e2e-live.ts` only
      when the capture or delivery path changes.
- [x] 2.1 Server package, health check, authenticated batch validation endpoint without persistence
      (approved).
- [x] 2.2 PostgreSQL persistence, versioned migrations, transactional batches and deduplication
      (approved). Covers the deduplication criterion above for the server side; outage
      delivery remains (2.3); retention: checkpoint 8.
- [x] 2.3 Reporter-to-server delivery: background sender, acknowledgement-based deletion, backoff,
      permanent rejections set aside (approved). Covers "events queued during a
      server outage are delivered after recovery" for loopback development.
- [x] 2.4 End-to-end tests with real Claude Code sessions and production components (approved;
      EXP-2.4).

## Stage 3 — State engine (F9)
- Each approved status (Working, Needs approval, Your turn, Failed, Lost contact, Ended) is derived correctly from recorded event sequences (test per status).
- `Stop` maps to "Your turn" and is never treated as task success (test).
- Missing heartbeats produce "Lost contact" after a *TBD* timeout (test).
- Out-of-order and missing events produce a defined, documented state (tests).
- [x] 3.1 Deterministic state engine derived from stored events (approved; EXP-3.1, D-029).
- [x] 3.2 Read-only agent status API: session list, detail and event timeline with filters, attention
      ordering and cursor pagination (approved with a correction; EXP-3.2, D-030). Covers all statuses except Lost contact, `Stop` → Your turn, out-of-order and missing
      events. Lost contact waits for heartbeats (timeout *TBD*).

## Stage 4 — Live dashboard (F12–F15)
- Live agent list orders agents requiring attention first (test).
- Agent cards show person, agent, repository, branch, task, status and time, limited by sharing level (tests per level).
- Session event timeline shows a session's events in order (test).
- Filters by person, repository, agent and status return correct results (tests).
- A status change appears within the latency target (*TBD*). Dashboard performs no agent actions (review).

- [x] 4.1 Dashboard foundation over synthetic fixtures matching the status API: sidebar, status counters,
      session cards, filters, details panel with timeline, loading/empty/disconnected/error states
      (approved; EXP-4.1, D-031).

- [ ] 4.2 Live dashboard integration: local token-holding proxy, 2 s refresh, disconnection, authorization
      errors and reconnection, truncation notice, local development stack (executed; awaiting external
      review; EXP-4.2, P-020).
- [ ] 4.3 Live end-to-end debugging and validation (executed; awaiting review; EXP-4.3, EXP-4.4).
- [ ] 4.4 Persistent history and reversible project hooks (executed; awaiting review; D-032, EXP-4.5).

## Stage 5 — Codex integration (F2)
- Codex sessions produce the same normalized events and statuses as Claude Code (tests with recorded fixtures).
- Codex adapter passes the same privacy and failure-isolation suites as Claude Code.

## Stage 6 — Reliability
- Reporter, queue and server survive restart without event loss beyond a defined bound (test).
- Queue size is bounded with a documented overflow policy (test).
- Soak test of *TBD* duration completes with no agent disruption and no unbounded resource growth.

## Stage 7 — Team and privacy (F16–F18)
- Admins can create a team, issue invitation links and remove members; members cannot (authorization tests).
- Admin and member roles enforced on every server endpoint (tests incl. cross-team access attempts).
- Sharing levels nothing / status only (default) / full detail expose exactly their permitted fields (tests).
- Sharing level is enforced by the reporter before transmission, not only by the server (test).

## Stage 8 — Coordination and alerts (F19–F21)
- Alerts fire for excessive approval waiting, agent failure or lost contact, and potential overlapping file modifications across developers, at *TBD* thresholds (tests).
- Alerts are delivered to Slack or Discord (initial order undecided) (integration test).
- Alerts are observational only; no agent control paths exist, now or later (review).

## Stage 9 — Packaging and validation (F1, F11)
- Server deploys with a single Docker command on a clean machine from documented steps. (Fresh checkout on Docker
  Desktop verified, EXP-4.19; a clean Linux machine is not.)
- Reporter one-command install and clean uninstall verified on clean machines.
- Full privacy, failure-isolation, security review and acceptance suites pass.
- All V1 acceptance criteria in `docs/PRODUCT.md` are met with evidence.
