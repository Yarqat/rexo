#!/usr/bin/env bash
#
# Rexo.email installer.
#
#   curl -fsSL https://rexo.email/install.sh | sudo bash
#   sudo bash installer/install.sh --hostname mail.example.org
#
# The whole file is function definitions; nothing runs until the last line.
# That matters under `curl | bash`: a download that is cut off half way can
# never execute half an install.
#
# The `rexo` host CLI loads this file as a library (REXO_INSTALL_SOURCED=1) so
# that `rexo doctor`, `rexo update` and the installer share one implementation.
#
# Written for bash 3.2 and newer: no associative arrays, no ${var,,}, no
# mapfile, and empty arrays are always expanded with the ${a[@]+"${a[@]}"} form.

set -Eeuo pipefail

REXO_INSTALLER_VERSION="0.1.0"

# ---------------------------------------------------------------------------
# Fixed facts from the architecture contract
# ---------------------------------------------------------------------------

REXO_HOME="${REXO_HOME:-/opt/rexo}"
REXO_SRC_DIR="$REXO_HOME/src"
REXO_ENV_FILE="$REXO_HOME/.env"
REXO_STATE_FILE="$REXO_HOME/.install-state"
REXO_BACKUP_DIR="$REXO_HOME/backups"
REXO_TOOLS_DIR="$REXO_HOME/installer"
REXO_BIN_PATH="${REXO_BIN_PATH:-/usr/local/bin/rexo}"
REXO_LOG_FILE="${REXO_LOG_FILE:-/var/log/rexo-install.log}"
REXO_LOCK_DIR="${REXO_LOCK_DIR:-}"
REXO_OS_RELEASE="${REXO_OS_RELEASE:-/etc/os-release}"
REXO_MEMINFO="${REXO_MEMINFO:-/proc/meminfo}"
REXO_TTY="${REXO_TTY:-/dev/tty}"
REXO_REPO_URL="${REXO_REPO_URL:-https://github.com/Yarqat/rexo}"
# Used only while no release has been published yet, with a warning.
REXO_DEFAULT_REF="main"
# Published releases: a source tarball, SHA256SUMS listing it, and
# SHA256SUMS.sig, an Ed25519 signature of that file (.github/workflows/release.yml).
REXO_RELEASES_URL="${REXO_RELEASES_URL:-$REXO_REPO_URL/releases}"
# The public half of the release signing key: base64 of the DER form, as
# printed by `openssl pkey -in key.pem -pubout -outform DER | base64`. The
# release workflow refuses to publish when its key does not match this line.
REXO_RELEASE_PUBKEY=""
# Release tags look like v1.2.3 or v1.2.3-rc.1.
REXO_RELEASE_TAG_RE='^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'
REXO_PROJECT="rexo"
REXO_COMPOSE_REL="deployment/compose.yaml"
REXO_PORTS="25 80 443 465 587 993 4190"
REXO_SERVICES="postgres redis api admin webmail postfix dovecot rspamd clamav caddy radicale unbound postsrsd backup"
REXO_HEALTH_TIMEOUT="${REXO_HEALTH_TIMEOUT:-600}"
REXO_DOCS_URL="https://docs.rexo.email"
REXO_ISSUES_URL="https://github.com/Yarqat/rexo/issues"
# Used only when a distribution has no Compose v2 package at all.
REXO_COMPOSE_FALLBACK_VERSION="${REXO_COMPOSE_FALLBACK_VERSION:-v5.8.1}"
REXO_CLI_MARKER="Rexo.email host CLI"
# Scheduled backups: where the timer, the Alpine daily script and their log go.
REXO_SYSTEMD_UNIT_DIR="${REXO_SYSTEMD_UNIT_DIR:-/etc/systemd/system}"
REXO_PERIODIC_DIR="${REXO_PERIODIC_DIR:-/etc/periodic/daily}"
REXO_BACKUP_LOG="${REXO_BACKUP_LOG:-/var/log/rexo-backup.log}"
REXO_SCHEDULE_MARKER="Rexo.email scheduled backup"
REXO_BACKUP_UNIT="rexo-backup"
# A quiet hour, server local time. systemd adds up to 20 minutes at random.
REXO_BACKUP_TIME="03:30"
REXO_BACKUP_KEEP_DEFAULT=7

ENV_KEYS="REXO_HOSTNAME REXO_VERSION ACME_EMAIL POSTGRES_PASSWORD REXO_DB_APP_PASSWORD REXO_DB_MAIL_PASSWORD REDIS_PASSWORD REXO_SECRET_KEY REXO_BOOTSTRAP_TOKEN REXO_QUEUE_AGENT_TOKEN RSPAMD_CONTROLLER_PASSWORD REXO_WEBMAIL_SECRET_KEY REDIS_WEBMAIL_PASSWORD REXO_ANTIVIRUS REXO_INTERNAL_TOKEN REXO_SRS_SECRET REXO_MIGRATION_AGENT_TOKEN REXO_BACKUP_AGENT_TOKEN"
ENV_SECRET_KEYS="POSTGRES_PASSWORD REXO_DB_APP_PASSWORD REXO_DB_MAIL_PASSWORD REDIS_PASSWORD REXO_SECRET_KEY REXO_BOOTSTRAP_TOKEN REXO_QUEUE_AGENT_TOKEN RSPAMD_CONTROLLER_PASSWORD REXO_WEBMAIL_SECRET_KEY REDIS_WEBMAIL_PASSWORD REXO_INTERNAL_TOKEN REXO_SRS_SECRET REXO_MIGRATION_AGENT_TOKEN REXO_BACKUP_AGENT_TOKEN"
# Settings that are never generated, only kept when an administrator set
# them. mail-ops: REXO_RESOLVER_NET moves the DNS resolver's private network.
ENV_OPTIONAL_KEYS="REXO_RESOLVER_NET"

# Memory thresholds in MB. A "2 GB" server reports a little under 2048.
MEM_WARN_MB=1900
MEM_ANTIVIRUS_MB=3700
DISK_BLOCK_MB=8000
DISK_WARN_MB=20000

# ---------------------------------------------------------------------------
# Run state
# ---------------------------------------------------------------------------

OPT_DRY_RUN=0
OPT_YES=0
OPT_HOSTNAME=""
OPT_EMAIL=""
OPT_EMAIL_SET=0
OPT_REF=""
OPT_ANTIVIRUS=""
OPT_CONFIG=""
OPT_SCHEDULED_BACKUPS=""
OPT_HELP=0
OPT_VERSION=0

LOG_ENABLED=0
LOCK_HELD=0
REXO_REDACT_VALUES="${REXO_REDACT_VALUES:-}"
PKG_INDEX_FRESH=0
PREFLIGHT_MODE="install"
CLEANUP_PATHS=()

OS_ID=""
OS_ID_LIKE=""
OS_VERSION_ID=""
OS_CODENAME=""
OS_UBUNTU_CODENAME=""
OS_DEBIAN_CODENAME=""
OS_PRETTY=""
OS_FAMILY=""
OS_ARCH=""
PKG_MGR=""
SERVICE_MGR=""

FIND_LEVEL=()
FIND_TITLE=()
FIND_FIX=()

PUBLIC_IPV4=""
PUBLIC_IPV6=""
READY_DNS="unknown"
READY_PTR="unknown"
READY_PORT25="unknown"

HOSTNAME_FQDN=""
ACME_EMAIL_VALUE=""
ANTIVIRUS_VALUE="0"
SOURCE_REF=""
SOURCE_MODE="remote"
SOURCE_LOCAL_DIR=""
SOURCE_VERSION=""
# 1 when the source came from a signed release whose signature and checksum were checked.
SOURCE_VERIFIED=0
INSTALL_MODE="fresh"
SCHEDULED_BACKUPS_VALUE=""
BACKUP_KEEP_VALUE=""

# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

have() { command -v "$1" >/dev/null 2>&1; }

lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

trim() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

is_dry() { [[ "$OPT_DRY_RUN" == "1" ]]; }

is_root() { [[ "$(id -u 2>/dev/null || echo 1)" == "0" ]]; }

word_in_list() {
  local needle="$1" w
  shift
  for w in "$@"; do
    if [[ "$w" == "$needle" ]]; then return 0; fi
  done
  return 1
}

# True when dotted version $1 is lower than $2 (first three parts compared).
version_lt() {
  local i a b
  local -a x y
  local IFS=.
  # shellcheck disable=SC2206  # splitting on dots is the point
  x=($1)
  # shellcheck disable=SC2206
  y=($2)
  for i in 0 1 2; do
    a="${x[$i]:-0}"
    b="${y[$i]:-0}"
    a="${a%%[!0-9]*}"
    b="${b%%[!0-9]*}"
    a="${a:-0}"
    b="${b:-0}"
    if ((10#$a < 10#$b)); then return 0; fi
    if ((10#$a > 10#$b)); then return 1; fi
  done
  return 1
}

sha256_of() {
  if have sha256sum; then
    sha256sum "$1" | awk '{print $1}'
  elif have shasum; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif have openssl; then
    openssl dgst -sha256 "$1" | awk '{print $NF}'
  else
    return 127
  fi
}

# Hex string of $1 random bytes from the kernel CSPRNG.
gen_hex() {
  local bytes="$1" out=""
  if [[ -r /dev/urandom ]]; then
    out="$(od -An -N"$bytes" -tx1 /dev/urandom | tr -d ' \n\t')"
  elif have openssl; then
    out="$(openssl rand -hex "$bytes")"
  fi
  if [[ "${#out}" -ne $((bytes * 2)) ]]; then
    return 1
  fi
  printf '%s' "$out"
}

remember_cleanup() { CLEANUP_PATHS+=("$1"); }

# ---------------------------------------------------------------------------
# Output, logging and redaction
# ---------------------------------------------------------------------------

C_RESET=""
C_BOLD=""
C_RED=""
C_YELLOW=""
C_GREEN=""
C_DIM=""

setup_colors() {
  if [[ -t 1 && -z "${NO_COLOR:-}" && "${TERM:-dumb}" != "dumb" ]]; then
    C_RESET=$'\033[0m'
    C_BOLD=$'\033[1m'
    C_RED=$'\033[31m'
    C_YELLOW=$'\033[33m'
    C_GREEN=$'\033[32m'
    C_DIM=$'\033[2m'
  fi
}

# Removes secrets from text on stdin. Two passes: the literal values of the
# secrets we know (REXO_REDACT_VALUES, one per line), then common shapes such
# as NAME_PASSWORD=value, "token": "value", Bearer tokens and user:pass@host.
# Values travel through the environment, never argv, so `ps` cannot see them.
redact() {
  REXO_REDACT_VALUES="${REXO_REDACT_VALUES:-}" awk '
    function scrub(line, re, prefix_re, suffix,    low, out, s, l, m) {
      out = ""
      low = tolower(line)
      while (match(low, re)) {
        s = RSTART
        l = RLENGTH
        m = substr(low, s, l)
        match(m, prefix_re)
        out = out substr(line, 1, s - 1) substr(line, s, RLENGTH) "[redacted]" suffix
        line = substr(line, s + l)
        low = substr(low, s + l)
      }
      return out line
    }
    BEGIN { n = split(ENVIRON["REXO_REDACT_VALUES"], secret, "\n") }
    {
      line = $0
      for (i = 1; i <= n; i++) {
        s = secret[i]
        if (length(s) < 8) continue
        out = ""
        while ((p = index(line, s)) > 0) {
          out = out substr(line, 1, p - 1) "[redacted]"
          line = substr(line, p + length(s))
        }
        line = out line
      }
      line = scrub(line, "(password|passwd|secret|token|_key)[a-z0-9_]*[\"\047]?[ ]*[=:][ ]*[\"\047]?[^ \t\"\047&;,]+", "(password|passwd|secret|token|_key)[a-z0-9_]*[\"\047]?[ ]*[=:][ ]*[\"\047]?", "")
      line = scrub(line, "bearer [a-z0-9._~+/=-]+", "bearer ", "")
      line = scrub(line, "://[^:/@ \t]+:[^@ \t/]+@", "://[^:/@ \t]+:", "@")
      print line
      fflush()
    }'
}

log_line() {
  if [[ "$LOG_ENABLED" == "1" ]]; then
    printf '%s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" | redact >>"$REXO_LOG_FILE" 2>/dev/null || true
  fi
}

log_stream() {
  if [[ "$LOG_ENABLED" == "1" ]]; then
    redact >>"$REXO_LOG_FILE" 2>/dev/null || true
  else
    cat >/dev/null
  fi
}

say() {
  printf '%s\n' "$*"
  log_line "$*"
}

step() {
  printf '\n%s==> %s%s\n' "$C_BOLD" "$*" "$C_RESET"
  log_line "==> $*"
}

info() {
  printf '    %s\n' "$*"
  log_line "    $*"
}

ok() {
  printf '  %sok%s       %s\n' "$C_GREEN" "$C_RESET" "$*"
  log_line "ok: $*"
}

warn() {
  printf '  %swarning%s  %s\n' "$C_YELLOW" "$C_RESET" "$*" >&2
  log_line "warning: $*"
}

err() {
  printf '%serror%s  %s\n' "$C_RED" "$C_RESET" "$*" >&2
  log_line "error: $*"
}

die() {
  err "$*"
  exit 1
}

setup_logging() {
  local dir
  if is_dry; then
    return 0
  fi
  dir="$(dirname "$REXO_LOG_FILE")"
  if ! mkdir -p "$dir" 2>/dev/null; then
    warn "Could not create $dir, so this run is not being logged."
    return 0
  fi
  if (umask 077 && : >>"$REXO_LOG_FILE") 2>/dev/null; then
    chmod 600 "$REXO_LOG_FILE" 2>/dev/null || true
    LOG_ENABLED=1
    log_line "---- ${1:-rexo} started (installer $REXO_INSTALLER_VERSION) ----"
  else
    warn "Could not write to $REXO_LOG_FILE, so this run is not being logged."
  fi
}

quote_cmd() {
  local out=""
  if [[ "$#" -gt 0 ]]; then
    out="$(printf '%q ' "$@")"
  fi
  printf '%s' "${out% }"
}

# Runs a command that changes the system. Quiet on success, shows the last
# lines on failure, always logged, and only described under --dry-run.
run() {
  local out rc=0
  log_line "+ $(quote_cmd "$@")"
  if is_dry; then
    printf '    %s[dry run]%s would run: %s\n' "$C_DIM" "$C_RESET" "$(quote_cmd "$@" | redact)"
    return 0
  fi
  out="$("$@" 2>&1)" || rc=$?
  if [[ -n "$out" ]]; then
    printf '%s\n' "$out" | log_stream
  fi
  if [[ "$rc" -ne 0 ]]; then
    printf '%s\n' "$out" | redact | tail -n 25 >&2
    log_line "command failed with status $rc"
  fi
  return "$rc"
}

# Same as run, for slow commands whose progress the user should see.
run_visible() {
  local rc=0
  log_line "+ $(quote_cmd "$@")"
  if is_dry; then
    printf '    %s[dry run]%s would run: %s\n' "$C_DIM" "$C_RESET" "$(quote_cmd "$@" | redact)"
    return 0
  fi
  if [[ "$LOG_ENABLED" == "1" ]]; then
    if "$@" 2>&1 | redact | tee -a "$REXO_LOG_FILE"; then rc=0; else rc="${PIPESTATUS[0]}"; fi
  else
    if "$@" 2>&1 | redact; then rc=0; else rc="${PIPESTATUS[0]}"; fi
  fi
  if [[ "$rc" -ne 0 ]]; then
    log_line "command failed with status $rc"
  fi
  return "$rc"
}

# Writes stdin to a file through a temporary file in the same directory, so a
# reader never sees a half-written file. Args: path, mode.
write_file() {
  local path="$1" mode="$2" tmp
  log_line "write $path (mode $mode)"
  if is_dry; then
    cat >/dev/null
    printf '    %s[dry run]%s would write: %s\n' "$C_DIM" "$C_RESET" "$path"
    return 0
  fi
  tmp="$path.tmp.$$"
  (umask 077 && cat >"$tmp")
  chmod "$mode" "$tmp"
  if is_root; then
    chown 0:0 "$tmp" 2>/dev/null || true
  fi
  mv -f "$tmp" "$path"
}

# ---------------------------------------------------------------------------
# Questions (always from the terminal, never from stdin: stdin is the script
# itself under `curl | bash`)
# ---------------------------------------------------------------------------

tty_available() {
  [[ -e "$REXO_TTY" ]] || return 1
  { : <"$REXO_TTY"; } 2>/dev/null
}

prompt_text() {
  if [[ -c "$REXO_TTY" ]]; then
    printf '%s' "$1" >"$REXO_TTY"
  else
    printf '%s' "$1" >&2
  fi
}

# ask "Question" "default" -> prints the answer on stdout.
ask() {
  local question="$1" default="${2:-}" reply="" hint=""
  if ! tty_available; then
    return 2
  fi
  if [[ -n "$default" ]]; then hint=" [$default]"; fi
  prompt_text "$question$hint: "
  IFS= read -r reply <"$REXO_TTY" || reply=""
  reply="$(trim "$reply")"
  if [[ -z "$reply" ]]; then reply="$default"; fi
  printf '%s' "$reply"
}

# confirm "Question" [y|n]. --yes answers yes. No terminal and no --yes is an
# error, because guessing would be worse than stopping.
confirm() {
  local question="$1" default="${2:-n}" reply hint="[y/N]"
  if [[ "$OPT_YES" == "1" ]]; then
    log_line "auto-yes: $question"
    return 0
  fi
  if [[ "$default" == "y" ]]; then hint="[Y/n]"; fi
  if ! tty_available; then
    die "This step needs an answer and no terminal is attached. Run again with --yes to accept, or run it from a terminal."
  fi
  prompt_text "$question $hint "
  IFS= read -r reply <"$REXO_TTY" || reply=""
  reply="$(lower "$(trim "$reply")")"
  if [[ -z "$reply" ]]; then reply="$default"; fi
  log_line "question: $question -> $reply"
  case "$reply" in
    y | yes) return 0 ;;
    *) return 1 ;;
  esac
}

# confirm_typed "word" "Question". --yes never answers this one.
confirm_typed() {
  local word="$1" question="$2" reply=""
  if ! tty_available; then
    die "This step needs you to type a confirmation and no terminal is attached."
  fi
  prompt_text "$question "
  IFS= read -r reply <"$REXO_TTY" || reply=""
  reply="$(trim "$reply")"
  log_line "typed confirmation for '$word': $([[ "$reply" == "$word" ]] && echo given || echo not given)"
  [[ "$reply" == "$word" ]]
}

# ---------------------------------------------------------------------------
# Lock: one install or maintenance command at a time
# ---------------------------------------------------------------------------

lock_dir() {
  local base
  if [[ -n "$REXO_LOCK_DIR" ]]; then
    printf '%s' "$REXO_LOCK_DIR"
    return 0
  fi
  for base in /run /var/lock /tmp; do
    if [[ -d "$base" && -w "$base" ]]; then
      printf '%s/rexo.lock' "$base"
      return 0
    fi
  done
  printf '/tmp/rexo.lock'
}

acquire_lock() {
  local dir pid=""
  if is_dry; then
    return 0
  fi
  dir="$(lock_dir)"
  REXO_LOCK_DIR="$dir"
  if ! mkdir "$dir" 2>/dev/null; then
    pid="$(cat "$dir/pid" 2>/dev/null || true)"
    if [[ -z "$pid" ]]; then
      # The other process may be between mkdir and writing its pid.
      sleep 1
      pid="$(cat "$dir/pid" 2>/dev/null || true)"
    fi
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      die "Another Rexo install or maintenance command is already running (process $pid). Wait for it to finish, then try again."
    fi
    log_line "removing stale lock left by process ${pid:-unknown}"
    rm -rf "$dir"
    mkdir "$dir" 2>/dev/null || die "Could not take the lock at $dir. Another run may have just started."
  fi
  printf '%s\n' "$$" >"$dir/pid"
  LOCK_HELD=1
}

release_lock() {
  if [[ "$LOCK_HELD" == "1" && -n "$REXO_LOCK_DIR" ]]; then
    rm -rf "$REXO_LOCK_DIR"
    LOCK_HELD=0
  fi
}

on_exit() {
  local p
  for p in ${CLEANUP_PATHS[@]+"${CLEANUP_PATHS[@]}"}; do
    if [[ -n "$p" && "$p" != "/" ]]; then
      rm -rf "$p" 2>/dev/null || true
    fi
  done
  release_lock
}

on_error() {
  local status="$1" line="$2"
  # With `set -E` this trap also fires inside $(...) and (...) even when the
  # caller checks the result. Only the main shell should report and stop.
  if [[ "${BASH_SUBSHELL:-0}" -gt 0 ]]; then
    return 0
  fi
  trap - ERR
  err "Stopped: a step failed (status $status, line $line of the installer)."
  if [[ "$LOG_ENABLED" == "1" ]]; then
    printf '       The full log is at %s (secrets are removed from it).\n' "$REXO_LOG_FILE" >&2
  fi
  printf '       Nothing is rolled back. Fix the problem above and run the same command again;\n' >&2
  printf '       it continues from where it stopped and keeps your existing secrets and data.\n' >&2
  exit "$status"
}

# ---------------------------------------------------------------------------
# Arguments and the unattended config file
# ---------------------------------------------------------------------------

usage() {
  cat <<'USAGE'
Rexo.email installer

Usage:
  curl -fsSL https://rexo.email/install.sh | sudo bash
  curl -fsSL https://rexo.email/install.sh | sudo bash -s -- --hostname mail.example.org
  sudo bash installer/install.sh [options]

Options:
  --hostname <name>   Full name of this server, e.g. mail.example.org
  --email <address>   Contact address for Let's Encrypt certificate notices
  --ref <ref>         For advanced users: install this tag, branch or commit instead
                      of the latest signed release. Only a release tag is checked
                      against its signature; anything else is installed unverified
  --antivirus         Turn on virus scanning (ClamAV). Needs 4 GB of memory
  --no-antivirus      Turn virus scanning off
  --no-scheduled-backups
                      Do not make a daily backup (on by default: 03:30, the
                      newest 7 are kept). Later: rexo backup --schedule on|off
  --scheduled-backups Turn the daily backup back on
  --config <file>     Read settings from a file, for unattended installs
  --yes               Do not ask for confirmation
  --dry-run           Check the server and show what would be done; change nothing
  --version           Print the installer version
  --help              Show this help

Config file (one setting per line, # starts a comment):
  hostname = mail.example.org
  email = admin@example.org
  antivirus = no
  scheduled_backups = yes
  yes = true

Running it again is safe: it repairs or updates the existing install and
keeps your secrets and data. After installing, use the `rexo` command.
USAGE
}

parse_bool() {
  case "$(lower "$1")" in
    1 | y | yes | true | on) printf '1' ;;
    0 | n | no | false | off | "") printf '0' ;;
    *) return 1 ;;
  esac
}

