# Releasing A2A

Only the owner releases. Nothing here publishes by itself: the workflow ends with a **draft** that only the owner can see.
What must be true before: [RELEASE_CHECKLIST.md](testing/beta-release/RELEASE_CHECKLIST.md).

## Once, in GitHub's settings (owner)
- *Settings → Advanced Security*: turn on **private vulnerability reporting** (`SECURITY.md` relies on it), **secret scanning** and **push protection**.
- *Settings → Rules*: protect `main` and tags `v*`, so that only you can change them.
- *About* on the start page: a description, and topics such as `claude-code`, `codex`, `developer-tools`, `windows`.
- Two-factor sign-in for the account. Who controls it controls what people install.

## Each release
1. **Version:** the same in `desktop/src-tauri/tauri.conf.json`, `desktop/src-tauri/Cargo.toml` and `desktop/package.json`. Add it to `CHANGELOG.md`, and
   write `docs/releases/v<version>.md`: that text becomes the release's description.
2. **Commit and push** to `main`. All checks must be green.
3. **Rehearse:** *Actions → release → Run workflow*. Same checks and files, no draft. Look at the result under *Artifacts*.
4. **Tag that commit:**
   ```powershell
   git tag v0.2.13
   git push origin v0.2.13
   ```
   If a check fails, or the tag and the version differ, or the description is missing, there is no draft.
5. **Look at the draft:** download the installer from it, compare its SHA-256 with `SHA256SUMS.txt`, install it on a computer that has never had A2A.
6. **Publish** the draft by hand. It is marked as a pre-release.

## What a release contains

| File | For |
|---|---|
| `A2A_<version>_x64-setup-UNSIGNED.exe` | The installer. The ending goes away by itself once it is signed |
| `SHA256SUMS.txt` | Finds a damaged download. It does not prove who made the file |
| `release-manifest.json` | Commit, sizes, hashes, bundled Node.js, signed or not |
| `THIRD-PARTY-NOTICES.txt` | Licences of everything that is in it |

The same files on your own computer: `npm run build` and `npm run release` in `desktop/`, then `desktop/release/`.
Builds of one commit have the same bundled files. The program and the installer differ between your computer and GitHub's, so their SHA-256 do too (EXP-4.83).
**Publish the files of the workflow, not of your computer.**

## If something is wrong afterwards
- Mark the release as withdrawn in its description, and delete its installer. Never replace a file under the same version: make a new version.
- People do not get updates by themselves. Say it in the release and in an issue.
- A security problem: first a fixed version, then the details, as a GitHub security advisory.
