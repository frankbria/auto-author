"""The dashboard's numbers come from the book's real chapters (#1409).

The list returned ``toc_items``, which nothing has written since chapters moved
to ``table_of_contents``: every card said "Ready to start writing!" and the
delete dialog counted 0 chapters and 0 words, however much was written.
"""

import pytest
from bson import ObjectId

from app.db import base
from tests.test_api.test_routes.test_books_crud_coverage import _create_book

pytestmark = pytest.mark.asyncio


async def _with_toc(api, test_book, toc):
    book_id = await _create_book(api, test_book)
    await base.books_collection.update_one(
        {"_id": ObjectId(book_id)}, {"$set": {"table_of_contents": toc}}
    )
    return book_id


async def _items(api, book_id):
    response = await api.get("/api/v1/books/")
    assert response.status_code == 200, response.text
    [book] = [b for b in response.json() if b["id"] == book_id]
    assert "content" not in response.text.replace("content_id", "")
    return book["toc_items"]


async def test_the_list_counts_chapters_and_subchapters(auth_client_factory, test_book):
    api = await auth_client_factory()
    book_id = await _with_toc(api, test_book, {"chapters": [
        {"id": "ch1", "title": "One", "level": 1, "order": 1, "status": "in-progress", "word_count": 120,
         "subchapters": [{"id": "s1", "title": "Part", "level": 2, "order": 1, "word_count": 30}]},
        {"id": "ch2", "title": "Two", "level": 1, "order": 2, "subchapters": []},
    ]})

    items = await _items(api, book_id)

    assert [(i["id"], i["word_count"], i["status"]) for i in items] == [
        ("ch1", 120, "in-progress"), ("s1", 30, "draft"), ("ch2", 0, "draft"),
    ]


async def test_saved_writing_reaches_the_list(auth_client_factory, test_book):
    api = await auth_client_factory()
    book_id = await _with_toc(api, test_book, {"chapters": [
        {"id": "ch1", "title": "One", "level": 1, "order": 1, "subchapters": []},
    ]})

    saved = await api.patch(
        f"/api/v1/books/{book_id}/chapters/ch1/content",
        json={"content": "<p>five words are saved here</p>", "auto_update_metadata": True},
    )

    assert saved.status_code == 200, saved.text
    [item] = await _items(api, book_id)
    assert item["word_count"] == 5


@pytest.mark.parametrize("toc", [
    None,
    {},
    {"chapters": None},
    {"chapters": [{"id": None, "title": None, "status": "unheard-of", "word_count": None, "subchapters": None}]},
    {"chapters": [{"id": "ch1", "title": "One", "status": ["draft"], "word_count": "many", "subchapters": "none"}]},
    {"chapters": ["not a chapter"]},
    "not a table of contents",
], ids=["no contents", "empty", "null chapters", "nulls in a chapter", "wrong types in a chapter",
        "chapter not an object", "contents not an object"])
async def test_a_damaged_contents_never_hides_the_library(auth_client_factory, test_book, toc):
    api = await auth_client_factory()
    book_id = await _with_toc(api, test_book, toc)

    items = await _items(api, book_id)

    assert all(i["word_count"] == 0 and i["status"] == "draft" for i in items)


async def test_a_save_says_what_the_chapter_now_counts(auth_client_factory, test_book):
    """So the open page can update Book Stats without asking again."""
    api = await auth_client_factory()
    book_id = await _with_toc(api, test_book, {"chapters": [
        {"id": "ch1", "title": "One", "level": 1, "order": 1, "status": "draft", "subchapters": []},
    ]})
    url = f"/api/v1/books/{book_id}/chapters/ch1/content"

    long = (await api.patch(url, json={"content": "word " * 150, "auto_update_metadata": True})).json()
    plain = (await api.patch(url, json={"content": "word", "auto_update_metadata": False})).json()

    assert long["word_count"] == 150
    assert long["status"] == "in-progress"
    assert long["estimated_reading_time"] == 1
    assert "word_count" not in plain
