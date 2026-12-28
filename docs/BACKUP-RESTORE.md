# Backup and restore

How Auto Author's data is backed up, how to restore it whole or one book at a
time, and the record of restore drills (#822). Staging and production follow the
same procedure, each with its own buckets. The paths below are staging's, where the
app owns `<app-dir>`; production differs only in where things live on its
box (see [Production paths](#production-paths)).

## What is backed up, and where

| Data | Where it lives | Backup | RPO |
|------|----------------|--------|-----|
| App database (users, books, questions, answers, billing state) | MongoDB Atlas (`MONGODB_URI`, `DATABASE_NAME` in the box `.env`) | Nightly `mongodump` to the private **backups bucket** | about 24 h |
| Uploads (book covers, avatars) | The **uploads bucket** (`AWS_S3_BUCKET` in the box `.env`) | S3 versioning on the bucket itself | 0 (every overwrite and delete keeps the old version for 30 days) |
| Box configuration (the app `.env`: `<app-dir>/.env` on staging, `<production-app-dir>/.env` on production) | The box | Not backed up here: the workflows that write it keep five `.env.bak.*` copies; values are re-creatable from their providers | n/a |

**Atlas tier and PITR.** The cluster's tier is not recorded in this repo and the
backup does not depend on it (decision on #822, 2026-11-09). Atlas Cloud Backup
and continuous point-in-time restore exist only on dedicated tiers (M10 and up);
shared and flex tiers have no PITR. Whatever the tier, the nightly dump below is
the restore path, and it is the one the drills test. If the cluster moves to a
dedicated tier, PITR becomes a second, finer-grained option; record it here.

## The two buckets

Both are in the region in the box's `AWS_REGION` / `BACKUP_AWS_REGION`, with
versioning on and default SSE-S3 encryption.

**Uploads bucket.** The backend writes `cover_images/` and `profile_pictures/`
and returns plain `https://<bucket>.s3.<region>.amazonaws.com/<key>` URLs, so
those two prefixes are publicly readable through a bucket policy (ACLs stay
blocked). Nothing else in the bucket is public. Lifecycle: noncurrent versions
expire after 30 days; incomplete multipart uploads are aborted after 1 day.

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "PublicReadUploads",
    "Effect": "Allow",
    "Principal": "*",
    "Action": "s3:GetObject",
    "Resource": [
      "arn:aws:s3:::UPLOADS_BUCKET/cover_images/*",
      "arn:aws:s3:::UPLOADS_BUCKET/profile_pictures/*"
    ]
  }]
}
```

Public access block on it: `BlockPublicAcls`, `IgnorePublicAcls` on;
`BlockPublicPolicy`, `RestrictPublicBuckets` off (the policy above needs them off).

**Backups bucket.** Fully private (all four public access blocks on). Lifecycle
on `mongo/`: current objects expire after 35 days, noncurrent versions after 7
days; incomplete multipart uploads are aborted after 1 day.

## IAM users

Two users, one per job, each with an inline policy and one access key.

`auto-author-<env>-app` (keys in the box `.env` as `AWS_ACCESS_KEY_ID` /
`AWS_SECRET_ACCESS_KEY`; the backend uses them):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {"Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
     "Resource": "arn:aws:s3:::UPLOADS_BUCKET/*"},
    {"Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::UPLOADS_BUCKET"}
  ]
}
```

`auto-author-<env>-backup` (keys in `<app-dir>/backup.env`, root-only;
the cron job uses them). It can write and read dumps but **cannot delete**, so a
compromised box cannot erase the history; an overwrite only adds a version.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {"Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject"],
     "Resource": "arn:aws:s3:::BACKUPS_BUCKET/mongo/*"},
    {"Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::BACKUPS_BUCKET",
     "Condition": {"StringLike": {"s3:prefix": ["mongo/*"]}}}
  ]
}
```

The backup keys are deliberately **not** in the app `.env`: the backend gets
that file wholesale (`env_file:`), and it has no reason to hold a key to the
backups.

## The nightly backup

`scripts/backup/mongo_backup.sh`, installed on the box as:

```bash
install -d -m 700 <app-dir>/backup
install -m 700 scripts/backup/mongo_backup.sh scripts/backup/restore_drill.sh <app-dir>/backup/
install -m 600 scripts/backup/lib.sh scripts/backup/s3_object.py scripts/backup/book_bundle.py <app-dir>/backup/
```

The cron file in the repository names the directory as `<app-dir>`, so fill it
in while installing; cron would read a leftover `<app-dir>` as a redirection and
the backup would never run. With `APP_DIR` set to the box's app directory (the
team's private ops notes name it):

```bash
tmp=$(mktemp)   # private to root, never a shared name in /tmp
if [[ "$APP_DIR" != /?* ]]; then
  echo "set APP_DIR to the box's absolute app directory first: not installed"
