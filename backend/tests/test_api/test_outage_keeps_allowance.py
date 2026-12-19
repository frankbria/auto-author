"""An AI outage on our side costs the user nothing (#1413).

When the provider refuses because our account has no credit, our key is rejected
or the model we configured is gone, it did no work and billed nothing. The user keeps the generation and,
if that request was the one that used it, the trial's one draft chapter. Any
failure the provider may have billed for stays charged.

Real routes and a real database; only the provider's answer is stubbed.
"""

import asyncio
import threading
from datetime import datetime, timezone

import httpx
import openai
import pytest

import app.api.dependencies as deps
import app.api.trial_chapter as trial
from app.db import base
from app.db.user import user_key
from app.services.ai_service import ai_service
from tests.test_api.test_rate_limit_routes import _create_book, _seed_toc, _small_toc
from tests.test_services.openai_autospec import autospec_openai_client, make_chat_completion

pytestmark = pytest.mark.asyncio

USER = "test-auth-id-123"
REQUEST = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")
ANSWERS = {"question_responses": [{"question": "Q?", "answer": "A."}]}


def _refusal(cls, status, code=None, type_=None, **body):
    return cls(
        f"Error code: {status}",
        response=httpx.Response(status, request=REQUEST),
        body={"message": "stub", "type": type_, "param": None, "code": code, **body},
    )


NO_CREDIT = _refusal(openai.RateLimitError, 429, "credit_balance_exhausted", "insufficient_quota")
PAYMENT_REQUIRED = _refusal(openai.APIStatusError, 402)
REJECTED_KEY = _refusal(openai.AuthenticationError, 401, "invalid_api_key")
KEY_NOT_ALLOWED = _refusal(openai.PermissionDeniedError, 403, "model_not_found")
MODEL_GONE = _refusal(openai.NotFoundError, 404, "model_not_found", "invalid_request_error")
OUR_REFUSALS = pytest.mark.parametrize(
    "refusal",
    [NO_CREDIT, PAYMENT_REQUIRED, REJECTED_KEY, KEY_NOT_ALLOWED, MODEL_GONE],
    ids=["no credit", "402", "rejected key", "key may not use the model", "model gone"],
)

TIMEOUT = openai.APITimeoutError(request=REQUEST)
SERVER_ERROR = _refusal(openai.InternalServerError, 500)
RATE_LIMIT = _refusal(openai.RateLimitError, 429, "rate_limit_exceeded", "requests")
# A 403 can be about what the user wrote, or about what the model answered.
FLAGGED_TEXT = _refusal(openai.PermissionDeniedError, 403, 403, metadata={"flagged_input": "x"})
STOPPED_BY_POLICY = _refusal(openai.PermissionDeniedError, 403, "misalignment_policy_violation")
OTHER_404 = _refusal(openai.NotFoundError, 404, "not_found")
OTHER_FAILURES = pytest.mark.parametrize(
    "failure",
    [TIMEOUT, SERVER_ERROR, RATE_LIMIT, FLAGGED_TEXT, STOPPED_BY_POLICY, OTHER_404],
    ids=["timeout", "server error", "rate limit", "flagged text", "stopped by policy", "other 404"],
)


@pytest.fixture
async def make_author(auth_client_factory, arm_real_ai_quota, monkeypatch):
    """make_author(plan) -> (client, book URL, the provider's ``create`` mock)."""

    async def make(plan):
        arm_real_ai_quota(limit=0)
        for name, value in {
            "PLAN_ENFORCEMENT_ENABLED": True,
            "AI_QUOTA_FREE_TOTAL": 5,
            "AI_QUOTA_FREE_DRAFT_CHAPTERS": 1,
            "AI_QUOTA_PRO_DAILY": 5,
            "AI_QUOTA_PRO_MONTHLY": 20,
        }.items():
            monkeypatch.setattr(deps.settings, name, value)
        api = await auth_client_factory(overrides={"plan": plan})
        book_id = await _create_book(api, with_summary=True)
        toc = _small_toc()
        toc["chapters"].append({**toc["chapters"][0], "id": "ch2", "title": "Next", "order": 2})
        await _seed_toc(book_id, toc)
        provider = autospec_openai_client()
        monkeypatch.setattr(ai_service, "client", provider)
        monkeypatch.setattr(ai_service, "base_delay", 0)
        return api, f"/api/v1/books/{book_id}", provider.chat.completions.create

    return make


