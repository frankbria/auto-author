# backend/app/db/questions.py

from typing import List, Optional, Dict, Any, Iterable
from datetime import datetime, timedelta, timezone
from bson import ObjectId
from bson.errors import InvalidId
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
import logging
import math

from .base import get_collection
from app.schemas.book import (
    QuestionCreate,
    QuestionResponseCreate,
    QuestionRating,
    QuestionListResponse,
    QuestionProgressResponse,
)

logger = logging.getLogger(__name__)

# Response-status values the chapter-question list can filter on. A value outside
# this set is ignored rather than treated as "matches nothing" — the endpoint has
# never validated `status`, and an unrecognised value has always fallen through to
# an unfiltered result.
RESPONSE_STATUS_FILTERS = frozenset({"completed", "draft", "not_answered"})

# A response keeps only its newest edit_history entries (#762).
EDIT_HISTORY_LIMIT = 50


def serialize_datetime(obj: Any) -> Any:
    """Convert datetime objects to ISO format strings for JSON serialization."""
    if isinstance(obj, datetime):
        return obj.isoformat()
    elif isinstance(obj, dict):
        return {k: serialize_datetime(v) for k, v in obj.items()}
    elif isinstance(obj, list):
        return [serialize_datetime(item) for item in obj]
    return obj


# (collection, keys, name, unique) for every question-related index.
_QUESTION_INDEXES = [
    # Chapter question queries: get_questions_for_chapter,
    # get_chapter_question_progress, delete_questions_for_chapter.
    ("questions", [("book_id", 1), ("chapter_id", 1), ("user_id", 1)],
     "book_chapter_user_idx", False),
    # User question history (chronological) — analytics, activity tracking.
    ("questions", [("user_id", 1), ("created_at", -1)], "user_created_idx", False),
    # Sorting by order within a chapter.
    ("questions", [("book_id", 1), ("chapter_id", 1), ("order", 1)],
     "chapter_order_idx", False),
    # Response lookups: get_question_response, save_question_response. Unique so
    # the database enforces one response per (question, user) (#242); the saves
    # upsert against it atomically and retry the one race they can lose (#762).
    ("question_responses", [("question_id", 1), ("user_id", 1)],
     "question_user_idx", True),
    ("question_responses", [("user_id", 1), ("created_at", -1)],
     "user_created_idx", False),
    # Rating lookups: save_question_rating. Unique for the same reason.
    ("question_ratings", [("question_id", 1), ("user_id", 1)],
     "question_user_idx", True),
]


async def ensure_question_indexes() -> None:
    """
    Create database indexes for question collections.

    All indexes are created idempotently (safe to run multiple times).
    MongoDB will skip creation if the index already exists.

    Each index gets its own try/except so one failure can't skip the rest (#338)
    — a single wrapper meant a unique-index build failing over pre-existing
    duplicates silently dropped every index after it. Failures are logged, never
    raised: index creation shouldn't block app startup.

    ponytail: if a collection ALREADY holds duplicates, the unique build fails
    here and is logged — an operator must dedupe first (one-time cleanup); until
    then the app runs with the uniqueness guarantee missing.
    """
    logger.info("Creating indexes for question collections...")

    for collection_name, keys, index_name, unique in _QUESTION_INDEXES:
        try:
            collection = await get_collection(collection_name)
            await collection.create_index(
                keys, name=index_name, background=True, unique=unique
            )
            logger.info("Created index: %s.%s", collection_name, index_name)
        except Exception:
            logger.error(
                "Failed to create %sindex %s.%s — %s",
                "UNIQUE " if unique else "",
                collection_name,
                index_name,
                "uniqueness is NOT enforced; dedupe the collection and restart"
                if unique else "queries will still work, just slower",
                exc_info=True,
            )


