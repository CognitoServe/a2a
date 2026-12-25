#!/bin/bash
# Runs the server from its compose files as a separate project with throwaway volumes and proves what
# docs/DEPLOYMENT.md and docs/HOSTING.md say: only this computer can reach it by default, memory is limited, a new key is
# taken over, and backups are encrypted, refuse changes and restore. Needs Docker and openssl; removes all it made.
set -euo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash on Windows must not rewrite the paths meant for containers
here="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
export A2A_PORT="${A2A_CHECK_PORT:-18443}" A2A_DOMAIN=a2a.example.com
unset A2A_BIND
tar -C "$here" --exclude=node_modules --exclude=dist --exclude=.env --exclude="deploy/tls/server.*" --exclude=deploy/secrets/backup-recipient.crt -cf - compose.yaml compose.hosted.yaml Dockerfile .dockerignore deploy server reporter dashboard | tar -C "$work" -xf -
cd "$work"
# Its own image name: the image of a server that runs here stays as it is.
printf 'services:\n  server:\n    image: a2a-server-check\n' > check.yaml
team=(docker compose -p a2a-check -f compose.yaml -f check.yaml)
hosted=(docker compose -p a2a-check -f compose.yaml -f compose.hosted.yaml -f check.yaml)
trap 'echo "FAILED at line $LINENO" >&2' ERR
cleanup() { "${hosted[@]}" down -v >/dev/null 2>&1 || true; docker image rm a2a-server-check >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
pass() { echo "ok: $1"; }
fail() { echo "FAILED: $1" >&2; exit 1; }
certificate() {
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost -addext basicConstraints=critical,CA:FALSE -keyout deploy/tls/server.key -out deploy/tls/server.crt 2>/dev/null
}
served() { echo | openssl s_client -connect "127.0.0.1:$A2A_PORT" 2>/dev/null | openssl x509 -noout -fingerprint -sha256; }
ours() { openssl x509 -in deploy/tls/server.crt -noout -fingerprint -sha256; }

certificate
"${team[@]}" up -d --build --wait >up.log 2>&1 || { tail -20 up.log >&2; "${team[@]}" logs --tail 10 prepare server >&2; fail 'the server does not start'; }
[ "$(docker port a2a-check-server-1)" = "8443/tcp -> 127.0.0.1:$A2A_PORT" ] || fail 'reachable from other computers by default'
pass 'only this computer reaches it'
[ -z "$(docker port a2a-check-db-1)" ] || fail 'the database has a port'
for part in server db; do [ "$(docker inspect -f '{{.HostConfig.Memory}}' "a2a-check-$part-1")" -gt 0 ] || fail "$part has no memory limit"; done
pass 'limits are set'
[ "$(served)" = "$(ours)" ] || fail 'another certificate is served'
certificate
"${team[@]}" up -d --force-recreate --wait server >/dev/null 2>&1
[ "$(served)" = "$(ours)" ] || fail 'the old certificate is still served'
pass 'a new key and certificate are taken over'

docker exec a2a-check-db-1 psql -U postgres -d a2a -qc "CREATE TABLE synthetic (t text); INSERT INTO synthetic VALUES ('SYNTHETIC-ROW')"
"${hosted[@]}" up -d backup >/dev/null 2>&1
sleep 5
[ -z "$(docker exec a2a-check-backup-1 ls /backups)" ] || fail 'a backup was written without a certificate'
pass 'no certificate, no backup'
openssl req -x509 -newkey rsa:3072 -nodes -days 2 -subj /CN=check -keyout backup.key -out deploy/secrets/backup-recipient.crt 2>/dev/null
docker restart a2a-check-backup-1 >/dev/null
for _ in $(seq 30); do name="$(docker exec a2a-check-backup-1 sh -c 'ls /backups | grep cms$' || true)"; [ -n "$name" ] && break; sleep 1; done
docker cp "a2a-check-backup-1:/backups/$name" b.cms >/dev/null
! grep -qaE 'SYNTHETIC|PGDMP' b.cms || fail 'the backup is readable'
decrypt() { openssl cms -decrypt -binary -inform DER -in "$1" -inkey backup.key -out "$2" 2>/dev/null; }
decrypt b.cms a2a.dump || fail 'the backup does not open with its key'
size=$(wc -c < b.cms)
cp b.cms changed.cms; printf '\377\377' | dd of=changed.cms bs=1 seek=$((size / 2)) conv=notrunc 2>/dev/null
! decrypt changed.cms x || fail 'a changed backup opens'
head -c $((size - 100)) b.cms > cut.cms
! decrypt cut.cms x || fail 'a cut backup opens'
docker cp a2a.dump a2a-check-db-1:/tmp/a2a.dump >/dev/null
docker exec a2a-check-db-1 sh -c 'createdb -U postgres -O a2a restored && pg_restore -U postgres -d restored --exit-on-error /tmp/a2a.dump'
[ "$(docker exec a2a-check-db-1 psql -U postgres -d restored -Atc 'SELECT t FROM synthetic')" = SYNTHETIC-ROW ] || fail 'the restored database lacks the row'
pass 'the backup is encrypted, refuses changes and restores'