usage_error() {
  err "$*"
  printf 'Run with --help to see the options.\n' >&2
  exit 2
}

need_value() {
  if [[ "$2" -lt 2 ]]; then
    usage_error "The option $1 needs a value."
  fi
}

parse_args() {
  local arg
  while [[ "$#" -gt 0 ]]; do
    arg="$1"
    case "$arg" in
      --dry-run) OPT_DRY_RUN=1 ;;
      --yes | -y) OPT_YES=1 ;;
      --antivirus) OPT_ANTIVIRUS=1 ;;
      --no-antivirus) OPT_ANTIVIRUS=0 ;;
      --scheduled-backups) OPT_SCHEDULED_BACKUPS=1 ;;
      --no-scheduled-backups) OPT_SCHEDULED_BACKUPS=0 ;;
      --help | -h) OPT_HELP=1 ;;
      --version) OPT_VERSION=1 ;;
      --hostname)
        need_value "$arg" "$#"
        OPT_HOSTNAME="$2"
        shift
        ;;
      --hostname=*) OPT_HOSTNAME="${arg#*=}" ;;
      --email)
        need_value "$arg" "$#"
        OPT_EMAIL="$2"
        OPT_EMAIL_SET=1
        shift
        ;;
      --email=*)
        OPT_EMAIL="${arg#*=}"
        OPT_EMAIL_SET=1
        ;;
      --ref)
        need_value "$arg" "$#"
        OPT_REF="$2"
        shift
        ;;
      --ref=*) OPT_REF="${arg#*=}" ;;
      --config)
        need_value "$arg" "$#"
        OPT_CONFIG="$2"
        shift
        ;;
      --config=*) OPT_CONFIG="${arg#*=}" ;;
      *) usage_error "Unknown option: $arg" ;;
    esac
    shift
  done
}

# The config file is parsed, never executed. Command-line options win, so a
# value is only taken from the file when the matching option was not given.
load_config_file() {
  local file="$1" line key value n=0 b
  if [[ ! -r "$file" ]]; then
    usage_error "Cannot read the config file $file."
  fi
  while IFS= read -r line || [[ -n "$line" ]]; do
    n=$((n + 1))
    line="${line%$'\r'}"
    line="$(trim "${line%%#*}")"
    if [[ -z "$line" ]]; then continue; fi
    if [[ "$line" != *=* ]]; then
      usage_error "$file line $n: expected 'name = value'."
    fi
    key="$(lower "$(trim "${line%%=*}")")"
    value="$(trim "${line#*=}")"
    value="${value%\"}"
    value="${value#\"}"
    case "$key" in
      hostname | rexo_hostname)
        if [[ -z "$OPT_HOSTNAME" ]]; then OPT_HOSTNAME="$value"; fi
        ;;
      email | acme_email)
        if [[ "$OPT_EMAIL_SET" == "0" ]]; then
          OPT_EMAIL="$value"
          OPT_EMAIL_SET=1
        fi
        ;;
      ref | rexo_ref)
        if [[ -z "$OPT_REF" ]]; then OPT_REF="$value"; fi
        ;;
      antivirus | rexo_antivirus)
        b="$(parse_bool "$value")" || usage_error "$file line $n: antivirus must be yes or no."
        if [[ -z "$OPT_ANTIVIRUS" ]]; then OPT_ANTIVIRUS="$b"; fi
        ;;
      scheduled_backups | backups)
        b="$(parse_bool "$value")" || usage_error "$file line $n: scheduled_backups must be yes or no."
        if [[ -z "$OPT_SCHEDULED_BACKUPS" ]]; then OPT_SCHEDULED_BACKUPS="$b"; fi
        ;;
      yes | assume_yes)
        b="$(parse_bool "$value")" || usage_error "$file line $n: yes must be true or false."
        if [[ "$b" == "1" ]]; then OPT_YES=1; fi
        ;;
      *) usage_error "$file line $n: unknown setting '$key'." ;;
    esac
  done <"$file"
}

# ---------------------------------------------------------------------------
# Validation (pure)
# ---------------------------------------------------------------------------

# Prints why a hostname is not acceptable and returns 1, or returns 0.
validate_hostname() {
  local h="$1" label tld count=0
  local re_chars='^[a-z0-9.-]+$'
  local re_tld='^(xn--[a-z0-9-]+|[a-z]{2,})$'
  local re_ipv4='^[0-9]+(\.[0-9]+){3}$'
  local -a parts
  if [[ -z "$h" ]]; then
    printf 'A hostname is required, for example mail.example.org.'
    return 1
  fi
  if [[ "$h" =~ $re_ipv4 || "$h" == *:* ]]; then
    printf '"%s" is an IP address. Rexo needs a name such as mail.example.org.' "$h"
    return 1
  fi
  if [[ "${#h}" -gt 253 ]]; then
    printf 'The hostname is longer than 253 characters.'
    return 1
  fi
  if ! [[ "$h" =~ $re_chars ]]; then
    printf '"%s" contains characters that are not allowed. Use lowercase letters, digits, hyphens and dots only.' "$h"
    return 1
  fi
  if [[ "$h" != *.* ]]; then
    printf '"%s" is not a full name. Include the domain, for example mail.example.org.' "$h"
    return 1
  fi
  if [[ "$h" == .* || "$h" == *. || "$h" == *..* ]]; then
    printf '"%s" has an empty part. Check the dots.' "$h"
    return 1
  fi
  local IFS=.
  read -r -a parts <<<"$h"
  for label in "${parts[@]}"; do
    count=$((count + 1))
    if [[ "${#label}" -gt 63 ]]; then
      printf 'The part "%s" is longer than 63 characters.' "$label"
      return 1
    fi
    if [[ "$label" == -* || "$label" == *- ]]; then
      printf 'The part "%s" starts or ends with a hyphen.' "$label"
      return 1
    fi
  done
  tld="${parts[$((count - 1))]}"
  if ! [[ "$tld" =~ $re_tld ]]; then
    printf '"%s" does not end in a real domain ending.' "$h"
    return 1
  fi
  case "$tld" in
    local | localhost | localdomain | lan | internal | test | example | invalid | home | corp)
      printf '"%s" is a private name that the internet cannot reach. Use a public name such as mail.example.org.' "$h"
      return 1
      ;;
  esac
  return 0
}

validate_email() {
  local re='^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
  [[ "$1" =~ $re ]]
}

validate_ref() {
  local re='^[A-Za-z0-9][A-Za-z0-9._/-]*$'
  [[ "${#1}" -le 200 && "$1" =~ $re && "$1" != *..* ]]
}

# ---------------------------------------------------------------------------
# Distribution detection
# ---------------------------------------------------------------------------

os_release_get() {
  local key="$1" file="$2" line val
  line="$(grep -E "^${key}=" "$file" 2>/dev/null | tail -n 1 || true)"
  val="${line#*=}"
  val="${val%$'\r'}"
  val="${val%\"}"
  val="${val#\"}"
  val="${val%\'}"
  val="${val#\'}"
  printf '%s' "$val"
}

# Prints the family for an os-release ID and ID_LIKE, or returns 1.
family_for() {
  local id="$1" like="$2" w
  case "$id" in
    opensuse-microos | sle-micro | sl-micro | opensuse-aeon | opensuse-kalpa) return 1 ;;
    debian | ubuntu | raspbian | linuxmint | pop | kali | devuan | zorin | elementary | neon)
      printf 'debian'
      return 0
      ;;
    rhel | centos | rocky | almalinux | fedora | amzn | ol | cloudlinux | eurolinux | virtuozzo)
      printf 'rhel'
      return 0
      ;;
    opensuse | opensuse-leap | opensuse-tumbleweed | opensuse-slowroll | sles | sled | sles_sap)
      printf 'suse'
      return 0
      ;;
    arch | archarm | manjaro | endeavouros | cachyos | garuda)
      printf 'arch'
      return 0
      ;;
    alpine)
      printf 'alpine'
      return 0
      ;;
  esac
  for w in $like; do
    case "$w" in
      debian | ubuntu)
        printf 'debian'
        return 0
        ;;
      rhel | fedora | centos)
        printf 'rhel'
        return 0
        ;;
      suse | opensuse)
        printf 'suse'
        return 0
        ;;
      arch)
        printf 'arch'
        return 0
        ;;
      alpine)
        printf 'alpine'
        return 0
        ;;
    esac
  done
  return 1
}

# Prints amd64 or arm64 for a `uname -m` value, or returns 1.
normalize_arch() {
  case "$1" in
    x86_64 | amd64) printf 'amd64' ;;
    aarch64 | arm64) printf 'arm64' ;;
    *) return 1 ;;
  esac
}

# Prints a reason and returns 1 when the release is too old to support.
# Derivatives that we only know through ID_LIKE are not version-checked.
os_version_problem() {
  local id="$1" ver="$2" min=""
  case "$id" in
    ubuntu) min="20.04" ;;
    debian) min="11" ;;
    rhel | centos | rocky | almalinux | ol) min="8" ;;
    fedora) min="39" ;;
    sles | sled | opensuse-leap) min="15" ;;
    alpine) min="3.18" ;;
    amzn)
      if [[ "$ver" != 2023* ]]; then
        printf 'Amazon Linux %s is past its end of life. Rexo supports Amazon Linux 2023.' "${ver:-2}"
        return 1
      fi
      return 0
      ;;
    *) return 0 ;;
  esac
  if [[ -n "$ver" && -n "$min" ]] && version_lt "$ver" "$min"; then
    printf 'This release (%s %s) is too old. Rexo needs version %s or newer.' "$id" "$ver" "$min"
    return 1
  fi
  return 0
}

pkg_manager_for() {
  case "$1" in
    debian) printf 'apt' ;;
    rhel)
      if have dnf; then printf 'dnf'; elif have yum; then printf 'yum'; else printf 'dnf'; fi
      ;;
    suse) printf 'zypper' ;;
    arch) printf 'pacman' ;;
    alpine) printf 'apk' ;;
  esac
}

pkg_manager_binary() {
  case "$1" in
    apt) printf 'apt-get' ;;
    *) printf '%s' "$1" ;;
  esac
}

detect_service_manager() {
  if [[ -d "${REXO_SYSTEMD_DIR:-/run/systemd/system}" ]] && have systemctl; then
    printf 'systemd'
  elif have rc-service; then
    printf 'openrc'
  elif have service; then
    printf 'sysv'
  else
    printf 'none'
  fi
}

