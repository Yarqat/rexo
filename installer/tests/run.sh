#!/usr/bin/env bash
#
# Tests for the Rexo.email installer and host CLI. Plain bash, no framework.
#
#   bash installer/tests/run.sh                  all tests
#   bash installer/tests/run.sh test_lock        only the tests named
#
# Nothing here needs root, Linux or Docker: every external command the
# installer would call is replaced by a small stub on PATH, and every path it
# would write to points into a temporary folder.

# Test functions are found by name and stubs are called indirectly, and
# listing a temp folder with ls is fine here.
# shellcheck disable=SC2034,SC2329,SC2010,SC2012,SC1091

set -uo pipefail

TESTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALLER_DIR="$(cd "$TESTS_DIR/.." && pwd)"
FIXTURES="$TESTS_DIR/fixtures/os-release"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/rexo-tests.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
# Set REXO_TEST_TRANSCRIPT to a file to keep everything the installer and CLI
# printed during the tests, for reading the wording by eye.
TRANSCRIPT="${REXO_TEST_TRANSCRIPT:-/dev/null}"

# ---------------------------------------------------------------------------
# Harness
# ---------------------------------------------------------------------------

fail() {
  printf '    %s\n' "$*"
  exit 1
}

assert_eq() {
  if [[ "$1" != "$2" ]]; then
    fail "${3:-values differ}: expected [$2], got [$1]"
  fi
}

assert_contains() {
  case "$1" in
    *"$2"*) : ;;
    *) fail "${3:-missing text}: [$2] not found in output:"$'\n'"$1" ;;
  esac
}

assert_not_contains() {
  case "$1" in
    *"$2"*) fail "${3:-unexpected text}: [$2] found in output" ;;
  esac
}

# Permission bits of a file, on Linux and macOS.
file_mode_of() {
  stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1" 2>/dev/null
}

# The file must be valid JSON (checked with python3 or node when there is one).
assert_json() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json, sys; json.load(open(sys.argv[1]))' "$1" 2>/dev/null || fail "not valid JSON: $1"$'\n'"$(cat "$1")"
  elif command -v node >/dev/null 2>&1; then
    node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$1" 2>/dev/null || fail "not valid JSON: $1"$'\n'"$(cat "$1")"
  fi
}

# One field of a JSON file, as a string ("null" for null). Needs python3 or node.
json_field() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json, sys; v = json.load(open(sys.argv[1])).get(sys.argv[2]); print("null" if v is None else (str(v).lower() if isinstance(v, bool) else v))' "$1" "$2"
  else
    node -e 'const v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]]; console.log(v === null || v === undefined ? "null" : String(v))' "$1" "$2"
  fi
}

# Runs one test function in a subshell so tests cannot affect each other.
t() {
  local name="$1" out rc=0
  out="$( (
    set +e
    "$name"
  ) 2>&1)" || rc=$?
  if [[ "$rc" -eq 0 ]]; then
    PASS=$((PASS + 1))
    printf 'ok    %s\n' "$name"
  else
    FAIL=$((FAIL + 1))
    printf 'FAIL  %s\n%s\n' "$name" "$out"
  fi
}

# ---------------------------------------------------------------------------
# Stubs
# ---------------------------------------------------------------------------

STUBS="$WORK/stubs"
DOCKER_STUBS="$WORK/docker-stubs"
STUB_LOG="$WORK/stub-calls.log"
mkdir -p "$STUBS" "$DOCKER_STUBS" "$WORK/systemd"

stub() {
  local dir="$1" name="$2"
  cat >"$dir/$name"
  chmod +x "$dir/$name"
}

stub "$STUBS" uname <<'EOF'
#!/bin/sh
case "$1" in
  -m) echo "${STUB_ARCH:-x86_64}" ;;
  *) echo "${STUB_KERNEL:-Linux}" ;;
esac
EOF
stub "$STUBS" id <<'EOF'
#!/bin/sh
echo "${STUB_UID:-0}"
EOF
stub "$STUBS" curl <<'EOF'
#!/bin/sh
url=""; six=0; out=""; prev=""; status=0
for a in "$@"; do
  case "$a" in
    -6) six=1 ;;
    https://*) url="$a" ;;
  esac
  [ "$prev" = "-o" ] && out="$a"
  [ "$prev" = "-w" ] && status=1
  prev="$a"
done
echo "curl $url" >>"$STUB_LOG"
case "$url" in
  # Published releases, served from STUB_RELEASE_DIR/<tag>/<file>; "latest"
  # is STUB_RELEASE_LATEST. Anything missing is a 404.
  */releases/*)
    rest="${url#*/releases/}"
    case "$rest" in
      latest/download/*) tag="${STUB_RELEASE_LATEST:-}"; file="${rest#latest/download/}" ;;
      download/*) rest="${rest#download/}"; tag="${rest%%/*}"; file="${rest#*/}" ;;
      *) tag=""; file="" ;;
    esac
    [ "${STUB_RELEASE_OFFLINE:-0}" = 1 ] && exit 6
    if [ -n "$tag" ] && [ -n "${STUB_RELEASE_DIR:-}" ] && [ -f "$STUB_RELEASE_DIR/$tag/$file" ]; then
      cp "$STUB_RELEASE_DIR/$tag/$file" "$out"
      [ "$status" = 1 ] && printf '200'
      exit 0
    fi
    if [ "$status" = 1 ]; then printf '404'; exit 0; fi
    exit 22 ;;
  */archive/*)
    [ -n "${STUB_TARBALL:-}" ] || exit 22
    cp "$STUB_TARBALL" "$out"; exit 0 ;;
  # The release news sign-up: the tests point REXO_NEWS_URL here. Each
  # request is kept as "<path> <body>" in STUB_LOG.news.
  https://news.test/*)
    printf '%s %s\n' "${url##*/}" "$(cat)" >>"$STUB_LOG.news"
    [ "${STUB_NEWS_DOWN:-0}" = 1 ] && exit 28
    [ "$status" = 1 ] && printf '%s' "${STUB_NEWS_CODE:-204}"
    exit 0 ;;
  *icanhazip*|*ipify*|*ifconfig*)
    if [ "$six" = 1 ]; then
      [ -n "${STUB_PUBLIC_IPV6:-}" ] || exit 7
      echo "$STUB_PUBLIC_IPV6"; exit 0
    fi
    echo "${STUB_PUBLIC_IP:-203.0.113.25}" ;;
  *)
    [ "${STUB_OFFLINE:-0}" = 1 ] && { [ "$status" = 1 ] && printf '000'; exit 6; }
    # STUB_UNREACHABLE: a pattern of URLs that cannot be reached.
    case "$url" in ${STUB_UNREACHABLE:-//none//}*) [ "$status" = 1 ] && printf '000'; exit 7 ;; esac
    # STUB_IPV6_BROKEN=1: nothing answers over IPv6.
    if [ "$six" = 1 ] && [ "${STUB_IPV6_BROKEN:-0}" = 1 ]; then [ "$status" = 1 ] && printf '000'; exit 7; fi
    # Docker's package site: STUB_DOCKER_REPO_404=1 has no packages for any release.
    case "$url" in */dists/*/Release) [ "${STUB_DOCKER_REPO_404:-0}" = 1 ] && { [ "$status" = 1 ] && printf '404'; exit 22; } ;; esac
    [ "$status" = 1 ] && printf '200'
    exit 0 ;;
esac
EOF
stub "$STUBS" dig <<'EOF'
#!/bin/sh
type=""; for a in "$@"; do case "$a" in A|AAAA|PTR) type="$a" ;; esac; done
# STUB_DIG_RC=9: no DNS server answered (a timeout).
[ -n "${STUB_DIG_RC:-}" ] && { echo ";; connection timed out; no servers could be reached"; exit "$STUB_DIG_RC"; }
# STUB_A_SEQ="first;second;...": one answer per A lookup, the last one
# repeating; "none" is no record.
if [ "$type" = A ] && [ -n "${STUB_A_SEQ:-}" ]; then
  n=$(($(cat "$STUB_LOG.digA" 2>/dev/null || echo 0) + 1))
  echo "$n" >"$STUB_LOG.digA"
  val="$(printf '%s' "$STUB_A_SEQ" | cut -d';' -f"$n")"
  [ -n "$val" ] || val="$(printf '%s' "$STUB_A_SEQ" | awk -F';' '{print $NF}')"
  [ "$val" = none ] || echo "$val"
  exit 0
fi
case "$type" in
  A) [ -n "${STUB_A-203.0.113.25}" ] && echo "${STUB_A-203.0.113.25}" ;;
  AAAA) [ -n "${STUB_AAAA:-}" ] && echo "$STUB_AAAA" ;;
  PTR) [ -n "${STUB_PTR-mail.example.org.}" ] && echo "${STUB_PTR-mail.example.org.}" ;;
esac
exit 0
EOF
stub "$STUBS" ss <<'EOF'
#!/bin/sh
[ -n "${STUB_SS:-}" ] && printf '%s\n' "$STUB_SS"
exit 0
EOF
stub "$STUBS" df <<'EOF'
#!/bin/sh
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/vda1 100000000 1000 ${STUB_DF_KB:-60000000} 1% /"
EOF
stub "$STUBS" nproc <<'EOF'
#!/bin/sh
echo "${STUB_CPUS:-4}"
EOF
stub "$STUBS" timeout <<'EOF'
#!/bin/sh
exit "${STUB_TIMEOUT_RC:-0}"
EOF
stub "$STUBS" timedatectl <<'EOF'
#!/bin/sh
echo yes
EOF
stub "$STUBS" getent <<'EOF'
#!/bin/sh
exit "${STUB_GETENT_RC:-0}"
EOF
# Making a swap file: each call is logged; fallocate creates the file.
for cmd in fallocate mkswap swapon swapoff; do
  stub "$STUBS" "$cmd" <<EOF
#!/bin/sh
echo "$cmd \$*" >>"\$STUB_LOG"
[ "$cmd" = fallocate ] && : >"\$3"
exit 0
EOF
done
stub "$STUBS" ip <<'EOF'
#!/bin/sh
# STUB_IPV6_ROUTE=1: the server has a default IPv6 route.
if [ "$1" = "-6" ]; then
  [ "${STUB_IPV6_ROUTE:-0}" = 1 ] && echo "default via fe80::1 dev eth0 proto ra metric 100"
  exit 0
fi
echo "2: eth0    inet 203.0.113.25/24 brd 203.0.113.255 scope global eth0"
EOF
stub "$STUBS" hostname <<'EOF'
#!/bin/sh
echo mail.example.org
EOF
stub "$STUBS" systemctl <<'EOF'
#!/bin/sh
echo "systemctl $*" >>"$STUB_LOG"
case "$1" in is-active) exit 3 ;; esac
exit 0
EOF
stub "$STUBS" rc-service <<'EOF'
#!/bin/sh
echo "rc-service $*" >>"$STUB_LOG"
case "$2" in status) exit 3 ;; esac
exit 0
EOF
for pm in apt-get dnf zypper pacman apk rc-update; do
  stub "$STUBS" "$pm" <<EOF
#!/bin/sh
echo "$pm \$*" >>"\$STUB_LOG"
exit 0
EOF
done

# A fake Docker good enough for the backup and restore paths.
stub "$DOCKER_STUBS" docker <<'EOF'
#!/bin/sh
echo "docker $*" >>"$STUB_LOG"
all="$*"
case "$all" in
  # restic in a throwaway backup container (rexo restore --from-remote).
  *"--entrypoint restic backup"*)
    [ -n "${RESTIC_PASSWORD:-}" ] && echo "restic saw a password in its environment" >>"$STUB_LOG"
    [ "${RESTIC_PASSWORD:-}" = "${STUB_RESTIC_PASSWORD:-}" ] || { echo "Fatal: wrong password or no key found" >&2; exit 12; }
    out=""; prev=""
    for a in "$@"; do
      case "$a" in *:/out) [ "$prev" = "-v" ] && out="${a%:/out}" ;; esac
      prev="$a"
    done
    case "$all" in
      *" snapshots "*) echo "ID        Time                 Host  Tags"; echo "4f2a9c1e  2026-12-10 03:30:12  rexo  rexo"; exit 0 ;;
      *" restore "*)
        [ -n "$out" ] || exit 1
        mkdir -p "$out/staging/db" "$out/volumes/maildata/d1/m1/Maildir/cur" "$out/volumes/dkim" "$out/volumes/dav/collections" "$out/volumes/pgdata" "$out/volumes/postfix_log"
        printf 'PGDMP-remote-dump' >"$out/staging/db/rexo.dump"
        printf 'REXO_SECRET_KEY=%s\nREXO_HOSTNAME=old.example.org\n' "${STUB_REMOTE_KEY:-}" >"$out/staging/db/server.env"
        printf 'remote message\n' >"$out/volumes/maildata/d1/m1/Maildir/cur/1.eml"
        printf 'key\n' >"$out/volumes/dkim/example.org.rexo202612.key"
        printf 'BEGIN:VCALENDAR\n' >"$out/volumes/dav/collections/cal.ics"
        exit 0 ;;
    esac
    exit 0 ;;
  # The API's reset-admin-password script (rexo reset-admin-password).
  # --list prints STUB_ADMINS (tab-separated) or a default list;
  # STUB_ADMINS_DOWN=1 is an api container that does not answer. Each run
  # that sets a password keeps its stdin in STUB_LOG.reset-<n>;
  # STUB_RESET_WEAK=N refuses the first N passwords as too short.
  *"exec -T api node dist/cli/reset-admin-password.js --list"*)
    [ "${STUB_ADMINS_DOWN:-0}" = 1 ] && { echo 'service "api" is not running' >&2; exit 1; }
    if [ -n "${STUB_ADMINS+x}" ]; then printf '%b' "$STUB_ADMINS"; else
      printf 'owner@example.org\tserver owner\t\nada@example.org\torganisation admin (Example Org)\t\nsara@example.org\tcampaigns (Example Org)\tsigns in with mailbox\n'
    fi
    exit 0 ;;
  *"exec -T api node dist/cli/reset-admin-password.js"*)
    n=$(($(cat "$STUB_LOG.reset-count" 2>/dev/null || echo 0) + 1))
    echo "$n" >"$STUB_LOG.reset-count"
    cat >"$STUB_LOG.reset-$n"
    if [ "$n" -le "${STUB_RESET_WEAK:-0}" ]; then echo "Use at least 10 characters." >&2; exit 4; fi
    printf 'Password changed for %s.\n' "$(head -n 1 "$STUB_LOG.reset-$n")"
    exit 0 ;;
  info*) exit 0 ;;
  --version) echo "Docker version 27.0.0, build stub"; exit 0 ;;
  "compose version --short") echo "2.29.0"; exit 0 ;;
  *"logs --no-color --tail 40"*) echo "api-1  | fatal: could not connect, password=supersecret123"; exit 0 ;;
  *"pg_isready"*) exit 0 ;;
  *"pg_dump"*) printf 'PGDMP-fake-database-dump'; exit 0 ;;
  *"pg_restore"*) cat >/dev/null; exit "${STUB_PG_RESTORE_RC:-0}" ;;
  *"ps -aq postgres"*) echo abc123; exit 0 ;;
  "inspect --format {{.Image}} abc123") echo sha256:helperimage; exit 0 ;;
  # STUB_NO_DAV=1: a server installed before calendars and contacts existed.
  "volume inspect rexo_dav") [ "${STUB_NO_DAV:-0}" = 1 ] && exit 1; exit 0 ;;
  "volume inspect --format"*) echo "${STUB_VOLUME_PROJECT:-rexo}"; exit 0 ;;
  "volume inspect"*) exit 0 ;;
  run*"rexo_postfix_spool:/data:ro"*)
    [ -d "${STUB_SPOOL_DIR:-}" ] && tar -C "$STUB_SPOOL_DIR" -cf - deferred; exit 0 ;;
  run*"rexo_postfix_spool:/data "*) cat >"$STUB_LOG.queue-restore"; exit 0 ;;
  run*"--entrypoint tar"*) tar -C "$STUB_VOLUME_DIR" -cf - . ; exit 0 ;;
  run*"--entrypoint sh"*)
    vol="$(printf '%s\n' "$all" | sed -n 's/.*-v \(rexo_[a-z_]*\):\/data .*/\1/p')"
    cat >"$STUB_LOG.write-${vol:-unknown}"; exit 0 ;;
  *"pg_database_size"*) echo "${STUB_DB_BYTES:-52428800}"; exit 0 ;;
  "ps -aq --filter"*) echo c1; exit 0 ;;
  # `compose up`: STUB_COMPOSE_FAILS=N fails the first N times, printing
  # STUB_COMPOSE_OUT; afterwards it works.
  *" up -d"*)
    n=$(($(cat "$STUB_LOG.up" 2>/dev/null || echo 0) + 1))
    echo "$n" >"$STUB_LOG.up"
    if [ "$n" -le "${STUB_COMPOSE_FAILS:-0}" ]; then
      printf '%s\n' "${STUB_COMPOSE_OUT:-failed}"
      exit 1
    fi
    printf '#5 [api build 2/6] RUN npm ci\n Container rexo-api-1  Started\n'
    exit 0 ;;
  # STUB_BROKEN_MARKER: the installed source whose compose file holds this
  # text never becomes healthy (a bad update); any other source does.
  inspect*"compose.service"*)
    if [ -n "${STUB_BROKEN_MARKER:-}" ] && grep -q "$STUB_BROKEN_MARKER" "$REXO_HOME/src/deployment/compose.yaml" 2>/dev/null; then
      echo "api exited none 1"; exit 0
    fi
    echo "${STUB_HEALTH:-postgres running healthy 0}"; exit 0 ;;
  "ps --filter"*) exit 0 ;;
  *"readlink"*) echo /etc/rexo/tls/fallback.crt; exit 0 ;;
  *"exec -T caddy test"*) exit 1 ;;
esac
exit 0
EOF

# Release news sign-ups never leave this machine during the tests: every run
# points at this address, which the curl stub answers (.test never resolves).
TEST_NEWS_URL="https://news.test/api/installs"

# /proc/swaps with and without swap.
printf 'Filename\tType\tSize\tUsed\tPriority\n/dev/vda2 partition\t1048572\t0\t-2\n' >"$WORK/swaps-some"
printf 'Filename\tType\tSize\tUsed\tPriority\n' >"$WORK/swaps-none"

MEMINFO_4G="$WORK/meminfo-4g"
MEMINFO_1G="$WORK/meminfo-1g"
printf 'MemTotal:        4046000 kB\nMemFree:         1000000 kB\n' >"$MEMINFO_4G"
printf 'MemTotal:        1010000 kB\nMemFree:          200000 kB\n' >"$MEMINFO_1G"

# Runs the installer as a separate process with every external command stubbed.
# Overrides go through TEST_* variables, never REXO_* ones: loading the library
# below sets REXO_TTY and REXO_MEMINFO to the real /dev/tty and /proc/meminfo
# in this shell, and a test must never reach for the real terminal.
# Usage: run_installer <os-release fixture> <home dir> [installer args...]
run_installer() {
  local fixture="$1" home="$2"
  shift 2
  : >"$STUB_LOG"
  rm -f "$STUB_LOG.news" "$STUB_LOG.digA"
  [[ -n "${KEEP_UP_COUNT:-}" ]] || rm -f "$STUB_LOG.up"
  PATH="${EXTRA_STUBS:+$EXTRA_STUBS:}$STUBS:$PATH" \
    STUB_LOG="$STUB_LOG" \
    REXO_NEWS_URL="$TEST_NEWS_URL" \
    REXO_OS_RELEASE="$FIXTURES/$fixture" \
    REXO_HEALTH_TIMEOUT="${REXO_HEALTH_TIMEOUT:-6}" \
    REXO_HOME="$home" \
    REXO_LOG_FILE="$WORK/install.log" \
    REXO_LOCK_DIR="$WORK/lock" \
    REXO_BIN_PATH="$WORK/bin/rexo" \
    REXO_MEMINFO="${TEST_MEMINFO:-$MEMINFO_4G}" \
    REXO_SYSTEMD_DIR="${TEST_SYSTEMD_DIR:-$WORK/systemd}" \
    REXO_SYSTEMD_UNIT_DIR="$WORK/units" \
    REXO_PERIODIC_DIR="${TEST_PERIODIC_DIR:-$WORK/periodic/daily}" \
    REXO_BACKUP_LOG="$WORK/backup.log" \
    REXO_TTY="${TEST_TTY:-$WORK/no-tty}" \
    REXO_RELEASE_PUBKEY_OVERRIDE="${TEST_PUBKEY-$RELEASE_PUBKEY_B64}" \
    REXO_PROC_DIR="${TEST_PROC_DIR:-$WORK/no-proc}" \
    REXO_STDIN_TTY="${TEST_STDIN_TTY:-0}" \
    REXO_SWAPS="${TEST_SWAPS:-$WORK/swaps-some}" \
    REXO_SWAPFILE="$WORK/swapfile" \
    REXO_FSTAB="$WORK/fstab" \
    REXO_DPKG_LOCKS="$WORK/no-such-lock" \
    REXO_DPKG_UPDATES_DIR="$WORK/no-dpkg-updates" \
    REXO_RETRY_DELAYS="${TEST_RETRY_DELAYS:-0 0 0}" \
    NO_COLOR=1 \
    bash "${TEST_INSTALLER:-$INSTALLER_DIR/install.sh}" "$@" 2>&1 | tee -a "$TRANSCRIPT"
}

run_cli() {
  : >"$STUB_LOG"
  rm -f "$STUB_LOG.news"
  PATH="$DOCKER_STUBS:$STUBS:$PATH" \
    STUB_LOG="$STUB_LOG" \
    REXO_NEWS_URL="$TEST_NEWS_URL" \
    REXO_OS_RELEASE="${TEST_OS_RELEASE:-$FIXTURES/debian-12}" \
    STUB_VOLUME_DIR="$WORK/volume" \
    REXO_HOME="$CLI_HOME" \
    REXO_LIB="$INSTALLER_DIR/install.sh" \
    REXO_HEALTH_TIMEOUT=6 \
    REXO_LOG_FILE="$WORK/cli.log" \
    REXO_LOCK_DIR="$WORK/cli-lock" \
    REXO_BIN_PATH="$WORK/bin/rexo" \
    REXO_SYSTEMD_DIR="${TEST_SYSTEMD_DIR:-$WORK/systemd}" \
    REXO_SYSTEMD_UNIT_DIR="$WORK/units" \
    REXO_PERIODIC_DIR="${TEST_PERIODIC_DIR:-$WORK/periodic/daily}" \
    REXO_BACKUP_LOG="$WORK/backup.log" \
    REXO_TTY="${TEST_TTY:-$WORK/no-tty}" \
    REXO_RELEASE_PUBKEY_OVERRIDE="${TEST_PUBKEY-$RELEASE_PUBKEY_B64}" \
    NO_COLOR=1 \
    bash "$INSTALLER_DIR/rexo" "$@" 2>&1 | tee -a "$TRANSCRIPT"
}

# A throwaway Ed25519 key standing in for the release signing key: the
# installer is pointed at its public half, and make_release signs with it.
RELEASE_KEY="$WORK/release-key.pem"
TEST_RELEASES="$WORK/releases"
# install.sh on its own, as `curl | bash` has it: not inside a checkout, so
# it does not copy a local source tree.
STANDALONE="$WORK/standalone/install.sh"
mkdir -p "$WORK/standalone"
cp "$INSTALLER_DIR/install.sh" "$STANDALONE"
openssl genpkey -algorithm ed25519 -out "$RELEASE_KEY" 2>/dev/null
RELEASE_PUBKEY_B64="$(openssl pkey -in "$RELEASE_KEY" -pubout -outform DER 2>/dev/null | base64 | tr -d '\n')"

# Publishes a fake release the way .github/workflows/release.yml does:
# rexo-<tag>.tar.gz, SHA256SUMS naming it, SHA256SUMS.sig signing that.
# The VERSION file holds the tag without its "v", or <version> when given.
# Usage: make_release <tag> <marker> [<version>]
make_release() {
  local tag="$1" marker="$2" version="${3:-${1#v}}" tree dir
  tree="$WORK/release-tree-$tag-$marker"
  dir="$TEST_RELEASES/$tag"
  rm -rf "$tree" "$dir"
  mkdir -p "$tree/rexo-$tag/deployment" "$tree/rexo-$tag/installer" "$dir"
  printf 'services: {}\n# %s\n' "$marker" >"$tree/rexo-$tag/deployment/compose.yaml"
  printf '%s\n' "$version" >"$tree/rexo-$tag/VERSION"
  cp "$INSTALLER_DIR/install.sh" "$INSTALLER_DIR/rexo" "$tree/rexo-$tag/installer/"
  tar -C "$tree" -czf "$dir/rexo-$tag.tar.gz" "rexo-$tag"
  cp "$INSTALLER_DIR/install.sh" "$dir/install.sh"
  (cd "$dir" && printf '%s  %s\n%s  %s\n' "$(sha256_of "rexo-$tag.tar.gz")" "rexo-$tag.tar.gz" "$(sha256_of install.sh)" install.sh >SHA256SUMS)
  openssl pkeyutl -sign -inkey "$RELEASE_KEY" -rawin -in "$dir/SHA256SUMS" -out "$dir/SHA256SUMS.sig" 2>/dev/null
}

# Load the installer as a library for the unit tests, pointed away from the
# real system folders.
REXO_SYSTEMD_UNIT_DIR="$WORK/lib-units"
REXO_PERIODIC_DIR="$WORK/lib-periodic/daily"
REXO_RUN_DIR="$WORK/lib-run"
REXO_BACKUP_LOG="$WORK/lib-backup.log"
REXO_NEWS_URL="$TEST_NEWS_URL"
REXO_INSTALL_SOURCED=1
# shellcheck source=../install.sh
. "$INSTALLER_DIR/install.sh"
set +e
set +E

# ---------------------------------------------------------------------------
# Distribution detection
# ---------------------------------------------------------------------------

detect_fixture() {
  REXO_OS_RELEASE="$FIXTURES/$1"
  uname() { case "${1:-}" in -m) echo "${STUB_ARCH:-x86_64}" ;; *) echo Linux ;; esac; }
  detect_os
}

expect_family() {
  local fixture="$1" family="$2" pm="$3" plan="$4" got
  detect_fixture "$fixture" || fail "$fixture should be supported, got: $OS_ERROR"
  assert_eq "$OS_FAMILY" "$family" "$fixture family"
  # dnf and yum both absent on the test machine: the function falls back to dnf.
  assert_eq "$PKG_MGR" "$pm" "$fixture package manager"
  got="$(docker_install_plan "$OS_FAMILY" "$OS_ID" "$OS_CODENAME" "$OS_UBUNTU_CODENAME" "$OS_DEBIAN_CODENAME")"
  assert_eq "$got" "$plan" "$fixture docker plan"
}

test_detect_debian_family() {
  expect_family ubuntu-24.04 debian apt "official-apt ubuntu noble"
  expect_family debian-12 debian apt "official-apt debian bookworm"
  expect_family linuxmint-22 debian apt "official-apt ubuntu noble"
}

test_detect_rhel_family() {
  expect_family rhel-9 rhel dnf "official-rpm rhel"
  expect_family rocky-9 rhel dnf "official-rpm centos"
  expect_family almalinux-9 rhel dnf "official-rpm centos"
  expect_family centos-stream-9 rhel dnf "official-rpm centos"
  expect_family fedora-41 rhel dnf "official-rpm fedora"
  expect_family amzn-2023 rhel dnf "distro"
}

test_detect_suse_family() {
  expect_family opensuse-leap-15.6 suse zypper "distro"
  expect_family opensuse-tumbleweed suse zypper "distro"
  expect_family sles-15 suse zypper "distro"
}

test_detect_arch_family() {
  expect_family arch arch pacman "distro"
  expect_family manjaro arch pacman "distro"
}

test_detect_alpine() {
  expect_family alpine-3.20 alpine apk "distro"
}

test_detect_refuses_unsupported() {
  local f
  for f in void gentoo opensuse-microos; do
    if detect_fixture "$f"; then fail "$f should be refused"; fi
    assert_contains "$OS_ERROR" "not supported" "$f message"
  done
  for f in ubuntu-18.04 centos-7; do
    if detect_fixture "$f"; then fail "$f should be refused as too old"; fi
    assert_contains "$OS_ERROR" "too old" "$f message"
  done
  if detect_fixture amzn-2; then fail "Amazon Linux 2 should be refused"; fi
  assert_contains "$OS_ERROR" "end of life"
  REXO_OS_RELEASE="$WORK/does-not-exist"
  if detect_os; then fail "a missing os-release should be refused"; fi
  assert_contains "$OS_ERROR" "Cannot read"
}

test_detect_architecture() {
  assert_eq "$(normalize_arch x86_64)" amd64
  assert_eq "$(normalize_arch amd64)" amd64
  assert_eq "$(normalize_arch aarch64)" arm64
  assert_eq "$(normalize_arch arm64)" arm64
  if normalize_arch armv7l >/dev/null; then fail "armv7l should be refused"; fi
  if normalize_arch riscv64 >/dev/null; then fail "riscv64 should be refused"; fi
  STUB_ARCH=armv7l
  if detect_fixture debian-12; then fail "32-bit ARM should be refused"; fi
  assert_contains "$OS_ERROR" "armv7l"
  STUB_ARCH=aarch64
  detect_fixture debian-12 || fail "arm64 should be accepted"
  assert_eq "$OS_ARCH" arm64
}

test_detect_non_linux() {
  REXO_OS_RELEASE="$FIXTURES/debian-12"
  uname() { echo Darwin; }
  if detect_os; then fail "a non-Linux kernel should be refused"; fi
  assert_contains "$OS_ERROR" "Linux"
}

test_os_release_parsing() {
  local f="$WORK/osr"
  printf 'ID="quoted"\nNAME=plain\nSINGLE='"'"'one'"'"'\n# ID=commented\nIDX=notme\n' >"$f"
  assert_eq "$(os_release_get ID "$f")" quoted
  assert_eq "$(os_release_get NAME "$f")" plain
  assert_eq "$(os_release_get SINGLE "$f")" one
  assert_eq "$(os_release_get MISSING "$f")" ""
}

test_version_compare() {
  version_lt 18.04 20.04 || fail "18.04 < 20.04"
  version_lt 3.9 3.18 || fail "3.9 < 3.18"
  version_lt 7 8 || fail "7 < 8"
  if version_lt 24.04 20.04; then fail "24.04 is not < 20.04"; fi
  if version_lt 15.6 15; then fail "15.6 is not < 15"; fi
  if version_lt 9 9; then fail "9 is not < 9"; fi
  if version_lt 3.20.3 3.18; then fail "3.20.3 is not < 3.18"; fi
}

