"""Model text into the HTML the editor stores, and exports read (#1452).

Models answer in Markdown, or in HTML when they were given HTML. It is HTML when a
line opens with a block element that is also closed, and is left as it is; the pages
sanitize whatever they get. Anything else is Markdown. In it the editor's own inline
tags are kept where they pair up, and every other tag is text the author can see.
"""
import html
import re

from markdown_it import MarkdownIt
from markdown_it.token import Token

# Only what the editor, the previews and the exports all show. Left on, the rest
# would swallow text: "[Add: …]" as a link, an indented line as code, a line above
# "---" as a heading.
_markdown = MarkdownIt("commonmark", {"html": True}).disable(
    ["link", "image", "autolink", "reference", "backticks", "code", "fence", "lheading", "html_block"]
)
# A line break inside a paragraph is only wrapping, so every newline left in the
# output stands between blocks.
_markdown.add_render_rule("softbreak", lambda *_: " ")

_BLOCK_HTML = re.compile(
    r"^[ \t]*<(p|h[1-6]|ul|ol|li|blockquote|div)\b[^>]*>.*?</\1\s*>", re.IGNORECASE | re.DOTALL | re.MULTILINE
)
_INLINE_TAG = re.compile(r"<(/?)(strong|b|em|i|u|s|code|a|br)\b[^>]*>", re.IGNORECASE)
_SAFE_HREF = re.compile(r"""\bhref\s*=\s*["']((?:https?:|mailto:)[^"']*)["']""", re.IGNORECASE)
_SAME_TAG = {"b": "strong", "i": "em"}
_WRAPPING_FENCE = re.compile(r"\A\s*```\w*\n(.*?)\n?```\s*\Z", re.DOTALL)
_NUMBERS = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve"
_NUMBERED = rf"\Achapter\s+(?:title|\d+|[ivxl]+|{_NUMBERS})\b"
_CHAPTER_NUMBER = re.compile(_NUMBERED + r"\W*", re.IGNORECASE)
# "Chapter 3" alone or "Chapter 3: anything", but not "Chapter 3 in brief".
_CHAPTER_LABEL = re.compile(_NUMBERED + r"(?!\s+\w)", re.IGNORECASE)


def _unwrapped(text: str) -> str:
    fenced = _WRAPPING_FENCE.match(text)
    return (fenced.group(1) if fenced else text).strip()


def _keep_inline_tags(children: list[Token]) -> None:
    """Turn the editor's own tags into the tokens Markdown gives, and the rest into text."""
    opened: list[tuple[str, Token | None]] = []  # None for one Markdown opened
    for token in children:
        if token.type != "html_inline":
            if token.nesting == 1:
                opened.append((token.tag, None))
            elif token.nesting == -1:
                # A tag opened inside the emphasis that ends here can no longer be closed.
                while opened.pop()[1] is not None:
                    pass
            continue
        token.type = "text"
        match = _INLINE_TAG.fullmatch(token.content)
        if not match:
            continue
        name = match[2].lower()
        name = _SAME_TAG.get(name, name)
        if name == "br":
            token.type = "hardbreak"
        elif not match[1]:
            opened.append((name, token))
        elif opened and opened[-1][0] == name and (start := opened[-1][1]) is not None:
            opened.pop()
            if name == "a" and (href := _SAFE_HREF.search(start.content)):
                start.attrs = {"href": html.unescape(href[1])}
            for tag, kind, nesting in ((start, "open", 1), (token, "close", -1)):
                tag.type, tag.tag, tag.nesting, tag.content = f"{name}_{kind}", name, nesting, ""


def _tokens(text: str) -> list[Token]:
    # Indented lines are plain paragraphs here; a rule (---) has no place in a chapter.
    tokens = [t for t in _markdown.parse(text) if t.type != "hr"]
    for token in tokens:
        if token.type in ("heading_open", "heading_close"):
            # The chapter's own title is the h1, and exports have styles down to h3.
            token.tag = "h2" if token.tag in ("h1", "h2") else "h3"
        _keep_inline_tags(token.children or [])
    return tokens


def _html(tokens: list[Token]) -> str:
    return _markdown.renderer.render(tokens, _markdown.options, {}).replace("\n", "")


def _comparable(text: str) -> str:
    return " ".join(re.findall(r"\w+", text.casefold()))


def _text(block: list[Token]) -> str:
    """A heading's or paragraph's (its three tokens') words, without its marks."""
    return "".join(c.content or " " * c.type.endswith("break") for c in block[1].children or []).strip()


def _is_set_apart(block: list[Token]) -> bool:
    """Whether it is a heading, or a paragraph that is all one bold or italic span."""
    if block[0].type == "heading_open":
        return True
    spans = depth = 0
    for token in block[1].children or []:
        if depth == 0 and token.content.strip():
            return False
        spans += depth == 0 and token.type in ("strong_open", "em_open")
        depth += token.nesting
    return spans == 1


def _is_title(block: list[Token], chapter_title: str) -> bool:
    """Whether a heading or paragraph is the chapter's title.

    Set apart, any punctuation may differ. A plain paragraph must match it exactly:
    for "Why I Quit", the sentence "Why I quit?" may be how the chapter opens."""
    text = _text(block)
    same = _comparable if _is_set_apart(block) else str.casefold
    title = same(_CHAPTER_NUMBER.sub("", chapter_title.strip()))
    return bool(title) and title in (same(text), same(_CHAPTER_NUMBER.sub("", text)))


def _is_label(block: list[Token]) -> bool:
    """Whether it is set apart, as a heading or in bold, and says "Chapter 3"."""
    return _is_set_apart(block) and bool(_CHAPTER_LABEL.match(_text(block)))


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
    if _BLOCK_HTML.search(text):
        return text
    tokens = _tokens(text)
    # A draft that is nothing but its title is still what the model wrote.
    return _html(_without_title(tokens, chapter_title) or tokens)


def rewrite_to_html(text: str) -> str:
    """A rewrite of the author's text. A single paragraph comes back without its
    tag, because it may replace a few words in the middle of one."""
    text = _unwrapped(text)
    if _BLOCK_HTML.search(text):
        return text
    tokens = _tokens(text)
    if [t.type for t in tokens] == ["paragraph_open", "inline", "paragraph_close"]:
        tokens = tokens[1:2]
    return _html(tokens)