async def create_question(question_data: QuestionCreate, user_id: str) -> Dict[str, Any]:
    """Create a new question in the database."""
    questions_collection = await get_collection("questions")

    # Convert to dict and add metadata
    question_dict = question_data.model_dump()
    question_dict.update({
        "_id": ObjectId(),
        "user_id": user_id,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
    })

    # Insert the question
    result = await questions_collection.insert_one(question_dict)

    # Return the created question with string ID
    question_dict["id"] = str(result.inserted_id)
    question_dict.pop("_id", None)

    return question_dict


async def create_questions_batch(
    questions_data: List[QuestionCreate],
    user_id: str
) -> List[Dict[str, Any]]:
    """
    Create multiple questions atomically using MongoDB's insert_many.

    Args:
        questions_data: List of QuestionCreate objects to insert
        user_id: User ID for all questions

    Returns:
        List of created question dictionaries with IDs

    Raises:
        Exception: If batch insertion fails, no questions will be saved
    """
    if not questions_data:
        return []

    questions_collection = await get_collection("questions")

    # Prepare all question documents
    now = datetime.now(timezone.utc)
    question_dicts = []

    for question_data in questions_data:
        question_dict = question_data.model_dump()
        question_dict.update({
            "_id": ObjectId(),
            "user_id": user_id,
            "created_at": now,
            "updated_at": now,
        })
        question_dicts.append(question_dict)

    try:
        # Atomic batch insertion - all or nothing
        result = await questions_collection.insert_many(
            question_dicts,
            ordered=True  # Stop on first error, ensures atomicity
        )

        # Convert ObjectIds to strings and prepare return data
        created_questions = []
        for i, inserted_id in enumerate(result.inserted_ids):
            question_dict = question_dicts[i].copy()
            question_dict["id"] = str(inserted_id)
            question_dict.pop("_id", None)
            # Serialize datetime objects to ISO format strings
            question_dict = serialize_datetime(question_dict)
            created_questions.append(question_dict)

        return created_questions

    except Exception as e:
        # Log the error with traceback and re-raise to ensure caller knows operation failed
        logger.exception(f"Failed to insert questions batch: {str(e)}")
        raise Exception(f"Failed to create questions batch: {str(e)}") from e


async def get_recent_question_texts(book_id: str, other_than_chapter: str, limit: int) -> List[str]:
    """The newest questions asked in the book's other chapters, newest first (#1453)."""
    questions = await get_collection("questions")
    found = questions.find(
        {"book_id": book_id, "chapter_id": {"$ne": other_than_chapter}}, {"question_text": 1}
    ).sort([("created_at", -1), ("order", 1)]).limit(limit)
    return [question["question_text"] async for question in found if question.get("question_text")]


