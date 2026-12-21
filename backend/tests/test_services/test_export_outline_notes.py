"""An outline's notes about its chapters are not printed in the book (#1454)."""

import zipfile
from io import BytesIO

import pytest
from docx import Document

from app.services.export_service import export_service
from tests.test_services.test_export_service import _PDF_STREAM, _pdf_page_text

BOOK = {
    "title": "The Decision Brief",
    "description": "Written by the author.",
    "table_of_contents": {"chapters": [{
        "id": "c1", "title": "Naming It", "description": "Outline note one.", "content": "<p>Chapter text.</p>",
        "subchapters": [{
            "id": "s1", "title": "The Owner", "description": "Outline note two.", "content": "<p>Section text.</p>",
        }],
    }]},
}


def _text(data: bytes, fmt: str) -> str:
    if fmt == "docx":
        return "\n".join(p.text for p in Document(BytesIO(data)).paragraphs)
    if fmt == "epub":
        with zipfile.ZipFile(BytesIO(data)) as book:
            return "".join(book.read(n).decode() for n in book.namelist() if n.endswith("html"))
    if fmt == "pdf":
        assert _PDF_STREAM.search(data)
        return _pdf_page_text(data).decode("latin-1")
    return data.decode()


@pytest.mark.asyncio
@pytest.mark.parametrize("fmt", ["pdf", "docx", "epub", "markdown"])
async def test_chapter_notes_are_left_out_and_the_books_description_stays(fmt):
    text = _text(await export_service.export_book(BOOK, format=fmt), fmt)
    assert "Outline note" not in text
    for written in ("Written by the author.", "Naming It", "Chapter text.", "The Owner", "Section text."):
        assert written in text
