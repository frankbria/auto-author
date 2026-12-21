"""What the chapter interview asks about in a non-fiction book (#835, #1453).

The question types are named for fiction (character, plot, setting) and are
stored on every question, so the names stay. What each one asks about is here:
the hint given to the model, and the questions used when the model returns
nothing usable. ``questionFocus.ts`` has the same meanings in the author's words.
"""

from typing import Dict, List

from app.schemas.book import QuestionType

FOCUS_HINTS = {
    QuestionType.CHARACTER: "clients, colleagues and other people, and what happened with them",
    QuestionType.PLOT: "what the author does, and in what order",
    QuestionType.SETTING: "when this works, and when it doesn't",
    QuestionType.THEME: "what the author thinks, and where they disagree with the usual advice",
    QuestionType.RESEARCH: "what changed, and how the author knows",
}

# None names the chapter: its title often reads badly inside a sentence.
STOCK_QUESTIONS: Dict[QuestionType, List[str]] = {
    QuestionType.CHARACTER: [
        "Think of one person this chapter reminds you of. What happened with them?",
        "Who taught you the most about this, and what did they say or do?",
        "Who found this hardest, and what did they struggle with?",
    ],
    QuestionType.PLOT: [
        "When you do this yourself, what do you do first?",
        "Which step do people skip, and what happens when they do?",
        "What do you do when it isn't working?",
    ],
    QuestionType.SETTING: [
        "When did you first need to know this?",
        "When does your usual advice here not work?",
        "How do you know it's time to do this?",
    ],
    QuestionType.THEME: [
        "What do most people get wrong about this?",
        "Which common advice on this do you disagree with?",
        "What did you once believe about this that you no longer do?",
    ],
    QuestionType.RESEARCH: [
        "Tell me about a time this worked. What changed?",
        "Tell me about a time this went wrong. What did it cost?",
        "How can you tell it has worked?",
    ],
}


def stock_questions(focus: List[QuestionType], asked: List[str]) -> List[tuple]:
    """Every stock question once, as (type, text): the chosen types first, then
    the rest, with the ones already asked last."""
    chosen = list(dict.fromkeys(focus or list(QuestionType)))
    rest = [kind for kind in QuestionType if kind not in chosen]
    ordered = [
        (kind, STOCK_QUESTIONS[kind][nth]) for group in (chosen, rest) for nth in range(3) for kind in group
    ]
    return sorted(ordered, key=lambda question: question[1] in set(asked))