elif ! sed "s|<app-dir>|$APP_DIR|g" scripts/backup/auto-author-backup.cron > "$tmp"; then
  echo "render failed: not installed"
elif grep -v '^#' "$tmp" | grep -n '<'; then
  echo "placeholder left: not installed"
else
  install -m 644 "$tmp" /etc/cron.d/auto-author-backup
fi
rm -f "$tmp"
```

`<app-dir>/backup.env` (mode 600, root):

```
BACKUP_S3_BUCKET=<backups bucket>
BACKUP_AWS_REGION=<region>
BACKUP_AWS_ACCESS_KEY_ID=<backup user key id>
BACKUP_AWS_SECRET_ACCESS_KEY=<backup user secret>
# optional: BACKUP_PREFIX=mongo/   BACKUP_LOCAL_KEEP=3
```

Every night at 09:30 UTC (02:30 Phoenix) it:

1. reads `MONGODB_URI` and `DATABASE_NAME` from the app `.env` without
   evaluating it, and writes the URI to a root-only mongo tools `--config` file
   so it never appears in a process's arguments;
2. runs `mongodump --archive --gzip` in a throwaway `mongo:8.0` container;
3. uploads the archive to `s3://<backups>/mongo/<db>/<yyyy>/<mm>/<dd>/<db>-<stamp>.archive.gz`
   with boto3 from the image the backend is running, and checks the stored size;
4. writes `/var/backups/auto-author/last-success` (`<stamp> <key> <bytes>`) and
   keeps the three newest archives on disk.

Log: `/var/log/auto-author-backup.log`. A run by hand:
`<app-dir>/backup/mongo_backup.sh`. Health check:
`cat /var/backups/auto-author/last-success` should show today's (UTC) date.

Nothing alerts on a failed night yet; the date in `last-success` is the signal.

### Production paths

