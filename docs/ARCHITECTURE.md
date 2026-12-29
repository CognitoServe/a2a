# Architecture

Status: **PRELIMINARY.** This describes components and responsibilities. The local reporter uses Node.js,
TypeScript (strict), `node:test` and npm (D-012) and delivers events to the server over loopback HTTP (D-028,
Stage 2.3). The server uses Node.js, TypeScript (strict), Fastify and
`node:test` (D-024, Stage 2.1) and stores events in PostgreSQL through `pg` (D-026, D-027, Stage 2.2). The
reporter-to-server transport is loopback HTTP for development only (Stage 2.3); the server's deployment is the approved Docker requirement. Technology choices require experimental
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
| Database | Persist event history and session state (F10). | 30-day retention by default, `A2A_RETENTION_DAYS` (`server/src/retention.ts`, D-038). PostgreSQL (D-026). |
| Live dashboard | Prioritized live agent list, agent cards, session timeline, filters (F12–F15). | Read-only in V1; fields limited by sharing level. |
| Team permissions | Teams, invitation links, member removal, admin/member roles, sharing levels (F16–F18). | Enforced server-side on every query, in addition to local enforcement. |
| Alert engine | Alerts for excessive approval wait, failure or lost contact, potential overlapping file modifications (F19–F21) to Slack or Discord. | Observational only; no actions on agents. |

## Reporter implementation (Stages 1.1–2.3)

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
  src/key-store-windows.ts     Windows owner-only ACL protection (key store, event queue, reporter pipe)
  src/event-queue.ts           durable local event queue (Stage 1.4.2)
  src/ipc.ts                   reporter IPC: pipe name, framing, mutual HMAC proofs (Stage 1.5.1)
  src/reporter.ts              persistent reporter process: start-up, request handling, R8 counters
  src/reporter-client.ts       client used by tests (and later by the hook entry point)
  src/reporter-main.ts         reporter process entry point (delivery settings from the environment)
  src/sender.ts                background delivery to the server (Stage 2.3)
  src/hook.ts                  hook launcher: the command a hook runs (Stage 1.6)
  src/hook-main.ts             Claude Code hook entry point (Stage 1.5.3)
  src/providers/claude-code.ts Claude Code hook event names → normalized event types
  src/providers/claude-code-hook.ts  raw Claude Code hook input → normalized event (allow-list, fail closed)
  test/                        node:test suites, compiled with the sources to dist/
