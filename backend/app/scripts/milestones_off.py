#!/usr/bin/env python3
"""
Switch progress milestones off for one account (issue #1438)
============================================================

For someone who objects to them. Deletes the dates the account has and records
none from then on. The sign-up report leaves the account out. The steps around
it are in docs/PRIVACY-REQUESTS.md.

Run it inside the backend container, with the account's email address::

    python -m app.scripts.milestones_off ada@example.com

It stores one yes on the account, ``milestones_off``, which goes when the account
is deleted. Running it twice does no harm.

Exit codes: ``0`` switched off, ``1`` no account has that address, ``2``
connection or configuration error.
"""

import argparse
import asyncio
import logging
import os
import sys

from pymongo import AsyncMongoClient
from pymongo.collation import Collation

from app.db.milestones import OFF
from app.scripts._connection import ConnectionConfigError, client_kwargs, resolve_connection

logger = logging.getLogger(__name__)


async def switch_off(db, email: str) -> bool:
    """Switch milestones off for ``email``, in any case, and whether an account
    has it. One write: a step recorded at the same moment either lands before it
    and is deleted, or after it and is refused (``write_milestone``)."""
    result = await db["users"].update_many(
        {"email": email.strip()},
        {"$set": {OFF: True}, "$unset": {"milestones": ""}},
        collation=Collation("en", strength=2),
    )
    return result.matched_count > 0


async def _main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Switch progress milestones off for one account (#1438).")
    parser.add_argument("email", help="the account's email address")
    parser.add_argument("--mongodb-uri", help="MongoDB connection string (default: $MONGODB_URI, else $DATABASE_URL)")
    parser.add_argument("--database", help="database name (default: $DATABASE_NAME)")
    args = parser.parse_args(argv)

    try:
        uri, database = resolve_connection(args.mongodb_uri, args.database, os.environ)
    except ConnectionConfigError as exc:
        logger.error("%s", exc)
        return 2
    client = AsyncMongoClient(uri, **client_kwargs(uri))
    try:
        found = await switch_off(client[database], args.email)
    except Exception as exc:  # noqa: BLE001 - operator-facing CLI
        logger.error("NOT switched off: %s", exc)
        return 2
    finally:
        await client.close()
    if not found:
        print("No account has that address. Nothing was changed.")
        return 1
    print("Progress milestones are off for this account, and the dates it had are deleted.")
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
    sys.exit(asyncio.run(_main()))
