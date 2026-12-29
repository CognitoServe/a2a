# Contributing

Bug reports from real use help most. For anything larger than a small fix, please open an issue first, so that you do not
work on something that cannot be taken in.

## What A2A will not do
These are the point of the project, not gaps:
- It only watches. No starting, stopping, instructing or approving of agents, locally or remotely.
- Hooks never slow an agent down or change what it does; if A2A fails, the agent must not notice.
- No reading of transcripts, no undocumented provider interfaces, no telemetry to the developer.
- Unknown stays unknown: no invented numbers, no productivity scores.

## Build and test
You need Windows 11, Node.js 24, and for the app Rust (MSVC) and the Visual Studio C++ build tools; for the server tests PostgreSQL 18
programs on `PATH`. Details: [development guide](docs/DEVELOPMENT.md).

```powershell
npm --prefix reporter ci
npm --prefix reporter test
npm --prefix reporter run lint
```
The same works for `server` and `dashboard` (`lint` in `reporter` covers all of them).

**Do not test on your real data.** Set `A2A_DESKTOP_ROOT`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `A2A_ANTIGRAVITY_DIR` to new folders first.
The test build of the app refuses to start without them.

## A change
- One subject per pull request, with a test that fails without it. All checks must pass.
- Say what you tried and what you did not.
- New dependencies need a reason: the reporter has none, on purpose.
- Only invented data in tests and pictures: this repository is public. `git config core.hooksPath .githooks` lets Git check each commit for secrets and private files.
- Commits show your e-mail address to everyone; GitHub offers one that hides it.

By contributing you agree that your work is under the [Apache License 2.0](LICENSE), as its section 5 says.
