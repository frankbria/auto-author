"""One record per voice upload, so a retry is never transcribed or charged twice
(mobile slice 04).

The phone picks an upload id for each recording and sends it again on every
retry. The first request claims ``<user>:<upload id>``; a retry of a finished
upload gets the same text back, and one that arrives while the first is still
working is told so. The record holds the transcript, never the audio, and
Mongo removes it a day after it was last written (TTL on ``expires_at``); it is
also removed with the account.
"""

import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Tuple

from pymongo.errors import DuplicateKeyError

from .base import get_collection

logger = logging.getLogger(__name__)

KEEP_FOR = timedelta(hours=24)
# A claim older than this belongs to a request that died: a live one is bounded
# well under it (the upload's deadline plus the provider's timeout), so a retry
# may take it over. Each claim also carries a token, so a request whose claim
# was taken over can neither finish nor release the new owner's.
STALE_AFTER = timedelta(minutes=15)

NEW, DONE, WORKING, OTHER_QUESTION = "new", "done", "working", "other_question"

_indexes_ensured = False


async def _collection():
    coll = await get_collection("transcription_uploads")
    global _indexes_ensured
    if not _indexes_ensured:
        await coll.create_index("expires_at", expireAfterSeconds=0)
        await coll.create_index("user_id", name="transcription_user_idx")
        _indexes_ensured = True
    return coll


def _key(user_id: str, upload_id: str) -> str:
    return f"{user_id}:{upload_id}"


async def claim_upload(
    user_id: str, upload_id: str, question_id: str
) -> Tuple[str, Optional[Dict[str, Any]]]:
    """Claim ``upload_id`` for this request.

    Returns ``(NEW, {"token": ...})`` when this request should transcribe (pass
    the token to finish or release the claim), ``(DONE, record)``
    when it was transcribed already, ``(WORKING, record)`` while another request
    is on it, and ``(OTHER_QUESTION, record)`` when the id was used for another
    question.
    """
    coll = await _collection()
    now = datetime.now(timezone.utc)
    token = uuid.uuid4().hex
    try:
        await coll.insert_one({
            "_id": _key(user_id, upload_id),
            "user_id": user_id,
            "question_id": question_id,
            "status": WORKING,
            "token": token,
            "started_at": now,
            "expires_at": now + KEEP_FOR,
        })
        return NEW, {"token": token}
    except DuplicateKeyError:
        pass

    record = await coll.find_one({"_id": _key(user_id, upload_id)})
    if record is None:  # removed between the two calls: try once more
        return await claim_upload(user_id, upload_id, question_id)
    if record.get("question_id") != question_id:
        return OTHER_QUESTION, record
    if record.get("status") == DONE:
        return DONE, record
    started = record.get("started_at")
    if started is not None and started.tzinfo is None:
        started = started.replace(tzinfo=timezone.utc)
    if started is not None and now - started > STALE_AFTER:
        taken = await coll.find_one_and_update(
            {"_id": record["_id"], "status": WORKING, "started_at": record["started_at"]},
            {"$set": {"started_at": now, "expires_at": now + KEEP_FOR, "token": token}},
        )
        if taken is not None:
            return NEW, {"token": token}
    return WORKING, record


async def finish_upload(user_id: str, upload_id: str, token: str, text: str, seconds: int) -> bool:
    """Keep the transcript for retries of the same upload. False when the claim
    is no longer this request's."""
    coll = await _collection()
    now = datetime.now(timezone.utc)
    result = await coll.update_one(
        {"_id": _key(user_id, upload_id), "status": WORKING, "token": token},
        {"$set": {"status": DONE, "text": text, "seconds": seconds,
                  "finished_at": now, "expires_at": now + KEEP_FOR},
         "$unset": {"token": ""}},
    )
    return result.modified_count == 1


async def release_upload(user_id: str, upload_id: str, token: str) -> None:
    """Give up this request's failed claim, so a retry transcribes afresh."""
    coll = await _collection()
    await coll.delete_one({"_id": _key(user_id, upload_id), "status": WORKING, "token": token})


async def delete_transcriptions(user_id: str) -> None:
    """Remove every upload record of ``user_id``, at account deletion."""
    coll = await _collection()
    await coll.delete_many({"user_id": user_id})
