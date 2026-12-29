# A2A

**See what all your AI coding agents are doing, in one private dashboard on your own computer.**

> **Beta, version 0.2.12, Windows 11.** The installer is **not code-signed**, so Windows will warn you about it. Security was tested by the
> developer, not by an independent auditor. A2A is not related to the Agent2Agent (A2A) protocol, and not affiliated with Anthropic, OpenAI or Google.

![Overview: one session needs approval, one failed, three are working](docs/testing/unified-dashboard/screenshots/01-overview.png)
*All pictures show invented data.*

## Why

If you run Claude Code, Codex and Google Antigravity side by side, you know these:
- An agent has been waiting for your approval for twenty minutes, in a window you were not looking at.
- You know you solved this last week, but not in which agent, or in which session.
- You cannot say how many tokens a day or a project took.

A2A answers them in one place. **It only watches:** it cannot start, stop, instruct or approve anything for an agent.

## What you get

- **One monitor for all agents:** who is working, who needs you, who has finished or failed, with Windows notifications if you want them
- **Conversation history:** your prompts and the agents' final answers, with search, bookmarks, replay and export
- **Token usage:** by time, agent, model, project and session, with an estimate at API list prices, and budgets
- **Projects:** the work of all agents on one project, with branches, a timeline and reports; GitHub pull requests and checks if you connect it, read-only
- **Parallel activity:** when several agents worked at the same time
- **Local first:** no account, no cloud, no server. History and token usage are off until you tick them.

| Live agents | Token usage |
|---|---|
| ![Live agents, grouped by what they need](docs/testing/unified-dashboard/screenshots/02-live.png) | ![Tokens per day by agent](docs/testing/unified-dashboard/screenshots/03-usage.png) |
| **Parallel activity** | **Conversations** |
| ![One line per session over a day](docs/testing/unified-dashboard/screenshots/04-parallel.png) | ![A conversation with its prompt and state](docs/testing/unified-dashboard/screenshots/05-convos.png) |

## Install

1. Get the installer from [Releases](https://github.com/CognitoServe/a2a/releases). If none is listed yet, [build it yourself](docs/DEVELOPMENT.md).
2. Check it and run it as the [installation guide](docs/INSTALLATION.md) describes. It needs no administrator rights and no other software.
3. Tick the agents to connect, and whether to keep a history and token usage.
4. Start a **new** agent session. Sessions that were already open may not report.

Removing A2A takes its entries out of your agents' settings again.

## Supported agents

| | Claude Code | Codex CLI | Antigravity |
|---|---|---|---|
| Live status | Yes | Yes | Yes |
| Prompts | Yes | Yes | Yes |
| Final answers | Yes | Yes | No |
| Shows when approval is needed | Yes | Yes | No |
| Shows a failed turn | Yes | No | Not verified |
| Token usage | Yes | Yes | Yes (2.39.0 or newer) |

"No" means the agent does not tell A2A. Codex asks you once to trust the hooks: enter `/hooks` in Codex.

## Your data

- Prompts, answers, titles and your library are **encrypted on your computer**. Times, token counts, and project and model names are not
  encrypted, in a folder limited to your Windows account.
- A2A sends nothing to its developer. Data leaves your computer only through services you add: Slack, Discord, a webhook, GitHub or a team server.
- Commands, their output, file contents and the agents' transcript files are never recorded.
- **Any program running under your Windows account can read your history.** Encryption cannot prevent that.

Everything in detail: [PRIVACY.md](PRIVACY.md).

## Personal and team

**The beta is for one person.** The app works on your computer alone and offers no team features.

This repository also contains a team server from earlier work: a separate dashboard where people see each other's agent status, as far as
each one shares it. It needs Docker and an account, and never receives prompts, answers or token usage. It is not part of the beta and is
not being developed at the moment ([deployment guide](docs/DEPLOYMENT.md)).

## Known limits

- Windows 11 x64 only. Windows 10 should work but is untested.
- No automatic updates. The installer is unsigned, and Windows can block it.
- The Codex desktop app and editor extensions are not verified.
- Slack, Discord and private GitHub repositories are built, but not tested with real accounts.
- Search finds whole words only.

The full list: [known limitations](docs/testing/beta-release/KNOWN_LIMITATIONS.md).

## How it works

```
Claude Code ─┐
Codex ───────┼─ hooks ─▶ reporter (background) ─▶ history on your computer ─▶ dashboard
Antigravity ─┘
```

Each agent calls a small hook when something happens. The hook hands the event over and ends, after two seconds at most, whether or not
A2A is working. Times without monitoring are shown, never filled in.

| Folder | Contents |
|---|---|
| `reporter/` | Hooks, background reporter, history, dashboard |
| `desktop/` | Windows app and installer (Tauri) |
| `server/`, `dashboard/`, `deploy/` | Team server, its dashboard, its scripts |
| `docs/` | Guides, decisions and test evidence |

## Take part

Tell us how it went: [open an issue](https://github.com/CognitoServe/a2a/issues/new/choose). Issues are public, so leave out private text.
Code: [CONTRIBUTING.md](CONTRIBUTING.md) and the [development guide](docs/DEVELOPMENT.md). Help: [SUPPORT.md](SUPPORT.md).
Security problems: [SECURITY.md](SECURITY.md), not a public issue. What changed: [CHANGELOG.md](CHANGELOG.md).

## Licence

[Apache License 2.0](LICENSE). The programs A2A is built with keep their own licences; the installer brings the list.