Production (`app.autoauthor.app`) shares its box with the `autoauthor.app` landing
page (#1339). The landing keeps its own directory, compose project `auto-author`,
host port 3002; the app lives in **`<production-app-dir>`**, compose project
`auto-author-app`, so its backend container is `auto-author-app-backend-1`. The
scripts' defaults are staging's, so production's cron entry overrides `APP_ENV`,
`BACKUP_ENV` and `BACKEND_CONTAINER`. Root runs the scripts, so on production
they live in the root-owned `<backup-scripts-dir>`, not under the deploy
directory, whose owner could otherwise swap them:

```bash
install -d -o root -g root -m 700 <backup-scripts-dir>
install -o root -g root -m 700 scripts/backup/mongo_backup.sh scripts/backup/restore_drill.sh <backup-scripts-dir>/
install -o root -g root -m 600 scripts/backup/lib.sh scripts/backup/s3_object.py scripts/backup/book_bundle.py <backup-scripts-dir>/
```

Fill in the cron file's placeholders while installing it, as on staging. With
`APP_DIR` set to `<production-app-dir>` and `SCRIPTS_DIR` to
`<backup-scripts-dir>` (the private ops notes name both):

```bash
tmp=$(mktemp)   # private to root, never a shared name in /tmp
if [[ "$APP_DIR" != /?* || "$SCRIPTS_DIR" != /?* ]]; then
  echo "set APP_DIR and SCRIPTS_DIR to absolute paths first: not installed"
elif ! sed -e "s|<app-dir>|$APP_DIR|g" -e "s|<backup-scripts-dir>|$SCRIPTS_DIR|g" \
    scripts/backup/auto-author-backup.production.cron > "$tmp"; then
  echo "render failed: not installed"
elif grep -v '^#' "$tmp" | grep -n '<'; then
  echo "placeholder left: not installed"
else
  install -m 644 "$tmp" /etc/cron.d/auto-author-backup
fi
rm -f "$tmp"
```

`backup.env` is `<production-app-dir>/backup.env`, with the production backups
bucket and backup user. A run by hand, or the drill, needs the same three
variables the cron entry sets:

```bash
export APP_ENV=<production-app-dir>/.env BACKUP_ENV=<production-app-dir>/backup.env \
       BACKEND_CONTAINER=auto-author-app-backend-1
<backup-scripts-dir>/mongo_backup.sh
<backup-scripts-dir>/restore_drill.sh
```

Never install production's scripts or `.env` into `<app-dir>` there: that
directory is the landing page's.

These paths are the ones the box's deploy wrapper (`<deploy-wrapper>`)
fixes. If the layout ever changes there, edit the cron entry to match before
installing it (the container is `<project>-backend-1`).

## Full restore into a scratch database (the drill)

```bash
<app-dir>/backup/restore_drill.sh            # newest dump
<app-dir>/backup/restore_drill.sh <s3-key>   # a given one
```

It downloads the dump, restores it into a scratch `mongod` container on its own
Docker network (no published port), compares per-collection counts with the live
database (read-only; live keeps moving, so small drift is expected, and a
collection with data live but nothing restored fails the drill), pulls the most
recently edited book back out as a bundle, prints the timings, and removes the
container, network and every downloaded file. It never writes to the live
database.

To restore the whole database for real, run the same steps by hand and point
`mongorestore` at the target cluster instead of the scratch container. **Stop the
backend and the frontend first** (`docker compose ... stop backend frontend`):
the frontend's better-auth writes sign-ups, password changes and sessions straight
to MongoDB, so either one left running races the restore. Restore into an empty
database or with `--drop`, which replaces each collection, then start both again
(`docker compose ... up -d`, with `IMAGE_TAG` and `ENVIRONMENT` exported as in
docs/STAGING-DEPLOYMENT.md).

A restored copy has forgotten any objection to progress milestones made since the
backup. Before starting the app again, follow the last part of
[`PRIVACY-REQUESTS.md`](PRIVACY-REQUESTS.md). The same goes for restoring one user.

## Single-book or single-user restore

A book's data is its `books` document, the `questions` with its `book_id`, and the
`question_responses` and `question_ratings` of those questions.
`scripts/backup/book_bundle.py` extracts exactly that from a restored scratch
database and can upsert it back into live by `_id`, leaving every other document
alone:

1. Run the drill steps up to the restore (or keep the scratch container by
   commenting out the cleanup trap).
2. `python book_bundle.py extract <book_id> /drill/book.json` with `SCRATCH_URI`,
   `LIVE_URI` and `DATABASE_NAME` set, in the backend image on the scratch
   network (see `pyrun` in `restore_drill.sh`).
3. Check the printed counts, then `python book_bundle.py apply /drill/book.json`.
   If a question was regenerated and answered again after the backup, `apply`
   stops before writing anything and counts the newer live answers that would
   collide (responses and ratings allow one per question and user). Rerun with
   `--replace-conflicts` to replace them with the backed-up ones.

For one user, restore their `users` document, their better-auth sign-in
records, and each of their books the same way (`books.owner_id` is the user's
auth id). Deleting a user (`delete_better_auth_identity` in
`backend/app/db/user.py`) also removes their `account` rows (the credential
account holds the password hash; OAuth links live there too) and their
`twoFactor` row, so without those the restored user cannot sign in. Upsert, by
`_id`, every `account` and `twoFactor` document whose `userId` is the user's id
(better-auth stores it as an ObjectId; match the string form too). Leave
`session` and `verification` alone: the user signs in fresh.

## Restoring an upload

Uploads are versioned, so a deleted or overwritten cover or avatar comes back by
copying the previous version over the current one:

```bash
aws s3api list-object-versions --bucket <uploads> --prefix cover_images/<file>
aws s3api copy-object --bucket <uploads> --key cover_images/<file> \
  --copy-source "<uploads>/cover_images/<file>?versionId=<version>"
```

## Drill log

| Date (UTC) | Environment | Dump | Download | Restore | RTO | Result |
|------------|-------------|------|----------|---------|-----|--------|
| 2026-11-30 | staging (`sha-cdc6bf4`) | `auto_author-staging-20261130T073422Z.archive.gz`, 49,145 B | 4 s | 5 s | 9 s | Pass: all 14 collections match live, one-book extract restored, scratch container, network and volumes removed |
