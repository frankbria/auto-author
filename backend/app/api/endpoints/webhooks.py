import json
import logging
from datetime import datetime, timezone

import stripe
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from stripe import SignatureVerificationError

from app.core.config import settings
from app.core.reporting import report_failure
from app.core.entitlements import (
    DEFAULT_PLAN,
    LIVE_SUBSCRIPTION_STATUSES,
    PRICED,
    SUBSCRIPTION_STATUS_PLAN,
    has_live_subscription,
    plan_for_subscription,
)
from app.db.audit_log import sync_renewal_consent
from app.db.stripe_events import is_event_processed, mark_event_processed
from app.db.user import (
    get_user_by_auth_id,
    get_user_by_stripe_customer_id,
    record_cancellation,
    update_user,
    was_deleted,
)

logger = logging.getLogger(__name__)

# Stripe events are a few KiB; 1 MiB is generous and bounds what an anonymous caller can make us buffer.
MAX_WEBHOOK_BODY_BYTES = 1024 * 1024


def _report(kind: str, message: str, *args, anyone_can_cause_it: bool = False) -> None:
    """Log a webhook failure as an error and send it to Sentry (#812).

    No log line reaches Sentry (#808), and the SDK reports only a 5xx that is
    raised, every time it is raised. So each of these is reported by hand,
    under a fixed fingerprint so repeats are one issue. Nothing from the payload
    goes in the message. A failure that any caller of this public route can
    cause is reported once every few minutes; the log gets every one.
    """
    logger.error(message, *args)
    report_failure(kind, message=message % args, every_time=not anyone_can_cause_it, group="stripe-webhook")
router = APIRouter()


