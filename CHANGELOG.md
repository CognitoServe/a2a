# Changelog

What changed for a person who uses A2A. Why and how it was tested: [decisions](docs/DECISIONS.md), [experiments](docs/EXPERIMENTS.md).

## 0.2.14 (not released)
**Changed**
- The activity calendar on *Overview* shows a day's prompts, sessions, tokens and active agents as soon as you point at it, or move to it with the arrow keys.
  Tokens that no agent reported are *Unknown*; a `+` means that some are missing. A click or tap still opens the day's conversations.

## 0.2.13 (beta, not released yet)
**Fixed**
- When the history file cannot be written, for example on a full disk, A2A now says so, keeps up to 200 texts waiting and writes each once when it can.
  Texts that could not be kept are counted under *Devices and connections*.
- Certain long texts made the dashboard and, for some seconds, the recording stand still.
- A computer clock that was years ahead for a moment made A2A delete the history as too old. A2A now waits a day before it believes such a leap.
- A stored text that is damaged is shown as damaged, not as if there had been none.

**Security**
- A2A looks for the agents' programs only in the folders of `PATH`, never in the current folder.
- The settings and the list of notifications moved into the folder that only your Windows account can read.
- Changing an agent's settings leaves no temporary copy behind, also when it fails.
- The installer refuses folders outside your user folder, where other accounts could change the program.
- WebView2, Microsoft's program that draws the window, no longer asks Microsoft for test settings. Its own updates stay on; the privacy page says so now.
- Before you turn the history on, A2A says that passwords and keys in your prompts are kept too.

## 0.2.12 (not released)
**New**
- One dashboard in one window, opened directly by the app: Overview, Live agents, Token usage, Parallel activity, Conversations, Projects,
  Activity history, Library, Devices and connections, Settings. No server or account.
- *Parallel activity*: when several agents worked at the same time.
- A refresh button beside the bell shows the same page again with what is known now, with its filters and place kept.
- Token usage can be turned on during setup and under *Devices and connections*.

**Fixed**
- The first conversation after setup, and events and long prompts in the first seconds after a start, were missing from the history.
- Sessions with more than 5,000 events stood still in the live view.
- Updating by clicking through the installer proposed to uninstall first, which disconnected the agents. It proposes *Update* now.
- *Settings* said that token usage is encrypted. It is not, and says so now.
- Uninstalling could leave program files behind.

**Changed**
- Team features are no longer offered in the app. A computer that is connected to a team server stays connected; *Settings* can stop it.
- Overview loads about twice as fast.

## Before the beta
These versions were never released. Only the maintainer used them.

| Version | Main change |
|---|---|
| 0.2.11 | A2A says when it cannot record; test builds keep away from real data |
| 0.2.10 | Where the time went: working, waiting, idle, not recorded |
| 0.2.9 | Token usage page with filters, estimated cost and coverage |
| 0.2.8 | Token usage of Antigravity |
| 0.2.6, 0.2.7 | Starts a team server on the same computer; Apache 2.0 licence |
| 0.2.4, 0.2.5 | Fixes from a security review by the developer |
| 0.2.2, 0.2.3 | Antigravity, projects, library, GitHub, notifications to Slack and Discord. Corrects a mistake: up to 0.2.1, histories were encrypted with a fixed key |
| 0.2.1 | New design |
| 0.1.0 to 0.2.0 | Windows app and installer; accounts and workspaces on the team server |
