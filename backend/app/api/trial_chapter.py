"""The one chapter a free trial covers: whether another needs Pro, and the hold a draft takes."""

import logging
from typing import Dict, Optional

from fastapi import Depends

from app.api.dependencies import _is_exempt_e2e_user
from app.core.config import settings
from app.core.reporting import report_failure
from app.core.security import get_current_user_from_session
from app.db.milestones import note_trial_limit
from app.db.trial_draft import claim_chapter, release_chapter

logger = logging.getLogger(__name__)


def _trial_chapter_cap(current_user: Dict) -> int:
    """How many chapters this account's trial covers; 0 when it has no such limit.

    Skipped like the entitlement gate: BYPASS_AUTH, PLAN_ENFORCEMENT_ENABLED off,
    and the staging E2E account. Paid plans have no cap.
    """
    from app.core.entitlements import draft_chapter_cap_for_plan

    if settings.BYPASS_AUTH or not settings.PLAN_ENFORCEMENT_ENABLED:
        return 0
    if _is_exempt_e2e_user(current_user):
        return 0
    return max(draft_chapter_cap_for_plan(current_user.get("plan")), 0)


def chapter_needs_pro(current_user: Dict, book_id: str, chapter_id: str) -> bool:
    """Whether the trial was used on other chapters, so this one needs Pro (#1418)."""
    cap = _trial_chapter_cap(current_user)
    used = current_user.get("trial_draft_chapters") or []
    return 0 < cap <= len(used) and f"{book_id}:{chapter_id}" not in used


async def require_trial_chapter(
    book_id: str,
    chapter_id: str,
    current_user: Dict = Depends(get_current_user_from_session),
) -> None:
    """Refuse new interview questions, with 402, for a chapter that needs Pro.

    Only checks: a draft is what uses the trial's chapter. List it before the
    quota, so a refusal is never metered.
    """
    from app.core.entitlements import DEFAULT_PLAN, TRIAL_DENIAL_MESSAGES
    from app.utils.error_handlers import handle_entitlement_denied

    if chapter_needs_pro(current_user, book_id, chapter_id):
        note_trial_limit(current_user, "second_chapter")
        raise handle_entitlement_denied(
            feature="chapter_questions",
            plan=current_user.get("plan") or DEFAULT_PLAN,
            message=TRIAL_DENIAL_MESSAGES["chapter_questions"],
        )


async def claim_trial_draft_chapter(
    current_user: Dict, book_id: str, chapter_id: str
) -> Optional[str]:
    """Hold a free trial to AI drafts for one chapter (owner decision 2026-10-28).

    The first chapter a free account drafts is recorded on the user; a draft for
    any other chapter is refused with 402 and an upgrade message. Redrafting a
    recorded chapter is allowed (the trial's AI allowance still meters it).
    Returns this request's hold, for ``release_trial_draft_chapter``; see
    ``app.db.trial_draft``.

    Called by the draft endpoint once ownership and the request are checked.
    None when the account has no such limit; see ``_trial_chapter_cap``.
    """
    from app.core.entitlements import DEFAULT_PLAN, TRIAL_DENIAL_MESSAGES
    from app.utils.error_handlers import handle_entitlement_denied

    cap = _trial_chapter_cap(current_user)
    if cap == 0:
        return None
    plan = current_user.get("plan") or DEFAULT_PLAN

    hold = await claim_chapter(current_user["auth_id"], f"{book_id}:{chapter_id}", cap)
    if hold is None:
        note_trial_limit(current_user, "second_chapter")
        raise handle_entitlement_denied(
            feature="generate_draft",
            plan=plan,
            message=TRIAL_DENIAL_MESSAGES["generate_draft"],
        )
    return hold


async def release_trial_draft_chapter(
    current_user: Dict, book_id: str, chapter_id: str, hold: Optional[str]
) -> None:
    """Let the trial choose again after an outage on our side refused its draft
    (#1413). A failure is reported, not raised: the user needs to hear about the
    outage, and keeping the chapter is the safe way to be wrong."""
    if hold is None:
        return
    try:
        await release_chapter(current_user["auth_id"], f"{book_id}:{chapter_id}", hold)
    except Exception as error:
        logger.error("Could not release a trial draft chapter", exc_info=True)
        report_failure("trial-draft-release", error)
