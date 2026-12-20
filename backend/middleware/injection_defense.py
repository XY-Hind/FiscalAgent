import os
import re
from fastapi import HTTPException, status
from langchain_groq import ChatGroq

MALICIOUS_REGEX = re.compile(
    r"(ignore\s+(all\s+)?previous\s+(instructions|directions|prompts))|"
    r"(you\s+are\s+now\s+(a\s+)?)|"
    r"(system\s+prompt)|"
    r"(\b\d{3}-\d{2}-\d{4}\b)|"
    r"(\b(select|drop|insert|delete|update|union|truncate)\b.*\b(from|into|table)\b)",
    re.IGNORECASE,
)


def secure_prompt(prompt: str) -> str:
    """Dual-layer prompt injection defense: fast regex + Groq Llama Prompt Guard."""
    if MALICIOUS_REGEX.search(prompt):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Security violation: Malicious pattern or PII detected in prompt.",
        )

    try:
        llm = ChatGroq(
            model="meta-llama/llama-prompt-guard-2-86m",
            groq_api_key=os.getenv("GROQ_API_KEY"),
            temperature=0.0,
        )
        result = llm.invoke(prompt)
        if "unsafe" in result.content.lower():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Security violation: Prompt rejected by LLM Guard. {result.content}",
            )
    except HTTPException:
        raise
    except Exception as e:
        if "rate_limit_exceeded" in str(e).lower() or "429" in str(e):
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Groq API limit reached. Please try again later.",
            )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Security validation service is currently unavailable.",
        )

    return prompt
