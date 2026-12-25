#!/bin/bash
# Nightly database backup (compose.hosted.yaml): one at the start and one a day, kept for A2A_BACKUP_DAYS days in the
# `backups` volume. Copy them to another place as well: a lost server takes this volume with it (docs/HOSTING.md).
# Each file is encrypted (AES-256-GCM, CMS) to deploy/secrets/backup-recipient.crt before it touches the disk. Its private
# key is kept elsewhere, so neither this server nor a copied volume can open a backup. Without the certificate no
# backup is made, and this service stays unhealthy: an unencrypted backup is never written.
# A file appears under its final name only when complete. Prints fixed messages only.
set -u -o pipefail
umask 077
RECIPIENT=/provided/backup-recipient.crt
PGPASSWORD="$(cat /run/a2a/superuser-password)"
export PGPASSWORD
while :; do
  wait_for=86400
  name="/backups/a2a-$(date -u +%Y%m%d-%H%M%S).dump.cms"
  rm -f /backups/a2a-*.part
  if ! openssl x509 -in "$RECIPIENT" -noout >/dev/null 2>&1; then
    echo "a2a-backup: FAILED: deploy/secrets/backup-recipient.crt is missing or not a certificate; no backup is made (docs/HOSTING.md)" >&2
    wait_for=300
  elif pg_dump -h db -U postgres -Fc a2a | openssl cms -encrypt -binary -stream -aes-256-gcm -outform DER -recip "$RECIPIENT" -out "$name.part" && mv "$name.part" "$name"; then
    echo "a2a-backup: done"
    # Unencrypted files of versions before 0.2.5 are reported, never deleted: they may be the only copy.
    find /backups -name 'a2a-*.dump.cms' -mtime "+${A2A_BACKUP_DAYS:-14}" -delete
    if ls /backups/a2a-*.dump >/dev/null 2>&1; then echo "a2a-backup: unencrypted backups of an earlier version are still in this volume (docs/HOSTING.md)" >&2; fi
  else
    rm -f "$name.part"
    echo "a2a-backup: FAILED" >&2
    wait_for=3600
  fi
  sleep "$wait_for" &
  wait $!
done
