"""Model text is turned into the HTML the editor stores (#1452)."""
from unittest.mock import AsyncMock, Mock

import pytest

from app.services.ai.editor_html import draft_to_html, rewrite_to_html
from app.services.ai_service import AIService


def _reply(text):
    return Mock(choices=[Mock(message=Mock(content=text), finish_reason="stop")])


def test_paragraphs_headings_emphasis_and_lists():
    assert draft_to_html(
        "One **bold** and *soft*\nline.\n\n## A part\n\n- first\n- second\n\n1. one\n2. two\n\n> said", "T"
    ) == (
        "<p>One <strong>bold</strong> and <em>soft</em> line.</p><h2>A part</h2>"
        "<ul><li>first</li><li>second</li></ul><ol><li>one</li><li>two</li></ol>"
        "<blockquote><p>said</p></blockquote>"
    )


@pytest.mark.parametrize("opening", [
    "**Chapter 3: Naming the Decision**",
    "**Chapter Title: Naming the Decision**",
    "# Naming the Decision",
    "## Chapter 3\n\n# Naming the decision",
    "Naming the Decision",
    "# Chapter Three: Naming the Decision",
    "# Chapter 3 Naming the Decision",
])
def test_the_drafts_own_chapter_title_is_dropped(opening):
    assert draft_to_html(f"{opening}\n\nRay had a shelf.", "Naming the Decision") == "<p>Ray had a shelf.</p>"


@pytest.mark.parametrize("opening, html", [
    ("## Why it matters", "<h2>Why it matters</h2>"),
    ("## Chapter 3 in brief", "<h2>Chapter 3 in brief</h2>"),
    ("**Chapter and verse**", "<p><strong>Chapter and verse</strong></p>"),
    ("Chapter 3 of my first book was about Ray.", "<p>Chapter 3 of my first book was about Ray.</p>"),
])
def test_an_opening_that_is_not_the_title_stays(opening, html):
    assert draft_to_html(f"{opening}\n\nText.", "Naming the Decision") == html + "<p>Text.</p>"


@pytest.mark.parametrize("opening, html", [
    ("Why I quit?", "<p>Why I quit?</p>"),
    ("Why I quit...", "<p>Why I quit...</p>"),
    ("**Why I Quit!**", ""),
    ("# Why I quit?", ""),
])
def test_a_first_sentence_like_the_title_stays_unless_it_is_set_apart(opening, html):
    assert draft_to_html(f"{opening}\n\nRay.", "Why I Quit") == html + "<p>Ray.</p>"


@pytest.mark.parametrize("text", ["Why I Quit", "# Why I Quit", "**Chapter 3: Why I Quit**\n\n## Why I Quit"])
def test_a_draft_that_is_only_its_title_is_not_emptied(text):
    assert "Why I Quit" in draft_to_html(text, "Why I Quit")


@pytest.mark.parametrize("text", ["", " \n", "---", "**Chapter 3**\n\n..."])
async def test_a_reply_with_no_words_is_a_failure_not_an_empty_draft(text):
    service = AIService()
    service._make_openai_request = AsyncMock(return_value=_reply(text))
    result = await service.generate_chapter_draft("T", "", [{"question": "Q", "answer": "A"}])
    assert (result["success"], result["draft"]) == (False, "")


def test_a_numbered_list_keeps_the_number_it_starts_at():
    assert draft_to_html("4. four\n5. five", "T") == '<ol start="4"><li>four</li><li>five</li></ol>'


def test_a_subheading_that_repeats_the_title_is_dropped():
    html = draft_to_html("Ray.\n\n## Naming the Decision\n\nText.\n\n## Chapter 2 in brief", "Naming the Decision")
    assert html == "<p>Ray.</p><p>Text.</p><h2>Chapter 2 in brief</h2>"


def test_a_top_level_heading_sits_below_the_chapters_own():
    assert draft_to_html("Intro.\n\n# Part", "T") == "<p>Intro.</p><h2>Part</h2>"


def test_marks_that_mean_nothing_to_the_editor_do_not_show():
    html = draft_to_html("One.\n\n---\n\nTwo.\n---\n\n    Three.\n\n[Add: what you charged]", "T")
    assert html == "<p>One.</p><p>Two.</p><p>Three.</p><p>[Add: what you charged]</p>"


def test_tags_in_markdown_are_text_not_markup():
    html = draft_to_html("Hi <script>alert(1)</script> <img src=x onerror=y>", "T")
    assert "<script" not in html and "<img" not in html


def test_html_from_the_model_is_left_as_it_is():
    html = "<h2>Part</h2><p>2 * 3 * 4 <strong>x</strong></p>"
    assert rewrite_to_html(html) == html
    assert rewrite_to_html(f"```html\n{html}\n```") == html


def test_a_rewritten_phrase_stays_inside_its_paragraph():
    assert rewrite_to_html("A *better* phrase & more.") == "A <em>better</em> phrase &amp; more."


