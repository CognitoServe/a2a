# Token usage (Level 2 Block 4, D-061)

Token usage in the personal viewer (**Usage** button). It is local only, kept in the personal history, and deleted with
each conversation. It is collected only while personal history is
recording.

## Where the numbers come from

Hooks carry no token counts, and A2A never reads transcript files. Both agents can export their own usage through
OpenTelemetry (OTLP logs over HTTP/JSON). A2A's reporter receives that export on `127.0.0.1:8797` and keeps a
fixed allow-list of fields from exactly two events. Everything else is dropped unread: account, email, organization,
host name, other events, and any prompt or tool field.

## Capability matrix (verified 2026-12-23/24, Claude Code 2.1.168, Codex CLI 0.179.0; EXP-4.41)

| Metric | Claude Code | Codex CLI |
|---|---|---|
| Source | `claude_code.api_request` log event | `codex.sse_event`, `event.kind = response.completed` |
| Granularity | per API request; `prompt.id` per typed prompt | per model response; no turn ID |
| Input tokens | reported, **excludes** cache read and write | reported **including** cached; A2A shows input − cached (*locally calculated*) |
| Output tokens | reported | reported |
| Cache read | `cache_read_tokens`, reported | `cached_token_count`, reported |
| Cache write | `cache_creation_tokens`, reported | `cache_write_token_count`, reported |
| Reasoning tokens | not reported | `reasoning_token_count`, reported (part of output) |
| Model | reported (`model`) | reported (`model`) |
| Session | `session.id` (= hook `session_id`) | `conversation.id` (= hook `session_id`) |
| Request ID (deduplication) | `request_id` | none; A2A uses a hash of session, time and counts |
| Cost | `cost_usd`: Claude Code's own estimate at API list prices (*provider estimate*) | not reported; no verified price, so none is shown |
| Plan limits (5-hour, weekly) | not in telemetry; only in the status line JSON (`rate_limits`) | not in telemetry |
| Turn placement | by time, within the turn's prompt-to-next-prompt span | same |

Verification:
- Claude Code: the telemetry matched the run's own `usage` and `modelUsage` exactly, including a resumed turn
  and two concurrent sessions on two models.
- Codex: (input − cached) + output equalled the "tokens used" figure Codex printed (4,110 and 4,214).

## Labels in the interface

- Provider-reported: input, output and cache numbers for Claude Code; output, cache and reasoning numbers for Codex.
- Locally calculated: Codex input without cache; all totals and averages.
- Estimate: Claude Code's `cost_usd`, shown as an "API-equivalent estimate". It is not a Pro, Max or ChatGPT
  subscription bill.

A missing or malformed number is stored as unknown, never zero. Each sum shows how many requests lacked a number.

## Turning it on

`a2a usage` shows the state. `a2a usage enable` shows the change, and `--yes` applies it:

- **Claude Code** (`~/.claude/settings.json`, `env` block):
  - `CLAUDE_CODE_ENABLE_TELEMETRY=1`
  - `OTEL_LOGS_EXPORTER=otlp`
  - `OTEL_METRICS_EXPORTER=none`
  - `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`
  - `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT=http://127.0.0.1:8797/<secret>/v1/logs`
  - Claude Code ignores these variables in project settings.
- **Codex** (`~/.codex/config.toml`, between A2A marker lines):
  - `[otel] exporter = { otlp-http = { endpoint = "…/<secret>/v1/logs", protocol = "json" } }`
  - `log_user_prompt = false`

Both refuse to change a file that already exports telemetry elsewhere. `a2a usage disable --yes` removes exactly
what was added. New sessions pick up the change. An open viewer page needs its new link afterwards.

The secret is made on this computer when usage is enabled and removed when it is disabled for both agents (D-083).
Without it A2A does not listen on 8797. Settings from an older A2A have none: run `a2a usage enable --yes` again.

If A2A is not running, the agents keep working. Verified: a Claude Code run with an unreachable endpoint answered
normally in 5 s.

## Limits

- **No plan limits.** Neither agent's telemetry reports subscription limits, and A2A does not infer them from token
  counts. Claude Code gives them only to a status-line command. Reading them that way would mean taking over the
  person's `statusLine` setting: a possible later, separately approved step.
- **Not retroactive.** Usage from before the export was turned on is not available.
- **Sessions without telemetry.** Desktop apps follow the same settings only where they read these files. This is
  not verified.
- **Local trust.** A program that can read the agents' settings files can read the secret and add false numbers. It cannot
  read anything through the receiver, push out conversations or hold up the agents (EXP-4.59).
- **Amounts.** At most 100,000 requests are kept, the oldest go first; they do not count towards the history's size limit.
