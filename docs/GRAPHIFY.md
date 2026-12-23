# Graphify: development knowledge graph

Development only. Nothing in the reporter, server, dashboard, their dependencies or the Docker image uses it
(`.dockerignore` admits only `server`, `reporter/src` and `dashboard`). Decision D-058, evidence EXP-4.38.

## Purpose

A local graph of A2A's code (definitions, calls, imports, tests) so that Claude Code can find the files for a
cross-component question with a few targeted lookups instead of reading widely. It picks files; the source decides.

## Version and installation

- Package `graphifyy` (PyPI; the double "y" is the official name, Apache-2.0), pinned **0.9.132**. CLI `graphify`.
- Project-local, in `.graphify/venv` (gitignored); nothing global, no hooks, no `CLAUDE.md` or settings edits by Graphify:

```powershell
python -m venv .graphify/venv
.graphify/venv/Scripts/python -m pip install "graphifyy==0.9.132"
node .claude/skills/a2a-graph/graph.mjs build
```

Not used, on purpose: `graphify install`, `graphify claude install` (writes `CLAUDE.md` and PreToolUse hooks into
`.claude/settings.json`), `graphify hook install` (git hooks), `graphify watch`, any `extract` backend, `add <url>`,
the hosted MCP server.

## Configuration and privacy

Everything goes through `.claude/skills/a2a-graph/graph.mjs`:

- **Allowlist.** Graphify never reads the repository. The script mirrors into `.graphify/src` only files that git
  tracks or would track (gitignored files never), under `reporter/src`, `reporter/test`, `server/src`, `server/test`,
  `server/migrations`, `server/scripts`, `dashboard/src`, `dashboard/proxy`, with extensions `.ts .tsx .mts .js .mjs
  .sql`, minus `node_modules`, `dist`, `graphify-out`, `.git`, `live`, `fixtures`, `.env*` and `.pem .key .crt .cer
  .p12 .pfx .db .sqlite .log .dump .jsonl`. So credentials, environment files, certificates, the deployment's data,
  backups, personal history, transcripts, prompts, logs, queues, build output and Graphify's own files cannot enter.
  `node .claude/skills/a2a-graph/graph.mjs manifest --list` prints the exact files (149 at the time of writing).
- **Offline.** Code-only extraction (local tree-sitter). Graphify runs with `GRAPHIFY_BACKEND=none` (no LLM, including
  its `claude -p` labelling fallback), model API keys removed from its environment, `GRAPHIFY_QUERY_LOG_DISABLE=1`,
  `GRAPHIFY_SKIP_HOOK=1`. Graphify states it has no telemetry. Verified: no TCP connection from any of its 32 processes
  during a full build.
- **Outputs.** `.graphify/src/graphify-out/` (graph, manifest, AST cache) and `.graphify/state.json` (build state), all
  gitignored. Node labels are symbol names; string literals are not stored (a scan for secrets, the user's identifiers
  and the test suite's fake secrets found nothing).

## Skill and commands

`/a2a-graph status | query | trace | impact | refresh | benchmark` (manual only). Underneath, from the repository root:

| Command | Use |
|---|---|
| `node .claude/skills/a2a-graph/graph.mjs status` | version, nodes/edges, build commit, changed files; exit 0 fresh, 1 stale, 2 missing/broken |
| `… update` / `… build` | incremental refresh (only if something changed) / full rebuild |
| `… q def NAME`, `q outline FILE` | where something is defined, a file's symbols |
| `… q callers NAME --depth 2`, `q callees NAME`, `q chain FROM TO` | trace calls |
| `… q affected "NAME" --depth 2`, `q importers FILE`, `q tests NAME` | impact and the tests to run |
| `… q query "<question>" --budget 1500`, `q explain "NAME"` | bounded neighbourhood for an architecture question |

Examples: `q def deriveTitle` → `reporter/src/personal-store.ts:498`; `q importers reporter/src/personal-store.ts` →
`personal.ts` (including its dynamic import) and `personal-viewer.ts`; `q outline reporter/src/discovery.ts`.

## Freshness

The build state records Graphify's version, the branch, HEAD and a SHA-256 of every allowlisted file. `status`
compares file contents, so uncommitted edits, added and deleted files count; a branch switch counts only where content
differs; a different Graphify version, a missing or unparsable graph or missing state make the graph unusable until
`build`. Queries warn when the graph is stale. Refresh at checkpoints (after a step, before an investigation), not
after every edit: `update` took 3–10 s (deletions force a rewrite), `build` about 20 s; neither uses model tokens.

## Benchmark (EXP-4.38)

**Method.** Two of the five planned tasks; for each, two independent fresh agents (Sonnet), same commit, same task
text and the same correctness criteria (the hand-off points named in order, with correct file:line), read-only. One
explored normally; the other had the graph commands and the rule to verify in source. Tokens are the agent totals the
harness reports (input, output and cache not reported separately).

| Task | Ordinary | Graph-assisted | Tokens |
|---|---|---|---|
| T1 Codex discovery and events to the dashboard | 167,281 tokens, 28 tool calls, 40 s | 135,862 tokens, 11 tool calls, 95 s | −18.8% |
| T2 Personal history and privacy boundaries | 170,573 tokens, 27 tool calls, 44 s | 142,982 tokens, 9 tool calls, 90 s | −16.2% |
| Total | 337,854 | 278,844 | **−17.5%** |

**Accuracy:** equivalent; both arms named the same path for T1 and the same guarantees for T2, and both T2 runs found
the same stale comment (fixed). **Overhead:** about 20 s to build and 3–10 s to update, no tokens; the skill text is
read only when invoked. **Time:** the graph runs took about twice as long. Part of that was each query spending ~1.6 s
on two needless Python starts; fixed (a query now takes 0.8 s). The remaining three tasks were not run: one sample per
arm is enough to decide to keep the tool, and another ~0.9 M tokens would not change that decision. Treat the 17.5% as
indicative (n = 1 per task).

## Known limitations

- Code only: documentation is not indexed (semantic extraction of docs would send them to a model). SQL files are
  mirrored but not parsed.
- Static edges: calls through object methods (`store.addEvent`), dynamic dispatch and process boundaries (hook → IPC →
  reporter → HTTP → server → API → dashboard) can be missing; `callers` prints rg-found lines the graph lacks, and
  cross-boundary traces need a Grep at the message type or route.
- `affected` and `chain` need exact symbol names (`def` first).

## Removal

```powershell
Remove-Item -Recurse -Force .graphify
Remove-Item -Recurse -Force .claude/skills/a2a-graph
```

Then delete the "Code graph" section and the `/a2a-graph` line from `CLAUDE.md`, the one-line graph hints in
`.claude/skills/incremental-development/SKILL.md` and `.claude/skills/a2a-security-review/SKILL.md`, and the two
Graphify lines in `.gitignore`. Nothing else on the computer was changed; A2A works the same without it (verified).
