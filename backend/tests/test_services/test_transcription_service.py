"""The provider call for voice answers (mobile slice 04): one attempt, the
model from settings, the audio sent as a file, failures told apart."""

from types import SimpleNamespace

import httpx
import openai
import pytest

from app.core.config import settings
from app.services import transcription_service as service
from tests.audio_files import REAL_M4A

pytestmark = pytest.mark.asyncio


class FakeClient:
    def __init__(self, result=None, error=None):
        self.result, self.error, self.calls = result, error, []
        self.audio = SimpleNamespace(transcriptions=SimpleNamespace(create=self._create))

    def _create(self, **kwargs):
        name, fh, content_type = kwargs["file"]
        self.calls.append({**kwargs, "file": (name, fh.read(), content_type)})
        if self.error:
            raise self.error
        return self.result


@pytest.fixture
def recording(tmp_path):
    path = tmp_path / "rec"
    path.write_bytes(REAL_M4A)
    return str(path)


def _use(monkeypatch, client):
    monkeypatch.setattr(service, "_client", lambda: client)


async def test_it_sends_the_recording_once_with_the_configured_model(monkeypatch, recording):
    client = FakeClient(SimpleNamespace(text="  Hello there.  ", usage=None))
    _use(monkeypatch, client)

    result = await service.transcribe(recording, "m4a")

    assert result.text == "Hello there."
    assert result.provider_seconds is None
    (call,) = client.calls
    assert call["model"] == settings.TRANSCRIPTION_MODEL
    assert call["file"] == ("answer.m4a", REAL_M4A, "audio/mp4")
    assert call["timeout"] == settings.TRANSCRIPTION_TIMEOUT_SECONDS


async def test_a_duration_the_provider_billed_is_passed_on(monkeypatch, recording):
    usage = SimpleNamespace(type="duration", seconds=2.4)
    _use(monkeypatch, FakeClient(SimpleNamespace(text="Hi", usage=usage)))
    assert (await service.transcribe(recording, "wav")).provider_seconds == 2.4


async def test_token_usage_is_not_read_as_seconds(monkeypatch, recording):
    usage = SimpleNamespace(type="tokens", input_tokens=10, output_tokens=3)
    _use(monkeypatch, FakeClient(SimpleNamespace(text="Hi", usage=usage)))
    assert (await service.transcribe(recording, "m4a")).provider_seconds is None


def _request():
    return httpx.Request("POST", "https://api.openai.com/v1/audio/transcriptions")


@pytest.mark.parametrize("error, timed_out", [
    (openai.APITimeoutError(request=_request()), True),
    (openai.APIConnectionError(request=_request()), False),
    (openai.BadRequestError("bad audio", response=httpx.Response(400, request=_request()), body=None), False),
])
async def test_failures_are_told_apart_and_reported(monkeypatch, recording, error, timed_out):
    reported = []
    monkeypatch.setattr(service, "report_failure", lambda kind, err=None, **kw: reported.append(kind))
    client = FakeClient(error=error)
    _use(monkeypatch, client)

    with pytest.raises(service.TranscriptionFailed) as failure:
        await service.transcribe(recording, "m4a")

    assert failure.value.timed_out is timed_out
    assert len(client.calls) == 1  # never retried here
    assert reported == ["transcription-timeout" if timed_out else "transcription-failed"]
