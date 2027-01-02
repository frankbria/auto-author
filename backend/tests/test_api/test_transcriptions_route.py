"""Voice answers (mobile slice 04): a recording in, its text out, the audio gone.

The provider call is replaced by a stand-in that records what it was given;
everything else (auth, ownership, the retry records, the minutes counters and
the temp file) is the real thing against the test database.
"""

import asyncio
import os
import stat
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest
from bson import ObjectId

from app.api.endpoints import transcriptions as route
from app.core.config import settings
from app.db import transcriptions as records
from app.db.base import get_collection
from app.services.transcription_service import Transcript, TranscriptionFailed
from tests.audio_files import REAL_M4A, mp4, wav

pytestmark = pytest.mark.asyncio

USER = "voice-user"
CH = "ch-voice"
SAID = "I grew up by the sea, and every summer we fixed boats."


class Provider:
    """Stands in for the transcription call; remembers each file it was given."""

    def __init__(self):
        self.calls = []
        self.fail = None
        self.provider_seconds = None

    async def __call__(self, path, audio_format):
        st = os.stat(path)
        self.calls.append({
            "path": path,
            "format": audio_format,
            "existed": os.path.exists(path),
            "private": stat.S_IMODE(st.st_mode) == 0o600,
            "size": st.st_size,
        })
        if self.fail:
            raise self.fail
        return Transcript(text=SAID, provider_seconds=self.provider_seconds)


@pytest.fixture
def provider(monkeypatch):
    fake = Provider()
    monkeypatch.setattr(route, "transcribe", fake)
    return fake


@pytest.fixture
def metered():
    """Count minutes: tests run with auth bypass on, which skips metering."""
    with patch.object(settings, "BYPASS_AUTH", False), \
            patch.object(settings, "E2E_EXEMPT_EMAILS", ""), \
            patch.object(settings, "TRANSCRIPTION_TRIAL_TOTAL_SECONDS", 5), \
            patch.object(settings, "TRANSCRIPTION_PRO_DAILY_SECONDS", 5):
        yield


async def _book(client) -> str:
    resp = await client.post("/api/v1/books/", json={
        "title": "Voice", "description": "d", "genre": "Memoir", "target_audience": "General",
    })
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def _question(book_id: str, user_id: str = USER, chapter_id: str = CH) -> str:
    questions = await get_collection("questions")
    qid = ObjectId()
    await questions.insert_one({
        "_id": qid, "book_id": book_id, "chapter_id": chapter_id, "user_id": user_id,
        "question_text": "Where did you grow up?", "question_type": "character",
        "difficulty": "easy", "category": "general", "order": 1,
        "metadata": {"suggested_response_length": "short"},
    })
    return str(qid)


@pytest.fixture
async def author(auth_client_factory):
    client = await auth_client_factory(overrides={"auth_id": USER, "plan": "free"})
    book_id = await _book(client)
    question_id = await _question(book_id)
    return client, book_id, question_id


def _url(book_id, question_id, upload_id=None, chapter_id=CH):
    upload_id = upload_id or str(uuid.uuid4())
    return (f"/api/v1/books/{book_id}/chapters/{chapter_id}/questions/{question_id}"
            f"/transcriptions?upload_id={upload_id}")


async def _send(client, url, body=REAL_M4A, content_type="audio/mp4"):
    return await client.post(url, content=body, headers={"Content-Type": content_type})


async def _usage():
    coll = await get_collection("usage_counters")
    return {doc["_id"]: doc["count"] async for doc in coll.find({"user_id": USER})}


async def _records():
    coll = await get_collection("transcription_uploads")
    return [doc async for doc in coll.find({"user_id": USER})]


def _code(resp):
    return resp.json()["detail"]["error_code"]


# --- the recording becomes text, and is gone ----------------------------------

async def test_a_recording_comes_back_as_text_for_the_person_to_check(author, provider):
    client, book_id, question_id = author

    resp = await _send(client, _url(book_id, question_id))

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["text"] == SAID
    assert body["seconds"] == 3  # 2.0x seconds, rounded up
    assert body["repeated"] is False
    # Nothing is saved to the answer by transcribing.
    responses = await get_collection("question_responses")
    assert await responses.count_documents({}) == 0


