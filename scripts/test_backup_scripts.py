"""The nightly backup script dumps, uploads and records without leaking the URI (#822).

scripts/backup/mongo_backup.sh runs from cron on the box. These tests run it
against a fake `docker` on PATH that records every call, so they check the
script's own logic: where the values come from, that the MongoDB URI never
reaches a process's arguments, that the backup bucket's key is not taken from
the app's .env, and what is left on disk.

Run: uvx --with pytest --with pyyaml pytest scripts/test_backup_scripts.py -q
"""

from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
BACKUP = REPO / "scripts" / "backup"
URI = "mongodb+srv://drill-user:s3cr3t'pw@cluster.example.invalid/?retryWrites=true"

FAKE_DOCKER = r"""#!/usr/bin/env python3
import json, os, re, sys
args = sys.argv[1:]
with open(os.environ["DOCKER_LOG"], "a") as log:
    log.write(json.dumps(args) + "\n")
if args[:1] == ["inspect"]:
    print("ghcr.io/frankbria/auto-author-backend:sha-test")
    sys.exit(0)
mounts = {}
for i, a in enumerate(args):
    if a == "-v":
        host, cont = args[i + 1].split(":")[:2]
        mounts[cont] = host
if "mongodump" in args:
    cfg = open(mounts["/run/backup/mongodump.yaml"]).read()
    with open(os.environ["DOCKER_LOG"] + ".cfg", "w") as f:
        f.write(cfg)
    if os.environ.get("FAIL_DUMP"):
        sys.exit(1)
    archive = next(a for a in args if a.startswith("--archive=")).split("=", 1)[1]
    with open(archive.replace("/out", mounts["/out"], 1), "wb") as f:
        f.write(b"x" * 42)
    sys.exit(0)
if "/backup/s3_object.py" in args:
    print("version-123")
    sys.exit(0)
sys.exit(0)
"""


def _setup(tmp_path, app_env=None, backup_env=None, keep=None):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    docker = bin_dir / "docker"
    docker.write_text(FAKE_DOCKER)
    docker.chmod(0o755)
    app = tmp_path / "app.env"
    app.write_text(app_env if app_env is not None else f'MONGODB_URI="{URI}"\nDATABASE_NAME=auto_author_staging\nAWS_ACCESS_KEY_ID=APPKEY\n')
    bk = tmp_path / "backup.env"
    bk.write_text(backup_env if backup_env is not None else (
        "BACKUP_S3_BUCKET=example-backups\nBACKUP_AWS_ACCESS_KEY_ID=BACKUPKEY\n"
        "BACKUP_AWS_SECRET_ACCESS_KEY=backupsecret\nBACKUP_AWS_REGION=us-east-1\n"
        + (f"BACKUP_LOCAL_KEEP={keep}\n" if keep is not None else "")
    ))
    out = tmp_path / "backups"
    env = dict(
        os.environ,
        PATH=f"{bin_dir}:{os.environ['PATH']}",
        DOCKER_LOG=str(tmp_path / "docker.log"),
        APP_ENV=str(app),
        BACKUP_ENV=str(bk),
        BACKUP_DIR=str(out),
    )
    return env, out


def _run(env):
    return subprocess.run(["bash", str(BACKUP / "mongo_backup.sh")], env=env, capture_output=True, text=True)


def _calls(env):
    return [json.loads(line) for line in Path(env["DOCKER_LOG"]).read_text().splitlines()]


def test_backup_dumps_uploads_and_records(tmp_path):
    env, out = _setup(tmp_path)
    r = _run(env)
    assert r.returncode == 0, r.stderr + r.stdout
    calls = _calls(env)
    dump = next(c for c in calls if "mongodump" in c)
    upload = next(c for c in calls if "/backup/s3_object.py" in c)
    assert "--db=auto_author_staging" in dump and "--gzip" in dump
    key = upload[upload.index("upload") + 2]
    assert key.startswith("mongo/auto_author_staging/") and key.endswith(".archive.gz")
    assert upload[upload.index("upload") + 1] == "example-backups"
    record = (out / "last-success").read_text().split()
    assert record[1] == key and record[2] == "42"
    assert "version-123" in r.stdout


