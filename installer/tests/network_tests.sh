# multi-ip: tests for several public addresses (install.sh "multi-ip" and
# rexo ips / network-from-panel). Loaded by run.sh, which provides the
# harness (t, assert_*, fail, stubs, run_cli, setup_cli_home) and has the
# installer loaded as a library.
#
# shellcheck shell=bash disable=SC2034,SC2329,SC2016

NET_STUBS="$WORK/net-stubs"
mkdir -p "$NET_STUBS"

# The host's interfaces: STUB_HOST_ADDRS is "address/prefix=interface ...";
# the route to the internet leaves from STUB_ROUTE_SRC.
stub "$NET_STUBS" ip <<'EOF'
#!/bin/sh
case "$*" in
  "-o addr show scope global")
    n=2
    for entry in ${STUB_HOST_ADDRS-203.0.113.25/24=eth0}; do
      addr="${entry%%=*}"; iface="${entry#*=}"
      case "$addr" in *:*) fam=inet6 ;; *) fam=inet ;; esac
      echo "$n: $iface    $fam $addr scope global $iface\\       valid_lft forever preferred_lft forever"
      n=$((n + 1))
    done
    exit 0 ;;
  "-4 route get 1.1.1.1")
    echo "1.1.1.1 via 203.0.113.1 dev eth0 src ${STUB_ROUTE_SRC:-203.0.113.25} uid 0"
    exit 0 ;;
  -6*) exit 0 ;;
esac
exit 0
EOF

# Docker for network-from-panel: the settings in the database, Docker's
# networks and what Postfix reported. Everything else goes to the shared stub.
stub "$NET_STUBS" docker <<EOF
#!/bin/sh
all="\$*"
case "\$all" in
  *"host_network_config()"*)
    echo "docker \$*" >>"\$STUB_LOG"
    [ "\${STUB_DB_DOWN:-0}" = 1 ] && { echo "psql: error: connection refused" >&2; exit 2; }
    printf '%b' "\${STUB_NETWORK_LINES:-}"
    exit 0 ;;
  "network ls"*)
    echo "docker \$*" >>"\$STUB_LOG"
    printf '%b' "\${STUB_DOCKER_NETWORKS:-rexo_internal\nrexo_dns\n}"
    exit 0 ;;
  "network inspect"*)
    echo "docker \$*" >>"\$STUB_LOG"
    echo "\${STUB_NETWORK_HOSTIP:-}"
    exit 0 ;;
  "network rm"*)
    echo "docker \$*" >>"\$STUB_LOG"
    exit 0 ;;
  *"exec -T postfix cat /run/rexo-ips/status"*)
    echo "docker \$*" >>"\$STUB_LOG"
    printf '%b' "\${STUB_POSTFIX_STATUS:-}"
    exit 0 ;;
  "compose version --short")
    echo "\${STUB_COMPOSE_VERSION:-2.29.0}"
    exit 0 ;;
esac
exec "$DOCKER_STUBS/docker" "\$@"
EOF

run_cli_net() {
  : >"$STUB_LOG"
  rm -f "$STUB_LOG.up"
  PATH="$NET_STUBS:$DOCKER_STUBS:$STUBS:$PATH" \
    STUB_LOG="$STUB_LOG" \
    REXO_NEWS_URL="$TEST_NEWS_URL" \
    REXO_OS_RELEASE="$FIXTURES/debian-12" \
    REXO_HOME="$CLI_HOME" \
    REXO_LIB="$INSTALLER_DIR/install.sh" \
    REXO_HEALTH_TIMEOUT=6 \
    REXO_LOG_FILE="$WORK/cli.log" \
    REXO_LOCK_DIR="$WORK/cli-lock" \
    REXO_BIN_PATH="$WORK/bin/rexo" \
    REXO_SYSTEMD_DIR="$WORK/systemd" \
    REXO_SYSTEMD_UNIT_DIR="$WORK/units" \
    REXO_PERIODIC_DIR="$WORK/periodic/daily" \
    REXO_BACKUP_LOG="$WORK/backup.log" \
    REXO_TTY="$WORK/no-tty" \
    NO_COLOR=1 \
    bash "$INSTALLER_DIR/rexo" "$@" 2>&1 | tee -a "$TRANSCRIPT"
}