async def test_the_audio_is_in_one_private_temp_file_that_is_gone_after(author, provider):
    client, book_id, question_id = author

    await _send(client, _url(book_id, question_id))

    call = provider.calls[0]
    assert call["existed"] and call["private"]
    assert call["size"] == len(REAL_M4A)
    assert call["format"] == "m4a"
    assert not os.path.exists(call["path"])


@pytest.mark.parametrize("failure, status", [
    (TranscriptionFailed(), 502),
    (TranscriptionFailed(timed_out=True), 504),
    (RuntimeError("anything else"), 500),
])
async def test_the_audio_is_gone_after_a_failure_too(author, provider, failure, status):
    client, book_id, question_id = author
    provider.fail = failure

    resp = await _send(client, _url(book_id, question_id))

    assert resp.status_code == status
    if status != 500:
        assert _code(resp) == "TRANSCRIPTION_FAILED"

    assert not os.path.exists(provider.calls[0]["path"])


async def test_the_audio_is_gone_after_every_refusal(author, provider, monkeypatch):
    client, book_id, question_id = author
    made = []
    real_mkstemp = route.tempfile.mkstemp

    def recording_mkstemp(*a, **kw):
        fd, path = real_mkstemp(*a, **kw)
        made.append(path)
        return fd, path

    monkeypatch.setattr(route.tempfile, "mkstemp", recording_mkstemp)

    too_long = await _send(client, _url(book_id, question_id), mp4(seconds=700))
    unreadable = await _send(client, _url(book_id, question_id), b"not audio" * 50)
    async def chunked():  # no Content-Length: the cap is met while streaming
        for start in range(0, len(REAL_M4A), 512):
            yield REAL_M4A[start:start + 512]

    with patch.object(settings, "TRANSCRIPTION_MAX_UPLOAD_BYTES", 1000):
        too_big = await client.post(_url(book_id, question_id), content=chunked())
    assert (too_long.status_code, unreadable.status_code, too_big.status_code) == (413, 415, 413)

    assert len(made) == 3
    assert not any(os.path.exists(p) for p in made)
    assert provider.calls == []


async def test_nothing_of_the_audio_is_stored(author, provider):
    client, book_id, question_id = author

    await _send(client, _url(book_id, question_id))

    (record,) = await _records()
    assert set(record) <= {"_id", "user_id", "question_id", "status", "started_at",
                           "expires_at", "text", "seconds", "finished_at"}
    assert not any(isinstance(v, (bytes, bytearray)) for v in record.values())
    usage = await get_collection("usage_counters")
    async for doc in usage.find({"user_id": USER}):
        assert set(doc) <= {"_id", "user_id", "count", "expires_at"}


async def test_neither_the_audio_nor_its_text_is_logged(author, provider, caplog):
    client, book_id, question_id = author
    caplog.set_level("INFO")

    await _send(client, _url(book_id, question_id))

    assert SAID not in caplog.text
    assert "Voice answer transcribed" in caplog.text


# --- a retry is never transcribed or charged twice ----------------------------

async def test_a_retry_with_the_same_upload_id_is_not_transcribed_or_charged_again(
        author, provider, metered):
    client, book_id, question_id = author
    url = _url(book_id, question_id)

    first = await _send(client, url)
    charged = await _usage()
    second = await _send(client, url)

    assert first.status_code == second.status_code == 200
    assert second.json()["text"] == SAID
    assert second.json()["repeated"] is True
    assert len(provider.calls) == 1
    assert await _usage() == charged == {f"{USER}:tx:trial:total": 3}


async def test_a_retry_while_the_first_is_still_working_is_told_to_wait(author, provider):
    client, book_id, question_id = author
    upload_id = str(uuid.uuid4())
    await route.claim_upload(USER, upload_id, question_id)  # the first request, mid-flight

    resp = await _send(client, _url(book_id, question_id, upload_id))

    assert resp.status_code == 409
    assert _code(resp) == "TRANSCRIPTION_IN_PROGRESS"
    assert resp.headers["Retry-After"] == "5"
    assert provider.calls == []


async def test_a_failed_upload_can_be_retried_with_the_same_id(author, provider, metered):
    client, book_id, question_id = author
    url = _url(book_id, question_id)
    provider.fail = TranscriptionFailed()

    failed = await _send(client, url)
    assert failed.status_code == 502
    assert await _usage() == {f"{USER}:tx:trial:total": 0}  # given back
    assert await _records() == []

    provider.fail = None
    retried = await _send(client, url)
    assert retried.status_code == 200
    assert retried.json()["repeated"] is False
    assert await _usage() == {f"{USER}:tx:trial:total": 3}


