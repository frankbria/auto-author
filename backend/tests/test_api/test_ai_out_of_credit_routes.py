"""Every AI route says the service is down when the provider has no credit (#1407).

Only the provider's answer is stubbed, with the body staging received on
2026-12-19. The route, the retry loop, the error mapping and the database are real.
"""

import logging

import httpx
import openai
import pytest

from tests.test_api.test_ai_quota_charging import _charged
from tests.test_services.openai_autospec import make_chat_completion

pytestmark = pytest.mark.asyncio

PROVIDER_TEXT = "You have no credits remaining. Add credits to continue using the API"
OUTAGE = "The AI service is unavailable right now. Please try again later."

ANSWERS = {"question_responses": [{"question": "Q?", "answer": "A."}]}
# Routes that answer with the AI error itself.
PLAIN_ROUTES = [
    ("analyze-summary", None),
    ("generate-questions", {}),
    ("generate-toc", ANSWERS),
    ("chapters/ch1/generate-draft", ANSWERS),
    ("chapters/ch1/transform-style", {"content": "Some text.", "target_style": "professional"}),
    ("chapters/ch1/enhance-text", {"content": "Some text.", "enhancement_type": "clarity"}),
    ("chapters/ch1/enhance-transcription", {"content": "Some text."}),
]


def _no_credit():
    request = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")
    return openai.RateLimitError(
        f"Error code: 429 - {PROVIDER_TEXT}",
        response=httpx.Response(429, request=request),
        body={
            "message": PROVIDER_TEXT,
            "type": "insufficient_quota",
            "param": None,
            "code": "credit_balance_exhausted",
        },
    )


def _assert_one_critical_line(caplog):
    assert len([r for r in caplog.records if r.levelname == "CRITICAL"]) == 1


@pytest.mark.parametrize("route, body", PLAIN_ROUTES, ids=[r.split("/")[-1] for r, _ in PLAIN_ROUTES])
async def test_the_route_reports_the_outage(author, caplog, route, body):
    api, book, create = author
    create.side_effect = _no_credit()

    with caplog.at_level(logging.WARNING):
        response = await api.post(f"{book}/{route}", json=body)

    assert response.status_code == 503, response.text
    detail = response.json()["detail"]
    assert detail["error_code"] == "AI_PROVIDER_QUOTA_EXHAUSTED"
    assert detail["message"] == OUTAGE
    assert detail["retryable"] is False
    assert "Retry-After" not in response.headers
    assert "credits" not in response.text
    assert create.call_count == 1
    _assert_one_critical_line(caplog)


def _rejected_key():
    request = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")
    return openai.AuthenticationError(
        "Error code: 401 - Incorrect API key provided: sk-stub",
        response=httpx.Response(401, request=request),
        body={"message": "Incorrect API key provided: sk-stub", "type": "invalid_request_error",
              "param": None, "code": "invalid_api_key"},
    )


def _model_gone(code="model_not_found"):
    request = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")
    message = "The model `stub-model` does not exist or you do not have access to it."
    return openai.NotFoundError(
        f"Error code: 404 - {message}",
        response=httpx.Response(404, request=request),
        body={"message": message, "type": "invalid_request_error", "param": None, "code": code},
    )


@pytest.mark.parametrize("route, body", PLAIN_ROUTES, ids=[r.split("/")[-1] for r, _ in PLAIN_ROUTES])
@pytest.mark.parametrize(
    "refusal, error_code, logged",
    [
        (_rejected_key(), "AI_PROVIDER_AUTH_FAILED", "status=401 code=invalid_api_key"),
        (_model_gone(), "AI_PROVIDER_MODEL_UNAVAILABLE", "status=404 code=model_not_found"),
    ],
    ids=["rejected key", "model gone"],
)
async def test_the_route_reports_our_other_outages_the_same_way(
    author, caplog, refusal, error_code, logged, route, body
):
    api, book, create = author
    create.side_effect = refusal

    with caplog.at_level(logging.WARNING):
        response = await api.post(f"{book}/{route}", json=body)

    assert response.status_code == 503, response.text
    detail = response.json()["detail"]
    assert detail["error_code"] == error_code
    assert detail["message"] == OUTAGE
    assert detail["retryable"] is False
    assert "stub" not in response.text
    assert create.call_count == 1
    [critical] = [r.getMessage() for r in caplog.records if r.levelname == "CRITICAL"]
    assert f"{logged} type=invalid_request_error" in critical
    assert await _charged() == 0


async def test_any_other_404_is_still_an_unexpected_error(author, caplog):
    api, book, create = author
    create.side_effect = _model_gone(code=None)

    with caplog.at_level(logging.WARNING):
        response = await api.post(f"{book}/generate-questions")

    assert response.status_code == 500, response.text
    assert response.json()["detail"]["error_code"] == "AI_UNEXPECTED_ERROR"
    assert [r for r in caplog.records if r.levelname == "CRITICAL"] == []
    assert await _charged() == 1


QUESTIONS = "\n".join(f"{n}. What should a reader learn from part {n} of this chapter?" for n in range(1, 4))


@pytest.mark.parametrize("route", ["generate-questions", "regenerate-questions", "regenerate one"])
async def test_a_chapter_question_route_carries_the_outage_in_its_own_envelope(author, caplog, route):
    api, book, create = author
    chapter = f"{book}/chapters/ch1"
    path = f"{chapter}/{route}"
    if route != "generate-questions":  # there must be something to replace
        create.return_value = make_chat_completion(content=QUESTIONS)
        made = await api.post(f"{chapter}/generate-questions", json={"count": 3})
        assert made.status_code == 200, made.text
        create.reset_mock()
        if route == "regenerate one":
            path = f"{chapter}/questions/{made.json()['questions'][0]['id']}/regenerate"
    before = await _charged()
    create.side_effect = _no_credit()

    with caplog.at_level(logging.WARNING):
        response = await api.post(path, json={} if route == "regenerate one" else {"count": 3})

    assert response.status_code == 503, response.text
    detail = response.json()["detail"]
    assert detail["error_code"] == "QUESTION_GENERATION_FAILED"
    assert detail["details"][0]["code"] == "AI_PROVIDER_QUOTA_EXHAUSTED"
    assert detail["details"][0]["message"] == OUTAGE
    [retryable] = [d["value"] for d in detail["details"] if d["field"] == "retryable"]
    assert retryable is False
    assert "credits" not in response.text
    assert create.call_count == 1
    _assert_one_critical_line(caplog)
    assert await _charged() == before
