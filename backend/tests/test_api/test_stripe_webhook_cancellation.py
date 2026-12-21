"""A Pro plan cancelled in Stripe's portal says when it ends (#1449).

Same harness as test_stripe_webhook.py: genuine HMAC signatures through the
real endpoint, real local Mongo.

A portal cancellation always sets ``cancel_at``. ``cancel_at_period_end`` is
also true in Stripe's classic billing mode, but stays false in flexible mode,
the default for subscriptions made since API version 2025-09-30.
"""

import json
from datetime import datetime, timezone

import pytest

from app.api.endpoints import webhooks
from app.db.user import get_user_by_auth_id
from tests.test_api import test_stripe_webhook as base
from tests.test_api.test_stripe_webhook import _post_signed, _seed_user, subscription_event

webhook_client = base.webhook_client

pytestmark = pytest.mark.asyncio

ENDS = 1_800_489_600  # 2027-01-21 00:00 UTC
ENDS_AT = datetime.fromtimestamp(ENDS, timezone.utc)


def event(event_id: str, created: int, cancel_at: int | None = None, at_period_end=False, **kwargs) -> bytes:
    payload = json.loads(subscription_event(event_id=event_id, created=created, **kwargs))
    payload["data"]["object"] |= {"cancel_at": cancel_at, "cancel_at_period_end": at_period_end}
    return json.dumps(payload).encode()


async def _user():
    return await get_user_by_auth_id("auth-stripe-1")


async def _ends_at():
    return (await _user()).get("pro_ends_at")


@pytest.fixture
async def pro(webhook_client):
    """A Pro subscriber, whose client the test posts events with."""
    await _seed_user(stripe_customer_id="cus_test_1")
    await _post_signed(webhook_client, event("evt_start", 1_000))
    assert (await _user())["plan"] == "pro"
    return webhook_client


@pytest.mark.parametrize("at_period_end", [False, True], ids=["flexible", "classic"])
async def test_cancelling_keeps_pro_and_records_when_it_ends(pro, at_period_end):
    assert await _ends_at() is None

    await _post_signed(pro, event("evt_cancel", 2_000, ENDS, at_period_end))

    assert (await _user())["plan"] == "pro"
    assert await _ends_at() == ENDS_AT


async def test_reactivating_removes_it(pro):
    await _post_signed(pro, event("evt_cancel", 2_000, ENDS))
    await _post_signed(pro, event("evt_back", 3_000))
    assert await _ends_at() is None


async def test_repeated_and_late_events_change_nothing(pro):
    cancel, back = event("evt_cancel", 2_000, ENDS), event("evt_back", 3_000)
    await _post_signed(pro, back)
    assert (await _post_signed(pro, cancel)).json()["status"] == "stale_event"
    assert await _ends_at() is None

    await _post_signed(pro, event("evt_again", 4_000, ENDS))
    assert (await _post_signed(pro, back)).json()["status"] == "replay"
    assert await _ends_at() == ENDS_AT


async def test_late_events_change_nothing_while_a_payment_is_being_retried(pro):
    """past_due keeps the plan and does not advance the plan's own watermark
    (#768), so the end date is ordered by its own."""
    await _post_signed(pro, event("evt_back", 3_000, status="past_due"))
    await _post_signed(pro, event("evt_cancel", 2_000, ENDS, status="past_due"))
    assert await _ends_at() is None

    await _post_signed(pro, event("evt_again", 4_000, ENDS, status="past_due"))
    # A resent older `active` still restores the plan; it must not undo the cancellation.
    resent = await _post_signed(pro, event("evt_active", 2_500))
    assert resent.json()["status"] == "processed"
    assert await _ends_at() == ENDS_AT
    # Nor say the payment went through, or Billing promises no more charges.
    assert (await _user())["pro_payment_overdue"] is True

    await _post_signed(pro, event("evt_paid", 5_000, ENDS))
    assert (await _user())["pro_payment_overdue"] is False


async def test_nothing_is_left_once_the_subscription_ends(pro):
    await _post_signed(pro, event("evt_cancel", 2_000, ENDS))
    await _post_signed(pro, event(
        "evt_end", 3_000, ENDS, event_type="customer.subscription.deleted", status="canceled"))

    user = await _user()
    assert user["plan"] == "free"
    assert "pro_ends_at" not in user
    assert user["stripe_cancellation"] is None


async def test_a_new_subscription_starts_without_it(pro):
    await _post_signed(pro, event("evt_cancel", 2_000, ENDS))
    await _post_signed(pro, event(
        "evt_end", 3_000, ENDS, event_type="customer.subscription.deleted", status="canceled"))
    # Its first event can be older than the end of the last one (#912).
    await _post_signed(pro, event("evt_new", 1_900, subscription_id="sub_new"))

    assert (await _user())["plan"] == "pro"
    assert await _ends_at() is None


async def test_another_subscriptions_cancellation_is_ignored(pro):
    await _post_signed(pro, event("evt_other", 2_000, ENDS, subscription_id="sub_other"))
    assert await _ends_at() is None


async def test_a_plan_that_is_not_pro_has_no_pro_end_date(pro):
    await _post_signed(pro, event("evt_cancel", 2_000, ENDS))
    await _post_signed(pro, event("evt_unpaid", 3_000, ENDS, status="unpaid"))
    assert (await _user())["plan"] == "restricted"
    assert "pro_ends_at" not in await _user()


async def test_a_failed_write_of_the_date_is_retried_by_stripe(pro, monkeypatch):
    real = webhooks.record_cancellation

    async def fail(*args, **kwargs):
        raise RuntimeError("database gone")

    monkeypatch.setattr(webhooks, "record_cancellation", fail)
    cancel = event("evt_cancel", 2_000, ENDS)
    assert (await _post_signed(pro, cancel)).status_code == 500

    monkeypatch.setattr(webhooks, "record_cancellation", real)
    assert (await _post_signed(pro, cancel)).json()["status"] == "processed"
    assert await _ends_at() == ENDS_AT