```

### Normalized event schema, version 1
A closed set of six fields (version 1); any other field is rejected. All values are bounded by their format. Version 2 adds
only `repository` (1 to 40 characters, no slashes) and optionally `branch` (1 to 80 of `A-Z a-z 0-9 . _ - /`): labels a
person chose for a folder on their device (D-040). Events without a label stay version 1.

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
4. Read only `hook_event_name` and `session_id`, as own data properties. (Only if this device has labelled folders, the hook
   also compares `cwd` with them in memory and passes on the label, never the path; D-040.) `hook_event_name` must be one of the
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

### Local event queue (Stage 1.4.2, D-020)
`openEventQueue({ root?, platform?, maxEvents?, staleTemporaryMs? })` never throws and returns a queue
handle with `enqueue`, `readBatch`, `acknowledge` and `status`, or a code. One file per event:

```
<root>\queue\                owner-only (protected DACL, as the key store), created atomically by rename
<root>\queue\records\       <observed_at>_<event_id>.json   published records
<root>\queue\tmp\           records being written; never read
<root>\queue\quarantine\    corrupt, foreign or duplicate records moved aside; never deleted by A2A
```

- **Accepted input:** only objects that pass `validateEvent`; anything else (extra fields, raw hook payloads,
  keys, strings) is rejected with `invalid_event` and nothing is written. A record holds the six schema
  fields in schema order, `record_version` 1 and a SHA-256 checksum of the event serialization (~330 bytes;
  1 KiB maximum).
- **Atomic write:** exclusive create in `tmp\`, write, `fsync`, then publish with a hard link to the final
  name; the link fails if the name exists, so no writer overwrites another and no reader sees a partial
  record. The temporary name is then removed; stale temporary files (default > 60 s) are removed on open.
- **Concurrency:** writers in separate processes share nothing but the directory; no locks.
- **Duplicates:** an `event_id` already present in `records\` (any observation time) makes `enqueue` a
  no-op returning `duplicate: true`; two writers racing with the same record name are resolved by the link
  (one stores, the other gets `duplicate: true`). A duplicate that still slips in (same ID, different time,
  in a race) is delivered once by `readBatch` (the earliest), the other copy is quarantined, and
  `acknowledge` removes every record of that ID.
- **Reading:** `readBatch(limit)` (1–1000) returns validated, frozen events and deletes nothing. Each record
  is re-validated (name pattern, regular file, size, UTF-8, JSON shape, schema, checksum, name matching
  content). Bad records are moved to `quarantine\` and counted (`quarantined`); records that cannot be read
  at the moment are skipped and counted (`unreadable`) and left in place. Neither blocks healthy records.
- **Acknowledgement:** `acknowledge(ids)` (lowercase UUIDv4, at most 1000) deletes exactly those records;
  unknown or repeated IDs are ignored. Partial failure returns `delete_failed`; repeating is safe.
- **Ordering guarantee:** batches are ordered by `observed_at` (the reporter's wall clock at normalization),
  then by `event_id`. This is not arrival order and not a total order across processes: events from
  concurrent hook processes interleave by timestamp, clock adjustments can reorder them, and equal
  timestamps are ordered arbitrarily (by ID). Consumers must not infer causality from queue order alone.
- **Overflow policy:** when records + quarantined records + temporary files reach `maxEvents` (default
  10,000, i.e. about 3.3 MB of records; configurable 1–1,000,000), `enqueue` rejects the new event with
  `queue_full`. Existing events are never evicted. The limit is checked before writing, so concurrent writers
  can overshoot by at most (number of writers − 1). A rejected event is reported to the caller, never
  dropped silently; recording such rejections durably (S3) is the hook entry point's job, not yet built.
- **Durability limitations:** a published record has been `fsync`ed, but Windows offers no directory
  `fsync`, so after a power loss or OS crash a record published just before may be missing, and an
  acknowledged deletion may be undone — delivery is therefore **at least once**; consumers must deduplicate
  by `event_id`. A process killed mid-write leaves at most a temporary file, never a partial record
  (verified by kill tests). Disk-full and I/O errors return `write_failed`; the event is not stored.
- **Access:** on open, the queue directory and its three subdirectories must be real directories (no
  junctions or links) and owner-only (one PowerShell `Get-Acl` check for all four, ~0.35 s); otherwise
  `insecure_storage` / `verification_failed`. Later operations on the open handle do not re-check.
- **Codes:** `unsupported_platform`, `invalid_location`, `invalid_argument`, `insecure_storage`,
  `verification_failed`, `storage_unavailable`, `invalid_event`, `queue_full`, `write_failed`,
  `read_failed`, `delete_failed`, `internal_error` — never paths, input values or system messages.

### Persistent reporter process (Stages 1.5.1–1.5.2, D-021)
`node dist/src/reporter-main.js` (or `startReporter()`) runs one long-lived reporter per A2A root.

```
<root>\reporter\              owner-only, created atomically like the queue
<root>\reporter\ipc-secret    per-run 32-byte secret (hex); rewritten at start, removed at graceful stop
<root>\reporter\counters.json R8 counters, saved atomically
\\.\pipe\a2a-reporter-<32 hex of SHA-256(root)>   IPC endpoint (name reveals no user or path)
```

- **Start-up (fail closed at every step):** load the session key once (`key_store_failed`); open the queue
  once (`queue_failed`); open the reporter directory (`storage_failed`); listen on the pipe — a second
  reporter for the same root gets `already_running` (exclusive first instance, EXP-1.5.1); **immediately**
  replace the pipe's DACL and read it back over a second connection (`ipc_insecure`; Stage 1.5.2, F2);
  remove a crashed run's stale secret; load and save the counters and verify the directory is owner-only
  (`storage_failed`); write the secret and verify it is owner-only (`storage_failed`); then close every
  connection made so far, and only then serve requests. Any failure after listening closes the pipe and
  leaves the saved counters untouched. Measured: 3.9 s on first run, 2.2 s on restart (6–9 PowerShell calls).
- **Why the DACL is replaced:** a Node.js pipe gets Windows' default pipe DACL, which grants Everyone and
  Anonymous read access, and a principal without the user's SID could open it for reading (EXP-1.5.1). After
  replacement that principal is refused in every mode. The change applies to all instances of the pipe.
  The default DACL applies only while the restricting PowerShell runs (~0.4 s, EXP-1.5.2); requests are
  refused until ready, and connections made in that window are closed at ready.
- **Pipe DACL (Stage 1.5.2, F1):** exactly `D:P(D;;0x1f019f;;;NU)(A;;0x120000;;;OW)(A;;0x1f019f;;;<user>)`,
  owner = user (`isRestrictedPipeSddl`). Deny NETWORK first refuses remote (SMB) logons, including the
  user's own; the OWNER RIGHTS entry removes the owner's implicit READ_CONTROL/WRITE_DAC, which Windows
  otherwise grants even to a NETWORK logon of the owner (EXP-1.5.2).
- **Remote access: verified vs. not verified.** Verified: the DACL read back; effective rights computed by
  Windows AuthZ for synthetic local and NETWORK principals (this user via NETWORK: none). Not verified: a
  connection from another host. SMB loopback (`\\127.0.0.1\pipe\...`) carries the caller's interactive
  token, so it is not a remote test (EXP-1.5.2).
- **Protocol (`ipc.ts`):** one JSON object per line, at most 1,024 bytes; one request per connection;
  mutual authentication with the per-run secret: the client sends a nonce, the server proves the secret
  (HMAC over both nonces, server label), and only then does the client send its request with its own proof
  (client label). A process that occupies the pipe name (e.g. after a crash) never receives event data.
- **Requests:** `event` carries exactly `hook_event_name` and `session_id`, optionally `provider`, `repository` and `branch` (no other key is accepted, so raw
  payloads cannot be sent); it is normalized by `normalizeClaudeCodeHookInput` (session ID turned into
  `session_ref`, observation time = receipt) and stored with `enqueue`. `status` returns counters and queue
  size. Responses carry fixed codes only.
- **Limits:** 64 concurrent connections (configurable, minimum 4); a request must complete within 2 s;
  connections beyond the limit are dropped and counted.
- **R8 counters:** `accepted`, `duplicate`, `resets` and `rejected` with fixed reasons (`malformed_request`,
  `oversized_request`, `unauthorized`, `invalid_metadata`, `unsupported_event`, `queue_full`,
  `write_failed`, `internal_error`, `unavailable`, `timeout`, `incomplete_request`, `connection_limit`).
  Saturating integers; saved at most once per second and at graceful stop, so a crash loses at most ~1 s
  of counts. Unreadable-as-counters files restart from zero with `resets` incremented. Connections that
  never send a byte (e.g. the start-up DACL check's own) are not counted.
- **Shutdown:** Ctrl+C / Ctrl+Break / SIGTERM, or `close()`: removes the secret, stops accepting, lets open
  connections finish (up to 1 s), saves counters. A killed reporter leaves a stale secret, which only
  makes clients report `unavailable` until the next start rewrites it.
- **Client (`reporter-client.ts`):** `sendEvent({hookEventName, sessionId})`, `requestStatus()`; they never
  reject (invalid options or metadata give `invalid_argument`, unexpected errors `internal_error`; Stage
  1.5.2, F3); bounded
  in time (1 s default) and size, no retries, fixed codes (`unavailable`, `server_unverified`, rejection
  reasons, ...). It does not verify the reporter directory's ACL (it trusts the owner-only directory).

### Hook entry point (Stages 1.5.3–1.6, D-022)
`node dist/src/hook.js` is the command a Claude Code hook runs. It is a launcher with no static imports: it
loads `hook-main.js`, and if that or a dependency is missing, unreadable or broken it exits 0 silently (Stage
1.6, R1). A missing launcher, Node.js or `dist/` cannot be handled this way: Claude Code then reports a hook
error, and the agent is unaffected (EXP-1.6). No hook is registered permanently yet; the approved registration
is hybrid — `Stop`, `StopFailure`, `SessionEnd` synchronous, the rest async (D-023, EXP-1.6.1). Live checks:
`reporter/test/live/claude-hooks-live.ts` (real sessions, not part of `npm test`).
- **Input:** stdin read in chunks; the 1 MiB limit (`MAX_INPUT_BYTES`) is enforced while reading. Past it, the
  buffered chunks are dropped and the rest is drained without buffering until stdin ends (so the writer
  never gets a broken pipe), and no event is produced (R1).
- **Extraction:** `parseHookInput` (duplicate allow-listed keys rejected) and `extractClaudeCodeMetadata`:
  only `hook_event_name` (one of the nine supported events) and `session_id` (UUID, lowercased) are read.
- **Delivery:** `sendEvent` (authenticated IPC, Stage 1.5.1); the reporter derives `session_ref` and stores
  the event. The hook never loads the session key, never opens the queue and spawns no process (verified by
  tracing real hook processes).
- **Isolation (R2, R3):** writes nothing to stdout or stderr (warnings and uncaught-error reporting are
  suppressed); exits 0 on every path; ends itself `LIFETIME_MS` = 2 s after start-up whatever stdin or the
  reporter do; the IPC timeout is bounded by the remaining lifetime (at most 1 s).
- **Delivery-failure diagnostics (R8, client side):** failures the reporter cannot see are appended as
  `<ISO time> <reason>` to `<root>\reporter\hook-failures.log`, with reasons `oversized_input`,
  `invalid_input`, `unsupported_event`, `lifetime_exceeded`, `unavailable`, `timeout`,
  `server_unverified`, `protocol_error`, `internal_error`. Written only if the owner-only reporter
  directory already exists (the hook creates no directory and sets no ACL), only while the file is below
  64 KiB, never for rejections the reporter answered (those are in its counters), never with input content.
- **Cost:** ~75 ms per delivered event (median of 20; Node start-up alone 49 ms), ~68 ms with no reporter.
- **Lost texts (D-095):** `text_lost` in the same file, one line for each prompt or reply that personal history could not keep; written by the hook
  when the reporter did not take it, by the reporter when it had to give it up. `status` counts them.
- **Event loss:** an event is lost — recorded only as a diagnostic line — whenever no reporter answers
  (not started, crashed, starting up, or stopped), the input is oversized or invalid, or the lifetime runs
  out. Nothing is retried or spooled.

### Delivery to the server (Stage 2.3, D-028; development only)
- **Enabled by** `A2A_DEV_TOKEN` in the reporter's environment (the server's development token); destination
  `A2A_SERVER_URL`, default `http://127.0.0.1:8787`, restricted to `http://` and `127.0.0.1`, `[::1]` or
  `localhost` (connected as 127.0.0.1). Invalid settings stop start-up (exit 2, fixed code). The token is
  removed from the process environment at once and never written anywhere.
