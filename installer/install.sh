#!/usr/bin/env bash
#
# Rexo.email installer.
#
#   curl -fsSL https://rexo.email/install.sh -o install.sh && sudo bash install.sh
#   curl -fsSL https://rexo.email/install.sh | bash          (as root)
#   sudo bash installer/install.sh --hostname mail.example.org
#
# Not `curl ... | sudo bash`: sudo-rs (Ubuntu 25.10 and newer) does not pass
# the keyboard to a script piped into it; see "Can a person at the terminal
# answer at all?" below.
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
# The product version, as the VERSION file at the top of the source holds it
# (1.2.3 or 1.2.3-rc.1), and a full git commit id.
REXO_VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'
REXO_COMMIT_RE='^[0-9a-f]{40}$'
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
# Updates started from the admin panel (see "Updates from the admin panel"
# below). The api container sees this folder read-only and may write only in
# its request/ folder, which belongs to the api container's user.
REXO_RUN_DIR="${REXO_RUN_DIR:-$REXO_HOME/run}"
REXO_UPDATER_UNIT="rexo-update"
REXO_UPDATER_MARKER="Rexo.email updates from the admin panel"
# Alpine's crond runs this folder every 15 minutes. Empty: next to the daily one.
REXO_PERIODIC_FREQUENT_DIR="${REXO_PERIODIC_FREQUENT_DIR:-}"
# The api container's user and group (apps/api/Dockerfile, REXO_UID/REXO_GID).
REXO_API_UID=10001
REXO_API_GID=10001
# The release news sign-up (see "Release news" below): the only thing the
# installer ever sends to rexo.email, and only when a person asks for it.
REXO_NEWS_URL="${REXO_NEWS_URL:-https://rexo.email/api/installs}"
REXO_NEWS_CONTACT="fahad@yarqat.com"

ENV_KEYS="REXO_HOSTNAME REXO_VERSION REXO_COMMIT ACME_EMAIL POSTGRES_PASSWORD REXO_DB_APP_PASSWORD REXO_DB_MAIL_PASSWORD REDIS_PASSWORD REXO_SECRET_KEY REXO_BOOTSTRAP_TOKEN REXO_QUEUE_AGENT_TOKEN RSPAMD_CONTROLLER_PASSWORD REXO_WEBMAIL_SECRET_KEY REDIS_WEBMAIL_PASSWORD REXO_ANTIVIRUS REXO_INTERNAL_TOKEN REXO_SRS_SECRET REXO_MIGRATION_AGENT_TOKEN REXO_BACKUP_AGENT_TOKEN REXO_CAMPAIGNS"
ENV_SECRET_KEYS="POSTGRES_PASSWORD REXO_DB_APP_PASSWORD REXO_DB_MAIL_PASSWORD REDIS_PASSWORD REXO_SECRET_KEY REXO_BOOTSTRAP_TOKEN REXO_QUEUE_AGENT_TOKEN RSPAMD_CONTROLLER_PASSWORD REXO_WEBMAIL_SECRET_KEY REDIS_WEBMAIL_PASSWORD REXO_INTERNAL_TOKEN REXO_SRS_SECRET REXO_MIGRATION_AGENT_TOKEN REXO_BACKUP_AGENT_TOKEN"
# Settings that are never generated, only kept when an administrator set
# them. mail-ops: REXO_RESOLVER_NET moves the DNS resolver's private network.
# REXO_UPDATE_CHECK=off stops the API asking GitHub for the latest version.
ENV_OPTIONAL_KEYS="REXO_RESOLVER_NET REXO_UPDATE_CHECK REXO_EGRESS_NET"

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
OPT_CAMPAIGNS=""
OPT_CONFIG=""
OPT_SCHEDULED_BACKUPS=""
OPT_NEWS_EMAIL=""
OPT_SWAP=""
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
FIND_KEY=()

PUBLIC_IPV4=""
PUBLIC_IPV6=""
# 1 when this server's IPv6 has a route but does not work: downloads use IPv4.
NET_FORCE_V4=0
# What check_hostname_dns and check_reverse_dns saw, for install-report.json.
DNS_AAAA_CHECKED=0
DNS_AAAA_FOUND=""
PTR_CURRENT=""
READY_DNS="unknown"
READY_PTR="unknown"
READY_PORT25="unknown"

HOSTNAME_FQDN=""
ACME_EMAIL_VALUE=""
ANTIVIRUS_VALUE="0"
# Newsletters and marketing email (REXO_CAMPAIGNS): 1 or 0. Only the first
# value of the admin panel's switch; see resolve_settings.
CAMPAIGNS_VALUE=""
SOURCE_REF=""
SOURCE_MODE="remote"
SOURCE_LOCAL_DIR=""
# The product version (1.2.3, from the release tag or the VERSION file) and
# the full commit id of the source, each empty when not known.
SOURCE_VERSION=""
SOURCE_COMMIT=""
# 1 when the source came from a signed release whose signature and checksum were checked.
SOURCE_VERIFIED=0
INSTALL_MODE="fresh"
SCHEDULED_BACKUPS_VALUE=""
BACKUP_KEEP_VALUE=""
# The version and commit installed before this run (empty on a new install).
PREVIOUS_VERSION=""
PREVIOUS_COMMIT=""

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

# --- Versions -------------------------------------------------------------------
#
# What is installed is told by two values: the product version (1.2.3, from
# the release tag or the VERSION file at the top of the source) and the full
# commit id of the source. Both go into .env (REXO_VERSION, REXO_COMMIT), the
# state file and version.json. Servers installed before the VERSION file kept
# the commit, or the release tag, in REXO_VERSION alone; normalize_version
# reads those too, until the next update writes both.

# The version in a source tree's VERSION file, or nothing when it has none
# (sources from before the file existed) or it does not hold a version.
source_tree_version() {
  local file="$1/VERSION" value=""
  [[ -f "$file" ]] || return 0
  IFS= read -r value <"$file" || true
  value="$(trim "${value%$'\r'}")"
  if [[ "$value" =~ $REXO_VERSION_RE ]]; then printf '%s' "$value"; fi
  return 0
}

# Sets NORM_VERSION and NORM_COMMIT from what .env or the state file holds,
# each empty when not known. A commit id alone in the version (older
# servers) is the commit; a release tag (v1.2.3) is the version without "v".
NORM_VERSION=""
NORM_COMMIT=""
normalize_version() {
  local version="$1" commit="${2:-}"
  if [[ -z "$commit" && "$version" =~ $REXO_COMMIT_RE ]]; then
    commit="$version"
    version=""
  fi
  if [[ "$version" =~ $REXO_RELEASE_TAG_RE ]]; then version="${version#v}"; fi
  [[ "$commit" =~ $REXO_COMMIT_RE ]] || commit=""
  NORM_VERSION="$version"
  NORM_COMMIT="$commit"
}

# True when two installs are the same code: by commit when both are known,
# otherwise by version. Args: version a, commit a, version b, commit b.
same_install() {
  local va="$1" ca="$2" vb="$3" cb="$4"
  if [[ -n "$ca" && -n "$cb" ]]; then
    [[ "$ca" == "$cb" ]]
    return
  fi
  [[ -n "$va" && "$va" == "$vb" ]]
}

# A short name for an install, for files the API reads (update-status.json):
# "1.2.3" for a release, "1.2.3+4be21d0" for a branch install, "4be21d0" when
# only the commit is known. Args: version, commit, source mode.
version_label() {
  local version="$1" commit="$2" source="${3:-}"
  if [[ -n "$version" && ( -z "$commit" || "$source" == "release" ) ]]; then
    printf '%s' "$version"
  elif [[ -n "$version" ]]; then
    printf '%s+%s' "$version" "${commit:0:7}"
  elif [[ -n "$commit" ]]; then
    printf '%s' "${commit:0:7}"
  else
    printf 'unknown'
  fi
}

# The same for people: "1.2.3", "1.2.3 (4be21d0)" or "commit 4be21d0".
version_text() {
  local version="$1" commit="$2" source="${3:-}"
  if [[ -n "$version" && ( -z "$commit" || "$source" == "release" ) ]]; then
    printf '%s' "$version"
  elif [[ -n "$version" ]]; then
    printf '%s (%s)' "$version" "${commit:0:7}"
  elif [[ -n "$commit" ]]; then
    printf 'commit %s' "${commit:0:7}"
  else
    printf 'unknown'
  fi
}

# What was just fetched, for people. The ref when nothing else is known (a
# dry run, or an old source without a VERSION file or commit id).
source_text() {
  if [[ -z "$SOURCE_VERSION" && -z "$SOURCE_COMMIT" ]]; then
    printf '%s' "${SOURCE_REF:-unknown}"
  else
    version_text "$SOURCE_VERSION" "$SOURCE_COMMIT" "$SOURCE_MODE"
  fi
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
# No red anywhere: what blocks is bold magenta with a cross.
C_YELLOW=""
C_GREEN=""
C_DIM=""
C_BLUE=""
C_MAGENTA=""
# 1 when stdout is a terminal that can redraw a line (spinners, live lists).
UI_ANIM=0
# 1 when the locale is UTF-8: symbols and box lines, otherwise ASCII.
UI_UTF8=0
# Status symbols, all as wide as S_PAD so that text lines up.
S_OK="[ok]"
S_WARN="[!] "
S_BAD="[x] "
S_INFO="-   "
S_PAD="    "
S_STEP="==>"
S_DOT=" .  "
S_TODO="[ ] "
S_ASK="[?] "
B_TL="+"
B_TR="+"
B_BL="+"
B_BR="+"
B_H="-"
B_V="|"

locale_is_utf8() {
  case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
    *UTF-8* | *utf-8* | *UTF8* | *utf8*) return 0 ;;
  esac
  return 1
}

setup_colors() {
  if locale_is_utf8; then
    UI_UTF8=1
    S_OK="✓"
    S_WARN="!"
    S_BAD="✗"
    S_INFO="›"
    S_PAD=" "
    S_STEP="▸"
    S_DOT="·"
    S_TODO="○"
    S_ASK="?"
    B_TL="╭"
    B_TR="╮"
    B_BL="╰"
    B_BR="╯"
    B_H="─"
    B_V="│"
  fi
  if [[ -t 1 && "${TERM:-dumb}" != "dumb" && -z "${REXO_NO_ANIMATION:-}" ]]; then
    UI_ANIM=1
  fi
  if [[ -t 1 && -z "${NO_COLOR:-}" && "${TERM:-dumb}" != "dumb" ]]; then
    # Bold magenta marks what blocks the install.
    C_MAGENTA=$'\033[1;35m'
    C_RESET=$'\033[0m'
    C_BOLD=$'\033[1m'
    C_YELLOW=$'\033[33m'
    C_GREEN=$'\033[32m'
    C_DIM=$'\033[2m'
    # Cobalt blue for the wordmark: 256-colour blue 27 where the terminal
    # has it, plain blue otherwise.
    case "${TERM:-}" in
      *256color* | *truecolor* | *direct*) C_BLUE=$'\033[38;5;27m' ;;
      *) C_BLUE=$'\033[34m' ;;
    esac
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
      # The log is plain text: no colour codes.
      gsub(/\033\[[0-9;]*[A-Za-z]/, "", line)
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
  spinner_clear
  printf '%s\n' "$*"
  log_line "$*"
  spinner_resume
}

# Numbered steps: the installer sets STEP_TOTAL; the rexo command does not.
STEP_NO=0
STEP_TOTAL=0
step() {
  spinner_clear
  if [[ "$STEP_TOTAL" -gt 0 ]]; then
    STEP_NO=$((STEP_NO + 1))
    printf '\n%s[%s/%s]%s %s%s%s\n' "$C_BLUE" "$STEP_NO" "$STEP_TOTAL" "$C_RESET" "$C_BOLD" "$*" "$C_RESET"
    log_line "==> [$STEP_NO/$STEP_TOTAL] $*"
  else
    printf '\n%s%s%s %s%s%s\n' "$C_BLUE" "$S_STEP" "$C_RESET" "$C_BOLD" "$*" "$C_RESET"
    log_line "==> $*"
  fi
}

