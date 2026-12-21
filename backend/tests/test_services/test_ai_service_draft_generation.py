"""
Test AI Service Draft Generation functionality
Tests the generate_chapter_draft method after bug fix
"""
import pytest
from unittest.mock import Mock, patch
from app.services.ai_service import AIService
from openai import OpenAI


class TestAIServiceDraftGeneration:
    """Test the AI service draft generation functionality."""

    @pytest.fixture
    def mock_openai_client(self):
        """Mock OpenAI client for testing."""
        mock_client = Mock(spec=OpenAI)
        mock_completion = Mock()
        mock_completion.choices = [
            Mock(message=Mock(content="This is a generated draft based on the Q&A responses."))
        ]
        mock_client.chat.completions.create.return_value = mock_completion
        return mock_client

    @pytest.fixture
    def ai_service(self, mock_openai_client):
        """Create AI service with mocked dependencies."""
        with patch('app.services.ai_service.OpenAI', return_value=mock_openai_client):
            service = AIService()
            service.client = mock_openai_client
            # Both model classes have the same default (#1205); a distinct default
            # keeps the draft-only model scoping (#232) observable.
            service.model = "default-class-model"
            return service

    @pytest.mark.asyncio
    async def test_generate_chapter_draft_success(self, ai_service):
        """Test successful draft generation from Q&A responses."""
        # Prepare test data
        chapter_title = "Introduction to AI"
        chapter_description = "Overview of artificial intelligence concepts"
        question_responses = [
            {
                "question": "What is the main goal of this chapter?",
                "answer": "To introduce readers to AI fundamentals"
            },
            {
                "question": "What key topics will be covered?",
                "answer": "Machine learning, neural networks, and applications"
            }
        ]
        book_metadata = {
            "title": "AI for Beginners",
            "genre": "Technology",
            "target_audience": "Students and professionals"
        }

        # Call the method
        result = await ai_service.generate_chapter_draft(
            chapter_title=chapter_title,
            chapter_description=chapter_description,
            question_responses=question_responses,
            book_metadata=book_metadata,
            writing_style="informative",
            target_length=1000
        )

        # Assertions
        assert result["success"] is True
        assert "draft" in result
        assert result["draft"] == "<p>This is a generated draft based on the Q&amp;A responses.</p>"
        assert "metadata" in result
        assert result["metadata"]["word_count"] > 0
        assert result["metadata"]["writing_style"] == "informative"
        assert result["metadata"]["target_length"] == 1000
        assert "suggestions" in result

        # Verify OpenAI was called correctly
        ai_service.client.chat.completions.create.assert_called_once()
        call_args = ai_service.client.chat.completions.create.call_args
        # Drafts use the larger-output model so the UI's top length options are
        # serviceable (#232); other AI flows use the default class.
        assert call_args[1]["model"] == "gpt-6.1-terra"
        assert call_args[1]["temperature"] == 0.5  # 0.8 dressed the answers up (#1451)

    @pytest.mark.asyncio
    async def test_generate_chapter_draft_with_minimal_data(self, ai_service):
        """Test draft generation with minimal required data."""
        result = await ai_service.generate_chapter_draft(
            chapter_title="Test Chapter",
            chapter_description="Test description",
            question_responses=[],
            book_metadata={}
        )

        assert result["success"] is True
        assert result["metadata"]["writing_style"] == "default"
        assert result["metadata"]["target_length"] == 2000

    @pytest.mark.asyncio
    async def test_generate_chapter_draft_propagates_structured_ai_errors(self, ai_service):
        """A failed OpenAI call surfaces as AIServiceError, not a flattened dict.

        This previously asserted the opposite: the handler caught everything and
        returned {"success": False, "error": str(e)}, which discarded error_code,
        retryable and retry_after. The endpoint could then only answer 503 — losing
        the rate-limit backoff hint and the difference between "try later" and
        "this request is wrong" (#352). _retry_with_backoff already wraps raw
        exceptions into AIServiceError; draft generation now lets that through so
        the endpoint's error mapping can do its job.
        """
        from app.services.ai_errors import AIServiceError

        ai_service.client.chat.completions.create.side_effect = Exception("OpenAI API error")

        with pytest.raises(AIServiceError) as exc:
            await ai_service.generate_chapter_draft(
                chapter_title="Test Chapter",
                chapter_description="Test description",
                question_responses=[],
                book_metadata={}
            )

        # The structured detail the old dict threw away.
        assert exc.value.error_code == "AI_UNEXPECTED_ERROR"
        # What the provider said is for the log; the message goes to the client (#802).
        assert "OpenAI API error" not in exc.value.message
        assert str(exc.value.original_exception) == "OpenAI API error"

    @pytest.mark.asyncio
    async def test_generate_chapter_draft_calculates_metadata(self, ai_service):
        """Test that metadata is correctly calculated."""
        # Mock a longer response
        long_content = " ".join(["word"] * 500)  # 500 words
        ai_service.client.chat.completions.create.return_value.choices[0].message.content = long_content

        result = await ai_service.generate_chapter_draft(
            chapter_title="Test",
            chapter_description="Test",
            question_responses=[],
            book_metadata={},
            target_length=400
        )

        assert result["metadata"]["word_count"] == 500
        assert result["metadata"]["estimated_reading_time"] == 2  # 500/200 = 2.5, rounded to 2
        assert result["metadata"]["actual_length"] == 500
        assert result["metadata"]["target_length"] == 400

    @pytest.mark.asyncio
    async def test_build_draft_generation_prompt(self, ai_service):
        """Test prompt building for draft generation."""
        # Access the private method for testing
        prompt = ai_service._build_draft_generation_prompt(
            chapter_title="Test Chapter",
            chapter_description="A test chapter",
            question_responses=[
                {"question": "Q1?", "answer": "A1"},
                {"question": "Q2?", "answer": "A2"}
            ],
            book_metadata={"title": "Test Book", "genre": "Fiction"},
            writing_style="casual",
            target_length=500
        )

        # Verify prompt contains key information
        assert "Test Chapter" in prompt
        assert "A test chapter" in prompt
        assert "Q1?" in prompt
        assert "A1" in prompt
        assert "Test Book" in prompt
        assert "Fiction" in prompt
        assert "casual" in prompt

    @pytest.mark.asyncio
    async def test_generate_improvement_suggestions(self, ai_service):
        """Test that improvement suggestions are generated."""
        result = await ai_service.generate_chapter_draft(
            chapter_title="Test",
            chapter_description="Test",
            question_responses=[],
            book_metadata={}
        )

        # The _generate_improvement_suggestions method should return a list
        assert isinstance(result["suggestions"], list)
        assert len(result["suggestions"]) > 0

    # -- Issue #181: drafts silently truncated to the 1000-token default --

    @pytest.mark.asyncio
    async def test_max_tokens_scaled_from_target_length(self, ai_service):
        """The completion budget must scale with the requested word count."""
        await ai_service.generate_chapter_draft(
            chapter_title="Test",
            chapter_description="Test",
            question_responses=[],
            book_metadata={},
            target_length=2000,
        )
        call_args = ai_service.client.chat.completions.create.call_args
        assert call_args[1]["max_completion_tokens"] == 3200  # 2000 words * 1.6

    @pytest.mark.asyncio
    async def test_max_tokens_clamped_to_model_cap(self, ai_service):
        """A huge target_length must not exceed the draft output ceiling."""
        await ai_service.generate_chapter_draft(
            chapter_title="Test",
            chapter_description="Test",
            question_responses=[],
            book_metadata={},
            target_length=10000,
        )
        call_args = ai_service.client.chat.completions.create.call_args
        assert call_args[1]["max_completion_tokens"] == 8000

    @pytest.mark.asyncio
    async def test_5000_word_target_is_fully_serviceable(self, ai_service):
        """The UI's top '5,000 words (Extended)' option must get its full
        budget, not the old ~2500-3000-word gpt-4 cap (#232)."""
        await ai_service.generate_chapter_draft(
            chapter_title="Test",
            chapter_description="Test",
            question_responses=[],
            book_metadata={},
            target_length=5000,
        )
        call_args = ai_service.client.chat.completions.create.call_args
        assert call_args[1]["max_completion_tokens"] == 8000  # 5000 words * 1.6
        assert call_args[1]["model"] == "gpt-6.1-terra"

    @pytest.mark.asyncio
    async def test_draft_model_reported_in_metadata(self, ai_service):
        """Metadata must reflect the actual model used, not the service default."""
        result = await ai_service.generate_chapter_draft(
            chapter_title="Test",
            chapter_description="Test",
            question_responses=[],
            book_metadata={},
        )
        assert result["metadata"]["model_used"] == "gpt-6.1-terra"

    @pytest.mark.asyncio
    async def test_non_draft_flow_still_uses_default_model(self, ai_service):
        """Draft model scoping must not leak into other AI flows (#232)."""
        await ai_service.analyze_summary_for_toc("A" * 200)
        call_args = ai_service.client.chat.completions.create.call_args
        assert call_args[1]["model"] == "default-class-model"

    @pytest.mark.asyncio
    async def test_max_tokens_has_headroom_floor_for_small_targets(self, ai_service):
        """Tiny targets get a 500-token floor so overshoot can't trip the guard."""
        await ai_service.generate_chapter_draft(
            chapter_title="Test",
            chapter_description="Test",
            question_responses=[],
            book_metadata={},
            target_length=100,
        )
        call_args = ai_service.client.chat.completions.create.call_args
        assert call_args[1]["max_completion_tokens"] == 500

    @pytest.mark.asyncio
    async def test_truncated_output_is_rejected_not_saved(self, ai_service):
        """A length-truncated draft must fail loudly, not return success (#181)."""
        ai_service.client.chat.completions.create.return_value.choices[0].finish_reason = "length"
        result = await ai_service.generate_chapter_draft(
            chapter_title="Test",
            chapter_description="Test",
            question_responses=[],
            book_metadata={},
            target_length=5000,
        )
        assert result["success"] is False
        assert "cut off" in result["error"].lower() or "too long" in result["error"].lower()
        assert result["draft"] == ""
