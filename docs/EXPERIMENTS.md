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
