"""Which requests record a progress milestone (#1385), through the real routes
and a real database. Only the AI provider and Stripe are stubbed.
"""

import asyncio
from datetime import datetime, timedelta, timezone

import pytest

import app.api.dependencies as deps
from app.api.endpoints import billing
from app.db import base, milestones
from app.db.user import user_key
from app.scripts.milestones_off import switch_off
from tests.test_api.test_billing_checkout import consenting, stripe_configured, stripe_stub  # noqa: F401
from tests.test_api.test_rate_limit_routes import _create_book
from tests.test_api.test_trial_chapter_questions import ANSWERS, USER, make_author  # noqa: F401

pytestmark = pytest.mark.asyncio

NOW = datetime.now(timezone.utc)
MINE = "/api/v1/users/me/milestones"


@pytest.fixture
async def new_account(reinit_db):
    """Call it once the account exists: it signed up today, after recording began."""

    async def make():
        await (await base.get_collection("app_meta")).insert_one(
            {"_id": milestones.RECORDING_FROM, "at": NOW - timedelta(days=1)}
        )
        await base.users_collection.update_one(
            user_key(USER), {"$set": {"createdAt": NOW}, "$unset": {"milestones": ""}}
        )

    return make


async def recorded():
    """The account's steps, once every write under way has finished. Dates aside."""
    while milestones._running:
        await asyncio.gather(*milestones._running)
    found = (await base.users_collection.find_one(user_key(USER))).get("milestones", {})
    return {k: v if k == "limit_reason" else "dated" for k, v in found.items()}


def limit(reason):
    return {"limit": "dated", "limit_reason": reason}


async def test_the_first_book(auth_client_factory, new_account):
    api = await auth_client_factory()
    await new_account()
    await _create_book(api)
    await _create_book(api)
    assert await recorded() == {"book": "dated"}


async def test_a_second_chapter_refused_with_generations_left(make_author, new_account):  # noqa: F811
    api, book, _ = await make_author(used="ch1")
    await new_account()
    response = await api.post(f"{book}/chapters/ch2/generate-draft", json=ANSWERS)
    assert response.status_code == 402
    assert await recorded() == limit("second_chapter")


async def test_a_second_chapter_with_no_generations_left_is_the_allowance(make_author, new_account):  # noqa: F811
    """The draft route answers 429 for the spent allowance before it looks at the chapter."""
    api, book, _ = await make_author(used="ch1")
    await new_account()
    await (await base.get_collection("usage_counters")).insert_one({"_id": f"{USER}:trial:total", "count": 5})
    response = await api.post(f"{book}/chapters/ch2/generate-draft", json=ANSWERS)
    assert response.status_code == 429
    assert await recorded() == limit("allowance")

    # A different refusal later changes nothing.
    assert (await api.post(f"{book}/chapters/ch2/generate-questions", json={"count": 3})).status_code == 402
    assert await recorded() == limit("allowance")


async def test_a_second_chapters_questions_refused(make_author, new_account):  # noqa: F811
    api, book, _ = await make_author(used="ch1")
    await new_account()
    assert (await api.post(f"{book}/chapters/ch2/generate-questions", json={"count": 3})).status_code == 402
    assert await recorded() == limit("second_chapter")


async def test_a_daily_limit_is_not_a_trial_limit(make_author, new_account, monkeypatch):  # noqa: F811
    api, book, _ = await make_author()
    monkeypatch.setattr(deps.settings, "AI_QUOTA_FREE_DAILY", 1)
    await new_account()
    codes = [
        (await api.post(f"{book}/chapters/ch1/generate-questions", json={"count": 3})).status_code
        for _ in range(2)
    ]
    assert codes[1] == 429
    assert await recorded() == {}


async def test_an_hourly_rate_limit_is_not_a_trial_limit(make_author, arm_real_rate_limiter, new_account):  # noqa: F811
    api, book, _ = await make_author()
    arm_real_rate_limiter(limit=1)
    await new_account()
    codes = [
        (await api.post(f"{book}/chapters/ch1/generate-questions", json={"count": 3})).status_code
        for _ in range(2)
    ]
    assert codes[1] == 429
    assert await recorded() == {}


@pytest.mark.parametrize("plan, expected", [("free", limit("export")), ("restricted", {})])
async def test_an_export_refused(make_author, new_account, plan, expected):  # noqa: F811
    api, _, _ = await make_author(plan=plan)
    await new_account()
    assert (await api.get("/api/v1/books/any-book/export/pdf")).status_code == 402
    assert await recorded() == expected


async def test_a_pro_export_is_no_limit(make_author, new_account):  # noqa: F811
    api, book, _ = await make_author(plan="pro")
    await new_account()
    assert (await api.get(f"{book}/export/pdf")).status_code == 200
    assert await recorded() == {}


