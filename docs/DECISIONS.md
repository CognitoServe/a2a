# Architectural Decision Log

Statuses: **Accepted** (approved), **Proposed** (awaiting approval), **Superseded**, **Rejected**.
Proposed technology choices are never recorded as Accepted.

---

## D-001 — V1 is strictly observational
- **Context:** The long-term product includes agent control, but control introduces risk of disrupting agents.
- **Decision:** V1 only observes agents. No remote control, no behaviour modification, no blocking hook decisions.
- **Reasoning:** Observation delivers value while honouring the top requirement: never disrupt an agent.
- **Alternatives:** Ship limited control in V1.
- **Trade-offs:** Less functionality in V1; control features must be designed later on a proven base.
- **Status:** Accepted.

## D-002 — Non-disruption and non-leakage are the top-priority requirements
- **Context:** The product runs alongside developers' agents and sees sensitive data.
- **Decision:** "Never disrupt someone's agent" and "Never leak sensitive information" override all other requirements.
- **Reasoning:** A single disruption or leak destroys trust in a monitoring tool.
- **Alternatives:** Treat them as ordinary non-functional requirements.
- **Trade-offs:** Some features or data may be unavailable; extra testing cost.
- **Status:** Accepted.

## D-003 — V1 supports Claude Code and Codex
- **Context:** Teams use multiple coding agents.
- **Decision:** V1 supports exactly Claude Code and Codex.
- **Reasoning:** Approved product scope.
- **Alternatives:** Claude Code only; more agents.
- **Trade-offs:** Requires a provider-independent event model from the start.
- **Status:** Accepted.

## D-004 — Self-hosted, single-command Docker deployment
- **Context:** Teams must keep agent metadata within their own infrastructure.
- **Decision:** The server is self-hosted and deployed with a single Docker command (V1 feature 11).
- **Reasoning:** Approved V1 specification.
- **Alternatives:** SaaS; native installers.
- **Trade-offs:** Teams operate the server themselves.
- **Status:** Accepted. Container composition and supported hosts remain open.

## D-005 — Privacy enforcement and failure isolation start with the first reporter
- **Context:** Retrofitting privacy and isolation is error-prone.
- **Decision:** Local allow-list privacy enforcement and failure isolation are part of Stage 1, not later stages.
- **Reasoning:** Prevents raw data from ever being persisted or transmitted, even in early builds.
- **Alternatives:** Add privacy in Stage 7.
- **Trade-offs:** Slower first reporter delivery.
- **Status:** Accepted.

## D-006 — Production technology stack remains undecided until evidence exists
- **Context:** No experiments have yet compared languages, databases, transports or frameworks.
- **Decision:** No production stack is selected. Choices require experimental evidence and approval.
- **Reasoning:** Avoids premature commitment and unnecessary dependencies.
- **Alternatives:** Pick a familiar stack now.
- **Trade-offs:** Slower start; prevents early prototyping on a chosen stack.
- **Status:** Accepted. Partly superseded for the local reporter by D-012; server, database, transport and
  dashboard technology remain undecided.

## D-007 — Step-wise, approval-gated workflow
- **Context:** Work is designed and reviewed externally, then implemented by Claude Code.
- **Decision:** Each step is designed with acceptance criteria, implemented and tested by Claude Code with an evidence-based report, then reviewed for correctness, security and architecture before the next step.
- **Reasoning:** Keeps scope tight and every change verified.
- **Alternatives:** Continuous, unreviewed implementation.
- **Trade-offs:** Slower iteration.
- **Status:** Accepted.

## D-008 — Approved V1 status model; Stop is not success
- **Context:** Dashboard and alerts need a shared status vocabulary.
- **Decision:** Six statuses: Working, Needs approval, Your turn, Failed, Lost contact, Ended. A `Stop` event
  means "Your turn" and does not establish successful task completion.
- **Reasoning:** Approved V1 specification; agents can stop without having completed a task.
- **Alternatives:** Treat `Stop` as "Done"/success.
- **Trade-offs:** No V1 status claims task success. Event-to-status mapping is still open.
- **Status:** Accepted.

## D-009 — Cloud agent sessions excluded from V1
- **Context:** Agents can run locally or in cloud sessions.
- **Decision:** V1 observes only locally running Claude Code and Codex sessions.
- **Reasoning:** Approved V1 specification.
- **Alternatives:** Include cloud sessions.
- **Trade-offs:** Teams using cloud agents get no visibility of them in V1.
- **Status:** Accepted.

## D-010 — Three sharing levels with status-only default
- **Context:** Observation must not leak sensitive information between team members.
- **Decision:** Sharing levels are nothing, status only (default) and full detail.
- **Reasoning:** Approved V1 specification; privacy-preserving default.
- **Alternatives:** Full detail by default; per-field settings.
- **Trade-offs:** Less visibility by default. The exact fields per level are open.
- **Status:** Accepted.

## D-011 — Custom security review skill named `a2a-security-review`
- **Context:** A project skill named `security-review` replaces Claude Code's built-in `/security-review`
  command in local sessions (documented skill name-resolution behaviour).
- **Decision:** The project skill is named `a2a-security-review`; the built-in is preserved.
- **Reasoning:** Avoids shadowing a built-in command.
- **Alternatives:** Keep `security-review` and override the built-in.
- **Trade-offs:** Longer command name.
- **Status:** Accepted.

## D-012 — Reporter technology: Node.js, TypeScript (strict), Node.js test runner, npm
- **Context:** Stage 0 showed that Claude Code runs Node.js hook processes reliably on the target machine
  (EXP-0.2.1–0.2.7). The reporter needs a language for hook adapters and local processing.
- **Decision:** The local reporter uses Node.js, TypeScript with `strict` mode, the built-in `node:test` runner
  and npm. Only the reporter is covered; the server stack is not decided here.
- **Reasoning:** Node.js is already required and proven as a hook runtime; TypeScript adds compile-time
  checking; `node:test` and `node:assert` avoid a test-framework dependency.
- **Alternatives:** Plain JavaScript (no type checking); Python (start-up cost unmeasured, not used in
  experiments); Go/Rust single binaries (no evidence yet, extra toolchain); Jest/Vitest (extra dependencies).
- **Trade-offs:** A compile step is needed; TypeScript types give no runtime guarantees, so all untrusted
  input needs explicit runtime validation; Node.js start-up cost per hook is not yet measured.
- **Status:** Accepted (externally approved with Stage 1.1).

## D-013 — Reporter package layout and tooling (Stage 1.1)
- **Context:** Stage 1.1 initializes the repository and the reporter project.
- **Decision:** One Git repository at the project root; the reporter is a self-contained npm package
  in `reporter/` (`src/`, `test/`, compiled to `dist/`). TypeScript 7.1.2 (current release, native compiler)
  and `@types/node` 24.19.5 are the only dependencies, both development-only and pinned exactly with a
  committed lockfile; they were installed with `--ignore-scripts`. Tests are compiled with `tsc` and run with
  `node --test`. `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` and related checks are enabled
  in addition to `strict`.
- **Reasoning:** Keeps the reporter isolated from future server and dashboard code; zero runtime dependencies;
  testing the compiled JavaScript tests what will actually run.
- **Alternatives:** A single root package or npm workspaces (premature with one package); TypeScript 6.0.3
  (single package, JavaScript-based, but the older line); running `.ts` tests directly with Node's type
  stripping (no type check of tests).
- **Trade-offs:** TypeScript 7 installs one platform-specific binary package (`@typescript/typescript-win32-x64`
  here) and is a new major release; `@types/node` adds `undici-types`. Four packages in total. Node.js >= 24
  is declared because only v24.5.0 has been tested.
- **Status:** Accepted (externally approved with Stage 1.1; formerly P-002).

## D-014 — Normalized event schema v1 and hand-written runtime validation (Stage 1.1)
- **Context:** Stage 1.1 defines the internal event schema and its runtime validation.
- **Decision:** A closed six-field schema (`schema_version`, `event_id`, `provider`, `session_ref`,
  `event_type`, `observed_at`; see `docs/ARCHITECTURE.md`) validated by a hand-written validator with no
  dependencies. Validation errors contain only a fixed code and a schema field name, never input values or
  unexpected key names. `session_ref` must be 64 lowercase hex characters, which rejects raw provider session
  IDs (UUIDs). Provider-specific definitions live in `src/providers/` and only map event names.
- **Reasoning:** The schema is small enough that a validator library (Ajv, Zod) would add dependencies and
  supply-chain exposure without benefit; error output is fully under control for privacy.
- **Alternatives:** JSON Schema + Ajv; Zod; TypeScript types only (rejected: no runtime check).
- **Trade-offs:** Validation logic must be maintained by hand and kept in step with the TypeScript type (a
  compile-time check ties the field list to the interface). Errors are less descriptive by design.
- **Status:** Accepted (externally approved with Stage 1.1; formerly P-003).

## D-015 — Session reference derivation and session key handling (Stage 1.2)
- **Context:** `session_ref` must correlate a session's events without revealing the provider session ID.
- **Decision:** `session_ref = hex(HMAC-SHA256(key, "a2a:session_ref:v1" NUL provider NUL
  providerSessionId))`. The key is 32 bytes from `crypto.randomBytes`, imported as a Node.js secret
  `KeyObject`; all-zero material and any other length are rejected. Key generation (`session-key.ts`) and
  derivation (`session-ref.ts`) are separate modules. Storage is specified (`docs/ARCHITECTURE.md`) but not
  implemented.
- **Reasoning:** A keyed hash cannot be reversed or confirmed by brute force over the small UUID-shaped ID
  space without the key, unlike a plain hash. The label versions the construction; including the provider
  prevents cross-provider collisions. `KeyObject` keeps key bytes out of `String`, `JSON` and `inspect` output.
- **Alternatives:** Plain SHA-256 (confirmable by anyone holding a candidate session ID); random per-session
  IDs held in a local mapping (needs shared state between hook processes); truncated references (shorter, but
  higher collision risk and inconsistent with schema v1).
- **Trade-offs:** References depend on the key: losing or rotating it breaks correlation of in-flight sessions,
  and the same session on two installations gets different references. Correctness depends on persistent
  key storage, not yet implemented.
- **Status:** Accepted (externally approved with Stage 1.2.2; formerly P-004).

## D-016 — Claude Code hook ingestion: bounded, allow-listed, fail-closed (Stage 1.2)
- **Context:** Raw hook payloads contain prompts, paths, tool data and possibly credentials.
- **Decision:** raw input is limited to 1 MiB of UTF-8 (checked before decoding or parsing), must be
  valid UTF-8 and a JSON object. Only `hook_event_name` (one of the six supported events) and `session_id`
  (UUID format, 8-4-4-4-12 hex) are read, as own data properties; all other fields are ignored and never
  copied. Any failure yields a fixed error code (optionally one allow-listed field name) and no event; the
  assembled event is re-validated against schema v1 before it is returned.
- **Reasoning:** Allow-listing tolerates the extra keys seen in desktop payloads (EXP-0.2.7) while never
  touching sensitive fields; failing closed means an unexpected format loses an event rather than leaking data.
- **Alternatives:** Deny-list redaction of known sensitive fields (misses new fields); accepting any
  non-empty session ID string (wider input to the HMAC, less protection against misplaced data).
- **Trade-offs:** A future Claude Code change to the session ID format or event names drops events until the
  reporter is updated. Only schema v1 fields are produced; tool names, sources and end reasons are not yet
  captured.
- **Status:** Accepted (externally approved with Stage 1.2.2; formerly P-005).

## D-017 — Stage 1.2.2 security audit remediation
- **Context:** The Stage 1.2 read-only security audit (PASS WITH CONDITIONS, no confirmed vulnerability)
  found that case variants of one session ID gave different references, duplicate keys were silently
  resolved to the last value, a crypto library failure was reported as `invalid_key`, and BOM handling
  differed between bytes and string input.
- **Decision:** Proposed:
  1. The Claude Code adapter lowercases the validated UUID `session_id` before derivation;
     `deriveSessionRef` itself stays provider-neutral and uses its input as given.
  2. Input in which `session_id` or `hook_event_name` occurs more than once as a top-level key (including
     escaped spellings) is rejected with `duplicate_field`. Detection is a short linear scan (about 50 lines with comments) that runs only
     after `JSON.parse` has accepted the text: it skips string tokens (honouring backslash escapes), tracks
     bracket depth, treats a depth-1 string followed by `:` as a key, and decodes keys containing escapes with
     `JSON.parse`. Duplicates of other keys and of nested keys are accepted.
  3. `importSessionKey` and `deriveSessionRef` return `internal_error` when the crypto library throws on
     valid arguments; `invalid_key` means only that the key itself is invalid.
  4. One leading byte order mark is ignored for both input types (the `TextDecoder` already did this for
     bytes); it still counts towards the 1 MiB limit.
- **Reasoning:** (1) UUIDs are case-insensitive, so one canonical form keeps correlation stable. (2) The
  `JSON.parse` reviver runs on the final object and cannot see duplicates; a regex is unreliable against
  strings and escapes and is excluded by the stage brief; a full custom parser would be far more code to get
  right. Relying on `JSON.parse` for validity reduces the scan to recognising strings and brackets in input
  already known to be valid JSON. (3) Separate codes let a future reporter distinguish a broken key from a
  broken runtime without exposing details. (4) RFC 8259 §8.1 allows ignoring a BOM, and accepting it for one
  type but not the other was arbitrary.
- **Alternatives:** Reject every duplicate key anywhere (would drop events over fields the reporter never
  reads); a full custom JSON parser (more code and risk); rejecting a BOM for both types (drops events over
  a harmless prefix); lowercasing inside `deriveSessionRef` (would impose UUID semantics on future providers).