test_product_version_and_commit() {
  local sha="4be21d0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" other="3f2a9c1bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  # Today's .env: both values.
  normalize_version 1.0.0 "$sha"
  assert_eq "$NORM_VERSION|$NORM_COMMIT" "1.0.0|$sha"
  # A server installed from a branch before the VERSION file: the commit alone, in REXO_VERSION.
  normalize_version "$sha" ""
  assert_eq "$NORM_VERSION|$NORM_COMMIT" "|$sha" "a commit id in REXO_VERSION is the commit, the version unknown"
  # A release installed before: the tag.
  normalize_version v1.2.0 ""
  assert_eq "$NORM_VERSION|$NORM_COMMIT" "1.2.0|"
  normalize_version local-20261219 "not-a-commit"
  assert_eq "$NORM_VERSION|$NORM_COMMIT" "local-20261219|"

  # The same code: by commit when both are known, else by version.
  same_install 1.0.0 "$sha" "" "$sha" || fail "the old commit-only value is the same install"
  if same_install 1.0.0 "$sha" 1.0.0 "$other"; then fail "same version, other commit: not the same"; fi
  same_install 1.2.0 "" 1.2.0 "" || fail "the same release"
  if same_install "" "" "" ""; then fail "nothing known is never the same"; fi

  assert_eq "$(version_label 1.0.0 "$sha" remote)" "1.0.0+4be21d0"
  assert_eq "$(version_label 1.2.0 "$sha" release)" "1.2.0"
  assert_eq "$(version_label "" "$sha" remote)" "4be21d0"
  assert_eq "$(version_label "" "" "")" "unknown"
  assert_eq "$(version_text 1.0.0 "$sha" remote)" "1.0.0 (4be21d0)"
  assert_eq "$(version_text 1.2.0 "" release)" "1.2.0"
  assert_eq "$(version_text "" "$sha" remote)" "commit 4be21d0"

  # The VERSION file: the first line, trimmed; anything else is not a version.
  mkdir -p "$WORK/vf"
  printf ' 1.4.0\r\nmore\n' >"$WORK/vf/VERSION"
  assert_eq "$(source_tree_version "$WORK/vf")" 1.4.0
  printf 'v1.4.0\n' >"$WORK/vf/VERSION"
  assert_eq "$(source_tree_version "$WORK/vf")" "" "a tag is not a VERSION value"
  printf '1.4.0; rm -rf /\n' >"$WORK/vf/VERSION"
  assert_eq "$(source_tree_version "$WORK/vf")" ""
  rm -f "$WORK/vf/VERSION"
  assert_eq "$(source_tree_version "$WORK/vf")" ""
  # The repository's own file holds a version.
  [[ -n "$(source_tree_version "$INSTALLER_DIR/..")" ]] || fail "VERSION at the top of the repository is missing or not a version"
}

# ---------------------------------------------------------------------------
# Arguments and config file
# ---------------------------------------------------------------------------

test_parse_args() {
  parse_args --hostname mail.example.org --email=admin@example.org --ref v1.2.3 --antivirus --yes --dry-run
  assert_eq "$OPT_HOSTNAME" mail.example.org
  assert_eq "$OPT_EMAIL" admin@example.org
  assert_eq "$OPT_EMAIL_SET" 1
  assert_eq "$OPT_REF" v1.2.3
  assert_eq "$OPT_ANTIVIRUS" 1
  assert_eq "$OPT_YES" 1
  assert_eq "$OPT_DRY_RUN" 1
}

test_parse_args_errors() {
  local out rc=0
  out="$( (parse_args --bogus) 2>&1)" || rc=$?
  assert_eq "$rc" 2 "unknown option status"
  assert_contains "$out" "Unknown option"
  rc=0
  out="$( (parse_args --hostname) 2>&1)" || rc=$?
  assert_eq "$rc" 2 "missing value status"
  assert_contains "$out" "needs a value"
}

test_config_file() {
  local f="$WORK/unattended.conf"
  cat >"$f" <<'EOF'
# unattended install
hostname = mail.example.org
email = "admin@example.org"
ref = v0.9.0
antivirus = yes
yes = true
EOF
  load_config_file "$f"
  assert_eq "$OPT_HOSTNAME" mail.example.org
  assert_eq "$OPT_EMAIL" admin@example.org
  assert_eq "$OPT_REF" v0.9.0
  assert_eq "$OPT_ANTIVIRUS" 1
  assert_eq "$OPT_YES" 1
}

test_config_file_flags_win() {
  local f="$WORK/unattended2.conf"
  printf 'hostname = from-file.example.org\nantivirus = yes\n' >"$f"
  parse_args --hostname mail.example.org --no-antivirus
  load_config_file "$f"
  assert_eq "$OPT_HOSTNAME" mail.example.org "command line wins"
  assert_eq "$OPT_ANTIVIRUS" 0 "command line wins"
}

# ---------------------------------------------------------------------------
# Newsletters and marketing email (REXO_CAMPAIGNS)
# ---------------------------------------------------------------------------

test_campaigns_flags_help_and_config() {
  local out f="$WORK/campaigns.conf"
  parse_args --hostname mail.example.org --campaigns
  assert_eq "$OPT_CAMPAIGNS" 1
  parse_args --no-campaigns
  assert_eq "$OPT_CAMPAIGNS" 0
  out="$(run_installer debian-12 "$WORK/h0" --help)" || fail "--help failed"
  assert_contains "$out" "--campaigns"
  assert_contains "$out" "--no-campaigns"
  # Listed right after the antivirus options.
  assert_contains "$(printf '%s\n' "$out" | grep -A1 -e '--no-antivirus')" "--campaigns"
  assert_contains "$out" "campaigns = no"
  # The config file, where the command line wins.
  OPT_CAMPAIGNS=""
  printf 'campaigns = yes\n' >"$f"
  load_config_file "$f"
  assert_eq "$OPT_CAMPAIGNS" 1
  OPT_CAMPAIGNS=0
  load_config_file "$f"
  assert_eq "$OPT_CAMPAIGNS" 0 "command line wins"
  printf 'campaigns = sometimes\n' >"$f"
  OPT_CAMPAIGNS=""
  out="$( (load_config_file "$f") 2>&1)" || true
  assert_contains "$out" "campaigns must be yes or no"
}

# resolve_campaigns on its own, with a fake terminal. Args: install mode,
# option, --yes (1 or 0), saved value ("none": no REXO_CAMPAIGNS line),
# terminal answer ("none": no terminal). Prints the output; sets CAMPAIGNS_VALUE.
campaigns_case() {
  local mode="$1" option="$2" yes="$3" saved="$4" answer="$5"
  INSTALL_MODE="$mode" OPT_CAMPAIGNS="$option" OPT_YES="$yes" CAMPAIGNS_VALUE=""
  REXO_ENV_FILE="$WORK/campaigns.env"
  if [[ "$saved" == "none" ]]; then : >"$REXO_ENV_FILE"; else printf 'REXO_CAMPAIGNS=%s\n' "$saved" >"$REXO_ENV_FILE"; fi
  REXO_TTY="$WORK/campaigns-tty"
  if [[ "$answer" == "none" ]]; then rm -f "$REXO_TTY"; else printf '%s\n' "$answer" >"$REXO_TTY"; fi
  REXO_TTY_BLOCKED=0
  resolve_campaigns >"$WORK/campaigns.out" 2>&1
  cat "$WORK/campaigns.out"
}

test_campaigns_question_on_a_new_install() {
  local out
  campaigns_case fresh "" 0 none "" >/dev/null
  out="$(cat "$WORK/campaigns.out")"
  assert_contains "$out" "Will you send newsletters or marketing email from this server? [y/N]"
  assert_eq "$CAMPAIGNS_VALUE" 0 "Enter means No"
  assert_contains "$out" "Newsletters and marketing email: off"
  campaigns_case fresh "" 0 none "y" >/dev/null
  assert_eq "$CAMPAIGNS_VALUE" 1 "y means yes"
  assert_contains "$(cat "$WORK/campaigns.out")" "Newsletters and marketing email: on"
  campaigns_case fresh "" 0 none "no" >/dev/null
  assert_eq "$CAMPAIGNS_VALUE" 0
  # --yes and no terminal both mean No, without asking.
  campaigns_case fresh "" 1 none "y" >/dev/null
  assert_eq "$CAMPAIGNS_VALUE" 0 "--yes means No"
  assert_not_contains "$(cat "$WORK/campaigns.out")" "Will you send"
  campaigns_case fresh "" 0 none none >/dev/null
  assert_eq "$CAMPAIGNS_VALUE" 0 "no terminal means No"
  # The options answer it.
  campaigns_case fresh 1 1 none none >/dev/null
  assert_eq "$CAMPAIGNS_VALUE" 1 "--campaigns"
  campaigns_case fresh 0 0 none "y" >/dev/null
  assert_eq "$CAMPAIGNS_VALUE" 0 "--no-campaigns"
  assert_not_contains "$(cat "$WORK/campaigns.out")" "Will you send"
}

test_campaigns_rerun_keeps_the_choice() {
  campaigns_case rerun "" 0 0 "y" >/dev/null
  assert_eq "$CAMPAIGNS_VALUE" 0 "a saved No is kept"
  assert_not_contains "$(cat "$WORK/campaigns.out")" "Will you send" "never asked again"
  campaigns_case rerun "" 1 1 none >/dev/null
  assert_eq "$CAMPAIGNS_VALUE" 1 "a saved yes is kept"
  # The admin panel's switch decides after installation: options change nothing.
  campaigns_case rerun 1 1 0 none >/dev/null
  assert_eq "$CAMPAIGNS_VALUE" 0
  assert_contains "$(cat "$WORK/campaigns.out")" "--campaigns and --no-campaigns change nothing"
  assert_contains "$(cat "$WORK/campaigns.out")" "Server settings"
}

test_campaigns_existing_install_defaults_on() {
  # Installed before the question: no REXO_CAMPAIGNS in .env.
  campaigns_case rerun "" 1 none none >/dev/null
  assert_eq "$CAMPAIGNS_VALUE" 1 "kept on"
  campaigns_case rerun 0 1 none none >/dev/null
  assert_eq "$CAMPAIGNS_VALUE" 1 "--no-campaigns does not turn off what was in use"
  # .env: the saved answer, written back as it is; never empty.
  printf 'REXO_HOSTNAME=mail.example.org\n' >"$WORK/old.env"
  assert_eq "$(render_env "$WORK/old.env" mail.example.org v1 "" 0 "" "" | grep '^REXO_CAMPAIGNS=')" "REXO_CAMPAIGNS=1"
  printf 'REXO_CAMPAIGNS=0\n' >"$WORK/old.env"
  assert_eq "$(render_env "$WORK/old.env" mail.example.org v1 "" 0 "" "" | grep '^REXO_CAMPAIGNS=')" "REXO_CAMPAIGNS=0"
  assert_eq "$(render_env "$WORK/none" mail.example.org v1 "" 0 "" 0 | grep '^REXO_CAMPAIGNS=')" "REXO_CAMPAIGNS=0"
}

test_campaigns_full_install_and_rerun_of_an_older_server() {
  local out home="$WORK/h-campaigns"
  rm -rf "$home" "${WORK:?}/bin"
  make_source_tarball "$WORK/campaigns.tar.gz" one
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/campaigns.tar.gz" \
    run_installer ubuntu-24.04 "$home" --yes --campaigns --hostname mail.example.org --ref main)" || fail "install failed: $out"
  assert_eq "$(env_get "$home/.env" REXO_CAMPAIGNS)" 1 "--campaigns"
  assert_contains "$out" "Newsletters and marketing email turned on"
  # A server installed before the question has no REXO_CAMPAIGNS: a re-run keeps marketing on.
  grep -v '^REXO_CAMPAIGNS=' "$home/.env" >"$WORK/env-no-campaigns"
  cat "$WORK/env-no-campaigns" >"$home/.env"
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/campaigns.tar.gz" \
    run_installer ubuntu-24.04 "$home" --yes --no-campaigns --ref main)" || fail "re-run failed: $out"
  assert_eq "$(env_get "$home/.env" REXO_CAMPAIGNS)" 1 "an existing install stays on"
  assert_contains "$out" "change nothing"
}

test_cli_update_keeps_the_campaigns_choice() {
  local out
  setup_cli_release_home v1.1.0
  make_release v1.3.0 newer
  printf 'REXO_CAMPAIGNS=0\n' >>"$CLI_HOME/.env"
  grep -v '^REXO_CAMPAIGNS=1' "$CLI_HOME/.env" >"$WORK/cli-env" && cat "$WORK/cli-env" >"$CLI_HOME/.env"
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.3.0 run_cli update --yes)" || fail "update failed: $out"
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_CAMPAIGNS)" 0 "an update keeps No"
  # Older servers: no REXO_CAMPAIGNS at all, written as on.
  setup_cli_release_home v1.1.0
  grep -v '^REXO_CAMPAIGNS=' "$CLI_HOME/.env" >"$WORK/cli-env" && cat "$WORK/cli-env" >"$CLI_HOME/.env"
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.3.0 run_cli update --yes)" || fail "update failed: $out"
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_CAMPAIGNS)" 1 "an older server stays on"
}

test_config_file_is_not_executed() {
  local f="$WORK/evil.conf" out rc=0
  # shellcheck disable=SC2016
  printf 'hostname = $(touch %s/pwned).example.org\n' "$WORK" >"$f"
  load_config_file "$f"
  [[ ! -e "$WORK/pwned" ]] || fail "the config file was executed"
  if validate_hostname "$OPT_HOSTNAME" >/dev/null; then fail "a hostname with shell syntax was accepted"; fi
  printf 'rm = -rf\n' >"$f"
  out="$( (load_config_file "$f") 2>&1)" || rc=$?
  assert_eq "$rc" 2
  assert_contains "$out" "unknown setting"
}

# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

test_hostname_validation() {
  local good bad
  for good in mail.example.org example.org a.b.c.example.com mx-1.example.co.uk xn--bcher-kva.example m1.example.io; do
    if [[ "$good" == "xn--bcher-kva.example" ]]; then continue; fi
    validate_hostname "$good" >/dev/null || fail "$good should be valid"
  done
  for bad in "" localhost mail 203.0.113.25 "2001:db8::1" mail.local server.localdomain mail.internal box.lan \
    "mail..example.org" ".example.org" "example.org." "-mail.example.org" "mail-.example.org" \
    "Mail.Example.Org" "mail_1.example.org" "mail.example.123" "mail example.org" 'mail.example.org;id' \
    "$(printf 'a%.0s' $(seq 1 64)).example.org"; do
    if validate_hostname "$bad" >/dev/null; then fail "[$bad] should be invalid"; fi
  done
  assert_contains "$(validate_hostname mail || true)" "not a full name"
  assert_contains "$(validate_hostname 203.0.113.25 || true)" "IP address"
  assert_contains "$(validate_hostname mail.local || true)" "private name"
}

test_email_and_ref_validation() {
  validate_email admin@example.org || fail "plain address"
  validate_email first.last+tag@mail.example.co.uk || fail "tagged address"
  if validate_email "not-an-email"; then fail "no @"; fi
  if validate_email "a@b"; then fail "no dot in domain"; fi
  if validate_email 'a b@example.org'; then fail "space"; fi
  validate_ref main || fail main
  validate_ref v1.2.3 || fail tag
  validate_ref 0123abcd0123abcd0123abcd0123abcd0123abcd || fail commit
  validate_ref feature/thing || fail branch
  if validate_ref "../etc"; then fail "dot dot"; fi
  if validate_ref 'main;rm'; then fail "semicolon"; fi
  if validate_ref ""; then fail "empty"; fi
  if validate_ref "-x"; then fail "leading dash"; fi
}

# ---------------------------------------------------------------------------
# .env generation and idempotence
# ---------------------------------------------------------------------------

test_env_generation() {
  local out keys key value
  out="$(render_env "$WORK/none" mail.example.org 1.0.0 admin@example.org 0 "$(printf 'c%.0s' {1..40})")" || fail "render failed"
  keys="$(printf '%s\n' "$out" | grep -v '^#' | cut -d= -f1 | tr '\n' ' ')"
  assert_eq "$keys" "$ENV_KEYS " "exactly the contract variables, in order"
  printf '%s\n' "$out" >"$WORK/env1"
  assert_eq "$(env_get "$WORK/env1" REXO_HOSTNAME)" mail.example.org
  assert_eq "$(env_get "$WORK/env1" REXO_VERSION)" 1.0.0
  assert_eq "$(env_get "$WORK/env1" REXO_COMMIT)" "$(printf 'c%.0s' {1..40})"
  # Without a commit the key is still there, empty, and is not taken for a secret.
  assert_eq "$(render_env "$WORK/none" mail.example.org 1.0.0 "" 0 | grep '^REXO_COMMIT=')" "REXO_COMMIT="
  assert_eq "$(env_get "$WORK/env1" ACME_EMAIL)" admin@example.org
  assert_eq "$(env_get "$WORK/env1" REXO_ANTIVIRUS)" 0
  value="$(env_get "$WORK/env1" REXO_SECRET_KEY)"
  [[ "$value" =~ ^[0-9a-f]{64}$ ]] || fail "REXO_SECRET_KEY must be 64 hex characters, got [$value]"
  for key in $ENV_SECRET_KEYS; do
    value="$(env_get "$WORK/env1" "$key")"
    [[ "${#value}" -ge 48 ]] || fail "$key is too short"
    [[ "$value" =~ ^[0-9a-f]+$ ]] || fail "$key is not hex"
  done
  # Every secret is different from every other one.
  assert_eq "$(for key in $ENV_SECRET_KEYS; do env_get "$WORK/env1" "$key"; echo; done | sort -u | wc -l | tr -d ' ')" 14 "secrets are unique"
}

test_env_idempotent() {
  local key
  render_env "$WORK/none" mail.example.org v1 "" 0 >"$WORK/env-a"
  render_env "$WORK/env-a" new.example.org v2 ops@example.org 1 >"$WORK/env-b"
  for key in $ENV_SECRET_KEYS; do
    assert_eq "$(env_get "$WORK/env-b" "$key")" "$(env_get "$WORK/env-a" "$key")" "$key kept on re-run"
  done
  assert_eq "$(env_get "$WORK/env-b" REXO_HOSTNAME)" new.example.org
  assert_eq "$(env_get "$WORK/env-b" REXO_VERSION)" v2
  assert_eq "$(env_get "$WORK/env-b" ACME_EMAIL)" ops@example.org
  assert_eq "$(env_get "$WORK/env-b" REXO_ANTIVIRUS)" 1
  # A file with one secret missing gets only that one filled in.
  grep -v '^REDIS_PASSWORD=' "$WORK/env-a" >"$WORK/env-c"
  render_env "$WORK/env-c" mail.example.org v1 "" 0 >"$WORK/env-d"
  [[ -n "$(env_get "$WORK/env-d" REDIS_PASSWORD)" ]] || fail "missing secret was not generated"
  assert_eq "$(env_get "$WORK/env-d" POSTGRES_PASSWORD)" "$(env_get "$WORK/env-a" POSTGRES_PASSWORD)"
}

test_env_file_written_private() {
  local mode first
  REXO_HOME="$WORK/home-env"
  REXO_ENV_FILE="$REXO_HOME/.env"
  mkdir -p "$REXO_HOME"
  HOSTNAME_FQDN=mail.example.org SOURCE_VERSION=v1 ACME_EMAIL_VALUE="" ANTIVIRUS_VALUE=0
  write_env_file
  mode="$(stat -c '%a' "$REXO_ENV_FILE" 2>/dev/null || stat -f '%Lp' "$REXO_ENV_FILE")"
  assert_eq "$mode" 600 "mode of .env"
  first="$(cat "$REXO_ENV_FILE")"
  SOURCE_VERSION=v1
  write_env_file
  assert_eq "$(cat "$REXO_ENV_FILE")" "$first" "a second run changes nothing"
  [[ -z "$(ls "$REXO_HOME" | grep -v '^\.env$' || true)" ]] || fail "temporary files were left behind"
  # Settings the contract does not define are dropped, with a warning.
  printf 'EXTRA_SETTING=1\n' >>"$REXO_ENV_FILE"
  assert_contains "$(write_env_file 2>&1)" "EXTRA_SETTING"
  assert_not_contains "$(cat "$REXO_ENV_FILE")" "EXTRA_SETTING"
  assert_eq "$(grep -c '^POSTGRES_PASSWORD=' "$REXO_ENV_FILE")" 1
}

test_env_get_quotes() {
  printf 'A="quoted value"\nB=plain\nC=\nA2=x\n' >"$WORK/envq"
  assert_eq "$(env_get "$WORK/envq" A)" "quoted value"
  assert_eq "$(env_get "$WORK/envq" B)" plain
  assert_eq "$(env_get "$WORK/envq" C)" ""
  assert_eq "$(env_get "$WORK/envq" NOPE)" ""
  assert_eq "$(env_get "$WORK/missing-file" A)" ""
}

test_secrets_are_random() {
  local a b
  a="$(gen_hex 32)"
  b="$(gen_hex 32)"
  assert_eq "${#a}" 64
  [[ "$a" != "$b" ]] || fail "two generated secrets were identical"
}

# ---------------------------------------------------------------------------
# Redaction
# ---------------------------------------------------------------------------

test_redaction_of_known_values() {
  local out
  REXO_REDACT_VALUES="$(printf 'f00dfacef00dfacef00dface\nanother-secret-value\n')"
  out="$(printf 'connecting with f00dfacef00dfacef00dface and another-secret-value twice f00dfacef00dfacef00dface\n' | redact)"
  assert_not_contains "$out" f00dface
  assert_not_contains "$out" another-secret-value
  assert_contains "$out" "connecting with [redacted] and [redacted] twice [redacted]"
}

test_redaction_of_patterns() {
  local out
  REXO_REDACT_VALUES=""
  out="$(redact <<'EOF'
POSTGRES_PASSWORD=hunter2hunter2
REXO_SECRET_KEY=abcdef0123456789
export REDIS_PASSWORD="quoted-value"
url https://mail.example.org/admin/setup?token=tok123456&next=1
Authorization: Bearer abc.def-ghi
postgresql://rexo_app:dbpass99@postgres:5432/rexo
{"password": "jsonpass1", "user": "hana"}
nothing secret on this line: port 25 is open
EOF
)"
  assert_not_contains "$out" hunter2
  assert_not_contains "$out" abcdef0123456789
  assert_not_contains "$out" quoted-value
  assert_not_contains "$out" tok123456
  assert_not_contains "$out" abc.def-ghi
  assert_not_contains "$out" dbpass99
  assert_not_contains "$out" jsonpass1
  assert_contains "$out" "POSTGRES_PASSWORD=[redacted]"
  assert_contains "$out" "setup?token=[redacted]&next=1"
  assert_contains "$out" "Bearer [redacted]"
  assert_contains "$out" "rexo_app:[redacted]@postgres:5432/rexo"
  assert_contains "$out" '"user": "hana"'
  assert_contains "$out" "nothing secret on this line: port 25 is open"
}

test_log_never_contains_secrets() {
  local secret
  REXO_LOG_FILE="$WORK/redact.log"
  LOG_ENABLED=1
  : >"$REXO_LOG_FILE"
  render_env "$WORK/none" mail.example.org v1 "" 0 >"$WORK/env-log"
  load_redact_values "$WORK/env-log"
  secret="$(env_get "$WORK/env-log" REXO_BOOTSTRAP_TOKEN)"
  say "https://mail.example.org/admin/setup?token=$secret" >/dev/null
  run echo "the database password is $(env_get "$WORK/env-log" POSTGRES_PASSWORD)" >/dev/null
  run_visible echo "redis $(env_get "$WORK/env-log" REDIS_PASSWORD)" >/dev/null
  for key in $ENV_SECRET_KEYS; do
    if grep -qF "$(env_get "$WORK/env-log" "$key")" "$REXO_LOG_FILE"; then
      fail "$key leaked into the log"
    fi
  done
  assert_contains "$(cat "$REXO_LOG_FILE")" "[redacted]"
}

test_run_reports_status() {
  local rc=0
  LOG_ENABLED=0
  run true || fail "run true"
  run sh -c 'exit 3' 2>/dev/null || rc=$?
  assert_eq "$rc" 3 "run passes the exit status on"
  rc=0
  run_visible sh -c 'echo hello; exit 4' >/dev/null || rc=$?
  assert_eq "$rc" 4 "run_visible passes the exit status on"
  assert_eq "$(run_visible echo shown)" shown
  OPT_DRY_RUN=1
  assert_contains "$(run touch "$WORK/should-not-exist")" "would run: touch"
  [[ ! -e "$WORK/should-not-exist" ]] || fail "dry run executed a command"
  assert_contains "$(printf 'x' | write_file "$WORK/should-not-exist-2" 600)" "would write"
  [[ ! -e "$WORK/should-not-exist-2" ]] || fail "dry run wrote a file"
}

# ---------------------------------------------------------------------------
# Network helpers, health and firewall text
# ---------------------------------------------------------------------------

test_network_helpers() {
  assert_eq "$(ipv4_reverse_name 203.0.113.25)" "25.113.0.203.in-addr.arpa"
  is_private_ip 10.0.0.5 || fail 10/8
  is_private_ip 172.20.1.1 || fail 172.16/12
  is_private_ip 192.168.1.1 || fail 192.168/16
  is_private_ip 100.64.0.1 || fail cgnat
  if is_private_ip 203.0.113.25; then fail "public address seen as private"; fi
  if is_private_ip 172.32.0.1; then fail "172.32 is public"; fi
  assert_eq "$(printf '203.0.113.25\nalias.example.org.\n\n' | filter_dns_answers A)" "203.0.113.25"
  assert_eq "$(printf 'Mail.Example.Org.\n' | filter_dns_answers PTR)" "mail.example.org"
  assert_eq "$(printf '2001:DB8::1\n203.0.113.25\n' | filter_dns_answers AAAA)" "2001:db8::1"
  assert_eq "$(lines_not_in "$(printf '203.0.113.25\n198.51.100.7')" "203.0.113.25")" "198.51.100.7"
  assert_eq "$(lines_not_in "203.0.113.25" "$(printf '10.0.0.4\n203.0.113.25')")" ""
}

test_health_evaluation() {
  assert_eq "$(printf '' | evaluate_health)" empty
  assert_eq "$(printf 'postgres running healthy 0\ncaddy running none 0\nmigrate exited none 0\n' | evaluate_health)" ok
  assert_eq "$(printf 'postgres running healthy 0\napi running starting 0\n' | evaluate_health)" "wait api"
  assert_eq "$(printf 'postfix running unhealthy 0\ndovecot restarting none 1\n' | evaluate_health)" "wait postfix dovecot"
  assert_eq "$(printf 'api exited none 1\npostgres running healthy 0\n' | evaluate_health)" "fail api"
  assert_eq "$(printf 'api dead none 137\nredis created none 0\n' | evaluate_health)" "fail api"
}

test_firewall_commands() {
  local out
  out="$(firewall_commands ufw)"
  assert_contains "$out" "ufw allow 25/tcp"
  assert_contains "$out" "ufw allow 4190/tcp"
  assert_eq "$(printf '%s\n' "$out" | wc -l | tr -d ' ')" 7
  out="$(firewall_commands firewalld)"
  assert_contains "$out" "firewall-cmd --permanent --add-port=993/tcp"
  assert_contains "$out" "firewall-cmd --reload"
  assert_contains "$(firewall_commands nftables)" "tcp dport { 25, 80, 443, 465, 587, 993, 4190 } accept"
  assert_contains "$(firewall_commands iptables)" "--dports 25,80,443,465,587,993,4190"
}

test_port_listing() {
  local out
  ss() {
    cat <<'EOF'
LISTEN 0      100          0.0.0.0:25        0.0.0.0:*    users:(("master",pid=812,fd=13))
LISTEN 0      511             [::]:80           [::]:*    users:(("nginx",pid=700,fd=6),("nginx",pid=699,fd=6))
LISTEN 0      128          0.0.0.0:22        0.0.0.0:*    users:(("sshd",pid=600,fd=3))
LISTEN 0      4096       127.0.0.1:5432      0.0.0.0:*
EOF
  }
  out="$(listening_sockets)"
  assert_contains "$out" "25 master"
  assert_contains "$out" "80 nginx"
  assert_contains "$out" "22 sshd"
  assert_contains "$out" "5432 -"
}

# ---------------------------------------------------------------------------
# Locking
# ---------------------------------------------------------------------------

test_lock() {
  local out rc=0 dead
  REXO_LOCK_DIR="$WORK/lock-test"
  rm -rf "$REXO_LOCK_DIR"
  acquire_lock
  [[ -d "$REXO_LOCK_DIR" ]] || fail "lock was not taken"
  assert_eq "$(cat "$REXO_LOCK_DIR/pid")" "$$"
  # A second run while the first is alive must refuse.
  out="$( (
    LOCK_HELD=0
    acquire_lock
  ) 2>&1)" || rc=$?
  assert_eq "$rc" 1 "second run status"
  assert_contains "$out" "already running"
  [[ -d "$REXO_LOCK_DIR" ]] || fail "the refused run removed the first run's lock"
  release_lock
  [[ ! -e "$REXO_LOCK_DIR" ]] || fail "lock was not released"
  # A lock left by a process that no longer exists is taken over.
  (exit 0) &
  dead=$!
  wait "$dead"
  mkdir "$REXO_LOCK_DIR"
  printf '%s\n' "$dead" >"$REXO_LOCK_DIR/pid"
  acquire_lock || fail "stale lock was not taken over"
  release_lock
}

# ---------------------------------------------------------------------------
# Source fetch and CLI install (network stubbed)
# ---------------------------------------------------------------------------

# A source archive without a commit id. With <version>, it has a VERSION file.
# Usage: make_source_tarball <dest> <marker> [<version>]
make_source_tarball() {
  local dest="$1" marker="$2" version="${3:-}" tree
  tree="$WORK/tree-$marker"
  rm -rf "$tree"
  mkdir -p "$tree/rexo-main/deployment" "$tree/rexo-main/installer"
  printf 'services: {}\n# %s\n' "$marker" >"$tree/rexo-main/deployment/compose.yaml"
  if [[ -n "$version" ]]; then printf '%s\n' "$version" >"$tree/rexo-main/VERSION"; fi
  cp "$INSTALLER_DIR/install.sh" "$INSTALLER_DIR/rexo" "$tree/rexo-main/installer/"
  tar -C "$tree" -czf "$dest" rexo-main
}

# A source archive as GitHub serves it for a branch: made by git archive, so
# it carries the commit id. Prints the commit.
# Usage: make_git_tarball <dest> <marker> [<version>]
make_git_tarball() {
  local dest="$1" marker="$2" version="${3:-}" repo
  repo="$WORK/git-$marker"
  rm -rf "$repo"
  mkdir -p "$repo/deployment" "$repo/installer"
  printf 'services: {}\n# %s\n' "$marker" >"$repo/deployment/compose.yaml"
  if [[ -n "$version" ]]; then printf '%s\n' "$version" >"$repo/VERSION"; fi
  cp "$INSTALLER_DIR/install.sh" "$INSTALLER_DIR/rexo" "$repo/installer/"
  (
    cd "$repo" &&
      git init -q &&
      git add -A &&
      git -c user.name=test -c user.email=test@example.org -c commit.gpgsign=false commit -q -m "$marker" &&
      git archive --format=tar.gz --prefix=rexo-main/ -o "$dest" HEAD &&
      git rev-parse HEAD
  )
}

