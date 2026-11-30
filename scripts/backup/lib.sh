# Shared helpers for mongo_backup.sh and restore_drill.sh (#822). Sourced, not run.

# env_value FILE KEY: the value of KEY in a dotenv FILE, without evaluating it.
# The box's .env is read by compose, not by a shell, so sourcing it would run
# any `$(...)` a value happens to hold. Surrounding single or double quotes are
# stripped; nothing else is interpreted.
env_value() {
  local file="$1" key="$2" line value
  line=$(grep -m1 -E "^[[:space:]]*(export[[:space:]]+)?${key}=" "$file" || true)
  [ -n "$line" ] || return 1
  value="${line#*=}"
  value="${value%$'\r'}"
  if [[ "$value" =~ ^\"(.*)\"$ ]] || [[ "$value" =~ ^\'(.*)\'$ ]]; then
    value="${BASH_REMATCH[1]}"
  fi
  printf '%s' "$value"
}

# require_value FILE KEY: env_value, or stop naming the key (never a value).
require_value() {
  local value
  if ! value=$(env_value "$1" "$2") || [ -z "$value" ]; then
    echo "error: $2 is not set in $1" >&2
    exit 1
  fi
  printf '%s' "$value"
}

# optional_value FILE KEY DEFAULT: env_value, or DEFAULT when the key is absent
# or empty. An empty `KEY=` line must not silently become "" (an empty
# BACKUP_LOCAL_KEEP would otherwise delete every local archive).
optional_value() {
  local value
  if ! value=$(env_value "$1" "$2") || [ -z "$value" ]; then
    value="$3"
  fi
  printf '%s' "$value"
}

# mongodump_config URI FILE: write a mongo tools --config file holding the URI,
# so the URI never appears in a process's arguments (visible to `ps` on the host).
mongodump_config() {
  local uri="$1" file="$2"
  ( umask 077; printf "uri: '%s'\n" "${uri//\'/\'\'}" > "$file" )
}

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }
