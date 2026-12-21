"""An AI draft exports without Markdown's marks showing (#1452)."""
import zipfile
from io import BytesIO

import pytest
from docx import Document

from app.services.ai.editor_html import draft_to_html
from app.services.export_service import export_service
from tests.test_services.test_export_service import _pdf_page_text

pytestmark = pytest.mark.asyncio

DRAFT = """**Chapter 3: Naming the Decision**

Ray put the **62-page** report on a *shelf*.

## A subheading

- first **thing**
- second

1. one
2. two

#### Deeper

> Quoted line.

[Add: what you charged]"""

TITLE = "Naming the Decision"


async def _export(fmt: str) -> bytes:
    content = draft_to_html(DRAFT, TITLE)
    return await export_service.export_book(
        {"title": "Book", "table_of_contents": {"chapters": [
            {"id": "c1", "title": TITLE, "content": content, "subchapters": []}]}},
        format=fmt,
    )


def _paragraphs(data: bytes) -> list:
    return [(p.style.name, p.text) for p in Document(BytesIO(data)).paragraphs]


async def test_word():
    paragraphs = _paragraphs(await _export("docx"))
    start = paragraphs.index(("Heading 1", f"Chapter 1: {TITLE}"))
    assert paragraphs[start + 1:start + 10] == [
        ("Normal", "Ray put the 62-page report on a shelf."),
        ("Heading 2", "A subheading"),
        ("Normal", "• first thing"),
        ("Normal", "• second"),
        ("Normal", "1. one"),
        ("Normal", "2. two"),
        ("Heading 3", "Deeper"),
        ("Normal", "Quoted line."),
        ("Normal", "[Add: what you charged]"),
    ]


async def test_epub():
    with zipfile.ZipFile(BytesIO(await _export("epub"))) as zf:
        text = "".join(zf.read(n).decode() for n in zf.namelist() if n.endswith("html"))
    assert "<strong>62-page</strong>" in text and "<em>shelf</em>" in text
    assert "<p>• first <strong>thing</strong></p>" in text
    assert "<p>Quoted line.</p>" in text
    assert "Chapter 3" not in text and "**" not in text and "#" not in text


async def test_pdf():
    text = _pdf_page_text(await _export("pdf")).decode("latin-1")
    for mark in ("**", "#", "* first", "> Quoted", "Chapter 3"):
        assert mark not in text
    assert "Quoted line." in text and "Deeper" in text


async def test_markdown():
    text = (await _export("markdown")).decode()
    assert "Ray put the **62-page** report on a _shelf_." in text
    assert "* first **thing**\n* second" in text and "> Quoted line." in text
    assert "Chapter 3" not in text
