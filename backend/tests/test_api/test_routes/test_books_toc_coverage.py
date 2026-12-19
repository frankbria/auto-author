"""
Integration coverage tests for the TOC endpoints in app/api/endpoints/books.py.

Covers three endpoints and their branches:
  - POST /{book_id}/generate-toc   (happy + body/persisted responses + 404/403/400 + AI errors)
  - GET  /{book_id}/toc            (not-generated + generated + 404/403)
  - PUT  /{book_id}/toc            (happy + validation 400s + 404/403/409)

Real MongoDB runs; only the AI service is patched (it would otherwise call OpenAI).
Run with an isolated DB, e.g.:
  TEST_MONGO_URI=mongodb://localhost:27017/auto-author-test-c3 \
    uv run pytest tests/test_api/test_routes/test_books_toc_coverage.py -q
"""

import pytest
from unittest.mock import patch, AsyncMock
from fastapi import status

from app.services.ai_errors import (
    AIServiceUnavailableError,
    AINetworkError,
    AIRateLimitError,
    AIInvalidRequestError,
    AIServiceError,
)


# A nonexistent but VALID ObjectId (24 hex chars) — exercises the 404 branches
# without tripping invalid-ObjectId handling.
MISSING_BOOK_ID = "507f1f77bcf86cd799439099"

LONG_SUMMARY = (
    "This is a sufficiently long book summary used to exercise the TOC "
    "generation flow end to end across the test suite."
)

MOCK_TOC_RESULT = {
    "toc": {
        "chapters": [
            {
                "id": "ch1",
                "title": "Introduction",
                "level": 1,
                "order": 1,
                "description": "Intro chapter",
            },
            {
                "id": "ch2",
                "title": "Body",
                "level": 1,
                "order": 2,
                "description": "Main chapter",
            },
        ],
        "total_chapters": 2,
        "estimated_pages": 40,
        "structure_notes": "linear",
    },
    "chapters_count": 2,
    "has_subchapters": False,
    "success": True,
}

AI_PATCH_TARGET = (
    "app.services.ai_service.ai_service.generate_toc_from_summary_and_responses"
)


@pytest.fixture(autouse=True)
def _rebind_toc_transactions(reinit_db):
    """Rebind the globals captured by app.db.toc_transactions at import time.

    The PUT /toc handler delegates to update_toc_with_transaction, which uses the
    module-level `_client` / `books_collection` it imported from app.db.base. The
    conftest `reinit_db` fixture creates a fresh client per test and
    rebinds `base.*` plus the DAO modules, but NOT toc_transactions — leaving it
    pointed at a client whose event loop has been closed. Rebind it here so the
    transaction layer uses the same live, per-test client as everything else.
    """
    import app.db.toc_transactions as toctx
    from app.db import base

    toctx._client = base._client
    toctx._db = base._db
    toctx.books_collection = base.books_collection
    yield


