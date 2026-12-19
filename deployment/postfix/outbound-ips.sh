#!/usr/bin/env bash
# multi-ip: lets Postfix send from several public addresses.
#
# Run by the entrypoint before Postfix starts. Reads what the host passed in
# the generated Compose override (installer/rexo, `rexo ips apply`):
#
#   REXO_OUTBOUND_IPS   space-separated "slot,public,helo,bind,gateway" for
#                       every address except the primary one, e.g.
#                       "1,198.51.100.7,mail2.example.org,10.201.60.10,10.201.60.9"
#   REXO_PRIMARY_IP     the host's main address (slot 0: Postfix's own smtp
#                       transport, greeting with REXO_HOSTNAME)
#   REXO_DEFAULT_SLOT   the slot mail with no other choice leaves from
#
# For each address it:
#   1. sends traffic from <bind> (this container's address on the address's
#      own Docker network, rexo_out_<slot>) out through that network's
#      gateway: `ip rule from <bind>` plus a default route in its own table.
#      The network was created with com.docker.network.host_ipv4=<public>,
#      so Docker rewrites the source to <public> on the way out. Needs
#      NET_ADMIN, which the override adds; it only reaches this container's
#      own network namespace.
#   2. adds the transport rexo-ip-<slot> (an smtp client with
#      smtp_bind_address=<bind> and smtp_helo_name=<helo>) to master.cf;
#   3. maps <public> to rexo-ip-<slot> in /etc/postfix/rexo-ip/transports.
#
# Then it points rexo_ip_transport_maps (main.cf) at the database lookup and
# that table, and default_transport at the default address. An address whose
# routing cannot be set up gets no transport, so its mail leaves from the
# server default instead of failing; the result per address is written to
# /run/rexo-ips/status for the host to show (slot|address|ok|message).
#
# With no addresses passed, everything is put back to a single address:
# nothing in main.cf or master.cf differs from the image.
set -Eeuo pipefail

ips_dir="${REXO_IPS_DIR:-/etc/postfix/rexo-ip}"
pgsql_dir="${REXO_PGSQL_DIR:-/etc/postfix/pgsql}"
status_file="${REXO_IPS_STATUS:-/run/rexo-ips/status}"
table_base=1000

log() {
  printf 'rexo-postfix: outbound addresses: %s\n' "$*"
}

valid_ipv4() {
  local re='^(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}$'
  [[ "$1" =~ $re ]]
}

