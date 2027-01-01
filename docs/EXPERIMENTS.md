# Experiment Log

Evidence labels used below:
- **[Verified]** observed directly on this machine by command output or experiment.
- **[Documented]** taken from official documentation; not yet observed.
- **[Inferred]** derived from indirect evidence (e.g. strings present in a binary); not proof of behaviour.

---

## EXP-0.1 — Environment inspection
- **Objective:** Establish the local environment and Claude Code hook capabilities before any implementation.
- **Hypothesis:** The machine can support local Claude Code command hooks implemented without new dependencies.
- **Environment:** Windows 11 Home Single Language 10.0.26300, x64. Date: 2026-12-18.
- **Procedure:** Read-only commands (version checks, file existence checks, JSON key-name inspection without
  values, string search of installed binaries) and reading the official hooks documentation
  (code.claude.com/docs/en/hooks, hooks-guide). No configuration was changed and no hooks registered.
- **Acceptance criteria:** Each requested item answered with its evidence level; no secrets read or exposed.

### Observed results
Environment [Verified]
- Shell: Windows PowerShell 5.1. Git Bash present at `C:\Program Files\Git\bin\bash.exe`. `bash` on PATH resolves
  to the WindowsApps WSL stub, not Git Bash. `pwsh` (PowerShell 7) not installed.
- Claude Code: **two installations.** Standalone CLI on PATH (`~\.local\bin\claude.exe`) = **2.1.168**.
  Claude desktop app bundles its own copy = **2.1.352**.
- Node.js v24.5.0, npm 11.7.0, Git 2.52.0.windows.1, `python` → 3.12.10 (WindowsApps alias), `py` → 3.14.3.
- `jq` not installed. Codex CLI installed (not inspected).
- `D:\A2A` was empty and not a Git repository.

Configuration [Verified]
- `~\.claude\settings.json` exists with no `hooks` key. No project-level settings, no managed settings
  (files or registry policy keys) found.
- No installed Claude Code plugins with hooks (`hooks.json` files found exist only in the uninstalled
  marketplace catalog).
- Conclusion: no active file-based hook configuration at any scope.

Hook capabilities
- [Documented] 34 hook events; 5 handler types (`command`, `http`, `mcp_tool`, `prompt`, `agent`).
- [Documented] `async: true` (command hooks only): runs in background, cannot block, output delivered next
  turn, timeout not enforced once backgrounded, killed at teardown in `-p` mode. `asyncRewake: true` wakes
  Claude on exit code 2 and its timeout is enforced.
- [Documented] Default command hook timeout 600 s. On Windows, shell-form hooks run in Git Bash if installed,
  otherwise PowerShell; per-hook `shell` field exists.
- [Inferred] Both installed binaries contain the names of the core events and of `async`, `asyncRewake`,
  `disableAllHooks`, `allowManagedHooksOnly`. `PreSkillShellCommand`, `DirectoryAdded`, `PreModelSwitch`,
  `PostModelSwitch` appear only in 2.1.352.

### Limitations
- No hook was executed in this experiment; all runtime behaviour was unverified at this point.
- Binary string matches do not prove behaviour.
- The documentation reader did not fully read the tail of the hooks reference.
- Whether desktop-app sessions load the same settings hooks as the CLI is unverified.

### Conclusion
Environment is suitable for local command-hook experiments using Node.js built-ins. Main risks: two Claude
Code versions with different capabilities, no `jq`, WSL `bash` stub on PATH, Python via WindowsApps alias.

---

## EXP-0.2.1 — Minimal synchronous SessionStart hook probe
- **Objective:** Prove the standalone Claude Code CLI can execute a temporary command hook and deliver valid
  JSON to a local Node.js process.
- **Hypothesis:** A synchronous `SessionStart` command hook registered via `--settings` runs once per
  `-p` session and receives JSON containing `session_id`, `cwd` and `transcript_path`.
- **Environment:** Claude Code CLI 2.1.168 (`~\.local\bin\claude.exe`), Node.js v24.5.0
  (`C:\Program Files\nodejs\node.exe`), Windows PowerShell 5.1, isolated temporary directory outside `D:\A2A`.
- **Procedure:**
  1. Created `probe.js` (Node built-ins only). It reads stdin, parses JSON safely and appends one record
     containing only: UTC timestamp, parse success, `hook_event_name` (restricted to `SessionStart`, else
     `UNEXPECTED`), presence booleans for `session_id`/`cwd`/`transcript_path`, and sorted top-level key
     names. It writes nothing to stdout, swallows all errors and exits 0.
  2. Created a temporary settings file registering only one `SessionStart` command hook:
     `"<node.exe>" "<probe.js>"` (forward-slash paths, double-quoted), `timeout: 10`.
  3. Removed desktop-app-injected `CLAUDE*`/`ANTHROPIC*` environment variables from the launching process only,
     so the CLI ran standalone.
  4. Ran `claude.exe -p "Reply with exactly OK. Do not use tools." --settings <temp settings>`.
  5. Inspected only the sanitized log; deleted the probe script and settings afterwards.
- **Acceptance criteria:** Hook executes; sanitized record is valid; agent completes normally with exit code 0;
  no permanent configuration modified.

### Observed results [Verified]
- **Run 1:** hook executed (valid record written), but the agent failed:
  `Failed to authenticate. API Error: 401 OAuth access token has been revoked.`, exit code 1.
  The user then re-authenticated the CLI.
- **Run 2:** agent output `OK.`, exit code 0, wall time ≈3.0 s. Exactly one record:
  ```json
  {"ts":"2026-12-18T08:02:43.242Z","parsed":true,"hook_event_name":"SessionStart","has_session_id":true,"has_cwd":true,"has_transcript_path":true,"keys":["cwd","hook_event_name","session_id","source","transcript_path"]}
  ```
- `SessionStart` fired ≈1.1 s after launch, before the model call (it also fired in run 1 despite the auth failure).
- SessionStart input in 2.1.168 `-p` mode has exactly 5 top-level keys:
  `cwd`, `hook_event_name`, `session_id`, `source`, `transcript_path`.
- No hook error appeared in CLI output. `~\.claude\settings.json` hash unchanged; `D:\A2A` untouched.

### Limitations
- Single successful run; no reliability or latency statistics.
- Reply was `OK.` (with period) rather than exactly `OK`.
- The CLI wrote its own runtime state: `~\.claude.json` rewritten and a session folder created under
  `~\.claude\projects\` (not read).
- Only the standalone CLI 2.1.168 was tested, not the desktop-bundled 2.1.352.
- Hook-induced delay to the agent was not measured.

### Conclusion
**PASS** (run 2). A synchronous `SessionStart` command hook in Claude Code 2.1.168 executes a Node.js process
with valid JSON on stdin and does not prevent normal completion. **Reviewed and approved.**

### Next
EXP-0.2.2: asynchronous `SessionStart` delivery only (see below).

---

## EXP-0.2.2 — Asynchronous SessionStart hook probe
- **Objective:** Establish whether an asynchronous `SessionStart` command hook can execute and deliver a valid
  JSON payload to a local Node.js process.
- **Hypothesis:** Adding `async: true` to the EXP-0.2.1 hook configuration lets the hook run in the background
  while Claude Code continues normal operation.
- **Environment:** Same as EXP-0.2.1. Claude Code CLI 2.1.168 (`~\.local\bin\claude.exe`, version checked
  before the run), Node.js v24.5.0 (`C:\Program Files\nodejs\node.exe`), Windows PowerShell 5.1, fresh
  temporary directory `<scratchpad>\stage022` outside `D:\A2A`. Date: 2026-12-18.
- **Procedure:**
  1. Recreated `probe.js` with source identical to EXP-0.2.1 (same sanitized record format).
  2. Created temporary settings identical to EXP-0.2.1 except for `"async": true` (and the probe path, which
     points at the new temp directory). `timeout: 10` retained.
  3. Same child environment setup: removed host-injected `CLAUDE*`/`ANTHROPIC*` variables from the launching
     process only (none remained).
  4. Ran `claude.exe -p "Reply with exactly OK. Do not use tools." --settings <temp settings>` once, with a
     fresh (non-existent) log.
  5. Read the log immediately after the CLI exited and again 5 s later; checked for lingering probe processes.
  6. Read-only security review of the probe files (`/a2a-security-review`), then deleted the probe and settings.
- **Acceptance criteria:** correct CLI version; async configuration accepted; hook execution observed; valid
  JSON received; sanitized event persisted; agent completed normally; permanent configuration unchanged;
  temporary probe and settings removed.

### Observed results [Verified]
- Agent output `OK.`, exit code 0. No error or warning output from the CLI (async configuration accepted).
- Exactly one sanitized record, present immediately after the CLI exited; unchanged 5 s later:
  ```json
  {"ts":"2026-12-18T08:23:38.894Z","parsed":true,"hook_event_name":"SessionStart","has_session_id":true,"has_cwd":true,"has_transcript_path":true,"keys":["cwd","hook_event_name","session_id","source","transcript_path"]}
  ```
- Timing (UTC): launch 08:23:37.714 → hook record 08:23:38.894 (+1.18 s) → CLI exit 08:23:40.968
  (wall time ≈3.25 s). The event was written ≈2.07 s **before** session teardown.
- No probe process remained 5 s after exit.
- Payload keys identical to EXP-0.2.1.
- `~\.claude\settings.json` hash unchanged; no settings files in `D:\A2A\.claude`; all `D:\A2A` file hashes
  unchanged by the run. Probe and settings deleted; only the sanitized `probe.jsonl` retained in the scratchpad.

### Comparison with EXP-0.2.1 (run 2, synchronous)
| | Sync (EXP-0.2.1) | Async (EXP-0.2.2) |
|---|---|---|
| Agent response / exit | `OK.` / 0 | `OK.` / 0 |
| Hook record after launch | +1.08 s | +1.18 s |
| Wall time | ≈3.03 s | ≈3.25 s |
| Record before exit | yes | yes (≈2.07 s before) |
| Payload keys | 5, same set | 5, same set |

Timing differences are not distinguishable from noise with one run each.

### Security review findings (read-only `/a2a-security-review`)
| ID | Severity | Finding | Requirement for future reporter |
|---|---|---|---|
| S1 | Low (Unverified) | Probe exits only when stdin closes. Backgrounded async hooks have no enforced timeout (documented), so a never-closing stdin could orphan the process. No orphan observed. | Self-terminating internal timer in every hook process. |
| S2 | Info | All top-level key names are stored without a count limit. | Allow-list expected fields; never store unbounded input-derived data. |
| S3 | Info | Log written next to the script with default ACLs; write errors swallowed silently, so a failed write looks like a missing event. | Defined storage location and permissions; count write failures without logging sensitive data. |

No issues found for secrets, raw payload persistence, input validation, command injection, dependencies or
network transmission. Auth, authorization, tenant isolation and privacy settings were not applicable.

### Limitations
- **Asynchronous event delivery was demonstrated. Non-blocking (background) behaviour was not demonstrated**:
  the probe finishes well within the session's runtime, so sync and async runs look the same. Proving it needs
  a delayed hook, which was out of scope.
- **Reliability is unverified:** single run; no evidence of consistent delivery or zero performance overhead.
- Delivery before teardown was observed only because the hook finished early; teardown behaviour for slower
  async hooks (documented as killed in `-p` mode) is untested.
- `~\.claude.json` was rewritten during the experiment window (08:22:56 and 08:23:49); the writer could not be
  attributed because another Claude Code session was active at the same time.
- After the security review skill ran, Edit was denied for the rest of that turn, consistent with its
  `disallowed-tools` setting remaining active (cause inferred, not confirmed).
- Only the standalone CLI 2.1.168 was tested.

### Conclusion
**PASS — reviewed and approved.** An `async: true` `SessionStart` command hook in Claude Code 2.1.168 executed,
delivered valid JSON to a local Node.js process and persisted a sanitized record before teardown; the agent
completed normally. Non-blocking behaviour and reliability remain unverified.

### Next
EXP-0.2.3: multiple lifecycle event capture (see below).

---

## EXP-0.2.3 — Multiple lifecycle event capture
- **Objective:** Capture multiple Claude Code lifecycle events during one controlled session.
- **Hypothesis:** With async command hooks registered for six events, a session that reads one file produces
  one sanitized record per event, all correlated to the same session.
- **Environment:** Claude Code CLI 2.1.168 (`~\.local\bin\claude.exe`, version checked), Node.js v24.5.0, Windows
  PowerShell 5.1. Fresh temp directory `<scratchpad>\stage023`; the session ran in its subfolder `work\`
  containing only `sample.txt` (one harmless line). Date: 2026-12-18.
- **Procedure:**
  1. Built a new probe (changes below) and a temporary settings file registering the same async command hook
     (`timeout: 10`, `async: true`, no matcher) for `SessionStart`, `UserPromptSubmit`, `PreToolUse`,
     `PostToolUse`, `Stop`, `SessionEnd`.
  2. Generated a 32-byte random salt file for session correlation.
  3. Same child environment setup as EXP-0.2.2 (host `CLAUDE*`/`ANTHROPIC*` variables removed; none remained).
  4. Ran once, from `work\`: `claude.exe -p "Read the file sample.txt in the current directory and report its
     contents." --settings <temp settings>`.
  5. Read the log at exit and 6 s later; checked for lingering probe processes.
  6. Deleted probe, settings, salt and sample; kept only the sanitized `probe.jsonl`.
- **Acceptance criteria (verification questions):** which events fire; observed arrival order; same-session
  correlation; missing or duplicated events; normal agent completion; permanent hook configuration unchanged.

### Probe changes from EXP-0.2.2
- Records allow-listed event name (six events, else `UNEXPECTED`) and allow-listed tool name for tool events
  (else `OTHER`).
- Replaces the stored key list (S2) with presence booleans for the expected common and event-specific fields,
  plus a count of extra keys.
- Adds `session_ref`: first 8 hex chars of HMAC-SHA256(random per-experiment salt, session_id). The salt was
  deleted after the run, so the value cannot be recomputed from a session ID.
- Bounds probe lifetime with a 5 s self-terminating timer (S1); input still bounded to 1 MiB, now with an
  `oversize` flag.
- Session runs in a separate `work\` folder so the probe and settings are outside the agent's working directory.

### Observed results [Verified]
- Agent reported the sample line correctly; exit code 0. Wall time 08:50:46.528 → 08:50:52.785 (≈6.26 s).
- Sanitized timeline (record write time, UTC; arrival order at the log, not proven execution order):

| # | Record ts | Event | Tool | session_ref | Expected fields present | Extra keys |
|---|---|---|---|---|---|---|
| 1 | 08:50:47.720 | SessionStart | — | bdab12f2 | all | 0 |
| 2 | 08:50:48.133 | UserPromptSubmit | — | bdab12f2 | all | 1 |
| 3 | 08:50:51.049 | PreToolUse | Read | bdab12f2 | all | 3 |
| 4 | 08:50:51.067 | PostToolUse | Read | bdab12f2 | all | 4 |
| 5 | 08:50:52.690 | Stop | — | bdab12f2 | all | 5 |

- All records: `parsed: true`, `oversize: false`, no `probe_timeout` record.
- Same log at exit and 6 s later (5 lines). No probe process remained.
- `~\.claude\settings.json` hash unchanged (`F10D0DAA…6A8A`); no `settings.local.json`; no settings files in
  `D:\A2A\.claude`.

### Expected vs observed
| Event | Expected | Observed |
|---|---|---|
| SessionStart | 1 | 1 |
| UserPromptSubmit | 1 | 1 |
| PreToolUse | ≥1 (Read) | 1 (Read) |
| PostToolUse | ≥1 (Read) | 1 (Read) |
| Stop | 1 | 1 |
| SessionEnd | 1 | **0 — missing** |

No duplicates. All recorded events share one `session_ref`.

### Limitations
- **SessionEnd missing; cause undetermined.** Either it did not fire in `-p` mode or its async hook was killed
  at teardown before writing (documented behaviour for async hooks in `-p` mode). The last record (Stop) was
  written ≈95 ms before the CLI exited. Not investigated further, per scope.
- Timestamps are probe write times. Async hook processes run independently, so arrival order is not proof
  of execution order (e.g. PostToolUse arrived only 18 ms after PreToolUse).
- Single run, one tool call, one tool type; no reliability, ordering or overhead conclusions.
- Concurrent appends from separate processes to one log were not tested for interleaving; none was observed.
- Extra-key counts show that payloads carry fields beyond those expected; they are not identified (by design).
- `session_ref` correlates within this experiment only; the salt has been destroyed.

### Conclusion
**PARTIAL — approved with the documented SessionEnd limitation.** Five of six registered events were captured
with valid JSON, in the expected order and correlated to one session, and the agent completed normally.
`SessionEnd` was not captured, and whether it fired could not be determined.

---

## EXP-0.2.4 — Sequential event delivery reliability (preliminary)
- **Objective:** Measure event delivery across repeated, independent sessions.
- **Hypothesis:** Across five sequential sessions, the five events captured in EXP-0.2.3 are delivered once per
  session, correlated correctly, and `SessionEnd` remains missing.
- **Environment:** Same as EXP-0.2.3: CLI 2.1.168 (version checked), Node.js v24.5.0, PowerShell 5.1, fresh temp
  directory `<scratchpad>\stage024` with `work\sample.txt`. Date: 2026-12-18.
- **Procedure:**
  1. Recreated the EXP-0.2.3 probe and six-event async configuration unchanged (only the temp-directory path
     differs). One random salt shared by all runs so session refs are comparable.
  2. Same child environment isolation (no host `CLAUDE*`/`ANTHROPIC*` variables remained).
  3. Ran five sessions strictly one after another with the EXP-0.2.3 prompt. After each exit: waited 6 s, then
     counted probe processes.
  4. Assigned records to runs by time window (run start → exit + 6 s) and computed the metrics below.
  5. Deleted probe, settings, salt, sample and run-window file; kept only the sanitized `probe.jsonl`.
- **Acceptance criteria (measurements):** expected vs received events per session; delivery rate per event
  type; duplicates; session correlation accuracy; arrival-order variation; missing SessionEnd; agent exit
  codes; orphaned probe processes.

### Observed results [Verified]
| Run | Exit | Content reported | Wall (s) | Records | SessionEnd | Duplicates | Session refs | Stop → exit (ms) | Orphans @6 s |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 0 | yes | 6.63 | 5/6 | missing | 0 | 1 (`1f107627`) | 180 | 0 |
| 2 | 0 | yes | 5.60 | 5/6 | missing | 0 | 1 (`11d70791`) | 70 | 0 |
| 3 | 0 | yes | 5.95 | 5/6 | missing | 0 | 1 (`6b77d300`) | 77 | 0 |
| 4 | 0 | yes | 5.75 | 5/6 | missing | 0 | 1 (`f14dd49b`) | 90 | 0 |
| 5 | 0 | yes | 5.81 | 5/6 | missing | 0 | 1 (`4d6318cf`) | 66 | 0 |

Delivery rate per event type (sessions with the event / sessions):

| Event | Delivered | Rate |
|---|---|---|
| SessionStart | 5/5 | 100% |
| UserPromptSubmit | 5/5 | 100% |
| PreToolUse (Read) | 5/5 | 100% |
| PostToolUse (Read) | 5/5 | 100% |
| Stop | 5/5 | 100% |
| SessionEnd | 0/5 | 0% |
| **All expected events** | **25/30** | **83.3%** |

- Session correlation: 25/25 records carried their run's single `session_ref`; 5 distinct refs across 5 runs;
  0 records outside a run window.
- Arrival order identical in all runs: SessionStart → UserPromptSubmit → PreToolUse(Read) → PostToolUse(Read)
  → Stop. No variation observed.
- All records `parsed: true`, `oversize: false`, all expected fields present, no `probe_timeout` records, no
  `UNEXPECTED` events. Extra-key counts identical per event type in every run (0, 1, 3, 4, 5).
- Exit codes 5/5 = 0; agent reported the sample content in 5/5 runs.
- Orphaned probe processes: 0 after each run and 0 at the end.
- `~\.claude\settings.json` hash unchanged; no `settings.local.json`; no project settings files.

### Limitations
- Five sequential runs are preliminary evidence, not a reliability guarantee; a 100% rate over 5 sessions does
  not rule out a meaningful failure rate.
- Runs were assigned to records by time window; correct because runs did not overlap and every window held
  exactly one session ref.
- `SessionEnd` was missing in every run; whether it fires in `-p` mode or is killed at teardown remains
  undetermined (not investigated, per scope). Stop was the last record, 66–180 ms before exit.
- Arrival order is probe write order, not proven execution order.
- One task type, one tool (Read), one CLI version, `-p` mode only, no concurrency.

### Conclusion
**PASS (preliminary) — approved with documented limitations.** Over five sequential sessions, the five events
seen in EXP-0.2.3 were delivered once per session (100% each, no duplicates, correct correlation, stable order),
every agent exited 0, and no probe processes were orphaned. `SessionEnd` was delivered in 0/5 sessions, a
consistent, still-unexplained gap.

---

## EXP-0.2.5 — Hook failure isolation
- **Objective:** Determine whether failing hooks prevent normal agent execution or inject unintended context.
- **Hypothesis:** An async `SessionStart` command hook that fails (non-zero exit, uncaught exception, missing
  executable, storage failure) does not change the agent's response or exit code.
- **Environment:** CLI 2.1.168 (version checked), Node.js v24.5.0, PowerShell 5.1, fresh temp directory
  `<scratchpad>\stage025` with `work\sample.txt`. Date: 2026-12-18.
- **Procedure:**
  1. One failure probe (Node built-ins only) selected by argument. It drains and discards stdin (bounded to
     1 MiB; nothing from the payload is stored), writes a content-free `ran-<mode>.flag` (timestamp only) as
     evidence of execution, then fails:
     - `exit1`: prints a harmless marker `A2A-025-MARKER-exit1` to stdout and stderr, exits 1.
     - `throw`: prints the marker to stdout, then throws an uncaught `Error` (Node prints a stack trace, exit 1).
     - `storagefail`: a simulated write function throws `EIO`; the probe catches it and exits 0. No real file,
       permission or existing data was touched.
     - 5 s self-terminating timer in all modes.
  2. Four separate temporary settings files, each registering only one async `SessionStart` command hook
     (`timeout: 10`, `async: true`). Missing-executable case: command points to a verified non-existent
     `C:/Program Files/nodejs/a2a-nonexistent-node.exe`.
  3. Same child environment isolation as before. Ran the four sessions one after another, each with the
     EXP-0.2.3 prompt, capturing CLI stdout and stderr separately; waited 6 s, then counted probe processes.
  4. Checked the agent output for the expected sample content and for the marker or error text.
  5. Deleted all temporary files and the temp directory.
- **Acceptance criteria:** for each failure, agent response and exit code unchanged; hook errors/warnings
  recorded; session completes; no unexpected agent behaviour; no orphaned processes; no injected context.

### Observed results [Verified]
| Failure | Hook ran (flag) | Agent exit | Correct response | CLI stderr | Marker/error text in response | Wall (s) | Orphans @6 s |
|---|---|---|---|---|---|---|---|
| Exit code 1 | yes (+1.22 s) | 0 | yes | empty | no | 6.14 | 0 |
| Uncaught exception | yes (+1.01 s) | 0 | yes | empty | no | 5.98 | 0 |
| Nonexistent executable | n/a (no probe) | 0 | yes | empty | no | 5.60 | 0 |
| Simulated storage failure | yes (+1.02 s) | 0 | yes | empty | no | 5.82 | 0 |

- In all four sessions the agent returned the same response as in EXP-0.2.3/0.2.4 (the sample line) and exited 0.
- No hook error or warning appeared in CLI stdout or stderr in `-p` text mode, for any failure type.
- Wall times are in the same range as EXP-0.2.4 (5.60–6.63 s).
- No probe processes remained after any run. `~\.claude\settings.json` hash unchanged; no
  `settings.local.json`; no project settings files.

### Limitations
- **Context injection checked only at the output level.** The marker never appeared in the response, but the
  agent might not repeat injected text. The model's context was not inspected (transcripts are off-limits).
- **Hook failures are silent in `-p` text mode.** Whether they are surfaced in verbose, debug, JSON-output or
  interactive modes was not tested. A reporter therefore cannot rely on Claude Code to report hook failures.
- **Missing executable:** no evidence was available that the hook was attempted. The flag cannot be written
  and no error was shown, so "attempted and failed" cannot be told apart from "not run".
- Async hooks only; synchronous failing hooks (which can block or affect decisions, per documentation) not
  tested. SessionStart only.
- One run per failure type; preliminary evidence.
- The temp-directory wildcard delete was blocked by a tool safety check; files were deleted individually.

### Conclusion
**PASS (preliminary) — approved.** In all four failure modes, the async `SessionStart` hook failure did not
change the agent's response or exit code, produced no visible errors, and left no orphaned processes. Absence of
context injection is supported at the output level only.

---

## EXP-0.2.6 — Non-blocking behaviour and performance
- **Objective:** Determine whether an async `SessionStart` hook blocks agent execution, and what happens to a
  slow async hook at session teardown.
- **Hypothesis:** A 10 s async hook does not lengthen the session, while the same synchronous hook (positive
  control) lengthens it by about 10 s.
- **Environment:** CLI 2.1.168 (version checked), Node.js v24.5.0, PowerShell 5.1, fresh temp directory
  `<scratchpad>\stage026` with `work\sample.txt`; same child environment isolation; EXP-0.2.3 prompt in every
  run. Date: 2026-12-18.
- **Configurations** (temporary settings, `SessionStart` only, `timeout: 30` for all hooks):
  - A: no hooks (`{"hooks":{}}`, same `--settings` flag used).
  - B: async hook, no delay.
  - C: async hook, 10 s delay.
  - D: synchronous hook, 10 s delay (positive control).
- **Probe:** Node built-ins only. Writes `{ts, config, phase}` records only: `start` at process launch, `done`
  after stdin end + delay, `lifetime_exit` if its own limit (delay + 5 s) fires. Payload drained and discarded
  (1 MiB bound); nothing from it is stored. No stdout output.
- **Procedure:** 12 sessions, strictly sequential (A×3, B×3, C×3, D×3). Per run: wall time from launch to CLI
  exit, exit code, correct-content check, probe processes alive at exit and 16 s later. Records assigned to runs
  by time window (launch → exit + 16 s). All temporary files deleted afterwards.

### Observed results [Verified]
| Config | Run walls (s) | Median (s) | Exit codes | Hook start (s after launch) | Hook done (s) | Alive at exit / 16 s |
|---|---|---|---|---|---|---|
| A — no hook | 6.74, 5.63, 6.12 | **6.12** | 0, 0, 0 | — | — | 0 / 0 |
| B — async, 0 s | 5.75, 5.93, 5.64 | **5.75** | 0, 0, 0 | 0.83, 0.80, 0.78 | 0.95, 0.98, 0.95 | 0 / 0 |
| C — async, 10 s | 5.18, 5.35, 5.83 | **5.35** | 0, 0, 0 | 0.79, 0.84, 1.00 | **none** | 0 / 0 |
| D — sync, 10 s | 16.01, 15.60, 15.78 | **15.78** | 0, 0, 0 | 1.06, 0.78, 0.76 | 11.31, 10.92, 10.93 | 0 / 0 |

- Correct content reported in 12/12 runs; 15/15 probe records assigned to runs; no `lifetime_exit` records.
- **D (control):** median +9.66 s over A. The hook finished at ≈+11 s and the agent exited ≈4.7 s later, so the
  session waited for the synchronous hook. The experiment can detect blocking.
- **C:** median 5.35 s, no longer than A or B, so the async hook did not block the agent. In 3/3 runs the hook
  started but wrote neither `done` nor `lifetime_exit`, and no probe process was alive at CLI exit. The delayed
  async hook was terminated at or before session teardown: **non-blocking, but the event was lost.**
- **B:** hook completed ≈0.15 s after starting, well before exit; median 5.75 s.

### Conclusions
- **Non-blocking: demonstrated** for async `SessionStart` hooks in `-p` mode (C vs D, with D proving the setup
  detects blocking).
- **Delivery is a separate property:** async hooks that outlast the session are killed with no completion
  record (consistent with the documented `-p` teardown behaviour). Event delivery from async hooks depends on
  the hook finishing before the session ends. This is also a plausible, still unverified, explanation for
  the missing `SessionEnd` events (EXP-0.2.3/0.2.4).
- **Overhead:** B and C medians are not above A; with 3 runs per configuration and ±0.5 s run-to-run spread
  this shows no detectable overhead, **not zero overhead.**

### Limitations
- 3 runs per configuration; medians over 3 samples; spread (≈0.5–1.1 s within a configuration) is larger
  than any difference between A, B and C.
- Wall time includes model/API latency, which dominates and varies.
- Termination of C hooks is inferred from absent records and absent processes; the exact kill time and
  mechanism were not observed.
- `-p` mode, `SessionStart` only, CLI 2.1.168 only; interactive sessions (where the session usually outlives
  a slow hook) not tested.

### Verdict
**PASS — externally approved.** Async hooks are non-blocking; slow async hooks lose their event at
teardown; no measurable overhead in this small sample.

## EXP-0.2.7 — Claude Code Desktop hook compatibility

### Objective
Verify whether a real Claude Code Desktop session (not the standalone CLI) runs project-scoped asynchronous
command hooks for `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop` and `SessionEnd`.

### Setup
- Isolated temporary project in the session scratchpad (`stage027\project`, not a git repo) containing
  `sample.txt` and `.claude\settings.json`, which registered one async command hook (`"async": true`,
  `timeout` 10, no matcher) on all six events. No global, user-level or A2A project settings were changed.
- Probe: the EXP-0.2.3 sanitized probe (allow-listed event and tool names, field presence booleans,
  `extra_key_count`, HMAC `session_ref` from a per-experiment salt, 1 MiB input bound, 5 s lifetime timer,
  no stdout). Two desktop-evidence fields were added: `entrypoint` (`CLAUDE_CODE_ENTRYPOINT` mapped to an
  allow-list, else `OTHER`/`ABSENT`) and `desktop_app_env` (boolean: `CLAUDE_CODE_DESKTOP_APP_VERSION` is set).
  No environment values were stored.
- Execution: a first attempt to start the session from the desktop app was refused because the user was
  connected over Remote Control; manual operation was not possible. On the user's instruction the session was
  started by this desktop session through the desktop app's own session API (local session, folder = the
  temp project, permission mode `default`, no worktree). Prompt: "Read the file `sample.txt` in the current
  directory and report its contents." The session was then ended by archiving it in the desktop app.
- Workspace trust: no trust prompt was reported or bypassed; no permission prompt was needed for the Read.

### Results
[Verified] Six records, all `parsed: true`, `oversize: false`, one `session_ref` (`ce136df0`):

| # | Event | Tool | Time (UTC) | `extra_key_count` (desktop) | CLI 2.1.168 (EXP-0.2.3) |
|---|---|---|---|---|---|
| 1 | SessionStart | — | 13:50:13.413 | 1 | 0 |
| 2 | UserPromptSubmit | — | 13:50:14.303 | 3 | 1 |
| 3 | PreToolUse | Read | 13:50:16.045 | 7 | 3 |
| 4 | PostToolUse | Read | 13:50:16.119 | 8 | 4 |
| 5 | Stop | — | 13:50:20.012 | 9 | 5 |
| 6 | SessionEnd | — | 13:50:33.009 | 2 | not captured |

- Records 1–5 were written before the archive; record 6 appeared after archiving (≈13 s after Stop,
  consistent with the archive time).
- Every record: `entrypoint: "claude-desktop"`, `desktop_app_env: true`; all expected fields present.
- [Verified] Process tree during the session: the session process was the desktop-bundled Claude Code
  2.1.352 binary (`Claude-Data\...\claude-code\2.1.352\...\claude.exe`), whose parent was the desktop app
  (`WindowsApps\Claude_19.39161.1.0_...\app\claude.exe`). After archiving, that process had exited.
- [Verified] No probe `node.exe` processes remained after the session ended.
- The agent completed its task and reported the correct file content.

### Differences from CLI 2.1.168 (EXP-0.2.3/0.2.4, `-p` mode)
- **SessionEnd delivered** in the desktop session (1/1), whereas it was never captured with CLI 2.1.168 in `-p`
  mode (0/6). [Inferred] The difference is the teardown path (desktop archive vs. `-p` exit) and/or the CLI
  version (2.1.352 vs 2.1.168); this experiment cannot separate the two.
- **Payloads carry more keys:** `extra_key_count` is higher for every event (+1 to +4). Key names are not
  recorded by design, so which keys were added is unknown. The probe's allow-list ignored them.
- Same five other events, same order, same tool name, one session correlation in both.

### Limitations
- One session, one prompt, one tool (Read); no repetition, so reliability is not measured.
- The session was started through the desktop app's session API by another desktop session, not by a person
  clicking in the UI. It ran through the desktop app (process tree, entrypoint and desktop env verified), but
  the UI-initiated path itself was not exercised.
- Ended by archiving only; other end paths (closing the app, app crash, PC sleep) not tested.
- Only bundled 2.1.352 tested; 2.1.347 (also installed) not tested.
- `SessionEnd` `reason` value not recorded (presence only).

### Verdict
**PASS — externally approved.** A real Claude Code Desktop session (bundled CLI 2.1.352 under the desktop
app) ran project-scoped async command hooks for all six events, including `SessionEnd`, with correct session
correlation and no orphaned processes.

---

## EXP-1.2.2 — Parser, encoding and test-tooling assumptions (Stage 1.2 audit and 1.2.2)

### Objective
Verify, before relying on them, the runtime behaviours that the Stage 1.2.2 remediation and its tests
depend on. Node v24.5.0, Windows 11; in-memory scripts only, no files written.

### Results [Verified]
- **Parse cost (Stage 1.2 audit):** `parseHookInput` on 1 MiB inputs used about 29 MB heap / 77 ms for
  valid nesting 524,285 levels deep, 22 MB / 65 ms for 349,522 empty objects and 10 MB / 39 ms for
  ~130,000 keys. V8's `JSON.parse` handled the deep nesting without a stack overflow.
- **Case and duplicates (Stage 1.2 audit, before remediation):** uppercase and lowercase spellings of one
  session ID gave different `session_ref` values; input with two valid `session_id` values was accepted and
  attributed to the last one.
- **BOM:** `new TextDecoder('utf-8', { fatal: true })` removes exactly one leading U+FEFF (a second one
  remains); `JSON.parse` rejects a string that starts with U+FEFF.
- **Failure injection in tests:** `node:crypto` properties are writable and configurable; replacing
  `randomUUID` or `createHmac` on the default export with `mock.method` and calling
  `syncBuiltinESMExports()` makes the replacement visible to modules that import the function by name,
  and restoring and syncing again undoes it. Before remediation an injected `createHmac` failure was
  reported as `invalid_key`. `Buffer.byteLength` is writable, so it can be replaced in the same way.

### Conclusion
The assumptions hold on this runtime; the Stage 1.2.2 tests use these mechanisms. Other Node versions are
untested.

---

## EXP-1.3 — Live session_id format and failure / permission hook events
- **Objective:** (1) Verify the live `session_id` format. (2) Determine whether `PostToolUseFailure`,
  `PermissionRequest` and `StopFailure` fire, in harmless controlled scenarios, and what they indicate.
- **Environment:** Windows 11, Node.js v24.5.0, 2026-12-18. Two Claude Code versions run in `-p` mode:
  CLI 2.1.168 (`~\.local\bin\claude.exe`) and the desktop-bundled 2.1.352 binary run directly as a CLI. Same
  child environment as EXP-0.2.2 (host `CLAUDE*`/`ANTHROPIC*` variables removed), plus
  `DISABLE_AUTOUPDATER=1`. Settings passed with `--settings <temp file>`; no settings file was changed.
  Sessions ran in a temp `work\` folder containing only `sample.txt`; `--max-turns 4`.
- **Hooks:** eleven events registered (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`,
  `PostToolUseFailure`, `PermissionRequest`, `PermissionDenied`, `Notification`, `Stop`, `StopFailure`,
  `SessionEnd`), each with one synchronous and one asynchronous command hook (`timeout` 10, no matcher).