# Fills the OS_* variables. Returns 1 with a message in OS_ERROR when this
# system is not one Rexo can install on.
OS_ERROR=""
detect_os() {
  local kernel machine problem
  OS_ERROR=""
  kernel="$(uname -s 2>/dev/null || echo unknown)"
  if [[ "$kernel" != "Linux" ]]; then
    OS_ERROR="Rexo runs on Linux servers. This machine reports \"$kernel\"."
    return 1
  fi
  if [[ ! -r "$REXO_OS_RELEASE" ]]; then
    OS_ERROR="Cannot read $REXO_OS_RELEASE, so the Linux distribution is unknown. Rexo supports Debian, Ubuntu, RHEL, Rocky, AlmaLinux, CentOS Stream, Fedora, Amazon Linux 2023, openSUSE, SLES, Arch and Alpine."
    return 1
  fi
  OS_ID="$(lower "$(os_release_get ID "$REXO_OS_RELEASE")")"
  OS_ID_LIKE="$(lower "$(os_release_get ID_LIKE "$REXO_OS_RELEASE")")"
  OS_VERSION_ID="$(os_release_get VERSION_ID "$REXO_OS_RELEASE")"
  OS_CODENAME="$(os_release_get VERSION_CODENAME "$REXO_OS_RELEASE")"
  OS_UBUNTU_CODENAME="$(os_release_get UBUNTU_CODENAME "$REXO_OS_RELEASE")"
  OS_DEBIAN_CODENAME="$(os_release_get DEBIAN_CODENAME "$REXO_OS_RELEASE")"
  OS_PRETTY="$(os_release_get PRETTY_NAME "$REXO_OS_RELEASE")"
  if [[ -z "$OS_PRETTY" ]]; then OS_PRETTY="$OS_ID $OS_VERSION_ID"; fi

  if ! OS_FAMILY="$(family_for "$OS_ID" "$OS_ID_LIKE")"; then
    OS_FAMILY=""
    OS_ERROR="$OS_PRETTY is not supported. Rexo installs on Debian, Ubuntu, RHEL, Rocky, AlmaLinux, CentOS Stream, Fedora, Amazon Linux 2023, openSUSE, SLES, Arch and Alpine. Image-based systems that cannot install packages the usual way are not supported."
    return 1
  fi
  if ! problem="$(os_version_problem "$OS_ID" "$OS_VERSION_ID")"; then
    OS_ERROR="$problem"
    return 1
  fi
  machine="$(uname -m 2>/dev/null || echo unknown)"
  if ! OS_ARCH="$(normalize_arch "$machine")"; then
    OS_ARCH=""
    OS_ERROR="This machine has a \"$machine\" processor. Rexo supports 64-bit Intel/AMD (x86_64) and 64-bit ARM (arm64) only."
    return 1
  fi
  PKG_MGR="$(pkg_manager_for "$OS_FAMILY")"
  SERVICE_MGR="$(detect_service_manager)"
  return 0
}

# ---------------------------------------------------------------------------
# The .env file
# ---------------------------------------------------------------------------

env_get() {
  local file="$1" key="$2" line val
  [[ -r "$file" ]] || return 0
  line="$(grep -E "^${key}=" "$file" 2>/dev/null | tail -n 1 || true)"
  val="${line#*=}"
  val="${val%$'\r'}"
  if [[ "$val" == \"*\" && "${#val}" -ge 2 ]]; then
    val="${val#\"}"
    val="${val%\"}"
  elif [[ "$val" == \'*\' && "${#val}" -ge 2 ]]; then
    val="${val#\'}"
    val="${val%\'}"
  fi
  printf '%s' "$val"
}

secret_bytes_for() {
  case "$1" in
    REXO_SECRET_KEY | REXO_WEBMAIL_SECRET_KEY | REXO_BOOTSTRAP_TOKEN | REXO_INTERNAL_TOKEN) printf '32' ;;
    *) printf '24' ;;
  esac
}

# Prints the full .env text. Secrets already in the existing file are kept
# exactly; only missing ones are generated. Args: existing file, hostname,
# version, ACME email, antivirus flag.
render_env() {
  local existing="$1" hostname="$2" version="$3" email="$4" antivirus="$5"
  local key value
  printf '# Rexo.email settings. Written by the installer; keep this file private.\n'
  printf '# The passwords and keys below are never regenerated. Back this file up.\n'
  for key in $ENV_KEYS; do
    case "$key" in
      REXO_HOSTNAME) value="$hostname" ;;
      REXO_VERSION) value="$version" ;;
      ACME_EMAIL) value="$email" ;;
      REXO_ANTIVIRUS) value="$antivirus" ;;
      *)
        value="$(env_get "$existing" "$key")"
        if [[ -z "$value" ]]; then
          value="$(gen_hex "$(secret_bytes_for "$key")")" || return 1
        fi
        ;;
    esac
    printf '%s=%s\n' "$key" "$value"
  done
  # Optional settings an administrator added by hand are kept as they are.
  for key in $ENV_OPTIONAL_KEYS; do
    value="$(env_get "$existing" "$key")"
    if [[ -n "$value" ]]; then printf '%s=%s\n' "$key" "$value"; fi
  done
}

# Names of settings in an existing .env that the contract does not define.
env_unknown_keys() {
  local file="$1" key
  [[ -r "$file" ]] || return 0
  grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$file" 2>/dev/null | cut -d= -f1 | while IFS= read -r key; do
    # shellcheck disable=SC2086  # ENV_KEYS is a word list
    if ! word_in_list "$key" $ENV_KEYS $ENV_OPTIONAL_KEYS; then
      printf '%s\n' "$key"
    fi
  done || true
}

load_redact_values() {
  local file="$1" key value out=""
  [[ -r "$file" ]] || return 0
  for key in $ENV_SECRET_KEYS; do
    value="$(env_get "$file" "$key")"
    if [[ -n "$value" ]]; then
      out="${out}${value}"$'\n'
    fi
  done
  REXO_REDACT_VALUES="$out"
}

write_env_file() {
  local content unknown
  unknown="$(env_unknown_keys "$REXO_ENV_FILE" | tr '\n' ' ')"
  if [[ -n "$(trim "$unknown")" ]]; then
    warn "These settings in $REXO_ENV_FILE are not used by Rexo and are being dropped: $unknown"
  fi
  if is_dry; then
    if [[ -f "$REXO_ENV_FILE" ]]; then
      info "[dry run] would update $REXO_ENV_FILE, keeping every existing password and key"
    else
      info "[dry run] would create $REXO_ENV_FILE (mode 600, owner root) with newly generated passwords and keys"
    fi
    return 0
  fi
  content="$(render_env "$REXO_ENV_FILE" "$HOSTNAME_FQDN" "$SOURCE_VERSION" "$ACME_EMAIL_VALUE" "$ANTIVIRUS_VALUE")" ||
    die "Could not generate secrets: no source of secure random numbers was found (/dev/urandom or openssl)."
  printf '%s\n' "$content" | write_file "$REXO_ENV_FILE" 600
  load_redact_values "$REXO_ENV_FILE"
}

antivirus_enabled() {
  [[ "$(env_get "$REXO_ENV_FILE" REXO_ANTIVIRUS)" == "1" ]]
}

# ---------------------------------------------------------------------------
# Network helpers
# ---------------------------------------------------------------------------

http_get() {
  local url="$1" dest="$2"
  if have curl; then
    curl -fsSL --retry 3 --retry-delay 2 --connect-timeout 15 --proto '=https' --proto-redir '=https' -o "$dest" "$url"
  elif have wget; then
    wget -q -T 30 -O "$dest" "$url"
  else
    return 127
  fi
}

# Prints a small text response. Args: url, seconds, optional extra header,
# optional address family (4 or 6, curl only).
http_text() {
  local url="$1" seconds="${2:-8}" header="${3:-}" family="${4:-}"
  local -a args
  if have curl; then
    args=(-fsSL --connect-timeout "$seconds" --max-time "$((seconds * 2))" --proto '=https')
    if [[ -n "$header" ]]; then args+=(-H "$header"); fi
    if [[ -n "$family" ]]; then args+=("-$family"); fi
    curl "${args[@]}" "$url" 2>/dev/null
  elif have wget; then
    if [[ -n "$family" ]]; then return 1; fi
    if [[ -n "$header" ]]; then
      wget -q -T "$seconds" --header "$header" -O - "$url" 2>/dev/null
    else
      wget -q -T "$seconds" -O - "$url" 2>/dev/null
    fi
  else
    return 127
  fi
}

# Opens and closes a TCP connection. 0 open, 1 closed or filtered, 2 cannot test.
tcp_probe() {
  local host="$1" port="$2" seconds="${3:-6}"
  have timeout || return 2
  # shellcheck disable=SC2016  # expanded by the inner bash on purpose
  if timeout "$seconds" bash -c 'exec 3<>"/dev/tcp/$1/$2"' _ "$host" "$port" >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

is_ipv4() {
  local re='^[0-9]{1,3}(\.[0-9]{1,3}){3}$'
  [[ "$1" =~ $re ]]
}

ipv4_reverse_name() {
  local a b c d
  IFS=. read -r a b c d <<<"$1"
  printf '%s.%s.%s.%s.in-addr.arpa' "$d" "$c" "$b" "$a"
}

# True for addresses that the public internet cannot reach.
is_private_ip() {
  case "$1" in
    10.* | 127.* | 169.254.* | 192.168.* | 0.*) return 0 ;;
    172.1[6-9].* | 172.2[0-9].* | 172.3[01].*) return 0 ;;
    100.6[4-9].* | 100.[7-9][0-9].* | 100.1[01][0-9].* | 100.12[0-7].*) return 0 ;;
    ::1 | fe80:* | fc* | fd*) return 0 ;;
  esac
  return 1
}

# Looks a record up in public DNS. Args: type (A, AAAA, PTR), name.
# Prints one value per line. Returns 2 when no lookup tool worked at all.
# The system resolver is deliberately not used for this: /etc/hosts usually
# maps the server's own name to 127.0.1.1, which says nothing about what the
# rest of the internet sees.
dns_lookup() {
  local type="$1" name="$2" out="" tried=0
  if have dig; then
    tried=1
    out="$(dig +short +time=3 +tries=2 "$type" "$name" 2>/dev/null || true)"
  elif have host; then
    tried=1
    out="$(host -W 3 -t "$type" "$name" 2>/dev/null |
      sed -n -e 's/.* has address \(.*\)$/\1/p' -e 's/.* has IPv6 address \(.*\)$/\1/p' -e 's/.* domain name pointer \(.*\)$/\1/p' || true)"
  fi
  if [[ "$tried" == "0" ]]; then
    out="$(http_text "https://cloudflare-dns.com/dns-query?name=${name}&type=${type}" 6 'accept: application/dns-json' |
      tr ',' '\n' | sed -n 's/.*"data":"\([^"]*\)".*/\1/p')" && tried=1
  fi
  if [[ "$tried" == "0" ]]; then
    return 2
  fi
  printf '%s\n' "$out" | filter_dns_answers "$type"
}

filter_dns_answers() {
  local type="$1" line
  while IFS= read -r line; do
    line="$(lower "$(trim "$line")")"
    line="${line%.}"
    [[ -n "$line" ]] || continue
    case "$type" in
      A) if is_ipv4 "$line"; then printf '%s\n' "$line"; fi ;;
      AAAA) if [[ "$line" == *:* ]]; then printf '%s\n' "$line"; fi ;;
      *) printf '%s\n' "$line" ;;
    esac
  done
}

local_global_ips() {
  if have ip; then
    ip -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 || true
  fi
}

detect_public_ips() {
  local url ip
  PUBLIC_IPV4=""
  PUBLIC_IPV6=""
  for url in https://ipv4.icanhazip.com https://api.ipify.org https://ifconfig.me/ip; do
    ip="$(trim "$(http_text "$url" 6 "" 4 || true)")"
    if is_ipv4 "$ip"; then
      PUBLIC_IPV4="$ip"
      break
    fi
  done
  if [[ -z "$PUBLIC_IPV4" ]]; then
    # No working lookup service: fall back to a public address on an interface.
    for ip in $(local_global_ips); do
      if is_ipv4 "$ip" && ! is_private_ip "$ip"; then
        PUBLIC_IPV4="$ip"
        break
      fi
    done
  fi
  ip="$(lower "$(trim "$(http_text https://ipv6.icanhazip.com 5 "" 6 || true)")")"
  if [[ "$ip" == *:* && "$ip" != *[!0-9a-f:]* ]]; then
    PUBLIC_IPV6="$ip"
  fi
}

# Lines of $1 that do not appear in $2 (both newline-separated).
lines_not_in() {
  local a="$1" b="$2" line
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    if ! grep -xF -- "$line" <<<"$b" >/dev/null; then
      printf '%s\n' "$line"
    fi
  done <<<"$a"
}

# ---------------------------------------------------------------------------
# Services, ports and other software on the host
# ---------------------------------------------------------------------------

service_active() {
  local name="$1"
  case "${SERVICE_MGR:-$(detect_service_manager)}" in
    systemd) systemctl is-active --quiet "$name" 2>/dev/null ;;
    openrc) rc-service "$name" status >/dev/null 2>&1 ;;
    sysv) service "$name" status >/dev/null 2>&1 ;;
    *) return 1 ;;
  esac
}

# "port process" lines for every listening TCP socket. Process may be "-".
listening_sockets() {
  if have ss; then
    ss -H -ltnp 2>/dev/null | awk '{
      n = split($4, a, ":"); proc = "-"
      if (match($0, /users:\(\("[^"]+"/)) { proc = substr($0, RSTART + 9, RLENGTH - 10) }
      print a[n], proc
    }' || true
  elif have netstat; then
    netstat -ltnp 2>/dev/null | awk '$1 ~ /^tcp/ {
      n = split($4, a, ":"); proc = "-"
      if ($NF ~ /\//) { split($NF, b, "/"); proc = b[2] }
      print a[n], proc
    }' || true
  else
    return 2
  fi
}

docker_usable() {
  have docker && docker info >/dev/null 2>&1
}

rexo_containers_exist() {
  docker_usable || return 1
  [[ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$REXO_PROJECT" 2>/dev/null || true)" ]]
}

# Host ports currently published by Rexo's own containers, one per line.
rexo_published_ports() {
  docker_usable || return 0
  docker ps --filter "label=com.docker.compose.project=$REXO_PROJECT" --format '{{.Ports}}' 2>/dev/null |
    tr ',' '\n' | sed -n 's/.*:\([0-9][0-9]*\)->.*/\1/p' | sort -u || true
}

# Prints "name|what it is" for each mail server or control panel found on the
# host itself. Looks at files and service state, not processes: Rexo's own
# containers run postfix and dovecot and are visible in the host process list.
detect_conflicting_software() {
  local entry path label svc
  for entry in \
    "/usr/local/cpanel|cPanel" \
    "/usr/local/psa|Plesk" \
    "/opt/psa|Plesk" \
    "/www/server/panel|aaPanel" \
    "/usr/local/directadmin|DirectAdmin" \
    "/usr/local/CyberCP|CyberPanel" \
    "/usr/local/hestia|HestiaCP" \
    "/usr/local/vesta|VestaCP" \
    "/usr/local/ispconfig|ISPConfig" \
    "/usr/share/webmin/virtual-server|Virtualmin" \
    "/opt/mailcow-dockerized|mailcow" \
    "/opt/zimbra|Zimbra" \
    "/opt/iredmail|iRedMail" \
    "/opt/iRedAPD|iRedMail" \
    "/home/user-data/mail|Mail-in-a-Box" \
    "/opt/stalwart|Stalwart" \
    "/opt/stalwart-mail|Stalwart" \
    "/opt/mailu|Mailu" \
    "/mailu|Mailu"; do
    path="${entry%%|*}"
    label="${entry#*|}"
    if [[ -e "$path" ]]; then
      printf 'panel|%s|%s\n' "$label" "$path"
    fi
  done
  for entry in \
    "postfix|Postfix" \
    "exim4|Exim" \
    "exim|Exim" \
    "sendmail|Sendmail" \
    "dovecot|Dovecot" \
    "opensmtpd|OpenSMTPD" \
    "smtpd|OpenSMTPD" \
    "courier-mta|Courier" \
    "qmail|qmail" \
    "haraka|Haraka" \
    "maddy|Maddy" \
    "stalwart-mail|Stalwart" \
    "cyrus-imapd|Cyrus IMAP"; do
    svc="${entry%%|*}"
    label="${entry#*|}"
    if service_active "$svc"; then
      printf 'active|%s|%s\n' "$label" "$svc"
    fi
  done
  if docker_usable; then
    docker ps --format '{{.Names}} {{.Image}}' 2>/dev/null |
      grep -Ei 'mailcow|mailu|poste\.io|docker-mailserver|mailserver/|stalwart|maddy|modoboa|iredmail|mailinabox' |
      grep -Ev "^${REXO_PROJECT}[-_]" |
      awk '{print "container|" $2 "|" $1}' || true
  fi
}

# Prints one firewall name per line: ufw, firewalld, nftables, iptables.
detect_firewalls() {
  if have ufw && ufw status 2>/dev/null | grep -i '^Status: active' >/dev/null; then
    printf 'ufw\n'
  fi
  if have firewall-cmd && [[ "$(firewall-cmd --state 2>/dev/null || true)" == "running" ]]; then
    printf 'firewalld\n'
    return 0
  fi
  if have nft && nft list ruleset 2>/dev/null | grep 'policy drop' >/dev/null; then
    printf 'nftables\n'
  elif have iptables && iptables -S INPUT 2>/dev/null | grep -- '^-P INPUT DROP' >/dev/null; then
    printf 'iptables\n'
  fi
}

# Prints the commands the user should run for one firewall. We never run them.
firewall_commands() {
  local fw="$1" p list=""
  case "$fw" in
    ufw)
      for p in $REXO_PORTS; do printf 'ufw allow %s/tcp\n' "$p"; done
      ;;
    firewalld)
      for p in $REXO_PORTS; do printf 'firewall-cmd --permanent --add-port=%s/tcp\n' "$p"; done
      printf 'firewall-cmd --reload\n'
      ;;
    nftables)
      for p in $REXO_PORTS; do list="${list}${list:+, }$p"; done
      printf 'nft add rule inet filter input tcp dport { %s } accept\n' "$list"
      ;;
    iptables)
      list="${REXO_PORTS// /,}"
      printf 'iptables -I INPUT -p tcp -m multiport --dports %s -j ACCEPT\n' "$list"
      ;;
  esac
}

