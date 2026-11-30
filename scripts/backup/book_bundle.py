"""Check a restored backup, and pull one book back out of it (#822).

Runs inside the backend image (pymongo, bson). Connection strings come from the
environment, never from arguments, so they stay out of `ps`:

    SCRATCH_URI  the scratch mongod the dump was restored into
    LIVE_URI     the app database (read-only here unless `apply` is run)
    DATABASE_NAME

    python book_bundle.py counts                 # per-collection counts, scratch vs live
    python book_bundle.py extract <book_id> <file> [--latest]
    python book_bundle.py apply <file> [--replace-conflicts]   # into LIVE (by hand only)

A book's bundle is its `books` document plus the `questions` that name its id
and the `question_responses` / `question_ratings` of those questions. `apply`
upserts each document by `_id`, so it restores a deleted or damaged book and
leaves every other document alone. It prints counts only, never document text.

A question regenerated after the backup keeps its `_id` but loses its response,
and a new answer gets a new `_id` with the same (question_id, user_id), which
the unique `question_user_idx` on responses and ratings allows only once. So
`apply` first looks for live responses/ratings that would collide with the
bundle's and, before writing anything, stops and counts them; rerun with
`--replace-conflicts` to delete those newer live rows (answers given after the
backup) and put the backed-up ones in their place.
"""

from __future__ import annotations

import os
import sys

BOOK_COLLECTIONS = ("questions", "question_responses", "question_ratings")


def _db(uri_var: str):
    from pymongo import MongoClient

    uri = os.environ.get(uri_var)
    if not uri:
        raise SystemExit(f"{uri_var} is not set")
    return MongoClient(uri, serverSelectionTimeoutMS=20000)[os.environ["DATABASE_NAME"]]


def counts() -> int:
    scratch, live = _db("SCRATCH_URI"), _db("LIVE_URI")
    names = sorted(set(scratch.list_collection_names()) | set(live.list_collection_names()))
    missing = []
    print(f"{'collection':32} {'restored':>10} {'live now':>10}")
    for name in names:
        restored = scratch[name].estimated_document_count() if name in scratch.list_collection_names() else None
        now = live[name].estimated_document_count()
        print(f"{name:32} {'-' if restored is None else restored:>10} {now:>10}")
        # Live keeps changing after the dump, so counts may drift; a collection
        # with data live and nothing restored is a real failure.
        if now and not restored:
            missing.append(name)
    if missing:
        print("restored nothing for: " + ", ".join(missing))
        return 1
    return 0


def _bundle(db, book_id: str) -> dict:
    from bson import ObjectId

    book = db.books.find_one({"_id": ObjectId(book_id)})
    if book is None:
        raise SystemExit(f"book {book_id} is not in this database")
    questions = list(db.questions.find({"book_id": book_id}))
    ids = [str(q["_id"]) for q in questions]
    return {
        "books": [book],
        "questions": questions,
        "question_responses": list(db.question_responses.find({"question_id": {"$in": ids}})),
        "question_ratings": list(db.question_ratings.find({"question_id": {"$in": ids}})),
    }


def extract(book_id: str, path: str, latest: bool = False) -> int:
    from bson import json_util

    scratch = _db("SCRATCH_URI")
    if latest:
        newest = scratch.books.find_one(sort=[("updated_at", -1)])
        if newest is None:
            raise SystemExit("the restored database has no books")
        book_id = str(newest["_id"])
    bundle = _bundle(scratch, book_id)
    with open(path, "w") as out:
        out.write(json_util.dumps(bundle))
    in_live = _db("LIVE_URI").books.count_documents({"_id": bundle["books"][0]["_id"]})
    print(f"book {book_id}: " + ", ".join(f"{k}={len(v)}" for k, v in bundle.items())
          + f"; present in live: {'yes' if in_live else 'no'}")
    return 0


UNIQUE_PER_QUESTION_USER = ("question_responses", "question_ratings")


def conflicts(bundle: dict, live) -> list:
    """Live (collection, _id) rows that share a bundle row's (question_id, user_id)."""
    found = []
    for name in UNIQUE_PER_QUESTION_USER:
        for doc in bundle.get(name, []):
            other = live[name].find_one(
                {"question_id": doc["question_id"], "user_id": doc["user_id"], "_id": {"$ne": doc["_id"]}},
                {"_id": 1},
            )
            if other is not None:
                found.append((name, other["_id"]))
    return found


def apply_bundle(bundle: dict, live, replace_conflicts: bool = False) -> int:
    clashes = conflicts(bundle, live)
    if clashes and not replace_conflicts:
        for name in UNIQUE_PER_QUESTION_USER:
            n = sum(1 for c, _ in clashes if c == name)
            if n:
                print(f"{name}: {n} newer live row(s) for the same question and user")
        print("nothing written; rerun with --replace-conflicts to replace them with the backed-up rows")
        return 1
    for name, _id in clashes:
        live[name].delete_one({"_id": _id})
    if clashes:
        print(f"replaced {len(clashes)} conflicting live row(s)")
    for name, docs in bundle.items():
        for doc in docs:
            live[name].replace_one({"_id": doc["_id"]}, doc, upsert=True)
        print(f"{name}: upserted {len(docs)}")
    return 0


def apply(path: str, replace_conflicts: bool = False) -> int:
    from bson import json_util

    with open(path) as src:
        bundle = json_util.loads(src.read())
    return apply_bundle(bundle, _db("LIVE_URI"), replace_conflicts)


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[1] == "counts" and len(argv) == 2:
        return counts()
    if len(argv) >= 4 and argv[1] == "extract":
        return extract(argv[2], argv[3], latest="--latest" in argv[4:])
    if argv[1:2] == ["apply"] and len(argv) in (3, 4):
        if len(argv) == 4 and argv[3] != "--replace-conflicts":
            print(__doc__, file=sys.stderr)
            return 2
        return apply(argv[2], replace_conflicts=len(argv) == 4)
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
