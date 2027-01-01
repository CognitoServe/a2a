# Progress

Last updated: 2026-12-29

| Item | State |
|---|---|
| Product vision | Approved |
| V1 scope and specification | Approved (`docs/PRODUCT.md`) |
| Stage 0.1 environment inspection | Completed (EXP-0.1) |
| Stage 0.2.1 synchronous SessionStart hook experiment | **Approved and complete** (EXP-0.2.1) |
| Stage 0 documentation foundation | Completed; corrected per review |
| Stage 0.2.2 asynchronous SessionStart delivery experiment | **Approved and complete** (EXP-0.2.2): async delivery demonstrated; non-blocking behaviour and reliability unverified |
| Stage 0.2.3 multiple lifecycle event capture | **Approved and complete** (EXP-0.2.3) with documented limitation: SessionEnd not captured |
| Stage 0.2.4 sequential event delivery reliability | **Approved and complete** (EXP-0.2.4; 5 runs: 5 events 100%, SessionEnd 0/5; preliminary) |
| Stage 0.2.5 hook failure isolation | **Approved and complete** (EXP-0.2.5; 4/4 failure modes: agent unaffected) |
| Stage 0.2.6 non-blocking behaviour and performance | **Approved and complete** (EXP-0.2.6; async non-blocking; slow async hooks killed at teardown) |
| Stage 0.2.7 Claude Code Desktop hook compatibility | **Approved and complete** (EXP-0.2.7; desktop 2.1.352: all 6 events incl. SessionEnd, 1 session) |
| Stage 0 technical discovery | **Complete** (externally declared). Codex mechanism, timeouts and teardown reliability were not investigated |
| Production technology stack | Reporter: Node.js, TypeScript strict, `node:test`, npm (D-012). Server: Node.js, TypeScript strict, Fastify, `node:test` (D-024). Database: PostgreSQL (D-026). Transport, dashboard: undecided |
| Stage 1.1 reporter project initialization and event schema | **Approved and complete** (105/105 tests; D-013, D-014) |
| Stage 1.2 input validation and privacy enforcement | **Approved and complete** (243/243 tests; D-015, D-016); security audit: PASS WITH CONDITIONS, no confirmed vulnerability |
| Stage 1.2.2 security audit remediation | **Approved and complete** (286/286 tests; D-017; future requirements R1–R7) |
| Stage 1.3 Claude Code event normalization | **Approved and complete** (EXP-1.3; 342/342 tests; D-018) |
| Stage 1.4.1 persistent session key storage | **Approved and complete** (EXP-1.4.1; 407/407 tests; D-019; Windows only) |
| Stage 1.4.2 durable local event queue | **Approved and complete** (EXP-1.4.2; 471/471 tests; D-020; Windows only) |
| Stage 1.5.1 persistent local reporter process | **Approved and complete** with documented limitations (EXP-1.5.1; 502/502 tests; D-021; Windows only; security review PASS WITH CONDITIONS) |
| Stage 1.5.2 IPC security remediation (F1–F3) | **Approved and complete** with documented limitations (EXP-1.5.2; 507/507 tests; D-021 amended; security review PASS WITH CONDITIONS: remote-host test outstanding) |
| Stage 1.5.3 lightweight hook entry point | **Approved and complete** with conditions (EXP-1.5.3; 533/533 tests; D-022; conditions R1 and R3 addressed in Stage 1.6) |
| Stage 1.6 live Claude Code reporter integration | **Conditionally approved** (EXP-1.6; 540/540 tests; 19 live `-p` sessions; desktop sessions pending; P-012 not approved) |
| Stage 1.6.1 hook registration strategy comparison | **Approved and complete** (EXP-1.6.1; 5 sessions × 3 configurations × 2 versions; D-023 hybrid registration; 540/540 tests) |
| Stage 2.1 server initialization and event ingestion | **Approved and complete** (EXP-2.1; server 65/65, reporter 540/540 tests; D-024, D-025; no persistence) |
| Stage 2.2 PostgreSQL persistence and deduplication | **Approved and complete** (EXP-2.2; server 103/103, reporter 540/540 tests; D-026, D-027; real isolated PostgreSQL 18.1) |
| Stage 2.3 reporter-to-server communication | **Approved and complete** (EXP-2.3; server 125/125, reporter 576/576 tests; D-028; loopback development delivery) |
| Stage 2.4 end-to-end testing | **Approved and complete** (EXP-2.4; 36 live sessions on 2.1.168 and 2.1.353, all passed; no product bug found; server 125/125, reporter 576/576 tests) |
| Stage 3.1 agent state engine | **Approved and complete** (EXP-3.1; D-029; server 206/206 tests; 6/6 injected faults caught) |
| Stage 3.2 agent status API | **Approved and complete** (EXP-3.2; D-030 with correction: Your turn is not an attention status; server 232/232 tests; 1 bug fixed) |
| Stage 4.1 dashboard foundation | **Approved and complete** (EXP-4.1; D-031; dashboard 21/21 tests; 3 bugs fixed; fixtures only, not connected) |
| Stage 4.2 live dashboard integration | **Executed — awaiting external review** (EXP-4.2; P-020; dashboard 45/45, server 232/232, reporter 576/576 tests; 3 live runs passed; 1 bug fixed) |
| Application implementation | Reporter library only: schema v1 (nine event types), validation, bounded parsing, duplicate-key rejection, allow-list extraction, session_ref derivation, persistent session key storage, durable local event queue, a persistent reporter process with owner-restricted named-pipe IPC and a hook launcher and entry point (Windows). Server (Stages 2.1–2.2): health check and authenticated batch ingestion on loopback, stored in PostgreSQL in one transaction per batch with versioned migrations and idempotent deduplication. Reporter-to-server delivery (Stage 2.3): background sender in the reporter process, loopback HTTP with the development token. No permanent hook registration or retention cleanup |

## Open verification items
- Non-blocking behaviour of async hooks: demonstrated in `-p` mode (EXP-0.2.6). Async hooks still running at
  session end are terminated and their events lost.
- Hook delivery reliability: preliminary only (EXP-0.2.4, 5 sequential runs). Overhead: none detectable in 3 runs
  per configuration (EXP-0.2.6); not shown to be zero.
- SessionEnd delivery in `-p` mode: CLI 2.1.168 never delivered it after a normal exit (0/12: EXP-0.2.3, EXP-0.2.4,
  EXP-1.3) but did after an error exit (3/3, EXP-1.3); the desktop-bundled 2.1.352 delivered it in 9/9 `-p`
  sessions (EXP-1.3) and once on desktop archive (EXP-0.2.7). Version-dependent; cause not determined.
- Desktop compatibility: one desktop session only (EXP-0.2.7); repeatability and other end paths untested.
  Desktop payloads carry more keys than CLI 2.1.168 (names unknown).
- Hook failure isolation: preliminary (EXP-0.2.5, async SessionStart only, one run per mode). Context injection
  checked at output level only; hook failures are not surfaced by the CLI in `-p` text mode.
- Timeouts and teardown reliability: separate experiments, each requiring its own approval.
- Codex hook/event mechanism: not investigated; `provider` currently allows only `claude-code`.
- Claude Code `session_id` format: **verified** in live hook payloads as a lowercase UUID version 4 (18 sessions,
  2.1.168 and 2.1.352, EXP-1.3; format only recorded).
- Unresolved event mappings (EXP-1.3; see `docs/ARCHITECTURE.md`): `PermissionRequest` not sent by 2.1.168 for
  an automatically denied call; interactive permission dialogs untested; no verified event for a permission
  decision's outcome; `PermissionDenied` and `Notification` never observed; only the `model_not_found`
  `StopFailure` category and non-interrupt tool failures reproduced.
- Session key storage: implemented on Windows (Stage 1.4.1); macOS/Linux return `unsupported_platform`; elevated
  (administrator-token) runs, key rotation and uninstall untested or not implemented; ~0.35 s per load.
- `%LOCALAPPDATA%` is redirected for processes of the packaged Claude Desktop app (EXP-1.4.1); any future A2A
  state on Windows must avoid it or be verified from both desktop and terminal hooks.
- Future requirements R1–R7 (`docs/ARCHITECTURE.md`): bounded streaming stdin reader, process lifetime limit,
  no stdout, clearing key buffers, persistent key storage, real payload sizes, release dependency audits.
  R4 and R5 implemented for the Windows key store (Stage 1.4.1); the others are not implemented.
- Event queue (Stage 1.4.2): at-least-once delivery; no directory `fsync` on Windows, so a record published or
  deleted just before a power loss may be lost or reappear; ordering by `observed_at` only; durable drop
  accounting (R8) not implemented; quarantined records are never cleaned up automatically; non-NTFS and
  network file systems untested; ~0.35 s ACL check per open.
- Reporter process (Stage 1.5.1): Windows only; no supervisor (a crashed reporter stays down until started
  again); start-up ~2.2 s (3.9 s first run); a pre-start squatter on the predictable pipe name prevents
  start-up (denial of service, no disclosure); counters may lose ~1 s on a crash; events a hook cannot deliver
  because no reporter is reachable are not counted (R8 client side); untested: a real second account,
  elevated processes, remote (SMB) pipe clients, low-integrity clients; graceful stop by console signal not
  exercised by tests (`close()` is).
