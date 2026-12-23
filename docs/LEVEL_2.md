# Level 2 — Personal transparency (design, awaiting approval)

Status: **items 1 and 2 approved 2026-12-23 and implemented (D-053, EXP-4.33).** Item 3 (OpenTelemetry usage metrics)
is not approved and not implemented. Level 1 works unchanged without Level 2; personal history is off by default.

## Goal

Let one person see, on their own computer, exactly what they asked their agents and what the agents answered, next to
the Level 1 activity timeline, with search, and with full control over retention and deletion. Nothing of this content
ever reaches the shared A2A server or a teammate.

## Sources (official and documented only)

| Data | Claude Code | Codex | Source and status |
|---|---|---|---|
| Exact user prompt | `UserPromptSubmit` hook input `prompt` | `UserPromptSubmit` hook input `prompt` | Documented hook fields (Claude Code hooks reference; Codex hooks docs) |
| Assistant response (final text of a turn) | `Stop` / `SubagentStop` input `last_assistant_message` | `Stop` input `last_assistant_message` (`string \| null`, "if available") | Documented hook fields. Only the turn's final message, not intermediate messages |
| Conversation ID | `session_id` | `session_id` | Hook common field (already used, pseudonymized in Level 1) |
| Turn boundaries | `prompt_id` (common field) | `turn_id` | Documented hook fields |
| Tool activity | Level 1 categories; `tool_input` / `tool_response` exist but are **not** proposed | Same | Tool arguments and outputs are excluded: they hold file contents, commands and secrets far more often than prompts do |
| Timestamps | Hook observation time on the device | Same | As Level 1 (reporter clock, UTC) |
| Usage metrics | OpenTelemetry `claude_code.token.usage`, `claude_code.cost.usage`, `claude_code.api_request` | OpenTelemetry `turn.token_usage`, `codex.sse_event` | Documented; needs exporter settings in the agent's environment (a global settings change, separate approval) |

**Not used:** transcript files (`transcript_path`, `~/.claude/projects/*.jsonl`, `~/.codex/history.jsonl`). Both
vendors say the format is not a stable interface. Also not used: hidden model reasoning, process memory, network
interception, process injection, and any permission bypass. OpenTelemetry's `user_prompt` / `assistant_response`
text events are an alternative source for the same content; hooks are preferred because A2A already runs them, they
need no exporter configuration, and they carry the turn IDs.

**Limits stated to the user:** a response is the turn's final message only (no intermediate text, no tool output);
Codex may give `null`; a prompt typed while the reporter is stopped is lost like any other event; resumed sessions
continue the same conversation ID; partial responses (interrupted turns) have no `Stop` message.

## Architecture

```
hook process ──IPC (existing, owner-only pipe)──► local reporter ──► Level 1 queue ──► shared server (unchanged)
      │                                                │
      └── content fields only if Level 2 is on ───────►└── personal store (local only, never sent)
                                                              ▲
                                    local personal viewer ────┘  (127.0.0.1, same reporter process)
```

- **Separation:** content travels in a separate IPC message type to a separate store. The Level 1 queue, sender and
  server code paths cannot see it (different types; the sender copies an explicit field list, D-045 fix). A test
  asserts no content field ever appears in the queue, server requests, logs or exports.
- **Opt-in:** off by default. Turned on per person and per device with `a2a.js personal on`, which shows exactly what
  is collected and asks for confirmation; `a2a.js personal off` stops collection at once (existing data kept until
  deleted). The hook reads `prompt` / `last_assistant_message` only when the device's setting is on.
- **Storage (as built):** `node:sqlite` (built into Node.js; no new dependency) database in the reporter's owner-only data folder,
  with full-text search (FTS5; verified on Node 24.5). `node:sqlite` is still marked experimental in Node 24: the store
  is isolated behind one module so it can be replaced, and the Level 1 path never loads it. Bounded: 200 MB default cap, oldest sessions removed first; each text capped at
  256 KiB (longer text truncated and marked).
- **Encryption at rest:** content columns encrypted with AES-256-GCM using a key protected by Windows DPAPI for the
  current user (new: the Level 1 session key relies on owner-only ACLs; DPAPI is reachable through PowerShell's
  `ProtectedData`, no dependency). This protects against other accounts and copied disks, not against malware running
  as the same user. Each value's nonce is random; the session, turn and kind are authenticated with it. As built, the search index holds a keyed hash (HMAC-SHA-256) of each word,
  not the words, so search matches whole words only; deleting a conversation removes its entries and rebuilds the index. A full-disk-encrypted device is still recommended.
