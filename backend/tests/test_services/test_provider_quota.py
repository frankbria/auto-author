"""An OpenAI 429 for billing is an outage, not a rate limit (#775, #1407).

Staging's real-auth E2E showed "AI service rate limit exceeded" on every run for
12 days with no code change: a 429 that no amount of waiting fixes. Only the
OpenAI wire is stubbed here; the retry loop and error mapping are real.

It happened again for 24 days (#1407): OpenAI now puts ``insufficient_quota`` in
``type`` and a narrower reason in ``code``.
"""
import logging

import httpx
import openai
import pytest

from app.services.ai_errors import (
    AIProviderQuotaError,
    AIRateLimitError,
    AIServiceUnavailableError,
)
from app.services.ai_service import AIService
from tests.test_services.openai_autospec import autospec_openai_client


def _openai_429(code: str | None, type_: str | None = None, message: str = "stub") -> openai.RateLimitError:
    """The error the SDK raises for a 429, with a body shaped like OpenAI's."""
    request = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")
    body = {"message": message, "type": type_, "param": None, "code": code}
    return openai.RateLimitError(
        f"Error code: 429 - {code}",
        response=httpx.Response(429, request=request),
        body=body,
    )


def _service(error: openai.RateLimitError) -> AIService:
    svc = AIService()
    svc.base_delay = 0  # keep the real retry loop, skip its sleeps
    svc.client = autospec_openai_client()
    svc.client.chat.completions.create.side_effect = error
    return svc


@pytest.mark.asyncio
async def test_insufficient_quota_is_a_non_retryable_outage():
    svc = _service(_openai_429("insufficient_quota", "insufficient_quota"))

    with pytest.raises(AIProviderQuotaError) as exc:
        await svc.generate_clarifying_questions(summary="s" * 200, num_questions=3)

    err = exc.value
    assert err.error_code == "AI_PROVIDER_QUOTA_EXHAUSTED"
    assert err.retryable is False
    assert err.retry_after is None
    # Endpoints map AIServiceUnavailableError to 503: the user is not being
    # rate limited, the service is down until the operator adds credit.
    assert isinstance(err, AIServiceUnavailableError)
    assert "rate limit" not in err.message.lower()
    # Retrying a billing refusal only delays the error.
    assert svc.client.chat.completions.create.call_count == 1


# What staging's provider answered on 2026-12-19, field for field.
NO_CREDIT = _openai_429(
    "credit_balance_exhausted",
    "insufficient_quota",
    "You have no credits remaining. Add credits to continue using the API",
)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error",
    [
        NO_CREDIT,
        _openai_429("insufficient_quota"),
        _openai_429(None, "insufficient_quota"),
        # OpenAI's spend-limits guide lists these codes without saying which
        # type they carry, so each must be enough on its own.
        _openai_429("credit_balance_exhausted"),
        _openai_429("organization_spend_limit_exceeded"),
        _openai_429("project_spend_limit_exceeded"),
        _openai_429("api_key_spend_limit_exceeded"),
        _openai_429("organization_usage_limit_exceeded"),
    ],
    ids=lambda e: f"code={e.code} type={e.type}",
)
async def test_every_billing_429_is_one_request_and_one_critical_line(error, caplog):
    svc = _service(error)

    with caplog.at_level(logging.WARNING, logger="app.services.ai_service"):
        with pytest.raises(AIProviderQuotaError) as exc:
            await svc.generate_clarifying_questions(summary="s" * 200, num_questions=3)

    assert exc.value.error_code == "AI_PROVIDER_QUOTA_EXHAUSTED"
    assert svc.client.chat.completions.create.call_count == 1
    [critical] = [r.getMessage() for r in caplog.records if r.levelname == "CRITICAL"]
    assert f"code={error.code}" in critical
    assert f"type={error.type}" in critical
    assert "Rate limit hit" not in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error",
    [
        _openai_429("rate_limit_exceeded", "requests"),
        _openai_429("rate_limit_exceeded", "tokens"),
        # Compatible providers may send neither. The wording must not decide:
        # a rate limit can mention billing too.
        _openai_429(None, None, "Rate limit reached. Add credits or check your billing to raise it."),
    ],
    ids=["requests", "tokens", "neither, and it mentions billing"],
)
async def test_real_rate_limit_still_retries_and_maps_to_429_error(error, caplog):
    svc = _service(error)

    with caplog.at_level(logging.WARNING, logger="app.services.ai_service"):
        with pytest.raises(AIRateLimitError) as exc:
            await svc.generate_clarifying_questions(summary="s" * 200, num_questions=3)

    assert exc.value.error_code == "AI_RATE_LIMIT"
    assert svc.client.chat.completions.create.call_count == svc.max_retries
    assert [r for r in caplog.records if r.levelname == "CRITICAL"] == []
    # The log names the fields the decision was made on.
    assert f"code={error.code} type={error.type}" in caplog.text


@pytest.mark.asyncio
async def test_summary_analysis_raises_the_outage_instead_of_a_failed_analysis():
    svc = _service(NO_CREDIT)

    with pytest.raises(AIProviderQuotaError):
        await svc.analyze_summary_for_toc("s" * 200)


@pytest.mark.asyncio
async def test_the_sdk_reads_the_refusal_off_the_wire():
    """The errors above are built by hand; this one the SDK parses from HTTP."""
    sent = []

    def answer(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(429, json={"error": NO_CREDIT.body})

    svc = AIService()
    svc.base_delay = 0
    svc.client = openai.OpenAI(
        api_key="stub",
        max_retries=0,
        http_client=httpx.Client(transport=httpx.MockTransport(answer)),
    )

    with pytest.raises(AIProviderQuotaError):
        await svc.generate_clarifying_questions(summary="s" * 200, num_questions=3)

    assert len(sent) == 1
