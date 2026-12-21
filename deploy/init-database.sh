#!/bin/sh
# Runs once, when the database volume is empty. Team isolation relies on row-level security, which superusers skip,
# so the server gets its own ordinary role that owns only the A2A database (D-037).
set -eu
psql -v ON_ERROR_STOP=1 --no-psqlrc --quiet --username postgres --dbname postgres <<'SQL'
\set password `cat /run/a2a/app-password`
CREATE ROLE a2a LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'password';
CREATE DATABASE a2a OWNER a2a;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
SQL