async def test_a_checkout_stripe_opened(auth_client_factory, new_account, stripe_configured, stripe_stub):  # noqa: F811
    api = await auth_client_factory()
    await new_account()
    body = await consenting(api)
    assert await recorded() == {}
    assert (await api.post("/api/v1/billing/checkout", json=body)).status_code == 200
    assert await recorded() == {"checkout": "dated"}


async def test_agreeing_to_the_terms_is_not_a_checkout(
    auth_client_factory, new_account, stripe_configured, stripe_stub, monkeypatch  # noqa: F811
):
    api = await auth_client_factory()
    await new_account()

    def refuses(**kwargs):
        raise billing.stripe.APIConnectionError("down")

    monkeypatch.setattr(billing.stripe.checkout.Session, "create", refuses)
    assert (await api.post("/api/v1/billing/checkout", json=await consenting(api))).status_code == 502
    assert await recorded() == {}


async def save(api, book, **body):
    return await api.patch(f"{book}/chapters/ch1/content", json={"content": "<p>Text</p>", **body})


async def test_a_draft_used_and_saved(make_author, new_account):  # noqa: F811
    api, book, _ = await make_author()
    await new_account()

    assert (await save(api, book)).status_code == 200
    assert await recorded() == {}

    refused = await save(api, book, has_new_draft=True, expected_last_modified="2020-01-01T00:00:00+00:00")
    assert refused.status_code == 409
    assert await recorded() == {}

    assert (await save(api, book, has_new_draft=True)).status_code == 200
    assert await recorded() == {"used": "dated"}


async def test_a_draft_seen_is_reported_by_the_page(auth_client_factory, new_account):
    api = await auth_client_factory()
    await new_account()
    for _ in range(2):
        assert (await api.post(MINE, json={"step": "preview"})).status_code == 204
    assert await recorded() == {"preview": "dated"}


@pytest.mark.parametrize("step", ["book", "used", "limit", "checkout", "export", "anything"])
async def test_the_page_cannot_report_what_the_server_sees_itself(auth_client_factory, new_account, step):
    api = await auth_client_factory()
    await new_account()
    assert (await api.post(MINE, json={"step": step})).status_code == 422
    assert await recorded() == {}


@pytest.mark.parametrize(
    "plan, used, chapter, expected",
    [
        ("free", "ch1", "ch2", limit("second_chapter")),
        ("free", "ch1", "ch1", {}),
        ("free", None, "ch2", {}),
        ("pro", "ch1", "ch2", {}),
    ],
    ids=["another chapter", "the trial's own chapter", "no draft yet", "pro"],
)
async def test_the_trial_notice_counts_only_where_the_trial_does_not_cover_the_chapter(
    make_author, new_account, plan, used, chapter, expected  # noqa: F811
):
    api, book, _ = await make_author(plan=plan, used=used)
    await new_account()
    assert (await api.post(f"{book}/chapters/{chapter}/trial/seen")).status_code == 204
    assert await recorded() == expected


async def test_nobody_records_without_signing_in(auth_client_factory):
    await auth_client_factory()
    api = await auth_client_factory(auth=False)
    api.cookies.clear()
    assert (await api.post(MINE, json={"step": "preview"})).status_code == 401


async def test_a_failed_write_changes_no_answer(auth_client_factory, new_account, monkeypatch):
    api = await auth_client_factory()
    await new_account()

    async def broken(*args):
        raise RuntimeError("no database")

    monkeypatch.setattr(milestones, "write_milestone", broken)
    await _create_book(api)
    assert (await api.post(MINE, json={"step": "preview"})).status_code == 204
    assert await recorded() == {}


async def test_the_download_holds_them(auth_client_factory, new_account):
    api = await auth_client_factory()
    await new_account()
    await base.users_collection.update_one(
        user_key(USER), {"$set": {"milestones": {"limit": datetime(2027, 1, 4), "limit_reason": "export"}}}
    )
    token = (await api.post("/api/v1/users/me/export/token")).json()["token"]
    profile = (await api.get("/api/v1/users/me/export", params={"token": token})).json()["profile"]
    assert profile["milestones"] == {"limit": "2027-01-04", "limit_reason": "export"}

    # After an objection (#1438) it says so, and holds no dates.
    await base.users_collection.update_one(user_key(USER), {"$set": {"email": "objector@example.com"}})
    assert await switch_off(base.get_database(), "objector@example.com")
    token = (await api.post("/api/v1/users/me/export/token")).json()["token"]
    profile = (await api.get("/api/v1/users/me/export", params={"token": token})).json()["profile"]
    assert profile["milestones_off"] is True and "milestones" not in profile
