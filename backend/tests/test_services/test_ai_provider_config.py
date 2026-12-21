"""Configurable AI provider and per-flow models (#917).

The wire tests run a real HTTP server speaking the OpenAI chat-completions
shape, so the SDK's actual base_url/auth/request handling is exercised.
"""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.core.config import Settings, settings
from app.services.ai_errors import AIServiceError
from app.services.ai_service import AIService
from tests.test_services.openai_autospec import autospec_openai_client
from tests.test_services.test_toc_token_budget import _toc

SUMMARY = "A practical guide for first-time engineering managers. " * 5
RESPONSES = [{"question": "Who reads it?", "answer": "New managers."}]


@pytest.fixture
def stub():
    """A local OpenAI-compatible endpoint that records every request."""
    state = SimpleNamespace(requests=[], status=200, content=_toc(3, 2), finish_reason="stop")

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            state.requests.append(
                {"path": self.path, "auth": self.headers.get("Authorization"), "body": body}
            )
            if state.status == 200:
                payload = {
                    "id": "chatcmpl-stub",
                    "object": "chat.completion",
                    "created": 1,
                    "model": body["model"],
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": state.finish_reason,
                            "message": {"role": "assistant", "content": state.content},
                        }
                    ],
                }
            else:
                payload = {"error": {"message": "add usage credits", "type": "api_error"}}
            data = json.dumps(payload).encode()
            self.send_response(state.status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    state.url = f"http://127.0.0.1:{server.server_port}/v1"
    yield state
    server.shutdown()
    server.server_close()


@pytest.fixture
def stub_service(stub, unset_ai_settings, monkeypatch):
    monkeypatch.setattr(settings, "AI_BASE_URL", stub.url)
    monkeypatch.setattr(settings, "AI_API_KEY", "stub-key")
    monkeypatch.setattr(settings, "AI_MODEL_DEFAULT", "cheap-default")
    monkeypatch.setattr(settings, "AI_MODEL_LONG_OUTPUT", "cheap-long")
    monkeypatch.setattr(settings, "AI_MODEL_DRAFT", "good-draft")
    return AIService()


def _sent(svc):
    kwargs = svc.client.chat.completions.create.call_args.kwargs
    return kwargs["model"], kwargs["max_completion_tokens"]


class TestDefaultRequests:
    """What every flow sends to OpenAI with nothing configured."""

    def test_client_targets_openai(self, unset_ai_settings, monkeypatch):
        # The SDK's own OPENAI_BASE_URL fallback would carry the OpenAI key
        # elsewhere; AI_BASE_URL is the only routing switch.
        monkeypatch.setenv("OPENAI_BASE_URL", "https://other.example/v1")
        assert str(AIService().client.base_url) == "https://api.openai.com/v1/"

    @pytest.mark.asyncio
    async def test_default_flow_params(self, unset_ai_settings):
        svc = AIService()
        svc.client = autospec_openai_client(content="READINESS: Ready")
        await svc.analyze_summary_for_toc(SUMMARY)
        assert _sent(svc) == ("gpt-6-luna", 1000)

    @pytest.mark.asyncio
    async def test_long_output_flow_params(self, unset_ai_settings):
        svc = AIService()
        svc.client = autospec_openai_client(content=_toc(3, 2))
        await svc.generate_toc_from_summary_and_responses(SUMMARY, RESPONSES)
        assert _sent(svc) == ("gpt-6-luna", 6000)

        svc.client = autospec_openai_client(content="Draft body.")
        result = await svc.generate_chapter_draft("Ch", "Desc", RESPONSES, target_length=5000)
        assert _sent(svc) == ("gpt-6.1-terra", 8000)
        assert result["metadata"]["model_used"] == "gpt-6.1-terra"

        # A rewrite is as long as its source, so it is long output too (#801).
        svc.client = autospec_openai_client(content="Enhanced text.")
        await svc.enhance_text("Some text to enhance.", "clarity")
        assert _sent(svc) == ("gpt-6-luna", 4000)


class TestReasoningEffort:
    """What each kind of model accepts, as OpenAI answered real calls (#1484):
    gpt-6-luna takes a temperature only with effort "none" and refuses
    max_tokens; gpt-4o refuses reasoning_effort."""

    async def _request(self):
        svc = AIService()
        svc.client = autospec_openai_client(content="READINESS: Ready")
        await svc.analyze_summary_for_toc(SUMMARY)
        return svc.client.chat.completions.create.call_args.kwargs

    @pytest.mark.asyncio
    async def test_default_turns_reasoning_off_and_keeps_the_temperature(self, unset_ai_settings):
        sent = await self._request()
        assert (sent["reasoning_effort"], sent["temperature"]) == ("none", 0.3)
        assert "max_tokens" not in sent

    @pytest.mark.asyncio
    async def test_a_reasoning_model_gets_no_temperature(self, unset_ai_settings, monkeypatch):
        monkeypatch.setattr(settings, "AI_REASONING_EFFORT", "low")
        sent = await self._request()
        assert sent["reasoning_effort"] == "low"
        assert "temperature" not in sent

    @pytest.mark.asyncio
    @pytest.mark.parametrize("effort", ["none", "low"])
    async def test_going_back_to_gpt_4o_takes_only_the_model_name(self, unset_ai_settings, monkeypatch, effort):
        monkeypatch.setattr(settings, "AI_MODEL_DEFAULT", "gpt-4o")
        monkeypatch.setattr(settings, "AI_REASONING_EFFORT", effort)
        sent = await self._request()
        assert "reasoning_effort" not in sent
        assert (sent["model"], sent["temperature"]) == ("gpt-4o", 0.3)

    @pytest.mark.asyncio
    async def test_empty_leaves_it_out_for_any_other_model_that_refuses_it(self, unset_ai_settings, monkeypatch):
        monkeypatch.setattr(settings, "AI_REASONING_EFFORT", "")
        sent = await self._request()
        assert "reasoning_effort" not in sent
        assert sent["temperature"] == 0.3

    def test_a_misspelt_effort_stops_the_start(self, monkeypatch):
        monkeypatch.setenv("AI_REASONING_EFFORT", "non")
        with pytest.raises(ValidationError) as exc:
            Settings()
        assert "AI_REASONING_EFFORT" in str(exc.value)

    def test_empty_in_the_environment_is_allowed(self, monkeypatch):
        monkeypatch.setenv("AI_REASONING_EFFORT", "")
        assert Settings().AI_REASONING_EFFORT == ""


class TestAlternateProviderOnTheWire:
    @pytest.mark.asyncio
    async def test_stub_receives_configured_models_and_key(self, stub, stub_service):
        analysis = await stub_service.analyze_summary_for_toc(SUMMARY)
        toc = await stub_service.generate_toc_from_summary_and_responses(SUMMARY, RESPONSES)
        draft = await stub_service.generate_chapter_draft("Ch", "Desc", RESPONSES)

        assert "error" not in analysis
        assert toc["chapters_count"] == 3
        assert draft["metadata"]["model_used"] == "good-draft"
        assert [r["body"]["model"] for r in stub.requests] == [
            "cheap-default",
            "cheap-long",
            "good-draft",
        ]
        assert {r["path"] for r in stub.requests} == {"/v1/chat/completions"}
        assert {r["auth"] for r in stub.requests} == {"Bearer stub-key"}

    @pytest.mark.asyncio
    async def test_missing_provider_key_sends_no_openai_key(self, stub, stub_service, monkeypatch):
        """The backend still boots (/health names the key) and the OpenAI key,
        from settings or the SDK's own env fallback, never reaches the stub."""
        monkeypatch.setattr(settings, "AI_API_KEY", "")
        monkeypatch.setattr(settings, "OPENAI_API_KEY", "sk-openai")
        monkeypatch.setenv("OPENAI_API_KEY", "sk-openai")
        svc = AIService()

        await svc.analyze_summary_for_toc(SUMMARY)

        assert len(stub.requests) == 1
        assert "sk-openai" not in stub.requests[0]["auth"]

    @pytest.mark.asyncio
    async def test_output_budgets_cap_each_class(self, stub, stub_service, monkeypatch):
        monkeypatch.setattr(settings, "AI_MAX_OUTPUT_TOKENS_DEFAULT", 500)
        monkeypatch.setattr(settings, "AI_MAX_OUTPUT_TOKENS_LONG", 4096)
        svc = AIService()

        await svc.analyze_summary_for_toc(SUMMARY)
        await svc.generate_toc_from_summary_and_responses(SUMMARY, RESPONSES)

        assert [r["body"]["max_tokens"] for r in stub.requests] == [500, 4096]

    @pytest.mark.asyncio
    async def test_payment_required_maps_to_provider_quota(self, stub, stub_service):
        stub.status = 402  # Ollama cloud, OpenRouter: out of credit

        with pytest.raises(AIServiceError) as exc:
            await stub_service.generate_toc_from_summary_and_responses(SUMMARY, RESPONSES)

        assert exc.value.error_code == "AI_PROVIDER_QUOTA_EXHAUSTED"
        assert exc.value.retryable is False
        assert len(stub.requests) == 1

    @pytest.mark.asyncio
    async def test_truncation_detected_on_alternate_provider(self, stub, stub_service):
        stub.finish_reason = "length"

        with pytest.raises(AIServiceError) as exc:
            await stub_service.generate_toc_from_summary_and_responses(SUMMARY, RESPONSES)

        assert exc.value.error_code == "AI_RESPONSE_TRUNCATED"

    @pytest.mark.asyncio
    async def test_exhausted_budget_is_never_parsed_as_an_answer(self, stub, stub_service):
        """A reasoning model that spends max_tokens thinking returns empty
        content with finish_reason=length (seen live from Nemotron on analysis,
        4 of 4 runs). That must be an error, not a "not ready" verdict."""
        stub.finish_reason, stub.content = "length", ""

        analysis = await stub_service.analyze_summary_for_toc(SUMMARY)
        assert "cut off" in analysis["error"]

        for call in (
            stub_service.generate_clarifying_questions(SUMMARY),
            stub_service.generate_chapter_questions("Write questions.", 5),
        ):
            with pytest.raises(AIServiceError) as exc:
                await call
            assert exc.value.error_code == "AI_RESPONSE_TRUNCATED"


async def _budgets(svc):
    """The max_tokens each flow sends, in a fixed order (#925)."""
    calls = (
        ("READINESS: Ready", lambda: svc.analyze_summary_for_toc(SUMMARY)),
        ("1. Who reads it?", lambda: svc.generate_clarifying_questions(SUMMARY)),
        ("1. Why?", lambda: svc.generate_chapter_questions("Write questions.", 5)),
        ("Enhanced.", lambda: svc.enhance_text("Some text.", "clarity")),
        ("Formal.", lambda: svc.transform_text_style("Some text.", "academic")),
        ("Clean.", lambda: svc.enhance_transcription("um some text")),
        (_toc(3, 2), lambda: svc.generate_toc_from_summary_and_responses(SUMMARY, RESPONSES)),
        ("Draft.", lambda: svc.generate_chapter_draft("Ch", "Desc", RESPONSES, target_length=1000)),
    )
    sent = []
    for content, call in calls:
        svc.client = autospec_openai_client(content=content)
        try:
            await call()
        except AIServiceError:
            pass  # only the request matters here, not the parse
        assert svc.client.chat.completions.create.called, content
        sent.append(_sent(svc)[1])
    return sent


# analysis, clarifying, chapter questions, enhance, transform, transcription, TOC, draft
TODAYS_BUDGETS = [1000, 800, 2000, 4000, 4000, 4000, 6000, 1600]


class TestReasoningHeadroom:
    """AI_REASONING_HEADROOM_TOKENS raises every flow's budget, under the caps (#925)."""

    @pytest.mark.asyncio
    async def test_unset_sends_todays_budgets(self, unset_ai_settings):
        assert await _budgets(AIService()) == TODAYS_BUDGETS

    @pytest.mark.asyncio
    async def test_headroom_is_added_to_every_flow(self, unset_ai_settings, monkeypatch):
        monkeypatch.setattr(settings, "AI_REASONING_HEADROOM_TOKENS", 300)
        monkeypatch.setattr(settings, "AI_MAX_OUTPUT_TOKENS_DEFAULT", 100_000)
        monkeypatch.setattr(settings, "AI_MAX_OUTPUT_TOKENS_LONG", 100_000)
        assert await _budgets(AIService()) == [b + 300 for b in TODAYS_BUDGETS]

    @pytest.mark.asyncio
    async def test_headroom_stays_under_each_class_cap(self, unset_ai_settings, monkeypatch):
        monkeypatch.setattr(settings, "AI_REASONING_HEADROOM_TOKENS", 3000)
        # analysis 4000, questions 3800 and 5000 -> 4000 (default cap 4000);
        # rewrites 7000, TOC 9000 -> 8000, draft 4600 (long cap 8000).
        assert await _budgets(AIService()) == [4000, 3800, 4000, 7000, 7000, 7000, 8000, 4600]

    def test_negative_headroom_is_rejected(self, monkeypatch):
        monkeypatch.setenv("AI_REASONING_HEADROOM_TOKENS", "-1")
        with pytest.raises(ValidationError) as exc:
            Settings()
        assert "AI_REASONING_HEADROOM_TOKENS" in str(exc.value)