print_firewall_advice() {
  local fws fw
  fws="$(detect_firewalls)"
  say ""
  say "Firewall"
  if [[ -z "$fws" ]]; then
    info "No active host firewall was found. Rexo did not change any firewall settings."
  else
    info "Rexo does not change firewall rules. Run these yourself to let mail and web traffic in:"
    for fw in $fws; do
      say ""
      info "$fw:"
      firewall_commands "$fw" | while IFS= read -r line; do info "  $line"; done
      case "$fw" in
        nftables) info "  (your table and chain may have other names; check with: nft list ruleset)" ;;
        iptables) info "  (save the rule the way your distribution expects, or it is lost at reboot)" ;;
      esac
    done
  fi
  info "If your provider has its own firewall or security group, open TCP ${REXO_PORTS// /, } there too."
}

# ---------------------------------------------------------------------------
# Preflight checks. Each one only looks; none changes anything.
# ---------------------------------------------------------------------------

add_finding() {
  FIND_LEVEL+=("$1")
  FIND_TITLE+=("$2")
  FIND_FIX+=("${3:-}")
}

count_findings() {
  local level="$1" n=0 l
  for l in ${FIND_LEVEL[@]+"${FIND_LEVEL[@]}"}; do
    if [[ "$l" == "$level" ]]; then n=$((n + 1)); fi
  done
  printf '%s' "$n"
}

mem_total_mb() {
  awk '/^MemTotal:/ {print int($2 / 1024); found = 1} END {if (!found) print 0}' "$REXO_MEMINFO" 2>/dev/null || printf '0'
}

# Free space in MB on the filesystem that holds (or will hold) a path.
free_mb() {
  local path="$1"
  while [[ ! -d "$path" && "$path" != "/" ]]; do
    path="$(dirname "$path")"
  done
  df -Pk "$path" 2>/dev/null | awk 'NR == 2 {print int($4 / 1024)}' || true
}

cpu_count() {
  if have nproc; then
    nproc 2>/dev/null || printf '1'
  else
    getconf _NPROCESSORS_ONLN 2>/dev/null || printf '1'
  fi
}

check_memory() {
  local mb
  mb="$(mem_total_mb)"
  if [[ "$mb" -le 0 ]]; then
    add_finding warn "Could not read how much memory this server has." "Rexo needs at least 2 GB."
    return 0
  fi
  if [[ "$ANTIVIRUS_VALUE" == "1" && "$mb" -lt "$MEM_ANTIVIRUS_MB" ]]; then
    add_finding block "Virus scanning needs 4 GB of memory; this server has ${mb} MB." \
      "Run again without --antivirus (or with --no-antivirus), or move to a server with 4 GB or more."
  elif [[ "$mb" -lt "$MEM_WARN_MB" ]]; then
    add_finding warn "This server has ${mb} MB of memory; 2 GB is the minimum Rexo is designed for." \
      "Building and running may be slow or fail when memory runs out. Adding swap space helps the build."
  else
    add_finding ok "Memory: ${mb} MB"
  fi
}

check_disk() {
  local docker_root="/var/lib/docker" mb_home mb_docker lowest where
  if docker_usable; then
    docker_root="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)"
  fi
  mb_home="$(free_mb "$REXO_HOME")"
  mb_docker="$(free_mb "$docker_root")"
  mb_home="${mb_home:-0}"
  mb_docker="${mb_docker:-0}"
  lowest="$mb_home"
  where="$REXO_HOME"
  if [[ "$mb_docker" -lt "$lowest" ]]; then
    lowest="$mb_docker"
    where="$docker_root"
  fi
  if [[ "$lowest" -lt "$DISK_BLOCK_MB" && "$PREFLIGHT_MODE" == "install" && "$INSTALL_MODE" == "fresh" ]]; then
    add_finding block "Only ${lowest} MB of disk space is free for $where; the install needs at least 8 GB." \
      "Free up space or attach a larger disk. Mail storage needs room on top of this."
  elif [[ "$lowest" -lt "$DISK_WARN_MB" ]]; then
    add_finding warn "${lowest} MB of disk space is free for $where; 20 GB or more is recommended." \
      "Mailboxes, the mail queue and backups all grow over time. Plan for more space."
  else
    add_finding ok "Disk: ${lowest} MB free"
  fi
}

check_cpu() {
  local n
  n="$(cpu_count)"
  if [[ "$n" -lt 2 ]]; then
    add_finding warn "This server has one processor core; two or more are recommended." \
      "Rexo will work, but spam filtering and the first build will be slow."
  else
    add_finding ok "Processor cores: $n"
  fi
}

check_time_sync() {
  local v svc
  if have timedatectl; then
    v="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)"
    if [[ "$v" == "yes" ]] || timedatectl status 2>/dev/null | grep -i 'synchronized: yes' >/dev/null; then
      add_finding ok "Clock is synchronised"
      return 0
    fi
  fi
  for svc in chronyd chrony ntpd ntp ntpsec systemd-timesyncd openntpd; do
    if service_active "$svc"; then
      add_finding ok "Clock is kept in sync by $svc"
      return 0
    fi
  done
  add_finding warn "The clock does not appear to be synchronised." \
    "Wrong time breaks certificates and sign-in codes. Turn on time sync, for example: timedatectl set-ntp true (or install chrony)."
}

check_internet() {
  local rc=0
  if have curl || have wget; then
    if http_text "https://github.com/" 10 >/dev/null 2>&1 || http_text "https://download.docker.com/" 10 >/dev/null 2>&1; then
      add_finding ok "Outbound internet (HTTPS) works"
      return 0
    fi
  else
    tcp_probe github.com 443 8 || rc=$?
    if [[ "$rc" != "1" ]]; then
      # Reached it, or cannot test without curl/wget (they get installed later).
      add_finding ok "Outbound internet: no problem found"
      return 0
    fi
  fi
  add_finding block "This server cannot reach the internet over HTTPS." \
    "The installer downloads Docker and the Rexo source. Check the network, DNS, proxy and outbound firewall rules for port 443."
}

check_dns_resolution() {
  if have getent; then
    if getent hosts github.com >/dev/null 2>&1; then
      add_finding ok "DNS lookups work"
    else
      add_finding block "This server cannot look up names on the internet (DNS is not working)." \
        "Check /etc/resolv.conf has a working nameserver, for example 'nameserver 1.1.1.1'."
    fi
  fi
}

# --- mail-ops: the local DNS resolver's private network ------------------------

# The first three numbers of the /24 network the resolver container lives on
# (deployment/compose.yaml, REXO_RESOLVER_NET). Read from the env file when
# set there; anything that is not three numbers falls back to the default,
# as compose itself would refuse it.
REXO_RESOLVER_NET_DEFAULT="10.201.53"
resolver_net() {
  local net
  net="$(env_get "$REXO_ENV_FILE" REXO_RESOLVER_NET)"
  if [[ "$net" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] \
    && [[ "${BASH_REMATCH[1]}" -le 255 && "${BASH_REMATCH[2]}" -le 255 && "${BASH_REMATCH[3]}" -le 255 ]]; then
    printf '%s' "$net"
  else
    printf '%s' "$REXO_RESOLVER_NET_DEFAULT"
  fi
}

# "a.b.c.d" -> integer. Prints nothing for anything else.
ipv4_to_int() {
  local IFS=. a b c d
  [[ "$1" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || return 1
  read -r a b c d <<<"$1"
  [[ "$a" -le 255 && "$b" -le 255 && "$c" -le 255 && "$d" -le 255 ]] || return 1
  printf '%s' $(((a << 24) | (b << 16) | (c << 8) | d))
}

# True when "a.b.c.d[/len]" overlaps the network "x.x.x.x" / len.
cidr_overlaps_net() {
  local cidr="$1" base="$2" base_len="$3" ip len mine theirs shorter mask
  ip="${cidr%%/*}"
  len=32
  if [[ "$cidr" == */* ]]; then len="${cidr#*/}"; fi
  [[ "$len" =~ ^[0-9]+$ && "$len" -ge 1 && "$len" -le 32 ]] || return 1
  theirs="$(ipv4_to_int "$ip")" || return 1
  mine="$(ipv4_to_int "$base")" || return 1
  shorter="$len"
  if [[ "$shorter" -gt "$base_len" ]]; then shorter="$base_len"; fi
  mask=$(((0xFFFFFFFF << (32 - shorter)) & 0xFFFFFFFF))
  [[ $((theirs & mask)) -eq $((mine & mask)) ]]
}

# True when "a.b.c.d[/len]" overlaps the /24 network "x.y.z".
cidr_overlaps_net24() {
  cidr_overlaps_net "$1" "$2.0" 24
}

# The host interface Docker created for one of Rexo's own fixed-range
# networks ("dns", "campaigns"), if it exists already (a re-run or
# `rexo doctor`); its addresses are not a clash.
own_bridge() {
  local id
  if have docker; then
    id="$(docker network inspect --format '{{.Id}}' "${REXO_PROJECT}_$1" 2>/dev/null || true)"
    if [[ -n "$id" ]]; then printf 'br-%s' "${id:0:12}"; fi
  fi
}

own_resolver_bridge() {
  own_bridge dns
}

own_campaign_bridge() {
  own_bridge campaigns
}

# Prints the first route or address on this server that overlaps base/len,
# ignoring lines for the interface named in $3 (Rexo's own bridge).
network_clash() {
  local base="$1" base_len="$2" own="$3" line token
  have ip || return 0
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    if [[ -n "$own" && " $line " == *" $own "* ]]; then continue; fi
    for token in $line; do
      [[ "$token" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}(/[0-9]{1,2})?$ ]] || continue
      if cidr_overlaps_net "$token" "$base" "$base_len"; then
        printf '%s' "$token"
        return 0
      fi
    done
  done < <({ ip -4 route show 2>/dev/null; ip -4 -o addr show 2>/dev/null; } || true)
}

check_resolver_network() {
  local net clash
  have ip || return 0
  net="$(resolver_net)"
  clash="$(network_clash "$net.0" 24 "$(own_resolver_bridge)")"
  if [[ -n "$clash" ]]; then
    add_finding warn "This server already uses $clash, which overlaps the private network $net.0/24 Rexo gives its DNS resolver." \
      "Choose another range: set REXO_RESOLVER_NET=<three numbers, for example 10.123.45> in $REXO_ENV_FILE, then run: rexo restart"
  else
    add_finding ok "The DNS resolver's private network ($net.0/24) is free"
  fi
}

# --- campaigns: the private network between the API and Postfix ----------------

# Fixed in deployment/compose.yaml (rexo_campaigns), Postfix's main.cf
# (rexo_campaign_networks) and Rspamd (sign_networks, local_addrs).
REXO_CAMPAIGN_NET="10.254.254.248"
REXO_CAMPAIGN_NET_LEN=29

check_campaign_network() {
  local clash
  have ip || return 0
  clash="$(network_clash "$REXO_CAMPAIGN_NET" "$REXO_CAMPAIGN_NET_LEN" "$(own_campaign_bridge)")"
  if [[ -n "$clash" ]]; then
    add_finding warn "This server already uses $clash, which overlaps the private network $REXO_CAMPAIGN_NET/$REXO_CAMPAIGN_NET_LEN that campaign mail takes from the API to the mail server." \
      "Campaigns cannot send while the two overlap. Move the other network or VPN route off $REXO_CAMPAIGN_NET/$REXO_CAMPAIGN_NET_LEN, then run: rexo restart"
  else
    add_finding ok "The campaigns' private network ($REXO_CAMPAIGN_NET/$REXO_CAMPAIGN_NET_LEN) is free"
  fi
}

# --- mail-ops: is the resolver working? (rexo doctor) ---------------------------

# Asks the resolver container. Tests replace this function.
resolver_drill() {
  compose exec -T unbound drill "$@" </dev/null 2>/dev/null
}

# The rcode (NOERROR, NXDOMAIN, SERVFAIL, ...) from drill's output.
drill_rcode() {
  sed -n 's/.*rcode: \([A-Z]*\).*/\1/p' | head -n 1
}

# The answers of one record type from drill's output, one per line.
drill_answers() {
  local type="$1"
  awk -v t="$type" '!/^;/ && NF >= 5 && $4 == t {print $5}'
}

doctor_check_resolver() {
  local out rcode answers
  out="$(resolver_drill @127.0.0.1 . NS || true)"
  rcode="$(printf '%s\n' "$out" | drill_rcode)"
  answers="$(printf '%s\n' "$out" | drill_answers NS)"
  if [[ "$rcode" != "NOERROR" || -z "$answers" ]]; then
    add_finding warn "The local DNS resolver does not answer, so spam blocklist checks are not working." \
      "Check it with: rexo logs unbound. The server must be allowed to send DNS questions out (UDP and TCP port 53)."
    return 0
  fi
  add_finding ok "The local DNS resolver answers"

  # Spamhaus always lists 127.0.0.2 as a test entry. 127.255.255.x means the
  # list refused to answer this server.
  out="$(resolver_drill @127.0.0.1 2.0.0.127.zen.spamhaus.org A || true)"
  answers="$(printf '%s\n' "$out" | drill_answers A | tr '\n' ' ')"
  case " $answers" in
    *" 127.255.255."*)
      add_finding warn "A spam blocklist refused this server's test query (answer: ${answers% })." \
        "This server's address may be on a shared or cloud range, or it sends too many queries. The other spam checks keep working; see the blocklist's website for its access rules."
      ;;
    *" 127.0.0.2 "* | *" 127.0.0.4 "* | *" 127.0.0.10 "*)
      add_finding ok "Spam blocklist checks work"
      ;;
    *)
      add_finding warn "A spam blocklist test query got no answer." \
        "Blocklist servers may be slow or unreachable from this server. Run rexo doctor again later; if it stays like this, see: rexo logs unbound"
      ;;
  esac

  # A domain with deliberately broken DNSSEC signatures must fail.
  out="$(resolver_drill @127.0.0.1 dnssec-failed.org A || true)"
  rcode="$(printf '%s\n' "$out" | drill_rcode)"
  case "$rcode" in
    SERVFAIL) add_finding ok "The local DNS resolver checks DNSSEC signatures" ;;
    NOERROR)
      add_finding warn "The local DNS resolver does not check DNSSEC signatures." \
        "Look for errors about the root key or the clock in: rexo logs unbound. A wrong system time breaks DNSSEC."
      ;;
    *) : ;;
  esac
}

check_hostname_dns() {
  local a aaaa resolved mine wrong rc=0
  READY_DNS="unknown"
  a="$(dns_lookup A "$HOSTNAME_FQDN")" || rc=$?
  if [[ "$rc" == "2" ]]; then
    add_finding warn "Could not check where $HOSTNAME_FQDN points (no DNS lookup tool worked)." \
      "Make sure $HOSTNAME_FQDN has an A record pointing to this server before opening the setup link."
    return 0
  fi
  aaaa="$(dns_lookup AAAA "$HOSTNAME_FQDN" || true)"
  resolved="$(printf '%s\n%s\n' "$a" "$aaaa" | sed '/^$/d')"
  mine="$(printf '%s\n%s\n%s\n' "$PUBLIC_IPV4" "$PUBLIC_IPV6" "$(local_global_ips)" | sed '/^$/d')"
  if [[ -z "$resolved" ]]; then
    READY_DNS="missing"
    add_finding warn "$HOSTNAME_FQDN does not point anywhere yet." \
      "Add a DNS A record: $HOSTNAME_FQDN -> ${PUBLIC_IPV4:-the public IP of this server}. Until it works, the HTTPS certificate cannot be issued and the setup link will not open."
    return 0
  fi
  if [[ -z "$mine" ]]; then
    add_finding warn "Could not work out this server's public IP address, so $HOSTNAME_FQDN could not be compared with it." \
      "$HOSTNAME_FQDN currently points to: $(printf '%s' "$resolved" | tr '\n' ' ')"
    return 0
  fi
  if [[ -n "$aaaa" ]]; then
    add_finding warn "$HOSTNAME_FQDN has an AAAA (IPv6) record: $(printf '%s' "$aaaa" | tr '\n' ' ')" \
      "This release uses IPv4 for mail, so other mail servers that try IPv6 first would get no answer. Remove the AAAA record for $HOSTNAME_FQDN and keep only the A record."
  fi
  wrong="$(lines_not_in "$resolved" "$mine")"
  if [[ -z "$wrong" ]]; then
    READY_DNS="ok"
    add_finding ok "$HOSTNAME_FQDN points to this server ($(printf '%s' "$resolved" | tr '\n' ' '))"
  else
    READY_DNS="wrong"
    add_finding warn "$HOSTNAME_FQDN points to $(printf '%s' "$wrong" | tr '\n' ' '), which is not this server (${PUBLIC_IPV4:-address unknown})." \
      "Change the DNS A record for $HOSTNAME_FQDN to ${PUBLIC_IPV4:-the public IP of this server}, and remove or correct any AAAA record. The HTTPS certificate cannot be issued until every address is right."
  fi
}