- **Trade-offs:** The scan relies on the precondition that `JSON.parse` accepted the same text; it is
  private to `input.ts` and called only after parsing. Inputs are scanned twice (parse, then scan), both
  linear in at most 1 MiB. The `session_ref` of an uppercase session ID changes from its Stage 1.2 value;
  no references are stored yet, so nothing is migrated.
- **Status:** Accepted (externally approved with Stage 1.2.2; formerly P-006).

## D-018 — Normalized failure and permission events; schema version unchanged (Stage 1.3)
- **Context:** EXP-1.3 reproduced `PostToolUseFailure`, `StopFailure` and (on 2.1.352) `PermissionRequest`.
  The approved status model (D-008) has "Needs approval" and "Failed" ("Agent turn encountered a failure").
- **Decision:** add three `event_type` values and map them in the Claude Code adapter:
  `PostToolUseFailure` → `tool_use_failure`, `PermissionRequest` → `permission_request`, `StopFailure` →
  `agent_turn_failure`. No fields are added: tool names, error categories, error text and permission
  details are not captured. `schema_version` stays `1`. Unverified events (`PermissionDenied`,
  `Notification` and others) stay unsupported.
- **Reasoning:** Separate types keep a tool failure (the turn continues) apart from an agent turn failure
  (the turn ended), as observed. `permission_request` names what was observed — a decision was needed — and
  not who answered or how. Keeping the six-field schema preserves the privacy boundary. The version is not
  bumped because the change only adds enum values and no event has been stored, sent or read by any
  consumer yet.
- **Alternatives:** Bump `schema_version` to 2 (correct once consumers exist; churn without benefit now);
  add an error-category field for `StopFailure` (allow-listable, but only one value was reproduced);
  map `Notification` `permission_prompt` to `permission_request` (not observed).
- **Trade-offs:** On Claude Code 2.1.168, approval requests are invisible in `-p` mode. Once events are
  stored or transmitted, any further `event_type` change must bump `schema_version`.
- **Status:** Accepted (externally approved with Stage 1.3; formerly P-007).

## D-019 — Persistent session key storage on Windows (Stage 1.4.1)
- **Context:** D-015 needs one persistent key per user per installation (key storage requirements 1–9).
- **Decision:** store the key at `%USERPROFILE%\.a2a\session-key\key.bin` (69-byte versioned file
  with a SHA-256 checksum). Create it atomically by writing into a staging directory that is first
  restricted to the current user, then renaming the directory into place. Protect it with an explicit,
  protected DACL (owner and sole Allow entry = current user) applied and verified through Windows
  PowerShell `Set-Acl`/`Get-Acl`, checked as SDDL on every load together with link and hard-link checks.
  Never repair or replace a missing, unreadable, corrupt or insecure key; distinguish first run (no key
  directory) from loss (key directory without a valid key). Other platforms return `unsupported_platform`
  until their protection is implemented behind the same interface.
- **Reasoning:** `%LOCALAPPDATA%` is redirected for processes of the packaged desktop app (EXP-1.4.1), which
  would split the key between desktop and terminal hooks; the user profile root is not. A directory rename
  is the only built-in atomic "create if absent" for a directory with content, and it never replaces an
  existing one. Node.js has no ACL API and POSIX modes are ignored on Windows, so the OS's own PowerShell
  cmdlets are used instead of a native dependency; SDDL avoids parsing localized `icacls` output.
- **Alternatives:** `%LOCALAPPDATA%\A2A` (split by virtualization); DPAPI (`ProtectedData`) encryption of
  the key at rest (also needs PowerShell or a native module; adds no protection against the same user, which
  is the trust boundary here; can be evaluated later); `icacls` (faster but its output is localized); a
  native addon or npm ACL package (dependency and supply-chain cost); a lock file plus in-place write (more
  failure states than rename).
- **Trade-offs:** ~0.35 s per load (one PowerShell call), ~1.1 s on first run. Administrators and SYSTEM
  can still take ownership or read the file (inherent in Windows). Deleting the whole key directory resets
  the key. Elevated (administrator-token) runs, macOS and Linux are not supported yet. Leftover staging
  directories from a killed first run are ignored but not removed.
- **Status:** Accepted (externally approved with Stage 1.4.1; formerly P-008).

## D-020 — Durable local event queue: one file per event (Stage 1.4.2)
- **Context:** Normalized events must survive restarts until a later stage sends them, without a database
  or dependencies (D-012), and with concurrent hook processes as writers.
