# Known limitations of 0.2.13

## Installing
- The program and the installer are **not signed**. Windows can warn or block; Smart App Control may refuse it completely.
- Windows 11 x64 only. Windows 10 is untested; there is no build for ARM, macOS or Linux.
- No automatic updates, and A2A does not tell you about a new version.
- Only inside your own user folder. An A2A that is installed elsewhere must be removed (its data stays) and installed again.
- One Windows account at a time: each account needs its own installation.

## What the agents do not tell
- **Antigravity:** no answers, no approval requests, no end of a session. Whether a failed turn is shown is not verified.
- **Codex:** no failed turns. The desktop app and the editor extensions are not verified; the command line is.
- An agent that is ended by force says nothing: its session keeps its last state.
- When an agent goes on by itself after its final message, the live view says *Your turn* until your next prompt.
- Subscription limits (5 hours, week) are not available. Costs are estimates at API list prices, not what you pay.

## Recording
- Nothing from before A2A was connected. Sessions that were already open may be missing.
- While A2A is not running, nothing is recorded. Such times are shown as not recorded.
- While the history file cannot be written, up to 200 prompts and answers wait in memory. More than that, or what waits when A2A is ended by force, is
  lost and counted; on a completely full disk the count itself can be missing.
- If your computer's clock is wrong, conversations recorded meanwhile keep the wrong time. After more than a week without A2A, old ones are deleted a day later.
- Token usage can miss an agent's last request when A2A is off or the computer is very busy, without a sign.
- A session keeps 20,000 events, then only the newest one. Histories from before 0.2.12 can have a marked gap after 5,000.
- The history is kept for 30 days and up to 200 MB. Changing that needs a command ([installation guide](../../INSTALLATION.md#keep-the-history-longer-or-shorter)).

## Using it
- Without the history there is no dashboard.
- Search finds whole words only.
- Branches and project names appear only for folders you gave a name.
- Built, but not tested with real accounts: Slack, Discord, private GitHub repositories.

## Security and privacy
- Any program running under your Windows account can read the history, and could send false token numbers.
- Passwords and keys that you write in a prompt are kept with it.
- Codex runs commands in a sandbox under accounts of its own, which may read Codex's settings and with them the address for token usage. A command could
  send false token numbers there, but cannot read anything.
- Times, token counts, and model and project names are not encrypted.
- The history opens only in the same Windows account. If you lose the account, it cannot be recovered.
- Copies and exports are not deleted with the history.
- No independent security audit.
