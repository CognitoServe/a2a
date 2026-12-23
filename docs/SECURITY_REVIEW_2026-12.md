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
| S-3 | Info | Network | Any local process can post usage records to 127.0.0.1:8797. It can only add token counts for a session whose id it knows; it cannot read anything. Same trust boundary as the hook pipe's local users. | Accepted, documented. |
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