- **Access (D-057):** fixed port 8796 when free, so the dashboard links to it ("Open personal history", and "Open
  conversation" on the owner's own sessions); the token is kept in that origin's localStorage, a link without a valid
  token shows a locked page. Responses are rendered as Markdown built with `textContent` only.
- **Access (as first built):** a viewer served by the reporter on `127.0.0.1` only, reachable with a per-run random token opened via
  `a2a.js personal open` (no CORS, `Host` and `Origin` checks, no third-party scripts, strict CSP). The token travels in
  the URL fragment, which browsers never send. The team dashboard's Settings only explains the feature; it never
  fetches content. The viewer link changes at every reporter start.
- **Retention and deletion:** configurable retention (default 30 days, like Level 1); delete one session; delete
  everything (`a2a.js personal delete --all`, also in the viewer); export one session or all as JSON for the owner.
  Deletion removes rows, search entries and vacuums the database.

## Data schema (as built, `reporter/src/personal-store.ts`)

| Table | Columns |
|---|---|
| `conversations` | `session_ref` (Level 1 pseudonym, joins the timeline), `provider`, `first_at`, `last_at`, `title` (derived locally from the first prompt, encrypted) |
| `turns` | `session_ref`, `seq`, `turn_key` (provider `prompt_id` / `turn_id`, or none), `prompt_at`, `prompt` (exact, encrypted), `prompt_truncated`, `response_at`, `response` (exact, encrypted, nullable), `response_truncated`, `response_status` (`final` / `none` / `missing`), `activity` (counts per Level 1 category, derived) |
| `timeline` | `session_ref`, `at`, `type`, `activity`: the session's Level 1 events (metadata, not content; schema 2, D-057) |
| `search` | contentless FTS5 index of keyed word hashes |
| `meta` | schema version, key check value |

Not built: editable titles, the `usage` table (item 3, not approved), `SubagentStop` messages (would need a new hook
in the user's Claude Code settings).

Exact provider text and derived values are separate columns and labelled differently in the viewer ("you wrote",
"agent's final message" versus "derived title", "activity summary"). Derived titles come from the first prompt's
first line, locally, without any model call. Duplicates are ignored by `(session_ref, turn_key, kind)`; late events
fill gaps without reordering by arrival time.

## Summaries (D-059)

The viewer's "Current task" panel and each turn's line are derived on request from the stored prompts, final messages
and timeline (`reporter/src/personal-summary.ts`): what you asked (your words), what A2A observed (tool categories,
failures, permission requests), what the agent reports (its words, marked unverified), problems it mentions, the turn
outcome and the session state with its reason. Nothing is guessed: a missing prompt or message shows as missing. They
are as private as the conversation: never stored, never sent, gone when the conversation is deleted, and not shown on
the team dashboard.

## Session names (D-060)

Each conversation is named from your first typed sentence (tidied, never rephrased). You can rename it, go back to the
automatic name, or give it a project label; these stay in the local history, encrypted where they are text you wrote,
and are deleted with the conversation. The team dashboard shows only the repository label set with `a2a label`.

## Privacy risks and controls

| Risk | Control |
|---|---|
| Secrets pasted into prompts or echoed in responses | Opt-in with explicit disclosure; encryption at rest; local only; deletion; optional redaction (below) |
| Accidental upload to the shared server | Separate IPC type, store and code path; field allow-list in the sender; regression tests on queue, sender, logs and exports |
| Another local user or process reading it | Owner-only ACLs (as Level 1), DPAPI key per user, viewer token per run on loopback |
| A malicious web page reading the viewer | Loopback only, random token, `Host` / `Origin` checks, no CORS |
| Unbounded disk use | Size cap, per-text cap, retention purge |
| Teammates seeing it | Not possible by design: nothing is sent; team expansion keeps it out |

**Redaction, honestly:** an optional pattern-based masker (API keys, tokens, private keys, connection strings) can run
before storage. It reduces risk but cannot find every secret, and once it runs the stored text is no longer the exact
text. A2A will therefore offer either exact storage or masked storage per device, never both promises at once; the
default proposed is **exact storage, encrypted, local only**, with masking as an option.

## Compatibility

Claude Code CLI and desktop app (same hooks): prompts and final messages. Codex CLI: prompts and final messages when
`last_assistant_message` is present. Codex desktop app and IDE: not verified. Windows only first, like the reporter.

## Approval requested

1. Read `prompt` (UserPromptSubmit) and `last_assistant_message` (Stop, SubagentStop) from Claude Code and Codex hooks,
   only on devices where the person turned Level 2 on, and store them locally as designed above.
2. Default storage mode: exact text, encrypted at rest, local only (masking optional), 30-day retention, 200 MB cap.
3. Optional, separately: local OpenTelemetry receiver for token and cost metrics (needs exporter settings added to
   the user's Claude Code and Codex configuration, which is a global settings change).
