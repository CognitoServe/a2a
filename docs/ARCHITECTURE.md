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

## Reporter implementation (Stage 1.1)

Repository layout (one Git repository; reporter is a self-contained npm package):

```
reporter/
  package.json, package-lock.json, tsconfig.json
  src/event.ts                 normalized event schema v1 (types and constants)
  src/validate.ts              runtime validation of normalized events
  src/providers/claude-code.ts Claude Code hook event names → normalized event types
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
- Not yet defined: how `session_ref` is derived (keyed hash with a local secret is the experimental
  precedent), how `event_id` is generated, and the transport format sent to the server.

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
- Derivation of `session_ref` and the handling of the local secret it needs.
