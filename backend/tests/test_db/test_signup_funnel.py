"""The sign-up to payment report (#1385), from a real MongoDB. Stripe's answers
are stubbed at the SDK: live invoices can't be used here."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
import stripe

from app.db import base
from app.db.milestones import RECORDING_FROM
from app.scripts import signup_funnel
from app.scripts.signup_funnel import build_report, shown_parts
from tests.conftest import TEST_MONGO_URI
from tests.user_docs import insert_user

pytestmark = pytest.mark.asyncio

MONDAY = datetime(2027, 1, 4, tzinfo=timezone.utc)
DAY = timedelta(days=1)
COMPLETE = MONDAY + 37 * DAY
LIVE = "sk_live_invented"


async def recording_from(when):
    await (await base.get_collection("app_meta")).insert_one({"_id": RECORDING_FROM, "at": when})


async def accounts(count, *steps, reason=None, **fields):
    milestones = {step: MONDAY for step in steps} | ({"limit_reason": reason} if reason else {})
    for _ in range(count):
        doc = {"createdAt": MONDAY + DAY, "emailVerified": True, **fields}
        await insert_user(**doc, **({"milestones": milestones} if milestones else {}))


async def report(weeks=1, now=COMPLETE, **kwargs):
    text = await build_report(base.get_database(), MONDAY, weeks, now=now, **kwargs)
    rows = {}
    for line in text.splitlines():
        label, _, value = line.strip().rpartition("  ")
        rows[label.strip()] = value.strip()
    return text, rows


async def test_counts_each_step(reinit_db):
    await recording_from(MONDAY)
    await accounts(6, emailVerified=False)
    await accounts(5, "book")
    await accounts(7, "book", "preview", "used")
    await accounts(5, "book", "preview", "limit", "checkout", reason="export")
    await accounts(8, "limit", reason="second_chapter")

    text, rows = await report()

    assert (rows["Signed up"], rows["Verified email (as of today)"], rows["Created a book"]) == ("31", "25", "17")
    assert (rows["Saw a first draft"], rows["Used it"], rows["Started checkout"]) == ("12", "7", "5")
    assert rows["Met a trial limit"] == "13"
    # One hidden part is the total less the others, so the next smallest is hidden too.
    assert rows["second chapter, was shown or refused"] == "8"
    assert (rows["export, refused"], rows["all generations used, refused"]) == ("hidden", "<5")
    assert rows["Paid"] == "unavailable (Stripe isn't set up here)"
    assert "INCOMPLETE" not in text


@pytest.mark.parametrize(
    "counts, expected",
    [
        ([8, 6, 7], ["8", "6", "7"]),
        ([8, 6, 0], ["8", "hidden", "<5"]),
        ([8, 4, 0], ["8", "<5", "<5"]),
        ([1, 2, 3], ["<5", "<5", "<5"]),
    ],
)
async def test_a_small_part_cannot_be_worked_out_from_the_total(counts, expected):
    assert shown_parts(counts) == expected


async def test_small_groups_are_hidden(reinit_db):
    await recording_from(MONDAY)
    await accounts(4, "book")
    text, rows = await report()
    assert rows["Signed up"] == "<5"
    assert "Created a book" not in text and "Verified" not in text

    await accounts(1)
    _, rows = await report()
    assert (rows["Signed up"], rows["Created a book"], rows["Used it"]) == ("5", "<5", "<5")


async def test_who_is_counted(reinit_db):
    await recording_from(MONDAY - 7 * DAY)
    await accounts(5, createdAt=MONDAY)
    await accounts(5, createdAt=MONDAY + 7 * DAY - timedelta(milliseconds=1))
    # None of these.
    await accounts(6, createdAt=MONDAY - timedelta(milliseconds=1))
    await accounts(6, createdAt=MONDAY + 7 * DAY)
    await accounts(6, role="admin")
    await accounts(6, deleted_at=MONDAY + 2 * DAY)
    await accounts(1, email="staging@example.com")
    await accounts(1, email="Mine@example.com")

    _, rows = await report(leave_out=["staging@example.com", " mine@example.com", ""])
    assert rows["Signed up"] == "10"
    _, rows = await report(weeks=2, leave_out=["staging@example.com", "mine@example.com"])
    assert rows["Signed up"] == "16"


async def test_incomplete_until_the_last_account_has_had_30_days(reinit_db):
    await recording_from(MONDAY)
    await accounts(5)
    text, _ = await report(now=COMPLETE - timedelta(seconds=1))
    assert "INCOMPLETE until 2027-02-10." in text
    text, _ = await report(now=COMPLETE)
    assert "INCOMPLETE" not in text


async def test_weeks_before_recording_are_not_measured_rather_than_zero(reinit_db):
    await accounts(5)
    _, rows = await report()
    assert (rows["Signed up"], rows["Created a book"]) == ("5", "not measured (before recording began)")

    await recording_from(MONDAY + 7 * DAY)
    _, rows = await report()
    assert rows["Created a book"] == "not measured (before recording began)"


async def test_the_week_recording_began_counts_from_then(reinit_db):
    await recording_from(MONDAY + 2 * DAY)
    await accounts(9)
    await accounts(6, "book", createdAt=MONDAY + 3 * DAY)
    text, rows = await report()
    assert (rows["Signed up"], rows["Created a book"]) == ("6", "6")
    assert "Counts accounts made from 2027-01-06 00:00 UTC" in text


async def test_deleted_milestones_are_not_shown_as_zero(reinit_db):
    await recording_from(MONDAY)
    await accounts(5)
    _, rows = await report(now=MONDAY + 180 * DAY)
    assert rows["Created a book"] == "no longer held (deleted after 180 days)"


def invoice(**fields):
    at = int((MONDAY + 5 * DAY).timestamp())
    return SimpleNamespace(**{
        "livemode": True, "amount_paid": 4900, "billing_reason": "subscription_create",
        "status_transitions": SimpleNamespace(paid_at=at), **fields,
    })


def charge(**fields):
    at = int((MONDAY + 5 * DAY).timestamp())
    return SimpleNamespace(**{"livemode": True, "amount_refunded": 0, "created": at, **fields})


@pytest.fixture
def stripe_has(monkeypatch):
    """stripe_has(invoices, charges): what Stripe answers for every customer."""

    def have(invoices, charges=()):
        def listing(items):
            def answer(customer, api_key, limit, status=None):
                assert api_key == LIVE
                return SimpleNamespace(auto_paging_iter=lambda: iter(items))
            return answer

        monkeypatch.setattr(stripe.Invoice, "list", listing(invoices))
        monkeypatch.setattr(stripe.Charge, "list", listing(charges))

    return have


async def customers(count):
    for n in range(count):
        await accounts(1, stripe_customer_id=f"cus_{n}")


OUTSIDE = int((MONDAY + 31 * DAY).timestamp())


@pytest.mark.parametrize(
    "invoices, charges, paid, refunded",
    [
        ([invoice()], [charge()], "6", "<5"),
        ([invoice(), invoice()], [charge()], "6", "<5"),
        ([invoice()], [charge(amount_refunded=4900), charge(amount_refunded=100)], "6", "6"),
        ([invoice(livemode=False)], [charge(livemode=False, amount_refunded=1)], "<5", "<5"),
        ([invoice(amount_paid=0)], [], "<5", "<5"),
        ([invoice(billing_reason="manual")], [], "<5", "<5"),
        ([invoice(status_transitions=SimpleNamespace(paid_at=OUTSIDE))], [], "<5", "<5"),
        ([], [], "<5", "<5"),
    ],
    ids=["paid", "two invoices", "refunded", "test", "zero", "not a subscription", "after 30 days", "none"],
)
async def test_paid_counts_people_once_and_only_real_payments(reinit_db, stripe_has, invoices, charges, paid, refunded):
    await recording_from(MONDAY)
    await customers(6)
    await accounts(5)  # never reached Stripe
    stripe_has(invoices, charges)
    _, rows = await report(api_key=LIVE)
    assert (rows["Paid"], rows["later refunded, in full or part"]) == (paid, refunded)


async def test_paying_before_any_limit_is_shown_as_it_is(reinit_db, stripe_has):
    await recording_from(MONDAY)
    await customers(6)
    stripe_has([invoice()])
    _, rows = await report(api_key=LIVE)
    assert (rows["Met a trial limit"], rows["Paid"]) == ("<5", "6")


async def test_stripe_not_answering_is_not_zero_and_names_nobody(reinit_db, monkeypatch, caplog):
    await recording_from(MONDAY)
    await customers(5)

    def down(**kwargs):
        raise stripe.APIConnectionError(f"no answer about {kwargs['customer']}")

    monkeypatch.setattr(stripe.Invoice, "list", down)
    text, rows = await report(api_key=LIVE)
    assert rows["Paid"] == "unavailable (Stripe could not be read)"
    assert "cus_" not in text + caplog.text


async def test_test_mode_is_not_a_payment(reinit_db):
    await recording_from(MONDAY)
    await customers(5)
    _, rows = await report(api_key="sk_test_invented")
    assert rows["Paid"] == "unavailable (this server uses Stripe's test mode)"


async def test_nothing_about_a_person_is_printed(reinit_db, stripe_has):
    await recording_from(MONDAY)
    for n in range(6):
        await accounts(1, "book", email=f"writer{n}@example.com", name="Ada", stripe_customer_id=f"cus_{n}")
    stripe_has([invoice()])
    text, _ = await report(api_key=LIVE)
    assert not any(word in text for word in ("writer", "@", "Ada", "cus_"))


async def test_the_command(reinit_db, capsys, monkeypatch):
    monkeypatch.setattr(signup_funnel.settings, "STRIPE_SECRET_KEY", "")
    last_monday = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    last_monday -= timedelta(days=last_monday.weekday())
    await accounts(5, createdAt=last_monday)
    uri, _, database = TEST_MONGO_URI.partition("?")[0].rpartition("/")
    connection = ["--mongodb-uri", uri, "--database", database]

    assert await signup_funnel._main(["--from", f"{last_monday:%Y-%m-%d}", *connection]) == 0
    assert "Signed up" in capsys.readouterr().out

    for bad in (["--from", "2026-01-06"], ["--from", "soon"], ["--from", "2126-01-07"],
                ["--from", "2026-01-05", "--weeks", "0"]):
        with pytest.raises(SystemExit) as stopped:
            await signup_funnel._main([*bad, *connection])
        assert stopped.value.code == 2

    monkeypatch.delenv("MONGODB_URI", raising=False)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    assert await signup_funnel._main(["--from", "2026-01-05"]) == 2
