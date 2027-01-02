"""Turns a voice answer into text through the AI provider (mobile slice 04).

The same OpenAI account and client as every other AI call (ADR 2027-01-02): no
new third party and no new key. One attempt per request and no retries here:
the phone retries with the same upload id, which the route answers without a
second provider call once one has finished.
"""

import asyncio
import logging
from dataclasses import dataclass
from typing import Optional

import openai

from app.core.config import settings
from app.core.reporting import report_failure

logger = logging.getLogger(__name__)

CONTENT_TYPES = {"m4a": "audio/mp4", "wav": "audio/wav"}


class TranscriptionFailed(Exception):
    """The provider did not return a transcript. ``timed_out`` tells the two apart."""

    def __init__(self, timed_out: bool = False):
        super().__init__("transcription timed out" if timed_out else "transcription failed")
        self.timed_out = timed_out


@dataclass(frozen=True)
class Transcript:
    text: str
    # The audio length the provider billed, when it reports one.
    provider_seconds: Optional[float] = None


def _client() -> openai.OpenAI:
    # Imported here so a test can swap the service's client.
    from app.services.ai_service import ai_service

    return ai_service.client


async def transcribe(path: str, audio_format: str) -> Transcript:
    """Transcribe the recording at ``path``. The caller owns and deletes the file."""

    def _call():
        with open(path, "rb") as fh:
            return _client().audio.transcriptions.create(
                file=(f"answer.{audio_format}", fh, CONTENT_TYPES[audio_format]),
                model=settings.TRANSCRIPTION_MODEL,
                response_format="json",
                timeout=settings.TRANSCRIPTION_TIMEOUT_SECONDS,
            )

    try:
        result = await asyncio.to_thread(_call)
    except openai.APITimeoutError as error:
        logger.warning("Transcription timed out")
        report_failure("transcription-timeout", error)
        raise TranscriptionFailed(timed_out=True) from None
    except openai.OpenAIError as error:
        # The type only: a provider message can quote the request.
        logger.error("Transcription failed (%s)", type(error).__name__)
        report_failure("transcription-failed", error)
        raise TranscriptionFailed() from None

    usage = getattr(result, "usage", None)
    seconds = getattr(usage, "seconds", None) if getattr(usage, "type", None) == "duration" else None
    return Transcript(text=(getattr(result, "text", "") or "").strip(), provider_seconds=seconds)
