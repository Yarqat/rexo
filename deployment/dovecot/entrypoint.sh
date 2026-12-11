#!/usr/bin/env bash
# Starts Dovecot for Rexo.email.
#
# 1. Checks the environment and writes the settings that depend on it.
# 2. Chooses a TLS certificate (Caddy's, or a self-signed fallback).
# 3. Runs Dovecot and the certificate watcher, and stops the container if
#    either ends, so Docker restarts both together.
set -Eeuo pipefail

log() {
  printf 'rexo-dovecot: %s\n' "$*"
}

fail() {
  printf 'rexo-dovecot: error: %s\n' "$*" >&2
  exit 78
}

: "${REXO_HOSTNAME:?REXO_HOSTNAME is not set}"
: "${REXO_DB_MAIL_PASSWORD:?REXO_DB_MAIL_PASSWORD is not set}"
: "${RSPAMD_CONTROLLER_PASSWORD:?RSPAMD_CONTROLLER_PASSWORD is not set}"

# These values are written into configuration files, so refuse anything that
# could change the meaning of a line instead of trying to escape it.
[[ "$REXO_HOSTNAME" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] \
  || fail "REXO_HOSTNAME must be a plain host name such as mail.example.org"
[[ "$REXO_DB_MAIL_PASSWORD" =~ ^[A-Za-z0-9._~+/=@:,-]+$ ]] \
  || fail "REXO_DB_MAIL_PASSWORD may only contain letters, digits and . _ ~ + / = @ : , -"
# Rspamd places this one inside a quoted string in its own configuration and
# has no entrypoint to check it, so it is checked here.
[[ "$RSPAMD_CONTROLLER_PASSWORD" =~ ^[A-Za-z0-9._~+/=@:,-]+$ ]] \
  || fail "RSPAMD_CONTROLLER_PASSWORD may only contain letters, digits and . _ ~ + / = @ : , -"

# --- Settings that come from the environment ----------------------------------

# Included by dovecot.conf. Holds the database password: root and the
# dovecot group only.
generated=/etc/dovecot/rexo-generated.conf
(
  umask 027
  printf '%s\n' \
    "# Written by the container entrypoint at start. Do not edit." \
    "hostname = ${REXO_HOSTNAME}" \
    "" \
    "sql_driver = pgsql" \
    "pgsql postgres {" \
    "  parameters {" \
    "    dbname = rexo" \
    "    user = rexo_mail" \
    "    password = ${REXO_DB_MAIL_PASSWORD}" \
    "  }" \
    "}" \
    > "$generated"
)
chown root:dovecot "$generated"

# Read by the spam-training program, which runs as vmail.
mkdir -p /etc/rexo
(
  umask 027
  printf '%s' "$RSPAMD_CONTROLLER_PASSWORD" > /etc/rexo/rspamd-controller-password
)
chown root:vmail /etc/rexo/rspamd-controller-password

# --- Mail volume --------------------------------------------------------------

# A new volume belongs to root. Only the top directory is changed here; the
# mailboxes below it are created by Dovecot as vmail.
chown vmail:vmail /var/vmail
chmod 770 /var/vmail

# --- TLS ------------------------------------------------------------------------

/usr/local/bin/rexo-tls-sync ensure

# --- Compile the administrator Sieve scripts ----------------------------------

# Mail processes run as vmail and cannot write next to these scripts, so the
# compiled form is produced here. Without it Dovecot still works: it compiles
# the script in memory each time and logs a warning.
for script in /etc/dovecot/sieve/*.sieve; do
  if ! sievec "$script"; then
    log "warning: could not precompile ${script}"
  fi
done

# --- Run ------------------------------------------------------------------------

pids=()

stop_all() {
  trap - TERM INT
  log "stopping"
  doveadm stop >/dev/null 2>&1 || true
  if [[ ${#pids[@]} -gt 0 ]]; then
    kill "${pids[@]}" 2>/dev/null || true
  fi
}
trap 'stop_all; exit 0' TERM INT

/usr/local/bin/rexo-tls-sync watch doveadm reload &
pids+=("$!")

# --- migration-backup-release: the migration agent ---------------------------
# Lets the API copy mail in from other providers and import restored
# mailboxes (see migration-agent.py). Restarted if it stops, so a crash in it
# never takes IMAP and delivery down with it. Off when no token is set.
if [[ -n "${REXO_MIGRATION_AGENT_TOKEN:-}" ]]; then
  (
    while true; do
      /usr/local/bin/rexo-migration-agent || true
      sleep 10
    done
  ) &
  pids+=("$!")
else
  log "REXO_MIGRATION_AGENT_TOKEN is not set; moving mail in from other providers is unavailable"
fi

# --- Storage usage for the admin panel ------------------------------------------

# Every five minutes, write Dovecot's own quota figures for every mailbox to
# the shared volume the API reads (read-only) at the same path. The file is
# replaced in one rename so the API never reads half of it. A failed run
# keeps the previous file; the API treats a file older than 30 minutes as
# unknown rather than showing stale numbers.
usage_dir=/var/lib/rexo/usage
mkdir -p "$usage_dir"
chmod 755 "$usage_dir"

write_usage() {
  local tmp
  tmp="$(mktemp "${usage_dir}/.usage.XXXXXX")" || return 1
  if doveadm -f json quota get -A > "$tmp" 2>"${tmp}.err"; then
    chmod 644 "$tmp"
    mv -f "$tmp" "${usage_dir}/usage.json"
    rm -f "${tmp}.err"
  else
    log "warning: could not read quota usage: $(head -c 300 "${tmp}.err" 2>/dev/null)"
    rm -f "$tmp" "${tmp}.err"
  fi
}

(
  # Give Dovecot time to start before the first run.
  sleep 30
  while true; do
    write_usage || true
    sleep 300
  done
) &
pids+=("$!")

# --- sharing: Dovecot ACL files from the mail_acl view --------------------------

# Members of shared mailboxes and delegates get their access from dovecot-acl
# files that this loop keeps in step with the database. If it stops, the
# container restarts like for any other helper.
/usr/local/bin/rexo-sharing-sync watch &
pids+=("$!")

# After a restart of the same container the old pid file is still there, and
# its number may now belong to another process, which Dovecot would take for
# a running copy of itself.
rm -f /run/dovecot/master.pid

# -F keeps Dovecot in the foreground.
dovecot -F &
pids+=("$!")

# Wait until the first of these processes ends, whichever it is.
status=0
wait -n || status=$?
log "a process ended (status ${status}); stopping the container so it restarts cleanly"
stop_all
exit 1