async def _create_book(api, title="TOC Coverage Book"):
    resp = await api.post(
        "/api/v1/books/",
        json={
            "title": title,
            "description": "A book for TOC coverage testing.",
            "genre": "Non-fiction",
            "target_audience": "Developers",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def _set_summary(api, book_id, summary=LONG_SUMMARY):
    resp = await api.put(f"/api/v1/books/{book_id}/summary", json={"summary": summary})
    assert resp.status_code == 200, resp.text


async def _set_persisted_responses(api, book_id, responses):
    resp = await api.put(
        f"/api/v1/books/{book_id}/question-responses", json={"responses": responses}
    )
    assert resp.status_code == 200, resp.text


# --------------------------------------------------------------------------- #
# POST /{book_id}/generate-toc
# --------------------------------------------------------------------------- #


class TestGenerateToc:
    @pytest.mark.asyncio
    async def test_happy_path_responses_from_body(self, auth_client_factory):
        """Responses supplied in the request body are used (wizard path)."""
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)

        with patch(AI_PATCH_TARGET, new=AsyncMock(return_value=MOCK_TOC_RESULT)) as m:
            resp = await api.post(
                f"/api/v1/books/{book_id}/generate-toc",
                json={
                    "question_responses": [
                        {"question": "Q1", "answer": "A1"},
                        {"question": "Q2", "answer": "A2"},
                    ]
                },
            )

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["book_id"] == book_id
        assert body["success"] is True
        assert body["chapters_count"] == 2
        assert body["has_subchapters"] is False
        assert body["toc"]["chapters"][0]["title"] == "Introduction"
        assert "generated_at" in body
        # Body responses were passed through to the AI service.
        assert m.called
        assert len(m.call_args[0][1]) == 2

    @pytest.mark.asyncio
    async def test_generation_does_not_persist_or_touch_drafts(
        self, auth_client_factory
    ):
        """generate-toc only proposes a TOC (#753). The stored TOC, its version
        and every chapter draft stay exactly as they were until the user accepts
        and PUT /toc writes."""
        import app.db.base as base
        from bson import ObjectId

        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)
        stored = {
            "chapters": [
                {
                    "id": "mine",
                    "title": "My chapter",
                    "content": "<p>three weeks of writing</p>",
                    "status": "in-progress",
                    "word_count": 4000,
                    "subchapters": [],
                }
            ],
            "version": 5,
        }
        await base.books_collection.update_one(
            {"_id": ObjectId(book_id)}, {"$set": {"table_of_contents": stored}}
        )

        with patch(AI_PATCH_TARGET, new=AsyncMock(return_value=MOCK_TOC_RESULT)):
            resp = await api.post(
                f"/api/v1/books/{book_id}/generate-toc",
                json={"question_responses": [{"question": "Q", "answer": "A"}]},
            )
        assert resp.status_code == 200, resp.text
        assert resp.json()["toc"]["chapters"][0]["title"] == "Introduction"
        assert resp.json()["base_version"] == 5
        assert resp.json()["replaces_drafts"] == 1

        book = await base.books_collection.find_one({"_id": ObjectId(book_id)})
        assert book["table_of_contents"] == stored

    @pytest.mark.asyncio
    async def test_accept_after_concurrent_edit_conflicts(self, auth_client_factory):
        """The version read before the AI call rides back on accept as
        expected_version, so a TOC that changed while the AI ran is a 409, not a
        silent overwrite (#753)."""
        import app.db.base as base
        from bson import ObjectId

        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)
        await base.books_collection.update_one(
            {"_id": ObjectId(book_id)},
            {"$set": {"table_of_contents": {"chapters": [], "version": 5}}},
        )
        with patch(AI_PATCH_TARGET, new=AsyncMock(return_value=MOCK_TOC_RESULT)):
            gen = (
                await api.post(
                    f"/api/v1/books/{book_id}/generate-toc",
                    json={"question_responses": [{"question": "Q", "answer": "A"}]},
                )
            ).json()

        # Someone else saves while the user reviews the proposal.
        other = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={"toc": {"chapters": [{"id": "x", "title": "Other"}]}},
        )
        assert other.status_code == 200, other.text

        accept = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={"toc": {**gen["toc"], "expected_version": gen["base_version"]}},
        )
        assert accept.status_code == 409

    @pytest.mark.asyncio
    async def test_accept_with_current_version_writes(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)
        with patch(AI_PATCH_TARGET, new=AsyncMock(return_value=MOCK_TOC_RESULT)):
            gen = (
                await api.post(
                    f"/api/v1/books/{book_id}/generate-toc",
                    json={"question_responses": [{"question": "Q", "answer": "A"}]},
                )
            ).json()
        accept = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={"toc": {**gen["toc"], "expected_version": gen["base_version"]}},
        )
        assert accept.status_code == 200, accept.text
        assert accept.json()["toc"]["chapters"][0]["title"] == "Introduction"

    @pytest.mark.asyncio
    async def test_happy_path_falls_back_to_persisted_responses(
        self, auth_client_factory
    ):
        """With no body responses, persisted question_responses are used."""
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)
        await _set_persisted_responses(
            api,
            book_id,
            [
                {"question": "Persisted Q1", "answer": "PA1"},
                {"question": "Persisted Q2", "answer": "PA2"},
                {"question": "Persisted Q3", "answer": "PA3"},
            ],
        )

        with patch(AI_PATCH_TARGET, new=AsyncMock(return_value=MOCK_TOC_RESULT)) as m:
            # Empty body -> must fall back to persisted responses.
            resp = await api.post(f"/api/v1/books/{book_id}/generate-toc", json={})

        assert resp.status_code == 200, resp.text
        assert resp.json()["success"] is True
        assert m.called
        assert len(m.call_args[0][1]) == 3  # persisted responses used

        # Generation proposes only; nothing is stored until the user accepts (#753).
        get_resp = await api.get(f"/api/v1/books/{book_id}/toc")
        assert get_resp.status_code == 200
        assert get_resp.json()["status"] == "not_generated"

    @pytest.mark.asyncio
    async def test_book_not_found_returns_404(self, auth_client_factory):
        api = await auth_client_factory()
        resp = await api.post(
            f"/api/v1/books/{MISSING_BOOK_ID}/generate-toc",
            json={"question_responses": [{"question": "Q", "answer": "A"}]},
        )
        assert resp.status_code == 404
        assert resp.json()["detail"] == "Book not found"

    @pytest.mark.asyncio
    async def test_wrong_owner_returns_403(self, auth_client_factory):
        owner = await auth_client_factory()
        book_id = await _create_book(owner)
        await _set_summary(owner, book_id)

        other = await auth_client_factory(
            overrides={"auth_id": "other-user-999", "email": "o@e.com"}
        )
        resp = await other.post(
            f"/api/v1/books/{book_id}/generate-toc",
            json={"question_responses": [{"question": "Q", "answer": "A"}]},
        )
        assert resp.status_code == 403
        assert "Not authorized" in resp.json()["detail"]

    @pytest.mark.asyncio
    async def test_missing_summary_returns_400(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        # No summary set.
        resp = await api.post(
            f"/api/v1/books/{book_id}/generate-toc",
            json={"question_responses": [{"question": "Q", "answer": "A"}]},
        )
        assert resp.status_code == 400
        assert "summary is required" in resp.json()["detail"].lower()

    @pytest.mark.asyncio
    async def test_missing_responses_returns_400(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)
        # Summary present but no responses anywhere.
        resp = await api.post(f"/api/v1/books/{book_id}/generate-toc", json={})
        assert resp.status_code == 400
        assert "question responses are required" in resp.json()["detail"].lower()

    @pytest.mark.asyncio
    async def test_ai_rate_limit_returns_429(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)

        err = AIRateLimitError(retry_after=90, correlation_id="rl-1")
        with patch(AI_PATCH_TARGET, new=AsyncMock(side_effect=err)):
            resp = await api.post(
                f"/api/v1/books/{book_id}/generate-toc",
                json={"question_responses": [{"question": "Q", "answer": "A"}]},
            )
        assert resp.status_code == status.HTTP_429_TOO_MANY_REQUESTS
        detail = resp.json()["detail"]
        assert detail["error_code"] == "AI_RATE_LIMIT"
        assert detail["retry_after"] == 90
        assert detail["correlation_id"] == "rl-1"

    @pytest.mark.asyncio
    async def test_ai_service_unavailable_returns_503(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)

        err = AIServiceUnavailableError(retry_after=45, correlation_id="su-1")
        with patch(AI_PATCH_TARGET, new=AsyncMock(side_effect=err)):
            resp = await api.post(
                f"/api/v1/books/{book_id}/generate-toc",
                json={"question_responses": [{"question": "Q", "answer": "A"}]},
            )
        assert resp.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        detail = resp.json()["detail"]
        assert detail["error_code"] == "AI_SERVICE_UNAVAILABLE"
        assert detail["retry_after"] == 45

    @pytest.mark.asyncio
    async def test_ai_network_error_returns_503(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)

        err = AINetworkError(correlation_id="net-1")
        with patch(AI_PATCH_TARGET, new=AsyncMock(side_effect=err)):
            resp = await api.post(
                f"/api/v1/books/{book_id}/generate-toc",
                json={"question_responses": [{"question": "Q", "answer": "A"}]},
            )
        assert resp.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        detail = resp.json()["detail"]
        assert detail["error_code"] == "AI_NETWORK_ERROR"
        assert detail["retryable"] is True

    @pytest.mark.asyncio
    async def test_ai_invalid_request_returns_400(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)

        err = AIInvalidRequestError(message="bad params", correlation_id="inv-1")
        with patch(AI_PATCH_TARGET, new=AsyncMock(side_effect=err)):
            resp = await api.post(
                f"/api/v1/books/{book_id}/generate-toc",
                json={"question_responses": [{"question": "Q", "answer": "A"}]},
            )
        assert resp.status_code == status.HTTP_400_BAD_REQUEST
        detail = resp.json()["detail"]
        assert detail["error_code"] == "AI_INVALID_REQUEST"

    @pytest.mark.asyncio
    async def test_generic_ai_service_error_returns_500(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)

        err = AIServiceError(
            message="boom",
            error_code="AI_UNEXPECTED_ERROR",
            retryable=True,
            correlation_id="gen-1",
        )
        with patch(AI_PATCH_TARGET, new=AsyncMock(side_effect=err)):
            resp = await api.post(
                f"/api/v1/books/{book_id}/generate-toc",
                json={"question_responses": [{"question": "Q", "answer": "A"}]},
            )
        assert resp.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
        detail = resp.json()["detail"]
        assert detail["error_code"] == "AI_UNEXPECTED_ERROR"
        assert detail["retryable"] is True

    @pytest.mark.asyncio
    async def test_unexpected_exception_returns_500(self, auth_client_factory):
        """A non-AI exception from the AI call hits the catch-all branch."""
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)

        with patch(AI_PATCH_TARGET, new=AsyncMock(side_effect=RuntimeError("kaboom"))):
            resp = await api.post(
                f"/api/v1/books/{book_id}/generate-toc",
                json={"question_responses": [{"question": "Q", "answer": "A"}]},
            )
        assert resp.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
        assert resp.json()["detail"] == "Unexpected error generating TOC"