- **Decision:** a directory queue under `<root>\queue\` with one JSON record per event named
  `<observed_at>_<event_id>.json`; atomic publish by hard link from a private temporary file; reads in name
  order without deletion; deletion only by explicit acknowledgement; bad records quarantined, not deleted;
  a count bound (`maxEvents`, default 10,000) that rejects new events with `queue_full` instead of evicting;
  owner-only protection reusing the key store's Windows ACL mechanism (extended with `verifyAll` to check
  several paths in one call). Delivery is at least once; ordering is by observation time then event ID.
- **Reasoning:** One file per event needs no locking, no log compaction and no recovery pass: a record either
  exists completely or not at all, and concurrent writers never touch the same file. Hard links give an
  atomic create-if-absent for files (verified under contention); rename does not, because it replaces files.
  A count bound is enough to bound bytes because records have a fixed maximum size. Rejecting instead of
  evicting never loses an already-accepted event.
- **Alternatives:** One append-only log file (needs cross-process locking or risks interleaved writes, plus
  compaction for acknowledgements); SQLite via `node:sqlite` (stability in Node 24 not checked here; a database file with
  its own locking and durability semantics — revisit if volumes grow); an embedded key-value package
  (dependency); evicting the oldest events on overflow (silent loss of accepted events).
- **Trade-offs:** Each enqueue lists the records directory (O(n) names) for the duplicate check and the
  bound; each batch read reads up to `limit` records plus any bad ones before them. Opening costs one
  PowerShell ACL check (~0.35 s). No directory `fsync` on Windows, so durability across power loss is not
  guaranteed and acknowledgements may be undone (at-least-once). Quarantined records accumulate until removed
  manually and count towards the bound.
- **Status:** Accepted (externally approved with Stage 1.4.2; formerly P-009).

## D-021 — Persistent reporter process with an owner-restricted named pipe (Stage 1.5.1)
- **Context:** Loading the key and opening the queue in every hook process costs ~0.7 s of PowerShell ACL
  checks per hook (Stages 1.4.1, 1.4.2). A long-lived process can do this once.
- **Decision:** one reporter process per A2A root that loads the key and opens the queue once and
  accepts event metadata over `\\.\pipe\a2a-reporter-<hash of root>`. Immediately after listening, the
  pipe's default DACL is replaced with Deny NETWORK, an OWNER RIGHTS read-permissions entry and one Allow
  entry for the current user, and verified exactly (EXP-1.5.1, EXP-1.5.2; amended by Stage 1.5.2); start-up
  fails closed otherwise, and connections made before ready are closed. Each connection is mutually authenticated with a per-run secret kept in the owner-only
  `<root>\reporter\` directory (HMAC over both nonces, distinct server and client labels), and the client
  sends data only after the server's proof. Requests carry exactly `hook_event_name` and `session_id`
  (bounded 1 KiB frames, one request per connection) and are normalized and stored by the existing modules.
  Rejections are counted per fixed reason and saved to `counters.json` (R8, reporter side).
- **Reasoning:** Named pipes are local-only and ACL-controlled; Node.js cannot set a pipe's security
  descriptor, but a client connection with `ChangePermissions` can, and the result is checkable. The DACL
  stops other users; the secret additionally stops a process that occupies the pipe name (possible after a
  crash, since the name is predictable) from receiving session IDs, and costs no PowerShell call per hook.
  Sending only the two allow-listed fields keeps raw payloads out of IPC. Exclusive pipe creation gives
  single-instance operation without a lock file.
- **Alternatives:** TCP on localhost (reachable by every local user; needs its own authentication);
  per-hook key and queue access (~0.7 s per hook); relying on the default pipe DACL (Everyone read);
  a random pipe name per run (squatting before start still possible, discovery file needed anyway); a
  native addon to set the security descriptor at creation (dependency); DACL only, without the secret
  (no protection against a name squatter).
- **Trade-offs:** The DACL is replaced a moment after the pipe is created; until then the default DACL
  applies, but no secret exists and requests are refused. Start-up takes ~2.2 s (3.9 s on first run). A crashed reporter must
  be restarted by something (no supervisor yet), and its pipe name can be occupied by another user's
  process while it is down (denial of service; no data is disclosed). Counters can lose ~1 s on a crash.
  Administrators and SYSTEM can still read the secret file. Windows only.
- **Status:** Accepted (externally approved with Stages 1.5.1 and 1.5.2; formerly P-010).

## D-022 — Lightweight hook entry point (Stage 1.5.3)
- **Context:** Hooks must never disrupt the agent (priority 1) and must stay cheap; the key and queue live
  in the reporter process (D-021).
- **Decision:** a Node.js executable (`hook-main.js`, started through the `hook.js` launcher since Stage 1.6) that reads stdin with the 1 MiB limit
  enforced while reading (draining any excess without buffering), extracts only the validated event name
  and session ID, sends them with the authenticated IPC client, never touches the key or the queue, ends
  itself after 2 s, always exits 0 and writes nothing to stdout or stderr. Failures the reporter cannot see
  are appended as fixed-format lines (time, reason code) to a 64 KiB-capped file in the existing
  owner-only reporter directory; nothing is retried or spooled.
- **Reasoning:** Draining instead of closing stdin avoids a broken pipe on the writer side. A fixed
  lifetime bounds the worst case independently of stdin and of the reporter. Spooling undeliverable events
  would need durable, protected storage in the hook (the cost the reporter process removed); a bounded
  diagnostics line keeps loss visible without that. The reporter already counts what it rejects.
- **Alternatives:** Closing stdin at the limit (risk of EPIPE in the writer); retrying delivery (adds
  latency to every hook while the reporter is down); spooling metadata to a hook-owned queue (needs ACL
  checks or a pre-created protected directory per hook); a compiled native binary (dependency/toolchain).
- **Trade-offs:** Events are lost whenever no reporter answers. The diagnostics file is unrotated and
  stops growing at 64 KiB; it is not yet read by anything. ~75 ms per event, mostly Node start-up. The 2 s
  lifetime is a proposal, not measured against Claude Code's own hook timeouts.
- **Status:** Accepted with conditions (externally approved with Stage 1.5.3; formerly P-011). Conditions:
  launcher for module-loading failures (R1) and a diagnostics ACL test (R3), both added in Stage 1.6.

## D-023 — Hybrid hook registration: terminal events synchronous, the rest asynchronous (Stage 1.6.1)
- **Context:** EXP-1.6.1 (5 sessions per configuration on 2.1.353 and 2.1.168): all-async lost the final `Stop`
  in 10/10 sessions and `SessionEnd` in 5/5 on 2.1.168 (67–83 % delivery); all-sync and hybrid delivered 100 %
  with no out-of-order terminal events.
- **Decision:** register `node <install>/dist/src/hook.js` for the nine supported events with `Stop`,
  `StopFailure` and `SessionEnd` synchronous and `SessionStart`, `UserPromptSubmit`, `PreToolUse`,
  `PostToolUse`, `PostToolUseFailure` and `PermissionRequest` asynchronous (`async: true`), each with a
  `timeout` above the hook's 2 s lifetime.
- **Reasoning:** Only the terminal events were lost under async, and they fire at the end of a turn or session,
  so making only them synchronous fixes delivery while keeping the hooks around tool calls off the agent's
  path. Same delivery as all-sync with less added latency (2.1.168 medians: +0.14 s vs. +0.60 s).
- **Trade-offs:** Each turn end and session end waits for the hook (~0.1–0.2 s measured; worst case ~2 s while
  the reporter misbehaves). Async events can still be lost if a session ends while they run (not observed).
  `StopFailure` was not exercised in EXP-1.6.1. Evidence is `-p` mode only.
- **Status:** Accepted (externally approved with Stage 1.6.1; formerly P-013). Not yet applied: no hook is
  registered permanently.

## D-024 — Server stack: Node.js, TypeScript strict, Fastify, node:test (Stage 2.1)
- **Context:** The Stage 2.1 task specified the server technology.
- **Decision:** A separate `server/` npm package: Node.js (>= 24), TypeScript strict (7.1.2, same settings as the
  reporter), Fastify 5.12.10 (exact version) and `node:test` with Fastify's `inject` for integration tests.
- **Trade-offs:** Fastify is the first runtime dependency (50 packages in its tree; `npm audit`: 0
  vulnerabilities at installation, 2026-12-19). The reporter keeps no runtime dependencies.
- **Status:** Accepted (specified by the approved Stage 2.1 task).

## D-025 — Server ingestion design (Stage 2.1)
- **Context:** Stage 2.1 requires a separate server package with batch ingestion, shared validation,
  bounded input, temporary token authentication and no persistence.
- **Decision:**
  - **Shared schema by compilation, not by package:** the server's TypeScript build includes the reporter's
    `event.ts` and `validate.ts` (both dependency-free) through relative imports (`rootDir: ".."`), instead of
    copying them or introducing a workspace or a third package.
  - **Response contract:** HTTP 200 with per-event `accepted`/`rejected` results and `"stored": false` for any
    well-formed batch; envelope errors as 4xx with fixed codes; rejected events referenced by index only.
  - **Limits:** 1 MiB body, 1,000 events per batch (the reporter's batch maximum), 10 s request timeout.
  - **Development authentication:** one static bearer token from the environment, required for start-up,
    checked before the body is read; loopback binding only until TLS exists.
- **Reasoning:** One validator for both sides without moving approved reporter code. Index-only rejections and
  fixed codes keep input out of responses. `stored: false` prevents a client from deleting queued events on a
  response that does not mean durability. Checking the token first avoids parsing unauthenticated bodies.
- **Alternatives:** A shared third package or npm workspaces (more structure now; may be preferable once the
  server needs more shared code); 202 Accepted (suggests later processing); echoing event IDs of rejected
  events (input-derived); binding to all interfaces by default (token in clear text on the network).
- **Trade-offs:** Server builds depend on the `reporter/src` directory layout (the Docker build context must
  include it). Duplicate JSON keys inside an event are collapsed by `JSON.parse` (last wins) before
  validation, unlike the reporter's hook-input parser. 200 for an all-rejected batch requires clients to read
  the results.
- **Status:** Accepted (externally approved with Stage 2.1; formerly P-014).

## D-026 — Database: PostgreSQL (Stage 2.2)
- **Context:** The Stage 2.2 task specified PostgreSQL for event persistence.
- **Decision:** PostgreSQL stores the server's event history. Development and tests used PostgreSQL 18.1.
- **Status:** Accepted (specified by the approved Stage 2.2 task). Version support, deployment (Docker image)
  and backups are not yet decided.

## D-027 — Persistence and deduplication design (Stage 2.2)
- **Context:** Stage 2.2 requires PostgreSQL persistence with pooling, versioned migrations, `event_id` as a
  unique constraint, transactional batches, idempotent retries, durable acknowledgement only after commit,
  sanitized database errors and graceful shutdown.
- **Decision:**
  - **Driver:** `pg` (node-postgres) 8.23.1, exact version, with its built-in pool (at most 10 connections,
    5 s connect and statement timeouts, 10 s idle-in-transaction timeout, `application_name` `a2a-server`).
    Every pooled client gets an `error` listener (EXP-2.2: otherwise a lost connection stops the process).
  - **Schema (migration 0001):** table `events` with the six normalized fields as typed columns
    (`event_id uuid PRIMARY KEY`, `observed_at timestamptz`, …) plus `received_at` (server clock), a
    `session_ref` format check and an index on `(session_ref, observed_at)`. No raw payload or request data.
  - **Migrations:** files `server/migrations/NNNN_name.sql`, applied in order at server start-up, each in its
    own transaction with its `schema_migrations` row (version, name, SHA-256 checksum over LF-normalized
    content); a session advisory lock serializes concurrent start-ups; a changed or missing applied migration
    refuses start-up (`migration_mismatch`). About 100 lines instead of a migration library.
  - **Ingestion:** one transaction per batch: `INSERT ... ON CONFLICT (event_id) DO NOTHING` in `event_id`
    order (consistent lock order), then a typed comparison of the existing rows; deadlocks and serialization
    failures retried up to 3 times. An identical stored event is a `duplicate` (acknowledged, nothing written);
    a different one is rejected as `conflicting_event_id` and the stored row is kept. The same rule applies to
    repeats within one batch, replacing D-025's `duplicate_event_id`.
  - **Response contract:** 200 only after `COMMIT`, with `"stored": true` and per-event `accepted` (stored by
    this request), `duplicate` (already stored) or `rejected`; counts `accepted`, `duplicates`, `rejected`. A
    client may delete an event from its queue on `accepted` or `duplicate`. Database failures roll the batch
    back and return `503 storage_unavailable` (connection, resource, shutdown, timeout, exhausted retries;
    retry later) or `500 internal_error` (anything else); messages are never returned or logged.
  - **Storage rule:** events with an `observed_at` in year 0000 are rejected (`invalid_value`, `observed_at`)
    before the transaction, because PostgreSQL cannot store them and one would fail every retry of its batch.
  - **Shutdown:** `app.close()` stops new requests (503 while closing), lets in-flight ones finish with
    `connection: close`, then ends the pool.
  - **Tests:** every suite that needs a database creates its own throwaway cluster with `initdb`; the suites fail
    (`postgresql_unavailable`) instead of skipping when PostgreSQL binaries are missing.
- **Reasoning:** A primary key gives the unique constraint and the concurrency behaviour verified in EXP-2.2;
  comparing all six fields separates retries from genuine ID collisions without trusting either copy;
  acknowledging only after commit makes `accepted`/`duplicate` safe deletion signals for the reporter.
- **Alternatives:** `postgres` (porsager) or `pg-native` drivers; a migration library such as
  `node-pg-migrate`; `INSERT ... ON CONFLICT DO UPDATE` (would rewrite rows); a content hash column instead of
  field comparison; storing the server-side rule in the shared validator (changes approved reporter code).
- **Trade-offs:** 13 more runtime packages (61 in total, `npm audit` 0 vulnerabilities, no install scripts).
  The year-0000 rule exists only on the server, so the reporter and server disagree on that one value (moving
  it into the shared validator needs a separate approved step). Migrations run with the application's database
  role, which therefore needs DDL rights. Database failures are not logged anywhere, so operators see only
  503/500 responses. The database URL may point at a non-loopback host without TLS unless the URL sets
  `sslmode`.
- **Status:** Accepted (externally approved with Stage 2.2; formerly P-015).

## D-028 — Reporter-to-server delivery (Stage 2.3)
- **Context:** Stage 2.3 requires a background sender in the reporter process: bounded batches, the
  development token, deletion only of acknowledged events after validating the response, retention after
  failures, exponential backoff with jitter, no overlapping cycles, permanent rejections neither retried
  forever nor deleted, sanitized statistics, loopback development connections only.
- **Decision:**
  - **Transport:** `node:http`, one connection per request (`agent: false`, `connection: close`), a 10 s hard
    deadline per request, responses over 1 MiB refused. Destination `http://` with `127.0.0.1`, `[::1]` or
    `localhost` (mapped to 127.0.0.1) only; no TLS, credentials in the URL, path or query.
  - **Configuration:** `A2A_DEV_TOKEN` (enables delivery; same format as the server's) and `A2A_SERVER_URL`
    (default `http://127.0.0.1:8787`); invalid values stop start-up with exit 2 and a fixed code. The token is
    deleted from the process environment before anything else runs and kept only in memory.
  - **Cycle:** read up to 100 events (configurable 1–1,000), send exactly their six fields, validate the
    response strictly (`stored: true`, exact keys, one result per event in order with matching `event_id`,
    consistent counts). Then delete the `accepted` and `duplicate` events and set the `rejected` ones aside;
    anything else (network error, timeout, non-200, invalid response) changes nothing in the queue.
  - **Permanent rejections:** the records are moved unchanged into the queue's quarantine as
    `<record>.<uuid>.rejected` (new `EventQueue.setAside`), counted, and never resent or deleted automatically.
  - **Scheduling:** one cycle at a time (callers join the running one); after a delivery, the next cycle runs at
    once to drain the queue; when idle, a poll every 5 s and a wake-up after each newly queued event; after a
    failure, exponential backoff with equal jitter (1 s base, doubling, 60 s cap; between half and all of the
    delay), reset by a successful cycle. On close, a running request gets 1 s, then is aborted (its events
    stay queued).
  - **Statistics:** counts only (batches, accepted, duplicate, rejected, failures per fixed reason,
    consecutive failures), in memory and in `<root>\reporter\delivery.json`, saved at most once per second
    and at shutdown; reset on each start.
- **Reasoning:** Deleting only what a fully validated, committed response names makes every deletion
  provably safe; at-least-once delivery plus server-side deduplication (D-027) turns every uncertain case
  (lost response, crash, timeout) into a harmless resend. Quarantining rejected events stops retry loops
  without losing evidence. Literal loopback addresses and no connection reuse keep the token on the machine
  and the code small.
- **Alternatives:** `fetch` (built in, but no response size limit before buffering and less control over the
  connection); deleting rejected events (silent loss); retrying rejected events with a cap (still loops for
  events that can never succeed); persisting cumulative statistics across restarts (needs a versioned format
  and recovery rules); full jitter (allows immediate retries).
- **Trade-offs:** An authentication failure, a server bug answering 4xx/5xx, or an invalid response retries
  the same batch forever with capped backoff (events kept; counted). Quarantined rejections accumulate and
  count towards the queue bound until removed by hand. An event set aside because of a server-side rule can
  only be recovered manually. Statistics do not survive restarts. No TLS and no per-reporter credentials, so
  this is for loopback development only.
- **Status:** Accepted (externally approved with Stage 2.3; formerly P-016).

## D-029 — Agent state engine: derived on read from stored events (Stage 3.1)
- **Context:** Stage 3.1 requires a deterministic state engine over stored normalized events that handles
  duplicate, delayed, missing and out-of-order events, recovers from persisted history, never treats a tool
  failure as agent failure or `Stop` as success, never fabricates termination, and keeps Lost contact pending
  heartbeats.
- **Proposal:** a pure function from a session's event set to its status (`server/src/state.ts`), ordered by
  `observed_at`, lifecycle rank and `event_id`, deduplicated by `event_id`; recovery by recomputation from the
  `events` table; no stored state, no new table or dependency. Transition table and ambiguous cases in
  `docs/ARCHITECTURE.md` ("State engine").
- **Alternatives considered:** a persisted, incrementally updated state table (faster reads, but needs its own
  migration and consistency rules and can diverge from the events); applying events in arrival order (not
  deterministic under redelivery and backoff); letting late tool events reopen a finished turn (an asynchronous
  `PostToolUse` arriving after `Stop` would show Working after the agent finished).
- **Trade-offs:** reading all of a session's events on every evaluation (fine for development volumes; Stage 4
  may need a bounded query or cache); depends on reporter clocks; a lost `prompt_submit` hides one turn's
  activity; a lost `session_end` leaves a session in its last status until heartbeats exist.
- **Status:** Accepted (externally approved with Stage 3.1; formerly P-017).

## D-030 — Agent status API (Stage 3.2)
- **Context:** Stage 3.2 requires session list, detail and paginated timeline endpoints with provider and
  status filters, deterministic sorting, attention-first ordering, the development authentication, sanitized
  responses and errors, using the state engine and PostgreSQL, without inventing unavailable metadata.
- **Proposal:** three authenticated read-only `GET` endpoints (`docs/ARCHITECTURE.md`, "Agent status API");
  status derived per request from stored events (D-029); attention order Needs approval, Failed, Lost contact,
  Your turn, Working, Ended, then most recent status change, then `session_ref`; `needs_attention` true for
  Needs approval, Failed and Lost contact only; keyset cursors over that
  order; closed query parameter set; fixed error codes; Fastify `frameworkErrors` answering router errors
  with `malformed_request` (their default body echoes the path, found in this stage).
- **Alternatives considered:** offset pagination (simpler, but pages shift and repeat as sessions change);
  oldest waiting first within a status (longest wait is arguably more urgent; chosen order shows fresh changes
  first, revisit with Stage 4/8 thresholds); a stored status table (contradicts D-029); returning null
  person/repository/branch/task fields (implies the data exists).
- **Correction at approval:** Your turn is a normal status, not an attention status: `needs_attention` is
  false for it (it was true in the executed Stage 3.2). The order itself was already Your turn after the
  attention statuses.
- **Trade-offs:** every list request scans all events; a session can move between pages when its status
  changes mid-walk; one shared
  token grants read access to every session (development only; roles are Stage 7).
- **Status:** Accepted with the correction above (externally approved with Stage 3.2; formerly P-018).

## D-031 — Dashboard foundation (Stage 4.1)
- **Context:** Stage 4.1 requires a desktop-first React, TypeScript, Vite and Tailwind dashboard over
  synthetic fixtures matching the real API contract, without backend connection, authentication or controls.
- **Proposal:** a separate `dashboard/` package (`docs/ARCHITECTURE.md`, "Dashboard"); exact-pinned
  dependencies: runtime `react`, `react-dom` 19.3.1; development `vite` 8.4.4, `@vitejs/plugin-react` 6.3.1,
  `tailwindcss` and `@tailwindcss/vite` 4.3.5, `typescript` 7.1.2, `vitest` 5.1.2, `@testing-library/react`
  16.3.3 and `@testing-library/dom` 10.4.2, `jsdom` 29.1.1 (31.x requires Node 24.15; this machine has
  24.5), `@types/react` 19.3.4, `@types/react-dom` 19.3.0; `npm audit`: 0 vulnerabilities. Fixtures derived
  by the server's own code and guarded by a contract test. Status filter applied client-side over all loaded
  sessions so the counters stay complete; provider filter sent to the API. Dev and preview servers bound to
  127.0.0.1.
- **Alternatives considered:** hand-written fixture JSON (drifts from the contract silently); importing the
  server engine into the browser bundle (server code uses `Buffer` and `pg` types); a separate counts
  endpoint (not in the approved API); a router library (one page only); a component or icon library
  (unneeded for this scope).
- **Trade-offs:** loading every session caps at 1,000 and will need a server-side count or paging strategy
  in Stage 4; the contract test needs the server package installed; the preview-state selector is a
  development aid that must be removed or hidden when the backend is connected.
- **Status:** Accepted (externally approved with Stage 4.1; formerly P-019).

## D-032 — Project hooks with a persistent local stack (Stage 4.4, formerly P-021)
- **Context:** desktop sessions load project hook files (EXP-4.4); the throwaway stack changes its data path every
  run and deletes history, so hooks could not stay installed.
- **Decision (approved):** `dev-stack.js --persist` keeps the database, reporter queue and session key under
  `%USERPROFILE%\.a2a\local`; `hooks.js` adds or removes only the A2A hooks in one project's
  `.claude/settings.local.json`, writing only with `--yes` and refusing user-level settings.
- **Choices made while implementing (for review):** the database password is stored in that owner-only directory
  (the API token is regenerated each run and not stored); retention is the specified 30 days, applied at start and
  hourly, only to the persistent database.
