"""Switching progress milestones off for someone who objects (#1438), against a
real MongoDB."""

import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from app.db import base, milestones
from app.db.milestones import write_milestone
from app.db.user import delete_user, user_key
from app.scripts import milestones_off
from app.scripts.milestones_off import switch_off
from app.scripts.signup_funnel import build_report
from tests.conftest import TEST_MONGO_URI
from tests.user_docs import insert_user

pytestmark = pytest.mark.asyncio

MONDAY = datetime(2027, 1, 4, tzinfo=timezone.utc)
STEPS = ("book", "preview", "used", "limit", "checkout")


@pytest.fixture
async def recording(reinit_db):
    await (await base.get_collection("app_meta")).insert_one({"_id": milestones.RECORDING_FROM, "at": MONDAY})


async def document(auth_id):
    return await base.users_collection.find_one(user_key(auth_id))


async def test_deletes_the_dates_and_records_no_step_afterwards(recording):
    user = await insert_user(createdAt=MONDAY, email="ada@example.com", plan="pro")
    other = await insert_user(createdAt=MONDAY, email="other@example.com")
    for who in (user, other):
        assert await write_milestone(who, "book", now=MONDAY)
    before = await document(user)

    assert await switch_off(base.get_database(), "ada@example.com")

    for step in STEPS:
        assert not await write_milestone(user, step, "export" if step == "limit" else None, now=MONDAY)
    # A yes on the account and nothing else: not who asked, when or why.
    del before["milestones"]
    assert await document(user) == {**before, "milestones_off": True}
    assert await write_milestone(other, "preview", now=MONDAY)
    assert set((await document(other))["milestones"]) == {"book", "preview"}


async def test_a_step_recorded_at_the_same_moment_leaves_nothing(recording):
    for n in range(40):
        user = await insert_user(createdAt=MONDAY, email=f"u{n}@example.com")
        writes = [write_milestone(user, step, now=MONDAY) for step in STEPS]
        writes.insert(n % 6, switch_off(base.get_database(), f"u{n}@example.com"))
        await asyncio.gather(*writes)
        assert "milestones" not in await document(user)


async def test_the_address_is_found_however_it_is_typed_and_twice_does_no_harm(recording):
    user = await insert_user(createdAt=MONDAY, email="Ada@example.com")
    for _ in range(2):
        assert await switch_off(base.get_database(), " ADA@example.com ")
    assert (await document(user))["milestones_off"] is True


async def test_an_unknown_address_changes_nothing(recording):
    user = await insert_user(createdAt=MONDAY, email="ada@example.com")
    for unknown in ("nobody@example.com", "ad.@example.com", ""):
        assert not await switch_off(base.get_database(), unknown)
    assert "milestones_off" not in await document(user)


async def test_the_report_leaves_them_out_of_every_line(recording):
    for n in range(6):
        await insert_user(
            createdAt=MONDAY, emailVerified=True, email=f"u{n}@example.com", milestones={"book": MONDAY}
        )
    later = MONDAY + timedelta(days=60)
    assert "Signed up".ljust(44) + "6" in await build_report(base.get_database(), MONDAY, 1, now=later)
    await switch_off(base.get_database(), "u0@example.com")
    report = await build_report(base.get_database(), MONDAY, 1, now=later)
    for line in ("Signed up", "Verified email (as of today)", "Created a book"):
        assert line.ljust(44) + "5" in report


async def test_it_goes_with_the_account(recording):
    user = await insert_user(createdAt=MONDAY, email="gone@example.com")
    await switch_off(base.get_database(), "gone@example.com")
    await delete_user(user)
    assert await document(user) is None
    kept = await (await base.get_collection("deleted_users")).find_one({"auth_id": user})
    assert "milestones" not in repr(kept)


async def test_the_command(recording, capsys, caplog, monkeypatch):
    user = await insert_user(createdAt=MONDAY, email="ada@example.com", milestones={"book": MONDAY})
    uri, _, database = TEST_MONGO_URI.partition("?")[0].rpartition("/")
    connection = ["--mongodb-uri", uri, "--database", database]

    assert await milestones_off._main(["nobody@example.com", *connection]) == 1
    assert "No account" in capsys.readouterr().out
    assert await milestones_off._main(["ada@example.com", *connection]) == 0
    assert "off" in capsys.readouterr().out
    assert "milestones" not in await document(user)

    monkeypatch.delenv("MONGODB_URI", raising=False)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    assert await milestones_off._main(["ada@example.com"]) == 2

    async def broken(*args):
        raise RuntimeError("no database")

    monkeypatch.setattr(milestones_off, "switch_off", broken)
    assert await milestones_off._main(["ada@example.com", *connection]) == 2
    assert "NOT switched off" in caplog.text
