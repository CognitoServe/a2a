# Release checklist for 0.2.13

How each step is done: [RELEASE.md](../../RELEASE.md). State of 2026-12-29.

## Ready
- [x] Version 0.2.13 in all three places; changelog and [release description](../../releases/v0.2.13.md) written
- [x] Install, setup, update, going back and uninstalling tried with the real installer in a separate copy (EXP-4.78 to 4.80)
- [x] README, privacy, security, support and contribution pages describe this version; pictures show invented data only
- [x] Licence notices, manifest and checksums are made by the build; the file name says UNSIGNED
- [x] Release workflow written: all checks first, then only a draft

## Before the first release
- [ ] **Owner:** approve the push; then all checks green on GitHub for exactly this commit
- [x] Private vulnerability reporting, secret scanning and push protection turned on (2026-12-29)
- [ ] **Owner:** description and topics filled in
- [ ] Rehearse the release workflow once by hand (it has never run)
- [ ] Installer on a second computer that never had A2A, with the download warning Windows really shows
- [ ] A real Windows restart with *Start A2A when I sign in*
- [ ] Tray menu clicked by hand
- [ ] **Owner:** release unsigned, or sign first ([options](CODE_SIGNING_OPTIONS.md))

## On the day
- [ ] Tag, wait for the draft, compare the checksum of its installer, install it once
- [ ] **Owner:** publish as a pre-release
- [ ] Send testers the link, the [test plan](BETA_TEST_PLAN.md) and the [feedback template](TESTER_FEEDBACK_TEMPLATE.md)