- **Probe (sanitized, Node built-ins):** bounded stdin (1 MiB), 5 s lifetime timer, no stdout, exit 0. Per
  record: event and tool name (allow-lists), `permission_mode` (allow-list), presence booleans for documented
  fields, count of other keys, value types, `is_interrupt` (boolean), `StopFailure.error` (documented enum
  only), and for `session_id` only: type, UUID-format match, lowercase match and version digit. Correlation:
  first 8 hex of HMAC-SHA256 with a random salt, deleted after the runs. No identifiers, prompts, paths, tool
  input or output, error text or messages were recorded; a check of the final log found no UUID- or path-like
  values. A synthetic self-test confirmed no stdout and no sensitive values before the live runs.
- **Scenarios (3 runs each per version, 18 sessions):**
  - `toolfail`: read a missing file with the Read tool, reply `MISSING`.
  - `permission`: create `note.txt` with the Write tool, which needs permission in `default` mode; no rule
    and no hook approved it, so in `-p` mode it was denied automatically. Reply `DENIED`, no other tool.
  - `stopfail`: `--model a2a-nonexistent-model` (one rejected API request), reply `OK`.

### Results [Verified]
- **session_id:** a lowercase UUID version 4 (8-4-4-4-12 hex) in every record of all 18 sessions on both
  versions; one correlation tag per session.
- Event sequences (identical for the sync and async hooks in every run; 174 records, no parse failures,
  timeouts or oversize records):

| Scenario | 2.1.168 (3/3 runs) | 2.1.352 (3/3 runs) | Agent result |
|---|---|---|---|
| toolfail | SessionStart, UserPromptSubmit, PreToolUse(Read), **PostToolUseFailure(Read)**, Stop | same, then SessionEnd | `MISSING`, exit 0 |
| permission | SessionStart, UserPromptSubmit, PreToolUse(Write), Stop | SessionStart, UserPromptSubmit, PreToolUse(Write), **PermissionRequest(Write)**, Stop, SessionEnd | `DENIED`, exit 0; `note.txt` not created |
| stopfail | SessionStart, UserPromptSubmit, **StopFailure** (`error` = `model_not_found`), SessionEnd | same | model error message, exit 1 |

- `PostToolUseFailure`: replaced `PostToolUse` for the failed call; all documented fields present (`error`
  a string, `is_interrupt` `false`, `duration_ms` a number). The turn then ended with an ordinary `Stop`, not
  `StopFailure`.
- `StopFailure`: replaced `Stop`; `error` held a documented value, `last_assistant_message` was present,
  `error_details` and `permission_mode` were absent.
- `PermissionRequest` (2.1.352 only): fired between `PreToolUse` and the automatic denial; `tool_use_id`
  absent, as documented. The denied call produced no `PostToolUse`, `PostToolUseFailure` or
  `PermissionDenied`.
- `PermissionDenied` and `Notification`: never fired.
- `SessionEnd` in `-p` mode: 2.1.352 9/9; 2.1.168 0/6 after a normal exit (as in EXP-0.2.3/0.2.4) but 3/3
  after the error exit.
- Post-conditions: `~\.claude\settings.json` hash unchanged (`F10D0DAA…6A8A`); no `settings.local.json`; no
  probe processes left; temp probe, settings, salt and sample deleted; only the sanitized log kept.

### Conclusions
- **Approval request:** `PermissionRequest` indicates that a tool call needed a permission decision. Verified
  on 2.1.352 for an automatically denied call; not sent by 2.1.168 in that case. Interactive dialogs
  untested. The decision outcome has no verified event.
- **Tool operation failure:** `PostToolUseFailure` (both versions, 6/6).
- **Agent turn failure:** `StopFailure` (both versions, 6/6), in place of `Stop`.
- A tool failure is not an agent failure: in every `toolfail` run the turn ended normally with `Stop`.

### Limitations
- `-p` mode only; interactive and desktop-UI sessions not exercised for these events.
- One failure kind per event: a missing file (Read), an unknown model. Other tools, interrupts
  (`is_interrupt: true`) and other API error categories were not reproduced.
- The 2.1.352 runs used the desktop-bundled binary as a CLI, not the desktop app.
- Three runs per scenario and version: consistent, but not a reliability measurement.

### Verdict
**PASS.** All three events were reproduced and their meaning established within the limits above;
`PermissionRequest` is version-dependent.

---

## EXP-1.4.1 — Windows storage location, ACL and rename behaviour for the session key store
- **Objective:** Verify the platform behaviour the key store relies on before implementing it.
- **Environment:** Windows 11, Node.js v24.5.0, Windows PowerShell 5.1, 2026-12-18. Experiments ran in a
  scratchpad directory; two probe folders were created in the user profile and removed (below). No settings
  were changed.

