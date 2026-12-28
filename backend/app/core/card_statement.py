"""What a buyer's card statement shows for Auto Author (owner's decision, 27 Dec 2026).

The pricing and billing pages show it beside the renewal terms, never inside
them: the terms' text is what consent hashes. Split from billing.py for the
500-line limit.
"""

from typing import Optional

from app.core.config import settings

# Stripe shows at most 22 characters of a statement descriptor.
STATEMENT_MAX = 22


def card_statement() -> Optional[str]:
    """The statement line's descriptor, or None when none is set.

    Under Managed Payments, Stripe sells as Link and prints "LINK.COM* " before
    the account's descriptor, cut to Stripe's 22 characters.
    """
    descriptor = settings.STRIPE_STATEMENT_DESCRIPTOR.strip()
    if not descriptor:
        return None
    if settings.STRIPE_MANAGED_PAYMENTS:
        descriptor = f"LINK.COM* {descriptor}"
    return descriptor[:STATEMENT_MAX]
