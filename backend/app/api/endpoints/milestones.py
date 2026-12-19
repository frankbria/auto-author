"""The progress milestone only the page can see (#1385)."""

from typing import Dict, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.api.dependencies import get_rate_limiter
from app.core.security import get_current_user_from_session
from app.db.milestones import note_milestone

router = APIRouter()


class MilestoneReport(BaseModel):
    # An AI draft with text in it appeared on the screen.
    step: Literal["preview"]


@router.post("/me/milestones", status_code=204)
async def report_milestone(
    report: MilestoneReport,
    current_user: Dict = Depends(get_current_user_from_session),
    rate_limit_info: Dict = Depends(get_rate_limiter(limit=60, window=60)),
) -> None:
    """Note a step of the caller's own. Answers the same whether or not it is
    recorded: most are repeats, or come after the first 30 days."""
    note_milestone(current_user["auth_id"], report.step)
