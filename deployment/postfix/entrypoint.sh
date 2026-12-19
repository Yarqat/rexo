#!/usr/bin/env bash
# Starts Postfix for Rexo.email.
#
# 1. Checks the environment and writes the settings that depend on it.
# 2. Chooses a TLS certificate (Caddy's, or a self-signed fallback).
# 3. Runs these processes and stops the container if any of them ends, so
#    Docker restarts everything together:
#      - Postfix in the foreground
#      - the queue agent on port 8025
#      - the mail-ops agent on port 8026
#      - the certificate watcher, which reloads Postfix after a renewal
#      - the group policy service (sharing) on 127.0.0.1:10041
#      - the delivery agent, which copies Postfix's log file to standard
#        output and sends delivery results to the API
set -Eeuo pipefail

log() {
  printf 'rexo-postfix: %s\n' "$*"
}

fail() {
  printf 'rexo-postfix: error: %s\n' "$*" >&2
  exit 78
}

: "${REXO_HOSTNAME:?REXO_HOSTNAME is not set}"
: "${REXO_DB_MAIL_PASSWORD:?REXO_DB_MAIL_PASSWORD is not set}"
: "${REXO_QUEUE_AGENT_TOKEN:?REXO_QUEUE_AGENT_TOKEN is not set}"