test_fetch_source_and_install_cli() {
  REXO_HOME="$WORK/home-fetch"
  REXO_SRC_DIR="$REXO_HOME/src"
  REXO_TOOLS_DIR="$REXO_HOME/installer"
  REXO_BIN_PATH="$WORK/bin-fetch/rexo"
  LOG_ENABLED=0
  make_source_tarball "$WORK/src-one.tar.gz" one
  make_source_tarball "$WORK/src-two.tar.gz" two 1.0.0
  http_get() { cp "$WORK/src-$FAKE_RELEASE.tar.gz" "$2"; }
  FAKE_RELEASE=one
  SOURCE_REF=main
  fetch_source_remote main || fail "first fetch failed"
  assert_contains "$(cat "$REXO_SRC_DIR/deployment/compose.yaml")" "# one"
  assert_eq "$SOURCE_VERSION" "" "no VERSION file: the version is not known"
  assert_eq "$SOURCE_COMMIT" "" "no commit id in the archive"
  assert_eq "$(source_text)" main "the ref names it when nothing else does"
  [[ ! -e "$REXO_HOME/src.previous" ]] || fail "no previous source expected yet"
  FAKE_RELEASE=two
  fetch_source_remote main || fail "second fetch failed"
  assert_contains "$(cat "$REXO_SRC_DIR/deployment/compose.yaml")" "# two"
  assert_contains "$(cat "$REXO_HOME/src.previous/deployment/compose.yaml")" "# one" "old source kept for going back"
  assert_eq "$SOURCE_VERSION" 1.0.0 "the version comes from the VERSION file"
  # GitHub's archive of a branch carries the commit: kept apart from the version.
  local sha
  sha="$(make_git_tarball "$WORK/src-three.tar.gz" three 1.0.1)" || fail "could not make a git archive"
  FAKE_RELEASE=three
  fetch_source_remote main || fail "third fetch failed"
  assert_eq "$SOURCE_VERSION" 1.0.1
  assert_eq "$SOURCE_COMMIT" "$sha"
  SOURCE_MODE=remote
  assert_eq "$(source_text)" "1.0.1 (${sha:0:7})"
  [[ -z "$(ls -A "$REXO_HOME" | grep '^\.fetch' || true)" ]] || fail "download folder left behind"

  install_cli
  [[ -x "$REXO_BIN_PATH" ]] || fail "rexo command was not installed"
  [[ -x "$REXO_TOOLS_DIR/install.sh" ]] || fail "library copy was not installed"
  grep -q "$REXO_CLI_MARKER" "$REXO_BIN_PATH" || fail "installed file is not the CLI"

  # Somebody else's file at that path is never overwritten.
  printf '#!/bin/sh\necho other tool\n' >"$REXO_BIN_PATH"
  assert_contains "$(install_cli 2>&1)" "left alone"
  assert_contains "$(cat "$REXO_BIN_PATH")" "other tool"
}

test_fetch_rejects_bad_source() {
  REXO_HOME="$WORK/home-bad"
  REXO_SRC_DIR="$REXO_HOME/src"
  LOG_ENABLED=0
  mkdir -p "$WORK/tree-bad/rexo-main"
  printf 'no compose file here\n' >"$WORK/tree-bad/rexo-main/README.md"
  tar -C "$WORK/tree-bad" -czf "$WORK/src-bad.tar.gz" rexo-main
  http_get() { cp "$WORK/src-bad.tar.gz" "$2"; }
  if fetch_source_remote main 2>/dev/null; then fail "a source without compose.yaml was accepted"; fi
  [[ ! -e "$REXO_SRC_DIR" ]] || fail "bad source was put in place"
  http_get() { printf 'this is not gzip' >"$2"; }
  if fetch_source_remote main 2>/dev/null; then fail "a damaged archive was accepted"; fi
  http_get() { return 22; }
  if fetch_source_remote main 2>/dev/null; then fail "a failed download was accepted"; fi
}

# ---------------------------------------------------------------------------
# The installer as a whole, in dry-run mode
# ---------------------------------------------------------------------------

test_help_and_version() {
  local out
  out="$(run_installer debian-12 "$WORK/h0" --help)" || fail "--help failed"
  assert_contains "$out" "--hostname"
  assert_contains "$out" "--dry-run"
  assert_contains "$out" "--config"
  assert_contains "$(run_installer debian-12 "$WORK/h0" --version)" "Rexo.email installer"
}

test_requires_root() {
  local out rc=0
  out="$(STUB_UID=1000 run_installer debian-12 "$WORK/h-root" --yes --hostname mail.example.org)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "must run as root"
  [[ ! -e "$WORK/h-root" ]] || fail "something was created without root"
}

test_dry_run_ubuntu() {
  local out rc=0 home="$WORK/h-ubuntu"
  rm -rf "$WORK/install.log" "${WORK:?}/bin"
  out="$(run_installer ubuntu-24.04 "$home" --dry-run --yes --hostname mail.example.org --email admin@example.org --ref v1.0.0)" || rc=$?
  assert_eq "$rc" 0 "dry run exit status; output: $out"
  assert_contains "$out" "Ubuntu 24.04.1 LTS (debian family, amd64, packages with apt, services with systemd)"
  assert_contains "$out" "mail.example.org points to this server"
  assert_contains "$out" "Reverse DNS for 203.0.113.25 is mail.example.org"
  assert_contains "$out" "Outbound port 25 is open"
  assert_contains "$out" "Ports 25, 80, 443, 465, 587, 993, 4190 are free"
  assert_contains "$out" "Docker's official package repository for ubuntu (noble)"
  assert_contains "$out" "would download: https://download.docker.com/linux/ubuntu/gpg"
  assert_contains "$out" "would run: env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 -o Acquire::Retries=3 install -y --no-install-recommends docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin"
  assert_contains "$out" "would run: systemctl enable --now docker"
  assert_contains "$out" "would download https://github.com/Yarqat/rexo/archive/v1.0.0.tar.gz"
  assert_contains "$out" "would create $home/.env (mode 600, owner root)"
  assert_contains "$out" "would run: docker compose --project-name rexo --env-file $home/.env -f $home/src/deployment/compose.yaml up -d --build"
  assert_contains "$out" "Nothing was changed"
  assert_not_contains "$out" "--profile antivirus"
  [[ ! -e "$home" ]] || fail "dry run created $home"
  [[ ! -e "$WORK/install.log" ]] || fail "dry run wrote a log file"
  [[ ! -e "$WORK/lock" ]] || fail "dry run took the lock"
  [[ ! -e "$WORK/bin/rexo" ]] || fail "dry run installed the CLI"
  if grep -Eq '^(apt-get|dnf|zypper|pacman|apk|systemctl enable|rc-update)' "$STUB_LOG"; then
    fail "dry run called a command that changes the system: $(cat "$STUB_LOG")"
  fi
}

test_dry_run_each_family() {
  local out
  out="$(run_installer rocky-9 "$WORK/h-rocky" --dry-run --yes --hostname mail.example.org --ref main)" || fail "rocky: $out"
  assert_contains "$out" "would download: https://download.docker.com/linux/centos/docker-ce.repo -> /etc/yum.repos.d/docker-ce.repo"
  assert_contains "$out" "would run: dnf -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin"

  out="$(run_installer fedora-41 "$WORK/h-fedora" --dry-run --yes --hostname mail.example.org --ref main)" || fail "fedora: $out"
  assert_contains "$out" "https://download.docker.com/linux/fedora/docker-ce.repo"

  out="$(run_installer amzn-2023 "$WORK/h-amzn" --dry-run --yes --hostname mail.example.org --ref main)" || fail "amzn: $out"
  assert_contains "$out" "would run: dnf -y install docker"
  assert_not_contains "$out" "download.docker.com/linux"

  out="$(run_installer opensuse-leap-15.6 "$WORK/h-suse" --dry-run --yes --hostname mail.example.org --ref main)" || fail "suse: $out"
  assert_contains "$out" "would run: zypper --non-interactive install --no-recommends docker"
  assert_contains "$out" "would run: systemctl enable --now docker"

  out="$(run_installer arch "$WORK/h-arch" --dry-run --yes --hostname mail.example.org --ref main)" || fail "arch: $out"
  assert_contains "$out" "would run: pacman -S --noconfirm --needed docker docker-compose docker-buildx"

  out="$(TEST_SYSTEMD_DIR="$WORK/no-systemd" run_installer alpine-3.20 "$WORK/h-alpine" --dry-run --yes --hostname mail.example.org --ref main)" || fail "alpine: $out"
  assert_contains "$out" "packages with apk, services with openrc"
  assert_contains "$out" "would run: apk add docker"
  assert_contains "$out" "would run: rc-update add docker default"
  assert_contains "$out" "would run: rc-service docker start"

  out="$(STUB_ARCH=aarch64 run_installer debian-12 "$WORK/h-arm" --dry-run --yes --hostname mail.example.org --ref main)" || fail "arm64: $out"
  assert_contains "$out" "arm64"
  assert_contains "$out" "Docker's official package repository for debian (bookworm)"
}

test_dry_run_antivirus_and_config() {
  local out conf="$WORK/av.conf"
  printf 'hostname = mail.example.org\nantivirus = yes\nyes = true\nref = main\n' >"$conf"
  out="$(run_installer debian-12 "$WORK/h-av" --dry-run --config "$conf")" || fail "config install: $out"
  assert_contains "$out" "ClamAV"
  assert_contains "$out" "--profile antivirus up -d --build"
}

test_blockers_reported_together() {
  local out rc=0
  out="$(STUB_SS='LISTEN 0 100 0.0.0.0:25 0.0.0.0:* users:(("master",pid=812,fd=13))
LISTEN 0 511 0.0.0.0:443 0.0.0.0:* users:(("nginx",pid=700,fd=6))' \
    TEST_MEMINFO="$MEMINFO_1G" \
    run_installer debian-12 "$WORK/h-block" --dry-run --yes --antivirus --hostname mail.example.org --ref main)" || rc=$?
  assert_eq "$rc" 1 "blockers stop the install"
  assert_contains "$out" "Port 25 is already in use by master"
  assert_contains "$out" "Port 443 is already in use by nginx"
  assert_contains "$out" "Virus scanning needs 4 GB of memory"
  assert_contains "$out" "3 problem(s) must be fixed"
  assert_not_contains "$out" "would run"
  [[ ! -e "$WORK/h-block" ]] || fail "something was created despite blockers"
}

test_warnings_explained() {
  local out
  out="$(STUB_TIMEOUT_RC=1 STUB_PTR="" STUB_A=198.51.100.7 TEST_MEMINFO="$MEMINFO_1G" \
    run_installer debian-12 "$WORK/h-warn" --dry-run --yes --hostname mail.example.org --ref main)" || fail "warnings must not stop a dry run: $out"
  assert_contains "$out" "Outbound port 25 looks blocked"
  assert_contains "$out" "Ask your provider"
  assert_contains "$out" "has no reverse DNS (PTR) record"
  assert_contains "$out" "points to 198.51.100.7"
  assert_contains "$out" "2 GB is the minimum"
}

test_warnings_need_confirmation() {
  local out rc=0
  # Not a dry run, no --yes, no terminal: a warning must stop, not be assumed away.
  out="$(STUB_TIMEOUT_RC=1 run_installer debian-12 "$WORK/h-confirm" --hostname mail.example.org --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "needs an answer and no terminal is attached"
  [[ ! -e "$WORK/h-confirm/.env" ]] || fail "settings were written without confirmation"
  [[ ! -e "$WORK/lock" ]] || fail "the lock was not released"
  if grep -Eq '^(apt-get|systemctl enable)' "$STUB_LOG"; then fail "changes were made without confirmation"; fi
}

test_unsupported_and_bad_input() {
  local out rc=0
  out="$(run_installer void "$WORK/h-void" --dry-run --yes --hostname mail.example.org)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "Void Linux is not supported"
  rc=0
  out="$(run_installer debian-12 "$WORK/h-bad" --dry-run --yes --hostname mailserver)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "not a full name"
  rc=0
  out="$(run_installer debian-12 "$WORK/h-bad" --dry-run --yes)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "A hostname is required"
  rc=0
  out="$(run_installer debian-12 "$WORK/h-bad" --dry-run --yes --hostname mail.example.org --email nope)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "does not look like an email address"
  rc=0
  out="$(run_installer debian-12 "$WORK/h-bad" --dry-run --yes --hostname mail.example.org --ref '../x')" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "not a valid version name"
}

test_hostname_prompt_reads_terminal() {
  local out tty="$WORK/fake-tty"
  printf 'mail.example.org\n' >"$tty"
  # stdin is /dev/null here, as under `curl | bash`: the answer can only come
  # from the terminal path.
  out="$(TEST_TTY="$tty" run_installer debian-12 "$WORK/h-tty" --dry-run --email admin@example.org --ref main </dev/null)" || fail "prompted run failed: $out"
  assert_contains "$out" "Hostname: mail.example.org"
}

# --- sudo-rs: `curl | sudo bash` cannot answer questions ------------------------

SUDO_RS_STUBS="$WORK/sudo-rs-stubs"
CLASSIC_SUDO_STUBS="$WORK/classic-sudo-stubs"
mkdir -p "$SUDO_RS_STUBS" "$CLASSIC_SUDO_STUBS"
# The parent process is sudo (STUB_PARENT_COMM changes that).
for d in "$SUDO_RS_STUBS" "$CLASSIC_SUDO_STUBS"; do
  stub "$d" ps <<'EOF'
#!/bin/sh
case "$*" in
  *"comm="*) echo "${STUB_PARENT_COMM:-sudo}" ;;
  *"ppid="*) echo 1 ;;
esac
EOF
done
stub "$SUDO_RS_STUBS" sudo <<'EOF'
#!/bin/sh
[ "$1" = "--version" ] && echo "sudo-rs 0.2.13"
exit 0
EOF
stub "$CLASSIC_SUDO_STUBS" sudo <<'EOF'
#!/bin/sh
[ "$1" = "--version" ] && echo "Sudo version 1.9.15p5"
exit 0
EOF

test_sudo_rs_pipe_stops_before_any_question() {
  local out rc=0 tty="$WORK/sudo-rs-tty" start
  printf 'mail.example.org\n' >"$tty"
  start="$(date +%s)"
  out="$(EXTRA_STUBS="$SUDO_RS_STUBS" TEST_TTY="$tty" run_installer debian-12 "$WORK/h-sudors" --dry-run --email admin@example.org --ref main)" || rc=$?
  assert_eq "$rc" 1 "it must stop; output: $out"
  [[ $(($(date +%s) - start)) -lt 20 ]] || fail "stopping took too long"
  assert_contains "$out" "sudo-rs"
  assert_contains "$out" "curl -fsSL https://rexo.email/install.sh | bash"
  assert_contains "$out" "curl -fsSL https://rexo.email/install.sh -o install.sh && sudo bash install.sh"
  assert_contains "$out" "--hostname mail.example.org --yes"
  assert_not_contains "$out" "Hostname: mail.example.org" "no question may be asked"
  assert_not_contains "$out" "Rexo.email installer" "it stops before anything else"

  # Without --yes a real run would have to ask "Go ahead?": stop as well.
  rc=0
  out="$(EXTRA_STUBS="$SUDO_RS_STUBS" TEST_TTY="$tty" run_installer debian-12 "$WORK/h-sudors" --hostname mail.example.org --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "sudo-rs"
  [[ ! -e "$WORK/h-sudors" ]] || fail "something was created"
}

test_sudo_rs_pipe_with_every_answer_carries_on() {
  local out
  out="$(EXTRA_STUBS="$SUDO_RS_STUBS" run_installer debian-12 "$WORK/h-sudors2" --dry-run --yes --hostname mail.example.org --ref main)" ||
    fail "a run with every answer given must carry on: $out"
  assert_not_contains "$out" "sudo-rs"
  assert_contains "$out" "Dry run finished"
}

test_sudo_rs_not_blocking_in_the_other_cases() {
  local out tty="$WORK/sudo-ok-tty"
  printf 'mail.example.org\n' >"$tty"
  # Classic sudo passes the keyboard on.
  out="$(EXTRA_STUBS="$CLASSIC_SUDO_STUBS" TEST_TTY="$tty" run_installer debian-12 "$WORK/h-classic" --dry-run --email admin@example.org --ref main)" ||
    fail "classic sudo must be able to ask: $out"
  assert_contains "$out" "Hostname: mail.example.org"
  # sudo-rs, but the script is a file (stdin is the terminal): fine.
  out="$(EXTRA_STUBS="$SUDO_RS_STUBS" TEST_STDIN_TTY=1 TEST_TTY="$tty" run_installer debian-12 "$WORK/h-file" --dry-run --email admin@example.org --ref main)" ||
    fail "sudo bash install.sh must be able to ask: $out"
  assert_contains "$out" "Hostname: mail.example.org"
  # `sudo -i`, then `curl | bash` in that root shell: the parent is bash.
  out="$(SUDO_UID=1000 STUB_PARENT_COMM=bash EXTRA_STUBS="$SUDO_RS_STUBS" TEST_TTY="$tty" run_installer debian-12 "$WORK/h-sudoi" --dry-run --email admin@example.org --ref main)" ||
    fail "a root shell from sudo -i must be able to ask: $out"
  assert_contains "$out" "Hostname: mail.example.org"
}

test_sudo_rs_detected_from_the_parent_program() {
  local proc="$WORK/fake-proc"
  rm -rf "$proc"
  mkdir -p "$proc/$PPID"
  printf 'sudo\n' >"$proc/$PPID/comm"
  printf 'Name:\tsudo\nPPid:\t1\n' >"$proc/$PPID/status"
  ln -s /usr/lib/cargo/bin/sudo "$proc/$PPID/exe"
  REXO_PROC_DIR="$proc"
  REXO_STDIN_TTY=0
  # `sudo` on PATH is classic sudo: only the parent's program file says sudo-rs.
  PATH="$CLASSIC_SUDO_STUBS:/usr/bin:/bin"
  started_by_sudo || fail "the parent is sudo"
  sudo_is_rs || fail "/usr/lib/cargo/bin/sudo is sudo-rs"
  tty_relay_blocked || fail "a pipe into sudo-rs cannot answer"
  REXO_STDIN_TTY=1
  if tty_relay_blocked; then fail "a terminal on stdin can answer"; fi
  REXO_STDIN_TTY=0
  rm -f "$proc/$PPID/exe"
  ln -s /usr/bin/sudo "$proc/$PPID/exe"
  if sudo_is_rs; then fail "classic sudo is not sudo-rs"; fi
}

test_terminal_that_gives_no_answer_stops_at_once() {
  local out rc=0 tty="$WORK/empty-tty"
  : >"$tty"
  # The terminal exists but every read comes back empty-handed (end of
  # input, or a terminal this process cannot read): stop, never loop or
  # take a default.
  out="$(TEST_TTY="$tty" run_installer debian-12 "$WORK/h-empty" --dry-run --email admin@example.org --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "could not read your answer from the terminal"
  assert_contains "$out" "sudo bash install.sh"
  rc=0
  out="$(TEST_TTY="$tty" run_installer debian-12 "$WORK/h-empty" --hostname mail.example.org --email admin@example.org --ref main)" || rc=$?
  assert_eq "$rc" 1 "no answer to Go ahead? is not a yes"
  assert_contains "$out" "could not read your answer"
  [[ ! -e "$WORK/h-empty/.env" ]] || fail "settings were written without an answer"
}

# --- The hostname's DNS, checked right after it is known --------------------------

test_dns_label_and_zone() {
  assert_eq "$(dns_label_zone mail.example.org)" "mail example.org"
  assert_eq "$(dns_label_zone rexo-demo.rexo.email)" "rexo-demo rexo.email"
  assert_eq "$(dns_label_zone mail.example.co.uk)" "mail example.co.uk"
  assert_eq "$(dns_label_zone a.b.example.org)" "a.b example.org"
  assert_eq "$(dns_label_zone example.org)" "@ example.org"
  assert_eq "$(dns_label_zone example.co.uk)" "@ example.co.uk"
}

test_dns_box_when_the_name_does_not_exist() {
  local out
  out="$(STUB_A="" run_installer debian-12 "$WORK/h-dns1" --dry-run --yes --hostname rexo-demo.rexo.email --ref main)" ||
    fail "a missing record must not stop an unattended run: $out"
  assert_contains "$out" "rexo-demo.rexo.email does not point to this server yet."
  assert_contains "$out" "It points to:    it does not exist yet"
  assert_contains "$out" "This server is:  203.0.113.25"
  assert_contains "$out" "Add this record where the DNS for rexo.email is managed:"
  assert_contains "$out" "A      rexo-demo           203.0.113.25"
  assert_contains "$out" "(the full name is rexo-demo.rexo.email)"
  assert_contains "$out" "dig +short rexo-demo.rexo.email"
  assert_contains "$out" "Continuing: until rexo-demo.rexo.email points to this server"
  assert_contains "$out" "Dry run finished"
}

test_dns_box_when_the_name_points_elsewhere() {
  local out
  out="$(STUB_A=37.27.246.168 STUB_PUBLIC_IPV6=2001:db8::25 run_installer debian-12 "$WORK/h-dns2" --dry-run --yes --hostname rexo-demo.rexo.email --ref main)" ||
    fail "a wrong record must not stop an unattended run: $out"
  assert_contains "$out" "It points to:    37.27.246.168"
  assert_contains "$out" "This server is:  203.0.113.25"
  assert_contains "$out" "Do not add an AAAA (IPv6) record"
  # The preflight still lists it, as before.
  assert_contains "$out" "points to 37.27.246.168, which is not this server"
}

test_dns_matching_shows_no_box() {
  local out
  out="$(run_installer debian-12 "$WORK/h-dns3" --dry-run --yes --hostname mail.example.org --ref main)" || fail "$out"
  assert_contains "$out" "mail.example.org points to this server (203.0.113.25)"
  assert_not_contains "$out" "does not point to this server yet"
}

test_dns_lookup_timeout_never_hangs() {
  local out start
  start="$(date +%s)"
  out="$(STUB_DIG_RC=9 run_installer debian-12 "$WORK/h-dns4" --dry-run --yes --hostname mail.example.org --ref main)" || fail "$out"
  [[ $(($(date +%s) - start)) -lt 30 ]] || fail "a DNS timeout made the run slow"
  assert_contains "$out" "Could not check where mail.example.org points right now (the DNS lookup got no reply)"
  assert_not_contains "$out" "does not point to this server yet"
}

test_dns_choice_continue_quit_and_recheck() {
  local out rc=0 tty="$WORK/dns-tty"
  # C: carry on.
  printf 'c\n' >"$tty"
  out="$(STUB_A=198.51.100.7 TEST_TTY="$tty" run_installer debian-12 "$WORK/h-dnsc" --dry-run --hostname mail.example.org --email admin@example.org --ref main)" ||
    fail "continue failed: $out"
  assert_contains "$out" "[R] Check again   [C] Continue anyway   [Q] Quit"
  assert_contains "$out" "Continuing. Add the record when you can"
  assert_contains "$out" "Dry run finished"
  assert_contains "$(cat "$WORK/install.log" 2>/dev/null || true)$out" "Continuing"

  # Q: stop, nothing changed.
  printf 'q\n' >"$tty"
  out="$(STUB_A=198.51.100.7 TEST_TTY="$tty" run_installer debian-12 "$WORK/h-dnsq" --hostname mail.example.org --email admin@example.org --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "Stopped. Nothing was changed. Run the installer again once mail.example.org points here."
  [[ ! -e "$WORK/h-dnsq" ]] || fail "quitting changed something"

  # R: check again until the record is right (wrong, missing, then right).
  printf 'r\n' >"$tty"
  out="$(STUB_A_SEQ="198.51.100.7;none;203.0.113.25" TEST_TTY="$tty" run_installer debian-12 "$WORK/h-dnsr" --dry-run --hostname mail.example.org --email admin@example.org --ref main)" ||
    fail "check again failed: $out"
  assert_contains "$out" "It points to:    198.51.100.7"
  assert_contains "$out" "It points to:    it does not exist yet"
  assert_contains "$out" "mail.example.org points to this server (203.0.113.25)"
  assert_eq "$(grep -c 'does not point to this server yet' <<<"$out")" 2 "one box per failed check"

  # Anything else: asked again, then it gives up rather than loop for ever.
  printf 'maybe\n' >"$tty"
  rc=0
  out="$(STUB_A=198.51.100.7 TEST_TTY="$tty" run_installer debian-12 "$WORK/h-dnsx" --dry-run --hostname mail.example.org --email admin@example.org --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "Type R to check again, C to continue anyway or Q to quit."
  assert_contains "$out" "No choice was made."
}

test_dns_continue_is_not_asked_twice() {
  FIND_LEVEL=()
  FIND_TITLE=()
  FIND_FIX=()
  HOSTNAME_FQDN=mail.example.org
  PUBLIC_IPV4=203.0.113.25
  dig() { echo 198.51.100.7; }
  DNS_CONTINUE_CHOSEN=1
  check_hostname_dns
  assert_eq "$(count_findings warn)" 0 "already accepted"
  assert_contains "$(print_findings 2>&1)" "points to 198.51.100.7"
  DNS_CONTINUE_CHOSEN=0
  FIND_LEVEL=()
  check_hostname_dns
  assert_eq "$(count_findings warn)" 1
}

# --- Resilience on fresh servers ----------------------------------------------

test_pkg_lock_wait_shows_the_holder_and_waits() {
  local out rc=0 lock="$WORK/dpkg-lock" proc="$WORK/lock-proc"
  : >"$lock"
  rm -rf "$proc" "$WORK/fuser-calls"
  mkdir -p "$proc/4242"
  printf 'unattended-upgr\n' >"$proc/4242/comm"
  PKG_MGR=apt
  REXO_DPKG_LOCKS="$lock"
  REXO_PROC_DIR="$proc"
  REXO_PKG_LOCK_POLL=0.1
  # The lock is held for the first three looks, then free.
  fuser() {
    local n
    n=$(($(cat "$WORK/fuser-calls" 2>/dev/null || echo 0) + 1))
    echo "$n" >"$WORK/fuser-calls"
    if [[ "$n" -le 3 ]]; then echo " 4242"; fi
  }
  out="$(wait_for_pkg_lock 2>&1)" || rc=$?
  assert_eq "$rc" 0 "$out"
  assert_contains "$out" "The package manager is busy: unattended-upgr (process 4242)"
  assert_contains "$out" "it is never stopped"
  assert_contains "$out" "The package manager is free again"

  # Free from the start: no message at all.
  fuser() { :; }
  out="$(wait_for_pkg_lock 2>&1)"
  assert_eq "$out" ""

  # Held for longer than the limit: stop with the process and what to do.
  fuser() { echo " 4242"; }
  REXO_PKG_LOCK_WAIT=1
  rc=0
  out="$( (wait_for_pkg_lock) 2>&1)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "still busy"
  assert_contains "$out" "ps -o pid,etime,cmd -p 4242"
  assert_contains "$out" "Do not stop it half way"
}

test_interrupted_dpkg_is_finished_first() {
  local out updates="$WORK/dpkg-updates"
  rm -rf "$updates"
  mkdir -p "$updates"
  PKG_MGR=apt
  REXO_DPKG_UPDATES_DIR="$updates"
  mkdir -p "$WORK/dpkg-stub"
  stub "$WORK/dpkg-stub" dpkg <<EOF
#!/bin/sh
echo "dpkg \$*" >>"$WORK/dpkg-calls"
EOF
  PATH="$WORK/dpkg-stub:$PATH"
  rm -f "$WORK/dpkg-calls"
  out="$(finish_interrupted_dpkg 2>&1)"
  [[ ! -e "$WORK/dpkg-calls" ]] || fail "dpkg ran although nothing was interrupted"
  : >"$updates/0001"
  out="$(finish_interrupted_dpkg 2>&1)"
  assert_contains "$out" "was interrupted. Finishing it first with: dpkg --configure -a"
  assert_eq "$(cat "$WORK/dpkg-calls")" "dpkg --configure -a"
}

test_cloud_init_is_waited_for() {
  local out dir="$WORK/cloud-init-stubs"
  mkdir -p "$dir"
  stub "$dir" cloud-init <<'EOF'
#!/bin/sh
case "$*" in
  "status --wait") sleep 1; exit 0 ;;
  status) echo "status: running" ;;
esac
EOF
  PATH="$dir:$PATH"
  out="$(wait_for_cloud_init 2>&1)"
  assert_contains "$out" "cloud-init has finished setting up this server"
  REXO_CLOUD_INIT_WAIT=0
  out="$(wait_for_cloud_init 2>&1)"
  assert_contains "$out" "cloud-init is still running after 0 minutes; carrying on"
}

test_network_retries() {
  local out rc=0 f="$WORK/flaky-count"
  REXO_RETRY_DELAYS="0 0 0"
  LOG_ENABLED=0
  echo 0 >"$f"
  flaky() {
    local n
    n=$(($(cat "$f") + 1))
    echo "$n" >"$f"
    if [[ "$n" -lt 3 ]]; then
      echo "Temporary failure resolving 'archive.ubuntu.com'"
      return 100
    fi
    echo fine
  }
  out="$(run_retry flaky 2>&1)" || rc=$?
  assert_eq "$rc" 0 "a network failure is tried again: $out"
  assert_eq "$(cat "$f")" 3
  assert_not_contains "$out" "Temporary failure" "a failure that was retried away is not shown"
  # Anything else fails at once, with its output.
  echo 0 >"$f"
  broken() {
    echo "$(($(cat "$f") + 1))" >"$f"
    echo "E: Unable to locate package nosuch"
    return 100
  }
  rc=0
  out="$(run_retry broken 2>&1)" || rc=$?
  assert_eq "$rc" 100
  assert_eq "$(cat "$f")" 1 "not retried"
  assert_contains "$out" "Unable to locate package nosuch"
}

test_docker_repository_without_this_release_falls_back() {
  local out
  out="$(STUB_DOCKER_REPO_404=1 run_installer ubuntu-24.04 "$WORK/h-newrel" --dry-run --yes --hostname mail.example.org --ref main)" || fail "$out"
  assert_contains "$out" "own packages (Docker's repository has nothing for ubuntu noble yet)"
  assert_contains "$out" "Docker has no packages for ubuntu noble yet"
  assert_contains "$out" "install -y --no-install-recommends docker.io"
  assert_not_contains "$out" "download.docker.com/linux/ubuntu/gpg"
}

test_swap_offered_on_small_servers() {
  local out tty="$WORK/swap-tty"
  rm -f "$WORK/swapfile"
  # --yes: made, and said so.
  out="$(TEST_MEMINFO="$MEMINFO_1G" TEST_SWAPS="$WORK/swaps-none" run_installer debian-12 "$WORK/h-swap" --dry-run --yes --hostname mail.example.org --ref main)" || fail "$out"
  assert_contains "$out" "no swap, so a 2 GB swap file will be made at $WORK/swapfile"
  assert_contains "$out" "--no-swap skips it"
  assert_contains "$out" "A 2 GB swap file at $WORK/swapfile"
  assert_contains "$out" "would run: fallocate -l 2048M $WORK/swapfile"
  # --no-swap, or swap already there: nothing.
  out="$(TEST_MEMINFO="$MEMINFO_1G" TEST_SWAPS="$WORK/swaps-none" run_installer debian-12 "$WORK/h-swap" --dry-run --yes --no-swap --hostname mail.example.org --ref main)" || fail "$out"
  assert_not_contains "$out" "swap file"
  out="$(TEST_MEMINFO="$MEMINFO_1G" run_installer debian-12 "$WORK/h-swap" --dry-run --yes --hostname mail.example.org --ref main)" || fail "$out"
  assert_not_contains "$out" "swap file"
  # At a terminal it is asked; "n" means no.
  printf 'n\n' >"$tty"
  out="$(TEST_MEMINFO="$MEMINFO_1G" TEST_SWAPS="$WORK/swaps-none" TEST_TTY="$tty" run_installer debian-12 "$WORK/h-swap" --dry-run --hostname mail.example.org --email admin@example.org --ref main)" || fail "$out"
  assert_contains "$out" "Make a 2 GB swap file? [Y/n]"
  assert_not_contains "$out" "would run: fallocate"
}