TWO_ADDRS="203.0.113.25/24=eth0 198.51.100.7/32=eth0 2001:db8::25/64=eth0 172.17.0.1/16=docker0 10.201.53.1/24=br-1a2b 10.0.0.5/24=eth1 fe80::1/64=eth0"
GOOD_LINES='ip|0|203.0.113.25||1|1|1\nip|1|198.51.100.7|mail2.example.org|1|1|0\n'

setup_net_home() {
  setup_cli_home
  mkdir -p "$CLI_HOME/run/request" "$CLI_HOME/installer"
  rm -rf "$CLI_HOME/network" "$WORK/cli-lock"
}

# --- discovery ---------------------------------------------------------------------

test_network_host_ips_discovery() {
  local out json="$WORK/ips-test.json"
  out="$(PATH="$NET_STUBS:$PATH" STUB_HOST_ADDRS="$TWO_ADDRS" host_public_ips)"
  assert_eq "$out" $'203.0.113.25 4 eth0\n198.51.100.7 4 eth0\n2001:db8::25 6 eth0' "public addresses only, Docker bridges and private ranges left out"
  assert_eq "$(PATH="$NET_STUBS:$PATH" host_primary_ipv4)" 203.0.113.25 "the route's source address"
  PATH="$NET_STUBS:$PATH" STUB_HOST_ADDRS="$TWO_ADDRS" render_host_ips 203.0.113.25 >"$json"
  assert_json "$json"
  assert_eq "$(json_field "$json" primary)" 203.0.113.25
  assert_eq "$(grep -c '"address"' "$json")" 3 "three addresses"
  assert_contains "$(cat "$json")" '{"address": "198.51.100.7", "family": 4, "interface": "eth0", "primary": false}'
  assert_contains "$(cat "$json")" '{"address": "203.0.113.25", "family": 4, "interface": "eth0", "primary": true}'
  # A private route source (a cloud server behind NAT) falls back to what the lookup services saw.
  PUBLIC_IPS_DONE=1 PUBLIC_IPV4=192.0.2.44
  assert_eq "$(PATH="$NET_STUBS:$PATH" STUB_ROUTE_SRC=10.0.0.5 host_primary_ipv4)" 192.0.2.44
  # Odd interface names never reach the JSON.
  out="$(PATH="$NET_STUBS:$PATH" STUB_HOST_ADDRS='198.51.100.9/32=eth0"x' host_public_ips)"
  assert_eq "$out" "198.51.100.9 4 " "an interface name with a quote is dropped"
}

test_network_write_host_ips_file() {
  rm -rf "$REXO_RUN_DIR"
  LOG_ENABLED=0 OPT_DRY_RUN=0
  PATH="$NET_STUBS:$PATH" STUB_HOST_ADDRS="$TWO_ADDRS" write_host_ips
  assert_json "$REXO_RUN_DIR/ips.json"
  assert_eq "$(file_mode_of "$REXO_RUN_DIR/ips.json")" 644
  assert_contains "$(cat "$REXO_RUN_DIR/ips.json")" '"detectedAt": "20'
}

# --- checking the settings ---------------------------------------------------------

test_network_validate_good_settings() {
  host_public_ips() { printf '203.0.113.25 4 eth0\n198.51.100.7 4 eth0\n198.51.100.8 4 eth0\n'; }
  network_validate 'ip|0|203.0.113.25||1|1|0' 'ip|1|198.51.100.7|mail2.example.org|1|1|1' 'ip|2|198.51.100.8|news.example.org|1|0|0' || fail "good settings refused: $NETWORK_ERROR"
  assert_eq "${NET_SLOTS[*]}" "0 1 2"
  assert_eq "$NET_DEFAULT_SLOT" 1
  assert_eq "$NET_PRIMARY" 203.0.113.25
  network_is_single && fail "three addresses are not a single-address server"
  network_restricts_incoming || fail "198.51.100.8 does not receive mail"
  # Just the main address, sending, receiving and the default: nothing to do.
  network_validate 'ip|0|203.0.113.25||1|1|1' || fail "the main address alone was refused"
  network_is_single || fail "the main address alone is a single-address server"
  network_validate || fail "no settings at all were refused"
  network_is_single || fail "no settings is a single-address server"
}

