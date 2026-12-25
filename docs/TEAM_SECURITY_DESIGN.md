# Team security design (V1 checkpoint 7, D-037)

Status: **Accepted 2026-12-20** with D1–D9 as recommended (§10). Nothing implemented yet; steps 7a–7f (§11)
are implemented one approved step at a time.

**Changed in Phase 2 (2026-12-24):** open sign-up, email, Google and GitHub (D-068), owners and finer sharing (D-069), and
connecting computers by browser approval (D-070). Where this document differs, those decisions apply. In particular, one
deployment can now hold unrelated workspaces; the review of that is in `docs/SECURITY_REVIEW_2026-12.md`.

## 1. Today (verified, D-025, D-031, P-020)
- One static development token (`A2A_DEV_TOKEN`) authenticates every reporter and every API read.
- The server refuses non-loopback binding because there is no TLS.
- The dashboard reaches the API only through a local proxy that holds the token, with Host and Origin checks.
- There is one implicit user: no teams, no people, no authorization. Anyone who holds the token reads everything.
- Reporters already have a random installation ID (`reporter_id`, D-033) and owner-only local storage (D-019).

## 2. Goals and non-goals
Goals, from the V1 mandate §7:
- explicit enrollment of reporter installations;
- authenticated reporters and dashboard users;
- no cross-team reads;
- credential rotation and revocation;
- no credentials in browser JavaScript, URLs or logs;
- TLS for any network deployment;
- a fail-closed split between development and team configuration.

Non-goals for V1:
- multi-tenant hosting for unrelated organizations (one deployment is one organization);
- SSO/OIDC and MFA (§10, D2);
- any control channel to agents (V1 stays observation-only);
- richer session metadata (a separate opt-in decision).

## 3. Threat model
| Actor | Must not be able to |
|---|---|
| Member of team B | Read, filter, page or probe team A's sessions; learn they exist (same 404 as unknown) |
| Network attacker | Read or forge traffic; replay a captured request outside its validity |
| Holder of a stolen reporter credential | Read anything (reporter credentials are write-only); act after revocation |
| Malicious or buggy reporter | Choose its team, user or provider identity; exceed rate and size limits |
| Web attacker (another site, DNS rebinding, injected content) | Use a logged-in browser to read or change data (CSRF, rebinding, XSS) |
| Holder of a database copy | Use any stored secret to log in or report (only hashes are stored) |
| Server operator | Trusted (self-hosted). Their access is not restricted, but security actions are audited |

## 4. Model
- **Organization** = the deployment. It contains **teams**, and each team has **members** (users) with a role:
  - `admin`: manages teams, members, reporters and retention;
  - `member`: sees their teams' sessions and manages their own reporters.
- A user may belong to several teams.
- A **reporter installation** is enrolled for exactly one user in one team. The server attaches `team_id` and
  `user_id` to every event from that installation's credential. Event payloads cannot set or change them.
- **Sharing level** (D-010) is set per user and per team, and enforced on the server for every read:
  - `nothing`: the user's sessions are visible only to that user;
  - `status only` (the default): today's fields, plus the owner's display name;
  - `full detail`: identical to status only until an opt-in metadata schema is approved (no extra data exists).
- **Identity shown:** the owner's display name, and an optional device label chosen at enrollment. No email
  address and no machine or host name. Repository, branch and task are never shown, because they are not collected.

## 5. Reporter enrollment and credentials
1. A member creates an **enrollment code** in the dashboard, for themselves only: nobody, whatever their role, can connect a
   device that reports as someone else (D-084; before 0.2.5 an admin could). The code is
   128-bit random, single use, valid for 15 minutes, and bound to that user and team. It is shown once; the
   server stores only its SHA-256.
2. On the device: `a2a enroll <https server URL> <code> [--label "laptop"] [--ca <file>]`. The reporter sends the
   code and its `reporter_id` over TLS. The server returns a **reporter secret** (256-bit random) and stores only
   SHA-256(secret).
3. The secret is stored at `<root>\reporter\credential`, owner-only, with the same protections as the session key
   (D-019). It is never printed, logged or put into a hook command.
4. Requests carry `Authorization: Bearer <reporter_id>.<secret>`. The server compares hashes in constant time and
   accepts the credential only on ingestion, heartbeat and rotation routes (write-only).
5. **Rotation:** the reporter rotates automatically every 30 days (`POST /v1/reporter/rotate`). The old secret
   stays valid for 10 minutes so that in-flight batches still succeed.
6. **Revocation:** from the dashboard, effective on the next request (checked on every request, no cache).
7. **When a credential is revoked or expired:** the reporter stops sending, keeps its bounded queue and reports
   "re-enrollment needed" in `hooks.js status`. Hooks still exit 0, so the agent is never affected.

## 6. Dashboard authentication (team mode)
- **Local accounts:** passwords hashed with scrypt from `node:crypto` (N=2^17, r=8, p=1, 16-byte salt).
  Minimum length 12 characters, checked against a short bundled list of common passwords. No new dependency.
- **Login session:**
  - a 256-bit random opaque cookie named `__Host-a2a`, with `HttpOnly; Secure; SameSite=Strict; Path=/`;
  - the server stores only SHA-256 of the cookie;
  - sessions end after 12 h idle or 7 days at most, and are revoked on logout or password change.
- **CSRF:** `SameSite=Strict`, plus `Origin` and `Sec-Fetch-Site` checks on every state-changing request, plus a
  required custom header (`X-A2A: 1`). Reads remain GET.
- **Brute force:** progressive delay per account and per source address. After 10 failures in 15 minutes the
  account is locked for 15 minutes. Every response is the same fixed `invalid_credentials`, so responses do not
  reveal whether an account exists.
