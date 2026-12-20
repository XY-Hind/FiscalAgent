from contextvars import ContextVar

# Request-scoped API key overrides (never persisted to checkpoints or logs)
groq_api_key_var: ContextVar[str | None] = ContextVar("groq_api_key", default=None)
gemini_api_key_var: ContextVar[str | None] = ContextVar("gemini_api_key", default=None)


class APILimitError(RuntimeError):
    """Raised when a provider's rate limit or quota is exhausted."""

    def __init__(self, provider: str, message: str | None = None):
        self.provider = provider
        self.message = message or f"{provider} API limit reached. Add your own key for this session or try again later."
        super().__init__(self.message)


def is_rate_limit_error(error: Exception | str) -> bool:
    """Detect HTTP 429 / rate limit / quota exhaustion across Groq and Gemini SDKs."""
    lower = str(error).lower()
    return any(
        marker in lower
        for marker in ("429", "rate_limit", "rate limit", "quota", "resource_exhausted")
    )


def get_groq_api_key(override: str | None = None) -> str | None:
    key = (override or "").strip() or (groq_api_key_var.get() or "").strip()
    return key or None


def get_gemini_api_key(override: str | None = None) -> str | None:
    key = (override or "").strip() or (gemini_api_key_var.get() or "").strip()
    return key or None