test_network_validate_refuses_bad_settings() {
  local bad
  host_public_ips() { printf '203.0.113.25 4 eth0\n198.51.100.7 4 eth0\n'; }
  while IFS='#' read -r why bad; do
    [[ -n "$why" ]] || continue
    # shellcheck disable=SC2086
    if network_validate 'ip|0|203.0.113.25||1|1|1' $bad; then fail "accepted ($why): $bad"; fi
    [[ -n "$NETWORK_ERROR" ]] || fail "no reason given ($why)"
  done <<'LIST'
not on the host#ip|1|198.51.100.99|mail2.example.org|1|1|0
private address#ip|1|10.0.0.5|mail2.example.org|1|1|0
not a host name#ip|1|198.51.100.7|localhost|1|1|0
upper case host name#ip|1|198.51.100.7|Mail2.example.org|1|1|0
digits only last label#ip|1|198.51.100.7|mail.example.123|1|1|0
shell in the host name#ip|1|198.51.100.7|$(touch${IFS}x).example.org|1|1|0
semicolon#ip|1|198.51.100.7|a.example.org;rm|1|1|0
extra field#ip|1|198.51.100.7|mail2.example.org|1|1|0|1
slot out of range#ip|31|198.51.100.7|mail2.example.org|1|1|0
slot taken twice#ip|0|198.51.100.7|mail2.example.org|1|1|0
address twice#ip|1|203.0.113.25|mail2.example.org|1|1|0
leading zeros#ip|1|198.51.100.07|mail2.example.org|1|1|0
two defaults#ip|1|198.51.100.7|mail2.example.org|1|1|1
LIST
  # The main address may not have a HELO name of its own or stop receiving.
  network_validate 'ip|0|203.0.113.25|other.example.org|1|1|1' && fail "the main address took another HELO name"
  network_validate 'ip|0|203.0.113.25||1|0|1' && fail "the main address stopped receiving"
  # No default, or a default that does not send.
  network_validate 'ip|0|203.0.113.25||1|1|0' 'ip|1|198.51.100.7|mail2.example.org|1|1|0' && fail "no default was accepted"
  network_validate 'ip|0|203.0.113.25||1|1|0' 'ip|1|198.51.100.7|mail2.example.org|0|1|1' && fail "a default that is off was accepted"
  # Without the main address nothing can be applied.
  network_validate 'ip|1|198.51.100.7|mail2.example.org|1|1|1' && fail "settings without the main address were accepted"
  true
}

test_network_fqdn_rule() {
  local name
  for name in mail.example.org a.b mail-2.example.co.uk xn--bcher-kva.example; do
    valid_fqdn "$name" || fail "$name was refused"
  done
  for name in "" localhost example. .example.org a..b mail.example.org- -mail.example.org MAIL.example.org mail.123 "a b.org" "$(printf 'a%.0s' {1..64}).org"; do
    if valid_fqdn "$name"; then fail "\"$name\" was accepted"; fi
  done
}

# --- the override --------------------------------------------------------------------

