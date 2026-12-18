# Architecture

Status: **PRELIMINARY.** This describes components and responsibilities. The local reporter uses Node.js,
TypeScript (strict), `node:test` and npm (D-012). No server framework, language, database or transport is
selected; the server's deployment is the approved Docker requirement. Technology choices require experimental
evidence and approval (see `docs/DECISIONS.md`).

## Data flow

```
Developer machine (local reporter)          Self-hosted server (Docker)
----------------------------------          ---------------------------
Claude Code / Codex                          Server ingestion
  │ hook                                       │
  ▼                                            ▼
Provider-specific hook adapters              Session state engine ──► Alert engine
  ▼                                            │
Local privacy enforcement                      ▼
  ▼                                          Database
Event normalization                            │
  ▼                                            ▼
Persistent local event queue                 Live dashboard  (filtered by Team permissions)
  ▼
Reporter sender ───────── network ─────────► Server ingestion
```

Ordering is deliberate: privacy enforcement happens before normalization output is persisted, so raw
payloads never reach disk or network.

## Components

| Component | Responsibility | Key constraints |
|---|---|---|
| Provider-specific hook adapters | Receive hook input from each agent (Claude Code, Codex) and hand it on. | Must return quickly, never block or alter the agent, never write to stdout in a way the agent interprets, swallow own errors. |
| Local privacy enforcement | Remove secrets and reduce raw input to the fields allowed by the person's sharing level (F4, F18). | Allow-list, not deny-list. Runs before anything is stored or transmitted. Enforced locally. |
| Event normalization | Map provider events to one provider-independent event schema. | Schema versioned. Unknown events handled safely. |
| Persistent local event queue | Store normalized events durably until delivered. | Bounded size; survives restarts and server outages; never contains raw payloads. |
| Local reporter | Deliver queued events to the server; send a heartbeat every 30 s (F6). One-command install and clean uninstall (F1). | Runs independently of the agent process; retries with backoff; failures never affect agents. |
| Server ingestion | Authenticate reporters, validate, deduplicate and accept events (F8). | Strict input validation; idempotent ingestion. |
| Session state engine | Derive each session's status: Working, Needs approval, Your turn, Failed, Lost contact, Ended (F9). | Deterministic; tolerant of out-of-order and missing events; `Stop` is never task success; missing heartbeats → Lost contact. |
| Database | Persist event history and session state (F10). | Default 30-day retention. Engine not selected. |
| Live dashboard | Prioritized live agent list, agent cards, session timeline, filters (F12–F15). | Read-only in V1; fields limited by sharing level. |
| Team permissions | Teams, invitation links, member removal, admin/member roles, sharing levels (F16–F18). | Enforced server-side on every query, in addition to local enforcement. |
| Alert engine | Alerts for excessive approval wait, failure or lost contact, potential overlapping file modifications (F19–F21) to Slack or Discord. | Observational only; no actions on agents. |

## Reporter implementation (Stages 1.1–1.4.1)

Repository layout (one Git repository; reporter is a self-contained npm package):

```
reporter/
  package.json, package-lock.json, tsconfig.json
  src/event.ts                 normalized event schema v1 (types and constants)
  src/validate.ts              runtime validation of normalized events
  src/input.ts                 bounded parsing of raw hook input (1 MiB, UTF-8, JSON object)
  src/session-key.ts           session key generation and import (no storage)
  src/session-ref.ts           session_ref derivation (HMAC-SHA256)
  src/key-store.ts             persistent session key storage (portable logic, Stage 1.4.1)
  src/key-store-windows.ts     Windows owner-only ACL protection for the key store
  src/providers/claude-code.ts Claude Code hook event names → normalized event types
  src/providers/claude-code-hook.ts  raw Claude Code hook input → normalized event (allow-list, fail closed)
  test/                        node:test suites, compiled with the sources to dist/
```

### Normalized event schema, version 1
A closed set of six fields; any other field is rejected. All values are bounded by their format.

| Field | Type and format |
|---|---|
| `schema_version` | number, exactly `1` |
| `event_id` | lowercase UUID version 4 |
| `provider` | `"claude-code"` (Codex added once its mechanism is verified) |
| `session_ref` | 64 lowercase hex characters; opaque; never the provider's raw session ID (UUIDs are rejected) |
| `event_type` | one of the normalized types below |
| `observed_at` | UTC timestamp `YYYY-MM-DDTHH:mm:ss.sssZ`, a real calendar instant |