- **Cycle** (`sender.ts`, one at a time): read up to 100 queued events; `POST /v1/events` with only their six
  fields over `node:http` (one connection per request, 10 s deadline, response at most 1 MiB); accept the
  response only if it is a committed ingestion response for exactly this batch. Then delete the events
  reported `accepted` or `duplicate`, and move the `rejected` ones unchanged to `queue\quarantine\` as
  `<record>.<uuid>.rejected`. After a network error, timeout, non-200 status or invalid response nothing in
  the queue changes.
- **Schedule:** started once the reporter is ready; woken after each newly queued event; drains without delay
  while events remain; polls every 5 s when idle; after a failure waits 1 s · 2^(n−1), capped at 60 s, with
  equal jitter. On close a running request gets 1 s, then is aborted.
- **Statistics:** batches, accepted, duplicate, rejected, failures per reason (`network`, `timeout`,
  `unauthorized`, `server_error`, `client_error`, `invalid_response`, `queue_error`) and consecutive failures,
  in `<root>\reporter\delivery.json` (saved at most once per second and at shutdown; reset each start).
- **Guarantee:** at least once. An event leaves the queue only when a validated, committed server response
  names it; every uncertain case (lost response, crash, timeout, stop) resends it later, and the server
  answers `duplicate`.

### Future requirements (defined in Stage 1.2.2; not implemented)
Recorded from the Stage 1.2 security audit; each needs its own approved step.
- **R1 — Bounded streaming stdin reader.** The hook entry point reads stdin incrementally and stops as soon
  as more than `MAX_INPUT_BYTES` (1 MiB) have arrived: it drops what it has read, produces no event and never
  buffers further input. `parseHookInput`'s limit applies only to input already in memory. *Implemented in
  Stage 1.5.3 (drains the rest without buffering).*
- **R2 — Internal process lifetime limit.** Every hook process ends itself on an internal timer and never
  relies on stdin closing or on Claude Code's timeout (S1). The limit value is to be measured and approved.
  *Implemented in Stage 1.5.3 with a proposed 2 s.*
- **R3 — No stdout output.** The hook process writes nothing to stdout (for some events Claude Code adds
  hook stdout to the agent's context [Documented]; EXP-0.2.5 checked injection at output level only) and
  nothing sensitive to stderr, and exits with status 0 on every path, including its own
  failures. *Implemented in Stage 1.5.3 (nothing at all on stdout or stderr).*
- **R4 — Clear temporary key buffers** after import where ownership permits (key storage requirement 9).
  *Implemented in Stage 1.4.1 for the key store.*
- **R5 — Secure persistent key storage** meeting key storage requirements 1–9 above. *Implemented in Stage
  1.4.1 on Windows; macOS and Linux not implemented; uninstall (requirement 8) not implemented.*
- **R8 — Durable drop accounting (S3).** When the hook entry point cannot enqueue (`queue_full`,
  `write_failed`, ...), it must record the failure without sensitive data so lost events can be counted.
  *Reporter side implemented in Stage 1.5.1 (counters for every rejection the reporter sees); hook side in
  Stage 1.5.3 (bounded diagnostics file, not yet aggregated or reported anywhere).*
- **R6 — Measure real hook payload sizes** (per event type, including large `PostToolUse` tool responses)
  before the 1 MiB limit is confirmed; oversized payloads are currently dropped, so `tool_use_end` events
  with large responses would be lost.
- **R7 — Dependency auditing before every release:** `npm ci --ignore-scripts` from the committed lockfile,
  `npm audit` with zero unresolved vulnerabilities, and review of any new or changed dependency.

## Server ingestion (Stages 2.1 and 2.2; D-024, D-025, D-026, D-027)
`server/` is a separate package (`node dist/server/src/main.js`). It compiles in the reporter's
`src/event.ts` and `src/validate.ts` (`server/src/schema.ts`), so both sides validate events with the same code.

| Endpoint | Auth | Responses |
|---|---|---|
| `GET /health` | none | 200 `{"status":"ok"}` (process liveness only; does not check the database) |
| `POST /v1/events` | `Authorization: Bearer <A2A_DEV_TOKEN>` | 200 ingestion response; 400 `malformed_request` / `malformed_batch` / `empty_batch` / `batch_too_large`; 401 `unauthorized`; 413 `payload_too_large`; 415 `unsupported_media_type`; 503 `storage_unavailable`; 500 `internal_error` |
| anything else | – | 404 `not_found` |

- **Request:** `application/json` body `{"events": [<normalized event>, ...]}` with exactly that key, 1–1,000
  events (the reporter queue's batch maximum), at most 1 MiB. Prototype-poisoning keys are refused.
- **Ingestion response (HTTP 200, sent only after the batch's transaction committed):**
  `{"stored": true, "accepted": a, "duplicates": d, "rejected": r, "results": [{"index": i, "status": "accepted" | "duplicate", "event_id": "…"} | {"index": i, "status": "rejected", "errors": [{"code": "…", "field"?: "…"}]}]}`.
  - `accepted`: stored by this request. `duplicate`: already stored with identical content (a retry, or an
    identical repeat in the same batch). Both are durable: the reporter may delete them from its queue.
  - `rejected`: not stored, and retrying the same event cannot succeed. Codes are the validator's fixed codes
    (field names are schema field names only), `conflicting_event_id` (an event with the same `event_id` and
    different content is already stored, or appears earlier in the batch; the first one is kept), and
    `invalid_value`/`observed_at` for a year-0000 timestamp, which PostgreSQL cannot store (EXP-2.2).
    Rejected events are identified by index; their content is never echoed.
  - 503 `storage_unavailable` / 500 `internal_error`: the batch was rolled back and nothing is acknowledged;
    the client should retry the whole batch later (replays are safe).
- **Storage (`server/src/store.ts`, migration `0001_create_events.sql`):** table `events`, one row per event:
  the six normalized fields as typed columns (`event_id uuid` primary key), plus `received_at` (server
  clock). One transaction per batch: `INSERT ... ON CONFLICT (event_id) DO NOTHING` in `event_id` order, then
  a typed comparison of existing rows; deadlocks and serialization failures are retried up to 3 times.
- **Migrations (`server/src/migrate.ts`):** `server/migrations/NNNN_name.sql`, applied in order at start-up,
  each in one transaction with its `schema_migrations` row and checksum; serialized by an advisory lock;
  start-up is refused if an applied migration changed or is missing.
- **Connections (`server/src/db.ts`):** `A2A_DATABASE_URL` (required; never logged). One pool of at most 10
  connections with 5 s connect and statement timeouts; every connection has an error listener, so a lost
  database never stops the process. Database errors map to the two fixed codes above.
- **Authentication (temporary, development only):** one shared token from `A2A_DEV_TOKEN` (32–512 printable
  ASCII characters; start-up refused without it). Checked in `onRequest`, before the body is read, by a
  constant-time comparison of SHA-256 digests; the scheme is case-insensitive.
- **Binding:** `127.0.0.1:8787` by default; in development mode only loopback hosts (`127.0.0.1`, `::1`,
  `localhost`) are accepted.
- **Modes (D-037 step 7a, `server/src/config.ts`):** `A2A_MODE=development` (default) is the above. `A2A_MODE=team`
  refuses `A2A_DEV_TOKEN` and requires exactly one transport: TLS in the server (`A2A_TLS_CERT`, `A2A_TLS_KEY`:
  absolute PEM paths, checked to load and match; TLS 1.2+) or a TLS reverse proxy (`A2A_TRUSTED_PROXY`, an IP
  address; the server must bind a loopback or private address, answers only that peer, and only requests with
  `X-Forwarded-Proto: https`; otherwise 403 `untrusted_peer` / `insecure_transport`). Team transports send
  `Strict-Transport-Security: max-age=31536000`. Team settings in development mode are refused. The database URL
  may come from `A2A_DATABASE_URL_FILE` instead. Until credentials exist (steps 7c, 7d) every authenticated route
  answers 401 in team mode.
- **Teams (D-037 step 7b, migration 0004, `server/src/scope.ts`):** every stored row carries `team_id`
  (`teams` table; data from before teams, and all development-mode data, belong to the local team
  `00000000-0000-4000-8000-000000000001`). Event IDs are unique per team. Two layers: every query filters by
  team, and every data query runs in a transaction that sets `a2a.team_ids`; row-level security (forced, so it
  binds the tables' owner) hides other teams' rows and refuses writes into them. A credential resolves to a scope
  (`resolveBearer`): teams it may read, and the one team it writes to; write routes need a write team and read
  routes a read team (otherwise 403 `forbidden`). Another team's session answers 404 exactly like a missing one.
  `team_id` is never in an API response. Team mode refuses to start (`database_role_bypasses_rls`, checked before
  migrating) with a superuser or BYPASSRLS role; development mode may use either.
- **Accounts and sign-in (D-037 step 7c, migration 0005, `server/src/accounts.ts`, `web.ts`, `passwords.ts`):**
  team mode only. Users join teams through single-use invitations (24 h; SHA-256 stored) created by
  `server/scripts/admin.ts` or a team admin (`POST /v1/invitations`). Passwords: scrypt N=2^17 r=8 p=1, at
  least 12 characters, a short common-password list and no login or name inside. `POST /v1/auth/login` answers
  one fixed 401 `invalid_credentials` (unknown accounts cost one scrypt too); 10 failures in 15 minutes lock the
  account for 15 minutes; a delay per source address grows from 0.25 s to 8 s (memory only). Sessions: cookie
  `__Host-a2a` (256-bit, HttpOnly, Secure, SameSite=Strict; SHA-256 stored), 12 h idle, 7 days at most, ended by
  logout or a password change. Every POST under `/v1/auth/` and `/v1/invitations` needs `X-A2A: 1`,
  `Origin: https://<Host>` and `Sec-Fetch-Site` absent or same-origin (else 403). Read routes take the cookie and
  read the user's teams; a cookie never authorizes writes. The server serves `dashboard/dist` on the same origin
  (`/api/v1/...` is rewritten to `/v1/...`) with `Content-Security-Policy` (see `web.ts`), `nosniff`,
  `no-referrer`, `DENY` framing and `no-store` on every response. The dashboard asks `/api/v1/auth/me`: 404 (the
  development proxy) means development mode without sign-in.