# These values are written into configuration files, so refuse anything that
# could change the meaning of a line instead of trying to escape it.
[[ "$REXO_HOSTNAME" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] \
  || fail "REXO_HOSTNAME must be a plain host name such as mail.example.org"
[[ "$REXO_DB_MAIL_PASSWORD" =~ ^[A-Za-z0-9._~+/=@:,-]+$ ]] \
  || fail "REXO_DB_MAIL_PASSWORD may only contain letters, digits and . _ ~ + / = @ : , -"

# --- PostgreSQL lookup tables -------------------------------------------------

# One file per question Postfix asks. Each reads a view and nothing else.
# %s is the address or domain being looked up; Postfix quotes it safely.
pgsql_dir=/etc/postfix/pgsql

write_map() {
  local name="$1" query="$2"
  printf '%s\n' \
    "# Written by the container entrypoint at start. Do not edit." \
    "hosts = postgres" \
    "dbname = rexo" \
    "user = rexo_mail" \
    "password = ${REXO_DB_MAIL_PASSWORD}" \
    "query = ${query}" \
    > "${pgsql_dir}/${name}.cf"
}

# The files hold the database password: readable by root and Postfix only.
mkdir -p "$pgsql_dir"
chown root:postfix "$pgsql_dir"
chmod 750 "$pgsql_dir"
(
  umask 027
  write_map domains "SELECT domain FROM mail_domains WHERE domain = '%s'"
  write_map mailboxes "SELECT 1 FROM mail_mailboxes WHERE email = '%s'"
  # access controls: a destination mailbox whose "Receive mail" switch is off
  # (mail_receive_refused) is left out, so the alias still reaches the rest.
  # A row mapping an address to itself (kept next to a catch-all) stays.
  write_map aliases "SELECT destination FROM mail_aliases WHERE source = '%s' AND (destination = source OR destination NOT IN (SELECT address FROM mail_receive_refused))"
  write_map sender-logins "SELECT login FROM mail_sender_logins WHERE sender = '%s'"
  # Looked up with the signed-in mailbox. A row means sending is suspended.
  write_map send-denied "SELECT 'REJECT Sending is suspended for this account' FROM mail_mailboxes WHERE email = '%s' AND NOT can_send"
  # access controls: looked up with each recipient (RCPT TO). A row means the
  # mailbox, or an alias or group whose every destination is such a mailbox,
  # is not accepting mail: refused at once with a permanent error.
  write_map receive-refused "SELECT '550 5.2.1 Mailbox is not accepting mail' FROM mail_receive_refused WHERE address = '%s'"
  # campaigns: verified sending subdomains (relay_domains in main.cf).
  write_map campaign-domains "SELECT domain FROM mail_campaign_domains WHERE domain = '%s'"
  # campaigns: envelope senders the API may use on port 2525. Only the full
  # address is looked up (%d), and only verified sending subdomains of
  # domains and organisations that are not suspended answer OK.
  write_map campaign-senders "SELECT 'OK' FROM mail_campaign_domains WHERE domain = '%d'"
)
chown root:postfix "$pgsql_dir"/*.cf

# --- mail-ops: relay maps and report spool -------------------------------------

# On the rexo_mailops_postfix volume, so the relay settings survive a restart
# and Postfix never starts with a missing map. Relay files are root-only
# (they hold passwords); the report spool belongs to the pipe's user.
mailops=/var/lib/rexo/mail-ops
install -d -o root -g root -m 755 "$mailops"
install -d -o root -g root -m 700 "$mailops/relay"
for f in transport.regexp sasl_passwd; do
  if [[ ! -f "$mailops/relay/$f" ]]; then
    install -o root -g root -m 600 /dev/null "$mailops/relay/$f"
  fi
done
chown root:root "$mailops"/relay/*
chmod 600 "$mailops"/relay/*
install -d -o rexo-reports -g rexo-reports -m 700 "$mailops/reports" "$mailops/reports/new" "$mailops/reports/tmp"

# --- mail-rules: forwarding with sender rewriting (see main.cf) ----------------

srs_host="${REXO_HOSTNAME,,}"
(
  umask 027
  # A row means "send through srsfwd": the mail is being forwarded. That is
  # the case when the sender is not on a hosted domain, and also when it is
  # an address on a hosted domain that nobody here owns (not in
  # mail_sender_logins, +extension ignored): only mail from outside can carry
  # such a sender (signed-in senders must own theirs), and passing it on
  # unchanged from this server would make the receiving server's SPF check
  # vouch for a forgery. The query uses %u, so Postfix only runs it for the
  # full sender, not for "@domain"; the null sender gets no row. This
  # server's own name is excluded: mail that already has an SRS sender goes
  # straight out, so it cannot loop. Campaign mail from a sending subdomain
  # (campaigns) is not a forward either and keeps its own sender, which
  # carries the bounce address the API reads.
  write_map srs-forward "SELECT 'srsfwd:[127.0.0.1]:10027' WHERE '%u' <> '' AND '%d' <> '${srs_host}' AND NOT EXISTS (SELECT 1 FROM mail_campaign_domains WHERE domain = '%d') AND (NOT EXISTS (SELECT 1 FROM mail_domains WHERE domain = '%d') OR NOT EXISTS (SELECT 1 FROM mail_sender_logins WHERE sender = split_part('%u', '+', 1) || '@' || '%d'))"
  # The server's own name receives returned forwards, unless it is also a
  # hosted mail domain (Postfix refuses a name that is both).
  write_map srs-domain "SELECT '%s' WHERE '%s' = '${srs_host}' AND NOT EXISTS (SELECT 1 FROM mail_domains WHERE domain = '%s')"
)
chown root:postfix "$pgsql_dir"/srs-*.cf

# Only SRS addresses on this server's name are looked up in PostSRSd. The
# host name has passed the check above, so escaping the dots is enough.
printf '%s\n' \
  "# Written by the container entrypoint at start. Do not edit." \
  "/^(SRS[01][-+=].+@${srs_host//./\\.})\$/ \${1}" \
  > /etc/postfix/srs-reverse.regexp
# Forwarded mail that Rspamd marked as spam is not passed on to other servers.
printf '%s\n' \
  "# Written by the container entrypoint at start. Do not edit." \
  "/^X-Spam:[[:space:]]*Yes/ DISCARD marked as spam, not forwarded" \
  > /etc/postfix/srs-header-checks
chmod 644 /etc/postfix/srs-reverse.regexp /etc/postfix/srs-header-checks

# campaigns: the pipe to the API runs as rexocampaign with an empty
# environment, so it reads the shared token from this file.
(
  umask 027
  printf '%s\n' "$REXO_QUEUE_AGENT_TOKEN" > /etc/postfix/rexo-campaign-inbound.token
)
chown root:rexocampaign /etc/postfix/rexo-campaign-inbound.token
chmod 640 /etc/postfix/rexo-campaign-inbound.token

# --- Host name ----------------------------------------------------------------

postconf -e "myhostname = ${REXO_HOSTNAME}"

# --- Sender trust ---------------------------------------------------------------

# Incoming Authentication-Results headers in this server's name are removed
# (header_checks in main.cf); the only one left is the one Rspamd adds.
/usr/local/bin/rexo-auth-results-checks "$REXO_HOSTNAME" /etc/postfix/own-auth-results.regexp

# --- multi-ip: outbound addresses -------------------------------------------------

# Transports and routes for the extra public addresses the host passed in
# (outbound-ips.sh). With none, it leaves a single-address server as it is.
/usr/local/bin/rexo-outbound-ips

# --- TLS ------------------------------------------------------------------------

/usr/local/bin/rexo-tls-sync ensure

# --- Run ------------------------------------------------------------------------

pids=()

stop_all() {
  trap - TERM INT
  log "stopping"
  postfix stop >/dev/null 2>&1 || true
  if [[ ${#pids[@]} -gt 0 ]]; then
    kill "${pids[@]}" 2>/dev/null || true
  fi
}
trap 'stop_all; exit 0' TERM INT

/usr/local/bin/rexo-queue-agent &
pids+=("$!")

# mail-ops: reports, held mail and relay maps for the API (port 8026).
/usr/local/bin/rexo-mailops-agent &
pids+=("$!")

/usr/local/bin/rexo-tls-sync watch postfix reload &
pids+=("$!")

# sharing: decides who may send to groups and which messages wait for a
# moderator (check_policy_service on 127.0.0.1:10041, see main.cf).
/usr/local/bin/rexo-group-policy &
pids+=("$!")

# Started before Postfix so no log line is missed: it waits for the log file
# to appear and copies every line of it to standard output.
mkdir -p /var/log/rexo-postfix
/usr/local/bin/rexo-delivery-agent &
pids+=("$!")

# `start-fg` checks the configuration and the queue directories first, then
# keeps the master process in the foreground. It logs to the file the
# delivery agent copies to standard output.
postfix start-fg &
pids+=("$!")

# Wait until the first of these processes ends, whichever it is.
status=0
wait -n || status=$?
log "a process ended (status ${status}); stopping the container so it restarts cleanly"
stop_all
exit 1
