from typing import List, Optional, Dict, Any
import logging
from datetime import datetime, timezone
import uuid

from app.schemas.book import (
    QuestionCreate,
    Question,
    QuestionResponseCreate,
    QuestionRating,
    QuestionProgressResponse,
    QuestionListResponse,
    GenerateQuestionsResponse,
    QuestionType,
    QuestionDifficulty,
    QuestionMetadata
)
from app.schemas.ai_input import MAX_CHAPTER_TITLE_CHARS
from app.services.ai_errors import AIServiceError
from app.services.ai_service import AIService
from app.utils.validators import validate_text_safety
from app.core.config import settings
from app.services.question_prompt import MAX_ASKED_QUESTIONS, interview_prompt
from app.services.question_templates import stock_questions
from app.db.database import (
    create_questions_batch,
    get_questions_for_chapter as db_get_questions_for_chapter,
    save_question_response as db_save_question_response,
    get_question_response as db_get_question_response,
    get_chapter_answers as db_get_chapter_answers,
    save_question_rating as db_save_question_rating,
    get_ratings_for_chapter as db_get_ratings_for_chapter,
    get_chapter_question_progress as db_get_chapter_question_progress,
    get_recent_question_texts as db_get_recent_question_texts,
    delete_questions_for_chapter,
    count_questions_without_responses,
    replace_question_in_place,
    get_question_by_id,
    get_book_by_id,
)

logger = logging.getLogger(__name__)


class RegenerationLimitError(Exception):
    """Raised when a question has hit the per-question regeneration cap."""


class QuestionNotFoundError(Exception):
    """Raised when a question to regenerate does not exist or isn't owned by the user."""

