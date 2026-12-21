"""Model text into the HTML the editor stores, and exports read (#1452).

Models answer in Markdown, or in HTML when they were given HTML. The pages
sanitize whatever they get; raw tags inside Markdown are escaped here as well.
"""
import re

from markdown_it import MarkdownIt
from markdown_it.token import Token

# Only what the editor, the previews and the exports all show. Left on, the rest
# would swallow text: "[Add: …]" as a link, an indented line as code, a line above
# "---" as a heading.
_markdown = MarkdownIt("commonmark", {"html": False}).disable(
    ["link", "image", "autolink", "reference", "backticks", "code", "fence", "lheading", "html_block", "html_inline"]
)
# A line break inside a paragraph is only wrapping, so every newline left in the
# output stands between blocks.
_markdown.add_render_rule("softbreak", lambda *_: " ")

_BLOCK_TAG = re.compile(r"<(?:p|h[1-6]|ul|ol|li|blockquote|div)\b[^>]*>", re.IGNORECASE)
_WRAPPING_FENCE = re.compile(r"\A\s*```\w*\n(.*?)\n?```\s*\Z", re.DOTALL)
_NUMBERS = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve"
_NUMBERED = rf"\Achapter\s+(?:title|\d+|[ivxl]+|{_NUMBERS})\b"
_CHAPTER_NUMBER = re.compile(_NUMBERED + r"\W*", re.IGNORECASE)
# "Chapter 3" alone or "Chapter 3: anything", but not "Chapter 3 in brief".
_CHAPTER_LABEL = re.compile(_NUMBERED + r"(?!\s+\w)", re.IGNORECASE)


def _unwrapped(text: str) -> str:
    fenced = _WRAPPING_FENCE.match(text)
    return (fenced.group(1) if fenced else text).strip()


def _tokens(text: str) -> list[Token]:
    # Indented lines are plain paragraphs here; a rule (---) has no place in a chapter.
    tokens = [t for t in _markdown.parse(text) if t.type != "hr"]
    for token in tokens:
        if token.type in ("heading_open", "heading_close"):
            # The chapter's own title is the h1, and exports have styles down to h3.
            token.tag = "h2" if token.tag in ("h1", "h2") else "h3"
    return tokens


def _html(tokens: list[Token]) -> str:
    return _markdown.renderer.render(tokens, _markdown.options, {}).replace("\n", "")


def _comparable(text: str) -> str:
    return " ".join(re.findall(r"\w+", text.casefold()))


def _is_set_apart(block: list[Token]) -> bool:
    """Whether it is a heading, or a paragraph all in bold."""
    return block[0].type == "heading_open" or bool(re.fullmatch(r"\*\*.+\*\*|__.+__", block[1].content.strip()))


def _is_title(block: list[Token], chapter_title: str) -> bool:
    """Whether a heading or paragraph (its three tokens) is the chapter's title.

    Set apart, any punctuation may differ. A plain paragraph must match it exactly:
    for "Why I Quit", the sentence "Why I quit?" may be how the chapter opens."""
    text = "".join(c.content for c in block[1].children or [] if c.type == "text")
    same = _comparable if _is_set_apart(block) else str.casefold
    title = same(_CHAPTER_NUMBER.sub("", chapter_title.strip()))
    return bool(title) and title in (same(text.strip()), same(_CHAPTER_NUMBER.sub("", text.strip())))


def _is_label(block: list[Token]) -> bool:
    """Whether it is set apart, as a heading or in bold, and says "Chapter 3"."""
    return _is_set_apart(block) and bool(_CHAPTER_LABEL.match(block[1].content.strip().strip("*_ ")))


def _without_title(tokens: list[Token], chapter_title: str) -> list[Token]:
    while (
        tokens and tokens[0].type in ("heading_open", "paragraph_open")
        and (_is_title(tokens[:3], chapter_title) or _is_label(tokens[:3]))
    ):
        tokens = tokens[3:]
    # Real drafts also use it as a subheading further down.
    repeated = {
        i + offset for i, t in enumerate(tokens) if t.type == "heading_open" and _is_title(tokens[i:i + 3], chapter_title)
        for offset in range(3)
    }
    return [t for i, t in enumerate(tokens) if i not in repeated]


def draft_to_html(text: str, chapter_title: str) -> str:
    """A chapter draft, without the title the model may have given it."""
    text = _unwrapped(text)
    if _BLOCK_TAG.search(text):
        return text
    tokens = _tokens(text)
    # A draft that is nothing but its title is still what the model wrote.
    return _html(_without_title(tokens, chapter_title) or tokens)


def rewrite_to_html(text: str) -> str:
    """A rewrite of the author's text. A single paragraph comes back without its
    tag, because it may replace a few words in the middle of one."""
    text = _unwrapped(text)
    if _BLOCK_TAG.search(text):
        return text
    tokens = _tokens(text)
    if [t.type for t in tokens] == ["paragraph_open", "inline", "paragraph_close"]:
        tokens = tokens[1:2]
    return _html(tokens)