test_network_override_render() {
  local out
  host_public_ips() { printf '203.0.113.25 4 eth0\n198.51.100.7 4 eth0\n198.51.100.8 4 eth0\n'; }
  REXO_ENV_FILE="$WORK/none.env"
  network_validate 'ip|0|203.0.113.25||1|1|0' 'ip|1|198.51.100.7|mail2.example.org|1|1|1' 'ip|2|198.51.100.8|news.example.org|1|0|0' || fail "$NETWORK_ERROR"
  out="$(render_network_override)"
  assert_contains "$out" "$REXO_NETWORK_MARKER"
  assert_contains "$out" "    cap_add: [NET_ADMIN]"
  assert_contains "$out" '      REXO_PRIMARY_IP: "203.0.113.25"'
  assert_contains "$out" '      REXO_DEFAULT_SLOT: "1"'
  assert_contains "$out" '      REXO_OUTBOUND_IPS: "1,198.51.100.7,mail2.example.org,10.201.60.10,10.201.60.9 2,198.51.100.8,news.example.org,10.201.60.18,10.201.60.17"'
  assert_contains "$out" $'      out_1:\n        ipv4_address: 10.201.60.10'
  assert_contains "$out" $'  out_2:\n    name: rexo_out_2\n    driver: bridge\n    driver_opts:\n      com.docker.network.host_ipv4: "198.51.100.8"'
  assert_contains "$out" $'        - subnet: 10.201.60.16/29\n          gateway: 10.201.60.17'
  # 198.51.100.8 does not receive: only the other two are bound, for Postfix and Dovecot.
  assert_contains "$out" $'    ports: !override\n      - "203.0.113.25:25:25"\n      - "203.0.113.25:465:465"\n      - "203.0.113.25:587:587"\n      - "198.51.100.7:25:25"'
  assert_contains "$out" $'  dovecot:\n    ports: !override\n      - "203.0.113.25:993:993"\n      - "203.0.113.25:4190:4190"\n      - "198.51.100.7:993:993"'
  assert_not_contains "$out" "198.51.100.8:25:25"
  assert_not_contains "$out" "0.0.0.0"
  # Every address receives: the ports are left as compose.yaml has them.
  network_validate 'ip|0|203.0.113.25||1|1|1' 'ip|1|198.51.100.7|mail2.example.org|1|1|0' || fail "$NETWORK_ERROR"
  out="$(render_network_override)"
  assert_not_contains "$out" "ports:"
  assert_not_contains "$out" "dovecot:"
  # A different range from the env file.
  printf 'REXO_EGRESS_NET=10.99.1\n' >"$WORK/egress.env"
  REXO_ENV_FILE="$WORK/egress.env"
  out="$(render_network_override)"
  assert_contains "$out" "        - subnet: 10.99.1.8/29"
}

test_network_compose_files() {
  local home="$WORK/cf-home"
  rm -rf "$home"
  REXO_SRC_DIR="$home/src" REXO_NETWORK_DIR="$home/network"
  compose_files
  assert_eq "${COMPOSE_FILES[*]}" "-f $home/src/deployment/compose.yaml" "a single-address server uses compose.yaml only"
  mkdir -p "$home/network"
  : >"$home/network/compose.ips.yaml"
  compose_files
  assert_eq "${COMPOSE_FILES[*]}" "-f $home/src/deployment/compose.yaml -f $home/network/compose.ips.yaml"
}

test_network_override_set_aside_when_an_address_is_gone() {
  local home="$WORK/gone-home" out
  rm -rf "$home"
  mkdir -p "$home/network"
  REXO_NETWORK_DIR="$home/network" LOG_ENABLED=0 OPT_DRY_RUN=0
  printf '      com.docker.network.host_ipv4: "198.51.100.7"\n      - "203.0.113.25:25:25"\n' >"$home/network/compose.ips.yaml"
  host_public_ips() { printf '203.0.113.25 4 eth0\n198.51.100.7 4 eth0\n'; }
  network_check_override
  [[ -f "$home/network/compose.ips.yaml" ]] || fail "an override whose addresses are all here was set aside"
  host_public_ips() { printf '203.0.113.25 4 eth0\n'; }
  out="$(network_check_override 2>&1)"
  assert_contains "$out" "no longer has 198.51.100.7"
  [[ ! -f "$home/network/compose.ips.yaml" && -f "$home/network/compose.ips.yaml.disabled" ]] || fail "the override was not set aside"
}

# --- the watcher ---------------------------------------------------------------------