check_reverse_dns() {
  local ptr rc=0
  READY_PTR="unknown"
  if [[ -z "$PUBLIC_IPV4" ]]; then
    return 0
  fi
  ptr="$(dns_lookup PTR "$(ipv4_reverse_name "$PUBLIC_IPV4")")" || rc=$?
  if [[ "$rc" == "2" ]]; then
    return 0
  fi
  ptr="$(printf '%s\n' "$ptr" | head -n 1)"
  if [[ "$ptr" == "$HOSTNAME_FQDN" ]]; then
    READY_PTR="ok"
    add_finding ok "Reverse DNS for $PUBLIC_IPV4 is $HOSTNAME_FQDN"
  elif [[ -z "$ptr" ]]; then
    READY_PTR="missing"
    add_finding warn "The IP address $PUBLIC_IPV4 has no reverse DNS (PTR) record." \
      "Set it to $HOSTNAME_FQDN in your server provider's control panel (it is not set in your normal DNS zone). Without it, Gmail, Outlook and others reject or junk your mail."
  else
    READY_PTR="wrong"
    add_finding warn "Reverse DNS for $PUBLIC_IPV4 is \"$ptr\", not $HOSTNAME_FQDN." \
      "Change it to $HOSTNAME_FQDN in your server provider's control panel. A mismatch makes other mail servers distrust your mail."
  fi
}

check_outbound_25() {
  local host rc tested=0
  READY_PORT25="unknown"
  for host in gmail-smtp-in.l.google.com mx1.mail.icloud.com mx.zoho.com; do
    rc=0
    tcp_probe "$host" 25 7 || rc=$?
    if [[ "$rc" == "0" ]]; then
      READY_PORT25="ok"
      add_finding ok "Outbound port 25 is open (reached $host)"
      return 0
    fi
    if [[ "$rc" == "1" ]]; then tested=1; fi
  done
  if [[ "$tested" == "0" ]]; then
    add_finding warn "Could not test outbound port 25 (the 'timeout' tool is missing)." \
      "After installing, run: rexo doctor"
    return 0
  fi
  READY_PORT25="blocked"
  add_finding warn "Outbound port 25 looks blocked: none of three large mail providers could be reached." \
    "Many hosting providers block port 25 until you ask. Without it this server can receive mail but cannot deliver mail to other providers. Ask your provider's support to open outbound TCP 25 for $(printf '%s' "${PUBLIC_IPV4:-this server}"). Rexo does not work around the block."
}

check_ports() {
  local sockets ours port proc rc=0 busy=0
  sockets="$(listening_sockets)" || rc=$?
  if [[ "$rc" == "2" ]]; then
    add_finding warn "Could not check which ports are in use (neither 'ss' nor 'netstat' is installed)." \
      "Ports ${REXO_PORTS// /, } must be free. If one is taken, starting Rexo fails and names the port."
    return 0
  fi
  ours="$(rexo_published_ports)"
  for port in $REXO_PORTS; do
    proc="$(printf '%s\n' "$sockets" | awk -v p="$port" '$1 == p {print $2; exit}')"
    if [[ -z "$proc" ]]; then
      continue
    fi
    if grep -x -- "$port" <<<"$ours" >/dev/null; then
      continue
    fi
    busy=1
    if [[ "$proc" == "-" ]]; then proc="another program"; fi
    add_finding block "Port $port is already in use by $proc." \
      "Rexo needs port $port ($(port_purpose "$port")). Stop and disable the program using it, then run the installer again. To see it: ss -ltnp 'sport = :$port'"
  done
  if [[ "$busy" == "0" ]]; then
    add_finding ok "Ports ${REXO_PORTS// /, } are free"
  fi
}

port_purpose() {
  case "$1" in
    25) printf 'mail between servers' ;;
    80) printf 'certificate renewal and redirect to HTTPS' ;;
    443) printf 'webmail and admin panel' ;;
    465) printf 'sending mail from apps, TLS' ;;
    587) printf 'sending mail from apps, STARTTLS' ;;
    993) printf 'reading mail from apps, IMAP' ;;
    4190) printf 'mail filter rules, ManageSieve' ;;
    *) printf 'Rexo' ;;
  esac
}

check_conflicting_software() {
  local found kind label detail any=0
  found="$(detect_conflicting_software)"
  while IFS='|' read -r kind label detail; do
    [[ -n "$kind" ]] || continue
    any=1
    case "$kind" in
      panel)
        add_finding block "$label is installed on this server ($detail)." \
          "Rexo must not share a server with another mail system or hosting control panel: both want the same ports and would break each other. Use a fresh server for Rexo."
        ;;
      active)
        add_finding block "The mail server $label is running on this server (service: $detail)." \
          "Rexo brings its own mail services. If you do not need $label, stop it yourself (for example: systemctl disable --now $detail) and run the installer again. Rexo will not remove it for you."
        ;;
      container)
        add_finding block "Another mail system is running in Docker (container $detail, image $label)." \
          "Stop that system or use a different server. Rexo will not touch containers it did not create."
        ;;
    esac
  done <<<"$found"
  if [[ "$any" == "0" ]]; then
    add_finding ok "No other mail server or hosting control panel found"
  fi
}

check_existing_docker() {
  if have docker && docker --version 2>&1 | grep -i podman >/dev/null; then
    add_finding block "The 'docker' command on this server is Podman pretending to be Docker." \
      "Rexo needs Docker Engine with the Compose plugin. Remove the podman-docker package yourself, then run the installer again."
  fi
}

check_install_dir() {
  if [[ -e "$REXO_HOME" && ! -d "$REXO_HOME" ]]; then
    add_finding block "$REXO_HOME exists and is not a folder." "Move it out of the way; Rexo installs into $REXO_HOME."
    return 0
  fi
  if [[ -d "$REXO_HOME" && ! -f "$REXO_ENV_FILE" && ! -f "$REXO_STATE_FILE" ]]; then
    if [[ -n "$(find "$REXO_HOME" -mindepth 1 -maxdepth 1 ! -name backups 2>/dev/null || true)" ]]; then
      add_finding block "$REXO_HOME already exists, has files in it, and was not created by this installer." \
        "Move or remove that folder yourself if it is not needed; Rexo will not overwrite it."
    fi
  fi
}

check_service_manager() {
  if [[ "$SERVICE_MGR" == "none" ]] && ! docker_usable; then
    add_finding warn "No service manager (systemd or OpenRC) was found." \
      "The installer may not be able to start Docker. If it fails, start the Docker daemon yourself and run the installer again."
  fi
}

run_preflight() {
  FIND_LEVEL=()
  FIND_TITLE=()
  FIND_FIX=()
  check_memory
  check_disk
  check_cpu
  check_time_sync
  check_dns_resolution
  check_resolver_network
  check_campaign_network
  check_internet
  detect_public_ips
  check_hostname_dns
  check_reverse_dns
  check_outbound_25
  check_ports
  check_conflicting_software
  check_existing_docker
  check_service_manager
  if [[ "$PREFLIGHT_MODE" == "install" ]]; then
    check_install_dir
  fi
}

print_findings() {
  local i level pass label colour n
  n="${#FIND_LEVEL[@]}"
  for pass in ok warn block; do
    i=0
    while [[ "$i" -lt "$n" ]]; do
      level="${FIND_LEVEL[$i]}"
      if [[ "$level" == "$pass" ]]; then
        case "$level" in
          ok)
            label="ok     "
            colour="$C_GREEN"
            ;;
          warn)
            label="warning"
            colour="$C_YELLOW"
            ;;
          *)
            label="problem"
            colour="$C_RED"
            ;;
        esac
        printf '  %s%s%s  %s\n' "$colour" "$label" "$C_RESET" "${FIND_TITLE[$i]}"
        log_line "$label: ${FIND_TITLE[$i]}"
        if [[ -n "${FIND_FIX[$i]}" ]]; then
          printf '           %s\n' "${FIND_FIX[$i]}"
          log_line "    fix: ${FIND_FIX[$i]}"
        fi
      fi
      i=$((i + 1))
    done
  done
}

# ---------------------------------------------------------------------------
# Packages and Docker
# ---------------------------------------------------------------------------

pkg_refresh_index() {
  if [[ "$PKG_INDEX_FRESH" == "1" ]]; then return 0; fi
  case "$PKG_MGR" in
    apt) run apt-get update -qq || return 1 ;;
    zypper) run zypper --non-interactive refresh || return 1 ;;
    apk) run apk update || return 1 ;;
    *) : ;;
  esac
  PKG_INDEX_FRESH=1
}

pkg_install() {
  case "$PKG_MGR" in
    apt) run env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@" ;;
    dnf) run dnf -y install "$@" ;;
    yum) run yum -y install "$@" ;;
    zypper) run zypper --non-interactive install --no-recommends "$@" ;;
    # No -y refresh here: a partial upgrade is unsupported on Arch. If the
    # package database is stale this fails and we say what to do.
    pacman) run pacman -S --noconfirm --needed "$@" ;;
    apk) run apk add "$@" ;;
    *) return 1 ;;
  esac
}

pkg_install_optional() {
  local pkg
  for pkg in "$@"; do
    if ! pkg_install "$pkg" 2>/dev/null; then
      log_line "optional package $pkg was not installed"
    fi
  done
}

# Commands the installer itself needs, mapped to package names that are the
# same in all five families.
missing_base_packages() {
  local out=""
  if ! have curl && ! have wget; then out="$out curl"; fi
  if ! have tar; then out="$out tar"; fi
  if ! have gzip; then out="$out gzip"; fi
  # Checks the signature of a release before it is unpacked.
  if ! have openssl; then out="$out openssl"; fi
  if [[ ! -d /etc/ssl/certs && ! -d /etc/pki/tls/certs ]]; then out="$out ca-certificates"; fi
  trim "$out"
}

install_base_packages() {
  local missing
  missing="$(missing_base_packages)"
  if [[ -z "$missing" ]]; then
    ok "Download tools are already installed"
    return 0
  fi
  info "Installing: $missing"
  pkg_refresh_index || die "Could not refresh the package list. Check the package manager works (see the messages above), then run the installer again."
  # shellcheck disable=SC2086  # a word list of package names
  pkg_install $missing || die "Could not install $missing with $PKG_MGR. Fix the package manager error above and run the installer again."
}

# Decides where Docker comes from. Prints one of:
#   official-apt <debian|ubuntu> <codename>
#   official-rpm <centos|rhel|fedora>
#   distro
# Docker's own repository is used wherever Docker publishes one for the
# distribution; everything else uses the distribution's packages.
docker_install_plan() {
  local family="$1" id="$2" codename="$3" ubuntu_codename="$4" debian_codename="$5"
  case "$family" in
    debian)
      if [[ "$id" == "ubuntu" && -n "$codename" ]]; then
        printf 'official-apt ubuntu %s' "$codename"
      elif [[ "$id" == "debian" && -n "$codename" ]]; then
        printf 'official-apt debian %s' "$codename"
      elif [[ "$id" == "raspbian" ]]; then
        printf 'distro'
      elif [[ -n "$ubuntu_codename" ]]; then
        printf 'official-apt ubuntu %s' "$ubuntu_codename"
      elif [[ -n "$debian_codename" ]]; then
        printf 'official-apt debian %s' "$debian_codename"
      else
        printf 'distro'
      fi
      ;;
    rhel)
      case "$id" in
        fedora) printf 'official-rpm fedora' ;;
        rhel) printf 'official-rpm rhel' ;;
        amzn) printf 'distro' ;;
        *) printf 'official-rpm centos' ;;
      esac
      ;;
    *) printf 'distro' ;;
  esac
}

describe_docker_plan() {
  # shellcheck disable=SC2086
  set -- $1
  case "${1:-}" in
    official-apt) printf "Docker's official package repository for %s (%s)" "$2" "$3" ;;
    official-rpm) printf "Docker's official package repository (%s packages)" "$2" ;;
    *) printf "%s's own packages (Docker does not publish a repository for it)" "${OS_PRETTY:-this distribution}" ;;
  esac
}

compose_v2_available() {
  have docker && docker compose version >/dev/null 2>&1
}

install_docker_official_apt() {
  local distro="$1" codename="$2" arch keyfile="/etc/apt/keyrings/docker.asc" list="/etc/apt/sources.list.d/docker.list"
  local created_list=0
  arch="$(dpkg --print-architecture 2>/dev/null || echo "$OS_ARCH")"
  run install -m 0755 -d /etc/apt/keyrings || return 1
  if [[ ! -s "$keyfile" ]]; then
    run_download "https://download.docker.com/linux/$distro/gpg" "$keyfile" || return 1
    run chmod a+r "$keyfile" || return 1
  fi
  if ! grep -Rqs 'download\.docker\.com' /etc/apt/sources.list /etc/apt/sources.list.d 2>/dev/null; then
    printf 'deb [arch=%s signed-by=%s] https://download.docker.com/linux/%s %s stable\n' "$arch" "$keyfile" "$distro" "$codename" |
      write_file "$list" 644
    created_list=1
  fi
  PKG_INDEX_FRESH=0
  if pkg_refresh_index && pkg_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin; then
    return 0
  fi
  # Remove only the repository entry this run added, so apt keeps working.
  if [[ "$created_list" == "1" ]] && ! is_dry; then
    rm -f "$list"
    PKG_INDEX_FRESH=0
  fi
  return 1
}

install_docker_official_rpm() {
  local flavour="$1" repo="/etc/yum.repos.d/docker-ce.repo"
  if [[ ! -s "$repo" ]]; then
    run_download "https://download.docker.com/linux/$flavour/docker-ce.repo" "$repo" || return 1
  fi
  pkg_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
}

install_docker_distro() {
  case "$OS_FAMILY" in
    debian)
      pkg_refresh_index || return 1
      pkg_install docker.io || return 1
      pkg_install_optional docker-compose-v2 docker-buildx
      ;;
    rhel)
      # Amazon Linux 2023 and others without a Docker-published repository.
      pkg_install docker || return 1
      pkg_install_optional docker-compose-plugin docker-buildx-plugin
      ;;
    suse)
      pkg_refresh_index || return 1
      pkg_install docker || return 1
      pkg_install_optional docker-compose docker-buildx
      ;;
    arch)
      pkg_install docker docker-compose docker-buildx || return 1
      ;;
    alpine)
      pkg_refresh_index || return 1
      pkg_install docker || return 1
      pkg_install_optional docker-cli-compose docker-cli-buildx
      ;;
    *) return 1 ;;
  esac
}

run_download() {
  local url="$1" dest="$2"
  log_line "download $url -> $dest"
  if is_dry; then
    printf '    %s[dry run]%s would download: %s -> %s\n' "$C_DIM" "$C_RESET" "$url" "$dest"
    return 0
  fi
  http_get "$url" "$dest.tmp.$$" || {
    rm -f "$dest.tmp.$$"
    err "Could not download $url"
    return 1
  }
  mv -f "$dest.tmp.$$" "$dest"
}

# Last resort for distributions with Docker but no Compose v2 package:
# Docker's own release binary, checked against the published checksum.
install_compose_binary() {
  local machine url dir="/usr/local/lib/docker/cli-plugins" tmp expected actual
  case "$OS_ARCH" in
    amd64) machine="x86_64" ;;
    arm64) machine="aarch64" ;;
    *) return 1 ;;
  esac
  url="https://github.com/docker/compose/releases/download/${REXO_COMPOSE_FALLBACK_VERSION}/docker-compose-linux-${machine}"
  info "No Compose package is available here; installing Docker Compose $REXO_COMPOSE_FALLBACK_VERSION from Docker's releases."
  if is_dry; then
    printf '    %s[dry run]%s would download and verify: %s -> %s/docker-compose\n' "$C_DIM" "$C_RESET" "$url" "$dir"
    return 0
  fi
  tmp="$(mktemp -d)"
  remember_cleanup "$tmp"
  http_get "$url" "$tmp/docker-compose" || return 1
  http_get "$url.sha256" "$tmp/docker-compose.sha256" || return 1
  expected="$(awk '{print $1; exit}' "$tmp/docker-compose.sha256")"
  actual="$(sha256_of "$tmp/docker-compose")" || return 1
  if [[ -z "$expected" || "$expected" != "$actual" ]]; then
    err "The downloaded Docker Compose file does not match its published checksum. It was not installed."
    return 1
  fi
  run install -m 0755 -d "$dir" || return 1
  run install -m 0755 "$tmp/docker-compose" "$dir/docker-compose" || return 1
  log_line "installed compose fallback binary $REXO_COMPOSE_FALLBACK_VERSION"
}

docker_install_help() {
  case "$OS_FAMILY" in
    rhel)
      info "On RHEL-family systems this usually means packages such as podman-docker, buildah or runc are in the way."
      info "Remove them yourself if you do not need them, then run the installer again."
      ;;
    suse)
      info "On SLES, Docker lives in the Containers Module. Turn it on with SUSEConnect, then run the installer again."
      ;;
    arch)
      info "On Arch, bring the system up to date first (pacman -Syu), then run the installer again."
      ;;
    alpine)
      info "On Alpine, Docker is in the 'community' repository. Enable it in /etc/apk/repositories, then run the installer again."
      ;;
  esac
  info "Or install Docker Engine and the Compose plugin yourself ($REXO_DOCS_URL), then run the installer again: it will use what is there."
}

