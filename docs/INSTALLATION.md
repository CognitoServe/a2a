# Install, update and remove A2A

For Windows 11 (x64). Windows 10 should work but is untested. You need no administrator rights, no account and no other software.
At least one of the agents should be installed: Claude Code, Codex or Antigravity.

## 1. Check the download
From [Releases](https://github.com/CognitoServe/a2a/releases) take `A2A_<version>_x64-setup-UNSIGNED.exe` and `SHA256SUMS.txt`. Then, in PowerShell:

```powershell
Get-FileHash "$env:USERPROFILE\Downloads\A2A_0.2.13_x64-setup-UNSIGNED.exe"
```

The long number must be the one in `SHA256SUMS.txt`. If it is not, delete the file. A matching number means the download is complete and
unchanged. It does not prove who made it.

**This beta is not signed.** Windows may say that it protected your PC, or that the publisher is unknown. That warning is correct: Windows
cannot tell who made the file. Go on only if you got it from the page above and trust this project. If Windows or your company blocks it,
please leave the protection on. Wait for a signed version, or [build A2A yourself](DEVELOPMENT.md).

## 2. Install
Run the installer and keep the proposed folder. A2A installs only inside your own user folder, because other people on the computer may be able to
change programs elsewhere.
If Windows' WebView2 is missing, the installer gets it from Microsoft. Windows 11 has it.

## 3. Set up (about two minutes)
1. **Get started.** A2A lists the agents it found.
2. Tick the agents to connect. The page says what this changes.
3. Tick **private history** to keep your prompts and the agents' answers, encrypted, for 30 days. The dashboard is made from it, so without it you
   see only which agents are connected.
4. Tick **token usage** if you want it. For Antigravity, close it completely afterwards and open it again.
5. **Agree and connect**, then start a **new** session in an agent and send any message. A2A shows when it hears from it.

**Codex** asks once whether to trust new hooks: enter `/hooks` in Codex and trust the A2A entries.

You can change every choice later under *Devices and connections* and *Settings*. Closing the window keeps monitoring on (icon beside the
clock). *Settings → Exit A2A* ends everything; your agents go on as before.

## Update
Run the newer installer and choose **Update**. Connected agents, history and settings stay, and monitoring starts again by itself.
A2A does not look for updates.

If your history matters to you, copy it first: *Settings → Exit A2A*, then

```powershell
robocopy "$env:USERPROFILE\.a2a" "$env:USERPROFILE\.a2a-before" /E /COPY:DATS
```

The copy opens only in your Windows account on this computer. Delete it when you no longer need it: deleting your history in A2A does not touch it.

## Go back to an older version
An older version may not be able to open a history that a newer one has changed. So put your copy back:
1. *Settings → Exit A2A*.
2. Run the older installer and choose not to uninstall. If A2A starts, exit it again.
3. In `%USERPROFILE%`, rename `.a2a` to `.a2a-newer` and `.a2a-before` to `.a2a`.
4. Start A2A. What was recorded after the copy is only in `.a2a-newer`.

## Remove
Windows *Settings → Apps → Installed apps → A2A → Uninstall*. This takes A2A's entries out of your agents' settings and removes the program.
**Your history stays** in `%USERPROFILE%\.a2a` unless you tick *Also delete my A2A data*; that cannot be undone.

## Keep the history longer or shorter
There is no button for this yet. In PowerShell (from 1 day; without `--yes` it only shows the change):

```powershell
& "$env:LOCALAPPDATA\A2A\runtime\node\node.exe" "$env:LOCALAPPDATA\A2A\runtime\reporter\dist\src\a2a.js" personal on --retention-days 90 --yes
```

## Something does not work

| What you see | What to do |
|---|---|
| *Set up, not heard from yet* | Start a **new** session. In Codex, enter `/hooks` and trust the A2A entries. |
| No token usage | Look under *Devices and connections*. It starts with the agent's next new session. Close Antigravity completely once. |
| *Not monitoring* | Press *Start monitoring*. |
| No dashboard, only the list of agents | The history is off: *Turn on the dashboard*. |
| No notifications | *Settings → Notification settings*, then Windows' own notification settings and Focus. |
| A session shows an old state | A2A shows only what the agent reports. An agent that was ended by force says nothing. |
| Search does not find a word | It finds whole words only. |

More: *Settings → Details* says for each agent what is set up and when it last reported. It contains your Windows user name and folder
paths; remove them before you share it. Then see [SUPPORT.md](../SUPPORT.md).

## Known limits
The most important: unsigned installer, no automatic updates, Windows 11 only, and Antigravity reports no answers and no approval requests.
[All known limitations](testing/beta-release/KNOWN_LIMITATIONS.md).