def test_the_dump_bypasses_the_mongo_image_entrypoint(tmp_path):
    # The mongo image's entrypoint drops any "mongo*" command to its unprivileged
    # user, which cannot read the root-only config or write the dump (#1337).
    env, _ = _setup(tmp_path)
    assert _run(env).returncode == 0
    dump = next(c for c in _calls(env) if "mongodump" in c)
    assert dump[:2] == ["run", "--rm"]
    image = dump.index("mongo:8.0")
    assert dump[dump.index("--entrypoint") + 1] == "mongodump"
    assert dump.index("--entrypoint") < image
    assert dump[image + 1].startswith("--config=")


def test_the_uri_never_reaches_a_process_argument(tmp_path):
    env, out = _setup(tmp_path)
    assert _run(env).returncode == 0
    for call in _calls(env):
        assert "s3cr3t" not in " ".join(call)
    # The URI went through the config file, quoted for YAML, and the file is gone.
    cfg = Path(env["DOCKER_LOG"] + ".cfg").read_text()
    assert cfg == "uri: '" + URI.replace("'", "''") + "'\n"
    assert not list(out.glob(".mongodump.*"))


def test_backup_credentials_come_from_backup_env_not_the_app_env(tmp_path):
    env, _ = _setup(tmp_path)
    assert _run(env).returncode == 0
    upload = next(c for c in _calls(env) if "/backup/s3_object.py" in c)
    # Passed by name only: docker reads the values from its environment.
    assert "AWS_ACCESS_KEY_ID" in upload and "BACKUPKEY" not in " ".join(upload)


def test_archives_and_the_directory_are_private(tmp_path):
    env, out = _setup(tmp_path)
    assert _run(env).returncode == 0
    assert stat.S_IMODE(out.stat().st_mode) == 0o700
    for archive in out.glob("*.archive.gz"):
        assert stat.S_IMODE(archive.stat().st_mode) == 0o600


def test_only_the_newest_archives_stay_on_disk(tmp_path):
    env, out = _setup(tmp_path, keep=1)
    out.mkdir()
    old = out / "auto_author_staging-20200101T000000Z.archive.gz"
    old.write_bytes(b"old")
    os.utime(old, (1, 1))
    assert _run(env).returncode == 0
    assert not old.exists()
    assert len(list(out.glob("*.archive.gz"))) == 1


def test_a_missing_setting_is_named_and_nothing_runs(tmp_path):
    env, _ = _setup(tmp_path, backup_env="BACKUP_S3_BUCKET=example-backups\n")
    r = _run(env)
    assert r.returncode != 0
    assert "BACKUP_AWS_ACCESS_KEY_ID is not set" in r.stderr
    assert not Path(env["DOCKER_LOG"]).exists()


def test_a_failed_dump_uploads_nothing(tmp_path):
    env, out = _setup(tmp_path)
    env["FAIL_DUMP"] = "1"
    r = _run(env)
    assert r.returncode != 0
    assert not any("/backup/s3_object.py" in c for c in _calls(env))
    assert not (out / "last-success").exists()


@pytest.mark.parametrize("line,expected", [
    ("KEY=plain", "plain"),
    ('KEY="double quoted"', "double quoted"),
    ("KEY='single quoted'", "single quoted"),
    ("export KEY=exported", "exported"),
    ("KEY=$(touch /tmp/pwned-by-env)", "$(touch /tmp/pwned-by-env)"),
    ("KEY=a=b=c", "a=b=c"),
])
def test_env_value_reads_without_evaluating(tmp_path, line, expected):
    f = tmp_path / "x.env"
    f.write_text("OTHER=1\n" + line + "\n")
    r = subprocess.run(
        ["bash", "-c", f'. "{BACKUP / "lib.sh"}"; env_value "{f}" KEY'],
        capture_output=True, text=True,
    )
    assert r.returncode == 0
    assert r.stdout == expected


def test_scripts_are_executable_and_parse():
    for name in ("mongo_backup.sh", "restore_drill.sh"):
        path = BACKUP / name
        assert os.access(path, os.X_OK), name
        assert subprocess.run(["bash", "-n", str(path)]).returncode == 0
    for name in ("s3_object.py", "book_bundle.py"):
        assert subprocess.run([sys.executable, "-m", "py_compile", str(BACKUP / name)]).returncode == 0