test_network_watcher_units() {
  local unit="$REXO_SYSTEMD_UNIT_DIR"
  rm -rf "$unit" "$REXO_RUN_DIR"
  STUB_LOG="$WORK/network-systemd.log"
  : >"$STUB_LOG"
  systemctl() { echo "systemctl $*" >>"$STUB_LOG"; }
  LOG_ENABLED=0 OPT_DRY_RUN=0 SERVICE_MGR=systemd REXO_TOOLS_DIR=/opt/rexo/installer
  PATH="$NET_STUBS:$PATH" apply_network_watcher
  assert_contains "$(cat "$unit/rexo-network.service")" "ExecStart=/opt/rexo/installer/rexo network-from-panel"
  assert_eq "$(grep -c '^ExecStart' "$unit/rexo-network.service")" 1 "exactly one command"
  assert_contains "$(cat "$unit/rexo-network.path")" "PathExists=$REXO_RUN_DIR/request/network-apply"
  assert_contains "$(cat "$unit/rexo-network.path")" "PathExists=$REXO_RUN_DIR/request/network-detect"
  assert_contains "$(cat "$STUB_LOG")" "systemctl enable --now rexo-network.path"
  assert_json "$REXO_RUN_DIR/ips.json"
  assert_eq "$(file_mode_of "$REXO_RUN_DIR/request")" 700 "request folder"
  : >"$STUB_LOG"
  remove_network_watcher
  [[ ! -e "$unit/rexo-network.path" && ! -e "$unit/rexo-network.service" ]] || fail "unit files were not removed"
  assert_contains "$(cat "$STUB_LOG")" "systemctl disable --now rexo-network.path"
  # A file of the same name that somebody else wrote is left alone.
  printf '[Path]\nPathExists=/tmp/x\n' >"$unit/rexo-network.path"
  remove_network_watcher
  [[ -f "$unit/rexo-network.path" ]] || fail "a path unit Rexo did not write was removed"

  # Alpine: a job crond runs every 15 minutes.
  rm -rf "$(dirname "$REXO_PERIODIC_DIR")"
  mkdir -p "$(dirname "$REXO_PERIODIC_DIR")"
  rc-update() { :; }
  rc-service() { :; }
  SERVICE_MGR=openrc
  PATH="$NET_STUBS:$PATH" apply_network_watcher
  assert_contains "$(cat "$(periodic_frequent_dir)/rexo-network")" "exec /opt/rexo/installer/rexo network-from-panel"
  assert_eq "$(file_mode_of "$(periodic_frequent_dir)/rexo-network")" 755
}

# --- network-from-panel and rexo ips ---------------------------------------------------

test_network_from_panel_applies_with_stubs() {
  local out run="$CLI_HOME/run" status
  setup_net_home
  status="$run/network-status.json"
  rm -f "$WORK/pwned"
  # Whatever the request holds, none of it is used.
  printf -- '{"lines":["ip|1|6.6.6.6|evil.example|1|1|1"]}\n$(touch %s)\n' "$WORK/pwned" >"$run/request/network-apply"
  out="$(STUB_HOST_ADDRS="$TWO_ADDRS" STUB_NETWORK_LINES="$GOOD_LINES" \
    STUB_POSTFIX_STATUS='0|203.0.113.25|ok|main address\n1|198.51.100.7|ok|sends as mail2.example.org\n' run_cli_net network-from-panel)" || fail "network-from-panel failed: $out"
  [[ ! -e "$WORK/pwned" ]] || fail "something in the request was run"
  [[ ! -e "$run/request/network-apply" ]] || fail "the request was not removed"
  assert_json "$status"
  assert_eq "$(json_field "$status" state)" succeeded "$(cat "$run/network.log")"
  assert_eq "$(json_field "$status" kind)" apply
  assert_contains "$(json_field "$status" message)" "Applied"
  assert_contains "$(cat "$status")" '"applied": ["ip|0|203.0.113.25||1|1|1", "ip|1|198.51.100.7|mail2.example.org|1|1|0"]'
  assert_contains "$(cat "$status")" '{"slot": 1, "address": "198.51.100.7", "ok": true, "message": "sends as mail2.example.org"}'
  assert_not_contains "$(cat "$status")" "6.6.6.6"
  [[ -f "$CLI_HOME/network/compose.ips.yaml" ]] || fail "no override was written"
  assert_contains "$(cat "$CLI_HOME/network/compose.ips.yaml")" 'com.docker.network.host_ipv4: "198.51.100.7"'
  assert_contains "$(cat "$STUB_LOG")" "-f $CLI_HOME/src/deployment/compose.yaml -f $CLI_HOME/network/compose.ips.yaml up -d postfix dovecot"
  assert_json "$run/ips.json"
  assert_eq "$(file_mode_of "$run/network.log")" 644
  [[ ! -e "$run/network.lock" ]] || fail "the lock was not released"

  # Options are refused: nothing from outside reaches it.
  out="$(run_cli_net network-from-panel --anything)" && fail "options were accepted"
  assert_contains "$out" "takes no options"
  # No request: nothing runs.
  : >"$STUB_LOG"
  out="$(run_cli_net network-from-panel)" || fail "an idle run failed"
  assert_not_contains "$(cat "$STUB_LOG")" "host_network_config"
}