ensure_docker() {
  local plan
  if have docker; then
    ok "Docker is already installed ($(docker --version 2>/dev/null | head -n 1 || echo 'version unknown')); leaving it as it is"
  else
    plan="$(docker_install_plan "$OS_FAMILY" "$OS_ID" "$OS_CODENAME" "$OS_UBUNTU_CODENAME" "$OS_DEBIAN_CODENAME")"
    info "Installing Docker from $(describe_docker_plan "$plan")"
    # shellcheck disable=SC2086
    set -- $plan
    case "$1" in
      official-apt)
        if ! install_docker_official_apt "$2" "$3"; then
          warn "Docker's repository did not work for this release; using the distribution's Docker packages instead."
          install_docker_distro || {
            docker_install_help
            die "Could not install Docker."
          }
        fi
        ;;
      official-rpm)
        install_docker_official_rpm "$2" || {
          docker_install_help
          die "Could not install Docker from Docker's repository."
        }
        ;;
      *)
        install_docker_distro || {
          docker_install_help
          die "Could not install Docker from the distribution's packages."
        }
        ;;
    esac
  fi

  start_docker_service

  if is_dry; then
    return 0
  fi
  if ! compose_v2_available; then
    info "Docker is installed but the Compose plugin is missing; adding it."
    case "$OS_FAMILY" in
      debian) pkg_refresh_index && pkg_install_optional docker-compose-plugin docker-compose-v2 ;;
      rhel) pkg_install_optional docker-compose-plugin ;;
      suse) pkg_install_optional docker-compose ;;
      arch) pkg_install_optional docker-compose ;;
      alpine) pkg_install_optional docker-cli-compose ;;
    esac
    if ! compose_v2_available; then
      install_compose_binary || true
    fi
    compose_v2_available || {
      docker_install_help
      die "Docker Compose v2 ('docker compose') is not available and could not be installed."
    }
  fi
  ok "Docker Compose is available ($(docker compose version --short 2>/dev/null || echo v2))"
}

start_docker_service() {
  local i=0
  if ! is_dry && docker info >/dev/null 2>&1; then
    ok "Docker is running"
    return 0
  fi
  case "$SERVICE_MGR" in
    systemd) run systemctl enable --now docker || die "Could not start Docker. See: systemctl status docker" ;;
    openrc)
      run rc-update add docker default || true
      run rc-service docker start || die "Could not start Docker. See: rc-service docker status"
      ;;
    sysv) run service docker start || die "Could not start Docker with 'service docker start'." ;;
    *) die "No service manager was found to start Docker. Start the Docker daemon yourself and run the installer again." ;;
  esac
  if is_dry; then return 0; fi
  while [[ "$i" -lt 30 ]]; do
    if docker info >/dev/null 2>&1; then
      ok "Docker is running"
      return 0
    fi
    sleep 1
    i=$((i + 1))
  done
  die "Docker was started but is not answering. Look at its log (journalctl -u docker, or /var/log/docker.log) and run the installer again."
}

# ---------------------------------------------------------------------------
# Source code
# ---------------------------------------------------------------------------

source_tarball_url() {
  printf '%s/archive/%s.tar.gz' "$REXO_REPO_URL" "$1"
}

# GitHub writes the commit id into the archive header; reading it needs no git.
tarball_commit() {
  { gzip -dc "$1" 2>/dev/null || true; } | head -c 1024 | LC_ALL=C grep -a -o 'comment=[0-9a-f]\{40\}' | head -n 1 | cut -d= -f2 || true
}

# Directory of the checkout this script sits in, if it is one.
local_checkout_dir() {
  local self="${BASH_SOURCE[0]:-}" dir
  [[ -n "$self" && -f "$self" ]] || return 1
  dir="$(cd "$(dirname "$self")/.." 2>/dev/null && pwd)" || return 1
  [[ -f "$dir/$REXO_COMPOSE_REL" && -f "$dir/installer/install.sh" ]] || return 1
  # The copy under /opt/rexo is the installed source, not a developer checkout.
  [[ "$dir" != "$REXO_SRC_DIR" && "$dir" != "$REXO_HOME" ]] || return 1
  printf '%s' "$dir"
}

# Puts new source in place: the old tree is kept as src.previous so an update
# can be undone, and the swap is two renames on one filesystem.
swap_source_into_place() {
  local new="$1"
  if [[ ! -f "$new/$REXO_COMPOSE_REL" ]]; then
    err "The downloaded source has no $REXO_COMPOSE_REL. This version of Rexo cannot be installed with this installer."
    return 1
  fi
  rm -rf "$REXO_HOME/src.previous" || return 1
  if [[ -d "$REXO_SRC_DIR" ]]; then
    mv "$REXO_SRC_DIR" "$REXO_HOME/src.previous" || return 1
  fi
  mv "$new" "$REXO_SRC_DIR" || return 1
}

# A fresh download folder under REXO_HOME, removed on exit. Prints its path.
new_fetch_dir() {
  local work
  mkdir -p "$REXO_HOME" || return 1
  work="$REXO_HOME/.fetch.$$"
  rm -rf "$work"
  mkdir -p "$work/unpack" || return 1
  printf '%s' "$work"
}

# Unpacks a downloaded tarball (already in $work/source.tar.gz) and puts it
# in place. Every member must stay inside the unpack folder.
unpack_source_into_place() {
  local work="$1" top entry
  if ! gzip -t "$work/source.tar.gz" 2>/dev/null; then
    err "The downloaded source archive is damaged. Try again."
    return 1
  fi
  while IFS= read -r entry; do
    case "$entry" in
      /* | ../* | */../* | *"/.." | "..")
        err "The downloaded source archive holds a file outside its own folder ($entry). It was not unpacked."
        return 1
        ;;
    esac
  done < <(tar -tzf "$work/source.tar.gz" 2>/dev/null || true)
  tar -xzf "$work/source.tar.gz" -C "$work/unpack" || return 1
  top="$(find "$work/unpack" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  if [[ -z "$top" ]]; then
    err "The downloaded source archive is empty."
    return 1
  fi
  swap_source_into_place "$top"
}

# Fetches any ref as GitHub's own archive, without a signature check (--ref
# for something that is not a release). Sets SOURCE_VERSION to the commit
# when known.
fetch_source_remote() {
  local ref="$1" url work commit
  url="$(source_tarball_url "$ref")"
  SOURCE_VERIFIED=0
  if is_dry; then
    printf '    %s[dry run]%s would download %s and unpack it into %s\n' "$C_DIM" "$C_RESET" "$url" "$REXO_SRC_DIR"
    SOURCE_VERSION="$ref"
    return 0
  fi
  work="$(new_fetch_dir)" || return 1
  remember_cleanup "$work"
  log_line "download $url"
  if ! http_get "$url" "$work/source.tar.gz"; then
    err "Could not download the Rexo source for \"$ref\" from $url"
    info "Check the version name and that this server can reach github.com."
    return 1
  fi
  commit="$(tarball_commit "$work/source.tar.gz")"
  unpack_source_into_place "$work" || return 1
  SOURCE_VERSION="${commit:-$ref}"
  rm -rf "$work"
}

# --- Signed releases ----------------------------------------------------------

# Downloads a URL and prints the HTTP status: 200, 404, ... A transfer that
# failed before any answer (no network) returns 1.
http_status_get() {
  local url="$1" dest="$2" code rc=0
  if have curl; then
    code="$(curl -sSL --retry 2 --retry-delay 2 --connect-timeout 15 --proto '=https' --proto-redir '=https' -o "$dest" -w '%{http_code}' "$url" 2>/dev/null)" || rc=$?
    code="${code:-000}"
    if [[ "$rc" -ne 0 && "$code" == "000" ]]; then return 1; fi
    printf '%s' "$code"
  elif have wget; then
    local headers
    headers="$(wget -q -S -T 30 -O "$dest" "$url" 2>&1)" || rc=$?
    # wget's 8 means "the server answered with an error". Only a real 404
    # counts as "not published": a rate limit or server error must not look
    # like a missing release.
    case "$rc" in
      0) printf '200' ;;
      8)
        code="$(printf '%s\n' "$headers" | sed -n 's/^ *HTTP\/[0-9.]* \([0-9][0-9][0-9]\).*/\1/p' | tail -n 1)"
        printf '%s' "${code:-000}"
        ;;
      *) return 1 ;;
    esac
  else
    return 127
  fi
}

# Downloads SHA256SUMS and SHA256SUMS.sig for a release into <dir>. <tag> is
# a release tag, or "latest" for the newest published release. Returns 0
# when found, 3 when there is no such release, 1 when it could not be asked.
release_fetch_sums() {
  local tag="$1" dir="$2" base code
  if [[ "$tag" == "latest" ]]; then
    base="$REXO_RELEASES_URL/latest/download"
  else
    base="$REXO_RELEASES_URL/download/$tag"
  fi
  log_line "download $base/SHA256SUMS"
  code="$(http_status_get "$base/SHA256SUMS" "$dir/SHA256SUMS")" || return 1
  case "$code" in
    200) : ;;
    404) return 3 ;;
    *) return 1 ;;
  esac
  code="$(http_status_get "$base/SHA256SUMS.sig" "$dir/SHA256SUMS.sig")" || return 1
  case "$code" in
    200) return 0 ;;
    # A release with checksums but no signature is not one this installer trusts.
    404) return 4 ;;
    *) return 1 ;;
  esac
}

# Checks SHA256SUMS against SHA256SUMS.sig with the release public key
# (REXO_RELEASE_PUBKEY_OVERRIDE replaces it, for the installer tests only).
# Returns 0 good, 1 bad signature, 2 cannot check (no key or no openssl).
release_verify_signature() {
  local dir="$1" key="${REXO_RELEASE_PUBKEY_OVERRIDE:-$REXO_RELEASE_PUBKEY}"
  [[ -n "$key" ]] || return 2
  have openssl || return 2
  {
    printf -- '-----BEGIN PUBLIC KEY-----\n'
    printf '%s\n' "$key"
    printf -- '-----END PUBLIC KEY-----\n'
  } >"$dir/release.pub"
  openssl pkeyutl -verify -pubin -inkey "$dir/release.pub" -rawin -in "$dir/SHA256SUMS" -sigfile "$dir/SHA256SUMS.sig" >/dev/null 2>&1 || return 1
}

# The tarball named in SHA256SUMS ("<sha256>  rexo-<tag>.tar.gz"), printed as
# "<sha256> <file> <tag>". Returns 1 if there is not exactly one.
release_tarball_entry() {
  local sums="$1" line sum file tag found="" count=0
  while IFS= read -r line; do
    line="${line%$'\r'}"
    sum="${line%% *}"
    file="${line##* }"
    file="${file#\*}"
    case "$file" in
      rexo-v*.tar.gz) : ;;
      *) continue ;;
    esac
    tag="${file#rexo-}"
    tag="${tag%.tar.gz}"
    [[ "$sum" =~ ^[0-9a-f]{64}$ && "$tag" =~ $REXO_RELEASE_TAG_RE ]] || continue
    found="$sum $file $tag"
    count=$((count + 1))
  done <"$sums"
  [[ "$count" -eq 1 ]] || return 1
  printf '%s' "$found"
}

RELEASE_TAG=""
RELEASE_SUM=""
RELEASE_FILE=""
RELEASE_DIR=""

# Finds and checks a release (tag or "latest"): downloads its checksums and
# signature into a new folder, verifies the signature, and sets RELEASE_TAG,
# RELEASE_FILE, RELEASE_SUM and RELEASE_DIR. Returns 0 on success, 3 when
# there is no such release, 1 for anything else (after saying why).
release_lookup() {
  local want="$1" dir rc=0 entry
  RELEASE_TAG=""
  RELEASE_SUM=""
  RELEASE_FILE=""
  dir="$(mktemp -d "${TMPDIR:-/tmp}/rexo-release.XXXXXX")" || return 1
  remember_cleanup "$dir"
  RELEASE_DIR="$dir"
  release_fetch_sums "$want" "$dir" || rc=$?
  case "$rc" in
    0) : ;;
    3) return 3 ;;
    4)
      err "The release has checksums but no signature (SHA256SUMS.sig), so it cannot be trusted. Nothing was installed."
      return 1
      ;;
    *)
      err "Could not ask $REXO_RELEASES_URL for the release. Check that this server can reach github.com, then try again."
      return 1
      ;;
  esac
  rc=0
  release_verify_signature "$dir" || rc=$?
  case "$rc" in
    0) : ;;
    2)
      if ! have openssl; then
        err "openssl is needed to check the release signature and is not installed. Install it (package openssl) and try again."
      else
        err "This installer has no release public key, so it cannot check the release signature. Use the installer from https://rexo.email/install.sh."
      fi
      return 1
      ;;
    *)
      err "The release signature does not match. The download may have been tampered with, so nothing was installed."
      info "Try again later. If it keeps happening, report it at $REXO_ISSUES_URL"
      return 1
      ;;
  esac
  if ! entry="$(release_tarball_entry "$dir/SHA256SUMS")"; then
    err "The release's SHA256SUMS does not name exactly one source archive. Nothing was installed."
    return 1
  fi
  RELEASE_SUM="${entry%% *}"
  entry="${entry#* }"
  RELEASE_FILE="${entry%% *}"
  RELEASE_TAG="${entry#* }"
  if [[ "$want" != "latest" && "$RELEASE_TAG" != "$want" ]]; then
    err "The checksums published for $want are for $RELEASE_TAG instead. Nothing was installed."
    return 1
  fi
  return 0
}

# Downloads the release tarball found by release_lookup, checks it against
# the signed checksum, and only then unpacks it.
fetch_source_release() {
  local url work actual
  url="$REXO_RELEASES_URL/download/$RELEASE_TAG/$RELEASE_FILE"
  if is_dry; then
    printf '    %s[dry run]%s would download %s, check it against the signed checksum and unpack it into %s\n' "$C_DIM" "$C_RESET" "$url" "$REXO_SRC_DIR"
    SOURCE_VERSION="$RELEASE_TAG"
    SOURCE_VERIFIED=1
    return 0
  fi
  work="$(new_fetch_dir)" || return 1
  remember_cleanup "$work"
  log_line "download $url"
  if ! http_get "$url" "$work/source.tar.gz"; then
    err "Could not download $url"
    info "Check that this server can reach github.com, then try again."
    return 1
  fi
  actual="$(sha256_of "$work/source.tar.gz")" || {
    err "Could not calculate a checksum (sha256sum, shasum and openssl are all missing)."
    return 1
  }
  if [[ "$actual" != "$RELEASE_SUM" ]]; then
    err "The downloaded release does not match its signed checksum. It was not unpacked, and nothing was changed."
    return 1
  fi
  unpack_source_into_place "$work" || return 1
  SOURCE_VERSION="$RELEASE_TAG"
  SOURCE_VERIFIED=1
  rm -rf "$work"
}

# Decides what to install, for the installer and `rexo update`. With no ref:
# the latest signed release, or main (with a warning) while none has been
# published. With a ref: that release if it is one, otherwise GitHub's
# archive of it, unverified and with a warning. Sets SOURCE_MODE and
# SOURCE_REF. Stops with a message on any failure.
choose_remote_source() {
  local ref="$1" rc=0
  if [[ -z "$ref" ]]; then
    release_lookup latest || rc=$?
    case "$rc" in
      0)
        SOURCE_MODE="release"
        SOURCE_REF="$RELEASE_TAG"
        ok "Latest release: $RELEASE_TAG (signature checked)"
        ;;
      3)
        # An installer that carries the release key comes from a published
        # release, so "no release" can only mean the releases were removed or
        # replaced by someone without the signing key. Installing unsigned
        # code then would defeat the signature check entirely.
        if [[ -n "${REXO_RELEASE_PUBKEY_OVERRIDE:-$REXO_RELEASE_PUBKEY}" ]]; then
          die "No signed release of Rexo was found at $REXO_RELEASES_URL, so nothing was installed. Try again later. To install a development version on purpose, pass --ref main."
        fi
        SOURCE_MODE="remote"
        SOURCE_REF="$REXO_DEFAULT_REF"
        warn "No release of Rexo has been published yet, so the development version ($REXO_DEFAULT_REF) will be installed. It is not signed and cannot be verified."
        ;;
      *) die "Could not find a release of Rexo to install." ;;
    esac
    return 0
  fi
  if [[ "$ref" =~ $REXO_RELEASE_TAG_RE ]]; then
    release_lookup "$ref" || rc=$?
    case "$rc" in
      0)
        SOURCE_MODE="release"
        SOURCE_REF="$RELEASE_TAG"
        ok "Release $RELEASE_TAG (signature checked)"
        warn "--ref was given: installing $RELEASE_TAG instead of the latest release."
        return 0
        ;;
      3) : ;;
      *) die "Release $ref could not be verified." ;;
    esac
  fi
  SOURCE_MODE="remote"
  SOURCE_REF="$ref"
  warn "--ref was given: \"$ref\" is not a signed release, so it is downloaded without a signature check. Only do this if you know why you need it."
}