| Normalized `event_type` | Claude Code hook event |
|---|---|
| `session_start` | `SessionStart` |
| `prompt_submit` | `UserPromptSubmit` |
| `tool_use_start` | `PreToolUse` |
| `tool_use_end` | `PostToolUse` |
| `agent_stop` | `Stop` (never task success, D-008) |
| `session_end` | `SessionEnd` |
| `tool_use_failure` | `PostToolUseFailure` (one tool call failed; the turn continues — not an agent failure) |
| `permission_request` | `PermissionRequest` (a tool call needed a permission decision; the decision is not recorded) |
| `agent_turn_failure` | `StopFailure` (the turn ended because of an API error, in place of `Stop`) |

The last three were added in Stage 1.3 from EXP-1.3. `schema_version` stays `1` (D-018): the change only adds
`event_type` values and nothing has been stored or sent yet.

**Unresolved event mappings (Stage 1.3; not normalized, rejected as `unsupported_event`):**
- `PermissionRequest` on Claude Code 2.1.168: not sent for an automatically denied call in `-p` mode
  (0/3), so on older versions the absence of `permission_request` does not mean no approval was needed.
  Interactive permission dialogs (a person answering) were not exercised on any version.
- `PermissionDenied`: never observed (documented to fire only for auto-mode classifier denials, not tested).
- `Notification` (including `permission_prompt`, documented to fire after a prompt has waited ~6 s):
  never observed in `-p` mode; not normalized.
- The outcome of a permission request (approved or denied) has no verified event: an automatically denied
  call produced neither `PostToolUseFailure` nor `PermissionDenied`.
- `StopFailure` error categories other than `model_not_found` (rate limit, authentication, server error,
  maximum output tokens, ...) were not reproduced; they are mapped by event name only and the category is
  not captured.
- `PostToolUseFailure` with `is_interrupt: true` (a user interrupt) was not reproduced.
- Other hook events (`SubagentStop`, `PreCompact`, `PostToolBatch`, ...) are not investigated.

The schema has no field for prompts, transcripts, paths, working directories, tool names, tool arguments,
tool responses or raw payloads. Provider-specific definitions are kept in `src/providers/` and are not part of
a normalized event.

### Validation rules
- `validateEvent(input)` never throws. It accepts only plain objects (or null-prototype objects), reads only own
  data properties (accessors are rejected without being invoked) and returns a new frozen object containing
  exactly the six fields.
- Error codes: `invalid_input`, `missing_field`, `invalid_value`, `unsupported_event_type`, `unknown_field`.
  Errors carry at most a schema field name, never input values or unexpected key names (S2), and nothing is
  logged.
- `event_id` is generated with `crypto.randomUUID()` when an event is created.
- Not yet defined: the transport format sent to the server.

### Raw hook input handling (Stages 1.2, 1.2.2)
`normalizeClaudeCodeHookInput(input, key, now)` never throws and returns either a validated event or an
error code; it never returns both.
1. Reject an invalid session key (`invalid_key`).
2. Reject input over 1 MiB of UTF-8 before decoding or parsing (`input_too_large`); the limit counts a byte
   order mark. Ignore one leading byte order mark for both bytes and string input (any further one is invalid
   JSON). Reject invalid UTF-8 (`invalid_encoding`), invalid JSON (`invalid_json`) and non-object JSON
   (`not_an_object`).
3. Reject input in which `hook_event_name` or `session_id` occurs more than once as a top-level key,
   including escaped spellings (`duplicate_field`), because `JSON.parse` silently keeps the last value. After
   `JSON.parse` has accepted the text, a linear scan skips string tokens, tracks bracket depth and collects
   the top-level keys (D-017); no regular expressions are used.
4. Read only `hook_event_name` and `session_id`, as own data properties. `hook_event_name` must be one of the
   nine supported events (`unsupported_event` otherwise); `session_id` must be UUID-formatted
   (`invalid_field`) and is lowercased before derivation. Every other field, at any depth, is ignored and
   never copied.
5. Derive `session_ref`, assign `event_id` and `observed_at`, and re-validate the event against schema v1
   (`internal_error` on any unexpected failure, including a crypto library failure).

Errors contain only the code and, where relevant, `hook_event_name` or `session_id` as a field name — never
input values, key material, parser or exception messages. The module performs no I/O and writes no output.

