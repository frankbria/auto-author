from fastapi import Depends, HTTPException, status, Request
from typing import Dict, Optional, Any
import logging
import time
import re

from datetime import datetime, timezone

from app.db.database import create_audit_log
from app.db.trial_draft import claim_chapter, release_chapter
from app.db.usage import increment_usage, refund_usage
from app.services.ai_service import model_call_may_be_billed
from app.core.config import settings, is_production_env
from app.core.security import get_current_user_from_session
from app.core.reporting import report_failure

logger = logging.getLogger(__name__)


def _is_exempt_e2e_user(current_user: Dict) -> bool:
    """True for a designated staging E2E test account.

    The staging E2E suite signs in as ONE real user (BYPASS_AUTH off — it tests
    real auth end-to-end) and legitimately blows past human per-user limits, so
    the rate limiter (#180) and AI quota (#173) throttled it into perpetual red.
    Exempt that specific account — same idea as the existing ``BYPASS_AUTH``
    skip, keyed on email and FENCED to non-production so it can never loosen
    limits on the real product.
    """
    if is_production_env():
        return False
    exempt = settings.E2E_EXEMPT_EMAILS
    if not exempt:
        return False
    email = (current_user.get("email") or "").strip().lower()
    if not email:
        return False
    return email in {e.strip().lower() for e in exempt.split(",") if e.strip()}


def sanitize_input(text: str) -> str:
    """Basic sanitization of user input"""
    if not text:
        return text

    # Remove any potential script tags
    text = re.sub(r"<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>", "", text)

    # Remove any potential HTML tags
    text = re.sub(r"<[^>]*>", "", text)

    # Replace multiple spaces with a single space
    text = re.sub(r"\s+", " ", text)

    return text.strip()


def get_rate_limiter(limit: int = 10, window: int = 60):
    """Create a rate limiter dependency with specific limits (issue #180).

    Buckets are keyed per **authenticated user** (every rate-limited endpoint
    also requires session auth, so FastAPI's per-request dependency cache makes
    the user lookup free) and persisted in Mongo via the same atomic
    ``$inc``+TTL counter as the AI quota (#173) — shared across uvicorn
    workers, surviving restarts, self-evicting.

    Fixed epoch-aligned windows: a client can burst up to 2x the limit across
    a window boundary (standard fixed-window tradeoff; the boundary is now
    predictable, unlike the old first-request-anchored reset). Mongo failure
    propagates (fail-closed) — auth on these endpoints already requires the
    same Mongo, so there's no new blast radius.

    Args:
        limit: Maximum number of requests allowed in the time window
        window: Time window in seconds

    Returns:
        A dependency function that can be used with Depends()
    """

    async def rate_limiter(
        request: Request,
        current_user: Dict = Depends(get_current_user_from_session),
    ):
        """Rate limiting dependency function"""
        # Skip rate limiting in auth-bypass mode (E2E/test only; BYPASS_AUTH is
        # rejected in production by Settings validation), so test suites can
        # create many resources without tripping the limiter.
        if settings.BYPASS_AUTH or _is_exempt_e2e_user(current_user):
            return {"limit": limit, "remaining": limit, "reset": 0}

        # Key per authenticated user; client IP only as a defense-in-depth
        # fallback if a caller somehow has no id.
        subject = (
            current_user.get("auth_id")
            or current_user.get("id")
            or (request.client.host if request.client else "unknown")
        )

        now = time.time()
        bucket_start = int(now // window) * window
        reset_at = bucket_start + window

        # The route as declared ("/books/{book_id}/export/pdf"), not the URL
        # that matched it: keyed on the URL, every book id was a fresh bucket,
        # so "10 exports an hour" meant 10 per book (#798).
        route = getattr(request.scope.get("route"), "path", None)
        if not isinstance(route, str) or not route:
            route = request.url.path
        # With the method: the declared path carries no router prefix, so GET,
        # PATCH and DELETE /users/me were one bucket and a few profile loads
        # refused the account deletion (#886).
        route = f"{request.method} {route}"

        # TTL of 2 windows: the bucket outlives its own window, then Mongo reaps it.
        count = await increment_usage(
            subject, f"rl:{route}:{bucket_start}", ttl_seconds=window * 2
        )

        if count > limit:
            retry_after = max(1, int(reset_at - now) + 1)
            logger.warning(
                "Rate limit exceeded: subject=%s route=%s limit=%s window=%ss count=%s",
                subject, route, limit, window, count,
            )
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Rate limit exceeded. Try again in {retry_after} seconds.",
                headers={
                    "X-RateLimit-Limit": str(limit),
                    "X-RateLimit-Remaining": "0",
                    "X-RateLimit-Reset": str(reset_at),
                    "Retry-After": str(retry_after),
                },
            )

        return {
            "limit": limit,
            "remaining": limit - count,
            "reset": reset_at,
        }

    return rate_limiter


