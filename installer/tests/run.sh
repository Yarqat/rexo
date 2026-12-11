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
  *icanhazip*|*ipify*|*ifconfig*)
    if [ "$six" = 1 ]; then
      [ -n "${STUB_PUBLIC_IPV6:-}" ] || exit 7
      echo "$STUB_PUBLIC_IPV6"; exit 0
    fi
    echo "${STUB_PUBLIC_IP:-203.0.113.25}" ;;
  *) [ "${STUB_OFFLINE:-0}" = 1 ] && exit 6; exit 0 ;;
esac
EOF
stub "$STUBS" dig <<'EOF'
#!/bin/sh
type=""; for a in "$@"; do case "$a" in A|AAAA|PTR) type="$a" ;; esac; done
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
exit 0
EOF
stub "$STUBS" ip <<'EOF'
#!/bin/sh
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
  "ps -aq --filter"*) echo c1; exit 0 ;;
  inspect*"compose.service"*) echo "${STUB_HEALTH:-postgres running healthy 0}"; exit 0 ;;
  "ps --filter"*) exit 0 ;;
  *"readlink"*) echo /etc/rexo/tls/fallback.crt; exit 0 ;;
  *"exec -T caddy test"*) exit 1 ;;
esac
exit 0
EOF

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
  PATH="${EXTRA_STUBS:+$EXTRA_STUBS:}$STUBS:$PATH" \
    STUB_LOG="$STUB_LOG" \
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
    NO_COLOR=1 \
    bash "${TEST_INSTALLER:-$INSTALLER_DIR/install.sh}" "$@" 2>&1 | tee -a "$TRANSCRIPT"
}

