#!/usr/bin/env bash
# Starts PostSRSd for Rexo.email.
#
# PostSRSd turns the sender of a forwarded message (someone@example.net) into
# an address on this server's own name (SRS0=...@<REXO_HOSTNAME>), so the
# server that receives the forward sees a sender this server may use and SPF
# passes. A bounce sent back to that address is turned into the original
# sender again. The address carries a signature made with REXO_SRS_SECRET, so
# nobody can use the server as a relay by making such addresses up.
set -Eeuo pipefail

fail() {
  printf 'rexo-postsrsd: error: %s\n' "$*" >&2
  exit 78
}

: "${REXO_HOSTNAME:?REXO_HOSTNAME is not set}"
: "${REXO_SRS_SECRET:?REXO_SRS_SECRET is not set}"

# Both values are written into configuration files, so anything that could
# change the meaning of a line is refused instead of escaped.
[[ "$REXO_HOSTNAME" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] \
  || fail "REXO_HOSTNAME must be a plain host name such as mail.example.org"
[[ "$REXO_SRS_SECRET" =~ ^[A-Za-z0-9_-]{32,}$ ]] \
  || fail "REXO_SRS_SECRET must be at least 32 letters, digits, - or _ (the installer generates one)"

hostname="${REXO_HOSTNAME,,}"

# Read by PostSRSd as root before it drops privileges and locks itself into
# its chroot, so only root needs to read it.
(
  umask 077
  printf '%s\n' "$REXO_SRS_SECRET" > /etc/postsrsd.secret
)

# srs-domain: rewritten senders use the server's own name, which already
# points at this server; it needs an SPF record (see the docs).
# domains: empty. Postfix only sends mail from outside senders here (see
# main.cf, sender_dependent_default_transport_maps), so there is no list of
# hosted domains to keep in sync.
# socketmap: all addresses inside the container; the container itself is
# only on rexo_srs, which nothing but Postfix can reach. Quoted: the
# configuration parser reads an unquoted * as the end of the value.
printf '%s\n' \
  "# Written by the container entrypoint at start. Do not edit." \
  "srs-domain = \"${hostname}\"" \
  "domains = {}" \
  "socketmap = \"inet4:*:10003\"" \
  "keep-alive = 30" \
  "original-envelope = embedded" \
  "secrets-file = \"/etc/postsrsd.secret\"" \
  "unprivileged-user = \"postsrsd\"" \
  "chroot-dir = \"/var/lib/postsrsd\"" \
  "syslog = off" \
  > /etc/postsrsd.conf
chmod 644 /etc/postsrsd.conf

printf 'rexo-postsrsd: rewriting forwarded senders to @%s\n' "$hostname"
# Stays in the foreground and logs to standard error, which is the container log.
exec /usr/sbin/postsrsd -C /etc/postsrsd.conf
