# Security and privacy review — personal features (Blocks 4–8), 2026-12-24

An internal, read-only review of the code added for usage, notifications, search, activity and the viewer changes, by
the assistant that wrote it. **It is not an independent audit.** Fixes followed as a separate step (EXP-4.47).

Scope: `reporter/src/personal-usage.ts`, `usage-config.ts`, `notify.ts`, `personal-activity.ts`, the new parts of
`personal-store.ts`, `personal-viewer.ts`, `personal-viewer-assets.ts`, `reporter.ts`, `a2a.ts`.

## Findings

| ID | Severity | Area | Finding | Status |
|----|----------|------|---------|--------|
| S-1 | Low | Network | Usage receiver had no connection cap; a local process could hold many idle connections open. | Fixed: `maxConnections = 64`. |
| S-2 | Low | Tests | The receiver's DNS-rebinding guard (Host must be 127.0.0.1/localhost) had no regression test. | Fixed: test added. |
| S-3 | Info | Network | Any local process can post usage records to 127.0.0.1:8797. It can only add token counts for a session whose id it knows; it cannot read anything. Same trust boundary as the hook pipe's local users. | Accepted then. **Underrated:** it could also remove history and hold up hooks. Fixed by D-083. |
| S-4 | Info | Privacy | `a2a usage enable --yes` changes the agents' global settings (exporter endpoint only, prompts off for Codex). Never run automatically. | Owner decision pending. |

## Checked, no issue found

- **Viewer auth:** every `/api/*` route (find, activity, usage, notifications, bookmark, name, project) sits after the
  constant-time bearer-token check; non-GET requests also require the viewer's own Origin (`personal-viewer.ts:129-130`).
- **SQL:** `find` builds its WHERE from fixed fragments with `?` parameters; the only interpolations are internal
  constants (`personal-store.ts`, `find`).
- **XSS:** search snippets are highlighted by splitting text into text nodes and `<mark>` elements; agent reports,
  titles and tables use `textContent`. No `innerHTML` with content. Hash parsing accepts only 64 hex chars and a
  number of up to 9 digits.
- **Notifications:** toast text is the kind, agent and project label only, never prompts, replies or titles; XML is
  escaped; launch links only to the local viewer; the PowerShell script is fixed and the XML is passed in an
  environment variable, never on a command line. Settings are validated and written atomically.
- **Usage parsing:** allow-list of fields; identity fields (account, email, organization, user id, host) dropped
  before storage; body capped at 8 MB; browsers refused (Origin), wrong Host refused, non-JSON refused; timeouts set.
