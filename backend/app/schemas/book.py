from datetime import datetime, timezone
from typing import Annotated, Optional, List, Dict, Any
from pydantic import BaseModel, Field, field_validator, model_validator, ConfigDict
from enum import Enum

from app.schemas.ai_input import MAX_ANSWER_CHARS


class ChapterStatus(str, Enum):
    """Valid chapter status values"""

    DRAFT = "draft"
    IN_PROGRESS = "in-progress"
    COMPLETED = "completed"
    PUBLISHED = "published"


class QuestionType(str, Enum):
    """Types of questions that can be generated for a chapter"""

    CHARACTER = "character"
    PLOT = "plot"
    SETTING = "setting"
    THEME = "theme"
    RESEARCH = "research"


class QuestionDifficulty(str, Enum):
    """Difficulty levels for questions"""

    EASY = "easy"
    MEDIUM = "medium"
    HARD = "hard"


class ResponseStatus(str, Enum):
    """Status values for question responses"""

    DRAFT = "draft"
    COMPLETED = "completed"


class TocItemSchema(BaseModel):
    """Schema for Table of Contents items"""

    id: str
    title: str
    level: int = 1
    description: Optional[str] = None
    parent_id: Optional[str] = None
    order: int
    content_id: Optional[str] = None

    # NEW FIELDS FOR CHAPTER TABS
    status: ChapterStatus = ChapterStatus.DRAFT
    word_count: int = 0
    last_modified: Optional[datetime] = None
    estimated_reading_time: int = 0  # minutes
    is_active_tab: bool = False  # For tab persistence

    metadata: Dict[str, Any] = {}


class QuestionMetadata(BaseModel):
    """Metadata for questions"""

    suggested_response_length: str
    help_text: Optional[str] = None
    examples: Optional[List[str]] = None


class QuestionBase(BaseModel):
    """Base schema for chapter questions"""

    question_text: str = Field(..., min_length=10, max_length=1000)
    question_type: QuestionType
    difficulty: QuestionDifficulty
    category: str
    order: int
    metadata: QuestionMetadata
    # Number of times this individual question has been regenerated. Defaults to 0
    # so legacy documents (persisted before this field existed) read back as 0.
    regeneration_count: int = 0
    # True when this question came from the template fallback rather than AI
    # generation, so clients can tell real AI output from canned questions (#182).
    # Defaults to False so legacy documents read back as AI-generated.
    is_fallback: bool = False


class QuestionCreate(QuestionBase):
    """Schema for creating a new question"""

    book_id: str
    chapter_id: str


class Question(QuestionBase):
    """Schema for a complete question"""

    id: str
    book_id: str
    chapter_id: str
    generated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    # Response status fields (populated when querying questions)
    has_response: Optional[bool] = None
    response_status: Optional[str] = None  # "not_answered", "draft", "completed"


class QuestionResponseMetadata(BaseModel):
    """Metadata for question responses including edit history"""

    edit_history: List[Dict[str, Any]] = Field(default_factory=list)


class QuestionResponseBase(BaseModel):
    """Base schema for question responses"""

    response_text: str = Field(..., min_length=1)
    word_count: int = 0
    status: ResponseStatus = ResponseStatus.DRAFT


class QuestionResponseCreate(QuestionResponseBase):
    """Schema for creating a new question response"""

    question_id: Optional[str] = None  # Made optional since it can come from URL path
    # Capped on the way in only (#800): an answer saved before the cap must still read back.
    response_text: str = Field(..., min_length=1, max_length=MAX_ANSWER_CHARS)
    # A conditional save (mobile slice 04): the ``updated_at`` of the answer this
    # one was based on, as a read or save returned it, or null for "there was no
    # answer yet". If the stored answer has changed since, the save is refused
    # with 409 and the current answer. Left out, the save overwrites, as the web
    # app's saves do.
    expected_updated_at: Optional[datetime] = None


class QuestionResponse(QuestionResponseBase):
    """Schema for a complete question response"""

    id: str
    question_id: str
    user_id: str
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    last_edited_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    metadata: QuestionResponseMetadata = Field(default_factory=QuestionResponseMetadata)


