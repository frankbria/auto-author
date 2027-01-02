"""Upload claims for voice answers (mobile slice 04): one request per upload id.

A retry may take over a claim left longer than STALE_AFTER. Each claim carries
a token, so the request that lost it can neither finish nor release the new one.
"""

import uuid
from datetime import datetime, timedelta, timezone

import pytest

from app.db import transcriptions as records
from app.db.base import get_collection

pytestmark = pytest.mark.asyncio

USER = "voice-user"
async def test_a_request_whose_claim_was_taken_over_cannot_finish_or_release_it(reinit_db):
    """A retry may take over a claim left for longer than STALE_AFTER; the
    request that held it then neither overwrites nor deletes the new claim."""
    upload_id = str(uuid.uuid4())
    state, old = await records.claim_upload(USER, upload_id, "q1")
    assert state == records.NEW
    coll = await get_collection("transcription_uploads")
    await coll.update_one(
        {"_id": f"{USER}:{upload_id}"},
        {"$set": {"started_at": datetime.now(timezone.utc) - records.STALE_AFTER - timedelta(minutes=1)}},
    )
    state, new = await records.claim_upload(USER, upload_id, "q1")
    assert state == records.NEW and new["token"] != old["token"]

    assert await records.finish_upload(USER, upload_id, old["token"], "late", 3) is False
    await records.release_upload(USER, upload_id, old["token"])
    kept = await coll.find_one({"_id": f"{USER}:{upload_id}"})
    assert kept["status"] == records.WORKING and kept["token"] == new["token"]

    assert await records.finish_upload(USER, upload_id, new["token"], "in time", 3) is True
    assert (await coll.find_one({"_id": f"{USER}:{upload_id}"}))["text"] == "in time"