- **Reporter enrollment (D-037 step 7d, migration 0006, `server/src/reporter-credentials.ts`,
  `reporter/src/credential.ts`, `reporter/src/enroll-main.ts`):** a member gets, only for themselves (D-084), a
  128-bit enrollment code (single use, 15 minutes; SHA-256 stored) from `POST /v1/enrollment-codes`. On the
  device, `enroll-main.js <https://server> <code> [--label] [--ca <PEM>]` generates a 256-bit secret, writes it to
  `<root>\reporter\credential.next` (owner-only), sends code, reporter ID and secret to `POST /v1/reporter/enroll`
  over verified TLS, and on success renames it to `credential`. In team mode the reporter (no
  `A2A_DEV_TOKEN`) reads that file for each request and sends `Authorization: Bearer <reporter_id>.<secret>`;
  the server resolves it on every request (revocation is immediate) to a write-only scope for the credential's
  team, and refuses a body naming another `reporter_id`. TLS: Node's CA store plus the recorded CA, TLS 1.2+,
  verification always on. Rotation: every 30 days the reporter writes a new secret to `credential.next`, calls
  `POST /v1/reporter/rotate`, then promotes it; the previous secret stays valid 10 minutes. If the saved secret
  is refused while `credential.next` exists, the reporter tries that one and promotes it when accepted.
  `delivery.json` records `credential`: `not_enrolled`, `enrolled` or `refused`; `hooks.js status` shows it.
  `GET /v1/reporters` lists a user's own devices (and, for admins, their team's); `POST
  /v1/reporters/<id>/revoke` revokes one.
