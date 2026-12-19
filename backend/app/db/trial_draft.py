"""Which chapters a free trial may draft, and who is holding them (#1413).

Two fields on the user:

- ``trial_draft_chapters``: the chapters, as ``book_id:chapter_id``.
- ``trial_draft_holds``: one ``{chapter, id}`` for each draft request that used
  a chapter. A request refused by an outage on our side takes its own hold back,
  and the chapter is released with the last one.

What counts is how the request ended. One that timed out and was then refused on
its retry takes its hold back, because the user got no draft, though its
generation stays charged. Every other ending leaves the hold where it is: a
draft delivered, a last attempt that timed out, a process that died. So a
chapter is released only when no request for it delivered a draft. Chapters recorded before holds existed have none, and are
never released.
"""

from typing import Optional
from uuid import uuid4

from app.db import base
from app.db.user import user_key

_CHAPTERS = {"$ifNull": ["$trial_draft_chapters", []]}
_HOLDS = {"$ifNull": ["$trial_draft_holds", []]}
_HELD_CHAPTERS = {"$ifNull": ["$trial_draft_holds.chapter", []]}


async def claim_chapter(auth_id: str, chapter: str, cap: int) -> Optional[str]:
    """Record a draft request for ``chapter``; return its hold, or None when the
    trial's ``cap`` chapters are others.

    The check and both records are one atomic update, so two concurrent drafts
    can't both claim the last slot, and a release can't come between them.
    """
    hold = uuid4().hex
    # $literal: a chapter id is data, never a field path or an operator.
    recorded = {"$in": [{"$literal": chapter}, _CHAPTERS]}
    recorded_before_holds = {
        "$and": [recorded, {"$not": [{"$in": [{"$literal": chapter}, _HELD_CHAPTERS]}]}]
    }
    result = await base.users_collection.update_one(
        {
            **user_key(auth_id),
            "$or": [
                {"trial_draft_chapters": chapter},  # already this account's chapter
                {f"trial_draft_chapters.{cap - 1}": {"$exists": False}},  # a slot left
            ],
        },
        [
            {
                "$set": {
                    "trial_draft_chapters": {
                        "$cond": [
                            recorded,
                            _CHAPTERS,
                            {"$concatArrays": [_CHAPTERS, [{"$literal": chapter}]]},
                        ]
                    },
                    "trial_draft_holds": {
                        "$cond": [
                            recorded_before_holds,
                            _HOLDS,
                            {
                                "$concatArrays": [
                                    _HOLDS,
                                    [{"chapter": {"$literal": chapter}, "id": hold}],
                                ]
                            },
                        ]
                    },
                }
            }
        ],
    )
    return hold if result.matched_count else None


async def release_chapter(auth_id: str, chapter: str, hold: str) -> None:
    """Take back ``hold``, and the chapter with it if that was the last one.

    Does nothing for a hold that is not there, so it can't release twice.
    """
    await base.users_collection.update_one(
        {**user_key(auth_id), "trial_draft_holds.id": hold},
        [
            {
                "$set": {
                    "trial_draft_holds": {
                        "$filter": {"input": _HOLDS, "cond": {"$ne": ["$$this.id", hold]}}
                    }
                }
            },
            {
                "$set": {
                    "trial_draft_chapters": {
                        "$cond": [
                            {"$in": [{"$literal": chapter}, _HELD_CHAPTERS]},
                            _CHAPTERS,
                            {
                                "$filter": {
                                    "input": _CHAPTERS,
                                    "cond": {"$ne": ["$$this", {"$literal": chapter}]},
                                }
                            },
                        ]
                    }
                }
            },
        ],
    )