# One status line: two spaces, a symbol, the text. On a terminal long text
# is wrapped to 78 columns under itself; elsewhere it stays one line, so
# logs and scripts that read the output see whole sentences.
# Args: symbol, colour, text colour, text.
status_line() {
  local sym="$1" colour="$2" tcolour="$3" text="$4" first=1 line width
  width=$((75 - ${#S_PAD}))
  if [[ "$UI_ANIM" == "1" && "${#text}" -gt "$width" ]]; then
    while IFS= read -r line; do
      if [[ "$first" == "1" ]]; then
        printf '  %s%s%s %s%s%s\n' "$colour" "$sym" "$C_RESET" "$tcolour" "$line" "$C_RESET"
        first=0
      else
        printf '  %s %s%s%s\n' "$S_PAD" "$tcolour" "$line" "$C_RESET"
      fi
    done < <(wrap_text "$width" "$text")
  else
    printf '  %s%s%s %s%s%s\n' "$colour" "$sym" "$C_RESET" "$tcolour" "$text" "$C_RESET"
  fi
}

info() {
  spinner_clear
  status_line "$S_INFO" "$C_DIM" "" "$*"
  log_line "    $*"
  spinner_resume
}

ok() {
  spinner_clear
  status_line "$S_OK" "$C_GREEN" "" "$*"
  log_line "ok: $*"
  spinner_resume
}

warn() {
  spinner_clear
  status_line "$S_WARN" "$C_YELLOW$C_BOLD" "" "$*" >&2
  log_line "warning: $*"
  spinner_resume
}

err() {
  spinner_clear
  status_line "$S_BAD" "$C_MAGENTA" "$C_BOLD" "$*" >&2
  log_line "error: $*"
  spinner_resume
}

# What a dry run would do, one line, never wrapped (paths stay whole).
dry_note() {
  spinner_clear
  printf '    %s[dry run]%s %s\n' "$C_DIM" "$C_RESET" "$*"
  log_line "    [dry run] $*"
  spinner_resume
}


# 1 once the install has started changing the server (after "Go ahead?").
INSTALL_STARTED=0

# What every failure after the start ends with: how to continue and where
# the log is.
after_failure_notes() {
  [[ "$INSTALL_STARTED" == "1" ]] || return 0
  {
    printf '\n'
    printf '    Run the installer again: it continues where it stopped and keeps\n'
    printf '    your settings, secrets and data.\n'
    if [[ "$LOG_ENABLED" == "1" ]]; then
      printf '    Full log (secrets removed): %s\n' "$REXO_LOG_FILE"
    fi
  } >&2
}

die() {
  err "$*"
  after_failure_notes
  exit 1
}

# Word-wraps text to a width. Continuation lines line up under the text:
# after a list mark ("  - item", "  • item"), after a label column ("Ports
# 25, 80"), or under the first line's leading spaces. Args: width, text.
wrap_text() {
  local l
  # Many awks count bytes: the list mark travels as one byte (\001).
  printf '%s\n' "${2//•/$'\001'}" | awk -v w="$1" '{
    match($0, /^ */); lead = RLENGTH
    hang = lead
    if (match($0, /^ *(-|\001|[0-9]+\.) /)) hang = RLENGTH
    else if (match($0, /^[A-Za-z][A-Za-z]*( [A-Za-z]+)?   */)) hang = RLENGTH
    pad = sprintf("%" hang "s", "")
    line = substr($0, 1, hang)
    n = split(substr($0, hang + 1), words, " ")
    for (i = 1; i <= n; i++) {
      if (line ~ /[^ ]$/ && length(line) + 1 + length(words[i]) > w) { print line; line = pad words[i]; continue }
      if (line ~ /[^ ]$/) line = line " " words[i]; else line = line words[i]
    }
    print line
  }' | while IFS= read -r l; do printf '%s\n' "${l//$'\001'/•}"; done
}

repeat_char() {
  local s="" i=0
  while [[ "$i" -lt "$2" ]]; do
    s="$s$1"
    i=$((i + 1))
  done
  printf '%s' "$s"
}

# ui_box "title" line...: the lines inside a box, at most 78 columns wide on
# a terminal, where longer lines are wrapped inside it. Elsewhere lines stay
# whole (a long path stays on one line). The log gets the lines without the
# box. A line that starts with \002 is shown but not logged.
ui_box() {
  local title="$1" line l width=0 pad max=72 nolog
  local -a rows=()
  shift
  for line in "$@"; do
    if [[ "$UI_ANIM" == "1" && "${#line}" -gt "$max" ]]; then
      while IFS= read -r l; do rows+=("$l"); done < <(wrap_text "$max" "$line")
    else
      rows+=("$line")
    fi
  done
  for line in ${rows[@]+"${rows[@]}"}; do
    l="${line#$'\002'}"
    if [[ "${#l}" -gt "$width" ]]; then width="${#l}"; fi
  done
  if [[ $((${#title} + 2)) -gt "$width" ]]; then width=$((${#title} + 2)); fi
  spinner_clear
  printf '  %s%s%s %s%s%s %s%s%s\n' "$C_BLUE" "$B_TL" "$B_H" "$C_BOLD" "$title" "$C_RESET$C_BLUE" \
    "$(repeat_char "$B_H" $((width - ${#title} - 1)))" "$B_TR" "$C_RESET"
  log_line "  -- $title --"
  for line in ${rows[@]+"${rows[@]}"}; do
    nolog=0
    if [[ "$line" == $'\002'* ]]; then
      nolog=1
      line="${line#$'\002'}"
    fi
    pad=$((width - ${#line}))
    printf '  %s%s%s %s%*s %s%s%s\n' "$C_BLUE" "$B_V" "$C_RESET" "$line" "$pad" "" "$C_BLUE" "$B_V" "$C_RESET"
    if [[ "$nolog" == "0" ]]; then log_line "  $line"; fi
  done
  printf '  %s%s%s%s%s\n' "$C_BLUE" "$B_BL" "$(repeat_char "$B_H" $((width + 2)))" "$B_BR" "$C_RESET"
}

# --- Spinners -------------------------------------------------------------------
#
# Only on a terminal: a line that redraws itself with a spinner, the current
# step and the time so far. Piped output, logs and NO_COLOR runs stay plain.
# The spinner runs in a child process; every message clears its line first.

SPIN_PID=""
SPIN_FILE=""
SPIN_STARTED=0

# The time since $1 (seconds, as in $SECONDS) as m:ss.
elapsed_since() {
  local s=$((SECONDS - $1))
  printf '%d:%02d' $((s / 60)) $((s % 60))
}

spinner_loop() {
  local file="$1" progress="$2" start="$3" i=0 label sub text frame
  local -a frames
  # Plain default handling: USR1 (from spinner_clear) just ends this process.
  trap - ERR TERM INT USR1
  set +e
  if [[ "$UI_UTF8" == "1" ]]; then
    frames=("⠋" "⠙" "⠹" "⠸" "⠼" "⠴" "⠦" "⠧" "⠇" "⠏")
  else
    frames=("|" "/" "-" "\\")
  fi
  while :; do
    label="$(cat "$file" 2>/dev/null)"
    sub=""
    if [[ -n "$progress" ]]; then sub="$("$progress" 2>/dev/null)"; fi
    text="$label${sub:+ ($sub)}"
    if [[ "${#text}" -gt 62 ]]; then text="${text:0:61}…"; fi
    frame="${frames[$((i % ${#frames[@]}))]}"
    printf '\r\033[2K  %s%s%s %s %s%s%s' "$C_BLUE" "$frame" "$C_RESET" "$text" "$C_DIM" "$(elapsed_since "$start")" "$C_RESET"
    i=$((i + 1))
    sleep 0.1 2>/dev/null || sleep 1
  done
}

# spinner_start "label" [progress function]: the function prints the current
# sub-step (for example the image being built), or nothing.
SPIN_PROGRESS=""
SPIN_OWNER=0
spinner_start() {
  spinner_stop
  SPIN_STARTED="$SECONDS"
  SPIN_OWNER="${BASH_SUBSHELL:-0}"
  [[ "$UI_ANIM" == "1" ]] || return 0
  SPIN_FILE="$(mktemp "${TMPDIR:-/tmp}/rexo-spin.XXXXXX" 2>/dev/null)" || {
    SPIN_FILE=""
    return 0
  }
  SPIN_PROGRESS="${2:-}"
  printf '%s' "$1" >"$SPIN_FILE"
  spinner_resume
}

spinner_label() {
  if [[ -n "$SPIN_FILE" ]]; then printf '%s' "$1" >"$SPIN_FILE" 2>/dev/null || true; fi
}

# Takes the spinner off the screen so a message can be printed where it was:
# the spinner process is stopped first, so the two never share a line.
# spinner_resume puts it back under the message.
spinner_clear() {
  # Only the shell that started the spinner touches it (never a subshell).
  if [[ -n "$SPIN_PID" && "${BASH_SUBSHELL:-0}" == "$SPIN_OWNER" ]]; then
    # USR1, not TERM: the installer traps TERM, and bash 3.2 can mishandle a
    # trapped signal that reaches a subshell before it resets its traps.
    kill -USR1 "$SPIN_PID" 2>/dev/null || true
    wait "$SPIN_PID" 2>/dev/null || true
    SPIN_PID=""
    printf '\r\033[2K'
  fi
}

spinner_resume() {
  if [[ -n "$SPIN_FILE" && -z "$SPIN_PID" && "${BASH_SUBSHELL:-0}" == "$SPIN_OWNER" ]]; then
    spinner_loop "$SPIN_FILE" "$SPIN_PROGRESS" "$SPIN_STARTED" &
    SPIN_PID=$!
  fi
}

spinner_stop() {
  spinner_clear
  if [[ -n "$SPIN_FILE" && "${BASH_SUBSHELL:-0}" == "$SPIN_OWNER" ]]; then
    rm -f "$SPIN_FILE"
    SPIN_FILE=""
  fi
  SPIN_PROGRESS=""
}

# Waits for background jobs with a spinner, at most $2 seconds; jobs still
# running then are stopped. Args: label, seconds, pids...
wait_pids() {
  local label="$1" limit="$2" pid alive start="$SECONDS"
  shift 2
  spinner_start "$label"
  while :; do
    alive=0
    for pid in "$@"; do
      if kill -0 "$pid" 2>/dev/null; then alive=1; fi
    done
    [[ "$alive" == "1" && $((SECONDS - start)) -lt "$limit" ]] || break
    sleep 0.2 2>/dev/null || sleep 1
  done
  for pid in "$@"; do
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  spinner_stop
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
RUN_OUTPUT=""
run() {
  local out rc=0
  RUN_OUTPUT=""
  log_line "+ $(quote_cmd "$@")"
  if is_dry; then
    dry_note "would run: $(quote_cmd "$@" | redact)"
    return 0
  fi
  out="$("$@" 2>&1)" || rc=$?
  RUN_OUTPUT="$out"
  if [[ -n "$out" ]]; then
    printf '%s\n' "$out" | log_stream
  fi
  if [[ "$rc" -ne 0 && "${RUN_QUIET_FAIL:-0}" != "1" ]]; then
    show_failed_output "$out"
    log_line "command failed with status $rc"
  fi
  return "$rc"
}

# The last lines of a failed command's output, indented and without secrets.
show_failed_output() {
  spinner_clear
  if [[ -n "$1" ]]; then
    printf '%s\n' "$1" | redact | tail -n 30 | sed 's/^/      /' >&2
  fi
}

# Network trouble that is worth a retry, judged from a command's output.
looks_like_network_trouble() {
  printf '%s\n' "$1" | grep -Eiq 'temporary failure (in name resolution|resolving)|could not resolve|connection (timed out|refused|reset)|timed out|network is unreachable|no route to host|failed to fetch|unable to connect|tls handshake|i/o timeout|unexpected eof|server misbehaving|toomanyrequests|too many requests|(429|502|503|504) |service unavailable|bad gateway|gateway timeout'
}

# Seconds to wait before each retry (tests make them 0).
REXO_RETRY_DELAYS="${REXO_RETRY_DELAYS:-5 15 30}"

# Like run, but tries again (after 5, 15 and 30 seconds) when the failure
# looks like a network problem. Other failures stop at once.
run_retry() {
  local rc=0 delay attempt=1
  RUN_QUIET_FAIL=1 run "$@" || rc=$?
  for delay in $REXO_RETRY_DELAYS; do
    if [[ "$rc" -eq 0 ]] || ! looks_like_network_trouble "$RUN_OUTPUT"; then break; fi
    attempt=$((attempt + 1))
    log_line "network trouble; trying again in ${delay}s (attempt $attempt)"
    spinner_label "Network trouble, trying again in ${delay}s"
    sleep "$delay"
    rc=0
    RUN_QUIET_FAIL=1 run "$@" || rc=$?
  done
  if [[ "$rc" -ne 0 ]]; then
    show_failed_output "$RUN_OUTPUT"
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
  [[ "$REXO_TTY_BLOCKED" == "0" ]] || return 1
  [[ -e "$REXO_TTY" ]] || return 1
  { : <"$REXO_TTY"; } 2>/dev/null
}

# --- Can a person at the terminal answer at all? -------------------------------
#
# `curl ... | sudo bash` puts the script on sudo's stdin. sudo then runs bash in
# a new pseudo-terminal (use_pty). Classic sudo (sudo.ws) still copies the
# keyboard into that pseudo-terminal, so reading /dev/tty works. sudo-rs, the
# default sudo from Ubuntu 25.10 on (/usr/bin/sudo -> /etc/alternatives/sudo ->
# /usr/lib/cargo/bin/sudo), does not when its stdin is a pipe: what is typed
# is echoed but never arrives, and the read waits for ever. Sources:
#   - sudo-rs issue 1260, "Missed keystrokes when executing in a pipe"
#     (github.com/trifectatechfoundation/sudo-rs/issues/1260)
#   - Ubuntu 25.10 (sudo-rs 0.2.8) and 26.04 (sudo-rs 0.2.13) wait for good on
#     `curl ... | sudo sh -s` while Debian 12/13, Ubuntu 24.04 and Rocky 9
#     with classic sudo read the answer; `sudo sh install.sh` works on all of
#     them (github.com/felix-homelab/rpmgr/issues/476)
#   - a `stty </dev/tty` under `curl | sudo sh` on Ubuntu 26.04 is stopped by
#     job control (github.com/getployz/ployz/issues/3348)
# So the installer finds this case before the first question and either
# carries on without questions (everything was given as options) or stops at
# once and shows the commands that work. Any other read that cannot work
# fails at once (SIGTTIN is ignored in main, so a read from a terminal we do
# not own returns an error instead of stopping the process).

REXO_INSTALL_URL="https://rexo.email/install.sh"
REXO_CMD_AS_ROOT="curl -fsSL $REXO_INSTALL_URL | bash"
REXO_CMD_WITH_SUDO="curl -fsSL $REXO_INSTALL_URL -o install.sh && sudo bash install.sh"
REXO_PROC_DIR="${REXO_PROC_DIR:-/proc}"
# 1 when reading the terminal is known not to work (sudo-rs and a piped script).
REXO_TTY_BLOCKED=0
# Whether the installer's stdin was a terminal, decided before main runs
# (main itself reads /dev/null). Unset when loaded as a library.
REXO_STDIN_TTY="${REXO_STDIN_TTY:-}"

proc_field() {
  local pid="$1" what="$2"
  case "$what" in
    comm)
      if [[ -r "$REXO_PROC_DIR/$pid/comm" ]]; then
        cat "$REXO_PROC_DIR/$pid/comm" 2>/dev/null
      elif have ps; then
        ps -o comm= -p "$pid" 2>/dev/null
      fi
      ;;
    ppid)
      if [[ -r "$REXO_PROC_DIR/$pid/status" ]]; then
        awk '/^PPid:/ {print $2}' "$REXO_PROC_DIR/$pid/status" 2>/dev/null
      elif have ps; then
        ps -o ppid= -p "$pid" 2>/dev/null
      fi
      ;;
    exe) readlink "$REXO_PROC_DIR/$pid/exe" 2>/dev/null ;;
  esac
  return 0
}

# True when this bash was started by sudo itself (`... | sudo bash`), not by
# a root shell that sudo opened earlier (`sudo -i`, then `curl | bash`).
started_by_sudo() {
  local comm
  comm="$(trim "$(proc_field "$PPID" comm)")"
  case "$comm" in
    sudo | sudo-rs) return 0 ;;
    "") [[ -n "${SUDO_UID:-}${SUDO_USER:-}" ]] ;;
    *) return 1 ;;
  esac
}

# True when the sudo in use is sudo-rs: the parent's program file, then what
# `sudo` on PATH resolves to, then what it says it is.
sudo_is_rs() {
  local pid exe path out i
  pid="$PPID"
  for i in 1 2; do
    [[ -n "$pid" && "$pid" != "0" && "$pid" != "1" ]] || break
    exe="$(proc_field "$pid" exe)"
    case "$exe" in
      *sudo-rs* | */cargo/bin/sudo) return 0 ;;
    esac
    if [[ "$(trim "$(proc_field "$pid" comm)")" == "sudo-rs" ]]; then return 0; fi
    pid="$(trim "$(proc_field "$pid" ppid)")"
  done
  if path="$(command -v sudo 2>/dev/null)" && [[ -n "$path" ]]; then
    path="$(readlink -f "$path" 2>/dev/null || printf '%s' "$path")"
    case "$path" in
      *sudo-rs* | */cargo/bin/sudo) return 0 ;;
    esac
    out="$(sudo --version 2>/dev/null </dev/null | head -n 1 || true)"
    case "$out" in
      *sudo-rs*) return 0 ;;
    esac
  fi
  return 1
}

# True when questions cannot be answered: the script came through a pipe into
# sudo, and that sudo is sudo-rs.
tty_relay_blocked() {
  [[ "$REXO_STDIN_TTY" == "0" ]] || return 1
  started_by_sudo || return 1
  sudo_is_rs
}

# The two ways of starting the installer that can always ask questions.
print_ways_to_run() {
  local extra="${1:-}"
  {
    printf '\n'
    printf '  Run it one of these ways instead:\n\n'
    printf '    As root:    %s%s%s\n' "$C_BOLD" "$REXO_CMD_AS_ROOT" "$C_RESET"
    printf '    With sudo:  %s%s%s\n' "$C_BOLD" "$REXO_CMD_WITH_SUDO" "$C_RESET"
    if [[ -n "$extra" ]]; then
      printf '\n  %s\n' "$extra"
    fi
    printf '\n'
  } >&2
  log_line "    as root: $REXO_CMD_AS_ROOT"
  log_line "    with sudo: $REXO_CMD_WITH_SUDO"
}

# Stops because a question cannot be answered from this terminal.
die_no_answers() {
  if [[ "$REXO_TTY_BLOCKED" == "1" ]]; then
    err "This sudo (sudo-rs) does not pass your typing to a script piped into it, so the installer cannot ask you anything."
  else
    err "The installer could not read your answer from the terminal."
  fi
  print_ways_to_run "Or give every answer up front (use your own hostname):"$'\n'"    curl -fsSL $REXO_INSTALL_URL | sudo bash -s -- --hostname mail.example.org --yes"
  exit 1
}

# Before the first question: stop at once when questions cannot be answered,
# unless none are needed (a hostname is known and --yes or --dry-run).
check_terminal_answers() {
  local host
  tty_relay_blocked || return 0
  REXO_TTY_BLOCKED=1
  host="${OPT_HOSTNAME:-$(env_get "$REXO_ENV_FILE" REXO_HOSTNAME)}"
  if [[ -n "$host" && ("$OPT_YES" == "1" || "$OPT_DRY_RUN" == "1") ]]; then
    log_line "sudo-rs with a piped script: no questions will be asked"
    return 0
  fi
  die_no_answers
}

# Reads one line from the terminal into TTY_REPLY. Returns 1 when nothing
# could be read (end of input, or a terminal this process cannot read).
TTY_REPLY=""
tty_read() {
  local reply="" rc=0
  IFS= read -r reply <"$REXO_TTY" 2>/dev/null || rc=$?
  TTY_REPLY="$reply"
  if [[ "$rc" -ne 0 && -z "$reply" ]]; then
    log_line "reading the terminal failed (status $rc)"
    return 1
  fi
  return 0
}

# A question, marked with a blue "?". Arg: the text after the mark.
prompt_question() {
  prompt_text "  $C_BLUE?$C_RESET $1"
}

prompt_text() {
  spinner_clear
  if [[ -c "$REXO_TTY" ]]; then
    printf '%s' "$1" >"$REXO_TTY"
  else
    printf '%s' "$1" >&2
  fi
}

# ask "Question" "default" -> prints the answer on stdout. Returns 2 when there
# is no terminal and 3 when the terminal gave no answer at all.
ask() {
  local question="$1" default="${2:-}" reply="" hint=""
  if ! tty_available; then
    return 2
  fi
  if [[ -n "$default" ]]; then hint=" [$default]"; fi
  prompt_question "$question$hint: "
  tty_read || return 3
  reply="$(trim "$TTY_REPLY")"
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
    if [[ "$REXO_TTY_BLOCKED" == "1" ]]; then die_no_answers; fi
    die "This step needs an answer and no terminal is attached. Run again with --yes to accept, or run it from a terminal."
  fi
  prompt_question "$question $hint "
  # No answer at all is never taken as the default: stop instead.
  tty_read || die_no_answers
  reply="$(lower "$(trim "$TTY_REPLY")")"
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
  prompt_question "$question "
  tty_read || die_no_answers
  reply="$(trim "$TTY_REPLY")"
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
  spinner_stop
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
  spinner_stop
  err "Stopped: a step failed unexpectedly (status $status, line $line of the installer)."
  if [[ "$LOG_ENABLED" == "1" ]]; then
    {
      printf '\n    The last lines of the log:\n'
      tail -n 15 "$REXO_LOG_FILE" 2>/dev/null | sed 's/^/      /'
      printf '\n    The full log is at %s (secrets are removed from it).\n' "$REXO_LOG_FILE"
    } >&2
  fi
  printf '    Nothing is rolled back. Fix the problem above and run the same command again;\n' >&2
  printf '    it continues from where it stopped and keeps your existing secrets and data.\n' >&2
  printf '    If it happens again, please report it with the log: %s\n' "$REXO_ISSUES_URL" >&2
  exit "$status"
}

# Ctrl+C: stop cleanly and say what that means. A long command running in
# the background (the image build) is stopped too.
TASK_PID=""
on_interrupt() {
  trap - INT
  spinner_stop
  if [[ -n "$TASK_PID" ]]; then
    kill -TERM "$TASK_PID" 2>/dev/null || true
    wait "$TASK_PID" 2>/dev/null || true
    TASK_PID=""
  fi
  printf '\n' >&2
  if [[ "$INSTALL_STARTED" == "1" ]]; then
    err "Stopped. Run the installer again: it continues where it stopped and keeps your settings."
  else
    err "Stopped. Nothing was changed."
  fi
  exit 130
}

# ---------------------------------------------------------------------------
# Arguments and the unattended config file
# ---------------------------------------------------------------------------

usage() {
  cat <<'USAGE'
Rexo.email installer

Usage:
  curl -fsSL https://rexo.email/install.sh -o install.sh && sudo bash install.sh
  curl -fsSL https://rexo.email/install.sh | bash                  (as root)
  sudo bash install.sh [options]
  curl -fsSL https://rexo.email/install.sh | sudo bash -s -- --hostname mail.example.org --yes

  Piping into sudo cannot ask questions on Ubuntu 25.10 and newer (sudo-rs),
  so that form needs --hostname and --yes.

Options:
  --hostname <name>   Full name of this server, e.g. mail.example.org
  --email <address>   Contact address for Let's Encrypt certificate notices
  --ref <ref>         For advanced users: install this tag, branch or commit instead
                      of the latest signed release. Only a release tag is checked
                      against its signature; anything else is installed unverified
  --antivirus         Turn on virus scanning (ClamAV). Needs 4 GB of memory
  --no-antivirus      Turn virus scanning off
  --campaigns         Turn on newsletters and marketing email (lists, campaigns,
                      workflows) without asking. Off unless you say yes
  --no-campaigns      Leave newsletters and marketing email off without asking.
                      Either way, the owner can change it later in the admin
                      panel, under Server settings
  --no-scheduled-backups
                      Do not make a daily backup (on by default: 03:30, the
                      newest 7 are kept). Later: rexo backup --schedule on|off
  --scheduled-backups Turn the daily backup back on
  --no-swap           On a server with less than 2.5 GB of memory and no swap, do
                      not make a 2 GB swap file (offered, or made with --yes)
  --swap              Make that swap file without asking
  --news-email <address>
                      Sign this address up for security alerts and release news
                      without asking (for unattended installs)
  --config <file>     Read settings from a file, for unattended installs
  --yes               Do not ask for confirmation
  --dry-run           Check the server and show what would be done; change nothing
  --version           Print the installer version
  --help              Show this help

Config file (one setting per line, # starts a comment):
  hostname = mail.example.org
  email = admin@example.org
  antivirus = no
  campaigns = no
  scheduled_backups = yes
  news_email = admin@example.org
  yes = true

Nothing is sent to rexo.email unless you sign up for security alerts and
release news. After a new install, a person at the terminal is asked once.
When --email gave an address, it is offered and Enter means yes (n skips, or
type another address); otherwise Enter skips. Only the address and the Rexo
version are sent, and every email has an unsubscribe link. With --yes or no
terminal nobody is asked: only --news-email signs up.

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
      --campaigns) OPT_CAMPAIGNS=1 ;;
      --no-campaigns) OPT_CAMPAIGNS=0 ;;
      --scheduled-backups) OPT_SCHEDULED_BACKUPS=1 ;;
      --no-scheduled-backups) OPT_SCHEDULED_BACKUPS=0 ;;
      --swap) OPT_SWAP=1 ;;
      --no-swap) OPT_SWAP=0 ;;
      # Install statistics no longer exist. Accepted and ignored, so scripts
      # written for older installers keep working.
      --telemetry | --no-telemetry) : ;;
      --news-email)
        need_value "$arg" "$#"
        OPT_NEWS_EMAIL="$2"
        shift
        ;;
      --news-email=*) OPT_NEWS_EMAIL="${arg#*=}" ;;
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
      campaigns | rexo_campaigns)
        b="$(parse_bool "$value")" || usage_error "$file line $n: campaigns must be yes or no."
        if [[ -z "$OPT_CAMPAIGNS" ]]; then OPT_CAMPAIGNS="$b"; fi
        ;;
      scheduled_backups | backups)
        b="$(parse_bool "$value")" || usage_error "$file line $n: scheduled_backups must be yes or no."
        if [[ -z "$OPT_SCHEDULED_BACKUPS" ]]; then OPT_SCHEDULED_BACKUPS="$b"; fi
        ;;
      swap)
        b="$(parse_bool "$value")" || usage_error "$file line $n: swap must be yes or no."
        if [[ -z "$OPT_SWAP" ]]; then OPT_SWAP="$b"; fi
        ;;
      # Install statistics no longer exist; an old config file's line is ignored.
      telemetry) : ;;
      news_email)
        if [[ -z "$OPT_NEWS_EMAIL" ]]; then OPT_NEWS_EMAIL="$value"; fi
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
# version, ACME email, antivirus flag, commit (empty when not known),
# campaigns flag (empty: what the existing file has, otherwise 1).
render_env() {
  local existing="$1" hostname="$2" version="$3" email="$4" antivirus="$5" commit="${6:-}" campaigns="${7:-}"
  local key value
  printf '# Rexo.email settings. Written by the installer; keep this file private.\n'
  printf '# The passwords and keys below are never regenerated. Back this file up.\n'
  for key in $ENV_KEYS; do
    case "$key" in
      REXO_HOSTNAME) value="$hostname" ;;
      REXO_VERSION) value="$version" ;;
      REXO_COMMIT) value="$commit" ;;
      ACME_EMAIL) value="$email" ;;
      REXO_ANTIVIRUS) value="$antivirus" ;;
      # Never empty: an install that has no answer saved keeps marketing on.
      REXO_CAMPAIGNS)
        value="${campaigns:-$(env_get "$existing" REXO_CAMPAIGNS)}"
        if [[ "$value" != "0" ]]; then value="1"; fi
        ;;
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
      dry_note "would update $REXO_ENV_FILE, keeping every existing password and key"
    else
      dry_note "would create $REXO_ENV_FILE (mode 600, owner root) with newly generated passwords and keys"
    fi
    return 0
  fi
  content="$(render_env "$REXO_ENV_FILE" "$HOSTNAME_FQDN" "$SOURCE_VERSION" "$ACME_EMAIL_VALUE" "$ANTIVIRUS_VALUE" "$SOURCE_COMMIT" "$CAMPAIGNS_VALUE")" ||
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
  local url="$1" dest="$2" v4=""
  if [[ "$NET_FORCE_V4" == "1" ]]; then v4="-4"; fi
  if have curl; then
    # shellcheck disable=SC2086  # $v4 is empty or one option
    curl -fsSL $v4 --retry 4 --retry-delay 3 --retry-connrefused --connect-timeout 15 --proto '=https' --proto-redir '=https' -o "$dest" "$url"
  elif have wget; then
    # shellcheck disable=SC2086
    wget -q $v4 -T 30 --tries=4 -O "$dest" "$url"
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
# Returns 3 when dig got no reply at all (the lookup timed out). Each try
# waits DNS_TIMEOUT seconds.
DNS_TIMEOUT=3
DNS_TRIES=2
dns_lookup() {
  local type="$1" name="$2" out="" tried=0 rc=0
  if have dig; then
    tried=1
    out="$(dig +short +time="$DNS_TIMEOUT" +tries="$DNS_TRIES" "$type" "$name" 2>/dev/null)" || rc=$?
    # 9: no reply from any server.
    if [[ "$rc" == "9" ]]; then return 3; fi
  elif have host; then
    tried=1
    out="$(host -W "$DNS_TIMEOUT" -t "$type" "$name" 2>/dev/null |
      sed -n -e 's/.* has address \(.*\)$/\1/p' -e 's/.* has IPv6 address \(.*\)$/\1/p' -e 's/.* domain name pointer \(.*\)$/\1/p' || true)"
  fi
  if [[ "$tried" == "0" ]]; then
    out="$(http_text "https://cloudflare-dns.com/dns-query?name=${name}&type=${type}" "$DNS_TIMEOUT" 'accept: application/dns-json' |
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