class QuestionGenerationService:
    """Service for generating and managing chapter-specific questions."""

    def __init__(self, ai_service: AIService):
        self.ai_service = ai_service

    async def _load_chapter_context(
        self,
        book_id: str,
        chapter_id: str
    ) -> Dict[str, Any]:
        """Load the chapter title/content and what the author has said about the book.

        Raises ValueError if the book does not exist.
        """
        book = await get_book_by_id(book_id)
        if not book:
            raise ValueError("Book not found")

        chapter_title = "Chapter"
        chapter_content = ""

        def every_chapter(chapters):
            for ch in chapters or []:
                yield ch
                yield from every_chapter(ch.get("subchapters"))

        chapters = list(every_chapter((book.get("table_of_contents") or {}).get("chapters")))
        chapter = next((ch for ch in chapters if ch.get("id") == chapter_id), None)

        if chapter:
            # A stored title or content can be null or not a string: no write path checks them.
            chapter_title = str(chapter.get("title") or "Chapter")[:MAX_CHAPTER_TITLE_CHARS]
            chapter_content = str(chapter.get("content") or "")

        return {
            "chapter_title": chapter_title,
            "chapter_content": chapter_content,
            "book_metadata": {
                "title": book.get("title", ""),
                "audience": book.get("target_audience", ""),
                "summary": book.get("summary", ""),
                "chapter_description": (chapter or {}).get("description", ""),
                "outline_answers": (book.get("question_responses") or {}).get("responses"),
                "other_chapters": [str(ch["title"]) for ch in chapters if ch is not chapter and ch.get("title")],
            },
            "asked_elsewhere": await db_get_recent_question_texts(book_id, chapter_id, MAX_ASKED_QUESTIONS),
        }

    async def generate_questions_for_chapter(
        self,
        book_id: str,
        chapter_id: str,
        count: int = 6,
        difficulty: Optional[str] = None,
        focus: Optional[List[str]] = None,
        user_id: str = None,
        current_user: Dict[str, Any] = None,
        previous_questions: Optional[List[str]] = None,
        feedback_guidance: Optional[str] = None
    ) -> GenerateQuestionsResponse:
        """
        Generate interview-style questions for a specific chapter and save them to the database.

        Args:
            book_id: The ID of the book
            chapter_id: The ID of the chapter
            count: Number of questions to generate (default: 6)
            difficulty: Optional difficulty level for questions
            focus: Optional list of question types to focus on
            user_id: User ID for storing questions
            current_user: Current user context
            previous_questions: Existing question texts to avoid duplicating (regeneration)
            feedback_guidance: Prompt guidance derived from prior user ratings (regeneration)

        Returns:
            GenerateQuestionsResponse with generated questions
        """
        logger.info(
            f"Generating {count} questions for chapter {chapter_id} in book {book_id}"
        )

        # Get book and chapter info
        context = await self._load_chapter_context(book_id, chapter_id)
        chapter_title = context["chapter_title"]
        chapter_content = context["chapter_content"]
        book_metadata = context["book_metadata"]

        # Convert difficulty and focus to enum types
        difficulty_enum = None
        if difficulty:
            try:
                difficulty_enum = QuestionDifficulty(difficulty)
            except ValueError:
                difficulty_enum = QuestionDifficulty.MEDIUM

        focus_types = []
        if focus:
            for f in focus:
                try:
                    focus_types.append(QuestionType(f))
                except ValueError:
                    continue

        # Limit question count to reasonable range
        # Floor 1, as the request schema allows: regeneration asks for exactly the
        # number of unanswered questions, and a floor of 3 grew the chapter (#850).
        count = max(1, min(count, 20))

        # Generate questions using AI
        try:
            questions = await self.generate_chapter_questions(
                book_id=book_id,
                chapter_id=chapter_id,
                chapter_title=chapter_title,
                chapter_content=chapter_content,
                book_metadata=book_metadata,
                count=count,
                difficulty=difficulty_enum,
                focus_types=focus_types,
                previous_questions=(previous_questions or []) + context["asked_elsewhere"],
                feedback_guidance=feedback_guidance
            )

            # Save questions to database atomically using batch insert
            user_auth_id = user_id or current_user.get("auth_id")

            try:
                # Use atomic batch insertion to prevent partial saves
                saved_question_dicts = await create_questions_batch(questions, user_auth_id)

                # Convert dicts to Question objects
                saved_questions = []
                for saved_question_dict in saved_question_dicts:
                    try:
                        saved_question = Question(**saved_question_dict)
                        saved_questions.append(saved_question)
                    except Exception as e:
                        logger.error(f"Error converting question dict to Question object: {e}")
                        logger.error(f"Question dict keys: {list(saved_question_dict.keys())}")
                        logger.error(f"Question dict: {saved_question_dict}")
                        raise

                logger.info(f"Atomically saved {len(saved_questions)} questions to database")

            except Exception as e:
                logger.error(f"Failed to save questions batch: {str(e)}")
                # Re-raise to ensure caller knows the operation failed
                raise Exception(f"Failed to save questions: {str(e)}")

            try:
                response = GenerateQuestionsResponse(
                    questions=saved_questions,
                    generation_id=str(uuid.uuid4()),
                    total=len(saved_questions)
                )
                return response
            except Exception as e:
                logger.error(f"Error creating GenerateQuestionsResponse: {e}")
                raise

        except Exception as e:
            logger.error(f"Error generating questions: {str(e)}")
            import traceback
            logger.error(f"Traceback: {traceback.format_exc()}")
            raise e

    async def get_questions_for_chapter(
        self,
        book_id: str,
        chapter_id: str,
        user_id: str,
        status: Optional[str] = None,
        category: Optional[str] = None,
        question_type: Optional[str] = None,
        page: int = 1,
        limit: int = 10
    ) -> QuestionListResponse:
        """Get questions for a specific chapter with optional filtering."""
        return await db_get_questions_for_chapter(
            book_id=book_id,
            chapter_id=chapter_id,
            user_id=user_id,
            status=status,
            category=category,
            question_type=question_type,
            page=page,
            limit=limit
        )

    async def save_question_response(
        self,
        book_id: str,
        chapter_id: str,
        question_id: str,
        response_data: QuestionResponseCreate,
        user_id: str
    ) -> Dict[str, Any]:
        """Save or update a question response."""
        # Validate that the question exists and belongs to the user
        question = await get_question_by_id(question_id, user_id)
        if not question:
            raise ValueError("Question not found or access denied")

        if question["book_id"] != book_id or question["chapter_id"] != chapter_id:
            raise ValueError("Question does not belong to the specified book/chapter")

        return await db_save_question_response(question_id, response_data, user_id)

    async def get_question_response(
        self,
        question_id: str,
        user_id: str
    ) -> Optional[Dict[str, Any]]:
        """Get a question response."""
        return await db_get_question_response(question_id, user_id)

    async def get_chapter_answers(
        self,
        book_id: str,
        chapter_id: str,
        user_id: str
    ) -> Dict[str, Any]:
        """Get a chapter's questions with their answers."""
        return await db_get_chapter_answers(book_id, chapter_id, user_id)

    async def save_question_rating(
        self,
        question_id: str,
        rating_data: QuestionRating,
        user_id: str
    ) -> Dict[str, Any]:
        """Save or update a question rating."""
        # Validate that the question exists and belongs to the user
        question = await get_question_by_id(question_id, user_id)
        if not question:
            raise ValueError("Question not found or access denied")

        return await db_save_question_rating(question_id, rating_data, user_id)

    async def get_chapter_question_progress(
        self,
        book_id: str,
        chapter_id: str,
        user_id: str
    ) -> QuestionProgressResponse:
        """Get question progress for a chapter."""
        return await db_get_chapter_question_progress(book_id, chapter_id, user_id)

    @staticmethod
    def _build_feedback_guidance(ratings: List[Dict[str, Any]]) -> Optional[str]:
        """Turn prior question ratings into short prompt guidance, or None if no signal.

        Only low ratings (<= 2 out of 5) are treated as actionable negative feedback.
        """
        if not ratings:
            return None

        low = [r for r in ratings if isinstance(r.get("rating"), int) and r["rating"] <= 2]
        if not low:
            return None

        lines = [
            "The author rated some earlier questions as unhelpful. Improve on them; "
            "avoid the issues they had."
        ]
        for r in low:
            feedback = (r.get("feedback") or "").strip()
            if feedback:
                lines.append(f"- \"{r.get('question_text', '')}\" — the author said: {feedback}")
            else:
                lines.append(f"- \"{r.get('question_text', '')}\" was rated poorly.")
        return "\n".join(lines)

    async def _gather_regeneration_context(
        self,
        book_id: str,
        chapter_id: str,
        user_id: str
    ) -> Dict[str, Any]:
        """Collect existing question texts (for de-duplication) and feedback guidance."""
        existing = await db_get_questions_for_chapter(
            book_id=book_id,
            chapter_id=chapter_id,
            user_id=user_id,
            page=1,
            limit=50
        )
        previous_questions = [q.question_text for q in existing.questions]

        ratings = await db_get_ratings_for_chapter(book_id, chapter_id, user_id)
        feedback_guidance = self._build_feedback_guidance(ratings)

        return {
            "previous_questions": previous_questions,
            "existing_total": existing.total,
            "feedback_guidance": feedback_guidance,
        }

    async def regenerate_chapter_questions(
        self,
        book_id: str,
        chapter_id: str,
        count: int = 6,
        difficulty: Optional[str] = None,
        focus: Optional[List[str]] = None,
        user_id: str = None,
        current_user: Dict[str, Any] = None,
        preserve_responses: bool = True
    ) -> GenerateQuestionsResponse:
        """
        Regenerate questions for a chapter, optionally preserving existing responses.
        """
        logger.info(
            f"Regenerating {count} questions for chapter {chapter_id} in book {book_id}, "
            f"preserve_responses={preserve_responses}"
        )

        user_id = user_id or current_user.get("auth_id")

        # Capture existing questions + prior feedback BEFORE regenerating, so the new
        # questions can avoid duplicating them and can act on the author's feedback.
        regen_context = await self._gather_regeneration_context(book_id, chapter_id, user_id)

        # How many replacements to generate. Computed up front (not from a delete's
        # return value) because generate-then-swap deletes AFTER generating (#234):
        # preserve -> replace only the unanswered questions; discard -> the full set.
        if preserve_responses:
            new_count = await count_questions_without_responses(book_id, chapter_id, user_id)
        else:
            new_count = count

        if new_count <= 0:
            # Nothing to replace (e.g. every question already answered) — no-op.
            return GenerateQuestionsResponse(
                questions=[],
                generation_id=str(uuid.uuid4()),
                total=0
            )

        # Generate AND persist the new batch FIRST. On an AI outage this raises before
        # any delete, so the chapter keeps its existing questions until the user retries
        # (no empty-chapter window). User-authored answers are untouched either way.
        result = await self.generate_questions_for_chapter(
            book_id=book_id,
            chapter_id=chapter_id,
            count=new_count,
            difficulty=difficulty,
            focus=focus,
            user_id=user_id,
            current_user=current_user,
            previous_questions=regen_context["previous_questions"],
            feedback_guidance=regen_context["feedback_guidance"]
        )

        # Swap out the old questions now that the replacements are safely persisted,
        # excluding the ids we just created (they have no responses, so a preserve
        # delete would otherwise sweep them up).
        new_ids = {q.id for q in result.questions}
        deleted_count = await delete_questions_for_chapter(
            book_id=book_id,
            chapter_id=chapter_id,
            user_id=user_id,
            preserve_with_responses=preserve_responses,
            exclude_ids=new_ids,
        )

        # Add metadata about the regeneration
        # What the chapter holds now (#850): the requested count says nothing about it.
        result.preserved_count = regen_context["existing_total"] - deleted_count if preserve_responses else 0
        result.new_count = len(result.questions)
        result.total = result.preserved_count + result.new_count

        return result

    async def regenerate_single_question(
        self,
        book_id: str,
        chapter_id: str,
        question_id: str,
        user_id: str,
        focus: Optional[str] = None,
    ) -> Question:
        """Regenerate one individual question, replacing it with a fresh, different one.

        Enforces the per-question regeneration cap, feeds the sibling questions in as
        "avoid duplicating" context, and carries prior rating feedback into the prompt.
        Raises QuestionNotFoundError (404) or RegenerationLimitError (429).
        """
        existing = await get_question_by_id(question_id, user_id)
        if (
            not existing
            or existing.get("book_id") != book_id
            or existing.get("chapter_id") != chapter_id
        ):
            raise QuestionNotFoundError("Question not found or access denied")

        current_count = existing.get("regeneration_count", 0) or 0
        if current_count >= settings.MAX_QUESTION_REGENERATION_COUNT:
            raise RegenerationLimitError(
                "Question has reached the maximum number of regenerations "
                f"({settings.MAX_QUESTION_REGENERATION_COUNT})"
            )

        context = await self._load_chapter_context(book_id, chapter_id)
        regen_context = await self._gather_regeneration_context(book_id, chapter_id, user_id)

        # Focus: explicit override, else keep the original question's type
        focus_types: List[QuestionType] = []
        chosen_focus = focus or existing.get("question_type")
        if chosen_focus:
            try:
                focus_types = [QuestionType(chosen_focus)]
            except ValueError:
                focus_types = []

        # Keep the original difficulty when possible
        difficulty_enum = None
        raw_difficulty = existing.get("difficulty")
        if raw_difficulty:
            try:
                difficulty_enum = QuestionDifficulty(raw_difficulty)
            except ValueError:
                difficulty_enum = None

        # Generate the replacement BEFORE mutating anything (no partial state on AI failure).
        candidates = await self.generate_chapter_questions(
            book_id=book_id,
            chapter_id=chapter_id,
            chapter_title=context["chapter_title"],
            chapter_content=context["chapter_content"],
            book_metadata=context["book_metadata"],
            count=1,
            difficulty=difficulty_enum,
            focus_types=focus_types or None,
            previous_questions=regen_context["previous_questions"] + context["asked_elsewhere"],
            feedback_guidance=regen_context["feedback_guidance"],
        )
        if not candidates:
            raise Exception("Failed to generate a replacement question")

        new_question = candidates[0]
        dumped = new_question.model_dump()

        # Replace the question's content IN PLACE (same _id) via an atomic
        # compare-and-swap on regeneration_count. This avoids the delete+create
        # window that could drop the question, serializes concurrent regenerations
        # (only one CAS matches), and keeps any prior rating attached to the slot.
        updated = await replace_question_in_place(
            question_id=question_id,
            user_id=user_id,
            expected_regeneration_count=current_count,
            new_fields={
                "question_text": dumped["question_text"],
                "question_type": dumped["question_type"],
                "difficulty": dumped["difficulty"],
                "category": dumped["category"],
                "metadata": dumped["metadata"],
                "order": existing.get("order", dumped["order"]),
                "regeneration_count": current_count + 1,
                # Carry the replacement's provenance so a template replacement
                # doesn't inherit the old question's is_fallback=False (#182).
                "is_fallback": dumped["is_fallback"],
                "generated_at": datetime.now(timezone.utc),
            },
        )
        if not updated:
            raise QuestionNotFoundError("Question not found or already regenerated")

        return Question(**updated)

    async def generate_chapter_questions(
        self,
        book_id: str,
        chapter_id: str,
        chapter_title: str,
        chapter_content: str,
        book_metadata: Dict[str, Any],
        count: int = 6,
        difficulty: Optional[QuestionDifficulty] = None,
        focus_types: Optional[List[QuestionType]] = None,
        previous_questions: Optional[List[str]] = None,
        feedback_guidance: Optional[str] = None
    ) -> List[QuestionCreate]:
        """
        Generate interview-style questions for a specific chapter.

        Args:
            book_id: The ID of the book
            chapter_id: The ID of the chapter
            chapter_title: The title of the chapter
            chapter_content: The content of the chapter (if available)
            book_metadata: Metadata about the book (genre, audience, etc.)
            count: Number of questions to generate (default: 6)
            difficulty: Optional difficulty level for questions
            focus_types: Optional list of question types to focus on

        Returns:
            List of generated questions
        """
        logger.info(
            f"Generating {count} questions for chapter {chapter_id} in book {book_id}"
        )

        # Clamp to a sane range. Floor of 1 supports single-question regeneration;
        # bulk callers already pre-clamp to >= 3 before reaching here.
        count = max(1, min(count, 20))

        # Prepare question generation prompt
        prompt = interview_prompt(
            chapter_title, chapter_content, book_metadata, count,
            focus_types=focus_types, asked=previous_questions, feedback=feedback_guidance,
        )

        # Generate questions using AI service
        try:
            raw_questions = await self.ai_service.generate_chapter_questions(prompt, count)

            # Process and validate questions
            questions = self._process_generated_questions(
                raw_questions=raw_questions,
                book_id=book_id,
                chapter_id=chapter_id,
                count=count,
                requested_difficulty=difficulty,
                requested_focus_types=focus_types,
                asked=previous_questions
            )

            return questions

        except AIServiceError as e:
            # A genuine OpenAI outage must propagate to the API layer, which maps
            # it to a structured 503/500 — not degrade into template questions (#182).
            logger.error(f"AI service error generating questions: {str(e)}")
            raise
        except Exception as e:
            logger.error(f"Error generating questions: {str(e)}")
            # Fallback to template questions for non-AI, unexpected failures
            return self._generate_fallback_questions(
                book_id=book_id,
                chapter_id=chapter_id,
                count=count,
                difficulty=difficulty,
                focus_types=focus_types,
                asked=previous_questions
            )

    def _process_generated_questions(
        self,
        raw_questions: List[Dict[str, Any]],
        book_id: str,
        chapter_id: str,
        count: int,
        requested_difficulty: Optional[QuestionDifficulty] = None,
        requested_focus_types: Optional[List[QuestionType]] = None,
        asked: Optional[List[str]] = None
    ) -> List[QuestionCreate]:
        """Process and validate the raw questions from the AI service."""

        processed_questions = []

        # Ensure we have at least some questions
        if not raw_questions or len(raw_questions) == 0:
            return self._generate_fallback_questions(
                book_id=book_id,
                chapter_id=chapter_id,
                count=count,
                difficulty=requested_difficulty,
                focus_types=requested_focus_types,
                asked=asked
            )

        # Process each question
        for i, q in enumerate(raw_questions):
            try:
                # Extract fields with validation
                question_text = q.get("question_text", "").strip()

                # Validate question text
                if not question_text or len(question_text) < 10:
                    continue

                # Check content safety
                if not validate_text_safety(question_text):
                    continue

                # Parse question type
                raw_type = q.get("question_type", "").lower()
                if raw_type == "character":
                    question_type = QuestionType.CHARACTER
                elif raw_type == "plot":
                    question_type = QuestionType.PLOT
                elif raw_type == "setting":
                    question_type = QuestionType.SETTING
                elif raw_type == "theme":
                    question_type = QuestionType.THEME
                elif raw_type == "research":
                    question_type = QuestionType.RESEARCH
                else:
                    # Default to a random type if not specified or invalid
                    question_types = [t for t in QuestionType]
                    question_type = question_types[i % len(question_types)]

                # Parse difficulty
                raw_difficulty = q.get("difficulty", "").lower()
                if raw_difficulty == "easy":
                    difficulty = QuestionDifficulty.EASY
                elif raw_difficulty == "medium":
                    difficulty = QuestionDifficulty.MEDIUM
                elif raw_difficulty == "hard":
                    difficulty = QuestionDifficulty.HARD
                else:
                    # Use requested difficulty or default to medium
                    difficulty = requested_difficulty or QuestionDifficulty.MEDIUM

                metadata = QuestionMetadata(suggested_response_length=self._get_suggested_length(difficulty))

                # Create question
                question = QuestionCreate(
                    book_id=book_id,
                    chapter_id=chapter_id,
                    question_text=question_text,
                    question_type=question_type,
                    difficulty=difficulty,
                    category="development",
                    order=i + 1,
                    metadata=metadata
                )

                processed_questions.append(question)

            except Exception as e:
                logger.error(f"Error processing question: {str(e)}")
                continue

        # If we have too few questions, add some fallback ones
        if len(processed_questions) < min(3, count):
            fallback_questions = self._generate_fallback_questions(
                book_id=book_id,
                chapter_id=chapter_id,
                count=max(3, count - len(processed_questions)),
                difficulty=requested_difficulty,
                focus_types=requested_focus_types,
                asked=asked
            )
            processed_questions.extend(fallback_questions)

        # Limit to requested count, and number what is left: generated questions
        # that were dropped left gaps, and the templates added above started
        # again at 1 (#835).
        processed_questions = processed_questions[:count]
        for position, question in enumerate(processed_questions, 1):
            question.order = position
        return processed_questions

    def _generate_fallback_questions(
        self,
        book_id: str,
        chapter_id: str,
        count: int = 5,
        difficulty: Optional[QuestionDifficulty] = None,
        focus_types: Optional[List[QuestionType]] = None,
        asked: Optional[List[str]] = None
    ) -> List[QuestionCreate]:
        """Generate tagged template questions when the AI responded but produced
        no usable output, or a non-AI unexpected error occurred. Genuine
        ``AIServiceError`` outages propagate instead of reaching this path (#182)."""

        logger.info(f"Generating {count} fallback questions for chapter {chapter_id}")

        # Default difficulty
        if not difficulty:
            difficulty = QuestionDifficulty.MEDIUM

        # Tagged, so a stock question can't masquerade as AI output (#182). There
        # are 15, so a longer request gets 15 rather than the same one twice.
        return [
            QuestionCreate(
                book_id=book_id,
                chapter_id=chapter_id,
                question_text=text,
                question_type=question_type,
                difficulty=difficulty,
                category="development",
                order=position,
                metadata=QuestionMetadata(suggested_response_length=self._get_suggested_length(difficulty)),
                is_fallback=True
            )
            for position, (question_type, text) in enumerate(stock_questions(focus_types or [], asked or [])[:count], 1)
        ]

    def _get_suggested_length(self, difficulty: QuestionDifficulty) -> str:
        """Get suggested response length based on difficulty."""
        if difficulty == QuestionDifficulty.EASY:
            return "100-200 words"
        elif difficulty == QuestionDifficulty.MEDIUM:
            return "200-300 words"
        else:  # HARD
            return "300-500 words"

# Factory function to create a QuestionGenerationService instance
def get_question_generation_service(db=None):
    """
    Factory function to get a QuestionGenerationService instance.

    Args:
        db: Database connection (optional, for future use)

    Returns:
        QuestionGenerationService instance
    """
    from app.services.ai_service import ai_service
    return QuestionGenerationService(ai_service)