fetch_source_local() {
  local from="$1" work version=""
  if have git && git -C "$from" rev-parse HEAD >/dev/null 2>&1; then
    version="$(git -C "$from" rev-parse HEAD 2>/dev/null || true)"
  fi
  SOURCE_VERSION="${version:-local-$(date -u +%Y%m%d%H%M%S)}"
  if is_dry; then
    printf '    %s[dry run]%s would copy %s into %s\n' "$C_DIM" "$C_RESET" "$from" "$REXO_SRC_DIR"
    return 0
  fi
  mkdir -p "$REXO_HOME"
  work="$REXO_HOME/.fetch.$$"
  rm -rf "$work"
  mkdir -p "$work/src" || return 1
  remember_cleanup "$work"
  tar -C "$from" --exclude=.git --exclude=node_modules --exclude=.next --exclude=.claude -cf - . | tar -C "$work/src" -xf - || return 1
  swap_source_into_place "$work/src" || return 1
  rm -rf "$work"
}

write_state_file() {
  local scheduled keep
  scheduled="${SCHEDULED_BACKUPS_VALUE:-$(env_get "$REXO_STATE_FILE" scheduled_backups)}"
  keep="${BACKUP_KEEP_VALUE:-$(env_get "$REXO_STATE_FILE" backup_keep)}"
  {
    printf 'ref=%s\n' "$SOURCE_REF"
    printf 'version=%s\n' "$SOURCE_VERSION"
    printf 'source=%s\n' "$SOURCE_MODE"
    printf 'verified=%s\n' "$SOURCE_VERIFIED"
    printf 'installer=%s\n' "$REXO_INSTALLER_VERSION"
    printf 'scheduled_backups=%s\n' "${scheduled:-1}"
    printf 'backup_keep=%s\n' "${keep:-$REXO_BACKUP_KEEP_DEFAULT}"
    printf 'updated_at=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  } | write_file "$REXO_STATE_FILE" 644
}

# Sets one key in the state file, keeping the others.
state_set() {
  local key="$1" value="$2"
  { cat "$REXO_STATE_FILE" 2>/dev/null || true; } | REXO_NEW_VALUE="$value" awk -v k="$key" '
    index($0, k "=") == 1 { print k "=" ENVIRON["REXO_NEW_VALUE"]; done = 1; next }
    { print }
    END { if (!done) print k "=" ENVIRON["REXO_NEW_VALUE"] }' | write_file "$REXO_STATE_FILE" 644
}

# Installs `rexo` and a private copy of this library from the fetched source.
# Uses rename, never in-place copy: a running `rexo update` keeps reading its
# old file safely.
install_cli() {
  local src_cli="$REXO_SRC_DIR/installer/rexo" src_lib="$REXO_SRC_DIR/installer/install.sh" bin_dir
  if is_dry; then
    printf '    %s[dry run]%s would install the rexo command at %s\n' "$C_DIM" "$C_RESET" "$REXO_BIN_PATH"
    return 0
  fi
  if [[ ! -f "$src_cli" || ! -f "$src_lib" ]]; then
    warn "This version of the source has no host CLI (installer/rexo), so the rexo command was not installed."
    return 0
  fi
  if [[ -e "$REXO_BIN_PATH" ]] && ! grep -q "$REXO_CLI_MARKER" "$REXO_BIN_PATH" 2>/dev/null; then
    warn "$REXO_BIN_PATH exists and is not Rexo's command, so it was left alone. Run Rexo's as: $REXO_TOOLS_DIR/rexo"
    bin_dir=""
  else
    bin_dir="$(dirname "$REXO_BIN_PATH")"
  fi
  mkdir -p "$REXO_TOOLS_DIR"
  cp "$src_lib" "$REXO_TOOLS_DIR/install.sh.new" && chmod 755 "$REXO_TOOLS_DIR/install.sh.new" && mv -f "$REXO_TOOLS_DIR/install.sh.new" "$REXO_TOOLS_DIR/install.sh"
  cp "$src_cli" "$REXO_TOOLS_DIR/rexo.new" && chmod 755 "$REXO_TOOLS_DIR/rexo.new" && mv -f "$REXO_TOOLS_DIR/rexo.new" "$REXO_TOOLS_DIR/rexo"
  if [[ -n "$bin_dir" ]]; then
    mkdir -p "$bin_dir"
    cp "$src_cli" "$REXO_BIN_PATH.new.$$" && chmod 755 "$REXO_BIN_PATH.new.$$" && mv -f "$REXO_BIN_PATH.new.$$" "$REXO_BIN_PATH"
    log_line "installed $REXO_BIN_PATH"
  fi
}

# ---------------------------------------------------------------------------
# Scheduled backups
# ---------------------------------------------------------------------------

# A whole number from 1 to 1000, for --keep.
valid_keep() {
  case "$1" in
    '' | *[!0-9]* | 0*) return 1 ;;
  esac
  [[ "$1" -le 1000 ]]
}

# How a daily job can be run here: systemd (a timer, when systemd is PID 1),
# periodic (OpenRC with the /etc/periodic folders Alpine's cron runs), none.
backup_schedule_kind() {
  local mgr="${SERVICE_MGR:-$(detect_service_manager)}"
  if [[ "$mgr" == "systemd" ]]; then
    printf 'systemd'
  elif [[ "$mgr" == "openrc" && -d "$(dirname "$REXO_PERIODIC_DIR")" ]]; then
    printf 'periodic'
  else
    printf 'none'
  fi
}

# The command the schedule runs. The private copy in the install folder, not
# $REXO_BIN_PATH: that one is left out when another tool owns the path.
backup_schedule_command() {
  printf '%s/rexo backup --keep %s' "$REXO_TOOLS_DIR" "$1"
}

render_backup_service() {
  cat <<EOF
# $REXO_SCHEDULE_MARKER. Written by the Rexo installer; changes are replaced
# on the next install or update. Turn it off with: rexo backup --schedule off
[Unit]
Description=Rexo.email daily backup (keeps the newest $1)
Wants=docker.service
After=docker.service

[Service]
Type=oneshot
ExecStart=$(backup_schedule_command "$1")
Nice=10
IOSchedulingClass=idle
EOF
}

render_backup_timer() {
  cat <<EOF
# $REXO_SCHEDULE_MARKER. Written by the Rexo installer; changes are replaced
# on the next install or update. Turn it off with: rexo backup --schedule off
[Unit]
Description=Daily Rexo.email backup at a quiet hour

[Timer]
OnCalendar=*-*-* $REXO_BACKUP_TIME:00
RandomizedDelaySec=20m
Persistent=true

[Install]
WantedBy=timers.target
EOF
}

render_backup_periodic() {
  cat <<EOF
#!/bin/sh
# $REXO_SCHEDULE_MARKER. Written by the Rexo installer; changes are replaced
# on the next install or update. Turn it off with: rexo backup --schedule off
# Run by crond with the other daily jobs in $REXO_PERIODIC_DIR.
{
  echo "---- \$(date '+%Y-%m-%d %H:%M:%S') scheduled backup ----"
  $(backup_schedule_command "$1")
  echo "---- finished with status \$? ----"
} >>$REXO_BACKUP_LOG 2>&1
EOF
}

# True when the file exists and was written by us.
is_schedule_file() {
  [[ -f "$1" ]] && grep -q "$REXO_SCHEDULE_MARKER" "$1" 2>/dev/null
}

# Writes the daily backup job for this system. Running it again rewrites the
# same files, so it is safe to repeat. Sets BACKUP_SCHEDULE_WHERE to a line
# saying where it runs and where its output goes, or returns 2 when this
# system has no way to run it.
BACKUP_SCHEDULE_WHERE=""
install_backup_schedule() {
  local keep="${1:-$REXO_BACKUP_KEEP_DEFAULT}" kind unit_dir="$REXO_SYSTEMD_UNIT_DIR"
  kind="$(backup_schedule_kind)"
  BACKUP_SCHEDULE_WHERE=""
  case "$kind" in
    systemd)
      if ! is_dry; then mkdir -p "$unit_dir" || return 1; fi
      render_backup_service "$keep" | write_file "$unit_dir/$REXO_BACKUP_UNIT.service" 644 || return 1
      render_backup_timer | write_file "$unit_dir/$REXO_BACKUP_UNIT.timer" 644 || return 1
      run systemctl daemon-reload || return 1
      run systemctl enable --now "$REXO_BACKUP_UNIT.timer" || return 1
      BACKUP_SCHEDULE_WHERE="systemd timer $REXO_BACKUP_UNIT.timer, daily around $REXO_BACKUP_TIME; output: journalctl -u $REXO_BACKUP_UNIT.service"
      ;;
    periodic)
      if ! is_dry; then mkdir -p "$REXO_PERIODIC_DIR" || return 1; fi
      # No dot in the name: run-parts skips files that have one.
      render_backup_periodic "$keep" | write_file "$REXO_PERIODIC_DIR/$REXO_BACKUP_UNIT" 755 || return 1
      # The daily folder only runs if crond does.
      if have rc-update && have rc-service; then
        run rc-update add crond default || warn "Could not add crond to the default runlevel. Daily backups need it: rc-update add crond default"
        if ! rc-service crond status >/dev/null 2>&1; then
          run rc-service crond start || warn "Could not start crond. Daily backups need it: rc-service crond start"
        fi
      fi
      BACKUP_SCHEDULE_WHERE="$REXO_PERIODIC_DIR/$REXO_BACKUP_UNIT, run by crond with the daily jobs (02:00 by default); output: $REXO_BACKUP_LOG"
      ;;
    *)
      return 2
      ;;
  esac
  log_line "scheduled backups on ($kind, keep $keep)"
  return 0
}

# Removes the daily backup job, whichever kind was set up. Only files that
# carry our marker are touched.
remove_backup_schedule() {
  local unit_dir="$REXO_SYSTEMD_UNIT_DIR" removed=0
  if is_schedule_file "$unit_dir/$REXO_BACKUP_UNIT.timer" || is_schedule_file "$unit_dir/$REXO_BACKUP_UNIT.service"; then
    if have systemctl; then
      run systemctl disable --now "$REXO_BACKUP_UNIT.timer" || true
    fi
    if is_schedule_file "$unit_dir/$REXO_BACKUP_UNIT.timer"; then run rm -f "${unit_dir:?}/${REXO_BACKUP_UNIT:?}.timer"; fi
    if is_schedule_file "$unit_dir/$REXO_BACKUP_UNIT.service"; then run rm -f "${unit_dir:?}/${REXO_BACKUP_UNIT:?}.service"; fi
    if have systemctl; then
      run systemctl daemon-reload || true
    fi
    removed=1
  fi
  if is_schedule_file "$REXO_PERIODIC_DIR/$REXO_BACKUP_UNIT"; then
    run rm -f "${REXO_PERIODIC_DIR:?}/${REXO_BACKUP_UNIT:?}"
    removed=1
  fi
  if [[ "$removed" == "1" ]]; then log_line "scheduled backups removed"; fi
  return 0
}

# Prints what to do by hand when the system has no scheduler we know.
print_no_scheduler_note() {
  local keep="$1"
  warn "This system has neither systemd nor Alpine's daily job folder, so no daily backup was scheduled."
  info "Run backups yourself, or add a line like this to root's crontab (crontab -e):"
  info "  30 3 * * * $(backup_schedule_command "$keep") >>$REXO_BACKUP_LOG 2>&1"
}

# Puts the schedule in the state SCHEDULED_BACKUPS_VALUE asks for.
apply_backup_schedule() {
  local keep="${BACKUP_KEEP_VALUE:-$REXO_BACKUP_KEEP_DEFAULT}" rc=0
  if [[ "$SCHEDULED_BACKUPS_VALUE" == "0" ]]; then
    remove_backup_schedule
    ok "Daily backups are off. Turn them on with: rexo backup --schedule on"
    return 0
  fi
  install_backup_schedule "$keep" || rc=$?
  case "$rc" in
    0) ok "Daily backup scheduled, keeping the newest $keep ($BACKUP_SCHEDULE_WHERE)" ;;
    2) print_no_scheduler_note "$keep" ;;
    *) warn "The daily backup could not be scheduled. Run backups with 'rexo backup' until this is fixed, or try: rexo backup --schedule on" ;;
  esac
  return 0
}

# ---------------------------------------------------------------------------
# Compose and health
# ---------------------------------------------------------------------------

compose() {
  docker compose --project-name "$REXO_PROJECT" --env-file "$REXO_ENV_FILE" -f "$REXO_SRC_DIR/$REXO_COMPOSE_REL" "$@"
}

# For commands that must see every service (ps, logs, stop, down), including
# the optional antivirus one even when it is turned off.
compose_all() {
  compose --profile antivirus "$@"
}

# For `up`: includes the antivirus profile only when it is turned on.
compose_configured() {
  if antivirus_enabled; then
    compose --profile antivirus "$@"
  else
    compose "$@"
  fi
}

compose_up() {
  if antivirus_enabled || [[ "$ANTIVIRUS_VALUE" == "1" ]]; then
    run_visible docker compose --project-name "$REXO_PROJECT" --env-file "$REXO_ENV_FILE" -f "$REXO_SRC_DIR/$REXO_COMPOSE_REL" --profile antivirus up -d "$@"
  else
    run_visible docker compose --project-name "$REXO_PROJECT" --env-file "$REXO_ENV_FILE" -f "$REXO_SRC_DIR/$REXO_COMPOSE_REL" up -d "$@"
  fi
}

# One line per container of the project: "service status health exitcode".
health_lines() {
  local ids id
  ids="$(docker ps -aq --filter "label=com.docker.compose.project=$REXO_PROJECT" 2>/dev/null || true)"
  for id in $ids; do
    docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.State.ExitCode}}' "$id" 2>/dev/null || true
  done
}

# Reads health_lines on stdin. Prints "ok", "wait <services>", "fail <services>"
# or "empty". A container that exited with status 0 is a finished one-off job.
# Unhealthy and restarting count as "wait": mail services can be unhealthy
# for a while until the API has created the database views they read.
evaluate_health() {
  awk '
    NF >= 4 {
      seen = 1
      svc = $1; status = $2; health = $3; code = $4
      if (status == "running" && (health == "healthy" || health == "none")) next
      if (status == "exited" && code == "0") next
      if (status == "dead" || (status == "exited" && code != "0")) { fail = fail " " svc; next }
      wait = wait " " svc
    }
    END {
      if (!seen) { print "empty"; exit }
      if (fail != "") { print "fail" fail; exit }
      if (wait != "") { print "wait" wait; exit }
      print "ok"
    }'
}

# Waits until every container is healthy. On failure sets HEALTH_FAILED to the
# services that are not right and returns 1.
HEALTH_FAILED=""
wait_for_health() {
  local timeout="${1:-$REXO_HEALTH_TIMEOUT}" start now verdict state last_note=0 bad_streak=0
  HEALTH_FAILED=""
  start="$(date +%s)"
  while :; do
    verdict="$(health_lines | evaluate_health || true)"
    verdict="${verdict:-empty}"
    state="${verdict%% *}"
    now="$(date +%s)"
    case "$state" in
      ok)
        return 0
        ;;
      fail)
        # A crashed container may be restarted by Docker; only give up when it
        # stays down for three checks in a row.
        bad_streak=$((bad_streak + 1))
        if [[ "$bad_streak" -ge 3 ]]; then
          HEALTH_FAILED="${verdict#fail }"
          return 1
        fi
        ;;
      *)
        bad_streak=0
        ;;
    esac
    if [[ $((now - start)) -ge "$timeout" ]]; then
      if [[ "$state" == "empty" ]]; then
        HEALTH_FAILED="(no containers were created)"
      else
        HEALTH_FAILED="${verdict#* }"
      fi
      return 1
    fi
    if [[ $((now - last_note)) -ge 30 ]]; then
      if [[ "$state" == "wait" ]]; then info "Still starting: ${verdict#wait }"; fi
      last_note="$now"
    fi
    sleep 5
  done
}

print_failed_services() {
  local svc
  err "These services did not start properly: $HEALTH_FAILED"
  for svc in $HEALTH_FAILED; do
    # shellcheck disable=SC2086
    if ! word_in_list "$svc" $REXO_SERVICES; then continue; fi
    say ""
    say "---- last lines from $svc ----"
    { compose_all logs --no-color --tail 40 "$svc" 2>&1 || true; } | redact | while IFS= read -r line; do
      printf '%s\n' "$line"
      log_line "[$svc] $line"
    done
  done
  say ""
  info "See everything with: rexo logs <service>     Check the server with: rexo doctor"
}

# ---------------------------------------------------------------------------
# Gathering settings, the plan and the closing summary
# ---------------------------------------------------------------------------