- Security review of Stage 1.5.1: PASS WITH CONDITIONS; conditions F1–F3 remediated in Stage 1.5.2. Info
  findings F4–F8 remain (F4: the client builds a frame before checking its size).
- Residual IPC risks after Stage 1.5.2 (its security review: PASS WITH CONDITIONS, no Critical/High/Medium):
  R1 no connection from another host was attempted — remote refusal rests on the NETWORK SID in network
  logons [Documented] and on AuthZ effective rights [Verified]; SMB loopback is not a remote test; R2 local
  processes whose token carries NETWORK (possibly OpenSSH sessions) cannot reach the reporter [Unverified];
  R3 the exact SDDL match fails closed if .NET ever renders the DACL differently; R4 the default DACL still
  applies for ~0.4 s at start-up (read-only handles get no data and are closed at ready; denial of service
  possible); R5 a pre-restriction connection delivered after ready would be served as read-only [Unverified,
  harmless].
- Hook entry point (Stage 1.5.3): **events are lost whenever no reporter answers** — reporter not started,
  crashed, stopped, or still starting (~2.2 s) — and when input is over 1 MiB (R6: large `PostToolUse`
  payloads), invalid, or the 2 s lifetime runs out; nothing is retried or spooled. Each loss is recorded
  only as a diagnostic line, and only if the reporter directory exists (never on a machine where the reporter
  never ran) and the file is below 64 KiB; the file is not rotated or read by anything yet. Not tested with
  real Claude Code; the 2 s lifetime is unapproved; ~75 ms per event.

