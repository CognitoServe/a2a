---
name: a2a-graph
description: A2A development knowledge graph (Graphify, code only, local) - status, query, trace, impact, refresh and benchmark. Use for architecture questions, cross-component tracing and change impact; then read the real source before editing.
argument-hint: "status | query <question> | trace <from> <to> | impact <symbol or file> | refresh | benchmark"
disable-model-invocation: true
---

# A2A knowledge graph

Request: $ARGUMENTS

All commands run from the repository root through one script, which checks freshness, reads only the graph built
from allowlisted source files, and keeps Graphify offline (no LLM backend, no API keys, no query log). Details and
limits: `docs/GRAPHIFY.md`. Never read `graph.json` or other `graphify-out/` files into context.

`G` below means `node .claude/skills/a2a-graph/graph.mjs`.

## Always first
Run `G status`. Exit 0 fresh: continue. Exit 1 stale: run `G update` when the changed files matter to the question,
otherwise continue and treat results for the listed files as possibly outdated. Exit 2 (missing, broken, not
installed): say so and use ordinary source exploration instead; do not install anything without the user's approval.

## Commands
- **status:** `G status` (version, nodes and edges, build time and commit, changed files, limits). Report it.
- **query:** find the files and symbols, then read only those.
  - `G q def NAME`: where NAME is defined (file:line).
  - `G q outline FILE`: a file's symbols with lines.
  - `G q query "<question>" --budget 1500`: a bounded neighbourhood for an architecture question. Raise the budget
    only when the answer says it was truncated and the cut part matters.
  - `G q explain "NAME"`: a node and its connections.
- **trace:** execution flow across components.
  - `G q chain FROM TO`: the shortest call path; `G q callees NAME` and `G q callers NAME --depth 2` step by step.
  - Flows that cross a process boundary (hook to reporter over IPC, reporter to server over HTTP, server to dashboard
    over the API) have no call edge: trace each side, then join them at the message type or route name with Grep.
- **impact:** what a change touches.
  - `G q affected "NAME" --depth 2`, `G q importers FILE`, `G q callers NAME --depth 2`.
  - `G q tests NAME`: tests that exercise it; run those, not the whole suite.
- **refresh:** `G update` after meaningful changes (incremental; only when files changed); `G build` after a Graphify
  upgrade, a branch switch with many changes, or when status says the graph is broken.
- **benchmark:** follow "Benchmark method" in `docs/GRAPHIFY.md`: same model, effort and commit, fresh contexts, same
  task text and correctness criteria; record only measured numbers, label proxies as proxies.

## Rules
- The graph finds candidates; the source decides. Verify every relationship you rely on by reading the code (callers
  through object methods, dynamic imports and IPC or HTTP boundaries can be missing; `callers` prints rg-found lines
  the graph lacks).
- Skip the graph for small changes where one Grep or Read is cheaper.
- Do not invoke other skills from here. Do not run `graphify install`, `graphify claude install`, `graphify hook
  install` or `graphify extract` with a backend: they change settings, add hooks or send code to a model.