test_network_from_panel_refuses_bad_settings() {
  local out run="$CLI_HOME/run" status
  setup_net_home
  status="$run/network-status.json"
  : >"$run/request/network-apply"
  # 198.51.100.99 is not on this server.
  out="$(STUB_HOST_ADDRS="$TWO_ADDRS" STUB_NETWORK_LINES='ip|0|203.0.113.25||1|1|1\nip|1|198.51.100.99|mail2.example.org|1|1|0\n' run_cli_net network-from-panel)" || fail "network-from-panel failed: $out"
  assert_eq "$(json_field "$status" state)" failed
  assert_contains "$(json_field "$status" message)" "does not have 198.51.100.99"
  [[ ! -e "$CLI_HOME/network/compose.ips.yaml" ]] || fail "an override was written for bad settings"
  assert_not_contains "$(cat "$STUB_LOG")" " up -d"

  # The database cannot be asked: nothing changes either.
  : >"$run/request/network-apply"
  out="$(STUB_DB_DOWN=1 STUB_HOST_ADDRS="$TWO_ADDRS" run_cli_net network-from-panel)" || fail "network-from-panel failed: $out"
  assert_eq "$(json_field "$status" state)" failed
  assert_contains "$(json_field "$status" message)" "could not be read from the database"

  # Receiving on some addresses only needs a Compose that knows !override.
  : >"$run/request/network-apply"
  out="$(STUB_COMPOSE_VERSION=2.20.2 STUB_HOST_ADDRS="$TWO_ADDRS" STUB_NETWORK_LINES='ip|0|203.0.113.25||1|1|1\nip|1|198.51.100.7|mail2.example.org|1|0|0\n' run_cli_net network-from-panel)" || fail "network-from-panel failed: $out"
  assert_eq "$(json_field "$status" state)" failed
  assert_contains "$(json_field "$status" message)" "Docker Compose 2.24.4 or newer"
}

test_network_from_panel_puts_the_previous_settings_back() {
  local out run="$CLI_HOME/run" status
  setup_net_home
  status="$run/network-status.json"
  mkdir -p "$CLI_HOME/network"
  printf '# the previous settings\n' >"$CLI_HOME/network/compose.ips.yaml"
  : >"$run/request/network-apply"
  out="$(STUB_COMPOSE_FAILS=1 STUB_COMPOSE_OUT="Error response from daemon: cannot assign requested address" STUB_HOST_ADDRS="$TWO_ADDRS" STUB_NETWORK_LINES="$GOOD_LINES" run_cli_net network-from-panel)" || fail "network-from-panel failed: $out"
  assert_eq "$(json_field "$status" state)" failed
  assert_contains "$(json_field "$status" message)" "previous ones were put back"
  assert_contains "$(json_field "$status" message)" "cannot assign requested address"
  assert_eq "$(cat "$CLI_HOME/network/compose.ips.yaml")" "# the previous settings" "the previous override is back"
  assert_eq "$(cat "$STUB_LOG.up")" 2 "started once with the new settings, once with the old"
}

test_network_from_panel_replaces_changed_networks() {
  local out run="$CLI_HOME/run"
  setup_net_home
  : >"$run/request/network-apply"
  # rexo_out_1 exists with another address, rexo_out_4 is no longer wanted.
  out="$(STUB_DOCKER_NETWORKS='rexo_internal\nrexo_out_1\nrexo_out_4\n' STUB_NETWORK_HOSTIP=192.0.2.1 STUB_HOST_ADDRS="$TWO_ADDRS" STUB_NETWORK_LINES="$GOOD_LINES" run_cli_net network-from-panel)" || fail "network-from-panel failed: $out"
  assert_contains "$(cat "$STUB_LOG")" "docker network rm rexo_out_1"
  assert_contains "$(cat "$STUB_LOG")" "docker network rm rexo_out_4"
  assert_contains "$(cat "$STUB_LOG")" "stop postfix"
  assert_not_contains "$(cat "$STUB_LOG")" "network rm rexo_internal"
}

