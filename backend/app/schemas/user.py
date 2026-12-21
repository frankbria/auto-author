from datetime import datetime
from typing import Optional, Dict, Any, Literal
from pydantic import BaseModel, Field, EmailStr, ConfigDict


class UserPreferences(BaseModel):
    """User preferences schema"""

    theme: Literal["light", "dark", "system"] = "dark"
    email_notifications: bool = True
    marketing_emails: bool = False
    # Writing preferences (#64)
    default_writing_style: Literal[
        "professional", "conversational", "academic", "creative", "technical"
    ] = "conversational"
    auto_save_interval: int = Field(default=3, ge=3, le=30)  # seconds
    # Export preferences (#64)
    default_export_format: Literal["pdf", "docx", "epub", "markdown"] = "pdf"
    default_page_size: Literal["letter", "A4"] = "letter"
    include_empty_chapters: bool = False
    # Notification preferences (#64) — stored contract; no email sender exists yet
    writing_reminders: bool = False
    progress_updates: bool = True
    backup_notifications: bool = True


class UserBase(BaseModel):
    """Base Pydantic schema for user data"""

    email: EmailStr
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    display_name: Optional[str] = None
    avatar_url: Optional[str] = None
    bio: Optional[str] = None
    preferences: Optional[UserPreferences] = None


class UserResponse(UserBase):
    """Schema for user data returned from API"""

    # None only for a deleted account, whose retained record drops it (#763).
    email: Optional[EmailStr] = None
    id: Optional[str] = None
    auth_id: str  # better-auth user ID
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    role: str = "user"
    plan: str = "free"  # Entitlement plan (issue #174); legacy docs default to free
    # Stripe billing identity (issue #220) — read-only via the API; written by
    # the Stripe webhook. Deliberately NOT mirrored into UserUpdate.
    stripe_customer_id: Optional[str] = None
    stripe_subscription_id: Optional[str] = None
    # When a cancelled Pro plan ends (#1449); None unless it is cancelled.
    pro_ends_at: Optional[datetime] = None
    pro_payment_overdue: bool = False  # Stripe may still charge for it
    preferences: Optional[UserPreferences] = Field(default_factory=UserPreferences)

    model_config = ConfigDict(
        from_attributes=True,
        populate_by_name=True
    )


class UserCreate(UserBase):
    """Schema for creating a new user"""

    auth_id: str  # better-auth user ID
    email: Optional[EmailStr] = None  # Override to make optional for webhooks
    metadata: Dict[str, Any] = Field(default_factory=dict)

    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "auth_id": "550e8400-e29b-41d4-a716-446655440000",
                "email": "user@example.com",
                "first_name": "John",
                "last_name": "Doe",
                "display_name": "John Doe",
                "avatar_url": "https://example.com/avatar.jpg",
                "metadata": {},
            }
        }
    )


class UserUpdate(BaseModel):
    """Schema for updating an existing user"""

    # email is deliberately absent (#765): better-auth owns the verified email
    # and the session path mirrors it onto the users doc. A writable email let
    # one user squat another's address on the unique index and lock them out.
    first_name: Optional[str] = Field(None, max_length=50)
    last_name: Optional[str] = Field(None, max_length=50)
    display_name: Optional[str] = Field(None, max_length=100)
    # avatar_url is deliberately absent (#797): the stored value is what storage
    # is asked to delete, so only the avatar upload route writes it.
    bio: Optional[str] = Field(None, max_length=1000)
    preferences: Optional[UserPreferences] = None
    metadata: Optional[Dict[str, Any]] = None
    # role is deliberately absent (#244): it flows into a generic $set in the
    # /users handlers, so exposing it here lets any user self-elevate to admin.
    # Same policy as plan/stripe_* (#220) — privileged fields are not
    # API-writable; roles are managed directly in the database.

    model_config = ConfigDict(
        # extra="forbid" (#244): these fields ARE the writable allowlist for the
        # generic $set in the /users handlers. Unknown keys (role, plan, …) are
        # a loud 422, not a silent ignore — adding a privileged field here is
        # the only way to make it writable, and that takes a review.
        extra="forbid",
        json_schema_extra={
            "example": {
                "first_name": "Updated",
                "last_name": "Name",
                "display_name": "Updated Name",
                "bio": "Author and educator with 10+ years experience",
                "preferences": {
                    "theme": "dark",
                    "email_notifications": True,
                    "marketing_emails": False,
                },
                "metadata": {"preferences": {"theme": "dark"}},
            }
        }
    )


class UserInDB(UserResponse):
    """Internal schema for user data in database"""

    is_active: bool = True
