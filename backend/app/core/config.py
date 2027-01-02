from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import field_validator, Field, ValidationInfo
from dotenv import dotenv_values
from typing import ClassVar, List, Literal, Union
import hashlib
import logging
import os

logger = logging.getLogger(__name__)

ALLOWED_ENVIRONMENTS = ("development", "test", "staging", "production")

# Settings reads .env, but every guard below reads os.environ. Lift ENVIRONMENT
# out of .env so a value set only there reaches both — otherwise
# ENVIRONMENT=production in .env would pass validation with the guards off (#777).
if "ENVIRONMENT" not in os.environ:
    _dotenv_environment = dotenv_values(".env").get("ENVIRONMENT")
    if _dotenv_environment is not None:
        os.environ["ENVIRONMENT"] = _dotenv_environment


def is_production_env() -> bool:
    """True when the deployment marker says production.

    PM2 sets ENVIRONMENT (not NODE_ENV) on the backend process, while the
    frontend/legacy path sets NODE_ENV — check both so the production
    fail-safes fire on the real deployment (issue #176). Staging
    (ENVIRONMENT=staging) intentionally does not match.

    Case-normalized so a marker set as PRODUCTION/Production still trips the
    fail-safes (issue #309 — an exact-match check failed open, and the deploy
    workflow already lowercases its own marker).
    """
    markers = {
        (os.getenv("ENVIRONMENT") or "").lower(),
        (os.getenv("NODE_ENV") or "").lower(),
    }
    return "production" in markers


def is_deployed_env() -> bool:
    """True for any environment a real user could reach — staging included.

    is_production_env() deliberately excludes staging, which is right for the
    fail-safes it guards. But "may this environment fall back to the CI test
    secret?" is a different question with a different answer: staging is a
    deployed environment serving real sessions, so it must not (#352).
    """
    markers = {
        (os.getenv("ENVIRONMENT") or "").lower(),
        (os.getenv("NODE_ENV") or "").lower(),
    }
    return bool(markers & {"production", "staging", "prod"})


# SHA-256 of BETTER_AUTH_SECRET values that were published in this public repo (#780).
# Hashes, never the literals: the point is to stop shipping the secret, so the
# deny-list must not contain it. Keep in sync with frontend/src/lib/auth-secret.ts.
PUBLISHED_SECRET_SHA256 = frozenset({
    "fb89705a13a017d46d0df597a15f0e7d4e5470bb331805dd91db4da49dd6ddfe",
})


def is_published_secret(value: str) -> bool:
    return hashlib.sha256(value.encode()).hexdigest() in PUBLISHED_SECRET_SHA256