- **Status:** Accepted; implementation awaiting review.

## D-033 — Reporter heartbeats and Lost contact (V1 checkpoint 3)
- **Context:** without heartbeats a silent session kept its last status forever (G-1).
- **Decision (approved 2026-12-20: 30 s beat, Lost contact after 90 s, recovery on the next contact):**
  - The reporter creates a random installation UUID once (`<root>\reporter\reporter-id`, owner-only), posts
    `{"reporter_id"}` to `POST /v1/heartbeat` every 30 s, independently of delivery and its backoff, and adds
    `reporter_id` to every event batch. No machine, user or path information is sent.
  - The server (migration 0002) keeps each reporter's latest contact, the reporter that last delivered each
    session's events, and contact gaps longer than 90 s. A session that is not Ended becomes Lost contact when
    neither its events nor its reporter have been heard from for 90 s (server clock); the next event or
    heartbeat restores the status derived from its events. Ended is never changed.
  - Sessions get `last_seen_at`; timelines get `contact_gaps` (lost/restored, `restored_at` null while lost).
- **Meaning and limit:** Lost contact means the server cannot hear the session's reporter (reporter stopped,
  crashed, machine asleep, server or network outage). It does not detect an agent killed while its reporter
  runs: such a session keeps its last status (hooks give no agent liveness signal).
- **Status:** Accepted; implementation awaiting review.

## D-034 — Session index (V1 checkpoint 4; amends D-029)
- **Context:** every list request derived all statuses from every stored event (G-4), every 2 s per open dashboard.
- **Decision (approved 2026-12-20):** migration 0003 adds `session_index`, one row per session with the engine's
  result (status, status since, first/last event, last receipt, event count, start missing, engine version).
  - It is a cache of `deriveSessionStates`, not a source of truth: written in the same transaction as the events;
    continued incrementally when all new events of a session are later than its last indexed event, otherwise
    recomputed from all its events; writers of one session serialized by a transaction-scoped advisory lock.
  - `reconcileSessionIndex` recomputes rows that are missing, orphaned, miscounted or from another
    `ENGINE_VERSION`; it runs at server start-up (so upgrades and engine-rule changes rebuild the index) and
    after retention purges.
  - Lost contact is still applied at read time (it depends on the clock); list sorting and paging stay in the API.
  - D-029 "derived on read" now means: statuses remain reproducible from events; the stored copy is disposable.
- **Filters:** sessions by `ref` (hex prefix, 4–64), `active_from`/`active_to` (overlap with the session's
  first–last event); timelines by `event_type`, `from`/`to`. Filtered timeline entries keep the statuses and
  notes of the full history.
- **Status:** Accepted; implementation awaiting review.

## D-035 — Installer hardening (V1 checkpoint 5)
- `hooks.js status [<project>]`: CLI version, hook launcher present, local stack running (reporter pipe exists),
  and per settings file (user, user local, project, project local) whether A2A hooks are installed, current,
  outdated or for another data folder. Never prints file contents (user settings can hold tokens).
- `install|uninstall --user`: the user settings file, chosen only by the explicit flag; a project path that is the
  home or configuration folder is refused. Dry run without `--yes`. A user settings file is never deleted.
- Install refuses Claude Code older than 2.1.168 (oldest verified); a CLI missing from PATH is only a note
  (the desktop app bundles its own). Install refuses when a related settings file has A2A hooks with different
  commands; identical commands elsewhere are allowed because Claude Code runs them once (EXP-4.10).
