"""Voice answers: a recording in, its text out, the audio gone (mobile slice 04).

``POST /books/{book}/chapters/{chapter}/questions/{question}/transcriptions?upload_id=<uuid>``
takes the recording as the raw request body (M4A from the phone app, or WAV)
and returns its transcript for the person to check. Nothing is saved to the
answer here: the app saves the checked text with the ordinary answer save.

What this route promises:

- **The audio is never kept.** The body is streamed into one private temp file
  (mode 0600) and removed in a ``finally`` whatever happens: success, refusal,
  provider failure, timeout or a dropped connection. Nothing of it is logged,
  stored in Mongo or sent to error reports (Sentry never attaches request
  bodies here: app/main.py).
- **Limits on the server.** Size before anything else, then the length
  measured from the file itself (app/services/audio_probe.py), at most
  ``TRANSCRIPTION_MAX_RECORDING_SECONDS``. Minutes are charged in seconds of
  audio against the plan's transcription allowance, never the AI allowance.
- **A retry costs nothing.** The phone sends the same ``upload_id`` on every
  retry of one recording; the first request claims it, a finished one is
  answered from its record, and a failed one gives its claim and its minutes
  back (app/db/transcriptions.py).
- **Only your own.** The same session cookie as every route; the book must be
  the caller's and the question one of theirs in that chapter.
"""

import asyncio
import logging
import math
import os
import tempfile
import uuid
from datetime import datetime, timezone
from typing import Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from starlette.requests import ClientDisconnect

from app.api.dependencies import _is_exempt_e2e_user, get_rate_limiter
from app.core.config import settings
from app.core.entitlements import DEFAULT_PLAN, transcription_caps_for_plan
from app.core.reporting import report_failure
from app.core.security import get_current_user_from_session
from app.db.database import get_book_owner_id
from app.db.questions import get_question_by_id
from app.db.transcriptions import (
    DONE, NEW, OTHER_QUESTION, claim_upload, finish_upload, release_upload,
)
from app.db.usage import increment_usage, refund_usage
from app.schemas.errors import ErrorCode, create_error_response
from app.services.audio_probe import AudioUnreadable, probe
from app.services.transcription_service import TranscriptionFailed, transcribe
from app.utils.error_handlers import (
    generate_request_id, handle_book_not_found, handle_question_not_found,
    handle_unauthorized_access,
)

logger = logging.getLogger(__name__)

router = APIRouter()

# The recorder stops at the limit; an encoder's last frame can run a little past it.
LENGTH_TOLERANCE_SECONDS = 1
IN_PROGRESS_RETRY_SECONDS = 5
# The whole upload must arrive within this; with the provider's timeout it
# stays well inside the time after which a retry may take a claim over
# (app/db/transcriptions.py STALE_AFTER).
RECEIVE_DEADLINE_SECONDS = 300
# Per person: a generous interview session, well short of a runaway client.
TRANSCRIPTIONS_PER_HOUR = 30


def _refusal(code: ErrorCode, message: str, status_code: int, request_id: str,
             headers: Optional[Dict[str, str]] = None) -> HTTPException:
    body = create_error_response(
        error_code=code, message=message, status_code=status_code, request_id=request_id,
    )
    return HTTPException(status_code=status_code, detail=body.model_dump(mode="json"), headers=headers)


def _minutes(seconds: int) -> int:
    return seconds // 60


def _minutes_refusal(period: str, limit: int, used_before: int, request_id: str) -> HTTPException:
    """The transcription allowance is spent: its own code and words, apart from
    the AI allowance's refusal, and nothing about buying more (the app has no
    purchase flow)."""
    left = max(0, limit - used_before)
    if period == "day":
        when = "today"
        resets = " They reset at midnight UTC."
    else:
        when = "in the free trial"
        resets = ""
    if left >= 60:
        message = (
            f"This recording is longer than the {_minutes(left)} minutes of voice answers "
            f"you have left {when}.{resets} You can record a shorter answer or type it."
        )
    else:
        message = (
            f"You've used the {_minutes(limit)} minutes of voice answers {when}.{resets} "
            "You can still type your answer."
        )
    return _refusal(
        ErrorCode.TRANSCRIPTION_MINUTES_USED, message, status.HTTP_429_TOO_MANY_REQUESTS, request_id,
        headers={
            "X-Transcription-Period": period,
            "X-Transcription-Limit-Seconds": str(limit),
            "X-Transcription-Left-Seconds": str(left),
        },
    )


def _parse_upload_id(upload_id: str, request_id: str) -> str:
    try:
        return str(uuid.UUID(upload_id))
    except (ValueError, AttributeError, TypeError):
        raise _refusal(
            ErrorCode.INVALID_PARAMETER, "upload_id must be a UUID.",
            status.HTTP_422_UNPROCESSABLE_CONTENT, request_id,
        ) from None


