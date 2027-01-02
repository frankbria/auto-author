#!/usr/bin/env bash
# Let the api.dev.autoauthor.app nginx vhost on the staging box take request
# bodies up to the size the app itself accepts (mobile slice 04).
#
# Usage (on the box, normally piped over ssh by staging-nginx-body-size.yml):
#   staging-nginx-body-size.sh dry-run    report what apply would change
#   staging-nginx-body-size.sh apply      back up, edit, nginx -t, reload
#
# Why: the vhost sets no client_max_body_size, so nginx's 1 MB default applies.
# Measured on 2 Jan 2027: a 1020 KB POST reached the app, a 1030 KB one got
# nginx's own 413 page. A phone voice answer (AAC, about 0.5 MB a minute) past
# two minutes never reached the transcription route, and a cover image between
# 1 and 5 MB never reached the upload route. The app enforces its own limits per
# route (transcriptions 20 MB while streaming, covers 5 MB); nginx only needs to
# let those bodies through.
#
# The box is shared with other apps, so the edit is as narrow as it can be:
# - exactly one enabled config file may name the site, or nothing is touched;
# - one line, `client_max_body_size <size>;`, goes after each `server_name`
#   line that names the site (not dev.autoauthor.app), in that file only;
# - a file that already has any client_max_body_size line is left for a human,
#   unless that line is already the one this would add;
# - the file is backed up outside every directory nginx includes, `nginx -t`
#   must pass before the reload, and a failed test puts the backup back.
#
# The outcome (a large body now reaches the app) is checked from outside by the
# workflow, not here.
#
# Overridable for scripts/test_staging_nginx_body_size.py: NGINX_DIR, SITE,
# BODY_SIZE, BACKUP_DIR, NGINX (the nginx command), NO_SUDO=1.
set -euo pipefail

main() {
  local mode=${1:-}
  case "$mode" in
    dry-run|apply) ;;
    *) echo "usage: $0 dry-run|apply" >&2; return 2 ;;
  esac

  NGINX_DIR=${NGINX_DIR:-/etc/nginx}
  SITE=${SITE:-api.dev.autoauthor.app}
  # Just over the app's largest accepted body (TRANSCRIPTION_MAX_UPLOAD_BYTES, 20 MB).
  BODY_SIZE=${BODY_SIZE:-21m}
  BACKUP_DIR=${BACKUP_DIR:-$NGINX_DIR/auto-author-backups}
  NGINX=${NGINX:-nginx}

  run true || { echo "::error::this account can't run commands as root without a password (sudo -n)"; return 1; }

  local target
  target=$(find_vhost) || return 1
  echo "vhost file: $target"
  echo "--- server_name / client_max_body_size lines in it ---"
  run grep -nE '^[[:space:]]*(server_name|client_max_body_size)[[:space:]]' "$target" || true

  # Set already only in the shape this script writes: the line right after every
  # server_name line naming the site. Any other client_max_body_size (another
  # size, or only in some other block of this file) is left for a human.
  if run cat "$target" | already_set; then
    echo "Already set: client_max_body_size $BODY_SIZE after every server_name naming $SITE"
    return 0
  fi
  if run grep -Eq '^[[:space:]]*client_max_body_size[[:space:]]' "$target"; then
    echo "::error::$target already has a client_max_body_size line, not after every server_name naming $SITE as $BODY_SIZE; left for a human to look at"
    return 1
  fi

  local candidate
  candidate=$(mktemp)
  # shellcheck disable=SC2064  # expand now: the path is fixed
  trap "rm -f '$candidate'" EXIT
  local added
  run cat "$target" | insert_body_size > "$candidate"
  added=$(grep -c -F "client_max_body_size $BODY_SIZE;" "$candidate" || true)
  if [ "${added:-0}" -lt 1 ]; then
    echo "::error::no server_name line naming $SITE ends on its own line; left for a human to look at"
    return 1
  fi
  echo "--- change ($added line(s) added) ---"
  run cat "$target" | diff -u --label "$target" --label "$target (new)" - "$candidate" || true

  echo "--- nginx -t on the current config ---"
  run "$NGINX" -t 2>&1

  if [ "$mode" = dry-run ]; then
    echo "Dry run: nothing changed."
    return 0
  fi

  local backup
  backup="$BACKUP_DIR/$(basename "$target").$(date -u +%Y%m%dT%H%M%SZ)"
  run mkdir -p "$BACKUP_DIR"
  run cp -a "$target" "$backup"
  echo "backup: $backup"
  # tee writes into the existing file, so its owner, mode and any symlink to it stay as they were.
  run tee "$target" < "$candidate" > /dev/null

  if ! run "$NGINX" -t 2>&1; then
    # As root: cp -a kept the file's mode on the backup, which may not be readable to this account.
    run cp "$backup" "$target"
    echo "::error::nginx -t failed with the change; the backup is back in place and nginx was not reloaded"
    return 1
  fi
  run "$NGINX" -s reload
  # Keep enough backups to roll back, not an archive.
  run sh -c 'ls -1t "$1"/* 2>/dev/null | tail -n +6 | xargs -r rm -f' sh "$BACKUP_DIR"
  echo "Applied: $SITE now takes bodies up to $BODY_SIZE (nginx reloaded)."
  echo "Roll back: copy $backup over $target, nginx -t, nginx -s reload."
}

