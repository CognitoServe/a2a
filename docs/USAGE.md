# Token usage (Level 2 Block 4, D-061)

**Token usage** in the dashboard's sidebar; today's sums are also on **Overview**. Turn it on during setup or in **Devices and connections**. It is local only, kept in the personal history, and deleted with
each conversation. It is collected only while personal history is
recording.

## Where the numbers come from

Hooks carry no token counts, and A2A never reads transcript files. All three agents can export their own usage through
OpenTelemetry (OTLP logs over HTTP/JSON). A2A's reporter receives that export on `127.0.0.1:8797` and keeps a
fixed allow-list of fields from exactly three events. Everything else is dropped unread: account, email, organization,
host name, other events, and any prompt or tool field.

## Capability matrix (EXP-4.41, 4.72, 4.75: Claude Code 2.1.358, Codex CLI 0.179.0, Antigravity app 2.42.0 and CLI 1.6.4)

| Metric | Claude Code | Codex CLI | Antigravity |
|---|---|---|---|
| Source | `claude_code.api_request` log event | `codex.sse_event`, `event.kind = response.completed` | `antigravity.gen_ai.usage` log event |
| Granularity | per API request; `prompt.id` per typed prompt | per model response; no turn ID | per model call, subagents included; no turn ID |
| Input tokens | reported, **excludes** cache read and write | reported **including** cached; A2A shows input − cached (*locally calculated*) | reported, **excludes** cached input |
| Output tokens | reported | reported | reported, **includes** thinking |
| Cache read | `cache_read_tokens`, reported | `cached_token_count`, reported | reported |
| Cache write | `cache_creation_tokens`, reported | `cache_write_token_count`, reported | not reported (always 0, also when a cache was made) |
| Reasoning tokens | not reported | `reasoning_token_count`, reported (part of output) | thinking tokens, reported (part of output) |
| Model | reported (`model`) | reported (`model`) | reported; the app may add an ending such as `-tiered-high`, which has no price here |
| Session | `session.id` (= hook `session_id`) | `conversation.id` (= hook `session_id`) | conversation ID (= hook ID) |
| Request ID (deduplication) | `request_id` | none; A2A uses a hash of session, time and counts | response ID, kept only as a keyed hash |
| Cost | `cost_usd`: Claude Code's own estimate at API list prices (*provider estimate*) | not reported; A2A estimates it from the price list (D-090) | not reported; A2A estimates it from the price list (D-090) |
| Plan limits (5-hour, weekly) | not in telemetry; only in the status line JSON (`rate_limits`) | not in telemetry | not in telemetry |
| Turn placement | by time, within the turn's prompt-to-next-prompt span | same | same |

Verification:
- Claude Code: the telemetry matched the run's own `usage` and `modelUsage` exactly, including a resumed turn
  and two concurrent sessions on two models.
- Codex: (input − cached) + output equalled the "tokens used" figure Codex printed (4,110 and 4,214).

## Labels in the interface

- Provider-reported: input, output and cache numbers for Claude Code; output, cache and reasoning numbers for Codex; input, cached input,
  output and thinking for Antigravity.
- Locally calculated: Codex input without cache; all totals and averages.
- Estimate: Claude Code's `cost_usd`; for Codex and Antigravity the reported tokens times the providers' standard list prices
  (`reporter/src/api-prices.ts`, read on 2026-12-28). It is not what a Claude, ChatGPT or Google subscription charges.

A missing or malformed number is stored as unknown, never zero. On the page "–" means no request reported it and "+" that some did not.

## How the page counts (D-090)

- Input = new input + cached input + cache creation. Total = input + output. Reasoning is part of output and is not added again.
- Cache hit = cached input ÷ input.
- Cache savings = the same tokens at the full input price, minus the estimated cost. Writing the cache costs extra, so it can be negative. For Claude
  Code it is given only where its own estimate fits the list price (not in fast mode, for example).
- A model without a known price has no estimate. Gemini has none from 2027-01-12: Google then charges for cache writes, which Antigravity does not report.
  Antigravity's `gemini-4-helium` is **assumed** to be the `gemini-helium` of Google's price page. A request over 272,000 input tokens (GPT) or
  100,000 (Haiku 5.5) has the higher price of that page.
- **Updating prices:** change `api-prices.ts` and its date `PRICES_READ` together. Old requests are then shown at the new prices, too.
- "Partial" names the sessions of the period that sent no usage, per agent.
- **Can be lost without a sign:** Claude Code waits about 2 seconds for its last export when it exits. If A2A is not running, or the computer is too busy to answer
  in that time, that request is missing and the page cannot know it (EXP-4.75). A2A does not make the agent wait longer.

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

The secret is made on this computer when usage is enabled and removed when it is disabled for all agents (D-083).
Without it A2A does not listen on 8797. Settings from an older A2A have none: run `a2a usage enable --yes` again.

If A2A is not running, the agents keep working. Verified: a Claude Code run with an unreachable endpoint answered
normally in 5 s.

## Limits

- **No plan limits.** No agent's telemetry reports subscription limits, and A2A does not infer them from token
  counts. Claude Code gives them only to a status-line command. Reading them that way would mean taking over the
  person's `statusLine` setting: a possible later, separately approved step.
- **Not retroactive.** Usage from before the export was turned on is not available.
- **Sessions without telemetry.** Desktop apps follow the same settings only where they read these files. This is
  not verified.
- **Local trust.** A program that can read the agents' settings files can read the secret and add false numbers. It cannot
  read anything through the receiver, push out conversations or hold up the agents (EXP-4.59).
- **Amounts.** At most 100,000 requests are kept, the oldest go first; they do not count towards the history's size limit.
