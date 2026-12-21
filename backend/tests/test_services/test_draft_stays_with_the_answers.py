"""A draft is asked to hold only what the author said (#1451).

Whether a real model obeys can't be shown here; the wording was compared on real
drafts and the counts are on the pull request. These hold the parts that made the
difference in place.
"""
from app.services.ai_service import AIService

ANSWERS = [
    {"question": "What is a common mistake?", "answer": "Too cheap. I did that."},
    {"question": "What should readers do?", "answer": "Charge per seat."},
]


def _prompt(answers=ANSWERS, target_length=2000):
    return AIService()._build_draft_generation_prompt(
        "Pricing", "With case studies.", answers, {"title": "T"}, "conversational", target_length
    )


def test_the_prompt_forbids_inventing_and_asks_for_marked_gaps():
    prompt = _prompt()
    assert "comes from the author's answers" in prompt
    assert "[Add: ...]" in prompt
    assert "Includes concrete examples" not in prompt
    # Without this gpt-6-luna printed "I don't have a good story yet" as chapter text (#1484).
    assert "says they don't have something yet, mark the gap" in prompt


def test_the_prompt_keeps_the_authors_details_and_introduces_people():
    """Drafts lost "in my first year at a print shop", opened on a Ray nobody had
    introduced, told his story twice and asked for an example they had (#1484)."""
    prompt = _prompt()
    assert "Keep the particulars too: names, numbers" in prompt
    assert "say who they are, and where and when it happened" in prompt
    assert "Tell each story once" in prompt
    assert "don't ask for another" in prompt


def test_the_length_is_a_limit_that_shrinks_with_the_answers():
    prompt = _prompt()
    assert "at most 60 words" in prompt
    assert "2000" not in prompt and "2,000" not in prompt


def test_long_answers_are_held_to_the_length_the_author_chose():
    prompt = _prompt([{"question": "Q", "answer": "word " * 3000}], target_length=500)
    assert "at most 500 words" in prompt


def test_answers_written_without_spaces_are_not_counted_as_one_word():
    prompt = _prompt([{"question": "Q", "answer": "価格は席ごとに決める" * 100}])
    assert "at most 300 words" in prompt


def test_no_suggestion_asks_for_made_up_examples():
    suggestions = AIService()._generate_improvement_suggestions("Charge per seat. " * 20, 2000)
    assert not [s for s in suggestions if "example" in s.lower()]
    assert any("keeps to what you told it" in s for s in suggestions)


def test_a_draft_near_the_length_asked_for_is_not_called_short():
    suggestions = AIService()._generate_improvement_suggestions("Charge per seat. " * 150, 500)
    assert not any("short because" in s for s in suggestions)


def test_a_marked_gap_is_pointed_out():
    suggestions = AIService()._generate_improvement_suggestions("Text.\n\n[Add: what you charged]", 2000)
    assert any("[Add:" in s for s in suggestions)