# Finds this server's public addresses. The lookup services are asked all at
# once with short timeouts, so this takes a few seconds at most. Done once
# per run (PUBLIC_IPS_DONE).
PUBLIC_IPS_DONE=0
detect_public_ips() {
  local url ip dir="" n=0 pids=""
  PUBLIC_IPV4=""
  PUBLIC_IPV6=""
  dir="$(mktemp -d "${TMPDIR:-/tmp}/rexo-ip.XXXXXX" 2>/dev/null)" || dir=""
  if [[ -n "$dir" ]]; then
    for url in https://ipv4.icanhazip.com https://api.ipify.org https://ifconfig.me/ip; do
      n=$((n + 1))
      { http_text "$url" 3 "" 4 >"$dir/v4.$n" 2>/dev/null || true; } &
      pids="$pids $!"
    done
    { http_text https://ipv6.icanhazip.com 3 "" 6 >"$dir/v6" 2>/dev/null || true; } &
    pids="$pids $!"
    for ip in $pids; do wait "$ip" 2>/dev/null || true; done
    for n in 1 2 3; do
      ip="$(trim "$(cat "$dir/v4.$n" 2>/dev/null || true)")"
      if is_ipv4 "$ip"; then
        PUBLIC_IPV4="$ip"
        break
      fi
    done
  fi
  if [[ -z "$PUBLIC_IPV4" ]]; then
    # No working lookup service: fall back to a public address on an interface.
    for ip in $(local_global_ips); do
      if is_ipv4 "$ip" && ! is_private_ip "$ip"; then
        PUBLIC_IPV4="$ip"
        break
      fi
    done
  fi
  ip="$(lower "$(trim "$(cat "$dir/v6" 2>/dev/null || true)")")"
  if [[ "$ip" == *:* && "$ip" != *[!0-9a-f:]* ]]; then
    PUBLIC_IPV6="$ip"
  fi
  if [[ -n "$dir" ]]; then rm -rf "$dir"; fi
  PUBLIC_IPS_DONE=1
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

# Arg: "nohead" when the caller has its own heading.
print_firewall_advice() {
  local fws fw
  fws="$(detect_firewalls)"
  if [[ "${1:-}" != "nohead" ]]; then heading "Firewall"; fi
  say ""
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

# add_finding level title [fix] [key]. The key names a finding the installer
# can fix itself (see mark_finding_known).
add_finding() {
  FIND_LEVEL+=("$1")
  FIND_TITLE+=("$2")
  FIND_FIX+=("${3:-}")
  FIND_KEY+=("${4:-}")
}

# A warning the installer is about to fix stays listed but no longer asks
# "Continue anyway?".
mark_finding_known() {
  local i=0 n="${#FIND_LEVEL[@]}"
  while [[ "$i" -lt "$n" ]]; do
    if [[ "${FIND_KEY[$i]:-}" == "$1" && "${FIND_LEVEL[$i]}" == "warn" ]]; then FIND_LEVEL[i]="known"; fi
    i=$((i + 1))
  done
}

# True when the finding with this key is a warning not yet dealt with.
has_warning() {
  local i=0 n="${#FIND_LEVEL[@]}"
  while [[ "$i" -lt "$n" ]]; do
    if [[ "${FIND_KEY[$i]:-}" == "$1" && "${FIND_LEVEL[$i]}" == "warn" ]]; then return 0; fi
    i=$((i + 1))
  done
  return 1
}

# Removes every finding with this key (before checking that thing again).
drop_finding() {
  local i=0 n="${#FIND_LEVEL[@]}"
  local -a l=() t=() f=() k=()
  while [[ "$i" -lt "$n" ]]; do
    if [[ "${FIND_KEY[$i]:-}" != "$1" ]]; then
      l+=("${FIND_LEVEL[$i]}")
      t+=("${FIND_TITLE[$i]}")
      f+=("${FIND_FIX[$i]}")
      k+=("${FIND_KEY[$i]:-}")
    fi
    i=$((i + 1))
  done
  FIND_LEVEL=(${l[@]+"${l[@]}"})
  FIND_TITLE=(${t[@]+"${t[@]}"})
  FIND_FIX=(${f[@]+"${f[@]}"})
  FIND_KEY=(${k[@]+"${k[@]}"})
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
    add_finding warn "Could not read how much memory this server has." "Rexo needs at least 2 GB." memory
    return 0
  fi
  if [[ "$ANTIVIRUS_VALUE" == "1" && "$mb" -lt "$MEM_ANTIVIRUS_MB" ]]; then
    add_finding block "Virus scanning needs 4 GB of memory; this server has ${mb} MB." \
      "Run again without --antivirus (or with --no-antivirus), or move to a server with 4 GB or more." memory
  elif [[ "$mb" -lt "$MEM_WARN_MB" ]]; then
    add_finding warn "This server has ${mb} MB of memory; 2 GB is the minimum Rexo is designed for." \
      "Building and running may be slow or fail when memory runs out. Adding swap space helps the build." memory
  else
    add_finding ok "Memory: ${mb} MB" "" memory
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
      add_finding ok "Clock is synchronised" "" time_sync
      return 0
    fi
  fi
  for svc in chronyd chrony ntpd ntp ntpsec systemd-timesyncd openntpd; do
    if service_active "$svc"; then
      add_finding ok "Clock is kept in sync by $svc" "" time_sync
      return 0
    fi
  done
  add_finding warn "The clock does not appear to be synchronised." \
    "Wrong time breaks certificates and sign-in codes. Turn on time sync, for example: timedatectl set-ntp true (or install chrony)." time_sync
}

# The HTTP status a URL answers with (any answer means the site can be
# reached), or 000 when it cannot be reached at all. Args: url, seconds,
# optional address family 4 or 6.
http_code() {
  local url="$1" seconds="${2:-8}" family="${3:-}" code="" rc=0
  if have curl; then
    # shellcheck disable=SC2086
    code="$(curl -sS ${family:+-$family} -o /dev/null -w '%{http_code}' --connect-timeout "$seconds" --max-time $((seconds * 2)) --proto '=https' "$url" 2>/dev/null)" || true
    printf '%s' "${code:-000}"
  elif have wget; then
    if [[ -n "$family" ]]; then
      printf '000'
      return 0
    fi
    wget -q --spider -T "$seconds" --tries=1 "$url" >/dev/null 2>&1 || rc=$?
    # 8: the server answered, with an error code.
    case "$rc" in
      0) printf '200' ;;
      8) printf '400' ;;
      *) printf '000' ;;
    esac
  else
    printf '000'
  fi
}

# Every site the install downloads from, as "name|url|what needs it". Docker's
# package site only matters while Docker still has to be installed.
internet_sites() {
  printf '%s\n' "github.com|https://github.com/|the Rexo source and releases"
  printf '%s\n' "Docker Hub|https://registry-1.docker.io/v2/|the container images"
  if ! have docker; then
    printf '%s\n' "download.docker.com|https://download.docker.com/|Docker's packages"
  fi
}

check_internet() {
  local rc=0 line name url what failed="" failed_url="" any=0 code
  if have curl || have wget; then
    while IFS='|' read -r name url what; do
      [[ -n "$name" ]] || continue
      code="$(http_code "$url" 8)"
      if [[ "$code" == "000" ]]; then
        failed="$failed|$name ($what)"
        if [[ -z "$failed_url" ]]; then failed_url="$url"; fi
      else
        any=1
      fi
    done < <(internet_sites)
    if [[ -z "$failed" ]]; then
      add_finding ok "Outbound internet (HTTPS) works: github.com and Docker Hub answer"
      check_ipv6_works
      return 0
    fi
    if [[ "$any" == "1" ]]; then
      line="${failed#|}"
      add_finding block "This server cannot reach ${line//|/ or }." \
        "Other sites answer, so the network works, but something blocks these: a firewall, a proxy, or a DNS filter. Check outbound HTTPS (port 443) to them, for example: curl -sSI $failed_url"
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
  local fix
  if have getent; then
    if getent hosts github.com >/dev/null 2>&1; then
      add_finding ok "DNS lookups work"
      return 0
    fi
    fix="Check /etc/resolv.conf has a working nameserver, for example 'nameserver 1.1.1.1'."
    if service_active systemd-resolved; then
      fix="This server uses systemd-resolved. Restart it and check its upstream servers: systemctl restart systemd-resolved && resolvectl status. If it still fails, set DNS=1.1.1.1 in /etc/systemd/resolved.conf and restart it again."
    fi
    # Public DNS answering while the system's resolver does not points at the
    # resolver itself, not the network.
    if have dig && [[ -n "$(dig +short +time=2 +tries=1 @1.1.1.1 A github.com 2>/dev/null | filter_dns_answers A)" ]]; then
      add_finding block "This server's own DNS resolver does not answer, although public DNS (1.1.1.1) does." "$fix"
    else
      add_finding block "This server cannot look up names on the internet (DNS is not working)." "$fix"
    fi
  fi
}

# IPv6 with a default route that does not actually work makes downloads and
# image pulls stall. Seen from here: github.com answers over IPv4 but not
# over IPv6. The installer's own downloads then use IPv4.
check_ipv6_works() {
  if ! have ip || ! have curl; then return 0; fi
  [[ -n "$(ip -6 route show default 2>/dev/null || true)" ]] || return 0
  if [[ "$(http_code https://github.com/ 4 6)" != "000" ]]; then return 0; fi
  NET_FORCE_V4=1
  log_line "IPv6 has a default route but does not work; using IPv4 for downloads"
  add_finding warn "IPv6 on this server does not work: it has a route, but connections over it fail." \
    "The installer uses IPv4 for its own downloads. Docker may still try IPv6 for images and stall. To make the whole server prefer IPv4, add this line to /etc/gai.conf: precedence ::ffff:0:0/96 100 (or fix IPv6 at your provider)."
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

# --- The hostname, checked as soon as it is known -------------------------------
#
# Right after the hostname is typed in (or given with --hostname): does it
# point to this server? Lookups run side by side with short timeouts under a
# spinner, so this takes a few seconds at most and never hangs. When the name
# is missing or points elsewhere, a box shows the record to add; a person at
# the terminal can check again, continue anyway or quit.

# 1 once the person chose to continue with DNS not right yet: the same finding
# later is listed but does not ask "Continue anyway?" a second time.
DNS_CONTINUE_CHOSEN=0
dns_finding_level() {
  if [[ "$DNS_CONTINUE_CHOSEN" == "1" ]]; then printf 'known'; else printf 'warn'; fi
}

# "label zone" for a hostname, best effort without a public suffix list:
# mail.example.org -> "mail example.org", mail.example.co.uk -> "mail
# example.co.uk", example.org -> "@ example.org".
dns_label_zone() {
  local h="$1" n keep=2 zone label i
  local -a parts
  local IFS=.
  read -r -a parts <<<"$h"
  n="${#parts[@]}"
  if [[ "$n" -ge 3 && "${#parts[$((n - 1))]}" -eq 2 ]]; then
    case "${parts[$((n - 2))]}" in
      co | com | net | org | gov | edu | ac | ltd | plc | ne | or | go | gob | nic | mil) keep=3 ;;
    esac
  fi
  if [[ "$n" -le "$keep" ]]; then
    printf '@ %s' "$h"
    return 0
  fi
  zone="${parts[$((n - keep))]}"
  i=$((n - keep + 1))
  while [[ "$i" -lt "$n" ]]; do
    zone="$zone.${parts[$i]}"
    i=$((i + 1))
  done
  label="${h%."$zone"}"
  printf '%s %s' "$label" "$zone"
}

# Sets QUICK_DNS_STATE (ok, missing, wrong, unknown) and QUICK_DNS_A,
# QUICK_DNS_AAAA, QUICK_DNS_WHY. Finds the public addresses too, once.
QUICK_DNS_STATE=""
QUICK_DNS_A=""
QUICK_DNS_AAAA=""
QUICK_DNS_WHY=""
quick_dns_check() {
  local host="$1" dir rc pids="" mine resolved wrong
  QUICK_DNS_STATE="unknown"
  QUICK_DNS_A=""
  QUICK_DNS_AAAA=""
  QUICK_DNS_WHY="the lookup did not finish"
  dir="$(mktemp -d "${TMPDIR:-/tmp}/rexo-dns.XXXXXX" 2>/dev/null)" || return 0
  {
    rc=0
    DNS_TRIES=1 dns_lookup A "$host" >"$dir/a" 2>/dev/null || rc=$?
    printf '%s' "$rc" >"$dir/a.rc"
  } &
  pids="$!"
  { DNS_TRIES=1 dns_lookup AAAA "$host" >"$dir/aaaa" 2>/dev/null || true; } &
  pids="$pids $!"
  if [[ "$PUBLIC_IPS_DONE" != "1" ]]; then
    {
      detect_public_ips
      printf '%s\n%s\n' "$PUBLIC_IPV4" "$PUBLIC_IPV6" >"$dir/ips"
    } &
    pids="$pids $!"
  fi
  # shellcheck disable=SC2086  # a list of process ids
  wait_pids "Checking where $host points" 8 $pids
  if [[ "$PUBLIC_IPS_DONE" != "1" && -f "$dir/ips" ]]; then
    PUBLIC_IPV4="$(sed -n 1p "$dir/ips")"
    PUBLIC_IPV6="$(sed -n 2p "$dir/ips")"
    PUBLIC_IPS_DONE=1
  fi
  rc="$(cat "$dir/a.rc" 2>/dev/null || echo timeout)"
  QUICK_DNS_A="$(sed '/^$/d' "$dir/a" 2>/dev/null || true)"
  QUICK_DNS_AAAA="$(sed '/^$/d' "$dir/aaaa" 2>/dev/null || true)"
  rm -rf "$dir"
  case "$rc" in
    0) : ;;
    2)
      QUICK_DNS_WHY="no DNS lookup tool worked"
      return 0
      ;;
    3)
      QUICK_DNS_WHY="the DNS lookup got no reply"
      return 0
      ;;
    *) return 0 ;;
  esac
  resolved="$(printf '%s\n%s\n' "$QUICK_DNS_A" "$QUICK_DNS_AAAA" | sed '/^$/d')"
  if [[ -z "$resolved" ]]; then
    QUICK_DNS_STATE="missing"
    return 0
  fi
  mine="$(printf '%s\n%s\n%s\n' "$PUBLIC_IPV4" "$PUBLIC_IPV6" "$(local_global_ips)" | sed '/^$/d')"
  if [[ -z "$mine" ]]; then
    QUICK_DNS_WHY="this server's public address could not be found"
    return 0
  fi
  wrong="$(lines_not_in "$resolved" "$mine")"
  if [[ -z "$wrong" ]]; then
    QUICK_DNS_STATE="ok"
  else
    QUICK_DNS_STATE="wrong"
  fi
}

# The box for a name that is missing or points elsewhere.
print_dns_box() {
  local host="$1" label zone points value lz
  lz="$(dns_label_zone "$host")"
  label="${lz%% *}"
  zone="${lz#* }"
  value="$PUBLIC_IPV4"
  if [[ -z "$value" ]]; then value="<the public IPv4 address of this server>"; fi
  if [[ "$QUICK_DNS_STATE" == "missing" ]]; then
    points="it does not exist yet"
  else
    points="$(printf '%s\n%s\n' "$QUICK_DNS_A" "$QUICK_DNS_AAAA" | sed '/^$/d' | tr '\n' ' ')"
    points="$(trim "$points")"
    points="${points// /, }"
  fi
  say ""
  local -a lines=(
    "$host does not point to this server yet."
    ""
    "It points to:    $points"
    "This server is:  ${PUBLIC_IPV4:-unknown (its public address could not be found)}"
    ""
    "Add this record where the DNS for $zone is managed:"
    ""
    "  Type   Name                Value"
    "$(printf '  %-6s %-19s %s' A "$label" "$value")"
    "  (the full name is $host)"
  )
  if [[ -n "$QUICK_DNS_AAAA" ]]; then
    lines+=("" "Remove its AAAA (IPv6) record: this release uses IPv4 for mail.")
  elif [[ -n "$PUBLIC_IPV6" ]]; then
    lines+=("" "Do not add an AAAA (IPv6) record: this release uses IPv4 for mail.")
  fi
  lines+=(
    ""
    "Check it with:   dig +short $host"
    "A new record usually shows up within a few minutes."
  )
  ui_box "DNS for $host" "${lines[@]}"
}

# Checks the hostname now and, when it is not right, says what to add and
# lets a person at the terminal check again, continue anyway or quit.
check_hostname_now() {
  local host="$HOSTNAME_FQDN" choice rechecks=0 invalid=0 shown
  quick_dns_check "$host"
  while :; do
    case "$QUICK_DNS_STATE" in
      ok)
        shown="$(printf '%s\n%s\n' "$QUICK_DNS_A" "$QUICK_DNS_AAAA" | sed '/^$/d' | tr '\n' ' ')"
        ok "$host points to this server ($(trim "$shown"))"
        return 0
        ;;
      unknown)
        warn "Could not check where $host points right now ($QUICK_DNS_WHY). It is checked again below."
        return 0
        ;;
    esac
    print_dns_box "$host"
    if [[ "$OPT_YES" == "1" ]] || ! tty_available; then
      warn "Continuing: until $host points to this server, the certificate, webmail and admin panel will not work, and the setup link waits for it."
      return 0
    fi
    say ""
    say "  If you continue, Rexo installs and starts, but the certificate, webmail and"
    say "  admin panel will not work until DNS is fixed, and the setup link waits for it."
    while :; do
      prompt_question "[R] Check again   [C] Continue anyway   [Q] Quit   (R/c/q): "
      tty_read || die_no_answers
      choice="$(lower "$(trim "$TTY_REPLY")")"
      case "$choice" in
        "" | r | re | recheck | check) break ;;
        c | continue)
          DNS_CONTINUE_CHOSEN=1
          log_line "question: DNS for $host is not right -> continue"
          info "Continuing. Add the record when you can; nothing else needs doing here."
          return 0
          ;;
        q | quit)
          log_line "question: DNS for $host is not right -> quit"
          say ""
          say "Stopped. Nothing was changed. Run the installer again once $host points here."
          exit 1
          ;;
        *)
          invalid=$((invalid + 1))
          if [[ "$invalid" -ge 5 ]]; then die "No choice was made."; fi
          say "  Type R to check again, C to continue anyway or Q to quit."
          ;;
      esac
    done
    rechecks=$((rechecks + 1))
    if [[ "$rechecks" -gt 60 ]]; then die "Stopped after 60 checks. Run the installer again once $host points here."; fi
    log_line "question: DNS for $host is not right -> check again"
    quick_dns_check "$host"
  done
}

check_hostname_dns() {
  local a aaaa resolved mine wrong rc=0
  READY_DNS="unknown"
  a="$(dns_lookup A "$HOSTNAME_FQDN")" || rc=$?
  if [[ "$rc" == "2" || "$rc" == "3" ]]; then
    if [[ "$rc" == "3" ]]; then
      add_finding warn "Could not check where $HOSTNAME_FQDN points: the DNS lookup got no reply." \
        "Make sure $HOSTNAME_FQDN has an A record pointing to this server before opening the setup link. Check it with: dig +short $HOSTNAME_FQDN" dns_a
    else
      add_finding warn "Could not check where $HOSTNAME_FQDN points (no DNS lookup tool worked)." \
        "Make sure $HOSTNAME_FQDN has an A record pointing to this server before opening the setup link." dns_a
    fi
    return 0
  fi
  aaaa="$(dns_lookup AAAA "$HOSTNAME_FQDN" || true)"
  DNS_AAAA_CHECKED=1
  DNS_AAAA_FOUND="$aaaa"
  resolved="$(printf '%s\n%s\n' "$a" "$aaaa" | sed '/^$/d')"
  mine="$(printf '%s\n%s\n%s\n' "$PUBLIC_IPV4" "$PUBLIC_IPV6" "$(local_global_ips)" | sed '/^$/d')"
  if [[ -z "$resolved" ]]; then
    READY_DNS="missing"
    add_finding "$(dns_finding_level)" "$HOSTNAME_FQDN does not point anywhere yet." \
      "Add a DNS A record: $HOSTNAME_FQDN -> ${PUBLIC_IPV4:-the public IP of this server}. Until it works, the HTTPS certificate cannot be issued and the setup link will not open." dns_a
    return 0
  fi
  if [[ -z "$mine" ]]; then
    add_finding warn "Could not work out this server's public IP address, so $HOSTNAME_FQDN could not be compared with it." \
      "$HOSTNAME_FQDN currently points to: $(printf '%s' "$resolved" | tr '\n' ' ')" dns_a
    return 0
  fi
  if [[ -n "$aaaa" ]]; then
    add_finding warn "$HOSTNAME_FQDN has an AAAA (IPv6) record: $(printf '%s' "$aaaa" | tr '\n' ' ')" \
      "This release uses IPv4 for mail, so other mail servers that try IPv6 first would get no answer. Remove the AAAA record for $HOSTNAME_FQDN and keep only the A record." dns_aaaa
  fi
  wrong="$(lines_not_in "$resolved" "$mine")"
  if [[ -z "$wrong" ]]; then
    READY_DNS="ok"
    add_finding ok "$HOSTNAME_FQDN points to this server ($(printf '%s' "$resolved" | tr '\n' ' '))" "" dns_a
  else
    READY_DNS="wrong"
    add_finding "$(dns_finding_level)" "$HOSTNAME_FQDN points to $(printf '%s' "$wrong" | tr '\n' ' '), which is not this server (${PUBLIC_IPV4:-address unknown})." \
      "Change the DNS A record for $HOSTNAME_FQDN to ${PUBLIC_IPV4:-the public IP of this server}, and remove or correct any AAAA record. The HTTPS certificate cannot be issued until every address is right." dns_a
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
  PTR_CURRENT="$ptr"
  if [[ "$ptr" == "$HOSTNAME_FQDN" ]]; then
    READY_PTR="ok"
    add_finding ok "Reverse DNS for $PUBLIC_IPV4 is $HOSTNAME_FQDN" "" reverse_dns
  elif [[ -z "$ptr" ]]; then
    READY_PTR="missing"
    add_finding warn "The IP address $PUBLIC_IPV4 has no reverse DNS (PTR) record." \
      "Set it to $HOSTNAME_FQDN in your server provider's control panel (it is not set in your normal DNS zone). Without it, Gmail, Outlook and others reject or junk your mail." reverse_dns
  else
    READY_PTR="wrong"
    add_finding warn "Reverse DNS for $PUBLIC_IPV4 is \"$ptr\", not $HOSTNAME_FQDN." \
      "Change it to $HOSTNAME_FQDN in your server provider's control panel. A mismatch makes other mail servers distrust your mail." reverse_dns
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
      add_finding ok "Outbound port 25 is open (reached $host)" "" port25_out
      return 0
    fi
    if [[ "$rc" == "1" ]]; then tested=1; fi
  done
  if [[ "$tested" == "0" ]]; then
    add_finding warn "Could not test outbound port 25 (the 'timeout' tool is missing)." \
      "After installing, run: rexo doctor" port25_out
    return 0
  fi
  READY_PORT25="blocked"
  add_finding warn "Outbound port 25 looks blocked: none of three large mail providers could be reached." \
    "Many hosting providers block port 25 until you ask. Without it this server can receive mail but cannot deliver mail to other providers. Ask your provider's support to open outbound TCP 25 for $(printf '%s' "${PUBLIC_IPV4:-this server}"). Rexo does not work around the block." port25_out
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
      "Rexo needs port $port ($(port_purpose "$port")). To see it: ss -ltnp 'sport = :$port'. $(port_stop_hint "$proc")"
  done
  if [[ "$busy" == "0" ]]; then
    add_finding ok "Ports ${REXO_PORTS// /, } are free"
  fi
}

