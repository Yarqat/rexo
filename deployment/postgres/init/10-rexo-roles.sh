#!/usr/bin/env bash
# Creates the `rexo` database and its two roles.
#
#   rexo_app   owns the database and the public schema (the API's migrations)
#   rexo_mail  may connect and nothing else; the API's migration grants it
#              SELECT on the four mail views
#
# The postgres image runs this once, when the data directory is first
# created. It is safe to run again at any time, for example after changing a
# password in /opt/rexo/.env:
#
#   docker compose exec postgres bash /docker-entrypoint-initdb.d/10-rexo-roles.sh
set -Eeuo pipefail

: "${REXO_DB_APP_PASSWORD:?REXO_DB_APP_PASSWORD is not set}"
: "${REXO_DB_MAIL_PASSWORD:?REXO_DB_MAIL_PASSWORD is not set}"

superuser="${POSTGRES_USER:-postgres}"

export REXO_DB_APP_PASSWORD REXO_DB_MAIL_PASSWORD

run_psql() {
  psql --no-psqlrc --quiet --set ON_ERROR_STOP=1 --username "$superuser" "$@"
}

run_psql --dbname postgres <<'SQL'
-- Read the passwords from the environment instead of the command line (which
-- other processes could see). They are quoted by format(%L) below, so
-- nothing has to be escaped by hand.
\getenv app_password REXO_DB_APP_PASSWORD
\getenv mail_password REXO_DB_MAIL_PASSWORD

-- CREATE ROLE has no IF NOT EXISTS, and psql variables are not expanded
-- inside DO blocks, so build each statement only when it is needed.
SELECT 'CREATE ROLE rexo_app LOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_app') \gexec

SELECT 'CREATE ROLE rexo_mail LOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rexo_mail') \gexec

-- Always set the attributes and password, so a re-run repairs drift.
SELECT format(
  'ALTER ROLE rexo_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',
  :'app_password') \gexec

SELECT format(
  'ALTER ROLE rexo_mail WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD %L',
  :'mail_password') \gexec

SELECT 'CREATE DATABASE rexo OWNER rexo_app ENCODING ''UTF8'' TEMPLATE template0'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'rexo') \gexec

ALTER DATABASE rexo OWNER TO rexo_app;

-- Nobody connects by default; the two roles are let in by name. The same
-- default is removed from the maintenance databases so that rexo_mail can
-- reach `rexo` and nothing else (superusers are not affected).
REVOKE ALL ON DATABASE rexo FROM PUBLIC;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
GRANT CONNECT ON DATABASE rexo TO rexo_mail;
SQL

run_psql --dbname rexo <<'SQL'
ALTER SCHEMA public OWNER TO rexo_app;

-- rexo_mail gets no table privileges here. USAGE on the schema is only the
-- right to look names up in it; without it the SELECT that the API grants on
-- the views could never be used.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO rexo_mail;
SQL

echo "rexo database, rexo_app and rexo_mail are ready"
