"""A save can't silently overwrite a newer answer (mobile slice 04).

Reads and saves return ``updated_at``; a save that sends the ``updated_at`` it
was based on (``expected_updated_at``, or null for "there was none") is refused
with 409 and the current answer when the stored one has changed. A save that
leaves the field out overwrites, as the web app's saves always have.
"""

from datetime import datetime, timedelta, timezone

import pytest
from bson import ObjectId

from app.db.base import get_collection
from app.schemas.ai_input import MAX_ANSWER_CHARS

pytestmark = pytest.mark.asyncio

USER = "answer-user"
CH = "ch-answer"


@pytest.fixture
async def answer(auth_client_factory):
    client = await auth_client_factory(overrides={"auth_id": USER})
    resp = await client.post("/api/v1/books/", json={
        "title": "Answers", "description": "d", "genre": "Memoir", "target_audience": "General",
    })
    book_id = resp.json()["id"]
    qid = ObjectId()
    await (await get_collection("questions")).insert_one({
        "_id": qid, "book_id": book_id, "chapter_id": CH, "user_id": USER,
        "question_text": "Where did you grow up?", "question_type": "character",
        "difficulty": "easy", "category": "general", "order": 1,
        "metadata": {"suggested_response_length": "short"},
    })
    url = f"/api/v1/books/{book_id}/chapters/{CH}/questions/{qid}/response"
    return client, url, book_id


async def _save(client, url, text, **extra):
    return await client.put(url, json={"response_text": text, **extra})


async def test_reads_and_saves_return_updated_at(answer):
    client, url, _ = answer

    saved = await _save(client, url, "By the sea.")
    read = await client.get(url)

    assert saved.status_code == 200, saved.text
    stamp = saved.json()["response"]["updated_at"]
    assert stamp
    assert read.json()["response"]["updated_at"] == stamp


async def test_a_save_based_on_the_current_answer_lands(answer):
    client, url, _ = answer
    first = (await _save(client, url, "By the sea.")).json()["response"]["updated_at"]

    second = await _save(client, url, "By the sea, in a small town.", expected_updated_at=first)

    assert second.status_code == 200, second.text
    assert second.json()["response"]["response_text"] == "By the sea, in a small town."
    assert second.json()["response"]["updated_at"] != first


async def test_a_save_based_on_an_old_answer_is_refused_with_the_current_one(answer):
    client, url, _ = answer
    first = (await _save(client, url, "By the sea.")).json()["response"]["updated_at"]
    await _save(client, url, "Typed on the web meanwhile.")  # no condition: the web

    stale = await _save(client, url, "From the phone.", expected_updated_at=first)

    assert stale.status_code == 409
    detail = stale.json()["detail"]
    assert detail["error_code"] == "ANSWER_CHANGED"
    assert detail["current"]["response_text"] == "Typed on the web meanwhile."
    assert detail["current"]["updated_at"]
    assert (await client.get(url)).json()["response"]["response_text"] == "Typed on the web meanwhile."

    # The app can then save on top of the answer it was shown.
    retried = await _save(client, url, "From the phone.",
                          expected_updated_at=detail["current"]["updated_at"])
    assert retried.status_code == 200


async def test_null_means_there_was_no_answer_yet(answer):
    client, url, _ = answer

    first = await _save(client, url, "First.", expected_updated_at=None)
    second = await _save(client, url, "Also first?", expected_updated_at=None)

    assert first.status_code == 200, first.text
    assert second.status_code == 409
    assert second.json()["detail"]["current"]["response_text"] == "First."


async def test_a_save_without_the_field_still_overwrites_as_the_web_does(answer):
    client, url, _ = answer
    await _save(client, url, "One.")
    resp = await _save(client, url, "Two.")
    assert resp.status_code == 200
    assert (await client.get(url)).json()["response"]["response_text"] == "Two."


async def test_a_timestamp_sent_with_a_zone_is_the_same_moment(answer):
    client, url, _ = answer
    stamp = (await _save(client, url, "One.")).json()["response"]["updated_at"]
    zoned = stamp if stamp.endswith(("Z", "+00:00")) else stamp + "Z"

    resp = await _save(client, url, "Two.", expected_updated_at=zoned)

    assert resp.status_code == 200, resp.text


async def test_the_conditional_save_keeps_the_edit_history(answer):
    client, url, _ = answer
    first = (await _save(client, url, "One.", expected_updated_at=None)).json()["response"]
    await _save(client, url, "Two words.", expected_updated_at=first["updated_at"])

    stored = await (await get_collection("question_responses")).find_one({"user_id": USER})
    assert [e["word_count"] for e in stored["metadata"]["edit_history"]] == [1, 2]


async def test_an_app_save_marked_completed_counts_toward_progress(answer):
    client, url, book_id = answer

    await _save(client, url, "By the sea.", status="completed", expected_updated_at=None)

    progress = await client.get(f"/api/v1/books/{book_id}/chapters/{CH}/question-answers")
    assert progress.json()["completed_count"] == 1


async def test_a_ten_minute_voice_answer_fits(answer):
    client, url, _ = answer
    # About 1,700 words of fast speech, then to the cap.
    spoken = ("and then we sailed out past the harbour wall " * 190)[:MAX_ANSWER_CHARS]
    assert len(spoken) >= 1700 * 5

    resp = await _save(client, url, spoken, status="completed")

    assert resp.status_code == 200, resp.text
    assert resp.json()["response"]["word_count"] >= 1700


async def test_the_stamp_moves_on_even_when_the_clock_has_not(answer):
    """Two saves in one millisecond (here: a stored stamp ahead of the clock)
    still get different stamps, so a save based on the first is refused."""
    client, url, _ = answer
    await _save(client, url, "By the sea.")
    ahead = (datetime.now(timezone.utc) + timedelta(hours=1)).replace(microsecond=0, tzinfo=None)
    await (await get_collection("question_responses")).update_one(
        {"user_id": USER}, {"$set": {"updated_at": ahead}},
    )
    read = (await client.get(url)).json()["response"]["updated_at"]

    landed = await _save(client, url, "By the sea, in a small town.", expected_updated_at=read)
    stale = await _save(client, url, "Inland.", expected_updated_at=read)

    assert landed.status_code == 200, landed.text
    assert landed.json()["response"]["updated_at"] != read
    assert stale.status_code == 409, stale.text