### Results [Verified]
- **`%LOCALAPPDATA%` is redirected for this app's processes.** A folder created in `%LOCALAPPDATA%` by a
  process descended from Claude Desktop (this session) was visible to that process but **not** from an
  ordinary PowerShell terminal (`Test-Path` False). It existed instead under
  `%LOCALAPPDATA%\Packages\Claude_<id>\LocalCache\Local\` (True). The same test in `%USERPROFILE%`
  (`.a2a-…` folder) was visible from both. `%LOCALAPPDATA%\Temp` was visible from both. Both probe folders
  were deleted from this session and confirmed absent from the terminal; `%USERPROFILE%\.a2a` did not exist.
  [Inferred] This is MSIX file-system virtualization for the packaged desktop app; hooks started by Claude
  Desktop (whose processes descend from the packaged app, EXP-0.2.7) would see the redirected location.
- **POSIX modes do not protect on Windows:** `mkdir(..., { mode: 0o700 })` kept the inherited DACL.
- **Inherited access is broad:** the scratchpad directory's DACL inherited Allow entries for SYSTEM,
  Administrators and two further account SIDs. After `Set-Acl` with protection, owner and one rule, the
  directory SDDL was `D:PAI(A;OICI;FA;;;<user>)` with owner = user, and a file created inside had only the
  inherited `(A;ID;FA;;;<user>)` entry.
- **Rename never replaces a directory:** renaming onto an existing non-empty or empty directory failed with
  `EPERM`; `link` onto an existing file failed with `EEXIST`.
- **Links:** `lstat` reports a junction as a symbolic link (not a directory); `stat().nlink` reports 2 after
  creating a hard link and 1 after removing it; creating a file symbolic link was permitted for this user.
- **Cost:** one Windows PowerShell invocation (identity or `Get-Acl`) took 339–409 ms.

### Conclusion
The key store uses `%USERPROFILE%\.a2a`, explicit protected DACLs checked as SDDL, directory rename for
atomic commit, and `lstat`/`nlink` checks. Each check is exercised by the Stage 1.4.1 tests.

---

## EXP-1.4.2 — Atomic record publication for the event queue
- **Objective:** Verify the publish primitive and a PowerShell output detail before implementing the queue.
- **Environment:** Windows 11, NTFS, Node.js v24.5.0, Windows PowerShell 5.1, 2026-12-18; scratchpad only.

### Results [Verified]
- **Hard-link publish is exclusive under contention:** in 5 rounds, 12 processes released together each
  wrote their own temporary file and linked it to the same final name. Every round had exactly one winner;
  the other 55 attempts failed with `EEXIST`. After the temporary names were removed the final file had one
  link. (EXP-1.4.1: `link` onto an existing file fails with `EEXIST`; `rename` of a file is not used because
  it replaces existing files on Windows.)
- **PowerShell JSON:** `ConvertTo-Json -InputObject @{ others = @('x') } -Compress` keeps a one-element array
  (`{"others":["x"]}`), so a multi-path ACL report parses uniformly.

### Conclusion
Records are published with `link` from a private temporary file; the ACL check of several paths uses one
PowerShell call. Behaviour on other file systems (FAT, network shares) was not tested.

---

## EXP-1.5.1 — Named pipe access control for the reporter IPC
- **Objective:** Before relying on a Windows named pipe, determine its default access, whether it can be
  restricted to the current user from Node.js without a native module, and whether the restriction holds.
- **Environment:** Windows 11, Node.js v24.5.0 (`net` server on `\\.\pipe\...`), Windows PowerShell 5.1
  (.NET `NamedPipeClientStream`, `PipeSecurity`), standard (non-elevated) user, 2026-12-19. Scratch scripts
  only; user SID masked as `<user>`.

### Results [Verified]
- **Default DACL is not owner-only:** `O:<user>D:(A;;FR;;;WD)(A;;FR;;;AN)(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;<user>)`
  — Everyone and Anonymous read, SYSTEM and Administrators full control. No `P` flag.
- **Simulated other user:** a restricted token whose restricting SIDs are Everyone, Users, Authenticated
  Users and INTERACTIVE (the groups any other local interactive user holds), without the user's SID or logon
  SID, impersonated in PowerShell: against the default DACL it **opened the pipe for reading** (`In`);
  `InOut` and `Out` were denied.
- **Restriction from outside Node:** a client connection opened with `ReadData, ReadPermissions,
  ChangePermissions` can replace the DACL (`SetAccessControl`); the result read over a new connection was
  `O:<user>D:P(A;;0x1f019f;;;<user>)`. (.NET requires a data right in addition to the permission rights.)
- **Applies to all instances:** after 12 sequential and 20 parallel connections (new instances created by
  libuv), the DACL read back was unchanged; the simulated other user was then denied `InOut`, `In` and `Out`.
- **Enforced on connect:** with a DACL granting only SYSTEM, a Node.js client got `EPERM`.
- **Exclusive name:** a second `net` server on the same pipe name failed with `EADDRINUSE` (libuv creates
  the first instance exclusively), so one reporter per root is enforced by the OS.
- **Implementation findings (Stage 1.5.1 tests):** connections made while the event loop is blocked
  (`spawnSync`) are delivered only afterwards, so the DACL check runs asynchronously; a pipe name can still
  be taken (`EADDRINUSE`) for ~100 ms after its server has closed, so `listen` retries briefly.

### Not tested
A real second local account (would require creating an account), elevated (administrator-token) reporters
and clients, remote (`\\server\pipe`) access, and low-integrity clients.

---

## EXP-1.5.2 — Remote access to the reporter pipe and effective permissions
- **Objective:** Determine whether the Stage 1.5.1 pipe is reachable over SMB, whether a Deny NETWORK entry
  stops it, and how to verify that without a second machine.
- **Environment:** as EXP-1.5.1, 2026-12-19; Server (`LanmanServer`) and Workstation services running; a
  Microsoft account (`CloudAP` authentication). Scratch scripts only.

### Results [Verified]
- **SMB loopback reaches the pipe:** a Node.js client connected through `\\127.0.0.1\pipe\…`, `\\localhost\…`
  and `\\<host>\…` under the default DACL, under the owner-only DACL, and under owner-only + Deny NETWORK.
- **Loopback is not a remote test:** a PowerShell pipe server impersonating its client saw the same token
  for the local and the SMB loopback path: `network=False`, `interactive=True`, `auth=CloudAP`. Same-machine
  SMB reuses the caller's interactive logon, so loopback cannot show whether remote logons are refused.
- **Effective rights** (Windows AuthZ, `AuthzAccessCheck` with `MAXIMUM_ALLOWED`, on the pipe's actual
  security descriptor, for synthetic principals: this user / another user × local (INTERACTIVE) / remote
  (NETWORK) groups):

  | DACL | user, local | user, NETWORK | other, local | other, NETWORK |
  |---|---|---|---|---|
  | Node.js default | `0x1f01ff` | `0x1f01ff` | `0x120089` (read) | `0x120089` |
  | owner-only (Stage 1.5.1) | `0x1f019f` | `0x1f019f` | `0` | `0` |
  | + Deny NETWORK | `0x1f019f` | `0x60000` | `0` | `0` |
  | + Deny NETWORK + OWNER RIGHTS read-permissions (Stage 1.5.2) | `0x1f019f` | `0` | `0` | `0` |

  The owner-only DACL gave a remote logon of the user full access. Deny NETWORK alone still left the owner's
  implicit READ_CONTROL and WRITE_DAC (`0x60000`), with which the DACL could be rewritten; an OWNER RIGHTS
  (`S-1-3-4`) entry removes them. SDDL as written by .NET:
  `D:P(D;;0x1f019f;;;NU)(A;;0x120000;;;OW)(A;;0x1f019f;;;<user>)`. New pipe instances are still created
  (concurrency tests pass).
- **Default-DACL window:** `restrictPipe` took 393–420 ms in 5 runs (PowerShell start-up dominates); before
  Stage 1.5.2 the window also included a synchronous ACL check (~0.35–0.7 s).

### Not tested
A connection from another host (none available): the protection relies on network logons carrying the
NETWORK SID [Documented, not verified here]. Local processes whose tokens carry NETWORK (possibly OpenSSH
sessions) would also be refused [Unverified].

---

## EXP-1.5.3 — Hook entry point behaviour and cost
- **Environment:** as EXP-1.5.2, 2026-12-19; real `node` subprocesses fed on stdin as Claude Code would;
  no Claude Code hook registered.

### Results [Verified]
- **Cost per invocation** (20 sequential runs against a running reporter process): median 75 ms, p90 87 ms;
  10 runs with no reporter: median 68 ms; `node -e 0` baseline: median 49 ms. All exit codes 0.
- **Without the internal lifetime limit** (fault injection) a hook whose stdin never ends stays alive
  indefinitely (process observed and stopped); with it, it ends after ~2 s.
- **Isolation trace** (test-only `--import` preload recording every `fs` and `child_process` call): the hook
  opens its own modules, the reporter directory and `ipc-secret`; it never touches `<root>\session-key` or
  `<root>\queue`, never loads `event-queue.js` or `reporter.js`, and starts no process.

### Not tested
Real Claude Code invoking the entry point (synchronous or asynchronous hooks), its stdin writing and timeout
behaviour with this executable, and other platforms. (Real Claude Code: see EXP-1.6.)

---

## EXP-1.6 — Live Claude Code sessions through the production hook and reporter
- **Objective:** Verify end to end, with real Claude Code sessions, that events reach the durable queue
  through the hook launcher and the persistent reporter without affecting the agent.
- **Environment:** Windows 11, Node.js v24.5.0, 2026-12-19. Claude Code in `-p` mode with
  `--input-format stream-json --output-format stream-json --verbose --model haiku --max-turns 8
  --allowedTools Read,Bash`: the desktop-bundled CLI **2.1.353** run directly (all scenarios) and the
  standalone CLI **2.1.168** (scenarios 1 and 3). Host `CLAUDE*`/`ANTHROPIC*` variables removed,
  `DISABLE_AUTOUPDATER=1`. The reporter ran as `node dist/src/reporter-main.js --root <isolated temp dir>`.
- **Registration (temporary):** each throwaway project under `%TEMP%` had a project `.claude/settings.json`
  registering `node dist/src/hook.js --root <data dir>` for all nine supported events (`timeout` 10, no
  matcher), as async (`async: true`) or synchronous command hooks. A test-only probe on `PostToolUse` /
  `PostToolUseFailure` recorded payload *sizes* only. Global settings unchanged (hash checked before and
  after). Each project had `notes.txt` with two words and a synthetic API key; prompts carried a random
  marker. One run per scenario. (The ad-hoc driver was deleted afterwards; Stage 1.6.1 keeps a portable one.)
- **Recorded (sanitized):** exit code, answer correctness (boolean), event types and offsets from the queue,
  schema conformance, whether each stored `session_ref` equals the ref derived from the session's real
  `session_id` (compared in memory), diagnostics reason codes, payload sizes, hook status messages in the
  output stream (subtype, exit code, outcome) and stderr length. No IDs, prompts, paths or payloads.

### Results [Verified, one run each]
| # | Scenario | CLI / hooks | Agent | Events stored (offset ms) | Diagnostics |
|---|---|---|---|---|---|
| – | Baseline, no hooks | 2.1.353 | correct, exit 0, 3.5 s | – | – |
| 1 | Read a file | 2.1.353 async | correct, exit 0, 3.7 s | session_start 0, prompt_submit 119, tool_use_start 1276, tool_use_end 1360, session_end 2562 (**no agent_stop**) | – |
| 1 | Read a file | 2.1.353 sync | correct, exit 0, 4.9 s | session_start 0, prompt_submit 220, tool_use_start 1780, tool_use_end 2020, agent_stop 3415, session_end 3556 | – |
| 1 | Read a file | 2.1.168 async | correct, exit 0, 5.3 s | session_start, prompt_submit, tool_use_start, tool_use_end (no agent_stop, no session_end) | – |
| 2 | Three prompts, one session | 2.1.353 async | 3/3 correct, exit 0 | 11 events, 1 ref: start; prompt, tool start/end, stop; prompt, stop; prompt, tool start/end; session_end (final stop missing) | – |
| 3 | Tool failure (missing file) | 2.1.353 async | `MISSING`, exit 0 | …, tool_use_start, **tool_use_failure**, session_end | – |
| 3 | Tool failure | 2.1.168 async | `MISSING`, exit 0 | …, tool_use_start, tool_use_failure | – |
| 4 | Reporter killed after prompt 1 | 2.1.353 async | 2/2 correct, exit 0 | prompt 1 events up to agent_stop; prompt 2 events lost | `unavailable` ×4 |
| 4 | Reporter down for the session | 2.1.353 sync | correct, exit 0, 4.6 s | none (lost) | `unavailable` ×6 |
| 5 | Restart after abrupt stop | – | – | 40 queued before = 40 after, same event IDs; `status.queued` 40; `resets` 0; start 1.95 s | – |
| 5 | New session after restart | 2.1.353 async | correct, exit 0 | 5 events, new distinct ref | – |
| 6 | Bash printing 3 MiB | 2.1.353 none / async / sync | `OK`, exit 0, 5.2 / 5.4 / 8.8 s | `PostToolUse` payload **31 KB** (output truncated by Claude Code); events stored | – |
| 7 | `hook-main.js` missing | 2.1.353 sync | correct, exit 0 | none | none (cannot record) |
| 7 | `hook-main.js` syntax error | 2.1.353 sync | correct, exit 0 | none | none |
| 7 | A dependency missing | 2.1.353 async | correct, exit 0 | none | none |
| 7 | Launcher itself missing | 2.1.353 sync | correct, exit 0 | none | none; **hook reported as error** (exit 1, stderr 972 bytes) |

- **Agent unaffected** in all 19 sessions: every answer correct, every exit code 0, no Claude Code stderr
  except in the launcher-missing case. The stream reported the `SessionStart` hook as `success`, exit 0, no
  stderr in every other case, including the damaged installations.
- **Schema:** all 56 stored events had exactly the 6 schema fields with valid values. **Session references:**
  one per session, each equal to the ref derived from that session's real `session_id`; distinct across the
  17 hooked sessions.
- **Leakage scan** of all 59 stored files (key file excluded; its bytes searched for in raw and hex form) for
  45 terms (synthetic key, prompt marker, file words, project and data paths, user name, all session IDs with
  and without dashes): **0 hits.** The live diagnostics file was owner-only (one Allow entry, the user).
- **Async hooks lost the final `Stop`** in `-p` mode on 2.1.353 (all 5 single-prompt async sessions and the end
  of both multi-prompt sessions; earlier `Stop` events in multi-prompt sessions arrived); on 2.1.168
  `SessionEnd` was also lost. Synchronous hooks delivered every event. Cause not determined. One run each.
- Durations are single runs; no overhead figure can be derived from them.

### Not tested / pending
- **Claude Code Desktop app sessions: pending** (they require physical interaction with the app).
  Interactive CLI sessions were not tested either.
- A real >1 MiB hook payload (R2): not produced; Bash output was truncated to ~31 KB before the hook.
- Graceful reporter stop between sessions (only abrupt termination was used); repeatability (one run each).

### Cleanup
Temp projects, data directory and driver deleted; Claude Code's own transcripts of the test sessions (7
project folders under `~\.claude\projects`, containing the synthetic key) deleted. No `~\.claude.json`
entries, processes, `a2a-` pipes or `%USERPROFILE%\.a2a` remained; global settings hash unchanged.

---

## EXP-1.6.1 — Hook registration strategies: async vs. synchronous vs. hybrid
- **Objective:** Compare three registration configurations of the production hook for delivery, terminal
  events, ordering, agent time, correlation and behaviour with the reporter unavailable.
- **Configurations:** A `async` (all nine events `async: true`); B `sync` (all synchronous); C `hybrid` (`Stop`,
  `StopFailure`, `SessionEnd` synchronous, the rest async); plus a no-hooks control. `timeout` 10, no matcher.
- **Method:** `reporter/test/live/claude-hooks-live.ts` (kept in the repository; see its header for usage).
  Fresh temp workspace with an isolated data directory and one throwaway project per configuration; the
  production reporter process and launcher; `-p` sessions with `--model haiku --max-turns 6 --allowedTools
  Read` and the same prompt (read `notes.txt`, reply with its first word: one tool call, six expected events);
  host `CLAUDE*`/`ANTHROPIC*` variables removed. Configurations interleaved round-robin, 5 sessions each, then
  2 sessions each with the reporter stopped. A session's events are attributed by the `session_ref` derived from
  its real `session_id` (in memory). Times are wall-clock times of the Claude Code process; event times are
  the reporter's receipt times (`observed_at`, ms). Run on the desktop-bundled CLI 2.1.353 and the standalone CLI
  2.1.168, 2026-12-19. 30 hooked and 10 control sessions plus 12 with the reporter down (52 in total); the 7
  pilot sessions are not counted.

### Results [Verified, 5 sessions per configuration per version]
| | none | A async | B sync | C hybrid |
|---|---|---|---|---|
| **2.1.353** delivery (of 30 expected) | – | 25 (83 %) | 30 (100 %) | 30 (100 %) |
| missing `Stop` / `SessionEnd` (sessions) | – | 5 / 0 | 0 / 0 | 0 / 0 |
| agent time median (min–max), s | 4.05 (3.96–7.28) | 4.05 (3.99–7.58) | 5.10 (4.79–8.12) | 5.46 (4.29–11.45) |
| **2.1.168** delivery (of 30 expected) | – | 20 (67 %) | 30 (100 %) | 30 (100 %) |
| missing `Stop` / `SessionEnd` (sessions) | – | 5 / 5 | 0 / 0 | 0 / 0 |
| agent time median (min–max), s | 4.93 (4.62–5.52) | 4.74 (4.25–5.18) | 5.53 (5.41–5.73) | 5.07 (4.86–5.23) |

- **Agent:** 30/30 hooked, 10/10 control and 12/12 reporter-down sessions answered correctly with exit 0; no hook
  reported a non-zero exit; no session timed out.
- **Terminal events:** async never delivered the final `Stop` (10/10 sessions, both versions) and on 2.1.168
  never `SessionEnd` (5/5). Every synchronous `Stop` and `SessionEnd` (B and C, 20/20 sessions) was delivered.
  In the Stage 1.6 pilot one long async session (12.8 s) did deliver `Stop`, so async loss is timing-dependent.
- **Ordering:** in B and C (20 sessions) no non-terminal event was received after or at the same millisecond as
  `agent_stop`, `agent_stop` always preceded `session_end` (by 138–154 ms), and nothing was received after
  `session_end`. In C the async non-terminal events all arrived before the synchronous `Stop` (10/10).
- **Agent time:** the medians suggest B adds ~0.6–1.0 s per session (six synchronous hooks) and C ~0.1 s on
  2.1.168; on 2.1.353 C's median is inflated by two slow sessions (model latency: `agent_stop` at 10.3 s and
  8.5 s), its minimum is 0.3 s above the control. Five sessions are too few for a precise overhead figure.
- **Correlation:** every run had one `session_id`, every session's events one `session_ref`, 0 unattributed
  events; 26 distinct sessions per version.
- **Reporter unavailable** (2 sessions per configuration per version): no events stored, agents unaffected
  (median 4.2–5.8 s), diagnostics `unavailable` per session: A 5 (2.1.353) and 4 (2.1.168), i.e. the async
  terminal hooks' failures were lost too; B and C 6 (every lost event recorded).
- **Privacy and isolation:** all 165 stored events had exactly the schema fields; leakage scan of 88 + 83 stored
  files for 61 terms (synthetic key, prompt marker, file words, workspace and home paths, user name, all session
  IDs) and the key bytes: 0 hits. User settings hash unchanged; workspaces and the 8 transcript folders of the
  throwaway projects removed by the driver.

### Not tested
Desktop-app and interactive sessions; multi-tool or long sessions; other models; a slow or hung reporter (the
synchronous hooks' worst case is bounded by the hook's 2 s lifetime per event, not measured live).

---

## EXP-2.1 — Fastify behaviour relied on by the ingestion server
- **Environment:** Fastify 5.12.10, Node.js v24.5.0, Windows 11, 2026-12-19; `inject` and a real loopback
  listener (`server/test/`).

### Results [Verified]
- A route-level `onRequest` hook that replies stops the request before the body is read: unauthenticated
  requests with a 2 MiB body, invalid JSON or `text/plain` all got 401 (not 413/400/415).
- Fastify parses `text/plain` bodies into strings by default; after `removeContentTypeParser('text/plain')` they
  get 415 (`FST_ERR_CTP_INVALID_MEDIA_TYPE`). Body over `bodyLimit` → `FST_ERR_CTP_BODY_TOO_LARGE`.
- With `onProtoPoisoning` / `onConstructorPoisoning` `'error'`, `__proto__` and `constructor.prototype` keys
  are refused as 400; no prototype pollution observed.
- With `logger: false`, `app.log` has no `level` property (a no-op logger); the real server process printed only
  its listening line while serving valid, unauthorized, malformed, unknown-route and oversized requests.
- Fastify adds no `x-powered-by` header.

## EXP-2.2 — PostgreSQL and driver behaviour relied on by persistent ingestion
- **Environment:** Windows 11, Node.js v24.5.0, PostgreSQL 18.1 (installed binaries only; the installed
  `postgresql-x64-18` service stayed stopped and unused), `pg` 8.23.1, Fastify 5.12.10, 2026-12-19. Docker
  Desktop was installed but its daemon was not running, so Docker was not used. Each probe and test suite
  created its own throwaway cluster with `initdb` in `%TEMP%\a2a-pg-*` (current user, SCRAM authentication,
  random password, random free port on 127.0.0.1, no Unix socket) and deleted it afterwards.

### Results [Verified]
- **Test cluster start-up:** running `pg_ctl start` with `execFile` waited ~122 s, because the detached
  `postgres` process inherits the tool's output pipes; with `spawn` and ignored stdio a cluster is ready in
  ~2.7 s alone and ~10 s for five in parallel.
- **Timestamps:** PostgreSQL rejects `0000-01-01T00:00:00.000Z` (SQLSTATE 22008), which the shared validator
  accepts (`toISOString` years 0000–9999). `0001-01-01T00:00:00.000Z` and `9999-12-31T23:59:59.999Z` round-trip
  exactly at millisecond precision.
- **Error messages carry data:** a unique-violation error's detail contains the conflicting key; a
  `RAISE EXCEPTION` message contains whatever the function puts in it; a refused connection's message contains
  the address and port. No password appeared in any message observed.
- **Concurrent inserts:** `INSERT ... ON CONFLICT DO NOTHING` for a key that another transaction has inserted
  but not committed waits for that transaction. After a commit it inserts nothing and returns no row (the row
  is then visible to the next statement); after a rollback it inserts.
- **Commit-time failure:** with a deferred constraint trigger, the `INSERT` succeeds, `COMMIT` fails (P0001) and
  the row is absent afterwards.
- **Lost connections crash Node.js by default:** when the cluster stopped, a client checked out of a `pg.Pool`
  emitted `error` events (57P01, then `ECONNRESET`) with no listener, which raises an unhandled `error` event
  and stops the process. Idle pool clients report through the pool's own `error` event.
- **Graceful close with keep-alive clients:** `app.close()` on a real listener waited ~70 s after the
  in-flight response was sent, because the client's keep-alive connection (busy when closing began) stayed
  open. With `connection: close` on responses sent after `preClose`, close completed in under 1 s.
- **Atomicity:** one multi-row `INSERT ... SELECT FROM unnest(...)` is atomic on its own: with `BEGIN` replaced
  by a no-op, a trigger failure on one row still left none of the batch stored (fault injection, 0 failing
  tests).

## EXP-2.3 — Behaviour relied on by reporter-to-server delivery
- **Environment:** Windows 11, Node.js v24.5.0, PostgreSQL 18.1 throwaway clusters (EXP-2.2), the Stage 2.2
  server and the reporter's queue and process, 2026-12-19.

### Results [Verified]
- **URL canonicalization:** the WHATWG `URL` parser turns `http://127.1:8787` into host `127.0.0.1` before any
  check, so the loopback restriction sees the canonical address. `localhost` is mapped to the literal
  `127.0.0.1` by the sender, so no name resolution takes part in choosing the destination.
- **Environment inheritance:** the reporter's PowerShell access-control checks are spawned with
  `{ ...process.env, ... }` (`key-store-windows.ts`), so any token left in the reporter's environment would be
  passed to them. `reporter-main` therefore deletes `A2A_DEV_TOKEN` before starting the reporter (code
  inspection; the child processes' environment was not captured at run time).
- **Compiling the reporter entry point into the server build:** `reporter-main.ts` is reached by no import,
  so the server's `tsc` build did not emit it until it was listed in `server/tsconfig.json` `include`.
- **Slow shutdown checkpoint:** in one run a test cluster's `pg_ctl stop -m fast` took 134 s (fsync of 313
  files: 127 s), exceeding `pg_ctl`'s 60 s wait; the directory could then not be removed (`EBUSY`). Throwaway
  clusters are now destroyed with `-m immediate` (no checkpoint).
- **Crash during an unacknowledged delivery:** with the real reporter process, a proxy holding the server's
  response for 8 s and four concurrent hook clients sending 25 events each, the server committed the first
  batch while the reporter was killed; all 100 events were still queued. After a restart they were delivered,
  each stored exactly once, and the committed batch came back as `duplicate`.

## EXP-2.4 — Live end-to-end runs with real Claude Code sessions
- **Environment:** Windows 11, Node.js v24.5.0, PostgreSQL 18.1 (throwaway cluster), Claude Code 2.1.168
  (standalone CLI) and 2.1.353 (desktop-bundled CLI), model `haiku`, `-p` mode, 2026-12-19.
- **Driver:** `server/test/live/e2e-live.ts` (not run by `npm test`). Production builds as separate processes:
  `server/dist/server/src/main.js`, `reporter/dist/src/reporter-main.js` (delivery enabled with a random
  token), `reporter/dist/src/hook.js` registered with the hybrid strategy (D-023) in a throwaway project.
  Outages are abrupt (TerminateProcess for the server and reporter, `pg_ctl stop -m immediate` for
  PostgreSQL), triggered as soon as the session's first event is stored.
- **Runs:** one pilot (1 session) and two full runs per version (9 sessions each: 3 normal, server down,
  database down, reporter restart with pending events, 3 concurrent) — 36 sessions in the full runs.

### Results [Verified]
- **Agents unaffected:** 36/36 sessions exited 0 with the correct answer and no hook errors, including
  those during server and database outages; agent time 4.4–7.2 s.
- **Capture and delivery:** 36/36 sessions complete (all six expected event types); 216 events stored, 216
  distinct event IDs; no repeated session-level events; no event of an unknown session; schema checks passed.
  With everything running, a session's events were in PostgreSQL within 0.1 s of the session ending.
- **Outages:** the outage began while the agent was running in all 4 server-down and 4 database-down
  sessions; delivery resumed without intervention 2.8–5.8 s after a server restart and 3.4–9.6 s after a
  database restart (backoff). The first reporter run recorded 8 network failures and 4–5 server errors (503)
  before recovery, with no events lost or duplicated.
- **Reporter restart:** with the server down, each session's events were pending in the queue; after the
  reporter was killed and restarted (and the server started) they were delivered 2.5–3.2 s later.
- **Concurrency and correlation:** 3 concurrent sessions per run; every session had exactly one session ID and
  one `session_ref`, equal to the one derived from its session ID with the run's key.
- **Leakage:** 0 hits for 30 terms (file content, secret, marker, paths, user name, session IDs in both forms,
  the token, the database password and URL) in the database, the A2A data directory, the PostgreSQL log and
  the server and reporter output. Process output was only the fixed `listening on <addr>` and `ready` lines.
- **Other:** queue drained and nothing quarantined at the end of every run; no hook diagnostics; user
  settings unchanged; workspace, cluster and transcript folders removed. Reporter start-up 2.2–4.7 s, server
  start-up 0.4–0.8 s.
- **Not covered:** interactive or desktop-app sessions (Stage 1.6 pending item), permission prompts, tool
  failures and `StopFailure` (not provoked), graceful (signal) shutdowns, events lost while no reporter runs
  (known Stage 1.5.3 limitation, not exercised here).

## EXP-3.1 — State engine verification
- **Environment:** Windows 11, Node.js v24.5.0, PostgreSQL 18.1 throwaway cluster, 2026-12-19. No Claude Code
  session was run: the engine only reads stored normalized events, and the live capture path is unchanged
  since EXP-2.4.
- **Tests [Verified]:** `server/test/state.test.ts`, 81 tests: one per approved status sequence, the full
  transition table (6 states × 9 event types), 300 random arrival orders of a 13-event session, 300 random
  sequences never yielding Lost contact, duplicates, same-millisecond events, late tool events, late events
  after Ended, resume, missing `session_start`, missing `Stop`/`SessionEnd` 30 days later, 40 interleaved
  concurrent sessions, and recovery: events posted to the real ingestion endpoint in shuffled batches with
  redelivery, then derived by a fresh pool from PostgreSQL, equal to the in-memory result.
- **Fault injection [Verified]:** six mutations of the compiled engine, each caught: tool failure → Failed
  (32 failures), Stop → Ended (17), no deduplication (1), no ordering (4), `session_end` ignored (11), late
  tool events reviving a finished turn (9).
- **Assumption [Partly verified]:** `observed_at` order matches lifecycle order within a turn (EXP-1.6.1:
  10/10 hybrid sessions); a slow asynchronous `prompt_submit` after its `Stop` was not observed or tested live.

## EXP-3.2 — Agent status API verification
- **Environment:** Windows 11, Node.js v24.5.0, Fastify 5.12.10, PostgreSQL 18.1 throwaway cluster,
  2026-12-19. No Claude Code session was run (no capture or delivery code changed).
- **Tests [Verified]:** `server/test/sessions.test.ts`, 25 tests through the real ingestion endpoint and
  PostgreSQL: empty results; five rejected authorization forms on all endpoints (before query validation),
  HEAD, write methods; 21 sessions of every derivable status plus one without `session_start` stored out of
  order with a redelivery; field allow-lists and absence of person/repository/branch/task terms; attention
  order; determinism; filters (each status, `lost_contact` empty, provider); full walks for page sizes 1–50
  equal the unpaged list with the expected page count; a session added mid-walk is not repeated; detail equals
  the list view; timelines in engine order with `status_after`; timeline walks for page sizes 1–6; 14 invalid
  query forms, 11 malformed or tampered cursors, 6 invalid session references, unknown parameters; PostgreSQL
  stopped (immediate): fixed 503 on all endpoints with no password, port, address, driver text or session
  reference, then recovery.
- **Bug found [Verified]:** Fastify's default answers to router errors echoed the request path:
  `FST_ERR_MAX_PARAM_LENGTH` (414, path parameter over 100 characters) and `FST_ERR_BAD_URL` (400,
  undecodable `%`-escape). They bypass the error handler. Fixed with `frameworkErrors` (400
  `malformed_request`); regression test covers both, with and without a token.
- **Fault injection [Verified]:** four mutations of the compiled code, each caught: `frameworkErrors`
  removed (1 failure), attention order reversed (2), status filter ignored (1), cursor inclusive (3).
- `npm test`: server 231/231 (101 s).
- **Approval correction (D-030):** `needs_attention` false for Your turn; new test checks Your turn, Working
  and Ended are never flagged, Needs approval and Failed always are, and flagged sessions come first.

## EXP-4.1 — Dashboard foundation verification
- **Environment:** Windows 11, Node.js v24.5.0, the `dashboard/` package (P-019), Chromium-based in-app
  browser at 1440×900, 2026-12-19. Synthetic fixtures only; no server, database or agent involved.
- **Tests [Verified]:** `npm test`: 21 tests in 2 files. Contract (5): fixture events valid under the shared
  validator; `responses.json` equals the server derivation; every derivable status covered; fixture API
  filters and pages like `sessionPage` for 14 filter combinations × 3 page sizes; details and timelines equal
  the server's. UI (16): sidebar, counters and cards in API order; card fields and elapsed time; no
  person/repository/branch/task text; status filter via select and counters; filtered-empty state and clear;
  provider filter reaching the API; selection opening details with all fields and full timeline; timeline
  paging to 63 events; Your turn explained as not success; loading, empty, disconnected and error states;
  preview-state switch clearing selection; fixed time shift; duration formatting.
- **Fault injection [Verified]:** six mutations, each caught: status filter ignored (2 failures), selection
  broken (4), counters zero (2), provider not sent (1), no "Load more" (1), fixture status filter ignored (1).
- **Browser check [Verified]:** list, counters, details panel, timeline paging and disconnected state render
  as intended; no console errors; every request went to the local dev server (no other host).
- **Bugs found and fixed [Verified]:** (1) the fixture API shifted timestamps on every call, so a card and the
  details panel opened 9 s later showed different elapsed times; the shift is now fixed at creation
  (regression test fails on the old code). (2) Counter labels wrapped at 1440 px with the panel open
  (now truncated). (3) Counter buttons took their description as accessible name (now `aria-describedby`).
- `npm run build` and `npm run typecheck`: clean. `npm audit`: 0 vulnerabilities.
- **Not verified:** other browsers, narrow windows (desktop-first; minimum width 1100 px), screen readers
  beyond the accessibility tree, behaviour against the real server.

## EXP-4.2 — Live dashboard integration
- **Environment:** Windows 11, Node.js v24.5.0, PostgreSQL 18.1 throwaway clusters, Claude Code 2.1.168 and
  2.1.353 (`-p`, haiku), in-app Chromium browser, 2026-12-19.
- **Assumptions verified:** `claude --settings <file>` exists in 2.1.168 and 2.1.353, and hooks registered
  in such a file fire for that invocation (all six expected event types stored for 4/4 real sessions); Node
  24.5 runs the TypeScript proxy directly (type stripping, no warning). *Unverified:* `--settings` hooks in
  interactive sessions.
- **Unit tests [Verified]:** dashboard 45 tests in 4 files: proxy 15 (token added; browser headers dropped;
  upstream headers dropped; 401/400/404/503 passed through; HEAD; 5 methods and 10 paths refused without an
  upstream call; 5 foreign `Host` values refused; 4 cross-origin forms refused; overlong query; refused
  connection, non-JSON and oversized answers mapped to fixed 502s; CSP; 9 traversal/dotfile paths; entry
  point settings errors without values; loopback URL rules), HTTP client 5, UI 21 (adds refresh, disconnection
  and recovery, unauthorized, retained timeline pages, truncation), contract 5. Fault injection on the proxy:
  host check, origin check, traversal check and size cap removed, each caught.
- **Live driver [Verified]** (`server/test/live/dashboard-live.ts`, production server, reporter, hook
  launcher and proxy processes; all checks through the proxy): 3 runs (no Claude Code; 2.1.168; 2.1.353), all
  passed: empty list; synthetic hook sessions shown as Needs approval, Working after a tool failure, and Failed,
  in attention order; details and timeline; 2 concurrent real sessions per version shown as Ended with all six
  event types; server killed: proxy 502 `server_unreachable`, hook events during the outage exited 0 and were
  shown 1.3–3.8 s after restart; PostgreSQL stopped: 503 `storage_unavailable`, recovered in 0.1–0.4 s; proxy
  with a wrong token: 401 `unauthorized`; foreign `Host`: 421. Leakage: 0 hits for 14–16 terms (token,
  database password, session IDs, file content, marker, synthetic prompt and path, home, user name) in 15–24
  proxy answers, the page, process output, reporter files and the 3 bundle files; no environment read or
  browser storage use in the bundle. User settings unchanged; workspace removed.
- **Manual check [Verified]:** `dev-stack.js` started in a terminal; a real session with the printed
  `claude --settings` command appeared live and was shown Ended with its timeline; page under CSP with no
  console errors; browser storage and cookies empty; only same-origin `/assets` and `/api/v1/sessions...`
  requests; server process killed: list and panel showed "Cannot reach the A2A server"; Ctrl+C stopped every
  process and removed the workspace and cluster (0 leftovers).
- **Bugs found and fixed [Verified]:** (1) after a server outage the details panel kept showing older data
  for up to one refresh while the list already showed the outage; it now follows the list's failure
  (regression test fails on the old code). (2) The live driver's bundle check flagged the variable *name*
  `A2A_DEV_TOKEN` in a UI hint; the check now looks for the token value, environment reads and browser
  storage instead (driver defect, not a product bug).
