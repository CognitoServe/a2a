# Architectural Decision Log

Statuses: **Accepted** (approved), **Proposed** (awaiting approval), **Superseded**, **Rejected**.
Proposed technology choices are never recorded as Accepted.

---

## D-001 — V1 is strictly observational
- **Context:** The long-term product includes agent control, but control introduces risk of disrupting agents.
- **Decision:** V1 only observes agents. No remote control, no behaviour modification, no blocking hook decisions.
- **Reasoning:** Observation delivers value while honouring the top requirement: never disrupt an agent.
- **Alternatives:** Ship limited control in V1.
- **Trade-offs:** Less functionality in V1; control features must be designed later on a proven base.
- **Status:** Accepted.

## D-002 — Non-disruption and non-leakage are the top-priority requirements
- **Context:** The product runs alongside developers' agents and sees sensitive data.
- **Decision:** "Never disrupt someone's agent" and "Never leak sensitive information" override all other requirements.
- **Reasoning:** A single disruption or leak destroys trust in a monitoring tool.
- **Alternatives:** Treat them as ordinary non-functional requirements.
- **Trade-offs:** Some features or data may be unavailable; extra testing cost.
- **Status:** Accepted.

## D-003 — V1 supports Claude Code and Codex
- **Context:** Teams use multiple coding agents.
- **Decision:** V1 supports exactly Claude Code and Codex.
- **Reasoning:** Approved product scope.
- **Alternatives:** Claude Code only; more agents.
- **Trade-offs:** Requires a provider-independent event model from the start.
- **Status:** Accepted.

## D-004 — Self-hosted, single-command Docker deployment
- **Context:** Teams must keep agent metadata within their own infrastructure.
- **Decision:** The server is self-hosted and deployed with a single Docker command (V1 feature 11).
- **Reasoning:** Approved V1 specification.
- **Alternatives:** SaaS; native installers.
- **Trade-offs:** Teams operate the server themselves.
- **Status:** Accepted. Container composition and supported hosts remain open.

## D-005 — Privacy enforcement and failure isolation start with the first reporter
- **Context:** Retrofitting privacy and isolation is error-prone.
- **Decision:** Local allow-list privacy enforcement and failure isolation are part of Stage 1, not later stages.
- **Reasoning:** Prevents raw data from ever being persisted or transmitted, even in early builds.
- **Alternatives:** Add privacy in Stage 7.
- **Trade-offs:** Slower first reporter delivery.
- **Status:** Accepted.

## D-006 — Production technology stack remains undecided until evidence exists
- **Context:** No experiments have yet compared languages, databases, transports or frameworks.
- **Decision:** No production stack is selected. Choices require experimental evidence and approval.
- **Reasoning:** Avoids premature commitment and unnecessary dependencies.
- **Alternatives:** Pick a familiar stack now.
- **Trade-offs:** Slower start; prevents early prototyping on a chosen stack.
- **Status:** Accepted. Partly superseded for the local reporter by D-012; server, database, transport and
  dashboard technology remain undecided.

## D-007 — Step-wise, approval-gated workflow
- **Context:** Work is designed and reviewed externally, then implemented by Claude Code.
- **Decision:** Each step is designed with acceptance criteria, implemented and tested by Claude Code with an evidence-based report, then reviewed for correctness, security and architecture before the next step.
- **Reasoning:** Keeps scope tight and every change verified.
- **Alternatives:** Continuous, unreviewed implementation.
- **Trade-offs:** Slower iteration.
- **Status:** Accepted.

## D-008 — Approved V1 status model; Stop is not success
- **Context:** Dashboard and alerts need a shared status vocabulary.
- **Decision:** Six statuses: Working, Needs approval, Your turn, Failed, Lost contact, Ended. A `Stop` event
  means "Your turn" and does not establish successful task completion.
- **Reasoning:** Approved V1 specification; agents can stop without having completed a task.
- **Alternatives:** Treat `Stop` as "Done"/success.
- **Trade-offs:** No V1 status claims task success. Event-to-status mapping is still open.
- **Status:** Accepted.

## D-009 — Cloud agent sessions excluded from V1
- **Context:** Agents can run locally or in cloud sessions.
- **Decision:** V1 observes only locally running Claude Code and Codex sessions.
- **Reasoning:** Approved V1 specification.
- **Alternatives:** Include cloud sessions.
- **Trade-offs:** Teams using cloud agents get no visibility of them in V1.
- **Status:** Accepted.

## D-010 — Three sharing levels with status-only default
- **Context:** Observation must not leak sensitive information between team members.
- **Decision:** Sharing levels are nothing, status only (default) and full detail.
- **Reasoning:** Approved V1 specification; privacy-preserving default.
- **Alternatives:** Full detail by default; per-field settings.
- **Trade-offs:** Less visibility by default. The exact fields per level are open.
- **Status:** Accepted.