# How to stop the program holding a port, when its name says which service
# it is. Rexo never stops it itself.
port_stop_hint() {
  local svc=""
  case "$1" in
    master) svc="postfix" ;;
    nginx | apache2 | httpd | lighttpd | caddy | haproxy | exim4 | exim | sendmail | dovecot | postfix | traefik) svc="$1" ;;
    docker-proxy)
      printf 'A Docker container publishes it: find it with docker ps, stop it if it is not needed, then run the installer again.'
      return 0
      ;;
  esac
  if [[ -n "$svc" && "${SERVICE_MGR:-}" == "systemd" ]]; then
    printf 'If you do not need %s, stop and disable it, then run the installer again: systemctl disable --now %s' "$1" "$svc"
  elif [[ -n "$svc" ]]; then
    printf 'If you do not need %s, stop it and keep it from starting at boot, then run the installer again.' "$1"
  else
    printf 'Stop and disable the program using it, then run the installer again.'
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
    local remove="dnf remove podman-docker"
    case "$PKG_MGR" in
      apt) remove="apt-get remove podman-docker" ;;
      yum) remove="yum remove podman-docker" ;;
      zypper) remove="zypper remove podman-docker" ;;
      pacman) remove="pacman -R podman-docker" ;;
      apk) remove="apk del podman-docker" ;;
    esac
    add_finding block "The 'docker' command on this server is Podman pretending to be Docker." \
      "Rexo needs Docker Engine with the Compose plugin, and the two cannot share the 'docker' command. If nothing else here needs Podman's Docker command, remove it yourself, then run the installer again: $remove"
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
  FIND_KEY=()
  check_memory
  check_disk
  check_cpu
  check_time_sync
  check_dns_resolution
  check_resolver_network
  check_campaign_network
  check_internet
  if [[ "$PUBLIC_IPS_DONE" != "1" ]]; then detect_public_ips; fi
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
      # "known": a warning the person already chose to continue past.
      if [[ "$level" == "known" ]]; then level=warn; fi
      if [[ "$level" == "$pass" ]]; then
        case "$level" in
          ok)
            label="ok"
            status_line "$S_OK" "$C_GREEN" "" "${FIND_TITLE[$i]}"
            ;;
          warn)
            label="warning"
            status_line "$S_WARN" "$C_YELLOW$C_BOLD" "" "${FIND_TITLE[$i]}"
            ;;
          *)
            label="problem"
            status_line "$S_BAD" "$C_MAGENTA" "$C_BOLD" "${FIND_TITLE[$i]}"
            ;;
        esac
        log_line "$label: ${FIND_TITLE[$i]}"
        if [[ -n "${FIND_FIX[$i]}" ]]; then
          status_line "$S_PAD" "" "" "${FIND_FIX[$i]}"
          log_line "    fix: ${FIND_FIX[$i]}"
        fi
      fi
      i=$((i + 1))
    done
  done
}

# ---------------------------------------------------------------------------
# Fixes the installer offers: swap for small servers, time sync
# ---------------------------------------------------------------------------
#
# Asked after the checks and before the plan; done only after "Go ahead?".

REXO_SWAPS="${REXO_SWAPS:-/proc/swaps}"
REXO_SWAPFILE="${REXO_SWAPFILE:-/swapfile}"
REXO_FSTAB="${REXO_FSTAB:-/etc/fstab}"
# Below this much memory, with no swap at all, a swap file is offered.
SWAP_OFFER_BELOW_MB=2500
SWAP_SIZE_MB=2048
SWAP_MARKER="# Rexo.email swap file"
# 1 when a swap file is to be made, 1 when time sync is to be turned on.
SWAP_PLANNED=0
TIMESYNC_PLANNED=0

swap_total_mb() {
  awk 'NR > 1 {s += $3} END {print int(s / 1024)}' "$REXO_SWAPS" 2>/dev/null || printf '0'
}

# True when this server is small, has no swap and none of ours yet.
swap_wanted() {
  local mb
  [[ "$OPT_SWAP" != "0" ]] || return 1
  mb="$(mem_total_mb)"
  [[ "$mb" -gt 0 && "$mb" -lt "$SWAP_OFFER_BELOW_MB" ]] || return 1
  [[ "$(swap_total_mb)" -eq 0 ]] || return 1
  [[ ! -e "$REXO_SWAPFILE" ]] || return 1
  return 0
}

# Asks (or, with --yes, says) whether to make a swap file and whether to turn
# on time sync. Changes nothing yet.
decide_fixes() {
  local mb free
  if swap_wanted; then
    mb="$(mem_total_mb)"
    free="$(free_mb "$(dirname "$REXO_SWAPFILE")")"
    if [[ "${free:-0}" -lt $((SWAP_SIZE_MB + DISK_BLOCK_MB)) ]]; then
      log_line "no swap file offered: only ${free:-0} MB free"
    elif [[ "$OPT_YES" == "1" || "$OPT_SWAP" == "1" ]]; then
      SWAP_PLANNED=1
      say ""
      info "This server has $mb MB of memory and no swap, so a 2 GB swap file will be made at $REXO_SWAPFILE (building Rexo's images can run out of memory otherwise). --no-swap skips it."
    elif tty_available; then
      say ""
      say "  This server has $mb MB of memory and no swap. Building Rexo's images can"
      say "  run out of memory; a 2 GB swap file at $REXO_SWAPFILE prevents that."
      say "  It is made after you say go ahead."
      if confirm "Make a 2 GB swap file?" y; then SWAP_PLANNED=1; fi
    fi
    if [[ "$SWAP_PLANNED" == "1" ]]; then mark_finding_known memory; fi
  fi
  if has_warning time_sync && [[ "$SERVICE_MGR" == "systemd" ]] && have timedatectl; then
    if [[ "$OPT_YES" == "1" ]]; then
      TIMESYNC_PLANNED=1
      info "The clock is not kept in sync, so automatic time sync will be turned on (timedatectl set-ntp true)."
    elif tty_available; then
      say ""
      if confirm "Turn on automatic time sync now (timedatectl set-ntp true)?" y; then TIMESYNC_PLANNED=1; fi
    fi
    if [[ "$TIMESYNC_PLANNED" == "1" ]]; then mark_finding_known time_sync; fi
  fi
}

make_swap_file() {
  local made=0
  [[ "$SWAP_PLANNED" == "1" ]] || return 0
  if run fallocate -l "${SWAP_SIZE_MB}M" "$REXO_SWAPFILE" || run dd if=/dev/zero of="$REXO_SWAPFILE" bs=1M count="$SWAP_SIZE_MB"; then
    if run chmod 600 "$REXO_SWAPFILE" && run mkswap "$REXO_SWAPFILE" && run swapon "$REXO_SWAPFILE"; then
      made=1
    fi
  fi
  if [[ "$made" != "1" ]]; then
    if ! is_dry; then
      swapoff "$REXO_SWAPFILE" >/dev/null 2>&1 || true
      rm -f "$REXO_SWAPFILE"
    fi
    warn "Could not make a swap file (some filesystems do not allow one). Carrying on; if the build runs out of memory, add swap yourself."
    return 0
  fi
  if ! grep -qs "^$REXO_SWAPFILE[[:space:]]" "$REXO_FSTAB"; then
    if is_dry; then
      dry_note "would add $REXO_SWAPFILE to $REXO_FSTAB so it is used after a restart"
    else
      printf '%s\n%s none swap sw 0 0\n' "$SWAP_MARKER" "$REXO_SWAPFILE" >>"$REXO_FSTAB"
      log_line "added $REXO_SWAPFILE to $REXO_FSTAB"
    fi
  fi
  ok "Swap file ready: $REXO_SWAPFILE (2 GB, kept after a restart)"
}

turn_on_time_sync() {
  [[ "$TIMESYNC_PLANNED" == "1" ]] || return 0
  if run timedatectl set-ntp true; then
    ok "Automatic time sync is on"
  else
    warn "Could not turn on time sync. Install a time service yourself, for example: apt-get install systemd-timesyncd (or chrony), then: timedatectl set-ntp true"
  fi
}

# ---------------------------------------------------------------------------
# Packages and Docker
# ---------------------------------------------------------------------------

# --- The package manager may be busy ------------------------------------------
#
# On a new server, automatic updates (unattended-upgrades) or cloud-init often
# hold the package lock for several minutes after the first boot. The
# installer waits for them, showing who holds the lock, and never stops them.

REXO_DPKG_LOCKS="${REXO_DPKG_LOCKS:-/var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock /var/cache/apt/archives/lock}"
REXO_DPKG_UPDATES_DIR="${REXO_DPKG_UPDATES_DIR:-/var/lib/dpkg/updates}"
REXO_PKG_LOCK_WAIT="${REXO_PKG_LOCK_WAIT:-600}"
REXO_PKG_LOCK_POLL="${REXO_PKG_LOCK_POLL:-2}"
REXO_CLOUD_INIT_WAIT="${REXO_CLOUD_INIT_WAIT:-600}"

# "pid name" of a process holding the package manager's lock, or nothing.
# Only the real holder of the lock counts, never a process found by name:
# Ubuntu's unattended-upgrades keeps a helper running all the time that holds
# nothing. apt and dpkg: fuser on the lock files, or the kernel's lock table
# (/proc/locks) when fuser is missing. Others: dnf and zypper wait for their
# own lock, pacman's lock file is checked.
pkg_lock_holder() {
  local f pid="" inode
  case "$PKG_MGR" in
    apt)
      for f in $REXO_DPKG_LOCKS; do
        [[ -e "$f" ]] || continue
        if have fuser; then
          pid="$(fuser "$f" 2>/dev/null | tr -cs '0-9' '\n' | sed -n '/./{p;q;}')"
        elif [[ -r "$REXO_PROC_DIR/locks" ]]; then
          inode="$(stat -c '%i' "$f" 2>/dev/null || true)"
          if [[ -n "$inode" ]]; then
            pid="$(awk -v i="$inode" '{ n = split($6, d, ":"); if (d[n] == i) { print $5; exit } }' "$REXO_PROC_DIR/locks" 2>/dev/null || true)"
          fi
        fi
        [[ -z "$pid" ]] || break
      done
      ;;
    pacman)
      if [[ -e "${REXO_PACMAN_LOCK:-/var/lib/pacman/db.lck}" ]] && have pgrep; then
        pid="$(pgrep -x pacman 2>/dev/null | head -n 1 || true)"
      fi
      ;;
    *) return 0 ;;
  esac
  [[ -n "$pid" ]] || return 0
  printf '%s %s' "$pid" "$(trim "$(proc_field "$pid" comm)")"
}

# Waits up to REXO_PKG_LOCK_WAIT seconds for the package manager to be free.
wait_for_pkg_lock() {
  local holder start="$SECONDS" last_note="$SECONDS" who
  if is_dry; then return 0; fi
  holder="$(pkg_lock_holder)"
  [[ -n "$holder" ]] || return 0
  who="${holder#* }"
  who="${who:-another program} (process ${holder%% *})"
  log_line "package manager busy: $holder"
  info "The package manager is busy: $who. On a new server this is usually automatic updates. Waiting for it to finish; it is never stopped."
  spinner_start "Waiting for the package manager: $who"
  while [[ -n "$holder" ]]; do
    if [[ $((SECONDS - start)) -ge "$REXO_PKG_LOCK_WAIT" ]]; then
      spinner_stop
      die "The package manager is still busy after $((REXO_PKG_LOCK_WAIT / 60)) minutes: $who. Wait for it to finish (see: ps -o pid,etime,cmd -p ${holder%% *}), then run the installer again. Do not stop it half way."
    fi
    if [[ "$UI_ANIM" != "1" && $((SECONDS - last_note)) -ge 60 ]]; then
      info "Still waiting for $who ($(elapsed_since "$start"))"
      last_note="$SECONDS"
    fi
    sleep "$REXO_PKG_LOCK_POLL"
    holder="$(pkg_lock_holder)"
    if [[ -n "$holder" ]]; then
      who="${holder#* }"
      who="${who:-another program} (process ${holder%% *})"
      spinner_label "Waiting for the package manager: $who"
    fi
  done
  spinner_stop
  ok "The package manager is free again (waited $(elapsed_since "$start"))"
}

# An earlier package install that was cut off (apt says "dpkg was
# interrupted") is finished first, once the lock is free.
dpkg_was_interrupted() {
  [[ "$PKG_MGR" == "apt" && -d "$REXO_DPKG_UPDATES_DIR" ]] || return 1
  [[ -n "$(find "$REXO_DPKG_UPDATES_DIR" -mindepth 1 -maxdepth 1 2>/dev/null | head -n 1)" ]]
}

finish_interrupted_dpkg() {
  if is_dry || ! dpkg_was_interrupted; then return 0; fi
  info "An earlier package install on this server was interrupted. Finishing it first with: dpkg --configure -a"
  run env DEBIAN_FRONTEND=noninteractive dpkg --configure -a ||
    die "dpkg could not finish the interrupted install (see the messages above). Run this yourself, fix what it reports, then run the installer again: dpkg --configure -a"
}

# Waits for cloud-init's first boot to finish (it installs packages and
# changes settings), at most REXO_CLOUD_INIT_WAIT seconds.
wait_for_cloud_init() {
  local status rc=0 pid start="$SECONDS"
  if is_dry || ! have cloud-init; then return 0; fi
  status="$(cloud-init status 2>/dev/null || true)"
  case "$status" in
    *running*) : ;;
    *) return 0 ;;
  esac
  log_line "cloud-init is still running"
  spinner_start "Waiting for cloud-init to finish setting up this server"
  cloud-init status --wait >/dev/null 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [[ $((SECONDS - start)) -ge "$REXO_CLOUD_INIT_WAIT" ]]; then
      kill "$pid" 2>/dev/null || true
      rc=1
      break
    fi
    sleep 1
  done
  wait "$pid" 2>/dev/null || true
  spinner_stop
  if [[ "$rc" -ne 0 ]]; then
    warn "cloud-init is still running after $((REXO_CLOUD_INIT_WAIT / 60)) minutes; carrying on. Check it later with: cloud-init status --long"
  else
    ok "cloud-init has finished setting up this server ($(elapsed_since "$start"))"
  fi
}

# Options for every apt-get call: wait for the lock, retry downloads, and use
# IPv4 when this server's IPv6 does not work.
apt_opts() {
  printf '%s\n' -o DPkg::Lock::Timeout=300 -o Acquire::Retries=3
  if [[ "$NET_FORCE_V4" == "1" ]]; then printf '%s\n' -o Acquire::ForceIPv4=true; fi
}

pkg_refresh_index() {
  local o
  local -a opts=()
  if [[ "$PKG_INDEX_FRESH" == "1" ]]; then return 0; fi
  wait_for_pkg_lock
  finish_interrupted_dpkg
  case "$PKG_MGR" in
    apt)
      while IFS= read -r o; do opts+=("$o"); done < <(apt_opts)
      run_retry apt-get "${opts[@]}" update -qq || return 1
      ;;
    zypper) ZYPP_LOCK_TIMEOUT=600 run_retry zypper --non-interactive refresh || return 1 ;;
    apk) run_retry apk update || return 1 ;;
    *) : ;;
  esac
  PKG_INDEX_FRESH=1
}

pkg_install() {
  local o
  local -a opts=()
  wait_for_pkg_lock
  finish_interrupted_dpkg
  case "$PKG_MGR" in
    apt)
      while IFS= read -r o; do opts+=("$o"); done < <(apt_opts)
      run_retry env DEBIAN_FRONTEND=noninteractive apt-get "${opts[@]}" install -y --no-install-recommends "$@"
      ;;
    dnf) run_retry dnf -y install "$@" ;;
    yum) run_retry yum -y install "$@" ;;
    zypper) ZYPP_LOCK_TIMEOUT=600 run_retry zypper --non-interactive install --no-recommends "$@" ;;
    # No -y refresh here: a partial upgrade is unsupported on Arch. If the
    # package database is stale this fails and we say what to do.
    pacman) run_retry pacman -S --noconfirm --needed "$@" ;;
    apk) run_retry apk add "$@" ;;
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

# False only when Docker's package site says it has no packages for this
# release (404), as for a distribution release newer than Docker's
# repository. When it cannot be asked, the install tries and falls back.
docker_repo_has_release() {
  [[ "$(http_code "https://download.docker.com/linux/$1/dists/$2/Release" 5)" != "404" ]]
}

# docker_install_plan, with Docker's repository checked: "distro-new <distro>
# <codename>" when it has nothing for this release yet.
effective_docker_plan() {
  local plan
  plan="$(docker_install_plan "$OS_FAMILY" "$OS_ID" "$OS_CODENAME" "$OS_UBUNTU_CODENAME" "$OS_DEBIAN_CODENAME")"
  # shellcheck disable=SC2086
  set -- $plan
  if [[ "${1:-}" == "official-apt" ]] && ! docker_repo_has_release "$2" "$3"; then
    printf 'distro-new %s %s' "$2" "$3"
    return 0
  fi
  printf '%s' "$plan"
}

describe_docker_plan() {
  # shellcheck disable=SC2086
  set -- $1
  case "${1:-}" in
    official-apt) printf "Docker's official package repository for %s (%s)" "$2" "$3" ;;
    official-rpm) printf "Docker's official package repository (%s packages)" "$2" ;;
    distro-new) printf "%s's own packages (Docker's repository has nothing for %s %s yet)" "${OS_PRETTY:-this distribution}" "$2" "$3" ;;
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
    plan="$(effective_docker_plan)"
    info "Installing Docker from $(describe_docker_plan "$plan")"
    # shellcheck disable=SC2086
    set -- $plan
    case "$1" in
      distro-new)
        warn "Docker has no packages for $2 $3 yet, so this server's own Docker packages are used. They work the same for Rexo."
        install_docker_distro || {
          docker_install_help
          die "Could not install Docker from the distribution's packages."
        }
        ;;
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
    systemd)
      if ! run systemctl enable --now docker; then
        show_docker_journal
        die "Could not start Docker (its last log lines are above). Fix what they say, or try: systemctl restart docker"
      fi
      ;;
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
  RUN_OUTPUT="$(docker info 2>&1 | tail -n 5 || true)"
  show_failed_output "$RUN_OUTPUT"
  show_docker_journal
  die "Docker was started but is not answering. Look at its log (journalctl -u docker, or /var/log/docker.log) and fix what it says."
}

