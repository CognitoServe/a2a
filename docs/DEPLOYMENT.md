# Deploying the A2A server with Docker (D-038)

Runs the team server (`docs/TEAM_SECURITY_DESIGN.md`) and its PostgreSQL database with Docker Compose. For trying A2A
on one machine without Docker, use the local stack in `docs/DEVELOPMENT.md` instead.

**Needs:** Docker with Compose v2, this repository, and a certificate for the address people will use. Verified with
Docker Desktop 29.4 on Windows 11 (EXP-4.19). A Linux host is expected to work but has not been tested. Reporters run on
Windows only for now.

## 1. Certificate
Put the certificate (PEM, with intermediates) at `deploy/tls/server.crt` and its key at `deploy/tls/server.key`. Git
ignores both. Use one your devices already trust (public or company CA) if you can.

For a trial you can create one yourself; replace the two `a2a.example.com` with your server's name:
```powershell
docker run --rm -v ./deploy/tls:/tls postgres:18-bookworm openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 365 -subj "/CN=a2a.example.com" -addext "subjectAltName=DNS:a2a.example.com" -addext "basicConstraints=critical,CA:FALSE" -addext "extendedKeyUsage=serverAuth" -keyout /tls/server.key -out /tls/server.crt
```
Browsers will not trust it until you install it on each machine, and devices need `--ca <copy of server.crt>` when
they enroll. Install only a certificate made with `CA:FALSE` as above: OpenSSL marks a self-made certificate `CA:TRUE`
by default, and trusting that one would let anyone holding `server.key` create certificates your machine trusts for any
website (EXP-4.32). Certificates made before 2026-12-22 with the older command are `CA:TRUE`: replace them before
trusting them. Never copy `server.key` anywhere. A machine whose clock is behind may report it as "not yet valid".

## 2. Start
```powershell
docker compose up -d --build --wait
```
The server listens on port 8443. Optional settings go in a file named `.env` beside `compose.yaml`:

| Setting | Default | Meaning |
|---|---|---|
| `A2A_PORT` | `8443` | Port on this machine |
| `A2A_RETENTION_DAYS` | `30` | Days that activity is kept, 1 to 3650 |

Database passwords are created on the first start and kept in Docker volumes; you never need them. The database has no
port on the host.

## 3. First owner
```powershell
docker compose exec server node dist/server/scripts/admin.js bootstrap "<team name>" --url https://a2a.example.com:8443
```
Open the link it prints (single use, 24 hours). More teams and people, and enrolling devices: `docs/DEVELOPMENT.md`,
"Team mode"; run the `admin.js` commands as above.

## Checking and fixing
`docker compose ps` shows the state and health of each part; `docker compose logs server prepare` shows why one did not
start. Logs hold fixed messages only, never activity, names or secrets.

| Message | Meaning |
|---|---|
| `deploy/tls/... is missing` | Step 1 |
| `invalid_tls` | The files are not a PEM certificate and its matching key |
| `invalid_retention_days` | `A2A_RETENTION_DAYS` is not a whole number from 1 to 3650 |
| `database_unavailable` | `docker compose logs db` |
| `migration_mismatch` | The database was used by a newer (or changed) version of A2A: see Rollback |
| `retention failed (...)` | Old activity could not be deleted; tried again every hour |

## Retention
Activity received more than `A2A_RETENTION_DAYS` ago is deleted at start-up and every hour, for all teams. **Lowering the
number deletes the older activity at the next start and cannot be undone.** The security audit log is kept for one year.
Backups are not covered: delete old ones yourself.

## New certificate
Replace the two files, then:
```powershell
docker compose up -d --force-recreate --wait server
```

## Backup
```powershell
docker compose exec db pg_dump -U postgres -Fc -f /tmp/a2a.dump a2a
```
```powershell
docker compose cp db:/tmp/a2a.dump ./a2a.dump
```
The file contains names, activity and password hashes: store it somewhere private, outside this folder.

## Restore
This replaces everything in the database with the backup.
```powershell
docker compose stop server
```
```powershell
docker compose cp ./a2a.dump db:/tmp/a2a.dump
```
```powershell
docker compose exec db dropdb -U postgres a2a
```
```powershell
docker compose exec db createdb -U postgres -O a2a a2a
```
```powershell
docker compose exec db pg_restore -U postgres -d a2a --exit-on-error /tmp/a2a.dump
```
```powershell
docker compose up -d --wait
```

## Upgrade and rollback
**Upgrade:** make a backup, get the new version of this repository, and run the command of step 2. The database is
brought up to date at start-up. While the server is down, devices queue their events and deliver them afterwards.
Update the server before the devices: an older server rejects events that carry labels or come from Antigravity, and they
are not delivered again.
After updating a device, run `a2a.js stop` and `a2a.js start` there.

**Rollback:** database changes are not reversible, and an older server refuses a newer database (`migration_mismatch`).
Check out the previous version, restore the backup made before the upgrade, and run the command of step 2. Activity
received since that backup is lost.

A new major version of PostgreSQL needs a backup, an empty volume and a restore; stay on 18 until documented.

## Remove
`docker compose down` stops everything and keeps the data. **`docker compose down -v` also deletes all data.**

## Limits
- One server process (rate limits are in its memory). For a public server with a proxy, automatic certificates, mail and
  Google or GitHub sign-in: `docs/HOSTING.md`.
- `docker compose ps` reports whether the server answers, not whether it can reach the database; the database has its
  own health state.
