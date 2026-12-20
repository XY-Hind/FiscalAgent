import json
import os
from typing import AsyncGenerator
from fastapi import APIRouter, Header, Request, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from langchain_core.messages import HumanMessage

from backend.middleware.token_budget import validate_budget
from backend.middleware.injection_defense import secure_prompt
from backend.services.graph import rag_agent
from backend.utils.api_keys import APILimitError, gemini_api_key_var, groq_api_key_var
from backend.utils.logger import logger

if os.getenv("LANGFUSE_PUBLIC_KEY") and os.getenv("LANGFUSE_SECRET_KEY"):
    from langfuse import observe
else:
    def observe(*args, **kwargs):
        def decorator(fn):
            return fn
        return decorator

router = APIRouter()

class ChatRequest(BaseModel):
    session_id: str
    message: str
    document_id: str | None = None

@observe()
async def generate_chat_stream(
    request: ChatRequest,
    checkpointer,
    groq_api_key: str | None = None,
    gemini_api_key: str | None = None,
) -> AsyncGenerator[str, None]:
    """
    Generator for Server-Sent Events (SSE) streaming of the LangGraph output.
    Uses LangGraph's native astream_events for true token streaming.
    """
    logger.info(f"Received chat request for session: {request.session_id}")

    groq_token = groq_api_key_var.set(groq_api_key)
    gemini_token = gemini_api_key_var.set(gemini_api_key)
    try:
        # 1. Defense-in-Depth validation
        try:
            validate_budget(request.message)
            secured_prompt = secure_prompt(request.message, groq_api_key=groq_api_key)
        except APILimitError as e:
            logger.error(f"{e.provider} API limit reached during input validation.")
            yield f"data: {json.dumps({'type': 'error', 'code': 'API_LIMIT_REACHED', 'provider': e.provider, 'message': e.message})}\n\n"
            yield "data: [DONE]\n\n"
            return
        except Exception as e:
            detail = e.detail if isinstance(e, HTTPException) else str(e)
            logger.error(f"Input validation failed: {detail}")
            yield f"data: {json.dumps({'type': 'error', 'message': str(detail)})}\n\n"
            yield "data: [DONE]\n\n"
            return
        
        # 2. Prepare Graph State
        config = {"configurable": {"thread_id": request.session_id}, "checkpointer": checkpointer, "recursion_limit": 10}
        
        # Session Locking Logic: enforce the active_document_id if the thread already has one
        try:
            existing_state = await checkpointer.aget(config)
            if existing_state and hasattr(existing_state, "values"):
                locked_doc_id = existing_state.values.get("active_document_id")
                if locked_doc_id:
                    if request.document_id and request.document_id != locked_doc_id:
                        logger.warning(f"Session {request.session_id} is locked to doc {locked_doc_id}. Ignoring UI doc {request.document_id}.")
                    request.document_id = locked_doc_id
        except Exception as e:
            logger.warning(f"Could not fetch existing state for session {request.session_id}: {e}")

        input_state = {
            "messages": [HumanMessage(content=secured_prompt)],
            "active_document_id": request.document_id
        }
        
        # 3. Stream LangGraph execution
        try:
            logger.info(f"Starting LangGraph stream for session: {request.session_id}")
            async for event in rag_agent.astream_events(input_state, config=config, version="v2"):
                kind = event["event"]
                if kind == "on_chat_model_stream":
                    # Only stream tokens from generate_answer to prevent leaking internal reasoning from parse/grade/reflect
                    node_name = event.get("metadata", {}).get("langgraph_node")
                    if node_name == "generate_answer":
                        chunk = event["data"]["chunk"]
                        if chunk.content:
                            yield f"data: {json.dumps({'type': 'token', 'content': chunk.content})}\n\n"
                elif kind == "on_chain_end" and event["name"] in ["generate_answer", "fallback_node"]:
                    output = event["data"].get("output")
                    if output and "final_output" in output:
                        final_answer = output["final_output"]
                        if final_answer:
                            final_data = final_answer.model_dump()
                            reasoning = final_data.get("reasoning") or ""
                            if reasoning.startswith("API_LIMIT_REACHED:"):
                                provider = reasoning.split(":", 1)[1].strip()
                                yield f"data: {json.dumps({'type': 'error', 'code': 'API_LIMIT_REACHED', 'provider': provider, 'message': final_data.get('answer')})}\n\n"
                            else:
                                if final_data.get("answer"):
                                    yield f"data: {json.dumps({'type': 'token', 'content': final_data['answer']})}\n\n"
                                yield f"data: {json.dumps({'type': 'final', 'data': final_data})}\n\n"
                        
            logger.info(f"LangGraph stream complete for session: {request.session_id}")
            yield "data: [DONE]\n\n"
        except Exception as e:
            logger.error(f"Error during LangGraph streaming for session {request.session_id}: {e}")
            yield f"data: {json.dumps({'type': 'error', 'message': str(e)})}\n\n"
            yield "data: [DONE]\n\n"
    finally:
        groq_api_key_var.reset(groq_token)
        gemini_api_key_var.reset(gemini_token)


@router.post("/chat/stream")
async def chat_stream(
    request: Request,
    payload: ChatRequest,
    x_groq_api_key: str | None = Header(default=None, alias="X-Groq-Api-Key"),
    x_gemini_api_key: str | None = Header(default=None, alias="X-Gemini-Api-Key"),
):
    """
    FastAPI SSE Endpoint for the React frontend.
    """
    checkpointer = request.app.state.checkpointer
    if not checkpointer:
        raise HTTPException(status_code=500, detail="Checkpointer not initialized")
    
    return StreamingResponse(
        generate_chat_stream(
            payload,
            checkpointer,
            groq_api_key=x_groq_api_key,
            gemini_api_key=x_gemini_api_key,
        ), 
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store"}
    )