run_cli() {
  : >"$STUB_LOG"
  PATH="$DOCKER_STUBS:$STUBS:$PATH" \
    STUB_LOG="$STUB_LOG" \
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
# Usage: make_release <tag> <marker>
make_release() {
  local tag="$1" marker="$2" tree dir
  tree="$WORK/release-tree-$tag-$marker"
  dir="$TEST_RELEASES/$tag"
  rm -rf "$tree" "$dir"
  mkdir -p "$tree/rexo-$tag/deployment" "$tree/rexo-$tag/installer" "$dir"
  printf 'services: {}\n# %s\n' "$marker" >"$tree/rexo-$tag/deployment/compose.yaml"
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
REXO_BACKUP_LOG="$WORK/lib-backup.log"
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
  out="$(render_env "$WORK/none" mail.example.org abc123 admin@example.org 0)" || fail "render failed"
  keys="$(printf '%s\n' "$out" | grep -v '^#' | cut -d= -f1 | tr '\n' ' ')"
  assert_eq "$keys" "$ENV_KEYS " "exactly the contract variables, in order"
  printf '%s\n' "$out" >"$WORK/env1"
  assert_eq "$(env_get "$WORK/env1" REXO_HOSTNAME)" mail.example.org
  assert_eq "$(env_get "$WORK/env1" REXO_VERSION)" abc123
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

make_source_tarball() {
  local dest="$1" marker="$2" tree
  tree="$WORK/tree-$marker"
  mkdir -p "$tree/rexo-main/deployment" "$tree/rexo-main/installer"
  printf 'services: {}\n# %s\n' "$marker" >"$tree/rexo-main/deployment/compose.yaml"
  cp "$INSTALLER_DIR/install.sh" "$INSTALLER_DIR/rexo" "$tree/rexo-main/installer/"
  tar -C "$tree" -czf "$dest" rexo-main
}

test_fetch_source_and_install_cli() {
  REXO_HOME="$WORK/home-fetch"
  REXO_SRC_DIR="$REXO_HOME/src"
  REXO_TOOLS_DIR="$REXO_HOME/installer"
  REXO_BIN_PATH="$WORK/bin-fetch/rexo"
  LOG_ENABLED=0
  make_source_tarball "$WORK/src-one.tar.gz" one
  make_source_tarball "$WORK/src-two.tar.gz" two
  http_get() { cp "$WORK/src-$FAKE_RELEASE.tar.gz" "$2"; }
  FAKE_RELEASE=one
  fetch_source_remote main || fail "first fetch failed"
  assert_contains "$(cat "$REXO_SRC_DIR/deployment/compose.yaml")" "# one"
  assert_eq "$SOURCE_VERSION" main "falls back to the ref when the archive has no commit id"
  [[ ! -e "$REXO_HOME/src.previous" ]] || fail "no previous source expected yet"
  FAKE_RELEASE=two
  fetch_source_remote main || fail "second fetch failed"
  assert_contains "$(cat "$REXO_SRC_DIR/deployment/compose.yaml")" "# two"
  assert_contains "$(cat "$REXO_HOME/src.previous/deployment/compose.yaml")" "# one" "old source kept for going back"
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
  assert_contains "$out" "would run: env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin"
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
  assert_contains "$out" "Rexo is installed"
  assert_contains "$out" "Installed is not the same as ready to send mail"
  token="$(env_get "$home/.env" REXO_BOOTSTRAP_TOKEN)"
  [[ -n "$token" ]] || fail "no bootstrap token in .env"
  assert_contains "$out" "https://mail.example.org/admin/setup?token=$token"
  assert_contains "$out" "PTR   203.0.113.25                 mail.example.org"
  assert_contains "$out" "https://docs.rexo.email"
  mode="$(stat -c '%a' "$home/.env" 2>/dev/null || stat -f '%Lp' "$home/.env")"
  assert_eq "$mode" 600 ".env mode"
  assert_eq "$(grep -v '^#' "$home/.env" | cut -d= -f1 | tr '\n' ' ')" "$ENV_KEYS " ".env has exactly the contract variables"
  assert_eq "$(env_get "$home/.env" REXO_HOSTNAME)" mail.example.org
  assert_eq "$(env_get "$home/.env" ACME_EMAIL)" admin@example.org
  assert_eq "$(env_get "$home/.env" REXO_ANTIVIRUS)" 0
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
  assert_eq "$(env_get "$home/.install-state" backup_keep)" 7
  # The IPv6 address is not offered as a mail record.
  assert_not_contains "$out" "mail over IPv6"
  assert_not_contains "$out" "AAAA  mail.example.org"
  assert_contains "$out" "this release"
  assert_contains "$out" "uses IPv4 for mail. Do not add an AAAA record for mail.example.org yet."

  # A re-run writes the same files again.
  first="$(cat "$units"/rexo-backup.*)"
  out="$(EXTRA_STUBS="$DOCKER_STUBS" STUB_TARBALL="$WORK/sched.tar.gz" \
    run_installer debian-12 "$home" --yes --ref main)" || fail "re-run failed: $out"
  assert_eq "$(cat "$units"/rexo-backup.*)" "$first" "re-run keeps the same schedule"
  assert_eq "$(ls -A "$units" | tr '\n' ' ')" "rexo-backup.service rexo-backup.timer "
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
  assert_contains "$out" "Source ready (version v1.2.0, signature and checksum checked)"
  assert_contains "$(cat "$home/src/deployment/compose.yaml")" "# released"
  assert_eq "$(env_get "$home/.install-state" ref)" v1.2.0
  assert_eq "$(env_get "$home/.install-state" source)" release
  assert_eq "$(env_get "$home/.install-state" verified)" 1
  assert_eq "$(env_get "$home/.env" REXO_VERSION)" v1.2.0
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

setup_cli_release_home() {
  setup_cli_home
  cp "$INSTALLER_DIR/install.sh" "$INSTALLER_DIR/rexo" "$CLI_HOME/src/"
  printf 'ref=%s\nversion=%s\nsource=release\nverified=1\nscheduled_backups=0\nbackup_keep=7\n' "$1" "$1" >"$CLI_HOME/.install-state"
}

test_cli_update_moves_to_latest_release() {
  local out
  setup_cli_release_home v1.1.0
  make_release v1.3.0 newer
  out="$(STUB_RELEASE_DIR="$TEST_RELEASES" STUB_RELEASE_LATEST=v1.3.0 run_cli update --yes)" || fail "update failed: $out"
  assert_contains "$out" "Latest release: v1.3.0 (signature checked)"
  assert_contains "$out" "Source ready (version v1.3.0, signature and checksum checked)"
  assert_contains "$(cat "$CLI_HOME/src/deployment/compose.yaml")" "# newer"
  assert_eq "$(env_get "$CLI_HOME/.install-state" ref)" v1.3.0
  assert_eq "$(env_get "$CLI_HOME/.env" REXO_VERSION)" v1.3.0
  assert_contains "$out" "rexo update --ref v1"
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
