"""The free trial covers one chapter's interview as well as its draft (#1418).

Someone who had used their draft chapter could generate a second chapter's
questions, answer them all, and only then hear that its draft needs Pro.

Real routes and a real database; only the provider's answer is stubbed.
"""

import json

import pytest

import app.api.dependencies as deps
from app.db import base
from app.db.user import user_key
from app.services.ai_service import ai_service
from tests.test_api.test_rate_limit_routes import _create_book, _seed_toc, _small_toc
from tests.test_services.openai_autospec import autospec_openai_client, make_chat_completion

pytestmark = pytest.mark.asyncio

USER = "test-auth-id-123"
ANSWERS = {"question_responses": [{"question": "Q?", "answer": "A."}]}
QUESTION_ROUTES = pytest.mark.parametrize(
    "route",
    ["generate-questions", "regenerate-questions", "questions/000000000000000000000000/regenerate"],
)


@pytest.fixture
async def make_author(auth_client_factory, arm_real_ai_quota, monkeypatch):
    """make_author(plan, used) -> (client, book URL, the provider's ``create`` mock)."""

    async def make(plan="free", used=None, **settings):
        arm_real_ai_quota(limit=0)
        for name, value in {
            "PLAN_ENFORCEMENT_ENABLED": True,
            "AI_QUOTA_FREE_TOTAL": 5,
            "AI_QUOTA_FREE_DRAFT_CHAPTERS": 1,
            **settings,
        }.items():
            monkeypatch.setattr(deps.settings, name, value)
        api = await auth_client_factory(overrides={"plan": plan})
        book_id = await _create_book(api, with_summary=True)
        toc = _small_toc()
        toc["chapters"].append({**toc["chapters"][0], "id": "ch2", "title": "Next", "order": 2})
        await _seed_toc(book_id, toc)
        if used:
            await base.users_collection.update_one(
                user_key(USER), {"$set": {"trial_draft_chapters": [f"{book_id}:{used}"]}}
            )
        provider = autospec_openai_client()
        provider.chat.completions.create.return_value = make_chat_completion(
            json.dumps([{"question_text": "What should a reader do first here?", "question_type": "theme"}])
        )
        monkeypatch.setattr(ai_service, "client", provider)
        monkeypatch.setattr(ai_service, "base_delay", 0)
        return api, f"/api/v1/books/{book_id}", provider.chat.completions.create

    return make


async def _generations_used():
    counter = await base.get_collection("usage_counters")
    doc = await counter.find_one({"_id": f"{USER}:trial:total"})
    return doc["count"] if doc else 0


async def _needs_pro(api, book, chapter):
    response = await api.get(f"{book}/chapters/{chapter}/trial")
    assert response.status_code == 200, response.text
    return response.json()["needs_pro"]


@QUESTION_ROUTES
async def test_another_chapters_questions_need_pro_and_cost_nothing(make_author, route):
    api, book, provider = await make_author(used="ch1")

    response = await api.post(f"{book}/chapters/ch2/{route}", json={"count": 3})

    assert response.status_code == 402, response.text
    assert "one chapter" in response.json()["detail"]["error"]
    assert provider.call_count == 0
    assert await _generations_used() == 0
    assert await _needs_pro(api, book, "ch2") is True


async def test_the_refusal_is_about_the_chapter_even_with_no_generations_left(make_author):
    """A quota answer would send them looking for more generations, which wouldn't help."""
    api, book, _ = await make_author(used="ch1")
    counter = await base.get_collection("usage_counters")
    await counter.insert_one({"_id": f"{USER}:trial:total", "count": 5})

    response = await api.post(f"{book}/chapters/ch2/generate-questions", json={"count": 3})

    assert response.status_code == 402, response.text
    assert await _generations_used() == 5


@pytest.mark.parametrize(
    "plan, used, settings",
    [
        ("free", None, {}),
        ("free", "ch2", {}),
        ("pro", "ch1", {}),
        ("free", "ch1", {"AI_QUOTA_FREE_DRAFT_CHAPTERS": 2}),
        ("free", "ch1", {"AI_QUOTA_FREE_DRAFT_CHAPTERS": 0}),
        ("free", "ch1", {"PLAN_ENFORCEMENT_ENABLED": False}),
    ],
    ids=["no draft yet", "own draft chapter", "pro", "a slot left", "no cap", "enforcement off"],
)
async def test_everyone_else_still_gets_questions(make_author, plan, used, settings):
    api, book, provider = await make_author(plan, used, **settings)

    assert await _needs_pro(api, book, "ch2") is False
    response = await api.post(f"{book}/chapters/ch2/generate-questions", json={"count": 3})

    assert response.status_code == 200, response.text
    assert provider.call_count >= 1


async def test_generating_questions_never_uses_up_the_trials_chapter(make_author):
    api, book, _ = await make_author()

    for chapter in ("ch1", "ch2"):
        response = await api.post(f"{book}/chapters/{chapter}/generate-questions", json={"count": 3})
        assert response.status_code == 200, response.text

    user = await base.users_collection.find_one(user_key(USER))
    assert not user.get("trial_draft_chapters")


async def test_answers_already_given_stay_readable_and_editable(make_author):
    api, book, _ = await make_author()
    made = await api.post(f"{book}/chapters/ch2/generate-questions", json={"count": 3})
    question = made.json()["questions"][0]["id"]
    await base.users_collection.update_one(
        user_key(USER), {"$set": {"trial_draft_chapters": [f"{book.rsplit('/', 1)[1]}:ch1"]}}
    )
    assert await _needs_pro(api, book, "ch2") is True

    saved = await api.put(
        f"{book}/chapters/ch2/questions/{question}/response",
        json={"response_text": "Still mine to change.", "status": "draft"},
    )
    listed = await api.get(f"{book}/chapters/ch2/questions")

    assert saved.status_code == 200, saved.text
    assert question in [q["id"] for q in listed.json()["questions"]]


async def test_a_draft_uses_the_chapter_and_an_outage_gives_it_back(make_author):
    from tests.test_api.test_outage_keeps_allowance import NO_CREDIT

    api, book, provider = await make_author()
    provider.side_effect = NO_CREDIT
    refused = await api.post(f"{book}/chapters/ch1/generate-draft", json=ANSWERS)
    assert refused.status_code == 503, refused.text
    assert await _needs_pro(api, book, "ch2") is False

    provider.side_effect = None
    provider.return_value = make_chat_completion("A draft. " * 50)
    drafted = await api.post(f"{book}/chapters/ch1/generate-draft", json=ANSWERS)
    assert drafted.status_code == 200, drafted.text
    assert await _needs_pro(api, book, "ch2") is True
    assert await _needs_pro(api, book, "ch1") is False