# The last lines of Docker's own log, when systemd keeps one.
show_docker_journal() {
  local out
  have journalctl || return 0
  out="$(journalctl -u docker --no-pager -n 15 2>/dev/null || true)"
  if [[ -n "$out" ]]; then
    printf '%s\n' "$out" | log_stream
    show_failed_output "$out"
  fi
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
# for something that is not a release). Sets SOURCE_COMMIT to the commit and
# SOURCE_VERSION to the source's VERSION file, each when known.
fetch_source_remote() {
  local ref="$1" url work commit
  url="$(source_tarball_url "$ref")"
  SOURCE_VERIFIED=0
  if is_dry; then
    printf '    %s[dry run]%s would download %s and unpack it into %s\n' "$C_DIM" "$C_RESET" "$url" "$REXO_SRC_DIR"
    SOURCE_VERSION=""
    SOURCE_COMMIT=""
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
  SOURCE_COMMIT="$commit"
  SOURCE_VERSION="$(source_tree_version "$REXO_SRC_DIR")"
  if [[ -z "$SOURCE_VERSION" ]]; then
    log_line "the source of \"$ref\" has no VERSION file; the version is not known"
  fi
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
  local url work actual file_version
  url="$REXO_RELEASES_URL/download/$RELEASE_TAG/$RELEASE_FILE"
  if is_dry; then
    printf '    %s[dry run]%s would download %s, check it against the signed checksum and unpack it into %s\n' "$C_DIM" "$C_RESET" "$url" "$REXO_SRC_DIR"
    SOURCE_VERSION="${RELEASE_TAG#v}"
    SOURCE_COMMIT=""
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
  SOURCE_COMMIT="$(tarball_commit "$work/source.tar.gz")"
  unpack_source_into_place "$work" || return 1
  # The tag names the version. The VERSION file should say the same (the
  # release workflow checks it); if it does not, the tag wins.
  SOURCE_VERSION="${RELEASE_TAG#v}"
  file_version="$(source_tree_version "$REXO_SRC_DIR")"
  if [[ -n "$file_version" && "$file_version" != "$SOURCE_VERSION" ]]; then
    warn "Release $RELEASE_TAG has $file_version in its VERSION file. It is installed as version $SOURCE_VERSION, as its tag says."
  fi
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
  local from="$1" work commit=""
  if have git && git -C "$from" rev-parse HEAD >/dev/null 2>&1; then
    commit="$(git -C "$from" rev-parse HEAD 2>/dev/null || true)"
  fi
  [[ "$commit" =~ $REXO_COMMIT_RE ]] || commit=""
  SOURCE_COMMIT="$commit"
  SOURCE_VERSION="$(source_tree_version "$from")"
  # Neither known: a name that at least tells one local copy from the next.
  if [[ -z "$SOURCE_VERSION" && -z "$SOURCE_COMMIT" ]]; then
    SOURCE_VERSION="local-$(date -u +%Y%m%d%H%M%S)"
  fi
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
  local scheduled keep news_asked
  scheduled="${SCHEDULED_BACKUPS_VALUE:-$(env_get "$REXO_STATE_FILE" scheduled_backups)}"
  keep="${BACKUP_KEEP_VALUE:-$(env_get "$REXO_STATE_FILE" backup_keep)}"
  # Kept across installs and updates: whether the release news question was
  # asked. The telemetry and install_id keys of older installers are not
  # carried forward.
  news_asked="$(env_get "$REXO_STATE_FILE" news_asked)"
  {
    printf 'ref=%s\n' "$SOURCE_REF"
    printf 'version=%s\n' "$SOURCE_VERSION"
    printf 'commit=%s\n' "$SOURCE_COMMIT"
    printf 'source=%s\n' "$SOURCE_MODE"
    printf 'verified=%s\n' "$SOURCE_VERIFIED"
    printf 'installer=%s\n' "$REXO_INSTALLER_VERSION"
    printf 'scheduled_backups=%s\n' "${scheduled:-1}"
    printf 'backup_keep=%s\n' "${keep:-$REXO_BACKUP_KEEP_DEFAULT}"
    if [[ -n "$news_asked" ]]; then printf 'news_asked=%s\n' "$news_asked"; fi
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

# ---------------------------------------------------------------------------
# Release news
# ---------------------------------------------------------------------------
#
# The only thing the installer sends to rexo.email, and only when a person
# signs up: the address and the Rexo version go to $REXO_NEWS_URL/signup.
# No ID, hostname or anything else about the server. Both values are checked
# against short patterns first (letters, digits and a few marks), so the JSON
# is built without escaping. Sending never stops or fails an install: curl
# gets 5 seconds, no retries, and the outcome goes to the log only.

NEWS_RE_VERSION='^[A-Za-z0-9._+-]{1,64}$'
# No spaces, quotes, backslashes or angle brackets.
NEWS_RE_EMAIL='^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'

# news_ok <value> <pattern>: true when the value matches, compared byte by byte.
news_ok() {
  local LC_ALL=C
  [[ "$1" =~ $2 ]]
}

valid_news_email() {
  local LC_ALL=C
  [[ "${#1}" -le 254 && "$1" =~ $NEWS_RE_EMAIL ]]
}

# The sign-up as JSON: {"email":...,"version":...}. Returns 1 for an address
# that fails the check.
news_signup_body() {
  local email="$1" version="$2"
  valid_news_email "$email" || return 1
  news_ok "$version" "$NEWS_RE_VERSION" || version="unknown"
  printf '{"email":"%s","version":"%s"}' "$email" "$version"
}

# POSTs a sign-up to $REXO_NEWS_URL/signup. 5 seconds at most, no retries,
# nothing printed. Returns 0 only for a 2xx answer.
news_post() {
  local body="$1" code="" rc=0
  if is_dry; then
    return 1
  fi
  if ! have curl; then
    log_line "release news: not sent, curl is missing"
    return 1
  fi
  code="$(printf '%s' "$body" | curl -s -m 5 -o /dev/null -w '%{http_code}' \
    -H 'content-type: application/json' --data-binary @- "$REXO_NEWS_URL/signup" 2>/dev/null)" || rc=$?
  if [[ "$rc" -eq 0 && "$code" == 2?? ]]; then
    log_line "release news: sent (HTTP $code)"
    return 0
  fi
  log_line "release news: not sent (curl status $rc, HTTP ${code:-none})"
  return 1
}

# Signs an address up for release news and security alerts. Always returns
# 0: the install has already succeeded.
news_signup() {
  local email="$1" body
  if ! body="$(news_signup_body "$email" "$SOURCE_VERSION")"; then
    warn "\"$email\" does not look like an email address, so nothing was sent."
    return 0
  fi
  if is_dry; then
    printf '    %s[dry run]%s would sign %s up for release news and security alerts\n' "$C_DIM" "$C_RESET" "$email"
    return 0
  fi
  if news_post "$body"; then
    ok "Signed up for release news and security alerts"
  else
    warn "The sign-up could not be sent. For release news and security alerts, email $REXO_NEWS_CONTACT instead."
  fi
  return 0
}

# Asks once per server for security alerts and release news by email, after
# a new install or an update. Only with a person at a terminal and without
# --yes: consent is never assumed when nobody is there to give it.
#
# When an address is known (the certificate address, --email), the answer is
# yes unless the person says no: Enter accepts it, n skips, and another
# address typed in is used instead. With no address known, Enter skips. The
# question is remembered as asked whatever the answer.
news_ask() {
  local known answer reply tries=0 email=""
  if is_dry || [[ "$OPT_YES" == "1" ]] || ! tty_available; then
    return 0
  fi
  if [[ "$(env_get "$REXO_STATE_FILE" news_asked)" == "1" ]]; then
    return 0
  fi
  known="$(trim "${ACME_EMAIL_VALUE:-}")"
  valid_news_email "$known" || known=""
  say ""
  if [[ -n "$known" ]]; then
    say "  Security alerts and release news by email:"
    say "  press Enter for yes, n to skip, or type another address."
  else
    say "  Want security alerts and release news by email?"
  fi
  say "  Every email has an unsubscribe link."
  while :; do
    if [[ -n "$known" ]]; then
      answer="$(ask "Send security alerts and release news to $known? [Y/n]" "")" || answer="n"
      reply="$(lower "$(trim "$answer")")"
      case "$reply" in
        "" | y | yes)
          email="$known"
          break
          ;;
        n | no)
          log_line "release news: declined"
          break
          ;;
      esac
    else
      answer="$(ask "Enter your email address, or press Enter to skip" "")" || answer=""
      if [[ -z "$answer" ]]; then
        log_line "release news: skipped"
        break
      fi
    fi
    answer="$(trim "$answer")"
    if valid_news_email "$answer"; then
      email="$answer"
      break
    fi
    tries=$((tries + 1))
    if [[ "$tries" -ge 2 ]]; then
      log_line "release news: no valid address given"
      break
    fi
    if [[ -n "$known" ]]; then
      warn "That does not look like an email address. Try once more, press Enter for $known, or n to skip."
    else
      warn "That does not look like an email address. Try once more, or press Enter to skip."
    fi
  done
  if [[ -n "$email" ]]; then
    news_signup "$email"
  fi
  state_set news_asked 1 || true
  return 0
}

# --news-email or news_email in the config file: consent given up front.
news_from_option() {
  news_signup "$OPT_NEWS_EMAIL"
  if ! is_dry; then state_set news_asked 1 || true; fi
  return 0
}

# After a healthy install or re-run: the release news sign-up from
# --news-email, or the question after a new install or a version change
# (not after a repair). Always returns 0.
after_install_news() {
  if [[ -n "$OPT_NEWS_EMAIL" ]]; then
    news_from_option
  elif [[ "$INSTALL_MODE" == "fresh" ]] || ! same_install "$SOURCE_VERSION" "$SOURCE_COMMIT" "$PREVIOUS_VERSION" "$PREVIOUS_COMMIT"; then
    news_ask
  fi
  return 0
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

# Makes sure crond starts at boot and is running now, for the /etc/periodic
# folders on OpenRC. Arg: what needs it, for the warning.
ensure_crond() {
  local what="$1"
  if have rc-update && have rc-service; then
    run rc-update add crond default || warn "Could not add crond to the default runlevel. $what need it: rc-update add crond default"
    if ! rc-service crond status >/dev/null 2>&1; then
      run rc-service crond start || warn "Could not start crond. $what need it: rc-service crond start"
    fi
  fi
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
      ensure_crond "Daily backups"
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
# Updates from the admin panel
# ---------------------------------------------------------------------------
#
# The API runs in a container and cannot update the host, so the host
# watches for a request instead. Everything lives in $REXO_RUN_DIR:
#
#   version.json        what is installed, for the API (written here, read-only there)
#   update-status.json  how the last update from the panel went (written by the host)
#   update.log          its output (written by the host)
#   request/            the only folder the API may write to
#   request/update-request  "please update": the API creates it, the host removes it
#
# The request carries nothing the host uses: its content is never read. The
# host runs a plain `rexo update --yes`, the latest version of this server's
# own channel, so a request from the web can never choose what is installed.
# systemd starts `rexo update-from-panel` the moment the file appears (a path
# unit); on Alpine crond looks every 15 minutes, next to the daily backup.

# Text made safe to put between double quotes in JSON: backslashes and quotes
# escaped, line breaks and other control characters removed, at most 400
# characters.
json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/ }"
  s="${s//$'\r'/ }"
  s="${s//$'\t'/ }"
  s="$(printf '%s' "$s" | LC_ALL=C tr -d '\000-\037\177')"
  printf '%s' "${s:0:400}"
}

# A JSON string, or null for an empty value.
json_string_or_null() {
  if [[ -z "$1" ]]; then
    printf 'null'
  else
    printf '"%s"' "$(json_escape "$1")"
  fi
}

now_utc() { date -u '+%Y-%m-%dT%H:%M:%SZ'; }

# Where Alpine's crond looks every 15 minutes.
periodic_frequent_dir() {
  printf '%s' "${REXO_PERIODIC_FREQUENT_DIR:-$(dirname "$REXO_PERIODIC_DIR")/15min}"
}

updater_request_file() { printf '%s/request/update-request' "$REXO_RUN_DIR"; }

# Creates $REXO_RUN_DIR (root's, readable by the api container) and its
# request/ folder (the api container's user only). Safe to repeat; also
# corrects a folder Docker created as root before this existed.
ensure_run_dir() {
  if is_dry; then
    printf '    %s[dry run]%s would create %s and %s/request for update requests from the admin panel\n' "$C_DIM" "$C_RESET" "$REXO_RUN_DIR" "$REXO_RUN_DIR"
    return 0
  fi
  mkdir -p "$REXO_RUN_DIR/request" || return 1
  if is_root; then
    chown 0:0 "$REXO_RUN_DIR" 2>/dev/null || true
    chown "$REXO_API_UID:$REXO_API_GID" "$REXO_RUN_DIR/request" 2>/dev/null || true
  fi
  chmod 755 "$REXO_RUN_DIR" && chmod 700 "$REXO_RUN_DIR/request"
}

render_updater_service() {
  cat <<EOF
# $REXO_UPDATER_MARKER. Written by the Rexo installer; changes are replaced
# on the next install or update. Removed by: rexo uninstall
#
# Started by $REXO_UPDATER_UNIT.path when an owner presses "Update now" in the
# admin panel. It runs exactly one thing: rexo update --yes, the latest
# version of this server's own channel. Nothing in the request is used.
[Unit]
Description=Rexo.email update requested in the admin panel
Wants=docker.service
After=docker.service

[Service]
Type=oneshot
ExecStart=$REXO_TOOLS_DIR/rexo update-from-panel
TimeoutStartSec=2h
EOF
}

render_updater_path() {
  cat <<EOF
# $REXO_UPDATER_MARKER. Written by the Rexo installer; changes are replaced
# on the next install or update. Removed by: rexo uninstall
[Unit]
Description=Watch for an update requested in the Rexo.email admin panel

[Path]
PathExists=$(updater_request_file)
Unit=$REXO_UPDATER_UNIT.service

[Install]
WantedBy=paths.target
EOF
}

render_updater_periodic() {
  cat <<EOF
#!/bin/sh
# $REXO_UPDATER_MARKER. Written by the Rexo installer; changes are replaced
# on the next install or update. Removed by: rexo uninstall
# Run by crond every 15 minutes. Does nothing unless an owner pressed
# "Update now" in the admin panel; then it runs rexo update --yes.
if [ -e "$(updater_request_file)" ] || [ -L "$(updater_request_file)" ]; then
  exec $REXO_TOOLS_DIR/rexo update-from-panel >/dev/null 2>&1
fi
exit 0
EOF
}

# Which watcher this server has: systemd, periodic or none (from the files
# that carry our marker).
installed_updater_kind() {
  if is_schedule_file_marked "$REXO_SYSTEMD_UNIT_DIR/$REXO_UPDATER_UNIT.path" "$REXO_UPDATER_MARKER"; then
    printf 'systemd'
  elif is_schedule_file_marked "$(periodic_frequent_dir)/$REXO_UPDATER_UNIT" "$REXO_UPDATER_MARKER"; then
    printf 'periodic'
  else
    printf 'none'
  fi
}

is_schedule_file_marked() {
  [[ -f "$1" ]] && grep -q "$2" "$1" 2>/dev/null
}

# Writes the watcher for this system. Sets UPDATER_WHERE, or returns 2 when
# the system has no way to run it.
UPDATER_WHERE=""
install_updater() {
  local kind unit_dir="$REXO_SYSTEMD_UNIT_DIR" dir
  kind="$(backup_schedule_kind)"
  UPDATER_WHERE=""
  ensure_run_dir || return 1
  case "$kind" in
    systemd)
      if ! is_dry; then mkdir -p "$unit_dir" || return 1; fi
      render_updater_service | write_file "$unit_dir/$REXO_UPDATER_UNIT.service" 644 || return 1
      render_updater_path | write_file "$unit_dir/$REXO_UPDATER_UNIT.path" 644 || return 1
      run systemctl daemon-reload || return 1
      run systemctl enable --now "$REXO_UPDATER_UNIT.path" || return 1
      UPDATER_WHERE="systemd path unit $REXO_UPDATER_UNIT.path; output: $REXO_RUN_DIR/update.log"
      ;;
    periodic)
      dir="$(periodic_frequent_dir)"
      if ! is_dry; then mkdir -p "$dir" || return 1; fi
      render_updater_periodic | write_file "$dir/$REXO_UPDATER_UNIT" 755 || return 1
      ensure_crond "Updates from the admin panel"
      UPDATER_WHERE="$dir/$REXO_UPDATER_UNIT, run by crond every 15 minutes; output: $REXO_RUN_DIR/update.log"
      ;;
    *)
      return 2
      ;;
  esac
  log_line "updates from the admin panel on ($kind)"
  return 0
}

# Removes the watcher, whichever kind was set up. Only files that carry our
# marker are touched.
remove_updater() {
  local unit_dir="$REXO_SYSTEMD_UNIT_DIR" dir removed=0
  dir="$(periodic_frequent_dir)"
  if is_schedule_file_marked "$unit_dir/$REXO_UPDATER_UNIT.path" "$REXO_UPDATER_MARKER" ||
    is_schedule_file_marked "$unit_dir/$REXO_UPDATER_UNIT.service" "$REXO_UPDATER_MARKER"; then
    if have systemctl; then
      run systemctl disable --now "$REXO_UPDATER_UNIT.path" || true
    fi
    if is_schedule_file_marked "$unit_dir/$REXO_UPDATER_UNIT.path" "$REXO_UPDATER_MARKER"; then run rm -f "${unit_dir:?}/${REXO_UPDATER_UNIT:?}.path"; fi
    if is_schedule_file_marked "$unit_dir/$REXO_UPDATER_UNIT.service" "$REXO_UPDATER_MARKER"; then run rm -f "${unit_dir:?}/${REXO_UPDATER_UNIT:?}.service"; fi
    if have systemctl; then
      run systemctl daemon-reload || true
    fi
    removed=1
  fi
  if is_schedule_file_marked "$dir/$REXO_UPDATER_UNIT" "$REXO_UPDATER_MARKER"; then
    run rm -f "${dir:?}/${REXO_UPDATER_UNIT:?}"
    removed=1
  fi
  if [[ "$removed" == "1" ]]; then log_line "updates from the admin panel removed"; fi
  return 0
}

# GitHub's owner/name for REXO_REPO_URL, or nothing for another host.
repo_slug() {
  local slug="${REXO_REPO_URL#https://github.com/}"
  slug="${slug%/}"
  slug="${slug%.git}"
  if [[ "$slug" != "$REXO_REPO_URL" && "$slug" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
    printf '%s' "$slug"
  fi
}

# ---------------------------------------------------------------------------
# install-report.json: what is left to do, for the admin's first-time setup
# ---------------------------------------------------------------------------
#
# Written after every install, re-run and rexo update to
# $REXO_RUN_DIR/install-report.json (mode 644, root, atomically), which the
# api container sees read-only. The admin's setup page shows it instead of
# the long list the installer used to print. Only checks that actually ran
# are included, with the same wording as the checks themselves. Never any
# secret: the whole file is passed through redact as well.
#
# {"version": 1, "generatedAt", "rexoVersion", "hostname", "ipv4", "ipv6",
#  "checks": [{"id", "status": "ok|warn|fail|unknown", "title", "detail",
#  "fix", ...extra fields for reverse_dns and firewall}]}

REXO_REPORT_FILE_NAME="install-report.json"

# A JSON string, always (empty text gives "").
json_str() {
  printf '"%s"' "$(json_escape "$1")"
}

report_status() {
  case "$1" in
    ok) printf 'ok' ;;
    warn | known) printf 'warn' ;;
    block) printf 'fail' ;;
    *) printf 'unknown' ;;
  esac
}

# One check object from the first finding with this key, or nothing when
# that check did not run. Args: id, detail, extra JSON members (",...").
report_from_finding() {
  local id="$1" detail="${2:-}" extra="${3:-}" i=0 n="${#FIND_LEVEL[@]}"
  while [[ "$i" -lt "$n" ]]; do
    if [[ "${FIND_KEY[$i]:-}" == "$id" ]]; then
      printf '{"id": "%s", "status": "%s", "title": %s, "detail": %s, "fix": %s%s}' \
        "$id" "$(report_status "${FIND_LEVEL[$i]}")" "$(json_str "${FIND_TITLE[$i]}")" \
        "$(json_str "$detail")" "$(json_str "${FIND_FIX[$i]}")" "$extra"
      return 0
    fi
    i=$((i + 1))
  done
  return 1
}

# The firewall check: which host firewall is active and the commands that
# open Rexo's ports in it. Rexo never runs them itself.
report_firewall() {
  local fws fw cmds="" line ports="" p first=1 title fix status
  for p in $REXO_PORTS; do ports="$ports${ports:+,}$p"; done
  fws="$(detect_firewalls)"
  if [[ -z "$fws" ]]; then
    status="ok"
    title="No active host firewall was found. Rexo did not change any firewall settings."
    fix="If your provider has its own firewall or security group, open TCP ${REXO_PORTS// /, } there too."
  else
    status="warn"
    title="A host firewall is active ($(printf '%s' "$fws" | tr '\n' ' ' | sed 's/ $//')). Rexo does not change firewall rules."
    fix="Run these yourself to let mail and web traffic in. If your provider has its own firewall or security group, open TCP ${REXO_PORTS// /, } there too."
    for fw in $fws; do
      while IFS= read -r line; do
        [[ -n "$line" ]] || continue
        if [[ "$first" == "1" ]]; then first=0; else cmds="$cmds, "; fi
        cmds="$cmds$(json_str "$line")"
      done < <(firewall_commands "$fw")
    done
  fi
  printf '{"id": "firewall", "status": "%s", "title": %s, "detail": %s, "fix": %s, "ports": [%s], "commands": [%s]}' \
    "$status" "$(json_str "$title")" "$(json_str "Rexo needs TCP ports ${REXO_PORTS// /, } open to the internet.")" \
    "$(json_str "$fix")" "$ports" "$cmds"
}

# Every check object, one per line.
report_checks() {
  local detail
  detail=""
  if [[ -n "$PUBLIC_IPV4" ]]; then detail="This server's public IPv4 address is $PUBLIC_IPV4."; fi
  if report_from_finding dns_a "$detail"; then printf '\n'; fi
  if ! report_from_finding dns_aaaa ""; then
    if [[ "$DNS_AAAA_CHECKED" == "1" && -z "$DNS_AAAA_FOUND" ]]; then
      printf '{"id": "dns_aaaa", "status": "ok", "title": %s, "detail": %s, "fix": ""}' \
        "$(json_str "$HOSTNAME_FQDN has no AAAA (IPv6) record.")" \
        "$(json_str "This release uses IPv4 for mail, so no AAAA record is wanted yet.")"
      printf '\n'
    fi
  else
    printf '\n'
  fi
  if report_from_finding reverse_dns "Reverse DNS (PTR) is set at your server provider, not in your DNS zone." \
    ", \"current\": $(if [[ -n "$PTR_CURRENT" ]]; then json_str "$PTR_CURRENT"; else printf 'null'; fi), \"expected\": $(json_str "$HOSTNAME_FQDN")"; then
    printf '\n'
  fi
  if report_from_finding port25_out "Port 25 out is how this server delivers mail to other providers."; then printf '\n'; fi
  report_firewall
  printf '\n'
  if report_from_finding time_sync ""; then printf '\n'; fi
  if report_from_finding memory ""; then printf '\n'; fi
}

render_install_report() {
  local line first=1
  printf '{\n'
  printf '  "version": 1,\n'
  printf '  "generatedAt": "%s",\n' "$(now_utc)"
  printf '  "rexoVersion": %s,\n' "$(json_string_or_null "$SOURCE_VERSION")"
  printf '  "hostname": %s,\n' "$(json_string_or_null "$HOSTNAME_FQDN")"
  printf '  "ipv4": %s,\n' "$(json_string_or_null "$PUBLIC_IPV4")"
  printf '  "ipv6": %s,\n' "$(json_string_or_null "$PUBLIC_IPV6")"
  printf '  "checks": ['
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    if [[ "$first" == "1" ]]; then
      printf '\n    %s' "$line"
      first=0
    else
      printf ',\n    %s' "$line"
    fi
  done < <(report_checks)
  if [[ "$first" == "0" ]]; then printf '\n  '; fi
  printf ']\n}\n'
}

# For rexo update: runs the checks the report needs (no install-only ones).
collect_report_checks() {
  FIND_LEVEL=()
  FIND_TITLE=()
  FIND_FIX=()
  FIND_KEY=()
  if [[ "$PUBLIC_IPS_DONE" != "1" ]]; then detect_public_ips; fi
  check_memory
  check_time_sync
  if [[ -n "$HOSTNAME_FQDN" ]]; then
    check_hostname_dns
    check_reverse_dns
  fi
  check_outbound_25
}

# Writes the report. Never stops an install: a failure is a warning.
write_install_report() {
  local file="$REXO_RUN_DIR/$REXO_REPORT_FILE_NAME"
  if is_dry; then
    dry_note "would write $file (what is left to do, for the admin's setup page)"
    return 0
  fi
  if [[ ! -d "$REXO_RUN_DIR" ]]; then ensure_run_dir || true; fi
  # redact: belt and braces, no secret can end up in a file the API reads.
  if render_install_report | redact | write_file "$file" 644; then
    log_line "wrote $file"
  else
    warn "Could not write $file; the admin's setup page will not list what is left to do. rexo doctor shows it."
  fi
  return 0
}

# Writes $REXO_RUN_DIR/version.json from the state file: what the API shows as
# installed and compares with the latest version. No secrets, no hostname.
write_version_file() {
  local version commit ref source verified signed=false updater
  if is_dry; then
    printf '    %s[dry run]%s would write %s/version.json\n' "$C_DIM" "$C_RESET" "$REXO_RUN_DIR"
    return 0
  fi
  [[ -d "$REXO_RUN_DIR" ]] || ensure_run_dir || return 1
  # "1.2.3" and the full commit, also from the state file of an older install.
  normalize_version "$(env_get "$REXO_STATE_FILE" version)" "$(env_get "$REXO_STATE_FILE" commit)"
  version="$NORM_VERSION"
  commit="$NORM_COMMIT"
  ref="$(env_get "$REXO_STATE_FILE" ref)"
  source="$(env_get "$REXO_STATE_FILE" source)"
  verified="$(env_get "$REXO_STATE_FILE" verified)"
  if [[ "$verified" == "1" ]]; then signed=true; fi
  updater="$(installed_updater_kind)"
  {
    printf '{\n'
    printf '  "version": %s,\n' "$(json_string_or_null "$version")"
    printf '  "commit": %s,\n' "$(json_string_or_null "$commit")"
    printf '  "ref": %s,\n' "$(json_string_or_null "$ref")"
    printf '  "source": %s,\n' "$(json_string_or_null "$source")"
    printf '  "signed": %s,\n' "$signed"
    printf '  "branch": "%s",\n' "$(json_escape "$REXO_DEFAULT_REF")"
    printf '  "repository": %s,\n' "$(json_string_or_null "$(repo_slug)")"
    printf '  "updater": "%s",\n' "$updater"
    printf '  "writtenAt": "%s"\n' "$(now_utc)"
    printf '}\n'
  } | write_file "$REXO_RUN_DIR/version.json" 644
}

# Sets up (or refreshes) the watcher and writes version.json. Never fails
# the install or update: without it, updates still work with `rexo update`.
apply_updater() {
  local rc=0
  install_updater || rc=$?
  case "$rc" in
    0) ok "Updates from the admin panel are on ($UPDATER_WHERE)" ;;
    2) info "Updates from the admin panel need systemd or Alpine's periodic jobs, so they are off here. Update with: sudo rexo update" ;;
    *) warn "Updates from the admin panel could not be set up. Update with: sudo rexo update" ;;
  esac
  write_version_file || warn "Could not write $REXO_RUN_DIR/version.json; the admin panel will not know which version is installed."
  return 0
}