class QuestionRating(BaseModel):
    """Schema for rating a question's relevance/quality.

    The question comes from the route and the user from the session (#1117).
    """

    rating: int = Field(..., ge=1, le=5)  # 1-5 star rating
    feedback: Optional[str] = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class BookBase(BaseModel):
    """Base schema for book data"""

    title: str = Field(..., min_length=1, max_length=100)
    subtitle: Optional[str] = Field(None, max_length=255)
    description: Optional[str] = Field(None, max_length=5000)
    genre: Optional[str] = Field(None, max_length=100)
    target_audience: Optional[str] = Field(None, max_length=100)
    # cover_image_url is deliberately absent here and in BookUpdate (#797): the
    # stored value is what storage is asked to delete, so only the cover upload
    # route writes it. A client that still sends it is ignored.
    metadata: Dict[str, Any] = {}


class BookCreate(BookBase):
    """Schema for creating a new book"""

    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "title": "My Awesome Book",
                "subtitle": "A Journey Through Words",
                "description": "This book explores the creative writing process",
                "genre": "Non-fiction",
                "target_audience": "Writers and aspiring authors",
                "metadata": {"draft_version": "1.0"},
            }
        }
    )


class BookUpdate(BaseModel):
    """Schema for updating an existing book. PATCH is partial (#848): a field
    left out is unchanged and null clears it, except title, metadata and
    published, which a book always has: their None default is never validated,
    so leaving them out passes and an explicit null is refused."""

    title: str = Field(None, min_length=1, max_length=100)
    subtitle: Optional[str] = Field(None, max_length=255)
    description: Optional[str] = Field(None, max_length=5000)
    genre: Optional[str] = Field(None, max_length=100)
    target_audience: Optional[str] = Field(None, max_length=100)
    metadata: Dict[str, Any] = None
    published: bool = None

    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "title": "Updated Book Title",
                "description": "A revised description of the book",
                "published": True,
            }
        }
    )


class TocItemCreate(BaseModel):
    """Schema for creating a new TOC item"""

    title: str
    level: int = 1
    description: Optional[str] = None
    parent_id: Optional[str] = None
    order: int
    metadata: Dict[str, Any] = {}


class TocItemUpdate(BaseModel):
    """Schema for updating a TOC item"""

    title: Optional[str] = None
    description: Optional[str] = None
    parent_id: Optional[str] = None
    order: Optional[int] = None
    level: Optional[int] = None
    metadata: Optional[Dict[str, Any]] = None


class CollaboratorSchema(BaseModel):
    """Schema for book collaborators"""

    user_id: str
    role: str = "viewer"  # Options: "viewer", "editor", "co-author"
    added_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class BookResponse(BookBase):
    """Schema for book data returned from API"""

    id: str
    created_at: datetime
    updated_at: datetime
    owner_id: str
    cover_image_url: Optional[str] = None
    cover_thumbnail_url: Optional[str] = None
    toc_items: List[TocItemSchema] = []
    published: bool = False
    collaborators: List[Dict[str, Any]] = []

    model_config = ConfigDict(
        from_attributes=True,
        populate_by_name=True
    )

    @model_validator(mode="after")
    def _only_server_written_covers(self):
        """A cover URL the server did not write (typed in before #797) is not
        returned, so it is never rendered (#941)."""
        # Lazy: importing the service module builds the upload service.
        from app.services.file_upload_service import is_own_cover_url

        if not is_own_cover_url(self.cover_image_url, self.id):
            self.cover_image_url = None
        if not is_own_cover_url(self.cover_thumbnail_url, self.id):
            self.cover_thumbnail_url = None
        return self


class BookDetailResponse(BookResponse):
    """Schema for detailed book information including owner data"""

    owner: Optional[Dict[str, Any]] = None


class ChapterMetadata(BaseModel):
    """Enhanced chapter metadata for tab functionality"""

    id: str
    title: str
    status: ChapterStatus = ChapterStatus.DRAFT
    word_count: int = 0
    last_modified: Optional[datetime] = None
    estimated_reading_time: int = 0
    order: int
    level: int
    has_content: bool = False
    description: Optional[str] = None
    parent_id: Optional[str] = None


class ChapterMetadataResponse(BaseModel):
    """Response schema for chapter metadata operations"""

    book_id: str
    chapters: List[ChapterMetadata]
    total_chapters: int
    completion_stats: Dict[str, int]
    last_active_chapter: Optional[str] = None


