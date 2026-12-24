# Hosting A2A for teams

How to run the A2A server on the public internet: architecture, choices, costs and steps. Nothing here has been deployed or
bought. Running it inside an organization with your own certificate stays as described in `docs/DEPLOYMENT.md`.

People who use A2A on one computer need no server at all.

## Architecture

```
 A2A app on each computer ──┐                       ┌── backup (nightly pg_dump → volume → copy elsewhere)
   reporter: events, 30 s   │ HTTPS                 │
   heartbeat, write-only    ├──────▶ Caddy ──────▶ A2A server ──────▶ PostgreSQL
 Browsers: dashboard, ──────┘ 80/443  private net    one process       private net, no way out
   sign-in, approvals                               │
                                                    ├──▶ SMTP provider (sign-up, reset, invitations)
                                                    └──▶ Google / GitHub (sign-in only)
```

| Need | How it is met |
|---|---|
| Public HTTPS | Caddy gets and renews the certificate by itself. Only ports 80 and 443 are open |
| Authentication | In the A2A server (D-068): email and password, Google, GitHub |
| Ingestion | `POST /v1/events`, idempotent. Computers queue while the server is away |
| Live updates | The dashboard asks every 5 seconds. No push channel is needed at this size |
| Workspace isolation | Every query names the workspace, and PostgreSQL row-level security enforces it again |
| Rate limits | In memory: per computer, sign-in, account and network address |
| Backups | Nightly, 14 days kept, plus a copy elsewhere that you set up |
| Monitoring | An outside service asks `https://<domain>/health` every few minutes |
| Deletion | People delete their account or workspace themselves; activity expires after 30 days |

**One server process.** Rate limits live in its memory, so do not run two. One small machine should carry far more than the
first users: a computer sends one small request every 30 seconds plus its events. This was not load-tested.

## Which kind of hosting

What A2A needs: one process that is always on, PostgreSQL 18 with an ordinary database role (superusers are refused), a
private network between proxy and server, and at least 2 GB of memory, because checking two passwords at once uses 256 MB.

| Option | Estimate per month | Fits? |
|---|---|---|
| **Small virtual server, e.g. Hetzner CX23/CAX11** | about €6–7, plus about 20% for snapshots | **Recommended.** `compose.hosted.yaml` runs as it is. You install system updates |
| DigitalOcean 2 GB | about $12, plus $2.40 for weekly backups | Same setup, higher price |
| Render: web service and PostgreSQL | about $13–14 at the smallest sizes, more with 2 GB | Needs code changes: its proxy has no fixed private address. The free tier sleeps after 15 minutes and its database expires |
| Fly.io with managed PostgreSQL | about $45 (Basic database $38) | Needs the same changes; the $4 database plan was not evaluated |
| Oracle Always Free | 0 | Not for people who rely on it: idle machines can be reclaimed, and the free size was cut in 2026 |
| Hosted sign-in (Auth0, Clerk, …) | 0 to start | Not used: a second place with people's data, and self-hosting would need it too |

Prices were collected on 2026-12-24 from search results, partly from third parties that disagree with each other. **Check the
provider's own page before ordering.** One source also reported that Hetzner's cheapest plans could not be ordered on some
days this autumn. Sources are listed at the end.

### What it costs in total
| | Per month |
|---|---|
| Server with snapshots | about €7–8 |
| Domain | about €1 (€10–15 a year) |
| Email (free tiers of 100 to 300 a day) | 0 |
| Google and GitHub sign-in | 0 |
| Uptime check (free tier) | 0 |
| Backup copy elsewhere (a few GB) | 0–1 |
| **Total for a first public server** | **about €8–10** |

Code signing for the Windows app is separate (`docs/PACKAGING.md`).

## Steps
Each of these needs the owner: they cost money, create accounts or make something public.

1. Order the server (Debian or Ubuntu, 2 GB or more). Allow SSH by key only, turn on automatic security updates, open ports
   22, 80 and 443, and install Docker.
2. Register a domain and point `a2a.<domain>` to the server.
3. Choose an email provider, confirm the domain there (SPF, DKIM, DMARC), and note its SMTP address.
4. Create the sign-in clients you want:
   - **Google** (Cloud console, OAuth client, type *Web application*). Redirect address:
     `https://a2a.<domain>/api/v1/auth/oauth/google/callback`. Scopes: `openid email profile`.
   - **GitHub** (Developer settings, OAuth App). Callback: `https://a2a.<domain>/api/v1/auth/oauth/github/callback`.
5. Copy the repository to the server and write `.env` beside `compose.yaml`:

   ```
   A2A_DOMAIN=a2a.example.com
   A2A_SIGNUP=open
   A2A_MAIL_FROM=A2A <no-reply@example.com>
   A2A_SMTP_URL_FILE=/run/a2a/smtp-url
   A2A_GOOGLE_CLIENT_ID=...
   A2A_GOOGLE_CLIENT_SECRET_FILE=/run/a2a/google-client-secret
   A2A_GITHUB_CLIENT_ID=...
   A2A_GITHUB_CLIENT_SECRET_FILE=/run/a2a/github-client-secret
   ```

   Leave out what you do not use. Put the secrets in files of the same names in `deploy/secrets/`, for example `smtp-url`
   with `smtps://user:password@smtp.example.com`. Git ignores that folder.
6. Start it:

   ```bash
   docker compose -f compose.yaml -f compose.hosted.yaml up -d --build --wait
   ```
7. Open the address, create your account and workspace, and connect a computer.
8. Set up the uptime check and the backup copy, and **restore a backup once** before inviting anyone (`docs/DEPLOYMENT.md`).

`A2A_SIGNUP=invite` keeps the server closed: only invited people can create accounts, and only owners can add workspaces.

## Operating it
- **Backups** are in the `backups` volume. Copy them off the machine daily and encrypt the copy: a backup holds names,
  addresses and password hashes. Deleted accounts stay in old backups until those expire (14 days by default); say so in the
  privacy notice.
- **Update** as in `docs/DEPLOYMENT.md`, with both `-f` options. Update the server before the apps.
- **Logs** hold fixed messages only. Caddy keeps no access log. `mail not sent` means the SMTP settings or provider failed.
- **If the server is stolen or broken into:** passwords, sessions, invitation links and computer credentials are stored as
  hashes only. Replace the SMTP and provider secrets, and the certificate.

## Before opening it to strangers
Not done, and needed: a privacy notice and terms, an imprint where the law asks for one, a contact address for abuse, a
decision on who operates the service and answers for the data, and an independent security review. A2A was reviewed by its
developer only.

If a flood of requests becomes a problem, put a DDoS-filtering service in front. That service would then see the traffic.

## Sources
[Hetzner price list](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/) ·
[Hetzner plans, third party](https://www.bitdoze.com/hetzner-cloud-cost-optimized-plans/) ·
[DigitalOcean backups](https://docs.digitalocean.com/products/backups/details/pricing/) ·
[DigitalOcean plans](https://www.digitalocean.com/pricing/droplets) ·
[Render free tier](https://render.com/docs/free) ·
[Render pricing](https://render.com/pricing.md) ·
[Fly.io pricing](https://fly.io/docs/about/pricing/) ·
[Fly.io PostgreSQL](https://fly.io/docs/mpg) ·
[Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm) ·
[Oracle's 2026 cut](https://infoq.com/news/2026/07/oracle-cloud-free-tier-limits/) ·
[Email free tiers](https://hackceleration.com/labs/free/transactional-email)