test_network_back_to_one_address_removes_the_override() {
  local out run="$CLI_HOME/run"
  setup_net_home
  mkdir -p "$CLI_HOME/network"
  printf 'services: {}\n' >"$CLI_HOME/network/compose.ips.yaml"
  : >"$run/request/network-apply"
  out="$(STUB_HOST_ADDRS="$TWO_ADDRS" STUB_NETWORK_LINES='ip|0|203.0.113.25||1|1|1\nip|1|198.51.100.7|mail2.example.org|0|1|0\n' run_cli_net network-from-panel)" || fail "network-from-panel failed: $out"
  [[ ! -e "$CLI_HOME/network/compose.ips.yaml" ]] || fail "the override was left on a single-address server"
  assert_contains "$(cat "$STUB_LOG")" "-f $CLI_HOME/src/deployment/compose.yaml up -d postfix dovecot"
  assert_contains "$(json_field "$run/network-status.json" message)" "main address only"
}

test_network_from_panel_detect() {
  local out run="$CLI_HOME/run"
  setup_net_home
  : >"$run/request/network-detect"
  out="$(STUB_HOST_ADDRS="$TWO_ADDRS" run_cli_net network-from-panel)" || fail "network-from-panel failed: $out"
  assert_eq "$(json_field "$run/network-status.json" kind)" detect
  assert_eq "$(json_field "$run/network-status.json" state)" succeeded
  assert_contains "$(json_field "$run/network-status.json" message)" "Found 3 public address(es)"
  assert_eq "$(grep -c '"address"' "$run/ips.json")" 3
  assert_not_contains "$(cat "$STUB_LOG")" " up -d"
  [[ ! -e "$run/request/network-detect" ]] || fail "the request was not removed"
}

test_network_from_panel_waits_for_an_update() {
  local out run="$CLI_HOME/run"
  setup_net_home
  mkdir -p "$run/update.lock"
  printf '%s\n' "$$" >"$run/update.lock/pid"
  : >"$run/request/network-apply"
  out="$(STUB_HOST_ADDRS="$TWO_ADDRS" STUB_NETWORK_LINES="$GOOD_LINES" run_cli_net network-from-panel)" || fail "network-from-panel failed: $out"
  assert_eq "$(json_field "$run/network-status.json" state)" failed
  assert_contains "$(json_field "$run/network-status.json" message)" "An update is running"
  assert_not_contains "$(cat "$STUB_LOG")" " up -d"
  rm -rf "$run/update.lock"
}

test_cli_ips_shows_and_applies() {
  local out
  setup_net_home
  out="$(STUB_HOST_ADDRS="$TWO_ADDRS" STUB_NETWORK_LINES="$GOOD_LINES" run_cli_net ips)" || fail "rexo ips failed: $out"
  assert_contains "$out" "203.0.113.25  (IPv4, eth0, main address)"
  assert_contains "$out" "198.51.100.7  (IPv4, eth0)"
  assert_contains "$out" "mail2.example.org"
  assert_contains "$out" "One address: no per-address settings are applied."
  assert_contains "$out" "changes the mail server does not use yet"
  out="$(STUB_HOST_ADDRS="$TWO_ADDRS" STUB_NETWORK_LINES="$GOOD_LINES" run_cli_net ips apply)" || fail "rexo ips apply failed: $out"
  assert_contains "$out" "Applied."
  assert_eq "$(json_field "$CLI_HOME/run/network-status.json" state)" succeeded
  out="$(STUB_HOST_ADDRS="$TWO_ADDRS" STUB_NETWORK_LINES="$GOOD_LINES" run_cli_net ips)" || fail "rexo ips failed: $out"
  assert_contains "$out" "Per-address settings are on"
  assert_not_contains "$out" "does not use yet"
  out="$(run_cli_net ips --help)" || fail "help failed"
  assert_contains "$out" "rexo ips apply"
  out="$(run_cli_net ips frobnicate)" && fail "an unknown option was accepted"
  assert_contains "$out" "Unknown option for ips"
  out="$(run_cli_net help)"
  assert_contains "$out" "network-from-panel"
}

test_network_single_address_install_unchanged() {
  local out
  setup_net_home
  # No settings applied: every compose command uses compose.yaml alone.
  out="$(run_cli_net start)" || fail "rexo start failed: $out"
  assert_contains "$(cat "$STUB_LOG")" "-f $CLI_HOME/src/deployment/compose.yaml up -d"
  assert_not_contains "$(cat "$STUB_LOG")" "compose.ips.yaml"
  [[ ! -e "$CLI_HOME/network" ]] || fail "a network folder appeared on a single-address server"
}
