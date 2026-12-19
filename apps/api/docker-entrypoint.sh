#!/usr/bin/env bash
# Starts the Rexo API container: derive connection URLs, apply database
# migrations, then hand over to Node.
set -Eeuo pipefail

urlencode() {
  node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$1"
}

# CONTRACTS.md section 4: the URLs are derived inside the container from the
# passwords in /opt/rexo/.env. Explicit values win, so a compose file may
# also pass DATABASE_URL and REDIS_URL directly.
if [[ -z "${DATABASE_URL:-}" && -n "${REXO_DB_APP_PASSWORD:-}" ]]; then
  DATABASE_URL="postgresql://rexo_app:$(urlencode "${REXO_DB_APP_PASSWORD}")@postgres:5432/rexo"
  export DATABASE_URL
fi
if [[ -z "${REDIS_URL:-}" && -n "${REDIS_PASSWORD:-}" ]]; then
  REDIS_URL="redis://:$(urlencode "${REDIS_PASSWORD}")@redis:6379"
  export REDIS_URL
fi

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "Rexo API cannot start: set DATABASE_URL, or REXO_DB_APP_PASSWORD so it can be derived." >&2
  exit 78
fi

# PostgreSQL may still be starting. Migrations are idempotent, so retrying is safe.
attempt=1
max_attempts="${REXO_MIGRATE_ATTEMPTS:-30}"
until node node_modules/prisma/build/index.js migrate deploy; do
  if (( attempt >= max_attempts )); then
    echo "Rexo API cannot start: database migrations failed after ${attempt} attempts. Check that PostgreSQL is running and that the rexo_app password is correct." >&2
    exit 1
  fi
  echo "Database is not ready for migrations yet (attempt ${attempt} of ${max_attempts}); trying again in 2 seconds." >&2
  attempt=$(( attempt + 1 ))
  sleep 2
done

exec node dist/main.js