- **Hardening after the review (EXP-4.18):** `checkPassword` counts an attempt in one statement before checking it;
  all password hashing goes through `inHashingSlot` (2 running, 16 waiting, then 429). `GET /v1/teams/<id>/members` and
  `POST /v1/teams/<id>/members/remove` (admins). `resolveReporter` and enrollment require current membership.
  `POST /v1/reporter/enroll/check` tells the holder of a code an opaque account value without using the code; the
  reporter saves it with `deliver_from`, deletes earlier events once the server has accepted the credential
  (`discarded` in `delivery.json`), and never sends them. `purgeEndedAccess` runs daily with the audit purge.
- **Sharing, owners, audit, limits (D-037 step 7e, migration 0007):** `session_owners` records the user who first
  reported a session, in the transaction that stores its events; events from another user are rejected with
  `foreign_session`. `memberships.sharing` is `status_only` (default) or `nothing`, set by the member with
  `POST /v1/sharing`. List, detail and timeline all start from `loadIndexedSessions`, which leaves out sessions not
  shared with the viewer (404 like a missing one) and adds `owner` (display name) and `device` (label); both are
  null in development. `audit_log` (`src/audit.ts`): time, actor user ID, action, target ID; written in the
  action's transaction; purged after 365 days at start-up and daily in team mode; no API. `src/rate-limit.ts`:
  in-memory token buckets keyed by authenticated identity (600 events, 4 heartbeats and 4 rotations a minute per
  reporter; 120 requests a minute per login session); 429 `rate_limited`, checked before the body is read. The
  reporter treats 429 like 503.