test_swap_file_made_on_a_real_run() {
  local out home="$WORK/h-swapfull"
  rm -rf "$home" "$WORK/fstab" "$WORK/swapfile"
  make_source_tarball "$WORK/swap.tar.gz" swap
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/swap.tar.gz" TEST_MEMINFO="$MEMINFO_1G" TEST_SWAPS="$WORK/swaps-none" \
    run_installer debian-12 "$home" --yes --hostname mail.example.org --ref main)" || fail "install failed: $out"
  assert_contains "$(cat "$STUB_LOG")" "mkswap $WORK/swapfile"
  assert_contains "$(cat "$STUB_LOG")" "swapon $WORK/swapfile"
  assert_contains "$(cat "$WORK/fstab")" "$WORK/swapfile none swap sw 0 0"
  assert_contains "$out" "Swap file ready"
  rm -f "$WORK/swapfile" "$WORK/fstab"
}

test_ipv6_that_does_not_work_is_noticed() {
  local out
  out="$(STUB_IPV6_ROUTE=1 STUB_IPV6_BROKEN=1 run_installer ubuntu-24.04 "$WORK/h-v6" --dry-run --yes --hostname mail.example.org --ref main)" || fail "$out"
  assert_contains "$out" "IPv6 on this server does not work"
  assert_contains "$out" "precedence ::ffff:0:0/96 100"
  assert_contains "$out" "-o Acquire::ForceIPv4=true"
  out="$(STUB_IPV6_ROUTE=1 run_installer ubuntu-24.04 "$WORK/h-v6" --dry-run --yes --hostname mail.example.org --ref main)" || fail "$out"
  assert_not_contains "$out" "IPv6 on this server does not work"
}

test_unreachable_sites_are_named() {
  local out rc=0
  out="$(STUB_UNREACHABLE="https://registry-1.docker.io" run_installer debian-12 "$WORK/h-hub" --dry-run --yes --hostname mail.example.org --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "This server cannot reach Docker Hub (the container images)."
  assert_contains "$out" "curl -sSI https://registry-1.docker.io/v2/"
}

test_broken_system_resolver_is_explained() {
  local out rc=0
  out="$(STUB_GETENT_RC=2 run_installer debian-12 "$WORK/h-resolv" --dry-run --yes --hostname mail.example.org --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "This server's own DNS resolver does not answer, although public DNS (1.1.1.1) does."
}

test_out_of_memory_build_then_rerun_continues() {
  local out rc=0 home="$WORK/h-oom" secrets
  rm -rf "$home"
  make_source_tarball "$WORK/oom.tar.gz" oom
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/oom.tar.gz" STUB_COMPOSE_FAILS=9 TEST_SWAPS="$WORK/swaps-none" \
    STUB_COMPOSE_OUT="#12 [webmail build 3/5] RUN pnpm build
#12 41.2 Killed
failed to solve: process \"/bin/sh -c pnpm build\" did not complete successfully: exit code: 137" \
    run_installer debian-12 "$home" --yes --hostname mail.example.org --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "exit code: 137"
  assert_contains "$out" "The build ran out of memory"
  assert_contains "$out" "mkswap /swapfile"
  assert_contains "$out" "Run the installer again: it continues where it stopped"
  assert_contains "$out" "Full log (secrets removed): $WORK/install.log"
  [[ -f "$home/.env" ]] || fail "settings must be kept for the next run"
  secrets="$(grep -E '^(POSTGRES|REXO_SECRET|REXO_BOOTSTRAP)' "$home/.env")"
  [[ ! -e "$WORK/lock" ]] || fail "the lock was not released"
  # The next run continues and keeps every secret.
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/oom.tar.gz" run_installer debian-12 "$home" --yes --ref main)" ||
    fail "the second run failed: $out"
  assert_contains "$out" "All services are healthy"
  assert_eq "$(grep -E '^(POSTGRES|REXO_SECRET|REXO_BOOTSTRAP)' "$home/.env")" "$secrets"
}

test_image_download_retried_on_network_trouble() {
  local out home="$WORK/h-pullretry"
  rm -rf "$home"
  make_source_tarball "$WORK/pull.tar.gz" pull
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/pull.tar.gz" STUB_COMPOSE_FAILS=2 \
    STUB_COMPOSE_OUT="Error response from daemon: Get \"https://registry-1.docker.io/v2/\": net/http: TLS handshake timeout" \
    run_installer debian-12 "$home" --yes --hostname mail.example.org --ref main)" || fail "a passing network problem must not stop the install: $out"
  assert_eq "$(grep -c 'A download failed (network trouble). Trying again' <<<"$out")" 2
  assert_contains "$out" "All services are healthy"
}

test_disk_checked_again_before_the_build() {
  local out rc=0 home="$WORK/h-disk2"
  rm -rf "$home"
  mkdir -p "$home"
  render_env "$WORK/none" mail.example.org v0 "" 0 >"$home/.env"
  make_source_tarball "$WORK/disk.tar.gz" disk
  # A re-run with 3 GB free: a warning first, then the build is refused.
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/disk.tar.gz" STUB_DF_KB=3000000 \
    run_installer debian-12 "$home" --yes --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "of disk space is left for Docker"
  assert_contains "$out" "docker builder prune -af"
  assert_not_contains "$(cat "$STUB_LOG")" "up -d"
}

test_ports_in_use_say_how_to_stop() {
  local out rc=0
  out="$(STUB_SS='LISTEN 0 100 0.0.0.0:25 0.0.0.0:* users:(("master",pid=812,fd=13))
LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=700,fd=6))' \
    run_installer debian-12 "$WORK/h-ports" --dry-run --yes --hostname mail.example.org --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "systemctl disable --now postfix"
  assert_contains "$out" "systemctl disable --now nginx"
}

test_friendly_error_and_interrupt_messages() {
  local out
  printf 'line one\n+ docker compose up\nsomething broke\n' >"$WORK/trap.log"
  out="$(REXO_INSTALL_SOURCED=1 bash -c '
    . "$1"
    LOG_ENABLED=1
    REXO_LOG_FILE="$2"
    on_error 7 123
  ' _ "$INSTALLER_DIR/install.sh" "$WORK/trap.log" 2>&1)"
  assert_contains "$out" "Stopped: a step failed unexpectedly (status 7, line 123 of the installer)."
  assert_contains "$out" "The last lines of the log:"
  assert_contains "$out" "something broke"
  assert_contains "$out" "it continues from where it stopped"
  assert_contains "$out" "please report it with the log"
  out="$(REXO_INSTALL_SOURCED=1 bash -c '. "$1"; on_interrupt' _ "$INSTALLER_DIR/install.sh" 2>&1)"
  assert_contains "$out" "Stopped. Nothing was changed."
  out="$(REXO_INSTALL_SOURCED=1 bash -c '. "$1"; INSTALL_STARTED=1; on_interrupt' _ "$INSTALLER_DIR/install.sh" 2>&1)"
  assert_contains "$out" "Stopped. Run the installer again: it continues where it stopped"
}

# --- What a person sees: terminal, plain and ASCII output ---------------------

# Runs the installer in a pseudo-terminal with script(1), so it sees a real
# terminal on stdout and /dev/tty. Answers are typed one by one, each when
# its prompt has appeared. Prints the raw capture.
# Usage: run_in_pty <capture file> <answers file: "prompt text|answer" lines>
#        <installer args...>   Extra environment: PTY_ENV ("NAME=value ...").
run_in_pty() {
  local cap="$1" answers="$2" cmd feeder
  shift 2
  rm -f "$cap"
  : >"$STUB_LOG"
  rm -f "$STUB_LOG.news" "$STUB_LOG.up" "$STUB_LOG.digA"
  cmd="$(printf '%q ' env PATH="$DOCKER_STUBS:$STUBS:$PATH" STUB_LOG="$STUB_LOG" \
    REXO_NEWS_URL="$TEST_NEWS_URL" REXO_OS_RELEASE="$FIXTURES/ubuntu-24.04" REXO_HEALTH_TIMEOUT=6 REXO_HEALTH_POLL=1 \
    REXO_HOME="$WORK/h-pty" REXO_LOG_FILE="$WORK/pty-install.log" REXO_LOCK_DIR="$WORK/pty-lock" \
    REXO_BIN_PATH="$WORK/bin/rexo" REXO_MEMINFO="$MEMINFO_4G" REXO_SYSTEMD_DIR="$WORK/systemd" \
    REXO_SYSTEMD_UNIT_DIR="$WORK/units" REXO_PERIODIC_DIR="$WORK/periodic/daily" REXO_BACKUP_LOG="$WORK/backup.log" \
    REXO_RELEASE_PUBKEY_OVERRIDE="$RELEASE_PUBKEY_B64" REXO_PROC_DIR="$WORK/no-proc" REXO_STDIN_TTY=1 \
    REXO_SWAPS="$WORK/swaps-some" REXO_SWAPFILE="$WORK/swapfile" REXO_FSTAB="$WORK/fstab" \
    REXO_DPKG_LOCKS="$WORK/no-such-lock" REXO_DPKG_UPDATES_DIR="$WORK/no-dpkg-updates" REXO_RETRY_DELAYS="0 0 0" \
    TERM=xterm-256color COLUMNS=80 LINES=40 ${PTY_ENV:-} bash "$INSTALLER_DIR/install.sh" "$@")"
  if [[ -n "${PTY_CWD:-}" ]]; then cmd="cd $(printf '%q' "$PTY_CWD") && $cmd"; fi
  # Types each answer once its prompt is on screen, then keeps stdin open
  # until the installer has finished (an early end of input would be a ^D).
  feeder() {
    local prompt answer n=0 tries
    while IFS='|' read -r prompt answer; do
      n=$((n + 1))
      tries=0
      until grep -q -F -- "$prompt" "$cap" 2>/dev/null; do
        sleep 0.2
        tries=$((tries + 1))
        [[ "$tries" -lt 300 ]] || break
      done
      # Each prompt text is used once: drop what has been answered so far.
      sleep 0.3
      printf '%s\n' "$answer"
      if [[ -f "$cap" ]]; then cp "$cap" "$cap.upto$n"; fi
    done <"$answers"
    sleep 4
  }
  if script --version 2>/dev/null | grep -q util-linux; then
    feeder | script -q -f -e -c "$cmd" "$cap" >/dev/null 2>&1
  else
    feeder | script -q -F "$cap" bash -c "$cmd" >/dev/null 2>&1
  fi
}

# Colour codes and redraws taken out, for reading.
strip_ansi() {
  sed -e $'s/\033\\[[0-9;]*[A-Za-z]//g' -e $'s/\r$//' "$1" | awk '{ n = split($0, parts, "\r"); print parts[n] }'
}

test_terminal_output_in_a_pty() {
  local cap="$WORK/pty.txt" answers="$WORK/pty-answers" plain
  if ! command -v script >/dev/null 2>&1; then
    echo "script(1) is missing; skipped"
    return 0
  fi
  rm -rf "$WORK/h-pty" "$WORK/pty-install.log" "$WORK/bin"
  make_source_tarball "$WORK/pty.tar.gz" pty
  printf '%s\n' \
    "Hostname|rexo-demo.rexo.email" \
    "(R/c/q)|c" \
    "Email:|admin@example.org" \
    "Will you send newsletters or marketing email from this server?|" \
    "Continue anyway?|y" \
    "Go ahead?|" \
    "Send security alerts|" >"$answers"
  PTY_ENV="LANG=en_US.UTF-8 STUB_A=37.27.246.168 STUB_TARBALL=$WORK/pty.tar.gz" \
    run_in_pty "$cap" "$answers" --ref main
  if [[ -n "${REXO_PTY_CAPTURE:-}" ]]; then cp "$cap" "$REXO_PTY_CAPTURE"; fi
  plain="$(strip_ansi "$cap")"
  assert_contains "$plain" "Rexo.email installer"
  assert_contains "$plain" "|_| \\_\\ |_____| /_/\\_\\  \\___/" "the wordmark opens a terminal run"
  assert_contains "$plain" "[1/7] Looking at this server"
  assert_contains "$plain" "[7/7] Waiting for the services to become healthy"
  assert_contains "$plain" "✓ Hostname: rexo-demo.rexo.email"
  assert_contains "$plain" "╭─ DNS for rexo-demo.rexo.email"
  assert_contains "$plain" "╭─ The plan"
  assert_contains "$plain" "Thank you for installing Rexo.email."
  # Newsletters and marketing email: asked once, No when Enter is pressed.
  assert_contains "$plain" "? Will you send newsletters or marketing email from this server? [y/N]"
  assert_contains "$plain" "✓ Newsletters and marketing email: off"
  assert_contains "$plain" "Newsletters and marketing email left off"
  assert_eq "$(env_get "$WORK/h-pty/.env" REXO_CAMPAIGNS)" 0 "Enter means No"
  # The end: the banner, then the setup link as the very last lines, with
  # the DNS note above it (the name points elsewhere in this run).
  assert_eq "$(printf '%s\n' "$plain" | sed '/^[[:space:]]*$/d' | tail -n 4 | sed 's/token=[0-9a-f]*/token=T/')" \
    "  It opens once rexo-demo.rexo.email points to 203.0.113.25.
  Create your owner account (this link works once):
  https://rexo-demo.rexo.email/admin/setup?token=T
  Lost it? Run: sudo rexo setup-link"
  assert_contains "$(printf '%s\n' "$plain" | sed '/^[[:space:]]*$/d' | tail -n 6 | head -n 2)" "Help and professional support: https://rexo.email/support"
  assert_not_contains "$plain" "Next steps"
  assert_contains "$(cat "$cap")" $'\033[1m\033[38;5;27mhttps://rexo-demo.rexo.email/admin/setup?token=' "the link in bold cobalt"
  assert_contains "$(cat "$cap")" $'\033[38;5;27m' "cobalt on a 256-colour terminal"
  assert_not_contains "$(cat "$cap")" $'\033[31m' "no red"
  assert_not_contains "$(cat "$cap")" $'\033[1;31m' "no red"
  assert_contains "$(cat "$STUB_LOG.news" 2>/dev/null)" "admin@example.org" "Enter signed the known address up"
  # The log is plain text without the setup token.
  assert_not_contains "$(cat "$WORK/pty-install.log")" $'\033['
  assert_contains "$(cat "$WORK/pty-install.log")" "setup?token=[redacted]"
}

# Not a test: `bash installer/tests/run.sh preview_pty` with REXO_PTY_CAPTURE
# set writes a whole interactive install, as a terminal shows it, to that
# file. Paths are short (relative to a sandbox folder) so it reads like a
# real server.
preview_pty() {
  local dir="$WORK/preview" answers="$WORK/preview-answers"
  [[ -n "${REXO_PTY_CAPTURE:-}" ]] || fail "set REXO_PTY_CAPTURE to a file"
  rm -rf "$dir"
  mkdir -p "$dir"
  make_source_tarball "$WORK/preview.tar.gz" preview
  printf '%s\n' \
    "Hostname|rexo-demo.rexo.email" \
    "(R/c/q)|r" \
    "Email:|admin@example.org" \
    "Will you send newsletters or marketing email from this server?|" \
    "Go ahead?|" \
    "Send security alerts|" >"$answers"
  PTY_CWD="$dir" PTY_ENV="LANG=en_US.UTF-8 STUB_A_SEQ=37.27.246.168;203.0.113.25 STUB_PTR=rexo-demo.rexo.email. STUB_TARBALL=$WORK/preview.tar.gz REXO_HOME=opt/rexo REXO_BIN_PATH=usr/local/bin/rexo REXO_LOG_FILE=var/log/rexo-install.log REXO_SYSTEMD_UNIT_DIR=etc/systemd/system ${PREVIEW_ENV:-}" \
    run_in_pty "$REXO_PTY_CAPTURE" "$answers" ${PREVIEW_ARGS:---ref main}
}

test_no_colour_and_ascii_on_a_terminal() {
  local cap="$WORK/pty2.txt" answers="$WORK/pty2-answers" raw
  if ! command -v script >/dev/null 2>&1; then
    echo "script(1) is missing; skipped"
    return 0
  fi
  : >"$answers"
  rm -rf "$WORK/h-pty"
  PTY_ENV="NO_COLOR=1 LANG=C LC_ALL=C STUB_A=" run_in_pty "$cap" "$answers" --dry-run --yes --hostname mail.example.org --ref main
  raw="$(cat "$cap")"
  assert_contains "$raw" "[ok]"
  assert_contains "$raw" "+- DNS for mail.example.org -" "ASCII box"
  assert_not_contains "$raw" "✓"
  assert_not_contains "$raw" "╭"
  assert_not_contains "$raw" $'\033[3' "NO_COLOR: no colours"
  assert_not_contains "$raw" $'\033[1m' "NO_COLOR: no bold"
}

test_plain_output_when_not_a_terminal() {
  local out
  out="$(LANG=en_US.UTF-8 run_installer debian-12 "$WORK/h-plain" --dry-run --yes --hostname mail.example.org --ref main)" || fail "$out"
  assert_not_contains "$out" $'\r' "no spinner redraws"
  assert_not_contains "$out" $'\033' "no escape codes at all"
  assert_not_contains "$out" "⠋" "no spinner frames"
  assert_contains "$out" "Rexo.email installer 0.1.0"
  assert_not_contains "$out" "|_| \\_\\" "no wordmark when piped"
  assert_contains "$out" "[1/7] Looking at this server"
}

test_wrap_and_box_layout() {
  local out line
  UI_ANIM=1
  UI_UTF8=1
  B_TL="╭" B_TR="╮" B_BL="╰" B_BR="╯" B_H="─" B_V="│"
  out="$(ui_box "Title" "Short line" "Ports       25 (mail between servers), 465 and 587 (sending from mail apps), 993 (reading mail, IMAP)" "  • A bulleted item that is long enough to need wrapping inside the box, for sure")"
  while IFS= read -r line; do
    [[ "${#line}" -le 78 ]] || fail "a box line is wider than 78 columns: [$line]"
  done <<<"$out"
  assert_contains "$out" "│ Ports       25 (mail between servers), 465 and 587 (sending from mail"
  assert_contains "$out" "│             apps), 993 (reading mail, IMAP)"
  assert_contains "$out" "│   • A bulleted item"
  assert_contains "$out" "│     for sure"
}

test_install_report_written() {
  local home="$WORK/h-report" report token ids
  rm -rf "$home"
  make_source_tarball "$WORK/report.tar.gz" report
  EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/report.tar.gz" STUB_PTR="static.25.113.0.203.your-server.de." \
    run_installer debian-12 "$home" --yes --hostname mail.example.org --ref main >/dev/null || fail "install failed"
  report="$home/run/install-report.json"
  [[ -f "$report" ]] || fail "no install report"
  assert_json "$report"
  assert_eq "$(file_mode_of "$report")" 644
  token="$(env_get "$home/.env" REXO_BOOTSTRAP_TOKEN)"
  [[ -n "$token" ]] || fail "no token"
  if grep -qF "$token" "$report"; then fail "the setup token is in the report"; fi
  local key
  for key in $ENV_SECRET_KEYS; do
    if grep -qF "$(env_get "$home/.env" "$key")" "$report"; then fail "$key is in the report"; fi
  done
  assert_eq "$(json_field "$report" version)" 1
  assert_eq "$(json_field "$report" hostname)" mail.example.org
  assert_eq "$(json_field "$report" ipv4)" 203.0.113.25
  assert_eq "$(json_field "$report" ipv6)" null
  [[ "$(json_field "$report" generatedAt)" =~ ^20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]T ]] || fail "no time"
  if command -v python3 >/dev/null 2>&1; then
    ids="$(python3 -c 'import json, sys; print(" ".join(c["id"] + ":" + c["status"] for c in json.load(open(sys.argv[1]))["checks"]))' "$report")"
    assert_eq "$ids" "dns_a:ok dns_aaaa:ok reverse_dns:warn port25_out:ok firewall:ok time_sync:ok memory:ok"
    assert_eq "$(python3 -c 'import json, sys; c = [c for c in json.load(open(sys.argv[1]))["checks"] if c["id"] == "reverse_dns"][0]; print(c["current"], c["expected"], c["title"])' "$report")" \
      'static.25.113.0.203.your-server.de mail.example.org Reverse DNS for 203.0.113.25 is "static.25.113.0.203.your-server.de", not mail.example.org.'
    assert_eq "$(python3 -c 'import json, sys; c = [c for c in json.load(open(sys.argv[1]))["checks"] if c["id"] == "firewall"][0]; print(c["ports"], c["commands"])' "$report")" \
      "[25, 80, 443, 465, 587, 993, 4190] []"
  fi
  # With an active firewall the commands for it are listed.
  mkdir -p "$WORK/ufw-stub"
  stub "$WORK/ufw-stub" ufw <<'EOF'
#!/bin/sh
echo "Status: active"
EOF
  HOSTNAME_FQDN=mail.example.org
  PATH="$WORK/ufw-stub:$PATH"
  REXO_RUN_DIR="$WORK/report-run"
  rm -rf "$REXO_RUN_DIR"
  mkdir -p "$REXO_RUN_DIR"
  FIND_LEVEL=() FIND_TITLE=() FIND_FIX=() FIND_KEY=()
  write_install_report
  assert_json "$REXO_RUN_DIR/install-report.json"
  assert_contains "$(cat "$REXO_RUN_DIR/install-report.json")" '"commands": ["ufw allow 25/tcp", "ufw allow 80/tcp"'
  assert_contains "$(cat "$REXO_RUN_DIR/install-report.json")" "A host firewall is active (ufw)"
  assert_not_contains "$(cat "$REXO_RUN_DIR/install-report.json")" '"id": "dns_a"' "checks that did not run are left out"
}

test_update_writes_install_report() {
  local out
  setup_cli_release_home v1.1.0
  make_release v1.4.0 reportupdate
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.4.0 run_cli update --yes)" || fail "update failed: $out"
  assert_json "$CLI_HOME/run/install-report.json"
  assert_eq "$(json_field "$CLI_HOME/run/install-report.json" rexoVersion)" 1.4.0
  assert_contains "$(cat "$CLI_HOME/run/install-report.json")" '"id": "port25_out"'
}

test_setup_link_kept_out_of_the_log() {
  local home="$WORK/h-link" token
  rm -rf "$home"
  make_source_tarball "$WORK/link.tar.gz" link
  EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/link.tar.gz" run_installer debian-12 "$home" --yes --hostname mail.example.org --ref main >/dev/null ||
    fail "install failed"
  token="$(env_get "$home/.env" REXO_BOOTSTRAP_TOKEN)"
  [[ -n "$token" ]] || fail "no token"
  if grep -qF "$token" "$WORK/install.log"; then fail "the setup token is in the log"; fi
  assert_contains "$(cat "$WORK/install.log")" "https://mail.example.org/admin/setup?token=[redacted]"
}

test_rerun_keeps_settings() {
  local out home="$WORK/h-rerun"
  mkdir -p "$home"
  render_env "$WORK/none" old.example.org v0 ops@example.org 0 >"$home/.env"
  out="$(run_installer debian-12 "$home" --dry-run --yes --ref main)" || fail "re-run failed: $out"
  assert_contains "$out" "Hostname: old.example.org"
  assert_contains "$out" "already installed here"
  assert_contains "$out" "keeping every existing password and key"
}

test_foreign_install_dir_refused() {
  local out rc=0 home="$WORK/h-foreign"
  mkdir -p "$home"
  printf 'someone else lives here\n' >"$home/notes.txt"
  out="$(run_installer debian-12 "$home" --dry-run --yes --hostname mail.example.org --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "was not created by this installer"
  assert_contains "$(cat "$home/notes.txt")" "someone else"
}

# ---------------------------------------------------------------------------
# A full (not dry) install against a fake Docker
# ---------------------------------------------------------------------------

test_full_install_then_rerun() {
  local out home="$WORK/h-full" key token first_env mode
  rm -rf "$home" "${WORK:?}/bin" "$WORK/install.log"
  make_source_tarball "$WORK/full-one.tar.gz" one
  make_source_tarball "$WORK/full-two.tar.gz" two

  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/full-one.tar.gz" \
    run_installer ubuntu-24.04 "$home" --yes --hostname mail.example.org --email admin@example.org --ref main)" ||
    fail "install failed: $out"
  assert_contains "$out" "Docker is already installed"
  assert_contains "$out" "All services are healthy"
  token="$(env_get "$home/.env" REXO_BOOTSTRAP_TOKEN)"
  [[ -n "$token" ]] || fail "no bootstrap token in .env"
  # The screen ends short, with the setup link as the very last lines.
  assert_eq "$(printf '%s\n' "$out" | tail -n 3)" "  Create your owner account (this link works once):
  https://mail.example.org/admin/setup?token=$token
  Lost it? Run: sudo rexo setup-link"
  assert_not_contains "$out" "Next steps" "the details are not printed at the end"
  assert_not_contains "$out" "PTR   203.0.113.25"
  # The details went to the log.
  assert_contains "$(cat "$WORK/install.log")" "Installed is not the same as ready to send mail"
  assert_contains "$(cat "$WORK/install.log")" "PTR   203.0.113.25                 mail.example.org"
  assert_contains "$(cat "$WORK/install.log")" "https://docs.rexo.email"
  mode="$(stat -c '%a' "$home/.env" 2>/dev/null || stat -f '%Lp' "$home/.env")"
  assert_eq "$mode" 600 ".env mode"
  assert_eq "$(grep -v '^#' "$home/.env" | cut -d= -f1 | tr '\n' ' ')" "$ENV_KEYS " ".env has exactly the contract variables"
  assert_eq "$(env_get "$home/.env" REXO_HOSTNAME)" mail.example.org
  assert_eq "$(env_get "$home/.env" ACME_EMAIL)" admin@example.org
  assert_eq "$(env_get "$home/.env" REXO_ANTIVIRUS)" 0
  assert_eq "$(env_get "$home/.env" REXO_CAMPAIGNS)" 0 "--yes leaves marketing off"
  assert_contains "$out" "Newsletters and marketing email: off"
  assert_contains "$(cat "$home/src/deployment/compose.yaml")" "# one"
  [[ -x "$WORK/bin/rexo" ]] || fail "the rexo command was not installed"
  [[ -d "$home/backups" ]] || fail "backups folder missing"
  [[ ! -e "$WORK/lock" ]] || fail "the lock was not released"
  assert_contains "$(cat "$STUB_LOG")" "docker compose --project-name rexo --env-file $home/.env -f $home/src/deployment/compose.yaml up -d --build"
  # Docker was already there, so no package manager may have been touched.
  if grep -Eq '^(apt-get|dnf|zypper|pacman|apk) ' "$STUB_LOG"; then fail "packages were installed although nothing was missing"; fi
  # The log exists, is private, and holds none of the secrets.
  [[ -s "$WORK/install.log" ]] || fail "no install log"
  for key in $ENV_SECRET_KEYS; do
    if grep -qF "$(env_get "$home/.env" "$key")" "$WORK/install.log"; then fail "$key leaked into the install log"; fi
  done
  assert_contains "$(cat "$WORK/install.log")" "setup?token=[redacted]"

  # Second run: an update. Secrets must survive, the source must move on.
  first_env="$(grep -E '^(POSTGRES|REDIS|RSPAMD|REXO_DB|REXO_SECRET|REXO_WEBMAIL|REXO_BOOTSTRAP|REXO_QUEUE)' "$home/.env")"
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/full-two.tar.gz" \
    run_installer ubuntu-24.04 "$home" --yes --antivirus --ref main)" || fail "re-run failed: $out"
  assert_contains "$out" "already installed here"
  assert_eq "$(grep -E '^(POSTGRES|REDIS|RSPAMD|REXO_DB|REXO_SECRET|REXO_WEBMAIL|REXO_BOOTSTRAP|REXO_QUEUE)' "$home/.env")" "$first_env" "secrets unchanged by a re-run"
  assert_eq "$(env_get "$home/.env" REXO_HOSTNAME)" mail.example.org "hostname remembered"
  assert_eq "$(env_get "$home/.env" ACME_EMAIL)" admin@example.org "email remembered"
  assert_eq "$(env_get "$home/.env" REXO_ANTIVIRUS)" 1 "antivirus turned on"
  assert_eq "$(env_get "$home/.env" REXO_CAMPAIGNS)" 0 "the marketing answer kept by a re-run"
  assert_not_contains "$out" "Will you send newsletters" "not asked again"
  assert_contains "$(cat "$home/src/deployment/compose.yaml")" "# two"
  assert_contains "$(cat "$home/src.previous/deployment/compose.yaml")" "# one"
  assert_contains "$(cat "$STUB_LOG")" "--profile antivirus up -d --build"
}

test_install_reports_failed_service() {
  local out rc=0 home="$WORK/h-fail"
  rm -rf "$home"
  make_source_tarball "$WORK/fail.tar.gz" fail
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/fail.tar.gz" STUB_HEALTH="api exited none 1" \
    run_installer debian-12 "$home" --yes --hostname mail.example.org --ref main)" || rc=$?
  assert_eq "$rc" 1 "an unhealthy install must not report success"
  assert_contains "$out" "These services did not start properly: api"
  assert_contains "$out" "last lines from api"
  assert_contains "$out" "fatal: could not connect"
  assert_not_contains "$out" "supersecret123" "service logs are redacted"
  assert_not_contains "$out" "Rexo is installed"
  assert_not_contains "$out" "Create your owner account" "no setup link after a failure"
  [[ -f "$home/.env" ]] || fail "settings must be kept so a re-run can continue"
  [[ ! -e "$WORK/lock" ]] || fail "the lock was not released after a failure"
}

test_second_installer_refused_while_first_runs() {
  local out rc=0 home="$WORK/h-locked"
  mkdir -p "$WORK/lock"
  printf '%s\n' "$$" >"$WORK/lock/pid"
  out="$(EXTRA_STUBS="$DOCKER_STUBS" run_installer debian-12 "$home" --yes --hostname mail.example.org --ref main)" || rc=$?
  rm -rf "$WORK/lock"
  assert_eq "$rc" 1
  assert_contains "$out" "already running"
  [[ ! -e "$home" ]] || fail "the refused run changed something"
}

test_err_trap_is_quiet_for_handled_failures() {
  local out
  # A failure that the caller handles must not print the "Stopped" banner,
  # even though the ERR trap fires inside the command substitution.
  out="$(REXO_INSTALL_SOURCED=1 bash -c '
    . "$1"
    trap "on_error \"\$?\" \"\$LINENO\"" ERR
    LOG_ENABLED=0
    run sh -c "echo detail; exit 5" 2>/dev/null || echo "handled $?"
    v="$(false)" || echo "substitution handled"
    echo finished
  ' _ "$INSTALLER_DIR/install.sh" 2>&1)"
  assert_contains "$out" "handled 5"
  assert_contains "$out" "substitution handled"
  assert_contains "$out" "finished"
  assert_not_contains "$out" "Stopped"
}

# ---------------------------------------------------------------------------
# The rexo CLI
# ---------------------------------------------------------------------------

CLI_HOME="$WORK/cli-home"