def test_a_rewrite_of_several_paragraphs_keeps_them():
    assert rewrite_to_html("One.\n\nTwo.") == "<p>One.</p><p>Two.</p>"


async def test_a_generated_draft_is_html_and_its_words_are_counted_without_marks():
    service = AIService()
    service._make_openai_request = AsyncMock(return_value=_reply("**Chapter 1: T**\n\nOne **two**.\n\n- three"))
    result = await service.generate_chapter_draft("T", "", [{"question": "Q", "answer": "A"}])
    assert result["draft"] == "<p>One <strong>two</strong>.</p><ul><li>three</li></ul>"
    assert result["metadata"]["word_count"] == 3


@pytest.mark.parametrize("call, key", [
    (lambda s: s.enhance_text("One. Two.", "clarity"), "enhanced"),
    (lambda s: s.transform_text_style("One. Two.", "professional"), "transformed"),
    (lambda s: s.enhance_transcription("one two"), "enhanced"),
])
async def test_every_rewrite_returns_editor_html(call, key):
    service = AIService()
    service._make_openai_request = AsyncMock(return_value=_reply("One **new**.\n\nTwo."))
    assert (await call(service))[key] == "<p>One <strong>new</strong>.</p><p>Two.</p>"


@pytest.mark.parametrize("text, html", [
    ("A <strong>better</strong> approach", "A <strong>better</strong> approach"),
    ("<b>One</b> and <i>two</i>, <u>three</u><br>four", "<strong>One</strong> and <em>two</em>, <u>three</u><br />four"),
    ("<STRONG class='x' onclick='y()'>Loud</STRONG>", "<strong>Loud</strong>"),
    ("<em>One.</em>\n\nTwo.", "<p><em>One.</em></p><p>Two.</p>"),
    ("<strong><em>Both</em></strong> **and** more", "<strong><em>Both</em></strong> <strong>and</strong> more"),
    ('See <a href="https://x.org/?a=1&amp;b=2" target="_blank">this</a>', 'See <a href="https://x.org/?a=1&amp;b=2">this</a>'),
    ('See <a href="javascript:alert(1)">this</a>', "See <a>this</a>"),
    ("Tom &amp; Jerry, 5 &lt; 6", "Tom &amp; Jerry, 5 &lt; 6"),
])
def test_the_editors_own_inline_tags_are_kept(text, html):
    assert rewrite_to_html(text) == html


@pytest.mark.parametrize("text, html", [
    ("Use the <p> tag.", "Use the &lt;p&gt; tag."),
    ("Put <li> inside <ul>, then close with </ul>.", "Put &lt;li&gt; inside &lt;ul&gt;, then close with &lt;/ul&gt;."),
    ("Use <strong> for weight.", "Use &lt;strong&gt; for weight."),
    ("</em> alone, a<b and c>d", "&lt;/em&gt; alone, a&lt;b and c&gt;d"),
    ("<strong>one *two</strong> three*", "&lt;strong&gt;one <em>two&lt;/strong&gt; three</em>"),
    ("<script>x</script> <!-- note -->", "&lt;script&gt;x&lt;/script&gt; &lt;!-- note --&gt;"),
])
def test_tags_written_about_are_shown(text, html):
    assert rewrite_to_html(text) == html


def test_naming_a_tag_does_not_leave_the_rest_as_markdown():
    assert draft_to_html("Use the <p> tag.\n\n<p> starts one.\n\n## Then\n\n**Close** it.", "T") == (
        "<p>Use the &lt;p&gt; tag.</p><p>&lt;p&gt; starts one.</p><h2>Then</h2><p><strong>Close</strong> it.</p>"
    )


@pytest.mark.parametrize("html", [
    "<p>One.</p>",
    "\n  <h2 class='x'>Part</h2>\n<p>Two <em>words</em>.</p>",
    "<ol start=\"4\"><li>four</li></ol>",
    "Here it is:\n<p>One.</p>",
])
def test_block_html_is_left_alone(html):
    assert rewrite_to_html(html) == html.strip() == draft_to_html(html, "T")


@pytest.mark.parametrize("opening", [
    "**Chapter 3** changed **everything**",
    "**Chapter 3** changed everything.",
    "__Chapter 3__ and __Chapter 4__",
    "**Naming** the **decision**",
])
def test_an_opening_only_partly_in_bold_stays(opening):
    html = draft_to_html(f"{opening}\n\nText.", "Naming the Decision!")
    assert html.startswith("<p><strong>") and html.count("<p>") == 2


@pytest.mark.parametrize("opening", [
    "***Chapter 3***", "**Chapter 3: *Naming* the Decision**", "<strong>Chapter 3</strong>", "**Naming the\nDecision**",
    "*Chapter 3*\n\n**Naming the Decision:**",
])
def test_a_title_set_apart_in_any_way_is_dropped(opening):
    assert draft_to_html(f"{opening}\n\nText.", "Naming the Decision") == "<p>Text.</p>"
