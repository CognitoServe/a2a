---
name: a2a-security-review
description: Read-only, evidence-based security and privacy review of A2A code or a proposed change - secrets, raw payloads, logging, injection, file access, auth, tenant isolation, network, dependencies, hook failure isolation and privacy enforcement. Reports findings with severity and remediation proposals; never modifies files.
argument-hint: "[files, directory or change to review]"
disallowed-tools: Edit Write NotebookEdit
---

# A2A security review

Scope: $ARGUMENTS (if empty, review the current uncommitted changes; if there are none, ask what to review).

## Rules
- **Strictly read-only. Never modify, create, move, rename or delete any file, by any mechanism.** This
  includes editing tools and shell commands (for example redirection `>`/`>>`, `tee`, `sed -i`, `mv`, `cp`,
  `rm`, `Set-Content`, `Out-File`, `New-Item`, `Remove-Item`, `git checkout`/`git apply`/`git commit`, package
  installs and formatters). Propose remediations only; the user applies them in a separate, approved step.
- The `disallowed-tools` setting is defence in depth only. It does not restrict shell commands and is not a
  complete security boundary; this read-only rule applies regardless of which tools are available.
- If a check would require writing a file or running code that changes state, do not run it: report the
  finding as *Unverified* and describe the check.
- **Evidence-based.** Every finding cites `file:line` and the code or behaviour that demonstrates it.
  If something cannot be confirmed, label it *Unverified* and state what evidence would confirm it.
- Do not print secrets or sensitive values found during review; reference their location only.
- Do not run commands that transmit data over the network or change system state.

## Checklist
Inspect each area and record either findings or "No issue found (what was checked)". To find every caller of a
sensitive function or every route into a store, the code graph can help when fresh (read-only:
`node .claude/skills/a2a-graph/graph.mjs q callers NAME`); confirm each result in the source.

1. **Secret leakage** — credentials, tokens, keys or env vars in code, logs, events, errors, fixtures.
2. **Raw payload persistence** — any raw hook input, prompt, tool argument, transcript or file content stored or queued.
3. **Unsafe logging** — logs or error messages containing sensitive fields, paths or identifiers.
4. **Input validation** — untrusted hook input, network input and config validated for type, size and schema.
5. **Command injection** — shell command construction, argument quoting, Windows and POSIX path handling.
6. **File-system access** — path traversal, permissions of created files, temp files, writes outside intended directories.
7. **Authentication** — reporter-to-server and user authentication; credential storage.
8. **Authorization** — every server query and action checks permissions.
9. **Tenant isolation** — no cross-team data access paths.
10. **Network transmission** — only allow-listed fields leave the machine; transport security; destinations.
11. **Dependency risks** — new or unnecessary dependencies, known vulnerabilities, supply-chain exposure.
12. **Hook failure isolation** — hook code cannot block, slow, crash or alter the agent; errors contained; timeouts set; no stdout the agent interprets.
13. **Privacy-setting enforcement** — privacy settings enforced locally by the reporter and not overridable by the server.

## Severity
- **Critical:** leaks sensitive data, disrupts agents, or allows unauthorized access now.
- **High:** likely exploitable or likely to cause leakage/disruption under realistic conditions.
- **Medium:** weakness requiring specific conditions; defence-in-depth gap.
- **Low:** hardening or hygiene issue.
- **Info:** observation with no direct risk.

## Report format
For each finding: ID, severity, area, location (`file:line`), evidence, impact, remediation proposal,
verified or unverified. End with a summary table by severity and a list of areas checked with no findings.