async def get_questions_for_chapter(
    book_id: str,
    chapter_id: str,
    user_id: str,
    status: Optional[str] = None,
    category: Optional[str] = None,
    question_type: Optional[str] = None,
    page: int = 1,
    limit: int = 10
) -> QuestionListResponse:
    """Get questions for a specific chapter with optional filtering.

    ``total``/``pages``/``has_more`` describe the **filtered** result set, so a
    client can page a filtered list to completion.
    """
    questions_collection = await get_collection("questions")
    responses_collection = await get_collection("question_responses")

    # Build query
    query = {
        "book_id": book_id,
        "chapter_id": chapter_id,
        "user_id": user_id
    }

    if category:
        query["category"] = category
    if question_type:
        query["question_type"] = question_type

    # A question's response status lives in a separate collection, so `status`
    # cannot be expressed in the query above. Resolve the matching ids FIRST and
    # fold them into the query, so skip/limit/count all operate on the filtered
    # set (#336). Filtering the page afterwards let pagination walk documents
    # that don't match, which made matches on later pages unreachable, returned
    # short (sometimes empty) pages, and left every count field describing a
    # different set. The id list is bounded by the chapter's question count.
    statuses_by_qid: Optional[Dict[str, str]] = None
    if status in RESPONSE_STATUS_FILTERS:
        chapter_qids = [
            str(doc["_id"])
            async for doc in questions_collection.find(query, {"_id": 1})
        ]
        statuses_by_qid = {
            r["question_id"]: r.get("status", "draft")
            async for r in responses_collection.find({
                "question_id": {"$in": chapter_qids},
                "user_id": user_id,
            })
        }
        if status == "not_answered":
            matching = [q for q in chapter_qids if q not in statuses_by_qid]
        else:
            matching = [q for q in chapter_qids if statuses_by_qid.get(q) == status]
        query["_id"] = {"$in": [ObjectId(q) for q in matching]}

    # Calculate pagination
    skip = (page - 1) * limit

    # Get questions with pagination
    cursor = questions_collection.find(query).sort("order", 1).skip(skip).limit(limit)
    questions = await cursor.to_list(length=limit)

    # Get total count
    total = await questions_collection.count_documents(query)

    for question in questions:
        question["id"] = str(question.pop("_id"))

    # Attach response status. A status filter already resolved the map for the
    # whole chapter; otherwise do one batched lookup for the page, keyed by
    # question_id instead of a find_one per question (N+1).
    if statuses_by_qid is None:
        statuses_by_qid = {
            r["question_id"]: r.get("status", "draft")
            async for r in responses_collection.find({
                "question_id": {"$in": [q["id"] for q in questions]},
                "user_id": user_id,
            })
        }

    processed_questions = []
    for question in questions:
        has_response = question["id"] in statuses_by_qid
        question["has_response"] = has_response
        question["response_status"] = (
            statuses_by_qid[question["id"]] if has_response else "not_answered"
        )
        processed_questions.append(question)

    # Calculate total pages
    pages = math.ceil(total / limit) if limit > 0 else 1
    has_more = page < pages

    return QuestionListResponse(
        questions=processed_questions,
        total=total,
        page=page,
        pages=pages,
        has_more=has_more
    )


async def _upsert_one(
    collection,
    key: Dict[str, Any],
    fields: Dict[str, Any],
    push: Optional[Dict[str, Any]] = None,
) -> tuple:
    """Create or update the single document matching ``key`` in one atomic write (#762).

    Replaces read-then-insert, where concurrent first saves all saw "nothing
    there", all inserted, and every loser hit the unique index as a 500. Two
    upserts can still race to insert; the loser's DuplicateKeyError means the
    document now exists, so one retry lands as a plain update. (MongoDB >= 4.2
    already retries a pure-equality filter like ours server-side; this covers
    servers or filters where it does not.)

    Returns ``(document_after_write, is_update)``.
    """
    new_id = ObjectId()
    update = {
        "$set": fields,
        "$setOnInsert": {"_id": new_id, "created_at": datetime.now(timezone.utc)},
    }
    if push:
        update["$push"] = push
    try:
        doc = await collection.find_one_and_update(
            key, update, upsert=True, return_document=ReturnDocument.AFTER
        )
    except DuplicateKeyError:
        doc = await collection.find_one_and_update(
            key, update, upsert=True, return_document=ReturnDocument.AFTER
        )
    return doc, doc["_id"] != new_id


def _edit_history_push(word_count: int) -> Dict[str, Any]:
    """One edit_history entry per save, keeping only the newest EDIT_HISTORY_LIMIT."""
    return {
        "metadata.edit_history": {
            "$each": [{"timestamp": datetime.now(timezone.utc), "word_count": word_count}],
            "$slice": -EDIT_HISTORY_LIMIT,
        }
    }


class AnswerChanged(Exception):
    """A conditional save found the stored answer changed since it was read."""

    def __init__(self, current: Optional[Dict[str, Any]]):
        super().__init__("the stored answer changed")
        self.current = current


