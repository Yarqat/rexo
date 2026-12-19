#!/usr/bin/env bash
# rexo-sharing-sync: keeps Dovecot's ACL files in step with the database.
#
# Who may open someone else's mailbox (members of a shared mailbox, delegates
# of a personal one) is decided in the API and published in the mail_acl
# view. Dovecot's vfile ACL driver reads rights from a dovecot-acl file in
# the owner's Maildir, so this loop writes those files:
#
#   - every few seconds it reads mail_acl (as rexo_mail, read-only);
#   - for each owner whose rights changed it rewrites ~/Maildir/dovecot-acl
#     (the INBOX file, which every folder without its own file inherits,
#     see acl_defaults_from_inbox) and any dovecot-acl file a folder already
#     has, so a copied file can never keep old rights;
#   - for an owner who no longer shares anything it removes those files,
#     which gives the owner back Dovecot's defaults (all rights, nobody else).
#
# What was last written is remembered on the mail volume, so a restarted
# container still removes access that was taken away while it was down.
#
#   rexo-sharing-sync once    one pass, then exit (for checking by hand)
#   rexo-sharing-sync watch   a pass every REXO_SHARING_SYNC_SECONDS (10)
set -Eeuo pipefail

VMAIL_ROOT=/var/vmail
STATE_DIR="${VMAIL_ROOT}/.rexo"
STATE_FILE="${STATE_DIR}/sharing-acl.state"
INTERVAL="${REXO_SHARING_SYNC_SECONDS:-10}"

# The owner keeps every right on their own mailbox, exactly as without a file.
OWNER_LINE='owner lrwstipekxa'
MARKER='# Written by Rexo.email (rexo-sharing-sync) from the mail_acl view. Do not edit: changes are overwritten.'

ADDRESS_RE='^[a-z0-9][a-z0-9._+-]*@[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'
MAILDIR_RE='^[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._+-]*/$'
RIGHTS_RE='^[lrwstipekx]+$'

log() {
  printf 'rexo-sharing: %s\n' "$*"
}

query() {
  PGPASSWORD="${REXO_DB_MAIL_PASSWORD:?}" PGCONNECT_TIMEOUT=5 psql \
    --no-psqlrc --quiet --no-align --tuples-only --field-separator=$'\t' \
    --set ON_ERROR_STOP=1 \
    "host=${REXO_DB_HOST:-postgres} dbname=rexo user=rexo_mail" \
    --command "SELECT a.owner, m.maildir, a.grantee, a.rights
               FROM mail_acl a JOIN mail_mailboxes m ON m.email = a.owner
               ORDER BY a.owner, a.grantee"
}

# Writes $2 to every dovecot-acl file of the Maildir $1 (always the INBOX one).
write_acl() {
  local maildir="$1" content="$2" target tmp dir
  # A mailbox that has never received mail has no folders yet. Create them
  # the way Dovecot would (owned by vmail), parent first.
  local home
  home="$(dirname "$maildir")"
  for dir in "$(dirname "$home")" "$home" "$maildir"; do
    [[ -d "$dir" ]] || install -d -o vmail -g vmail -m 0700 "$dir"
  done
  local targets=("${maildir}/dovecot-acl")
  while IFS= read -r -d '' target; do
    [[ "$target" == "${maildir}/dovecot-acl" ]] || targets+=("$target")
  done < <(find "$maildir" -mindepth 2 -maxdepth 2 -name dovecot-acl -type f -print0)
  for target in "${targets[@]}"; do
    tmp="$(mktemp "${target}.rexo.XXXXXX")"
    printf '%s\n' "$content" > "$tmp"
    chown vmail:vmail "$tmp"
    chmod 0600 "$tmp"
    mv -f "$tmp" "$target"
  done
  # Dovecot's cache of which folders are listable; it rebuilds it.
  rm -f "${maildir}/dovecot-acl-list"
}

remove_acl() {
  local maildir="$1"
  [[ -d "$maildir" ]] || return 0
  find "$maildir" -mindepth 1 -maxdepth 2 -name dovecot-acl -type f -delete
  rm -f "${maildir}/dovecot-acl-list"
}

sync_once() {
  local rows
  if ! rows="$(query 2>&1)"; then
    log "warning: could not read mail_acl, keeping the current files: ${rows:0:300}"
    return 1
  fi

  declare -A want_dir=() want_body=()
  local owner maildir grantee rights
  while IFS=$'\t' read -r owner maildir grantee rights; do
    [[ -n "$owner" ]] || continue
    if [[ ! "$owner" =~ $ADDRESS_RE || ! "$grantee" =~ $ADDRESS_RE || ! "$maildir" =~ $MAILDIR_RE \
          || "$maildir" == *..* || ! "$rights" =~ $RIGHTS_RE ]]; then
      log "warning: skipping a row that does not look right (owner ${owner:0:80})"
      continue
    fi
    want_dir["$owner"]="${VMAIL_ROOT}/${maildir}Maildir"
    want_body["$owner"]+="user=${grantee} ${rights}"$'\n'
  done <<< "$rows"

  declare -A had_dir=() had_sum=()
  if [[ -f "$STATE_FILE" ]]; then
    local sum
    while IFS=$'\t' read -r owner maildir sum; do
      [[ -n "$owner" && "$maildir" == "${VMAIL_ROOT}/"* ]] || continue
      had_dir["$owner"]="$maildir"
      had_sum["$owner"]="$sum"
    done < "$STATE_FILE"
  fi

  local state="" body content sum changed=0
  for owner in "${!want_dir[@]}"; do
    maildir="${want_dir[$owner]}"
    body="${want_body[$owner]}"
    content="${MARKER}"$'\n'"${OWNER_LINE}"$'\n'"${body%$'\n'}"
    sum="$(printf '%s' "$content" | sha256sum | cut -d' ' -f1)"
    if [[ "${had_sum[$owner]:-}" != "$sum" || ! -f "${maildir}/dovecot-acl" ]]; then
      if write_acl "$maildir" "$content"; then
        changed=$((changed + 1))
      else
        log "warning: could not write the access list for ${owner}"
        sum="failed"
      fi
    fi
    state+="${owner}"$'\t'"${maildir}"$'\t'"${sum}"$'\n'
  done

  for owner in "${!had_dir[@]}"; do
    [[ -n "${want_dir[$owner]:-}" ]] && continue
    if remove_acl "${had_dir[$owner]}"; then
      changed=$((changed + 1))
    else
      # Try again next time.
      state+="${owner}"$'\t'"${had_dir[$owner]}"$'\t'"failed"$'\n'
    fi
  done

  mkdir -p "$STATE_DIR"
  chmod 0700 "$STATE_DIR"
  local tmp
  tmp="$(mktemp "${STATE_FILE}.XXXXXX")"
  printf '%s' "$state" > "$tmp"
  chmod 0600 "$tmp"
  mv -f "$tmp" "$STATE_FILE"
  if [[ "$changed" -gt 0 ]]; then
    log "updated the access lists of ${changed} mailbox(es)"
  fi
}

case "${1:-watch}" in
  once)
    sync_once
    ;;
  watch)
    [[ "$INTERVAL" =~ ^[0-9]+$ && "$INTERVAL" -ge 2 ]] || INTERVAL=10
    while true; do
      sync_once || true
      sleep "$INTERVAL"
    done
    ;;
  *)
    printf 'usage: %s once|watch\n' "$0" >&2
    exit 64
    ;;
esac