# Writes $REXO_RUN_DIR/update-status.json. Args: state (running, succeeded,
# failed or rolled-back), from version, to version, started, finished, message.
write_update_status() {
  local state="$1" from="$2" to="$3" started="$4" finished="$5" message="$6"
  {
    printf '{\n'
    printf '  "state": "%s",\n' "$(json_escape "$state")"
    printf '  "from": %s,\n' "$(json_string_or_null "$from")"
    printf '  "to": %s,\n' "$(json_string_or_null "$to")"
    printf '  "startedAt": %s,\n' "$(json_string_or_null "$started")"
    printf '  "finishedAt": %s,\n' "$(json_string_or_null "$finished")"
    printf '  "message": %s\n' "$(json_string_or_null "$message")"
    printf '}\n'
  } | write_file "$REXO_RUN_DIR/update-status.json" 644
}

# One update from the panel at a time. Same idea as acquire_lock, but its own
# lock: the `rexo update` it starts takes the main one.
UPDATER_LOCK_HELD=0
updater_lock_take() {
  local dir="$REXO_RUN_DIR/update.lock" pid=""
  if ! mkdir "$dir" 2>/dev/null; then
    pid="$(cat "$dir/pid" 2>/dev/null || true)"
    if [[ -z "$pid" ]]; then
      sleep 1
      pid="$(cat "$dir/pid" 2>/dev/null || true)"
    fi
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      return 1
    fi
    rm -rf "$dir"
    mkdir "$dir" 2>/dev/null || return 1
  fi
  printf '%s\n' "$$" >"$dir/pid"
  UPDATER_LOCK_HELD=1
}

updater_lock_release() {
  if [[ "$UPDATER_LOCK_HELD" == "1" ]]; then
    rm -rf "$REXO_RUN_DIR/update.lock"
    UPDATER_LOCK_HELD=0
  fi
}

# For `rexo update-from-panel`: how this update ended, written to the file it
# names in REXO_UPDATE_RESULT_FILE. Args: state, version, one sentence.
update_result() {
  [[ -n "${REXO_UPDATE_RESULT_FILE:-}" ]] || return 0
  printf 'state=%s\nversion=%s\nmessage=%s\n' "$1" "$2" "$3" >"$REXO_UPDATE_RESULT_FILE" 2>/dev/null || true
}

# ---------------------------------------------------------------------------
# Compose and health
# ---------------------------------------------------------------------------

compose() {
  # multi-ip: plus the generated override when the owner applied several addresses.
  compose_files
  docker compose --project-name "$REXO_PROJECT" --env-file "$REXO_ENV_FILE" "${COMPOSE_FILES[@]}" "$@"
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
  # multi-ip: an override naming an address the host lost is set aside first.
  network_check_override
  compose_files
  local -a args=(docker compose --project-name "$REXO_PROJECT" --env-file "$REXO_ENV_FILE" "${COMPOSE_FILES[@]}")
  if antivirus_enabled || [[ "$ANTIVIRUS_VALUE" == "1" ]]; then
    args+=(--profile antivirus)
  fi
  args+=(up -d "$@")
  compose_task "Building and starting Rexo" "${args[@]}"
}

# The sub-step a running `docker compose up --build` is on, from its output:
# "building webmail", "pulling postgres", "starting api".
COMPOSE_PROGRESS_FILE=""
compose_progress() {
  [[ -n "$COMPOSE_PROGRESS_FILE" && -f "$COMPOSE_PROGRESS_FILE" ]] || return 0
  tail -n 80 "$COMPOSE_PROGRESS_FILE" 2>/dev/null | awk '
    /^#[0-9]+ \[/ { s = $2; sub(/^\[/, "", s); sub(/\]$/, "", s); if (s != "internal" && s !~ /^[0-9]/) last = "building " s; next }
    /^ *[A-Za-z0-9_.-]+ +(Pulling|Pulled|Waiting|Downloading|Extracting|Pull complete)/ { last = "pulling " $1; next }
    /Container [^ ]+ +(Creating|Created|Starting|Started|Recreate|Recreated)/ { c = $2; sub(/^[a-z0-9]+[-_]/, "", c); sub(/[-_][0-9]+$/, "", c); last = "starting " c; next }
    END { if (last != "") print last }'
}

# True when a build failed because the server ran out of memory.
looks_like_out_of_memory() {
  printf '%s\n' "$1" | grep -Eq 'signal: killed|exit code: 137|code 137|cannot allocate memory|[Oo]ut of memory|heap out of memory|ENOMEM|(^|[^A-Za-z])Killed$'
}

# Runs a long docker compose command quietly: its output goes to the log, a
# terminal shows a spinner with the current sub-step and the time so far,
# and other output says "still working" once a minute. Downloads that fail
# for network reasons are tried again. On failure: the last lines, and what
# a memory shortage means. Args: label, command...
compose_task() {
  local label="$1" out rc=0 pid delay last_note attempt=1 start
  local -a delays
  shift
  log_line "+ $(quote_cmd "$@")"
  if is_dry; then
    printf '    %s[dry run]%s would run: %s\n' "$C_DIM" "$C_RESET" "$(quote_cmd "$@" | redact)"
    return 0
  fi
  # shellcheck disable=SC2206  # a list of numbers
  delays=($REXO_RETRY_DELAYS)
  out="$(mktemp "${TMPDIR:-/tmp}/rexo-compose.XXXXXX")" || return 1
  remember_cleanup "$out"
  COMPOSE_PROGRESS_FILE="$out"
  start="$SECONDS"
  while :; do
    rc=0
    : >"$out"
    spinner_start "$label" compose_progress
    last_note="$SECONDS"
    BUILDKIT_PROGRESS=plain "$@" >"$out" 2>&1 &
    pid=$!
    # A job started with & ignores Ctrl+C; on_interrupt stops it by this id.
    TASK_PID="$pid"
    while kill -0 "$pid" 2>/dev/null; do
      if [[ "$UI_ANIM" != "1" && $((SECONDS - last_note)) -ge 60 ]]; then
        info "Still working: $(compose_progress || true) ($(elapsed_since "$start"))"
        last_note="$SECONDS"
      fi
      sleep 0.5 2>/dev/null || sleep 1
    done
    wait "$pid" || rc=$?
    TASK_PID=""
    spinner_stop
    log_stream <"$out"
    if [[ "$rc" -eq 0 ]]; then
      ok "$label: done ($(elapsed_since "$start"))"
      break
    fi
    RUN_OUTPUT="$(cat "$out")"
    if [[ "$attempt" -le "${#delays[@]}" ]] && looks_like_network_trouble "$RUN_OUTPUT" && ! looks_like_out_of_memory "$RUN_OUTPUT"; then
      delay="${delays[$((attempt - 1))]}"
      warn "A download failed (network trouble). Trying again in ${delay}s."
      log_line "compose failed with status $rc; network trouble, retrying"
      sleep "$delay"
      attempt=$((attempt + 1))
      continue
    fi
    break
  done
  COMPOSE_PROGRESS_FILE=""
  if [[ "$rc" -ne 0 ]]; then
    log_line "command failed with status $rc"
    show_failed_output "$RUN_OUTPUT"
    if looks_like_out_of_memory "$RUN_OUTPUT"; then
      err "The build ran out of memory: this server has $(mem_total_mb) MB and $(swap_total_mb) MB of swap."
      if [[ "$(swap_total_mb)" -eq 0 ]]; then
        info "Add swap, then run the installer again. To add 2 GB of swap:"
        info "  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile"
        info "(or run the installer again with --swap, which also keeps it after a restart)."
      else
        info "Stop other programs that use memory, add more swap, or move to a server with more memory, then run the installer again."
      fi
    elif looks_like_network_trouble "$RUN_OUTPUT"; then
      err "Downloading the images kept failing (network trouble, tried ${attempt} times)."
      info "Check that this server can reach Docker Hub (curl -sSI https://registry-1.docker.io/v2/), then run the installer again."
    fi
  fi
  rm -f "$out"
  return "$rc"
}

# Free disk space is checked again just before the images are built: the
# packages and Docker may have used up what the first check saw.
REXO_BUILD_MIN_MB="${REXO_BUILD_MIN_MB:-5000}"
check_disk_before_build() {
  local root mb
  if is_dry; then return 0; fi
  root="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
  root="${root:-/var/lib/docker}"
  mb="$(free_mb "$root")"
  mb="${mb:-0}"
  if [[ "$mb" -lt "$REXO_BUILD_MIN_MB" ]]; then
    die "Only $mb MB of disk space is left for Docker ($root); building Rexo's images needs about $((REXO_BUILD_MIN_MB / 1000)) GB. Free up space (df -h shows where it went; docker builder prune -af removes old build cache)."
  fi
  log_line "disk before build: $mb MB free for $root"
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
  local timeout="${1:-$REXO_HEALTH_TIMEOUT}" start now verdict state last_note=0 bad_streak=0 shown="$SECONDS" poll=5
  HEALTH_FAILED=""
  HEALTH_BOARD_ROWS=0
  if [[ "$UI_ANIM" == "1" ]]; then poll=2; fi
  start="$(date +%s)"
  while :; do
    verdict="$(health_lines | evaluate_health || true)"
    verdict="${verdict:-empty}"
    state="${verdict%% *}"
    now="$(date +%s)"
    case "$state" in
      ok)
        if [[ "$UI_ANIM" == "1" ]]; then draw_health_board "$shown"; fi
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
    if [[ "$UI_ANIM" == "1" ]]; then
      draw_health_board "$shown"
    elif [[ $((now - last_note)) -ge 30 ]]; then
      if [[ "$state" == "wait" ]]; then info "Still starting: ${verdict#wait }"; fi
      last_note="$now"
    fi
    sleep "${REXO_HEALTH_POLL:-$poll}"
  done
}

# On a terminal: every service with a mark that ticks over to healthy, three
# to a row, redrawn in place. HEALTH_BOARD_ROWS is how many rows were drawn.
HEALTH_BOARD_ROWS=0
draw_health_board() {
  local start="$1" lines svc status health code mark col=0 row="" rows=0 ready=0 total=0
  lines="$(health_lines | sort || true)"
  if [[ "$HEALTH_BOARD_ROWS" -gt 0 ]]; then printf '\033[%dA' "$HEALTH_BOARD_ROWS"; fi
  while read -r svc status health code; do
    [[ -n "$svc" ]] || continue
    total=$((total + 1))
    if [[ "$status" == "running" && ("$health" == "healthy" || "$health" == "none") ]] || [[ "$status" == "exited" && "$code" == "0" ]]; then
      mark="$C_GREEN$S_OK$C_RESET"
      ready=$((ready + 1))
    elif [[ "$status" == "dead" || ("$status" == "exited" && "$code" != "0") ]]; then
      mark="$C_MAGENTA$S_BAD$C_RESET"
    else
      mark="$C_DIM$S_DOT$C_RESET"
    fi
    row="$row$(printf '%s %-20s' "$mark" "$svc")"
    col=$((col + 1))
    if [[ "$col" -eq 3 ]]; then
      printf '\r\033[2K    %s\n' "$row"
      rows=$((rows + 1))
      row=""
      col=0
    fi
  done <<<"$lines"
  if [[ -n "$row" ]]; then
    printf '\r\033[2K    %s\n' "$row"
    rows=$((rows + 1))
  fi
  printf '\r\033[2K  %s%d of %d ready%s %s%s%s\n' "$C_BOLD" "$ready" "$total" "$C_RESET" "$C_DIM" "$(elapsed_since "$start")" "$C_RESET"
  HEALTH_BOARD_ROWS=$((rows + 1))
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
    normalize_version "$(env_get "$REXO_ENV_FILE" REXO_VERSION)" "$(env_get "$REXO_ENV_FILE" REXO_COMMIT)"
    PREVIOUS_VERSION="$NORM_VERSION"
    PREVIOUS_COMMIT="$NORM_COMMIT"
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
    say "  What is this server's full name? It is the address people use for webmail"
    say "  and mail apps, for example mail.example.org. It must point to this server"
    say "  in DNS."
    while :; do
      answer="$(ask "Hostname" "$suggestion")" || die_no_answers
      answer="$(lower "$answer")"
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
  ok "Hostname: $HOSTNAME_FQDN"
  # Straight away, before anything else is asked: does it point here?
  check_hostname_now

  # Certificate contact address: optional.
  if [[ "$OPT_EMAIL_SET" == "1" ]]; then
    ACME_EMAIL_VALUE="$(trim "$OPT_EMAIL")"
  elif [[ -n "$existing_email" || "$INSTALL_MODE" == "rerun" ]]; then
    ACME_EMAIL_VALUE="$existing_email"
  elif [[ "$OPT_YES" != "1" ]] && tty_available; then
    say ""
    say "  An email address for certificate notices from Let's Encrypt"
    say "  (optional, press Enter to skip)."
    ACME_EMAIL_VALUE="$(ask "Email" "")" || die_no_answers
  fi
  if [[ -n "$ACME_EMAIL_VALUE" ]] && ! validate_email "$ACME_EMAIL_VALUE"; then
    die "\"$ACME_EMAIL_VALUE\" does not look like an email address. Use --email name@example.org, or leave it out."
  fi

  # Release news: only from --news-email or the config file here; the
  # question comes after a successful install.
  OPT_NEWS_EMAIL="$(trim "$OPT_NEWS_EMAIL")"
  if [[ -n "$OPT_NEWS_EMAIL" ]] && ! valid_news_email "$OPT_NEWS_EMAIL"; then
    die "\"$OPT_NEWS_EMAIL\" does not look like an email address. Use --news-email name@example.org, or leave it out."
  fi

  # Antivirus: option, then the existing install, otherwise off.
  if [[ -n "$OPT_ANTIVIRUS" ]]; then
    ANTIVIRUS_VALUE="$OPT_ANTIVIRUS"
  elif [[ "$existing_av" == "1" ]]; then
    ANTIVIRUS_VALUE="1"
  else
    ANTIVIRUS_VALUE="0"
  fi

  resolve_campaigns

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

# Newsletters and marketing email (the campaigns part of Rexo). The answer is
# saved in .env as REXO_CAMPAIGNS and only gives the admin panel's switch
# its first value: once Rexo has started, the owner's switch (Server
# settings) is what counts, and neither a re-run nor `rexo update` changes it.
#   re-run: the saved answer, or 1 for a server installed before the question
#           (it keeps what it had); never asked again; an option is not applied.
#   new:    the option, then No with --yes or without a terminal, else asked.
resolve_campaigns() {
  local existing
  existing="$(env_get "$REXO_ENV_FILE" REXO_CAMPAIGNS)"
  if [[ "$INSTALL_MODE" == "rerun" ]]; then
    if [[ "$existing" == "0" ]]; then CAMPAIGNS_VALUE="0"; else CAMPAIGNS_VALUE="1"; fi
    if [[ -n "$OPT_CAMPAIGNS" ]]; then
      info "Rexo is already installed here, so --campaigns and --no-campaigns change nothing. Newsletters and marketing email are turned on or off in the admin panel, under Server settings."
    fi
    return 0
  fi
  if [[ -n "$OPT_CAMPAIGNS" ]]; then
    CAMPAIGNS_VALUE="$OPT_CAMPAIGNS"
  elif [[ "$OPT_YES" == "1" ]] || ! tty_available; then
    CAMPAIGNS_VALUE="0"
  else
    say ""
    say "  Rexo can also send newsletters and marketing email: lists, campaigns and"
    say "  automated workflows, from sending subdomains of your own. Everyday mail"
    say "  does not need it. The owner can change this later in the admin panel."
    if confirm "Will you send newsletters or marketing email from this server?" n; then
      CAMPAIGNS_VALUE="1"
    else
      CAMPAIGNS_VALUE="0"
    fi
  fi
  if [[ "$CAMPAIGNS_VALUE" == "1" ]]; then
    ok "Newsletters and marketing email: on"
  else
    ok "Newsletters and marketing email: off"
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

# The plan before "Go ahead?", in a box: what this server is, what gets
# installed, the ports, where things live and what is left alone.
print_plan() {
  local missing plan b ip
  local -a l=()
  b="-"
  if [[ "$UI_UTF8" == "1" ]]; then b="•"; fi
  missing="$(missing_base_packages)"
  ip=""
  if [[ -n "$PUBLIC_IPV4" ]]; then ip=", $PUBLIC_IPV4"; fi
  l+=("Server      $OS_PRETTY, $OS_ARCH$ip")
  l+=("Hostname    $HOSTNAME_FQDN")
  if [[ "$INSTALL_MODE" == "rerun" ]]; then
    l+=("Mode        Rexo is already installed here: this run repairs or updates it. Existing passwords, keys, mail and settings are kept.")
  else
    l+=("Mode        New install")
  fi
  l+=("" "What will be installed")
  if [[ -n "$missing" ]]; then
    l+=("  $b Packages: $missing (with $PKG_MGR)")
  fi
  if [[ "$SWAP_PLANNED" == "1" ]]; then
    l+=("  $b A 2 GB swap file at $REXO_SWAPFILE, kept after a restart")
  fi
  if [[ "$TIMESYNC_PLANNED" == "1" ]]; then
    l+=("  $b Automatic time sync turned on (timedatectl set-ntp true)")
  fi
  if have docker; then
    l+=("  $b Docker: already installed, left as it is")
    if ! compose_v2_available; then l+=("  $b Docker Compose plugin (missing)"); fi
  else
    plan="$(effective_docker_plan)"
    l+=("  $b Docker Engine and the Compose plugin, from $(describe_docker_plan "$plan")")
  fi
  case "$SOURCE_MODE" in
    local) l+=("  $b Rexo source copied from this checkout: $SOURCE_LOCAL_DIR") ;;
    release) l+=("  $b Rexo $SOURCE_REF, the signed release (checked before it is unpacked)") ;;
    *) l+=("  $b Rexo source, version \"$SOURCE_REF\", from $REXO_REPO_URL (not a signed release: not verified)") ;;
  esac
  if [[ "$ANTIVIRUS_VALUE" == "1" ]]; then
    l+=("  $b Rexo's containers, built on this server (the first build takes a while): PostgreSQL, Redis, API, admin panel, webmail, Postfix, Dovecot, Rspamd, Caddy, Radicale, backups, and ClamAV virus scanning")
  else
    l+=("  $b Rexo's containers, built on this server (the first build takes a while): PostgreSQL, Redis, API, admin panel, webmail, Postfix, Dovecot, Rspamd, Caddy, Radicale, backups")
  fi
  l+=("  $b The rexo command at $REXO_BIN_PATH")
  # On a re-run the admin panel's switch decides, so there is nothing to plan.
  if [[ "$INSTALL_MODE" != "rerun" ]]; then
    if [[ "$CAMPAIGNS_VALUE" == "1" ]]; then
      l+=("  $b Newsletters and marketing email turned on (the owner can turn them off in the admin panel, Server settings)")
    else
      l+=("  $b Newsletters and marketing email left off (the owner can turn them on in the admin panel, Server settings)")
    fi
  fi
  if [[ "$SCHEDULED_BACKUPS_VALUE" == "1" ]]; then
    case "$(backup_schedule_kind)" in
      systemd) l+=("  $b A daily backup around $REXO_BACKUP_TIME (systemd timer), keeping the newest $BACKUP_KEEP_VALUE") ;;
      periodic) l+=("  $b A daily backup with the other daily jobs ($REXO_PERIODIC_DIR), keeping the newest $BACKUP_KEEP_VALUE") ;;
      *) l+=("  $b No daily backup: this system has neither systemd nor Alpine's daily job folder") ;;
    esac
    l+=("    (turn it off with --no-scheduled-backups)")
  else
    l+=("  $b No daily backup (turned off; turn on with --scheduled-backups)")
  fi
  case "$(backup_schedule_kind)" in
    systemd) l+=("  $b Updates from the admin panel: a systemd path unit ($REXO_UPDATER_UNIT.path) that runs rexo update when the owner presses Update now, nothing else") ;;
    periodic) l+=("  $b Updates from the admin panel: a job in $(periodic_frequent_dir) that runs rexo update when the owner presses Update now, nothing else") ;;
    *) l+=("  $b No updates from the admin panel: this system has neither systemd nor Alpine's periodic jobs") ;;
  esac
  l+=("")
  l+=("Ports       25 (mail between servers), 465 and 587 (sending from apps), 993 (IMAP), 4190 (filter rules), 80 and 443 (web, certificates)")
  l+=("Files       $REXO_HOME (install), $REXO_ENV_FILE (passwords, root only), $REXO_BACKUP_DIR, $REXO_RUN_DIR, Docker volumes named rexo_*")
  l+=("Log         $REXO_LOG_FILE (secrets removed)")
  l+=("Untouched   Firewall rules, other packages, other containers, and anything this installer did not create")
  if [[ -n "$OPT_NEWS_EMAIL" ]]; then
    # On screen only: the address is kept out of the log.
    l+=($'\002'"News        $OPT_NEWS_EMAIL is signed up for release news and security alerts")
    log_line "    the --news-email address is signed up for release news and security alerts"
  elif [[ "$OPT_YES" == "1" ]] || ! tty_available; then
    l+=("News        Not asked (no one to ask); only --news-email signs up")
  elif valid_news_email "$(trim "${ACME_EMAIL_VALUE:-}")"; then
    l+=("News        Asked once at the end; Enter means yes for your certificate address")
  else
    l+=("News        Asked once at the end; Enter skips")
  fi
  say ""
  ui_box "The plan" "${l[@]}"
}