def _quota_exceeded_detail(plan: str, limit: int, period: str) -> str:
    """Say what the cap is, when it resets, and (for free) what Pro raises it to."""
    from app.core.entitlements import ai_quota_for_plan

    pro_daily, pro_monthly = ai_quota_for_plan("pro")
    if period == "trial":
        # The trial's allowance is for the life of the account: nothing resets.
        msg = (
            f"AI usage limit reached ({limit} AI generations in the free trial). "
            "The free trial doesn't reset."
        )
        if pro_monthly > 0:
            msg += f" Upgrade to Pro for {pro_monthly} per month to write your whole book."
        else:
            msg += " Upgrade to Pro to write your whole book."
        return msg

    resets = "midnight UTC" if period == "day" else "the 1st of next month (UTC)"
    msg = (
        f"AI usage limit reached ({limit} generations per {period} on the {plan} plan). "
        f"It resets at {resets}."
    )
    if plan != "pro":
        pro = pro_daily if period == "day" else pro_monthly
        if pro > 0:  # a disabled (<=0) Pro window is unlimited, not "0 per day"
            msg += f" Upgrade to Pro for {pro} per {period}."
        else:
            msg += f" Pro has no {period} limit."
    return msg


def get_ai_usage_quota():
    """Create a per-user AI-generation quota dependency (issue #173, cost control).

    Increments a per-user counter (daily + monthly) in Mongo on every call and
    raises 429 once the configured cap is exceeded — enforced *before* the AI
    call so a leaked cookie or runaway client can't rack up unbounded spend.

    Counts off the user's ``auth_id``; the cap comes from the user's ``plan``
    (``app.core.entitlements.ai_quota_for_plan``, #766).

    The charge is taken up front and handed back when the request fails
    without a model call the provider may have billed for. Either none was
    attempted (#798): a refusal past the cap, a failed validation, a book that
    is missing or someone else's, a rate limit. Or the provider refused over our
    own account: no credit, a rejected key, a model we can't use (#1413). It is
    a dependency with ``yield`` for that reason; FastAPI raises the request's failure at the
    yield. After any other call the charge stays whatever happens next,
    including a timeout or a 4xx such as a truncated draft.

    Charging only on success would be simpler and wrong: requests running at
    once would all pass the cap, and a process that died would give away a call
    we paid for.
    """

    async def check_quota(
        current_user: Dict = Depends(get_current_user_from_session),
        request: Request = None,  # noqa: RUF013 (FastAPI injects; None only for direct-call tests)
    ):
        # Bare `Request` annotation so FastAPI injects the real request in
        # production; the None default keeps the direct-call unit tests working
        # without a stub. NB: Optional[Request] would NOT be injected — FastAPI
        # only special-cases the bare Request type, and a Union raises
        # FastAPIError at route registration (would block startup).
        # Skip in auth-bypass mode (E2E/test) and when disabled, mirroring the
        # rate limiter so test suites can generate freely.
        if (
            settings.BYPASS_AUTH
            or not settings.AI_QUOTA_ENABLED
            or _is_exempt_e2e_user(current_user)
        ):
            yield
            return

        user_id = (
            current_user.get("auth_id")
            or current_user.get("id")
        )
        if not user_id:
            # Auth runs before this dependency, so an authenticated user always
            # has an id; fail closed rather than silently un-metering if not.
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Unable to identify user for AI usage metering.",
            )

        from app.core.entitlements import (
            DEFAULT_PLAN, ai_quota_for_plan, ai_trial_total_for_plan,
        )

        plan = current_user.get("plan") or DEFAULT_PLAN
        caps = ai_quota_for_plan(plan)
        if caps is None and settings.PLAN_ENFORCEMENT_ENABLED:
            # restricted / unknown plan: zero allowance. 402 (not 429) so the
            # client shows the upgrade panel, same as the entitlement gate.
            from app.utils.error_handlers import handle_entitlement_denied

            raise handle_entitlement_denied(feature="ai_generation", plan=plan)
        if caps is None:
            # Plan gate switched off: meter as the default plan, like pre-#766.
            plan = DEFAULT_PLAN
            caps = ai_quota_for_plan(plan)
        daily, monthly = caps

        now = datetime.now(timezone.utc)
        windows = (
            ("day", now.strftime("%Y-%m-%d"), daily, 2 * 86400),
            ("month", now.strftime("%Y-%m"), monthly, 40 * 86400),
            # The free trial's lifetime count: one bucket, never expires.
            ("trial", "total", ai_trial_total_for_plan(plan), None),
        )
        charged = []
        try:
            for period, bucket, limit, ttl in windows:
                if limit <= 0:  # window disabled
                    continue
                key = f"{period}:{bucket}"
                count = await increment_usage(user_id, key, ttl)
                charged.append(key)
                if count > limit:
                    path = getattr(getattr(request, "url", None), "path", "unknown")
                    logger.warning(
                        "AI quota exceeded: subject=%s path=%s period=%s limit=%s count=%s",
                        user_id, path, period, limit, count,
                    )
                    raise HTTPException(
                        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                        detail=_quota_exceeded_detail(plan, limit, period),
                        headers={"X-AI-Quota-Limit": str(limit), "X-AI-Quota-Period": period},
                    )
            yield
        except Exception:
            if not model_call_may_be_billed.get():
                for key in charged:
                    # Never retried: a lost reply could mean it was given back
                    # already. Never raised: the user needs the request's own
                    # failure, and the other windows still need theirs.
                    try:
                        await refund_usage(user_id, key)
                    except Exception as error:
                        logger.error("Could not give back an AI generation", exc_info=True)
                        report_failure("ai-usage-refund", error)
            raise

    return check_quota


