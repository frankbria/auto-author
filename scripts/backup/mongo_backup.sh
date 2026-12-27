#!/usr/bin/env bash
# Nightly MongoDB backup for Auto Author (#822). Runs from cron on the box.
#
# Dumps the app database (MONGODB_URI / DATABASE_NAME from the app's .env) with
# mongodump in a throwaway mongo tools container, uploads the gzipped archive to
# the private, versioned backup bucket with the backend image's boto3, checks
# the uploaded size, and records the key in $BACKUP_DIR/last-success.
#
# The backup bucket's credentials live in their own file (BACKUP_ENV), not in
# the app's .env: the backend container gets that .env wholesale, and it has no
# business holding a key to the backups. See docs/BACKUP-RESTORE.md.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/backup/lib.sh
. "$SCRIPT_DIR/lib.sh"

# Defaults: staging's layout, where the scripts sit in <app dir>/backup/ beside
# the app's .env and backup.env. Production sets both (its cron file).
APP_ENV="${APP_ENV:-$SCRIPT_DIR/../.env}"
BACKUP_ENV="${BACKUP_ENV:-$SCRIPT_DIR/../backup.env}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/auto-author}"
MONGO_TOOLS_IMAGE="${MONGO_TOOLS_IMAGE:-mongo:8.0}"
BACKEND_CONTAINER="${BACKEND_CONTAINER:-auto-author-backend-1}"

MONGODB_URI=$(require_value "$APP_ENV" MONGODB_URI)
DATABASE_NAME=$(require_value "$APP_ENV" DATABASE_NAME)
BUCKET=$(require_value "$BACKUP_ENV" BACKUP_S3_BUCKET)
AWS_ACCESS_KEY_ID=$(require_value "$BACKUP_ENV" BACKUP_AWS_ACCESS_KEY_ID)
AWS_SECRET_ACCESS_KEY=$(require_value "$BACKUP_ENV" BACKUP_AWS_SECRET_ACCESS_KEY)
AWS_DEFAULT_REGION=$(require_value "$BACKUP_ENV" BACKUP_AWS_REGION)
PREFIX=$(optional_value "$BACKUP_ENV" BACKUP_PREFIX "mongo/")
KEEP_LOCAL=$(optional_value "$BACKUP_ENV" BACKUP_LOCAL_KEEP 3)
if ! [[ "$KEEP_LOCAL" =~ ^[1-9][0-9]*$ ]]; then
  echo "error: BACKUP_LOCAL_KEEP must be a whole number of 1 or more" >&2
  exit 1
fi
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION

# The upload runs in the image the backend is running, which carries boto3.
UPLOAD_IMAGE="${UPLOAD_IMAGE:-$(docker inspect --format '{{.Config.Image}}' "$BACKEND_CONTAINER")}"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
exec 9>"$BACKUP_DIR/.lock"
if ! flock -n 9; then
  log "another backup is running; skipping"
  exit 0
fi

stamp=$(date -u +%Y%m%dT%H%M%SZ)
name="${DATABASE_NAME}-${stamp}.archive.gz"
key="${PREFIX}${DATABASE_NAME}/${stamp:0:4}/${stamp:4:2}/${stamp:6:2}/${name}"
cfg=$(mktemp "$BACKUP_DIR/.mongodump.XXXXXX.yaml")
trap 'rm -f "$cfg"' EXIT
mongodump_config "$MONGODB_URI" "$cfg"

log "dumping database $DATABASE_NAME"
started=$(date +%s)
# --entrypoint: the mongo image's own entrypoint switches any command starting
# with "mongo" to its unprivileged mongodb user, which can neither read the
# root-only config file nor write into the root-only backup directory (#1337).
docker run --rm --network host --entrypoint mongodump \
  -v "$cfg:/run/backup/mongodump.yaml:ro" \
  -v "$BACKUP_DIR:/out" \
  "$MONGO_TOOLS_IMAGE" \
  --config=/run/backup/mongodump.yaml --db="$DATABASE_NAME" \
    --archive="/out/$name" --gzip --quiet
chmod 600 "$BACKUP_DIR/$name"
size=$(stat -c %s "$BACKUP_DIR/$name")
log "dump done: $size bytes in $(( $(date +%s) - started ))s"

log "uploading to s3://$BUCKET/$key"
# --user 0:0: the image's own user (uid 1000) cannot read the root-only archive.
version=$(docker run --rm --user 0:0 \
  -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION \
  -v "$SCRIPT_DIR/s3_object.py:/backup/s3_object.py:ro" \
  -v "$BACKUP_DIR:/out:ro" \
  --entrypoint python \
  "$UPLOAD_IMAGE" /backup/s3_object.py upload "$BUCKET" "$key" "/out/$name")
log "uploaded, version $version"

printf '%s %s %s\n' "$stamp" "$key" "$size" > "$BACKUP_DIR/last-success"

# Keep the newest KEEP_LOCAL archives on disk; S3 holds the history.
ls -1t "$BACKUP_DIR"/*.archive.gz 2>/dev/null | tail -n +"$(( KEEP_LOCAL + 1 ))" | xargs -r rm -f
log "backup complete"
