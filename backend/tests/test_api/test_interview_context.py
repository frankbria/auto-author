"""The interview sees the book it belongs to, and the questions asked elsewhere in it (#1453)."""

from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

import pytest
from bson import ObjectId

from app.db.base import get_collection

AI_METHOD = "app.services.ai_service.ai_service.generate_chapter_questions"
pytestmark = pytest.mark.asyncio


async def _book(api) -> str:
    created = await api.post("/api/v1/books/", json={"title": "Night Shift", "target_audience": "ward managers"})
    book_id = created.json()["id"]
    await (await get_collection("books")).update_one({"_id": ObjectId(book_id)}, {"$set": {
        "summary": "Eleven years of running a ward at night.",
        "question_responses": {"responses": [{"question": "Who is it for?", "answer": "New managers."}]},
        "table_of_contents": {"chapters": [
            {"id": "c1", "title": "Two People Called in Sick", "description": "Staffing a short shift.",
             "subchapters": [{"id": "s1", "title": "Who to Ring First"}]},
            {"id": "c2", "title": "When the Consultant Is Wrong"},
        ]},
    }})
    return book_id


async def _asked(book_id: str, chapter: str, text: str, minutes_ago: int) -> None:
    await (await get_collection("questions")).insert_one({
        "book_id": book_id, "chapter_id": chapter, "user_id": "whoever", "question_text": text,
        "created_at": datetime.now(timezone.utc) - timedelta(minutes=minutes_ago),
    })


async def test_the_prompt_has_the_book_the_chapter_and_the_newest_questions_from_elsewhere(auth_client_factory):
    api = await auth_client_factory()
    book_id = await _book(api)
    for n in range(35):
        await _asked(book_id, "c2", f"Number {n:02d} from the other chapter?", minutes_ago=n)
    await _asked(str(ObjectId()), "c2", "Asked in a different manuscript?", minutes_ago=0)

    model = AsyncMock(return_value=[
        {"question_text": f"What happened on night {n} of the winter?", "question_type": "character"} for n in range(6)
    ])
    with patch(AI_METHOD, new=model):
        made = await api.post(f"/api/v1/books/{book_id}/chapters/c1/generate-questions", json={})

    assert made.status_code == 200, made.text
    questions = made.json()["questions"]
    assert [q["difficulty"] for q in questions] == ["medium"] * 6, "six by default"
    prompt = model.await_args.args[0]
    for said in ("Eleven years of running a ward at night.", "ward managers", "Staffing a short shift.",
                 "Who is it for? New managers.", "Who to Ring First; When the Consultant Is Wrong"):
        assert said in prompt
    assert "Number 00" in prompt and "Number 29" in prompt
    assert "Number 30" not in prompt and "different manuscript" not in prompt


async def test_a_replacement_is_told_its_own_chapters_questions_first(auth_client_factory):
    api = await auth_client_factory()
    book_id = await _book(api)
    first = [{"question_text": f"What happened on night {n} of the winter?", "question_type": "plot"} for n in range(6)]
    with patch(AI_METHOD, new=AsyncMock(return_value=first)):
        made = await api.post(f"/api/v1/books/{book_id}/chapters/c1/generate-questions", json={})
    for n in range(35):
        await _asked(book_id, "c2", f"Number {n:02d} from the other chapter?", minutes_ago=n)

    model = AsyncMock(return_value=[{"question_text": "Who did you ring first that night?", "question_type": "plot"}])
    with patch(AI_METHOD, new=model):
        question = made.json()["questions"][0]["id"]
        replaced = await api.post(f"/api/v1/books/{book_id}/chapters/c1/questions/{question}/regenerate", json={})

    assert replaced.status_code == 200, replaced.text
    prompt = model.await_args.args[0]
    assert all(q["question_text"] in prompt for q in first)
    assert prompt.count("from the other chapter?") == 24