## Issue log
- **I-001 (probably explained on 2026-12-29, EXP-4.80: the reporter's own 2 s limit) — Concurrency test failures under load (Stage 1.5.1, 2026-12-19).** In one full
  reporter-suite run (307 s instead of the usual ~130 s) "accepts 60 simultaneous in-process requests" (19.9 s)
  and "accepts events from 8 client processes at once" (50.7 s) failed; the run's failure details were lost
  when the hung test process (a separate, fixed bug) was stopped. The code then still ran the pipe DACL check
  with `spawnSync`. Not reproduced since: 0 failures in 3 later full runs and 2 extra reporter-suite runs in
  Stage 1.5.1 and 3 full runs in Stage 1.5.2. Cause not determined (machine load suspected, unverified).
  Action: re-run concurrency tests under deliberate load before relying on the throughput figures.

## Stage 1.1 verification (2026-12-18)
- `npm test` (clean build with `tsc`, then `node --test`): 105 tests, 9 suites, 105 pass, 0 fail.
  `npm run typecheck`: no errors.
- Fault injection into the compiled validator (then restored): disabling unknown-field rejection failed 16
  tests; accepting any `session_ref` string failed 6; echoing key names in errors failed 14.
- `npm audit`: 0 vulnerabilities. Installed packages: `typescript` 7.1.2, `@typescript/typescript-win32-x64`
  7.1.2, `@types/node` 24.19.5, `undici-types` 7.24.6; none has an install script.
- Git initialized (`main`); committed afterwards as `ca8ab56`.

## Stage 1.2 verification (2026-12-18)
- `npm test`: 243 tests, 30 suites, 243 pass, 0 fail (Stage 1.1 regression suites included).
  `npm run typecheck`: no errors.
- Per file: `validate` 90, `claude-code` 15 (unchanged from 1.1); `input` 28, `session-key` 19,
  `session-ref` 18, `claude-code-hook` 73 (new).
- First run: 242/243. The failure was a test-helper bug (a default parameter replaced an explicit `undefined`
  key with the valid key); the test was fixed to call the function directly. No source change was needed.
- Fault injection into compiled modules (each restored afterwards; 0 failures after restore): no size limit → 6
  failures; event name echoed in error → 8; HMAC key ignored → 3; constant `event_id` → 1; no `session_id`
  format check → 8; all-zero key accepted → 1.
- No runtime dependencies; source imports only `node:crypto` and project modules.

## Stage 1.2 security audit (2026-12-18, read-only `/a2a-security-review`)
Verdict PASS WITH CONDITIONS; no confirmed vulnerability. Disposition:

| Finding | Severity | Disposition |
|---|---|---|
| F-01 case variants of one session ID give different `session_ref` | Low | Fixed in 1.2.2 (lowercased) |
| F-02 duplicate keys silently resolved to the last value | Low | Fixed in 1.2.2 (`duplicate_field`) |
| F-03 deep-nesting test could not fail | Low | Fixed in 1.2.2 (result assertions) |
| F-04 ~22–29 MB heap per 1 MiB worst-case input; large payloads dropped | Info | Deferred: R6 (measure real sizes) |
| F-05 caller's key buffer not cleared | Info | Documented: key storage requirement 9, R4 |
| F-06 catch-all branches untested | Info | Fixed in 1.2.2 (injected failures) |
| F-07 privacy assertions checked prefixes only | Info | Fixed in 1.2.2 (complete values, encodings) |
| F-08 crypto failure reported as `invalid_key` | Info | Fixed in 1.2.2 (`internal_error`) |
| F-09 BOM accepted for bytes, rejected for strings | Info | Fixed in 1.2.2 (ignored for both) |
| F-10 dependency audit not run offline; native TypeScript binary at build | Info | Deferred: R7 |
| C-1 bounded stdin reader, lifetime limit, no stdout | Condition | Deferred: R1–R3 |
| C-2 key storage | Condition | Deferred: R5 |

## Stage 1.2.2 verification (2026-12-18)
- `npm test` (clean build, then `node --test`): 286 tests, 37 suites, 286 pass, 0 fail (all Stage 1.1 and
  1.2 suites included). `npm run typecheck`: no errors.
- Per file: `validate` 90, `claude-code` 15 (unchanged); `input` 54 (+26), `session-key` 21 (+2),
  `session-ref` 21 (+3), `claude-code-hook` 85 (+12).
- First run: 285/286. The failure was in a new test: its 100,000-key input was 1.08 MB, over the limit,
  so the test's own size check failed. Reduced to 90,000 keys; no source change.
- Fault injection into compiled modules (each restored; 286/286 afterwards): no lowercasing → 1 failing test;
  duplicate check disabled → 14; escaped keys not decoded → 2; string tokens not skipped → 14; HMAC failure
  reported as `invalid_key` → 2; key import failure reported as `invalid_key` → 1; string BOM not removed →
  2; exception message copied into an error → 3.
- Source still has no I/O and no runtime dependencies; imports only `node:crypto` and project modules.
- Assumptions behind the tests were verified first (EXP-1.2.2).

## Stage 1.3 verification (2026-12-18)
- Git checkpoint before Stage 1.3 work: working tree clean; tracked content scanned for secret patterns (only
  synthetic test fixtures found) and generated files (`dist/`, `node_modules/` ignored). Committed `4087ff3`
  (approval records through Stage 1.2.2; documentation only). Stage 1.3 changes are not committed.
- EXP-1.3: 18 live `-p` sessions (2 versions × 3 scenarios × 3 runs); results in `docs/EXPERIMENTS.md`.
- `npm test`: 342 tests, 41 suites, 342 pass, 0 fail on the first run. `npm run typecheck`: no errors.
  Per file: `validate` 100 (+10), `claude-code` 25 (+10), `claude-code-hook` 121 (+36), `input` 54,
  `session-key` 21, `session-ref` 21 (unchanged).
- Fault injection into the compiled adapter (each restored; 342/342 afterwards): tool failure mapped to agent
  turn failure → 6 failing tests; `StopFailure` mapped to `agent_stop` → 10; `PermissionRequest` mapping
  removed → 5.
- No new fields, dependencies or I/O; source imports unchanged.

## Stage 1.4.1 verification (2026-12-18)
- Git checkpoint for approved Stage 1.3: staged content inspected (only synthetic test fixtures matched secret
  patterns; `dist/`, `node_modules/` ignored); committed `16b722e` (Stage 1.3 code, tests, docs and approval
  record, P-007 → D-018). Stage 1.4.1 changes are not committed.
- EXP-1.4.1 (platform behaviour) recorded in `docs/EXPERIMENTS.md`.
- `npm test`: 407 tests, 56 suites, 407 pass, 0 fail, 0 skipped, on the first run (~78 s; key-store tests
  run real PowerShell, icacls and child processes). `npm run typecheck`: no errors.
- Per file: `key-store` 65 (new); `validate` 100, `claude-code` 25, `claude-code-hook` 121, `input` 54,
  `session-key` 21, `session-ref` 21 (unchanged).
- Interrupted initialization: 9 kills at 0–1400 ms → 7 before and 2 after the commit; every following load
  succeeded with the correct `created` flag. Concurrent initialization: 8 processes, exactly 1 created the
  key, all derived the same `session_ref`, no staging directory left.
- Afterwards: no test temp directories, orphaned PowerShell processes or `%USERPROFILE%\.a2a` remained;
  experiment scratch files deleted.

## Stage 1.4.2 verification (2026-12-18)
- Git checkpoint for approved Stage 1.4.1: staged content inspected (only synthetic SIDs in tests matched;
  no real SID, package ID or user path; `dist/`, `node_modules/` ignored); committed `1acb218` (Stage 1.4.1
  code, tests, docs and approval record, P-008 → D-019). Stage 1.4.2 changes are not committed.
- EXP-1.4.2 recorded in `docs/EXPERIMENTS.md`.
- `npm test`: 471 tests, 71 suites, 471 pass, 0 fail, 0 skipped (~110 s). `npm run typecheck`: no errors.
  The new `event-queue` suite passed 64/64 on its first run; `key-store` 65/65 after the `verifyAll`
  extension of the Windows protection; other suites unchanged.
- Concurrency: 8 writer processes × 25 events → 200 records, none lost, duplicated or quarantined; 8
  processes enqueuing the same event → 1 stored, 1 `new`, 7 `dup`; 4 writers against `maxEvents` 20 → every
  accepted event stored, every other attempt `queue_full`, overshoot below 4.
- Interruption: writers killed at 100–800 ms → no partial or corrupt record, every reported write present,
  stale temporary files removed on reopen.
- Fault injection into the compiled queue (each restored): publish by rename → 2 failing tests; no storage
  limit → 3; checksum ignored → 1; bad records deleted instead of quarantined → 4; acknowledge ignoring IDs
  → 2; reading deletes records → 6; no duplicate pre-check → 2.
- Afterwards: no test temp directories, child or PowerShell processes, or `%USERPROFILE%\.a2a` remained.

## Stage 1.5.1 verification (2026-12-19)
- Git checkpoint for approved Stage 1.4.2: staged content inspected (only a synthetic test token matched
  secret patterns; no real SID, user name or package ID); committed `a3a6dd6` (Stage 1.4.2 code, tests, docs
  and approval record, P-009 → D-020). Stage 1.5.1 changes are not committed.
- EXP-1.5.1 (named pipe access control) recorded in `docs/EXPERIMENTS.md`.
- `npm test`: 502 tests, 84 suites, 502 pass, 0 fail, 0 skipped (~163 s). `npm run typecheck`: no errors.
  Per file: `reporter` 31 (new); `event-queue` 64, `key-store` 65, `validate` 100, `claude-code` 25,
  `claude-code-hook` 121, `input` 54, `session-key` 21, `session-ref` 21 (unchanged counts).
- Not first-time green: the reporter suite failed while being built — tests above the default connection
  limit, a late-delivered DACL-check connection counted, a stale `spawnSync` mock that left a reporter
  running (hang). One code bug was found by re-reading (a failed start-up overwrote saved counters), fixed and
  covered by a test. In one full run, before the DACL check was made asynchronous, the concurrency tests
  failed under load (cause not determined; not reproduced in 3 later full and 2 extra reporter-suite runs).
- One approved test changed: the Stage 1.4.2 writer-kill test failed once under the heavier parallel load
  (its writers had not started within 800 ms, so its "made progress" precondition failed; integrity
  assertions passed). It now times kills from each writer's first write; no source change.
- Security evidence: pipe DACL read independently as `O:<user>G:...D:P(A;;0x1f019f;;;<user>)`; a restricted
  token holding only the groups another user would hold was refused in every mode (and, as a control, could
  read a default-DACL pipe); an impostor on the pipe name received only the hello in 4 behaviours; wrong,
  reflected and foreign proofs → `unauthorized`; raw-payload fields → `malformed_request`; nothing persisted
  for any rejected request; no session ID, payload secret, key material or IPC secret in stored files (other
  than the secret file), results or process output.
- Fault injection into the compiled reporter (each restored; 31/31 afterwards): pipe never restricted → 2
  failing tests; client sends before verifying the server → 1; server skips client proof → 1; server accepts
  extra fields → 1; counters not saved at shutdown → 1; failed start overwrites counters → 1; secret written
  before the pipe is restricted → 1. (Two of these were initially undetected; tests were added.)
- Crash: reporter killed under load from 4 clients → every acknowledged event stored (stored ≤ acknowledged
  + 4), pipe gone, clients `unavailable`, restart with a fresh secret and persisted counters.
- Afterwards: no test or probe temp directories, child or PowerShell processes, `a2a-` pipes or
  `%USERPROFILE%\.a2a` remained. The scratchpad was found deleted mid-stage (not by these tests); experiment
  scripts were lost after their results were recorded.

## Stage 1.5.2 verification (2026-12-19)
- F1: pipe DACL now Deny NETWORK + OWNER RIGHTS read-permissions + user (exact SDDL check). Tests: exact DACL
  read independently; AuthZ effective rights (user/NETWORK 0, others 0, user/local 0x1f019f) against a
  default-DACL control; 11 SDDL predicate cases. EXP-1.5.2 recorded. Found during the stage: Deny NETWORK
  alone left the owner's implicit rights (0x60000) to a remote logon; fixed with OWNER RIGHTS.
- F2: restriction moved directly after `listen`; connections made before ready are closed at ready. Tests:
  no counters or secret exist when the check runs; with the check delayed 1.5 s, a hello during start-up got
  `unavailable`, an idle start-up connection was closed at ready (not by the 10 s timeout), nothing counted.
- F3: client option validation and no-reject wrappers. Test: 11 bad options × 2 functions and 4 bad metadata
  values → `invalid_argument`, none rejected.
- `npm test`: 507 tests, 84 suites, 507 pass, 0 fail (reporter 36, +5); repeated reporter suite 36/36.
- Fault injection (each restored): no Deny NETWORK/OWNER RIGHTS with the old owner-only check → 2 failing;
  no OWNER RIGHTS only → 2; counters written before restriction → 1; start-up connections kept → 1; hello
  served before ready → 1; client root type unchecked → 1.
- Security review (read-only): PASS WITH CONDITIONS (condition: remote-host test when a second machine is
  available). No dependencies added. Documentation of this stage was written at the start of Stage 1.5.3
  (it had been omitted at the end of Stage 1.5.2).

## Stage 1.5.3 verification (2026-12-19)
- Git checkpoint for approved Stages 1.5.1 and 1.5.2: Stage 1.5.2 documentation written first (it had been
  omitted at the end of Stage 1.5.2), staged content inspected (only synthetic SIDs; no real SID, user name,
  package ID or secret literal; no dependency change); committed `ba5fd3f` (P-010 → D-021, issue I-001).
- `npm test`: 533 tests, 96 suites, 533 pass, 0 fail, 0 skipped (~188 s). `npm run typecheck`: no errors.
  New `hook` suite: 26 (25/26 on its first run: the trace preload recursed into itself; then an assertion
  matched the module file `session-key.js`; both test-only fixes). Other suites unchanged.
- Covered with real hook subprocesses: 9 valid events (session_ref derived by the reporter), upper-case
  session ID, exactly 1 MiB accepted, 16 concurrent hooks; input over 1 MiB recorded before stdin ended,
  4 MiB drained; 10 malformed/unsupported inputs; invalid arguments; stalled stdin (with and without data)
  ended at ~2 s; never-set-up, stopped and crashed reporter; a silent peer (timeout); an impostor (only the
  hello sent); `queue_full` from the reporter (counted there, not in the hook); bounded diagnostics; secret
  leakage (no payload content, session ID or key material in any file); every run exit 0 with empty stdout
  and stderr.
- Fault injection into the compiled hook (each restored): size checked only after stdin ends → 1 failing
  test; no lifetime limit → stalled-stdin test hung (run killed; orphaned hook stopped); non-zero exit →
  11; reporter rejections double-counted → 1; diagnostics unbounded → 1; hook loads the key itself → 1.
- Afterwards: no test temp directories, hook, reporter or child processes, `a2a-` pipes or
  `%USERPROFILE%\.a2a` remained.
- Security review (read-only): PASS WITH CONDITIONS, no Critical/High/Medium. Condition: before any hook is
  registered, run the executable under real Claude Code. Low: R1 a load-time import failure would print to
  stderr and exit 1 (errors are contained only once `main` runs) [Unverified]; R2 oversized input is drained
  only within the 2 s lifetime, after which a still-writing writer gets a broken pipe [Unverified]; R3 the
  diagnostics file's owner-only ACL comes from inheritance and is not tested. Info: the 64 KiB bound can be
  exceeded by ~40 bytes per concurrent hook; the trace preload does not cover `fs/promises` (unused).

## Stage 1.6 verification (2026-12-19)
- Launcher `src/hook.ts` (R1) and an independent diagnostics ACL test (R3) added; the hook tests run the
  launcher. Targeted `hook` suite 33/33 (26 + 7). Fault injection: launcher without its try/catch → 4 of the 5
  damaged-installation tests fail (an empty `hook-main.js` is not a load failure).
- Live sessions (EXP-1.6): 19 real `-p` sessions (2.1.353, 2.1.168), every agent answer correct, exit 0; 56
  events stored with exactly the schema fields; session references consistent and matching the real session
  IDs; 40 queued events survived an abrupt reporter stop and restart; reporter outage produced `unavailable`
  diagnostics and lost events; damaged hook modules stayed silent; a missing launcher surfaced a hook error
  (agent unaffected); 0 leakage hits. Async hooks lost the final `Stop`.
- Pending: Claude Code Desktop sessions (need physical interaction). Not reached: a >1 MiB payload (R2).
- `npm test`: 540 tests, 98 suites, 540 pass, 0 fail (~202 s). Cleanup verified (EXP-1.6).
- Security review (read-only): PASS WITH CONDITIONS — decide the registration mode; R2 and desktop sessions
  remain open. Low: a missing launcher surfaces a hook error with a path in stderr; synchronous hooks add
  latency to the agent path. The Stage 1.6 documentation was written at the start of Stage 1.6.1 (file edits
  were blocked after the review).
- External review: conditionally approved; P-012 (all synchronous) not approved; registration strategy to be
  compared (Stage 1.6.1).

## Stage 1.6.1 verification (2026-12-19)
- Stage 1.6 documentation completed (EXP-1.6, Stage 1.6 verification, ARCHITECTURE launcher, ROADMAP; P-012
  recorded as not approved).
- Portable live driver `reporter/test/live/claude-hooks-live.ts` (compiled and type-checked with the suite, not
  run by `npm test`; takes the Claude Code executable as an argument; writes only sanitized results to stdout;
  removes its workspace and the throwaway projects' transcript folders). Pilot: 1 session per configuration.
- Comparison (EXP-1.6.1): delivery async 83 % / 67 % (2.1.353 / 2.1.168), sync 100 %, hybrid 100 %; final `Stop`
  missing in every async session; no out-of-order terminal events in sync or hybrid; correlation exact; agents
  unaffected in all 52 sessions, including 12 with the reporter down. Recommendation: hybrid (P-013, approved as D-023).
- `npm test`: 540 tests, 98 suites, 540 pass, 0 fail (~195 s). User settings unchanged; no temp workspaces,
  processes, pipes or `%USERPROFILE%\.a2a` left. Security review not run (excluded for this session).

## Stage 2.1 verification (2026-12-19)
- Approved reporter work (Stages 1.5.3–1.6.1) inspected (no personal data, secrets or dependency changes) and
  committed separately: `9ac1de8` (P-013 → D-023).
- New `server/` package: `GET /health`, `POST /v1/events` (ARCHITECTURE "Server ingestion"). Fastify 5.12.10
  exact; `npm audit` 0 vulnerabilities. Reporter code unchanged; its `event.ts`/`validate.ts` compiled in.
- `npm test` (server): 65 tests, 9 suites, 65 pass, 0 fail. First run 65/66: a test assumed `app.log.level`
  exists with the logger disabled (it does not, EXP-2.1); replaced by a process-level no-output test.
  Covered: health; valid batches (all nine event types, exactly 1,000 events, reporter-normalized events);
  11 invalid-schema cases with fixed codes and neighbouring valid events accepted; duplicate event IDs;
  8 malformed batches; invalid JSON, empty body, prototype poisoning, wrong media types; 404s; body over
  1 MiB (413), exactly 1 MiB accepted, configurable limits; 8 unauthorized variants plus query-string token;
  auth before body; leakage across 11 hostile requests (no token, secret, path, field name or parser text in
  any response body or header); configuration (13 refusals, loopback default); real server process on
  127.0.0.1 with no output beyond its listening line and fixed start-up failure codes.
- Fault injection (each restored): no auth → 11 failing; auth after body parsing → 1; error message echoed →
  5; logger enabled → 1; text/plain accepted → 1; batch size unchecked → 2; prototype poisoning allowed → 1.
- `npm test` (reporter): 540 tests, 98 suites, 540 pass, 0 fail. No server processes or listeners left.
- Security review not run (excluded for this session).
- External review: approved (P-014 → D-025).
- **Unresolved integration risks:** (1) the reporter has no sender yet; it must not delete queued events on an
  `accepted` result while `stored` is `false`; (2) one static shared token, no per-reporter identity,
  rotation or revocation, no TLS (loopback only); (3) no deduplication across batches or persistence, so
  idempotency and the "no duplicates on replay" criterion are untested; (4) duplicate JSON keys inside an
  event are collapsed before validation; (5) the server build depends on `reporter/src` (Docker context);
  (6) `observed_at` is not checked against the server clock; (7) no rate or connection limits beyond the
  10 s request timeout; (8) Fastify adds 50 third-party packages.

## Stage 2.2 verification (2026-12-19)
- Approved Stage 2.1 work inspected (no personal data, secrets or unexpected files; test tokens random at run
  time) and committed separately: `398aac5` (P-014 → D-025).
- Blocker check: Docker Desktop installed but its daemon not running (not used); PostgreSQL 18.1 binaries
  installed (service stopped, not used). Every database suite creates its own throwaway cluster with `initdb`
  (EXP-2.2); with the binaries missing the suites fail with `postgresql_unavailable` (checked), not skip.
- New: `server/src/db.ts` (pool, error classification), `migrate.ts`, `store.ts`, `migrations/0001_create_events.sql`;
  `app.ts`, `config.ts` (`A2A_DATABASE_URL`) and `main.ts` (migrations at start-up, graceful close) changed.
  `pg` 8.23.1 exact (+13 runtime packages, 61 in total; `npm audit` 0 vulnerabilities; no install scripts) and
  `@types/pg` 8.23.1 (dev). Reporter code unchanged.
- `npm test` (server): 103 tests, 19 suites, 103 pass, 0 fail, on the first run (171 s). The graceful-shutdown
  test took 71 s: `app.close()` waited for a client's keep-alive connection (EXP-2.2). Fixed by sending
  `connection: close` once closing begins, and an assertion added that close completes within 3 s; re-run
  103/103 in 23 s. Per file: `app` 48, `config` 22, `main` 6, `migrate` 6, `store` 16, `availability` 5.
- Covered against real databases: persistence (six fields stored exactly; schema and tables limited to
  them; 1,000-event batch; boundary timestamps; database constraint); duplicate replay (3 replays → all
  `duplicate`, rows not rewritten; partial replay); conflicting IDs (3 field changes, 1 ms difference;
  stored row kept); concurrency (16 identical batches at once → each event accepted exactly once; 7
  overlapping batches → 400 stored once; 8 conflicting versions → exactly 1 accepted); rollback (trigger
  failure mid-batch → nothing stored, retry stores all; `COMMIT` failure via deferred constraint → 500,
  nothing acknowledged); unavailability (unreachable database → 503 within the connect timeout; terminated
  backends → recovery; cluster stopped with an idle and a checked-out connection → 503, no crash, recovery
  after restart); durability (200 acknowledged events survive an immediate stop with WAL recovery);
  persistence across server restarts (real process killed and restarted → replay all `duplicate`,
  migrations applied once); start-up refused with an unreachable database (`database_unavailable`);
  migrations (once, concurrent start-ups, CRLF, changed or missing file refused, failing migration rolled
  back); graceful shutdown (in-flight request finished, all connections closed); leakage (database error
  message containing values → fixed body; no raw session ID, prompt, path or payload content in any stored
  row; no password, URL or token in process output).
- Fault injection into the compiled server (each restored): ack despite failed `COMMIT` → 1 failing test;
  plain `INSERT` without `ON CONFLICT` → 8; conflict reported as duplicate → 4; database error message
  echoed → 3; no client error listener → 2 (test process crashed); pool not ended on close → 1; year 0000
  not refused → 1; no advisory lock → 1; checksum not compared → 1; all database errors as 500 → 2;
  `connection: close` removed → 1. **Not detected:** replacing `BEGIN` with a no-op → 0 failing, because one
  multi-row `INSERT` is already atomic (EXP-2.2); the explicit transaction matters once a batch writes more
  than one statement.
- A test process that crashes no longer leaves its cluster running: the helper stops it on exit (one cluster
  was left by the first crash run and removed by hand; none after the fix). No `a2a-pg-*` directories or
  `postgres` processes remained after the runs.
- `npm test` (reporter): 540 tests, 98 suites, 540 pass, 0 fail (~238 s, run alongside the server suite).
- Security review not run (excluded for this session since Stage 1.6.1).
- External review: approved (P-015 → D-027).
- **Limitations and unresolved risks:** (1) the reporter still has no sender; (2) one static shared token,
  no TLS (loopback only); the database URL may name a non-loopback host without TLS unless it sets
  `sslmode`; (3) migrations run at start-up with the application role, which needs DDL rights; (4) database
  failures are not logged or counted anywhere, and `/health` does not report database state; (5) the
  year-0000 rule lives only in the server; (6) duplicate JSON keys inside an event are still collapsed
  before validation; (7) `observed_at` is not checked against the server clock; (8) no rate or connection
  limits beyond the pool size and timeouts; (9) no retention cleanup (30-day criterion open); (10) the
  graceful stop of the real process by console signal is not exercised on Windows (child processes cannot
  be sent SIGINT; `app.close()` is tested in-process); (11) tested on Windows with PostgreSQL 18.1 only.

## Stage 2.3 verification (2026-12-19)
- Approved Stage 2.2 work inspected (no personal data, secrets or build output) and committed separately:
  `4238a2b` (P-015 → D-027).
- New: `reporter/src/sender.ts` (background delivery), `EventQueue.setAside` (permanent rejections to
  quarantine), delivery in `reporter.ts` (`delivery` option, `delivery.json` statistics) and
  `reporter-main.ts` (`A2A_DEV_TOKEN`, `A2A_SERVER_URL`). Node.js built-ins only; no new dependency. The server
  build now also compiles `reporter-main.ts` for process tests.
- `npm test` (server): 125 tests, 22 suites, 125 pass, 0 fail (74 s); the new `delivery` file has 22 tests,
  run against the real server, real PostgreSQL and the real queue (and, for two tests, the real reporter
  process). First run: 20/22 — `reporter-main.js` was missing from the server build (fixed in
  `tsconfig.json`), and the file's cleanup then failed once because a test cluster's shutdown checkpoint
  took 134 s on a slow disk (EXP-2.3; clusters are now destroyed with an immediate stop).
- `npm test` (reporter): 576 tests, 103 suites, 576 pass, 0 fail (~240 s); new: `sender` 34 (URL restriction,
  token format, backoff bounds and spread, 14 malformed responses), `setAside` 2. First run of `sender`:
  33/34 — the test expected `http://127.1` to be refused, but the URL parser canonicalizes it to 127.0.0.1
  (expectation corrected; EXP-2.3).
- Covered end to end: successful delivery (250 events in batches of 100, 100, 50; rows identical to the queue;
  only the six fields, the bearer token and no other identifying headers sent); server unavailable (6+
  failed attempts with growing jittered delays, nothing removed) and recovery; acknowledgement lost after the
  commit (events kept, then cleared as 30 duplicates, stored once); duplicate replay (10 duplicates + 5
  accepted; re-queued events cleared as duplicates); partial rejection (conflicting ID and year-0000 event set
  aside, 5 accepted, the stored version kept, no resend); invalid responses (10 kinds: non-JSON,
  wrong media type, `stored: false`, truncated results, wrong event ID, oversized, 302, 400, 502,
  timeout: each counted, nothing removed, then delivered); authentication failure (kept, nothing stored,
  delivered with the right token); one cycle at a time (10 joined calls, 20 notifications, never two
  requests at once); concurrent capture (300 events queued while delivering, all stored once); database
  outage (503, kept) and recovery; reporter process crash during an unacknowledged delivery with four
  concurrent hook clients, then restart (100 events stored exactly once, committed batch returned as
  duplicates, statistics and output free of token, URL and port); invalid delivery settings refused at
  start-up with fixed codes. After every scenario each event was queued, set aside or stored, and every event
  removed from the queue was in PostgreSQL.
- Fault injection into the compiled sender (each restored): rejected events deleted → 1 failing test;
  rejected events left queued → 1; response not validated → 5 (the other 5 invalid-response cases fail
  before validation); batch acknowledged on network failure → 1; no single-flight → 1; no backoff → 1; 401
  not treated as a failure → 1; no drain after delivery → 1. The last three first hung instead of failing
  because two tests did not stop the sender when an assertion failed; fixed with `finally`.
- No `a2a-*` temporary directories or `postgres` processes remained; user settings unchanged.
- Security review not run (excluded for this session since Stage 1.6.1).
- Committed as `e38b1b7`; external review: approved (P-016 → D-028).
- **Limitations and unresolved risks:** (1) development only: plain HTTP to loopback, one shared static
  token, no per-reporter identity; (2) a persistent 401, 4xx/5xx or invalid response retries the same batch
  forever with capped backoff (counted; events kept); (3) rejected events accumulate in quarantine, count
  towards the queue bound and can only be recovered by hand; (4) delivery statistics reset on each start
  and are saved at most once per second (a crash loses up to 1 s); (5) the token's removal from the
  environment before PowerShell children start is verified by code inspection only; (6) delivery is not yet
  wired to permanent hooks or any supervisor (the reporter must be started by hand with the token); (7)
  events lost before reaching the queue (no reporter running, Stage 1.5.3) are unaffected by delivery; (8)
  Windows only; tested with PostgreSQL 18.1 and Node.js 24.5.

## Stage 2.4 verification (2026-12-19)
- Stage 2.3 approval recorded and committed separately: `c30ca53` (P-016 → D-028); Stage 2.3 code was
  committed earlier as `e38b1b7`.
- Reporting rule added to `CLAUDE.md` and `.claude/skills/incremental-development/SKILL.md`.
- Reusable driver `server/test/live/e2e-live.ts` (EXP-2.4): production builds of server, reporter and hook
  launcher, throwaway PostgreSQL, hybrid hooks, sanitized JSON output, full cleanup. `pg-cluster.ts` gained
  `logText()` for the PostgreSQL log scan.
- Live results: 36/36 sessions passed on Claude Code 2.1.168 and 2.1.353 (normal, server down during the
  session, database down during the session, reporter restart with pending events, concurrent sessions);
  216/216 events stored once; 0 missing, 0 duplicated, 0 unattributed; 0 leakage hits.
- Bugs: none found in the live runs, so no product fix or regression test was needed. One driver defect was
  found by review before the first full run (the outage trigger could fire before the session's baseline
  was read) and fixed.
- `npm test`: server 125/125 (69 s); reporter 576/576 (~216 s).
- Security review not run (excluded for this session since Stage 1.6.1).
- Committed as `9ac3c41`; external review: approved.
- **Limitations:** `-p` mode only (desktop and interactive sessions, permission prompts, tool failures and
  `StopFailure` not exercised); outages were abrupt kills (graceful signal stops not testable on Windows from
  the driver); delivery statistics reset on each reporter start (the driver snapshots them before the
  restart); events produced while no reporter runs are still lost (Stage 1.5.3); 2 runs per version only.

## Stage 3.1 verification (2026-12-19)
- **Stage 2 closure:** four of five Stage 2 criteria closed on recorded evidence (authentication, invalid
  input, deduplication, outage delivery); 30-day retention is not implemented and carried forward, together
  with the integration checks EXP-2.4 did not cover (ROADMAP Stage 2). No Stage 2 test was repeated.
- Previous work: Stage 2.4 and its approval were already committed and pushed (`9ac3c41`, `6213e7c`);
  nothing else was pending.
- `server/src/state.ts`: deterministic state engine (D-029), derived on read from stored events; transition
  table and ten ambiguous cases in ARCHITECTURE ("State engine"). No endpoint, table, migration or dependency
  added; reporter unchanged.
- `server/test/state.test.ts`: 81 tests (transitions, edge cases, concurrent sessions, recovery from a real
  PostgreSQL history). Six injected faults all caught (EXP-3.1).
- `npm test`: server 206/206 (85 s). Reporter suite not re-run: no reporter file changed (576/576 in Stage 2.4).
- Bugs: none found in product code; one test expectation was corrected (the
  `unchanged` count), and one fault-injection pattern had to be re-applied to the compiled code.
- Security review not run (excluded for this session since Stage 1.6.1).
- External review: approved, P-017 accepted as D-029.
- **Limitations:** Lost contact not derivable until heartbeats; a lost `session_end` leaves a session in its
  last status; a lost `prompt_submit` hides one turn's activity; approval outcome unknown; ordering relies on
  reporter clocks; whole-session reads (no bound yet); not exercised live.

## Stage 3.2 verification (2026-12-19)
- Stage 3.1 approval recorded (P-017 → D-029) and committed with the Stage 3.1 code as `351d436`, pushed.
- `server/src/sessions.ts` and three routes in `server/src/app.ts`: `GET /v1/sessions`,
  `GET /v1/sessions/:session_ref`, `GET /v1/sessions/:session_ref/events` (P-018). `state.ts` gained
  `loadEvents` and `sessionTimeline`. No migration, table or dependency; reporter unchanged.
- `server/test/sessions.test.ts`: 25 tests (EXP-3.2).
- **Bug fixed:** Fastify router errors echoed the request path; now a fixed `malformed_request`
  (`frameworkErrors`), with a regression test.
- `npm test`: server 231/231 (101 s). Reporter suite not re-run: no reporter file changed.
- Security review not run (excluded for this session since Stage 1.6.1).
- **Limitations:** full event scan per list request; sessions can move between pages when their status
  changes; one shared development token reads every session; Lost contact never appears (no heartbeats);
  no person, repository, branch or task data exists to return.

- **Approval correction (2026-12-19):** P-018 accepted as D-030 with one correction: Your turn is a normal
  status, so `needs_attention` is now false for it. Logic in `server/src/sessions.ts`, one test updated and one
  added (`sessions.test.ts`, 26 tests); server 232/232.

## Stage 4.1 verification (2026-12-19)
- Stage 3.2 with the approval correction committed as `2fdc98a` (not pushed: pushing needs explicit
  authorization).
- New `dashboard/` package (P-019): React, TypeScript, Vite, Tailwind; fixture-backed status API client;
  sidebar, counters, cards, filters, details panel and timeline; loading, empty, disconnected and error
  states. Startup instructions in `dashboard/README.md`. `.claude/launch.json` added for the desktop app's
  preview pane (not a Claude Code settings file).
- Tests: dashboard 21/21 (contract 5, UI 16); 6/6 injected faults caught; browser check passed (EXP-4.1).
  Server and reporter unchanged since their last runs (server 232/232).
- **Bugs fixed:** per-call fixture time shift (regression test), counter label wrapping, counter accessible
  names.
- Security review not run (excluded for this session since Stage 1.6.1).
- External review: approved, P-019 accepted as D-031.
- **Limitations:** not connected; at most 1,000 sessions loaded; status filter applied client-side; preview
  selector is development-only; desktop widths only.

## Stage 4.2 verification (2026-12-19)
- Stage 4.1 approval recorded (P-019 → D-031) and committed with the Stage 4.1 code as `c07e666`.
- Dashboard connected to the real API through a local token-holding proxy (`dashboard/proxy/`, P-020); 2 s
  refresh of sessions and of the selected session's timeline; disconnected / not authorized / server error
  states with automatic recovery; truncation notice. Fixtures remain for tests only; the preview-state
  selector was removed.
- Local stack: `server/scripts/dev-stack.ts`, instructions in `docs/DEVELOPMENT.md`; hooks only per
  invocation via `claude --settings` (nothing registered permanently).
- Live driver `server/test/live/dashboard-live.ts`: 3 runs passed (EXP-4.2), real PostgreSQL, production
  reporter and hook launcher, Claude Code 2.1.168 and 2.1.353.
- Tests: dashboard 45/45, server 232/232, reporter 576/576 (420 s, slow disk).
- **Bug fixed:** details panel showed older data during an outage until its own refresh (regression test).
- Security review not run (excluded for this session since Stage 1.6.1).
- **Limitations:** any local process or user can read sessions through 127.0.0.1:8788 (development only);
  every refresh re-derives all sessions; `--settings` hooks unverified in interactive mode; Windows only.

## Stage 4.3 verification (2026-12-20) — executed, awaiting review, not committed
- "Connected but no sessions": the Claude desktop session loaded no A2A hooks (EXP-4.3). No pipeline fault.
- Live: desktop-bundled 2.1.353 (desktop settings mode) and CLI 2.1.168 (`-p` and interactive) reported;
  Working, Needs approval, Your turn, Ended shown; outage recovery, duplicates, missing events, leakage passed.
- Clearer empty-state and stack start-up text; desktop instructions in `docs/DEVELOPMENT.md`.
- **Desktop (EXP-4.4):** a real desktop session with temporary project hooks reported Working, Needs approval and
  Your turn. No permanent integration installed then.

## Stage 4.4 verification (2026-12-20) — executed, awaiting review, not committed
- D-032: `dev-stack.js --persist` (history, 30-day retention) and `hooks.js` install/uninstall per project.
- Server 238/238, dashboard 45/45; restart and hard-kill history check passed (EXP-4.5).
- Not installed anywhere and no persistent data created on this machine.
- Security review skill not run (excluded for this session since Stage 1.6.1).

## V1 audit (2026-12-20)
- Read-only audit and plan in `docs/V1_GAP_ANALYSIS.md`: 5 defects (G-1..G-5), 8 ordered checkpoints, validation matrix.
- Live observation: a running desktop session began reporting after project hooks were installed mid-session.
- No code changed.
- Checkpoint 1 executed (EXP-4.6): dated timestamps with zone, `received_at` in the timeline API and UI, hook
  wording fixed. Dashboard 46/46, server 238/238. Awaiting review; not committed.
- Checkpoint 2 executed (EXP-4.7): per-event history notes and silence markers; live reporter-crash check.
  Dashboard 47/47, server 243 (242 + 1 test-only key-order fix re-run 26/26). Awaiting review; not committed.
- Checkpoint 3 executed (EXP-4.8, D-033): reporter heartbeats, Lost contact after 90 s, contact gaps; migration
  0002. Server 252, reporter 576, dashboard 48 (4 failures in a loaded parallel run; all passed alone). Live outage
  and browser checks passed. Awaiting review; not committed.
- Checkpoint 4 executed (EXP-4.9, D-034): session index (migration 0003) with start-up reconciliation; session
  filters (reference prefix, activity window) and timeline filter (event type). Server 258, dashboard 52. 100k-event
  list 5 ms (was 230 ms). Live upgrade and browser checks passed. Awaiting review; not committed.
- Checkpoint 5 executed (EXP-4.10, D-035): `hooks.js status`, `--user` install/uninstall, version check, duplicate
  check, uninstall report. Installer tests 7 (local-stack 10/10); live project install verified. Real user-level
  install not run (needs approval). Awaiting review; not committed.
- Checkpoint 6 executed (EXP-4.11, D-036): Codex provider through the same hook launcher, allow-list and reporter;
  per-invocation hooks via `-c`. Live: concurrent Codex and Claude Code sessions recorded separately, 0 leak hits,
  Codex config unchanged. Not verified: PostToolUse, TUI, desktop, permanent install. Awaiting review; not committed.
- Checkpoint 7 design written (P-022, `docs/TEAM_SECURITY_DESIGN.md`): threat model, enrollment, credentials, login,
  isolation (RLS), TLS modes, audit, limits. Approved as recommended (D-037).
- Step 7a executed (EXP-4.12): `A2A_MODE=team` with TLS in the server or a trusted proxy, development token refused,
  HSTS, database URL file; team mode authenticates nothing until 7c/7d. Awaiting review; not committed.
- Step 7b executed (EXP-4.13): migration 0004 (`teams`, `team_id` on every data table, existing data to the
  local team, PostgreSQL row-level security forced on all data tables); every query filtered by team and run in a
  transaction naming its teams; API scope from the credential (read teams, write team); another team's session
  answers 404 like none; team mode refuses a database role that bypasses row-level security. Awaiting review; not
  committed. Users of the persistent local stack: restarting it applies migration 0004.
- Step 7c executed (EXP-4.14): migration 0005 (users, memberships, invitations, login sessions); `admin.js`
  (bootstrap, add-team, invite) prints single-use links with the token in the fragment; sign-in with scrypt,
  fixed `invalid_credentials`, lockout and growing delay; `__Host-a2a` cookie sessions (12 h idle, 7 days);
  CSRF checks; CSP and security headers; the dashboard served by the server in team mode with sign-in,
  invitation and sign-out screens. Reporters still cannot report in team mode until 7d. Awaiting review; not
  committed.
- Step 7d executed (EXP-4.15): migration 0006 (enrollment codes, reporter credentials); dashboard "Devices"
  (enrollment code, device list, revoke); `enroll-main.js`; reporters in team mode deliver with
  `Bearer <reporter_id>.<secret>` over verified TLS (optional `--ca`), write-only and bound to their reporter ID
  and team; rotation every 30 days with a 10-minute overlap; revocation on the next request (events stay
  queued, `hooks.js status` says re-enrollment is needed). Awaiting review; not committed.
- Step 7e executed (EXP-4.16): migration 0007 (session owners, sharing level per member and team, audit log);
  owner name and device label on cards; "nothing" hides a member's sessions from everyone else on every read
  route; a session accepts events from its owner only; security actions audited in the action's transaction, kept
  one year; limits of 600 events and 4 heartbeats a minute per reporter and 120 requests a minute per sign-in
  (429). Awaiting review; not committed. Next: 7f.
- Step 7f executed (EXP-4.17): live end-to-end run (two teams, three users, TLS, real Claude Code and Codex, mid-run
  revocation, cross-team attempts) 20/20. Security review: PASS WITH CONDITIONS, four Medium findings (F1 lockout
  bypass, F2 unlimited password hashing, F3 member removal, F4 queue not tied to a team) and four Low, none fixed.
  Committed (`d07ce87`).
- Review findings F1–F8 fixed (EXP-4.18), each with a regression test: atomic lockout, bounded password hashing,
  member removal, events tied to an enrollment, equal names shown with the login, no secret lost with a lost answer,
  deletion of ended access, admin command role check. Awaiting review; not committed. Next: checkpoint 8
  (retention and Docker).

- Stages 4.3 and 4.4, the V1 audit and checkpoints 1–7 committed locally in one commit at the user's request (2026-12-21);
  the "not committed" notes above describe the state when each entry was written. Not pushed.
- Checkpoint 8 executed (EXP-4.19, D-038): the server deletes expired activity by itself (`A2A_RETENTION_DAYS`, default
  30); `compose.yaml` runs server and database with one command (`docs/DEPLOYMENT.md`). A race that could make a private
  session visible to its team fixed. Server 359, reporter 587, dashboard 66; fresh deployment on Docker Desktop passed
  19 checks. Linux host not tested. Awaiting review; not committed.

- V1 completion, part 1 (EXP-4.20): full security review (no critical or high finding); sharing choice kept when someone
  rejoins, sessions without an owner hidden, one session in two teams listed once, unused reporter rows deleted; the
  dashboard filters by person and shows when a session started; the hook installer moved to the reporter
  (`reporter/src/hook-install.ts`) and can write Codex's `hooks.json`. Committed locally; not pushed.

- V1 completion, part 2 (EXP-4.21, D-039): `a2a.js` sets a device up and removes it with one command, for Claude Code and
  Codex; enrolling on a new computer fixed; validated with real agents, a browser and a fresh Docker deployment.
  Readiness, compatibility, limits and blockers: `docs/V1_RELEASE.md`. V1 is **not** complete.

- Decisions of 2026-12-21: alerts (19–21), task descriptions and "full detail" sharing move to V1.1 or later. Developer
  identity and optional repository/branch labels, all-projects installation and interactive Codex stay in V1.
- V1 completion, part 3 (EXP-4.22): interactive Codex verified, two defects fixed (cancelled approval, double Codex
  hooks), all-projects installation tested on redirected folders. Labels reviewed: `docs/LABELS_PROPOSAL.md` (P-022).

- Repository and branch labels approved and implemented (D-040, EXP-4.23): `a2a.js label`, event schema version 2,
  migration 0008, cards, details and filter.

- All-projects installation verified once in the real user settings and removed without a trace (EXP-4.24).

- Integration assessment of gstack, mem0, graphiti, LangGraph and Qdrant: `docs/INTEGRATION_ASSESSMENT.md` (P-023,
  proposal; nothing installed).

- `/a2a-live-check` built (D-041, EXP-4.25): manual skill over the extended `team-live.ts`; two full real runs and a failure
  run passed with verified clean-up. Not committed.

- Personal V1 (`docs/PERSONAL_V1.md`) block 1: interactive Claude Code verified, no-event note, last activity on cards,
  `a2a.js status` coverage and lost events (D-042, EXP-4.26).

- Personal V1 block 2: start time on cards, last contact in details; live check passed for Claude Code, Codex blocked by
  its usage limit (EXP-4.27).

- Personal V1 block 3: running sessions above ended ones, counters wrap instead of cutting labels, browser check with
  real Claude Code sessions (EXP-4.28).

- Personal V1 block 4: `a2a.js status` reports delivery health (D-043, EXP-4.29); real sign-in start and Codex `/hooks`
  review left to the manual acceptance test.

- Personal V1 block 5: scans, upgrade with data, 19 deployment checks, review of the changes; npm removed from the
  server image (D-044, EXP-4.30). Personal V1 is a release candidate (`docs/PERSONAL_V1.md`).

- Product direction revised: observation-only permanently, no control level (D-050; `docs/ROADMAP.md` "Product levels").

- Level 1 command center (`docs/LEVEL_1.md`): process discovery, Idle, activity categories, session names, owner-only
  Level 1 fields, five-view dashboard (D-045 to D-049, EXP-4.31).

- Level 1 stabilization: agent process exit, longer background hook limit, count semantics, team controls in Settings
  (D-051, D-052, EXP-4.32). Level 2 personal transparency designed (`docs/LEVEL_2.md`); **awaiting approval** before any
  prompt or response is collected.
- Level 2 personal history built after approval (items 1 and 2): local, encrypted, opt-in; `a2a.js personal`, loopback viewer
  (D-053, EXP-4.33). OpenTelemetry usage metrics (item 3) not approved.
- Level 2 Block 1 complete personal conversation history (D-057, EXP-4.37): timeline and outcomes per turn, failed
  turns, safe Markdown, dashboard links to the local viewer; 5 bugs fixed; real Claude Code and Codex CLI sessions
  verified; Codex desktop app blocked by untrusted hooks.
- Graphify integrated as a development-only code graph (D-058, EXP-4.38, `docs/GRAPHIFY.md`): `/a2a-graph`, offline,
  allowlisted; −17.5% agent tokens on two benchmark tasks with equal accuracy.
- Level 2 Block 2: task and turn summaries in the personal viewer (D-059, EXP-4.39): current task, state and attention
  reason, per-turn outcome and observed activity, the agent's claims labelled as unverified; local and deterministic.
- Level 2 Block 3: session names (D-060, EXP-4.40): tidied automatic titles, rename and reset, per-session project
  label, all local to the personal viewer; store schema 3.
- Level 2 Block 4: token usage (D-061, EXP-4.41, `docs/USAGE.md`): local OTLP receiver, allow-listed usage from
  Claude Code and Codex telemetry, Usage view (periods, daily/weekly, agent, model, project, session, per turn),
  Claude Code's own cost estimate labelled API-equivalent; plan limits unavailable. Telemetry export not yet enabled
  in the person's settings (needs `a2a usage enable --yes`).

## Acceptance test (2026-12-24)
- Full individual-V1 acceptance test: `docs/testing/individual-v1/` (EXP-4.50, D-065). 122 tests: 113 pass (10 after
  fixes), 9 blocked, 0 open failures. Fixed BUG-01–07 (usage receiver abuse, failure runs, dashboard layout, charts,
  labels, favicon) and BUG-09 (server tests). Verdict: personal use with Claude Code; not production-ready; Codex
  unverified. Dashboard image rebuilt and redeployed after a database backup.

## Consumer packaging, phase 1 (2026-12-24)
- Windows desktop client and installer (`desktop/`, `docs/PACKAGING.md`, D-066, D-067, EXP-4.51), built locally, unsigned,
  not published. The full reporter suite last ran just before a message change and an import move: 685 of 686, the failure
  being a 250 ms Git deadline on a busy disk that passes alone. The affected files then passed (23 of 23), and
  `device-command` 8 of 8. The rest of the server suite was not re-run; no server source changed.
- Bundled Node.js moved from 24.5.0 to 24.24.0, pinned by version and SHA-256 in `desktop/node-runtime.json`. Reporter suite
  on it: 684 of 686; both failures are time limits on a fully loaded computer and pass alone.
- Before distributing: code signing, publisher name, a test on a clean computer.

## Phase 2: accounts, onboarding and teams (2026-12-24)
- Accounts, workspaces, browser-approved connection, guided setup and hosting plan (D-068 to D-071, EXP-4.52,
  `docs/HOSTING.md`, `docs/testing/phase-2/`). Database migration 0012. Built and tested locally only: server 424 of 424,
  reporter 686 of 686 (3 of them only when run alone; the computer was at full load), dashboard 92 of 92.
- **Applied to the owner's server and installed app on 2026-12-24 (18:15), at the owner's request**, after a verified backup of
  the database, personal history and agent settings. All sessions, the account and the device were kept; Claude Code and
  Codex events arrive. The previous server image is kept as `a2a-server:before-phase2`.
- Waiting for the owner: hosting, domain, mail provider, Google and GitHub clients, code signing, privacy notice.

## Design block 1: product interface (2026-12-24)
- One design system for the dashboard and the personal history viewer (`docs/DESIGN.md`, D-072, EXP-4.53). Redesigned: shell,
  Overview, Live agents, Activity history, Devices and connections, Personal history, the viewer; Team, Settings, sign-in and
  session details moved to the same parts. No new dependency, no new data collected.
- Behaviour: connection status moved from Settings to Devices and connections. The viewer has a Conversations button.
- Tests: dashboard 97 of 97; reporter 687 of 687 (one search speed limit only when run alone; the computer was at full load).
  The server did not change and its suite was not run.
- Screenshots with synthetic data, before and after: `docs/testing/design-block-1/`.
- **Applied to the owner's server and installed app (0.2.1) on 2026-12-24 (20:35), at the owner's request**, after a backup of the
  database, personal history and agent settings. No database change; data, hooks and enrolment were kept and events arrive.
  The previous server image is kept as `a2a-server:before-design`.
- Remaining polish: the desktop app's own windows still have the old
  look; no typeface of our own; a screen reader and high-contrast mode are untested.

## Workspace expansion (2026-12-24, in progress)
- Ten blocks; checklist, evidence and bugs: `docs/testing/workspace-expansion/README.md`. Local commits only.
- Block 1, Antigravity (D-073, EXP-4.54): done; tested with live conversations on 2026-12-25 (EXP-4.57, EXP-4.58), which led to a fix (D-082),
  installed with 0.2.3.
- **Critical fix (D-074):** personal history was encrypted with a fixed zero key. The installed 0.2.1 still has this.
- Block 2, daily workspace (D-075): Today, recovery, one search, notification centre, live tray.
- Blocks 3 to 6 (D-076 to D-079, EXP-4.55): projects and reports, read-only GitHub, private library, comparisons, budgets and replay.
- Block 7, team space (D-080, migration 0014): feed, shared projects, handoffs, standup, opt-in usage, history, notices.
- Block 8, Slack, Discord and webhooks from the reporter (D-081): real accounts not tested.
- Block 9, design pass over the new pages (`docs/DESIGN.md`, *Workspace pages*); the desktop app too.
- Block 10, integrated validation (EXP-4.56): all suites, real Claude Code and Codex, upgrade from 0.2.0 and 0.2.1. Not tested and open:
  `docs/testing/workspace-expansion/README.md`. Nothing pushed.
- **Applied to the owner's server and installed app (0.2.2) on 2026-12-25 (10:00), at the owner's request**, after a backup of the
  database (restored once as a test), personal history and agent settings. Database 12 → 14, history 5 → 7; data, hooks and enrolment kept,
  waiting events delivered. WE-01 on this computer: all 280 stored texts opened with the zero key before and none after; all
  readable in the app. The history copies in the backups are still in the old form. Previous image: `a2a-server:before-workspace`.
  Antigravity was connected on 2026-12-25 with the owner's consent.
- **Installed app updated to 0.2.3 on 2026-12-25 (11:12), at the owner's request**, for the Antigravity fix only; the server is unchanged.
  Upgrade tested first with a test build (20 of 20). Backup of the database (restored once as a test), history, agent settings and the
  0.2.2 installer. All 173 stored turns are the same as in the backup, hook files and enrolment are unchanged, events arrive.

- **Usage receiver protected on 2026-12-25 (D-083, EXP-4.59):** secret address, limits, storage in small steps; usage no longer
  removes conversations or delays hooks. Reporter 746 of 746.
- **Installed app updated to 0.2.4 on 2026-12-25 (12:54), at the owner's request**, for the usage receiver; the server is unchanged.
  Upgrade tested first with a test build (20 of 20). Backup of the database (restored once as a test), history, agent settings and the
  0.2.3 installer. The stored turns and enrolment are unchanged, and events arrive. Usage entries that a test had written into the
  owner's agent settings by mistake were removed (EXP-4.59). Usage is off for both agents, so
  A2A no longer listens on 8797.

- **Audit remediation on 2026-12-25 (D-084, D-085, EXP-4.60 to 4.65), version 0.2.5, local commits only:** every finding of the pre-release audit
  is fixed in code, prepared for the owner's decision, or accepted with reasons. The reporter keeps events while it is away, restarts after
  a crash and shows gaps. CI is written but has never run. **Applied on 2026-12-25 at 19:33** with the
  owner's approval, after an encrypted backup that was checked: server with migration 0015 (all rows kept, this computer only), then app
  0.2.5 (installed files equal the built ones, history intact, no event lost during the update).

- **0.2.6 on 2026-12-28 (D-086, EXP-4.66):** opening A2A, *Start monitoring* and *Open team dashboard* start Docker and the server when the
  server is on this computer. Installed on the owner's computer after an encrypted backup; data, hooks and enrolment kept.

- **0.2.7 on 2026-12-28 (D-086 to D-088, EXP-4.67, 4.68):** one click starts everything and opens the dashboard; A2A gets past Docker's
  `engine.sock` error; Claude Code sessions that were already open are connected; Apache 2.0 licence. App and server updated on the owner's
  computer after an encrypted backup. Reporter tests 759 of 763 with another project loading the computer; the other four pass alone.
  With the owner's consent Windows trusts the server's own certificate for this account (EXP-4.69); it runs out on 2027-12-25.

- **GitHub on 2026-12-28 (EXP-4.70):** pushed with the owner's approval; the checks ran there for the first time. A2A now also works when started
  from PowerShell 7 (in the source, not in the installed 0.2.7). All 7 jobs pass on `c2bc794`. Open: one uninstall there left the program behind.

- **Antigravity usage, Block 1 on 2026-12-28 (EXP-4.71):** audit only, no product code. Proposal: Antigravity's own OpenTelemetry export instead of
  reading transcripts (`docs/ANTIGRAVITY_USAGE_INTEGRATION_AUDIT.md`). Block 2 followed the same day.
- **Antigravity usage, Block 2 on 2026-12-28 (EXP-4.72):** live check of that export, PASS for the desktop app and the CLI; no product code. The production adapter
  followed the same day (`docs/testing/antigravity-usage/block-2/README.md`).
- **Antigravity usage, the adapter on 2026-12-28 (D-089, EXP-4.73):** built and tried live with `agy`; reporter tests 781 of 782 pass, the other one (registry) passes on its own.
  `a2a remove` now also takes back the agents' usage settings. Not pushed.
- **0.2.8 on 2026-12-28 (EXP-4.73):** installed on the owner's computer after an encrypted backup; history upgraded to schema 8 with every row kept, hooks and
  settings unchanged. With the owner's approval Antigravity's usage is turned on: six user variables, nothing else changed. One real CLI request arrived with
  `agy`'s own numbers. A message from the desktop app arrived too. Open: the server still runs the 0.2.7 dashboard, whose Connections page says Antigravity has no token counts.
- **Token usage page on 2026-12-28 (D-090, EXP-4.74):** one page with filters for period, agent, model and project, estimated API cost and cache savings, coverage per agent, and a
  summary on *Today*. Usage is turned on for all three agents on the owner's computer, with approval; their real numbers match exactly. Committed locally, not pushed and not
  installed. Still open: the running server shows the 0.2.7 dashboard with the old Antigravity text until it is updated.
- **Token usage validated on 2026-12-29 (EXP-4.75):** accuracy, security, speed at 1,000 to 100,000 records, upgrade and all suites passed. Known limit: Claude Code's last report is lost when
  A2A cannot answer within about 2 s of its exit. Installed as 0.2.9 the same day, after a backup; every row kept. Nothing pushed, no server deployed.
- **Time on the Activity page on 2026-12-29 (D-091, EXP-4.76):** how long agents worked, waited for approvals or for the person, idle and unknown time, typical and slowest turns, by agent, model,
  project, session and day, with the filters of *Token usage*. Clock time, nothing counted twice, no scores, no new data except when recording was paused. Installed as 0.2.10 the same day, after a backup; every row kept. Not pushed.
- **Safeguards against silent gaps on 2026-12-29 (D-092, EXP-4.77):** a test build refuses to run on the real data, and A2A says and notes when it runs but cannot open the personal history. Installed as 0.2.11 the same day, after a backup, and pushed with approval.
- **One dashboard for personal use on 2026-12-29 (D-094, EXP-4.79):** the owner's correction to Block 7. The A2A window opens directly in one dashboard with ten pages; no team server, account, browser tab or second window. Team code is hidden,
  not removed. Installed as 0.2.12 after an encrypted backup; every row kept. Committed locally, not pushed. **Approved by the owner on 2026-12-29.**
- **Block 7, beta preparation: everything that can be done on this computer is DONE (2026-12-29).** Release candidate 0.2.12. Not pushed, not released, not tried by anyone else.
  - Done: setup, uninstall and history fixes (D-093, EXP-4.78); the installer proposes *Update* and a wrong privacy text is corrected (EXP-4.80); licence notices, manifest, checksums; draft-only release workflow; README, INSTALLATION,
    RELEASE, CHANGELOG, privacy, security, support, contributing, issue templates; `docs/testing/beta-release/` (checklist, test plan, feedback, readiness, signing, limits). The V1 record is now `docs/V1_RELEASE.md`.
  - Open: push and green checks, rehearsal of the workflow, a second computer, a real restart, real testers (`RELEASE_CHECKLIST.md`). The owner's own app has an earlier build of 0.2.12, without EXP-4.80's three corrections.
  - Signing, read on 2026-12-29: Microsoft's Artifact Signing takes individuals only in the USA and Canada. From India: SignPath Foundation (free, needs a published release and its approval), Certum Open Source in the
    cloud (49 euros), an OV certificate (150 to 300 dollars a year), or the Microsoft Store (free signing for MSIX only). None removes SmartScreen's warning at once except the Store.
  - Parallel activity: a page since D-094, asked for in the owner's list.
  - Owner, in GitHub's settings: private vulnerability reporting, secret scanning and push protection are off; description and topics are empty.

- **Final security remediation: DONE on this computer (2026-12-29, D-095, EXP-4.82).** Release candidate 0.2.13, built; pushed on 2026-12-30 with the owner's approval, not published or installed. All confirmed findings of the final audit are corrected and their reproductions fail.
  - GitHub: private vulnerability reporting, secret scanning and push protection are on, with the owner's approval.
  - Accepted for a small beta: no signature (openly said); the token usage address is readable by Codex's sandbox accounts; Linux-only Rust advisories.
  - Encrypted copies of the old readable backups exist and were restored as a test. The originals are untouched.
  - Open, needs others: second computer, another Windows account, a real restart, Windows' download warning.
- **Release rehearsal: DONE (2026-12-30, EXP-4.83).** The workflow built 0.2.13 and made no tag, draft or release; its files were checked. The first attempt stopped at three reporter tests that gave up too early; corrected, the program is unchanged.

- **Release preparation (2026-12-30):** the owner approved the tag `v0.2.13` and a draft pre-release of an unsigned Windows beta. Publication waits for the owner's acceptance test. The draft exists and its files are checked (EXP-4.84).

## Next step
The owner decides on: GitHub's description and topics; whether their own computer stops sending agent states to the local server; deleting the 77 old readable backup files, of which an encrypted copy exists;
using GitHub's no-reply address for new commits (the current address is in all public ones, and history is not rewritten).
The live TLS key was limited and replaced on 2026-12-25 with the owner's approval. The owner decides on: code signing for a later version.
Codex's `/hooks` review stays untested (accepted by the owner, 2026-12-21). The owner decides on each push and on releasing.
- **Calendar tooltip: DONE, awaiting review (2027-01-01, EXP-4.85).** Version 0.2.14 in the source, not built, installed, tagged or released. Tag `v0.2.13` and its draft are untouched. The release description `docs/releases/v0.2.14.md` is still to be written.