### Session reference derivation
`session_ref = hex(HMAC-SHA256(key, "a2a:session_ref:v1" NUL provider NUL providerSessionId))` (D-015). The
key is 32 bytes from the OS CSPRNG (`crypto.randomBytes`), held as a secret `KeyObject`. Generation and
derivation are separate modules. `deriveSessionRef` uses the session ID exactly as given; the Claude Code
adapter lowercases it first, so every spelling of one UUID gives one reference. Invalid arguments give
`invalid_key`, `invalid_provider` or `invalid_session_id`; a failure inside the crypto library gives
`internal_error` (as does a `createSecretKey` failure in `importSessionKey`).

### Session key storage requirements (Stage 1.4.1: implemented on Windows)
1. **One key per user per installation**, created once on first use and reused by every hook process; a
   per-process or ephemeral key would break session correlation.
2. **Creation is atomic:** concurrent hook processes must not create different keys (create-exclusive, then
   re-read on conflict).
3. **Access restricted to the owning OS user:** file mode `0600` in a `0700` directory on POSIX; an ACL
   granting only the current user on Windows. Optionally an OS secret store (DPAPI, Keychain, libsecret) when
   evaluated in its own step.
4. **Stored outside any repository, project or agent settings directory**, at a fixed per-user path that is
   not influenced by hook input; symbolic links and wrong ownership or permissions are rejected on read.
5. **Never transmitted, logged, printed, included in events or errors, or sent to the server.**
6. **Read and validated on every use** (exactly 32 bytes, not all zero). A missing, unreadable or invalid key
   after creation is a failure: the reporter produces no events and never falls back to a fixed, empty or
   ephemeral key.
7. **Rotation and loss** produce new references: in-flight sessions lose correlation. Rotation is an explicit
   user action, not automatic.
8. **Uninstall removes the key** (F1 clean uninstall).
9. **Temporary key buffers are cleared** (`fill(0)`) after import wherever the reporter owns them (the
   buffer read from storage, newly generated material once persisted). `importSessionKey` copies the
   material into a `KeyObject` and leaves the caller's buffer untouched, because it does not own it.

### Session key storage implementation (Stage 1.4.1, D-019)
`loadOrCreateSessionKey({ root?, platform? })` never throws and returns `{ key, created }` or a code.
- **Location:** `<root>\session-key\key.bin`; default root `%USERPROFILE%\.a2a` on Windows (`$HOME/.a2a`
  elsewhere). Not `%LOCALAPPDATA%`: processes descended from the packaged Claude Desktop app have new
  `%LOCALAPPDATA%` folders redirected into the package's private storage, so desktop and terminal hooks would
  get different keys (EXP-1.4.1). `%USERPROFILE%` is not redirected.
- **Atomic creation:** the key is generated and written (`wx`, `fsync`) into a private staging directory
  `<root>\.session-key.staging-<uuid>` whose ACL was set and confirmed first; the staging directory is checked
  again and then renamed to `session-key`. A rename never replaces an existing directory (EXP-1.4.1), so of
  concurrent first runs exactly one wins and the others load its key. Transient rename failures are retried
  (5 × 50 ms); the outcome, not the error code, decides.
- **First run vs. loss:** `session-key` absent → first-time initialization (`created: true`). Present with
  the key missing → `key_missing`; unreadable → `key_inaccessible`; malformed → `key_corrupt`. None of these
  is ever repaired or replaced. Deleting the whole `session-key` directory is indistinguishable from a first
  run and creates a new key (reset/uninstall semantics).
- **File format:** 69 bytes: `A2AK`, version `0x01`, 32 key bytes, SHA-256 of the preceding 37 bytes.
- **Checks on every load:** application and key directories are real directories (junctions and symbolic
  links rejected), the key file is a regular file with exactly one hard link, and the directory and file are
  owner-only (below); then the key is read through one descriptor and imported. Any failure → no key.
- **Windows protection:** Windows ignores POSIX modes (verified), so the staging directory gets an explicit
  DACL via Windows PowerShell `Set-Acl`: owner = current user, inheritance removed, one Allow entry
  (FullControl, inherited by children) for the current user SID. Verification reads both descriptors with
  `Get-Acl` and checks SDDL (language-independent): owner is the user, the directory DACL is protected, every
  Allow entry names the user (Deny entries tolerated), no object or conditional entries. Paths are passed in
  environment variables, never interpolated. Cost: ~0.35 s per PowerShell call; a load makes one, a first
  run three.
