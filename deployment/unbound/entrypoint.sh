#!/usr/bin/env bash
# Starts Unbound for Rexo.email.
#
# 1. Writes who may ask (the rexo_dns network's range) from REXO_RESOLVER_NET.
# 2. Puts the DNSSEC root key in place from Debian's dns-root-data package.
# 3. Checks the configuration and runs Unbound in the foreground.
set -Eeuo pipefail

log() {
  printf 'rexo-unbound: %s\n' "$*"
}

fail() {
  printf 'rexo-unbound: error: %s\n' "$*" >&2
  exit 78
}

# The first three numbers of the private network the resolver lives on,
# the same value compose.yaml builds the network from (default 10.201.53).
net="${REXO_RESOLVER_NET:-10.201.53}"
if [[ ! "$net" =~ ^(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\.(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\.(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])$ ]]; then
  fail "REXO_RESOLVER_NET must be three numbers such as 10.201.53 (the network is <value>.0/24)"
fi

printf '%s\n' \
  "# Written by the container entrypoint at start. Do not edit." \
  "server:" \
  "    access-control: ${net}.0/24 allow" \
  > /etc/unbound/rexo-access.conf
chmod 644 /etc/unbound/rexo-access.conf

# Unbound updates this file while it runs, so it lives in a directory the
# unbound user owns. A fresh copy at every start is fine: the packaged key
# is the current root key, and Unbound picks up a rollover by itself.
install -o unbound -g unbound -m 644 /usr/share/dns/root.key /var/lib/unbound/root.key

unbound-checkconf /etc/unbound/unbound.conf >/dev/null \
  || fail "the Unbound configuration has an error; run unbound-checkconf in the container to see it"

log "recursive resolver for ${net}.0/24 starting"
exec unbound -d -c /etc/unbound/unbound.conf