async def test_an_upload_id_cannot_be_reused_for_another_question(author, provider):
    client, book_id, question_id = author
    other_question = await _question(book_id)
    upload_id = str(uuid.uuid4())

    await _send(client, _url(book_id, question_id, upload_id))
    resp = await _send(client, _url(book_id, other_question, upload_id))

    assert resp.status_code == 409
    assert _code(resp) == "UPLOAD_ID_REUSED"
    assert len(provider.calls) == 1


@pytest.mark.parametrize("bad", ["", "abc", "1234", "../../etc"])
async def test_the_upload_id_must_be_a_uuid(author, provider, bad):
    client, book_id, question_id = author
    resp = await _send(client, _url(book_id, question_id, bad or "%20"))
    assert resp.status_code == 422
    assert provider.calls == []


# --- limits on the server -----------------------------------------------------

async def test_a_recording_over_ten_minutes_is_refused_before_the_provider(author, provider, metered):
    client, book_id, question_id = author

    resp = await _send(client, _url(book_id, question_id), mp4(seconds=602))

    assert resp.status_code == 413
    assert _code(resp) == "RECORDING_TOO_LONG"
    assert resp.headers["X-Transcription-Max-Seconds"] == "600"
    assert provider.calls == []
    assert await _usage() == {}
    assert await _records() == []  # the claim is given up too


async def test_ten_minutes_exactly_is_accepted(author, provider):
    client, book_id, question_id = author
    resp = await _send(client, _url(book_id, question_id), mp4(seconds=600))
    assert resp.status_code == 200, resp.text
    assert resp.json()["seconds"] == 600


async def test_a_recording_forged_to_look_short_is_measured_and_refused(author, provider):
    client, book_id, question_id = author
    forged = mp4(seconds=900, mvhd_seconds=30, mdhd_seconds=30, stts_seconds=30)
    resp = await _send(client, _url(book_id, question_id), forged)
    assert resp.status_code == 413
    assert provider.calls == []


async def test_a_declared_body_over_the_size_cap_is_refused_before_reading(author, provider):
    client, book_id, question_id = author
    with patch.object(settings, "TRANSCRIPTION_MAX_UPLOAD_BYTES", 1000):
        resp = await client.post(_url(book_id, question_id), content=REAL_M4A,
                                 headers={"Content-Length": str(len(REAL_M4A))})
    assert resp.status_code == 413
    assert _code(resp) == "RECORDING_TOO_LARGE"
    assert await _records() == []


async def test_wav_is_accepted_and_other_formats_are_not(author, provider):
    client, book_id, question_id = author

    ok = await _send(client, _url(book_id, question_id), wav(seconds=1.5), "audio/wav")
    empty = await _send(client, _url(book_id, question_id), b"")
    ogg = await _send(client, _url(book_id, question_id), b"OggS" + b"\0" * 200, "audio/ogg")

    assert ok.status_code == 200 and ok.json()["seconds"] == 2
    assert provider.calls[0]["format"] == "wav"
    assert empty.status_code == 400
    assert ogg.status_code == 415 and _code(ogg) == "RECORDING_UNREADABLE"


async def test_the_content_type_header_is_not_trusted(author, provider):
    client, book_id, question_id = author
    resp = await _send(client, _url(book_id, question_id), b"\0" * 500, "audio/mp4")
    assert resp.status_code == 415


# --- minutes: their own allowance ----------------------------------------------

async def test_the_trial_refusal_is_its_own_and_sells_nothing(author, provider, metered):
    client, book_id, question_id = author

    first = await _send(client, _url(book_id, question_id))  # 3 of 5 seconds
    second = await _send(client, _url(book_id, question_id))  # would be 6

    assert first.status_code == 200 and first.json()["seconds_left"] == 2
    assert second.status_code == 429
    detail = second.json()["detail"]
    assert detail["error_code"] == "TRANSCRIPTION_MINUTES_USED"
    assert second.headers["X-Transcription-Period"] == "trial"
    assert second.headers["X-Transcription-Left-Seconds"] == "2"
    words = detail["error"].lower()
    for selling in ("upgrade", "buy", "purchase", "pro ", "subscribe", "plan"):
        assert selling not in words
    assert "type" in words  # says what still works
    assert len(provider.calls) == 1
    assert await _usage() == {f"{USER}:tx:trial:total": 3}  # the refused one given back