async def _counts() -> dict:
    """Every usage counter by window: {"trial": 1} or {"day": 1, "month": 1}."""
    docs = await base._db.get_collection("usage_counters").find({"user_id": USER}).to_list(None)
    return {doc["_id"].split(":")[1]: doc["count"] for doc in docs if ":rl:" not in doc["_id"]}


async def _trial_chapters() -> list:
    """The chapters the trial is tied to, by chapter id."""
    doc = await base.users_collection.find_one(user_key(USER))
    return [key.split(":")[1] for key in doc.get("trial_draft_chapters", [])]


def _draft(api, book, chapter):
    return api.post(f"{book}/chapters/{chapter}/generate-draft", json=ANSWERS)


def _in_flight_together(create, *answers):
    """Make the provider hold each call until all of them have arrived."""
    barrier, remaining, lock = threading.Barrier(len(answers), timeout=10), list(answers), threading.Lock()

    def answer(**_):
        with lock:
            mine = remaining.pop(0)
        barrier.wait()
        if isinstance(mine, Exception):
            raise mine
        return mine

    create.side_effect = answer


# --- The generation -------------------------------------------------------


@OUR_REFUSALS
async def test_the_trial_gets_its_generation_back(make_author, refusal):
    api, book, create = await make_author("free")
    create.side_effect = refusal

    for _ in range(3):
        assert (await api.post(f"{book}/generate-questions")).status_code == 503

    assert create.call_count == 3
    assert await _counts() == {"trial": 0}


@OUR_REFUSALS
async def test_pro_gets_both_its_daily_and_monthly_generation_back(make_author, refusal):
    api, book, create = await make_author("pro")
    create.side_effect = refusal

    assert (await api.post(f"{book}/generate-questions")).status_code == 503

    assert await _counts() == {"day": 0, "month": 0}


@OTHER_FAILURES
async def test_any_other_failure_stays_charged(make_author, failure):
    api, book, create = await make_author("pro")
    create.side_effect = failure

    assert (await api.post(f"{book}/generate-questions")).status_code >= 400

    assert create.called
    assert await _counts() == {"day": 1, "month": 1}


@pytest.mark.parametrize("first", [TIMEOUT, SERVER_ERROR], ids=["timeout", "server error"])
async def test_a_refusal_after_an_attempt_that_may_be_billed_stays_charged(make_author, first):
    api, book, create = await make_author("free")
    create.side_effect = [first, NO_CREDIT]

    assert (await api.post(f"{book}/generate-questions")).status_code == 503

    assert create.call_count == 2
    assert await _counts() == {"trial": 1}


async def test_a_refusal_after_a_rate_limited_attempt_is_given_back(make_author):
    """The provider did no work for either attempt."""
    api, book, create = await make_author("free")
    create.side_effect = [RATE_LIMIT, NO_CREDIT]

    assert (await api.post(f"{book}/generate-questions")).status_code == 503

    assert await _counts() == {"trial": 0}


async def test_an_earlier_generation_is_not_given_back(make_author):
    api, book, create = await make_author("free")
    create.return_value = make_chat_completion(content="1. Who is the reader?\n2. What changes?")
    assert (await api.post(f"{book}/generate-questions")).status_code == 200
    create.side_effect = NO_CREDIT

    for _ in range(3):
        assert (await api.post(f"{book}/generate-questions")).status_code == 503

    assert await _counts() == {"trial": 1}


async def test_two_refusals_at_once_give_back_two(make_author):
    api, book, create = await make_author("free")
    create.return_value = make_chat_completion(content="1. Who is the reader?\n2. What changes?")
    assert (await api.post(f"{book}/generate-questions")).status_code == 200
    _in_flight_together(create, NO_CREDIT, NO_CREDIT)

    responses = await asyncio.gather(*(api.post(f"{book}/generate-questions") for _ in range(2)))

    assert [r.status_code for r in responses] == [503, 503]
    assert await _counts() == {"trial": 1}


