# Phase 2 tests (2026-12-24)

Accounts, workspaces, onboarding and the desktop app 0.2.0. All people, addresses and conversations are made up. Windows 11
Home x64, the developer's computer. The app ran under a test identity, beside and without touching the installed A2A.

## Results
| Check | Result | Evidence |
|---|---|---|
| End to end: server, two browsers, desktop app, synthetic agents | 51 of 51 | `evidence/e2e-results.txt` |
| Install, upgrade, reinstall, uninstall | 19 of 19 | `evidence/installer-results.txt` |
| Hosted setup with Caddy, run locally | Works after one fix | `docs/HOSTING.md`, `evidence/hosted-test.yaml` |
| Dashboard unit tests | 92 of 92 | `npm test` in `dashboard` |
| Server suite | 424 of 424 | `npm test` in `server` |
| Reporter suite | 683 of 686, then the other 3 alone: 3 of 3 | `npm test` in `reporter`. The three are time limits, missed while the computer was at full load |

The release installer `A2A_0.2.0_x64-setup.exe` (`SHA256SUMS.txt`) has the same source and bundled files as the tested build.
It differs in name, optimisation and compression, and was **not itself installed**: that would replace the owner's A2A.

## Requested scenarios
| Scenario | Result |
|---|---|
| Registration, login, logout, session persistence | Pass |
| First-time onboarding, also interrupted and resumed | Pass |
| Agent detection, connection, "set up" against "reporting" | Pass, with synthetic agents |
| Device enrollment, revocation, reconnection | Pass |
| Workspace creation, invitation by mail and link | Pass |
| Several users, role permissions | Pass |
| Live teammate visibility, sharing nothing, hidden projects | Pass |
| Cross-workspace isolation | Pass |
| Offline: local history continues, events arrive afterwards | Pass |
| Private history isolation | Pass |
| Sign-in with real Google and GitHub | **Blocked**: needs clients created by the owner. A local stand-in was used |
| Real mail delivery | **Blocked**: needs a mail provider |
| Public server | **Blocked**: needs approval, a server and a domain |
| Another physical computer | **Blocked**: none available |
| Codex approving the hooks itself | **Blocked**: only the owner can do this in Codex |
| Upgrade from the published 0.1.1 build | **Not run**: it would collide with the owner's installed A2A. The same steps were tested between two test builds |

## Screenshots
`D01`–`D09` desktop app: welcome, choice, approval code, agents, check, home, offline, revoked. `P01`–`P09` browser: sign-in,
sign-up, first workspace, approving a computer, invitations, joining, team, live agents, settings.

## Incident during testing
An early version of `e2e.mjs` stopped every `A2A.exe` in its cleanup and closed the owner's installed app once (16:42). Its
reporter kept running, so nothing was missed, and the app was started again a minute later. Tests now use their own identity
and stop only the process they started.

## Repeat
```powershell
cd desktop; npm run stage; node scripts/build-test.mjs
node docs/testing/phase-2/evidence/e2e.mjs D:\A2A\desktop\src-tauri\target-test\release\A2ATest.exe <new folder>
```
