# Privacy

A2A has no cloud, no account of its own and no telemetry. **It sends nothing to its developer.** This page describes version 0.2.13.

## What is recorded, and where

| What | When | Where | Encrypted |
|---|---|---|---|
| Session started, working, waiting, finished, failed; kind of tool (read, edit, command); time; agent version | Once you connect an agent | This computer; also your team's server if you joined one | No |
| Your prompts, the agents' final replies, conversation titles | Only with *private history* on | This computer only | Yes |
| Project, branch and model names, and times in the history | With private history on | This computer only | No |
| Token numbers, model, time | Only with *token usage* on | This computer only, in the history | No |
| Names you give to folders, sessions and this computer | When you give them | This computer; also your team's server if you joined one | No |
| Library, and addresses and tokens you add | When you add them | This computer only | Yes |
| Notifications A2A showed you (agent, kind, project name; no conversation text) | When it shows one | This computer only | No |

In a team you can choose to share how many sessions, prompts and tool runs you had. Token numbers and costs are never shared.

**If a prompt contains a password or key, it is kept too,** as you wrote it: A2A does not look for secrets in your texts. You can delete that conversation.

**Never recorded:** what a command was, its output, file contents, the agents' hidden reasoning, and the agents' own transcript files.
A2A does not open transcripts. It passes through the hook data the agent hands it, keeps the fields above and drops the rest.

## What leaves this computer
Nothing of yours, unless you turn on one of these:
- **A team server** you connect to: the activity in the first row and the names you gave. Never prompts, replies, commands, file names or contents.
  Your team sees as much of it as you choose. Handoffs and notes contain what you write in them.
- **Slack, Discord or a webhook** you add: the notifications you choose, and a report when you press *Send*.
- **GitHub** repositories you choose: A2A reads their pull requests, issues, commits and checks. It cannot change anything there.
- **Installing:** if Windows' WebView2 is missing, the installer gets it from Microsoft. Windows 11 has it.
- **WebView2 itself:** it is Microsoft's program that draws A2A's window. While the window is open it can ask Microsoft for its own updates. It passes on
  nothing that A2A shows or keeps.

## What A2A changes on your computer
- **Hooks** in the settings of the agents you connect (Claude Code `settings.json`, Codex and Antigravity `hooks.json`).
- **Token usage, only if you turn it on:** an address on this computer in the telemetry settings of Claude Code and Codex, and six environment
  variables of your Windows account for Antigravity. If those settings are already used for something else, A2A leaves them alone.
- **Start at sign-in,** only if ticked: one entry for your Windows account.

Your other settings stay. Turning a choice off, or uninstalling, takes A2A's entries out again.

## Keeping and deleting
- History is kept for 30 days by default (and up to 200 MB); you can change both. Older conversations are deleted automatically.
- You can delete one conversation, or everything. Exports are readable: treat them as private.
- **Uninstalling keeps your history** unless you tick *Also delete my A2A data*.
- A team server keeps activity for 30 days by default. Its administrator can change that.

## Limits you should know
- Any program running under your Windows account can read the history, as you can.
- Files you copy elsewhere, such as backups and exports, are not deleted with the history.
- Your agents send your prompts to their own providers. That is between you and them; A2A does not change it.
- If someone else administers your team's server, they can see the activity it receives, whatever your team can see.

Questions: [SUPPORT.md](SUPPORT.md). Security problems: [SECURITY.md](SECURITY.md).