run() {
  if [ "$(id -u)" -eq 0 ] || [ -n "${NO_SUDO:-}" ]; then "$@"; else sudo -n "$@"; fi
}

escape() { printf '%s' "$1" | sed 's/[][\.*^$/]/\\&/g'; }

# A server_name line naming the site exactly: not dev.<...> for api.dev.<...>, not <site>.example.
site_pattern() {
  printf '^[[:space:]]*server_name([[:space:]]+[^;#[:space:]]+)*[[:space:]]+%s([[:space:]]|;)' "$(escape "$SITE")"
}

find_vhost() {
  local files=() f
  for f in "$NGINX_DIR"/sites-enabled/* "$NGINX_DIR"/conf.d/*.conf; do
    [ -e "$f" ] || continue
    if run grep -Eq "$(site_pattern)" "$f"; then files+=("$(readlink -f "$f")"); fi
  done
  mapfile -t files < <(printf '%s\n' "${files[@]+"${files[@]}"}" | sed '/^$/d' | sort -u)
  if [ "${#files[@]}" -ne 1 ]; then
    echo "::error::expected exactly one enabled nginx file naming $SITE, found ${#files[@]}: ${files[*]-}" >&2
    return 1
  fi
  printf '%s\n' "${files[0]}"
}

# After each complete `server_name ... <site> ...;` line, the same indent plus the size.
insert_body_size() {
  # ENVIRON, not -v: awk would read the backslashes in the pattern as escapes.
  PAT="$(site_pattern)" SIZE="$BODY_SIZE" awk '
    { print }
    $0 ~ ENVIRON["PAT"] {
      line = $0; sub(/#.*/, "", line)
      if (line ~ /;[[:space:]]*$/) {
        match($0, /^[[:space:]]*/)
        print substr($0, 1, RLENGTH) "client_max_body_size " ENVIRON["SIZE"] ";"
      }
    }'
}

# True when every server_name line naming the site is followed by exactly
# `client_max_body_size <size>;`, at least one such line exists, and the file has
# no other client_max_body_size line.
already_set() {
  PAT="$(site_pattern)" SIZE="$BODY_SIZE" awk '
    BEGIN { want = "client_max_body_size " ENVIRON["SIZE"] ";"; sites = 0; ok = 1; others = 0; expect = 0 }
    {
      line = $0; sub(/#.*/, "", line); gsub(/^[[:space:]]+|[[:space:]]+$/, "", line)
      if (expect) {
        expect = 0
        if (line == want) { matched++; next }
        ok = 0
      }
      if (line ~ /^client_max_body_size[[:space:]]/) others++
      if ($0 ~ ENVIRON["PAT"]) { sites++; expect = 1 }
    }
    END { if (expect) ok = 0; exit !(sites > 0 && ok && others == 0) }'
}

# Everything runs from inside main, so a command that reads stdin can't swallow
# the rest of this script when it arrives over `ssh ... bash -s`.
main "$@" < /dev/null
