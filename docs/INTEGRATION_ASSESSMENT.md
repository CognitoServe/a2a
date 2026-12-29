# Skill and infrastructure integration assessment (P-023)

Status: **item 1 approved and built (D-041, EXP-4.25); items 2 and 3 not approved. Nothing installed.** Assessed 2026-12-22 from the public
READMEs, licenses and (gstack) the first tenth of the setup script. Facts marked *Unverified* were not on the pages read.

## A2A constraints this is measured against
Observation only; no raw prompts, transcripts, commands, file contents or paths (CLAUDE.md, D-040); reporter with no
runtime dependencies (D-012/D-013); no external services; global agent settings unchanged without approval; skills invoked
manually (`incremental-development` has `disable-model-invocation`); Windows first.

## Findings

| Repository | License | What it would need | Fit for A2A |
|---|---|---|---|
| gstack | MIT | Bun 1.3+, Chromium, Node on Windows; `./setup` writes two hooks into `~/.claude/settings.json` and copies skills globally; update check on; cross-model review sends code to another provider by default | Skills useful as ideas; installation conflicts with three constraints |
| mem0 | Apache-2.0 | One LLM call per write, OpenAI defaults, vector store; telemetry *Unverified* | Needs the content A2A never collects |
| graphiti | Apache-2.0 | Python 3.11, several LLM calls per episode, Neo4j/FalkorDB or embedded store; PostHog telemetry on by default | Same; the temporal pattern is useful |
| LangGraph | MIT | Python library (JS separate); LangSmith optional, hosted | Orchestrates agents; V1 must not act on agents |
| Qdrant | Apache-2.0 | Rust server, Docker; default deployment has no authentication; telemetry default *Unverified* | Vector search needs text A2A does not store |

### gstack skills compared with what we have
- `/review` overlaps the built-in `/code-review`; `/qa` overlaps the built-in browser and `run`; `/gstack-ship` overlaps
  our commit and push practice and opens pull requests, which our workflow does not.
- `/plan-eng-review` (architecture, data flow, edge cases, test plan) is the one with no equivalent: `incremental-development`
  checks one step, not a design across steps.
- `/careful` and `/guard` work through a global `PreToolUse` hook on every shell command: an agent-behaviour change.
- No conflict in name with ours. A conflict in practice: gstack skills load automatically by their descriptions (about 2,200
  tokens in every session, per its README) and `/gstack-ship` would bypass "stop and await approval".
- The security skill (`/cso`) and debugging skill (`/investigate`) were removed from gstack, per its README.

## Proposed (in order)
1. **`/a2a-live-check`, a project skill plus one committed script.** EXP-4.21 to 4.24 each needed a new scratch script:
   throwaway TLS team server, enrolled test devices, real Claude Code and Codex runs, a search of every database table for
   paths and prompts, and clean-up. Make that one reviewed script in `server/test/live/`, and the skill the way to run it.
2. **`/a2a-release-check`, a project skill, no code.** Our pre-push routine, written down once: split suites, secret and
   file scan of the commits to be pushed, Docker deployment check, release notes in `docs/V1_RELEASE.md`.
3. **`/a2a-design-review`, a project skill adapted from the idea of `/plan-eng-review`**, written by us, read-only like
   `a2a-security-review`: data flow, privacy boundary, failure isolation, schema and migration effects, test plan. Used
   before a step is approved.
4. **Patterns for later versions, no dependency:** graphiti's facts with validity windows, kept rather than overwritten, if
   label or sharing history must be shown (V1.1); Qdrant-style named filters only if the session list outgrows the indexed
   query (measure first).

All three skills: `disable-model-invocation: true`, in `.claude/skills/`, no hooks, no network beyond what the user starts.

## Rejected
- Installing gstack: global hooks, Bun, Chromium download, update checks and code sent to a second provider.
- Copying gstack skills unchanged: automatic invocation and a ship step without approval.
- mem0, graphiti, Qdrant: they exist to store and search content; A2A's privacy boundary forbids it, and each adds an LLM
  provider or a server.
- LangGraph: orchestration of agents is outside an observational product; Python in a TypeScript codebase.

## Acceptance criteria (for approval of items 1–3)
- No new dependency in any `package.json`; `npm audit` still 0.
- `~/.claude/settings.json` and `~/.codex` unchanged before and after every run (SHA-256).
- Each skill runs only when typed: does not appear in automatic suggestions; frontmatter under 100 tokens each.
- `/a2a-live-check` finishes in under 3 minutes, removes every container, folder and process it made, and fails if any
  table holds a test path or prompt; run twice, same result.
- `/a2a-release-check` stops before any push and pushes nothing itself.
- `/a2a-design-review` modifies no file (verified with `git status` before and after).
