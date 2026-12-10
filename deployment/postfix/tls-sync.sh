#!/usr/bin/env bash
# Chooses the TLS certificate a mail service presents.
#
# Caddy obtains the real certificate for $REXO_HOSTNAME and keeps it in its
# data volume, mounted read-only at /caddy. Until that file exists (first
# start, DNS not pointing here yet) the service runs on a self-signed
# certificate so that it can start at all.
#
#   tls-sync.sh ensure                 pick a certificate once, then exit
#   tls-sync.sh watch COMMAND [ARG...] keep checking; run COMMAND whenever the
#                                      certificate in use has changed
#
# /etc/rexo/tls/live.crt and live.key always point at the pair to use.
#
# This file is used by both the Postfix and the Dovecot image and must be
# identical in deployment/postfix and deployment/dovecot.
set -Eeuo pipefail

: "${REXO_HOSTNAME:?REXO_HOSTNAME is not set}"

# The two directories can be overridden for testing only.
tls_dir="${REXO_TLS_DIR:-/etc/rexo/tls}"
caddy_dir="${REXO_CADDY_CERT_DIR:-/caddy/caddy/certificates/acme-v02.api.letsencrypt.org-directory/${REXO_HOSTNAME}}"

real_crt="${caddy_dir}/${REXO_HOSTNAME}.crt"
real_key="${caddy_dir}/${REXO_HOSTNAME}.key"
fallback_crt="${tls_dir}/fallback.crt"
fallback_key="${tls_dir}/fallback.key"
live_crt="${tls_dir}/live.crt"
live_key="${tls_dir}/live.key"

# The contract asks for an hourly check. While the fallback is in use the
# check runs every minute instead, so a new server switches to the real
# certificate soon after Caddy obtains it.
interval_real="${REXO_TLS_INTERVAL_REAL:-3600}"
interval_fallback="${REXO_TLS_INTERVAL_FALLBACK:-60}"

# Standard error, because some functions below return a value on standard
# output. Docker collects both streams.
log() {
  printf 'rexo-tls: %s\n' "$*" >&2
}

# True when Caddy's certificate and key are both present and belong together.
# Comparing the public keys also covers the moment when Caddy has written one
# file of a renewed pair but not yet the other.
real_pair_usable() {
  local cert_pub key_pub
  [[ -s "$real_crt" && -s "$real_key" ]] || return 1
  cert_pub="$(openssl x509 -in "$real_crt" -noout -pubkey 2>/dev/null)" || return 1
  key_pub="$(openssl pkey -in "$real_key" -pubout 2>/dev/null)" || return 1
  [[ -n "$cert_pub" && "$cert_pub" == "$key_pub" ]]
}

ensure_fallback() {
  [[ -s "$fallback_crt" && -s "$fallback_key" ]] && return 0
  log "creating a self-signed fallback certificate for ${REXO_HOSTNAME}"
  (
    umask 077
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
      -subj "/CN=${REXO_HOSTNAME}" \
      -addext "subjectAltName=DNS:${REXO_HOSTNAME}" \
      -keyout "$fallback_key" -out "$fallback_crt" 2>/dev/null
  )
  chmod 644 "$fallback_crt"
}

# Points the live links at the best available pair and prints which one:
# "real", "fallback", or "pending" when the real pair is already in use but
# is being rewritten right now (a renewal caught halfway). In that case
# nothing is touched: the running service keeps the certificate it has loaded.
select_live() {
  if real_pair_usable; then
    ln -sfn "$real_crt" "$live_crt"
    ln -sfn "$real_key" "$live_key"
    printf 'real\n'
  elif [[ -s "$real_crt" && -s "$real_key" && "$(readlink "$live_crt" 2>/dev/null || true)" == "$real_crt" ]]; then
    printf 'pending\n'
  else
    ensure_fallback
    ln -sfn "$fallback_crt" "$live_crt"
    ln -sfn "$fallback_key" "$live_key"
    printf 'fallback\n'
  fi
}

# Identifies the certificate in use, so a renewal (same path, new content) is
# noticed as well as a switch from fallback to real.
live_id() {
  local fingerprint
  fingerprint="$(openssl x509 -in "$live_crt" -noout -fingerprint -sha256 2>/dev/null)" || fingerprint="unreadable"
  printf '%s %s\n' "$(readlink "$live_crt")" "$fingerprint"
}

cmd_ensure() {
  local kind
  mkdir -p "$tls_dir"
  # Start from a clean choice: the service is about to load these files, so
  # "pending" (keep what is loaded) is not an option here.
  rm -f "$live_crt" "$live_key"
  kind="$(select_live)"
  log "using the ${kind} certificate ($(live_id))"
}

cmd_watch() {
  local kind previous current interval sleeper
  [[ $# -gt 0 ]] || { log "watch needs a reload command"; exit 64; }

  mkdir -p "$tls_dir"
  kind="$(select_live)"
  previous="$(live_id)"

  # Sleep in the background and wait for it, so a stop signal ends the loop
  # immediately instead of after the sleep.
  trap 'kill "${sleeper:-}" 2>/dev/null || true; exit 0' TERM INT

  while true; do
    if [[ "$kind" == "real" ]]; then interval="$interval_real"; else interval="$interval_fallback"; fi
    sleep "$interval" &
    sleeper=$!
    wait "$sleeper" || true

    kind="$(select_live)"
    if [[ "$kind" == "pending" ]]; then
      log "the certificate is being rewritten; checking again shortly"
      continue
    fi
    current="$(live_id)"
    if [[ "$current" != "$previous" ]]; then
      log "certificate changed, now using the ${kind} certificate (${current}); reloading"
      if "$@"; then
        previous="$current"
      else
        # Keep the old id so the reload is tried again at the next check.
        log "reload command failed; will retry at the next check"
      fi
    fi
  done
}

case "${1:-}" in
  ensure)
    cmd_ensure
    ;;
  watch)
    shift
    cmd_watch "$@"
    ;;
  *)
    printf 'usage: %s ensure | watch COMMAND [ARG...]\n' "$0" >&2
    exit 64
    ;;
esac
