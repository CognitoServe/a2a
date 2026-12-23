# A2A — AI Agent Control Plane

Self-hosted control plane for monitoring AI coding agents. V1 is strictly observational (Claude Code and Codex).
Details live in `docs/`. This file holds only permanent working rules.

## Before any work
- Read `docs/PROGRESS.md` before starting implementation.
- Work only on the step that has been explicitly approved.

## Top priorities (override everything else)
1. Never disrupt or interfere with an underlying agent's execution.
2. Never leak sensitive information. Never transmit raw agent payloads or secrets.

## Engineering rules
- Apply first-principles reasoning.
- Prefer simple, readable, maintainable implementations.
- Implement exactly one approved step at a time. Never expand the approved scope.
- Understand existing code before modifying it.
- Verify assumptions experimentally; record experiments in `docs/EXPERIMENTS.md`.
- Never introduce unnecessary abstractions or dependencies.
- Never compromise security for convenience.
- Test every implementation before declaring it complete. Never fabricate test results.
- Document significant engineering decisions in `docs/DECISIONS.md`.
- Distinguish verified facts, assumptions and proposals in every report.
- Stop after each approved step and await approval.

## Reporting
- Keep user-facing reports under 200 words unless a critical issue requires explanation. Include only verdict, changes, test counts, bugs fixed, unresolved blockers and decisions requiring approval. Store detailed evidence in project documentation. Avoid repetitive progress narration and large tables.

## Skills
- `/incremental-development` — workflow for implementing an approved step.
- `/a2a-security-review` — evidence-based A2A security review (strictly read-only).
- `/security-review` is Claude Code's built-in command and is intentionally not overridden.
- `/a2a-graph` — local code knowledge graph (Graphify, development only; `docs/GRAPHIFY.md`).

## Code graph (optional)
- For cross-component or architecture questions, check `node .claude/skills/a2a-graph/graph.mjs status` first; if
  fresh, use targeted `... q` lookups (`def`, `callers`, `chain`, `affected`, `tests`) to pick files, then read them.
- Read the actual source before modifying it; verify any relationship the graph suggests. Never load `graph.json`.
- Skip the graph for simple changes; if it is stale or missing, update it or explore normally.