valid_fqdn() {
  local name="$1" label
  [[ ${#name} -ge 3 && ${#name} -le 253 && "$name" == *.* ]] || return 1
  [[ "$name" =~ ^[a-z0-9.-]+$ ]] || return 1
  IFS=. read -r -a labels <<<"$name"
  for label in "${labels[@]}"; do
    [[ "$label" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || return 1
  done
  [[ ! "${labels[${#labels[@]}-1]}" =~ ^[0-9]+$ ]]
}

mkdir -p "$ips_dir" "$(dirname "$status_file")"
: >"$status_file"

status() {
  printf '%s|%s|%s|%s\n' "$1" "$2" "$3" "$4" >>"$status_file"
}

# Every rexo-ip-* service from an earlier start goes first, so an address
# removed on the host leaves nothing behind.
while read -r service; do
  if [[ -n "$service" ]]; then postconf -MX "$service/unix" || true; fi
done < <(postconf -M 2>/dev/null | awk '$1 ~ /^rexo-ip-[0-9]+$/ && $2 == "unix" {print $1}')

single() {
  postconf -e 'rexo_ip_transport_maps =' 'default_transport = smtp'
  rm -f "$ips_dir/transports"
  if [[ -n "${REXO_PRIMARY_IP:-}" ]]; then status 0 "$REXO_PRIMARY_IP" ok "main address"; fi
}

entries="${REXO_OUTBOUND_IPS:-}"
default_slot="${REXO_DEFAULT_SLOT:-0}"
primary="${REXO_PRIMARY_IP:-}"

if [[ -z "$entries" && "$default_slot" == "0" ]]; then
  single
  exit 0
fi

if [[ -n "$primary" ]] && ! valid_ipv4 "$primary"; then
  log "REXO_PRIMARY_IP is not an IPv4 address; using a single address"
  single
  exit 0
fi
[[ "$default_slot" =~ ^([0-9]|[12][0-9]|30)$ ]] || {
  log "REXO_DEFAULT_SLOT is not a slot number; using the main address as the default"
  default_slot=0
}

transports="$ips_dir/transports.new"
printf '# Written by outbound-ips.sh at start. Do not edit.\n' >"$transports"
if [[ -n "$primary" ]]; then
  printf '%s smtp:\n' "$primary" >>"$transports"
  status 0 "$primary" ok "main address"
fi

ok_slots=" 0 "
for entry in $entries; do
  IFS=, read -r slot public helo bind gateway extra <<<"$entry"
  if [[ -n "${extra:-}" || ! "$slot" =~ ^([1-9]|[12][0-9]|30)$ ]] || ! valid_ipv4 "${public:-}" || ! valid_fqdn "${helo:-}" || ! valid_ipv4 "${bind:-}" || ! valid_ipv4 "${gateway:-}"; then
    log "ignored a malformed entry: $entry"
    status "${slot:-?}" "${public:-?}" failed "The host passed settings that are not valid."
    continue
  fi
  table=$((table_base + slot))
  # This container's address on the network must exist: the network is
  # attached by Compose from the same override.
  if ! ip -4 -o addr show 2>/dev/null | grep -q " inet ${bind}/"; then
    log "slot $slot: $bind is not an address of this container"
    status "$slot" "$public" failed "Postfix is not attached to the network for this address. Apply the settings again."
    continue
  fi
  while ip rule del pref "$table" >/dev/null 2>&1; do :; done
  if ! ip rule add from "$bind" lookup "$table" pref "$table" 2>/dev/null ||
    ! ip route replace default via "$gateway" table "$table" 2>/dev/null; then
    log "slot $slot: could not route $bind through $gateway (does the container have NET_ADMIN?)"
    status "$slot" "$public" failed "The route for this address could not be set up inside the Postfix container."
    continue
  fi
  postconf -M "rexo-ip-${slot}/unix=rexo-ip-${slot} unix - - n - - smtp"
  postconf -P \
    "rexo-ip-${slot}/unix/syslog_name=postfix/ip-${slot}" \
    "rexo-ip-${slot}/unix/smtp_bind_address=${bind}" \
    "rexo-ip-${slot}/unix/smtp_helo_name=${helo}"
  printf '%s rexo-ip-%s:\n' "$public" "$slot" >>"$transports"
  status "$slot" "$public" ok "sends as $helo"
  ok_slots="$ok_slots$slot "
  log "slot $slot: $public as $helo"
done
mv -f "$transports" "$ips_dir/transports"
chmod 644 "$ips_dir/transports"

# The database lookup: the address for this sender, or no row. %u keeps it
# to full addresses; the null sender (bounces) gets no row.
(
  umask 027
  printf '%s\n' \
    "# Written by outbound-ips.sh at start. Do not edit." \
    "hosts = postgres" \
    "dbname = rexo" \
    "user = rexo_mail" \
    "password = ${REXO_DB_MAIL_PASSWORD:-}" \
    "query = SELECT ip FROM mail_sender_ip('%u', '%d') AS t(ip) WHERE ip IS NOT NULL" \
    >"$pgsql_dir/sender-ip.cf"
)
chown root:postfix "$pgsql_dir/sender-ip.cf" 2>/dev/null || true

postconf -e "rexo_ip_transport_maps = pipemap:{pgsql:${pgsql_dir}/sender-ip.cf, texthash:${ips_dir}/transports}"
if [[ "$default_slot" != "0" && "$ok_slots" == *" $default_slot "* ]]; then
  postconf -e "default_transport = rexo-ip-${default_slot}:"
  log "server default: slot $default_slot"
else
  [[ "$default_slot" == "0" ]] || log "the default address (slot $default_slot) could not be set up; the main address is the default for now"
  postconf -e 'default_transport = smtp'
fi