async def _receive(request: Request, request_id: str) -> str:
    """Stream the body into a new private temp file, refusing it past the size
    cap. Returns the file's path; the caller removes it."""
    cap = settings.TRANSCRIPTION_MAX_UPLOAD_BYTES
    too_large = _refusal(
        ErrorCode.RECORDING_TOO_LARGE,
        f"This recording is larger than {cap // (1024 * 1024)} MB.",
        status.HTTP_413_CONTENT_TOO_LARGE, request_id,
    )
    fd, path = tempfile.mkstemp(prefix="voice-answer-")
    try:
        received = 0
        with os.fdopen(fd, "wb") as out:
            async for chunk in request.stream():
                received += len(chunk)
                if received > cap:
                    raise too_large
                out.write(chunk)
        if received == 0:
            raise _refusal(
                ErrorCode.RECORDING_UNREADABLE, "The recording was empty.",
                status.HTTP_400_BAD_REQUEST, request_id,
            )
        return path
    except BaseException:
        _remove(path)
        raise


def _remove(path: Optional[str]) -> None:
    if not path:
        return
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass
    except OSError as error:
        # Loud: a recording left on disk is the one thing this route must not do.
        logger.error("Could not delete a voice recording's temp file (%s)", type(error).__name__)
        report_failure("voice-temp-file-not-deleted", error, every_time=True)


async def _charge(current_user: Dict, user_id: str, seconds: int, request_id: str) -> Tuple[List[str], Optional[int]]:
    """Charge ``seconds`` to each of the plan's transcription windows, or refuse.

    Returns the keys charged (for a refund if the request fails) and the
    seconds left in the tightest window, or None when nothing is metered.
    """
    if settings.BYPASS_AUTH or _is_exempt_e2e_user(current_user):
        return [], None
    plan = current_user.get("plan") or DEFAULT_PLAN
    caps = transcription_caps_for_plan(plan)
    if caps is None and not settings.PLAN_ENFORCEMENT_ENABLED:
        caps = transcription_caps_for_plan(DEFAULT_PLAN)
    if caps is None:
        raise _refusal(
            ErrorCode.TRANSCRIPTION_NOT_AVAILABLE,
            "Voice answers aren't available on this account. You can still type your answer.",
            status.HTTP_403_FORBIDDEN, request_id,
        )

    now = datetime.now(timezone.utc)
    charged: List[str] = []
    left: Optional[int] = None
    try:
        for period, limit in caps:
            if limit <= 0:  # window switched off
                continue
            if period == "day":
                key, ttl = f"tx:day:{now:%Y-%m-%d}", 2 * 86400
            else:
                key, ttl = "tx:trial:total", None
            total = await increment_usage(user_id, key, ttl, amount=seconds)
            charged.append(key)
            if total > limit:
                logger.warning(
                    "Transcription minutes used: subject=%s period=%s limit=%s total=%s",
                    user_id, period, limit, total,
                )
                raise _minutes_refusal(period, limit, total - seconds, request_id)
            left = limit - total if left is None else min(left, limit - total)
    except BaseException:
        await _refund(user_id, charged, seconds)
        raise
    return charged, left


async def _refund(user_id: str, keys: List[str], seconds: int) -> None:
    for key in keys:
        try:
            await refund_usage(user_id, key, amount=seconds)
        except Exception as error:
            logger.error("Could not give back transcription seconds", exc_info=True)
            report_failure("transcription-refund", error)


