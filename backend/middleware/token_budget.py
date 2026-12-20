from fastapi import HTTPException, status
import tiktoken

_encoding = tiktoken.get_encoding("cl100k_base")


def validate_budget(text: str, max_tokens: int = 4000) -> int:
    """Rejects oversized requests before they hit upstream LLM limits."""
    token_count = len(_encoding.encode(text))
    if token_count > max_tokens:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Request exceeds token budget. Found {token_count} tokens, max allowed is {max_tokens}.",
        )
    return token_count
