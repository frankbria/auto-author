"""When a cancelled Pro plan ends, as its owner sees it (#1449)."""

from datetime import datetime, timezone

import pytest

from tests.conftest import _sync_users

pytestmark = pytest.mark.asyncio

CANCELLED = {
    "plan": "pro",
    "stripe_subscription_id": "sub_1",
    "stripe_subscription_status": "active",
    "stripe_cancellation": {
        "subscription_id": "sub_1",
        "event_created": 1,
        "ends_at": datetime(2027, 1, 21, 9, 30, tzinfo=timezone.utc),
        "payment_overdue": True,
    },
}


async def _client(make, **fields):
    client = await make()
    me = (await client.get("/api/v1/users/me")).json()
    _sync_users.update_one({"_id": me["auth_id"]}, {"$set": fields})
    return client


async def test_the_profile_gives_the_end_date_with_its_time_zone(auth_client_factory):
    client = await _client(auth_client_factory, **CANCELLED)
    read = (await client.get("/api/v1/users/me")).json()
    saved = (await client.patch("/api/v1/users/me", json={"bio": "Writes."})).json()
    for profile in (read, saved):
        assert profile["pro_ends_at"] == "2027-01-21T09:30:00Z"
        assert profile["pro_payment_overdue"] is True


async def test_a_plan_with_no_known_cancellation_has_none(auth_client_factory):
    client = await _client(auth_client_factory, plan="pro", stripe_subscription_id="sub_1")
    assert (await client.get("/api/v1/users/me")).json()["pro_ends_at"] is None
    assert (await client.get("/api/v1/users/me")).json()["pro_payment_overdue"] is False


async def test_nobody_can_set_their_own(auth_client_factory):
    client = await _client(auth_client_factory, plan="pro")
    refused = await client.patch("/api/v1/users/me", json={"pro_ends_at": "2030-01-01T00:00:00Z"})
    assert refused.status_code == 422


async def test_download_my_data_includes_it(auth_client_factory):
    client = await _client(auth_client_factory, **CANCELLED)
    token = (await client.post("/api/v1/users/me/export/token")).json()["token"]
    exported = (await client.get("/api/v1/users/me/export", params={"token": token})).json()
    assert exported["profile"]["pro_ends_at"] == "2027-01-21T09:30:00+00:00"