readiness_line() {
  local state="$1" good="$2" bad="$3" unknown="$4"
  case "$state" in
    ok)
      status_line "$S_OK" "$C_GREEN" "" "$good"
      log_line "  [done] $good"
      ;;
    unknown)
      status_line "$S_ASK" "$C_YELLOW" "" "$unknown"
      log_line "  [check] $unknown"
      ;;
    *)
      status_line "$S_TODO" "$C_BLUE" "" "$bad"
      log_line "  [to do] $bad"
      ;;
  esac
}

# A bold heading inside the closing summary.
heading() {
  spinner_clear
  printf '\n  %s%s%s\n' "$C_BOLD" "$*" "$C_RESET"
  log_line "$*"
}

# The full closing summary, written to the log only (the setup token in it is
# redacted there, as everywhere in the log).
log_summary() {
  print_summary >/dev/null 2>&1 || true
}

# The very last lines of a successful install: the one-time setup link, so
# it is on screen without scrolling. When the hostname does not point here
# yet, one line above it says when the link will open.
print_setup_link() {
  local token link status=""
  token="$(env_get "$REXO_ENV_FILE" REXO_BOOTSTRAP_TOKEN)"
  link="https://$HOSTNAME_FQDN/admin/setup?token=$token"
  say ""
  # On a re-run or an update the owner account usually exists already, and
  # the setup link no longer works: point to the sign-in page instead.
  if have curl; then
    status="$(curl -ksS --max-time 8 --resolve "$HOSTNAME_FQDN:443:127.0.0.1" "https://$HOSTNAME_FQDN/api/v1/setup/status" 2>/dev/null || true)"
  fi
  if grep -E '"needsSetup"[[:space:]]*:[[:space:]]*false' <<<"$status" >/dev/null; then
    say "  Setup is already finished. Sign in at:"
    printf '  %s%s%s\n' "$C_BOLD$C_BLUE" "https://$HOSTNAME_FQDN/admin" "$C_RESET"
    log_line "  https://$HOSTNAME_FQDN/admin"
    return 0
  fi
  case "$READY_DNS" in
    missing | wrong) say "  It opens once $HOSTNAME_FQDN points to ${PUBLIC_IPV4:-this server}." ;;
  esac
  say "  Create your owner account (this link works once):"
  # In full on the screen; log_line redacts the token in the log.
  printf '  %s%s%s\n' "$C_BOLD$C_BLUE" "$link" "$C_RESET"
  log_line "  $link"
  say "  Lost it? Run: sudo rexo setup-link"
}

print_summary() {
  local token ip link
  token="$(env_get "$REXO_ENV_FILE" REXO_BOOTSTRAP_TOKEN)"
  ip="${PUBLIC_IPV4:-<the public IP of this server>}"
  link="https://$HOSTNAME_FQDN/admin/setup?token=$token"
  say ""
  ui_box "Rexo is installed" \
    "Installed is not the same as ready to send mail. The software is" \
    "running; the next steps below are what makes mail actually flow." \
    "" \
    "Webmail       https://$HOSTNAME_FQDN/   (once mailboxes exist)" \
    "Admin panel   https://$HOSTNAME_FQDN/admin"
  heading "Open the one-time setup link and create the owner account:"
  say ""
  # On the terminal in full; the log gets it with the token redacted
  # (log_line removes every secret from .env, the bootstrap token too).
  spinner_clear
  printf '    %s%s%s\n' "$C_BOLD$C_BLUE" "$link" "$C_RESET"
  log_line "    $link"
  say ""
  info "Keep this link private. It works once. Show it again with: rexo setup-link"
  if [[ "$READY_DNS" != "ok" ]]; then
    warn "It will not open until $HOSTNAME_FQDN points to $ip and the certificate is issued (a few minutes after the DNS record is in place)."
  fi

  heading "Next steps"
  say ""
  say "  1. DNS records to add"
  say ""
  say "$(printf '     %-5s %-28s %s' Type Name Value)"
  say "$(printf '     %-5s %-28s %s' A "$HOSTNAME_FQDN" "$ip")"
  say "$(printf '     %-5s %-28s %s' MX "<each mail domain>" "$HOSTNAME_FQDN   (priority 10)")"
  say ""
  say "     For every mail domain you add, the admin panel shows the exact MX, SPF,"
  say "     DKIM and DMARC records to copy, and checks them for you."
  if [[ -n "$PUBLIC_IPV6" ]]; then
    say "     This server also has a public IPv6 address ($PUBLIC_IPV6), but this release"
    say "     uses IPv4 for mail. Do not add an AAAA record for $HOSTNAME_FQDN yet."
  fi
  say ""
  say "  2. Reverse DNS, set at your server provider (not in your DNS zone)"
  say ""
  say "$(printf '     %-5s %-28s %s' PTR "$ip" "$HOSTNAME_FQDN")"
  say ""
  say "  3. Firewall"
  print_firewall_advice nohead
  say ""
  say "  4. Outbound port 25"
  say ""
  case "$READY_PORT25" in
    ok) say "     Open: this server can deliver mail to other providers." ;;
    blocked) say "     Blocked: ask your provider's support to open outbound TCP port 25 for $ip." ;;
    *) say "     Not tested here. Check it later with: rexo doctor" ;;
  esac

  heading "Ready to send mail?"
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
  heading "Day to day"
  info "rexo status    what is running"
  info "rexo doctor    check the server and get fixes"
  info "rexo backup    make a backup"
  info "rexo update    move to a newer version"
  case ":$PATH:" in
    *":$(dirname "$REXO_BIN_PATH"):"*) : ;;
    *)
      # sudo on RHEL-family systems leaves /usr/local/bin out of PATH.
      info "If 'sudo rexo' is not found on this system, use the full path: sudo $REXO_BIN_PATH"
      ;;
  esac
  heading "Help"
  info "Documentation  $REXO_DOCS_URL"
  info "Questions      $REXO_ISSUES_URL"
  info "Install log    $REXO_LOG_FILE"
}

# The REXO wordmark, figlet "standard" letters, plain ASCII, 30 columns.
# Every row is the same width (the tests check it).
REXO_WORDMARK=(
  ' ____    _____  __  __   ___  '
  '|  _ \  | ____| \ \/ /  / _ \ '
  '| |_) | |  _|    \  /  | | | |'
  '|  _ <  | |___   /  \  | |_| |'
  '|_| \_\ |_____| /_/\_\  \___/ '
)
REXO_YARQAT_URL="https://yarqat.com"
REXO_SUPPORT_URL="https://rexo.email/support"

output_is_terminal() { [[ -t 1 ]]; }

# The opening: the wordmark and what will happen for a person at a terminal;
# one line for piped and --yes runs.
print_opening() {
  local row what="Checks this server, shows the plan, and changes nothing until you say yes."
  if is_dry; then what="Dry run: checks this server and shows what would happen. Nothing is changed."; fi
  if [[ "$OPT_YES" != "1" ]] && output_is_terminal; then
    say ""
    for row in "${REXO_WORDMARK[@]}"; do
      printf '  %s%s%s%s\n' "$C_BOLD" "$C_BLUE" "$row" "$C_RESET"
    done
    printf '\n  %sRexo.email installer%s %s%s%s\n' "$C_BOLD" "$C_RESET" "$C_DIM" "$REXO_INSTALLER_VERSION" "$C_RESET"
    printf '  %s\n' "$what"
    log_line "Rexo.email installer $REXO_INSTALLER_VERSION"
    return 0
  fi
  say "${C_BOLD}Rexo.email installer${C_RESET} $REXO_INSTALLER_VERSION"
  if is_dry; then
    say "Dry run: checking the server and showing what would happen. Nothing will be changed."
  fi
}

# The closing thank-you after a successful new install ("install") or
# rexo update ("update" <version> [previous version]). A person at a
# terminal gets the wordmark; unattended (--yes) and piped runs get one line.
# Nothing in a dry run.
print_thanks() {
  local kind="$1" version="${2:-}" previous="${3:-}" line row
  if is_dry; then
    return 0
  fi
  if [[ "$OPT_YES" == "1" ]] || ! output_is_terminal; then
    say ""
    say "Rexo.email, a product by Yarqat ($REXO_YARQAT_URL)"
    return 0
  fi
  if [[ "$kind" != "update" ]]; then
    line="Your own mail server is up and running."
  elif [[ -n "$previous" && "$previous" == "$version" ]]; then
    line="Rexo $version is rebuilt and running."
  else
    line="Rexo is updated to $version."
  fi
  say ""
  for row in "${REXO_WORDMARK[@]}"; do
    printf '  %s%s%s%s\n' "$C_BOLD" "$C_BLUE" "$row" "$C_RESET"
    log_line "  $row"
  done
  say ""
  say "  Thank you for installing Rexo.email."
  say "  $line"
  printf '  %sA product by Yarqat - %s%s\n' "$C_DIM" "$REXO_YARQAT_URL" "$C_RESET"
  log_line "  A product by Yarqat - $REXO_YARQAT_URL"
  printf '  %sHelp and professional support: %s%s\n' "$C_DIM" "$REXO_SUPPORT_URL" "$C_RESET"
  log_line "  Help and professional support: $REXO_SUPPORT_URL"
}

# ---------------------------------------------------------------------------
# multi-ip: several public addresses
# ---------------------------------------------------------------------------
#
# A server may have more than one public address. The owner names them,
# picks which one each organisation, domain and campaign sends from, and
# applies it on Server -> IP addresses in the admin panel. The host side:
#
#   run/ips.json             the public addresses found on the host's
#                            interfaces (write_host_ips), for the API
#   run/request/network-apply, run/request/network-detect
#                            "please apply" and "please look again": the API
#                            creates them, the host removes them unread
#   run/network-status.json  how the last apply went (written by the host)
#   run/network.log          its output
#   network/compose.ips.yaml the generated Compose override, used by every
#                            compose command once it exists (compose_files)
#
# Applying reads the settings from the database itself
# (host_network_config(), one line per address), checks every value again
# (only addresses this host really has, host names that are real FQDNs) and
# writes the override: one Docker bridge network per extra sending address,
# created with com.docker.network.host_ipv4=<address> so Docker rewrites
# the source of everything leaving that network to it; Postfix joins each
# one at a fixed address and gets one transport per address
# (deployment/postfix/outbound-ips.sh). Restricting which addresses receive
# mail is done with Compose port bindings per address, not a firewall rule:
# Docker's published ports bypass ufw and firewalld's INPUT rules.
#
# With one address nothing is written and nothing changes.

REXO_NETWORK_DIR="${REXO_NETWORK_DIR:-$REXO_HOME/network}"
REXO_NETWORK_UNIT="rexo-network"
REXO_NETWORK_MARKER="Rexo.email IP addresses from the admin panel"
# Each extra address gets a /29 of this /24 (slot n: .8n/29, gateway .8n+1,
# Postfix .8n+2). Outside Docker's default pools, next to REXO_RESOLVER_NET.
REXO_EGRESS_NET_DEFAULT="10.201.60"
# The mail ports a "Receive mail" switch covers. Web (80, 443) stays on every
# address: certificates and the admin panel must keep working.
REXO_NETWORK_POSTFIX_PORTS="25 465 587"
REXO_NETWORK_DOVECOT_PORTS="993 4190"
# Compose learned `!override` in 2.24.4.
REXO_COMPOSE_OVERRIDE_MIN="2.24.4"

network_override_file() { printf '%s/compose.ips.yaml' "$REXO_NETWORK_DIR"; }
network_request_file() { printf '%s/request/network-%s' "$REXO_RUN_DIR" "$1"; }

# The -f arguments for every compose command: the project's file, then the
# generated override when there is one. Sets COMPOSE_FILES.
COMPOSE_FILES=()
compose_files() {
  COMPOSE_FILES=(-f "$REXO_SRC_DIR/$REXO_COMPOSE_REL")
  if [[ -f "$(network_override_file)" ]]; then
    COMPOSE_FILES+=(-f "$(network_override_file)")
  fi
}

