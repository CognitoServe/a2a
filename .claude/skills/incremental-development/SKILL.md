---
name: incremental-development
description: Implement exactly one approved A2A step using a gated workflow - read progress, define acceptance criteria, implement the smallest correct change, test, document verified results, then stop for approval.
argument-hint: "[approved step id or description]"
disable-model-invocation: true
---

# Incremental development

Approved task: $ARGUMENTS

Follow every step in order. Do not skip steps. Do not start a step outside the approved task.

1. **Read project instructions and current progress.**
   Read `CLAUDE.md` and `docs/PROGRESS.md`. Read other `docs/` files only where relevant to the task.
2. **Identify the approved task.**
   State the step being implemented and its boundaries. If the task is not explicitly approved, ambiguous,
   or conflicts with `docs/PROGRESS.md`, stop and ask.
3. **Define acceptance criteria.**
   List measurable criteria, including privacy and failure-isolation criteria where agents or agent data are
   involved.
4. **Inspect relevant code.**
   Read the code and documents affected by the change before modifying anything. For changes that cross
   components, `/a2a-graph` (if fresh) can find the affected files and tests first (`q affected`, `q tests`).
5. **Identify risks and assumptions.**
   List risks (especially agent disruption and data leakage) and assumptions. Mark each assumption as
   verified or unverified; plan how to verify unverified ones.
6. **Implement the smallest correct solution.**
   No new dependencies or abstractions unless approved. No scope expansion.
7. **Execute relevant tests.**
   Run tests that prove each acceptance criterion. Record actual output. Never fabricate results; report
   failures as failures.
8. **Review changes.**
   Re-read the full diff for correctness, security, privacy and scope. Run `/a2a-security-review` when the change
   touches agent data, hooks, files, network, authentication or authorization.
9. **Document verified results.**
   Update `docs/PROGRESS.md`; add experiments to `docs/EXPERIMENTS.md` and significant decisions to
   `docs/DECISIONS.md`. Separate verified facts, assumptions and proposals.
10. **Stop and await approval.**
    Report: verdict, what changed, test counts, bugs fixed, unresolved blockers and decisions requiring
    approval. Do not begin the next step.

**Reporting rule (permanent):** Keep user-facing reports under 200 words unless a critical issue requires
explanation. Include only verdict, changes, test counts, bugs fixed, unresolved blockers and decisions
requiring approval. Store detailed evidence in project documentation. Avoid repetitive progress narration
and large tables.
