"""The daily warning that OpenAI will switch off a model we use (#1484)."""
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import httpx
import openai
import pytest

from app.core.config import settings
from app.services.ai import model_dates


@pytest.fixture
def reports(monkeypatch):
    sent = []
    monkeypatch.setattr(model_dates, "report_failure", lambda kind, **k: sent.append((kind, k["message"])))
    return sent


@pytest.fixture
def ask(monkeypatch, unset_ai_settings):
    """Answer for each model: a shutdown date, None, or an error to raise."""
    monkeypatch.setenv("ENVIRONMENT", "staging")
    monkeypatch.setattr(settings, "AI_MODEL_DEFAULT", "small")
    monkeypatch.setattr(settings, "AI_MODEL_LONG_OUTPUT", "large")
    monkeypatch.setattr(settings, "AI_MODEL_DRAFT", "large")
    monkeypatch.setattr(settings, "TRANSCRIPTION_MODEL", "large")

    def client(answers):
        def retrieve(model, **_):
            answer = answers[model]
            if isinstance(answer, Exception):
                raise answer
            return SimpleNamespace(id=model, shutdown_date=answer)

        fake = MagicMock()
        fake.models.retrieve.side_effect = retrieve
        return fake

    return client


def _refusal(kind, status):
    response = httpx.Response(status, request=httpx.Request("GET", "https://api.openai.com/v1/models/small"))
    return kind("refused", response=response, body=None)


@pytest.mark.asyncio
async def test_says_nothing_while_no_date_is_announced(ask, reports):
    client = ask({"small": None, "large": None})
    await model_dates.warn_about_model_shutdowns(client)
    assert reports == []
    assert client.models.retrieve.call_count == 2


@pytest.mark.asyncio
async def test_names_the_model_and_the_date(ask, reports):
    day = (date.today() + timedelta(days=90)).isoformat()
    await model_dates.warn_about_model_shutdowns(ask({"small": None, "large": day}))
    [(kind, message)] = reports
    assert kind == "ai-model-shutdown-large"
    assert "large" in message and day in message


@pytest.mark.asyncio
async def test_the_draft_model_is_checked_too(ask, reports, monkeypatch):
    monkeypatch.setattr(settings, "AI_MODEL_DRAFT", "writer")
    await model_dates.warn_about_model_shutdowns(ask({"small": None, "large": None, "writer": "2099-01-01"}))
    assert [kind for kind, _ in reports] == ["ai-model-shutdown-writer"]


@pytest.mark.asyncio
async def test_the_last_month_is_a_second_alert(ask, reports):
    """Sentry tells people about a new kind of report, not a repeated one."""
    day = (date.today() + timedelta(days=30)).isoformat()
    await model_dates.warn_about_model_shutdowns(ask({"small": day, "large": None}))
    assert [kind for kind, _ in reports] == ["ai-model-shutdown-small-soon"]


@pytest.mark.asyncio
async def test_one_model_for_everything_is_asked_about_once(ask, reports, monkeypatch):
    monkeypatch.setattr(settings, "AI_MODEL_LONG_OUTPUT", "small")
    monkeypatch.setattr(settings, "AI_MODEL_DRAFT", "small")
    monkeypatch.setattr(settings, "TRANSCRIPTION_MODEL", "small")
    client = ask({"small": "2099-01-01"})
    await model_dates.warn_about_model_shutdowns(client)
    assert len(reports) == client.models.retrieve.call_count == 1


@pytest.mark.asyncio
async def test_a_model_that_is_gone_is_reported(ask, reports):
    await model_dates.warn_about_model_shutdowns(
        ask({"small": _refusal(openai.NotFoundError, 404), "large": None})
    )
    assert [kind for kind, _ in reports] == ["ai-model-gone-small"]


@pytest.mark.asyncio
@pytest.mark.parametrize("answer", [
    openai.APIConnectionError(request=httpx.Request("GET", "https://api.openai.com")),
    _refusal(openai.AuthenticationError, 401),
    "next spring",
])
async def test_a_check_that_fails_is_only_logged_and_the_other_still_runs(ask, reports, answer):
    """It runs again tomorrow, and must never end the daily job it is part of."""
    await model_dates.warn_about_model_shutdowns(ask({"small": answer, "large": "2099-01-01"}))
    assert [kind for kind, _ in reports] == ["ai-model-shutdown-large"]


@pytest.mark.asyncio
async def test_asks_only_when_deployed(ask, reports, monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "test")
    client = ask({})
    await model_dates.warn_about_model_shutdowns(client)
    client.models.retrieve.assert_not_called()


@pytest.mark.asyncio
async def test_asks_only_openai(ask, reports, monkeypatch):
    monkeypatch.setattr(settings, "AI_BASE_URL", "https://other.example/v1")
    client = ask({})
    await model_dates.warn_about_model_shutdowns(client)
    client.models.retrieve.assert_not_called()


@pytest.mark.asyncio
async def test_the_transcription_model_is_asked_about_too(ask, reports, monkeypatch):
    monkeypatch.setattr(settings, "TRANSCRIPTION_MODEL", "voice")
    day = (date.today() + timedelta(days=30)).isoformat()
    await model_dates.warn_about_model_shutdowns(ask({"small": None, "large": None, "voice": day}))
    assert [kind for kind, _ in reports] == ["ai-model-shutdown-voice-soon"]