- The file is re-read before the atomic replace; if it changed meanwhile, nothing is written.
- Uninstall reports what remains: A2A hooks in other files, entries for other data folders, and reformatting.
- **Status:** Accepted with checkpoint 5; implementation awaiting review. User-level install has not been run
  against the real user settings (needs the user's approval).

## D-036 — Codex provider (V1 checkpoint 6)
- Codex hooks call the same launcher with `--provider codex`; the IPC event frame gains an optional
  `provider` key (absent = Claude Code, so existing hooks are unchanged; any value but `codex` is malformed).
- Same allow-list: only `hook_event_name` and `session_id` are read. Session references are derived with the
  provider in the HMAC input, so the same ID never maps to the same reference across providers.
- Mapped events: SessionStart, UserPromptSubmit, PreToolUse, PermissionRequest, PostToolUse, Stop, SessionEnd.
  Codex has no failure events: Codex sessions never show Failed and failed tools show as tool ends.
- Windows: Codex runs hook commands with PowerShell, so the command starts with `&`; paths with `$`, a backtick
  or an apostrophe are refused. SessionStart, Stop and SessionEnd are synchronous; the rest are background hooks.
- Delivery for now: per-invocation `-c hooks.*` arguments (`codexHookArgs`), which write nothing to Codex's
  configuration. Codex requires hook definitions to be trusted; `codex exec` needs
  `--dangerously-bypass-hook-trust` for that invocation. Permanent install (`~/.codex/hooks.json` or a trusted
  project's `.codex/hooks.json`, then trusting the hooks in Codex's `/hooks`) is a proposal, not built.
- **Status:** Accepted with checkpoint 6; implementation awaiting review.

## D-037 — Team security architecture (V1 checkpoint 7, formerly P-022)
- **Decision:** `docs/TEAM_SECURITY_DESIGN.md`. One organization per deployment with teams, members and admins;
  reporters enrolled with single-use codes and given hashed, rotating, revocable write-only secrets; local
  dashboard accounts (scrypt) with `__Host-` HttpOnly SameSite=Strict session cookies, CSRF and CSP; team
  isolation by application filters plus PostgreSQL row-level security; `A2A_MODE=team` requires TLS (in-server or
  trusted reverse proxy) and refuses the development token; audit log; rate limits; no new dependencies.
- **Approved options (2026-12-20):** D1–D9 as recommended in that document, section 10.
- **Status:** Accepted; implemented step by step (7a–7f), each step approved separately. Step 7a (modes and
  transports) implemented (EXP-4.12); step 7b (teams and row-level security) implemented (EXP-4.13); step 7c
  (accounts, sign-in, same-origin dashboard) implemented, awaiting review (EXP-4.14). Choices made within the
  design in 7c: accounts sign in with a login name (lower case, 3–64 characters; the design names none); the CSP
  allows `form-action 'self'`; failed sign-ins are counted per account in the database (lockout) and per source
  address in memory only (delay). Open: §8 asks for a separate migration role without DDL for the application;
  7b–7c use one ordinary role that owns the schema (not superuser, no BYPASSRLS).
  Step 7d (enrollment, reporter credentials, rotation, revocation, reporter TLS) implemented, awaiting review
  (EXP-4.15). Choices made within or against the design in 7d, for review: (1) the reporter generates its
  256-bit secret and sends it with the code or during rotation (the design has the server return it), so it is
  saved to `credential.next` before the server holds it and a crash cannot lose it; secrecy is the same (TLS,
  SHA-256 stored). (2) A refused credential is retried at the normal backoff (at most once a minute), not
  dropped, so re-enrolling takes effect without restarting the reporter; events stay queued. (3) The user is
  attached to the credential (reporter → user), not copied into each event; step 7e reads it from there.
  (4) The command is `node reporter/dist/src/enroll-main.js` (there is no `a2a` executable). (5) Credentials
  have no expiry beyond the 30-day rotation and revocation.
  Step 7e (sharing levels, identity on cards, audit log, rate limits) implemented, awaiting review (EXP-4.16).
  Choices for review: (1) Added: a session belongs to the user whose reporter first reported it; another user's
  events for it are rejected (`foreign_session`). Without this a team-mate could put events or their name on, or
  change the visibility of, a session whose reference they see on the dashboard. (2) "Full detail" is not offered:
  no such data is defined, so choosing it now would consent to something unknown; it comes with an approved
  schema. (3) "Nothing" hides from team admins too, as in §4, and covers past sessions. Sessions of someone who
  left the team are hidden; sessions without an owner (development data) are visible to their team. (4) A batch
  larger than what is left of the 600-event allowance is admitted once and paid off afterwards, so a large batch
  cannot be refused forever. The 120-per-minute limit covers every signed-in request except signing out, so the
  dashboard refreshes every 5 s (not 2 s) in team mode. (5) Rotation is limited to 4 a minute. (6) Failed sign-ins
  for unknown logins are audited without the typed login (it may be a password), at most 60 a minute; a locked
  account adds no entries. (7) The audit log is read with SQL on the server; there is no API or screen. Role and
  retention changes are not audited because they cannot be made yet. Limits are in memory and restart with it.
  Step 7f executed (EXP-4.17): end-to-end run passed; review PASS WITH CONDITIONS; findings F1–F8 fixed
  (EXP-4.18), awaiting review. Choices for review: (1) Two password hashes run at once and 16 wait; more get 429, and
  one address gets three sign-ins at a time (people behind one address share that). (2) Only admins remove members;
  nobody can leave by themself, and roles cannot be changed yet. Removal does not delete stored sessions: they are
  hidden and expire with retention. (3) Events recorded before an enrollment for a different user, team or server are
  deleted unsent unless the person says otherwise; without a terminal the default is to delete. (4) Members with
  equal display names are shown as `name @login`; new names may not contain `@`. Names that only look alike in
  another alphabet are not detected.

## D-038 — Server-side retention and Docker Compose deployment (V1 checkpoint 8)
- **Context:** V1 requires automatic, configurable 30-day retention and a one-command Docker deployment. Retention ran
  only in the persistent local stack.
- **Decision:** the server itself deletes expired activity (every mode, so the local stack's own purge is gone), and
  `compose.yaml` runs the server with PostgreSQL. No new packages; the images are the official `node` and `postgres`.
- **Choices for review:** (1) Age counts from when the server received an event, not from the device's clock.
  (2) One period for the whole deployment, set by the operator (`A2A_RETENTION_DAYS`); team admins cannot change it in
  the dashboard, so retention changes are still not audited. (3) The certificate is supplied by the operator. Bundling a
  proxy with automatic certificates was rejected as an extra component. (4) Database passwords are generated and
  kept in volumes, so there is nothing to choose or leak in a settings file; anyone who controls Docker can read them.
  (5) Images follow the tags `node:24-bookworm-slim` and `postgres:18-bookworm`, to pick up security updates on rebuild,
  instead of fixed digests. (6) No separate migration role: the server's role owns the schema, as before.
- **Fixed on the way:** retention could delete the owner of a session that received an event at the same moment, leaving
  it visible to the whole team even if its owner shares nothing; migrations were limited to 5 s, which could
  have made upgrades of large databases fail.
- **Status:** Implemented (EXP-4.19), awaiting review.

## D-065 — Usage only for conversations the hooks recorded (2026-12-24)
- **Context:** Acceptance test BUG-01: the unauthenticated 127.0.0.1 usage receiver let any local process (including
  other Windows users) create conversations and, with future dates, push real history out through the size cap.
- **Decision:** Store a usage record only for an existing conversation of the same provider; refuse timestamps more than
  10 minutes ahead; at most 20,000 usage rows per conversation. No exporter authentication yet: it would change the
  agents' telemetry settings, which needs the owner's approval, and usage export is not enabled.
- **Consequence:** usage that arrives for a session the hooks never saw (for example Codex sessions while its hooks are
  untrusted) is dropped. A local process that knows a real session id can still add made-up counts to it, bounded.
- **Status:** Accepted within the approved acceptance-test scope (fix of a confirmed vulnerability).

## D-066 — Local-only use for people without a team server (2026-12-24)
- **Context:** without a server the reporter's queue fills at 10,000 events; after that events are refused, and personal
  history and notifications stop with them. Nobody should have to run a server to use A2A on one computer.
- **Decision:** a flag file `reporter/local-only.json`, set by `a2a.js local-only on|off|status`. While set, events are
  validated and used locally but not queued. Enrolling removes the flag; an enrolled computer refuses it.
- **Alternatives:** a larger queue (only delays it); dropping the oldest events (loses real deliveries on team computers).
- **Trade-offs:** local-only events cannot be sent to a server joined later. That is also the private choice.
- **Status:** Implemented; owner review pending.

## D-067 — Windows desktop client with Tauri 2 (2026-12-24)
- **Context:** non-technical users need an installer, with no Node.js, Docker or terminal.
- **Decision:** a Tauri 2 shell (tray, status window, history window) that bundles the official Node.js executable and the
  reporter; a per-user NSIS installer. Uninstalling removes the hooks first and stops if it cannot; personal data is
  deleted only on request. New dependencies: Tauri, its autostart and single-instance plugins, `serde`, `sha2`.
- **Alternatives:** Electron (ships its own Chromium to patch); .NET/WinUI (second UI stack; SDK absent). Comparison:
  `docs/PACKAGING.md`.
- **Trade-offs:** WebView2 holds about 160 MB once a window has been opened; Node.js security releases become A2A's to ship.
- **Status:** Implemented; owner review pending. Signing, update hosting and publisher name are undecided.

## D-068 — Accounts: extend our own sign-in, add email and providers (2026-12-24)
- **Context:** strangers must be able to create accounts, and teams must still be able to host A2A themselves.
- **Decision:** keep the existing sign-in (scrypt from Node.js, random sessions stored as hashes) and add:
  - sign-up by email, where nothing exists and no password is asked for until the mailed link is opened;
  - password reset, "keep me signed in" (30 idle days, 90 at most), a list of sign-ins, account deletion;
  - Google and GitHub through the OAuth authorization-code flow with PKCE. Who signed in is read from the provider's own
    address over TLS, so no token is parsed here and none is stored.
  - A provider sign-in never joins an existing account because the address matches. The person connects it in Settings.
  - `A2A_SIGNUP=invite` stays the default; `open` is for a public server.
- **New dependency:** `nodemailer` 11.1.0 (no dependencies of its own): any SMTP provider works.
- **Alternatives:** hosted sign-in (Auth0, Clerk, …) puts people's data in a second place and cannot be self-hosted;
  Keycloak or Ory can, but add a second server to run; an authentication library would replace working, tested code.
- **Trade-offs:** no two-step sign-in and no company single sign-on yet.
- **Status:** Implemented; owner review pending. Not tried with real Google, GitHub or mail credentials.

## D-069 — Workspace roles and sharing (2026-12-24)
- **Decision:** a team is a workspace with owners, admins and members. Owners manage everything; admins invite and remove
  members only; one owner always remains. The first admin of each existing team became its owner; **other admins keep their
  role but can no longer invite or remove admins.**
- Invitations go by link (1 to 50 uses, members only when shared) or by email. A mailed invitation proves the address, so
  its link is never shown to the inviter.
- Each person chooses per workspace: nothing, status (default), or status and activity categories (new, opt-in; changes
  D-047, under which categories were for the owner only). They can also hide single projects, from owners too.
- Members see a Team view built from the same rows as the session list. Someone who shares nothing appears by name only.
- **Status:** Implemented; owner review pending.

## D-070 — Connecting a computer by approving it in the browser (2026-12-24)
- **Context:** people had to copy a code into a command, where it was visible as a program argument.
- **Decision:** like the OAuth device flow (RFC 8628). The app keeps a 256-bit secret, shows a short code and opens the
  browser; a signed-in person compares the code and approves for one workspace. The app then receives the existing one-time
  enrollment code inside the reporter's process and uses it at once. The app never holds a login session.
- `a2a.js link`, `unlink` and `status --json` serve the app. `unlink` returns to this computer only and keeps history.
- **Trade-offs:** as with every device flow, someone can be talked into approving a stranger's computer. The page warns
  about it, and such a computer could only report in that person's name, never read.
- **Status:** Implemented; owner review pending.

## D-071 — Hosting: one small server with Docker Compose (2026-12-24)
- **Decision (proposed):** a virtual server with 2 GB running `compose.hosted.yaml`: Caddy, the A2A server, PostgreSQL and
  nightly backups. Comparison and costs (about €8–10 a month): `docs/HOSTING.md`.
- **Alternatives:** Render and Fly.io need changes to how the server recognises its proxy, and cost more with a database.
- **Status:** Configuration tested locally. Nothing ordered or deployed; the owner decides.

## D-081 — Slack, Discord and other webhooks, sent from the person's computer (2026-12-24)
- **Context:** people want A2A's notifications elsewhere, and reports in a channel.
- **Decision:** the reporter sends them. The A2A server takes no part and holds no address, so a team server cannot be used to reach
  other systems. Off until the person adds a destination and confirms; at most ten.
- **What is sent:** A2A's own notification lines, a test, or one report the person read and sent by hand. Never conversation text
  or session names; project names in notifications only if allowed for that destination. Quiet hours and agent choices apply.
- **Addresses are credentials:** in the encrypted vault, never returned, logged or put in an error text. No personal history, no sending.
- **Destinations:** HTTPS with a valid certificate, no redirects. Slack and Discord only at their documented addresses. For others,
  number addresses and local names are refused, and the looked-up address is checked in the connection itself, so a DNS answer
  that changes later does not reach a private network. Local receivers are therefore not possible.
- **Retries:** four tries in about three minutes for no answer, 429 (`Retry-After` respected up to five minutes) and 5xx; none for other
  refusals. 404 and 410 pause the destination. The queue is short and in memory: an old notification has no value.
- **Forgery:** other services get a timestamp and an HMAC-SHA256 signature; the key is shown once.
- **Refused:** automatic reports, server-side webhooks, incoming webhooks and commands from Slack or Discord (that would be control).
- **Status:** Implemented. Tested with a local HTTPS server and replaced requests; not with real Slack or Discord accounts.

## D-080 — The shared part of a workspace (2026-12-24)
- **Context:** a team wants activity, handoffs, summaries, standups and usage in one place. Until now the server held no
  text that a person wrote, and conversations must stay on each computer.
- **Decision:** the server stores a text only when its author writes it into the Team page, sees who will read it, and
  confirms (`agreed: 'yes'`). Nothing is taken from conversations: the personal viewer still sends nothing to the server;
  people copy and paste themselves. A text that looks like it contains a key is held back in the browser; this is help, not a guarantee.
- **Handoffs** go to everyone or to one member. Only author and recipient see the latter; owners and admins do not, and it
  is absent from the workspace history. A handoff can refer only to the author's own session.
- **Feed, projects, standup and overlaps** are computed from sessions the reader may already see (`loadIndexedSessions`,
  unchanged). An overlap means the same project label within half an hour and no known difference in branch, and is worded as potential.
- **Usage** (prompts, tool runs, failures per day) is off for each person until they turn it on per workspace. Alphabetical, never ranked.
- **Workspace history** is for owners and admins: membership, computers and shared notes, without anybody's personal choices.
- **Notices** are a number beside *Team*, three kinds, each can be switched off. No mail.
- **Texts are deleted** by their author, with the workspace, and after the retention period of the server.
- **Refused:** automatic summaries, sending from the personal viewer, comments and reactions, rankings.
- **Status:** Implemented. Migration 0014.

## D-079 — Comparisons, budgets and replay (2026-12-24)
- **Context:** people want to know what their agents use and where they keep failing, across agents that report different things.
- **Decision:** every number carries one of five labels: reported (the agent sent it), observed (counted from events),
  calculated, estimated (Claude Code's own cost figure) or unavailable. A number an agent does not give is `null` and shown
  as "not reported", never as zero. Averages per prompt use only sessions that exported usage.
- **Budgets** are the person's own amounts of tokens, prompts or estimated cost per day, week or month, stored encrypted.
  They inform at 80% and when reached, once per level and period, and never stop an agent. A budget nobody can measure
  (tokens for Antigravity, cost for Codex) is refused with the reason.
- **Failure patterns:** three or more failures of one kind of tool in at least two sessions. A2A does not know the errors.
- **Replay** steps through recorded events in the browser. It runs nothing.
- **Refused:** productivity scores, task completion, subscription limits, own price tables for models.
- **Status:** Implemented.

## D-078 — GitHub, read-only and local (2026-12-24)
- **Context:** sessions end in pull requests, commits and CI runs; A2A should show them side by side without gaining any
  power over a repository.
- **Decision:** the reporter reads GitHub for the personal viewer. One function makes requests: GET, to `api.github.com`,
  following no redirect. Public repositories need no account. For private ones the person pastes a **fine-grained** token;
  classic tokens are refused because they cannot be limited to reading or to some repositories. The token is encrypted in
  the history, sent only to that address and never shown again. A2A cannot see which permissions a fine-grained token has,
  so the page lists the four read permissions to choose and does not claim to have checked them.
- **When:** on opening the page (if older than 15 minutes) or Refresh. Never in the background.
- **Associations:** only the person confirms. A2A suggests by same branch (not `main` and the like), by the item's number in
  the session's name, or for commits by time; each suggestion says why, and one that was dismissed is not repeated.
- **Not used:** a GitHub App or OAuth (needs a registered client and an owner decision), the `gh` tool's credentials, webhooks.
- **Kept readable in the database:** repository names and item numbers, like project labels. Titles, authors and links are encrypted.
- **Status:** Implemented. Private access was tested against invented answers only.

## D-077 — A personal library (2026-12-24)
- **Decision:** prompts, snippets, solutions, findings and discoveries the person chooses to save, encrypted in the history
  file but not part of the history: retention, the size limit and "delete all" in the viewer leave them.
  `a2a personal delete --all` while history is off, or while A2A is not running, deletes the key and so the library too; the command says so first.
- **Search** decrypts and compares whole words and word beginnings on this computer: no index of the words is stored, no
  model and no service. At the limit of 5,000 items this is still fast enough to need nothing else.
- **Export** is plain JSON that the person asks for; **import** checks every item and skips ones already there.
- **Status:** Implemented.

## D-076 — Projects and reports (2026-12-24)
- **Decision:** a project is the name the person gave a folder (D-040) or a conversation. Folder names can now be managed in
  the viewer, with the same rules as `a2a label`: a name is saved only after agreeing to a sentence that says who will see it.
  The path stays on this computer; the branch is optional and off.
- **Overlaps** are inferred: two sessions that changed files in one project within half an hour of each other, unless their
  branches are known to differ. The page says "potential", why, and that A2A does not know the files.
- **Reports** for a day or a week are made on request and shown before they are copied or saved. Session names and the
  agents' words are left out unless the person includes them.
- **Status:** Implemented.

## D-075 — The daily workspace lives in the local viewer (2026-12-24)
- **Context:** a briefing, recovery context and one search need prompts and replies, which never leave this computer.
- **Decision:** these pages are part of the personal viewer, not of the team dashboard. The viewer opens on *Today*.
  Everything is computed on request from the history that already exists; no new collection, except the two below.
- **Session ID:** the agent's own session ID is now kept, encrypted and only in UUID form, because its resume command needs
  it. A2A shows the command (`claude --resume`, `codex resume`, `agy --conversation`) for the person to run. It starts
  nothing and sends the agent nothing. Sessions recorded before this have no ID, and the page says so.
- **Branch:** stored per session where the person already shares branch labels for the folder (D-040).
- **Tray:** the reporter writes `reporter\live.json` (agent, project label, state, time; no content, no session reference)
  when it changes, and the desktop app reads that file. Nothing is started to refresh it.
- **Viewer scripts** are now browser modules compiled with the rest instead of one string in a source file. The server
  serves only a fixed list of names; the content policy is unchanged.
- **Schema 7** adds all tables this expansion needs at once, so a history is migrated once.
- **Alternatives:** a summary written by a model (refused: no inference, no data leaving); sending the workspace to the
  server (refused: private content).
- **Status:** Implemented.

## D-074 — Personal history: the store keeps its own copy of the key (2026-12-24)
- **Context:** `personal.ts` cleared the key buffer right after opening the store (good hygiene for a copy), but the store
  kept using that same buffer. Every prompt, reply and title since D-053 was therefore encrypted with 32 zero bytes. The
  check value and the search index used the real key, so everything looked right. Tests used stores opened directly, with
  an uncleared key. Found when a test opened a reporter's history with its real key from outside.
- **Decision:** the store copies the key. Opening an older history encrypts every text again with the real key, in one
  transaction, then rebuilds the file (`VACUUM`). Tests now decrypt the file themselves instead of asking the store.
- **Not repaired:** copies of `history.db` made earlier (backups, exports of the folder). Their owner should delete them.
- **Trade-offs:** the first start after the update takes longer for a large history, and an older A2A cannot open the
  history afterwards (it says so and changes nothing).
- **Status:** Implemented.

## D-095 — What the final security review changed (2026-12-29)
- **Texts that cannot be written wait, and it is said.** A failed write was answered like a stored one. Now `personal.ts` keeps what fails with a storage error of SQLite (full, locked, read-only, damaged) in order and in memory: at most 200 texts
  and 2,000 entries, tried again every second, for at most 50 ms at a time. SQLite undoes a failed write completely, so trying again cannot store twice; deleting old conversations after a stored text no longer counts as its failure. After five
  seconds the state is `write_failed`: status, dashboard, window and one notification say so, and the time becomes a gap as in D-092. What is given up is counted as `text_lost`; a number in `personal/waiting` lets the next start count what a killed one held.
  Rejected: a queue on disk, because the usual cause is a full disk, and texts would need their own encryption and clean-up.
- **No text can hold up the hooks.** The reporter answers hooks and draws the dashboard's data in one process. Patterns that looked ahead without a limit are replaced by single passes; a summary is made ten turns at a time and lets others in between; search
  reads only the texts it shows; an export goes turn by turn. Search finds the first 10,000 different words of a text. Rejected: a second process or thread, more to go wrong for the same result.
- **Programs are looked up by A2A itself,** in absolute folders of `PATH` (`programs.ts`), because Windows looks in the current folder first. `.cmd` files run through `cmd.exe` by its full path.
- **Age is counted by a clock that must prove itself:** the store remembers the last time it saw. More than a week later nothing is deleted by age until a day has passed since that leap was first seen.
- **Notification files** moved from the data folder's root into `reporter/`, which is limited to the account. Copied, not renamed: a renamed file keeps its wider access. 0.2.12 and older read the old place, so after going back they start with the default settings.
- **Settings files of the agents:** the copy written first is removed when the change fails, and one left by an ended run is removed by the next change. `usage` leaves links alone, as the hooks do.
- **The window's WebView2** asked two Microsoft addresses for experiment settings whenever it opened. `--disable-background-networking` ends that; Tauri's own default switches have to be repeated beside it.
  Its component updates stay on, because they are security updates, and `PRIVACY.md` names them.
- **The installer accepts only folders inside the user's own,** before it stops or replaces anything.
- **Accepted:** the token usage address can be read by Codex's sandbox accounts, because Codex gives them its settings folder. The receiver takes numbers only, within limits, and answers nothing. No signature during a small beta, openly said.
- **Status:** Accepted (EXP-4.82).

## D-094 — One dashboard for one developer, in one window (2026-12-29)
- **Context:** token usage and everything else about a person's own work sat in a separate "personal history" window, while the app's main button opened the team server's dashboard in a browser. The owner asked for
  one dashboard with ten pages, without a server, browser tabs or a workspace switcher.
- **Decision:** the page that the reporter already serves on this computer becomes the dashboard, with the sidebar, header, colours and overview of the team dashboard. It already had the data, the encryption and the
  access key. The A2A window opens directly in it. The app's own page remains for setup and for when monitoring or the history is off; it changes to the dashboard by itself.
- **Rejected:** showing personal data in the team dashboard (it would need Docker, an account and a server, or private data on one); putting the pages into the app's own files (a second copy of every page and a second
  way to the data); two windows or a frame inside a frame.
- **What the dashboard may ask of the app:** seven fixed commands (state, details, one of the fixed actions, start at sign-in, open the dashboard, open the start page, exit). No team sign-in and nothing of Tauri itself
  (`capabilities/dashboard.json`). The window shows only the app's page and the address the reporter wrote down for this run; other links open in the person's browser.
- **Notifications** no longer carry a link: a click would open a browser tab.
- **Team parts** are hidden (`TEAM = false` in `desktop/ui/app.js`), not deleted: server, team dashboard and `open_team_dashboard` stay. A computer that is connected to a server stays connected; *Settings* says so and
  offers to stop it.
- **Parallel activity** is a new page, because the owner's list has it. It draws times that were already recorded (D-091); nothing more is collected.
- **Long sessions:** a session kept its first 5,000 events and dropped the rest, so its live state stood still. The limit is 20,000 now. A full list keeps its older events, a mark and the newest event. Where the old
  limit left a hole, the first new event marks it, and no report counts the hole as work or waiting.
- **The page keeps its address and key while the history is opened again** (as when token usage is switched). It gets new ones when A2A starts, when the history is turned on, when it is locked, and with age, as before.
- **Refresh button** (asked for by the owner on 2026-12-29): each page tells `view()` how to show itself again, which the compiler demands, so filters, tab, project or conversation stay. It reads the local history once more; it
  asks no agent. Text typed on the page is given up only after a question.
- **Limits:** without the history there is no dashboard, because it is made from it; the history stays the person's choice. `a2a personal open` still opens the page in a browser, where the app's switches are missing.
- **Status:** Implemented (EXP-4.79) and approved by the owner on 2026-12-29.

## D-093 — Nothing is lost while the history opens (2026-12-29)
- **Context:** walking through the first-time setup in the real app, the first conversation was missing from the history although the app said "Reporting". The history was closed first and then checked
  (permissions, key), which takes seconds; what arrived meanwhile was dropped without a sign. The same happened for about a second after every start.
- **Decision:** an open history goes on recording during the checks and is closed only for the swap. While none is open yet, up to 200 events wait in memory and are written when it opens. Turning token usage off
  still closes its receiver at once. Ending A2A meanwhile writes what waits and leaves nothing open.
- **Also:** token usage could be turned on only with a command that the installer does not provide. The setup and the main page have a tick box for it now, using the existing command.
- **Uninstalling** tries again for up to 30 seconds when something has the program file open, and says so if it stays.
- **Status:** Implemented (EXP-4.78). Not installed on the owner's computer, not pushed.

## D-092 — Test builds keep off the real data, and A2A says when it cannot record (2026-12-29)
- **Context:** a test build was started by Windows at sign-in, without the variables that give it its own folders. It ran on the real data folder with an older reporter, which could not open the
  newer history. For about an hour nothing was recorded, and nothing said so.
- **Test builds:** the app compares its identity with the installed app's. Any other build ends at once (exit code 3) unless `A2A_DESKTOP_ROOT`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `A2A_ANTIGRAVITY_DIR` are all
  set and the first is not the real folder. The test installer already had this rule.
- **When the history is on but cannot be opened:** the reporter keeps the time and one fixed reason code in its sign of life (`alive.json`), and notes the time as a gap (`history_closed`) once it opens again, stops, or
  starts after a crash. *Activity* then shows it as not recorded. The app's window, `a2a status` and one Windows notification say it.
- **This notification also comes when notifications are off** (the default): it is about A2A itself, not an agent, and the person would otherwise not know that something they turned on is not working. It can be turned
  off as a kind of its own; quiet hours hold.
- **Rejected:** opening a newer history anyway (it could damage it); a second log file.
- **Limits:** the hour before this version cannot be shown as unknown. A program built from another source with the real identity is not stopped. An open window shows the notice within half a minute.
- **Status:** Implemented (EXP-4.77), installed as 0.2.11.

## D-091 — Where time went, as clock time, with unknown time apart (2026-12-29)
- **Decision:** the viewer's *Activity* page says how much time an agent worked, waited for an approval or waited for the person, what was idle, and what is
  unknown. It adds typical and slowest turns and breakdowns by agent, model, project, session and day, with the filters of *Token usage*. No new tab, no new data.
- **Rules, shown on the page:** work runs from a prompt to the end of its turn, however quiet, without the waits for approvals. A turn without an end counts at most
  5 minutes after its last event and has no length. A wait of more than 30 minutes is not a wait: the person was probably away. Idle is the rest between a day's
  first and last activity, so nights are not idle time.
- **Clock time:** sessions overlap, so each minute counts once: work before approval before waiting. Rows of a table can add up to more than the total.
- **Unknown is not idle:** the times when A2A was not running or the computer slept were already noted (D-085). Pauses of recording were not; A2A now notes when one
  starts and ends, in the encrypted history, the last 50. Antigravity reports no permission requests, so its approval wait is "–".
- **Model of a turn:** the one with the most tokens in the turn, from the usage the agents export; "Not reported" without usage.
- **Also changed:** the 30-minute limit now holds for "waiting for you" and approval waits on *Today*, in reports and comparisons too. Before, a night counted as
  waiting for the person. The sums over many sessions there still count parallel sessions twice; they are per session, not clock time.
- **Rejected:** a productivity score or "time saved" (nothing observed supports it); guessing whether the person was at the computer (needs new data collection);
  showing unknown time as zero.
- **Limits:** an approval wait ends at the next event, so it includes the approved command's run when its start is not reported. 30 and 5 minutes are chosen, not measured.
- **Status:** Implemented (EXP-4.76), installed as 0.2.10.

## D-090 — One page for token usage, with estimated cost and cache savings (2026-12-28)
- **Decision:** the viewer's *Token usage* page has one set of filters (period, agent, model, project) for everything on it: totals, one graph,
  the breakdowns and the sessions, which open the conversation. It replaces the fixed day, week and 30-day panels. *Today* shows today's sums.
- **Cost:** D-061 and D-079 refused price tables. The owner now asks for estimates for all three agents. Claude Code's own estimate is kept as it is.
  For Codex and Antigravity the reported tokens are multiplied by the providers' standard list prices, in one small dated file (`api-prices.ts`). An unknown
  model or a missing number gives no estimate. The page calls it an estimate, not a subscription charge.
- **Unknown is not zero:** "–" when nobody reported a number, "+" when some requests did not. Per agent the page says how many sessions of the
  period reported usage.
- **Where the summary is:** *Overview* is a page of the team dashboard, which the server fills. Token usage is personal and does not go to the server, so the
  summary is on *Today*, the first page of the personal history in the desktop app.
- **Not holding up the agents:** the reporter that answers the page also takes the agents' events. The old report blocked it in one piece, about 6 s
  with the most requests that are kept (100,000). The new one reads 1,000 at a time and lets events through in between.
- **Rejected:** fetching prices from the internet (a connection for no personal gain, and a new way in); storing the cost with each request (it would keep old prices).
- **Limits:** prices go out of date until `api-prices.ts` is updated, and old requests are shown at the prices of the list. That `gemini-4-helium` is Google's
  `gemini-helium` is an assumption. Budgets in money still count Claude Code only.
- **Status:** Implemented (EXP-4.74). Not pushed.

## D-089 — Antigravity's token usage comes from its own export (2026-12-28)
- **Context:** Antigravity's hooks carry no token counts. Its transcripts do, but A2A does not read transcripts (D-053). Since 2.39.0
  Antigravity can export usage itself; that was tried live in the desktop app and the CLI (EXP-4.72).
- **Decision:** the receiver of D-061 and D-083 also takes one Antigravity event, `antigravity.gen_ai.usage`.
  1. Kept: model, time, counts, the program (desktop app or CLI), the conversation as `session_ref`, and the request ID only as a hash with this
     computer's key, to recognise repeats. All else is dropped, also the tool names in Antigravity's other events.
  2. Cached input is apart from input; thinking is part of output and never added. A failed request reports zeros: stored as unknown.
     If nothing but failed requests is there, A2A says "not reported", not 0. Cache creation other than 0 was never seen and is not taken.
  3. A subagent's usage names only the subagent. Its own hooks name its main conversation too, so they now tell the reporter which belongs to
     which. That is no event, is kept in memory only, and is sent only while usage is turned on.
  4. `a2a usage enable --antigravity --yes` sets six environment variables of the Windows user, the only place Antigravity reads them from. The
     preview lists them. A2A refuses if any `ANTIGRAVITY_OTEL_` variable is there already, for the user or for the computer. `disable` deletes only its own.
  5. `a2a remove`, and so uninstalling, now also takes back the usage settings of all three agents. Before, those of Claude Code and Codex stayed.
- **Not chosen:** reading transcripts; running, porting or copying the upstream tracker (`docs/ANTIGRAVITY_USAGE_INTEGRATION_AUDIT.md`).
- **Limits:** Windows only. Every program this user starts can read the variables, and so could send false numbers (as in D-083). Usage from while
  A2A is not running is lost. Google does not document the names; if they change, no usage arrives and A2A says so. The IDE was not
  tried: its usage would be kept without a program. If a subagent's hook fails, its usage is dropped. Antigravity must be closed and opened again.
- **Status:** Implemented (EXP-4.73). Installed on the owner's computer (0.2.8) and turned on with the owner's approval on 2026-12-28.

## D-088 — Licence: Apache 2.0 (2026-12-28)
- **Decision (owner):** the repository is under the Apache License 2.0 (`LICENSE`).

## D-087 — One click, and sessions that were already open (2026-12-28)
- **Decision:** *Start monitoring* goes on to the team dashboard once the server answers (personal history without a team).
- **Open sessions:** a Claude Code session with a live process, in Claude Code's local list of sessions, of which A2A has no event is
  reported with a `session_start` at the time it really started. From the list: process ID, session ID and, new, the start time. Nothing
  else is kept or sent. Only while A2A's hooks are installed for every session of the user, and not in local-only use. Found within
  about a minute of starting. The references of sessions already known are in `reporter\known-sessions.json`, so nothing is repeated.
- **Rejected: sending a short message to each chat** (offered by the owner). A2A observes only (D-050): a message would cost usage,
  change the conversation and could interrupt an agent at work; it is not needed for this.
- **Limit:** Codex and Antigravity offer no such list, so a conversation there appears with its next activity.
- **Text:** "Waiting for your instruction" instead of "... first instruction": earlier turns may not have been seen.

## D-086 — A2A starts the server that runs on the same computer (2026-12-28)
- **Problem:** *Start monitoring* started only the reporter. With the server in Docker on the same computer and Docker off, the dashboard
  button opened a page that could not answer (reported by the owner).
- **Decision:** when the server's address is this computer, opening A2A, *Start monitoring*, *Open team dashboard* and *Start the server*
  start Docker Desktop if needed, then the server's two existing containers. The dashboard opens only when the server is healthy.
- **Limits, on purpose:** only a container of the image `a2a-server` published on the port of the address, and the database of the same
  Compose project. Nothing is created, changed or stopped: *Stop monitoring* leaves the server on, since others may use it. Docker is
  run from Program Files, never from the PATH. A server elsewhere is not contacted from here.
- **Monitoring does not wait for it:** the reporter starts on its own and keeps events until the server answers.
- **Private copies (EXP-4.67):** when A2A was started by a program that gives it a private copy of `%LOCALAPPDATA%`, or Docker ends with
  an error while it starts, Docker Desktop is started once by Windows Explorer, as from the Start menu.
- **Rejected:** Docker's own start at sign-in (the person's setting), and starting the server again whenever it stops (it may be on purpose).

## D-085 — Events are kept while the reporter is away, and gaps are shown (2026-12-25)
- **Context:** status counted 134 lost events: 122 because no reporter ran, 10 without an answer in time, 2 at the hook's own time
  limit. 107 of the 122 fall into ten minutes of 2026-12-24 (00:30 local), while a new build was put in and the reporter
  was down as an agent kept working. The rest are single events around restarts and busy moments. Nothing started a reporter
  again that had ended, and nothing said when nobody was watching.
- **Decision:**
  1. A hook that cannot hand over its event writes it to `reporter\spool\`: event name, session, tool-free metadata, at most
     2 KB, **never a prompt, reply, command or path**. The reporter takes the files in when it runs, at the time the event happened.
     A random ID per event makes a repeat count once. At most 5,000 files, 7 days.
  2. `stop` by a person writes a mark, and then nothing is kept or counted: off means off. Any start removes it. An
     installer's stop leaves no mark.
  3. The desktop app starts a reporter that ended by itself: at once, then after 30, 60 and 300 seconds.
  4. The reporter notes once a minute that it lives. `status` and the app show the times without monitoring of the last
     days with the reason: stopped, not running, computer asleep. **Nothing is made up for them.**
  5. When all 64 connections are taken, the oldest silent one gives way to a new one (PR-13).
- **Not chosen:** hooks that start the reporter (an agent's hook must do as little as possible, and must not start programs), a
  Windows service (needs an administrator), keeping prompts in the folder (plain text on disk).
- **Limits:** the files hold the provider's session ID until taken in (owner-only folder, normally seconds). The text of
  prompts and replies of that time is missing from personal history. Without the desktop app, a reporter that crashed starts again
  at the next sign-in or `a2a.js start`. A crash in the instant between storing and answering can show an entry twice in a
  personal timeline.
- **Status:** Implemented (EXP-4.61). Not yet installed on the owner's computer.

## D-084 — Remediation of the pre-release audit (2026-12-25)
- **Context:** the audit of 2026-12-25 left 24 findings, PR-01 to PR-24: one high (resolved the same day), six medium, nine low, eight informational.
- **Decisions that change behaviour:**
  1. **Nobody connects a device for someone else.** An enrollment code is always for the person who asks. Before, a workspace
     administrator could get one for a member and send activity in that member's name.
  2. **Signing in:** wrong passwords count per account and address. A browser that signed in before (a random cookie, stored as
     a hash) has its own count, so strangers cannot lock a person out. Guessing stays as slow as before.
  3. **Mail** has a limit per address, per sender and in all, so one person cannot use up everybody's.
  4. **The server listens on this computer only** unless `A2A_BIND` says otherwise.
  5. **Times ahead of the clock** by more than five minutes become the time of arrival. Old times stay: they are what offline
     delivery looks like.
  6. **A private handoff belongs to one membership.** Someone who left and was invited again does not see the earlier ones.
  7. **Deleting** asks: conversations only, or the library, budgets, destinations and GitHub connection too.
  8. **A viewer link ends** after 12 hours without use, after 7 days, and with *Lock now*. The export holds everything and
     ends with a count.
  9. **A history without its key is never given a new key.** A2A says so and waits for the key file.
  10. **Server backups are encrypted to a certificate** whose key is not on the server. Without it no backup is made.
  11. **Images are pinned by digest**, containers have limits.
  12. **Releases carry no name of the computer they were built on.** Rust wrote 63 library paths with the builder's Windows
      user name into `A2A.exe`; found during this work.
- **Dependency:** `oxlint` 1.99.0 (MIT, development only, no dependencies of its own but its platform program), because the owner asked for linting.
  Rules that would mean rewriting working React code are off.
- **Accepted:** row-level security now covers the audit log too, so every table that holds activity, projects or shared content.
  Twelve tables stay without it: accounts, identities, sign-in sessions, known browsers, mail and sign-in tokens, teams, memberships,
  invitations, device requests, enrollment codes and device credentials. The server reads them to find out who someone is and
  which workspace they belong to, before there is a workspace to limit the query to. They depend on the server's own checks;
  a mistake there would not be caught by the database. They hold hashes, never passwords or secrets.
- **Status:** Implemented (EXP-4.60 to 4.64). The live server, its key and the installed app are unchanged until approved.

## D-083 — The usage receiver needs a secret, and usage never costs a conversation (2026-12-25)
- **Context:** the receiver on 127.0.0.1:8797 took records from any local program that knew a session ID. That was accepted
  before (S-3) as "can only add token counts". The pre-release audit showed more: false budget alerts, old conversations pushed
  out by the size limit, and Codex hooks held up to 2 s with their events lost, because each record was its own transaction.
- **Decision:** `a2a usage enable --yes` makes a random 256-bit secret in the owner-only personal folder and puts it into the
  address the agents send to. Without that file A2A does not listen. Besides the secret: at most 100 requests in ten seconds,
  2 MB each and 4,000 records waiting (then 429); 100 records per transaction, with hooks served in between; 100,000 rows in all,
  oldest usage goes first; usage does not count towards the history's size limit; it no longer changes a
  conversation's first or last time, and a time more than an hour before the session is refused.
- **In the address, not a header:** both agents are known to use the configured address as it is; headers would need another
  setting per agent. It never leaves this computer, and A2A does not print it.
- **Limits:** the agents' settings files hold the secret. A program that can read them can still send false numbers, and here
  the Codex sandbox accounts can read `~/.claude/settings.json`. The limits hold in that case too. The history file may grow by
  about 85 MB at most beyond its size limit.
- **Consequences:** settings written by an older A2A are shown as such and replaced by `usage enable --yes`. Enabling or
  disabling reopens the history, so an open viewer page needs its new link.
- **Status:** Implemented. Installed with 0.2.4.

## D-082 — An Antigravity turn's prompt is confirmed by the turn's end (2026-12-25)
- **Decision:** the hook hands over `lastUserInput` again at `Stop`, and the history sets it as the prompt of the turn that
  this very `Stop` closed. When a turn starts with the same text as the turn before, no prompt is stored until then: it is
  either the same message again or a waiting one that Antigravity does not name yet (EXP-4.58). When the end names another
  message than the start did, Antigravity took a waiting one into the running turn: the turn keeps both.
- **Consequences:** for a few seconds, or for good if the end is lost, such a turn says that no prompt was recorded instead
  of showing a wrong one. A `Stop` whose turn start was missed changes nothing, unless the end of
  the turn before was lost too: its message is then added to that turn. No new field is read; nothing more goes to the server.
- **Alternative:** using `fullyIdle` to recognise waiting messages (it also covers background commands).
- **Status:** Implemented; checked live. Installed with 0.2.3.

## D-073 — Google Antigravity through four hooks (2026-12-24)
- **Decision:** register `SessionStart`, `PreInvocation`, `PostToolUse` and `Stop` in Antigravity's shared
  `~/.gemini/config/hooks.json`, as one group named `a2a`. The hook prints nothing and exits 0, so it is never a decision.
- **Not `PreToolUse`:** it asks for permission to run a tool, some releases denied the tool when a hook answered nothing,
  and Antigravity waits for every hook. Tool runs are counted from their outcome instead.
- **Turns:** the documentation does not say whether `invocationNum` starts again at each prompt. Number 0 opens a turn; a
  higher number does only when the reporter saw the previous turn end. Tests cover both readings.
- **Subagents:** their tools count for the root conversation; their own starts and ends are ignored.
- **Not available:** final replies, tokens, permission requests and session end are not given to hooks. The rest is in
  files and services A2A does not read. The interface says so instead of showing zeros.
- **Model:** the name is kept in personal history only, never sent to the server.
- **Compatibility:** app 2.33.0, CLI 1.5.22 (release notes: quoted Windows commands, current prompt, root conversation).
  Servers must be updated before reporters send the third agent's events; heartbeats fall back to the older form.
- **Alternatives:** the Agent Plugins format (needs a plugin install and has fewer fields); reading transcripts (refused).
- **Status:** Implemented; first live conversations 2026-12-25 (EXP-4.57): events arrive as documented; waiting messages
  needed D-082.

## D-072 — One design system for the dashboard and the viewer (2026-12-24)
- **Decision:** a small set of tokens and shared components; colour is reserved for agent states and everything else is
  neutral; each state also has its own shape. Rules, tokens and the audit behind them: `docs/DESIGN.md`.
- **Moved:** connection status and its steps went from Settings to Devices and connections, next to the device they are
  about. Settings links there. Nothing else was removed.
- **Alternatives:** a component library (a dependency, and the look of every other dashboard); a web font (a download to
  bundle for two surfaces with strict content policies; Segoe UI Variable is already on Windows 11).
- **Trade-offs:** the viewer has no build step, so it repeats the token values; a test compares them. On systems without
  Segoe UI the fallback font is used.
- **Status:** Implemented; awaiting the owner's review.

## D-064 — Activity analytics without scores (2026-12-24)
- **Decision:** observed counts and derived durations from the timeline; thresholds are parameters (idle gap,
  "no event" minutes) shown with every result; agent claims are quoted, never scored. No productivity score, completion
  percentage or "stuck" verdict. Computed on request in the reporter, cached by timeline stamp and minute.
- **Status:** Accepted (EXP-4.44).

## D-063 — Local search over the encrypted history (2026-12-24)
- **Decision:** search reuses the existing contentless FTS index of HMAC word hashes (D-053) and matches names,
  projects, agents and activity in memory after decrypting only list metadata; bookmarks are a column (schema 5).
  Whole words only (the index holds no plaintext, so no prefix or fuzzy search). No external index, embedding or
  model. Deleting a conversation removes its index entries (existing), and nothing else caches content.
- **Status:** Accepted (EXP-4.43).

## D-062 — Desktop notifications (2026-12-24)
- **Decision:** the reporter raises Windows toasts from events it already stores (permission request, turn end, turn
  failure, 3 tool failures in a row) and two inferred conditions (no event for N minutes while a tool runs; 3 failed
  deliveries to the server), labelled observed or inferred. Off by default; global, per-kind and per-agent switches,
  quiet hours (kept in the history only), cooldown per kind and session, burst cap, history of 200 entries in
  `<root>/notifications-history.json`. Text names only the agent, the kind and the repository label (D-040), never
  conversation content. A click opens the personal viewer's session (no token in the link) or nothing. Settings:
  `a2a notify …` and the viewer's Notifications panel, in `<root>/notifications.json`.
- **Not possible:** "reporter disconnected" cannot be announced by a stopped reporter; the dashboard already shows
  lost contact. "Waiting for input" is the same observation as "finished its turn" (`agent_stop`).
- **Status:** Accepted (EXP-4.42).

## D-061 — Token usage from the agents' own telemetry, kept locally (2026-12-24)
- **Decision:**
  - **Source:** token usage comes from Claude Code's and Codex's documented OpenTelemetry log export to a reporter
    receiver on 127.0.0.1:8797. Hooks carry no counts, and transcripts stay off-limits (D-053).
  - **Fields kept:** only an allow-list from `claude_code.api_request` and `codex.sse_event/response.completed`:
    numbers, model, session ID mapped to the existing `session_ref` with the hook key, and a request key.
  - **Storage:** in the personal store (schema 4), cascading with its conversation, only while recording.
  - **Missing numbers:** stay NULL, and sums report them.
  - **Cost:** only Claude Code's own estimate, labelled API-equivalent; no price table, since no verified Codex price
    exists for the observed model.
  - **Plan limits:** shown as unavailable.
  - **Enabling:** `a2a usage enable --yes` edits the user's Claude Code `settings.json` env and Codex `config.toml`
    (marked block) and refuses when telemetry already goes elsewhere. It changes global agent settings, so it is run
    only on the person's request.
- **Rejected:**
  - Reading transcripts' `usage` fields (collection boundary).
  - Status-line `rate_limits` now: it would take over the person's `statusLine` setting.
  - A maintained price table: unverifiable for Codex models.
- **Status:** Accepted (EXP-4.41, `docs/USAGE.md`).

## D-060 — Session names stay local (2026-12-23)
- **Decision:** the automatic title is the person's own first typed sentence, tidied (no rephrasing, no model). The
  person can rename a session and set a project label in the personal viewer; the name is encrypted like other personal
  text, both are stored only in the local history (schema 3) and deleted with the conversation. The shared dashboard
  keeps showing only the repository label chosen with `a2a label` (D-040), which is already shared by design; names
  and per-conversation labels are not sent, because a teammate-visible name would need its own opt-in and server field.
- **Status:** Accepted (EXP-4.40).

## D-059 — Deterministic, local-only task and turn summaries (2026-12-23)
- **Decision:** summaries are derived in the reporter, on request, from the recorded prompts, final messages and observed
  events: the person's first sentences as "You asked", the agent's first sentences as "Agent reports" (labelled as its
  own words, test claims marked "not verified"), problem sentences by a bounded keyword match, outcome and state from
  turn status and the last observed event. No model, no network; nothing stored (an in-memory cache keyed on the
  conversation's change marks, cleared on deletion), so retention and deletion apply automatically. Shown only in the
  local viewer: the team dashboard gets nothing new (its existing link leads to the viewer).
- **Rejected for now:** model summarization. It would read better on long final messages, but needs either a local
  model (new dependency) or sending private content out. If wanted later: an opt-in local model run by the reporter
  off the hook path, output held in the encrypted store, deleted with its conversation.
- **Status:** Accepted (EXP-4.39).

## D-058 — Graphify as an optional development tool (2026-12-23)
- **Decision:** keep Graphify (`graphifyy` 0.9.132) project-local and development-only, driven through one script that
  feeds it an allowlisted mirror, keeps it offline and checks freshness by file content. No Graphify installers,
  hooks or settings changes; Claude Code uses it only through the manual `/a2a-graph` skill and short `CLAUDE.md` rules.
- **Status:** Accepted; measured −17.5% agent tokens on two tasks with equal accuracy (EXP-4.38, `docs/GRAPHIFY.md`).

## D-057 — Personal history: timeline, viewer link, safe rendering (2026-12-23)
- **Decision:** within the approved scope (hook `prompt` and `last_assistant_message`; no transcript files), the local
  store also keeps each session's Level 1 events (type, category, time, project label: metadata already sent to the
  server) to show activity and outcomes per turn, and marks turns the provider reported as failed. Nothing is inferred:
  a turn without a final message says so. The viewer listens on 127.0.0.1:8796 (another free port if taken) so the
  dashboard can link to it; the per-run token stays required and is kept in that origin's localStorage (cookies on
  127.0.0.1 are shared across ports, so not used). Markdown is parsed to plain values and built with `textContent`.
  Conversations from before recording cannot be recovered: transcript files are not read (would need new approval).
- **Status:** Accepted (Block 1 mandate); verified with real Claude Code and Codex sessions (EXP-4.37).

## D-056 — Connections in Settings, one-command setup (2026-12-23)
- **Decision:** the dashboard shows, per computer, whether Claude Code and Codex are connected, from fixed values the
  reporter sends with heartbeats (hook state, CLI version) and each agent's last event. A browser page cannot change a
  computer's settings, so the dashboard gives one command to copy (`setup ... --autostart --yes` to enroll, `connect
  --yes` afterwards); both connect every agent found, for this user, keeping other settings. The enrollment command now
  includes `--yes`: pasting a command whose effect is described next to it is the explicit approval (leaving out
  `--yes` still previews).
- **Status:** Accepted (user request "simplify it"); verified live on this computer (EXP-4.36).

## D-055 — Managed Codex hooks for teams (2026-12-23)
- **Decision:** besides per-user Codex hooks (each person trusts them once), an administrator can install them once per
  computer as Codex managed hooks, which Codex trusts by policy. Because they run for every user, everything they execute
  must be administrators-only: the hook program is copied to Program Files, the Codex folder is created locked, and the
  install refuses otherwise. A2A never writes Codex's own trust state (undocumented).
- **Status:** Accepted; live behaviour with Codex pending an administrator run (EXP-4.35).

## D-054 — Personal history in the dashboard by local handoff (2026-12-23)
- **Decision:** the dashboard gets a Personal history page that explains the feature, which agents it covers and the local
  commands; it never reads the history. The local viewer gains a recording indicator and pause/resume (`paused` in the
  settings file; the store stays open for reading). `a2a.js personal open` opens the viewer in the default browser.
- **Rejected without approval:** the dashboard reading the local viewer from the server's origin (CORS to loopback): any
  code that server serves could then read private history, a material change to D-053.
- **Status:** Accepted.

## D-053 — Level 2 personal history (approved 2026-12-23)
- **Decision:** with personal history turned on for a device (`a2a.js personal on --yes`), the hooks hand the exact
  prompt (`UserPromptSubmit.prompt`) and the turn's final message (`Stop.last_assistant_message`) to the local reporter
  in a separate IPC request; the reporter stores them encrypted (AES-256-GCM, DPAPI-protected key) in
  `<root>\personal\history.db`, searchable through keyed word hashes, viewable only through a loopback viewer with a
  per-run token. Nothing of it enters the event queue or reaches the server. Exact text is kept; A2A does not mask
  secrets (the design's either/or). 30 days, 200 MB by default.
- **Rejected:** transcript files (unstable formats), plain-word search index (words on disk), a viewer inside the team
  dashboard (content would cross to the server's origin), OpenTelemetry (not approved; needs global settings).
- **Status:** Accepted (docs/LEVEL_2.md, EXP-4.33).

## D-052 — Team controls in Settings (Dashboard V2, 2026-12-22)
- **Decision:** the header shows only the signed-in person and Sign out; invitations, members, sharing and devices move
  to Settings. Authorization is unchanged (server-side). Devices view explains running versus monitored counts once.
- **Status:** Accepted.

## D-051 — Agent process exit (Level 1 stabilization, 2026-12-22)
- **Decision:** new reporter-observed event `agent_exit`: a Claude Code session that reported through this reporter was
  bound to a live `claude.exe` (Claude Code's local session registry, pid and sessionId only) and that process is gone.
  The server ends the session; the timeline says the end was not reported. Process IDs and session IDs stay on the
  device. No end is ever inferred from silence or a file alone.
- **Rejected:** timeouts (a long tool run is silent too); `CLAUDE_PID` (inherited from a parent Claude Code); matching
  processes by creation time (guesswork).
- **Status:** Accepted (EXP-4.32).

## D-050 — Observation only, permanently (product direction, 2026-12-22)
- **Decision (user):** A2A remains an observation-only agent observability and transparency platform. The former
  long-term control plane (remote prompts, agent control, permission management, session termination) is removed
  from the product, not deferred. Levels: 0 basic monitoring, 1 command center, 2 individual opt-in detailed
  transparency (separate privacy and architecture review first), then team expansion (SSO, shared workspaces,
  authorized read-only teammate observability). Supersedes the "long-term product includes agent control" context of
  D-001; D-001's decision stands and now applies to every version.
- **Status:** Accepted.

## D-049 — Command-center dashboard (Level 1 block E, 2026-12-22)
- **Decision:** five views (Overview, Live agents, Activity history, Devices and connections, Settings). Live agents
  groups every open session into exactly one of Needs your attention (Needs approval, Failed), Working now, Idle or
  awaiting input (Idle, Your turn), Disconnected or uncertain (Lost contact, or Working with no event for 10 minutes),
  plus Detected but unmonitored (from process counts) and Recently ended (24 h). Every Overview counter shows its
  definition. Activity is described in fixed phrases built from status, last event type and category only
  ("Editing files" only while that tool call has started and not ended). Navy palette by re-tinting the neutral
  scale; no new dependency; reduced motion respected. The development proxy forwards one write, the session name
  POST, same-origin with `x-a2a: 1` and a 1 KiB body limit.
- **Status:** Accepted (Level 1 mandate).

## D-048 — Agent process counts (Level 1 block A, approved 2026-12-22 "Enable counts")
- **Decision:** on Windows the reporter counts `claude.exe` and `codex.exe` processes every 60 s with one bounded
  PowerShell query (15 s timeout), outside `WindowsApps` (the Claude desktop app itself) and excluding a process whose
  parent is the same kind. Only two integers 0–64 leave PowerShell; paths are compared inside it. The heartbeat
  carries `processes: {claude_code, codex}` when the latest scan is under 3 minutes old; the server stores them on the
  reporter row (migration 0010) and `GET /v1/devices` shows a reader their own devices only. The dashboard shows
  max(0, processes − monitored non-ended sessions) per device and provider as "Detected but unmonitored".
- **Limits:** counts are not sessions (no per-process correlation without reading command lines); Claude Code started
  through `node.exe` (npm install) is not counted; other platforms report no counts.
- **Rejected:** reading command lines, window titles or process memory; matching processes to sessions.
- **Status:** Accepted.

## D-047 — Session names and owner-only Level 1 fields (Level 1 block D, approved 2026-12-22 "Only me for now")
- **Decision:** the owner may name a session (1–60 characters, no control or format characters; empty removes it),
  stored in `session_names` per team with row-level security and the 30-day purge. Activity categories, process
  counts and names are returned to the session's owner only (`mine`); teammates get `null` and see no new field,
  whatever the sharing level, so existing sharing is not widened. Cookie writes need the same-origin checks.
- **Status:** Accepted.

## D-046 — Idle status (Level 1 block B, 2026-12-22)
- **Decision:** a session whose start was observed and that has had no turn yet is Idle ("Waiting for your first
  instruction"), not Working. A prompt makes it Working. Status separation: lifecycle (status), activity (last event
  type and category), connectivity (Lost contact, from heartbeats), coverage (unmonitored counts) and availability
  (server connection) are shown separately and never inferred from one another. Engine version 3 re-derives the index.
- **Status:** Accepted.

## D-045 — Activity categories (Level 1 block C, 2026-12-22)
- **Decision:** the reporter maps the hook's tool name, in memory, to one of read, search, edit, create, command, web,
  delegate, other (fixed table; unknown and MCP tools are other) and sends only the category, on tool and permission
  events. The tool name itself, its arguments and output never leave the hook process. The server validates the
  category against the same list and event types. No "testing" category: telling a test run from another command
  would need the command text.
- **Approval:** the mandate's instruction to continue the complete Level 1 is taken as approval (the explicit question
  was answered by the roadmap revision instead).
- **Status:** Accepted.

## D-044 — No package managers in the server image (personal V1 block 5, 2026-12-22)
- **Decision:** the runtime stage deletes npm, npx, corepack and yarn; the server runs `node` only. Removes 23 known high
  vulnerabilities that came with npm's bundled packages (EXP-4.30). The build stage still uses npm.
- **Status:** Accepted.

## D-043 — Delivery health in `a2a.js status` (personal V1 block 4, 2026-12-22)
- **Decision:** while the reporter runs, `status` reads its delivery counts and says "Delivery: working" or "failing"
  with the failure reasons of this run and that events wait in the queue. No new file, field or network call.
- **Status:** Accepted.

## D-042 — Unconfirmed activity and lost-event diagnostics (personal V1 block 1, 2026-12-22)
- **Decision:** never change a status without an event. When Working or Needs approval has had no event for 10 minutes,
  the card and details add "No event for …: still working, or stopped without A2A seeing it end". `a2a.js status` reports
  hook coverage and recently lost events (counts and causes from `hook-failures.log`). Cards show the last observed
  event type (`session_index.last_event_type`, migration 0009; derived like the other index columns).
- **Rejected:** a timeout that turns such sessions into Ended or Lost contact (a long tool run is silent too, and the
  reporter is alive, so either would be invented); process scanning for agents without hooks (new data collection).
- **Status:** Accepted.

## D-041 — `/a2a-live-check` skill (P-023 item 1, approved 2026-12-22)
- **Decision:** one project skill, invoked by hand only, that runs `server/test/live/team-live.ts`. The script gained a
  check of what it needs before starting, named steps with hints, a repository and branch label, a 4-minute deadline,
  `--fail-after <step>` to test clean-up, and a verified clean-up (no folder, process or setting left).
- **Rejected:** a new script beside it (two live checks to keep in step); installing gstack's QA skill (P-023).
- **Status:** Accepted.

## D-040 — Repository and branch labels (V1 completion; approved 2026-12-21 as P-022)
- **Context:** V1 keeps optional repository and branch labels; paths and other raw data must never be sent.
- **Decision:** a person names a folder with `a2a.js label <folder> --name "..." [--branch]`. The hook compares the session's
  `cwd` with the labelled folders in memory and passes on only the name, plus the branch from that folder's `.git/HEAD` if
  chosen. Event schema version 2 adds `repository` and `branch`; unlabelled events stay version 1. The server keeps the
  newest labels per session and shows them to whoever may see the session.
- **Privacy boundary changed:** the hook reads `cwd` (only when a folder is labelled) and `.git/HEAD` (only with `--branch`).
  The labels file in the owner-only reporter folder holds the paths the person entered; it is never sent.
- **Safeguards:** no path separators in a repository label; another repository inside the folder gives no branch instead of
  a wrong one; Git pointers to network paths are refused, since opening one would send the user's Windows sign-in to
  that computer; a slow disk costs at most 250 ms; every failure means an event without a label.
- **Alternatives rejected:** folder names, paths and Git remote addresses as labels (customer names, hosts, tokens).
- **Trade-offs:** future branch names are shared unseen once `--branch` is chosen; labels already sent stay until retention; a server
  older than this version rejects labelled events, so the server is updated before devices.
- **Status:** Accepted.

## D-039 — One device command for setup and removal (V1 completion)
- **Context:** V1 requires a one-command install and a clean uninstall for Claude Code and Codex. Before, a device needed
  three programs and Codex had no installation at all.
- **Decision:** `a2a.js` (reporter package, no new dependency) with `setup`, `hooks`, `start`, `stop`, `status`, `remove`.
  The hook installer moved from the server's scripts to the reporter so that a device needs only the reporter.
- **Choices for review:** (1) Nothing is changed without `--yes`, and `--user` or `--project` must be named. (2) Settings files
  are checked before the single-use code is used. (3) Codex hooks go to `hooks.json`; Codex's own review of new hooks
  is not bypassed: the user is told to use `/hooks`. (4) Start at sign-in is opt-in (`--autostart`): one script in the
  user's Startup folder, no service and no registry change. (5) `stop` is a new request on the existing local channel with
  the same proof as every other request; it adds no power, since the same user can already end the process. (6) `remove`
  keeps the key, credential and queue unless `--delete-data` is given, and deletes only the reporter's own three folders.
- **Trade-offs:** projects set up with `--project` are not remembered, so each needs its own `remove --project`.
- **Status:** Implemented (EXP-4.21), awaiting review.

---

## Proposed (not approved)

## P-020 — Live dashboard through a local token-holding proxy (Stage 4.2)
- **Context:** Stage 4.2 connects the dashboard to the server, refreshes every 2 s, handles disconnection,
  authentication errors and reconnection, indicates truncation, and must keep the development token out of
  the frontend bundle, URLs, browser storage and logs by using a local server-side proxy.
- **Proposal:** a small Node proxy in the dashboard package (`docs/ARCHITECTURE.md`, "Dashboard proxy and
  live data") that serves the built dashboard and adds the token to an allow-list of read-only API routes,
  with Host and Origin checks against DNS rebinding and cross-site reads; the browser calls same-origin
  `/api/...` only. Polling with sequential 2 s refreshes; on failure the data is cleared rather than shown
  stale. A development stack script and `claude --settings` for temporary hooks. One new development
  dependency, `@types/node` 24.19.5 (same version as the server), for type-checking the proxy.
- **Alternatives considered:** Vite's dev-server proxy only (development mode only; less control over
  headers, hosts and logging); serving the dashboard from the A2A server itself (mixes the ingestion server
  with UI serving and its token handling); a token typed into the browser (stored in browser memory or
  storage, which the stage forbids); keeping stale data visible during an outage (could show Working for an
  agent that is no longer observed).
- **Trade-offs:** anyone who can reach 127.0.0.1:8788 on this machine can read every session (development
  only; real authentication is Stage 7); polling every 2 s re-derives all sessions on the server each time
  (development volumes only); one failed refresh briefly clears the view; `claude --settings` hooks verified
  in `-p` mode only, not interactively.
- **Status:** Proposed.

## P-001 — Experimental probes use Node.js built-ins only
- **Context:** Node.js v24.5.0 is installed; `jq` is not. EXP-0.2.1 used a Node built-in-only probe.
- **Decision:** Proposed: continue using Node.js built-ins for Stage 0 experiment scripts.
- **Reasoning:** No dependency installation; JSON parsing available; already proven to run as a hook.
- **Alternatives:** Python (available), PowerShell, Git Bash + jq (jq not installed).
- **Trade-offs:** Not a production-stack decision; Node process start-up cost per hook not yet measured.
- **Status:** Proposed.

## P-012 — Register all production hooks as synchronous command hooks (Stage 1.6)
- **Context:** EXP-1.6 (one run per scenario): async hooks lost the final `Stop`; synchronous hooks delivered
  every event.
- **Decision:** Proposed: all nine events as synchronous command hooks.
- **Status:** **Not approved** (external review of Stage 1.6). Strategies are compared in Stage 1.6.1.
