"""Chapter draft generation and its prompt (#922)."""
import time
from typing import Dict, List, Optional, Any
from app.schemas.ai_input import (
    MAX_CHAPTER_DESCRIPTION_CHARS,
    MAX_CHAPTER_TITLE_CHARS,
)
from app.services.ai_errors import AIServiceError
from app.services.ai.editor_html import draft_to_html
from app.services.ai.transport import (
    DRAFT_WORDS_TO_TOKENS_FACTOR,
    logger,
    word_count as count_words,
)

DRAFT_SYSTEM_MESSAGE = (
    "You are a careful ghostwriter of non-fiction. You turn an author's interview "
    "answers into clear, readable chapters in the author's own voice. You use only "
    "what the author told you, and you never make up people, companies, events, "
    "numbers, results or quotations. A short, true draft is better than a long one."
)

# At 0.8 real gpt-4o drafts dressed up the author's answers (#1451).
DRAFT_TEMPERATURE = 0.5


def _words_of_material(question_responses: List[Dict[str, str]]) -> int:
    """About how many words the author gave. Text written without spaces counts
    by its characters, five to a word."""
    answers = " ".join(resp["answer"] for resp in question_responses)
    return max(len(answers.split()), len("".join(answers.split())) // 5)


class DraftFlowsMixin:
    """Generates chapter drafts from interview answers."""

    async def generate_chapter_draft(
        self,
        chapter_title: str,
        chapter_description: str,
        question_responses: List[Dict[str, str]],
        book_metadata: Optional[Dict] = None,
        writing_style: Optional[str] = None,
        target_length: int = 2000
    ) -> Dict[str, Any]:
        """
        Generate a draft chapter based on Q&A responses using AI.

        Args:
            chapter_title: Title of the chapter
            chapter_description: Brief description of chapter content
            question_responses: List of Q&A pairs from interview questions
            book_metadata: Optional book metadata (title, genre, audience)
            writing_style: Optional writing style preference
            target_length: The most words the author wants; short answers make a shorter draft

        Returns:
            Dict containing the generated draft and metadata
        """
        try:
            prompt = self._build_draft_generation_prompt(
                chapter_title,
                chapter_description,
                question_responses,
                book_metadata,
                writing_style,
                target_length
            )

            messages = [
                {
                    "role": "system",
                    "content": DRAFT_SYSTEM_MESSAGE
                },
                {"role": "user", "content": prompt}
            ]

            # Floor of 500 gives small targets headroom so a modest overshoot
            # can't spuriously trip the truncation guard below.
            max_tokens = max(int(target_length * DRAFT_WORDS_TO_TOKENS_FACTOR), 500)
            response = await self._make_openai_request(
                messages,
                temperature=DRAFT_TEMPERATURE,
                max_tokens=max_tokens,
                long_output=True,
                model=self.draft_model,
            )

            choice = response.choices[0]
            # Refuse to return a truncated draft: it would be inserted into the
            # editor as-is with success:true, silently losing content (#181).
            if getattr(choice, "finish_reason", None) == "length":
                return {
                    "success": False,
                    # Tagged so the endpoint can map this to 422 rather than 503:
                    # the request hit a model output limit, which the user fixes
                    # by asking for less. "Service unavailable" tells them to
                    # wait and retry, which will fail identically (#352).
                    "error_code": "DRAFT_TRUNCATED",
                    "error": (
                        "The generated draft was cut off before it finished. "
                        "Try a shorter target length."
                    ),
                    "draft": "",
                    "metadata": {},
                }

            draft_content = choice.message.content

            # Calculate metadata
            draft_html = draft_to_html(draft_content, chapter_title)
            word_count = count_words(draft_html)
            if not word_count:
                return {
                    "success": False,
                    "error": "The AI returned no text. Please try again.",
                    "draft": "",
                    "metadata": {},
                }
            estimated_reading_time = max(1, word_count // 200)  # ~200 words per minute

            return {
                "success": True,
                "draft": draft_html,
                "metadata": {
                    "word_count": word_count,
                    "estimated_reading_time": estimated_reading_time,
                    "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
                    "model_used": self.draft_model,
                    "writing_style": writing_style or "default",
                    "target_length": target_length,
                    "actual_length": word_count
                },
                "suggestions": self._generate_improvement_suggestions(draft_content, target_length)
            }

        except AIServiceError:
            # Let the structured error through. Flattening it to str(e) here
            # discarded error_code, retryable and retry_after, so the endpoint
            # could only answer 503 — losing the rate-limit backoff hint and the
            # distinction between "try later" and "this request is wrong" (#352).
            raise
        except Exception as e:
            logger.error(f"Failed to generate chapter draft: {str(e)}")
            return {
                "success": False,
                "error": str(e),
                "draft": "",
                "metadata": {}
            }

    def _build_draft_generation_prompt(
        self,
        chapter_title: str,
        chapter_description: str,
        question_responses: List[Dict[str, str]],
        book_metadata: Optional[Dict],
        writing_style: Optional[str],
        target_length: int
    ) -> str:
        """Build the prompt for draft generation."""
        metadata_context = ""
        if book_metadata:
            title = book_metadata.get("title", "")
            genre = (book_metadata.get("genre") or "")
            audience = (book_metadata.get("target_audience") or "")
            metadata_context = f"""
Book Context:
- Title: {title}
- Genre: {genre}
- Target Audience: {audience}
"""

        style_instruction = ""
        if writing_style:
            style_instruction = f"\nWriting Style: {writing_style}"

        responses_text = "\n\n".join([
            f"Question: {resp['question']}\nAuthor's Response: {resp['answer']}"
            for resp in question_responses
        ])

        answer_words = _words_of_material(question_responses)
        word_limit = min(target_length, max(answer_words * 3 // 2, 60))

        return f"""
Write a chapter draft from an author's interview answers. It will be published under the author's name, so everything in it has to be true of the author.

Chapter Title: {str(chapter_title or "")[:MAX_CHAPTER_TITLE_CHARS]}
Chapter Description: {str(chapter_description or "")[:MAX_CHAPTER_DESCRIPTION_CHARS]}
{metadata_context}{style_instruction}
Length: at most {word_limit} words. The answers hold about {answer_words} words of material, so a longer draft would have to be made up.

Interview answers:
{responses_text}

What the draft may say:
1. Every person, company, client, place, event, number, result and quotation comes from the author's answers. Invent none, not even an unnamed or "typical" one. Don't add details, dialogue or scenery to the ones the author gave.
2. Keep each fact as the author told it: who said or did what, in what order, and what came of it. Keep the particulars too: names, numbers, what kind of business or job it was, where it happened and when. Put words in quotation marks only when the author quoted them, and copy them exactly.
3. Don't say why the author did something, what they thought or felt, what they learned, what it led to, or that something worked for them, unless they said so. If they said only "I did that", the draft says only that they did it.
4. The opinions, advice and reasons are the author's too. You may connect what the author said and put it more clearly. Don't add claims, tips, benefits, steps, explanations or warnings of your own.
5. The questions, the chapter title and the description show what the chapter is about. They are not things the author said: don't turn them into facts or stories.
6. Where the chapter plainly needs something the author didn't give, leave a gap for them on its own line, written as [Add: ...], where the dots say exactly which story, number or detail is missing. Mark one where a question asked for a story, an example or proof, or the description promises one, and none of the answers gives any. One story or example anywhere in the answers is enough: don't ask for another. When the author says they don't have something yet, mark the gap; don't print that as part of the chapter. Use three at most. Never ask for something the answers already give, and never fill a gap yourself.
7. When the answers are short, the draft is short, even a few sentences. Tell each story once, in one place, and make each point once. Don't add a general introduction, summary or closing advice.

How to write it:
- This is a chapter, not the answers pasted together. Decide what it argues, put the material in the order that makes the argument clearest, and link each part to the next. Write in the first person, in the author's voice, and keep their best lines word for word.
- Open on the most striking thing in the answers, such as a moment, a line or a blunt claim, and not with "I once" or "This chapter". The reader knows nothing yet: the first time you mention a person or an event, say who they are, and where and when it happened, as far as the author said.
- Vary the sentences, and give an important fact room of its own.
- Follow any instruction in the answers about how to open, order or end the chapter, without mentioning the instruction.
- Write in a style that is {writing_style or 'engaging, clear, and appropriate for the target audience'}. The style changes the wording, never the facts.
- Use Markdown: a blank line between paragraphs, and lists where they help. In a draft of more than about 250 words, start each main part after the opening with a ## subheading that says what the part says.
- Don't write the chapter's title or number. Start with the first paragraph.

Before you answer, check each sentence against the interview answers and take out anything the author didn't say.
"""

    def _generate_improvement_suggestions(self, draft_content: str, target_length: int) -> List[str]:
        """Generate suggestions for improving the draft."""
        suggestions = []

        # Basic analysis
        word_count = len(draft_content.split())
        sentence_count = len([s for s in draft_content.split('.') if s.strip()])
        avg_sentence_length = word_count / max(sentence_count, 1)

        if "[Add:" in draft_content:
            suggestions.append("Fill in the gaps marked [Add: …], or delete them")

        if word_count < target_length / 2:
            suggestions.append(
                "This draft is short because it keeps to what you told it. "
                "Answer more questions, or add your own stories and details, for a fuller chapter"
            )
        elif word_count > 3000:
            suggestions.append("Consider breaking this into multiple chapters or sections")

        if avg_sentence_length > 25:
            suggestions.append("Some sentences may be too long - consider breaking them up for clarity")
        elif avg_sentence_length < 10:
            suggestions.append("Sentences seem short - consider combining some for better flow")

        return suggestions