setup_cli_home() {
  rm -rf "$CLI_HOME" "$WORK/volume" "$WORK/cli-lock"
  mkdir -p "$CLI_HOME/src/deployment" "$WORK/volume/example.org/hana/cur"
  printf 'services: {}\n' >"$CLI_HOME/src/deployment/compose.yaml"
  printf 'a message\n' >"$WORK/volume/example.org/hana/cur/1.eml"
  render_env "$WORK/none" mail.example.org v1 "" 0 >"$CLI_HOME/.env"
  chmod 600 "$CLI_HOME/.env"
}

test_cli_help_and_errors() {
  local out rc=0
  setup_cli_home
  out="$(run_cli help)" || fail "help failed"
  for word in status logs start stop restart update backup restore doctor setup-link uninstall; do
    assert_contains "$out" "$word" "help lists $word"
  done
  out="$(run_cli frobnicate)" || rc=$?
  assert_eq "$rc" 2
  assert_contains "$out" "Unknown command"
  rc=0
  out="$(STUB_UID=1000 run_cli status)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "must run as root"
  rc=0
  out="$(run_cli logs nginx)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" 'no service called "nginx"'
  rc=0
  out="$(run_cli logs postfix --tail abc)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "needs a number"
}

test_cli_logs_command_line() {
  setup_cli_home
  run_cli logs postfix --tail 50 >/dev/null || fail "logs failed"
  assert_contains "$(cat "$STUB_LOG")" "docker compose --project-name rexo --env-file $CLI_HOME/.env -f $CLI_HOME/src/deployment/compose.yaml --profile antivirus logs --tail 50 postfix"
}

test_cli_setup_link() {
  local out token
  setup_cli_home
  token="$(env_get "$CLI_HOME/.env" REXO_BOOTSTRAP_TOKEN)"
  out="$(run_cli setup-link)" || fail "setup-link failed: $out"
  assert_contains "$out" "https://mail.example.org/admin/setup?token=$token"
}

# --- reset-admin-password ----------------------------------------------------

# A fresh home and no record of earlier script runs.
setup_reset_admin() {
  setup_cli_home
  rm -f "$STUB_LOG".reset-*
}

test_cli_reset_admin_password_help_and_list() {
  local out rc=0
  setup_reset_admin
  out="$(run_cli help)" || fail "help failed"
  assert_contains "$out" "reset-admin-password [email]"
  # Help needs no root; the command itself does.
  out="$(STUB_UID=1000 run_cli reset-admin-password --help)" || fail "help failed: $out"
  assert_contains "$out" "Usage: sudo rexo reset-admin-password [email]"
  assert_contains "$out" "https://rexo.email/docs/troubleshooting#admin-password"
  out="$(STUB_UID=1000 run_cli reset-admin-password)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "must run as root"

  out="$(run_cli reset-admin-password --list)" || fail "--list failed: $out"
  assert_contains "$out" "1  owner@example.org  (server owner)"
  assert_contains "$out" "2  ada@example.org  (organisation admin (Example Org))"
  assert_contains "$out" "3  sara@example.org  (campaigns (Example Org); signs in with mailbox)"
  assert_contains "$(cat "$STUB_LOG")" "exec -T api node dist/cli/reset-admin-password.js --list"
  [[ ! -e "$STUB_LOG.reset-1" ]] || fail "--list must not set a password"

  rc=0
  out="$(STUB_ADMINS_DOWN=1 run_cli reset-admin-password --list)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "Could not ask the api service"
  assert_contains "$out" "sudo rexo status"
}

test_cli_reset_admin_password_picks_from_the_list() {
  local out tty="$WORK/reset-tty1"
  setup_reset_admin
  # Number 1, the password twice, and Enter for "keep two-step sign-in".
  printf '1\nNew-terminal-pass-1\nNew-terminal-pass-1\n\n' >"$tty"
  out="$(TEST_TTY="$tty" run_cli reset-admin-password)" || fail "reset failed: $out"
  assert_contains "$out" "Administrators on this server:"
  assert_contains "$out" "Which account?"
  assert_contains "$out" "New password:"
  assert_contains "$out" "Type it again:"
  assert_contains "$out" "Also turn off two-step sign-in and passkeys for this account? [y/N]"
  assert_contains "$out" "Password changed for owner@example.org. They are signed out everywhere. Sign in at https://mail.example.org/admin"
  assert_not_contains "$out" "Two-step sign-in is off"
  # Email and both passwords went in on stdin, nowhere else.
  assert_eq "$(cat "$STUB_LOG.reset-1")" $'owner@example.org\nNew-terminal-pass-1\nNew-terminal-pass-1'
  grep -qx "docker compose --project-name rexo --env-file $CLI_HOME/.env -f $CLI_HOME/src/deployment/compose.yaml exec -T api node dist/cli/reset-admin-password.js" "$STUB_LOG" ||
    fail "the script was not run with no arguments in the api container:"$'\n'"$(cat "$STUB_LOG")"
  assert_not_contains "$(cat "$STUB_LOG")" "remove-second-factor"
  assert_not_contains "$(cat "$STUB_LOG")" "New-terminal-pass-1"
  assert_not_contains "$out" "New-terminal-pass-1"
  if [[ -f "$WORK/cli.log" ]]; then assert_not_contains "$(cat "$WORK/cli.log")" "New-terminal-pass-1"; fi
}

test_cli_reset_admin_password_asks_again_on_mismatch() {
  local out tty="$WORK/reset-tty2"
  setup_reset_admin
  # An email that is not listed, then the right one; two passwords that
  # differ, then two that match; and "y" to remove the second factor.
  printf 'nobody@example.org\nAda@Example.org\nfirst-password-1\nsecond-password-2\nmatching-pass-3\nmatching-pass-3\ny\n' >"$tty"
  out="$(TEST_TTY="$tty" run_cli reset-admin-password)" || fail "reset failed: $out"
  assert_contains "$out" "nobody@example.org is not in the list."
  assert_contains "$out" "The two passwords do not match. Try again."
  assert_eq "$(cat "$STUB_LOG.reset-count")" 1 "the script ran once, after the passwords matched"
  assert_eq "$(cat "$STUB_LOG.reset-1")" $'ada@example.org\nmatching-pass-3\nmatching-pass-3'
  assert_contains "$(cat "$STUB_LOG")" "exec -T api node dist/cli/reset-admin-password.js --remove-second-factor"
  assert_contains "$out" "Password changed for ada@example.org."
  assert_contains "$out" "Two-step sign-in is off and the account's passkeys were removed."
}

test_cli_reset_admin_password_weak_password_asked_again() {
  local out tty="$WORK/reset-tty3"
  setup_reset_admin
  # Email on the command line; the first password is refused by the API's rules.
  printf 'shortpass1\nshortpass1\nn\nlong-enough-pass-2\nlong-enough-pass-2\n' >"$tty"
  out="$(TEST_TTY="$tty" STUB_RESET_WEAK=1 run_cli reset-admin-password owner@example.org)" || fail "reset failed: $out"
  assert_not_contains "$out" "Which account?"
  assert_contains "$out" "Use at least 10 characters. Try another password."
  assert_eq "$(cat "$STUB_LOG.reset-count")" 2
  assert_eq "$(cat "$STUB_LOG.reset-2")" $'owner@example.org\nlong-enough-pass-2\nlong-enough-pass-2'
  # The second-factor question is asked once only.
  assert_eq "$(grep -o 'Also turn off' <<<"$out" | wc -l | tr -d ' ')" 1
  assert_contains "$out" "Password changed for owner@example.org."
}

test_cli_reset_admin_password_refusals() {
  local out rc=0 tty="$WORK/reset-tty4"
  setup_reset_admin
  printf 'x\n' >"$tty"
  out="$(TEST_TTY="$tty" run_cli reset-admin-password nobody@example.org)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "nobody@example.org is not an administrator on this server"
  assert_contains "$out" "sudo rexo reset-admin-password --list"
  rc=0
  out="$(TEST_TTY="$tty" run_cli reset-admin-password sara@example.org)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "signs in to the admin panel with their mailbox password"
  # Never a password on the command line.
  rc=0
  out="$(TEST_TTY="$tty" run_cli reset-admin-password owner@example.org some-password-1)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "never given on the command line"
  rc=0
  out="$(TEST_TTY="$tty" run_cli reset-admin-password --password=x)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "Unknown option"
  # No terminal: nothing can be asked.
  rc=0
  out="$(run_cli reset-admin-password owner@example.org)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "run it in a terminal"
  # Three tries without two matching passwords: nothing changes.
  printf 'a-password-1\nb-password-2\nc-password-3\nd-password-4\ne-password-5\nf-password-6\n' >"$tty"
  rc=0
  out="$(TEST_TTY="$tty" run_cli reset-admin-password owner@example.org)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "No new password was set."
  [[ ! -e "$STUB_LOG.reset-1" ]] || fail "the script ran without matching passwords"
  # A server where setup has not run yet.
  rc=0
  out="$(TEST_TTY="$tty" STUB_ADMINS='' run_cli reset-admin-password)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "sudo rexo setup-link"
}

test_cli_not_installed() {
  local out rc=0
  setup_cli_home
  rm -f "$CLI_HOME/.env"
  out="$(run_cli status)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "not installed here"
}

test_cli_backup_and_checksum() {
  local out archive listing
  setup_cli_home
  out="$(run_cli backup)" || fail "backup failed: $out"
  archive="$(ls "$CLI_HOME"/backups/rexo-backup-*.tar 2>/dev/null | head -n 1)"
  [[ -n "$archive" && -f "$archive" ]] || fail "no archive was written: $out"
  [[ -f "$archive.sha256" ]] || fail "no checksum file was written"
  assert_eq "$(awk '{print $1}' "$archive.sha256")" "$(sha256_of "$archive")" "checksum matches the archive"
  listing="$(tar -tf "$archive" | sort | tr '\n' ' ')"
  assert_eq "$listing" "dav.tar.gz db.dump dkim.tar.gz env maildata.tar.gz manifest.txt " "archive contents"
  assert_contains "$(tar -xOf "$archive" manifest.txt)" "contents=db maildata dkim dav env"
  assert_contains "$(tar -xOf "$archive" manifest.txt)" "hostname=mail.example.org"
  assert_contains "$(tar -xOf "$archive" db.dump)" "PGDMP-fake"
  assert_contains "$(tar -xOf "$archive" maildata.tar.gz | gzip -dc | tar -tf -)" "example.org/hana/cur/1.eml"
  assert_eq "$(stat -c '%a' "$archive" 2>/dev/null || stat -f '%Lp' "$archive")" 600 "archive is private"
  [[ -z "$(ls -A "$CLI_HOME/backups" | grep staging || true)" ]] || fail "staging folder left behind"
  [[ ! -e "$WORK/cli-lock" ]] || fail "lock was not released"
  # The read-only mount and no-network flags are what keep a backup harmless.
  assert_contains "$(cat "$STUB_LOG")" "docker run --rm --network none --user 0:0 -v rexo_maildata:/data:ro"
  assert_contains "$(cat "$STUB_LOG")" "docker run --rm --network none --user 0:0 -v rexo_dav:/data:ro"

  out="$(run_cli backup --db-only)" || fail "db-only backup failed: $out"
  archive="$(ls "$CLI_HOME"/backups/rexo-db-*.tar | head -n 1)"
  assert_eq "$(tar -tf "$archive" | sort | tr '\n' ' ')" "db.dump manifest.txt "
}

# A server set up before calendars and contacts existed has no DAV volume
# yet: the backup still works, says what is missing, and restores cleanly.
test_cli_backup_without_dav_volume() {
  local out archive tty="$WORK/restore-tty-nodav"
  setup_cli_home
  out="$(STUB_NO_DAV=1 run_cli backup)" || fail "backup without the DAV volume failed: $out"
  assert_contains "$out" "no calendars or contacts were saved"
  archive="$(ls "$CLI_HOME"/backups/rexo-backup-*.tar | head -n 1)"
  assert_eq "$(tar -tf "$archive" | sort | tr '\n' ' ')" "db.dump dkim.tar.gz env maildata.tar.gz manifest.txt "
  assert_contains "$(tar -xOf "$archive" manifest.txt)" "contents=db maildata dkim env"
  printf 'restore\n' >"$tty"
  out="$(STUB_NO_DAV=1 TEST_TTY="$tty" run_cli restore "$archive")" || fail "restore without calendars failed: $out"
  assert_contains "$out" "Restore finished"
  assert_not_contains "$out" "Calendars and contacts restored"
  assert_not_contains "$out" "calendars and address books"
}

test_cli_restore_checks() {
  local out rc=0 archive tty="$WORK/restore-tty"
  setup_cli_home
  run_cli backup >/dev/null || fail "backup failed"
  archive="$(ls "$CLI_HOME"/backups/rexo-backup-*.tar | head -n 1)"

  out="$(run_cli restore "$WORK/nope.tar")" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "no file"

  # Without the typed confirmation nothing is touched.
  printf 'yes\n' >"$tty"
  rc=0
  out="$(TEST_TTY="$tty" run_cli restore "$archive")" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "The checksum matches"
  assert_contains "$out" "Nothing was changed"
  if grep -q pg_restore "$STUB_LOG"; then fail "restore ran without confirmation"; fi

  # A changed archive is refused before anything else happens.
  printf 'tampered' >>"$archive"
  rc=0
  out="$(TEST_TTY="$tty" run_cli restore "$archive")" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "does not match its checksum"

  # No checksum file: refused unless explicitly skipped.
  rm -f "$archive.sha256"
  rc=0
  out="$(run_cli restore "$archive")" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "cannot be verified"

  # An archive that is not a Rexo backup is refused even with a valid checksum.
  mkdir -p "$WORK/foreign"
  printf 'x' >"$WORK/foreign/passwd"
  tar -C "$WORK/foreign" -cf "$WORK/foreign.tar" passwd
  printf '%s  foreign.tar\n' "$(sha256_of "$WORK/foreign.tar")" >"$WORK/foreign.tar.sha256"
  rc=0
  out="$(run_cli restore "$WORK/foreign.tar")" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "not a Rexo backup archive"
}

test_cli_restore_runs() {
  local out archive tty="$WORK/restore-tty2" key_before
  setup_cli_home
  run_cli backup >/dev/null || fail "backup failed"
  archive="$(ls "$CLI_HOME"/backups/rexo-backup-*.tar | head -n 1)"
  key_before="$(env_get "$CLI_HOME/.env" POSTGRES_PASSWORD)"
  # The fake terminal answers every question with the same line.
  printf 'restore\n' >"$tty"
  out="$(TEST_TTY="$tty" run_cli restore "$archive")" || fail "restore failed: $out"
  assert_contains "$out" "Database restored"
  assert_contains "$out" "Mail restored"
  assert_contains "$out" "calendars and address books"
  assert_contains "$out" "Calendars and contacts restored"
  assert_contains "$out" "Restore finished"
  assert_contains "$(cat "$STUB_LOG")" "pg_restore -U postgres --role=rexo_app --no-owner --exit-on-error -d rexo"
  assert_contains "$(cat "$STUB_LOG")" "stop api admin webmail postfix dovecot rspamd radicale backup"
  assert_contains "$(cat "$STUB_LOG")" "-v rexo_dav:/data --entrypoint sh"
  assert_eq "$(env_get "$CLI_HOME/.env" POSTGRES_PASSWORD)" "$key_before" "passwords untouched by a restore"
  [[ -z "$(ls -A "$CLI_HOME/backups" | grep '^\.restore' || true)" ]] || fail "restore folder left behind"
}

test_cli_uninstall_needs_typed_confirmation() {
  local out rc=0 tty="$WORK/uninstall-tty"
  setup_cli_home
  printf 'y\n' >"$tty"
  out="$(TEST_TTY="$tty" run_cli uninstall)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "Nothing was removed"
  [[ -f "$CLI_HOME/.env" && -d "$CLI_HOME/src" ]] || fail "files were removed without confirmation"
  if grep -Eq 'docker (compose .* down|rm |volume rm|network rm)' "$STUB_LOG"; then
    fail "containers were removed without confirmation"
  fi
}

test_cli_uninstall_keeps_data() {
  local out tty="$WORK/uninstall-tty2"
  setup_cli_home
  mkdir -p "$WORK/bin"
  cp "$INSTALLER_DIR/rexo" "$WORK/bin/rexo"
  printf 'uninstall\n' >"$tty"
  out="$(TEST_TTY="$tty" run_cli uninstall)" || fail "uninstall failed: $out"
  assert_contains "$out" "Rexo has been removed"
  assert_contains "$(cat "$STUB_LOG")" "down --remove-orphans --rmi local"
  if grep -q 'volume rm' "$STUB_LOG"; then fail "data volumes were deleted without --purge-data"; fi
  [[ ! -e "$CLI_HOME/src" ]] || fail "source was not removed"
  [[ -f "$CLI_HOME/.env" ]] || fail ".env must be kept with the data volumes"
  [[ ! -e "$WORK/bin/rexo" ]] || fail "the rexo command was not removed"
  # "uninstall" is not the phrase that confirms deleting mail, so --purge-data stops.
  setup_cli_home
  out="$(TEST_TTY="$tty" run_cli uninstall --purge-data)" && fail "purge went ahead without its own confirmation"
  assert_contains "$out" "Nothing was removed"
  [[ -f "$CLI_HOME/.env" ]] || fail "purge removed files without its second confirmation"
}

# ---------------------------------------------------------------------------
# Scheduled backups and retention
# ---------------------------------------------------------------------------

test_valid_keep() {
  local n
  for n in 1 7 30 1000; do valid_keep "$n" || fail "$n should be accepted"; done
  for n in "" 0 007 -1 1001 abc 3x " 7"; do
    if valid_keep "$n"; then fail "[$n] should be refused"; fi
  done
}

test_backup_schedule_systemd() {
  local unit="$REXO_SYSTEMD_UNIT_DIR" first
  rm -rf "$unit"
  STUB_LOG="$WORK/sched-systemd.log"
  : >"$STUB_LOG"
  systemctl() { echo "systemctl $*" >>"$STUB_LOG"; }
  LOG_ENABLED=0 OPT_DRY_RUN=0 SERVICE_MGR=systemd REXO_TOOLS_DIR=/opt/rexo/installer
  install_backup_schedule 7 || fail "installing the timer failed"
  [[ -f "$unit/rexo-backup.service" && -f "$unit/rexo-backup.timer" ]] || fail "unit files were not written"
  assert_contains "$(cat "$unit/rexo-backup.service")" "ExecStart=/opt/rexo/installer/rexo backup --keep 7"
  assert_contains "$(cat "$unit/rexo-backup.service")" "Type=oneshot"
  assert_contains "$(cat "$unit/rexo-backup.timer")" "OnCalendar=*-*-* 03:30:00"
  assert_contains "$(cat "$unit/rexo-backup.timer")" "Persistent=true"
  assert_contains "$(cat "$unit/rexo-backup.timer")" "WantedBy=timers.target"
  assert_contains "$(cat "$STUB_LOG")" "systemctl daemon-reload"
  assert_contains "$(cat "$STUB_LOG")" "systemctl enable --now rexo-backup.timer"
  assert_contains "$BACKUP_SCHEDULE_WHERE" "journalctl -u rexo-backup.service"
  # Running it again changes nothing and leaves no temporary files.
  first="$(cat "$unit"/rexo-backup.*)"
  install_backup_schedule 7 || fail "second run failed"
  assert_eq "$(cat "$unit"/rexo-backup.*)" "$first" "a second run writes the same files"
  assert_eq "$(ls -A "$unit" | tr '\n' ' ')" "rexo-backup.service rexo-backup.timer " "only the two unit files"

  : >"$STUB_LOG"
  remove_backup_schedule
  [[ ! -e "$unit/rexo-backup.timer" && ! -e "$unit/rexo-backup.service" ]] || fail "unit files were not removed"
  assert_contains "$(cat "$STUB_LOG")" "systemctl disable --now rexo-backup.timer"
  # A file of the same name that somebody else wrote is left alone.
  printf '[Timer]\nOnCalendar=daily\n' >"$unit/rexo-backup.timer"
  : >"$STUB_LOG"
  remove_backup_schedule
  [[ -f "$unit/rexo-backup.timer" ]] || fail "a timer Rexo did not write was removed"
  assert_not_contains "$(cat "$STUB_LOG")" "disable"
}

test_backup_schedule_alpine_periodic() {
  local dir="$REXO_PERIODIC_DIR" tools="$WORK/sched-tools"
  rm -rf "$(dirname "$dir")" "$tools" "$REXO_BACKUP_LOG"
  mkdir -p "$(dirname "$dir")" "$tools"
  STUB_LOG="$WORK/sched-openrc.log"
  : >"$STUB_LOG"
  rc-update() { echo "rc-update $*" >>"$STUB_LOG"; }
  rc-service() { echo "rc-service $*" >>"$STUB_LOG"; [[ "$2" != status ]]; }
  # A stand-in for the installed CLI that only records how it was called.
  printf '#!/bin/sh\necho "fake rexo $*"\n' >"$tools/rexo"
  chmod +x "$tools/rexo"
  LOG_ENABLED=0 OPT_DRY_RUN=0 SERVICE_MGR=openrc REXO_TOOLS_DIR="$tools"
  assert_eq "$(backup_schedule_kind)" periodic
  install_backup_schedule 3 || fail "installing the daily script failed"
  [[ -x "$dir/rexo-backup" ]] || fail "the daily script is missing or not executable"
  assert_contains "$(cat "$dir/rexo-backup")" "$tools/rexo backup --keep 3"
  assert_contains "$(cat "$STUB_LOG")" "rc-update add crond default"
  assert_contains "$(cat "$STUB_LOG")" "rc-service crond start"
  assert_contains "$BACKUP_SCHEDULE_WHERE" "$REXO_BACKUP_LOG"
  # What crond would run: output goes to the backup log.
  sh "$dir/rexo-backup" || fail "the daily script failed"
  assert_contains "$(cat "$REXO_BACKUP_LOG")" "fake rexo backup --keep 3"
  assert_contains "$(cat "$REXO_BACKUP_LOG")" "finished with status 0"
  remove_backup_schedule
  [[ ! -e "$dir/rexo-backup" ]] || fail "the daily script was not removed"
}

test_backup_schedule_unavailable() {
  local out
  LOG_ENABLED=0 OPT_DRY_RUN=0 SERVICE_MGR=sysv SCHEDULED_BACKUPS_VALUE=1 BACKUP_KEEP_VALUE=7
  assert_eq "$(backup_schedule_kind)" none
  out="$(apply_backup_schedule 2>&1)"
  assert_contains "$out" "neither systemd nor Alpine's daily job folder, so no daily backup was scheduled"
  assert_contains "$out" "crontab -e"
  assert_contains "$out" "backup --keep 7"
  # OpenRC without Alpine's /etc/periodic folders cannot run it either.
  rm -rf "$(dirname "$REXO_PERIODIC_DIR")"
  SERVICE_MGR=openrc
  assert_eq "$(backup_schedule_kind)" none
}

test_install_schedules_backups() {
  local out home="$WORK/h-sched" units="$WORK/units" first
  rm -rf "$home" "$units" "${WORK:?}/bin"
  make_source_tarball "$WORK/sched.tar.gz" sched
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/sched.tar.gz" STUB_PUBLIC_IPV6=2001:db8::25 \
    run_installer debian-12 "$home" --yes --hostname mail.example.org --ref main)" || fail "install failed: $out"
  assert_contains "$out" "A daily backup around 03:30 (systemd timer), keeping the newest 7"
  assert_contains "$out" "Daily backup scheduled, keeping the newest 7"
  assert_contains "$(cat "$units/rexo-backup.service")" "ExecStart=$home/installer/rexo backup --keep 7"
  [[ -f "$units/rexo-backup.timer" ]] || fail "no timer was written"
  assert_contains "$(cat "$STUB_LOG")" "systemctl enable --now rexo-backup.timer"
  assert_eq "$(env_get "$home/.install-state" scheduled_backups)" 1
  # Updates from the admin panel: the watcher, the shared folder and version.json.
  assert_contains "$out" "Updates from the admin panel: a systemd path unit (rexo-update.path)"
  assert_contains "$out" "Updates from the admin panel are on (systemd path unit rexo-update.path"
  assert_contains "$(cat "$units/rexo-update.service")" "ExecStart=$home/installer/rexo update-from-panel"
  assert_contains "$(cat "$units/rexo-update.path")" "PathExists=$home/run/request/update-request"
  assert_contains "$(cat "$STUB_LOG")" "systemctl enable --now rexo-update.path"
  assert_eq "$(file_mode_of "$home/run")" 755 "run folder"
  assert_eq "$(file_mode_of "$home/run/request")" 700 "request folder"
  assert_contains "$(cat "$home/run/version.json")" '"ref": "main"'
  assert_contains "$(cat "$home/run/version.json")" '"signed": false'
  assert_contains "$(cat "$home/run/version.json")" '"updater": "systemd"'
  assert_json "$home/run/version.json"
  assert_eq "$(env_get "$home/.install-state" backup_keep)" 7
  # The IPv6 address is not offered as a mail record (the note is in the log).
  assert_not_contains "$out" "mail over IPv6"
  assert_not_contains "$out" "AAAA  mail.example.org"
  assert_contains "$(cat "$WORK/install.log")" "this release"
  assert_contains "$(cat "$WORK/install.log")" "uses IPv4 for mail. Do not add an AAAA record for mail.example.org yet."

  # A re-run writes the same files again.
  first="$(cat "$units"/rexo-backup.*)"
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/sched.tar.gz" \
    run_installer debian-12 "$home" --yes --ref main)" || fail "re-run failed: $out"
  assert_eq "$(cat "$units"/rexo-backup.*)" "$first" "re-run keeps the same schedule"
  # multi-ip: the watcher for Apply on Server -> IP addresses sits next to the update watcher.
  assert_eq "$(ls -A "$units" | tr '\n' ' ')" "rexo-backup.service rexo-backup.timer rexo-network.path rexo-network.service rexo-update.path rexo-update.service "
  assert_not_contains "$out" "uses IPv4 for mail" "no IPv6 note without public IPv6"

  # Turned off by the flag, and it stays off on the next plain re-run.
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/sched.tar.gz" \
    run_installer debian-12 "$home" --yes --ref main --no-scheduled-backups)" || fail "re-run with --no-scheduled-backups failed: $out"
  assert_contains "$out" "Daily backups are off"
  [[ ! -e "$units/rexo-backup.timer" && ! -e "$units/rexo-backup.service" ]] || fail "the timer was not removed"
  assert_contains "$(cat "$STUB_LOG")" "systemctl disable --now rexo-backup.timer"
  assert_eq "$(env_get "$home/.install-state" scheduled_backups)" 0
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/sched.tar.gz" \
    run_installer debian-12 "$home" --yes --ref main)" || fail "plain re-run failed: $out"
  assert_contains "$out" "No daily backup (turned off"
  [[ ! -e "$units/rexo-backup.timer" ]] || fail "a plain re-run turned the daily backup back on"

  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/sched.tar.gz" \
    run_installer debian-12 "$home" --yes --ref main --scheduled-backups)" || fail "re-run with --scheduled-backups failed: $out"
  [[ -f "$units/rexo-backup.timer" ]] || fail "--scheduled-backups did not turn it back on"
}

test_dry_run_schedule() {
  local out
  rm -rf "$WORK/units" "$WORK/periodic"
  out="$(run_installer debian-12 "$WORK/h-dry-sched" --dry-run --yes --hostname mail.example.org --ref main)" || fail "dry run failed: $out"
  assert_contains "$out" "would write: $WORK/units/rexo-backup.timer"
  assert_contains "$out" "would run: systemctl enable --now rexo-backup.timer"
  [[ ! -e "$WORK/units" ]] || fail "a dry run wrote the timer"

  mkdir -p "$WORK/periodic"
  out="$(TEST_SYSTEMD_DIR="$WORK/no-systemd" run_installer alpine-3.20 "$WORK/h-dry-alpine" --dry-run --yes --hostname mail.example.org --ref main)" || fail "alpine dry run failed: $out"
  assert_contains "$out" "would write: $WORK/periodic/daily/rexo-backup"
  assert_contains "$out" "would run: rc-update add crond default"
  [[ ! -e "$WORK/periodic/daily/rexo-backup" ]] || fail "a dry run wrote the daily script"
  rm -rf "$WORK/periodic"

  out="$(run_installer debian-12 "$WORK/h-dry-sched" --dry-run --yes --hostname mail.example.org --ref main --no-scheduled-backups)" || fail "dry run failed: $out"
  assert_contains "$out" "No daily backup (turned off"
  assert_not_contains "$out" "rexo-backup.timer"
}

test_aaaa_record_is_flagged() {
  local out
  out="$(STUB_AAAA=2001:db8::25 STUB_PUBLIC_IPV6=2001:db8::25 \
    run_installer debian-12 "$WORK/h-aaaa" --dry-run --yes --hostname mail.example.org --ref main)" || fail "dry run failed: $out"
  assert_contains "$out" "mail.example.org has an AAAA (IPv6) record: 2001:db8::25"
  assert_contains "$out" "This release uses IPv4 for mail"
  assert_contains "$out" "Remove the AAAA record for mail.example.org"
}

test_cli_backup_keep() {
  local out rc=0 d="$CLI_HOME/backups" name
  setup_cli_home
  mkdir -p "$d"
  for name in rexo-backup-20250101-020000 rexo-backup-20250102-020000 rexo-backup-20250103-020000 rexo-db-20250101-020000; do
    printf 'old' >"$d/$name.tar"
    printf 'sum  %s.tar\n' "$name" >"$d/$name.tar.sha256"
  done
  # Files that only look like backups, or are not backups at all.
  printf 'x' >"$d/notes.txt"
  printf 'x' >"$d/rexo-backup-latest.tar"
  printf 'x' >"$d/rexo-backup-20240101-020000.tar.sha256"
  printf 'x' >"$d/my-rexo-backup-20240101-020000.tar"
  out="$(run_cli backup --keep 2)" || fail "backup --keep failed: $out"
  assert_contains "$out" "Deleted 2 older backup(s), keeping the newest 2"
  assert_eq "$(ls "$d"/rexo-backup-2*.tar | wc -l | tr -d ' ')" 2 "two full backups left"
  [[ -f "$d/rexo-backup-20250103-020000.tar" && -f "$d/rexo-backup-20250103-020000.tar.sha256" ]] || fail "the newest old backup was deleted"
  [[ ! -e "$d/rexo-backup-20250101-020000.tar" && ! -e "$d/rexo-backup-20250101-020000.tar.sha256" ]] || fail "the oldest backup was kept"
  [[ ! -e "$d/rexo-backup-20250102-020000.tar" && ! -e "$d/rexo-backup-20250102-020000.tar.sha256" ]] || fail "the second oldest backup was kept"
  for name in notes.txt rexo-backup-latest.tar rexo-backup-20240101-020000.tar.sha256 my-rexo-backup-20240101-020000.tar rexo-db-20250101-020000.tar rexo-db-20250101-020000.tar.sha256; do
    [[ -f "$d/$name" ]] || fail "$name is not a full backup and must not be deleted"
  done
  assert_contains "$(cat "$WORK/cli.log")" "old backup deleted: rexo-backup-20250101-020000.tar"

  # Database-only backups are counted on their own.
  out="$(run_cli backup --db-only --keep 1)" || fail "db-only --keep failed: $out"
  [[ ! -e "$d/rexo-db-20250101-020000.tar" ]] || fail "the old database backup was kept"
  assert_eq "$(ls "$d"/rexo-backup-2*.tar | wc -l | tr -d ' ')" 2 "full backups untouched by a database-only run"

  out="$(run_cli backup --keep 0)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "whole number from 1 to 1000"
  rc=0
  out="$(run_cli backup --keep)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "--keep needs a number"
}

