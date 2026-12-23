# Overnight development checklist (individual V1)

Resume from **Next action**. Detailed evidence lives in EXPERIMENTS.md and DECISIONS.md; this file tracks progress.

## Blocks

| Block | State | Commit | Notes |
|---|---|---|---|
| 4 Usage intelligence | implemented; enabling blocked | 493cc4e | Needs `a2a usage enable --yes` (global agent settings) → owner decision |
| 5 Notifications | done (visual check by owner) | 2ec97bf | Off by default; `a2a notify on` |
| 6 Search | done | 4a4e3c5 | Whole-word only (by design: hashed index) |
| 7 Activity analytics | done | 811efed | Sessions before Block 1 have no timeline |
| 8 UX review | done (dashboard visual check by owner) | c2dde11 | Built-in browser cannot open the self-signed dashboard |
| 9 Reliability, baselines | done | see git log | EXP-4.46; F2 window widened |
| 10 Security review (internal) | done | see git log | SECURITY_REVIEW_2026-12.md; 2 low fixed |
| 11 End-to-end validation | Claude Code pass; Codex blocked | see git log | EXP-4.49 |
| 12 Release preparation | done (no publishing) | see git log | PERSONAL_GUIDE.md; reproducible build checked |

## Blockers (owner decisions)

1. **Token usage collection (Block 4).** Token counts are not in hooks. The only supported source is the agents'
   own OpenTelemetry export, which `a2a usage enable --yes` turns on by editing `~/.claude/settings.json` and
   `~/.codex/config.toml`. Tonight's rules forbid global provider changes and widening collection beyond hooks, so
   the receiver is built and tested but receives nothing until the owner runs that command.

2. **Codex hook events (Block 11).** `codex exec` produced no events; check hook trust in Codex `/hooks`.
3. **Team dashboard rebuild.** The dashboard text change (Block 8) is committed but the Docker image was not rebuilt
   tonight (deployment change); rebuild when convenient after a database backup (`docs/DEPLOYMENT.md`).

## Known defects

- F2 start-up test: timing window too tight under load; widened (EXP-4.46). Not a product defect.

## Next action

Owner review of the morning report and the blockers above.
