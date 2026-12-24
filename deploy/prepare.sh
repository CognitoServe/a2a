#!/bin/sh
# Runs before the other containers on every `docker compose up`. Creates the database passwords on the first start
# (nobody has to choose, see or store them) and hands the certificate to the server, which does not run as root and
# could not read a private key that only root may read. Each volume is mounted by one service. Never prints a secret.
set -eu
umask 077
random() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

# With a proxy in front (compose.hosted.yaml) the proxy holds the certificate, so none is needed here.
if [ -z "${A2A_BEHIND_PROXY:-}" ]; then
  for file in server.crt server.key; do
    if [ ! -s "/tls/$file" ]; then
      echo "a2a-prepare: deploy/tls/$file is missing (see docs/DEPLOYMENT.md)" >&2
      exit 1
    fi
  done
fi

if [ ! -s /db-secrets/app-password ]; then
  random > /db-secrets/superuser-password
  random > /db-secrets/app-password.new
  mv /db-secrets/app-password.new /db-secrets/app-password
fi
rm -f /server-secrets/*
printf 'postgres://a2a:%s@db:5432/a2a' "$(cat /db-secrets/app-password)" > /server-secrets/database-url
if [ -z "${A2A_BEHIND_PROXY:-}" ]; then
  cat /tls/server.crt > /server-secrets/server.crt
  cat /tls/server.key > /server-secrets/server.key
fi
# Mail and sign-in secrets (docs/HOSTING.md): each file in deploy/secrets, by fixed name.
for name in smtp-url google-client-secret github-client-secret; do
  if [ -s "/provided/$name" ]; then cat "/provided/$name" > "/server-secrets/$name"; fi
done

# The images' own users: postgres in the database image, node in the server image.
chown -R postgres:postgres /db-secrets
chown -R 1000:1000 /server-secrets
chmod 500 /db-secrets /server-secrets
chmod 400 /db-secrets/* /server-secrets/*