- **XSS:** keep React escaping and add a strict CSP:
  `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`.
  Also send `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- **First admin:** `node server/dist/server/scripts/admin.js bootstrap` on the server host. It needs database
  access and prints a one-time invitation link. There are no default credentials.
- **Invitations:** single-use links valid for 24 h; the link token is stored hashed and kept in the URL
  fragment, not the query, so it is not sent in requests or logged by proxies.
- **Served by the A2A server itself** in team mode, from the same origin as `/api/v1`. The token-holding
  proxy remains for development mode only.

## 7. Authorization and team isolation
- **Schema:** migration 0004 adds `team_id` (not null) to events, session_index, session_reporters and reporters,
  plus the tables teams, users, memberships, reporter_credentials, enrollment_codes, login_sessions and audit_log.
  Primary keys become `(team_id, session_ref)` where needed.
- **Application layer:** every query takes `team_id` from the authenticated context, never from the request.
  A cursor or session reference from another team returns the same 404 or `invalid_cursor` as a nonexistent one.
- **Database layer (defence in depth):** PostgreSQL row-level security on every team table. Each transaction runs
  `SET LOCAL a2a.team_ids = '<ids>'` as a non-owner application role, with `USING (team_id = ANY(...))`, so a
  query that forgets its filter returns nothing.
- **Sharing level** is applied in the same query, not in the browser.
- **Required tests:**
  - every route (list, detail, events, filters, cursors, heartbeat) attempted across teams;
  - a forged `team_id` or `provider` in the body;
  - a reporter credential used on read routes;
  - a revoked credential;
  - RLS with the application filter removed deliberately in a test build.

## 8. Transport and deployment modes
- **`A2A_MODE=development`** (the default, as today): loopback only, development token, proxy. The server refuses
  to start if any team setting is present.
- **`A2A_MODE=team`:** the development token is refused if set. Start-up fails unless one of these holds:
  - **(a) TLS in the server:** `A2A_TLS_CERT` and `A2A_TLS_KEY` (PEM files), served with `node:https`, TLS 1.2 or
    newer, and HSTS;
  - **(b) behind a TLS reverse proxy:** `A2A_TRUSTED_PROXY=<address>`, with the server bound to a private
    address. `X-Forwarded-*` headers are honoured only from that address.
- **Reporters:** they always verify certificates, using Node's CA store plus an optional `--ca` file recorded at
  enrollment for private CAs. There is no option to disable verification. Plain `http://` is accepted only for
  loopback in development mode.
- **Database:** the database credential comes from an environment variable or `A2A_DATABASE_URL_FILE`, and is
  never logged. A separate migration role owns the schema; the application role has no DDL and no `BYPASSRLS`.

## 9. Limits, audit and secrets
- Existing body and batch limits stay. New rate limits:
  - per reporter credential: 600 events per minute and 4 heartbeats per minute;
  - per login session: 120 reads per minute.
  Exceeding a limit returns a fixed 429. The reporter treats 429 like 503: it backs off and keeps its queue.
- **Audit log** (database, retained 1 year):
  - recorded: logins and failures, enrollments, rotations, revocations, invitations, role and sharing changes,
    and retention changes;
  - fields: actor user ID, action, target ID and time;
  - never recorded: secrets, passwords, request bodies or IP addresses (only a count for rate limiting, kept in memory).
- **Secrets at rest:** all are hashed (session cookies, reporter secrets, enrollment and invitation codes) or
  scrypt-hashed (passwords). Nothing reversible is stored except the database password, which lives in the
  deployment's own secret store.

## 10. Decisions requiring approval
| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| D1 | Teams model: one org per deployment; members, admins; reporter enrolled to one user + team | As §4 | Org-less single team (simpler, no cross-team need) |
| D2 | Dashboard login | Local accounts with scrypt now; OIDC later as an add-on | OIDC first (needs a library or careful hand-written flow); passkeys |
| D3 | Reporter credential | Hashed bearer secret over TLS, auto-rotated, revocable | Ed25519 key pair with signed requests (a leaked database cannot impersonate; more code, clock-skew handling) |
| D4 | Isolation | Application filters **plus** PostgreSQL row-level security | Application filters only |
| D5 | Dashboard serving in team mode | From the A2A server (same origin, cookie) | Keep a separate proxy per deployment |
| D6 | TLS | In-server certificate **or** a trusted reverse proxy, chosen by configuration | Reverse proxy only (simpler server; more deployment setup) |
| D7 | Identity on cards | Display name and optional device label, governed by sharing level | Nothing about people until full detail is defined |
| D8 | MFA | Not in V1; recorded as a known gap | TOTP in V1 (adds enrollment UX and secret storage) |
| D9 | New dependencies | None (`node:crypto`, `node:https`) | — |

## 11. Implementation plan (one approved step at a time)
- **7a** Modes and configuration: team mode refuses the development token; TLS or a trusted proxy is required.
- **7b** Schema 0004, row-level security and application roles; cross-team tests with fixed data.
- **7c** Admin bootstrap, invitations, login, sessions, CSRF and CSP; dashboard served by the server.
- **7d** Enrollment, reporter credential storage, rotation and revocation; reporter TLS verification.
- **7e** Sharing levels and identity on cards; audit log; rate limits.
- **7f** End-to-end: two teams and three users on a TLS deployment, real Claude Code and Codex sessions,
  cross-team read attempts, revocation during a live session (the agent is unaffected), and an
  `/a2a-security-review` pass.

## 12. Known limits of this design
- The server operator can read everything (self-hosted trust).
- A compromised developer machine can report false events for that user until its credential is revoked;
  hooks cannot authenticate the agent itself.
- The local development mode stays single-user.
- No MFA or SSO in V1 unless D2 or D8 change.
