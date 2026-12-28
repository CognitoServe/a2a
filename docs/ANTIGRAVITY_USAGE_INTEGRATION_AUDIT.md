# Antigravity token usage: integration audit (Block 1, 2026-12-28)

**Verdict.** The upstream tracker reads the right numbers from clean records, but A2A should not run, port or vendor it. Since version 2.39.0
(2026-12-08) Antigravity can export its own usage by OpenTelemetry. That gives every field A2A may keep, without opening a transcript, through
the receiver A2A already has for Claude Code and Codex (D-061). **Recommended: use that export.** If its live check fails, fall back to approach B.

**Update (Block 2, same day):** the live check passed for the desktop app and the CLI, see `docs/testing/antigravity-usage/block-2/README.md`. It settles risks 1, 4 and 5
of section 7. The rest of this document is unchanged.

**Update (Block 3, same day):** the adapter is built (D-089, EXP-4.73). It is installed on the owner's computer (0.2.8) and turned on, with the owner's approval.

Each statement is marked where it matters: **[V]** verified here, **[R]** reported by others (source given), **[A]** assumption.

## 1. Upstream project

| | |
|---|---|
| Repository | https://github.com/rhymesofrivia/antigravity-token-usage-tracker |
| Pinned commit | `f0545f185bb1f976ba5dab0afe7bde213f01bef5` (2026-12-17), version 1.5.1 |
| Licence | MIT, Copyright (c) 2026 Furkan Can Türten |
| Code | `scripts/usage_report.py`, about 100 kB, Python 3.8+, standard library only |

Of that file, about 230 lines find and read the records. The rest is reports, a terminal interface, prices and quotas, which A2A does not need.

**Licence duties.** MIT allows approaches A, B and C. Any copy or substantial portion, including a close port, must carry the copyright line and the
full permission notice, in the source and in the installer. It fits A2A's Apache 2.0 licence. The recommended approach uses none of the code, so
nothing is owed.

## 2. How upstream works [V, read in the source]

| Question | Answer |
|---|---|
| Where records are | `~/.gemini/<surface>/brain/<conversation>/.system_generated/logs/`. `ANTIGRAVITY_GEMINI_DIR` replaces `~/.gemini`. |
| Surfaces | `antigravity` = desktop, `antigravity-cli` = CLI, `antigravity-ide` = IDE. Google's hook documentation names the same folders [R1]. |
| Which file | `transcript.jsonl` if it is not empty, else `transcript_full.jsonl`. Never both, and no comparison of the two. |
| Which records | Any with a token field, or of type `PLANNER_RESPONSE`. |
| Model | `model`, trimmed; any text is accepted, otherwise "unspecified". |
| Time | `created_at` (ISO 8601), turned into a **local day** and hour. The exact time is not kept. |
| Conversation | The folder's name: Antigravity's own conversation ID, unprotected. |
| Subagents | Not recognised. One with its own folder counts as an ordinary conversation. |
| Duplicates | Not detected. `step_index` is ignored. |
| Cache | One JSON file in Antigravity's folder. A file with the same size and modification time is not read again; any change reads all of it again. |

### Windows installer (`install.ps1`, read, not run)
Needs Python 3.8+. Copies a plugin into `~/.gemini/config/plugins/token-usage-tracker`, puts `agy-tokens.cmd` into `%LOCALAPPDATA%\agy\bin` or
`~/.local/bin`, and **adds that folder to the user's PATH**. Its one-line form runs whatever `main` holds at that moment, with no version or checksum.
The uninstaller leaves the PATH entry and, unless asked, the cache.

## 3. Fields and their meaning

| A2A's term | Transcript field | Export field (`antigravity.gen_ai.usage`) [R] |
|---|---|---|
| Uncached input | `input_tokens` | `gen_ai.usage.input_tokens` |
| Cached input | `cache_read_tokens` | `gen_ai.usage.cache_read.input_tokens` |
| Cache write | not read by upstream | `gen_ai.usage.cache_creation.input_tokens` |
| Output | `output_tokens` | `gen_ai.usage.output_tokens` |
| Thinking | not read as a count | `antigravity.usage.thinking_output_tokens` (part of output) |
| Model | `model` | `gen_ai.response.model` |
| Time | `created_at` | the record's time |
| Request | `step_index` within a conversation | `gen_ai.response.id` |
| Conversation | folder name | `gen_ai.conversation.id` |
| Surface | folder | `antigravity.surface` |

- **New tokens** = uncached input + output. **Total context** = uncached input + cached input + output. Thinking is never added again.
- **Is the cache inside the input?** Two independent live tests say no, for the transcript [R2] and for the export (raw input 2,257 with 14,153
  cached) [R3]. Upstream assumes the same without checking. Google's **Python SDK** defines its own prompt count the other way, with the cache inside [R4],
  so the two must never be mixed.
- **Not known [A]:** whether input contains cache writes; every reported run had none.

