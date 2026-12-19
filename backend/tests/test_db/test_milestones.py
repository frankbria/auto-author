"""Progress milestones (#1385): what is recorded, once, for whom and for how long.

Against a real MongoDB. The limits are the owner's decision of 2026-12-19: five
dates, the first 30 days after sign-up, deleted 180 days after it.
"""

import asyncio
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI

from app import main
from app.db import base, milestones
from app.db.milestones import purge_old_milestones, start_recording, write_milestone
from app.db.user import delete_user, user_key
from tests.user_docs import insert_user

pytestmark = pytest.mark.asyncio

SIGNED_UP = datetime(2027, 1, 4, 15, 30, tzinfo=timezone.utc)
DAY = timedelta(days=1)


@pytest.fixture
async def recording(reinit_db):
    """Recording began the day before SIGNED_UP."""
    await (await base.get_collection("app_meta")).insert_one(
        {"_id": milestones.RECORDING_FROM, "at": SIGNED_UP - DAY}
    )


async def stored(auth_id):
    return (await base.users_collection.find_one(user_key(auth_id))).get("milestones")


def midnight(when):
    return when.replace(hour=0, minute=0, second=0, microsecond=0, tzinfo=None)


async def test_each_step_keeps_its_first_date_and_only_the_date(recording):
    user = await insert_user(createdAt=SIGNED_UP)
    for step in ("book", "preview", "used", "checkout"):
        assert await write_milestone(user, step, now=SIGNED_UP + DAY)
        assert not await write_milestone(user, step, now=SIGNED_UP + 2 * DAY)
    first = midnight(SIGNED_UP + DAY)
    assert await stored(user) == {"book": first, "preview": first, "used": first, "checkout": first}


async def test_the_first_limit_keeps_its_reason(recording):
    user = await insert_user(createdAt=SIGNED_UP)
    assert await write_milestone(user, "limit", "export", now=SIGNED_UP)
    assert not await write_milestone(user, "limit", "allowance", now=SIGNED_UP + DAY)
    assert await stored(user) == {"limit": midnight(SIGNED_UP), "limit_reason": "export"}


async def test_two_requests_at_once_record_one(recording):
    user = await insert_user(createdAt=SIGNED_UP)
    wrote = await asyncio.gather(*(
        write_milestone(user, "limit", reason, now=SIGNED_UP)
        for reason in ("export", "allowance", "second_chapter") * 4
    ))
    assert sum(wrote) == 1


async def test_nothing_is_recorded_once_30_days_have_passed(recording):
    user = await insert_user(createdAt=SIGNED_UP)
    assert not await write_milestone(user, "book", now=SIGNED_UP + 30 * DAY)
    assert await stored(user) is None
    assert await write_milestone(user, "book", now=SIGNED_UP + 30 * DAY - timedelta(seconds=1))


async def test_accounts_made_before_recording_began_are_left_alone(recording):
    old = await insert_user(createdAt=SIGNED_UP - DAY - timedelta(seconds=1))
    edge = await insert_user(createdAt=SIGNED_UP - DAY)
    assert not await write_milestone(old, "book", now=SIGNED_UP)
    assert await write_milestone(edge, "book", now=SIGNED_UP)


async def test_nothing_is_recorded_until_recording_has_begun(reinit_db):
    user = await insert_user(createdAt=SIGNED_UP)
    assert not await write_milestone(user, "book", now=SIGNED_UP)
    assert await stored(user) is None


async def test_a_restart_does_not_move_the_day_recording_began(reinit_db):
    first = await start_recording()
    assert await start_recording() == first


async def test_an_account_being_deleted_records_nothing(recording):
    user = await insert_user(createdAt=SIGNED_UP, deleted_at=SIGNED_UP)
    assert not await write_milestone(user, "book", now=SIGNED_UP)


async def test_milestones_go_180_days_after_sign_up_and_nothing_else_does(recording):
    due = await insert_user(createdAt=SIGNED_UP, plan="pro", milestones={"book": SIGNED_UP})
    later = await insert_user(createdAt=SIGNED_UP + timedelta(seconds=1), milestones={"book": SIGNED_UP})
    none = await insert_user(createdAt=SIGNED_UP)

    assert await purge_old_milestones(now=SIGNED_UP + 180 * DAY - timedelta(seconds=1)) == 0
    assert await purge_old_milestones(now=SIGNED_UP + 180 * DAY) == 1

    assert await stored(due) is None
    assert (await base.users_collection.find_one(user_key(due)))["plan"] == "pro"
    assert await stored(later) is not None
    assert await stored(none) is None


async def test_deleting_the_account_deletes_them_and_the_kept_record_has_none(recording):
    user = await insert_user(
        createdAt=SIGNED_UP, email="gone@example.com",
        milestones={"limit": SIGNED_UP, "limit_reason": "export"},
    )
    await delete_user(user)

    assert await base.users_collection.find_one(user_key(user)) is None
    kept = await (await base.get_collection("deleted_users")).find_one({"auth_id": user})
    assert kept["retained"]["email"] == "gone@example.com"
    assert "milestone" not in repr(kept) and "limit" not in repr(kept)


async def _finish():
    while milestones._running:
        await asyncio.gather(*milestones._running)


async def test_a_failed_write_is_logged_and_reported_and_raises_nothing(monkeypatch, caplog):
    reported = []
    monkeypatch.setattr(milestones, "report_failure", lambda kind, error: reported.append((kind, error)))

    async def broken(*args):
        raise RuntimeError("no database")

    monkeypatch.setattr(milestones, "write_milestone", broken)
    milestones.note_milestone("someone", "book")
    await _finish()

    assert [(kind, str(error)) for kind, error in reported] == [("milestone", "no database")]
    assert "Could not record a progress milestone" in caplog.text


async def test_a_slow_write_is_given_up_on_and_never_waited_for(monkeypatch):
    reported = []
    monkeypatch.setattr(milestones, "report_failure", lambda kind, error: reported.append(type(error)))
    monkeypatch.setattr(milestones, "WRITE_TIMEOUT_SECONDS", 0.01)

    async def stuck(*args):
        await asyncio.sleep(60)

    monkeypatch.setattr(milestones, "write_milestone", stuck)
    milestones.note_milestone("someone", "book")  # returns at once: it isn't awaitable
    await asyncio.wait_for(_finish(), 2)
    assert reported == [TimeoutError]


async def _start():
    served = FastAPI()
    async with main.lifespan(served):
        await served.state.database_prepared
        await asyncio.sleep(0.05)  # the daily clean-up runs as a task of its own


async def test_starting_the_app_begins_recording_and_deletes_old_milestones(reinit_db):
    old = await insert_user(createdAt=datetime.now(timezone.utc) - 181 * DAY, milestones={"book": SIGNED_UP})
    await _start()

    assert await stored(old) is None
    assert not await write_milestone(old, "book")
    new = await insert_user(createdAt=datetime.now(timezone.utc))
    assert await write_milestone(new, "book")


@pytest.mark.parametrize(
    "step, kind", [("start_recording", "startup-milestones"), ("purge_old_milestones", "purge-milestones")]
)
async def test_a_failure_there_is_reported_and_the_app_still_starts(reinit_db, monkeypatch, step, kind):
    reported = []
    monkeypatch.setattr(main, "report_failure", lambda kind, error=None, **_: reported.append(kind))
    monkeypatch.setattr(milestones, step, AsyncMock(side_effect=RuntimeError("no database")))
    await _start()
    assert reported == [kind]
