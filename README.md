# A2A

**See what your AI coding agents are doing, without getting in their way.**

A2A watches Claude Code, Codex and Google Antigravity on your Windows computer. It shows which session is working, which one
needs your approval and which one has finished. If you want, it also keeps a private, encrypted history of your conversations.
Teams can run their own server to see who is working on what, as far as each person shares it.

A2A only watches. It cannot start, stop, instruct or approve anything for an agent.

> **Status: preview, version 0.2.10.** Windows only. There is no ready-made download yet: you build it yourself, and the
> result is not code-signed. Security was tested by the developer, not by an independent auditor.
>
> A2A is not related to the Agent2Agent (A2A) protocol, and not affiliated with Anthropic, OpenAI or Google.

![Today page: sessions that need you, sessions at work and numbers since midnight](docs/testing/workspace-expansion/screenshots/viewer-today.png)
*Personal history, with made-up data.*

## What you get

**On your own computer, no account or server needed**
- **Today:** what needs you, what is working, what has finished
- **Conversations:** your prompts and the agents' final answers, with search, bookmarks, replay and export
- **Projects and reports** across all three agents, and a library for what you want to keep
- **Token usage:** what Claude Code, Codex and Antigravity report, by time, model, project and session, with an estimate at API list prices and budgets (off until you turn it on)
- **Notifications** in Windows, and in Slack, Discord or a webhook if you add one
- **GitHub:** pull requests, issues and checks of repositories you choose, read-only

**With a team server, optional**
- **Live overview** of sessions on all your computers
- **Workspaces** with invitations and roles; each person chooses what to share
- **Handoffs, notes and standup** for work that passes from one person to another

![Team server overview: one session needs approval, one failed, three are working](docs/testing/design-block-1/after-overview.png)
*Team server, with made-up data.*

## Supported agents

| | Claude Code | Codex CLI | Antigravity |
|---|---|---|---|
| Live status | Yes | Yes | Yes |
| Prompts | Yes | Yes | Yes |
| Final answers | Yes | Yes | No |
| Shows when approval is needed | Yes | Yes | No |
| Shows a failed turn | Yes | No | Not verified |
| Token usage | Yes | Yes | Yes (Windows, 2.39.0 or newer) |

"No" means the agent does not tell A2A. Codex asks you once to trust the hooks: enter `/hooks` in Codex.

## Your data

| What | Where it is |
|---|---|
| Prompts, final answers, conversation titles, library | Only on your computer, encrypted, and only if you turn history on |
| Times, tool categories, project and model names in your history | Only on your computer, not encrypted, in a folder limited to your Windows account |
| Activity such as "started a tool" or "finished", agent versions, and names you give to sessions, folders and computers | On your team server, if you connect to one |
| Commands, tool output, file contents, agents' transcripts | Not collected |

- Your conversations are never sent to the team server. A handoff or note contains what you write in it.
- There is no A2A cloud, and A2A sends nothing to its developer.
- Slack, Discord and webhooks get only the notifications you choose and the reports you send.
- Any program running under your Windows account can read your history. Encryption cannot prevent that.

More: [personal history guide](docs/PERSONAL_GUIDE.md).

## Install

You need Windows 11 (x64), [Node.js 24](https://nodejs.org), Rust with the MSVC toolchain, and the Visual Studio C++ build
tools. Windows 10 should work but is untested.

```powershell
git clone https://github.com/CognitoServe/a2a.git
cd a2a
npm --prefix reporter ci
npm --prefix reporter run build
npm --prefix desktop ci
npm --prefix desktop run build
```

1. Run the installer from `desktop\src-tauri\target\release\bundle\nsis`. It needs no administrator rights.
2. Choose *Just this computer*, or *With a team* if you have a server.
3. Choose the agents to connect, and whether to keep a private history.
4. Start a **new** agent session. Sessions that were already open may not report.

**Something missing?** A2A's window shows whether each agent is connected and when it last reported.

**Remove it** under *Settings > Apps* in Windows. That takes A2A's hooks out of your agents' settings. Your history stays
unless you tick *Also delete my A2A data*.

## Team server

The server runs in Docker with its own PostgreSQL database. With a certificate in `deploy/tls`, start it from this folder:

```powershell
docker compose up -d --build --wait
```

If the server runs on your own computer, *Start monitoring* starts Docker and the server and opens the dashboard.

By default only the same computer can reach it. Certificate, first account, backups and updates:
[deployment guide](docs/DEPLOYMENT.md). For a server on the internet: [hosting guide](docs/HOSTING.md), not yet tried on a real host.

## How it works

```
Claude Code ─┐                                 ┌─▶ encrypted history, on your computer
Codex ───────┼─ hooks ─▶ reporter (background) ┤
Antigravity ─┘                                 └─▶ your team server, if you have one ─▶ dashboard
```

Each agent calls a small hook when something happens. The hook hands the event to the reporter and ends, after two seconds at
most, whether or not A2A is working. If the reporter is not running after a crash, events wait on disk. If you stopped A2A
yourself, nothing is recorded. Times without monitoring are shown, never filled in.

| Folder | Contents |
|---|---|
| `reporter/` | Hooks, background reporter, personal history, command line |
| `desktop/` | Windows app and installer (Tauri) |
| `server/` | Team server (Fastify, PostgreSQL) |
| `dashboard/` | Team dashboard (React) |
| `deploy/` | Backup, certificate and database scripts |
| `docs/` | Guides, decisions and test evidence |

## Known limits

- Windows only for the app; the server is tested with Docker Desktop only.
- The Codex desktop app and its editor extensions are not verified.
- Sign-in with Google and GitHub, mail, Slack, Discord and private GitHub repositories are built, but not yet tested with real accounts.
- Search finds whole words only.
- There are no automatic updates.

## Development

[Development guide](docs/DEVELOPMENT.md) · [Architecture](docs/ARCHITECTURE.md) · [Packaging](docs/PACKAGING.md) ·
[Decisions](docs/DECISIONS.md) · [Progress](docs/PROGRESS.md)

Run `npm test` in `reporter`, `server` and `dashboard`. The server tests need PostgreSQL 18 programs on `PATH`.

## Security problems

Please do not open a public issue for a security problem. A private way to report one is not set up yet.

## Licence

[Apache License 2.0](LICENSE). The programs A2A is built with keep their own licences.
