# Block 2: Antigravity's own telemetry, tried live (2026-12-28)

**Verdict: PASS** for feasibility. Antigravity's OpenTelemetry export delivers real usage events from the desktop app and the CLI on this computer.
No product code was written. Marks: **[V]** verified here, **[A]** assumption, **[?]** uncertain.

## Setup

- Windows 11. Desktop app **2.42.0**, CLI `agy` **1.6.4** [V]. The IDE (2.9.0) was not tested.
- `receiver.mjs`: a separate receiver on 127.0.0.1:8897, not connected to A2A. A request stays in memory; only the approved fields are written down,
  and identifiers as keyed tags. The key was deleted afterwards.
- `run.mjs`: one invented prompt per run in an empty folder. The variables were given to that process only. For the desktop app they were set in one
  terminal, which started the app.
- `hook-tag.mjs`: a hook for the empty test folder only, to compare conversation IDs.
- Evidence without content: `usage-events.jsonl` (what arrived), `runs.jsonl` (what `agy` itself reported), `hooks.jsonl`.

Settings used: `ANTIGRAVITY_OTEL_ENABLED=true`, `_LOGS_EXPORTER=otlp`, `_TRACES_EXPORTER=none`, `_EXPORTER_OTLP_PROTOCOL=http/json`,
`_EXPORTER_OTLP_COMPRESSION=none`, `_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:<port>/<secret>` (it adds `/v1/logs`; each name starts with `ANTIGRAVITY_OTEL`).
A2A's present receiver takes this form of request (JSON, not compressed, secret in the path) [V, by reading its code; not connected].

## Fields

| Field | Attribute | Result |
|---|---|---|
| Uncached input | `gen_ai.usage.input_tokens` | [V] **Excludes** cached input |
| Cached input | `gen_ai.usage.cache_read.input_tokens` | [V] Separate |
| Cache creation | `gen_ai.usage.cache_creation.input_tokens` | [?] Always present, always 0, also when a cache was made. Its meaning is not known |
| Output | `gen_ai.usage.output_tokens` | [V] **Includes** thinking |
| Thinking | `antigravity.usage.thinking_output_tokens` | [V] Part of output: output = thinking + `response_output_tokens` in every event |
| Model | `gen_ai.response.model` | [V] `gemini-4-helium`, `gemini-4-hydrogen`. Without the effort level. `gen_ai.request.model` is only a placeholder |
| Request | `gen_ai.response.id` | [V] One per model call; missing when the call failed |
| Conversation | `gen_ai.conversation.id` | [V] See below |
| Time | `timeUnixNano` | [V] Arrives 0.1 to 2.4 s later |
| Surface | `antigravity.surface` (resource) | [V] CLI: `cli`. **Desktop app: `website`**, not "desktop" |

**No double counting:** all tokens = input + cached + output. Never add thinking. `agy`'s own `total_tokens` is input + output and leaves cached input out.

## Token counts observed (examples)

| Case | Uncached | Cached | Output | of which thinking |
|---|---|---|---|---|
| CLI, first message | 25,149 | 0 | 43 | 34 |
| CLI, second message | 2,452 | 22,947 | 36 | 27 |
| CLI, switched to Hydrogen | 29,475 | 0 | 45 | 36 |
| CLI, high effort | 26,369 | 0 | 889 | 882 |
| CLI, subagent (3 calls together) | 22,710 | 31,928 | 386 | 178 |
| Desktop, first message | 27,748 | 0 | 139 | 130 |
| Desktop, second message | 2,430 | 25,542 | 37 | 28 |
| Desktop, switched to Hydrogen | 28,878 | 0 | 23 | 14 |

## Tests

| Test | Result |
|---|---|
| Compared with `agy`'s own figures | 17 of 17 runs with telemetry and an answer: input, cached, output and thinking equal |
| Compared with the desktop app's own figures | Not possible: no per-conversation token count was found in the app |
| Several calls in one turn (reading a file) | 2 calls, 2 events, 2 request IDs |
| Repeats: receiver answered 503 twice to a usage event | The same event came 3 times with the **same request ID** and time: 28 deliveries, 26 different calls |
| Failed calls (limit reached) | 7 of 7: all counts **0**, `error.type`, no request ID. Must be stored as unknown |
| Conversation, CLI | ID equals the one in the hook in 3 of 3 conversations, subagent included, and the one `agy` prints |
| Conversation, desktop | ID stays the same over 3 messages and equals the app's own conversation ID (file names compared, nothing opened). Not compared with a desktop hook |
| Subagent | Its usage carries **its own** conversation ID and no link to the main one. The hook's `rootConversationId` gives the link. `agy`'s total leaves the subagent out |
| Receiver not there, CLI | 8 of 8 runs answered normally |
| Receiver stopped while the desktop app ran | Answered normally. That message's usage **never arrived**, not after the receiver was back and not when the app closed |

## Privacy

- Invented words were in the prompts, the replies and a file read by a tool. None of the 132 requests (722 kB) contained them.
- Beside usage, Antigravity sends five other events (steps, hooks, tools, errors, ends) that nothing here needs. The tool event has tool names, so
  the adapter must drop everything except `antigravity.gen_ai.usage`.
- **A mistake, corrected:** before this block's rules arrived, a first simple receiver saved the raw requests of one invented conversation in a temporary folder.
  They were deleted, with older raw captures of my own Claude Code and Codex tests, and the receiver was replaced.
- No transcript was opened. A2A's database was not written to by the experiment. A2A's normal hooks did record the invented conversations.

## Speed

CLI, same short prompt, 8 runs each, whole process, in seconds:

| | Median | Range |
|---|---|---|
| Telemetry off | 22.8 | 19.0 to 25.8 |
| Telemetry on | 23.7 | 21.1 to 26.3 |
| On, receiver not there | 24.5 | 20.3 to 86.9 |

The difference is smaller than the variation between runs; 8 runs cannot show a small effect. Not measured in the desktop app.

**Slow or stuck runs.** `agy`'s own log for the 86.9 s run shows it waiting for a tool server of the owner's (MCP), not for telemetry. Two runs right after the limit was reset
got no answer in 4 minutes and were ended by the test. Both had telemetry on. The first was waiting for two such servers the whole time. The second stopped right after
its log said that the sign-in could not be read; **its cause is not known**. The same command worked in every later run.

## Limits

1. Google does not document the variable names. They may change with an update.
2. Usage is lost while the receiver is away for longer. A2A must say "not reported" and never estimate.
3. `website` may also be what the CLI's web interface reports [A]. The surface should be stored as sent and shown as "desktop app" only with
   `antigravity.ide.name` = `antigravity` (seen for the desktop app).
4. The app reads the variables only when it starts. Permanent use needs a user environment variable: a separate approval.
5. Only Gemini Helium and Hydrogen were available in this account. IDE and forked conversations: not tested.

## Restored

App closed (it was closed when the test began), model and project set back, no `OTEL` variable for the user or the computer, no provider setting or A2A file changed. Receiver stopped;
key, conversation ID, test hook and test folder deleted. What stays: the invented conversations in Antigravity's history (at least 10; the desktop one is "System Functionality Test").

## For the production adapter (needs approval)

Accept only the usage event; use the request ID against repeats; store failed calls as unknown; map a subagent through the hook's `rootConversationId`; add a surface column;
turn it on only with a preview, consent and exact undo. Acceptance criteria: section 8 of `docs/ANTIGRAVITY_USAGE_INTEGRATION_AUDIT.md`.