## D-011 — Custom security review skill named `a2a-security-review`
- **Context:** A project skill named `security-review` replaces Claude Code's built-in `/security-review`
  command in local sessions (documented skill name-resolution behaviour).
- **Decision:** The project skill is named `a2a-security-review`; the built-in is preserved.
- **Reasoning:** Avoids shadowing a built-in command.
- **Alternatives:** Keep `security-review` and override the built-in.
- **Trade-offs:** Longer command name.
- **Status:** Accepted.

## D-012 — Reporter technology: Node.js, TypeScript (strict), Node.js test runner, npm
- **Context:** Stage 0 showed that Claude Code runs Node.js hook processes reliably on the target machine
  (EXP-0.2.1–0.2.7). The reporter needs a language for hook adapters and local processing.
- **Decision:** The local reporter uses Node.js, TypeScript with `strict` mode, the built-in `node:test` runner
  and npm. Only the reporter is covered; the server stack is not decided here.
- **Reasoning:** Node.js is already required and proven as a hook runtime; TypeScript adds compile-time
  checking; `node:test` and `node:assert` avoid a test-framework dependency.
- **Alternatives:** Plain JavaScript (no type checking); Python (start-up cost unmeasured, not used in
  experiments); Go/Rust single binaries (no evidence yet, extra toolchain); Jest/Vitest (extra dependencies).
- **Trade-offs:** A compile step is needed; TypeScript types give no runtime guarantees, so all untrusted
  input needs explicit runtime validation; Node.js start-up cost per hook is not yet measured.
- **Status:** Accepted (externally approved with Stage 1.1).

---

## Proposed (not approved)

## P-001 — Experimental probes use Node.js built-ins only
- **Context:** Node.js v24.5.0 is installed; `jq` is not. EXP-0.2.1 used a Node built-in-only probe.
- **Decision:** Proposed: continue using Node.js built-ins for Stage 0 experiment scripts.
- **Reasoning:** No dependency installation; JSON parsing available; already proven to run as a hook.
- **Alternatives:** Python (available), PowerShell, Git Bash + jq (jq not installed).
- **Trade-offs:** Not a production-stack decision; Node process start-up cost per hook not yet measured.
- **Status:** Proposed.

## P-002 — Reporter package layout and tooling (Stage 1.1)
- **Context:** Stage 1.1 initializes the repository and the reporter project.
- **Decision:** Proposed: one Git repository at the project root; the reporter is a self-contained npm package
  in `reporter/` (`src/`, `test/`, compiled to `dist/`). TypeScript 7.1.2 (current release, native compiler)
  and `@types/node` 24.19.5 are the only dependencies, both development-only and pinned exactly with a
  committed lockfile; they were installed with `--ignore-scripts`. Tests are compiled with `tsc` and run with
  `node --test`. `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` and related checks are enabled
  in addition to `strict`.
- **Reasoning:** Keeps the reporter isolated from future server and dashboard code; zero runtime dependencies;
  testing the compiled JavaScript tests what will actually run.
- **Alternatives:** A single root package or npm workspaces (premature with one package); TypeScript 6.0.3
  (single package, JavaScript-based, but the older line); running `.ts` tests directly with Node's type
  stripping (no type check of tests).
- **Trade-offs:** TypeScript 7 installs one platform-specific binary package (`@typescript/typescript-win32-x64`
  here) and is a new major release; `@types/node` adds `undici-types`. Four packages in total. Node.js >= 24
  is declared because only v24.5.0 has been tested.
- **Status:** Proposed.

## P-003 — Normalized event schema v1 and hand-written runtime validation (Stage 1.1)
- **Context:** Stage 1.1 defines the internal event schema and its runtime validation.
- **Decision:** Proposed: a closed six-field schema (`schema_version`, `event_id`, `provider`, `session_ref`,
  `event_type`, `observed_at`; see `docs/ARCHITECTURE.md`) validated by a hand-written validator with no
  dependencies. Validation errors contain only a fixed code and a schema field name, never input values or
  unexpected key names. `session_ref` must be 64 lowercase hex characters, which rejects raw provider session
  IDs (UUIDs). Provider-specific definitions live in `src/providers/` and only map event names.
- **Reasoning:** The schema is small enough that a validator library (Ajv, Zod) would add dependencies and
  supply-chain exposure without benefit; error output is fully under control for privacy.
- **Alternatives:** JSON Schema + Ajv; Zod; TypeScript types only (rejected: no runtime check).
- **Trade-offs:** Validation logic must be maintained by hand and kept in step with the TypeScript type (a
  compile-time check ties the field list to the interface). Errors are less descriptive by design.
- **Status:** Proposed.
