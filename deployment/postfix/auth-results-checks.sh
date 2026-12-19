#!/usr/bin/env bash
# Writes the header_checks table (main.cf) that removes every incoming
# Authentication-Results header carrying this server's authserv-id, so a
# sender cannot plant a verdict in our name. Webmail trusts only the topmost
# Authentication-Results header whose authserv-id is REXO_HOSTNAME, which
# must therefore be the one Rspamd adds on delivery.
#
#   rexo-auth-results-checks <host name> <output file>
#
# Called by the container entrypoint at start; the installer tests call it
# too. The regexp matches the host name anywhere in the header as a whole
# token after white space or a comment, which covers every way webmail could
# read it as the authserv-id (comments, nested ones included, a version
# number, no space before ";"). A header from another server that merely
# mentions our name is removed as well; webmail ignores those anyway.
# Postfix regexp tables are case-insensitive and treat a newline in a folded
# header as an ordinary character, so "." also crosses continuation lines.
set -Eeuo pipefail

host="${1:-}"
out="${2:-}"
if [[ -z "$host" || -z "$out" ]]; then
  printf 'usage: %s <host name> <output file>\n' "${0##*/}" >&2
  exit 64
fi
# Written into a regular expression: refuse anything but a plain host name.
if ! [[ "$host" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]]; then
  printf 'rexo-auth-results-checks: error: "%s" is not a plain host name such as mail.example.org\n' "$host" >&2
  exit 78
fi
escaped="${host//./\\.}"

tmp="${out}.tmp.$$"
printf '%s\n' \
  "# Written by the container entrypoint at start. Do not edit." \
  "# Removes Authentication-Results headers in this server's name from incoming mail;" \
  "# Rspamd adds the real one afterwards, as a milter (milter headers skip header_checks)." \
  "/^Authentication-Results:(.*[[:space:]()])?${escaped}([[:space:];(].*)?\$/ IGNORE" \
  >"$tmp"
chmod 644 "$tmp"
mv -f "$tmp" "$out"