async def test_pro_minutes_are_per_day(auth_client_factory, provider, metered):
    client = await auth_client_factory(overrides={"auth_id": USER, "plan": "pro"})
    book_id = await _book(client)
    question_id = await _question(book_id)

    await _send(client, _url(book_id, question_id))
    refused = await _send(client, _url(book_id, question_id))

    assert refused.status_code == 429
    assert refused.headers["X-Transcription-Period"] == "day"
    assert "midnight UTC" in refused.json()["detail"]["error"]
    (key,) = await _usage()
    assert key.startswith(f"{USER}:tx:day:")


async def test_minutes_do_not_touch_the_ai_allowance(author, provider, metered):
    client, book_id, question_id = author
    await _send(client, _url(book_id, question_id))
    assert all(":tx:" in key for key in await _usage())


async def test_a_restricted_account_gets_no_minutes_and_no_sales_pitch(
        auth_client_factory, provider, metered):
    client = await auth_client_factory(overrides={"auth_id": USER, "plan": "restricted"})
    book_id = await _book(client)
    question_id = await _question(book_id)

    resp = await _send(client, _url(book_id, question_id))

    assert resp.status_code == 403
    assert _code(resp) == "TRANSCRIPTION_NOT_AVAILABLE"
    assert "upgrade" not in resp.json()["detail"]["error"].lower()
    assert provider.calls == []


async def test_the_providers_longer_count_is_what_is_charged(author, provider, metered):
    client, book_id, question_id = author
    provider.provider_seconds = 4.2

    resp = await _send(client, _url(book_id, question_id))

    assert resp.json()["seconds"] == 5
    assert await _usage() == {f"{USER}:tx:trial:total": 5}


# --- only your own ------------------------------------------------------------

async def test_another_persons_book_is_refused_before_anything_is_read(auth_client_factory, provider):
    owner = await auth_client_factory(overrides={"auth_id": USER})
    other = await auth_client_factory(overrides={"auth_id": "someone-else"})
    book_id = await _book(owner)
    question_id = await _question(book_id)

    resp = await _send(other, _url(book_id, question_id))

    assert resp.status_code == 403
    assert provider.calls == []


async def test_a_question_from_another_chapter_or_person_is_not_found(author, provider):
    client, book_id, question_id = author
    theirs = await _question(book_id, user_id="someone-else")

    wrong_chapter = await _send(client, _url(book_id, question_id, chapter_id="other-ch"))
    not_mine = await _send(client, _url(book_id, theirs))
    missing_book = await _send(client, _url(str(ObjectId()), question_id))

    assert wrong_chapter.status_code == 404
    assert not_mine.status_code == 404
    assert missing_book.status_code == 404
    assert provider.calls == []


async def test_it_is_rate_limited_like_the_ai_routes(author, provider, arm_real_rate_limiter):
    client, book_id, question_id = author
    arm_real_rate_limiter(1)

    await _send(client, _url(book_id, question_id))
    resp = await _send(client, _url(book_id, question_id))

    assert resp.status_code == 429
    assert "Retry-After" in resp.headers
    assert len(provider.calls) == 1


async def test_the_records_go_with_the_account(author, provider):
    from app.db.transcriptions import delete_transcriptions

    client, book_id, question_id = author
    await _send(client, _url(book_id, question_id))
    assert len(await _records()) == 1

    await delete_transcriptions(USER)

    assert await _records() == []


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


async def test_an_upload_that_never_finishes_arriving_is_refused_and_released(author, provider, metered):
    client, book_id, question_id = author
    upload_id = str(uuid.uuid4())

    async def trickle():
        yield REAL_M4A[:100]
        await asyncio.sleep(1)
        yield REAL_M4A[100:]

    with patch.object(route, "RECEIVE_DEADLINE_SECONDS", 0.2):
        resp = await client.post(
            _url(book_id, question_id, upload_id), content=trickle(),
            headers={"Content-Type": "audio/mp4"},
        )

    assert resp.status_code == 408, resp.text
    assert provider.calls == []
    assert await _records() == []
    assert await _usage() in ({}, {f"{USER}:tx:trial:total": 0})