- **Start-up and shutdown:** configuration → migrations → listen; failures exit 1 with
  `a2a-server: start-up failed (<code>)` (`missing_database_url`, `invalid_database_url`,
  `database_unavailable`, `migration_mismatch`, `migration_failed`, …). On SIGINT/SIGTERM/SIGBREAK the server
  stops accepting requests (503 while closing), finishes in-flight ones with `connection: close`, then closes
  the pool.
- **Errors and logging:** every error is `{"error": <fixed code>}`; Fastify's logger is disabled; database
  errors are never logged or returned; the process prints only fixed status lines to stderr.
- **Not implemented:** database health reporting. (Retention, credentials, TLS, rate limits, teams: see D-037, D-038.)

## Device command (D-039)
`reporter/src/a2a.ts` is what people run on a device: it calls `enroll-main.ts`, starts `reporter-main.js` as a detached
process, and changes provider settings only through `hook-install.ts`. `stop` is a third request type of the local channel
(`event`, `status`, `stop`), refused unless the reporter process offers it. The local stack's `hooks.js` uses the same
installer for Claude Code.

## Retention and deployment (V1 checkpoint 8, D-038)
- **Retention** (`server/src/retention.ts`): at start-up and hourly, deletes events by `received_at`, 50 sessions per
  transaction, under the same per-session locks as ingestion, and recomputes the index in that transaction. A session
  without events loses its index, owner and reporter rows. Ingestion takes these locks before claiming the session.
- **Maintenance connection:** migrations, index rebuilds and retention use one connection with a 10-minute statement
  limit; requests keep 5 s.
- **Compose** (`compose.yaml`, `Dockerfile`, `deploy/`): `prepare` (one-off: creates database passwords, hands over the
  certificate), `db` (PostgreSQL 18, internal network, no published port) and `server` (team mode, TLS, not root,
  read-only file system, no capabilities). The server uses the ordinary role `a2a`. Use: `docs/DEPLOYMENT.md`.

## State engine (Stage 3.1, D-029)
`server/src/state.ts`. Derives each session's status from its stored normalized events; nothing derived is
stored. Statuses: Working, Needs approval, Your turn, Failed, Lost contact, Ended (`docs/PRODUCT.md`).

- **Determinism:** a session's status is a pure function of the *set* of its events. Events are grouped by
  `session_ref`, deduplicated by `event_id` and folded in one total order: `observed_at`, then lifecycle rank
  for the same millisecond (`session_start` < `prompt_submit` < `tool_use_start` < `permission_request` <
  `tool_use_end` = `tool_use_failure` < `agent_stop` = `agent_turn_failure` < `session_end`), then `event_id`.
  Delivery order, batching and redelivery do not change the result.
- **Recovery:** `loadSessionStates(pool, refs?)` recomputes from the `events` table, so a restarted server
  derives the same states as before.
- **Output per session:** `status`, `status_since`, `last_event_at`, `events`, `unchanged` (events that did not
  change the status), `duplicates`, `start_missing`. No raw or sensitive fields exist to expose.
- Not exposed by any endpoint yet (dashboard is Stage 4).

| From \ event | session_start | prompt_submit | tool start/end/failure | permission_request | agent_stop | agent_turn_failure | session_end |
|---|---|---|---|---|---|---|---|
| (first event) | Your turn | Working | Working | Needs approval | Your turn | Failed | Ended |
| Working | – | – | – | Needs approval | Your turn | Failed | Ended |
| Needs approval | – | Working | Working | – | Your turn | Failed | Ended |
| Your turn | – | Working | – | – | – | Failed | Ended |
| Failed | – | Working | – | – | Your turn | – | Ended |
| Ended | Your turn | – | – | – | – | – | – |

