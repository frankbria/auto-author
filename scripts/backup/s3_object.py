"""S3 helper for the nightly MongoDB backup and its restore drill (#822).

Runs inside the backend image (it already carries boto3), so the staging box
needs no AWS CLI. Credentials come from the standard AWS_* environment
variables, which mongo_backup.sh fills from the box's backup.env, never from
the app's .env: the backup user and the upload user are separate IAM users.

    python s3_object.py upload <bucket> <key> <file>   # prints the version id
    python s3_object.py latest <bucket> <prefix>       # prints the newest key
    python s3_object.py download <bucket> <key> <file>

Nothing here prints a credential or an object's contents.
"""

from __future__ import annotations

import os
import sys


def _client():
    import boto3

    return boto3.client("s3")


def upload(bucket: str, key: str, path: str) -> str:
    s3 = _client()
    size = os.path.getsize(path)
    with open(path, "rb") as body:
        response = s3.put_object(
            Bucket=bucket,
            Key=key,
            Body=body,
            ContentType="application/gzip",
            ServerSideEncryption="AES256",
        )
    # Read the object back: a dump that did not land whole is not a backup.
    head = s3.head_object(Bucket=bucket, Key=key)
    if head["ContentLength"] != size:
        raise SystemExit(f"uploaded size {head['ContentLength']} != local size {size} for {key}")
    return response.get("VersionId") or "-"


def latest(bucket: str, prefix: str) -> str:
    s3 = _client()
    newest = None
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=prefix):
        for item in page.get("Contents", []):
            if newest is None or item["LastModified"] > newest["LastModified"]:
                newest = item
    if newest is None:
        raise SystemExit(f"no object under s3://{bucket}/{prefix}")
    return newest["Key"]


def download(bucket: str, key: str, path: str) -> str:
    _client().download_file(bucket, key, path)
    return path


def main(argv: list[str]) -> int:
    commands = {"upload": (upload, 3), "latest": (latest, 2), "download": (download, 3)}
    if len(argv) < 2 or argv[1] not in commands or len(argv) - 2 != commands[argv[1]][1]:
        print(__doc__, file=sys.stderr)
        return 2
    func, _ = commands[argv[1]]
    print(func(*argv[2:]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