class Settings(BaseSettings):
    # Every field that holds a credential, or an address that can carry one, is
    # declared with repr=False: the model's repr prints field values, and a
    # failure that rendered `settings` printed live keys (#930).
    # tests/test_core/test_settings_repr.py enforces it by field name.

    # Required, but defaulted to None and validated: a plain required field's
    # "missing" error prints every other setting (Mongo URI, API keys) as its
    # input_value into the startup log.
    ENVIRONMENT: str | None = Field(default=None, validate_default=True)

    @field_validator("ENVIRONMENT")
    @classmethod
    def require_known_environment(cls, v: str | None) -> str:
        """Refuse to start without an explicit, known ENVIRONMENT (#777).

        is_production_env() matches only "production", so a missing marker, a
        typo or "prod" silently disabled every production guard. Lower-cased to
        match the guards' own normalization (#309) and nothing more: " production"
        would pass a strip() here and still miss the guards.
        """
        if v is None or v.lower() not in ALLOWED_ENVIRONMENTS:
            raise ValueError(
                f"ENVIRONMENT must be one of {', '.join(ALLOWED_ENVIRONMENTS)}; "
                f"got {v!r}. Set it explicitly: there is no default."
            )
        return v.lower()

    # MongoDB connection - MONGODB_URI takes precedence over DATABASE_URL
    MONGODB_URI: str = Field("", repr=False)  # Standard env var name (e.g., for Atlas)
    DATABASE_URL: str = Field("mongodb://localhost:27017", repr=False)  # Fallback/legacy
    DATABASE_NAME: str = "auto_author_test"

    @property
    def mongo_connection_string(self) -> str:
        """Get MongoDB connection string, preferring MONGODB_URI over DATABASE_URL."""
        return self.MONGODB_URI if self.MONGODB_URI else self.DATABASE_URL
    # OpenAI key. OPENAI_API_KEY is the canonical/standard name (matches the
    # GitHub env secret); OPENAI_AUTOAUTHOR_API_KEY is the legacy app-specific
    # name kept for backward compatibility. Use `settings.openai_api_key`.
    OPENAI_API_KEY: str = Field("", repr=False)
    OPENAI_AUTOAUTHOR_API_KEY: str = Field("test-key", repr=False)  # Default for testing

    @property
    def openai_api_key(self) -> str:
        """Resolve the AI provider key: AI_API_KEY, then OPENAI_API_KEY, then the legacy name.

        With AI_BASE_URL set only AI_API_KEY counts, so the OpenAI key is never
        sent to another provider's endpoint (#917).
        """
        if self.AI_BASE_URL:
            return self.AI_API_KEY
        return self.AI_API_KEY or self.OPENAI_API_KEY or self.OPENAI_AUTOAUTHOR_API_KEY

    # AI provider (#917). Any OpenAI-compatible endpoint works (z.ai, OpenRouter,
    # vLLM, Ollama); empty AI_BASE_URL means api.openai.com. Flows split into
    # two classes: DEFAULT (analysis, questions) and LONG_OUTPUT (TOC, enhance/
    # transform, transcription clean-up). Chapter drafts have the LONG_OUTPUT cap
    # and a model of their own. The token caps clamp each class's requests so
    # a model with a smaller output limit isn't sent a budget it rejects.
    # The privacy policy names OpenAI as the AI subprocessor and describes its
    # API terms on training and retention (#788). Pointing AI_BASE_URL at another
    # provider means updating subprocessors.ts and section 4 of /privacy; no test
    # can see a deploy-time value.
    AI_BASE_URL: str = Field("", repr=False)
    AI_API_KEY: str = Field("", repr=False)
    AI_MODEL_DEFAULT: str = "gpt-6-luna"  # gpt-4o ends on 2027-01-14 (#1484)
    AI_MODEL_LONG_OUTPUT: str = "gpt-6-luna"
    # Keeps the author's details where luna drops some, but too slow for a TOC (#1484).
    AI_MODEL_DRAFT: str = "gpt-6.1-terra"
    # How much the model reasons before it answers. OpenAI's reasoning models take
    # our temperatures only with "none", so any other level leaves them out. Never
    # sent to gpt-4 models, which refuse it; empty leaves it out for any other (#1484).
    AI_REASONING_EFFORT: Literal["", "none", "minimal", "low", "medium", "high", "xhigh", "max"] = "none"
    AI_MAX_OUTPUT_TOKENS_DEFAULT: int = Field(default=4000, ge=1)
    AI_MAX_OUTPUT_TOKENS_LONG: int = Field(default=8000, ge=1)
    # Reasoning models spend part of the output budget on hidden reasoning. This is
    # added to every flow's budget before the caps above clamp it (#925).
    AI_REASONING_HEADROOM_TOKENS: int = Field(default=0, ge=0)

    # Better Auth Settings
    # CRITICAL: BETTER_AUTH_SECRET must be set in .env file
    # Generate with: python -c 'import secrets; print(secrets.token_urlsafe(32))'
    # For CI/testing: use "test-secret-for-ci-minimum-32-characters-long-safe-for-testing"
    BETTER_AUTH_SECRET: str = Field(
        default="test-secret-for-ci-minimum-32-characters-long-safe-for-testing",
        min_length=32,
        repr=False,
        description="better-auth session-cookie signing secret - MUST be strong random value, minimum 32 characters"
    )
    BETTER_AUTH_URL: str = Field("http://localhost:3000", repr=False)  # Base URL of the application

    # API Settings
    API_V1_PREFIX: str = "/api/v1"
    BACKEND_CORS_ORIGINS: Union[List[str], str] = Field(
        default=["http://localhost:3000", "http://localhost:8000"],
        json_schema_extra={"env_parse_none_str": "null"}
    )

    # E2E Testing Settings
    # Purpose-built opt-in flag (#307): BYPASS_AUTH takes effect only when this
    # is exactly "1". Read as a Settings field (str, not bool) so it works from
    # .env like BYPASS_AUTH does, while loose values ("true", "01", ...) stay
    # inert — pydantic would parse those as truthy on a bool field.
    E2E_ALLOW_BYPASS: str = ""
    BYPASS_AUTH: bool = False  # Set to True for E2E tests to bypass authentication

    # Designated staging E2E test account(s), comma-separated emails. The staging
    # suite signs in as ONE real user (BYPASS_AUTH is off — it tests real auth),
    # so it legitimately exceeds human per-user limits (many book creates + AI
    # generations, 4 runs/day x 3 retries) and the rate limiter (#180) + AI quota
    # (#173) throttled it into perpetual red. These accounts skip the limiter /
    # quota / entitlement gate — FENCED to non-production so it can never loosen
    # limits on the real product (see _is_exempt_e2e_user in dependencies.py).
    E2E_EXEMPT_EMAILS: str = Field("", repr=False)

    # ge=1: range(max_retries) with 0 or a negative value never enters the loop,
    # so _retry_with_backoff returns None implicitly and the caller AttributeErrors
    # on the result. le=10: the backoff is exponential, so a large value does not
    # fail loudly — it just holds the request open past any sane client timeout
    # while occupying a worker. Both ends fail at config load instead (#352).
    AI_MAX_RETRIES: int = Field(default=3, ge=1, le=10)
    # Per attempt, in seconds. The SDK's own default is 600, and the call
    # holds a thread on the shared executor for as long as it waits (#799).
    # 120 leaves room for a long draft; the retries multiply it.
    AI_REQUEST_TIMEOUT_SECONDS: float = Field(default=120, gt=0, le=600)

    # Max times a single question may be regenerated (per-question abuse cap,
    # complementing the endpoint rate limit)
    MAX_QUESTION_REGENERATION_COUNT: int = 5

    # Per-user AI generation quota (cost control), per plan (#766). Every AI
    # generation endpoint increments a per-user counter; at the plan's cap the
    # endpoint returns 429. A limit <= 0 disables that window. `restricted` (and
    # any unknown plan) gets no allowance at all — see entitlements.ai_quota_for_plan.
    AI_QUOTA_ENABLED: bool = True
    # Free is a trial (owner decision 2026-10-28): AI_QUOTA_FREE_TOTAL
    # generations for the life of the account, never reset, and an AI draft for
    # AI_QUOTA_FREE_DRAFT_CHAPTERS chapters. Enough for a summary, a TOC and one
    # chapter's interview and draft; not enough for a book. Its daily and
    # monthly windows are off, so a trial user can try it all in one sitting.
    AI_QUOTA_FREE_TOTAL: int = 30
    AI_QUOTA_FREE_DRAFT_CHAPTERS: int = 1
    AI_QUOTA_FREE_DAILY: int = 0
    AI_QUOTA_FREE_MONTHLY: int = 0
    AI_QUOTA_PRO_DAILY: int = 50
    AI_QUOTA_PRO_MONTHLY: int = 500

    # Voice answers from the phone app (mobile slice 04, ADR 2027-01-02): the
    # recording is transcribed on this server through the same AI account and
    # deleted once the request ends. Minutes are counted from the audio itself,
    # in seconds, apart from the AI allowance above: Pro gets
    # TRANSCRIPTION_PRO_DAILY_SECONDS a UTC day, the trial
    # TRANSCRIPTION_TRIAL_TOTAL_SECONDS for the life of the account. A limit
    # <= 0 turns that window off.
    TRANSCRIPTION_MODEL: str = "gpt-transcribe"
    TRANSCRIPTION_MAX_RECORDING_SECONDS: int = Field(default=600, gt=0, le=1500)
    # Ten minutes of mono 16 kHz AAC is 2 to 10 MB; the provider takes 25 MB.
    TRANSCRIPTION_MAX_UPLOAD_BYTES: int = Field(default=20 * 1024 * 1024, gt=0, le=25 * 1024 * 1024)
    TRANSCRIPTION_PRO_DAILY_SECONDS: int = 60 * 60
    TRANSCRIPTION_TRIAL_TOTAL_SECONDS: int = 90 * 60
    # With the upload's 300-second deadline this stays under the 15 minutes
    # after which a retry may take a claim over (app/db/transcriptions.py).
    TRANSCRIPTION_TIMEOUT_SECONDS: float = Field(default=180, gt=0, le=540)

    # Plan/entitlement enforcement (issue #174, P0.2). When True, AI endpoints
    # check the caller's plan against app.core.entitlements before running. Free
    # beta users are entitled to everything, so this is safe to leave on; it is
    # bypassed alongside BYPASS_AUTH in tests/E2E. Set False to disable the gate.
    PLAN_ENFORCEMENT_ENABLED: bool = True

    # Export Settings
    EXPORT_TIMEOUT_SECONDS: int = 120  # Hard cap on a single export's generation
    # Worker threads reserved for CPU-bound export builds (#345). Exports run on
    # their own pool so a burst of oversized books cannot occupy the event
    # loop's default executor, which ai_service uses for blocking OpenAI calls.
    # A timeout does NOT free a slot — Python cannot kill a running thread — so
    # this is the real ceiling on how many stuck exports it takes to block
    # further exports. Tune against the box's core count; keep it below the
    # default executor's size so AI always has headroom.
    EXPORT_MAX_WORKERS: int = 2

    # AWS Settings (Optional - for transcription and storage)
    AWS_ACCESS_KEY_ID: str = Field("", repr=False)
    AWS_SECRET_ACCESS_KEY: str = Field("", repr=False)
    AWS_REGION: str = "us-east-1"
    AWS_S3_BUCKET: str = ""

    # Cloudinary Settings (Optional - for image storage)
    CLOUDINARY_CLOUD_NAME: str = ""
    CLOUDINARY_API_KEY: str = Field("", repr=False)
    CLOUDINARY_API_SECRET: str = Field("", repr=False)

    # What each storage provider needs. Cloudinary first: it is the better fit for images.
    _STORAGE_FIELDS: ClassVar[dict] = {
        "cloudinary": ("CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"),
        "s3": ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_S3_BUCKET"),
    }

    @property
    def storage_provider(self) -> str:
        """Where uploads go: "cloudinary", "s3" or "local" (#806).

        The one place this is decided; the upload service and the static mount
        both ask here. A provider counts only with every one of its fields set,
        so half a configuration is local disk, and ``storage_fields_missing``
        says which half is absent.
        """
        for provider, fields in self._STORAGE_FIELDS.items():
            if all(getattr(self, field) for field in fields):
                return provider
        return "local"

    @property
    def storage_setup_help(self) -> str:
        """What to set to get off local disk, for an error an operator will read."""
        providers = " or ".join(", ".join(fields) for fields in self._STORAGE_FIELDS.values())
        missing = self.storage_fields_missing
        return f"Set {providers}." + (f" Not set: {', '.join(missing)}." if missing else "")

    @property
    def storage_fields_missing(self) -> List[str]:
        """The unset fields of any provider that has some of its fields set."""
        return [
            field
            for fields in self._STORAGE_FIELDS.values()
            if any(getattr(self, f) for f in fields)
            for field in fields
            if not getattr(self, field)
        ]

    # Stripe billing (issues #220/#221). STRIPE_WEBHOOK_SECRET verifies webhook
    # payloads (raw-body HMAC); unset => POST /webhooks/stripe fails closed
    # with 503. STRIPE_PRICE_ID_PRO maps that Stripe price to the "pro" plan
    # (app.core.entitlements.resolve_plan_for_price). STRIPE_SECRET_KEY is the
    # API key (dashboard -> Developers -> API keys) used by checkout (#221);
    # unset => POST /billing/checkout fails closed with 503.
    # False says this deployment sells nothing, on purpose. /health then reports
    # billing as "disabled" instead of failing production for missing Stripe
    # values (#807). It does not switch the billing routes off.
    BILLING_ENABLED: bool = True
    STRIPE_WEBHOOK_SECRET: str = Field("", repr=False)
    STRIPE_PRICE_ID_PRO: str = ""
    STRIPE_SECRET_KEY: str = Field("", repr=False)
    # Stripe Tax on checkout (#783). Off by default: Stripe rejects every
    # checkout with automatic_tax on an account where Stripe Tax isn't activated,
    # so the operator turns this on after registering tax settings in Stripe.
    STRIPE_AUTOMATIC_TAX: bool = False
    # Stripe Managed Payments, Stripe (as Link) selling as merchant of record
    # (#1234). Sent as managed_payments.enabled on every checkout either way, so
    # the account's Dashboard default never decides it: that default broke
    # checkout once. On, it supersedes STRIPE_AUTOMATIC_TAX (Stripe handles the
    # tax). Turn it on only once Managed Payments is activated in the Dashboard
    # and the product carries an eligible tax code, or Stripe rejects checkout.
    STRIPE_MANAGED_PAYMENTS: bool = False
    # The Stripe account's statement descriptor, as set in the Dashboard (owner's
    # decision, 27 Dec 2026). The pricing and billing pages tell buyers what
    # their card statement will say; under Managed Payments Stripe prefixes it
    # with "LINK.COM* ". Change it here when the Dashboard value changes.
    STRIPE_STATEMENT_DESCRIPTOR: str = "AUTO AUTHOR"

    # Error tracking (issue #334). Unset => Sentry is inert (no events sent), so
    # CI/local/tests get no new behavior. Set the DSN secret in staging/prod to
    # route unhandled 500s (and frontend errors) to Sentry instead of PM2 stdout.
    SENTRY_DSN: str = Field("", repr=False)
    # The commit the image was built from, baked in by the image build, and the
    # Sentry release (#808). Not something an operator sets.
    GIT_SHA: str = ""

    @field_validator(
        "STRIPE_WEBHOOK_SECRET", "STRIPE_PRICE_ID_PRO", "STRIPE_SECRET_KEY", mode="before"
    )
    @classmethod
    def strip_stripe_values(cls, v):
        # A trailing newline from `.env`/`$(cat secret)` would make every
        # webhook fail signature verification with no obvious cause.
        return v.strip() if isinstance(v, str) else v

    @field_validator(
        "CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET",
        "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_S3_BUCKET",
        mode="before",
    )
    @classmethod
    def strip_storage_values(cls, v):
        """A quoted space or a trailing newline is not a value (#806): it would
        count as a configured provider and get past the production check."""
        return v.strip() if isinstance(v, str) else v

    @field_validator("SENTRY_DSN", mode="before")
    @classmethod
    def strip_sentry_dsn(cls, v):
        # A trailing newline would make sentry_sdk.init reject the DSN silently.
        return v.strip() if isinstance(v, str) else v

    @field_validator('BACKEND_CORS_ORIGINS', mode='before')
    @classmethod
    def assemble_cors_origins(cls, v):
        if isinstance(v, str) and not v.startswith('['):
            return [i.strip() for i in v.split(',')]
        elif isinstance(v, str):
            import json
            return json.loads(v)
        elif isinstance(v, list):
            return v
        raise ValueError(v)

    @field_validator('BETTER_AUTH_SECRET')
    @classmethod
    def validate_jwt_secret(cls, v: str) -> str:
        """Validate JWT secret strength and reject weak/default values."""
        # Check minimum length (already enforced by Field, but double-check)
        if len(v) < 32:
            raise ValueError(
                "BETTER_AUTH_SECRET must be at least 32 characters. "
                "Generate a strong secret with: python -c 'import secrets; print(secrets.token_urlsafe(32))'"
            )

        # Allow specific test secret for CI/testing environments
        ci_test_secret = "test-secret-for-ci-minimum-32-characters-long-safe-for-testing"
        if v == ci_test_secret:
            # Rejected on every DEPLOYED environment, staging included (#352).
            # Previously this only checked is_production_env(), so a staging
            # deploy that forgot the secret booted happily and signed every JWT
            # with a key committed to this repository in plaintext — anyone who
            # could read the source could mint tokens for any staging user. The
            # deploy passed its health check, so nothing surfaced the problem.
            if is_deployed_env():
                raise ValueError(
                    "FATAL: BETTER_AUTH_SECRET is the committed CI test secret on a "
                    "deployed environment. This key is public — set a real secret. "
                    "Generate one with: python -c 'import secrets; print(secrets.token_urlsafe(64))'"
                )
            return v  # Allow in local development and test/CI only

        # A secret published in this public repo is compromised everywhere it
        # is deployed (#780). Local dev/CI may still use it.
        if is_published_secret(v) and is_deployed_env():
            raise ValueError(
                "FATAL: BETTER_AUTH_SECRET is a value that was published in this "
                "public repository. Rotate it: "
                "python -c 'import secrets; print(secrets.token_urlsafe(64))'"
            )

        # Reject known weak/test secrets (except our specific CI secret)
        weak_secrets = [
            "test-better-auth-secret-key",
            "secret",
            "changeme",
            "development",
            "password",
            "123456",
        ]
        # More permissive check - only reject if it's exactly a weak secret or very short "test"
        if v.lower() in weak_secrets or v.lower() == "test":
            raise ValueError(
                "BETTER_AUTH_SECRET cannot be a weak/default value. "
                "Generate a strong secret with: python -c 'import secrets; print(secrets.token_urlsafe(32))'"
            )

        # Warn if running in production without proper secret
        if is_production_env() and len(v) < 64:
            import warnings
            warnings.warn(
                f"BETTER_AUTH_SECRET should be at least 64 characters in production. "
                f"Current length: {len(v)}. Recommend regenerating with stronger secret."
            )

        return v

    @field_validator('BYPASS_AUTH')
    @classmethod
    def validate_bypass_auth(cls, v: bool, info: ValidationInfo) -> bool:
        """Validate BYPASS_AUTH against the deployment environment.

        BYPASS_AUTH allows skipping authentication for E2E testing but:
        - In production it is ALWAYS rejected (startup blocked) — no flag
          exemption; no backend E2E path runs production-marked (unlike the
          frontend, whose CI webServer forces NODE_ENV=production, #272).
        - In every other environment it takes effect only together with the
          purpose-built E2E_ALLOW_BYPASS=1 flag (#307). A bare BYPASS_AUTH=true
          is coerced off with a warning — NODE_ENV/ENVIRONMENT are
          general-purpose vars and must not discriminate the bypass (the #192
          defect class). The flag is a str Settings field (same env/.env
          sources as BYPASS_AUTH) compared with exact '1' semantics.
        """
        if v is True and is_production_env():
            raise ValueError(
                "FATAL SECURITY ERROR: BYPASS_AUTH cannot be enabled in production environment. "
                "This would allow unauthorized access to all user data and features. "
                "Remove BYPASS_AUTH=true from your production configuration."
            )
        if v is True and info.data.get("E2E_ALLOW_BYPASS", "") != "1":
            logger.warning(
                "BYPASS_AUTH ignored - set E2E_ALLOW_BYPASS=1 alongside it to "
                "bypass auth outside production (#307)"
            )
            return False
        return v

    model_config = SettingsConfigDict(
        env_file=".env",
        case_sensitive=True,
        extra="ignore",
        # Validation errors must not echo secrets (BETTER_AUTH_SECRET, Stripe keys) into logs.
        hide_input_in_errors=True,
    )


settings = Settings()