# --------------------------------------------------------------------------- #
# GET /{book_id}/toc
# --------------------------------------------------------------------------- #


class TestGetToc:
    @pytest.mark.asyncio
    async def test_not_generated_returns_empty_structure(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)

        resp = await api.get(f"/api/v1/books/{book_id}/toc")
        assert resp.status_code == 200
        body = resp.json()
        assert body["book_id"] == book_id
        assert body["status"] == "not_generated"
        # The version a first save expects: a TOC with no version counts as 1 (#871).
        assert body["version"] == 1
        assert body["generated_at"] is None
        assert body["updated_at"] is None
        assert body["toc"]["chapters"] == []
        assert body["toc"]["total_chapters"] == 0

    @pytest.mark.asyncio
    async def test_returns_generated_toc(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)

        with patch(AI_PATCH_TARGET, new=AsyncMock(return_value=MOCK_TOC_RESULT)):
            gen = await api.post(
                f"/api/v1/books/{book_id}/generate-toc",
                json={"question_responses": [{"question": "Q", "answer": "A"}]},
            )
            assert gen.status_code == 200

        # Accepting is PUT /toc (#753); GET then reports what was stored.
        accept = await api.put(
            f"/api/v1/books/{book_id}/toc", json={"toc": gen.json()["toc"]}
        )
        assert accept.status_code == 200, accept.text

        resp = await api.get(f"/api/v1/books/{book_id}/toc")
        assert resp.status_code == 200
        body = resp.json()
        assert body["book_id"] == book_id
        assert body["status"] == "edited"
        assert len(body["toc"]["chapters"]) == 2
        assert body["toc"]["total_chapters"] == 2
        assert body["toc"]["estimated_pages"] == 40

    @pytest.mark.asyncio
    async def test_book_not_found_returns_404(self, auth_client_factory):
        api = await auth_client_factory()
        resp = await api.get(f"/api/v1/books/{MISSING_BOOK_ID}/toc")
        assert resp.status_code == 404
        assert resp.json()["detail"] == "Book not found"

    @pytest.mark.asyncio
    async def test_wrong_owner_returns_403(self, auth_client_factory):
        owner = await auth_client_factory()
        book_id = await _create_book(owner)

        other = await auth_client_factory(
            overrides={"auth_id": "other-user-999", "email": "o@e.com"}
        )
        resp = await other.get(f"/api/v1/books/{book_id}/toc")
        assert resp.status_code == 403
        assert "Not authorized" in resp.json()["detail"]