- Server `npm test` 232/232 (189 s, slow disk).

## EXP-4.3 — Empty dashboard while Claude Code runs; live end-to-end validation (2026-12-20)

**Symptom:** dashboard Connected, zero sessions, while Claude Code was in use.

**Diagnosis [Verified]** (read-only, on the user's running stack):
- Its reporter's `counters.json` and `delivery.json` were all zero and there was no `hook-failures.log`: no
  hook had ever reached it. Events were lost at the first link, Claude Code → Hooks.
- The running Claude Code process was the desktop-bundled 2.1.353. Its inline `--settings` had no `hooks` key,
  user settings had no hooks, the project had no hook settings file, and nothing referenced A2A.
- **Root cause:** the development stack registers hooks only for sessions started with the printed
  `claude --settings` command (by design, Stage 4.2). The desktop session never loaded them. No fault was
  found in hook, reporter, queue, sender, server, database, API or dashboard.

**Live runs** (throwaway stacks on separate ports; the user's stack was not touched):
| Run | Result |
|---|---|
| A: desktop-bundled binary 2.1.353, hooks from a temporary project `.claude/settings.local.json`, `--setting-sources user,project,local`, stream-json with `--permission-prompt-tool stdio` (the desktop app's mode) | Working → Needs approval (real permission request, held) → Working → Your turn → Ended; 9 events; 0 hook errors |
| B: CLI 2.1.168, `-p --settings`, concurrent with A | separate session, Working → Ended, 4 events |
| C: CLI 2.1.168 **interactive** TUI in a terminal, `--settings` | session_start, prompt_submit, tool_use_start, permission_request; shown as Needs approval |

- **Server outage:** during it, A's turn finished in 1.1 s and 2 events stayed queued; after restart the queue
  emptied (3 network failures counted, 0 rejected) and both events appeared. Browser showed "Cannot reach the
  A2A server", then recovered without reload.
- **Duplicates:** replaying a stored event: `accepted=0 duplicates=1`, event count unchanged.
- **Missing events:** a session with only PostToolUse and Stop showed Your turn, "Start not observed". Closing
  C's terminal delivered no `SessionEnd`, as expected for a killed process; its status does not become Ended.
- **Isolation:** reporter killed: hook exit 0 in 57 ms.
- **Leakage:** 0 hits (token, database password, marker, command, home, user name, session IDs) in API
  answers, `events` rows (15), reporter files (key file excluded) and process output.

**Limitation [Unverified]:** the desktop **application** itself was not observed with A2A hooks; run A proves
its bundled binary and settings mode only. EXP-0.2.7 showed the app (2.1.352) running project-scoped hooks.
Verifying needs a desktop session opened by a person (`docs/DEVELOPMENT.md`).

**Change:** the empty state said "Sessions appear here once a reporter delivers events", which did not explain
the situation. It and the stack's start-up text now say which sessions report (UI test fails on the old text).

**Observed, not fixed:** at about 1024 px width with the details panel open, the six counter labels are
truncated.

## EXP-4.4 — Real Claude desktop session monitored (2026-12-20)

**Method:** desktop app 19.39161.4 (bundled Claude Code 2.1.353). A throwaway folder got the stack's
hooks as `.claude/settings.local.json`; with the user's approval a new local desktop session (permission mode
`default`) was started in it through the app's session API. No global, user or A2A project settings changed.

**Result [Verified]:** one session whose `session_ref` matches the desktop session's ID: session_start >
prompt_submit > tool_use_start > tool_use_end > tool_use_start > permission_request (Needs approval, ~7 s) >
tool_use_end > agent_stop. Statuses Your turn, Working, Needs approval, Working, Your turn. Sender 8 accepted,
0 rejected, 0 failures. Leakage: 0 hits (session ID, synthetic key, file content and name, command, home, user
name) in API answers and reporter files. Hooks and test files deleted afterwards.

**How the app loads hooks [Verified]:** it runs the bundled binary with
`--setting-sources user,project,local` and an inline `--settings` without a `hooks` key; no managed settings
were present. So user- or project-level hook files are what connect a desktop session.

**Not tested:** `SessionEnd` on this version (seen on archive with 2.1.352, EXP-0.2.7); user-level hooks;
whether an already-running session picks up newly added hooks; the folder-trust prompt.

## EXP-4.5 — Persistent stack and project hooks (2026-12-20)
**Live run [Verified]** (temporary root, CLI 2.1.168, hooks placed by `hooks.js`, no `--settings`): one session,
4 events, Ended. Stack stopped: a hook exited 0 with no output in 70 ms. Restarted: identical sessions. Stack
process killed without clean-up and started again: identical sessions. Temporary data removed.
**Defect found and fixed:** a relative storage path created data inside the current folder and the reporter failed;
relative paths are now refused (test).
**Tests:** `local-stack.test.ts` 6 (merge, idempotence, exact restore, unreadable file untouched, user-level
refused, restart, second-instance refusal, 30-day deletion). Server 238/238; dashboard 45/45; live driver passed
without Claude.
**[Unverified]:** a desktop session with installer-placed hooks (same file as EXP-4.4); Ctrl+C in a real console
with `--persist`; retention over real elapsed time.

## EXP-4.6 — Checkpoint 1: dated timestamps, receipt time, hook-loading wording (2026-12-20)
- **Observation [Verified]:** the desktop session running this work (app 19.39161.4, 2.1.353) started reporting to
  the persistent stack after `hooks.js install` added hooks to its project mid-session: 9 events, "Start not
  observed", Working while tools ran. Corrects the earlier wording that already-running sessions never connect (G-3).
- **Change:** timeline events carry `received_at` (server clock, UTC); the details panel shows dates and the zone
  offset (`2026-12-20 15:50:53 UTC+05:30`), a date heading with zone whenever the local date changes, and
  "received … later" when receipt is at least 10 s after observation. Times stay in the browser's zone; the
  `title` of each time gives both UTC instants.
- **Tests:** dashboard 46/46 (new: midnight crossing in UTC+05:30, late receipt shown once; vitest runs with
  `TZ=Asia/Kolkata`), server 238/238 (`received_at` present, UTC format, recent).
- **Live [Verified]:** CLI 2.1.168 session: receipt delays 11–80 ms, no late marker. Hook events made during a 15 s
  server outage arrived 20–21 s late (sender backoff) and showed "received 21s later" / "received 20s later" in the
  browser under the correct date heading.

## EXP-4.7 — Checkpoint 2: history completeness notes (2026-12-20)
- **Change:** each timeline event carries `note` (server `HISTORY_NOTES`, derived in the same fold as the status):
  `start_missing` (first event, no `session_start` observed at all), `prompt_missing` (a turn ended with no
  `prompt_submit` since the previous turn end), `after_turn` (tool event or permission request while no turn is
  observed in progress), `after_end` (event after `session_end`, except a resuming `session_start`). The dashboard
  shows each note under its event and "No events observed for …" between events 10 minutes or more apart. Nothing
  is inferred about unobserved activity; status rules are unchanged.
- **Live [Verified]** (CLI 2.1.168, real PostgreSQL, production reporter): a complete session had no notes. In a
  second session the reporter was killed right after `session_start` and restarted 4 s later, during a
  `sleep 12` tool call: the timeline was `session_start`, `tool_use_end` [after_turn], `agent_stop`
  [prompt_missing], `session_end`; `prompt_submit` and `tool_use_start` were lost; status Ended; the agent exited 0.
- **Defect found and fixed in this checkpoint:** the first `after_turn` label, "Arrived after the turn ended", was
  false for that real case (the event belonged to a turn whose start was lost). Now "Not within an observed turn;
  status unchanged".
- **Tests:** server 243 (5 new history-note tests using sequences recorded in EXP-4.3, 4.4, 4.6; note order
  independent of delivery order); dashboard 47/47 (notes, silence marker, no notes on complete sessions).

## EXP-4.8 — Checkpoint 3: heartbeats and Lost contact (2026-12-20, D-033)
**Live [Verified]** (real PostgreSQL, production reporter and hook launcher, CLI 2.1.168; session started, then the
agent killed with `taskkill /T /F` mid-turn, so no Stop or SessionEnd):
| Scenario | Result |
|---|---|
| Agent killed, reporter running, 100 s | Working (heartbeats vouch for the reporter, not the agent: documented limit) |
| Reporter down 40 s | Working throughout; no gap recorded |
| Reporter down 128 s | Lost contact 86 s after the kill (90 s after its last heartbeat); Working 0.5 s after restart; gap 128 s recorded |
| Server down 100 s | Lost contact for 19 s after the server returned, until the next heartbeat; gap 120 s recorded |
| Leakage | 0 hits (token, user name, home, command) in reporter files, contact tables, API answers |
Browser: Lost contact card and details ("The agent may still be running; this is not Ended."), timeline marker
"Contact lost: nothing heard from the reporter since"; after restart Working with "Contact restored after 1m 47s".
A first run was invalid as a test (the model ended its turn normally, so the session was Ended and never Lost
contact, as designed); repeated with the agent killed mid-turn.

**Tests:** server 252 (8 new contact tests: timeout boundary, Ended never lost, latest-of contact, gap filtering,
heartbeat validation, reporter mapping, recovery, legacy sessions; 1 new delivery test for heartbeats); reporter 576;
dashboard 48. Full parallel runs had 4 failures: 2 were expected test updates (reporter-id file, second migration),
2 were load-related (hook latency median, a connection reset while three suites and a live run shared the machine);
all 4 passed when rerun alone. The 1,000-card truncation test takes about 6 s here even on the last commit, so it got
a 30 s timeout.

**Observed limits:** after a server outage, sessions show Lost contact until the next heartbeat (up to 30 s). Sessions
stored before this change have no reporter mapping; if not Ended they show Lost contact 90 s after their last event.

## EXP-4.9 — Checkpoint 4: session index and history filters (2026-12-20, D-034)
**Load [Verified]** (throwaway cluster; 100,000 events, 1,000 sessions, ingested 10 per batch in 13.3 s):
`GET /v1/sessions?limit=200` median 5 ms with the index vs 230 ms for the previous path (derive all events);
session detail 1 ms; full index rebuild 1,000 sessions in 0.64 s; no-op reconcile 29 ms.
**Correctness tests (new, 6):** index equals the engine for 600 random events (equal-millisecond ties, 15 %
late events, repeats, random batch sizes); 24 concurrent batches on the same sessions; reconcile of missing,
miscounted, outdated and orphaned rows; rollback with the events; list and timeline filters including invalid
input. Mutation check: breaking the incremental fold makes the random-history test fail.
**Live [Verified]** (real CLI 2.1.168 sessions, persistent stack): 2 sessions indexed; the index table dropped
and migration 3 unrecorded to mimic a pre-checkpoint database; on restart migration 3 applied, reconcile rebuilt
2 rows and the session list was identical. Ref, activity and event-type filters correct; invalid ref → 400.
Browser: search (case-insensitive), filtered timeline with full-history status, filter note.
**Tests:** server 258 (2 failures in the full run: one missed migration-count assertion, fixed; one transient
"Cannot find module ipaddr.js" with the file present; both files pass 12/12 rerun), dashboard 52, reporter
unchanged this checkpoint (576 at EXP-4.8). Fixture regeneration deterministic; contract 5/5.
**Observed limits:** list cost is now proportional to indexed sessions (not events); the timeline route still
reads one session's events. At 1,024 px the details panel clips the status column (G-5, unchanged).

## EXP-4.10 — Checkpoint 5: duplicate hooks and installer (2026-12-20, D-035)
**Duplicate registration [Verified]** (CLI 2.1.168, test stack): identical A2A hook commands in both
`settings.local.json` and `settings.json`, or in a file and `--settings`, produced 4 events per session, the
same as one registration: Claude Code runs identical commands once. Different commands (for example an old
Node.js path) are not identical and would run twice; install refuses that case.
**Live install [Verified]:** project install through `changeHooks` into a temporary project; a session started
without `--settings` was recorded (Ended, 4 events); agent output and exit code unaffected; after uninstall the
file was removed and the next session recorded nothing.
**Read-only checks on this machine:** `status` read the real user and project files correctly (A2A project
hooks installed 9/9, user settings not installed, local stack running); `install --user` without `--yes`
wrote nothing (user settings hash unchanged); a home-folder project path was refused.
**Tests:** installer tests 7 (dry run, unreadable files, user-path refusal, user install/uninstall round trip
preserving other settings, version refusal, duplicate refusal and notes, status without secrets);
local-stack file 10/10. Server code outside `scripts/` unchanged.
**Not verified:** user-level install with a real session (would change real user settings: needs approval);
versions older than 2.1.168 (none installed; the minimum is the oldest verified, not a known incompatibility).

## EXP-4.11 — Checkpoint 6: Codex hooks (2026-12-20, D-036)
**Docs** (developers.openai.com/codex/hooks, now learn.chatgpt.com/docs/hooks): `hooks.json` in `$CODEX_HOME`,
or `.codex/hooks.json` in trusted projects only; hook definitions must be reviewed and trusted (hash);
stdin JSON with `session_id`, `hook_event_name`, `cwd`, `transcript_path`, `model` and event fields.
**Probes [Verified]** (Codex CLI 0.179.0, `codex exec --ephemeral --ignore-user-config`, a probe recording only
field names, JSON types and character classes, never values; `~/.codex/config.toml` hash unchanged after every run):
- Project hooks in an untrusted temporary folder were not loaded. Per-invocation `-c hooks.<Event>=[...]` with
  `--dangerously-bypass-hook-trust` were.
- Observed events: SessionStart (source startup), UserPromptSubmit, PreToolUse (tool `Bash`), PermissionRequest,
  PostModelRequest, Stop, SessionEnd (fires when `codex exec` ends). `session_id` is a lowercase UUID on every event.
- PostToolUse never fired: every shell command was "blocked by policy" in this sandbox, so no tool ran. Not
  bypassed (A2A does not weaken Codex's sandbox to test); PostToolUse is mapped from the docs, unverified.
- On Windows a hook command beginning with a quoted program path silently did not run; with `& ` it ran
  (PowerShell). A failing hook did not affect Codex's output or exit code.
- `codex exec` with an open stdin pipe waits for input (a test harness issue; fixed by closing stdin).
**Live [Verified]** (test stack, real Codex and Claude Code sessions, concurrently): 2 Codex sessions (4 and 8
events: start, prompt, tool start, permission request ×2, tool start, stop, end) and 1 Claude Code session, all
separate and Ended; provider filter returned the 2 Codex sessions; dashboard labels them "Codex". With background
SessionStart, one session recorded prompt_submit before session_start (hooks race); with SessionStart synchronous
the order was correct. Agent output and exit code unchanged; durations 5.5–6.3 s vs 5.0–5.1 s baseline (single
runs; model latency varies). Leakage: 0 hits for the prompt marker, user name, project path, token and command text
in reporter files, a full data dump and API answers; reporter rejected nothing.
**Tests:** reporter 587/587, server 262 (1 failure: a test used `codex` as its "unknown provider" example; changed to
`openai-codex`, app tests 48/48 rerun), dashboard 52. New: reporter normalizer (7 Codex events, 6 rejected events, no field leakage), session-reference scoping,
IPC frames (provider key), real hook subprocess with `--provider codex`.
**Not verified:** PostToolUse; interactive Codex TUI and the Codex desktop app; permanent install with hook trust.

## EXP-4.12 — Step 7a: team mode and transports (2026-12-20, D-037)
**Tests [Verified]:** `team-mode.test.ts` 26 (configuration: TLS and proxy accepted; 20 refusals with fixed
codes, including the development token in team mode, both or neither transport, a mismatched key, a public host
behind the proxy, team settings in development mode, both database URL settings; real HTTPS listener: HSTS, the
certificate verified rather than trusted blindly, TLS 1.1 and plain HTTP refused, 401 on authenticated routes;
proxy: other peers and spoofed `X-Forwarded-For` 403, missing or `http` forwarded protocol 403, IPv4-mapped proxy
address accepted; development mode sends no HSTS). `main.test.ts` 9 (real process in team mode with TLS: migrates,
serves HTTPS, refuses the token, prints no path or secret; refuses start-up with the token or without a transport).
Certificates are generated per run with OpenSSL (Git for Windows); no key is committed.
**Full server suite:** 291/291.
**Not covered:** a real reverse proxy (behaviour tested by injected peer addresses); IPv6 private ranges beyond
`fc00::/7` and loopback; certificate expiry and reload (the certificate is read at start-up).

## EXP-4.13 — Step 7b: teams and row-level security (2026-12-20, D-037)
**Tests [Verified]:** `teams.test.ts` 7, as an ordinary role (NOSUPERUSER NOBYPASSRLS, owner of its database):
migration 0004 over data from 0001–0003 moves every row to the local team (no team named: nothing visible); two
teams through the API: the same event ID in both is stored twice (neither duplicate nor conflict), one reporter row
per team; lists, detail, timeline, search and a cursor from a two-team user never reach the other team; another
team's session gives a response byte-identical to a missing one (404); read-only and write-only scopes get 403 and
store nothing; with the application filter asking for both teams under a one-team scope only that team's rows
return; with no setting every data table is empty; writing into another team fails (42501); updates and deletes of
its rows affect 0 rows; reconciliation per team. `main.test.ts`: team mode refuses the cluster superuser
(`database_role_bypasses_rls`) and starts as the ordinary role. Full server suite 298/298; dashboard 52/52
(fixtures regenerated: no `team_id`).
**Bug found by these tests and fixed:** start-up migrated before checking the role, so a refused superuser start
had already created the schema under the wrong owner; the next start as the ordinary role then failed. The check
now runs before migrations, and a failing check reports `database_unavailable`, not a bypass.
**Live [Verified]:** throwaway development stack, one real Claude Code CLI session (`claude -p`, haiku): migrations
1–4, rows in the local team, timeline session_start → prompt_submit → agent_stop → session_end, no `team_id` in
API output, 0 leak hits (prompt word, project path, home path) in stored rows, list identical after a restart.
Global `~/.claude/settings.json` hash unchanged.
**Not covered / limits:** a user of two teams that both hold the same session reference sees two list entries with
the same reference (detail and timeline pick the lowest team id); this needs a reporter writing another reporter's
reference and is left to step 7c's user model. The `teams` table itself has no row-level security (names only).
Performance with many teams not measured.

## EXP-4.14 — Step 7c: accounts, sign-in and the same-origin dashboard (2026-12-20, D-037)
**Tests [Verified]:** `web.test.ts` 9 (ordinary database role): admin command bootstraps once, https links only,
the token appears only on stdout; invitation creates the account with password rules (short, common, containing
the login), login and display-name rules, works once, not after expiry; wrong password and unknown account give
byte-identical 401s; case-insensitive logins; per-source delay sequence 0, 0, 0, 0.25 s … ≥ 4 s; lockout after 10
failures even for the right password, lifted after the period; CSRF: missing `X-A2A`, foreign or `http` Origin,
no Origin, cross-site or same-site `Sec-Fetch-Site` all 403 with no cookie set, `text/plain` 415; cookie reads only
the user's teams (another team's session 404), cannot write events, ends on logout, 12 h idle and 7-day age while
other sessions continue; admins invite to their own team only (other teams 404, members 404); a signed-in user
joins a second team and then reads both; a password change needs the current one and ends every session; no
password or cookie (base64url or hex) in the users, sessions or invitations tables, all hashes scrypt N=2^17; the
dashboard is served with the CSP and headers, dotfiles, traversal and unknown paths 404. `main.test.ts`: the real
process in team mode over TLS serves the built dashboard and its script under the CSP; the real `admin.js`
bootstraps; the invited admin signs in through HTTPS, reads `/api/v1/sessions` with the cookie only, signs out and
is then refused; nothing secret on stderr. `Root.test.tsx` 9: development mode without sign-in; sign-in, failure
message with the password cleared, sign-out; return to sign-in on a 401; invitation from the fragment (removed
from the address bar) for a new or a signed-in account; admin-only invitation links; client sends `X-A2A: 1`,
same-origin cookies and no secret in URLs. Server 307/307, dashboard 61/61.
**Browser [Verified]:** development stack in the built-in browser: the dashboard detects development mode (404
from `/api/v1/auth/me`, the one expected console 404) and renders as before.
**Not verified:** team mode in a real browser (it needs a certificate the browser trusts; installing one into the
system store was not done); OIDC and MFA are out of scope (D-037 D2, D8); audit log and rate limits (7e).

## EXP-4.15 — Step 7d: reporter enrollment and credentials (2026-12-20, D-037)
**Tests [Verified]:** `enrollment.test.ts` 7 (ordinary role): codes for oneself, by admins for members of their
team only, CSRF; enrollment once per code, not after expiry, strict body (no team field), label rules; an
installation active for another user cannot be taken over (409), the owner can re-enroll it (old secret then 401);
credentials write into their own team only, record contact for their own reporter ID even when the body omits
it, are refused (403) for another reporter ID and on read routes; wrong secret, wrong ID and the bare secret are
401; rotation is idempotent, the old secret works for 10 minutes then not; revocation by the owner or a team
admin (not by members of other teams or for an admin's device) is effective on the next ingestion, heartbeat and
rotation; device lists show the owner's devices and, to admins, the team's, with no secret field.
`team-delivery.test.ts` 4 (real reporter in process, Windows ACLs, real TLS server with a generated
certificate): `enroll` refuses an untrusted certificate (and leaves nothing behind), http://, a wrong code;
saves the credential with the CA, stores only the hash, prints no code, secret or path, and is single use; a
running unenrolled reporter keeps events queued, delivers them after enrollment without a restart, keeps new ones
queued while revoked (`credential: refused`), and delivers them after re-enrollment; automatic rotation replaces
the secret on both sides and delivery continues; a secret left in `credential.next` is used and promoted when
the saved one is refused. A mutation check (promotion disabled) makes the last test fail. Reporter 587/587,
server: two full runs of 318, each with one failure: first the `hooks.js status` test (expected a moved line; fixed,
then passing on its own), then on the final run a race in an older
test (Stage 2.1 `main.test.ts`): a 2 MiB upload to the 1 MiB limit got ECONNRESET instead of the 413 when the
server closed the connection before the upload finished; `main.test.ts` then passed 9/9 three times in a row.
Not changed in this step (flaky test, not product behaviour).
**Live [Verified]:** a team-mode server process over TLS (generated certificate), the reporter process without a
development token, the real `enroll-main.js` with `--ca`, and two real Claude Code CLI sessions (`claude -p`,
haiku, temporary `--settings`): session 1 stored session_start → prompt_submit → agent_stop → session_end in the
team; after revoking the credential, session 2 still exited 0 with the normal answer (the agent was unaffected),
nothing more was stored, `delivery.json` said `refused` and the status line said re-enrollment is needed; 0 hits for
the prompt words, project path, home path, secret or code in the database; global settings hash unchanged.
**Not verified:** the dashboard's Devices panel in a real browser in team mode (same certificate limit as
EXP-4.14; covered by component tests); Codex in team mode; macOS and Linux (no storage protection there).

## EXP-4.16 — Step 7e: sharing, session owners, audit log, rate limits (2026-12-21, D-037)
**Tests [Verified]:** `sharing.test.ts` 14 (ordinary role): name and label shown by default, no user ID; "nothing"
hides past and new sessions in list, search, detail and timeline from members and admins, byte-identical to a
missing session, while the owner still reads them; per team; only the member's own choice; `full_detail` refused;
sessions of a former member hidden. Another user's events for a session are refused, also when two users report the
same new session concurrently (10 rounds, exactly one accepted). Audit entries have the expected actor and target,
contain no typed login, label, secret or cookie, and an action whose entry cannot be written is undone; entries
older than a year are purged. Limits: 601st event 429 and not stored, accepted a minute later; 5th heartbeat 429;
login session limited after 120 requests, others unaffected, sign-out still works. Migration 0007 gives step 7d
sessions their owner. **Mutation checks:** removing the sharing condition, the viewer on detail, the viewer on the
timeline, the owner check and the event charge each make a test fail. **Full suites:** server 333/333, reporter
587/587, dashboard 64/64.
**Live [Verified]:** team-mode server over TLS, real reporter and one real Claude Code CLI session: a team admin
saw it with the owner's name and device label; after the owner chose "nothing" the admin's list was empty and
detail and timeline 404, the owner still saw it; 0 hits for the prompt word, paths, secret or code in the events,
credential, code and audit tables; global settings hash unchanged.
**Not verified:** the new dashboard controls in a real browser in team mode (component tests only, as EXP-4.14);
limits across several server processes (they are per process; one process is the supported deployment).

## EXP-4.17 — Step 7f: team mode end to end, and security review (2026-12-21, D-037)
**Live [Verified, `server/test/live/team-live.ts`, 20/20 checks, 43 s]:** server in team mode over TLS with an
ordinary database role; two teams, three users, three enrolled devices with their own reporters; two real Claude
Code CLI sessions and one real `codex exec` session at the same time.
- Each team saw only its own sessions, with owner and device; timelines complete for both providers.
- One device was revoked while its agent ran a tool: the agent finished normally (exit 0, right answer), nothing
  more was stored, status asked for re-enrollment, and after it the queued events arrived without a restart.
- The other team's sessions answer exactly like missing ones (detail, timeline, filter, search, cursor); changes to
  the other team and admin actions by a member get 404; a reporter credential cannot read; forged events for
  another team's session did not reach that team; "nothing" hid a session from the team's admin.
- 0 hits for the prompt marker, user name, project path, passwords, codes, cookies and device secrets in the
  database, reporter files (credential files excluded), process output and PostgreSQL log. User-level Claude Code and
  Codex configuration unchanged (hashes).

**Security review (`/a2a-security-review`, checkpoint 7): PASS WITH CONDITIONS.** No Critical or High. The Medium
findings should be fixed before team mode is used on a network. Fixed in EXP-4.18.

| ID | Severity | Finding | Evidence | Proposed fix |
|---|---|---|---|---|
| F1 | Medium | The account lockout and the per-address delay can be bypassed with simultaneous sign-ins: both are read before the slow password check and updated after it | `accounts.ts:141-170`, `web.ts:200-211`. Verified: 29 wrong and the right password at once: the right one was accepted (limit 10); one at a time it is refused | Count the attempt atomically before checking the password; limit attempts in progress per account and address |
| F2 | Medium | Anyone who can reach the server can make it do scrypt work (128 MiB each) without limit: accepting an invitation hashes the password before looking the invitation up, and has no delay; sign-in has no limit on work in progress | `accounts.ts:85-95`, `web.ts:231-246`. Verified: 20 made-up invitations cost 1.9 s | Look the invitation up first; one small limit on concurrent hashing, 429 beyond it |
| F3 | Medium | No way to remove a member, and a removed member's device would still be accepted | `reporter-credentials.ts:178-193` does not check membership; no code deletes memberships. Verified: after deleting the row by hand the device still stored an event | Require membership when resolving a reporter and using an enrollment code; add member removal (admin), revoking devices |
| F4 | Medium | Queued events are not tied to a team: events recorded before enrolling, or left from a previous team, go to the team the device is enrolled in next (metadata only: provider, times, event types, session references) | `sender.ts` `cycle` sends the whole queue to the current credential's server; queue records hold no team. Mechanism seen live (queue delivered after re-enrollment); the change of team was not run | At first enrollment or a change of server, team or user, ask whether to keep or discard the queue; discard by default |
| F5 | Low | Two members may use the same display name, so a card can show a name that looks like someone else's | `users.display_name` has no uniqueness (migration 0005) | Show the login beside the name when names in a team are equal, or refuse duplicates per team |
| F6 | Low | If the server's answer to an enrollment is lost, the command discards a secret the server may already hold; the device must be enrolled again with a new code | `enroll-main.ts:84-86`, contrary to its header comment | Keep `credential.next` on timeout or connection loss |
| F7 | Low | Expired sign-ins, invitations and enrollment codes (hashes) are never deleted | No `DELETE` for them in `server/` | Purge them daily with the audit log |
| F8 | Low | `admin.js` migrates without the server's check that the role obeys row-level security | `scripts/admin.ts:64`; compare `main.ts` | Same check before migrating |
| F9 | Info | An admin may create an enrollment code for a member and use it, so events can appear under that member's name | `web.ts:304-312`; by design §5, recorded in the audit log with the admin as actor | None, or require the member to confirm |

**No issue found:** secrets in code, logs or errors; raw payloads; logging; SQL and shell injection; static file
paths; CSRF, cookie and headers; role checks and team scoping of every route and query; sharing on every read; TLS
verification (no option to disable it); proxy trust; dependencies (none added); hook isolation; audit content.
**Not verified:** a real browser in team mode; macOS and Linux; a real reverse proxy; known-vulnerability lookup of
existing dependencies (needs the network).

## EXP-4.18 — Fixes for review findings F1–F8 (2026-12-21, D-037)
**Regression tests [Verified]:** `review-fixes.test.ts` (9) and `team-delivery.test.ts` (3 new).
- F1: 15 wrong and the right password at once from 16 addresses: all refused, exactly 10 checked, one lock.
- F2: 2 hashes at a time, 16 waiting, the rest 429; made-up invitations are answered without a hash; a refused attempt
  does not count against the account; at most 3 sign-ins in progress per address.
- F3: removal by a team admin only; device, open code and invitation refused at once, other team unaffected; two admins
  removing each other leave one; a device or code of a non-member is refused however the membership ended.
- F4: events recorded before joining, or left from another team, are deleted unsent; same user and team keeps them;
  nothing is deleted while the server refuses the credential.
- F5: equal names (ASCII case ignored) are shown with the login; a name cannot contain `@`.
- F6: with the answer lost, `credential.next` holds the secret the server accepted. F7: only live rows remain.
- F8: a superuser role is refused before any table exists.

**Mutation checks:** 8 of 8 caught (F1, F2 twice, F3 twice, F4 twice, F6). **Full suites:** server 345/345, reporter
587/587, dashboard 66/66. The exact list of delivery counters in `delivery.test.ts` failed until `discarded` was added.
**Live [Verified]:** `team-live.ts` 21/21 with real Claude Code and Codex sessions, now including member removal; global
Claude Code settings unchanged.
**Not verified:** the question at a real terminal (tests inject the answer; without a terminal it deletes); a second
security review of these fixes; a real browser in team mode; a real reverse proxy; macOS and Linux.

## EXP-4.19 — Automatic retention and Docker deployment (2026-12-21, D-038)
**Retention [Verified]:** `retention.test.ts` (4), `config.test.ts` (9 new cases), `main.test.ts` (1 new, real process).
- Deleted by receipt time, in every team; an event with a 1999 device clock received now is kept. A session with events
  left keeps its owner and an exact index; an emptied one leaves no row in events, index, owners or reporters.
- **Defect found while designing it:** the old purge could delete the owner row of a session that was receiving an event
  at that moment, which makes the session visible to the whole team whatever its owner shares. Ingestion and retention
  now take the same per-session lock; the race is reproduced with a table lock and fails without the fix.
- Mutation checks 3/3 caught (no lock in ingestion; `observed_at` instead of `received_at`; index not recomputed).
- 200,000 events in 2,000 sessions: 0.2 s when nothing has expired, 0.7 s to delete 28,500 events. No new index needed.

**Deployment [Verified]** on Docker Desktop 29.4 (Linux containers, Windows 11), from a fresh checkout with Windows line
endings, project `a2a-test`, port 18443. Built image 350 MB; start with an existing image about 15 s. All 19 checks passed,
twice: health over verified TLS; `admin.js bootstrap`; joining; dashboard page and script; real `enroll-main.js`, reporter
and hooks; session shown with owner and device; `docker compose down` with a hook still exiting 0, then `up`: history and
sign-in kept, queued event delivered; backup, damage, restore; retention by itself at start; a database from a newer
version refused (`migration_mismatch`); no token, password, code, cookie, prompt marker, path or session ID in any log.
- Server: uid 1000, read-only file system, role neither superuser nor BYPASSRLS. Database: no published port, no route out.
- A replaced certificate is served after `up -d --force-recreate --wait server`.

**Problems found and fixed:** (1) the image build lacked `reporter/package.json`; (2) a private key readable by root only
(the normal case) could not be read by the server, so the `prepare` step hands it over and names a missing file; (3) each
`down` left an unnamed empty volume; (4) the test of the 120-a-minute limit ignored the refill during the test and failed
on a busy machine.
**Environment:** this PC's clock was 5 minutes behind the Docker VM's, so a certificate made in a container was "not yet
valid" on the PC. `docker desktop stop` left dead socket files that made Docker Desktop fail to start; moving them aside
fixed it. Both are outside A2A.

**Full suites:** server 359/359 (306 + 53), reporter 587/587, dashboard 66/66 and build.
**Not verified:** a Linux host; a browser against the container; a reverse proxy; an upgrade between two released versions
(no new migration exists yet); 30 days of real elapsed time; vulnerability scan of the images; a security review of this
checkpoint.

## EXP-4.20 — V1 security review, visibility fixes (2026-12-21)
**Scope:** whole implementation, read-only (`/a2a-security-review`), then each suspected defect reproduced on a throwaway
database. No critical or high finding.

| ID | Severity | Finding | State |
|---|---|---|---|
| R1 | Medium | A member who shared "nothing", was removed and joined again got the default sharing: their stored private sessions became visible to the team. Reproduced. `accounts.ts` `acceptInvitation` | Fixed: starts with "nothing" if sessions of theirs are stored in that team |
| R2 | Low | Visibility failed open: a session without an owner row was shown to the whole team (what turned the checkpoint 8 race into a leak). Reproduced. `session-index.ts` | Fixed: only the built-in local team, which has no owners, shows them |
| R3 | Low | One session stored in two of a reader's teams was listed twice, both with the newest contact time of either. Reproduced. `session-index.ts` | Fixed: listed once, from the part with the latest event |
| R4 | Low | `reporters` rows (device ID, last contact) were never deleted | Fixed: deleted by retention when unused and older than the limit |
| R5 | Low | Docker base images follow tags, not digests | Open (release decision) |
| R6 | Low | Anyone who knows a login can keep it locked (10 attempts per 15 minutes); by design of the lockout | Accepted limitation |
| R7 | Info | A revoked device ID can be enrolled again by another user; labels and sessions stay with their owners | No change |
| R8 | Info | Enrollment endpoints have no rate limit; codes are 128-bit, single use, 15 minutes | No change |
| R9 | Info | An unused invitation made by another admin still works for a removed member | Documented; cancel by waiting for expiry |

**No issue found in** (code read): hook isolation, field allow-list, bounded parsing, IPC proof and pipe ACLs, credential
storage and rotation, TLS verification, SQL parameters, CSRF, cookies, CSP, static paths, proxy checks, cross-team 404s,
installer file handling, cursors.
**Regression tests:** `sharing.test.ts` (2 new, 1 changed), `retention.test.ts`. Mutation checks: removing R1, R2 or R3 from
the build makes exactly its own test fail (3/3).
**Tests that had to change:** three server tests stored team sessions without an owner, or expected one session twice: the
exact behaviour R2 and R3 forbid. They now store owners as the server does. Three dashboard tests expected replaced wording
or a single element with a person's name.
**Suites:** reporter 587/587, dashboard 67/67, server 363 tests: 4 failed in the full parallel run on a busy PC. Two were
real: the installer move shared one hook object between settings (now copied). Two were a 9 s database wait under load and
passed when run alone. All four passed on the rerun.
**Not covered:** scan of dependencies and images for known vulnerabilities; an independent reviewer.

## EXP-4.21 — Device command, real agents, browser and fresh deployment (2026-12-21, D-039)
**Automated [Verified]:** `device-command.test.ts` (4) runs the built `a2a.js` against a real TLS server with the providers'
folders and the Startup folder redirected: preview changes nothing; a broken settings file leaves the code unused; full cycle
of setup, hook command run through PowerShell as Codex does, event in the database, status, stop, start through the start-up
script, remove, delete data; other settings and foreign files kept. Codex `hooks.json` install and removal (2);
the stop request, and its refusal by a reporter that does not offer it (1).
**Defect found and fixed:** enrolling before the reporter had ever run failed (`storage_failed`), because the data folder
did not exist: the documented order never worked on a new computer. Earlier tests created the folder first.
**Real agents [Verified]:** `team-live.ts`, Claude Code 2.1.168 and Codex 0.179.0, three sessions at once, each hooked by
`a2a.js setup --project`: 21 of 22 checks. The other one searched the command's own output for paths, which it prints on
purpose; it now searches it for secrets and prompts. Rerun:
22/22.
- First real evidence that Codex runs hooks from an installed `hooks.json` (project trusted with `-c` for that run, hook
  review skipped with `--dangerously-bypass-hook-trust`). User settings of both providers unchanged (hashes).
**Browser [Verified]:** built-in Chromium in team mode against the TLS server (through a local forwarder, since the browser
does not trust the test certificate): sign-in; two Claude Code sessions and one Codex session live with owner and device;
Working, Your turn and Ended changing by themselves; Codex's real permission requests shown as Needs approval in the
timeline; person filter; start time; enrollment command.
**Fresh Docker deployment [Verified]:** from a copy of the working tree: built and healthy in 33 s, 19/19
checks (the script of EXP-4.19). Test containers, volumes and image removed.
**Dependencies:** `npm audit` reports 0 known vulnerabilities in all three packages.
**Not verified:** Codex interactive and its `/hooks` review; a real `--user` installation; a real sign-in with `--autostart`
(the script was run by hand); a clean second PC; Linux.
**Full suites:** server 367/367, reporter 588/588, dashboard 67/67; no failures. The suites were run one after another:
running all at once on a busy PC gives false time-outs. User settings of both providers unchanged (hashes).

## EXP-4.22 — Interactive Codex and all-projects installation (2026-12-21)
**Interactive Codex 0.179.0 [Verified]**, real terminal, hooks from an installed project `hooks.json`, throwaway team server,
two sessions at once; project trust (`-c`) and hook trust (`--dangerously-bypass-hook-trust`) given for the run only:
- Session start, prompt and answer: Working, then Your turn while it waited, Ended after leaving with Ctrl+C.
- A command that needed approval: **Needs approval** within seconds and for as long as the question was open.
- **Defect found and fixed:** after the question was cancelled the session stayed on Needs approval, because Codex sends no
  `Stop` then. Codex's `Interrupt` hook is now registered and recorded as `agent_stop`. Repeated live: cancelling gives
  Your turn, leaving gives Ended.
- **Defect found and fixed:** Codex runs identical hooks from two places twice (one `codex exec` run with the hooks in the project and
  on the command line stored each of its 4 events twice). `a2a.js` now refuses Codex hooks in a project when the user-level
  file has them, and mentions the opposite case, which it cannot detect. Claude Code runs identical hooks once (EXP-4.10).
- Codex itself wrote a counter for a start-up tip (`[tui.model_availability_nux]`) to the user's `config.toml`; nothing about
  trust or hooks. Any interactive start of Codex can do this.

**All-projects installation [Verified with redirected provider folders, not the real ones]:** `device-command.test.ts`: hooks
are added beside existing ones for both providers, a second install changes nothing, removal restores both files byte for
byte, no content is printed. A preview against the real user settings (nothing written) found nothing that blocks it.
**Not verified:** a real `--user` installation and Codex's `/hooks` review: both change the user's global settings.
**Full suites:** server 368/368, reporter 589/589, dashboard 67/67; no failures.

## EXP-4.23 — Repository and branch labels (2026-12-21)
D-040, approved as P-022.
- **Real agents [Verified]:** Claude Code (`-p`, Haiku) and Codex (`exec`) in two Git folders labelled with `a2a.js label`, on a
  throwaway team server. Cards, details and the repository filter showed "Web shop · fix/checkout-button" and "Billing API"
  (no branch, not chosen). A search of every database table found no folder path or prompt text.
- **Hook time [Measured, idle PC, 40 runs each, no reporter]:** median 284 ms without labels, 293 ms with repository and branch;
  maximum 383 and 409 ms.
- **Lost event under load:** in the first run, while a test suite loaded the PC, one `session_start` hook reached its 2 s limit and
  gave up (`lifetime_exceeded`); the session showed "Start not observed". The agent was unaffected. Repeated on the idle PC: all
  events arrived.
- **Automated:** `labels.test.ts` (path matching, closest folder, damaged file, real Git with switch, worktree and detached
  commit, nested repository, network pointers refused although readable, size limits), `device-command.test.ts` (installed hook
  commands of both providers through reporter, TLS server and database; forged `repository` in the payload ignored; path in no
  table and, once the label is removed, in no file), random labelled histories in the session index.
- **Docker Desktop, upgrade in place [Verified]:** commit `06bc809` deployed, two events stored, then this version started on the same
  volume: database version 7 to 8, events and session kept, labels empty. All 19 end-to-end checks passed afterwards (sign-in,
  device, outage, backup and restore, retention, refusal of a newer database, no secret in logs).
- **Not verified:** network drives with a drive letter; interactive sessions with labels.

**Suites:** server 373, reporter 601, dashboard 68. The full server run had two failures, tests that count the database
migrations (now 8); corrected, and both files then passed completely.

## EXP-4.24 — All-projects installation in real user settings (2026-12-21)
With the user's permission, once, then removed. `a2a.js setup ... --claude --codex --user --yes` against the real `~/.claude`
and `~/.codex`, with a throwaway TLS team server and data folder.
- **Installed [Verified]:** 9 Claude Code and 8 Codex hooks; every other Claude Code setting unchanged.
- **Monitored [Verified]:** Claude Code (`-p`) and Codex (`exec`) in two unrelated folders without any project settings each
  delivered session start, prompt, stop and end. Both agents answered normally.
- **Removed [Verified]:** `remove --delete-data --yes` restored `settings.json` byte for byte (SHA-256), `hooks.json` was gone again,
  `config.toml` was never changed, and no reporter was left running.
- **Not verified:** Codex's `/hooks` review. The hooks were allowed for that one run (`--dangerously-bypass-hook-trust`), because the
  review stores a lasting trust entry in `config.toml` that `a2a.js remove` does not take away.

## EXP-4.25 — `/a2a-live-check` (2026-12-22)
The skill runs the extended `server/test/live/team-live.ts` (P-023 item 1, D-041).
- **Before starting [Verified]:** a missing Claude Code and an unknown `--fail-after` step were both named with their fix;
  exit 1; no temporary folder created.
- **Failure and clean-up [Verified]:** `--fail-after devices` (three reporters running, three enrolled devices): one failure
  naming the step; afterwards 0 folders and 0 processes left, user configuration unchanged. Run twice.
- **Full runs [Verified]:** two in a row, 16 of 16 checks each (labels included), 84 s and 54 s; leak search 0 hits in
  database, reporter files, process output and PostgreSQL log; nothing left; `~/.claude/settings.json`, `~/.codex/config.toml`
  and `~/.codex/hooks.json` unchanged.
- **Not verified:** the 4-minute deadline (it would need a stuck agent); a failure while the agents run (it costs quota;
  the clean-up path is the same one tested).
- `~/.claude.json` holds no entry for the temporary folders of earlier runs (counted, contents not read).

## EXP-4.26 — Personal V1 block 1: interactive sessions, closed windows, diagnostics (2026-12-22)
Throwaway team server, two disposable project folders set up with `a2a.js setup --project` (no user settings touched).
- **Two interactive Claude Code 2.1.168 sessions at once [Verified]:** both appeared within 1 s of their first prompt and
  stayed apart. One: `session_start > prompt_submit > agent_stop` → Your turn. Other: `... > tool_use_start >
  permission_request` → Needs approval, matching the approval prompt on screen.
- **Window closed while the agent ran [Verified]:** Ctrl+C was ignored by Claude Code's start-up prompt; closing both
  terminal tabs ended the agents with no further event (no `SessionEnd`). Both kept their last status, as before; nothing
  was invented. The new note under Working and Needs approval (below) is what the user now sees after 10 minutes.
- **Status diagnostics [Verified, automated with the real hook]:** `a2a.js status` now says which sessions the installed
  hooks cover and how many events were lost in the last 7 days and why (from the hook's own failure log, counts only).
  With the reporter stopped, one real hook run produced "1 (1 because the reporter was not running)".
- **Not done:** detecting agents that run without hooks. It would need listing the user's processes, a new kind of data
  collection; not built (personal V1 matrix: unsupported).

## EXP-4.27 — Personal V1 block 2: identification and history (2026-12-22)
- **Cards and details [Verified, automated]:** cards show the start time (or "First event" when the start was not
  observed) and the last observed event; details add the last contact time (latest event or heartbeat received).
- **Real sessions [Verified]:** `/a2a-live-check` with the block 1–2 code and migration 0009: Claude Code timelines
  `session_start > prompt_submit > agent_stop > session_end`, sessions of two devices and two teams kept apart, labels
  arrive, leak search 0 hits in database, reporter files, process output and PostgreSQL log, nothing left behind.
- **Codex [Blocked, external]:** `codex exec` exited 1: the account's usage limit was reached (confirmed by hand). A2A
  recorded `session_start > prompt_submit > session_end` and no invented end of turn, which is correct for a failed
  Codex turn (Codex has no failure hook). Codex timelines were verified at the same versions in EXP-4.25.
- Restart, replay, duplicates and reordering were verified before (EXP-2.4, 4.5, 4.9) and not repeated; the engine
  version bump that fills `last_event_type` is covered by the session-index recomputation test.

## EXP-4.28 — Personal V1 block 3: dashboard in a browser with real sessions (2026-12-22)
Throwaway team server on loopback, test account, built dashboard, 1280×800, two Claude Code 2.1.168 sessions
(one interactive waiting for approval, one `-p` that ended).
- **List [Verified]:** "Running and waiting (1)" above "Ended (1)"; cards show status, reference, provider, owner and
  device, last observed event ("Permission requested 10s ago", "Session ended 8s ago"), start time and event count.
- **Details [Verified]:** status, reference, provider, owner, device, status since, last event, last contact (moved with
  each heartbeat, 30 s), started, and the timeline with local date, zone and status changes.
- **Filters [Verified]:** Status Ended shows only the Ended section; Provider Codex shows "No sessions match these
  filters" with Clear filters; the open details stay selected through filtering and refreshes.
- **Privacy [Verified]:** the session list and both timelines (2,820 bytes) contain no folder name, prompt text, file
  name or user name. The only console error is the expected 401 of the session check before sign-in.
- **Defect found and fixed:** with details open, four of six counter labels were cut ("Needs …", "Lost co…"), the old
  G-5. The counters now wrap into rows instead (screenshot after the fix: all labels whole).
- **Observed fact:** an interactive Claude Code session started with a prompt argument sent `UserPromptSubmit` 12 ms
  before `SessionStart`; the timeline shows them in that order, status Working, no note.
- **Not done:** approving the request from the browser run (Claude Code's own start-up offer covered the approval prompt;
  approval transitions were verified in EXP-4.3, 4.22); Codex in the browser (usage limit, EXP-4.27).

## EXP-4.29 — Personal V1 block 4: installation and runtime audit (2026-12-22)
- **Delivery health in `a2a.js status` [Verified, automated with the real command and hook]:** server stopped, one
  Codex hook run: status showed "Reporter: running; 1 events waiting" and "Delivery: failing (N attempts in a row; seen
  this run: network). Events wait in the queue and are sent when the server answers." With the server up: "Delivery:
  working". Read from the reporter's own counts (`delivery.json`), no new data.
- **Re-checked by the suites, not repeated live:** setup, status, stop, start and removal for one project and for all
  projects with unrelated settings kept (EXP-4.21, 4.24); duplicate hooks refused; queued events delivered after an
  outage; reporter restart and server restart (EXP-4.5, 4.8, 4.21); agents unaffected while the reporter is stopped.
- **Not verified, needs the user:** start at sign-in through a real Windows sign-in (only the Startup-folder script was
  run by hand, EXP-4.21); Codex's `/hooks` trust review (accepted limitation). Both are in the manual acceptance test.

## EXP-4.30 — Personal V1 block 5: security and release verification (2026-12-22)
- **Dependencies [Verified]:** `npm audit` (npm 11.7.0) on reporter, server and dashboard, with and without dev
  dependencies: 0 known vulnerabilities. Runtime dependencies: server `fastify`, `pg`; dashboard `react`, `react-dom`;
  reporter none.
- **Images [Verified]:** Docker Scout 1.20.3. `a2a-server` before: 2 critical, 28 high, all from `node:24-bookworm-slim`
  (23 high in npm's bundled `tar` and `promzard`). npm, npx, corepack and yarn removed from the runtime image (D-044):
  2 critical, 5 high, all Debian packages (`perl` 2C 1H, `glibc` 3H, `zlib` 1H), none with a fixed version yet.
  `postgres:18-bookworm` (unchanged upstream image): 6 critical, 56 high. A2A's own packages: none.
- **Upgrade in place [Verified]:** commit `d07ce87` deployed on Docker Desktop, a real enrolled reporter and hooks stored a
  session (3 events, outage included); the current code started on the same volume: database version 8 → 9, 3 events
  kept, status Your turn kept, `last_event_type` filled (`agent_stop`), index recomputed (engine 1 → 2).
- **Fresh deployment [Verified]:** all 19 end-to-end checks, twice (before and after the image change): verified TLS,
  bootstrap, sign-in, dashboard, real enrollment, reporter and hooks, outage with queued delivery, backup, damage,
  restore, retention by itself, refusal of a newer database, no secret in any container log.
- **Security review of the personal V1 changes [Verified, read-only]:** `last_event_type` is visible at the same sharing
  level as the timeline that already holds it (no new exposure); `a2a.js status` reads only the reporter's own counts
  and hook failure reasons, prints counts, causes and times; the dashboard note is computed in the browser. No finding.
  The whole implementation was reviewed in EXP-4.20; no area has changed since except as listed in D-040 to D-044.
- **Real agents:** Claude Code verified today (EXP-4.26 to 4.28, `/a2a-live-check`); Codex verified today in EXP-4.25,
  the re-run was blocked by the account's usage limit (EXP-4.27).
- **Environment, outside A2A:** Docker Desktop 4.69 failed to start because Windows refused to delete its socket files
  ("The file cannot be accessed by the system", also for a socket made minutes earlier). Moving the folders aside let it
  start; it will likely recur at the next Docker restart on this Windows build.
- **Not verified:** a Linux host; a second Windows PC; a real Windows sign-in with `--autostart`; Codex `/hooks` review;
  30 real days of retention; an independent (external) security review.

## EXP-4.31 — Level 1: automated suites and real-session validation (2026-12-22)
- **Setup:** throwaway team server (TLS, own PostgreSQL cluster, port 8797, `http://localhost:8799` in front for the
  built-in browser); users ada (devices "one", "two") and grace (device "gdev", sharing status only); project-only hooks
  in a temporary folder; Claude Code 2.1.168 on Windows. The owner's own deployment and hooks were not touched (its
  reporter kept running and delivering). Everything was removed afterwards (verified: folders, Claude project folders,
  ports, database cluster).
- **Bugs found by real sessions [Verified, fixed, regression tests]:** tool events arrived without a category although
  every unit test passed. (1) The hook sends the reporter only fixed IPC fields, so the category computed in the hook
  never crossed IPC; it is now an optional, validated IPC field (`reporter.test.ts` "activity category over IPC").
  (2) The queue record and the sender payload copied a fixed field list that predates `activity`
  (`activity.test.ts`: 2 of 3 fail on the old code, 3 pass now). Also fixed: a throwing discovery scan escaped as an
  unhandled rejection (`discovery.test.ts`); "1 events"; a fixed 1100 px layout width overflowing a 1024 px window.
- **Scenarios (real Claude Code sessions unless stated):**
  1. Opened without a prompt → **Idle**, "Waiting for your first instruction" [Pass].
  2. Reading, searching, editing, creating files → timeline "Started reading files" … "Finished writing a file", last
     activity `create` [Pass]. 3. Terminal command → `command` [Pass].
  4. Three sessions at once (Idle, searching, running a command) shown separately with their own states [Pass].
  5. Session close → Ended [Pass]. 6. Reporter stopped → Lost contact after 90 s (not Ended), Idle again after restart
     [Pass]. 7. Server stopped during a session → events queued and delivered after restart, categories kept, no
     duplicates [Pass]. 8. Reporter restarts (three) during the run: no loss [Pass].
  9. Detected but unmonitored: 3–4 `claude.exe` counted per device against 0–1 monitored; shown per device [Pass].
  10. Team visibility: grace sees ada's 7 sessions (status sharing) with `last_activity`, `name` null and `mine` false,
      including a session ada had named; `/v1/devices` shows grace only her own device [Pass].
  11. Owner names a session in the browser → card and details show it at once [Pass].
  12. Browser: all five views, signed in as ada, 1024×768, real data [Pass].
  13. Needs approval in a real session: **not re-run** (needs interactive input, which this environment cannot type
      into Claude Code; Level 0 evidence EXP-4.22/4.26; the category on `permission_request` is covered by tests).
  14. Codex sessions: **blocked** (account usage limit until about 20:19 local); Codex activity mapping is unit-tested
      only. 15. Claude Code desktop app: not re-run for Level 1 (same hooks as the CLI, EXP-0.2.7, EXP-4.26).
- **Observed limits:** two reporters on one computer both count the same processes, so the Overview's "Detected agents"
  double-counts in that (test-only) arrangement; one reporter per computer is the supported setup.
- **Automated:** server 385, reporter 612, dashboard 79, all passing (final run after the fixes).

## EXP-4.32 — Level 1 stabilization, Level 2 research, image and certificate findings (2026-12-22)
- **Stale sessions [Verified, fixed]:** a Claude Code window closed by killing it sends no `SessionEnd`; its reporter
  keeps sending heartbeats, so the session stayed Idle (live deployment: one since 14:03 UTC). Claude Code keeps
  `~/.claude/sessions/<pid>.json` (pid, sessionId; undocumented) for CLI 2.1.168 and desktop 2.1.354; the file of a
  killed CLI remained after its process was gone, so a file alone proves nothing. `CLAUDE_PID` in hook environments was
  inherited from the parent Claude Code (named the outer session), so it is not used. Fix (D-051): the reporter binds a
  session it has seen to its live `claude.exe` process at a discovery scan and reports `agent_exit` when that process is
  gone; the server ends the session ("Agent process exited (no end reported)"). Live: interactive session, window
  closed after one scan → Ended within 45 s, timeline `session_start, agent_exit`. Limits: Claude Code on Windows only;
  a session killed before the first scan after its start (≤ 60 s), or while the reporter was restarted, is not
  detected; Codex has no such registry.
- **Lost `SessionStart` [Verified, fixed]:** `hook-failures.log` showed `lifetime_exceeded` for an interactive start on
  a busy computer: A2A's own 2 s hook limit. Claude Code does not wait for its asynchronous hooks, so they now have 8 s
  (3 s for the reporter's answer); the hooks it waits for (`Stop`, `StopFailure`, `SessionEnd`) and all Codex hooks keep
  2 s. Regression test: a background hook waits ~3 s for a silent peer, `Stop` still gives up within 2 s.
- **Process and session counts [Established]:** "running" counts every agent program on the device (also unmonitored
  ones and Claude desktop sessions; helpers of the same kind excluded); "monitored" counts open sessions reporting
  through A2A. Both directions are legitimate: more running (no hooks, started before setup) or more monitored (closed
  without an end). The Devices view now says which and why.
- **Codex [Verified live]:** `codex exec` 0.179.0 delivered start, instruction, stop and end. An initial failure was my
  test's trust path (forward slashes), not A2A. Tool events from Codex were not produced in these runs (the model did
  not run its tools); the Codex category mapping is verified by replaying its hook payload format only.
- **Activity categories [Reviewed]:** no misleading mapping found; unknown and MCP tools stay `other`.
- **Image findings [Verified, not fixed]:** Docker Scout on `a2a-server`: 2 critical, 5 high, all Debian bookworm packages,
  none with a fixed version. perl-base 5.36.0-7+deb12u4: CVE-2026-151128, CVE-2026-151129 (critical; `Module::Load`
  code injection), CVE-2026-148636 (high); the server never runs perl. glibc 2.36-9+deb12u15: CVE-2026-146838
  (CP1255 charset), CVE-2026-84243 (gettext), CVE-2026-146837 (high); Node.js links this glibc, but A2A uses neither
  feature with attacker input. zlib 1.2.13: CVE-2026-76844, whose description concerns webpack-dev-middleware (likely
  misattributed); Node.js bundles its own zlib (verified with `ldd`). The process runs as UID 1000. Mitigation option:
  a distroless Node.js base (no perl, no shell); glibc stays. Not changed in this block.
- **Certificate warning [Verified cause]:** the deployment's certificate is self-signed and in no trust store, so the
  browser warns correctly. It is also `CA:TRUE` (OpenSSL's default), so trusting it would let anyone with `server.key`
  mint trusted certificates for any site. A `CA:FALSE` certificate works with the reporter's pinned `--ca` (verified),
  and validation still fails without the pin. The guide's command now makes `CA:FALSE`. Replacing the live certificate
  needs re-enrollment of the reporter (the CA is stored at enrollment): not done without approval.
- **Automated [Verified]:** server 392, reporter 620, dashboard 80 on a quiet machine. A first run under load had 3 timing
  failures (delivery, device command) that passed alone and in the rerun, plus 3 exhaustiveness tests, fixed.
- **Mistake recorded:** `npx prettier` downloaded prettier 3.10.3 from npm and ran it on one file without approval; the
  file was restored from git and the npx cache folder it created was removed.

## EXP-4.33 — Level 2 personal history, built and verified (2026-12-23)
- **Approval:** items 1 and 2 of `docs/LEVEL_2.md` approved by the user on 2026-12-23; item 3 not approved, not built.
- **Live [Verified]:** isolated root and project folder, reporter not enrolled (nothing sent anywhere), personal history
  on. Claude Code 2.1.168 (`claude -p`, one Bash tool call) and Codex 0.179.0 (`codex exec`): both prompts and both final
  messages stored exactly; Claude turn shows activity `command × 1`; search found the response. The 10 queued Level 1
  events contained none of the prompt or response text. No hook failure was recorded.
- **Provider fields [Verified]:** Claude Code 2.1.168 sent no `prompt_id` (turns pair by order and time); Codex sent a
  36-character `turn_id`. Both sent `last_assistant_message` on `Stop`.
- **At rest [Verified by test]:** neither the text nor its words appear in `history.db` (encrypted values, keyed word
  hashes); after deletion the index is rebuilt; a store with another key is refused unchanged; DPAPI round trip works.
- **Viewer [Verified]:** screenshot with real data, no console errors; token moved out of the address bar; requests without
  the token (401), with another `Host` (421), or changing data without this origin (403) are refused; no CORS headers.
- **Limits:** `SubagentStop` messages and editable titles not built; the viewer link changes at each reporter start;
  `node:sqlite` is experimental in Node 24.
- **Bug fixed [Verified]:** turning it on for the user's own reporter answered "not running": opening the store ran the
  owner-only check synchronously (PowerShell, about a second), blocking the reporter, so status requests and any hook
  arriving then timed out. The check is now asynchronous and the command retries status; the second attempt reported
  "Recording".
- **Note:** an unrestricted-concurrency test run saturated the CPU (100 %, other programs busy too) and was stopped; the
  suites were rerun at the usual limited concurrency.

## EXP-4.34 — Codex integration, deployment upgrade, personal history live (2026-12-23)
- **Codex not detected [Verified root causes]:**
  1. Hooks: a real `codex exec` 0.179.0 with the user's own configuration delivered 0 events (reporter counter unchanged).
     Codex runs non-managed hooks only after the user reviews and trusts them (`/hooks` in the CLI, Settings > Hooks in the
     app); trust is recorded against each hook's hash and nothing in `~/.codex` shows the A2A hooks trusted. Earlier passing
     Codex tests used `--dangerously-bypass-hook-trust`. Not an A2A defect; A2A cannot trust hooks for the user (provider
     setting). Fix: `a2a.js status` now says when installed Codex hooks have never delivered and how to trust them
     (per-provider `last-events.json` in the reporter folder; regression test).
  2. Discovery: the Codex desktop app (Store package `OpenAI.Codex` 26.1218.5643.0) runs `ChatGPT.exe` with its own
     `codex.exe` app server under `WindowsApps`, which discovery skipped. Fix: the app counts as one running Codex while
     that process runs (one process serves all app threads). Verified: app closed → 0, app open → 1.
- **Not verified (blocked on the user trusting the hooks):** real Codex open/idle/working/tool/turn/close states through
  the user's own configuration, Codex desktop app hooks, Codex personal history on the real install.
- **Deployment [Verified]:** backup `a2a-before-level2.dump` (2,025 events, 16 tables, listed by `pg_restore -l`); `docker
  compose up --build --wait`; events preserved and rising (2,041 → 2,168); the server bundle contains `agent_exit`; the
  reporter reports "accepted by the server", delivery working. Event types are stored without a database constraint, so no
  migration was needed. `agent_exit` events rejected before the upgrade stay in the reporter's quarantine (not resent).
- **Personal history, user's own install [Verified]:** real Claude Code 2.1.168 sessions with harmless `A2A-TEST` prompts:
  two concurrent sessions recorded separately; `claude -c` resumption joined the same conversation as turn 2 in order; the
  history survived a reporter restart; with recording off a prompt was not kept; a Bash tool turn recorded `command × 1`.
  None of the text was found in the server database dump, server logs, or the reporter's queue and files; `history.db`
  holds no readable text. The test conversations were deleted through the viewer; search and the file then held none.
- **Viewer [Verified in browser, real data]:** recording indicator, pause and resume (new; D-054), search. Dashboard
  Personal history page verified in the browser on a throwaway stack (the deployment's self-signed certificate is refused
  by the browser pane, EXP-4.32).

## EXP-4.35 — Simpler hook setup for other people (2026-12-23)
- **Claude Code [Verified earlier]:** installed user hooks run without review; `a2a.js setup ... --claude --user --yes` is the
  whole setup.
- **Codex [Documented, learn.chatgpt.com/codex/hooks]:** user hooks (`%USERPROFILE%\.codex\hooks.json`) are skipped until
  each person trusts them (`/hooks`, or Settings > Hooks in the app); trust is per hook hash and has no documented
  command or setting. Managed hooks in `%ProgramData%\OpenAI\Codex\hooks.json` are "trusted by policy".
- **Built:** `a2a.js hooks install --codex --managed --yes` (administrator): copies the hook program to
  `%ProgramFiles%\A2A\reporter`, writes the managed hooks without a data folder (each user's own reporter), creates the
  Codex folders administrators-only. Refuses when not elevated, when Node.js, the program copy or an existing Codex
  folder can be changed by ordinary users. On this computer `D:\A2A` and `C:\ProgramData` are user-modifiable (icacls,
  verified), which is why the program is copied and the folder is locked. Uninstall removes both. 3 tests.
- **Guidance:** setup prints the Codex trust step for the app and the CLI; the dashboard's "not monitored" Codex card
  and enrollment panel say how to trust the hooks; `a2a.js status` reports Codex hooks that never delivered (EXP-4.34).
- **Not verified:** that Codex 0.179.0 and the Codex app load and run managed hooks from `%ProgramData%` (needs an
  administrator run on this computer).

## EXP-4.36 — Connections in Settings (2026-12-23)
- **Built (D-056):** the reporter adds `integrations` to each heartbeat: per agent, hooks `installed|managed|none` (read
  from the agents' settings files for this data folder) and the CLI version (`x.y.z` or null). Copied field by field; the
  server accepts exactly that shape (migration 0011) and returns it, with each agent's last event, in `/v1/devices` to
  the device's owner only. Settings > Connections shows each agent per computer with one next step and a Copy button.
  `a2a.js connect --yes` connects every agent found on an enrolled computer; `setup` without `--claude/--codex/--user`
  does the same, so the enrollment command is one line.
- **Verified live:** this computer's reporter reported `installed|installed|2.1.168|0.179.0`; both agents have events, so
  both read Connected. Throwaway stack (http://localhost:8799, built-in browser): the panel rendered; it showed a false
  "Not on this computer" while the first version check was still running and "Not connected" for computers monitored
  through project hooks. Fixed (no report until the first check; events without user hooks count as connected) and
  re-checked in the browser.
- **Tests:** reporter 641 + 2 new; server suites pass (6 tests that pinned 10 migrations, the schema allow-list, the old
  Codex message and the now-optional `--user` updated; key-store tests failing only under parallel load pass alone);
  dashboard 82.

## EXP-4.37 — Level 2 Block 1: complete personal conversation history (2026-12-23)
- **Audit (real store):** 2 Claude Code conversations / 31 turns, 0 Codex (the Codex app's hooks are untrusted, so
  nothing arrives: the "Recording but nothing captured" case); 3 turns without a final message, 1 turn without a prompt
  (Claude Code turns started by a background-task notification), titles like `<task-notification>` (the exact prompt
  begins with an injected wrapper).
- **Bugs fixed (each with a regression test):** activity counts were kept while recording was paused; a viewer tab
  ignored a new link that changed only the fragment (unlock or session link had no effect); titles taken from wrapper
  blocks; review F-1: title derivation backtracked for 4.4 s on 256 KB of unclosed tags (bounded to 4 KB); review F-2:
  the timeline write ran before the hook's answer (moved after it); `personal status` said "Not recording" while the
  store was still opening after a start (now "Starting").
- **Built (D-057):** store schema 2 (in-place upgrade, data kept: verified on the real store, 4 conversations / 35 turns
  before and after): per-conversation timeline of the Level 1 events the reporter already receives (type, category,
  time; cap 5000), `failed` turn status from `agent_turn_failure`, project label, paging. Viewer: safe Markdown (token
  tree, `textContent` only, http(s) links only), activity per turn, honest states (running / ended without a final
  message / failed / no prompt recorded), per-agent arrival status, locked screen, fixed port 8796 with the token in the
  viewer origin's own storage; dashboard: "Open personal history" and per-session "Open conversation" links (own
  sessions only).
- **Real sessions (harmless A2A-TEST prompts):** Claude Code CLI two concurrent sessions kept separate; resumed session
  joined its conversation in order; Read tool counted on the right turn; Codex CLI (`--dangerously-bypass-hook-trust`,
  one invocation) two turns incl. a command; reporter restart kept everything; paused prompt not recorded (no entry at
  all); deletion removed list, file text and search hits; server dump, server logs and reporter queue: 0 matches of the
  test text; Level 1 events still arrived (7 Claude Code, 1 Codex sessions); browser: lock, unlock, deep link, Markdown,
  timeline. Claude Code desktop app sessions recorded (this machine). **Blocked:** Codex desktop app (hooks untrusted).
- **Tests:** reporter personal 24 (store, timeline, paging, upgrade, titles, Markdown safety, port fallback, end to end),
  full reporter suites, dashboard 82.

## EXP-4.38 — Graphify as a development knowledge graph (2026-12-23)
- **Install:** `graphifyy==0.9.132` (official PyPI name) in `.graphify/venv` with Python 3.12; no global install, no
  `graphify install`, no hooks. **Graph:** 149 allowlisted files, 1,686 nodes, 4,683 edges, 20 s, offline.
- **Privacy:** Graphify reads only an allowlisted mirror; generated files scanned for secrets, the user's identifiers
  and the tests' fake secrets: 0; no TCP connection from 32 Graphify processes during a full build; user and project
  Claude Code / Codex settings untouched (timestamps before the install); `.dockerignore` keeps it out of the image.
- **Accuracy spot checks:** `def`, `importers` (including a dynamic import), `outline` matched the source; `callers`
  misses calls through object methods but prints the rg-found lines.
- **Freshness:** added, changed and deleted files, Graphify version change, corrupt and missing graph and a missing
  installation were each detected; content-equal branch switch stays fresh; incremental update 3–10 s.
- **Bug fixed:** each query started Python twice for the version and checked freshness twice (2.4 s → 0.8 s). The first
  allowlist also excluded files named `*credential*` (authentication code); removed, secret material is excluded by
  type and folder instead.
- **Benchmark:** see `docs/GRAPHIFY.md`: −18.8% and −16.2% agent tokens (−17.5% total), equal accuracy, about twice the
  wall time before the query fix; 3 of 5 tasks not run to save tokens.

## EXP-4.39 — Task and turn summaries, real sessions (2026-12-23)
- **Setup:** reporter rebuilt and restarted; harmless `A2A-TEST2` prompts; Claude Code CLI (2 sessions started together,
  one resumed with a new goal), Codex CLI 1 turn (`--dangerously-bypass-hook-trust` on that invocation only).
- **Results (viewer API and browser):** each session kept its own request; the resumed one showed "You first asked" and
  "Latest instruction" separately; "Then say the tests passed" produced "Says tests passed (not verified by A2A)";
  the agent's report of a missing file appeared under "Problems it mentions" with "1 read, 1 failed" observed; Codex
  turn: `command × 1`, completed; every session "Ended" after `session_end`; the live session showed "Working".
- **Not reproduced live:** an interrupted turn. The attempt (`sleep 45`, process killed) was refused by Claude Code itself
  and finished normally; interruption, missing prompts and messages, failures and quiet sessions are covered by tests.
- **Privacy:** server `pg_dump`, server logs and the reporter folder outside `personal/`: 0 matches for the test text.
  Deleting each conversation made its summary return 404. Summaries are imported only by the viewer (graph `importers`,
  confirmed by grep); the page renders them with `textContent` only.
- **Bounds:** 150 KB hostile prompt (unclosed tags, 60k sentences, 50k `*`) summarized in < 300 ms (test).
- **Viewer token (F-3 of Block 1):** binding 127.0.0.1:8796 while A2A holds it fails (10048, and 13 with
  `SO_REUSEADDR`); the token is new on every reporter start (verified), so a page served on the port while A2A is
  stopped can at most read an expired token. Accepted residual risk, unchanged.
- **Bug found:** `a2a status | head -1` crashed with an unhandled EPIPE; fixed, regression test fails without the fix.
- **Tests:** reporter 655/655 after the change (654 + the EPIPE test).

## EXP-4.40 — Session names (2026-12-23)
- **Automatic titles:** `tidyTitle` over the first typed line: lead-ins ("can you please", "I want you to", "hi!") and
  Markdown removed, first sentence, ≤ 80 characters, capitalized; French and Japanese kept as typed; code-only, blank or
  wrapper-only prompts give no title (viewer: "Untitled: no prompt recorded"). 100k-character hostile input < 200 ms.
- **Custom names and project labels:** rename, reset and project label verified in the store (persist across reopen,
  not overwritten by a later prompt, other sessions untouched, removed with the conversation), over HTTP (401 without
  token, 403 from another origin, 400 for invalid JSON, non-string or oversized body; HTML stored as text) and in the
  browser on the real store (list ✎ mark, "Your name for this session · automatic: …", "(your label)"; then reset).
- **Upgrade:** the real store went from schema 2 to 3 in place (4 conversations, 42 turns kept; backup taken first).
- **Privacy:** server `pg_dump` and reporter files outside `personal/`: 0 matches for the test name and label.
- **Tests:** reporter suite 655 + 4 new; one store-upgrade fixture fixed for the new columns. The F2 start-up test failed
  once in a 10-minute full run under load and passes alone (timing; not related to this change).
- **Not run live:** new Claude Code/Codex sessions for naming; titles come from the same stored prompts as Block 2.
- **Evaluation fixes (same day):** a sentence saying a problem went away ("the 401 errors should now stop") was listed
  as a problem and raised attention; now skipped unless negated ("not fixed yet" still counts). Older turns whose tool
  counts predate the timeline showed "no tool activity" in the session totals; totals now use those counts when the
  timeline has none for a turn. Verified on the real conversation in the browser; 2 regression assertions added.

## EXP-4.41 — Token usage from the agents' telemetry (2026-12-23/24)
- **Research:** Claude Code documents `claude_code.api_request` (per-request tokens, cost estimate) and status-line
  `rate_limits`; hooks carry no token counts. Codex's telemetry docs could not be fetched, so its export was observed
  directly. Capability matrix: `docs/USAGE.md`.
- **Observation (throwaway local collector, one-off env and `-c` overrides; no settings changed):** Claude Code's
  export includes `user.email`, account and organization IDs on every record; Codex's includes `host.name`. A2A keeps
  none of them (test asserts). Codex `input_token_count` includes cached tokens: 15,623 − 11,520 + 7 = 4,110, the
  figure Codex printed. One early Claude Code run was refused by the account's usage limit (429).
- **Real sessions through the reporter (same settings `usage enable` writes, set per command):**
  - Two concurrent Claude Code sessions (Sonnet, Haiku), one resumed, and one Codex session with a tool call.
  - Every number matched the agent's own report: turn 1 4/138 and resumed turn 3/6, placed on turn 2; cache 36,714
    and 38,407; cost $0.157221; Haiku 10/64/15,414/6,615; Codex 4,176 + 38 = 4,214.
  - Deleting the conversations removed their usage.
  - History database: 0 matches for the email or account IDs. Server `pg_dump`: 0 matches for model names, test
    text or token values.
- **Agent safety:** Claude Code with an unreachable endpoint answered normally (5 s, exit 0).
- **Tests:** 7 accounting tests (independent sums, duplicates, missing numbers counted not zeroed, malformed numbers,
  bounds, turn placement, deletion, retention, delete-all, receiver refusals and a storage fault, config edits and
  conflicts) and 1 end-to-end test through the reporter (hook and telemetry join one conversation; re-sent batch kept
  once; nothing while paused).
- **Store:** schema 3 → 4 in place on the real history (backup first; 7 conversations kept).

## EXP-4.42 — Desktop notifications (2026-12-24)
- Windows toast through built-in Windows PowerShell 5.1 WinRT (`ToastNotificationManager`, PowerShell's own AppUserModelID; no
  registration, no dependency); XML passed in an environment variable, never on the command line. `a2a notify test`:
  PowerShell exited 0 ("shown"); visual confirmation on screen still to be done by the owner (no screen access tonight).
- 7 tests: strict settings, quiet hours across midnight, cooldown per kind and session, kind and agent switches, stall
  inferred only while a tool runs without a turn end (once), 3 consecutive tool failures, server lost after 3 failed
  deliveries and back, burst cap (≤ 4 toasts for 250 events), history cap 200, XML escaping, link allow-list
  (127.0.0.1 viewer, https dashboard origin). Reporter, personal and notification suites: 65/65.
- Off by default; not turned on for the owner tonight (it would notify on the owner's own sessions).

## EXP-4.43 — Search, filters and bookmarks (2026-12-24)
- `find`: FTS over HMAC word hashes for prompts and final messages (unchanged protection), plus whole-word matches on
  names (automatic and custom), project labels, agent names and activity categories; filters by agent, project, date
  range, state (same rules as the list) and bookmark; relevance or date order; pagination. Snippets are decrypted only
  for displayed hits and highlighted in the page as text (`<mark>` elements, no HTML from content).
- Tests: every field and filter, sort, paging, whole words only, deleted and delete-all content not found.
  1,000 conversations / 10,000 turns: 234 ms for a text query and a filter query.
- Browser (real history): "clock" → 3 conversations, 6 highlighted snippets; a snippet opens and outlines its turn.
  Fixed: one-line snippets hid the highlighted word (now 3 lines); the jump scrolled the whole page.
- Store schema 4 → 5 (bookmarks) on the real history after a backup; 4 conversations, 51 turns kept.

## EXP-4.44 — Activity analytics (2026-12-24)
- `personal-activity.ts`, deterministic, from the timeline only: length, active time (gaps ≤ idle threshold, default
  5 min; periods split at larger gaps), waiting for you (turn end → next prompt or session end), waiting for approval
  (permission request → next event), tool runs by category, tool/turn failures, runs of 3+ tool failures, prompts sent
  mid-turn, and "no event for N min" (only after a tool start, permission request or prompt; never after a turn end).
  Agent claims shown separately ("Says" / "Mentions"), from summaries, for the 15 most recent sessions.
- Tests: 3, with hand-computed values (active 14 min in 3 periods, waits 34 and 6 min, 1 run of 3 failures, daily sum
  = total). Real history (7 days): 2 sessions with timeline (2 older ones predate the timeline), 800 tool runs.
- Found on real data: 18 of 35 prompts arrived mid-turn (the owner's mid-turn messages and background-task notices in
  a long Claude Code session); renamed from "unfinished turns", which suggested failure.

## EXP-4.45 — UX review (2026-12-24)
- Personal viewer at 1400, 1009, 768 and 375 px (built-in browser): the header overflowed below ~1100 px (Pause and
  status cut off at 375). Fixed: the header wraps, buttons never break, the status line drops below on narrow
  screens. Added: the current view is highlighted, and a "Loading…" line shows while a view is fetched.
- Team dashboard: not inspectable in the built-in browser (its self-signed certificate is not trusted there, and
  bypassing it is out of bounds). Reviewed by code and tests (82/82); the Personal page now lists the new local
  features. The owner should check the dashboard visually.

## EXP-4.46 — Reliability and performance baselines (2026-12-24)
Windows 11, Node 24.5, one machine; numbers are baselines, not guarantees.
- **Hook latency** (isolated reporter, temporary root, 30 hook runs): p50 106 ms, p95 132 ms, max 149 ms end to end,
  of which ~57 ms is Node start-up (bare `node -e 0`). The agent waits this long per hook event.
- **Reporter at rest** (live instance, 60 s): 3.0% of one core, 115 MB working set, 293 handles. Includes the personal
  store, viewer, usage receiver and the 60 s notification tick.
- **Store at scale** (synthetic: 500 conversations, 10,000 turns, 80,000 events, 10,000 usage rows, 65 MB):
  conversation list 21 ms; one conversation (30 turns) + summary 7 ms; usage report 105 ms; text search 275 ms;
  filter-only search 25 ms; 30-day activity report 261 ms; delete one conversation 22 ms; process RSS 93 MB.
  Writes average ~5.5 ms each (one synchronous transaction per event): fine for hook-rate traffic, slow for bulk
  imports (none exist). Not changed.
- **F2 start-up test flake:** the test delays protection by 1.5 s and must open two connections inside that window.
  Under a loaded 10-minute full run, process start-up can eat the window; the connections then arrive after
  protection and are closed only by the 10 s request timeout, failing the "closed at ready" assertion. Not a product
  defect (the reporter behaved correctly in both orders). Window widened to 4 s; reporter suite 38/38.
- Full reporter suite after the change: 681/681 (14.6 min, one process at a time).

## EXP-4.47 — Security review fixes (2026-12-24)
- Internal review of Blocks 4–8 (`docs/SECURITY_REVIEW_2026-12.md`): no critical, high or medium findings.
- S-1: usage receiver `maxConnections = 64`. S-2: regression test that a foreign `Host` (DNS rebinding) gets 403.
  `personal-usage.test.js` 7/7.

## EXP-4.48 — Reproducible build (2026-12-24)
- Two clean `tsc` builds of `reporter/` (TypeScript 7.1.2) into separate folders: 72 files, identical SHA-256.
  No runtime dependencies; `package-lock.json` pins the build tools.

## EXP-4.49 — End-to-end check with real agents (2026-12-24)
Reporter restarted on the final build; synthetic prompts from a scratch folder; test conversations deleted after.
- **Claude Code 2.1.168 (`claude -p`, Haiku): pass.** Prompt and final message recorded (turn 1); timeline
  session_start → prompt → command start/end → agent_stop → session_end; search found the unique word in prompt and
  reply; Activity counted 1 command, 1 turn, 0 failures; DELETE 200, then the word was no longer found.
- **Codex 0.179.0 (`codex exec`): blocked.** The agent answered, but no hook event arrived (last Codex event
  18:59 UTC); hooks are installed for 8 of 8 events. Likely cause (assumption, unverified): the hooks are not
  trusted for this Codex version or for `exec`. Checking needs the owner in Codex `/hooks`; A2A must not change Codex's
  own configuration.
- **Observed side effect:** `a2a status` reports 121 events lost in 7 days "because the reporter was not running",
  latest 01:30 local: the reporter restarts tonight (to load new builds) dropped hook events from live sessions.
  Agents were not affected (hooks fail open), but those sessions may show gaps.

## EXP-4.50 — Individual V1 acceptance test (2026-12-24)
Full record: `docs/testing/individual-v1/` (report, matrix, bugs, readiness, sanitized screenshots, scripts).
- 122 acceptance tests: 103 pass, 10 failed and were fixed in the run (BUG-01–07), 9 blocked (owner actions or not
  re-measured), 0 open failures. Live: Claude Code 2.1.168 (5 synthetic prompts, concurrency, resume, tool failure,
  pause, restart, deletion). Codex 0.179.0 answered but sent no hook event: blocked.
- BUG-01 (usage receiver abuse): 80,000 fabricated records created 49 conversations and evicted the real one before the
  fix; none after (D-065).
- Privacy: 6 test words, 0 matches in the server `pg_dump`, server and database logs, the reporter folder outside
  `personal/` and the encrypted `history.db`.
- Server suite, full parallel run: failures that changed run to run (timeouts, `storage_unavailable`) with 2.4 GB of
  16 GB RAM free; two were real test defects (BUG-09: stale migration list, wrong pool in the migration test, a 413
  vs reset race). Final run one file at a time: see `TEST_REPORT.md` §14.

## EXP-4.51 — Desktop installer lifecycle (2026-12-24)
- **Question:** can A2A be installed, upgraded, repaired and removed without developer tools, without losing data or
  leaving hooks behind?
- **Method:** the built installer in isolated folders, driven by scripts (`docs/testing/desktop-v0.1.0/`).
- **Result:** 17 of 17 lifecycle and 14 of 14 uninstall checks pass on the final installer (24.0 MB, Node.js 24.24.0). Memory: 2 MB plus
  27 MB (reporter) idle; about 160 MB more once a window has been opened. An interrupted upgrade can leave a 0-byte
  `node.exe` under live hooks until the installer is run again.
- **Not verified:** a clean computer, a Windows restart, the tray by eye, joining a real server from the window, SmartScreen.

## EXP-4.52 — Accounts, onboarding and teams end to end (2026-12-24)
- **Question:** can people register, connect a computer, invite each other and see each other's agents without a terminal,
  with conversations staying on their computers?
- **Method:** the real server over TLS with a throwaway database, separate browser profiles, the real desktop app and
  synthetic agents (`docs/testing/phase-2/`). Google, GitHub and mail were local stand-ins.
- **Result:** 51 of 51 end-to-end checks and 19 of 19 installer checks. A database dump held the activity but no prompt, file
  or folder name, password or device secret. The hosted configuration ran locally with Caddy.
- **Found by testing:** a mailed sign-up link lost the invitation; a used approval code was offered again; the first nightly
  backup was of an empty database; the workspace name was lost when the app was killed.
- **Not verified:** real Google, GitHub and mail; a public server; another physical computer; load.

## EXP-4.53 — Design system checks (2026-12-24)
- **Question:** is the new design readable, consistent and free of errors on desktop widths?
- **Method:** contrast computed for every text and state colour on every surface; chart colours run through a colour-vision
  check; every redesigned screen rendered in Edge with synthetic data at 1024, 1280, 1440 and 1920 px (not every screen at
  every width), with loading errors, console and horizontal overflow recorded.
- **Result:** lowest contrast 4.66:1 (`faint` on `control`; WCAG AA needs 4.5). No console errors in the dashboard or the
  unlocked viewer, and no page wider than its window. The page with 1,000 sessions renders no slower than before in the test
  environment (16 s against 20 s, one run each on a busy computer).
- **Found by looking:** the content was out of line with the header at 1920 px; a state name was cut off at narrow widths;
  navigation on the viewer's locked page did nothing and logged an error. All fixed.
- **Not verified:** a screen reader, Windows high contrast, browsers other than Edge, real use over days.

## EXP-4.54 — Antigravity hooks and the history's key (2026-12-24)
- **Question:** can A2A follow Antigravity conversations through documented hooks without answering them, and is personal
  history really encrypted with the person's key?
- **Method:** synthetic payloads with every documented field, real hook processes and `cmd.exe`; the history file decrypted
  outside A2A with the real key and with 32 zero bytes. Details: `docs/testing/workspace-expansion/`.
- **Result:** the hook path works and is silent (about 200 ms per call). The history was **not** encrypted with the person's
  key: 32 zero bytes opened it and the real key did not. After the repair (D-074) it is the other way round.
- **Not verified:** a live Antigravity session; the IDE; how Antigravity numbers model calls.

## EXP-4.55 — Reading GitHub without an account (2026-12-24)
- **Question:** do the four lists A2A reads have the documented form, and are failures told apart?
- **Method:** the built client against GitHub's own sample repository `octocat/Hello-World`, a repository that does not
  exist, and a made-up fine-grained token. No account, no credential of the owner.
- **Result:** 27 issues, 50 pull requests, 7 CI runs and 3 commits read; the missing repository was reported as not found
  and the token as refused. Pull requests that GitHub also lists as issues were left out of the issues. No e-mail address was kept.
- **Not verified:** a real fine-grained token and a private repository; GitHub Enterprise.

## EXP-4.56 — Everything together, with real agents and a real upgrade (2026-12-25)
Scripts and results: `docs/testing/workspace-expansion/evidence/`.
- **Real agents [Verified]:** Claude Code 2.1.168 and Codex 0.179.0 at once, hooks from a throwaway project: prompt and answer of each in one
  conversation; order start, prompt, (tool), stop, end. Settings of all three agents unchanged (hashes).
- **Codex trust for one run [Verified]:** `-c projects={'<folder>'={trust_level="trusted"}}` works; the dotted form `projects.'<folder>'.trust_level`
  was accepted but the project's hooks did not run, and is refused if the folder name has a dot.
- **Upgrade [Verified]:** a history written by 0.2.0 (installer) and 0.2.1 (source) is readable afterwards; queued events are kept.
- **At rest [Verified]:** the history file holds the model name in readable form, like times, tool categories and project names (WE-03).
- **Limits:** Antigravity with documented payloads only. The person's own Codex hooks may also have reported the invented test turns to their own A2A.

## EXP-4.57 — First live Antigravity conversations (2026-12-25)
- **Question:** does a real Antigravity release send what its hook documentation says?
- **Method:** the installed 0.2.2, connected with the owner's consent (no `hooks.json` existed before; the other agents'
  settings unchanged by checksum). The owner sent an invented test prompt in Antigravity (2.42.0 installed). Read back
  from the timeline and turns of these conversations only, and from a dump of the server database.
- **Verified:** two conversations, 16 events. Each has a start, a prompt with its exact text, a failed read, two commands,
  turn ends and a model name; the reply is marked unavailable. The server has the same 16 events and no prompt text,
  file name or model name (dump of 14,517 lines searched).
- **Problem (WE-08; explained by EXP-4.58):** each conversation has a second turn, 0.5 s after the first one ended, with the *first*
  prompt's text again. The owner's second message ("Which day is the meeting?") is in neither. Two explanations fit:
  (a) Antigravity starts its loop again after `Stop`, for example when a background command ends (`fullyIdle: false` is
  documented), so the turn is not the person's; (b) the second message was waiting and `lastUserInput` still held the
  previous one. A2A reads neither `fullyIdle` nor compares prompts, so its records cannot tell which.
- **Also open:** the prompt asked for a command that fails, but both commands were reported without an error. Whether
  Antigravity gives hooks no sign of a failed command, or that command was not run, is not known. `summary.txt` was
  not in the test folder, and nothing recorded says why.
- **Not verified:** which Antigravity program was used (app or IDE); hook time in Antigravity.

## EXP-4.58 — What Antigravity says about a message that waited (2026-12-25)
- **Question:** why did EXP-4.57 record the first prompt twice and lose the second?
- **Method:** a temporary second hook group (removed afterwards; `hooks.json` identical to before) that wrote only event
  names, counters, flags and a salted tag of the message, no text. One conversation in Antigravity 2.42.0 with invented
  messages, driven on screen with the owner's permission. Raw result: `docs/testing/workspace-expansion/evidence/antigravity-hook-fields.jsonl`.
- **Cause (verified):** a message sent while the agent works waits in a queue. When its turn starts, `PreInvocation` still
  gives the *previous* message in `lastUserInput`; the `Stop` of that turn gives the right one. Messages sent after the
  agent finished were always right. The second turn in EXP-4.57 was real: Antigravity's window shows the question and its answer.
- **Also verified:** `invocationNum` starts again at 0 with each prompt. `Stop` had `fullyIdle: false` when a message was
  waiting. A command that ended with code 1 arrives with an empty `error`: Antigravity does not tell this hook that a
  command failed, so A2A counts it as a finished tool. A read that needed approval showed nothing until it was allowed.
- **Second case, found while checking the fix:** a message sent very early is taken into the running turn. There is then one
  turn, whose start gives the first message and whose `Stop` gives the last. The first version of the fix replaced the first
  message; the final one keeps both.
- **Fix checked live (D-082):** the fixed build ran beside the installed 0.2.2 on separate test data, through a second temporary
  hook group (removed; `hooks.json` identical to before). Four messages, the same for both:

  | Sent | Installed 0.2.2 | Fixed build |
  |---|---|---|
  | "…about otters", then early "Which of those is the shortest?" | one turn, second message missing | one turn with both |
  | "…about rivers", then late "Name one river." | two turns, both "…about rivers" | two turns, each with its own message |

- **Not verified:** the IDE; the CLI. **Limit:** when three or more messages end up in one turn, those in the middle are not
  given to any hook at a turn's start or end, so A2A does not have them.
- **Tests:** reporter 744 of 744 (3 new), three agents together 17 of 17. In the full run (four parts at once) the start-up test F2
  missed its 9 s limit by 0.4 s; its whole file (38) then passed alone.

## EXP-4.59 — Flooding the usage receiver, before and after D-083 (2026-12-25)
- **Method:** isolated reporters with synthetic sessions, 10 MB history limit. After the fix, four connections sent requests of
  2,000 forged records for 14 s while real Codex hook programs ran one after another. The attacker first lacked, then knew the secret.

  | | Before (0.2.3) | After, without secret | After, secret known |
  |---|---|---|---|
  | Codex hook, median / p95 / max | 1.9 s in 4 of 6 | 102 / 125 / 330 ms | 104 / 204 / 287 ms |
  | Hooks that failed | 5 | 0 of 126 | 0 of 111 |
  | Forged rows stored | 8,000 | 0 | 28,000 |
  | Conversations lost | 9 of 10 (20 MB limit, 60,000 rows) | 0 | 0 of 109 |

  Quiet: median 83, p95 98 ms (60 hooks). The before and after runs differ in length and load; the before run sent four requests.
- **Row size:** about 320 bytes with short fields, 856 with the longest; 1,000 is used.
- **Discarded:** a first run whose sessions did not exist yet, because the history was still opening.
- **Not verified:** a real Claude Code or Codex session sending to an address with the secret.
- **Incident:** the old tests were run once against the new code although it did not compile. A shifted argument made one test
  write the usage entries, with a useless address, into the owner's real Claude Code and Codex settings (12:41). Found after the
  0.2.4 update and removed the same day: Claude Code's file is identical to the morning's backup, Codex's lost only A2A's block.
  No usage was stored; the address was on this computer. A build with type errors now produces nothing, and this test file
  can no longer reach the real settings.
- **Tests:** reporter 746 of 746 (2 new, others extended).

## EXP-4.60 — The audit's attacks against the corrected code (2026-12-25)
- **Question:** do the attacks that worked in the audit still work?
- **Method:** each original attack as a test, on synthetic accounts, databases and folders: `server/test/remediation.test.ts` (11) and
  `reporter/test/remediation.test.ts` (14). WE-01 and the history's encryption checked with separate Python code.
- **Result:** none works any more. A 0.2.1 history: 12 of 12 texts opened with a zero key before, 0 of 12 after the current program
  opened it. Usage without the secret: 663 of 663 refused; with it, 26,000 rows did not cost one conversation or hook.
- **Not verified:** usage from a live Codex session.

## EXP-4.61 — Events while the reporter is away, and how long hooks take (2026-12-25)
- **Question:** why were 134 events lost, does that end, and why did hook times vary?
- **Loss:** 122 found no reporter; 107 of them within ten minutes, while a new build was being installed and an agent worked. 10 got
  no answer in time and 2 ran out of time, all at busy moments.
- **Method:** eight sessions at once, two providers' formats, the reporter ended by force four times.
- **Result:** 200 of 200 events arrived, each once, none left waiting; every hook ended with code 0 and printed nothing. At full
  processor load: 72 of 72 with three kills, 54 of them kept on disk and taken in later. The app restarted the reporter 12 seconds after a kill.
- **Hook time** (240 hooks in six runs, processor about 18% busy): median 82 to 85 ms, p95 112 to 115, p99 127 to 138, max 173. An empty Node.js
  start takes 47 ms of that. Ten sessions at once: median 217, p95 230, p99 237.
- **Variation explained:** with the processor at 93 to 96% (other programs) the median was 394 ms and the empty start 193 ms; at 100%
  with compilers running, over 1,000 ms. Both grow together, so the computer's load is the cause, not A2A.
- **Limits:** the text of prompts and replies from a gap is not kept, only that something happened. At most 5,000 events and 7 days.

## EXP-4.62 — Deployment: key, backup, limits (2026-12-25)
- **Method:** `deploy/check-deployment.sh`, a project of its own that is removed afterwards.
- **Result:** ports on this computer only; limits set; a new TLS key taken over without losing data; without a certificate no backup;
  the backup is encrypted, refused when changed, cut or opened with another key, and restores. `tls-key-access.ps1 -Apply` was
  tried on a synthetic key only.

## EXP-4.63 — Scans and builds (2026-12-25)
- **Packages:** npm audit 0 in four parts; trivy 0 medium or higher in the lockfiles. **Secrets:** gitleaks, four synthetic test values.
- **Images:** the server's has no known problem with a fix available. The newest `caddy:2-alpine` has 21 high ones and `postgres:18-bookworm`
  25 in `gosu`; only their makers can fix them.
- **Found:** `A2A.exe` 0.2.4 held 63 paths with the builder's Windows user name. 0.2.5 holds none.

## EXP-4.64 — Practical tests left over from the audit (2026-12-25)
- **Upgrade 0.2.4 to 0.2.5, cut off half-way** (test identity): 15 of 15. The history and key survive, `node.exe` was empty until the installer ran
  again, then everything resumed. Stopping by the person stays stopped.
- **A really full disk** (6 MB): 1,082 conversations stored, none damaged. Two defects found and fixed: a misleading error, and deleting that
  reported failure after it had worked. Now `reporter/test/live/disk-full.mjs`.
- **Large library:** 5,000 items saved, searched, exported and all there after reopening. At full processor load a list or search took 1.0 to
  1.8 s; with 2,500 items on a quiet computer 47 to 110 ms.
- **Keyboard:** every control of the viewer's frame and of the app's setup page is reached by Tab and shows a mark.
- **Windows high contrast** (emulated in Edge): bars, colour keys and the selected tab could not be seen. Fixed.
- **A mistake in this testing:** a test copy was uninstalled from a shell without its own folders. Its clean-up took A2A's hooks out of the
  owner's real agent settings and stopped the real reporter, from 15:49 to 17:48. No data was lost; the settings were restored
  byte for byte from the backup, with the owner's approval. The test installer now refuses to run without its own folders (checked).
- **Not tested:** the tray menu, a second Windows account, a Windows restart and real sleep.

## EXP-4.65 — Why the device list failed in two test runs (2026-12-25)
- **Observed:** with the processor full, two tests in `sharing.test.ts` failed twice at the same place: `GET /v1/devices` answered 503 after 5 s.
- **First idea, wrong:** PostgreSQL's JIT. Switching it off changed nothing (4.3 s and 4.2 s; with it 2.5 s). A rewritten query was also no
  cure (3.4 s; an earlier form of it over 5 s) and was dropped.
- **Cause:** a brand-new database has no statistics (`reltuples` -1). The planner expects one row and compares every pair of about 620 sessions.
- **Checked:** after `ANALYZE` the same, unchanged query took 0.23 to 0.54 s instead of 4.2 to 4.6 s.
- **Meaning:** PostgreSQL collects statistics itself, normally within about a minute, so this concerns a new or just restored database for a
  short time (assumption for the owner's server: not measured there). The test now runs `ANALYZE` first; the product is unchanged.

## EXP-4.66 — Starting Docker and the server from the app (2026-12-28)
- **Question:** does A2A bring everything up by itself, and only its own server?
- **Method:** the test identity of the app with its own folders, a second copy of the server (own project, port 18444), and clicks on
  the real buttons. Two unit tests for the address and for choosing the container.
- **Result:** Docker Desktop fully off: server ready 75 s after opening the app. Docker on, server off: ready in 11 to 19 s after opening
  the app, 15 to 17 s after *Start monitoring*, 13 to 14 s after *Open team dashboard*. The real server and other projects were not touched.
- **Found on the way:** steps were not shown while a button was at work; and a server stopped during the wait was waited for for two
  minutes. Both fixed.
- **Test mistakes:** started from inside the Claude app, Docker Desktop fails on a file in `AppData` (that app gives its programs a private view);
  from an ordinary terminal it works. Some early failures came from clicking before the page was ready.

## EXP-4.67 — Docker Desktop's "engine.sock ... cannot be accessed by the system" (2026-12-28)
- **Question:** why does Docker Desktop 4.69 often fail to start on the owner's computer?
- **Observation:** its logs hold five times with this error window (21, 22, 23 and 28 December, twice on some days). Each came right after a Claude
  Code session in the Claude desktop app had started Docker. Starts from an ordinary terminal worked.
- **Cause (verified for the private copy):** a file made in `%LOCALAPPDATA%` by a program started from that app really lands in
  `%LOCALAPPDATA%\Packages\<app>\LocalCache\Local`; from a terminal it does not. That private copy holds a dead `engine.sock`.
- **Reproduced:** started from there: "backend crashed", not up after 137 s. Then started through Explorer: up in 32 s.
- **Not verified:** others report the same message without such an app (docker/desktop-feedback issue 625); that was not seen here.

## EXP-4.68 — One click, and an open session (2026-12-28)
- **Method:** the test app with its own folders and server copy, real clicks (12 checks); a made-up session ID with a live `claude.exe`.
- **Result:** 12 of 12. *Start monitoring* stays busy until the server answers, then opens the dashboard. The open session is stored after
  47 s with its real start time, not without A2A's hooks, not again after a restart, and without its folder or title.
- **On the owner's computer (0.2.7):** monitoring and Docker off, one click on *Start monitoring*: the dashboard answered after 41 s and opened in the
  browser; no Docker crash; four open Claude Code sessions, four on the dashboard. Two things found: events waited up to a minute more, because
  the reporter's retries had grown apart (now at most 5 s for a server on this computer); and the browser shows its privacy warning
  first, because the server's own certificate is not trusted by Windows. That is the owner's decision.
- **Test mistakes:** suites run at the same time hit time limits (two dashboard tests, one reporter test); alone they pass.

## EXP-4.69 — The server's own certificate, trusted by Windows (2026-12-28)
- **Done with the owner's consent:** the live certificate (`CN=localhost`, `CA:FALSE`, server authentication only, until 2027-12-25) is in the
  trusted root store of the owner's Windows account; the owner confirmed Windows' own question.
- **Result:** Windows' own check accepts it, and fresh profiles of Brave, Edge and Chrome open the dashboard without a warning.
- **Side effect checked:** the server sends `Strict-Transport-Security`, which browsers ignore while a certificate is not trusted. Now that it is,
  plain `http://localhost` pages on other ports still open in all three.

## EXP-4.70 — First run of the checks on GitHub, and PowerShell 7 (2026-12-28)
- **Result of the first run (commit fd2fc1a):** private files, known vulnerabilities, compose file and dashboard passed. The desktop build failed, and
  175 of 765 reporter tests. The server job ran out of time: its database and isolation tests passed, those that start the real reporter failed.
- **Cause:** GitHub starts steps from PowerShell 7, whose `PSModulePath` is inherited. Windows PowerShell then finds `Get-Acl`, `Set-Acl` and
  `Get-AuthenticodeSignature` in modules it cannot load. A2A refuses to start without the folder protection (it fails closed).
- **Not only a test matter:** `a2a.js start` from PowerShell 7 on a person's computer fails the same way. Reproduced with a stand-in module.
- **Fix:** every Windows PowerShell that A2A starts gets the environment without `PSModulePath`. The new test fails without it.
- **Second run (commit bdaced2):** the desktop job passes, with installing and uninstalling on GitHub's empty machine. The same 175 reporter tests fail:
  there was a second cause.
- **Second cause (confirmed by the later runs):** GitHub runs steps as an administrator. Windows writes its built-in Administrator as `LA`
  instead of the account's ID (verified here, in memory), and what an administrator creates can belong to the group. A2A accepts neither.
- **Decision:** the check stays strict; on GitHub the reporter and server tests run as an ordinary account made there
  (`.github/run-as-ordinary-user.ps1`). With it 764 of 765 reporter and 444 of 445 server tests passed; the last two were faults of the checks
  (a test helper with the same `PSModulePath` cause, and a dashboard that was not built for the server's test of it).
- **Result (commit c2bc794):** all 7 jobs pass; reporter 765 of 765, server 445 of 445.
- **Open: an uninstall that left the program behind, once.** Of the three runs that got to the installer check, one ended with `A2A.exe` still there
  30 seconds after the uninstaller returned; nothing about uninstalling had changed between them. Cause unknown. Not reproduced here: 8 of 8 clean
  with the isolated test build (0.2.5). The check now installs and uninstalls ten times and says what was left (not run on GitHub yet).
- **Limit for people (expected, not tried):** A2A does not start from a terminal opened "as administrator", or in the built-in Administrator account.

## EXP-4.71 — An Antigravity token tracker, read and tested with invented records (2026-12-28)
- **Question:** can A2A get Antigravity's token counts from `antigravity-token-usage-tracker` (commit `f0545f1`)?
- **Method:** source read; 33 tests with invented records (`docs/testing/antigravity-usage/`) behind a guard that refuses real `.gemini` folders,
  programs and the network; public reports read. No transcript of the owner was opened, nothing was installed.
- **Result:** 33 of 33 pass, 17 of them reproduce something A2A must not copy (missing counts become 0, repeats count twice, one bad value stops
  the report, readable cache). Antigravity 2.39.0 and newer can export usage by OpenTelemetry, which needs no transcript.
- **Not verified:** the export on Windows, in the desktop app and in the IDE. Details: `docs/ANTIGRAVITY_USAGE_INTEGRATION_AUDIT.md`.

## EXP-4.72 — Antigravity's own telemetry, tried live (2026-12-28)
- **Question:** does the OpenTelemetry export deliver usable token counts from the desktop app (2.42.0) and the CLI (1.6.4) on this computer?
- **Method:** separate loopback receiver that keeps only approved fields; variables for the started test programs only; invented conversations.
- **Result:** yes, both. In 17 of 17 comparable CLI runs the counts equal `agy`'s own. Input excludes cached input; output includes thinking. A repeated delivery has
  the same request ID. The conversation ID equals the hook's (CLI) and the app's own (desktop). The invented words were in none of 132 requests.
- **Unexpected:** the desktop app calls its surface `website`; a subagent reports under its own conversation ID; failed calls report 0; usage is lost while the
  receiver is away.
- **Speed (CLI, 8 runs each, median):** off 22.8 s, on 23.7 s, receiver not there 24.5 s; less than the variation between runs.
- **Open:** cache creation is always 0 (meaning unknown); one run with telemetry on got stuck after a failed sign-in, cause unknown; desktop speed and the IDE not
  tested. Details: `docs/testing/antigravity-usage/block-2/README.md`.

## EXP-4.73 — A2A's own Antigravity usage adapter, tried live (2026-12-28)
- **Question:** does the finished adapter (D-089) show the same numbers as Antigravity, also with a subagent, and does Antigravity work without A2A?
- **Method:** this build's reporter with its own data folder and real Windows encryption; hooks only in an empty test folder; `agy` 1.6.4 with the variables for the
  started program only, pointing at the test reporter's port; one invented conversation of three turns. The owner's settings, variables and installed A2A were not used.
- **Result:** turns one and two equal `agy`'s own figures in input, cached input, output and thinking (after two turns: 27,673 / 23,368 / 150 / 138). After the third turn, with a
  subagent, A2A shows 8 requests in one conversation (57,842 / 126,542 / 810 / 515) and `agy` 35,172 / 94,642 / 494 / 379: **`agy` leaves the subagent out**. Exactly one split of
  the 8 requests gives `agy`'s four numbers: 5 of the main conversation and 3 consecutive ones, starting without a cache, which are the subagent's.
- **A2A stopped:** one run each, both answered normally: export on 25.3 s, off 35.3 s. That is too few runs for a speed statement; the comparison of 8 runs each is in EXP-4.72.
- **Tests:** 17 new ones, on invented events: other fields filled with a marker that is then nowhere in the data folder, malformed counts, failed requests, repeats across a restart, the
  upgrade of a schema 7 history, and turning on, off and removing on a file in place of the registry. One writes real registry values under a key of its own; it runs with
  `A2A_TEST_REGISTRY=1` or on GitHub, and passed here.
- **On the owner's computer (0.2.8, with approval):** `usage enable --antigravity --yes` added the six variables; every other user variable is the same (hash compared). A
  program started from Explorer had them at once, without signing out. One `agy` request: 25,557 input, 0 cached, 39 output, 33 thinking, in `agy` and in A2A.
  A request to the receiver without the secret gets 401.
- **Desktop app (2.42.0, the owner's own short message):** one request, 27,742 input, 0 cached, 158 output, 143 thinking, program *desktop app*, in the conversation its hooks
  reported (start, prompt and stop within 5 s). The app's own figure was not compared.
- **Not tested:** the IDE.

## EXP-4.74 — The token usage page against the agents' own numbers (2026-12-28)
- **Question:** does the new page (D-090) show exactly what the three agents reported, and does it keep the reporter free for their events?
- **Turned on:** with the owner's approval, after a preview and a copy of both files, `usage enable --claude --codex --yes` (0.2.8) added five variables to Claude Code's settings
  and one marked block to Codex's. Nothing else in them changed; the hooks are as before. Undo: `a2a usage disable --yes`.
- **Real runs, invented prompts:** Claude Code 2.1.358 (two turns), Codex 0.179.0 (two turns), Antigravity's CLI and app (one each).

  | | Requests | New input | Cached | Cache creation | Output | Reasoning | Est. API cost |
  |---|---|---|---|---|---|---|---|
  | Claude Code, `claude-haiku-5-5` | 2 | 4 | 43,865 | 41,438 | 76 | not reported | $0.008765 |
  | Codex, `gpt-6.2-sol` | 2 | 4,065 | 30,660 | 0 | 16 | 0 | $0.011356 |
  | Antigravity, `gemini-4-helium` | 2 | 53,299 | 0 | not reported | 197 | 176 | $0.081426 |

  Tokens equal what Claude Code, Codex and `agy` printed, and Claude Code's cost equals its own. The owner's message in the Antigravity app has no figure of its own to compare with.
  The report was run read-only on the owner's history, on usage numbers only; a separate SQL sum gives the same 173,620 tokens in 6 requests with 6 different keys.
- **Claude Code sends no reasoning tokens** in this event (field names listed, values of other fields not shown), so they are "not reported".
- **Speed with 100,000 invented requests** (the most A2A keeps), longest time the reporter was held up: before 5.7 s (0.2.8), now 0.05 s. The whole report takes 1.2 s.
- **Tests:** 9 new ones. Sums made straight from 400 invented records equal the page's for eight filters and in every breakdown; the same after a restart; the same telemetry
  again adds nothing. Two mistakes found by them and fixed: a model called `constructor` got past the price list, and prices were given to SQLite the wrong way.
- **Full reporter suite:** 791 tests, 789 passed, 1 skipped (real registry), 1 failed: a speed limit of the search test (1.5 s) while other programs used the whole
  computer. It passed when run again on its own. An earlier run was stopped for the same reason: every Windows permission check ran into its time limit.
- **In the desktop app's own window:** the separate test build (own identity, data folder and agent settings) with an invented history: *Today*, the page, its filters, and a click on a
  session, which opened that conversation. Same totals after A2A was restarted. Pictures: `docs/testing/usage-dashboard/`. **Not yet installed** in the owner's app.
- **Security review of the change (own review, not independent):** no new data is collected or sent; the page's question is checked (dates, agent, lengths) and used only as SQL
  parameters or compared in memory; without the viewer's token the answer is 401; names are shown as text only; no new dependency. No finding.
- **GitHub's checks of `d00b523`:** 5 of 7 jobs passed. The secret scan stopped at an invented marker in a test (now listed in `.gitleaksignore`). One reporter test, 60 requests at once
  within 5 s, timed out on GitHub's slower computer; it passes here and passed there for `c2bc794`. It is not changed.

## EXP-4.75 — Token usage validated: accuracy, security, speed, upgrade (2026-12-28/29)
- **Method, scripts, outputs and pictures:** `docs/testing/token-intelligence-validation/README.md`. Invented prompts and records; the owner's history was read only, and only for whether numbers agree.
- **Accuracy:** ten runs of the three agents at once, then twelve of Claude Code. Every stored number equals the agent's own. One Claude Code request of the first eight never arrived.
- **Why it can be missing:** Claude Code waits about 2 s for its last export when it exits. Receiver held up 0 or 1 s: arrives; 3 or 6 s: lost. Not repaired, because a longer wait would delay the agent.
- **Security:** 52 of 52 attacks and leak checks as they should be; the team server gets no usage; the transcript named in the hooks is never opened.
- **Speed with 100,000 records:** longest pause of the reporter 0.1 s (0.2.8: 2.8 to 5.7 s); hook during reports 183 to 317 ms (0.2.8: 3.5 s).
- **Upgrade** from 0.2.8, a crash while writing, and back again: every row kept, nothing twice.
- **Suites:** reporter 790 of 791 (1 skipped), server 445, dashboard 108. **Changed:** one test's waiting time (5 to 20 s, for GitHub's slower computer) and `docs/USAGE.md`. No product code.
- **A mistake of mine:** four of the runs had `--tools ""` without `--strict-mcp-config`; Claude Code then sent every connector's tool descriptions, 500,000 tokens each. The script now leaves connectors out.
- **On the owner's computer (0.2.9, 2026-12-29, with approval):** installed after an encrypted, verified backup with the server's database. Installed files equal the tested build. Schema 8 as before; no row
  gone; only the two conversations active at that time had changed; hooks, agent settings and keys are the same. Six filters of the installed page equal the database (6 to 85 ms), and one live
  Claude Code request arrived with equal numbers. The page was asked through its own interface, not photographed, because it holds private titles.

## EXP-4.76 — Where time went: the calculation, checked twice (2026-12-29)
- **Question:** are the times of the *Activity* page (D-091) right, also with parallel sessions, gaps, midnight and filters, and does the reporter stay free for the agents' events?
- **Invented history:** 60 sessions over nine days, with what each did written down minute by minute while making them. A second calculation that looks at every minute equals the report: all
  states, overlap, per day, per agent, per project, a filtered period, typical and slowest turns. The same in the time zones of India, Berlin, New York and Tokyo; days on which the clock changes have 23 and 25 hours.
- **A mistake it found, fixed:** work that ran over the end of a chosen period was lost, because the event that closes it comes after the period. The report now also reads one day after it.
- **Real event times of this computer:** types and times only, read-only, no titles or texts (`docs/testing/time-intelligence/real-times.mjs` prints only whether both calculations agree): 10 of 10 equal.
- **Speed with 100,000 events and 50 gaps** (`perf.mjs`): all time 1.6 s, 30 days 0.6 s, one day 0.06 s; the reporter was held up for at most 0.12 s at a time.
- **In a browser without a window, invented history:** all periods, a click on a model (sets the filter), a click on a slow turn (opens its conversation), a 400-pixel window, *Token usage* after its filters moved to a
  shared file. No page errors. Pictures: `docs/testing/time-intelligence/`.
- **A mistake of mine:** the first runs "in other time zones" had silently used this computer's zone (Git Bash drops `TZ`). They were repeated with the zone set inside Node.
- **Security review of the change (own review, not independent):** nothing new is collected or sent. The question is checked like the one of *Token usage* and used only as SQL parameters or compared in memory; without
  the token the answer is 401. Names are shown as text only. Noted pauses are times in the encrypted history; if they cannot be written, recording is not affected. No new dependency. No finding.
- **Suites:** reporter 800 of 801 (1 skipped: real registry), dashboard 108, server 445. One server test, which starts the reporter from `reporter/dist`, failed in the first run: that folder was being rebuilt
  at the same time, the likely cause. With nothing being built all 9 tests of its file passed. After the reporter suite only the page changed ("–" for Antigravity's approval wait); it was checked in the browser again.
- **On the owner's computer (0.2.10, 2026-12-29, with approval):** installed after an encrypted, verified backup with the server's database. Installed files equal the tested build; schema 8 as before; no row gone; hooks,
  agent settings and keys the same. *Activity* equals the database for five questions (0.14 to 1.0 s), *Token usage* for six (`installed.mjs`: yes or no only). The page was asked through its own interface, not photographed.
- **Found while updating:** the separate test build of 2026-12-28 was still set to start at sign-in, while the real app's own entry was switched off. Started that way, without `A2A_DESKTOP_ROOT`, it used the real data
  folder with an older reporter. That one refused the newer history (schema 8), as it should, but recorded nothing for about an hour that morning; the page cannot show that hour as unknown. Nothing was damaged.
  The test program is deleted; with the owner's approval its sign-in entry is gone too and the real app's is switched on (read back, not yet seen at a sign-in). Both weaknesses behind it: EXP-4.77.

## EXP-4.77 — Two safeguards against silent gaps (2026-12-29)
- **Question:** does a test build now stay away from the real data (D-092), and does A2A say so when it runs but cannot open the history?
- **In a real test build** (`docs/testing/time-intelligence/safeguards.mjs`): started as Windows does at sign-in, with three of the four folders, and pointed at the real folder: refused each time, within 0.1 s once Windows had checked
  the new program. The real settings, hooks and keys were the same afterwards.
- **With its own folders and a history marked as made by a newer version:** the window, `a2a status` with the reason, the note in the sign of life, and the gap after the stop were all there. Picture: `history-closed.png`.
- **Unit and reporter tests:** the gap over a sleep, a crash, a stop and a second try; one notification for repeated tries, also with notifications off; none when that kind is off, none on the screen in quiet hours; a missing key
  file with a running reporter.
- **Found in the review and changed:** reporters started by tests could have shown this warning as a real notification on the developer's screen. Only the reporter program itself gives a way to show one now.
- **Not checked:** a real notification of this kind on the screen; it uses the same function as the others.
- **Suites:** reporter 802 of 803 (1 skipped: real registry), dashboard 108, server 445, desktop app 6. The check in the real test build was repeated with the final code.
- **On the owner's computer (0.2.11, 2026-12-29, with approval):** installed after an encrypted, verified backup with the server's database. Installed files equal the build; no row gone; hooks, settings and keys the same;
  *Activity* and *Token usage* equal the database; the history is open and no problem is noted; the real app's sign-in entry is still on.

## EXP-4.78 — Beta preparation: setup, uninstall, upgrade, build (2026-12-29)
All in the test build with its own folders and invented conversations (`docs/testing/beta-release/`, `desktop/scripts/check-uninstall-in-use.ps1`).
- **Setup** (`journey.mjs`), with no Node.js, Docker, Python, Rust or Git on `PATH`: at first the first conversation was lost (D-093). After the fix all steps pass; 15 to 17 s from installer to the first
  recorded conversation, without the time a person reads. Also after ending everything by force and starting as at sign-in. Antigravity's usage setting was left out: it belongs to the whole Windows account.
- **Uninstall:** with `A2A.exe` held open for 12 s the old uninstaller left exactly that file, as once seen on GitHub (EXP-4.70). That something held it there is likely, not proven. Now gone after 13 s; held for 45 s it stays.
- **Upgrade and rollback** (`upgrade.mjs`, 0.2.11 to 0.2.12 and back): conversations, key and hooks kept, the first conversation after the upgrade included; a copy made with `robocopy /E /COPY:DATS` opens in the older version.
- **Two builds from the same source:** `A2A.exe` and all 80 bundled files identical. The installer differs: Tauri writes three folder instructions in random order.
- **Server on the owner's computer** updated with approval after a verified backup: only live activity differs afterwards; accounts, devices, memberships and audit log are the same.
- **Old readable database dumps:** eleven, not seven. Sealed copies made, equal after opening, all restored into a throwaway database. The originals are untouched; deleting them needs the owner's yes.
- **Not finished here:** full test suites on the final code, and the release build of it.

## EXP-4.79 — One dashboard in one window (2026-12-29)
Invented data in folders of their own, except the last part. Scripts and pictures: `docs/testing/unified-dashboard/`.
- **Question:** does the installed app open one dashboard with all personal features, without a server, a second window or a loss of privacy, data or speed (D-094)?
- **In the installed test build** (`installed.mjs`, no Docker, Node.js or server on `PATH`): setup without a team choice; opens in the dashboard within 1 to 2 s; the ten pages, each with its content, none wider than the window, no script
  error; compare, budgets, failures, GitHub, one project, notifications, search, report, replay; a new session, its approval request and its end appear by themselves within 5 s; switches, lock, stop, start, crash, closing and opening
  again, uninstalling. Passed in the last two runs on the final code. Setup to the first conversation: 14 to 26 s. Upgrade from 0.2.11 and back: passed.
- **What the dashboard may ask of the app:** its seven commands only. Team sign-in, the team dashboard and Tauri's own functions (open an address, send an event, close a window) are refused. The window went to no other address and opened no
  second one.
- **Faults found and fixed on the way:**
  - The window stayed on the start page, or on a half-loaded page, when the history was opened again at that moment (first seen in the setup). Forced with `reopen.mjs`: 2 of 6 before, 0 of 14 after. The page also keeps its address now.
  - A change saved while the person had gone to another page brought them back; a switch could be pressed again while it was saving.
  - Overview was worked out anew every 5 s though nothing had happened. The first remedy missed events, which the check caught; the history's own change counter does not.
  - A session with more than 5,000 events stood still in the live view and in the time reports. It was already so before; two of the owner's sessions had it.
  - Uninstalling left files that only an earlier version had.
- **Speed**, previous version against this one on the same 344 invented conversations: hook 77 and 74 ms. Page data was measured again on the final code, both versions in
  turns while other programs kept the computer busy: Overview 235 and 110 ms, the other pages equal. While the reporter is ended by force again and
  again, A2A waits longer each time before it starts it; the window then offers *Start monitoring* (8 of 8 rounds).
- **Suites on the final code:** reporter 810 of 811 (1 skipped: real registry), server 445, dashboard 108, desktop app 7. The server and dashboard code did not change.
- **On the owner's computer (0.2.12):** encrypted, verified backup with the server's database first. Installed files equal the build. No row gone; only the two conversations in progress had changed; hooks, settings and keys the same; no
  event lost. All ten pages open in one window without an error; the page asks 127.0.0.1:8796 only; three agents report; the live view follows; token usage goes up by itself and equals the database. Read by a script that prints
  yes or no and times, never content.
- **Not checked:** the tray menu by hand; token usage arriving in the test build, because the owner's A2A holds the port; the owner's app without its server, which it still reports to.
- **Known, not changed:** when an agent goes on by itself after its final message (a command in the background ended), the live view says *Your turn* until its next prompt.

## EXP-4.80 — Beta preparation: the instructions tried out (2026-12-29)
Test build, own folders, invented data. Scripts: `docs/testing/beta-release/`.
- **Updating by clicking through** (`upgrade-by-hand.ps1`, 0.2.11 to 0.2.12, every choice left as proposed): Tauri's installer proposes *Uninstall before installing*. Reproduced: the uninstaller ran and the agent was
  disconnected; the key stayed. All earlier upgrade tests were silent and never saw that page. Now *Update* is proposed and both choices say what they do: hooks, key and settings the same, the program newer.
  For the same version the proposal stays *Add/Reinstall*, because the second choice there is *Uninstall*.
- **Privacy text against the database:** *Settings* said that token usage is encrypted. The columns are plain numbers, as `PRIVACY.md` says. The text was wrong and is corrected; what is stored did not change.
- **Other promises of the guide** (`documented.mjs`): a named folder gives its sessions a project; what is sent during a pause is not kept; deleting one conversation leaves the others; 90 days instead of 30 loses nothing.
  A change that does not come from the dashboard's own page is refused (403), as intended.
- **Again on this build:** `installed.mjs`, `journey.mjs` (15 s) and `upgrade.mjs`: all passed.
- **Not tried:** the release workflow, a second computer, a real restart, the tray menu by hand, Windows' warning for a downloaded file.
- **GitHub's first run** stopped at the secret scan: an invented key in a test of `main.rs` (`0123456789abcdef`, four times). Looked at and entered in `.gitleaksignore`; the whole history is clean otherwise.
- **The same run, two reporter tests of 811 failed** on GitHub's slower computer; both passed here. (1) The Antigravity usage test sent to a receiver that had just moved to another port. Since D-093 the first receiver works until the
  history is opened a second time, seconds later when Windows is slow; only tests use a changing port. Reproduced by slowing the key down: 2 of 2 fail as it was, 2 of 2 pass with the corrected test. (2) One event after a start was not answered
  within 1 s; not reproduced, seen as slowness, and that test waits longer now.
- **The second run failed in another test:** 60 events at once took 6 s there, and the reporter turned the last ones away after its usual 2 s. Same failure here with a shorter limit in the reporter. A real hook keeps such an event and
  hands it over later. Earlier only the clients of this test had been given more time, which was the wrong side; probably also the cause of I-001.
- **A real fault found while reading for it:** D-093 takes prompts while the history opens, but the larger size for texts still applied only once it was open. A prompt or answer over about 500 characters in those first seconds was refused.
  The test for D-093 had used short texts only; with long ones it failed, and passes after the correction in `reporter.ts`.

## EXP-4.81 — Refresh button (2026-12-29)
Invented data (`demo.mjs`), in a browser. All ten pages load again in place, without an error: title, content and scroll position the same. Kept: agent and period filters, the *Compare* tab, one project, the open conversation and its mark
in the list, a search. A new library item appears. Typed text: asked first; *No* keeps it, *Yes* gives it up. Leaving the page meanwhile stays left. Three quick clicks load once. No overflow at 640 pixels. `installed.mjs` checks six pages in
the installed test app.

## EXP-4.82 — Final security remediation (2026-12-29)
Each finding was reproduced first, corrected (D-095), and the same script run again. Invented data, own folders, a test build; the real program, its data and the agents' settings were only read. Evidence and scripts stay outside the repository.
- **History that cannot be written:** with the file locked, 4 of 4 prompts were lost while the status said *Recording*. Now all are kept and written once and in order, and after five seconds the status, the page and one notification say it. The same on a
  really full disk (12 MB file system in a container): 6 of 6 texts waited, none was lost or stored twice. The 201st waiting text is refused and counted; four texts that a killed run held are counted at the next start.
- **Texts that held up the reporter:** a summary of 40 hostile replies blocked it for 9.5 s and 4 of 5 texts sent meanwhile were lost; now it takes 0.25 s, all five arrive and no hook waits. Longest block for one request before and after: summary 19.8 s and 0.1 s, picking a session up
  12.2 s and 0.05 s, *Overview* 1.8 s and 0.2 s, storing a text of 40,000 different words 1.0 s and 0.2 s. Twenty hostile patterns of 256 KB are each cleaned, titled and parsed in under half a second. The largest page (30 turns of 512 KB) still takes about 0.4 s.
- **Planted programs:** an invented `claude.exe` and `codex.cmd` in the current folder answered the version question; now they do not, also with `.` in `PATH`.
- **Clock ten years ahead:** 13 conversations became 0; now all stay. Deleting by age still works day by day, and after 40 days away one day later.
- **Installer:** four folders outside the user's own are refused silently (exit code 4) and nothing stays there; at first an empty folder stayed. None of 21 invented DLLs beside the installer, and none in the program's current folder, was loaded.
  Only the account itself, SYSTEM and administrators can change the installed program. On this computer Codex gives its sandbox accounts write access to the temporary folder, where every NSIS installer unpacks a helper for some seconds: not A2A's to change.
- **Window:** WebView2 asked `config.edge.skype.com` and `ecs.nel.measure.office.net` in two of two runs, and not since the change. In a longer run it fetched its own component updates from Microsoft (`edge.microsoft.com` and its download server); that stays. The reporter and the app itself had no connection to another computer. The page can neither fetch from elsewhere nor use Tauri's own commands.
- **Data on disk:** no word of an invented conversation is readable in A2A's folder or in WebView2's.
- **Rust advisories** for `zbus` and `zvariant` (RUSTSEC-2026-0724, 0371, 0370, 0372): both are Linux parts; `cargo tree` for the Windows target does not contain them.
- **Old backups:** the 77 readable files are now also in one encrypted backup; restored to a new folder, all 77 equal the originals. The originals were not touched.
- **Not tried:** a second computer, another Windows account, a real restart, Windows' warning for a downloaded file, the refusal message by hand.

## EXP-4.83 — Release rehearsal, and tests that gave up too early (2026-12-30)
- **First run of the release workflow by hand** (0.2.13, commit `13e9250`): stopped at the checks, so nothing was built and there was no draft. 3 of 825 reporter tests failed on a commit that had passed all of them half an hour earlier: the first event after a start was not
  answered within one second. The same symptom as in EXP-4.80, which had not been reproduced then.
- **Not the reporter:** here the first event takes 8 to 19 ms, the same in 0.2.12 and 0.2.13, and nothing else blocks meanwhile.
- **Reproduced** by letting every third flush to disk take 1.3 s: two of the three fail in the same way. Every event is flushed before it is answered, so a disk that stands still for a moment is enough; that this happened on GitHub's computer is an assumption, supported by reporter starts
  that took twice as long there. The third had waited a fixed 0.4 s for a file.
- **Real hooks lose nothing by it:** they keep an unanswered event and hand it over later, counted once (D-085). Only the test clients gave up. They now wait 15 s, and the third test waits for the file itself. With the slow disk all three pass. The program did not change.
- **Second attempt, same commit:** the reporter tests passed, the installer was built, the draft job was skipped; no tag and no release exist. The four files were downloaded and their checksums are right; the manifest names this commit, version 0.2.13 and *not signed*. The installer was not run.
- **Compared with the candidate built here:** the same 86 bundled files, Node.js and licence notices. `A2A.exe` and the installer differ. GitHub builds with another Visual Studio image and in another folder; which of these causes it was not examined. `docs/RELEASE.md` said the program would be the same
  and is corrected. The files to publish are the workflow's.

## EXP-4.84 — Draft release of v0.2.13 (2026-12-30)
- Tag `v0.2.13` on `0a1bf63`. First run: one of 445 server tests failed (*requests for addresses without an account leave password resets working*); nothing was built. It waits at most 3 s for a mail sent in the background behind some 375 requests; a slow computer is the assumed cause, not reproduced. The failed job passed on a second run. **To do after this release:** let that test wait longer.
- Draft pre-release: installer, `SHA256SUMS.txt`, manifest, licence notices. Downloaded: checksums right, manifest names `0a1bf63`, not signed, 86 bundled files. Without sign-in no release is visible. The installer was not run.

## EXP-4.85 — The calendar tells a day's numbers at once (2027-01-01)
- **Change:** own tooltip instead of the browser's delayed title. `/api/today` adds agents and usage to the calendar's existing days, read from the tables that exist; no schema change, no dependency. `+` also when an agent active that day reported no usage at all.
- **In a browser** (preview with invented data): hover, leaving, Tab, arrow keys, Escape, Enter and a mouse click work; a day before usage was recorded says *Unknown*. At 390 × 560 all squares in three scroll positions, with synthetic pointer events: no tooltip left the window or covered its square. A synthetic touch event shows no tooltip; no real touch screen was tried.
- **Speed** with 100,000 usage rows, the most that is kept: first answer 1.0 s, longest block 28 ms, 14 ms when asked again without new usage. While usage keeps arriving, *Overview* can therefore answer up to a second later on such a history.
- **Tests:** workspace 21, personal 23, usage report 9, Markdown 6, window 3: all 62 pass; lint and type check clean. The other suites and the desktop app were not run, and no installer was built.
