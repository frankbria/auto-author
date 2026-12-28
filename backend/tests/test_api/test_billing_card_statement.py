"""What a buyer's card statement shows (owner's decision, 27 Dec 2026).

The pricing page (GET /billing/plans) and Settings → Billing (GET
/billing/disclosure) both carry `card_statement`, built from the setting
STRIPE_STATEMENT_DESCRIPTOR. Under Managed Payments Stripe sells as Link and
prints "LINK.COM* " before the descriptor, cut to 22 characters. The line sits
beside the renewal terms, never inside them: the terms' text is what consent
hashes. Same Stripe SDK boundary stubs as test_billing_checkout.py.
"""

import hashlib

import pytest

from app.core.card_statement import card_statement
from app.core.config import Settings, settings
from tests.test_api import test_billing_checkout as checkout
from tests.test_api import test_billing_public_plans as public_plans

stripe_configured = checkout.stripe_configured
stripe_stub = checkout.stripe_stub
consenting = checkout.consenting
anon_client = public_plans.anon_client
price_calls = public_plans.price_calls



def test_the_default_is_the_accounts_descriptor():
    assert Settings.model_fields["STRIPE_STATEMENT_DESCRIPTOR"].default == "AUTO AUTHOR"


@pytest.mark.parametrize(
    ("descriptor", "managed", "expected"),
    [
        ("AUTO AUTHOR", True, "LINK.COM* AUTO AUTHOR"),
        ("AUTO AUTHOR", False, "AUTO AUTHOR"),
        # Stripe shows 22 characters at most, prefix included.
        ("AUTO AUTHOR WRITING CO", True, "LINK.COM* AUTO AUTHOR "),
        ("A" * 30, False, "A" * 22),
        ("  AUTO AUTHOR  ", True, "LINK.COM* AUTO AUTHOR"),
        ("", True, None),
        ("   ", False, None),
    ],
)
def test_card_statement_follows_stripes_rule(monkeypatch, descriptor, managed, expected):
    monkeypatch.setattr(settings, "STRIPE_STATEMENT_DESCRIPTOR", descriptor)
    monkeypatch.setattr(settings, "STRIPE_MANAGED_PAYMENTS", managed)
    assert card_statement() == expected


@pytest.mark.asyncio
async def test_the_pricing_page_gets_the_statement_line(anon_client, price_calls, monkeypatch):
    monkeypatch.setattr(settings, "STRIPE_MANAGED_PAYMENTS", True)
    body = (await anon_client.get("/api/v1/billing/plans")).json()
    assert body["card_statement"] == "LINK.COM* AUTO AUTHOR"


@pytest.mark.asyncio
async def test_the_billing_page_gets_it_beside_the_terms_not_in_them(
    auth_client_factory, stripe_configured, stripe_stub, monkeypatch
):
    client = await auth_client_factory()
    monkeypatch.setattr(settings, "STRIPE_MANAGED_PAYMENTS", False)
    before = (await client.get("/api/v1/billing/disclosure")).json()
    monkeypatch.setattr(settings, "STRIPE_MANAGED_PAYMENTS", True)
    after = (await client.get("/api/v1/billing/disclosure")).json()

    assert after["card_statement"] == "LINK.COM* AUTO AUTHOR"
    assert "LINK.COM" not in after["text"]
    # The consent hash covers the terms only, so the statement line can change
    # without asking anyone to agree again.
    assert after["text"] == before["text"]
    assert after["sha256"] == before["sha256"] == hashlib.sha256(after["text"].encode()).hexdigest()


@pytest.mark.asyncio
async def test_checkout_still_accepts_the_disclosure_hash(
    auth_client_factory, stripe_configured, stripe_stub, monkeypatch
):
    monkeypatch.setattr(settings, "STRIPE_MANAGED_PAYMENTS", True)
    client = await auth_client_factory()
    resp = await client.post("/api/v1/billing/checkout", json=await consenting(client))
    assert resp.status_code == 200, resp.text