resolve_settings() {
  local existing_host existing_email existing_av existing_sched reason answer tries=0 suggestion=""
  existing_host="$(env_get "$REXO_ENV_FILE" REXO_HOSTNAME)"
  existing_email="$(env_get "$REXO_ENV_FILE" ACME_EMAIL)"
  existing_av="$(env_get "$REXO_ENV_FILE" REXO_ANTIVIRUS)"
  if [[ -f "$REXO_ENV_FILE" ]]; then
    INSTALL_MODE="rerun"
  fi

  # Hostname: option, then the existing install, then ask.
  HOSTNAME_FQDN="$(lower "$(trim "${OPT_HOSTNAME:-$existing_host}")")"
  if [[ -n "$HOSTNAME_FQDN" ]]; then
    if ! reason="$(validate_hostname "$HOSTNAME_FQDN")"; then
      die "$reason"
    fi
  else
    if [[ "$OPT_YES" == "1" ]] || ! tty_available; then
      die "A hostname is required. Run again with --hostname mail.example.org (use the name you will point at this server)."
    fi
    suggestion="$(lower "$(hostname -f 2>/dev/null || true)")"
    if ! validate_hostname "$suggestion" >/dev/null; then suggestion=""; fi
    say ""
    say "What is this server's full name? It is the address people will use for webmail"
    say "and mail apps, for example mail.example.org. It must point to this server in DNS."
    while :; do
      answer="$(lower "$(ask "Hostname" "$suggestion")")" || die "No terminal is attached. Run again with --hostname."
      if reason="$(validate_hostname "$answer")"; then
        HOSTNAME_FQDN="$answer"
        break
      fi
      warn "$reason"
      tries=$((tries + 1))
      if [[ "$tries" -ge 5 ]]; then die "No valid hostname was given."; fi
    done
  fi
  if [[ -n "$existing_host" && "$existing_host" != "$HOSTNAME_FQDN" ]]; then
    warn "The hostname is changing from $existing_host to $HOSTNAME_FQDN. Mail apps and DNS records that use the old name must be updated."
  fi

  # Certificate contact address: optional.
  if [[ "$OPT_EMAIL_SET" == "1" ]]; then
    ACME_EMAIL_VALUE="$(trim "$OPT_EMAIL")"
  elif [[ -n "$existing_email" || "$INSTALL_MODE" == "rerun" ]]; then
    ACME_EMAIL_VALUE="$existing_email"
  elif [[ "$OPT_YES" != "1" ]] && tty_available; then
    say ""
    say "An email address for certificate notices from Let's Encrypt (optional, press Enter to skip)."
    ACME_EMAIL_VALUE="$(ask "Email" "")" || ACME_EMAIL_VALUE=""
  fi
  if [[ -n "$ACME_EMAIL_VALUE" ]] && ! validate_email "$ACME_EMAIL_VALUE"; then
    die "\"$ACME_EMAIL_VALUE\" does not look like an email address. Use --email name@example.org, or leave it out."
  fi

  # Antivirus: option, then the existing install, otherwise off.
  if [[ -n "$OPT_ANTIVIRUS" ]]; then
    ANTIVIRUS_VALUE="$OPT_ANTIVIRUS"
  elif [[ "$existing_av" == "1" ]]; then
    ANTIVIRUS_VALUE="1"
  else
    ANTIVIRUS_VALUE="0"
  fi

  # Daily backups: option, then what this server had (a re-run must not turn
  # back on what `rexo backup --schedule off` turned off), otherwise on.
  existing_sched="$(env_get "$REXO_STATE_FILE" scheduled_backups)"
  if [[ -n "$OPT_SCHEDULED_BACKUPS" ]]; then
    SCHEDULED_BACKUPS_VALUE="$OPT_SCHEDULED_BACKUPS"
  elif [[ "$existing_sched" == "0" ]]; then
    SCHEDULED_BACKUPS_VALUE="0"
  else
    SCHEDULED_BACKUPS_VALUE="1"
  fi
  BACKUP_KEEP_VALUE="$(env_get "$REXO_STATE_FILE" backup_keep)"
  if ! valid_keep "$BACKUP_KEEP_VALUE"; then BACKUP_KEEP_VALUE="$REXO_BACKUP_KEEP_DEFAULT"; fi

  # Source: a local checkout when run from one and no version was asked for;
  # otherwise decided later by choose_remote_source (needs the network).
  if [[ -n "$OPT_REF" ]]; then
    validate_ref "$OPT_REF" || die "\"$OPT_REF\" is not a valid version name. Use a tag, branch or commit, for example --ref v1.2.0."
    SOURCE_REF="$OPT_REF"
    SOURCE_MODE="remote"
  elif SOURCE_LOCAL_DIR="$(local_checkout_dir)"; then
    SOURCE_MODE="local"
    SOURCE_REF="local"
  else
    SOURCE_LOCAL_DIR=""
    SOURCE_MODE="release"
    SOURCE_REF=""
  fi
}

# Fetches whatever choose_remote_source or resolve_settings picked.
fetch_chosen_source() {
  case "$SOURCE_MODE" in
    local) fetch_source_local "$SOURCE_LOCAL_DIR" || die "Could not copy the source from $SOURCE_LOCAL_DIR." ;;
    release) fetch_source_release || die "Could not get the Rexo release. Nothing was changed." ;;
    *) fetch_source_remote "$SOURCE_REF" || die "Could not get the Rexo source." ;;
  esac
}

print_plan() {
  local missing plan
  missing="$(missing_base_packages)"
  step "The plan"
  say ""
  say "  Server       $OS_PRETTY, $OS_ARCH"
  say "  Hostname     $HOSTNAME_FQDN"
  if [[ "$INSTALL_MODE" == "rerun" ]]; then
    say "  Mode         Rexo is already installed here: this run repairs or updates it."
    say "               Existing passwords, keys, mail and settings are kept."
  else
    say "  Mode         New install"
  fi
  say ""
  say "  What will be installed"
  if [[ -n "$missing" ]]; then
    say "    - Packages: $missing (with $PKG_MGR)"
  fi
  if have docker; then
    say "    - Docker: already installed, left as it is"
    if ! compose_v2_available; then say "    - Docker Compose plugin (missing)"; fi
  else
    plan="$(docker_install_plan "$OS_FAMILY" "$OS_ID" "$OS_CODENAME" "$OS_UBUNTU_CODENAME" "$OS_DEBIAN_CODENAME")"
    say "    - Docker Engine and the Compose plugin, from $(describe_docker_plan "$plan")"
  fi
  case "$SOURCE_MODE" in
    local) say "    - Rexo source copied from this checkout: $SOURCE_LOCAL_DIR" ;;
    release) say "    - Rexo $SOURCE_REF, the signed release from $REXO_RELEASES_URL (checked before it is unpacked)" ;;
    *) say "    - Rexo source, version \"$SOURCE_REF\", from $REXO_REPO_URL (not a signed release: not verified)" ;;
  esac
  say "    - Rexo's containers, built on this server (the first build takes several minutes):"
  say "      PostgreSQL, Redis, API, admin panel, webmail, Postfix, Dovecot, Rspamd, Caddy, Radicale, backups"
  if [[ "$ANTIVIRUS_VALUE" == "1" ]]; then
    say "      and ClamAV virus scanning"
  fi
  say "    - The rexo command at $REXO_BIN_PATH"
  if [[ "$SCHEDULED_BACKUPS_VALUE" == "1" ]]; then
    case "$(backup_schedule_kind)" in
      systemd) say "    - A daily backup around $REXO_BACKUP_TIME (systemd timer), keeping the newest $BACKUP_KEEP_VALUE" ;;
      periodic) say "    - A daily backup with the other daily jobs ($REXO_PERIODIC_DIR), keeping the newest $BACKUP_KEEP_VALUE" ;;
      *) say "    - No daily backup: this system has neither systemd nor Alpine's daily job folder" ;;
    esac
    say "      (turn it off with --no-scheduled-backups)"
  else
    say "    - No daily backup (turned off; turn on with --scheduled-backups)"
  fi
  say ""
  say "  Ports opened to the internet by Rexo's containers"
  say "    25 (mail between servers), 465 and 587 (sending from mail apps),"
  say "    993 (reading mail, IMAP), 4190 (mail filter rules), 80 and 443 (web, certificates)"
  say ""
  say "  Where things live"
  say "    $REXO_HOME           install folder"
  say "    $REXO_ENV_FILE      passwords and keys (readable by root only)"
  say "    $REXO_BACKUP_DIR   backups made with 'rexo backup' and the daily backup"
  say "    Docker volumes     mail, database, DKIM keys, calendars, contacts and certificates (names start with rexo_)"
  say "    $REXO_LOG_FILE   install log, with secrets removed"
  say ""
  say "  What will not be touched"
  say "    Firewall rules, other packages, other containers, and anything this installer did not create."
}

readiness_line() {
  local state="$1" good="$2" bad="$3" unknown="$4"
  case "$state" in
    ok) printf '  [done]    %s\n' "$good" ;;
    unknown) printf '  [check]   %s\n' "$unknown" ;;
    *) printf '  [to do]   %s\n' "$bad" ;;
  esac
}

print_summary() {
  local token ip
  token="$(env_get "$REXO_ENV_FILE" REXO_BOOTSTRAP_TOKEN)"
  ip="${PUBLIC_IPV4:-<the public IP of this server>}"
  step "Rexo is installed"
  say ""
  say "Installed is not the same as ready to send mail. The software is running;"
  say "the steps below are what makes mail actually flow."
  say ""
  say "1. Open the one-time setup link and create the owner account:"
  say ""
  # Printed to the terminal only: the log line is redacted by log_line.
  say "     https://$HOSTNAME_FQDN/admin/setup?token=$token"
  say ""
  say "   Keep this link private. It works once. Show it again with: rexo setup-link"
  if [[ "$READY_DNS" != "ok" ]]; then
    say "   It will not open until $HOSTNAME_FQDN points to $ip and the certificate is issued"
    say "   (a few minutes after the DNS record is in place)."
  fi
  say ""
  say "2. Webmail, once mailboxes exist:  https://$HOSTNAME_FQDN/"
  say "   Admin panel:                    https://$HOSTNAME_FQDN/admin"
  say ""
  say "3. DNS records to add next"
  say ""
  say "$(printf '     %-5s %-28s %s' Type Name Value)"
  say "$(printf '     %-5s %-28s %s' A "$HOSTNAME_FQDN" "$ip")"
  say "$(printf '     %-5s %-28s %s' PTR "$ip" "$HOSTNAME_FQDN   (set at your server provider, not in your DNS zone)")"
  say "$(printf '     %-5s %-28s %s' MX "<each mail domain>" "$HOSTNAME_FQDN   (priority 10)")"
  say ""
  say "   For every mail domain you add, the admin panel shows the exact MX, SPF, DKIM"
  say "   and DMARC records to copy, and checks them for you."
  if [[ -n "$PUBLIC_IPV6" ]]; then
    say ""
    say "   This server also has a public IPv6 address ($PUBLIC_IPV6), but this release"
    say "   uses IPv4 for mail. Do not add an AAAA record for $HOSTNAME_FQDN yet."
  fi
  say ""
  say "Ready to send mail?"
  readiness_line ok "Rexo is installed and its services are running" "" ""
  readiness_line "$READY_DNS" "$HOSTNAME_FQDN points to this server" \
    "Point $HOSTNAME_FQDN at $ip (A record)" \
    "Confirm $HOSTNAME_FQDN points to this server"
  readiness_line "$READY_PTR" "Reverse DNS matches the hostname" \
    "Set reverse DNS (PTR) of $ip to $HOSTNAME_FQDN at your provider" \
    "Confirm reverse DNS of $ip is $HOSTNAME_FQDN"
  readiness_line "$READY_PORT25" "Outbound port 25 is open" \
    "Ask your provider to open outbound port 25" \
    "Confirm outbound port 25 is open"
  readiness_line todo "" "Finish setup in the browser, add a domain and its DNS records, create a mailbox" ""
  readiness_line todo "" "Send a test message to and from another provider" ""
  print_firewall_advice
  say ""
  say "Day to day"
  info "rexo status    what is running          rexo doctor   check the server and get fixes"
  info "rexo backup    make a backup            rexo update   move to a newer version"
  case ":$PATH:" in
    *":$(dirname "$REXO_BIN_PATH"):"*) : ;;
    *)
      # sudo on RHEL-family systems leaves /usr/local/bin out of PATH.
      info "If 'sudo rexo' is not found on this system, use the full path: sudo $REXO_BIN_PATH"
      ;;
  esac
  say ""
  say "Help"
  info "Documentation  $REXO_DOCS_URL"
  info "Questions and problems  $REXO_ISSUES_URL"
  info "Install log    $REXO_LOG_FILE"
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

main() {
  local blockers warnings
  setup_colors
  parse_args "$@"
  if [[ "$OPT_HELP" == "1" ]]; then
    usage
    return 0
  fi
  if [[ "$OPT_VERSION" == "1" ]]; then
    printf 'Rexo.email installer %s\n' "$REXO_INSTALLER_VERSION"
    return 0
  fi
  if [[ -n "$OPT_CONFIG" ]]; then
    load_config_file "$OPT_CONFIG"
  fi

  if ! is_root; then
    if is_dry; then
      warn "Not running as root: this dry run can still check most things, but some checks may be incomplete."
    else
      die "The installer must run as root. Try: curl -fsSL https://rexo.email/install.sh | sudo bash"
    fi
  fi

  trap on_exit EXIT
  trap 'on_error "$?" "$LINENO"' ERR
  trap 'exit 130' INT
  trap 'exit 143' TERM

  setup_logging "install"
  acquire_lock
  load_redact_values "$REXO_ENV_FILE"

  say "${C_BOLD}Rexo.email installer${C_RESET} $REXO_INSTALLER_VERSION"
  if is_dry; then
    say "Dry run: checking the server and showing what would happen. Nothing will be changed."
  fi

  step "Looking at this server"
  if ! detect_os; then
    die "$OS_ERROR"
  fi
  if ! have "$(pkg_manager_binary "$PKG_MGR")"; then
    die "$OS_PRETTY should have the $PKG_MGR package manager, but it was not found. Rexo cannot install on this system."
  fi
  ok "$OS_PRETTY ($OS_FAMILY family, $OS_ARCH, packages with $PKG_MGR, services with $SERVICE_MGR)"

  resolve_settings
  ok "Hostname: $HOSTNAME_FQDN"

  step "Checking the server before changing anything"
  PREFLIGHT_MODE="install"
  run_preflight
  print_findings
  blockers="$(count_findings block)"
  warnings="$(count_findings warn)"
  if [[ "$blockers" -gt 0 ]]; then
    say ""
    err "$blockers problem(s) must be fixed before Rexo can be installed. Nothing was changed."
    info "Fix them using the notes above, then run the installer again."
    exit 1
  fi
  if [[ "$warnings" -gt 0 ]]; then
    say ""
    say "$warnings warning(s) above. Rexo can be installed, but each one needs attention before mail works properly."
    if ! is_dry; then
      confirm "Continue anyway?" n || {
        say "Stopped. Nothing was changed."
        exit 1
      }
    fi
  fi

  if [[ "$SOURCE_MODE" != "local" ]]; then
    step "Choosing the version"
    choose_remote_source "$OPT_REF"
  fi

  print_plan
  say ""
  if is_dry; then
    say "Dry run: these are the steps a real run would take."
  else
    confirm "Go ahead?" y || {
      say "Stopped. Nothing was changed."
      exit 1
    }
  fi

  step "Installing what is missing"
  install_base_packages
  ensure_docker

  step "Getting the Rexo source"
  if ! is_dry; then mkdir -p "$REXO_HOME" && chmod 755 "$REXO_HOME"; fi
  fetch_chosen_source
  if [[ "$SOURCE_VERIFIED" == "1" ]]; then
    ok "Source ready (version $SOURCE_VERSION, signature and checksum checked)"
  else
    ok "Source ready (version $SOURCE_VERSION)"
  fi

  step "Writing settings"
  write_env_file
  write_state_file
  if ! is_dry; then
    mkdir -p "$REXO_BACKUP_DIR"
    chmod 700 "$REXO_BACKUP_DIR"
    ok "Settings are in $REXO_ENV_FILE (readable by root only)"
  fi
  install_cli

  step "Scheduling daily backups"
  apply_backup_schedule

  step "Building and starting Rexo (the first build takes several minutes)"
  if ! compose_up --build; then
    err "Building or starting the containers failed. The messages above say which step."
    info "After fixing the cause, run the installer again. It keeps your settings and continues."
    exit 1
  fi

  if is_dry; then
    say ""
    say "Dry run finished. Nothing was changed. Run again without --dry-run to install."
    return 0
  fi

  step "Waiting for the services to become healthy"
  if [[ "$ANTIVIRUS_VALUE" == "1" && "$REXO_HEALTH_TIMEOUT" -lt 900 ]]; then
    # ClamAV downloads its virus database on first start.
    REXO_HEALTH_TIMEOUT=900
  fi
  if ! wait_for_health "$REXO_HEALTH_TIMEOUT"; then
    print_failed_services
    say ""
    err "Rexo was installed but is not healthy yet. Your settings and data are in place."
    info "Fix the cause shown above and run the installer again, or try: rexo restart"
    exit 1
  fi
  ok "All services are healthy"

  print_summary
  log_line "---- install finished ----"
}

if [[ "${REXO_INSTALL_SOURCED:-0}" != "1" ]]; then
  main "$@" </dev/null
fi
