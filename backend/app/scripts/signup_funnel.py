#!/usr/bin/env python3
"""
Sign-up to payment report (issue #1385)
=======================================

How many accounts made in one or more weeks reached each step within 30 days of
signing up. Reads the database and Stripe, and changes nothing. It prints totals
only: no account, name or email, and any count from 0 to 4 as ``<5``.

Run it inside the backend container, with the Monday the first week starts on::

    python -m app.scripts.signup_funnel --from 2027-01-04
    python -m app.scripts.signup_funnel --from 2027-01-04 --weeks 4

* Weeks run Monday to Sunday, in UTC. Several weeks are added up, not listed.
* Steps aren't a strict order: someone can pay before meeting a limit. Don't
  subtract one line from another.
* Left out: admins, the accounts in ``E2E_EXEMPT_EMAILS``, any ``--leave-out``
  address, anyone who objected (``app.scripts.milestones_off``), and deleted
  accounts, whose milestones go with them.
* "Paid" is a live, paid subscription invoice above zero, once per person. If
  Stripe can't be read it says "unavailable", never 0.
* Hiding small counts is basic protection. Someone comparing overlapping reports
  could still work a small one out, so share one report per period.

Exit codes: ``0`` printed, ``2`` connection, configuration or argument error.
"""

import argparse
import asyncio
import logging
import os
import sys
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

import stripe
from pymongo import AsyncMongoClient

from app.core.config import settings
from app.db.milestones import KEEP_FOR, OFF, RECORD_FOR, RECORDING_FROM
from app.scripts._connection import ConnectionConfigError, client_kwargs, resolve_connection

logger = logging.getLogger(__name__)

SMALL = 5
STEPS = (
    ("book", "Created a book"),
    ("preview", "Saw a first draft"),
    ("used", "Used it"),
    ("limit", "Met a trial limit"),
    ("checkout", "Started checkout"),
)
LIMITS = (
    # Opening the chapter's interview is enough to be shown it: weaker than trying to draft.
    ("second_chapter", "second chapter, was shown or refused"),
    ("export", "export, refused"),
    ("allowance", "all generations used, refused"),
)


def shown(count: int) -> str:
    return str(count) if count >= SMALL else f"<{SMALL}"


def shown_parts(counts: List[int]) -> List[str]:
    """The parts of a total that is printed too. A single hidden part could be
    worked out from the total, so the next smallest is hidden with it."""
    parts = [shown(count) for count in counts]
    small = [i for i, count in enumerate(counts) if count < SMALL]
    if len(small) == 1:
        rest = [i for i in range(len(counts)) if i != small[0]]
        parts[min(rest, key=lambda i: counts[i])] = "hidden"
    return parts


def _line(label: str, value: str, indent: int = 0) -> str:
    return f"{' ' * indent}{label}".ljust(44) + value


def payment(customer: str, api_key: str, signed_up: datetime) -> Dict[str, bool]:
    """Whether ``customer`` paid for a subscription within 30 days of signing up,
    and whether any of that was refunded since. Raises ``stripe.StripeError``."""
    until = int((signed_up + RECORD_FOR).timestamp())

    def counts(item, amount: int, at: Optional[int]) -> bool:
        return bool(item.livemode and amount > 0 and at and at < until)

    # Pro is the only subscription sold. Its price id isn't compared: a new
    # price gets a new id, and older payments would stop counting.
    paid = any(
        (invoice.billing_reason or "").startswith("subscription")
        and counts(invoice, invoice.amount_paid, invoice.status_transitions.paid_at)
        for invoice in stripe.Invoice.list(
            customer=customer, status="paid", limit=100, api_key=api_key
        ).auto_paging_iter()
    )
    refunded = paid and any(
        counts(charge, charge.amount_refunded, charge.created)
        for charge in stripe.Charge.list(
            customer=customer, limit=100, api_key=api_key
        ).auto_paging_iter()
    )
    return {"paid": paid, "refunded": refunded}


async def _payment_lines(users: List[Dict], api_key: str) -> List[str]:
    def unavailable(why: str) -> List[str]:
        return [_line("Paid", f"unavailable ({why})")]

    if not api_key:
        return unavailable("Stripe isn't set up here")
    if "_test_" in api_key:
        return unavailable("this server uses Stripe's test mode")
    paid = refunded = 0
    try:
        for user in users:
            if user.get("stripe_customer_id"):
                found = await asyncio.to_thread(
                    payment, user["stripe_customer_id"], api_key, user["createdAt"]
                )
                paid += found["paid"]
                refunded += found["refunded"]
    except stripe.StripeError as error:
        # The type only: Stripe's message can name the customer.
        logger.error("Stripe could not be read: %s", type(error).__name__)
        return unavailable("Stripe could not be read")
    return [_line("Paid", shown(paid)), _line("later refunded, in full or part", shown(refunded), 2)]