@pytest.mark.parametrize("script", ["s3_object.py", "book_bundle.py"])
def test_python_helpers_refuse_bad_arguments(script):
    r = subprocess.run([sys.executable, str(BACKUP / script), "nope"], capture_output=True, text=True)
    assert r.returncode == 2


def test_the_cron_entry_runs_the_installed_script_as_root():
    lines = [line for line in (BACKUP / "auto-author-backup.cron").read_text().splitlines()
             if line and not line.startswith("#") and "=" not in line.split()[0]]
    assert len(lines) == 1
    fields = lines[0].split()
    assert fields[5] == "root" and fields[6] == "<app-dir>/backup/mongo_backup.sh"


def test_the_production_cron_entry_points_at_the_app_not_the_landing():
    # Production shares its box with the autoauthor.app landing page, so the app
    # has its own directory (#1339). The scripts' defaults are staging's single-app
    # layout, so the production entry must override all three.
    lines = [line for line in (BACKUP / "auto-author-backup.production.cron").read_text().splitlines()
             if line and not line.startswith("#") and not line.startswith(("SHELL=", "PATH="))]
    assert len(lines) == 1
    fields = lines[0].split()
    assert fields[:6] == ["30", "9", "*", "*", "*", "root"]
    assignments = dict(f.split("=", 1) for f in fields[6:9])
    assert assignments == {
        "APP_ENV": "<app-dir>/.env",
        "BACKUP_ENV": "<app-dir>/backup.env",
        "BACKEND_CONTAINER": "auto-author-app-backend-1",
    }
    assert fields[9] == "<backup-scripts-dir>/mongo_backup.sh"


@pytest.mark.parametrize("cron", ["auto-author-backup.cron", "auto-author-backup.production.cron"])
def test_the_documented_install_fills_in_every_placeholder(cron):
    # The cron files name paths as <placeholders> so the public repo names none.
    # Copied verbatim, cron reads `<app-dir>/...` as a redirection and the backup
    # never runs, so the install steps must fill each one in first.
    import re

    docs = (REPO / "docs" / "BACKUP-RESTORE.md").read_text()
    assert not re.search(rf"install [^\n]*scripts/backup/{re.escape(cron)}", docs)
    # The sed command that renders this file: its lines up to the file's name.
    command = re.search(rf"sed ((?:[^\n]*\\\n)*[^\n]*?)scripts/backup/{re.escape(cron)}", docs)
    assert command, f"docs/BACKUP-RESTORE.md has no sed command rendering {cron}"
    filled = re.findall(r"s\|(<[a-z-]+>)\|", command.group(1))
    text = (BACKUP / cron).read_text()
    for placeholder in filled:
        text = text.replace(placeholder, "/path/to/dir")
    entries = [line for line in text.splitlines() if line and not line.startswith("#")]
    assert entries and not [line for line in entries if "<" in line]
    # Rendered into a private mktemp file, never a shared, guessable /tmp name
    # another local user could plant a root cron entry in.
    assert "/tmp/" not in docs
    assert docs.count("tmp=$(mktemp)") == 2
    # An unset directory would render "/mongo_backup.sh" and pass the
    # placeholder check, so each block refuses a non-absolute directory first.
    assert docs.count('"$APP_DIR" != /?*') == 2 and docs.count('"$SCRIPTS_DIR" != /?*') == 1


@pytest.mark.parametrize("script", ["mongo_backup.sh", "restore_drill.sh"])
def test_the_default_env_files_sit_beside_the_scripts_directory(script):
    # Staging's layout: <app dir>/backup/<script>, with .env and backup.env in
    # <app dir>. Relative to the script, so this public repo names no path.
    text = (BACKUP / script).read_text()
    assert 'APP_ENV="${APP_ENV:-$SCRIPT_DIR/../.env}"' in text
    assert 'BACKUP_ENV="${BACKUP_ENV:-$SCRIPT_DIR/../backup.env}"' in text


def test_the_drill_removes_the_scratch_databases_volumes():
    # mongo images declare /data/db as a volume; `docker rm` without -v leaves
    # a full copy of the restored database behind on every drill.
    text = (BACKUP / "restore_drill.sh").read_text()
    assert 'docker rm -f -v "$SCRATCH"' in text