# --------------------------------------------------------------------------- #
# PUT /{book_id}/toc
# --------------------------------------------------------------------------- #


class TestUpdateToc:
    @pytest.mark.asyncio
    async def test_happy_path_saves_and_increments_version(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)

        toc = {
            "chapters": [
                {"title": "Chapter One", "order": 1},
                {"title": "Chapter Two", "order": 2},
            ],
            "total_chapters": 2,
        }
        resp = await api.put(f"/api/v1/books/{book_id}/toc", json={"toc": toc})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["book_id"] == book_id
        assert body["success"] is True
        assert body["chapters_count"] == 2
        # Fresh book starts at version 1, edit increments to 2.
        assert body["version"] == 2
        assert "updated_at" in body

        # Persisted as an edit.
        get_resp = await api.get(f"/api/v1/books/{book_id}/toc")
        assert get_resp.json()["status"] == "edited"

    @pytest.mark.asyncio
    async def test_unwrapped_payload_is_rejected_and_preserves_toc(
        self, auth_client_factory
    ):
        """A flat body (no ``toc`` wrapper) must 400, not silently wipe the TOC.

        Regression for #492: ``data.get("toc", {})`` defaulted the missing key to
        an empty dict, and the whole ``table_of_contents`` is overwritten with
        what that resolves to — so a wrong-shaped body destroyed real chapters
        and returned 200.
        """
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={"toc": {"chapters": [{"title": "Keep Me"}]}},
        )

        resp = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={"chapters": [{"title": "Flat"}], "total_chapters": 1},
        )
        assert resp.status_code == 400
        assert "toc" in resp.json()["detail"]

        # The existing TOC survived.
        get_resp = await api.get(f"/api/v1/books/{book_id}/toc")
        assert [c["title"] for c in get_resp.json()["toc"]["chapters"]] == ["Keep Me"]

    @pytest.mark.asyncio
    async def test_toc_without_chapters_key_is_rejected(self, auth_client_factory):
        """``chapters`` absent is a malformed body, not "save an empty TOC"."""
        api = await auth_client_factory()
        book_id = await _create_book(api)
        resp = await api.put(
            f"/api/v1/books/{book_id}/toc", json={"toc": {"total_chapters": 5}}
        )
        assert resp.status_code == 400
        assert "chapters" in resp.json()["detail"]

    @pytest.mark.asyncio
    async def test_explicit_empty_chapters_still_saves(self, auth_client_factory):
        """Clearing a TOC on purpose stays possible — the keys just must be there."""
        api = await auth_client_factory()
        book_id = await _create_book(api)
        resp = await api.put(
            f"/api/v1/books/{book_id}/toc", json={"toc": {"chapters": []}}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["chapters_count"] == 0

    @pytest.mark.asyncio
    async def test_toc_not_an_object_returns_400(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        resp = await api.put(
            f"/api/v1/books/{book_id}/toc", json={"toc": ["not", "a", "dict"]}
        )
        assert resp.status_code == 400
        assert "must be provided as an object" in resp.json()["detail"]

    @pytest.mark.asyncio
    async def test_chapters_not_a_list_returns_400(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        resp = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={"toc": {"chapters": {"not": "a list"}}},
        )
        assert resp.status_code == 400
        assert "Chapters must be provided as a list" in resp.json()["detail"]

    @pytest.mark.asyncio
    async def test_chapter_not_an_object_returns_400(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        resp = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={"toc": {"chapters": ["just a string"]}},
        )
        assert resp.status_code == 400
        assert "must be an object" in resp.json()["detail"]

    @pytest.mark.asyncio
    @pytest.mark.parametrize("subchapters", [None, {"not": "a list"}, ["just a string"]])
    async def test_malformed_subchapters_returns_400(self, auth_client_factory, subchapters):
        """A non-list or non-object subchapter would 500 in the TOC walk and,
        if stored, crash every reader that iterates subchapters (#749)."""
        api = await auth_client_factory()
        book_id = await _create_book(api)
        resp = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={"toc": {"chapters": [{"title": "Ch", "subchapters": subchapters}]}},
        )
        assert resp.status_code == 400
        assert "subchapters" in resp.json()["detail"]

    @pytest.mark.asyncio
    async def test_chapter_missing_title_returns_400(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        resp = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={"toc": {"chapters": [{"order": 1}]}},
        )
        assert resp.status_code == 400
        assert "must have a title" in resp.json()["detail"]

    @pytest.mark.asyncio
    async def test_book_not_found_returns_404(self, auth_client_factory):
        api = await auth_client_factory()
        resp = await api.put(
            f"/api/v1/books/{MISSING_BOOK_ID}/toc",
            json={"toc": {"chapters": [{"title": "Ch 1"}]}},
        )
        assert resp.status_code == 404
        assert resp.json()["detail"] == "Book not found"

    @pytest.mark.asyncio
    async def test_wrong_owner_returns_403(self, auth_client_factory):
        owner = await auth_client_factory()
        book_id = await _create_book(owner)

        other = await auth_client_factory(
            overrides={"auth_id": "other-user-999", "email": "o@e.com"}
        )
        resp = await other.put(
            f"/api/v1/books/{book_id}/toc",
            json={"toc": {"chapters": [{"title": "Ch 1"}]}},
        )
        assert resp.status_code == 403
        assert "Not authorized" in resp.json()["detail"]

    @pytest.mark.asyncio
    async def test_version_conflict_returns_409(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        # Fresh book has current version 1; expected_version=99 forces a conflict.
        resp = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={
                "toc": {
                    "chapters": [{"title": "Ch 1"}],
                    "expected_version": 99,
                }
            },
        )
        assert resp.status_code == 409
        assert "modified by another user" in resp.json()["detail"]

    @pytest.mark.asyncio
    async def test_invalid_book_id_returns_400(self, auth_client_factory):
        """A malformed book id raises ValueError -> generic 400 branch."""
        api = await auth_client_factory()
        resp = await api.put(
            "/api/v1/books/not-an-objectid/toc",
            json={"toc": {"chapters": [{"title": "Ch 1"}]}},
        )
        assert resp.status_code == 400
        assert "Invalid book ID format" in resp.json()["detail"]

    # ----------------------------------------------------------------------- #
    # #496: partial updates must not silently drop stored metadata
    # ----------------------------------------------------------------------- #

    @pytest.mark.asyncio
    async def test_partial_update_preserves_omitted_metadata(
        self, auth_client_factory
    ):
        """Omitting a metadata key must merge, not erase (#496).

        ``_update_toc_internal`` built the new document as ``{**toc_data, ...}``,
        so anything the caller left out was dropped rather than carried over.
        A body of ``{"toc": {"chapters": [...]}}`` is valid and is exactly what
        the E2E helpers send, and it silently cleared ``total_chapters``,
        ``estimated_pages`` and ``structure_notes``. ``GET /toc`` then defaulted
        ``total_chapters`` to 0 while returning real chapters — an internally
        inconsistent response.

        Same root pattern as #492: a missing key resolving to a destructive
        default, here on the metadata rather than on ``chapters``.
        """
        api = await auth_client_factory()
        book_id = await _create_book(api)

        # A full save, the way the shipped client sends it.
        full = {
            "chapters": [
                {"title": "Chapter One", "order": 1},
                {"title": "Chapter Two", "order": 2},
            ],
            "total_chapters": 2,
            "estimated_pages": 180,
            "structure_notes": "Two-act structure.",
        }
        resp = await api.put(f"/api/v1/books/{book_id}/toc", json={"toc": full})
        assert resp.status_code == 200, resp.text

        # A partial save that omits every metadata field.
        partial = {
            "chapters": [
                {"title": "Chapter One", "order": 1},
                {"title": "Chapter Two", "order": 2},
                {"title": "Chapter Three", "order": 3},
            ]
        }
        resp = await api.put(f"/api/v1/books/{book_id}/toc", json={"toc": partial})
        assert resp.status_code == 200, resp.text

        stored = (await api.get(f"/api/v1/books/{book_id}/toc")).json()["toc"]
        assert [c["title"] for c in stored["chapters"]] == [
            "Chapter One",
            "Chapter Two",
            "Chapter Three",
        ]
        # Carried over from the full save rather than erased.
        assert stored["estimated_pages"] == 180
        assert stored["structure_notes"] == "Two-act structure."

    @pytest.mark.asyncio
    async def test_total_chapters_is_derived_not_trusted(self, auth_client_factory):
        """``total_chapters`` comes from the chapter list, not from the client (#496).

        Every other producer in the codebase already computes it that way
        (``ai_service``, ``export_service``, the flat-structure chapter list, and
        the frontend's own edit-TOC page), so trusting a client-supplied value
        only created a way for the two to disagree.
        """
        api = await auth_client_factory()
        book_id = await _create_book(api)

        resp = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={
                "toc": {
                    "chapters": [
                        {"title": "Only Chapter", "order": 1},
                        {"title": "Second Chapter", "order": 2},
                    ],
                    # Deliberately wrong.
                    "total_chapters": 99,
                }
            },
        )
        assert resp.status_code == 200, resp.text

        stored = (await api.get(f"/api/v1/books/{book_id}/toc")).json()["toc"]
        assert stored["total_chapters"] == 2

    @pytest.mark.asyncio
    async def test_put_response_agrees_with_subsequent_get(self, auth_client_factory):
        """The PUT response must describe what was stored, not echo the request.

        The handler returned ``"toc": toc_data`` — the client's own body — so a
        partial update answered 200 with the partial object while the database
        held the merged one. A client trusting the response then disagreed with
        its next GET. Found while fixing #496; same inconsistency, one layer up.
        """
        api = await auth_client_factory()
        book_id = await _create_book(api)

        await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={
                "toc": {
                    "chapters": [{"title": "Ch 1", "order": 1}],
                    "estimated_pages": 42,
                    "structure_notes": "Keep me.",
                }
            },
        )

        put_body = (
            await api.put(
                f"/api/v1/books/{book_id}/toc",
                json={"toc": {"chapters": [{"title": "Ch 1", "order": 1}]}},
            )
        ).json()
        get_body = (await api.get(f"/api/v1/books/{book_id}/toc")).json()

        for field in ("total_chapters", "estimated_pages", "structure_notes"):
            assert put_body["toc"][field] == get_body["toc"][field], field


