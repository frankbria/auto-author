#!/usr/bin/env bash
# Restore drill for the nightly MongoDB backup (#822). Runs on the box, by hand.
#
#   restore_drill.sh [s3-key]     # default: the newest dump under the prefix
#
# Downloads a dump from the backup bucket, restores it into a scratch mongod
# container that publishes no port, compares per-collection counts with the
# live database (read-only), pulls the most recently edited book back out as a
# single-book bundle, then removes the scratch container, its network and every
# downloaded file. It prints the measured RTO: download start to restored data.
# It never writes to the live database.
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
SCRATCH=auto-author-restore-drill

LIVE_URI=$(require_value "$APP_ENV" MONGODB_URI)
DATABASE_NAME=$(require_value "$APP_ENV" DATABASE_NAME)
BUCKET=$(require_value "$BACKUP_ENV" BACKUP_S3_BUCKET)
AWS_ACCESS_KEY_ID=$(require_value "$BACKUP_ENV" BACKUP_AWS_ACCESS_KEY_ID)
AWS_SECRET_ACCESS_KEY=$(require_value "$BACKUP_ENV" BACKUP_AWS_SECRET_ACCESS_KEY)
AWS_DEFAULT_REGION=$(require_value "$BACKUP_ENV" BACKUP_AWS_REGION)
PREFIX=$(optional_value "$BACKUP_ENV" BACKUP_PREFIX "mongo/")
TOOLS_IMAGE="${UPLOAD_IMAGE:-$(docker inspect --format '{{.Config.Image}}' "$BACKEND_CONTAINER")}"
SCRATCH_URI="mongodb://$SCRATCH:27017"
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION LIVE_URI SCRATCH_URI DATABASE_NAME

drill_dir="$BACKUP_DIR/drill"
cleanup() {
  # -v: mongo:8.0 declares /data/db and /data/configdb volumes; without it every
  # drill would leave a full copy of the restored database on the box.
  docker rm -f -v "$SCRATCH" >/dev/null 2>&1 || true
  docker network rm "$SCRATCH" >/dev/null 2>&1 || true
  rm -rf "$drill_dir"
}
trap cleanup EXIT
cleanup
mkdir -p "$drill_dir"
chmod 700 "$drill_dir"

# One-shot python in the backend image, as root so it can read the root-only dir.
pyrun() {
  docker run --rm --user 0:0 --network "$SCRATCH" \
    -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION \
    -e LIVE_URI -e SCRATCH_URI -e DATABASE_NAME \
    -v "$SCRIPT_DIR:/backup:ro" -v "$drill_dir:/drill" \
    --entrypoint python "$TOOLS_IMAGE" "$@"
}

docker network create "$SCRATCH" >/dev/null

started=$(date +%s)
key="${1:-$(pyrun /backup/s3_object.py latest "$BUCKET" "${PREFIX}${DATABASE_NAME}/")}"
name=$(basename "$key")
log "drill: restoring s3://$BUCKET/$key"
pyrun /backup/s3_object.py download "$BUCKET" "$key" "/drill/$name" >/dev/null
downloaded=$(date +%s)

docker run -d --name "$SCRATCH" --network "$SCRATCH" -v "$drill_dir:/drill:ro" \
  "$MONGO_TOOLS_IMAGE" >/dev/null
for _ in $(seq 1 60); do
  if docker exec "$SCRATCH" mongosh --quiet --eval 'db.runCommand({ping: 1}).ok' 2>/dev/null | grep -q 1; then
    break
  fi
  sleep 1
done
docker exec "$SCRATCH" mongorestore --archive="/drill/$name" --gzip --quiet
restored=$(date +%s)

log "drill: comparing collection counts with live"
pyrun /backup/book_bundle.py counts
log "drill: single-book restore check"
pyrun /backup/book_bundle.py extract - /drill/book.json --latest

size=$(stat -c %s "$drill_dir/$name")
echo
echo "Drill date (UTC): $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "Dump: $key ($size bytes)"
echo "Download: $(( downloaded - started ))s; restore: $(( restored - downloaded ))s"
echo "RTO (download start to restored data): $(( restored - started ))s"