`–` = unchanged. Lost contact is never derived from events.

**Ambiguous transitions (decided as follows; each is tested):**
1. **Tool events after the turn ended** (Your turn or Failed) are treated as late events of the finished turn
   (asynchronous hooks) and ignored. Consequence: if a turn's `prompt_submit` is lost, that turn shows
   Your turn until its end event; only `prompt_submit` restarts work.
2. **Tool failure** (`tool_use_failure`) is one failed call inside a turn: Working, never Failed.
3. **`agent_stop`** means "Your turn", never success; there is no completed status.
4. **Failed → `agent_stop`** gives Your turn (a later turn whose `prompt_submit` was lost). Your turn →
   `agent_turn_failure` gives Failed.
5. **Needs approval** is left by any later tool event, `prompt_submit` or turn end. The approval outcome is
   not recorded (Stage 1.3), so approved and denied cannot be told apart. `permission_request` is not sent
   in every case on 2.1.168 (EXP-1.3), so Needs approval can be missed.
6. **Ended** is set only by `session_end`. Later events of that session are ignored except `session_start`
   (resume), which gives Your turn. Ended is never inferred from silence, a timeout or a missing event;
   a session whose `session_end` was lost stays in its last status indefinitely.
7. **`session_start` inside a live session** (clear, compaction, resume) changes nothing.
8. **Missing `session_start`:** a status is still derived from the other events and `start_missing` is set.
9. **Lost contact** awaits reporter heartbeats (not implemented); until then a silent session keeps its last
   status.
10. **Clock dependence:** ordering uses `observed_at`, taken by each hook process at start-up. In the hybrid
    configuration asynchronous non-terminal events were received before the synchronous `Stop` in 10/10
    sessions (EXP-1.6.1), and late ones are handled by rule 1, but a slow asynchronous `prompt_submit`
    observed after its turn's `agent_stop` would show Working until the next event (unverified, not observed).

## Agent status API (Stage 3.2, D-030)
`server/src/sessions.ts`, routes in `server/src/app.ts`. Read-only; every endpoint requires the development
token (`Authorization: Bearer`, checked before anything else) and answers `cache-control: no-store`. Status
is derived on every request from the stored events by the state engine (D-029); nothing is cached or stored.

| Endpoint | Query | Response (200) |
|---|---|---|
| `GET /v1/sessions` | `provider`, `status`, `limit` (1–200, default 50), `cursor` | `{ sessions: [view], next_cursor }` |
| `GET /v1/sessions/:session_ref` | none | `{ session: view }`, or 404 `not_found` |
| `GET /v1/sessions/:session_ref/events` | `limit`, `cursor` | `{ session_ref, events: [{ event_id, event_type, observed_at, status_after }], next_cursor }`, or 404 |

- **Session view:** `session_ref`, `provider`, `status` (`working`, `needs_approval`, `your_turn`, `failed`,
  `lost_contact`, `ended`), `needs_attention`, `status_since`, `last_event_at`, `event_count`,
  `start_missing`. Person, repository, branch, task and other card fields are not collected, so they are not
  returned (no placeholders). `received_at`, `schema_version` and raw data are never returned.
- **Order:** attention rank (Needs approval, Failed, Lost contact, Your turn, Working, Ended), then most recent
  `status_since`, then `session_ref`: a total order. `needs_attention` is true for Needs approval, Failed and
  Lost contact only; Your turn is a normal status (D-030). Timelines
  use the engine's order (`observed_at`, lifecycle rank, `event_id`).
- **Pagination:** keyset cursors (base64url of the last item's sort key: rank, `status_since`, `session_ref`;
  or `observed_at`, `event_type`, `event_id`). A page starts strictly after the cursor's position, so no item
  is repeated within a walk; a session whose status changes between requests can move to a page already read
  or still to come. `next_cursor` is `null` on the last page.
- **Errors (fixed bodies, inputs never echoed):** 401 `unauthorized`; 400 `invalid_query` (unknown, repeated
  or malformed parameter), `invalid_cursor`, `invalid_session_ref` (not 64 lowercase hex),
  `malformed_request` (router errors: undecodable or overlong path parameter); 404 `not_found`;
  503 `storage_unavailable`, 500 `internal_error`.
- **Cost:** each list request reads every stored event; each session request reads that session's events
  (index `events_session_observed_idx`). Adequate for development volumes only; retention (carried forward)
  and Stage 4 must bound it.