- **Codes:** `unsupported_platform` (macOS, Linux: no protection implemented yet), `invalid_location`,
  `key_missing`, `key_corrupt`, `key_inaccessible`, `insecure_storage`, `verification_failed`,
  `initialization_failed`, `internal_error`. Results never contain key material, paths or system messages.
- **Buffers:** generated material, the encoded file buffer and the read buffer are cleared (`fill(0)`) after
  use; the `KeyObject` holds the only remaining copy in memory.
- **Portability:** the store depends on a `StorageProtection` interface (`restrictDirectory`, `verify`); a
  macOS or Linux implementation (mode `0700`/`0600`, owner and mode checks) plugs in without changing the
  storage logic.

### Future requirements (defined in Stage 1.2.2; not implemented)
Recorded from the Stage 1.2 security audit; each needs its own approved step.
- **R1 — Bounded streaming stdin reader.** The hook entry point reads stdin incrementally and stops as soon
  as more than `MAX_INPUT_BYTES` (1 MiB) have arrived: it drops what it has read, produces no event and never
  buffers further input. `parseHookInput`'s limit applies only to input already in memory.
- **R2 — Internal process lifetime limit.** Every hook process ends itself on an internal timer and never
  relies on stdin closing or on Claude Code's timeout (S1). The limit value is to be measured and approved.
- **R3 — No stdout output.** The hook process writes nothing to stdout (for some events Claude Code adds
  hook stdout to the agent's context [Documented]; EXP-0.2.5 checked injection at output level only) and
  nothing sensitive to stderr, and exits with status 0 on every path, including its own
  failures.
- **R4 — Clear temporary key buffers** after import where ownership permits (key storage requirement 9).
  *Implemented in Stage 1.4.1 for the key store.*
- **R5 — Secure persistent key storage** meeting key storage requirements 1–9 above. *Implemented in Stage
  1.4.1 on Windows; macOS and Linux not implemented; uninstall (requirement 8) not implemented.*
- **R6 — Measure real hook payload sizes** (per event type, including large `PostToolUse` tool responses)
  before the 1 MiB limit is confirmed; oversized payloads are currently dropped, so `tool_use_end` events
  with large responses would be lost.
- **R7 — Dependency auditing before every release:** `npm ci --ignore-scripts` from the committed lockfile,
  `npm audit` with zero unresolved vulnerabilities, and review of any new or changed dependency.

## Failure isolation principles
- The agent must behave identically whether A2A is healthy, broken, slow or absent.
- Hook adapters do minimal work and hand off; network I/O never happens inside the agent's hook path.
- All A2A errors are contained and recorded locally (without sensitive data).

## Evidence so far
- Claude Code 2.1.168 runs a synchronous `SessionStart` command hook and passes valid JSON on stdin to a
  Node.js process (EXP-0.2.1).
- The same hook with `async: true` also delivered valid JSON before teardown (EXP-0.2.2).
- Async hooks do not block the agent; async hooks still running at session end are terminated and their events
  lost (EXP-0.2.6, `-p` mode). Delivery reliability is preliminary only (EXP-0.2.4).
- A Claude Code Desktop session (bundled CLI 2.1.352) runs project-scoped async command hooks for all six tested
  events, including `SessionEnd` on archive (EXP-0.2.7, one session; approved). Desktop payloads carry
  more keys than CLI 2.1.168, so the reporter must keep an allow-list rather than assume a fixed payload shape.

## Reporter security requirements from experiments
From the EXP-0.2.2 security review (details in `docs/EXPERIMENTS.md`):
- **S1:** every hook process must self-terminate on an internal timer and must not rely on stdin closing or on
  Claude Code's timeout, because backgrounded async hooks have no enforced timeout (documented).
- **S2:** persist only allow-listed fields; never store unbounded input-derived data such as arbitrary key lists.
- **S3:** use a defined storage location with restricted permissions; count write failures (without sensitive
  data) so a lost event can be told apart from a missing one.
- Codex hook mechanism: not yet investigated.

## Open questions
- Event-to-status mapping per provider.
- How potential overlapping file modifications are detected without transmitting sensitive data.
- Whether the adapter-to-queue handoff should be in-process (hook command) or via a local long-running service.
- How to avoid event loss when async hook work outlasts the session (EXP-0.2.6).
- Codex integration mechanism.
- Transport event format, transport protocol, authentication scheme, database engine. (The internal
  normalized event schema v1 is defined above.)
- Session key storage on macOS and Linux; behaviour under an elevated (administrator) token; key rotation.
- Hook entry point lifetime limit value and stdin reader design (R1–R3).