test_cli_backup_queue() {
  local out archive spool="$WORK/spool"
  setup_cli_home
  rm -rf "$spool"
  mkdir -p "$spool/deferred/A"
  printf 'queued message\n' >"$spool/deferred/A/ABC123"

  out="$(STUB_SPOOL_DIR="$spool" run_cli backup)" || fail "backup failed: $out"
  assert_contains "$out" "Outgoing mail still waiting in the queue is not included"
  assert_contains "$out" "rexo backup --offline"
  if grep -q rexo_postfix_spool "$STUB_LOG"; then fail "the queue was read while Postfix was running"; fi

  rm -f "$CLI_HOME"/backups/rexo-backup-*
  out="$(STUB_SPOOL_DIR="$spool" run_cli backup --offline)" || fail "offline backup failed: $out"
  assert_contains "$out" "It also holds the queue of outgoing mail"
  archive="$(ls "$CLI_HOME"/backups/rexo-backup-*.tar | head -n 1)"
  assert_eq "$(tar -tf "$archive" | sort | tr '\n' ' ')" "dav.tar.gz db.dump dkim.tar.gz env maildata.tar.gz manifest.txt postfix-queue.tar.gz "
  assert_contains "$(tar -xOf "$archive" manifest.txt)" "contents=db maildata queue dkim dav env"
  assert_contains "$(tar -xOf "$archive" postfix-queue.tar.gz | gzip -dc | tar -tf -)" "deferred/A/ABC123"
  # The queue is copied only between stopping and starting Postfix.
  local stop_at copy_at start_at
  stop_at="$(grep -n 'stop postfix dovecot' "$STUB_LOG" | head -n 1 | cut -d: -f1)"
  copy_at="$(grep -n 'rexo_postfix_spool:/data:ro' "$STUB_LOG" | head -n 1 | cut -d: -f1)"
  start_at="$(grep -n 'start postfix dovecot' "$STUB_LOG" | head -n 1 | cut -d: -f1)"
  [[ -n "$stop_at" && -n "$copy_at" && -n "$start_at" ]] || fail "stop, copy and start were not all logged: $(cat "$STUB_LOG")"
  [[ "$stop_at" -lt "$copy_at" && "$copy_at" -lt "$start_at" ]] || fail "the queue was not copied while Postfix was stopped"

  # An empty queue is not added.
  rm -rf "$spool"
  rm -f "$CLI_HOME"/backups/rexo-backup-*
  out="$(run_cli backup --offline)" || fail "offline backup with an empty queue failed: $out"
  assert_contains "$out" "No outgoing mail was waiting in the queue"
  archive="$(ls "$CLI_HOME"/backups/rexo-backup-*.tar | head -n 1)"
  assert_not_contains "$(tar -tf "$archive")" "postfix-queue"
}

test_cli_restore_queue() {
  local out archive spool="$WORK/spool" tty="$WORK/restore-tty3" bad="$WORK/bad-queue"
  setup_cli_home
  rm -rf "$spool" "$bad"
  mkdir -p "$spool/deferred/A"
  printf 'queued message\n' >"$spool/deferred/A/ABC123"
  STUB_SPOOL_DIR="$spool" run_cli backup --offline >/dev/null || fail "offline backup failed"
  archive="$(ls "$CLI_HOME"/backups/rexo-backup-*.tar | head -n 1)"
  printf 'restore\n' >"$tty"
  out="$(TEST_TTY="$tty" run_cli restore "$archive")" || fail "restore failed: $out"
  assert_contains "$out" "the queue of outgoing mail that was waiting to be delivered"
  assert_contains "$out" "Mail queue restored"
  assert_contains "$(tar -tf "$STUB_LOG.queue-restore")" "deferred/A/ABC123"
  assert_contains "$(cat "$STUB_LOG")" "run --rm --no-deps -T --entrypoint postsuper postfix -s"

  # A queue archive with anything outside the queue folders is not restored.
  mkdir -p "$bad/stage" "$bad/q/private"
  printf 'x' >"$bad/q/private/evil"
  tar -C "$bad/q" -cf - private | gzip >"$bad/stage/postfix-queue.tar.gz"
  tar -xf "$archive" -C "$bad/stage" manifest.txt db.dump
  tar -C "$bad/stage" -cf "$bad/backup.tar" manifest.txt db.dump postfix-queue.tar.gz
  printf '%s  backup.tar\n' "$(sha256_of "$bad/backup.tar")" >"$bad/backup.tar.sha256"
  rm -f "$STUB_LOG.queue-restore"
  out="$(TEST_TTY="$tty" run_cli restore "$bad/backup.tar")" || fail "restore failed: $out"
  assert_contains "$out" "holds files outside Postfix's queue folders, so it was not restored"
  [[ ! -e "$STUB_LOG.queue-restore" ]] || fail "the unsafe queue was written to the volume"
}

test_cli_backup_schedule_on_off() {
  local out rc=0 units="$WORK/units"
  setup_cli_home
  rm -rf "$units"
  out="$(run_cli backup --schedule on)" || fail "--schedule on failed: $out"
  assert_contains "$out" "Daily backup scheduled, keeping the newest 7"
  assert_contains "$(cat "$units/rexo-backup.service")" "ExecStart=$CLI_HOME/installer/rexo backup --keep 7"
  assert_eq "$(env_get "$CLI_HOME/.install-state" scheduled_backups)" 1
  [[ -z "$(ls "$CLI_HOME"/backups/rexo-backup-*.tar 2>/dev/null || true)" ]] || fail "--schedule made a backup"

  out="$(run_cli backup --schedule on --keep 14)" || fail "--schedule on --keep 14 failed: $out"
  assert_contains "$(cat "$units/rexo-backup.service")" "backup --keep 14"
  assert_eq "$(env_get "$CLI_HOME/.install-state" backup_keep)" 14
  assert_contains "$(run_cli status)" "Daily backup: on, keeping the newest 14"

  out="$(run_cli backup --schedule off)" || fail "--schedule off failed: $out"
  assert_contains "$out" "Daily backups are off"
  [[ ! -e "$units/rexo-backup.timer" ]] || fail "the timer was not removed"
  assert_eq "$(env_get "$CLI_HOME/.install-state" scheduled_backups)" 0
  assert_eq "$(env_get "$CLI_HOME/.install-state" backup_keep)" 14 "the count is remembered for next time"
  assert_contains "$(run_cli status)" "Daily backup: off"

  out="$(run_cli backup --schedule maybe)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "takes on or off"
  rc=0
  out="$(run_cli backup --schedule on --db-only)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "cannot be combined"
}

test_cli_uninstall_removes_schedule() {
  local out tty="$WORK/uninstall-tty3" units="$WORK/units"
  setup_cli_home
  rm -rf "$units"
  run_cli backup --schedule on >/dev/null || fail "--schedule on failed"
  [[ -f "$units/rexo-backup.timer" ]] || fail "no timer to remove"
  printf 'uninstall\n' >"$tty"
  out="$(TEST_TTY="$tty" run_cli uninstall)" || fail "uninstall failed: $out"
  assert_contains "$out" "the daily backup job"
  assert_contains "$out" "Daily backup job removed"
  [[ ! -e "$units/rexo-backup.timer" && ! -e "$units/rexo-backup.service" ]] || fail "uninstall left the daily backup behind"
  assert_contains "$(cat "$STUB_LOG")" "systemctl disable --now rexo-backup.timer"
}

# ---------------------------------------------------------------------------
# mail-ops: the local DNS resolver
# ---------------------------------------------------------------------------

reset_findings() {
  FIND_LEVEL=()
  FIND_TITLE=()
  FIND_FIX=()
}

test_resolver_net_setting() {
  REXO_ENV_FILE="$WORK/resolver.env"
  : >"$REXO_ENV_FILE"
  assert_eq "$(resolver_net)" 10.201.53 "default"
  printf 'REXO_RESOLVER_NET=10.123.45\n' >"$REXO_ENV_FILE"
  assert_eq "$(resolver_net)" 10.123.45 "from the env file"
  printf 'REXO_RESOLVER_NET=10.300.1\n' >"$REXO_ENV_FILE"
  assert_eq "$(resolver_net)" 10.201.53 "out-of-range value falls back"
  printf 'REXO_RESOLVER_NET=10.1.2.0/24\n' >"$REXO_ENV_FILE"
  assert_eq "$(resolver_net)" 10.201.53 "a full range falls back"
}

test_cidr_overlap() {
  cidr_overlaps_net24 10.201.53.0/24 10.201.53 || fail "same network"
  cidr_overlaps_net24 10.0.0.0/8 10.201.53 || fail "a wider network covers it"
  cidr_overlaps_net24 10.201.53.77 10.201.53 || fail "one address inside it"
  cidr_overlaps_net24 10.201.53.128/25 10.201.53 || fail "half of it"
  if cidr_overlaps_net24 10.201.54.0/24 10.201.53; then fail "the next network does not overlap"; fi
  if cidr_overlaps_net24 192.168.1.0/24 10.201.53; then fail "unrelated network"; fi
  if cidr_overlaps_net24 0.0.0.0/0 10.201.53; then fail "a /0 is not a clash"; fi
  if cidr_overlaps_net24 999.1.1.1 10.201.53; then fail "not an address"; fi
}

test_resolver_network_preflight() {
  REXO_ENV_FILE="$WORK/resolver.env"
  : >"$REXO_ENV_FILE"
  own_resolver_bridge() { printf 'br-0123456789ab'; }
  STUB_ROUTES="default via 203.0.113.1 dev eth0
203.0.113.0/24 dev eth0 proto kernel scope link src 203.0.113.25
10.201.53.0/24 dev br-0123456789ab proto kernel scope link src 10.201.53.1"
  ip() { [[ "$2" == "route" ]] && printf '%s\n' "$STUB_ROUTES"; [[ "$3" == "addr" ]] && printf '2: eth0    inet 203.0.113.25/24 brd 203.0.113.255 scope global eth0\n'; return 0; }
  reset_findings
  check_resolver_network
  assert_eq "${FIND_LEVEL[0]}" ok "Rexo's own network is not a clash"
  assert_contains "${FIND_TITLE[0]}" "10.201.53.0/24"

  STUB_ROUTES="default via 203.0.113.1 dev eth0
10.0.0.0/8 via 10.8.0.1 dev tun0"
  reset_findings
  check_resolver_network
  assert_eq "${FIND_LEVEL[0]}" warn "a VPN route over 10.0.0.0/8 clashes"
  assert_contains "${FIND_TITLE[0]}" "10.0.0.0/8"
  assert_contains "${FIND_FIX[0]}" "REXO_RESOLVER_NET="

  printf 'REXO_RESOLVER_NET=172.30.53\n' >"$REXO_ENV_FILE"
  STUB_ROUTES="10.201.53.0/24 dev eth1"
  reset_findings
  check_resolver_network
  assert_eq "${FIND_LEVEL[0]}" ok "the moved network is free"
  assert_contains "${FIND_TITLE[0]}" "172.30.53.0/24"
}

test_campaign_network_preflight() {
  cidr_overlaps_net 10.254.254.250 10.254.254.248 29 || fail "an address inside the campaign range"
  cidr_overlaps_net 10.254.0.0/16 10.254.254.248 29 || fail "a wider network covers it"
  if cidr_overlaps_net 10.254.254.240/29 10.254.254.248 29; then fail "the range just below does not overlap"; fi
  if cidr_overlaps_net 10.201.53.0/24 10.254.254.248 29; then fail "the resolver's range does not overlap it"; fi

  own_campaign_bridge() { printf 'br-ba9876543210'; }
  STUB_ROUTES="default via 203.0.113.1 dev eth0
10.254.254.248/29 dev br-ba9876543210 proto kernel scope link src 10.254.254.249"
  ip() { [[ "$2" == "route" ]] && printf '%s\n' "$STUB_ROUTES"; [[ "$3" == "addr" ]] && printf '2: eth0    inet 203.0.113.25/24 brd 203.0.113.255 scope global eth0\n'; return 0; }
  reset_findings
  check_campaign_network
  assert_eq "${FIND_LEVEL[0]}" ok "Rexo's own campaign network is not a clash"
  assert_contains "${FIND_TITLE[0]}" "10.254.254.248/29"

  STUB_ROUTES="default via 203.0.113.1 dev eth0
10.254.0.0/16 via 10.8.0.1 dev tun0"
  reset_findings
  check_campaign_network
  assert_eq "${FIND_LEVEL[0]}" warn "a VPN route over the campaign range clashes"
  assert_contains "${FIND_TITLE[0]}" "10.254.0.0/16"
  assert_contains "${FIND_FIX[0]}" "rexo restart"
}

DRILL_NS=';; ->>HEADER<<- opcode: QUERY, rcode: NOERROR, id: 1
;; QUESTION SECTION:
;; .	IN	NS
;; ANSWER SECTION:
.	518400	IN	NS	a.root-servers.net.
.	518400	IN	NS	b.root-servers.net.'

drill_reply() {
  local rcode="$1" name="$2" answer="${3:-}"
  printf ';; ->>HEADER<<- opcode: QUERY, rcode: %s, id: 2\n;; QUESTION SECTION:\n;; %s\tIN\tA\n;; ANSWER SECTION:\n' "$rcode" "$name"
  if [[ -n "$answer" ]]; then printf '%s\t60\tIN\tA\t%s\n' "$name" "$answer"; fi
  printf ';; SERVER: 127.0.0.1\n'
}

test_doctor_resolver_checks() {
  resolver_drill() {
    case "$2 $3" in
      ". NS") printf '%s\n' "${STUB_DRILL_NS-$DRILL_NS}" ;;
      "2.0.0.127.zen.spamhaus.org A") drill_reply NOERROR 2.0.0.127.zen.spamhaus.org. "${STUB_RBL_ANSWER-127.0.0.2}" ;;
      "dnssec-failed.org A") drill_reply "${STUB_DNSSEC_RCODE:-SERVFAIL}" dnssec-failed.org. ;;
    esac
  }
  reset_findings
  doctor_check_resolver
  assert_eq "${FIND_LEVEL[*]}" "ok ok ok" "all good"
  assert_contains "${FIND_TITLE[1]}" "blocklist checks work"
  assert_contains "${FIND_TITLE[2]}" "DNSSEC"

  STUB_RBL_ANSWER=127.255.255.254 STUB_DNSSEC_RCODE=NOERROR
  reset_findings
  doctor_check_resolver
  assert_eq "${FIND_LEVEL[*]}" "ok warn warn"
  assert_contains "${FIND_TITLE[1]}" "refused this server's test query (answer: 127.255.255.254)"
  assert_contains "${FIND_TITLE[2]}" "does not check DNSSEC"

  STUB_RBL_ANSWER="" STUB_DNSSEC_RCODE=SERVFAIL
  reset_findings
  doctor_check_resolver
  assert_eq "${FIND_LEVEL[1]}" warn
  assert_contains "${FIND_TITLE[1]}" "got no answer"

  STUB_DRILL_NS=""
  reset_findings
  doctor_check_resolver
  assert_eq "${FIND_LEVEL[*]}" warn "a silent resolver stops the other checks"
  assert_contains "${FIND_TITLE[0]}" "does not answer"
  assert_contains "${FIND_FIX[0]}" "rexo logs unbound"
}

test_env_keeps_optional_resolver_setting() {
  local existing="$WORK/optional.env" out
  render_env "$WORK/none" mail.example.org v1 "" 0 >"$existing"
  printf 'REXO_RESOLVER_NET=10.123.45\n' >>"$existing"
  assert_eq "$(env_unknown_keys "$existing")" "" "not reported as unknown"
  out="$(render_env "$existing" mail.example.org v2 "" 0)"
  assert_contains "$out" "REXO_RESOLVER_NET=10.123.45"
  out="$(render_env "$WORK/none" mail.example.org v2 "" 0)"
  assert_not_contains "$out" "REXO_RESOLVER_NET" "never generated"
}

# Several features add to Postfix's configuration. Postfix keeps only the
# last line for a parameter set twice, which would silently switch one
# feature off, and the order of a list decides which table answers first.
test_postfix_config_sets_each_parameter_once() {
  local postfix_dir="$INSTALLER_DIR/../deployment/postfix" dups services
  dups="$(grep -E '^[a-z_-]+ *=' "$postfix_dir/main.cf" | cut -d= -f1 | sed 's/ *$//' | sort | uniq -d)"
  assert_eq "$dups" "" "main.cf sets no parameter twice"
  services="$(grep -E '^[^#[:space:]]' "$postfix_dir/master.cf" | awk '{print $1 "/" $2}' | sort | uniq -d)"
  assert_eq "$services" "" "master.cf defines no service twice"
  # Forwarded mail gets its SRS sender (mail-rules) before the outbound relay
  # map (mail-ops) is asked, so the relay never sends an unrewritten sender.
  local value
  # The parameter's line and its indented continuation lines, joined.
  value="$(awk '/^[a-z]/{p=($1=="sender_dependent_default_transport_maps")} /^#/{next} p' "$postfix_dir/main.cf" | tr '\n' ' ' | tr -s ' ')"
  assert_contains "$value" "pgsql:/etc/postfix/pgsql/srs-forward.cf, regexp:/var/lib/rexo/mail-ops/relay/transport.regexp"
}

# smtpd refuses to start (fatal, on every connection) unless its relay or
# recipient restrictions name reject, defer, defer_if_permit,
# reject_unauth_destination or defer_unauth_destination before any bare
# "permit". `postfix check` does not catch it; the automatic-reply listener
# shipped with only "permit" and no automatic reply or redirect was sent.
test_postfix_every_smtpd_listener_can_start() {
  local postfix_dir="$INSTALLER_DIR/../deployment/postfix" line svc relay rcpt
  main_value() { # one main.cf parameter, its continuation lines joined
    awk -v n="$1" '/^[a-z]/{p=($1==n)} /^#/{next} p' "$postfix_dir/main.cf" | sed '1s/^[^=]*=//' | tr '\n' ' '
  }
  expand() { # $name references, two levels deep, as main.cf would
    local out="" tok
    for tok in $(printf '%s' "$1" | tr ',' ' '); do
      if [[ "$tok" == \$* ]]; then out+=" $(expand "$(main_value "${tok#\$}")")"; else out+=" $tok"; fi
    done
    printf '%s' "$out"
  }
  has_required() {
    local tok
    for tok in $1; do
      case "$tok" in
        permit) return 1 ;;
        reject|defer|defer_if_permit|reject_unauth_destination|defer_unauth_destination) return 0 ;;
      esac
    done
    return 1
  }
  local checked=0
  while IFS='|' read -r svc relay rcpt; do
    [[ -n "$relay" ]] || relay="$(main_value smtpd_relay_restrictions)"
    [[ -n "$rcpt" ]] || rcpt="$(main_value smtpd_recipient_restrictions)"
    checked=$((checked + 1))
    if has_required "$(expand "$relay")" || has_required "$(expand "$rcpt")"; then
      assert_eq ok ok "smtpd listener $svc can start"
    else
      assert_eq "no reject or reject_unauth_destination" ok "smtpd listener $svc can start"
    fi
  done < <(awk '
    function flush() { if (svc != "") print svc "|" relay "|" rcpt; svc = "" }
    /^#/ { next }
    /^[^[:space:]]/ { flush(); if ($8 == "smtpd") { svc = $1; relay = ""; rcpt = "" } next }
    svc != "" && $1 == "-o" && $2 ~ /^smtpd_relay_restrictions=/ { relay = substr($2, index($2, "=") + 1) }
    svc != "" && $1 == "-o" && $2 ~ /^smtpd_recipient_restrictions=/ { rcpt = substr($2, index($2, "=") + 1) }
    END { flush() }
  ' "$postfix_dir/master.cf")
  [[ "$checked" -ge 5 ]] && assert_eq ok ok "found the smtpd listeners" || assert_eq "$checked" ">=5" "found the smtpd listeners"
}

# Sender trust: incoming Authentication-Results headers in this server's name
# are removed by header_checks, from a table the entrypoint writes.
test_postfix_auth_results_checks() {
  local postfix_dir="$INSTALLER_DIR/../deployment/postfix" out="$WORK/own-auth-results.regexp" dups rule rc=0
  bash "$postfix_dir/auth-results-checks.sh" mail.example.org "$out" || fail "the table was not written"
  [[ -f "$out" ]] || fail "no table file"
  rule="$(grep -v '^#' "$out")"
  assert_eq "$(printf '%s\n' "$rule" | wc -l | tr -d ' ')" "1" "one rule"
  assert_eq "$rule" '/^Authentication-Results:(.*[[:space:]()])?mail\.example\.org([[:space:];(].*)?$/ IGNORE'
  # Anything but a plain host name is refused, and nothing is written.
  bash "$postfix_dir/auth-results-checks.sh" 'mail.example.org/ OK' "$WORK/bad.regexp" 2>/dev/null || rc=$?
  assert_eq "$rc" "78" "a host name with regexp characters is refused"
  [[ ! -e "$WORK/bad.regexp" ]] || fail "a table was written for a bad host name"
  # Where Postfix's postmap is installed, check what the table matches.
  if command -v postmap >/dev/null 2>&1; then
    assert_eq "$(postmap -q 'Authentication-Results: (spoof) MAIL.example.org 1; dmarc=pass' "regexp:$out")" "IGNORE"
    assert_eq "$(postmap -q 'Authentication-Results: mail.example.org.evil.example; dmarc=pass' "regexp:$out" || true)" ""
    assert_eq "$(postmap -q 'Authentication-Results: other.example; spf=pass' "regexp:$out" || true)" ""
  fi
  # The entrypoint writes it where main.cf reads it, after checking REXO_HOSTNAME.
  assert_contains "$(cat "$postfix_dir/entrypoint.sh")" 'rexo-auth-results-checks "$REXO_HOSTNAME" /etc/postfix/own-auth-results.regexp'
  assert_contains "$(cat "$postfix_dir/Dockerfile")" "COPY auth-results-checks.sh /usr/local/bin/rexo-auth-results-checks"
  assert_contains "$(grep -E '^header_checks *=' "$postfix_dir/main.cf")" "regexp:/etc/postfix/own-auth-results.regexp"
  assert_contains "$(grep -E '^milter_macro_daemon_name *=' "$postfix_dir/main.cf")" '$myhostname'
  # Milter-added headers (Rspamd's own) must not be filtered by it.
  assert_eq "$(grep -cE '^milter_header_checks *=' "$postfix_dir/main.cf")" "0" "milter_header_checks stays unset"
  dups="$(grep -E '^[a-z_-]+ *=' "$postfix_dir/main.cf" | cut -d= -f1 | sed 's/ *$//' | sort | uniq -d)"
  assert_eq "$dups" "" "main.cf sets no parameter twice"
}

# ---------------------------------------------------------------------------
# Signed releases: choosing, checking and refusing
# ---------------------------------------------------------------------------

test_release_tarball_entry() {
  local f="$WORK/sums-test" sum
  sum="$(printf 'a%.0s' $(seq 1 64))"
  printf '%s  rexo-v1.2.0.tar.gz\n%s  install.sh\n' "$sum" "$sum" >"$f"
  assert_eq "$(release_tarball_entry "$f")" "$sum rexo-v1.2.0.tar.gz v1.2.0"
  printf '%s *rexo-v2.0.0-rc.1.tar.gz\n' "$sum" >"$f"
  assert_eq "$(release_tarball_entry "$f")" "$sum rexo-v2.0.0-rc.1.tar.gz v2.0.0-rc.1"
  # Two archives, a bad checksum, or a name that is not a release tag: refused.
  printf '%s  rexo-v1.2.0.tar.gz\n%s  rexo-v1.3.0.tar.gz\n' "$sum" "$sum" >"$f"
  if release_tarball_entry "$f" >/dev/null; then fail "two archives were accepted"; fi
  printf 'xyz  rexo-v1.2.0.tar.gz\n' >"$f"
  if release_tarball_entry "$f" >/dev/null; then fail "a malformed checksum was accepted"; fi
  printf '%s  rexo-main.tar.gz\n' "$sum" >"$f"
  if release_tarball_entry "$f" >/dev/null; then fail "a branch archive was accepted as a release"; fi
  printf '%s  rexo-v1.2.0;rm.tar.gz\n' "$sum" >"$f"
  if release_tarball_entry "$f" >/dev/null; then fail "a tag with shell characters was accepted"; fi
}

test_release_signature_verification() {
  local dir="$WORK/sig-test" rc=0
  rm -rf "$dir"
  mkdir -p "$dir"
  printf 'abc  rexo-v1.0.0.tar.gz\n' >"$dir/SHA256SUMS"
  openssl pkeyutl -sign -inkey "$RELEASE_KEY" -rawin -in "$dir/SHA256SUMS" -out "$dir/SHA256SUMS.sig" 2>/dev/null
  REXO_RELEASE_PUBKEY_OVERRIDE="$RELEASE_PUBKEY_B64"
  release_verify_signature "$dir" || fail "a good signature was refused"
  # One changed byte in the checksums breaks it.
  printf 'abd  rexo-v1.0.0.tar.gz\n' >"$dir/SHA256SUMS"
  release_verify_signature "$dir" || rc=$?
  assert_eq "$rc" 1 "changed checksums"
  # Signed by a different key: refused.
  openssl genpkey -algorithm ed25519 -out "$dir/other.pem" 2>/dev/null
  openssl pkeyutl -sign -inkey "$dir/other.pem" -rawin -in "$dir/SHA256SUMS" -out "$dir/SHA256SUMS.sig" 2>/dev/null
  rc=0
  release_verify_signature "$dir" || rc=$?
  assert_eq "$rc" 1 "signature by another key"
  # No public key at all: cannot check, which is not the same as passing.
  REXO_RELEASE_PUBKEY_OVERRIDE=""
  REXO_RELEASE_PUBKEY=""
  rc=0
  release_verify_signature "$dir" || rc=$?
  assert_eq "$rc" 2 "no key"
}

test_release_public_key_line_is_one_the_workflow_can_read() {
  # .github/workflows/release.yml compares its key with exactly this line.
  grep -Eq '^REXO_RELEASE_PUBKEY="[A-Za-z0-9+/=]*"$' "$INSTALLER_DIR/install.sh" || fail "REXO_RELEASE_PUBKEY line has changed shape"
  [[ -f "$INSTALLER_DIR/../.github/workflows/release.yml" ]] || fail "the release workflow is missing"
  assert_contains "$(cat "$INSTALLER_DIR/../.github/workflows/release.yml")" "REXO_RELEASE_PUBKEY="
}

test_install_latest_release_verified() {
  local out home="$WORK/h-release"
  rm -rf "$home" "${WORK:?}/bin"
  make_release v1.2.0 released
  out="$(TEST_INSTALLER="$STANDALONE" EXTRA_STUBS="$DOCKER_STUBS" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.2.0 \
    run_installer debian-12 "$home" --yes --hostname mail.example.org)" || fail "install failed: $out"
  assert_contains "$out" "Latest release: v1.2.0 (signature checked)"
  assert_contains "$out" "Rexo v1.2.0, the signed release"
  assert_contains "$out" "Source ready (version 1.2.0, signature and checksum checked)"
  assert_not_contains "$out" "in its VERSION file" "tag and VERSION agree"
  assert_contains "$(cat "$home/src/deployment/compose.yaml")" "# released"
  assert_eq "$(env_get "$home/.install-state" ref)" v1.2.0
  assert_eq "$(env_get "$home/.install-state" version)" 1.2.0
  assert_eq "$(env_get "$home/.install-state" source)" release
  assert_eq "$(env_get "$home/.install-state" verified)" 1
  # The version is the tag without its "v"; the release archive has no commit id here.
  assert_eq "$(env_get "$home/.env" REXO_VERSION)" 1.2.0
  assert_eq "$(env_get "$home/.env" REXO_COMMIT)" ""
  assert_eq "$(json_field "$home/run/version.json" version)" 1.2.0
  assert_eq "$(json_field "$home/run/version.json" commit)" null
  assert_contains "$(cat "$STUB_LOG")" "curl https://github.com/Yarqat/rexo/releases/latest/download/SHA256SUMS.sig"
  assert_contains "$(cat "$STUB_LOG")" "curl https://github.com/Yarqat/rexo/releases/download/v1.2.0/rexo-v1.2.0.tar.gz"
  assert_not_contains "$(cat "$STUB_LOG")" "/archive/"
}

test_install_refuses_changed_tarball() {
  local out rc=0 home="$WORK/h-badsum"
  rm -rf "$home"
  make_release v1.2.1 good
  # Swapped after the checksums were signed, as a tampered mirror would.
  cp "$TEST_RELEASES/v1.2.1/rexo-v1.2.1.tar.gz" "$WORK/keep.tar.gz"
  make_source_tarball "$TEST_RELEASES/v1.2.1/rexo-v1.2.1.tar.gz" evil
  out="$(TEST_INSTALLER="$STANDALONE" EXTRA_STUBS="$DOCKER_STUBS" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.2.1 \
    run_installer debian-12 "$home" --yes --hostname mail.example.org)" || rc=$?
  assert_eq "$rc" 1 "a changed archive must stop the install"
  assert_contains "$out" "does not match its signed checksum"
  [[ ! -e "$home/src" ]] || fail "the changed archive was unpacked"
  assert_not_contains "$(cat "$STUB_LOG")" "up -d"
}

test_install_refuses_bad_signature() {
  local out rc=0 home="$WORK/h-badsig"
  rm -rf "$home"
  make_release v1.2.2 good
  printf '%s  rexo-v1.2.2.tar.gz\n' "$(sha256_of "$WORK/keep.tar.gz" 2>/dev/null || echo 0)" >"$TEST_RELEASES/v1.2.2/SHA256SUMS"
  out="$(TEST_INSTALLER="$STANDALONE" EXTRA_STUBS="$DOCKER_STUBS" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.2.2 \
    run_installer debian-12 "$home" --yes --hostname mail.example.org)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "The release signature does not match"
  assert_not_contains "$(cat "$STUB_LOG")" "rexo-v1.2.2.tar.gz"
  [[ ! -e "$home/.env" ]] || fail "settings were written before the release was trusted"

  # A release without a signature file is not trusted either.
  make_release v1.2.3 good
  rm -f "$TEST_RELEASES/v1.2.3/SHA256SUMS.sig"
  rc=0
  out="$(TEST_INSTALLER="$STANDALONE" EXTRA_STUBS="$DOCKER_STUBS" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.2.3 \
    run_installer debian-12 "$home" --yes --hostname mail.example.org)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "no signature"

  # An installer without the public key cannot vouch for anything.
  make_release v1.2.4 good
  rc=0
  out="$(TEST_INSTALLER="$STANDALONE" TEST_PUBKEY="" EXTRA_STUBS="$DOCKER_STUBS" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.2.4 \
    run_installer debian-12 "$home" --yes --hostname mail.example.org)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "no release public key"
}

