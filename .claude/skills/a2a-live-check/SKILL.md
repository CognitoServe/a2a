---
name: a2a-live-check
description: Run A2A's live end-to-end check with real Claude Code and Codex sessions on a throwaway team server, including leak search and verified clean-up.
argument-hint: "[--fail-after <step>]"
disable-model-invocation: true
---

# A2A live check

Runs `server/test/live/team-live.ts`: a throwaway PostgreSQL cluster and team server over TLS, three users in two teams,
three devices set up with `a2a.js`, and three real agent sessions at once (two Claude Code, one Codex). It checks
statuses, timelines, labels, revocation, team isolation and sharing; searches the database, reporter files, process output
and PostgreSQL log for the prompt marker, user name, paths and every secret; removes everything; and verifies that
nothing is left and that `~/.claude/settings.json`, `~/.codex/config.toml` and `~/.codex/hooks.json` are unchanged.

Arguments: $ARGUMENTS

## Rules
- Run it only when the user asked for it: it uses the signed-in accounts' quota (three short Haiku and Codex requests).
- Never change the script's checks or skip a failing one to make it pass. Report failures as failures.
- Never delete anything yourself after a run. If the last check names leftovers, report the paths; the user removes them.
- Do not run it while other test suites run: on a busy computer a hook can exceed its 2-second limit.

## Steps
1. Build what changed, one command each, from the repository root:
   `npm --prefix dashboard run build`, `npm --prefix reporter run build`, `npm --prefix server run build`.
2. Run, in the background with a 5-minute limit:
   `node server/dist/server/test/live/team-live.js $ARGUMENTS`
   (`--cli <path to claude.exe>` only if Claude Code is not on PATH.)
3. Report: the last line (`ALL CHECKS PASSED` or the number failed), each `FAIL` line with its step and its `→` hint, and
   the run time. Nothing else.

## Reading the result
- `PROBLEM(S) BEFORE STARTING`: nothing was started; follow each line's fix.
- `FAIL [step] ...`: the step tells where; the `→` line what to look at. After a failure the clean-up still runs and
  is still verified.
- `--fail-after <step>` (preflight, server, accounts, devices, agents, timelines, revocation, isolation, leaks, removal)
  stops on purpose after that step: a test of the clean-up. Exactly one failure is expected.

## Limitations
- Windows only. Needs Claude Code and Codex signed in, Git, and the PostgreSQL binaries the server tests use.
- Claude Code `-p` and `codex exec` only: interactive sessions, the desktop app and Codex's `/hooks` review are not covered.
- A failure in an agent (quota, sign-in) fails the run without saying more than the agent's exit code and answer.