**Missing or unreliable.** Google does not document the transcript's format, and sources disagree: one vendor says it holds no counts [R5], a user saw
none in June 2026 [R6], others read them from October 2026 on [R2]. Old conversations therefore have no counts. Upstream has no real sample either: all
its test records are invented. Its README claims that both files give the same counts; that is not shown.

## 4. Synthetic tests

`docs/testing/antigravity-usage/test_upstream_parser.py`, invented records only. **33 of 33 pass.** 16 of them confirm behaviour that A2A
could use; **17 pin down a gap**, something A2A must not copy. A green "gap" test means the problem was reproduced.

| # | Required test | Result |
|---|---|---|
| 1–3 | Desktop, CLI, IDE found | works |
| 4 | Compact file preferred | works |
| 5 | Full file as fallback | works; **gap:** a compact file without counts hides a full one that has them |
| 6–8 | Input, cached, output | works |
| 9 | Model | works; **gap:** any text is accepted, even a path |
| 10 | Time | formats agree; **gaps:** only the day is kept; a numeric time stops the whole report |
| 11 | Missing counts | a conversation without any is marked; **gap:** a single missing count becomes 0 unnoticed |
| 12 | Broken JSON | skipped |
| 13 | Bad counts | **gaps:** negatives are added; 1.9, "12" and `true` are converted; "many", `[1]`, `1e999` or `NaN` stop the report for all conversations; no upper limit |
| 14 | Repeats | reading twice adds nothing; **gaps:** a repeated record, or history copied to another conversation, counts twice |
| 15 | Several conversations | kept apart; **gap:** subagents are not linked to their parent |
| 16 | Appended records | added once, also after a half-written line; **gaps:** the whole file is read again; a change with the same size and time is missed |
| – | Cache counted once | yes; **gap:** nothing would notice if input included the cache |
| – | Privacy | no text in report or cache; **gaps:** see section 5 |

- The guard in the test file refuses real `.gemini` folders, other programs and the network. It was tried against each and refused all four.
- Upstream's own suite: 24 of 24 pass, on a PATH without `agy`. With the normal PATH **one of its tests starts the real `agy --print /usage`**; the
  guard stopped it before it ran.
- Speed on 100 MB of invented records (busy computer, three runs): Python 1.1–2.9 s for everything, 76–189 ms after one added line, plus 0.7–1.3 s to start Python. A
  throwaway Node.js reader: 0.44–0.61 s, and 2–3 ms for only the added line.

## 5. Security and privacy findings

| ID | Severity | Finding |
|---|---|---|
| AU-01 | Medium | Every record is read and decoded **whole**, with prompts, replies, thinking and tool input. Upstream also looks at `thinking`, `tool_calls` names and `error`. Texts are not kept. |
| AU-02 | Medium | The cache is plain text without its own access protection. It holds full paths (with the Windows user name), raw conversation IDs, tool names, hours of activity and error counts. Not suitable for A2A. |
| AU-03 | Medium | One odd value in one file stops the report for all conversations. |
| AU-04 | Low | Merely reading writes a cache into Antigravity's own configuration folder. |
| AU-05 | Low | The installer changes PATH and runs unpinned code from the internet. |
| AU-06 | Low | `quota`, `full` and `--quota` start the first `agy` on the PATH. |

No hidden network access, no telemetry and no reading of credentials were found; the only program it starts is `agy`.

**Privacy.** Any transcript approach (A, B or C) ends A2A's rule "A2A does not read the agents' own transcript files" (D-053, D-061, D-073), which its
viewer and documentation tell the user. Keeping only counts would not change that: the text passes through A2A's memory. That needs the owner's explicit
decision. The export keeps the rule: Antigravity sends the usage event, and A2A drops everything outside its allow-list. One project saw no prompt or
reply text in the events [R7]; Google does not document this, so the receiver must keep treating all other fields as private.

## 6. Architecture

| | A. Run upstream | B. Port to TypeScript | C. Vendor a part | **D. Antigravity's own export** |
|---|---|---|---|---|
| Reliability | stops on one bad value | can be made strict | as A until patched | one event per request, with an ID |
| Fits A2A's data | no: days, not requests | yes | no | yes: same shape as Claude Code and Codex |
| Maintenance | their releases, their fields | ours; undocumented file format | a fork in Python | small; variable names undocumented |
| Windows | needs Python, often a Store stub | nothing extra | needs Python | nothing extra; needs user environment variables |
| Performance | 0.7–1.3 s start each time | a few ms per change | as A | no files read |
| Dependencies | Python 3.8+ | none | Python 3.8+ | none |
| Privacy | reads all text, writes a readable cache | reads all text, keeps counts | reads all text | **never opens a transcript** |
| Past conversations | yes, where counted | yes, where counted | yes | **no, only from then on** |
| Long term | weakest | breaks when the file changes | weak | official feature |

