"""The questions asked about a chapter are for a non-fiction book (#835).

The product writes non-fiction. When the model returned nothing usable, the
template questions that stood in asked about the protagonist, the plot and the
setting's sensory details, and the prompt's focus hints asked the model for
"world-building" and "narrative progression". A generated question whose
``help_text`` was null was dropped without a word, by an AttributeError, and
template questions added after generated ones started their numbering again
at 1.
"""

import re
from unittest.mock import MagicMock

import pytest

from app.schemas.book import QuestionType
from app.services.question_generation_service import QuestionGenerationService
from app.services.question_templates import FOCUS_HINTS

FICTION = re.compile(r"\b(protagonist|antagonist|characters?|plot|world-building|narrative)\b", re.IGNORECASE)


@pytest.fixture
def service() -> QuestionGenerationService:
    return QuestionGenerationService(MagicMock())


def _generated(text: str, **fields) -> dict:
    return {"question_text": text, "question_type": "theme", "difficulty": "medium", **fields}


PLANNING = re.compile(r"\b(this chapter (open|cover|need|follow)|structure|readers?|message|sources?)\b", re.IGNORECASE)


class TestTheStockQuestions:
    def test_none_asks_for_fiction_or_for_a_plan_of_the_chapter(self, service):
        questions = service._generate_fallback_questions("b1", "c1", count=15)

        assert len({q.question_text for q in questions}) == 15
        assert [q.question_text for q in questions if FICTION.search(q.question_text) or PLANNING.search(q.question_text)] == []
        assert all(q.is_fallback and q.metadata.help_text is None and q.metadata.examples is None for q in questions)

    @pytest.mark.parametrize("focus", [[QuestionType.PLOT], [QuestionType.THEME, QuestionType.PLOT, QuestionType.THEME]])
    def test_a_narrow_focus_comes_first_and_is_filled_up_from_the_other_types(self, service, focus):
        questions = service._generate_fallback_questions("b1", "c1", count=12, focus_types=focus)

        kinds, chosen = [q.question_type for q in questions], set(focus)
        assert len({q.question_text for q in questions}) == 12
        assert set(kinds[:3 * len(chosen)]) == chosen
        assert not chosen & set(kinds[3 * len(chosen):])

    def test_a_longer_request_gets_every_question_once(self, service):
        questions = service._generate_fallback_questions("b1", "c1", count=20)
        assert len(questions) == len({q.question_text for q in questions}) == 15

    def test_one_already_asked_is_used_only_when_nothing_else_is_left(self, service):
        first = service._generate_fallback_questions("b1", "c1", count=1, focus_types=[QuestionType.PLOT])[0].question_text

        assert service._generate_fallback_questions(
            "b1", "c1", count=1, focus_types=[QuestionType.PLOT], asked=[first])[0].question_text != first
        assert service._generate_fallback_questions("b1", "c1", count=15, asked=[first])[-1].question_text == first

    def test_the_patterns_test_themselves(self):
        assert FICTION.search("How does the protagonist change?")
        assert FICTION.search("What conflicts exist between Characters?")
        assert not FICTION.search("Which characteristic matters most?")
        assert PLANNING.search("What question does this chapter open with?")


def test_no_focus_hint_asks_the_model_for_fiction():
    assert set(FOCUS_HINTS) == set(QuestionType)
    assert [hint for hint in FOCUS_HINTS.values() if FICTION.search(hint)] == []


class TestAGeneratedQuestionWithoutHelpTextIsKept:
    @pytest.mark.parametrize("missing", [{"help_text": None}, {"help_text": None, "examples": None}, {}])
    def test_it_is_kept_and_not_replaced_by_a_template(self, service, missing):
        raw = [_generated(f"What does the reader gain from part {n} of this chapter?", **missing) for n in range(1, 4)]

        questions = service._process_generated_questions(raw, "b1", "c1", count=3)

        assert [q.question_text for q in questions] == [r["question_text"] for r in raw]
        assert [q.is_fallback for q in questions] == [False, False, False]
        assert [q.metadata.help_text for q in questions] == [None, None, None]

    def test_a_hint_or_example_the_model_adds_anyway_is_not_kept(self, service):
        raw = [_generated(f"What happened on night {n} of that winter?", help_text="The author should say.", examples=["A"]) for n in range(1, 4)]

        questions = service._process_generated_questions(raw, "b1", "c1", count=3)

        assert [(q.metadata.help_text, q.metadata.examples) for q in questions] == [(None, None)] * 3


class TestQuestionsAreNumberedOnceEach:
    def test_templates_alone_are_numbered_from_one(self, service):
        questions = service._generate_fallback_questions("b1", "c1", count=7)

        assert [q.order for q in questions] == [1, 2, 3, 4, 5, 6, 7]

    def test_templates_added_after_generated_questions_carry_on_the_numbering(self, service):
        raw = [_generated("What is the one idea a reader should leave this chapter with?")]

        questions = service._process_generated_questions(raw, "b1", "c1", count=5)

        assert [q.is_fallback for q in questions] == [False, True, True, True, True]
        assert [q.order for q in questions] == [1, 2, 3, 4, 5]

    def test_a_generated_question_that_is_dropped_leaves_no_gap(self, service):
        raw = [
            _generated("What is the one idea a reader should leave this chapter with?"),
            {"question_text": "", "question_type": "theme"},  # not a question
            _generated("Which example makes that idea easiest to believe?"),
            _generated("What will a sceptical reader object to first?"),
        ]

        questions = service._process_generated_questions(raw, "b1", "c1", count=4)

        assert [q.order for q in questions] == list(range(1, len(questions) + 1))
        assert len({q.order for q in questions}) == len(questions)
