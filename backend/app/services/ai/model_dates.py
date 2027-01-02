"""Warns us before OpenAI switches off a model we use (#1484)."""
import asyncio
from datetime import date, timedelta

import openai

from app.core.config import is_deployed_env, settings
from app.core.reporting import report_failure
from app.services.ai.transport import logger

LAST_CALL = timedelta(days=45)


async def warn_about_model_shutdowns(client: openai.OpenAI) -> None:
    """Report each model in use that has a shutdown date, or is already gone.

    Asks about the models this server is set to use, so a changed setting is
    covered too. Reading a model costs nothing. A date is null until OpenAI
    announces one, usually months ahead. Never raises: it runs again tomorrow.
    """
    if not is_deployed_env() or settings.AI_BASE_URL:
        return
    for model in sorted({settings.AI_MODEL_DEFAULT, settings.AI_MODEL_LONG_OUTPUT, settings.AI_MODEL_DRAFT,
                         settings.TRANSCRIPTION_MODEL}):
        try:
            found = await asyncio.to_thread(client.models.retrieve, model, timeout=10)
            shutdown = getattr(found, "shutdown_date", None)
            if not shutdown:
                continue
            # Its own kind near the end, because Sentry alerts on a new kind of
            # report and not on a repeated one.
            soon = date.fromisoformat(shutdown) - date.today() <= LAST_CALL
            kind = f"ai-model-shutdown-{model}{'-soon' if soon else ''}"
            message = f"OpenAI switches off the AI model {model} on {shutdown}"
        except openai.NotFoundError:
            kind, message = f"ai-model-gone-{model}", f"OpenAI no longer offers the AI model {model}"
        except Exception as error:
            logger.warning("Could not check the shutdown date of %s (%s)", model, type(error).__name__)
            continue
        logger.error("%s. Choose another: docs/STAGING-DEPLOYMENT.md, AI provider settings", message)
        report_failure(kind, message=message)