def get_entitlement_checker(feature: str):
    """Create a per-request entitlement gate for an AI ``feature`` (issue #174).

    Mirrors ``get_ai_usage_quota``: resolves the caller (cached via ``Depends``),
    checks their ``plan`` against ``app.core.entitlements``, and raises 402 when
    the plan doesn't permit ``feature``. For the free-invite beta every plan is
    ``free`` (full access) so this never denies a real user — it's the hook so
    P0.1 keys caps off plan and paid launch adds a tier, not a rebuild.

    Bypassed under ``BYPASS_AUTH`` / when ``PLAN_ENFORCEMENT_ENABLED`` is off,
    matching the rate limiter and quota so tests/E2E aren't gated.
    """

    async def check_entitlement(
        current_user: Dict = Depends(get_current_user_from_session),
    ):
        from app.core.entitlements import DEFAULT_PLAN, is_feature_allowed
        from app.utils.error_handlers import handle_entitlement_denied

        if settings.BYPASS_AUTH or not settings.PLAN_ENFORCEMENT_ENABLED:
            return
        if _is_exempt_e2e_user(current_user):
            return

        plan = current_user.get("plan")
        if not is_feature_allowed(plan, feature):
            from app.core.entitlements import TRIAL_DENIAL_MESSAGES

            # Free is denied only what the trial leaves out: say so, and what
            # Pro adds. A restricted or unknown plan gets the generic text.
            message = (
                TRIAL_DENIAL_MESSAGES.get(feature)
                if (plan or DEFAULT_PLAN) == DEFAULT_PLAN
                else None
            )
            raise handle_entitlement_denied(
                feature=feature, plan=plan or DEFAULT_PLAN, message=message
            )

    return check_entitlement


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


async def audit_request(
    request: Optional[Request],
    current_user: Dict,
    action: str,
    resource_type: str,
    target_id: Optional[str] = None,
    metadata: Optional[Dict] = None,
) -> Dict[str, Any]:
    """
    Log an audit entry for the current request.

    Note: Authentication is handled by get_current_user_from_session via session cookies.
    This function trusts that current_user has already been authenticated.

    Args:
        request: The FastAPI request object (may be None in some contexts)
        current_user: The authenticated user making the request (already validated)
        action: The action being performed (e.g., "create", "update", "delete")
        resource_type: The type of resource being accessed (e.g., "user", "book")
        target_id: The ID of the resource being accessed (if applicable)
        metadata: Optional dictionary of additional metadata to include in the audit log

    Returns:
        User payload dictionary with sub and email fields
    """
    # Create user payload from current_user (already authenticated via session)
    user_payload = {
        "sub": current_user.get("auth_id") or current_user.get("id"),
        "email": current_user.get("email", "")
    }

    # Extract request details (request may be None in some contexts)
    if request is not None:
        method = request.method
        path = request.url.path
        client = getattr(request, "client", None)
        ip_address = getattr(client, "host", None) if client else None
        user_agent = request.headers.get("user-agent", "")
        request_id = (
            str(getattr(request.state, "request_id", None))
            if hasattr(request, "state")
            else None
        )
    else:
        method = None
        path = None
        ip_address = None
        user_agent = ""
        request_id = None

    # Build details dictionary with request info
    details = {
        "method": method,
        "path": path,
        "ip_address": ip_address,
        "user_agent": user_agent,
        "request_id": request_id,
    }

    # Merge in any additional metadata
    if metadata:
        details.update(metadata)

    user_id = current_user.get("auth_id") or current_user.get("id")

    # Create audit log
    await create_audit_log(
        action=action,
        actor_id=user_id,
        target_id=target_id or "unknown",
        resource_type=resource_type,
        details=details,
    )

    # Return user payload
    return user_payload


async def audit_after_commit(**kwargs) -> None:
    """audit_request for a write that has already happened (#847). A failed audit
    row is reported, not raised: a 500 would undo nothing, and the client's retry
    makes a second book or throws away a paid AI result. A write that must not
    happen without its audit row (billing's consent) calls audit_request first."""
    try:
        await audit_request(**kwargs)
    except Exception as error:
        logger.error("Could not audit %s", kwargs.get("action"), exc_info=True)
        report_failure("audit", error)
