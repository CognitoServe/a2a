# Overnight development checklist (individual V1)

Resume from **Next action**. Detailed evidence lives in EXPERIMENTS.md and DECISIONS.md; this file tracks progress.

## Blocks

| Block | State | Commit | Notes |
|---|---|---|---|
| 4 Usage intelligence | implemented; enabling blocked | 493cc4e | Needs `a2a usage enable --yes` (global agent settings) → owner decision |
| 5 Notifications | done (visual check by owner) | see git log | Off by default; `a2a notify on` |
| 6 Search | done | see git log | Whole-word only (by design: hashed index) |
| 7 Activity analytics | done | see git log | Sessions before Block 1 have no timeline |
| 8 UX review | done (dashboard visual check by owner) | see git log | Built-in browser cannot open the self-signed dashboard |
| 9 Reliability, baselines | pending | | |
| 10 Security audit | pending | | |
| 11 End-to-end validation | pending | | |
| 12 Release preparation | pending | | |

## Blockers (owner decisions)

1. **Token usage collection (Block 4).** Token counts are not in hooks. The only supported source is the agents'
   own OpenTelemetry export, which `a2a usage enable --yes` turns on by editing `~/.claude/settings.json` and
   `~/.codex/config.toml`. Tonight's rules forbid global provider changes and widening collection beyond hooks, so
   the receiver is built and tested but receives nothing until the owner runs that command.

## Known defects

- F2 start-up test (`reporter.test.js`) failed once under a long full-suite run and passes alone. Being investigated
  in Block 9.

## Next action

Block 9: reliability, performance baselines, F2 test flake.