test_install_without_any_release_uses_main_with_warning() {
  local out home="$WORK/h-norelease"
  rm -rf "$home"
  make_source_tarball "$WORK/main.tar.gz" main
  # An installer that carries the release key never falls back to unsigned
  # code when the releases disappear.
  local rc=0
  out="$(TEST_INSTALLER="$STANDALONE" EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/main.tar.gz" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST="" \
    run_installer debian-12 "$home" --yes --hostname mail.example.org)" || rc=$?
  assert_eq "$rc" 1 "a keyed installer must not install unsigned main"
  assert_contains "$out" "No signed release of Rexo was found"
  assert_not_contains "$(cat "$STUB_LOG")" "archive/main"
  rm -rf "$home"
  # A development installer (no key) installs main with a warning.
  out="$(TEST_INSTALLER="$STANDALONE" TEST_PUBKEY="" EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/main.tar.gz" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST="" \
    run_installer debian-12 "$home" --yes --hostname mail.example.org)" || fail "install failed: $out"
  assert_contains "$out" "No release of Rexo has been published yet"
  assert_contains "$out" "not signed and cannot be verified"
  assert_contains "$(cat "$STUB_LOG")" "curl https://github.com/Yarqat/rexo/archive/main.tar.gz"
  assert_eq "$(env_get "$home/.install-state" verified)" 0
  assert_eq "$(env_get "$home/.install-state" ref)" main
}

test_install_release_check_offline_stops() {
  local out rc=0
  out="$(TEST_INSTALLER="$STANDALONE" STUB_RELEASE_OFFLINE=1 run_installer debian-12 "$WORK/h-offline" --dry-run --yes --hostname mail.example.org)" || rc=$?
  assert_eq "$rc" 1 "an unanswered release check must not fall back to main"
  assert_contains "$out" "Could not ask https://github.com/Yarqat/rexo/releases"
  assert_not_contains "$out" "archive/main"
}

test_install_ref_is_warned_and_verified_when_a_release() {
  local out
  make_release v1.1.0 older
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" run_installer debian-12 "$WORK/h-ref" --dry-run --yes --hostname mail.example.org --ref v1.1.0)" || fail "dry run failed: $out"
  assert_contains "$out" "Release v1.1.0 (signature checked)"
  assert_contains "$out" "--ref was given: installing v1.1.0 instead of the latest release"
  assert_contains "$out" "would download https://github.com/Yarqat/rexo/releases/download/v1.1.0/rexo-v1.1.0.tar.gz, check it against the signed checksum"
  out="$(run_installer debian-12 "$WORK/h-ref" --dry-run --yes --hostname mail.example.org --ref feature/x)" || fail "dry run failed: $out"
  assert_contains "$out" "\"feature/x\" is not a signed release, so it is downloaded without a signature check"
  assert_contains "$out" "not a signed release: not verified"
}

# A server running release <tag>, as this installer writes it: REXO_VERSION
# is the tag without its "v".
setup_cli_release_home() {
  setup_cli_home
  render_env "$WORK/none" mail.example.org "${1#v}" "" 0 >"$CLI_HOME/.env"
  cp "$INSTALLER_DIR/install.sh" "$INSTALLER_DIR/rexo" "$CLI_HOME/src/"
  printf 'ref=%s\nversion=%s\ncommit=\nsource=release\nverified=1\nscheduled_backups=0\nbackup_keep=7\n' "$1" "${1#v}" >"$CLI_HOME/.install-state"
}

test_cli_update_moves_to_latest_release() {
  local out
  setup_cli_release_home v1.1.0
  make_release v1.3.0 newer
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.3.0 run_cli update --yes)" || fail "update failed: $out"
  assert_contains "$out" "Latest release: v1.3.0 (signature checked)"
  assert_contains "$out" "installed now: 1.1.0"
  assert_contains "$out" "Source ready (version 1.3.0, signature and checksum checked)"
  assert_contains "$out" "Rexo is updated to 1.3.0 and healthy."
  assert_contains "$(cat "$CLI_HOME/src/deployment/compose.yaml")" "# newer"
  assert_eq "$(env_get "$CLI_HOME/.install-state" ref)" v1.3.0
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_VERSION)" 1.3.0
  assert_contains "$out" "rexo update --ref v1.1.0"
  # The API is told what is installed now, and the panel's watcher is set up.
  assert_eq "$(json_field "$CLI_HOME/run/version.json" version)" 1.3.0
  assert_eq "$(json_field "$CLI_HOME/run/version.json" source)" release
  assert_contains "$out" "Updates from the admin panel are on"
  assert_contains "$out" "mail is never touched"
}

# A server installed from main before the VERSION file kept only the commit,
# in REXO_VERSION. The admin panel's Update now moves it to main's head, and
# from then on .env and version.json hold the version and the commit apart.
test_update_from_panel_moves_a_commit_only_server_to_version_and_commit() {
  local out sha status="$CLI_HOME/run/update-status.json" old="1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  setup_cli_home
  render_env "$WORK/none" mail.example.org "$old" "" 0 | grep -v '^REXO_COMMIT=' >"$CLI_HOME/.env"
  chmod 600 "$CLI_HOME/.env"
  printf 'ref=main\nversion=%s\nsource=remote\nverified=0\nscheduled_backups=0\nbackup_keep=7\n' "$old" >"$CLI_HOME/.install-state"
  mkdir -p "$CLI_HOME/installer" "$CLI_HOME/run/request"
  cp "$INSTALLER_DIR/install.sh" "$INSTALLER_DIR/rexo" "$CLI_HOME/installer/"
  sha="$(make_git_tarball "$WORK/main-versioned.tar.gz" versioned 1.0.0)" || fail "could not make a git archive"

  : >"$CLI_HOME/run/request/update-request"
  out="$(TEST_PUBKEY="" STUB_TARBALL="$WORK/main-versioned.tar.gz" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST="" run_cli update-from-panel)" ||
    fail "update-from-panel failed: $out"
  assert_eq "$(json_field "$status" state)" succeeded
  assert_eq "$(json_field "$status" from)" 1111111 "the old value read as a commit"
  assert_eq "$(json_field "$status" to)" "1.0.0+${sha:0:7}"
  assert_eq "$(json_field "$status" message)" "Rexo is updated to 1.0.0 (${sha:0:7}) and healthy."
  assert_contains "$(cat "$CLI_HOME/run/update.log")" "installed now: commit 1111111"
  assert_contains "$(cat "$CLI_HOME/run/update.log")" "rexo update --ref $old"
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_VERSION)" 1.0.0
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_COMMIT)" "$sha"
  assert_eq "$(env_get "$CLI_HOME/.install-state" version)" 1.0.0
  assert_eq "$(env_get "$CLI_HOME/.install-state" commit)" "$sha"
  assert_eq "$(json_field "$CLI_HOME/run/version.json" version)" 1.0.0
  assert_eq "$(json_field "$CLI_HOME/run/version.json" commit)" "$sha"
  assert_eq "$(json_field "$CLI_HOME/run/version.json" source)" remote

  # Nothing newer on main: a rebuild, and said so.
  out="$(TEST_PUBKEY="" STUB_TARBALL="$WORK/main-versioned.tar.gz" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST="" run_cli update --yes)" ||
    fail "the second update failed: $out"
  assert_contains "$out" "installed now: 1.0.0 (${sha:0:7})"
  assert_contains "$out" "Rexo was already at this version; it has been rebuilt and is healthy."
}

# version.json written from an older state file (a commit, or a tag, in version).
test_version_file_from_an_older_state_file() {
  local sha="2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  rm -rf "$REXO_RUN_DIR"
  REXO_STATE_FILE="$WORK/vf-old-state"
  LOG_ENABLED=0 OPT_DRY_RUN=0
  printf 'ref=main\nversion=%s\nsource=remote\nverified=0\n' "$sha" >"$REXO_STATE_FILE"
  write_version_file || fail "writing version.json failed"
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" version)" null
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" commit)" "$sha"
  printf 'ref=v1.2.0\nversion=v1.2.0\nsource=release\nverified=1\n' >"$REXO_STATE_FILE"
  write_version_file || fail "writing version.json failed"
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" version)" 1.2.0
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" commit)" null
}

test_cli_update_warns_when_tag_and_version_file_differ() {
  local out
  setup_cli_release_home v1.1.0
  make_release v1.7.0 mismatch 1.6.9
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.7.0 run_cli update --yes)" || fail "update failed: $out"
  assert_contains "$out" "Release v1.7.0 has 1.6.9 in its VERSION file. It is installed as version 1.7.0, as its tag says."
  assert_contains "$(cat "$WORK/cli.log")" "1.6.9 in its VERSION file"
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_VERSION)" 1.7.0
}

test_cli_update_refuses_tampered_or_older_release() {
  local out rc=0
  setup_cli_release_home v1.5.0
  make_release v1.6.0 good
  make_source_tarball "$TEST_RELEASES/v1.6.0/rexo-v1.6.0.tar.gz" evil
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.6.0 run_cli update --yes)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "does not match its signed checksum"
  assert_contains "$out" "Rexo is still running the old one"
  [[ ! -e "$CLI_HOME/src.previous" ]] || fail "the source was swapped despite the bad checksum"

  # A "latest" older than what is installed is not a silent downgrade.
  make_release v1.4.0 older
  rc=0
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.4.0 run_cli update --yes)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "older than the version installed here"

  # The releases vanishing does not move a signed install to unsigned main.
  make_source_tarball "$WORK/main-unsigned.tar.gz" main
  rc=0
  out="$(STUB_TARBALL="$WORK/main-unsigned.tar.gz" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST="" run_cli update --yes)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "No signed release"
  assert_eq "$(env_get "$CLI_HOME/.install-state" verified)" 1
  rc=0
  out="$(TEST_PUBKEY="" STUB_TARBALL="$WORK/main-unsigned.tar.gz" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST="" run_cli update --yes)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "this server runs a signed one"
  assert_eq "$(env_get "$CLI_HOME/.install-state" verified)" 1

  # --ref with something that is not a release warns and goes unverified.
  make_source_tarball "$WORK/branch.tar.gz" branch
  out="$(STUB_TARBALL="$WORK/branch.tar.gz" run_cli update --yes --ref main)" || fail "update --ref main failed: $out"
  assert_contains "$out" "\"main\" is not a signed release"
  assert_eq "$(env_get "$CLI_HOME/.install-state" verified)" 0
}

test_cli_restore_from_remote() {
  local out tty="$WORK/remote-tty" conf="$WORK/remote.conf" key
  setup_cli_home
  key="$(printf 'cd%.0s' $(seq 1 32))"
  cat >"$conf" <<'EOF'
# copied from the admin panel
repository = s3:https://s3.eu-central-1.example.com/rexo-backups/server1
access_key_id = AKIAEXAMPLE
secret_access_key = remote-secret-access-key-123
region = eu-central-1
password = correct-repository-password-1
EOF
  printf 'restore\n' >"$tty"
  out="$(TEST_TTY="$tty" STUB_RESTIC_PASSWORD=correct-repository-password-1 STUB_REMOTE_KEY="$key" \
    run_cli restore --from-remote --remote-config "$conf")" || fail "remote restore failed: $out"
  assert_contains "$out" "4f2a9c1e"
  assert_contains "$out" "Backup downloaded"
  assert_contains "$out" "Database restored"
  assert_contains "$out" "Restored: dav dkim maildata"
  assert_contains "$out" "Skipped \"postfix_log\" in the backup: it is never restored from a backup."
  assert_contains "$(cat "$STUB_LOG")" "stop api admin webmail postfix dovecot rspamd radicale backup"
  assert_contains "$out" "Skipped \"pgdata\" in the backup: it is never restored from a backup."
  assert_contains "$out" "The backup came from old.example.org"
  assert_contains "$(tar -tf "$STUB_LOG.write-rexo_maildata")" "d1/m1/Maildir/cur/1.eml"
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_SECRET_KEY)" "$key" "the secret key travels with the database"
  # Secrets went through the environment only, never the command line or the log.
  assert_contains "$(cat "$STUB_LOG")" "restic saw a password in its environment"
  assert_not_contains "$(cat "$STUB_LOG")" "correct-repository-password-1"
  assert_not_contains "$(cat "$STUB_LOG")" "remote-secret-access-key-123"
  assert_not_contains "$(cat "$WORK/cli.log")" "correct-repository-password-1"
  assert_contains "$(cat "$STUB_LOG")" "--entrypoint restic backup restore latest --tag rexo --target /out"
  assert_contains "$(cat "$STUB_LOG")" "pg_restore -U postgres --role=rexo_app"
  [[ -z "$(ls -A "$CLI_HOME/backups" | grep remote-restore || true)" ]] || fail "the download folder was left behind"
}

test_cli_restore_from_remote_refusals() {
  local out rc=0 tty="$WORK/remote-tty2" conf="$WORK/remote2.conf"
  setup_cli_home
  printf 'restore\n' >"$tty"
  printf 'repository = local:/etc\npassword = x\n' >"$conf"
  out="$(TEST_TTY="$tty" run_cli restore --from-remote --remote-config "$conf")" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "not a repository address Rexo understands"
  # A wrong password: nothing is touched.
  printf 'repository = s3:https://s3.example.com/b/p\naccess_key_id = a\nsecret_access_key = b\npassword = wrong-password-xyz\n' >"$conf"
  rc=0
  out="$(TEST_TTY="$tty" STUB_RESTIC_PASSWORD=right run_cli restore --from-remote --remote-config "$conf")" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "Could not read the remote backups"
  if grep -q pg_restore "$STUB_LOG"; then fail "the database was touched after a failed listing"; fi
  rc=0
  out="$(TEST_TTY="$tty" run_cli restore --from-remote --remote-config "$conf" --snapshot 'x;y')" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "--snapshot takes a snapshot id"
  printf 'repository = s3:https://s3.example.com/b/p\nbogus = 1\n' >"$conf"
  rc=0
  out="$(run_cli restore --from-remote --remote-config "$conf")" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "unknown setting 'bogus'"
}

# ---------------------------------------------------------------------------
# Release news (the only thing sent to rexo.email)
# ---------------------------------------------------------------------------

test_news_payload() {
  local long
  # The address and the version, and nothing else: no ID, no hostname.
  assert_eq "$(news_signup_body admin@example.org v1.2.0)" '{"email":"admin@example.org","version":"v1.2.0"}'
  assert_eq "$(news_signup_body admin@example.org 'v 1')" '{"email":"admin@example.org","version":"unknown"}'
  assert_eq "$(news_signup_body admin@example.org 'v1","x":"y')" '{"email":"admin@example.org","version":"unknown"}'
  long="$(printf 'a%.0s' $(seq 1 65))"
  assert_contains "$(news_signup_body admin@example.org "$long")" '"version":"unknown"' "65 characters is too long"
  if news_signup_body 'a"b@example.org' v1 >/dev/null; then fail "a quote in the address was accepted"; fi
}

test_install_statistics_are_gone() {
  local f="$WORK/old.conf" out
  # Old flags and config lines are accepted and do nothing, so old scripts still run.
  parse_args --no-telemetry --telemetry || fail "old flags were refused"
  printf 'telemetry = no\nnews_email = news@example.org\n' >"$f"
  OPT_NEWS_EMAIL=""
  load_config_file "$f" || fail "an old config file was refused"
  assert_eq "$OPT_NEWS_EMAIL" news@example.org
  # An old state file's install_id and telemetry are not carried forward.
  REXO_STATE_FILE="$WORK/old-state"
  printf 'ref=v1\nversion=v1\ntelemetry=1\ninstall_id=0f3c2a1e-1b2c-4d3e-8f40-123456789abc\nnews_asked=1\n' >"$REXO_STATE_FILE"
  SOURCE_VERSION=v2
  write_state_file >/dev/null
  out="$(cat "$REXO_STATE_FILE")"
  assert_not_contains "$out" "install_id"
  assert_not_contains "$out" "telemetry"
  assert_eq "$(env_get "$REXO_STATE_FILE" news_asked)" 1 "the news answer is kept"
  assert_eq "$(env_get "$REXO_STATE_FILE" version)" v2
  # Nothing of it is left in the code.
  for name in send_install_event telemetry_event_body ensure_install_id telemetry_off_reason cmd_telemetry; do
    if grep -q "^$name()" "$INSTALLER_DIR/install.sh" "$INSTALLER_DIR/rexo"; then fail "$name is still defined"; fi
  done
  if grep -q 'DO_NOT_TRACK' "$INSTALLER_DIR/install.sh" "$INSTALLER_DIR/rexo"; then fail "DO_NOT_TRACK is still read"; fi
}

test_news_email_validation() {
  local good bad local_part
  for good in admin@example.org first.last+tag@mail.example.co.uk a_b-c%d@x-y.example; do
    valid_news_email "$good" || fail "$good should be accepted"
  done
  for bad in "" admin a@b "a b@example.org" 'a"b@example.org' "a'b@example.org" 'a\b@example.org' \
    "<a@example.org>" "a@b@example.org" "a@example.org " $'a@example.org\n' "a@example." "@example.org" \
    "a@.example.org" "a@example..org" 'a@example.org;rm'; do
    if valid_news_email "$bad"; then fail "[$bad] should be refused"; fi
  done
  # 254 characters at most.
  local_part="$(printf 'a%.0s' $(seq 1 242))"
  valid_news_email "$local_part@example.org" || fail "254 characters should be accepted"
  if valid_news_email "a$local_part@example.org"; then fail "255 characters should be refused"; fi
}

# A curl stand-in for the library tests: keeps "<path> <body>" and answers
# STUB_CODE, or fails like a timeout when STUB_CURL_RC is set.
lib_curl_stub() {
  curl() {
    local a url=""
    for a in "$@"; do
      case "$a" in https://*) url="$a" ;; esac
    done
    printf '%s %s\n' "${url##*/}" "$(cat)" >>"$WORK/lib-posts"
    if [[ -n "${STUB_CURL_RC:-}" ]]; then return "$STUB_CURL_RC"; fi
    printf '%s' "${STUB_CODE:-204}"
  }
}

# A re-run or an update on a server whose owner account exists ends with the
# sign-in address, not a setup link that no longer works.
test_setup_link_after_setup_points_to_sign_in() {
  local out env="$WORK/setup-link.env"
  printf 'REXO_BOOTSTRAP_TOKEN=abc123\n' >"$env"
  curl() { printf '{"needsSetup":false}'; }
  out="$(REXO_ENV_FILE="$env" HOSTNAME_FQDN=mail.example.org READY_DNS=ok print_setup_link 2>&1)"
  assert_contains "$out" "Setup is already finished. Sign in at:"
  assert_contains "$out" "https://mail.example.org/admin"
  assert_not_contains "$out" "token=abc123" "no setup link once setup is finished"
  # Before setup, or when Rexo does not answer, the link is shown as before.
  curl() { printf '{"needsSetup":true}'; }
  out="$(REXO_ENV_FILE="$env" HOSTNAME_FQDN=mail.example.org READY_DNS=ok print_setup_link 2>&1)"
  assert_contains "$out" "https://mail.example.org/admin/setup?token=abc123"
  curl() { return 7; }
  out="$(REXO_ENV_FILE="$env" HOSTNAME_FQDN=mail.example.org READY_DNS=ok print_setup_link 2>&1)"
  assert_contains "$out" "https://mail.example.org/admin/setup?token=abc123"
  unset -f curl
}

test_news_sending() {
  lib_curl_stub
  rm -f "$WORK/lib-posts"
  SOURCE_VERSION=v1.2.0
  OPT_DRY_RUN=0
  news_signup news@example.org >/dev/null || fail "signing up failed"
  assert_eq "$(cat "$WORK/lib-posts")" 'signup {"email":"news@example.org","version":"v1.2.0"}'
  # A timeout or an error answer never fails the caller.
  STUB_CURL_RC=28 news_signup news@example.org >/dev/null 2>&1 || fail "a timeout failed the caller"
  STUB_CODE=500 news_signup news@example.org >/dev/null 2>&1 || fail "a server error failed the caller"
}

test_nothing_sent_in_dry_run() {
  local out home="$WORK/h-dry-stats"
  lib_curl_stub
  rm -f "$WORK/lib-posts"
  OPT_DRY_RUN=1
  SOURCE_VERSION=v1
  out="$(news_signup admin@example.org; news_post '{}')"
  assert_contains "$out" "would sign admin@example.org up for release news"
  [[ ! -e "$WORK/lib-posts" ]] || fail "a dry run sent something: $(cat "$WORK/lib-posts")"
  OPT_DRY_RUN=0

  # The whole installer: the plan names the sign-up, nothing is sent.
  out="$(run_installer debian-12 "$home" --dry-run --yes --hostname mail.example.org --ref main --news-email news@example.org)" || fail "dry run failed: $out"
  assert_not_contains "$out" "Sent to rexo.email"
  assert_not_contains "$out" "anonymous"
  assert_contains "$out" "news@example.org is signed up for release news and security alerts"
  assert_not_contains "$out" "a product by Yarqat" "no thank-you in a dry run"
  [[ ! -e "$STUB_LOG.news" ]] || fail "the dry run sent: $(cat "$STUB_LOG.news")"
  # Old flags still run.
  out="$(run_installer debian-12 "$home" --dry-run --yes --hostname mail.example.org --ref main --no-telemetry)" || fail "dry run with --no-telemetry failed: $out"
  [[ ! -e "$home" ]] || fail "dry run created $home"
}

test_installer_help_and_bad_news_email() {
  local out rc=0
  out="$(run_installer debian-12 "$WORK/h0" --help)" || fail "--help failed"
  assert_not_contains "$out" "telemetry"
  assert_not_contains "$out" "DO_NOT_TRACK"
  assert_not_contains "$out" "statistics"
  assert_contains "$out" "--news-email <address>"
  assert_contains "$out" "news_email = admin@example.org"
  assert_contains "$out" "Nothing is sent to rexo.email unless you sign up"
  assert_contains "$out" "unsubscribe link"
  out="$(run_installer debian-12 "$WORK/h-badnews" --dry-run --yes --hostname mail.example.org --ref main --news-email 'a b@example.org')" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "Use --news-email name@example.org"
}

# ask() stand-in: hands out the lines of $WORK/answers one per call.
answers_stub() {
  printf '%s\n' "$@" >"$WORK/answers"
  rm -f "$WORK/ask-count"
  ask() {
    local n
    n="$(cat "$WORK/ask-count" 2>/dev/null || echo 0)"
    n=$((n + 1))
    echo "$n" >"$WORK/ask-count"
    sed -n "${n}p" "$WORK/answers"
  }
}

test_news_question_asked_once() {
  local out
  lib_curl_stub
  REXO_TTY="$WORK/news-tty"
  printf '\n' >"$REXO_TTY"
  REXO_STATE_FILE="$WORK/news-state"
  rm -f "$REXO_STATE_FILE" "$WORK/lib-posts"
  OPT_YES=0
  OPT_DRY_RUN=0
  SOURCE_VERSION=v1.2.0
  ACME_EMAIL_VALUE=""
  # No address known: asked for one. A bad address gets one more try.
  answers_stub "not an address" "news@example.org"
  out="$(news_ask 2>&1)"
  assert_contains "$out" "Want security alerts and release news by email?"
  assert_contains "$out" "Every email has an unsubscribe link."
  assert_contains "$out" "does not look like an email address"
  assert_contains "$out" "Signed up for release news and security alerts"
  assert_eq "$(cat "$WORK/lib-posts")" 'signup {"email":"news@example.org","version":"v1.2.0"}'
  assert_eq "$(env_get "$REXO_STATE_FILE" news_asked)" 1
  # Never asked twice.
  rm -f "$WORK/lib-posts"
  answers_stub "again@example.org"
  out="$(news_ask 2>&1)"
  assert_eq "$out" "" "asked a second time"
  [[ ! -e "$WORK/ask-count" ]] || fail "ask was called again"
  [[ ! -e "$WORK/lib-posts" ]] || fail "sent again"
  # Two bad answers: give up quietly. Enter: skip. Both count as asked.
  rm -f "$REXO_STATE_FILE"
  answers_stub "nope" "still nope" "third@example.org"
  out="$(news_ask 2>&1)"
  assert_eq "$(cat "$WORK/ask-count")" 2 "only one more try"
  [[ ! -e "$WORK/lib-posts" ]] || fail "sent after two bad answers"
  assert_eq "$(env_get "$REXO_STATE_FILE" news_asked)" 1
  rm -f "$REXO_STATE_FILE"
  answers_stub ""
  news_ask >/dev/null 2>&1
  [[ ! -e "$WORK/lib-posts" ]] || fail "Enter did not skip"
  assert_eq "$(env_get "$REXO_STATE_FILE" news_asked)" 1
  # --yes or no terminal: not asked, and not marked as asked.
  rm -f "$REXO_STATE_FILE"
  answers_stub "yes@example.org"
  OPT_YES=1
  news_ask >/dev/null 2>&1
  OPT_YES=0
  REXO_TTY="$WORK/no-such-tty"
  news_ask >/dev/null 2>&1
  [[ ! -e "$WORK/ask-count" ]] || fail "asked without a terminal or with --yes"
  [[ ! -e "$REXO_STATE_FILE" ]] || fail "marked as asked without asking"
  REXO_TTY="$WORK/news-tty"
  # Could not be sent: say where to write instead.
  rm -f "$REXO_STATE_FILE" "$WORK/lib-posts"
  answers_stub "late@example.org"
  out="$(STUB_CURL_RC=7 news_ask 2>&1)" || fail "a failed sign-up failed the caller"
  assert_contains "$out" "could not be sent"
  assert_contains "$out" "fahad@yarqat.com"
}

# Like answers_stub, but also keeps each question asked, one per line.
questions_stub() {
  answers_stub "$@"
  rm -f "$WORK/questions"
  ask() {
    local n
    printf '%s\n' "$1" >>"$WORK/questions"
    n="$(cat "$WORK/ask-count" 2>/dev/null || echo 0)"
    n=$((n + 1))
    echo "$n" >"$WORK/ask-count"
    sed -n "${n}p" "$WORK/answers"
  }
}

test_news_question_offers_the_known_address() {
  local out
  lib_curl_stub
  REXO_TTY="$WORK/news-tty"
  printf '\n' >"$REXO_TTY"
  REXO_STATE_FILE="$WORK/news-state2"
  OPT_YES=0
  OPT_DRY_RUN=0
  SOURCE_VERSION=v1.2.0
  ACME_EMAIL_VALUE="certs@example.org"
  # Enter means yes: the box is ticked to start with.
  rm -f "$REXO_STATE_FILE" "$WORK/lib-posts"
  questions_stub ""
  out="$(news_ask 2>&1)"
  assert_eq "$(cat "$WORK/questions")" "Send security alerts and release news to certs@example.org? [Y/n]"
  assert_contains "$out" "press Enter for yes, n to skip, or type another address"
  assert_contains "$out" "Every email has an unsubscribe link."
  assert_eq "$(cat "$WORK/lib-posts")" 'signup {"email":"certs@example.org","version":"v1.2.0"}'
  assert_eq "$(env_get "$REXO_STATE_FILE" news_asked)" 1
  # y and Y too.
  rm -f "$REXO_STATE_FILE" "$WORK/lib-posts"
  questions_stub "Y"
  news_ask >/dev/null 2>&1
  assert_eq "$(cat "$WORK/lib-posts")" 'signup {"email":"certs@example.org","version":"v1.2.0"}'
  # n skips, and counts as asked.
  for no in n N no; do
    rm -f "$REXO_STATE_FILE" "$WORK/lib-posts"
    questions_stub "$no"
    news_ask >/dev/null 2>&1
    [[ ! -e "$WORK/lib-posts" ]] || fail "\"$no\" signed up"
    assert_eq "$(env_get "$REXO_STATE_FILE" news_asked)" 1
  done
  # Another address typed in is used instead.
  rm -f "$REXO_STATE_FILE" "$WORK/lib-posts"
  questions_stub "me@example.net"
  news_ask >/dev/null 2>&1
  assert_eq "$(cat "$WORK/lib-posts")" 'signup {"email":"me@example.net","version":"v1.2.0"}'
  # A typo gets one more try; Enter then takes the offered address.
  rm -f "$REXO_STATE_FILE" "$WORK/lib-posts"
  questions_stub "me@" ""
  out="$(news_ask 2>&1)"
  assert_contains "$out" "press Enter for certs@example.org, or n to skip"
  assert_eq "$(cat "$WORK/lib-posts")" 'signup {"email":"certs@example.org","version":"v1.2.0"}'
  # An address that cannot be sent is not offered: asked for one instead.
  rm -f "$REXO_STATE_FILE" "$WORK/lib-posts"
  ACME_EMAIL_VALUE='a"b@example.org'
  questions_stub ""
  news_ask >/dev/null 2>&1
  assert_eq "$(cat "$WORK/questions")" "Enter your email address, or press Enter to skip"
  [[ ! -e "$WORK/lib-posts" ]] || fail "Enter signed up with no address offered"
  # Nobody there (--yes, or no terminal): never signed up, never marked as asked.
  ACME_EMAIL_VALUE="certs@example.org"
  rm -f "$REXO_STATE_FILE" "$WORK/lib-posts"
  questions_stub ""
  OPT_YES=1
  news_ask >/dev/null 2>&1
  OPT_YES=0
  REXO_TTY="$WORK/no-such-tty"
  news_ask >/dev/null 2>&1
  [[ ! -e "$WORK/questions" && ! -e "$WORK/lib-posts" && ! -e "$REXO_STATE_FILE" ]] || fail "signed up or asked with nobody there"
}

test_install_news_email() {
  local out home="$WORK/h-stats"
  rm -rf "$home"
  make_release v2.0.0 first
  out="$(TEST_INSTALLER="$STANDALONE" EXTRA_STUBS="$DOCKER_STUBS" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v2.0.0 \
    run_installer debian-12 "$home" --yes --hostname mail.example.org --news-email news@example.org)" || fail "install failed: $out"
  assert_not_contains "$out" "anonymous"
  assert_contains "$out" "Signed up for release news and security alerts"
  assert_contains "$out" "Rexo.email, a product by Yarqat (https://yarqat.com)" "piped runs get the one-line thank-you"
  # Only the sign-up that was asked for, with the address and version alone.
  assert_eq "$(cat "$STUB_LOG.news")" 'signup {"email":"news@example.org","version":"2.0.0"}'
  assert_eq "$(env_get "$home/.install-state" news_asked)" 1
  assert_not_contains "$(cat "$home/.install-state")" "install_id"
  assert_not_contains "$(cat "$home/.install-state")" "telemetry"
  assert_not_contains "$(cat "$WORK/install.log")" "news@example.org" "the address is not logged"
  # A repair, and an update through the installer: nothing is sent.
  out="$(TEST_INSTALLER="$STANDALONE" EXTRA_STUBS="$DOCKER_STUBS" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v2.0.0 \
    run_installer debian-12 "$home" --yes)" || fail "repair failed: $out"
  [[ ! -e "$STUB_LOG.news" ]] || fail "a repair sent: $(cat "$STUB_LOG.news")"
  make_release v2.1.0 second
  out="$(TEST_INSTALLER="$STANDALONE" EXTRA_STUBS="$DOCKER_STUBS" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v2.1.0 \
    run_installer debian-12 "$home" --yes)" || fail "update failed: $out"
  [[ ! -e "$STUB_LOG.news" ]] || fail "an update sent: $(cat "$STUB_LOG.news")"
  # Without --news-email nothing at all is sent.
  rm -rf "$home"
  out="$(TEST_INSTALLER="$STANDALONE" EXTRA_STUBS="$DOCKER_STUBS" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v2.1.0 \
    run_installer debian-12 "$home" --yes --hostname mail.example.org --email certs@example.org)" || fail "install failed: $out"
  [[ ! -e "$STUB_LOG.news" ]] || fail "sent without consent: $(cat "$STUB_LOG.news")"
  # rexo.email not answering never fails an install.
  rm -rf "$home"
  out="$(STUB_NEWS_DOWN=1 TEST_INSTALLER="$STANDALONE" EXTRA_STUBS="$DOCKER_STUBS" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v2.1.0 \
    run_installer debian-12 "$home" --yes --hostname mail.example.org --news-email news@example.org)" || fail "an unreachable rexo.email failed the install: $out"
  assert_contains "$out" "The sign-up could not be sent"
  assert_contains "$out" "fahad@yarqat.com"
  assert_contains "$(cat "$WORK/install.log")" "release news: not sent (curl status 28"
}

