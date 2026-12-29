# Security

## Report a problem privately
Please do not describe a security problem in a public issue.

Open the **Security** tab of this repository and choose **Report a vulnerability**. Only the maintainer sees the report. If the
button is not there, open an issue that says only "I would like to report a security problem", without any detail, and a private way
will be arranged.

Helpful: the version (shown in A2A's window), your Windows version, the steps, and what someone could do with it. Please leave out real
prompts, replies, keys and tokens; invented data is enough.

A2A is maintained by one person in their spare time. There is no guaranteed response time and no bug bounty.

## Supported versions
Only the newest version gets fixes. A2A does not update itself.

## What A2A protects, and what it does not
- Prompts, replies, conversation titles and the library are encrypted on your computer (AES-256-GCM), with a key that Windows
  protects for your account. Times, tool categories, and project, branch and model names are not encrypted; their folder is limited to your account.
- **Any program running under your Windows account can read your history.** Encryption on the same account cannot prevent that.
- A2A cannot start, stop, instruct or approve anything for an agent. It listens only on this computer (`127.0.0.1` and a local pipe).
- The team server is separate and optional. It never receives prompts, replies, commands, file names or file contents.
- The installer of this beta is **not signed**. Windows cannot tell you who made it.
- Security was tested by the developer. **There was no independent audit.**

Details: [PRIVACY.md](PRIVACY.md), [design of the team server](docs/TEAM_SECURITY_DESIGN.md).
