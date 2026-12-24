#!/bin/sh
# Nightly database backup (compose.hosted.yaml): one at the start and one a day, kept for A2A_BACKUP_DAYS days in the
# `backups` volume. Copy them to another place as well: a lost server takes this volume with it (docs/HOSTING.md).
# A file appears under its final name only when complete. Prints fixed messages only.
set -u
umask 077
PGPASSWORD="$(cat /run/a2a/superuser-password)"
export PGPASSWORD
while :; do
  name="/backups/a2a-$(date -u +%Y%m%d-%H%M%S).dump"
  if pg_dump -h db -U postgres -Fc -f "$name.part" a2a && mv "$name.part" "$name"; then
    echo "a2a-backup: done"
    find /backups -name 'a2a-*.dump' -mtime "+${A2A_BACKUP_DAYS:-14}" -delete
  else
    rm -f "$name.part"
    echo "a2a-backup: FAILED" >&2
  fi
  sleep 86400 &
  wait $!
done