**Recommendation: D.** It was not on the list of three, but it is better on privacy, duplicates and fit. A and C lose because A2A would need Python, and
because their output cannot be placed by request. **Among A, B and C the choice is B**, written new from the field table, with strict checks.

Evidence for D:
- Google, 2.39.0: traces and logs can be exported "to your own collector" when enabled by environment variables, showing token usage [R8].
- Four projects describe the same event and variables [R3, R7, R9, R10]; the versions they name are `agy` 1.5.27 to 1.6.1. One compared the counts with
  `agy`'s own output: equal [R3].
- The variables: `ANTIGRAVITY_OTEL_ENABLED`, `_LOGS_EXPORTER=otlp`, `_TRACES_EXPORTER=none`, `_EXPORTER_OTLP_PROTOCOL=http/json`, `_EXPORTER_OTLP_COMPRESSION=none`,
  `_EXPORTER_OTLP_ENDPOINT`. A settings file or `.env` does not work for `agy` [R3, R7].
- A2A's receiver already takes JSON logs on 127.0.0.1 behind a secret address, reads the event name from the body, accepts numbers sent as text, stores missing
  counts as unknown and ignores a repeated request [V, `reporter/src/personal-usage.ts`, `personal-store.ts`].

## 7. Known risks

1. **Not tried on Windows or with the desktop app or the IDE.** All live reports used the CLI on macOS or Linux; one does not name its system. Google announced it for the app.
2. The variable names are not documented by Google and may change. The interface must then say "no usage received", not show 0.
3. The variables would be set for the Windows user (`HKCU\Environment`), so every program of that user can read the secret address. That allows false numbers,
   not reading (the limit already accepted in D-083). Setting them changes a user setting: approval, a preview and an exact undo are needed.
4. A failed request reports **zero** tokens [R7]. A2A must store such counts as unknown.
5. A subagent may send its own conversation ID. Hooks know only the main conversation, so A2A would drop its usage unless it learns the link from `rootConversationId`.
6. Forked conversations exist since 2.39.0. With D the request ID prevents double counting; with B this is an open problem.
7. Nothing from before the export was turned on can be recovered.
8. A company or the user may already export elsewhere. A2A must refuse rather than redirect it.

## 8. Acceptance criteria for Block 2 (recommended approach)

**Gate, before any product code:** with the owner's approval, one invented conversation in the desktop app and one in the CLI on this computer. The variables are
set only for the started test program, and the receiver is a separate test receiver. If no usable usage event arrives from the desktop app, stop and report; approach B
then needs a decision about reading transcripts.

1. The live event has request ID, conversation ID, model, time, surface and the counts; the conversation ID equals the one in A2A's hooks.
2. In a turn with cached input, uncached and cached input match Antigravity's own figures and are not counted twice.
3. Only provider, model, counts, time, surface and `session_ref` are stored, plus a keyed hash of the request ID to recognise repeats. A test with invented
   secrets in every other field finds none in the database, logs or diagnostics.
4. A missing, negative, fractional, oversized or malformed count, and every count of a failed request, is stored as unknown and shown as "not reported". It never becomes 0.
5. The same request sent twice, also after a restart, counts once. Two requests with equal counts count twice.
6. One bad record never affects other records, conversations or providers.
7. Subagent usage is added to its main conversation, or is visibly reported as not counted.
8. Turning it on shows the exact change, needs `--yes`, refuses if an export is already set up, and undoes exactly its own change. Uninstalling does the same.
9. With A2A stopped or the address wrong, Antigravity works as before; measured with and without the export.
10. Claude Code and Codex usage is unchanged; every existing reporter test passes; the surface column comes with a tested migration that keeps the data.
11. No transcript is opened, nothing new goes to the server, and no costs, quotas or notifications are added.

## 9. What this block did not do

No real Antigravity folder was opened or listed, no plugin or installer was run, and no setting, PATH, product code, database or running A2A was changed. The clone lies
outside A2A, in a temporary folder. Not verified: anything marked [R] or [A].

## Sources

- R1 https://antigravity.google/docs/hooks
- R2 https://github.com/google-antigravity/antigravity-cli/issues/366 (comment of 2026-10-20: CLI 1.4.2, Linux)
- R3 https://github.com/Ecosystem-Science-Lab/emissions-tracker/pull/125 and issue 122 (CLI 1.6.1, macOS)
- R4 https://antigravity.google/docs/sdk/observability/
- R5 https://arize.com/docs/ax/integrations/platforms/antigravity/antigravity-tracing.md
- R6 https://discuss.ai.google.dev/t/how-to-check-token-usage-in-antigravity-hooks/172967
- R7 https://github.com/Trace-Fleet/tracefleet-health, `brain/codebase/antigravity-otlp.md` (CLI 1.5.27)
- R8 https://antigravity.google/docs/changelog/, version 2.39.0, Improvements
- R9 https://github.com/GoogleCloudPlatform/scion, `harnesses/antigravity/provision.py` (CLI 1.5.31 or newer)
- R10 https://github.com/etopple/token-board, README
