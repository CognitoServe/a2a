# Progress

Last updated: 2026-12-18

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
| Production technology stack | Reporter: Node.js, TypeScript strict, `node:test`, npm (D-012). Server, database, transport, dashboard: undecided |
| Stage 1.1 reporter project initialization and event schema | **Approved and complete** (105/105 tests; D-013, D-014) |
| Stage 1.2 input validation and privacy enforcement | **Executed — awaiting external review** (243/243 tests; P-004, P-005) |
| Application implementation | Reporter library only: schema v1, validation, bounded parsing, allow-list extraction, session_ref derivation. No storage, networking or hook registration |

## Open verification items
- Non-blocking behaviour of async hooks: demonstrated in `-p` mode (EXP-0.2.6). Async hooks still running at
  session end are terminated and their events lost.
- Hook delivery reliability: preliminary only (EXP-0.2.4, 5 sequential runs). Overhead: none detectable in 3 runs
  per configuration (EXP-0.2.6); not shown to be zero.
- SessionEnd delivery in `-p` mode: not observed in 6 sessions (EXP-0.2.3, EXP-0.2.4); teardown termination is a
  plausible but unverified cause. In a Claude Code Desktop session ended by archiving it was delivered (EXP-0.2.7,
  1 session).
- Desktop compatibility: one desktop session only (EXP-0.2.7); repeatability and other end paths untested.
  Desktop payloads carry more keys than CLI 2.1.168 (names unknown).
- Hook failure isolation: preliminary (EXP-0.2.5, async SessionStart only, one run per mode). Context injection
  checked at output level only; hook failures are not surfaced by the CLI in `-p` text mode.
- Timeouts and teardown reliability: separate experiments, each requiring its own approval.
- Codex hook/event mechanism: not investigated; `provider` currently allows only `claude-code`.
- Claude Code `session_id` format: UUID form (8-4-4-4-12 hex) checked only against local transcript file names,
  with digits masked (no IDs read), on the assumption that file names equal session IDs. Not yet checked
  against live hook payloads (the EXP probes stored presence only).
- Session key storage: requirements defined (`docs/ARCHITECTURE.md`); not implemented.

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

## Next step
External review of Stage 1.2. No further stage is approved.