- **Logging:** none of the new modules writes logs.
- **Deletion:** usage and bookmarks are columns or child rows of the conversation (cascade); search index entries are
  removed with their turns; nothing else caches content (the viewer's caches hold derived numbers, keyed per request).
- **Agent isolation:** the receiver answers 200 before storing; storage errors are swallowed; a dead endpoint was
  shown to leave Claude Code unaffected (EXP-4.41).
- **Dependencies:** none added.

---

## Addendum — acceptance test, 2026-12-24 (commits `477be51`, `aee326e`)

Still internal; still not an independent audit. Method: the `/a2a-security-review` checklist applied to the whole
individual-V1 product, plus live probes and experiments (`docs/testing/individual-v1/`).

**Correction to S-3.** S-3 said a local process "can only add token counts for a session whose id it knows". That was
wrong. The acceptance test (BUG-01) showed that a made-up session id *created* a conversation, and future-dated
records kept those fake conversations "newest", so the 200 MB size cap deleted real history first.

| ID | Severity | Area | Finding | Status |
|----|----------|------|---------|--------|
| S-5 | Medium | Network, integrity | Unauthenticated usage receiver: fabricated exports created conversations, evicted real history through the size cap and added arbitrary token totals. Reproduced: 80,000 records → 49 fake conversations, real one deleted, 4.46 × 10¹² fake tokens. | Fixed (`477be51`, D-065): usage only for an existing conversation of the same provider, no timestamps more than 10 min ahead, ≤ 20,000 rows per conversation. Re-test: 0 conversations created, real one kept, 0 tokens. |
| S-6 | Low | Integrity (residual of S-5) | A local process that knows a real session id can still add made-up token counts to that session, up to the cap. | Accepted for now. Exporter authentication needs agent setting changes (owner approval); usage export is not enabled. |
| S-3 | Info | — | Superseded by S-5 and S-6. | Closed. |

**Verified by probe or experiment (no issue):**
- Viewer access: no token, wrong token and token-in-query → 401; foreign Host → 421; state change from a foreign
  Origin → 403 (also observed live when a script omitted the Origin); 1 MB body refused; no CORS headers; CSP on
  static files (`evidence/security-probe.json`).
- Usage receiver (live, port 8797): GET, browser Origin and foreign Host → 403; protobuf → 415.
- Malicious Markdown: `<script>`, `javascript:` links and `onerror` images rendered as inert text; 0 script elements,
  0 `javascript:` links, 0 event-handler attributes in the conversation pane.
- Privacy boundary: 6 unique test words, 0 matches in the server `pg_dump` (1.8 MB), server and database logs, the
  reporter folder outside `personal/` and the encrypted `history.db`. The server received category-only events.
- Storage: a garbage `history.db` is refused and left untouched; a store opened with the wrong key is refused.
- Token rotation: a new random 32-byte viewer token at every start (code review, `personal.ts`).
- Dependencies: `npm audit` reports 0 vulnerabilities in reporter, server and dashboard.

**Not verified:** colour contrast, live uninstall, backup restore against real data, Codex (no hook events).

## Addendum: Phase 2, accounts and workspaces (2026-12-24)
By the developer of the code, not independent. "Tested" names an automated test in `server/test/accounts.test.ts`,
`workspaces.test.ts` or `device-command.test.ts`.

| Area | Threat | Protection | Checked |
|---|---|---|---|
| Sign-up | Prepare an account with someone else's address | Nothing exists, and no password is set, before the mailed link is opened | Tested |
| Sign-up, reset | Find out who has an account | Same answer; mail is prepared after answering | Tested |
| Mail links | Point a victim's link at another site | Built from the configured address, never from the request | Tested |
| Providers | Take over an account with a matching address | Never joined by address; connecting needs a recent sign-in | Tested |
| Providers | Callback in another browser, reuse, wrong state | Single-use state tied to a browser cookie, PKCE | Tested |
| Sessions | Stolen session turned into lasting control | Email, provider, owner and deletion changes need a sign-in or password within 10 minutes | Tested |
| Invitations | Guess, reuse, forward or outlive the inviter | 256-bit, limited uses also when used at once, revocable, tied to an address when mailed, cancelled with the inviter's role | Tested |
| Roles | Raise one's own role; act in an owner's name | Checked inside the locking transaction; admins cannot enroll a device for owners | Tested |
| Isolation | Read another workspace | Membership check, query filter and row-level security; same answer as "does not exist" | Tested |
| Sharing | Infer what someone hides | Team view counts use the same filtered rows | Tested |
| Connection | Steal the approval | The short code is useless without the app's secret; handed out once | Tested |
| Local data | Conversations reach the server | No such field exists; a dump was searched for a planted prompt, file and folder | Tested |
| Proxy | Fake address to escape limits; bypass the proxy | Caddy replaces the header; the server refuses every other sender | Tested by hand |

**Found and fixed in this review**
- S-7 (Medium): an admin could create an enrollment code for an owner, and so report in the owner's name. Existed before.
- S-8 (Low): login names were made from the email address, showing part of it to admins.
- S-9 (Low): workspace and display names could put links into invitation mails; such mails also had no limit per recipient.
- S-10 (Low): the enrollment routes had no limit per address. Existed before.
- S-11 (Medium): the first nightly backup ran before the tables existed.

**Remaining, accepted or for later**
- No two-step sign-in. An account is as safe as its password and mailbox. Recommended before a large public launch.
- Someone can be persuaded to approve a stranger's computer (D-070). It could send false activity, not read anything.
- Rate limits are per process and in memory: a restart clears them, and a second process would double them. Enough mails
  requested from many addresses would use up the hourly total for everyone.
- Fifteen minutes of wrong passwords can keep someone locked out; Google, GitHub or a reset still work.
- The mail provider sees addresses and the links it delivers. The server's operator can read addresses, names and shared
  activity, though no conversations.
- After deletion the audit log keeps a random account ID for up to a year, and backups keep the rest until they expire.
- Real Google, GitHub and mail services were not used.
