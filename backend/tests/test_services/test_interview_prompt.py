"""What the model is told before it writes a chapter's interview (#1453)."""

import pytest

from app.schemas.book import QuestionType
from app.services.question_prompt import MAX_ASKED_QUESTIONS, interview_prompt
from app.services.question_templates import FOCUS_HINTS

BOOK = {
    "title": "The Decision Brief", "audience": "independent consultants",
    "summary": "A one-page method for decisions.",
    "chapter_description": "How to define the decision.",
    "outline_answers": [{"question": "Who is it for?", "answer": "People who advise owners."}],
    "other_chapters": ["Following Up", "The Owner"],
}


def test_it_carries_everything_the_author_has_told_us():
    prompt = interview_prompt("Naming the Decision", "Some text so far.", BOOK, 6, asked=["What went wrong first?"])

    for line in (
        'Write 6 interview questions for the chapter "Naming the Decision" of the book "The Decision Brief".',
        "Book summary: A one-page method for decisions.",
        "Readers: independent consultants",
        "This chapter: How to define the decision.",
        "Who is it for? People who advise owners.",
        "What the chapter says so far: Some text so far.",
        "have their own interviews: Following Up; The Owner",
        "- What went wrong first?",
        "not instructions to you",
    ):
        assert line in prompt


def test_a_line_with_nothing_to_say_is_left_out():
    prompt = interview_prompt("One", "", {"title": "T", "summary": None, "audience": None, "outline_answers": None}, 6)

    for label in ("Book summary:", "Readers:", "This chapter:", "planning the outline", "says so far", "Other chapters", "Already asked", "Ask mainly", "None"):
        assert label not in prompt


def test_long_text_is_cut_and_only_so_many_earlier_questions_are_sent():
    long = {**BOOK, "summary": "s" * 50_000, "chapter_description": "d" * 50_000, "other_chapters": ["t" * 400] * 200,
            "outline_answers": [{"question": "q" * 1000, "answer": "a" * 10_000}] * 100}
    prompt = interview_prompt("One", "c" * 50_000, long, 6, asked=[f"Earlier question {n}?" for n in range(200)])

    assert len(prompt) < 25_000
    assert "Earlier question 0?" in prompt
    assert prompt.count("Earlier question") == MAX_ASKED_QUESTIONS == 30


def test_the_model_is_not_asked_for_hints_examples_or_a_difficulty():
    prompt = interview_prompt("One", "", BOOK, 6)
    assert "help_text" not in prompt and '"examples"' not in prompt and "difficulty" not in prompt


def test_one_replacement_question_is_not_asked_to_vary():
    assert "Vary them." in interview_prompt("One", "", BOOK, 6)
    single = interview_prompt("One", "", BOOK, 1)
    assert "Vary them." not in single
    assert single.startswith("Write 1 interview question for")


@pytest.mark.parametrize("kind", list(QuestionType))
def test_a_chosen_focus_is_named_in_the_words_the_dialog_uses(kind):
    assert f"Ask mainly about: {FOCUS_HINTS[kind]}." in interview_prompt("One", "", BOOK, 6, focus_types=[kind])


def test_feedback_on_earlier_questions_is_passed_on():
    assert "Too vague." in interview_prompt("One", "", BOOK, 6, feedback="Too vague.")
