# Windows desktop packaging

How A2A becomes a normal Windows program (D-066, D-067). Test evidence: `docs/testing/desktop-v0.1.0/`.

## Two products, one codebase
- **Desktop client** (`desktop/`): what a person installs. Bundles everything; needs no Node.js, Docker, Git or terminal.
- **Team server** (`compose.yaml`, `docs/DEPLOYMENT.md`): optional, run once by a team's administrator. Unchanged.

A person without a server uses A2A **on this computer only**: the reporter accepts events for personal history,
notifications and status, and keeps nothing for delivery.

## Architecture choice
Only the Tauri column was built and measured here. The others are judgements from their known design, not measurements.

| | Tauri 2 (chosen) | Electron | Native (.NET/WinUI) |
|---|---|---|---|
| Installer | 24.0 MB measured, nearly all Node.js | Larger: ships Chromium | Similar: still ships Node.js |
| Browser engine | Windows' WebView2, updated by Microsoft | Own Chromium, ours to patch | WebView2 |
| Shell privileges | Fixed Rust commands; pages get none by default | Safe only with careful isolation settings | Good |
| React compatibility | Any web page | Any web page | Through WebView2 |
| Reporter | Bundled `node.exe`, unchanged code | Could reuse Electron's Node.js | Bundled `node.exe` |
| Updates | Signed updater plugin | Mature updaters | MSIX or own |
| Build tools here | Present | Would need adding | .NET SDK absent |
| Cost | A little Rust (about 300 lines) | JavaScript only | A second language and UI |

Electron's real advantage is one language and one bundled Node.js. It lost on having to ship and patch Chromium.