@pytest.mark.parametrize("keep", ["", "''"])
def test_an_empty_local_keep_falls_back_to_the_default(tmp_path, keep):
    # An empty BACKUP_LOCAL_KEEP= used to become 0, deleting every local archive
    # including the one just uploaded.
    env, out = _setup(tmp_path, keep=keep)
    assert _run(env).returncode == 0
    assert len(list(out.glob("*.archive.gz"))) == 1


@pytest.mark.parametrize("keep", ["0", "two", "-1"])
def test_a_bad_local_keep_is_refused_before_anything_runs(tmp_path, keep):
    env, _ = _setup(tmp_path, keep=keep)
    r = _run(env)
    assert r.returncode != 0
    assert "BACKUP_LOCAL_KEEP must be" in r.stderr
    assert not Path(env["DOCKER_LOG"]).exists()


def test_an_empty_prefix_falls_back_to_mongo(tmp_path):
    env, _ = _setup(tmp_path)
    with open(env["BACKUP_ENV"], "a") as f:
        f.write("BACKUP_PREFIX=\n")
    assert _run(env).returncode == 0
    upload = next(c for c in _calls(env) if "/backup/s3_object.py" in c)
    assert upload[upload.index("upload") + 2].startswith("mongo/auto_author_staging/")


def _bundle_module():
    import importlib.util
    spec = importlib.util.spec_from_file_location("book_bundle", BACKUP / "book_bundle.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class _FakeCollection:
    """Enough of a pymongo collection for apply_bundle, keyed by _id."""

    def __init__(self, docs=()):
        self.docs = {d["_id"]: dict(d) for d in docs}

    def find_one(self, query, projection=None):
        for d in self.docs.values():
            if all(d.get(k) != v["$ne"] if isinstance(v, dict) else d.get(k) == v for k, v in query.items()):
                return d
        return None

    def delete_one(self, query):
        self.docs.pop(query["_id"], None)

    def replace_one(self, query, doc, upsert=False):
        # The unique (question_id, user_id) index on responses and ratings.
        if "question_id" in doc and any(
            o["_id"] != doc["_id"] and (o["question_id"], o["user_id"]) == (doc["question_id"], doc["user_id"])
            for o in self.docs.values()
        ):
            raise RuntimeError("DuplicateKeyError")
        self.docs[doc["_id"]] = dict(doc)


def _regenerated_book():
    # Backup: question q1 answered as r-old. Live: q1 regenerated (same _id),
    # answered again as r-new with the same question and user.
    bundle = {
        "books": [{"_id": "b1", "title": "backed up"}],
        "questions": [{"_id": "q1", "book_id": "b1"}],
        "question_responses": [{"_id": "r-old", "question_id": "q1", "user_id": "u1"}],
        "question_ratings": [],
    }
    live = {
        "books": _FakeCollection([{"_id": "b1", "title": "damaged"}]),
        "questions": _FakeCollection([{"_id": "q1", "book_id": "b1"}]),
        "question_responses": _FakeCollection([{"_id": "r-new", "question_id": "q1", "user_id": "u1"}]),
        "question_ratings": _FakeCollection(),
    }
    return bundle, live


def test_apply_stops_before_writing_on_a_newer_live_answer(capsys):
    bundle, live = _regenerated_book()
    assert _bundle_module().apply_bundle(bundle, live) == 1
    assert live["books"].docs["b1"]["title"] == "damaged"
    assert set(live["question_responses"].docs) == {"r-new"}
    assert "--replace-conflicts" in capsys.readouterr().out


def test_apply_replace_conflicts_restores_the_backed_up_answer():
    bundle, live = _regenerated_book()
    assert _bundle_module().apply_bundle(bundle, live, replace_conflicts=True) == 0
    assert live["books"].docs["b1"]["title"] == "backed up"
    assert set(live["question_responses"].docs) == {"r-old"}


def test_apply_with_no_conflict_just_upserts():
    bundle, live = _regenerated_book()
    live["question_responses"] = _FakeCollection()
    assert _bundle_module().apply_bundle(bundle, live) == 0
    assert set(live["question_responses"].docs) == {"r-old"}


def test_apply_refuses_an_unknown_flag():
    r = subprocess.run([sys.executable, str(BACKUP / "book_bundle.py"), "apply", "x.json", "--force"],
                       capture_output=True, text=True)
    assert r.returncode == 2
