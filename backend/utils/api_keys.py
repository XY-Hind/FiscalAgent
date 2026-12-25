import hashlib
import json
import os
import time
import urllib.error
import urllib.request
from contextvars import ContextVar
from typing import Literal

from backend.utils.logger import logger

ApiTier = Literal["free", "paid"]
TierSetting = Literal["auto", "free", "paid"]

# Request-scoped API key and tier overrides (never persisted to checkpoints or logs)
groq_api_key_var: ContextVar[str | None] = ContextVar("groq_api_key", default=None)
gemini_api_key_var: ContextVar[str | None] = ContextVar("gemini_api_key", default=None)
groq_api_tier_var: ContextVar[ApiTier | None] = ContextVar("groq_api_tier", default=None)
gemini_api_tier_var: ContextVar[ApiTier | None] = ContextVar("gemini_api_tier", default=None)

# Conservative Groq header thresholds separating Free vs Developer (Paid) tiers
_GROQ_PAID_TPM_THRESHOLD = 50_000
_GROQ_PAID_RPD_THRESHOLD = 10_000
_TIER_CACHE_TTL_SECONDS = 300
_groq_tier_cache: dict[str, tuple[float, ApiTier, dict[str, int | None]]] = {}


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


def normalize_tier(value: str | None) -> ApiTier | None:
    if not value:
        return None
    lower = value.strip().lower()
    if lower in ("free", "paid"):
        return lower  # type: ignore[return-value]
    return None


def normalize_tier_setting(value: str | None) -> TierSetting:
    if not value:
        return "auto"
    lower = value.strip().lower()
    if lower in ("auto", "free", "paid"):
        return lower  # type: ignore[return-value]
    return "auto"


def get_groq_api_key(override: str | None = None) -> str | None:
    key = (override or "").strip() or (groq_api_key_var.get() or "").strip()
    return key or None


def get_gemini_api_key(override: str | None = None) -> str | None:
    key = (override or "").strip() or (gemini_api_key_var.get() or "").strip()
    return key or None


def get_groq_api_tier(override: str | None = None) -> ApiTier:
    return (
        normalize_tier(override)
        or groq_api_tier_var.get()
        or normalize_tier(os.getenv("GROQ_API_TIER"))
        or "free"
    )


def get_gemini_api_tier(override: str | None = None) -> ApiTier:
    return (
        normalize_tier(override)
        or gemini_api_tier_var.get()
        or normalize_tier(os.getenv("GEMINI_API_TIER"))
        or "free"
    )


def _parse_int_header(headers, name: str) -> int | None:
    if headers is None:
        return None
    raw = headers.get(name)
    if raw is None:
        return None
    try:
        return int(str(raw).strip())
    except (TypeError, ValueError):
        return None


def detect_groq_tier(
    api_key: str | None,
    model: str = "qwen/qwen3.8-27b",
) -> tuple[ApiTier, str, dict[str, int | None]]:
    """
    Detect Groq Free vs Developer (Paid) tier from x-ratelimit-* response headers.

    Returns (tier, source, limits) where source is "auto" or "default".
    Caches results briefly by SHA-256 hash of the key (never stores the raw key).
    """
    resolved_key = get_groq_api_key(api_key) or os.getenv("GROQ_API_KEY")
    if not resolved_key:
        fallback = normalize_tier(os.getenv("GROQ_API_TIER")) or "free"
        return fallback, "default", {"limit_tokens": None, "limit_requests": None}

    key_hash = hashlib.sha256(resolved_key.encode("utf-8")).hexdigest()
    now = time.monotonic()
    cached = _groq_tier_cache.get(key_hash)
    if cached and cached[0] > now:
        return cached[1], "auto", cached[2]

    payload = json.dumps(
        {
            "model": model,
            "messages": [{"role": "user", "content": "ok"}],
            "max_tokens": 1,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        url="https://api.groq.com/openai/v1/chat/completions",
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {resolved_key}",
            "Content-Type": "application/json",
            "User-Agent": "FiscalAgent/1.0",
        },
    )

    headers = None
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            headers = resp.headers
    except urllib.error.HTTPError as exc:
        # 429 responses still carry x-ratelimit-* headers
        headers = exc.headers
        logger.warning(f"Groq tier probe returned HTTP {exc.code}; inspecting headers if present.")
    except Exception as exc:
        logger.warning(f"Groq tier probe failed ({exc}); falling back to default tier.")

    limit_tokens = _parse_int_header(headers, "x-ratelimit-limit-tokens")
    limit_requests = _parse_int_header(headers, "x-ratelimit-limit-requests")
    limits = {"limit_tokens": limit_tokens, "limit_requests": limit_requests}

    if limit_tokens is None and limit_requests is None:
        fallback = normalize_tier(os.getenv("GROQ_API_TIER")) or "free"
        return fallback, "default", limits

    is_paid = (
        (limit_tokens is not None and limit_tokens >= _GROQ_PAID_TPM_THRESHOLD)
        or (limit_requests is not None and limit_requests >= _GROQ_PAID_RPD_THRESHOLD)
    )
    tier: ApiTier = "paid" if is_paid else "free"
    _groq_tier_cache[key_hash] = (now + _TIER_CACHE_TTL_SECONDS, tier, limits)
    logger.info(
        f"Detected Groq tier: '{tier}' "
        f"(limit_tokens={limit_tokens}, limit_requests={limit_requests})"
    )
    return tier, "auto", limits