## What is installed
- `A2A.exe`: tray icon and one window: the dashboard, or the start page while there is none (D-094). It runs a fixed list of `a2a.js` commands.
- `runtime\node\node.exe`: the official, signed Node.js executable, unmodified.
- `runtime\reporter\dist\src\`: the compiled reporter. This path is part of how A2A recognises its own hooks; keep it.

| Item | Place |
|---|---|
| Program | `%LOCALAPPDATA%\A2A`, for this Windows user, without administrator rights |
| Personal data, settings, keys | `%USERPROFILE%\.a2a` |
| Web view cache | `%LOCALAPPDATA%\app.a2a.desktop` |
| Start at sign-in | `HKCU\...\CurrentVersion\Run`, value `A2A` |

## Behaviour
- Closing a window never stops monitoring. **Exit A2A** (window or tray) stops the reporter and the app.
- First run: which agents to connect, then a check. The team choice (D-070) is hidden since D-094. Hooks and private history are separate choices; history is off unless ticked. It is recording before hooks are
  added, so the first turn is not missed. An interrupted setup resumes where it stopped.
- **A server on this computer** (address `localhost`) is started with monitoring: Docker Desktop if it is off, then the server (D-086).
  A2A never stops it. Docker Desktop must be installed and the server set up once (`docs/DEPLOYMENT.md`).
- *Set up* means A2A's hooks are in the agent's settings. *Reporting* appears only after a real event from that agent.
- **Upgrade:** closes A2A, stops the reporter, replaces files, starts A2A again. Data, settings and hooks stay.
- **Interrupted upgrade:** data and hooks stay, but monitoring is off and the hooks may point to an incomplete program
  until the installer is run again, which repairs it.
- **Uninstall:** removes the hooks from the agents' settings, then the program. Personal data stays unless *Also delete my
  A2A data* is ticked. If the hooks cannot be removed, uninstalling stops and asks; a silent uninstall stops.
- **Reinstall:** finds the kept data; the window asks to connect the agents again.

## Build
Needs Windows x64, Node.js 24, Rust (MSVC) and the Visual Studio C++ build tools. Tauri downloads NSIS on first use.

```powershell
cd reporter; npm ci; npm run build
cd ..\desktop; npm ci; npm run build; npm run release
```
Two builds of one commit give the same bundled files; the program and the installer differ in time stamps.

Output: `desktop\src-tauri\target\release\bundle\nsis\A2A_<version>_x64-setup.exe` and `SHA256SUMS.txt`. Set the version in
`tauri.conf.json`, `Cargo.toml` and `package.json`. The bundled Node.js is pinned in `desktop/node-runtime.json`: the build
downloads that version once from nodejs.org and refuses it unless the SHA-256 and the publisher's signature match. `npm run build:test` makes a quick build that runs beside an
installed A2A. When only
the bundled files changed, `npm run stage` and `npx tauri bundle` repackage without compiling. Silent install: `/S`; without shortcuts: `/NS`; folder: `/D=<path>` (last).

## Before distributing
1. **Keep Node.js current.** The bundle carries 24.24.0, the newest Node.js 24 on 2026-12-24. When Node.js publishes a
   security release, update the version and hash in `node-runtime.json` (hash: `win-x64/node.exe` in that release's
   `SHASUMS256.txt`), run the reporter tests on it, rebuild and ship.
2. **Code signing.** `A2A.exe`, the installer and the uninstaller are unsigned. Windows SmartScreen will warn about an
   unknown publisher, and Smart App Control may block it outright. Do not tell people to bypass either. Options:
   - Microsoft's cloud signing service: monthly fee, no hardware; check who is eligible in your country.
   - An OV or EV certificate from a certificate authority: yearly fee, key on hardware or in a cloud HSM.
   - Microsoft Store distribution: Microsoft signs; needs an account and review.

   Signing shows the publisher's name; SmartScreen reputation still builds over time. Everything but the certificate is
   prepared: `desktop/scripts/sign.ps1` signs the program, the uninstaller and the installer once `A2A_SIGN_THUMBPRINT`
   (certificate in your store, key on a token) or `A2A_SIGN_TOOL` (a script for a cloud service) is set. Keys and accounts
   never go into the repository. `npm run verify -- --require-signed` refuses a release with an unsigned program.
3. **Publisher identity.** "A2A" and `app.a2a.desktop` are placeholders. Changing the identifier later breaks upgrades.
4. **Licence and privacy notice.** The installer shows neither; the setup says what is recorded, and `PRIVACY.md` the rest.

## Releasing
Who can publish decides who can run programs on everyone's computer, so (proposal, nothing of it is set up; PR-07):
1. All checks green on one commit (`.github/workflows/ci.yml`), then a tag on that commit.
2. Build that tag on one trusted computer, signed. `npm run build` ends with `npm run verify`: only expected files, nothing
   private, no folder name of the build computer. Then `npm run verify -- --require-signed` and `npm run release`.
3. Publish installer and checksums from an account with two-factor sign-in, on one address that the documentation names.
   Checksums on the same page find damage, not an attacker who can change the page: only the signature does.
4. People check *Properties, Digital Signatures* or `Get-AuthenticodeSignature <file>`: *Valid* and the publisher's name.
5. If the signing key is lost or misused: ask the issuer to revoke it from that date, withdraw the files, say so.

**Until there is a certificate, builds are for your own computers.** Do not call an unsigned installer trusted.

## Updates (not implemented; needs a hosting decision)
Today an upgrade means running a newer installer. Automatic updates should use Tauri's updater, which verifies a signature
against a public key built into the app, separately from Windows code signing. Its private key must live offline: losing it
ends updates, leaking it lets someone else ship them. Hosting choices are GitHub Releases (simple, public), static cloud
storage (cheap, own domain) or a team's own server (private, but every team maintains it). An update check also tells the
host that a computer runs A2A, so it should be a visible setting.

## Hosting a team server for non-technical teams
See `docs/HOSTING.md`. The desktop client works with any A2A server. A self-signed
server certificate is not accepted by the app's team sign-in (hidden since D-094); use a publicly trusted one, or `a2a.js setup --ca`.

## Security notes
- **Pages have little power.** The dashboard comes from the reporter on 127.0.0.1 and shows conversations. It may ask the app
  for seven fixed commands: state, details, one of the fixed actions (start, stop, connect an agent, history or token usage on
  or off, stop sending to a server), start at sign-in, open the dashboard, open the start page, exit. It may not sign in to a
  server, open programs or addresses, or use anything of Tauri itself (tested). Texts of conversations are never treated as
  markup or script. The window shows only the app's page and the address of this run; everything else is refused (tested).
- **Install folder.** The default folder is writable by the user, as with any per-user program. A folder such as `D:\A2A`
  can inherit write access for other users of the computer, who could then replace the program. Keep the default.
- **Checksums** detect a damaged download. They do not prove who made it; only signing does.
- **WebView2** is part of Windows 11. If it is missing, the installer downloads it from Microsoft.
- This was reviewed by its developer, not by an independent auditor.

## Supported systems and known limits
- Tested on Windows 11 Home x64 only. Windows 10 x64 should work but is untested. No ARM64, macOS or Linux build.
- Memory: 2 MB for the app plus 27 MB for the reporter when started at sign-in. Opening a window adds about 160 MB of
  WebView2, which stays until Exit.
- First setup takes 10 to 40 seconds, mostly creating and checking protected folders.
- Codex needs its own one-time trust step for hooks; A2A cannot do it.
- A computer reports to one workspace at a time. To change it, disconnect and connect again.
- `A2A_DESKTOP_ROOT` moves the data folder for tests. The test build and its installer refuse to run without it and the three agent folders (D-092).