async def test_one_refused_and_one_that_works_at_once_costs_one(make_author):
    api, book, create = await make_author("free")
    _in_flight_together(
        create, NO_CREDIT, make_chat_completion(content="1. Who is the reader?\n2. What changes?")
    )

    responses = await asyncio.gather(*(api.post(f"{book}/generate-questions") for _ in range(2)))

    assert sorted(r.status_code for r in responses) == [200, 503]
    assert await _counts() == {"trial": 1}


async def test_the_day_and_month_that_were_charged_are_the_ones_given_back(make_author, monkeypatch):
    """A request can start before midnight and be refused after it."""
    api, book, create = await make_author("pro")
    clock = [datetime(2026, 12, 31, 23, 59, 59, tzinfo=timezone.utc)]

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return clock[0]

    monkeypatch.setattr(deps, "datetime", Clock)

    def refuse_after_midnight(**_):
        clock[0] = datetime(2027, 1, 1, 0, 0, 1, tzinfo=timezone.utc)
        raise NO_CREDIT

    create.side_effect = refuse_after_midnight
    assert (await api.post(f"{book}/generate-questions")).status_code == 503

    docs = await base._db.get_collection("usage_counters").find({"user_id": USER}).to_list(None)
    counts = {d["_id"]: d["count"] for d in docs if ":rl:" not in d["_id"]}
    assert counts == {f"{USER}:day:2026-12-31": 0, f"{USER}:month:2026-12": 0}


async def test_a_give_back_that_fails_is_reported_and_changes_nothing_else(make_author, monkeypatch):
    """The user still hears about the outage, and the other window is given back."""
    api, book, create = await make_author("pro")
    create.side_effect = NO_CREDIT
    give_back, reported = deps.refund_usage, []

    async def day_fails(user_id, key):
        if key.startswith("day:"):
            raise ConnectionError("database went away")
        await give_back(user_id, key)

    monkeypatch.setattr(deps, "refund_usage", day_fails)
    monkeypatch.setattr(deps, "report_failure", lambda kind, *_: reported.append(kind))

    response = await api.post(f"{book}/generate-questions")

    assert response.status_code == 503
    assert response.json()["detail"]["error_code"] == "AI_PROVIDER_QUOTA_EXHAUSTED"
    assert await _counts() == {"day": 1, "month": 0}
    assert reported == ["ai-usage-refund"]


# --- The trial's draft chapter --------------------------------------------


@OUR_REFUSALS
async def test_a_refused_first_draft_leaves_the_choice_of_chapter_open(make_author, refusal):
    api, book, create = await make_author("free")
    create.side_effect = refusal
    assert (await _draft(api, book, "ch1")).status_code == 503
    assert await _trial_chapters() == []

    create.side_effect = None
    create.return_value = make_chat_completion(content="A draft.")
    assert (await _draft(api, book, "ch2")).status_code == 200

    # Still one chapter only.
    assert (await _draft(api, book, "ch1")).status_code == 402
    assert await _trial_chapters() == ["ch2"]
    assert await _counts() == {"trial": 1}


@OTHER_FAILURES
async def test_any_other_failed_first_draft_keeps_the_chapter(make_author, failure):
    api, book, create = await make_author("free")
    create.side_effect = failure
    assert (await _draft(api, book, "ch1")).status_code >= 400

    assert await _trial_chapters() == ["ch1"]
    assert (await _draft(api, book, "ch2")).status_code == 402


@pytest.mark.parametrize("first", [TIMEOUT, SERVER_ERROR], ids=["timeout", "server error"])
async def test_a_draft_refused_after_an_attempt_that_may_be_billed_frees_the_chapter_only(
    make_author, first
):
    """We may have paid for the first attempt, but the user still got no draft."""
    api, book, create = await make_author("free")
    create.side_effect = [first, NO_CREDIT]

    assert (await _draft(api, book, "ch1")).status_code == 503

    assert create.call_count == 2
    assert await _trial_chapters() == []
    assert await _counts() == {"trial": 1}