# A book is one MongoDB document, chapters and their bodies included, and a
# document may not pass sixteen megabytes: beyond that every save of the book
# fails, however small (#828). Counted in UTF-8 bytes, as the database counts.
MAX_CHAPTER_CONTENT_BYTES = 500_000  # one chapter; about seventy thousand words of HTML
MAX_TOC_BODY_BYTES = 1_000_000  # one PUT /toc


class ChapterContentUpdate(BaseModel):
    content: str
    auto_update_metadata: bool = True
    # #759: the chapter's last_modified as the client last saw it. Optional so
    # the editor keeps working until #760 sends it. When the key is present,
    # even as null (never saved), the save only lands if the chapter is still
    # at that value; otherwise 409.
    expected_last_modified: Optional[str] = None
    # An AI draft was put in the chapter since its last save (#1385).
    has_new_draft: bool = False


class TabStateRequest(BaseModel):
    """Schema for saving tab state"""

    active_chapter_id: str
    open_tab_ids: List[str] = Field(max_length=20)  # Limit open tabs
    tab_order: List[str]
    # Chapters the writer closed: hidden until reopened (#1043). Absent in old states.
    closed_tab_ids: List[Annotated[str, Field(max_length=64)]] = Field(
        default_factory=list, max_length=500
    )

    @field_validator("tab_order")
    @classmethod
    def validate_tab_order(cls, v, info):
        # In Pydantic v2, we need to use model_validator for cross-field validation
        # For now, just validate the tab_order itself
        if len(v) != len(set(v)):
            raise ValueError("tab_order contains duplicate entries")
        return v

    @model_validator(mode="after")
    def validate_tab_consistency(self):
        """Validate that open_tab_ids and tab_order are consistent"""
        open_tabs_set = set(self.open_tab_ids)
        tab_order_set = set(self.tab_order)

        # Ensure all open tabs are present in tab_order
        if not open_tabs_set.issubset(tab_order_set):
            missing_tabs = open_tabs_set - tab_order_set
            raise ValueError(
                f"tab_order must contain all chapters from open_tab_ids. Missing: {missing_tabs}"
            )

        # Ensure no duplicates in open_tab_ids
        if len(self.open_tab_ids) != len(open_tabs_set):
            raise ValueError("open_tab_ids contains duplicate entries")

        if len(self.closed_tab_ids) != len(set(self.closed_tab_ids)):
            raise ValueError("closed_tab_ids contains duplicate entries")

        return self


class TabStateResponse(BaseModel):
    """Response schema for tab state operations"""

    active_chapter_id: str
    open_tab_ids: List[str]
    tab_order: List[str]
    closed_tab_ids: List[str] = []
    last_updated: datetime


class BulkStatusUpdate(BaseModel):
    """Schema for bulk chapter status updates"""

    chapter_ids: List[str]
    status: ChapterStatus
    update_timestamp: bool = True


# --- Question API Request/Response Schemas ---

class GenerateQuestionsRequest(BaseModel):
    """Request schema for generating questions for a chapter"""

    count: Optional[int] = Field(6, ge=1, le=50)
    difficulty: Optional[QuestionDifficulty] = None
    focus: Optional[List[QuestionType]] = None


class RegenerateQuestionRequest(BaseModel):
    """Request schema for regenerating a single question."""

    focus: Optional[QuestionType] = None


class GenerateQuestionsResponse(BaseModel):
    """Response schema for generated questions"""

    questions: List[Question]
    generation_id: str
    total: int

    # Optional fields for regeneration metadata
    preserved_count: Optional[int] = None
    new_count: Optional[int] = None


class QuestionListParams(BaseModel):
    """Query parameters for listing questions"""

    status: Optional[str] = None
    category: Optional[str] = None
    question_type: Optional[QuestionType] = None
    page: int = 1
    limit: int = 10


class QuestionListResponse(BaseModel):
    """Response schema for listing questions"""

    questions: List[Question]
    total: int
    page: int
    pages: int
    has_more: bool = False  # True if there are more pages available


class QuestionProgressResponse(BaseModel):
    """Response schema for chapter question progress"""

    total: int
    completed: int
    in_progress: int = 0  # questions with a draft (started but not completed) response
    progress: float  # 0.0 to 1.0
    status: str  # "not-started", "in-progress", "completed"