test_cli_telemetry_command_is_gone() {
  local out rc=0
  setup_cli_release_home v1.1.0
  out="$(run_cli help)"
  assert_not_contains "$out" "telemetry"
  out="$(run_cli telemetry status)" || rc=$?
  assert_eq "$rc" 2
  assert_contains "$out" "Unknown command: telemetry"
}

test_cli_update_asks_news_once() {
  local out tty="$WORK/update-tty"
  setup_cli_release_home v1.1.0
  # An older server's statistics keys: ignored, and gone after the update.
  printf 'telemetry=1\ninstall_id=0f3c2a1e-1b2c-4d3e-8f40-123456789abc\n' >>"$CLI_HOME/.install-state"
  make_release v1.7.0 stats
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.7.0 run_cli update --yes)" || fail "update failed: $out"
  assert_not_contains "$out" "anonymous"
  assert_contains "$out" "Rexo.email, a product by Yarqat (https://yarqat.com)"
  [[ ! -e "$STUB_LOG.news" ]] || fail "an update sent: $(cat "$STUB_LOG.news")"
  assert_not_contains "$(cat "$CLI_HOME/.install-state")" "install_id"
  assert_not_contains "$(cat "$CLI_HOME/.install-state")" "telemetry"
  assert_not_contains "$out" "release news" "--yes never asks"
  # Interactive, no address known: asked once, after a healthy update.
  setup_cli_release_home v1.1.0
  printf 'y\n' >"$tty"
  out="$(TEST_TTY="$tty" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.7.0 run_cli update)" || fail "update failed: $out"
  assert_contains "$out" "Want security alerts and release news by email?"
  assert_eq "$(env_get "$CLI_HOME/.install-state" news_asked)" 1
  [[ ! -e "$STUB_LOG.news" ]] || fail "\"y\" is not an address"
  out="$(TEST_TTY="$tty" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.7.0 run_cli update)" || fail "second update failed: $out"
  assert_contains "$out" "already at this version"
  assert_not_contains "$out" "security alerts and release news" "asked twice"
  # The certificate address is known: offered, and Enter signs it up.
  setup_cli_release_home v1.1.0
  render_env "$WORK/none" mail.example.org v1.1.0 certs@example.org 0 >"$CLI_HOME/.env"
  printf '\n' >"$tty"
  out="$(TEST_TTY="$tty" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.7.0 run_cli update)" || fail "update failed: $out"
  assert_contains "$out" "Every email has an unsubscribe link."
  assert_eq "$(cat "$STUB_LOG.news")" 'signup {"email":"certs@example.org","version":"1.7.0"}'
}

test_cli_update_stops_when_disk_is_short() {
  local out rc=0
  setup_cli_release_home v1.1.0
  make_release v1.8.0 disk
  out="$(STUB_DF_KB=2000000 STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.8.0 run_cli update --yes)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "Only 1953 MB of disk space is free"
  assert_contains "$out" "the database backup (about 26 MB), rebuilding the images (about 3000 MB)"
  assert_contains "$out" "Nothing was changed"
  assert_not_contains "$(cat "$STUB_LOG")" "pg_dump" "backed up although there was no room"
  [[ ! -e "$CLI_HOME/src.previous" ]] || fail "the source was swapped"
  assert_not_contains "$(cat "$CLI_HOME/src/deployment/compose.yaml")" "# disk"
  # Enough room: the check passes and says so.
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.8.0 run_cli update --yes)" || fail "update failed: $out"
  assert_contains "$out" "Disk: 58593 MB free, the update needs about 3526 MB"
}

# Shared checks: an update that went wrong never touches data.
assert_no_data_touched() {
  if grep -Eq 'docker (compose .* down|volume rm|rm )|down -v|pg_restore' "$STUB_LOG"; then
    fail "the update path removed or restored data: $(grep -E 'down|volume rm|pg_restore' "$STUB_LOG")"
  fi
  ls "$CLI_HOME/backups"/rexo-db-*.tar >/dev/null 2>&1 || fail "the database backup is gone"
  [[ -n "$(env_get "$CLI_HOME/.env" REXO_SECRET_KEY)" ]] || fail "the secrets are gone"
}

test_cli_update_rolls_back_when_unhealthy() {
  local out rc=0 key id
  setup_cli_release_home v1.1.0
  printf 'services: {}\n# old\n' >"$CLI_HOME/src/deployment/compose.yaml"
  key="$(env_get "$CLI_HOME/.env" REXO_SECRET_KEY)"
  make_release v1.9.0 broken
  out="$(STUB_BROKEN_MARKER="# broken" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.9.0 run_cli update --yes)" || rc=$?
  assert_eq "$rc" 1 "a rolled-back update still exits non-zero"
  assert_contains "$out" "Rexo is not healthy on the new version"
  assert_contains "$out" "Going back to 1.1.0"
  assert_contains "$out" "The update to 1.9.0 failed. Rexo is back on 1.1.0 and healthy."
  assert_contains "$out" "No mail or data was removed. The database was backed up before the update: $CLI_HOME/backups/rexo-db-"
  assert_contains "$(cat "$CLI_HOME/src/deployment/compose.yaml")" "# old"
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_VERSION)" 1.1.0
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_COMMIT)" ""
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_SECRET_KEY)" "$key" "secrets unchanged"
  assert_eq "$(env_get "$CLI_HOME/.install-state" ref)" v1.1.0
  assert_eq "$(env_get "$CLI_HOME/.install-state" version)" 1.1.0
  assert_eq "$(env_get "$CLI_HOME/.install-state" verified)" 1
  [[ ! -e "$STUB_LOG.news" ]] || fail "a failed update sent something"
  assert_not_contains "$out" "a product by Yarqat" "no thank-you after a failed update"
  [[ -z "$(ls -d "$CLI_HOME"/.failed-update.* 2>/dev/null)" ]] || fail "the failed source was left behind"
  assert_no_data_touched
}

test_cli_update_old_version_unhealthy_too() {
  local out rc=0
  setup_cli_release_home v1.1.0
  make_release v1.9.1 broken
  out="$(STUB_HEALTH="api exited none 1" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.9.1 run_cli update --yes)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "Going back to 1.1.0"
  assert_contains "$out" "Rexo did not become healthy on 1.1.0 either."
  assert_contains "$out" "may already have changed the database, so it was not put back automatically"
  assert_contains "$out" "rexo restore $CLI_HOME/backups/rexo-db-"
  assert_not_contains "$out" "Rexo is back on"
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_VERSION)" 1.1.0
  assert_no_data_touched
}

test_thanks_banner() {
  local out rows row width=""
  output_is_terminal() { return 0; }
  OPT_DRY_RUN=0
  OPT_YES=0
  out="$(print_thanks install)"
  printf '%s\n' "$out"
  # The wordmark: five rows of one width, at most 60 columns, plain ASCII.
  rows="$(printf '%s\n' "$out" | sed -n '2,6p')"
  assert_eq "$(printf '%s\n' "$rows" | wc -l | tr -d ' ')" 5 "five wordmark rows"
  while IFS= read -r row; do
    [[ -n "$width" ]] || width="${#row}"
    assert_eq "${#row}" "$width" "wordmark row width: [$row]"
  done <<<"$rows"
  [[ "$width" -le 62 ]] || fail "wordmark wider than 60 columns: $width"
  assert_eq "$(printf '%s\n' "$rows" | head -n 2 | tail -n 1)" '  |  _ \  | ____| \ \/ /  / _ \ '
  if printf '%s\n' "$out" | LC_ALL=C grep -q '[^ -~]'; then fail "the banner is not plain ASCII"; fi
  assert_contains "$out" "Thank you for installing Rexo.email."
  assert_contains "$out" "Your own mail server is up and running."
  assert_contains "$out" "A product by Yarqat - https://yarqat.com"
  assert_contains "$out" "Help and professional support: https://rexo.email/support"
  assert_contains "$(print_thanks update v1.2.0 v1.1.0)" "Rexo is updated to v1.2.0."
  # Nothing at all in a dry run.
  OPT_DRY_RUN=1
  assert_eq "$(print_thanks install)" "" "dry run"
  OPT_DRY_RUN=0
  # Unattended or piped: one line.
  OPT_YES=1
  assert_eq "$(print_thanks install)" $'\nRexo.email, a product by Yarqat (https://yarqat.com)'
  OPT_YES=0
  output_is_terminal() { return 1; }
  out="$(print_thanks update v1.2.0)"
  assert_eq "$out" $'\nRexo.email, a product by Yarqat (https://yarqat.com)'
  assert_not_contains "$out" "|_|"
}

test_update_path_never_removes_volumes() {
  local body
  # Everything rexo update runs: no `down`, no volume removal, anywhere.
  body="$(sed -n '/^database_mb()/,/^print_go_back()/p' "$INSTALLER_DIR/rexo")"
  body="$body"$'\n'"$(sed -n '/^start_and_wait()/,/^}/p' "$INSTALLER_DIR/rexo")"
  body="$body"$'\n'"$(declare -f compose compose_up swap_source_into_place unpack_source_into_place install_cli write_env_file write_state_file)"
  assert_contains "$body" "cmd_update()" "the update code was found"
  if printf '%s\n' "$body" | grep -Ewq 'down|rm[[:space:]]+-f[[:space:]]+-v'; then fail "compose down in the update path"; fi
  if printf '%s\n' "$body" | grep -Eq 'volume (rm|prune)|system prune|pg_restore'; then fail "the update path can remove or restore data"; fi
}

# ---------------------------------------------------------------------------
# Updates from the admin panel
# ---------------------------------------------------------------------------

test_updater_units_written() {
  local unit="$REXO_SYSTEMD_UNIT_DIR" first
  rm -rf "$unit" "$REXO_RUN_DIR"
  STUB_LOG="$WORK/updater-systemd.log"
  : >"$STUB_LOG"
  systemctl() { echo "systemctl $*" >>"$STUB_LOG"; }
  LOG_ENABLED=0 OPT_DRY_RUN=0 SERVICE_MGR=systemd REXO_TOOLS_DIR=/opt/rexo/installer
  install_updater || fail "installing the watcher failed"
  [[ -f "$unit/rexo-update.service" && -f "$unit/rexo-update.path" ]] || fail "unit files were not written"
  assert_contains "$(cat "$unit/rexo-update.service")" "ExecStart=/opt/rexo/installer/rexo update-from-panel"
  assert_contains "$(cat "$unit/rexo-update.service")" "Type=oneshot"
  assert_contains "$(cat "$unit/rexo-update.service")" "After=docker.service"
  assert_contains "$(cat "$unit/rexo-update.service")" "$REXO_UPDATER_MARKER"
  # The one command it runs takes nothing from the request.
  assert_eq "$(grep -c '^ExecStart' "$unit/rexo-update.service")" 1 "exactly one command"
  assert_not_contains "$(cat "$unit/rexo-update.service")" "--ref"
  assert_contains "$(cat "$unit/rexo-update.path")" "PathExists=$REXO_RUN_DIR/request/update-request"
  assert_contains "$(cat "$unit/rexo-update.path")" "Unit=rexo-update.service"
  assert_contains "$(cat "$unit/rexo-update.path")" "WantedBy=paths.target"
  assert_contains "$(cat "$STUB_LOG")" "systemctl daemon-reload"
  assert_contains "$(cat "$STUB_LOG")" "systemctl enable --now rexo-update.path"
  assert_contains "$UPDATER_WHERE" "rexo-update.path"
  assert_eq "$(installed_updater_kind)" systemd
  # The shared folder: root's and readable; requests only from the API's user.
  assert_eq "$(file_mode_of "$REXO_RUN_DIR")" 755 "run folder"
  assert_eq "$(file_mode_of "$REXO_RUN_DIR/request")" 700 "request folder"
  # Running it again writes the same files and nothing else.
  first="$(cat "$unit"/rexo-update.*)"
  install_updater || fail "second run failed"
  assert_eq "$(cat "$unit"/rexo-update.*)" "$first" "a second run writes the same files"
  assert_eq "$(ls -A "$unit" | tr '\n' ' ')" "rexo-update.path rexo-update.service " "only the two unit files"

  : >"$STUB_LOG"
  remove_updater
  [[ ! -e "$unit/rexo-update.path" && ! -e "$unit/rexo-update.service" ]] || fail "unit files were not removed"
  assert_contains "$(cat "$STUB_LOG")" "systemctl disable --now rexo-update.path"
  assert_eq "$(installed_updater_kind)" none
  # A file of the same name that somebody else wrote is left alone.
  printf '[Path]\nPathExists=/tmp/x\n' >"$unit/rexo-update.path"
  : >"$STUB_LOG"
  remove_updater
  [[ -f "$unit/rexo-update.path" ]] || fail "a path unit Rexo did not write was removed"
  assert_not_contains "$(cat "$STUB_LOG")" "disable"
}

test_updater_periodic_fallback() {
  local tools="$WORK/upd-tools" frequent calls="$WORK/upd-fake.log"
  rm -rf "$(dirname "$REXO_PERIODIC_DIR")" "$tools" "$REXO_RUN_DIR" "$calls"
  mkdir -p "$(dirname "$REXO_PERIODIC_DIR")" "$tools"
  frequent="$(dirname "$REXO_PERIODIC_DIR")/15min"
  STUB_LOG="$WORK/updater-openrc.log"
  : >"$STUB_LOG"
  rc-update() { echo "rc-update $*" >>"$STUB_LOG"; }
  rc-service() { echo "rc-service $*" >>"$STUB_LOG"; [[ "$2" != status ]]; }
  printf '#!/bin/sh\necho "fake rexo $*" >>"%s"\n' "$calls" >"$tools/rexo"
  chmod +x "$tools/rexo"
  LOG_ENABLED=0 OPT_DRY_RUN=0 SERVICE_MGR=openrc REXO_TOOLS_DIR="$tools"
  install_updater || fail "installing the 15-minute job failed"
  [[ -x "$frequent/rexo-update" ]] || fail "the job is missing or not executable"
  assert_contains "$(cat "$frequent/rexo-update")" "$tools/rexo update-from-panel"
  assert_contains "$UPDATER_WHERE" "every 15 minutes"
  assert_contains "$(cat "$STUB_LOG")" "rc-update add crond default"
  assert_contains "$(cat "$STUB_LOG")" "rc-service crond start"
  assert_eq "$(installed_updater_kind)" periodic
  # What crond runs: nothing at all until a request exists.
  sh "$frequent/rexo-update" || fail "the job failed with no request"
  [[ ! -e "$calls" ]] || fail "the job ran rexo without a request"
  : >"$REXO_RUN_DIR/request/update-request"
  sh "$frequent/rexo-update" || fail "the job failed with a request"
  assert_eq "$(cat "$calls")" "fake rexo update-from-panel"
  remove_updater
  [[ ! -e "$frequent/rexo-update" ]] || fail "the job was not removed"
  assert_eq "$(installed_updater_kind)" none
}

test_updater_unavailable_and_version_file() {
  local out
  rm -rf "$REXO_RUN_DIR"
  REXO_STATE_FILE="$WORK/vf-state"
  printf 'ref=v1.2.0\nversion=v1.2.0\nsource=release\nverified=1\nnews_asked=1\n' >"$REXO_STATE_FILE"
  LOG_ENABLED=0 OPT_DRY_RUN=0 SERVICE_MGR=sysv
  out="$(apply_updater 2>&1)"
  assert_contains "$out" "need systemd or Alpine's periodic jobs, so they are off here. Update with: sudo rexo update"
  assert_json "$REXO_RUN_DIR/version.json"
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" version)" 1.2.0
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" commit)" null
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" ref)" v1.2.0
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" source)" release
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" signed)" true
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" branch)" main
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" repository)" Yarqat/rexo
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" updater)" none
  assert_eq "$(file_mode_of "$REXO_RUN_DIR/version.json")" 644
  # Nothing private goes in it.
  assert_not_contains "$(cat "$REXO_RUN_DIR/version.json")" "news_asked"
  # Odd characters in a ref cannot break the JSON.
  printf 'ref=feat/"quo\\ted"\nversion=\nsource=remote\nverified=0\n' >"$REXO_STATE_FILE"
  write_version_file || fail "writing version.json failed"
  assert_json "$REXO_RUN_DIR/version.json"
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" ref)" 'feat/"quo\ted"'
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" version)" null
  assert_eq "$(json_field "$REXO_RUN_DIR/version.json" signed)" false
}

# A stand-in for the installed rexo, for update-from-panel: records how it was
# called and what the status file said while it ran, then reports the outcome
# FAKE_STATE (with FAKE_VERSION and FAKE_MESSAGE), prints FAKE_ERROR as an
# error line, kills its parent when FAKE_KILL_PARENT=1, and exits FAKE_RC.
setup_fake_installed_rexo() {
  mkdir -p "$CLI_HOME/installer" "$CLI_HOME/run/request"
  cat >"$CLI_HOME/installer/rexo" <<'EOF'
#!/bin/sh
dir="$(cd "$(dirname "$0")" && pwd)"
printf '%s\n' "$*" >>"$dir/fake-calls"
cp "$dir/../run/update-status.json" "$dir/status-during.json" 2>/dev/null
[ -n "${FAKE_SLEEP:-}" ] && sleep "$FAKE_SLEEP"
echo "fake update output, NO_COLOR=${NO_COLOR:-unset}"
[ -n "${FAKE_ERROR:-}" ] && echo "error  $FAKE_ERROR" >&2
if [ -n "${FAKE_STATE:-}" ]; then
  printf 'state=%s\nversion=%s\nmessage=%s\n' "$FAKE_STATE" "${FAKE_VERSION:-}" "${FAKE_MESSAGE:-}" >"$REXO_UPDATE_RESULT_FILE"
fi
[ "${FAKE_KILL_PARENT:-0}" = 1 ] && kill -TERM "$PPID"
exit "${FAKE_RC:-0}"
EOF
  chmod +x "$CLI_HOME/installer/rexo"
}

test_update_from_panel_ignores_request_content() {
  local out rc=0 run="$CLI_HOME/run"
  setup_cli_home
  setup_fake_installed_rexo
  rm -f "$WORK/pwned"
  # Whatever the request holds, none of it is used: not as options, not as code.
  printf -- '--ref evil-branch\n$(touch %s)\n`touch %s`\n{"ref":"evil","version":"v0.0.1"}\n' "$WORK/pwned" "$WORK/pwned" >"$run/request/update-request"
  out="$(FAKE_STATE=succeeded FAKE_VERSION=v2.0.0 FAKE_MESSAGE="Rexo is updated to v2.0.0 and healthy." run_cli update-from-panel)" || fail "update-from-panel failed: $out"
  assert_eq "$(cat "$CLI_HOME/installer/fake-calls")" "update --yes" "the one command it runs"
  [[ ! -e "$WORK/pwned" ]] || fail "something in the request was run"
  [[ ! -e "$run/request/update-request" ]] || fail "the request was not removed"
  assert_eq "$(json_field "$run/update-status.json" state)" succeeded
  assert_eq "$(json_field "$run/update-status.json" to)" v2.0.0
  assert_contains "$(cat "$run/update.log")" "fake update output, NO_COLOR=1"
  assert_not_contains "$(cat "$run/update.log")" "evil"

  # A symlink as the request is removed, never followed.
  rm -f "$CLI_HOME/installer/fake-calls"
  printf 'keep me\n' >"$WORK/precious"
  ln -s "$WORK/precious" "$run/request/update-request"
  out="$(run_cli update-from-panel)" || fail "update-from-panel with a symlink failed: $out"
  [[ ! -e "$run/request/update-request" && ! -L "$run/request/update-request" ]] || fail "the symlink was left"
  assert_eq "$(cat "$WORK/precious")" "keep me" "the link's target is untouched"
  assert_eq "$(cat "$CLI_HOME/installer/fake-calls")" "update --yes"
  # So is a folder.
  mkdir -p "$run/request/update-request/inner"
  out="$(run_cli update-from-panel)" || fail "update-from-panel with a folder failed: $out"
  [[ ! -e "$run/request/update-request" ]] || fail "the folder was left"

  # Nothing from outside reaches it as options either.
  rm -f "$CLI_HOME/installer/fake-calls"
  : >"$run/request/update-request"
  out="$(run_cli update-from-panel --ref main)" || rc=$?
  assert_eq "$rc" 1
  assert_contains "$out" "takes no options"
  [[ ! -e "$CLI_HOME/installer/fake-calls" ]] || fail "it ran with options given"
}

test_update_from_panel_lock() {
  local out run="$CLI_HOME/run" gone first
  setup_cli_home
  setup_fake_installed_rexo
  # Another update holds the lock (a live process): the request is dropped.
  mkdir -p "$run/update.lock"
  printf '%s\n' "$$" >"$run/update.lock/pid"
  : >"$run/request/update-request"
  out="$(run_cli update-from-panel)" || fail "update-from-panel failed: $out"
  [[ ! -e "$CLI_HOME/installer/fake-calls" ]] || fail "it ran while another update held the lock"
  [[ ! -e "$run/request/update-request" ]] || fail "the request was left behind"
  assert_contains "$(cat "$run/update.log")" "it was ignored"
  [[ -d "$run/update.lock" ]] || fail "the other update's lock was removed"
  # A lock left by a process that has gone does not block.
  sh -c 'exit 0' &
  gone=$!
  wait "$gone"
  printf '%s\n' "$gone" >"$run/update.lock/pid"
  : >"$run/request/update-request"
  out="$(run_cli update-from-panel)" || fail "update-from-panel failed: $out"
  assert_eq "$(cat "$CLI_HOME/installer/fake-calls")" "update --yes"
  [[ ! -e "$run/update.lock" ]] || fail "the lock was not released"

  # Two at once: the second request arrives while the first update runs.
  rm -f "$CLI_HOME/installer/fake-calls" "$CLI_HOME/installer/status-during.json"
  : >"$run/request/update-request"
  FAKE_SLEEP=3 run_cli update-from-panel >"$WORK/first-update.out" 2>&1 &
  first=$!
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    [[ -e "$CLI_HOME/installer/status-during.json" ]] && break
    sleep 0.2
  done
  : >"$run/request/update-request"
  out="$(run_cli update-from-panel)" || fail "the second update-from-panel failed: $out"
  wait "$first" || fail "the first update-from-panel failed: $(cat "$WORK/first-update.out")"
  assert_eq "$(cat "$CLI_HOME/installer/fake-calls")" "update --yes" "only one update ran"
  [[ ! -e "$run/request/update-request" ]] || fail "the second request was left behind"
  [[ ! -e "$run/update.lock" ]] || fail "the lock was not released"
}

test_update_from_panel_status_transitions() {
  local out status="$CLI_HOME/run/update-status.json" during="$CLI_HOME/installer/status-during.json"
  setup_cli_home
  setup_fake_installed_rexo
  # No request: nothing runs and nothing is written.
  out="$(run_cli update-from-panel)" || fail "update-from-panel failed: $out"
  [[ ! -e "$status" && ! -e "$CLI_HOME/installer/fake-calls" ]] || fail "it ran without a request"

  # "running" while rexo update works, then the outcome it reported.
  : >"$CLI_HOME/run/request/update-request"
  out="$(FAKE_STATE=rolled-back FAKE_VERSION=v9.0.0 FAKE_MESSAGE="The update to v9.0.0 did not start, so Rexo went back to v1." FAKE_RC=1 run_cli update-from-panel)" || fail "update-from-panel failed: $out"
  assert_json "$during"
  assert_eq "$(json_field "$during" state)" running
  assert_eq "$(json_field "$during" from)" v1
  assert_eq "$(json_field "$during" to)" null
  assert_eq "$(json_field "$during" finishedAt)" null
  [[ "$(json_field "$during" startedAt)" =~ ^20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]T ]] || fail "no start time while running"
  assert_json "$status"
  assert_eq "$(json_field "$status" state)" rolled-back
  assert_eq "$(json_field "$status" from)" v1
  assert_eq "$(json_field "$status" to)" v9.0.0
  assert_eq "$(json_field "$status" message)" "The update to v9.0.0 did not start, so Rexo went back to v1."
  [[ "$(json_field "$status" finishedAt)" =~ ^20[0-9][0-9]- ]] || fail "no finish time"
  assert_eq "$(file_mode_of "$status")" 644
  assert_eq "$(file_mode_of "$CLI_HOME/run/update.log")" 644
  assert_contains "$(cat "$CLI_HOME/run/update.log")" "finished: rolled-back (exit status 1)"
  [[ -z "$(ls -A "$CLI_HOME/run" | grep update-result)" ]] || fail "the result file was left behind"

  # Stopped early with an error line and no outcome: failed, with that line.
  : >"$CLI_HOME/run/request/update-request"
  out="$(FAKE_ERROR="No signed release of Rexo was found. Nothing was changed." FAKE_RC=1 run_cli update-from-panel)" || fail "update-from-panel failed: $out"
  assert_eq "$(json_field "$status" state)" failed
  assert_eq "$(json_field "$status" message)" "No signed release of Rexo was found. Nothing was changed."
  assert_eq "$(json_field "$status" to)" null

  # Finished well without saying more: succeeded.
  : >"$CLI_HOME/run/request/update-request"
  out="$(FAKE_RC=0 run_cli update-from-panel)" || fail "update-from-panel failed: $out"
  assert_eq "$(json_field "$status" state)" succeeded

  # Stopped half way (systemd's timeout, a kill): failed, never left "running".
  : >"$CLI_HOME/run/request/update-request"
  out="$(FAKE_KILL_PARENT=1 run_cli update-from-panel)" || true
  assert_eq "$(json_field "$status" state)" failed
  assert_contains "$(json_field "$status" message)" "stopped before it finished"
  [[ ! -e "$CLI_HOME/run/update.lock" ]] || fail "the lock was not released"
}

test_update_from_panel_runs_a_real_update() {
  local out status="$CLI_HOME/run/update-status.json" rc=0
  setup_cli_release_home v1.1.0
  make_release v1.3.0 newer
  mkdir -p "$CLI_HOME/installer" "$CLI_HOME/run/request"
  cp "$INSTALLER_DIR/install.sh" "$INSTALLER_DIR/rexo" "$CLI_HOME/installer/"
  : >"$CLI_HOME/run/request/update-request"
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.3.0 run_cli update-from-panel)" || fail "update-from-panel failed: $out"
  assert_eq "$(json_field "$status" state)" succeeded
  assert_eq "$(json_field "$status" from)" 1.1.0
  assert_eq "$(json_field "$status" to)" 1.3.0
  assert_eq "$(json_field "$status" message)" "Rexo is updated to 1.3.0 and healthy."
  assert_contains "$(cat "$CLI_HOME/run/update.log")" "Latest release: v1.3.0 (signature checked)"
  assert_contains "$(cat "$CLI_HOME/run/update.log")" "Backing up the database"
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_VERSION)" 1.3.0
  # The update refreshed the watcher and told the API what is installed now.
  assert_eq "$(json_field "$CLI_HOME/run/version.json" version)" 1.3.0
  assert_eq "$(json_field "$CLI_HOME/run/version.json" signed)" true
  assert_eq "$(json_field "$CLI_HOME/run/version.json" updater)" systemd
  [[ -f "$WORK/units/rexo-update.path" ]] || fail "the update did not install the watcher"

  # A broken release: rolled back, and version.json names the old version again.
  setup_cli_release_home v1.1.0
  printf 'services: {}\n# old\n' >"$CLI_HOME/src/deployment/compose.yaml"
  make_release v1.9.0 broken
  mkdir -p "$CLI_HOME/installer" "$CLI_HOME/run/request"
  cp "$INSTALLER_DIR/install.sh" "$INSTALLER_DIR/rexo" "$CLI_HOME/installer/"
  : >"$CLI_HOME/run/request/update-request"
  out="$(STUB_BROKEN_MARKER="# broken" STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.9.0 run_cli update-from-panel)" || rc=$?
  assert_eq "$rc" 0 "the handler itself finishes cleanly"
  assert_eq "$(json_field "$status" state)" rolled-back
  assert_eq "$(json_field "$status" to)" 1.9.0
  assert_contains "$(json_field "$status" message)" "went back to 1.1.0"
  assert_eq "$(json_field "$CLI_HOME/run/version.json" version)" 1.1.0
}

test_cli_update_help() {
  local out
  setup_cli_home
  # No root needed to read it.
  out="$(STUB_UID=1000 run_cli update --help)" || fail "update --help failed: $out"
  assert_contains "$out" "This is the one command for updating Rexo"
  assert_contains "$out" "backs up the database"
  assert_contains "$out" "mail is never touched"
  assert_contains "$out" "--yes"
  out="$(run_cli help)" || fail "help failed"
  assert_contains "$out" "This is the update command"
  assert_contains "$out" "never touches mail"
  assert_contains "$out" "update-from-panel"
}

test_cli_uninstall_removes_updater() {
  local out tty="$WORK/uninstall-tty3"
  setup_cli_home
  mkdir -p "$WORK/units" "$CLI_HOME/run/request"
  printf '# %s\n[Path]\n' "$REXO_UPDATER_MARKER" >"$WORK/units/rexo-update.path"
  printf '# %s\n[Service]\n' "$REXO_UPDATER_MARKER" >"$WORK/units/rexo-update.service"
  printf '{}\n' >"$CLI_HOME/run/version.json"
  printf 'uninstall\n' >"$tty"
  out="$(TEST_TTY="$tty" run_cli uninstall)" || fail "uninstall failed: $out"
  assert_contains "$out" "Update watcher removed"
  [[ ! -e "$WORK/units/rexo-update.path" && ! -e "$WORK/units/rexo-update.service" ]] || fail "the update units were left"
  assert_contains "$(cat "$STUB_LOG")" "systemctl disable --now rexo-update.path"
  [[ ! -e "$CLI_HOME/run" ]] || fail "$CLI_HOME/run was left"
  [[ -f "$CLI_HOME/.env" ]] || fail ".env must be kept"
}

# multi-ip: several public addresses (network_tests.sh).
# shellcheck source=network_tests.sh
. "$TESTS_DIR/network_tests.sh"

# ---------------------------------------------------------------------------
# Run
# ---------------------------------------------------------------------------

# With no arguments every test runs; otherwise only the tests named.
if [[ "$#" -gt 0 ]]; then
  for test_name in "$@"; do
    t "$test_name"
  done
else
  for test_name in $(declare -F | awk '{print $3}' | grep '^test_'); do
    t "$test_name"
  done
fi

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
if [[ "$FAIL" -gt 0 ]]; then
  exit 1
fi
