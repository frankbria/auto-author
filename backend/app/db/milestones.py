"""Progress milestones (#1385): the first day an account reached each step from
sign-up to payment, so that we can count how far new accounts get.

The owner approved exactly this on 2026-12-19, and the privacy policy says it
(sections 2, 3 and 8): five dates and which trial limit came first, for things
that happen in the first 30 days, deleted 180 days after sign-up or with the
account. Recording anything else, or keeping it longer, needs a new decision
from them. Nothing about the writing, the book or the chapter goes in.

They live in ``milestones`` on the users document. Account deletion removes that
document, and the record kept afterwards copies only ``RETAINED_FIELDS``.
"""

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Dict, Literal, Optional

from pymongo import ReturnDocument

from app.core.entitlements import DEFAULT_PLAN
from app.core.reporting import report_failure
from app.db.base import get_collection
from app.db.user import user_key

logger = logging.getLogger(__name__)

Step = Literal["book", "preview", "used", "limit", "checkout"]
LimitReason = Literal["second_chapter", "export", "allowance"]

RECORD_FOR = timedelta(days=30)
KEEP_FOR = timedelta(days=180)
WRITE_TIMEOUT_SECONDS = 5

# The app_meta document holding the moment this version first ran. Accounts made
# before it signed up under the policy that didn't mention milestones.
RECORDING_FROM = "milestones_recorded_from"

# Set on the account of someone who objected (#1438, app/scripts/milestones_off.py).
# Only that: not when or why. Nothing is recorded for them, or counted.
OFF = "milestones_off"

# asyncio keeps only a weak reference to a task.
_running: set[asyncio.Task] = set()


async def start_recording() -> datetime:
    """Record milestones for accounts made from now on. Run at start-up; a later
    run keeps the first one's moment."""
    marker = await (await get_collection("app_meta")).find_one_and_update(
        {"_id": RECORDING_FROM},
        {"$setOnInsert": {"at": datetime.now(timezone.utc)}},
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    return marker["at"]


async def write_milestone(
    auth_id: str, step: Step, reason: Optional[LimitReason] = None, now: Optional[datetime] = None
) -> bool:
    """Record today as the day ``auth_id`` first reached ``step``, and whether
    that was done. Every condition is in the one write, so two requests at once
    record one, and a date never changes."""
    now = now or datetime.now(timezone.utc)
    marker = await (await get_collection("app_meta")).find_one({"_id": RECORDING_FROM})
    if marker is None:
        return False
    # The policy says dates, so the time of day is not kept.
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    fields = {f"milestones.{step}": today}
    if reason:
        fields[f"milestones.{step}_reason"] = reason
    result = await (await get_collection("users")).update_one(
        {
            **user_key(auth_id),
            "createdAt": {"$gte": marker["at"], "$gt": now - RECORD_FOR},
            "deleted_at": {"$exists": False},
            OFF: {"$ne": True},
            f"milestones.{step}": {"$exists": False},
        },
        {"$set": fields},
    )
    return bool(result.modified_count)


async def _write_in_time(*milestone) -> None:
    try:
        await asyncio.wait_for(write_milestone(*milestone), WRITE_TIMEOUT_SECONDS)
    except Exception as error:
        logger.error("Could not record a progress milestone", exc_info=True)
        report_failure("milestone", error)


def note_milestone(auth_id: str, step: Step, reason: Optional[LimitReason] = None) -> None:
    """Record a milestone beside the request, which neither waits for it nor
    hears of a failure. A lost one leaves a count slightly low."""
    task = asyncio.create_task(_write_in_time(auth_id, step, reason))
    _running.add(task)
    task.add_done_callback(_running.discard)


def note_trial_limit(user: Dict, reason: LimitReason) -> None:
    """Note that the free trial stopped ``user``. Other plans' limits don't count."""
    if (user.get("plan") or DEFAULT_PLAN) == DEFAULT_PLAN:
        note_milestone(user["auth_id"], "limit", reason)


async def purge_old_milestones(now: Optional[datetime] = None) -> int:
    """Delete the milestones of every account that signed up 180 days ago or
    more. Run daily by the housekeeping task."""
    now = now or datetime.now(timezone.utc)
    result = await (await get_collection("users")).update_many(
        {"milestones": {"$exists": True}, "createdAt": {"$lte": now - KEEP_FOR}},
        {"$unset": {"milestones": ""}},
    )
    return result.modified_count