async def test_a_refused_redraft_never_releases_a_chapter_already_drafted(make_author):
    api, book, create = await make_author("free")
    create.return_value = make_chat_completion(content="A draft.")
    assert (await _draft(api, book, "ch1")).status_code == 200
    create.side_effect = NO_CREDIT

    for _ in range(2):
        assert (await _draft(api, book, "ch1")).status_code == 503

    assert await _trial_chapters() == ["ch1"]
    assert (await _draft(api, book, "ch2")).status_code == 402


async def test_a_chapter_recorded_before_this_change_is_never_released(make_author):
    """Accounts already in the database have the chapter and nothing about who claimed it."""
    api, book, create = await make_author("free")
    key = f"{book.rsplit('/', 1)[1]}:ch1"
    await base.users_collection.update_one(user_key(USER), {"$set": {"trial_draft_chapters": [key]}})
    create.side_effect = NO_CREDIT

    for _ in range(2):
        assert (await _draft(api, book, "ch1")).status_code == 503

    assert await _trial_chapters() == ["ch1"]


async def test_two_refused_first_drafts_at_once_release_the_chapter(make_author):
    api, book, create = await make_author("free")
    _in_flight_together(create, NO_CREDIT, NO_CREDIT)

    responses = await asyncio.gather(*(_draft(api, book, "ch1") for _ in range(2)))

    assert [r.status_code for r in responses] == [503, 503]
    assert await _trial_chapters() == []
    assert await _counts() == {"trial": 0}


async def test_a_refused_draft_does_not_release_a_chapter_another_request_drafted(make_author):
    """Whichever of the two claimed it, one of them delivered a draft."""
    api, book, create = await make_author("free")
    _in_flight_together(create, NO_CREDIT, make_chat_completion(content="A draft."))

    responses = await asyncio.gather(*(_draft(api, book, "ch1") for _ in range(2)))

    assert sorted(r.status_code for r in responses) == [200, 503]
    assert await _trial_chapters() == ["ch1"]
    assert (await _draft(api, book, "ch2")).status_code == 402


async def test_the_claiming_draft_is_refused_while_a_second_one_is_still_running(make_author):
    """The second finishes last, so releasing on the first's refusal would be too early."""
    api, book, create = await make_author("free")
    second_started, first_done = threading.Event(), threading.Event()
    calls = []

    def answer(**_):
        calls.append(1)
        if len(calls) == 1:
            assert second_started.wait(10)
            raise NO_CREDIT
        second_started.set()
        assert first_done.wait(10)
        return make_chat_completion(content="A draft.")

    create.side_effect = answer
    first = asyncio.create_task(_draft(api, book, "ch1"))
    while not calls:
        await asyncio.sleep(0.01)
    second = asyncio.create_task(_draft(api, book, "ch1"))

    assert (await first).status_code == 503
    assert await _trial_chapters() == ["ch1"]
    first_done.set()
    assert (await second).status_code == 200
    assert (await _draft(api, book, "ch2")).status_code == 402


async def test_a_release_that_fails_keeps_the_chapter_and_still_reports_the_outage(
    make_author, monkeypatch
):
    api, book, create = await make_author("free")
    create.side_effect = NO_CREDIT
    reported = []

    async def fails(*_):
        raise ConnectionError("database went away")

    monkeypatch.setattr(trial, "release_chapter", fails)
    monkeypatch.setattr(trial, "report_failure", lambda kind, *_: reported.append(kind))

    response = await _draft(api, book, "ch1")

    assert response.status_code == 503
    assert response.json()["detail"]["error_code"] == "AI_PROVIDER_QUOTA_EXHAUSTED"
    assert await _trial_chapters() == ["ch1"]
    assert await _counts() == {"trial": 0}
    assert reported == ["trial-draft-release"]


async def test_two_trial_chapters_are_released_one_at_a_time(make_author, monkeypatch):
    """The cap is a setting; with two, a refusal frees only its own chapter."""
    api, book, create = await make_author("free")
    monkeypatch.setattr(deps.settings, "AI_QUOTA_FREE_DRAFT_CHAPTERS", 2)
    create.return_value = make_chat_completion(content="A draft.")
    assert (await _draft(api, book, "ch1")).status_code == 200
    create.side_effect = NO_CREDIT

    assert (await _draft(api, book, "ch2")).status_code == 503

    assert await _trial_chapters() == ["ch1"]