egress_net() {
  local net
  net="$(env_get "$REXO_ENV_FILE" REXO_EGRESS_NET)"
  if [[ "$net" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] \
    && [[ "${BASH_REMATCH[1]}" -le 255 && "${BASH_REMATCH[2]}" -le 255 && "${BASH_REMATCH[3]}" -le 255 ]]; then
    printf '%s' "$net"
  else
    printf '%s' "$REXO_EGRESS_NET_DEFAULT"
  fi
}

# A strict IPv4 check: four numbers 0-255, no leading zeros.
valid_ipv4_strict() {
  local re='^(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}$'
  [[ "$1" =~ $re ]]
}

# A fully qualified host name in lowercase: two labels at least, letters,
# digits and inner hyphens, the last label not all digits, 253 at most. The
# same rule as the API (validHeloName) and outbound-ips.sh.
valid_fqdn() {
  local name="$1" label last=""
  [[ ${#name} -ge 3 && ${#name} -le 253 && "$name" == *.* ]] || return 1
  [[ "$name" =~ ^[a-z0-9.-]+$ ]] || return 1
  local IFS=.
  for label in $name; do
    [[ "$label" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || return 1
    last="$label"
  done
  [[ "$name" != *. && "$name" != .* && "$name" != *..* && ! "$last" =~ ^[0-9]+$ ]]
}

# One line per public address on the host's interfaces: "address family
# interface". Private and link-local ranges, and Docker's own bridges, are
# left out.
host_public_ips() {
  local addr fam iface
  have ip || return 0
  while read -r addr fam iface; do
    [[ -n "$addr" ]] || continue
    if [[ "$fam" == "4" ]]; then
      valid_ipv4_strict "$addr" || continue
    else
      addr="$(lower "$addr")"
      [[ "$addr" == *:* && "$addr" != *[!0-9a-f:]* ]] || continue
    fi
    is_private_ip "$addr" && continue
    [[ "$iface" =~ ^[A-Za-z0-9_.:@-]{1,32}$ ]] || iface=""
    printf '%s %s %s\n' "$addr" "$fam" "$iface"
  done < <(ip -o addr show scope global 2>/dev/null | awk '{ split($4, a, "/"); f = ($3 == "inet6") ? 6 : 4; i = $2; sub(/@.*/, "", i); print a[1], f, i }')
}

# The address the host sends from by default: the source of its route to the
# internet when that is public, otherwise what the lookup services saw.
host_primary_ipv4() {
  local src
  if have ip; then
    src="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)"
    if valid_ipv4_strict "$src" && ! is_private_ip "$src"; then
      printf '%s' "$src"
      return 0
    fi
  fi
  if [[ "$PUBLIC_IPS_DONE" != "1" ]]; then detect_public_ips; fi
  printf '%s' "$PUBLIC_IPV4"
}

render_host_ips() {
  local primary="$1" addr fam iface first=1 is_primary
  printf '{\n  "version": 1,\n  "detectedAt": "%s",\n  "primary": %s,\n  "addresses": [' "$(now_utc)" "$(json_string_or_null "$primary")"
  while read -r addr fam iface; do
    [[ -n "$addr" ]] || continue
    is_primary=false
    [[ "$addr" == "$primary" ]] && is_primary=true
    if [[ "$first" == "1" ]]; then first=0; else printf ','; fi
    printf '\n    {"address": "%s", "family": %s, "interface": "%s", "primary": %s}' "$addr" "$fam" "$iface" "$is_primary"
  done < <(host_public_ips)
  if [[ "$first" == "0" ]]; then printf '\n  '; fi
  printf ']\n}\n'
}

# Writes run/ips.json. Never stops an install or update.
write_host_ips() {
  local file="$REXO_RUN_DIR/ips.json"
  if is_dry; then
    dry_note "would write $file (this server's public addresses, for the admin panel)"
    return 0
  fi
  if [[ ! -d "$REXO_RUN_DIR" ]]; then ensure_run_dir || true; fi
  if render_host_ips "$(host_primary_ipv4)" | write_file "$file" 644; then
    log_line "wrote $file"
  else
    warn "Could not write $file; the admin panel will not list this server's addresses."
  fi
  return 0
}

# --- reading and checking the settings -------------------------------------------

NET_SLOTS=()
NET_ADDRS=()
NET_HELOS=()
NET_SENDS=()
NET_INCOMING=()
NET_DEFAULT_SLOT=0
NET_PRIMARY=""
NETWORK_ERROR=""
NETWORK_LINES=()

# Reads host_network_config() from the database into NETWORK_LINES.
network_read_desired() {
  local out line
  NETWORK_LINES=()
  if ! out="$(compose exec -T postgres psql -U postgres -d rexo -v ON_ERROR_STOP=1 -At -c 'SELECT line FROM host_network_config()' </dev/null 2>&1)"; then
    NETWORK_ERROR="The settings could not be read from the database. Is Rexo running? ($(printf '%s' "$out" | tail -n 1))"
    return 1
  fi
  while IFS= read -r line; do
    [[ -n "$line" ]] && NETWORK_LINES+=("$line")
  done <<<"$out"
  return 0
}

# Checks every line again, whatever the database says. Fills the NET_*
# arrays, or sets NETWORK_ERROR and returns 1. Args: the lines; the host's
# public IPv4 addresses come from host_public_ips.
network_validate() {
  local line slot addr helo sends incoming def defaults=0 host_ips seen_slots=" " seen_addrs=" " re
  NET_SLOTS=()
  NET_ADDRS=()
  NET_HELOS=()
  NET_SENDS=()
  NET_INCOMING=()
  NET_DEFAULT_SLOT=0
  NET_PRIMARY=""
  NETWORK_ERROR=""
  host_ips=" $(host_public_ips | awk '$2 == 4 {print $1}' | tr '\n' ' ')"
  re='^ip\|([0-9]{1,2})\|([0-9.]{7,15})\|([a-z0-9.-]{0,253})\|([01])\|([01])\|([01])$'
  for line in "$@"; do
    if [[ ! "$line" =~ $re ]]; then
      NETWORK_ERROR="A setting from the database is not in the expected form, so nothing was changed: $(json_escape "${line:0:80}")"
      return 1
    fi
    slot="${BASH_REMATCH[1]}"
    addr="${BASH_REMATCH[2]}"
    helo="${BASH_REMATCH[3]}"
    sends="${BASH_REMATCH[4]}"
    incoming="${BASH_REMATCH[5]}"
    def="${BASH_REMATCH[6]}"
    slot=$((10#$slot))
    if [[ "$slot" -gt 30 ]]; then
      NETWORK_ERROR="Slot $slot is out of range. Nothing was changed."
      return 1
    fi
    if [[ "$seen_slots" == *" $slot "* ]]; then
      NETWORK_ERROR="Two addresses share slot $slot. Nothing was changed."
      return 1
    fi
    if ! valid_ipv4_strict "$addr" || is_private_ip "$addr"; then
      NETWORK_ERROR="$addr is not a public IPv4 address. Nothing was changed."
      return 1
    fi
    if [[ "$seen_addrs" == *" $addr "* ]]; then
      NETWORK_ERROR="$addr is listed twice. Nothing was changed."
      return 1
    fi
    if [[ "$host_ips" != *" $addr "* ]]; then
      NETWORK_ERROR="This server does not have $addr on any network interface. Add it to the server's network settings first (or remove it in the admin panel), then apply again. Nothing was changed."
      return 1
    fi
    if [[ "$slot" == "0" ]]; then
      if [[ -n "$helo" || "$incoming" != "1" ]]; then
        NETWORK_ERROR="The main address must keep the server's host name and receive mail. Nothing was changed."
        return 1
      fi
      NET_PRIMARY="$addr"
    elif [[ "$sends" == "1" ]] && ! valid_fqdn "$helo"; then
      NETWORK_ERROR="${helo:-(none)} is not a full host name, so $addr cannot greet other servers with it. Nothing was changed."
      return 1
    fi
    if [[ "$def" == "1" ]]; then
      if [[ "$sends" != "1" ]]; then
        NETWORK_ERROR="The default address $addr is turned off. Nothing was changed."
        return 1
      fi
      defaults=$((defaults + 1))
      NET_DEFAULT_SLOT="$slot"
    fi
    seen_slots="$seen_slots$slot "
    seen_addrs="$seen_addrs$addr "
    NET_SLOTS+=("$slot")
    NET_ADDRS+=("$addr")
    NET_HELOS+=("$helo")
    NET_SENDS+=("$sends")
    NET_INCOMING+=("$incoming")
  done
  if [[ "${#NET_SLOTS[@]}" -eq 0 ]]; then
    return 0
  fi
  if [[ -z "$NET_PRIMARY" ]]; then
    NETWORK_ERROR="The main address is missing from the settings. Open Server -> IP addresses once so it is added, then apply again. Nothing was changed."
    return 1
  fi
  if [[ "$defaults" -ne 1 ]]; then
    NETWORK_ERROR="Exactly one address must be the default (found $defaults). Nothing was changed."
    return 1
  fi
  return 0
}

# True when the validated settings need nothing from Docker or Postfix: only
# the main address sends, it is the default, and every address receives.
network_is_single() {
  local i
  [[ "$NET_DEFAULT_SLOT" == "0" ]] || return 1
  for ((i = 0; i < ${#NET_SLOTS[@]}; i++)); do
    if [[ "${NET_SLOTS[$i]}" != "0" && "${NET_SENDS[$i]}" == "1" ]]; then return 1; fi
    if [[ "${NET_INCOMING[$i]}" != "1" ]]; then return 1; fi
  done
  return 0
}

network_restricts_incoming() {
  local i
  for ((i = 0; i < ${#NET_SLOTS[@]}; i++)); do
    [[ "${NET_INCOMING[$i]}" == "1" ]] || return 0
  done
  return 1
}

# The Compose override for the validated settings, on stdout.
render_network_override() {
  local net i slot base gw entries="" port addr sending=0
  net="$(egress_net)"
  for ((i = 0; i < ${#NET_SLOTS[@]}; i++)); do
    slot="${NET_SLOTS[$i]}"
    if [[ "$slot" != "0" && "${NET_SENDS[$i]}" == "1" ]]; then
      base=$((slot * 8))
      entries="$entries${entries:+ }$slot,${NET_ADDRS[$i]},${NET_HELOS[$i]},$net.$((base + 2)),$net.$((base + 1))"
      sending=1
    fi
  done
  printf '# %s. Written by `rexo ips apply` from Server -> IP addresses\n' "$REXO_NETWORK_MARKER"
  printf '# in the admin panel; replaced on every apply. Do not edit.\n'
  printf 'services:\n'
  printf '  postfix:\n'
  if [[ "$sending" == "1" || "$NET_DEFAULT_SLOT" != "0" ]]; then
    printf '    # Per-address routes inside the container (outbound-ips.sh); this\n'
    printf '    # changes only the container'"'"'s own network namespace.\n'
    printf '    cap_add: [NET_ADMIN]\n'
    printf '    environment:\n'
    printf '      REXO_PRIMARY_IP: "%s"\n' "$NET_PRIMARY"
    printf '      REXO_DEFAULT_SLOT: "%s"\n' "$NET_DEFAULT_SLOT"
    printf '      REXO_OUTBOUND_IPS: "%s"\n' "$entries"
  fi
  if [[ "$sending" == "1" ]]; then
    printf '    networks:\n'
    for ((i = 0; i < ${#NET_SLOTS[@]}; i++)); do
      slot="${NET_SLOTS[$i]}"
      [[ "$slot" != "0" && "${NET_SENDS[$i]}" == "1" ]] || continue
      printf '      out_%s:\n        ipv4_address: %s.%s\n' "$slot" "$net" "$((slot * 8 + 2))"
    done
  fi
  if network_restricts_incoming; then
    printf '    ports: !override\n'
    for ((i = 0; i < ${#NET_SLOTS[@]}; i++)); do
      [[ "${NET_INCOMING[$i]}" == "1" ]] || continue
      addr="${NET_ADDRS[$i]}"
      for port in $REXO_NETWORK_POSTFIX_PORTS; do printf '      - "%s:%s:%s"\n' "$addr" "$port" "$port"; done
    done
    printf '  dovecot:\n'
    printf '    ports: !override\n'
    for ((i = 0; i < ${#NET_SLOTS[@]}; i++)); do
      [[ "${NET_INCOMING[$i]}" == "1" ]] || continue
      addr="${NET_ADDRS[$i]}"
      for port in $REXO_NETWORK_DOVECOT_PORTS; do printf '      - "%s:%s:%s"\n' "$addr" "$port" "$port"; done
    done
  fi
  if [[ "$sending" == "1" ]]; then
    printf 'networks:\n'
    for ((i = 0; i < ${#NET_SLOTS[@]}; i++)); do
      slot="${NET_SLOTS[$i]}"
      [[ "$slot" != "0" && "${NET_SENDS[$i]}" == "1" ]] || continue
      base=$((slot * 8))
      gw="$net.$((base + 1))"
      printf '  out_%s:\n' "$slot"
      # Sorts after rexo_dns and rexo_internal, so Docker keeps choosing one
      # of those as Postfix's default gateway.
      printf '    name: %s_out_%s\n' "$REXO_PROJECT" "$slot"
      printf '    driver: bridge\n'
      printf '    driver_opts:\n'
      printf '      com.docker.network.host_ipv4: "%s"\n' "${NET_ADDRS[$i]}"
      printf '    ipam:\n'
      printf '      config:\n'
      printf '        - subnet: %s.%s/29\n' "$net" "$base"
      printf '          gateway: %s\n' "$gw"
    done
  fi
}

# Compose's version, e.g. 2.29.0.
compose_version() {
  docker compose version --short 2>/dev/null | sed 's/^v//' | head -n 1
}

# --- the override's lifecycle --------------------------------------------------

# Called before every `compose up`: an override naming an address the host
# no longer has would stop Postfix from starting (Docker cannot bind to it),
# so it is set aside and the server runs as a single-address one until the
# owner applies again.
network_check_override() {
  local file addr host_ips
  file="$(network_override_file)"
  [[ -f "$file" ]] || return 0
  host_ips=" $(host_public_ips | awk '$2 == 4 {print $1}' | tr '\n' ' ')"
  while read -r addr; do
    [[ -n "$addr" ]] || continue
    if [[ "$host_ips" != *" $addr "* ]]; then
      if ! is_dry; then mv -f "$file" "$file.disabled"; fi
      warn "This server no longer has $addr, which Server -> IP addresses uses. The per-address settings are off until you apply them again in the admin panel (or run: rexo ips apply)."
      log_line "network override set aside: $addr is gone"
      return 0
    fi
  done < <(sed -n -e 's/.*com\.docker\.network\.host_ipv4: "\([0-9.]*\)".*/\1/p' -e 's/.*- "\([0-9.]*\):[0-9]*:[0-9]*".*/\1/p' "$file" | sort -u)
  return 0
}

# Docker networks rexo_out_<n> that the new settings do not want as they are
# (gone, or another address). Compose does not replace a network whose
# options changed, so they are removed before Postfix is started again.
stale_egress_networks() {
  local name slot want i current
  while read -r name; do
    [[ "$name" =~ ^${REXO_PROJECT}_out_([0-9]{1,2})$ ]] || continue
    slot="${BASH_REMATCH[1]}"
    want=""
    for ((i = 0; i < ${#NET_SLOTS[@]}; i++)); do
      if [[ "${NET_SLOTS[$i]}" == "$slot" && "${NET_SENDS[$i]}" == "1" ]]; then want="${NET_ADDRS[$i]}"; fi
    done
    current="$(docker network inspect --format '{{index .Options "com.docker.network.host_ipv4"}}' "$name" 2>/dev/null || true)"
    if [[ -z "$want" || "$current" != "$want" ]]; then printf '%s\n' "$name"; fi
  done < <(docker network ls --format '{{.Name}}' 2>/dev/null || true)
}

NETWORK_TRANSPORTS_JSON=""
NETWORK_TRANSPORTS_FAILED=0
# What outbound-ips.sh reported inside the Postfix container, as JSON.
read_postfix_transports() {
  local out slot addr state msg first=1 ok
  NETWORK_TRANSPORTS_JSON=""
  NETWORK_TRANSPORTS_FAILED=0
  out="$(compose exec -T postfix cat /run/rexo-ips/status </dev/null 2>/dev/null || true)"
  while IFS='|' read -r slot addr state msg; do
    [[ "$slot" =~ ^[0-9]{1,2}$ ]] && valid_ipv4_strict "$addr" || continue
    case "$state" in
      ok) ok=true ;;
      failed) ok=false NETWORK_TRANSPORTS_FAILED=$((NETWORK_TRANSPORTS_FAILED + 1)) ;;
      *) continue ;;
    esac
    if [[ "$first" == "1" ]]; then first=0; else NETWORK_TRANSPORTS_JSON="$NETWORK_TRANSPORTS_JSON, "; fi
    NETWORK_TRANSPORTS_JSON="$NETWORK_TRANSPORTS_JSON{\"slot\": $((10#$slot)), \"address\": \"$addr\", \"ok\": $ok, \"message\": \"$(json_escape "$msg")\"}"
  done <<<"$out"
}

# Writes run/network-status.json. Args: kind (apply|detect), state, started,
# finished, message. Uses NET_APPLIED_LINES and NETWORK_TRANSPORTS_JSON.
NET_APPLIED_LINES=()
write_network_status() {
  local kind="$1" state="$2" started="$3" finished="$4" message="$5" line first=1
  [[ -d "$REXO_RUN_DIR" ]] || ensure_run_dir || return 1
  {
    printf '{\n'
    printf '  "kind": "%s",\n' "$kind"
    printf '  "state": "%s",\n' "$state"
    printf '  "startedAt": %s,\n' "$(json_string_or_null "$started")"
    printf '  "finishedAt": %s,\n' "$(json_string_or_null "$finished")"
    printf '  "message": %s,\n' "$(json_string_or_null "$message")"
    printf '  "applied": ['
    for line in ${NET_APPLIED_LINES[@]+"${NET_APPLIED_LINES[@]}"}; do
      if [[ "$first" == "1" ]]; then first=0; else printf ', '; fi
      printf '"%s"' "$(json_escape "$line")"
    done
    printf '],\n'
    printf '  "transports": [%s]\n' "$NETWORK_TRANSPORTS_JSON"
    printf '}\n'
  } | write_file "$REXO_RUN_DIR/network-status.json" 644
}

# The applied lines from the last status file, so a failed or detect-only
# run does not forget what is in force.
previous_applied_lines() {
  local file="$REXO_RUN_DIR/network-status.json" line
  NET_APPLIED_LINES=()
  [[ -f "$file" ]] || return 0
  while IFS= read -r line; do
    [[ "$line" =~ ^ip\|[0-9a-z.|-]+$ ]] && NET_APPLIED_LINES+=("$line")
  done < <(sed -n '/"applied"/,/\]/p' "$file" | grep -o '"ip|[^"]*"' | tr -d '"')
}

NETWORK_RESULT=""
# Applies the settings in the database. Sets NETWORK_RESULT (one sentence)
# and returns 0 when the mail server runs with them, 1 when nothing changed
# (or the previous settings were put back).
network_apply() {
  local file new prev stale name had_old=0 version up_output=""
  file="$(network_override_file)"
  NETWORK_TRANSPORTS_JSON=""
  previous_applied_lines
  step "Reading the IP address settings"
  if ! network_read_desired || ! network_validate ${NETWORK_LINES[@]+"${NETWORK_LINES[@]}"}; then
    NETWORK_RESULT="$NETWORK_ERROR"
    err "$NETWORK_RESULT"
    return 1
  fi
  ok "${#NET_SLOTS[@]} address(es) checked"
  if network_restricts_incoming; then
    version="$(compose_version)"
    if [[ -z "$version" ]] || version_lt "$version" "$REXO_COMPOSE_OVERRIDE_MIN"; then
      NETWORK_RESULT="Receiving mail on some addresses only needs Docker Compose $REXO_COMPOSE_OVERRIDE_MIN or newer (this server has ${version:-an unknown version}). Turn Receive mail back on for every address, or update Docker. Nothing was changed."
      err "$NETWORK_RESULT"
      return 1
    fi
  fi

  if ! is_dry; then mkdir -p "$REXO_NETWORK_DIR" && chmod 755 "$REXO_NETWORK_DIR"; fi
  new="$file.new"
  prev="$file.previous"
  rm -f "$new" "$prev"
  if [[ -f "$file" ]]; then
    cp -p "$file" "$prev"
    had_old=1
  fi
  if network_is_single; then
    step "Back to one address"
    rm -f "$file"
  else
    step "Writing the Docker networks and mail ports"
    render_network_override | write_file "$new" 644
    mv -f "$new" "$file"
  fi

  stale="$(stale_egress_networks)"
  if [[ -n "$stale" ]]; then
    info "Postfix stops for a moment so its old networks can be replaced"
    run compose stop postfix || true
    for name in $stale; do
      run docker network rm "$name" || warn "Could not remove the Docker network $name."
    done
  fi

  step "Starting Postfix and Dovecot with the new settings"
  if ! run compose_configured up -d postfix dovecot || ! wait_for_health 240; then
    up_output="$RUN_OUTPUT"
    err "The mail services did not start with the new settings. Putting the previous ones back."
    if [[ "$had_old" == "1" ]]; then mv -f "$prev" "$file"; else rm -f "$file"; fi
    for name in $(stale_egress_networks); do run compose stop postfix || true; run docker network rm "$name" || true; done
    run compose_configured up -d postfix dovecot || true
    NETWORK_RESULT="The mail services did not start with the new settings, so the previous ones were put back. ${up_output:+Docker said: $(printf '%s' "$up_output" | redact | tail -n 2 | tr '\n' ' ')}"
    NETWORK_RESULT="${NETWORK_RESULT% }"
    return 1
  fi
  rm -f "$prev"
  read_postfix_transports
  NET_APPLIED_LINES=(${NETWORK_LINES[@]+"${NETWORK_LINES[@]}"})
  if [[ "$NETWORK_TRANSPORTS_FAILED" -gt 0 ]]; then
    NETWORK_RESULT="Applied, but $NETWORK_TRANSPORTS_FAILED address(es) could not be used yet; their mail leaves from the default address. See each address for why."
    warn "$NETWORK_RESULT"
  elif network_is_single; then
    NETWORK_RESULT="Applied. This server sends and receives on its main address only, as a single-address server does."
    ok "$NETWORK_RESULT"
  else
    NETWORK_RESULT="Applied. Postfix sends from ${#NET_SLOTS[@]} address(es) as set in the admin panel."
    ok "$NETWORK_RESULT"
  fi
  return 0
}

# --- the watcher (same pattern as updates from the admin panel) -----------------

render_network_service() {
  cat <<EOF
# $REXO_NETWORK_MARKER. Written by the Rexo installer; changes are replaced
# on the next install or update. Removed by: rexo uninstall
#
# Started by $REXO_NETWORK_UNIT.path when the owner presses Apply or Detect
# again on Server -> IP addresses. It runs one fixed command; the request
# files are removed unread and the settings come from the database.
[Unit]
Description=Rexo.email IP address settings from the admin panel
Wants=docker.service
After=docker.service

[Service]
Type=oneshot
ExecStart=$REXO_TOOLS_DIR/rexo network-from-panel
TimeoutStartSec=20min
EOF
}

render_network_path() {
  cat <<EOF
# $REXO_NETWORK_MARKER. Written by the Rexo installer; changes are replaced
# on the next install or update. Removed by: rexo uninstall
[Unit]
Description=Watch for IP address changes applied in the Rexo.email admin panel

[Path]
PathExists=$(network_request_file apply)
PathExists=$(network_request_file detect)
Unit=$REXO_NETWORK_UNIT.service

[Install]
WantedBy=paths.target
EOF
}

render_network_periodic() {
  cat <<EOF
#!/bin/sh
# $REXO_NETWORK_MARKER. Written by the Rexo installer; changes are replaced
# on the next install or update. Removed by: rexo uninstall
# Run by crond every 15 minutes. Does nothing unless the owner pressed Apply
# or Detect again on Server -> IP addresses.
if [ -e "$(network_request_file apply)" ] || [ -L "$(network_request_file apply)" ] || [ -e "$(network_request_file detect)" ] || [ -L "$(network_request_file detect)" ]; then
  exec $REXO_TOOLS_DIR/rexo network-from-panel >/dev/null 2>&1
fi
exit 0
EOF
}

# Sets up the watcher next to the update watcher and writes ips.json. Never
# fails an install or update.
apply_network_watcher() {
  local kind unit_dir="$REXO_SYSTEMD_UNIT_DIR" dir
  kind="$(backup_schedule_kind)"
  ensure_run_dir || true
  case "$kind" in
    systemd)
      if ! is_dry; then mkdir -p "$unit_dir" || return 0; fi
      render_network_service | write_file "$unit_dir/$REXO_NETWORK_UNIT.service" 644 || return 0
      render_network_path | write_file "$unit_dir/$REXO_NETWORK_UNIT.path" 644 || return 0
      run systemctl daemon-reload || true
      run systemctl enable --now "$REXO_NETWORK_UNIT.path" || warn "IP address changes from the admin panel could not be switched on. Apply them with: sudo rexo ips apply"
      ;;
    periodic)
      dir="$(periodic_frequent_dir)"
      if ! is_dry; then mkdir -p "$dir" || return 0; fi
      render_network_periodic | write_file "$dir/$REXO_NETWORK_UNIT" 755 || return 0
      ensure_crond "IP address changes from the admin panel"
      ;;
    *) : ;;
  esac
  write_host_ips
  return 0
}

remove_network_watcher() {
  local unit_dir="$REXO_SYSTEMD_UNIT_DIR" dir
  dir="$(periodic_frequent_dir)"
  if is_schedule_file_marked "$unit_dir/$REXO_NETWORK_UNIT.path" "$REXO_NETWORK_MARKER" ||
    is_schedule_file_marked "$unit_dir/$REXO_NETWORK_UNIT.service" "$REXO_NETWORK_MARKER"; then
    if have systemctl; then run systemctl disable --now "$REXO_NETWORK_UNIT.path" || true; fi
    if is_schedule_file_marked "$unit_dir/$REXO_NETWORK_UNIT.path" "$REXO_NETWORK_MARKER"; then run rm -f "${unit_dir:?}/${REXO_NETWORK_UNIT:?}.path"; fi
    if is_schedule_file_marked "$unit_dir/$REXO_NETWORK_UNIT.service" "$REXO_NETWORK_MARKER"; then run rm -f "${unit_dir:?}/${REXO_NETWORK_UNIT:?}.service"; fi
    if have systemctl; then run systemctl daemon-reload || true; fi
  fi
  if is_schedule_file_marked "$dir/$REXO_NETWORK_UNIT" "$REXO_NETWORK_MARKER"; then
    run rm -f "${dir:?}/${REXO_NETWORK_UNIT:?}"
  fi
  return 0
}

# One apply at a time; its own lock, like the updater's.
NETWORK_LOCK_HELD=0
network_lock_take() {
  local dir="$REXO_RUN_DIR/network.lock" pid=""
  if ! mkdir "$dir" 2>/dev/null; then
    pid="$(cat "$dir/pid" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then return 1; fi
    rm -rf "$dir"
    mkdir "$dir" 2>/dev/null || return 1
  fi
  printf '%s\n' "$$" >"$dir/pid"
  NETWORK_LOCK_HELD=1
}

network_lock_release() {
  if [[ "$NETWORK_LOCK_HELD" == "1" ]]; then
    rm -rf "$REXO_RUN_DIR/network.lock"
    NETWORK_LOCK_HELD=0
  fi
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
      err "The installer must run as root."
      print_ways_to_run
      exit 1
    fi
  fi

  trap on_exit EXIT
  trap 'on_error "$?" "$LINENO"' ERR
  trap on_interrupt INT
  trap 'exit 143' TERM
  # A read from a terminal this process does not own then fails at once
  # instead of stopping the installer for good.
  trap '' TTIN TTOU

  # Before any question: can a person at this terminal answer at all?
  check_terminal_answers

  setup_logging "install"
  acquire_lock
  load_redact_values "$REXO_ENV_FILE"

  print_opening
  # Looking, checking, installing, source, settings, building, health.
  STEP_TOTAL=7

  step "Looking at this server"
  if ! detect_os; then
    die "$OS_ERROR"
  fi
  if ! have "$(pkg_manager_binary "$PKG_MGR")"; then
    die "$OS_PRETTY should have the $PKG_MGR package manager, but it was not found. Rexo cannot install on this system."
  fi
  ok "$OS_PRETTY ($OS_FAMILY family, $OS_ARCH, packages with $PKG_MGR, services with $SERVICE_MGR)"

  resolve_settings

  step "Checking the server before changing anything"
  PREFLIGHT_MODE="install"
  spinner_start "Checking memory, disk, network, DNS and ports"
  run_preflight
  spinner_stop
  print_findings
  blockers="$(count_findings block)"
  if [[ "$blockers" -gt 0 ]]; then
    say ""
    err "$blockers problem(s) must be fixed before Rexo can be installed. Nothing was changed."
    info "Fix them using the notes above, then run the installer again."
    exit 1
  fi
  # Swap on a small server, time sync: offered now, done after "Go ahead?".
  decide_fixes
  warnings="$(count_findings warn)"
  if [[ "$warnings" -gt 0 ]]; then
    say ""
    if [[ "$(count_findings known)" -gt 0 ]]; then
      say "  $warnings more warning(s) above. Rexo can be installed, but each one needs"
    else
      say "  $warnings warning(s) above. Rexo can be installed, but each one needs"
    fi
    say "  attention before mail works properly."
    if ! is_dry; then
      confirm "Continue anyway?" n || {
        say "Stopped. Nothing was changed."
        exit 1
      }
    fi
  fi

  if [[ "$SOURCE_MODE" != "local" ]]; then
    say ""
    spinner_start "Finding the latest release"
    choose_remote_source "$OPT_REF"
    spinner_stop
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

  if ! is_dry; then INSTALL_STARTED=1; fi

  step "Installing what is missing"
  wait_for_cloud_init
  make_swap_file
  turn_on_time_sync
  install_base_packages
  ensure_docker

  step "Getting the Rexo source"
  if ! is_dry; then mkdir -p "$REXO_HOME" && chmod 755 "$REXO_HOME"; fi
  fetch_chosen_source
  if [[ "$SOURCE_VERIFIED" == "1" ]]; then
    ok "Source ready (version $(source_text), signature and checksum checked)"
  else
    ok "Source ready (version $(source_text))"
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
  apply_backup_schedule
  apply_updater
  # multi-ip: the watcher for Apply on Server -> IP addresses, and run/ips.json.
  apply_network_watcher

  step "Building and starting Rexo (the first build takes several minutes)"
  check_disk_before_build
  if ! compose_up --build; then
    die "Building or starting the containers failed. The lines above say which step."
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
    die "Rexo was installed but is not healthy yet. Your settings and data are in place. Fix the cause shown above, or try: rexo restart"
  fi
  ok "All services are healthy"

  # What is left to do, for the admin's first-time setup page.
  if [[ "$TIMESYNC_PLANNED" == "1" ]]; then
    drop_finding time_sync
    check_time_sync
  fi
  write_install_report

  # The details (DNS records, reverse DNS, firewall, port 25, next steps)
  # go to the log; the admin's setup page shows them from the report, and
  # rexo doctor prints them. The screen ends short, with the link last.
  log_summary
  after_install_news || true
  if [[ "$INSTALL_MODE" == "fresh" ]]; then
    print_thanks install || true
  fi
  print_setup_link
  log_line "---- install finished ----"
}

if [[ "${REXO_INSTALL_SOURCED:-0}" != "1" ]]; then
  # Under `curl | bash` stdin is the script itself. Note whether it was a
  # terminal before main gets /dev/null in its place.
  if [[ -z "$REXO_STDIN_TTY" ]]; then
    if [[ -t 0 ]]; then REXO_STDIN_TTY=1; else REXO_STDIN_TTY=0; fi
  fi
  main "$@" </dev/null
fi
