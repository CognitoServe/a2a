# Desktop packaging tests (2026-12-24)

Installer under test: `A2A_0.1.1_x64-setup.exe`; upgrades start from the first build, 0.1.0. Hashes: `SHA256SUMS.txt`.
Computer: Windows 11 Home x64, a normal user, the developer's own machine. Data folder, agent settings and install folder
were isolated; all conversations are synthetic.

## Results on the final installer
- `evidence/lifecycle-results.txt`: 17 of 17 pass. Node.js, npm, Git and Docker were not on PATH.
- `evidence/uninstall-results.txt`: 14 of 14 pass, including that the real deployment was untouched.
- Bundled Node.js 24.24.0: the reporter suite ran on it, 684 of 686. The two failures are time limits, missed while the
  computer was at full load; both pass alone on 24.24.0, and one of them also fails on 24.5.0 under the same load.
- The hook takes the same time on both versions: median 307 ms on 24.5.0, 313 ms on 24.24.0 (`evidence/hook-latency.mjs`,
  30 runs each, computer busy).

| Area | Result |
|---|---|
| Fresh install; launch without Node.js and Docker | Pass |
| First-run setup, reporter start, conversation recorded | Pass |
| Upgrade while running; data, settings, hooks kept | Pass |
| Upgrade killed halfway, then repaired | Pass |
| Uninstall: keep data, delete data, cancel, unreadable agent settings | Pass |
| Team form: bad address and bad code refused; app commands refused to the history window | Pass |
| Exit stops app and reporter; close keeps both; second launch reopens the window | Pass, earlier 0.1.x builds |
| Start at sign-in: registry entry, hidden launch, removal on uninstall | Pass, earlier 0.1.x builds |
| Reinstall over kept data | Pass, earlier 0.1.x builds |
| Clean computer or virtual machine | **Blocked**: Windows Home has no Sandbox and no VM is available |
| Restart of Windows | **Blocked**: would interrupt the owner's work; the hidden launch was run instead |
| Tray icon and menu, by eye | **Not tested**: needs a person |
| Joining a real team server from the window | **Not tested**: the local server's certificate is self-signed. The command behind it is tested in `device-command.test.ts` |
| SmartScreen on a downloaded copy | **Not tested**: the installer is unsigned, so expect a warning |

## Found and fixed while testing
1. Without a server the reporter's queue would fill at 10,000 events and stop personal history (D-066).
2. The first turn after setup could be missed: hooks were added before history was open.
3. Cancelling an uninstall at "A2A is running" came after hooks, and data if ticked, had been removed.
4. Uninstalling went on when the hooks could not be removed, which would leave agents calling a missing program.
5. A closed window kept polling the reporter's status.
6. After a reinstall the window looked healthy although no agent was connected.
7. Command-line wording in the window; no way to join a team after choosing this computer only.

## Screenshots
`I01`, `I02` installer; `A01` first run; `A02` set up; `A03` personal history; `A04` after upgrade; `A05` reinstalled, agents not
connected; `A06` connected; `U01` uninstall options; `U02` A2A still running.

## Repeat
`evidence/lifecycle.ps1 -Base <new folder> -Old <setup> -New <setup>`, then `evidence/uninstall.ps1 -Base <same folder>`. They
use no mouse or keyboard input. Do not start the test copy from Explorer: without the test variables it uses your real data.