async def build_report(
    db, start: datetime, weeks: int, *, api_key: str = "", leave_out=(), now: Optional[datetime] = None
) -> str:
    now = now or datetime.now(timezone.utc)
    end = start + timedelta(weeks=weeks)
    marker = await db["app_meta"].find_one({"_id": RECORDING_FROM})
    recording_from = marker["at"].replace(tzinfo=timezone.utc) if marker else None
    measured = recording_from is not None and recording_from < end
    # Part of a week is counted from the moment recording began.
    begin = max(start, recording_from) if measured else start

    left_out = {email.strip().lower() for email in leave_out if email.strip()}
    users = [
        {**user, "createdAt": user["createdAt"].replace(tzinfo=timezone.utc)}
        async for user in db["users"].find(
            {
                "createdAt": {"$gte": begin, "$lt": end},
                "deleted_at": {"$exists": False},
                "role": {"$ne": "admin"},
                OFF: {"$ne": True},
            },
            {"email": 1, "createdAt": 1, "emailVerified": 1, "milestones": 1, "stripe_customer_id": 1},
        )
        if (user.get("email") or "").lower() not in left_out
    ]

    last_day = end - timedelta(days=1)
    lines = [
        f"Signed up {start:%Y-%m-%d} to {last_day:%Y-%m-%d} (UTC). Each step within 30 days of signing up.",
        "Leaves out admins, listed test accounts, deleted accounts and anyone who objected.",
    ]
    if begin > start:
        lines.append(f"Counts accounts made from {begin:%Y-%m-%d %H:%M} UTC, when recording began.")
    if now < end + RECORD_FOR:
        lines.append(f"INCOMPLETE until {end + RECORD_FOR:%Y-%m-%d}.")
    lines += ["", _line("Signed up", shown(len(users)))]
    if len(users) < SMALL:
        return "\n".join([*lines, "Too few to show the steps."])

    lines.append(_line("Verified email (as of today)", shown(sum(u.get("emailVerified") is True for u in users))))
    reached = [user.get("milestones", {}) for user in users]
    if not measured:
        why = "not measured (before recording began)"
    elif begin + KEEP_FOR <= now:
        why = "no longer held (deleted after 180 days)"
    else:
        why = None
    for step, label in STEPS:
        lines.append(_line(label, why or shown(sum(step in m for m in reached))))
        if step == "limit" and not why:
            parts = shown_parts([sum(m.get("limit_reason") == r for m in reached) for r, _ in LIMITS])
            lines += [_line(label, part, 2) for (_, label), part in zip(LIMITS, parts)]
    return "\n".join([*lines, *await _payment_lines(users, api_key)])


def _monday(text: str) -> datetime:
    try:
        day = datetime.strptime(text, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        raise argparse.ArgumentTypeError(f"{text!r} is not a date like 2027-01-04") from None
    if day.weekday():
        raise argparse.ArgumentTypeError(f"{text} is a {day:%A}; weeks start on a Monday")
    return day


async def _main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Count how far new accounts got, from sign-up to payment (#1385).")
    parser.add_argument("--from", dest="start", type=_monday, required=True, help="the Monday the first week starts on")
    parser.add_argument("--weeks", type=int, default=1, help="how many weeks to add up (default: 1)")
    parser.add_argument("--leave-out", action="append", default=[], metavar="EMAIL", help="a test account to leave out; repeatable")
    parser.add_argument("--mongodb-uri", help="MongoDB connection string (default: $MONGODB_URI, else $DATABASE_URL)")
    parser.add_argument("--database", help="database name (default: $DATABASE_NAME)")
    args = parser.parse_args(argv)
    if args.weeks < 1:
        parser.error("--weeks must be at least 1")
    if args.start > datetime.now(timezone.utc):
        parser.error("that week hasn't started")

    try:
        uri, database = resolve_connection(args.mongodb_uri, args.database, os.environ)
    except ConnectionConfigError as exc:
        logger.error("%s", exc)
        return 2
    client = AsyncMongoClient(uri, **client_kwargs(uri))
    try:
        report = await build_report(
            client[database], args.start, args.weeks,
            api_key=settings.STRIPE_SECRET_KEY,
            leave_out=[*settings.E2E_EXEMPT_EMAILS.split(","), *args.leave_out],
        )
    except Exception as exc:  # noqa: BLE001 - operator-facing CLI
        logger.error("The report failed: %s", exc)
        return 2
    finally:
        await client.close()
    print(report)
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
    # Stripe logs each request with its customer.
    logging.getLogger("stripe").setLevel(logging.WARNING)
    sys.exit(asyncio.run(_main()))