def _to_millis(moment: datetime) -> datetime:
    """Mongo keeps milliseconds: an ``updated_at`` returned to a client must be
    the stored one exactly, so a conditional save can match it."""
    return moment.replace(microsecond=moment.microsecond // 1000 * 1000)


async def save_question_response(
    question_id: str,
    response_data: QuestionResponseCreate,
    user_id: str
) -> Dict[str, Any]:
    """Save or update a question response.

    With ``expected_updated_at`` set (mobile slice 04), only if the stored
    answer is still the one the caller read; otherwise ``AnswerChanged``.
    """
    responses_collection = await get_collection("question_responses")

    word_count = len(response_data.response_text.split()) if response_data.response_text else 0
    now = _to_millis(datetime.now(timezone.utc))

    response_dict = response_data.model_dump(exclude={"expected_updated_at"})
    response_dict.update({
        "question_id": question_id,
        "user_id": user_id,
        "word_count": word_count,
        "updated_at": now,
        "last_edited_at": now,
    })
    key = {"question_id": question_id, "user_id": user_id}

    if "expected_updated_at" not in response_data.model_fields_set:
        doc, is_update = await _upsert_one(
            responses_collection, key, response_dict, push=_edit_history_push(word_count),
        )
    elif response_data.expected_updated_at is None:
        # The caller saw no answer: only a first save may land. $setOnInsert
        # writes nothing to an answer that exists, and returns it to refuse with.
        doc = {
            **response_dict,
            "_id": ObjectId(),
            "created_at": now,
            "metadata": {"edit_history": [{"timestamp": now, "word_count": word_count}]},
        }
        try:
            existing = await responses_collection.find_one_and_update(
                key, {"$setOnInsert": doc}, upsert=True, return_document=ReturnDocument.BEFORE,
            )
        except DuplicateKeyError:  # a first save racing this one won
            existing = await responses_collection.find_one(key)
        if existing is not None:
            existing["id"] = str(existing.pop("_id"))
            raise AnswerChanged(existing)
        is_update = False
    else:
        expected = response_data.expected_updated_at
        if expected.tzinfo is not None:
            expected = expected.astimezone(timezone.utc).replace(tzinfo=None)
        expected = _to_millis(expected)
        # The token must move on every conditional save, even two in one
        # millisecond; otherwise a save based on the older answer still matches.
        advanced = max(now.replace(tzinfo=None), expected + timedelta(milliseconds=1))
        response_dict["updated_at"] = response_dict["last_edited_at"] = advanced.replace(tzinfo=timezone.utc)
        doc = await responses_collection.find_one_and_update(
            {**key, "updated_at": expected},
            {"$set": response_dict, "$push": _edit_history_push(word_count)},
            return_document=ReturnDocument.AFTER,
        )
        if doc is None:
            raise AnswerChanged(await get_question_response(question_id, user_id))
        is_update = True

    doc["id"] = str(doc.pop("_id"))
    doc["is_update"] = is_update  # the endpoint pops it for the audit row
    return doc


async def get_chapter_answers(book_id: str, chapter_id: str, user_id: str) -> Dict[str, Any]:
    """A chapter's answered questions in order, read with two queries (#1050)."""
    questions_collection = await get_collection("questions")
    responses_collection = await get_collection("question_responses")

    questions = await questions_collection.find({
        "book_id": book_id, "chapter_id": chapter_id, "user_id": user_id,
    }).sort("order", 1).to_list(length=None)
    by_qid = {
        r["question_id"]: r
        async for r in responses_collection.find({
            "question_id": {"$in": [str(q["_id"]) for q in questions]},
            "user_id": user_id,
        })
    }

    answers = []
    for q in questions:
        r = by_qid.get(str(q["_id"]))
        status = r.get("status", "draft") if r else None
        if status in ("completed", "draft"):
            answers.append({
                "question_id": str(q["_id"]),
                "question": q["question_text"],
                "answer": r.get("response_text", ""),
                "status": status,
            })
    return {
        "responses": answers,
        "total_questions": len(questions),
        "completed_count": sum(a["status"] == "completed" for a in answers),
        "in_progress_count": sum(a["status"] == "draft" for a in answers),
    }


async def get_question_response(question_id: str, user_id: str) -> Optional[Dict[str, Any]]:
    """Get a question response."""
    responses_collection = await get_collection("question_responses")

    response = await responses_collection.find_one({
        "question_id": question_id,
        "user_id": user_id
    })

    if response:
        response["id"] = str(response.pop("_id"))
        return response

    return None


async def save_question_rating(
    question_id: str,
    rating_data: QuestionRating,
    user_id: str
) -> Dict[str, Any]:
    """Save or update a question rating."""
    ratings_collection = await get_collection("question_ratings")

    # created_at is set once, on insert; a re-rate must not overwrite it.
    rating_dict = rating_data.model_dump(exclude={"created_at"})
    rating_dict.update({
        "question_id": question_id,
        "user_id": user_id,
        "updated_at": datetime.now(timezone.utc),
    })

    doc, _ = await _upsert_one(
        ratings_collection,
        {"question_id": question_id, "user_id": user_id},
        rating_dict,
    )
    doc["id"] = str(doc.pop("_id"))
    return doc


async def get_ratings_for_chapter(
    book_id: str,
    chapter_id: str,
    user_id: str
) -> List[Dict[str, Any]]:
    """Return this user's ratings for a chapter's questions, joined with question text.

    Each item is ``{"question_text": str, "rating": int, "feedback": Optional[str]}``.
    Used to feed prior feedback into regeneration prompts. Returns an empty list when
    the chapter has no rated questions.
    """
    questions_collection = await get_collection("questions")
    ratings_collection = await get_collection("question_ratings")

    questions = await questions_collection.find({
        "book_id": book_id,
        "chapter_id": chapter_id,
        "user_id": user_id
    }).to_list(length=None)

    # One batched lookup keyed by question_id instead of a find_one per question (N+1).
    ratings_by_qid = {
        r["question_id"]: r
        async for r in ratings_collection.find({
            "question_id": {"$in": [str(q["_id"]) for q in questions]},
            "user_id": user_id,
        })
    }

    results: List[Dict[str, Any]] = []
    for question in questions:
        rating = ratings_by_qid.get(str(question["_id"]))
        if rating:
            results.append({
                "question_text": question.get("question_text", ""),
                "rating": rating.get("rating"),
                "feedback": rating.get("feedback"),
            })

    return results


async def get_chapter_question_progress(
    book_id: str,
    chapter_id: str,
    user_id: str
) -> QuestionProgressResponse:
    """Get question progress for a chapter."""
    questions_collection = await get_collection("questions")
    responses_collection = await get_collection("question_responses")

    # Get all questions for the chapter
    questions = await questions_collection.find({
        "book_id": book_id,
        "chapter_id": chapter_id,
        "user_id": user_id
    }).to_list(length=None)

    total = len(questions)
    completed = 0
    in_progress = 0

    # One batched lookup keyed by question_id instead of a find_one per question (N+1).
    responses_by_qid = {
        r["question_id"]: r
        async for r in responses_collection.find({
            "question_id": {"$in": [str(q["_id"]) for q in questions]},
            "user_id": user_id,
        })
    }

    # Tally response status for each question
    for question in questions:
        response = responses_by_qid.get(str(question["_id"]))
        if response:
            if response.get("status") == "completed":
                completed += 1
            else:
                in_progress += 1

    # Calculate progress
    progress = float(completed) / total if total > 0 else 0.0

    # Determine status
    if completed == total and total > 0:
        status = "completed"
    elif completed > 0 or in_progress > 0:
        status = "in-progress"
    else:
        status = "not-started"

    return QuestionProgressResponse(
        total=total,
        completed=completed,
        in_progress=in_progress,
        progress=progress,
        status=status
    )


async def count_answers_for_chapters(
    book_id: str,
    chapter_ids: Iterable[str],
    user_id: str,
) -> int:
    """Count the answers ``delete_questions_for_chapters`` would delete (#1430)."""
    questions_collection = await get_collection("questions")
    scope = {"book_id": book_id, "user_id": user_id, "chapter_id": {"$in": list(chapter_ids)}}
    question_ids = [
        str(q["_id"])
        for q in await questions_collection.find(scope, {"_id": 1}).to_list(length=None)
    ]
    if not question_ids:
        return 0
    return await (await get_collection("question_responses")).count_documents(
        {"question_id": {"$in": question_ids}}
    )


async def delete_questions_for_chapters(
    book_id: str,
    chapter_ids: Iterable[str],
    user_id: str,
) -> int:
    """Delete the questions, responses and ratings of chapters removed from the
    TOC (#755), so none of them re-attach to a later chapter with the same id.
    Returns the number of questions deleted."""
    chapter_ids = list(chapter_ids)
    if not chapter_ids:
        return 0
    questions_collection = await get_collection("questions")
    scope = {"book_id": book_id, "user_id": user_id, "chapter_id": {"$in": chapter_ids}}

    question_ids = [
        str(q["_id"])
        for q in await questions_collection.find(scope, {"_id": 1}).to_list(length=None)
    ]
    # Children first, so a failure part-way leaves no answer without its question.
    if question_ids:
        for name in ("question_responses", "question_ratings"):
            await (await get_collection(name)).delete_many(
                {"question_id": {"$in": question_ids}}
            )
    return (await questions_collection.delete_many(scope)).deleted_count


async def count_questions_without_responses(
    book_id: str,
    chapter_id: str,
    user_id: str,
) -> int:
    """Count the chapter's questions that have no saved response.

    This is the number of questions a preserve-responses bulk regeneration will
    replace. Generate-then-swap needs it computed up front (before the new batch
    exists), so it can't be derived from a delete's return value (#234).
    """
    questions_collection = await get_collection("questions")
    responses_collection = await get_collection("question_responses")

    question_ids = [
        str(q["_id"])
        for q in await questions_collection.find(
            {"book_id": book_id, "chapter_id": chapter_id, "user_id": user_id},
            {"_id": 1},
        ).to_list(length=None)
    ]
    if not question_ids:
        return 0

    answered = await responses_collection.distinct(
        "question_id",
        {"question_id": {"$in": question_ids}, "user_id": user_id},
    )
    return len(question_ids) - len(set(answered))


async def delete_questions_for_chapter(
    book_id: str,
    chapter_id: str,
    user_id: str,
    preserve_with_responses: bool = True,
    exclude_ids: Optional[Iterable[str]] = None,
) -> int:
    """Delete questions for a chapter, optionally preserving those with responses.

    ``exclude_ids`` are never deleted — used by generate-then-swap so the newly
    created replacement questions (which have no responses yet) survive the
    delete of the old set (#234).
    """
    questions_collection = await get_collection("questions")
    responses_collection = await get_collection("question_responses")

    exclude = set(exclude_ids or ())

    # Get all questions for the chapter
    questions = await questions_collection.find({
        "book_id": book_id,
        "chapter_id": chapter_id,
        "user_id": user_id
    }).to_list(length=None)

    deleted_count = 0

    for question in questions:
        question_id = str(question["_id"])

        if question_id in exclude:
            continue

        # Check if question has responses
        has_response = await responses_collection.find_one({
            "question_id": question_id,
            "user_id": user_id
        })

        # Delete if no response or not preserving responses
        if not has_response or not preserve_with_responses:
            await questions_collection.delete_one({"_id": question["_id"]})

            # Also delete any responses
            await responses_collection.delete_many({
                "question_id": question_id,
                "user_id": user_id
            })

            deleted_count += 1

    return deleted_count


async def get_question_by_id(question_id: str, user_id: str) -> Optional[Dict[str, Any]]:
    """Get a question by ID."""
    questions_collection = await get_collection("questions")

    try:
        object_id = ObjectId(question_id)
    except Exception:
        return None

    question = await questions_collection.find_one({
        "_id": object_id,
        "user_id": user_id
    })

    if question:
        question["id"] = str(question.pop("_id"))
        return question

    return None


async def replace_question_in_place(
    question_id: str,
    user_id: str,
    expected_regeneration_count: int,
    new_fields: Dict[str, Any]
) -> Optional[Dict[str, Any]]:
    """Atomically replace a question's content in place, guarding on regeneration_count.

    A single ``find_one_and_update`` on the unique ``_id`` is the concurrency guard:
    the compare-and-swap on ``regeneration_count`` means only one of two racing
    regenerations of the same question succeeds (no duplicate slot, no double-count,
    no delete/create window that could lose the question). Keeping the same ``_id``
    also preserves the question's prior rating so feedback isn't orphaned.

    The question's stale response (the answer to the old wording) is cleared on success.
    Returns the updated question dict, or None if no document matched (already
    regenerated concurrently, gone, or not owned).
    """
    questions_collection = await get_collection("questions")
    responses_collection = await get_collection("question_responses")

    try:
        object_id = ObjectId(question_id)
    except Exception:
        return None

    # Legacy questions predate the regeneration_count field; treat absent as 0.
    if expected_regeneration_count == 0:
        query = {
            "_id": object_id,
            "user_id": user_id,
            "$or": [
                {"regeneration_count": 0},
                {"regeneration_count": {"$exists": False}},
            ],
        }
    else:
        query = {
            "_id": object_id,
            "user_id": user_id,
            "regeneration_count": expected_regeneration_count,
        }

    updated = await questions_collection.find_one_and_update(
        query,
        {"$set": {**new_fields, "updated_at": datetime.now(timezone.utc)}},
        return_document=ReturnDocument.AFTER,
    )
    if not updated:
        return None

    # The prior answer no longer applies to the replaced question.
    # ponytail: a response save that races this exact question's regeneration could
    # re-attach a stale answer after this delete. Accepted — the window is a
    # self-inflicted same-question save-vs-regenerate collision, non-corrupting
    # (worst case a mismatched answer the user can re-answer), and a real fix needs
    # either a version guard threaded through the hot save path or a multi-doc
    # transaction (unavailable on standalone Mongo). Tracked as tech debt like the
    # other non-transactional question mutations.
    await responses_collection.delete_many({
        "question_id": question_id,
        "user_id": user_id
    })

    updated["id"] = str(updated.pop("_id"))
    return updated


async def save_question_responses_batch(
    responses: List[Dict[str, Any]],
    user_id: str,
    book_id: str,
    chapter_id: str
) -> Dict[str, Any]:
    """
    Save multiple question responses efficiently using MongoDB bulk write operations.

    Each question_id must reference an existing question owned by user_id in the
    given book/chapter (mirrors the single-response path's membership check);
    unknown or foreign ids are flagged per-item and nothing is written for them.

    A question_id repeated within one batch collapses to a single write carrying
    the last valid item's content, so the stored answer matches what two
    sequential saves would leave behind (#242). The audit trail deliberately does
    not: collapsed items add no extra `edit_history` entry, because the
    intermediate answer was never a persisted state. Every collapsed item reports
    that write's outcome and its shared response_id, so `total` still equals
    `saved` + `failed`.

    Args:
        responses: List of dicts with keys: question_id, response_text, status
        user_id: User ID for ownership
        book_id: Book the responses' questions must belong to
        chapter_id: Chapter the responses' questions must belong to

    Returns:
        Dict with:
            - success: Overall success status
            - total: Total responses provided
            - saved: Number successfully saved
            - failed: Number that failed
            - results: List of per-response results with status and optional error
            - errors: List of error details for failed responses
    """
    responses_collection = await get_collection("question_responses")
    questions_collection = await get_collection("questions")

    # One batch fetch of every referenced question, scoped to owner + book +
    # chapter. Unparseable ids simply never match.
    referenced_ids = []
    for response_item in responses:
        try:
            referenced_ids.append(ObjectId(response_item.get("question_id")))
        except (InvalidId, TypeError):
            continue
    valid_question_ids = set()
    if referenced_ids:
        cursor = questions_collection.find(
            {
                "_id": {"$in": referenced_ids},
                "user_id": user_id,
                "book_id": book_id,
                "chapter_id": chapter_id,
            },
            {"_id": 1},
        )
        valid_question_ids = {str(doc["_id"]) async for doc in cursor}

    total = len(responses)
    results = []
    successful_ops = []
    failed_responses = []
    # Repeated question_id within one batch collapses to a single write (#242):
    # question_id -> the op that will carry it.
    ops_by_question = {}

    # Process each response and prepare bulk operations
    for idx, response_item in enumerate(responses):
        try:
            question_id = response_item.get("question_id")
            response_text = response_item.get("response_text", "")
            response_status = response_item.get("status", "draft")

            if not question_id:
                results.append({
                    "index": idx,
                    "question_id": None,
                    "success": False,
                    "error": "Missing question_id"
                })
                failed_responses.append({
                    "index": idx,
                    "error": "Missing question_id"
                })
                continue

            if not response_text:
                results.append({
                    "index": idx,
                    "question_id": question_id,
                    "success": False,
                    "error": "Missing response_text"
                })
                failed_responses.append({
                    "index": idx,
                    "question_id": question_id,
                    "error": "Missing response_text"
                })
                continue

            if question_id not in valid_question_ids:
                error = "Question not found in this book/chapter"
                results.append({
                    "index": idx,
                    "question_id": question_id,
                    "success": False,
                    "error": error
                })
                failed_responses.append({
                    "index": idx,
                    "question_id": question_id,
                    "error": error
                })
                continue

            # Calculate word count
            word_count = len(response_text.split()) if response_text else 0

            response_dict = {
                "question_id": question_id,
                "user_id": user_id,
                "response_text": response_text,
                "status": response_status,
                "word_count": word_count,
                "updated_at": datetime.now(timezone.utc),
                "last_edited_at": datetime.now(timezone.utc),
            }

            # Same question answered twice in one batch: last write wins, exactly
            # as two sequential saves would end up. Retarget the write already
            # prepared for this question instead of preparing a second one, so the
            # batch writes each question once. Deduping here, after validation,
            # keeps each item's own validation error attributable.
            prior_op = ops_by_question.get(question_id)
            if prior_op is not None:
                prior_op["fields"] = response_dict
                # Both items report this single write's outcome.
                prior_op["indexes"].append(idx)
                continue

            op = {"question_id": question_id, "fields": response_dict, "indexes": [idx]}
            successful_ops.append(op)
            ops_by_question[question_id] = op

        except Exception as e:
            results.append({
                "index": idx,
                "question_id": response_item.get("question_id"),
                "success": False,
                "error": str(e)
            })
            failed_responses.append({
                "index": idx,
                "question_id": response_item.get("question_id"),
                "error": str(e)
            })

    # Execute bulk operations
    saved_count = 0
    for op in successful_ops:
        try:
            doc, is_update = await _upsert_one(
                responses_collection,
                {"question_id": op["question_id"], "user_id": user_id},
                op["fields"],
                push=_edit_history_push(op["fields"]["word_count"]),
            )

            for idx in op["indexes"]:
                results.append({
                    "index": idx,
                    "question_id": op["question_id"],
                    "response_id": str(doc["_id"]),
                    "success": True,
                    "is_update": is_update
                })
                saved_count += 1
        except Exception as e:
            for idx in op["indexes"]:
                results.append({
                    "index": idx,
                    "question_id": op["question_id"],
                    "success": False,
                    "error": f"Database error: {str(e)}"
                })
                failed_responses.append({
                    "index": idx,
                    "question_id": op["question_id"],
                    "error": f"Database error: {str(e)}"
                })

    # Validation failures are appended during prep and writes during execution, so
    # results accumulate out of order; hand them back in request order.
    results.sort(key=lambda r: r["index"])

    return {
        "success": len(failed_responses) == 0,
        "total": total,
        "saved": saved_count,
        "failed": len(failed_responses),
        "results": results,
        "errors": failed_responses if failed_responses else None
    }
