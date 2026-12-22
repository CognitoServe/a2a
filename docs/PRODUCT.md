# Product

Status: **Approved V1 specification.** Items marked *Open* are unresolved and must not be assumed.

> **Scope change approved 2026-12-21:** features 19–21 (alerts), task descriptions (part of 13) and "full detail" sharing (part of
> 18) move to V1.1 or later. Repository and branch appear only as optional labels (`docs/LABELS_PROPOSAL.md`).

## Long-term vision (revised 2026-12-22)
A self-hosted, **observation-only** platform for AI coding agent observability and transparency: one place to see
which agents run, what they are doing, which need you, and what happened, for an individual and later for a team.
A2A never controls agents. Remote prompt submission, agent control, permission management (approving or denying an
agent's requests) and session termination are **out of scope permanently**, not deferred. The levels are in
`docs/ROADMAP.md` ("Product levels") and Level 1 in `docs/LEVEL_1.md`.

## Highest-priority requirements
1. **Never disrupt someone's agent.**
2. **Never leak sensitive information.**

When any other requirement conflicts with these two, these two win.

## V1 scope
- **Strictly observational.**
- Supported agents: **Claude Code** and **Codex**, running locally.
- **Cloud agent sessions are excluded from V1.**
- Self-hosted; server deployed with a single Docker command.

## V1 features

### Reporter
1. One-command installation and clean uninstallation.
2. Claude Code and Codex hook integration.
3. Common normalized event format.
4. Local secret removal before transmission.
5. Persistent offline event queue.
6. Reporter heartbeat every 30 seconds.
7. Failure isolation from the underlying agent.

### Server
8. Event ingestion and deduplication.
9. Agent session state calculation.
10. Event history with default 30-day retention.
11. Single-command Docker deployment.

### Dashboard
12. Live agent list, prioritizing agents requiring attention.
13. Agent cards showing person, agent, repository, branch, task, status and time, subject to privacy permissions.
14. Session event timeline.
15. Filters by person, repository, agent and status.

### Team
16. Team creation, invitation links and member removal.
17. Admin and member roles.
18. Three sharing levels: **nothing**, **status only (default)**, and **full detail**.

### Alerts
19. Excessive approval waiting time.
20. Agent failure or lost contact.
21. Potential overlapping file modifications across developers.

Alert destinations: **Slack or Discord.** Exact initial implementation order is undecided.

## Agent statuses (approved)

| Status | Meaning |
|---|---|
| Working | Currently performing work. |
| Needs approval | Waiting for permission. |
| Your turn | Finished responding. |
| Failed | Agent turn encountered a failure. |
| Lost contact | Reporter connectivity lost. |
| Ended | Session closed. |

A `Stop` event does **not** establish successful task completion; it only means the agent finished responding
("Your turn").

The mapping from Claude Code and Codex events to these statuses is *Open* and must be established
experimentally. A Claude Code mapping is accepted as D-029 (`docs/ARCHITECTURE.md`, "State engine"). Verified so far: Claude Code `SessionStart` delivery, synchronous and asynchronous (EXP-0.2.1, EXP-0.2.2).

## Privacy
- Secrets are removed locally, before transmission (feature 4).
- Raw agent payloads and secrets are never transmitted (`CLAUDE.md`).
- What each person shares is controlled by the three sharing levels (feature 18); default is status only.
- Agent card fields are shown subject to privacy permissions (feature 13).

## Never in scope (revised 2026-12-22)
- Remote prompting, remote approvals or any permission management, remote termination, orchestration, or any
  other control of an agent, by its owner or by teammates.

## Not in V1 (may come later)
- Cost tracking.
- Additional agent providers.
- Cloud agent sessions.

## V1 acceptance criteria
Feature-level acceptance criteria are defined per roadmap stage in `docs/ROADMAP.md`. Across all of V1:
- All 21 features above are implemented and verified with recorded evidence.
- The reporter never changes agent behaviour, output or exit code, including when A2A components fail.
- No secret or raw agent payload is transmitted or persisted outside the developer's machine.
- Each sharing level exposes exactly the data it permits and no more.

## Open items
- Event-to-status mapping for Claude Code and Codex.
- Definition of each sharing level's exact fields ("status only", "full detail").
- Source of the "task" field on agent cards.
- Secret-detection rules for local secret removal.
- Thresholds: excessive approval wait, lost-contact timeout, overlap detection rules.
- Exact initial implementation order (stated as undecided in the approved specification).
- Identity model for reporters and users.
- Dashboard latency and scale targets.