## Dashboard proxy and live data (Stage 4.2, P-020 proposed)
- **Proxy** (`dashboard/proxy/`, Node built-ins only, run with Node's type stripping): serves `dist/` and
  forwards `GET`/`HEAD` `/api/v1/sessions`, `/api/v1/sessions/<64 hex>` and `.../events` to the server's
  `/v1/...` with the query unchanged, adding `Authorization: Bearer <A2A_DEV_TOKEN>`. Nothing else from the
  browser request is forwarded (no cookies, no `Authorization`); upstream headers are dropped; answers must be
  JSON and at most 2 MiB. Binds 127.0.0.1; refuses a `Host` other than its own loopback name and port (421,
  DNS rebinding) and API requests from another origin (`Origin`, `Sec-Fetch-Site`; 403). Fixed errors:
  502 `server_unreachable` (connection refused or 5 s timeout), 502 `bad_gateway`, 404, 405, 400. Static
  files: no dotfiles, no path outside `dist/`; HTML carries a CSP (`default-src 'self'`, `connect-src 'self'`,
  `frame-ancestors 'none'`). Token read once from the environment, then deleted from it; never logged.
- **Client** (`src/api/http-api.ts`): same-origin `fetch` with `credentials: 'omit'`, `cache: 'no-store'`;
  network failure = disconnected (proxy), 502 `server_unreachable` = disconnected (server), other errors by
  fixed code; malformed answers are errors, never rendered.
- **Refresh:** sessions, and the selected session with its loaded timeline pages, every 2 s; the next
  refresh starts after the previous one ends. A failed refresh clears the data (status unknown, not stale)
  and retrying continues, so the view recovers by itself. Sidebar shows Connected / Disconnected / Not
  authorized / Server error with the last update time.
- **Truncation:** more than 1,000 sessions shows a notice and "1000+ sessions (truncated)".
- **Local stack** (`server/scripts/dev-stack.ts`, `docs/DEVELOPMENT.md`): throwaway cluster, server,
  reporter and proxy with a random token; hooks applied per invocation with `claude --settings <file>`.

## Dashboard (Stage 4.1, D-031)
`dashboard/`: React 19, TypeScript, Vite 8, Tailwind CSS 4; tests with Vitest, Testing Library and jsdom.
Startup instructions in `dashboard/README.md`.

- **Not connected yet:** data comes from `createFixtureApi` (`src/fixtures/fixture-api.ts`), an in-memory
  implementation of the `StatusApi` interface (`src/api/types.ts`, the Stage 3.2 contract). No network
  request, authentication or agent control exists.
- **Fixture fidelity:** synthetic events (`src/fixtures/events.ts`, seeded, no captured data) are turned into
  `responses.json` by the server's own `deriveSessionStates`, `sessionTimeline`, `sessionPage` and
  `eventPage`. `contract.test.ts` re-derives and compares, and checks that the fixture API filters and pages
  exactly like the server. Fixture cursors are index-based (opaque to clients, like the server's).
- **Views:** sidebar (one page: Sessions; data-source note; preview-state selector), six status counters in
  attention order (select to filter), provider and status filters, session cards (status, time in status,
  shortened `session_ref`, provider, last event, event count, "Start not observed"), details panel (all
  session fields, status meaning, timeline with status changes, "Load more events").
- **Data loading:** all sessions for the selected provider are loaded (API pages of 200, at most 1,000); the
  provider filter goes to the API, the status filter is applied locally so the counters stay complete.
- **States:** loading, empty, filtered-empty, disconnected ("status is unknown, not idle"; no stale data), API
  error with its fixed code; the details panel has its own loading and error states.
- Only API fields are shown; person, repository, branch and task are not collected and not displayed.

## Token usage receiver (Level 2 Block 4, D-061)
`reporter/src/personal-usage.ts`:
- **Receiver:** an HTTP server on 127.0.0.1:8797 (`/<secret>/v1/logs`, OTLP/JSON, at most 2 MB, no browsers). It starts and
  stops with the personal store, only when usage is enabled, and answers at once. Records are stored 100 at a time, with
  hooks served in between; too many requests or waiting records get 429 (D-083).
- **Parser:** `parseOtlpLogs` keeps an allow-list of fields from three event types and drops everything else unread. A bad record costs only itself.
- **Antigravity (D-089):** a subagent's usage is put with its main conversation, which the subagent's own hooks name (`Subagent` message,
  memory only). Its request ID is stored as a keyed hash. The column `surface` (schema 8) says desktop app or CLI.
- **Storage:** records go to the `usage` table (personal store schema 4, cascading with `conversations`), deduplicated
  by request key and only while recording.
- **Reading:** `usage-report.ts` (D-090) reads the requests 1,000 at a time and adds them up in between the agents' events; `GET /api/usage`
  takes `from`, `to` (local days, both included), `provider`, `model` and `project`. The viewer caches the last answer by its question, a usage
  stamp and the minute. `api-prices.ts` holds the dated price list for the estimates.
  Per-turn sums come from `summarizeConversation`, using the turn's time span.
- **Time (D-091):** `time-report.ts` reads the timeline in the same way, turns each session's events into spans of work and waits, and adds them up as clock time; `GET /api/activity`
  takes the same question. Times without recording come from `gaps.json` (D-085) and from the noted pauses in the store's `vault`.
- **Settings:** `reporter/src/usage-config.ts` writes the agents' telemetry settings, only on `a2a usage enable --yes`; for Antigravity
  these are variables of the Windows user (`user-environment.ts`). `a2a remove` takes them all back.
- **Failure isolation:** the agents export asynchronously; an unreachable receiver does not affect them (EXP-4.41).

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
- Event-to-status mapping per provider (Claude Code: D-029; Codex: open).
- How potential overlapping file modifications are detected without transmitting sensitive data.
- Whether the adapter-to-queue handoff should be in-process (hook command) or via a local long-running service.
- How to avoid event loss when async hook work outlasts the session (EXP-0.2.6).
- Codex integration mechanism.
- Transport event format, transport protocol, authentication scheme. (The internal
  normalized event schema v1 is defined above.)
- Session key storage on macOS and Linux; behaviour under an elevated (administrator) token; key rotation.
- Hook entry point lifetime limit value and stdin reader design (R1–R3).
