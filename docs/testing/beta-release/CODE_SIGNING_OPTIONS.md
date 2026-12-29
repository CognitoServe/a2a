# Signing the installer: options for one developer in India

Read on 2026-12-29. Nothing was bought or applied for. Prices and rules change: check them on the linked page before deciding.

The build is prepared: `desktop/scripts/sign.ps1` signs the program, the uninstaller and the installer as soon as a certificate or a signing tool is
configured, and `npm run verify -- --require-signed` refuses an unsigned release.

| Option | Cost | Possible for you? | Name shown | Remarks |
|---|---|---|---|---|
| [SignPath Foundation](https://signpath.org/terms) | Free | By application; needs an open-source licence, a public automated build and two-factor sign-in | SignPath Foundation | Must be named in the project. Expects a project that is already released |
| [Certum Open Source, cloud](https://shop.certum.eu/open-source-code-signing-on-simplysign.html) | From [49 euros](https://shop.certum.eu/code-signing.html), one year | Yes, a private person can buy it after an identity check | "Open Source Developer" and your name | Signing needs a login with a phone app, so not automatically on GitHub |
| [Microsoft Store](https://learn.microsoft.com/windows/apps/publish/whats-new-individual-developer) | Registration [free for individuals](https://blogs.windows.com/windowsdeveloper/2025/09/10/free-developer-registration-for-individual-developers-on-microsoft-store/) | Probably; look at what India is offered when signing up | Your Store name | Microsoft signs only MSIX packages. A2A is an EXE installer; hooks and background start would have to be tried again in MSIX |
| [Artifact Signing](https://azure.microsoft.com/en-us/products/artifact-signing) (Microsoft) | 9.99 dollars a month | **No:** individuals only in the USA and Canada | – | An organisation in an allowed country could |
| OV certificate from another authority | About 150 to 300 dollars a year | Yes, but often for organisations | Name or organisation | Key on a token or in a paid cloud |

**No certificate removes the SmartScreen warning at once.** It shows who made the file; Windows builds trust over time and downloads. Only the Store avoids it.

## Proposal
1. First beta unsigned and clearly marked, with a few people you know.
2. After the first release, apply to SignPath Foundation: free, and it fits the existing build on GitHub.
3. If they decline, or you want your own name on it, take Certum's open-source certificate.

Not verified: whether SignPath accepts this project, how long that takes, and Certum's identity check from India.
