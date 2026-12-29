# Is 0.2.12 ready for a beta?

State of 2026-12-29. **Ready for the owner to push and rehearse. Not released, and not tried by anyone except its developer.**

| Area | State | Based on |
|---|---|---|
| Installing, setup, uninstalling | Good on one computer | Real installer, separate folders (EXP-4.78, 4.80) |
| Updating and going back | Good | From 0.2.11, silently and by clicking through; data, hooks and key kept |
| Dashboard | Approved by the owner | Ten pages in the installed app (EXP-4.79) |
| Agents are not disturbed | Good | A hook takes about 75 ms and ends after two seconds at most |
| Data stays here | Good | The page asks only this computer; nothing private in the 85 bundled files |
| Privacy page against the real behaviour | Corrected | One wrong sentence about encryption found in the app (EXP-4.80) |
| Independent security audit | **None** | Only the developer's own review |
| Signature | **None** | Windows can warn or block |
| Release workflow | **Never run** | Needs a push |
| Second computer, real restart, real testers | **Not done** | Needs people |

## The files
Made by `npm run build` and `npm run release` in `desktop/`, or by the workflow, into `desktop/release/`: installer (about 25 MB, about 85 bundled
files, Node.js 24.24.0), checksums, manifest and licence notices. The manifest names the commit and the hash of every build. They are not in the
repository, and the ones to publish come from the workflow.

## Known limitations
[KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md). None of them stops a small beta that says so openly.

## In this folder
[Checklist](RELEASE_CHECKLIST.md) · [Test plan](BETA_TEST_PLAN.md) · [Feedback template](TESTER_FEEDBACK_TEMPLATE.md) · [Signing](CODE_SIGNING_OPTIONS.md) ·
pictures in [`unified-dashboard/screenshots`](../unified-dashboard/screenshots/) and [the update choice](installer-update.png)

| Script | Tries, with the test installer and invented data |
|---|---|
| `journey.mjs` | From the installer to the first recorded session |
| `upgrade.mjs` | Update, copy of the data, going back |
| `upgrade-by-hand.ps1` | Update by clicking through the installer's window |
| `documented.mjs` | Naming a folder, pausing, deleting, keeping the history longer |