@router.post("/stripe", status_code=200)
async def stripe_webhook(request: Request):
    """Stripe webhook (issue #220): raw-body HMAC verify + subscription→plan sync.

    Deliberately unauthenticated — the Stripe signature over the raw body IS the
    auth (the /api/v1/webhooks prefix is session-exempt, and no middleware
    consumes the body). On ``customer.subscription.*`` events, maps the
    subscription's status and price to a plan (app.core.entitlements
    ``SUBSCRIPTION_STATUS_PLAN``, #767) and persists plan +
    Stripe ids on the matching user. Replays (same event id) are no-ops.
    """
    if not settings.STRIPE_WEBHOOK_SECRET:
        # Fail closed: never process unverifiable payloads. Answered, not
        # raised: the Sentry SDK reports every 5xx a route raises, and anyone
        # can post here, so this is reported by hand and throttled (#812).
        _report(
            "not-configured",
            "Stripe webhook refused a delivery: STRIPE_WEBHOOK_SECRET is not set",
            anyone_can_cause_it=True,
        )
        return JSONResponse(status_code=503, content={"detail": "Stripe webhook is not configured"})

    # Anyone can post here: refuse on the headers before reading a byte (#1005).
    sig_header = request.headers.get("stripe-signature")
    if not sig_header:
        raise HTTPException(status_code=400, detail="Missing Stripe-Signature header")
    too_large = HTTPException(status_code=413, detail="Webhook payload too large")
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > MAX_WEBHOOK_BODY_BYTES:
        raise too_large
    # The declared length can lie and chunked bodies declare none, so the
    # stream is counted and cut off at the limit rather than buffered whole.
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_WEBHOOK_BODY_BYTES:
            raise too_large
        chunks.append(chunk)
    raw_body = b"".join(chunks)

    try:
        stripe.Webhook.construct_event(
            raw_body, sig_header, settings.STRIPE_WEBHOOK_SECRET
        )
    except (ValueError, SignatureVerificationError):
        # A rotated signing secret looks like this, and Stripe disables an
        # endpoint that keeps refusing. Nothing from the delivery is logged.
        _report(
            "signature",
            "Stripe webhook refused a delivery: its signature or payload did not verify",
            anyone_can_cause_it=True,
        )
        raise HTTPException(
            status_code=400, detail="Invalid Stripe webhook signature or payload"
        )

    # construct_event verified the HMAC and that the body is valid JSON; work
    # on the plain-dict payload (stripe v15's StripeObject has no dict API).
    event = json.loads(raw_body)
    event_type = event.get("type", "")
    event_id = event.get("id", "")
    if not event_type.startswith("customer.subscription.") or not event_id:
        return {"status": "ignored", "event_type": event_type}

    # Stripe retries deliveries, so the same event id may arrive more than once.
    if await is_event_processed(event_id):
        logger.info("Stripe event %s already processed (replay) — skipping", event_id)
        return {"status": "replay", "event_id": event_id}

    try:
        subscription = (event.get("data") or {}).get("object") or {}
        # Stripe guarantees delivery, not order. Pass the event's own timestamp
        # so an older update that arrives late cannot overwrite a newer plan
        # (#352) — idempotency above only stops the *same* event twice.
        event_created = event.get("created")
        result = await _apply_subscription_event(
            event_type, subscription, event_id, event_created
        )
        # Marker AFTER the apply (#769): a crash, redeploy or CancelledError
        # before this line leaves none, so Stripe's retry re-applies instead of
        # being dropped as a replay. Re-applying is safe: the write is a plain
        # $set guarded by the ordering filter. Only an applied event is recorded:
        # an ignored one must reprocess on a dashboard Resend once its user or
        # subscription matches, and a stale one just re-checks the watermark.
        if result["status"] == "processed":
            await mark_event_processed(event_id)
        return result
    except Exception:
        # Nothing was recorded, so Stripe's retry (it retries non-2xx) reprocesses.
        logger.error("Failed to process Stripe event %s", event_id, exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to process Stripe event")


def _ended_at(subscription: dict, event_created: int | None) -> datetime:
    """When the subscription ended: Stripe's ended_at, else the event's time."""
    ended = subscription.get("ended_at") or event_created
    return datetime.fromtimestamp(ended, timezone.utc) if ended else datetime.now(timezone.utc)


async def _apply_subscription_event(
    event_type: str, subscription: dict, event_id: str,
    event_created: int | None = None, _again: bool = False,
) -> dict:
    """Resolve the plan for a verified customer.subscription.* event and persist it.

    ``event_created`` is Stripe's own epoch timestamp for the event. Deliveries
    are not ordered, so a subscription.updated from 10:00 can land after the one
    from 10:05 — applying it would silently downgrade (or upgrade) a user to a
    stale plan. Each applied event records its timestamp and anything older is
    ignored.
    """
    customer_id = subscription.get("customer")
    subscription_id = event_subscription_id = subscription.get("id")
    status = subscription.get("status")
    deleted = event_type == "customer.subscription.deleted"

    user = await get_user_by_stripe_customer_id(customer_id) if customer_id else None
    if user is None:
        # First event for a not-yet-linked user: checkout (#221) stamps the
        # subscription metadata with our auth_id.
        auth_id = (subscription.get("metadata") or {}).get("auth_id")
        user = await get_user_by_auth_id(auth_id) if auth_id else None
        if user is None and auth_id and await was_deleted(auth_id):
            # Deleting a paying account cancels its subscription, so this
            # event always follows a deletion: not an unmatched customer.
            logger.info("Stripe %s for deleted account %s — ignoring", event_type, auth_id)
            return {"status": "account_closed"}
    if user is not None and user.get("deleted_at"):
        # An account being deleted (#954, #1263): acknowledged, never written
        # to, so a late event cannot put a plan back on it.
        logger.info(
            "Stripe %s for closed account %s — ignoring", event_type, user["auth_id"]
        )
        return {"status": "account_closed"}
    if user is None:
        # Ack with 200 so Stripe stops retrying — there is no user to update
        # (e.g. a customer created outside this app). No
        # replay marker is recorded: once the user is linked later, an operator
        # can "Resend" the event from the Stripe dashboard (same event id) and
        # it reprocesses.
        # The event id, not the customer: it is what the operator resends, and
        # it identifies nobody.
        _report(
            "no-matching-user",
            "Stripe %s matches no user (event %s): resend it once the user is linked",
            event_type,
            event_id,
        )
        return {"status": "no_matching_user"}

    # Only the user's current subscription moves the plan (#768). A customer can
    # hold several (two checkout tabs, a re-upgrade after a lapse): cancelling a
    # duplicate must not downgrade someone still paying on the current one.
    # Another subscription becomes current only while the stored one is no
    # longer billed (none yet, unpaid, never paid, canceled), and a deletion
    # never establishes anything.
    current_id = user.get("stripe_subscription_id")
    if subscription_id != current_id and (deleted or has_live_subscription(user)):
        # No marker, as for no_matching_user: if this subscription becomes
        # current later, a dashboard Resend must reprocess the event.
        if not deleted and status in LIVE_SUBSCRIPTION_STATUSES:
            logger.error(
                "User %s has a second live Stripe subscription %s (%s) besides "
                "current %s — likely double-billed; ignoring it",
                user["auth_id"], subscription_id, status, current_id,
            )
            # Needs a human (#996). The event id finds the rest in Stripe.
            report_failure(
                "second-subscription",
                message=f"A customer has a second live Stripe subscription and is likely billed twice (event {event_id})",
                every_time=True,
                group="stripe-webhook",
            )
        else:
            logger.info(
                "Stripe %s for subscription %s is not user %s's current %s — ignoring",
                event_type, subscription_id, user["auth_id"], current_id,
            )
        if deleted:
            # Also the retry of a deletion whose consent write failed after
            # the user write had already cleared this id (#948).
            await sync_renewal_consent(user["auth_id"], _ended_at(subscription, event_created))
        return {"status": "not_current_subscription", "event_id": event_id}

    if deleted:
        plan = DEFAULT_PLAN
        subscription_id = status = None  # the subscription is gone; don't retain a dead id
    else:
        # Status first, then price: see SUBSCRIPTION_STATUS_PLAN for the policy.
        price_ids = [
            ((item or {}).get("price") or {}).get("id")
            for item in (subscription.get("items") or {}).get("data") or []
        ]
        plan = plan_for_subscription(status, price_ids)
        policy = SUBSCRIPTION_STATUS_PLAN.get(status)
        if policy is None:
            logger.error(
                "Stripe subscription %s has unknown status %r — treating as %s",
                subscription_id, status, plan,
            )
            report_failure(
                "unknown-status",
                message=f"A Stripe subscription has a status this app does not know (event {event_id})",
                group="stripe-webhook",
            )
        elif policy == PRICED and plan == DEFAULT_PLAN:
            # A paying subscriber is about to land on free: the pro price is
            # unset or Stripe sent one we don't know. Needs a human.
            logger.error(
                "Stripe subscription %s is %s but no price %s matches "
                "STRIPE_PRICE_ID_PRO — user resolves to %s",
                subscription_id, status, price_ids, plan,
            )
            report_failure(
                "price-not-matched",
                message=f"A paying subscription matches no configured price, so its user is on the free plan (event {event_id})",
                group="stripe-webhook",
            )

    # Out-of-order guard. Stripe does not order deliveries, so an older
    # subscription.updated can arrive after a newer one and overwrite the plan
    # with a stale value — a real downgrade for a paying user. Idempotency above
    # only prevents the SAME event twice; this prevents an EARLIER one landing
    # last. Events without a timestamp (older payload shapes) are applied as
    # before rather than dropped.
    #
    # Known limit: `created` has one-second granularity, so two updates inside
    # the same second cannot be ordered by it. The filter uses `$lte` so
    # same-second events are still applied (last-write-wins within one second,
    # the pre-existing behaviour) rather than silently dropped.
    # The complete fix is to re-fetch the subscription from Stripe on each event
    # and apply canonical state; that trades an extra API call (and a new failure
    # mode when Stripe is unreachable) for exactness, and is the upgrade path if
    # same-second races ever show up in practice.
    # Enforced by Mongo as part of the write, not by a read here. Two deliveries
    # for the same customer carry DIFFERENT event ids, so nothing serializes
    # them: a read-then-write check lets both pass and the older one land last.
    # The condition goes in the query instead.
    #
    # One watermark per subscription (#912): with one per user, a new
    # subscription's first event, created a moment before the old one's deletion
    # landed, was refused as stale and the subscriber left on free. The per-user
    # `stripe_event_created` written before #912 still guards a subscription
    # that has no mark of its own yet.
    ordering_filter = None
    mark = f"stripe_event_created_by_subscription.{event_subscription_id}"
    if event_created is not None and event_subscription_id:
        ordering_filter = {
            "$or": [
                {mark: {"$lte": event_created}},
                {
                    "$and": [
                        {mark: {"$exists": False}},
                        {
                            "$or": [
                                {"stripe_event_created": {"$exists": False}},
                                {"stripe_event_created": None},
                                {"stripe_event_created": {"$lte": event_created}},
                            ]
                        },
                    ]
                },
            ]
        }
    # The current subscription is still the one read above, or already this
    # one (#912): two first events for different subscriptions otherwise both
    # pass the check and either is stored. A missing id matches None.
    current_filter = {"stripe_subscription_id": {"$in": [current_id, event_subscription_id]}}
    write_filter = {"$and": [current_filter, ordering_filter]} if ordering_filter else current_filter

    # If a concurrent request linked this stripe_customer_id to a DIFFERENT user
    # between our lookup and this write (TOCTOU — the only way to reach it, since
    # the lookup above wins otherwise), the unique index rejects the $set -> 500
    # -> Stripe retries and its dashboard flags the failing endpoint. That's the
    # right ops signal for an inconsistent billing state; checkout (#221)
    # enforces the 1:1 link at creation time. On subscription.deleted the
    # customer id is deliberately RETAINED — the Stripe customer still exists,
    # only the subscription ended. actor_id makes every plan transition
    # auditable (billing disputes).
    updated = await update_user(
        user["auth_id"],
        {
            # None = keep the current plan (past_due): don't write it at all.
            **({"plan": plan} if plan is not None else {}),
            "stripe_customer_id": customer_id,
            "stripe_subscription_id": subscription_id,
            "stripe_subscription_status": status,
            # The checkout it came from is settled: from here on the subscription
            # decides, and a paid session from before a cancellation must not
            # block the next checkout (#912).
            "stripe_checkout_session_id": None,
            **({"stripe_cancellation": None} if deleted else {}),
            # Watermark the ordering filter above compares against. A keep
            # (past_due) write sets no plan, so it doesn't advance it: otherwise
            # a resent older `active` (its first delivery lost) would be
            # rejected as stale and a paying user left on free (#768). The
            # filter still guards the keep write itself.
            **(
                {mark: event_created}
                if event_created is not None and event_subscription_id and plan is not None
                else {}
            ),
        },
        actor_id=f"stripe:{event_id}",
        extra_filter=write_filter,
    )

    if updated is None:
        # Another event changed the current subscription since the read:
        # decide again against what is stored now, once.
        now = await get_user_by_auth_id(user["auth_id"])
        if (now or {}).get("stripe_subscription_id") not in (current_id, event_subscription_id):
            if _again:
                return {"status": "not_current_subscription", "event_id": event_id}
            return await _apply_subscription_event(
                event_type, subscription, event_id, event_created, _again=True
            )
        if ordering_filter is None:
            # Nothing written and nothing to say why: no marker, so a resend retries.
            return {"status": "not_applied", "event_id": event_id}

    if updated is None and ordering_filter is not None:
        # The user exists (looked up above), so a no-match means the ordering
        # condition rejected this write: a newer event has already been applied.
        logger.info(
            "Stripe %s (created=%s) is older than the applied event for user %s "
            "— ignoring",
            event_type,
            event_created,
            user["auth_id"],
        )
        return {"status": "stale_event", "event_id": event_id}

    if not deleted:
        # cancel_at, not cancel_at_period_end: a portal cancellation sets it in
        # both of Stripe's billing modes, and only classic mode sets the other.
        cancel_at = subscription.get("cancel_at")
        ends_at = datetime.fromtimestamp(cancel_at, timezone.utc) if cancel_at else None
        await record_cancellation(
            user["auth_id"], event_subscription_id, ends_at, event_created,
            payment_overdue=status == "past_due",
        )

    # The consent record lives until the subscription ends + 4 years (#948).
    await sync_renewal_consent(user["auth_id"], _ended_at(subscription, event_created))

    # Report the stored plan, whether this event wrote it or kept it.
    plan = (updated or {}).get("plan", plan) or DEFAULT_PLAN
    logger.info("Stripe %s: user %s plan is %s", event_type, user["auth_id"], plan)
    return {"status": "processed", "plan": plan}