@router.post("/{book_id}/chapters/{chapter_id}/questions/{question_id}/transcriptions")
async def transcribe_answer(
    book_id: str,
    chapter_id: str,
    question_id: str,
    request: Request,
    upload_id: str = Query(..., description="A UUID the app picks per recording and repeats on retries"),
    current_user: Dict = Depends(get_current_user_from_session),
    rate_limit_info: Dict = Depends(get_rate_limiter(limit=TRANSCRIPTIONS_PER_HOUR, window=3600)),
):
    """Transcribe a voice answer for the caller to check before saving it."""
    request_id = generate_request_id()
    upload_id = _parse_upload_id(upload_id, request_id)
    user_id = current_user.get("auth_id")

    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > settings.TRANSCRIPTION_MAX_UPLOAD_BYTES:
        raise _refusal(
            ErrorCode.RECORDING_TOO_LARGE,
            f"This recording is larger than {settings.TRANSCRIPTION_MAX_UPLOAD_BYTES // (1024 * 1024)} MB.",
            status.HTTP_413_CONTENT_TOO_LARGE, request_id,
        )

    owner_id = await get_book_owner_id(book_id)
    if owner_id is None:
        raise handle_book_not_found(book_id, request_id)
    if owner_id != user_id:
        raise handle_unauthorized_access(
            resource_type="book", resource_id=book_id, user_id=user_id,
            required_permission="owner", request_id=request_id,
        )
    question = await get_question_by_id(question_id, user_id)
    if not question or question.get("book_id") != book_id or question.get("chapter_id") != chapter_id:
        raise handle_question_not_found(question_id, request_id)

    state, record = await claim_upload(user_id, upload_id, question_id)
    if state == DONE:
        return {"text": record.get("text", ""), "seconds": record.get("seconds", 0),
                "upload_id": upload_id, "repeated": True, "seconds_left": None}
    if state == OTHER_QUESTION:
        raise _refusal(
            ErrorCode.UPLOAD_ID_REUSED, "This upload id was used for another question.",
            status.HTTP_409_CONFLICT, request_id,
        )
    if state != NEW:
        raise _refusal(
            ErrorCode.TRANSCRIPTION_IN_PROGRESS, "This recording is still being transcribed.",
            status.HTTP_409_CONFLICT, request_id,
            headers={"Retry-After": str(IN_PROGRESS_RETRY_SECONDS)},
        )

    token = record["token"]
    path: Optional[str] = None
    charged: List[str] = []
    seconds = 0
    finished = False
    try:
        try:
            async with asyncio.timeout(RECEIVE_DEADLINE_SECONDS):
                path = await _receive(request, request_id)
        except TimeoutError:
            raise _refusal(
                ErrorCode.RECORDING_UNREADABLE,
                "The recording took too long to upload. Try again on a steadier connection.",
                status.HTTP_408_REQUEST_TIMEOUT, request_id,
            ) from None
        try:
            with open(path, "rb") as fh:
                info = probe(fh)
        except AudioUnreadable:
            raise _refusal(
                ErrorCode.RECORDING_UNREADABLE,
                "This recording couldn't be read. Record it again in the app.",
                status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, request_id,
            ) from None
        limit = settings.TRANSCRIPTION_MAX_RECORDING_SECONDS
        if info.seconds > limit + LENGTH_TOLERANCE_SECONDS:
            raise _refusal(
                ErrorCode.RECORDING_TOO_LONG,
                f"A voice answer can be up to {_minutes(limit)} minutes long.",
                status.HTTP_413_CONTENT_TOO_LARGE, request_id,
                headers={"X-Transcription-Max-Seconds": str(limit)},
            )
        seconds = max(1, math.ceil(info.seconds))
        charged, left = await _charge(current_user, user_id, seconds, request_id)

        try:
            transcript = await transcribe(path, info.format)
        except TranscriptionFailed as failure:
            if failure.timed_out:
                raise _refusal(
                    ErrorCode.TRANSCRIPTION_FAILED,
                    "Turning this recording into text took too long. Try again in a moment.",
                    status.HTTP_504_GATEWAY_TIMEOUT, request_id,
                ) from None
            raise _refusal(
                ErrorCode.TRANSCRIPTION_FAILED,
                "This recording couldn't be turned into text just now. Try again in a moment.",
                status.HTTP_502_BAD_GATEWAY, request_id,
            ) from None

        # The provider's own count of the audio, if it is longer than ours, is
        # what it billed: charge the difference (never refused: it is done).
        if transcript.provider_seconds and charged:
            extra = math.ceil(transcript.provider_seconds) - seconds
            if extra > 0:
                for key in charged:
                    ttl = 2 * 86400 if key.startswith("tx:day:") else None
                    await increment_usage(user_id, key, ttl, amount=extra)
                seconds += extra
                left = None if left is None else left - extra

        if not await finish_upload(user_id, upload_id, token, transcript.text, seconds):
            # A retry took the claim over: it answers for this upload now. This
            # request still returns what the provider gave it, already charged.
            logger.warning("Voice upload claim was taken over before it finished")
        finished = True
        logger.info(
            "Voice answer transcribed: format=%s seconds=%s rate=%s",
            info.format, seconds, info.sample_rate,
        )
        return {"text": transcript.text, "seconds": seconds, "upload_id": upload_id,
                "repeated": False, "seconds_left": left}
    except ClientDisconnect:
        logger.info("Voice upload ended by the client before it finished")
        raise HTTPException(status_code=400, detail="The upload did not finish.") from None
    finally:
        _remove(path)
        if not finished:
            await _refund(user_id, charged, seconds)
            try:
                await release_upload(user_id, upload_id, token)
            except Exception as error:
                logger.error("Could not release a voice upload claim", exc_info=True)
                report_failure("transcription-release", error)