class TestWhatAcceptingAnOutlineReplaces:
    """The proposal says what accepting it deletes: every chapter, with its
    writing and its interview answers (#1430)."""

    async def _generate(self, api, book_id):
        with patch(AI_PATCH_TARGET, new=AsyncMock(return_value=MOCK_TOC_RESULT)):
            resp = await api.post(
                f"/api/v1/books/{book_id}/generate-toc",
                json={"question_responses": [{"question": "Q", "answer": "A"}]},
            )
        assert resp.status_code == 200, resp.text
        return resp.json()

    async def _book_with_answers(self, api):
        """Two chapters added by hand, one nested, with no text; three answers."""
        import app.db.base as base
        from bson import ObjectId

        book_id = await _create_book(api)
        await _set_summary(api, book_id)
        saved = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={"toc": {"chapters": [
                {"title": "Mine", "subchapters": [{"title": "Nested"}]}
            ]}},
        )
        assert saved.status_code == 200, saved.text
        chapter = saved.json()["toc"]["chapters"][0]
        owner = (await base.books_collection.find_one({"_id": ObjectId(book_id)}))["owner_id"]
        questions = await base.get_collection("questions")
        responses = await base.get_collection("question_responses")
        answered = [(chapter["id"], owner), (chapter["id"], owner),
                    (chapter["subchapters"][0]["id"], owner)]
        # Not this writer's, and not a chapter of this outline: neither is counted.
        for chapter_id, user in [*answered, (chapter["id"], "someone-else"), ("gone", owner)]:
            question = await questions.insert_one(
                {"book_id": book_id, "chapter_id": chapter_id, "user_id": user, "question_text": "Why?"}
            )
            await responses.insert_one(
                {"question_id": str(question.inserted_id), "user_id": user,
                 "response_text": "Because.", "status": "draft"}
            )
        # A question nobody answered is not an answer.
        await questions.insert_one(
            {"book_id": book_id, "chapter_id": chapter["id"], "user_id": owner, "question_text": "And?"}
        )
        return book_id, owner, responses

    @pytest.mark.asyncio
    async def test_counts_the_chapters_and_answers_that_accepting_deletes(self, auth_client_factory):
        api = await auth_client_factory()
        book_id, owner, responses = await self._book_with_answers(api)

        proposal = await self._generate(api, book_id)

        assert proposal["replaces_chapters"] == 2
        assert proposal["replaces_drafts"] == 0
        assert proposal["replaces_answers"] == 3

        # The number is what accepting really deletes.
        before = await responses.count_documents({"user_id": owner})
        accepted = await api.put(
            f"/api/v1/books/{book_id}/toc",
            json={"toc": {**proposal["toc"], "expected_version": proposal["base_version"]}},
        )
        assert accepted.status_code == 200, accepted.text
        assert before - await responses.count_documents({"user_id": owner}) == 3

    @pytest.mark.asyncio
    async def test_a_book_without_chapters_replaces_nothing(self, auth_client_factory):
        api = await auth_client_factory()
        book_id = await _create_book(api)
        await _set_summary(api, book_id)

        proposal = await self._generate(api, book_id)

        assert [proposal[f"replaces_{what}"] for what in ("chapters", "drafts", "answers")] == [0, 0, 0]

    @pytest.mark.asyncio
    async def test_answers_that_cannot_be_counted_do_not_lose_the_outline(self, auth_client_factory):
        """The user has spent an AI request on it, so it comes back all the same."""
        api = await auth_client_factory()
        book_id, _, _ = await self._book_with_answers(api)

        with patch(
            "app.api.endpoints.book_toc.count_answers_for_chapters",
            new=AsyncMock(side_effect=RuntimeError("database went away")),
        ):
            proposal = await self._generate(api, book_id)

        assert proposal["replaces_answers"] is None
        assert proposal["replaces_chapters"] == 2

    @pytest.mark.asyncio
    async def test_a_chapter_raised_from_a_third_level_keeps_its_text_and_answers(self, auth_client_factory):
        """The outline page shows a stored third level as subchapters and saves it
        so: the same chapters by id, so nothing of theirs is deleted."""
        import app.db.base as base
        from bson import ObjectId

        api = await auth_client_factory()
        book_id = await _create_book(api)
        _id = {"_id": ObjectId(book_id)}
        deep = {"id": "deep", "title": "Deep", "content": "<p>Kept.</p>", "subchapters": []}
        await base.books_collection.update_one(_id, {"$set": {"table_of_contents": {
            "version": 1,
            "chapters": [{"id": "a", "title": "A", "subchapters": [
                {"id": "a1", "title": "A1", "subchapters": [deep]}]}],
        }}})
        owner = (await base.books_collection.find_one(_id))["owner_id"]
        question = await (await base.get_collection("questions")).insert_one(
            {"book_id": book_id, "chapter_id": "deep", "user_id": owner, "question_text": "Why?"}
        )
        responses = await base.get_collection("question_responses")
        await responses.insert_one({"question_id": str(question.inserted_id), "user_id": owner, "response_text": "So."})

        saved = await api.put(f"/api/v1/books/{book_id}/toc", json={"toc": {"chapters": [
            {"id": "a", "title": "A", "subchapters": [{"id": "a1", "title": "A1"}, {"id": "deep", "title": "Deep"}]}
        ], "expected_version": 1}})
        assert saved.status_code == 200, saved.text

        raised = (await base.books_collection.find_one(_id))["table_of_contents"]["chapters"][0]["subchapters"][1]
        assert (raised["id"], raised["content"]) == ("deep", "<p>Kept.</p>")
        assert await responses.count_documents({"question_id": str(question.inserted_id)}) == 1
