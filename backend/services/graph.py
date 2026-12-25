import os
import time
import operator
from typing import Annotated, Sequence, TypedDict, Any, List
from langchain_core.messages import BaseMessage, HumanMessage, AIMessage
from langchain_google_genai import ChatGoogleGenerativeAI, HarmCategory, HarmBlockThreshold
from langchain_groq import ChatGroq
from langgraph.graph import StateGraph, END
from pydantic import BaseModel, Field
from flashrank import Ranker, RerankRequest
import tiktoken
from dotenv import load_dotenv

load_dotenv()

from backend.models.output import AnswerWithEvidence
from backend.utils.logger import logger
from backend.utils.supabase_client import supabase
from backend.utils.api_keys import (
    APILimitError,
    get_gemini_api_key,
    get_groq_api_key,
    is_rate_limit_error,
)

# Initialize FlashRank (lightweight local reranker)
ranker = Ranker()

# Token counter for enforcing context budget before LLM calls
_TOKEN_ENCODING = tiktoken.get_encoding("cl100k_base")

# Retrieval & grading context budgets (protects Free Tier TPM limits)
MAX_RERANK_CHUNKS = 5
MAX_CONTEXT_TOKENS = 4000
GRADE_PREVIEW_CHARS_PER_CHUNK = 700

# Groq model used for lightweight query parsing and relevance grading
GROQ_FAST_MODEL = "qwen/qwen3.8-27b"

# Gemini/Gemma reasoning fallback chain (ordered by preference).
# grade_context uses offset=1 (the next model after the current available primary).
REASONING_MODELS = [
    "gemma-4-31b-it",
    "gemma-4-26b-a4b-it",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
]

# Temporarily skip models that recently returned 429/503 (seconds, matches 1-min Free Tier TPM window)
MODEL_COOLDOWN_SECONDS = 60
_model_unavailable_until: dict[str, float] = {}

# Standard Safety Settings for Google GenAI Models
DEFAULT_SAFETY_SETTINGS = {
    HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE,
    HarmCategory.HARM_CATEGORY_HATE_SPEECH: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE,
    HarmCategory.HARM_CATEGORY_HARASSMENT: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE,
    HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE,
}

# -----------------
# 1. State Definition
# -----------------
class GraphState(TypedDict):
    messages: Annotated[Sequence[BaseMessage], operator.add]
    query: str
    metadata_filters: dict
    active_document_id: str | None
    retrieved_docs: List[dict]
    retrieved_context: str
    context_is_relevant: bool
    final_output: AnswerWithEvidence | None
    reflection_attempts: int
    retry_count: int

def _is_unavailable_error(error: Exception | str) -> bool:
    """Detect transient upstream overload (HTTP 503 / UNAVAILABLE)."""
    lower = str(error).lower()
    return any(
        marker in lower
        for marker in ("503", "unavailable", "overloaded", "high demand")
    )


def _count_tokens(text: str) -> int:
    return len(_TOKEN_ENCODING.encode(text))


def _truncate_to_tokens(text: str, max_tokens: int) -> str:
    tokens = _TOKEN_ENCODING.encode(text)
    if len(tokens) <= max_tokens:
        return text
    return _TOKEN_ENCODING.decode(tokens[:max_tokens])


def _build_bounded_context(pieces: List[str], max_tokens: int = MAX_CONTEXT_TOKENS) -> str:
    """Join context chunks up to max_tokens so calls stay inside Free Tier TPM limits."""
    separator = "\n\n---\n\n"
    sep_tokens = _count_tokens(separator)
    selected: List[str] = []
    used_tokens = 0

    for piece in pieces:
        piece_tokens = _count_tokens(piece)
        extra = sep_tokens if selected else 0
        if used_tokens + extra + piece_tokens <= max_tokens:
            selected.append(piece)
            used_tokens += extra + piece_tokens
        elif not selected:
            # Always keep at least a truncated slice of the top-ranked chunk
            selected.append(_truncate_to_tokens(piece, max_tokens))
            break
        else:
            break

    return separator.join(selected)


def _build_grading_preview(context: str, chars_per_chunk: int = GRADE_PREVIEW_CHARS_PER_CHUNK) -> str:
    """Create a short preview of each chunk for boolean relevance grading."""
    chunks = context.split("\n\n---\n\n")
    previews = []
    for chunk in chunks:
        if len(chunk) > chars_per_chunk:
            previews.append(chunk[:chars_per_chunk].rstrip() + "...")
        else:
            previews.append(chunk)
    return "\n\n---\n\n".join(previews)


def _get_primary_model_index() -> int:
    """Return index of the first reasoning model not currently on cooldown."""
    now = time.monotonic()
    for idx, model_name in enumerate(REASONING_MODELS):
        if _model_unavailable_until.get(model_name, 0.0) <= now:
            return idx
    return 0


def _invoke_gemini_with_fallback(
    prompt: str,
    schema: type[BaseModel] | None = None,
    offset: int = 0,
):
    """Invoke Gemini/Gemma models starting at (available primary + offset), failing over on 429 or 503."""
    api_key = get_gemini_api_key() or os.getenv("GEMINI_API_KEY")
    now = time.monotonic()
    primary_idx = _get_primary_model_index()
    start_idx = min(primary_idx + offset, len(REASONING_MODELS) - 1)
    candidate_indices = [
        idx
        for idx in range(start_idx, len(REASONING_MODELS))
        if _model_unavailable_until.get(REASONING_MODELS[idx], 0.0) <= now
    ] or list(range(start_idx, len(REASONING_MODELS)))

    last_error: Exception | None = None
    all_rate_limited = True

    for pos, idx in enumerate(candidate_indices):
        model_name = REASONING_MODELS[idx]
        try:
            llm = ChatGoogleGenerativeAI(
                model=model_name,
                google_api_key=api_key,
                temperature=0,
                safety_settings=DEFAULT_SAFETY_SETTINGS,
                max_retries=0,
            )
            runnable = llm.with_structured_output(schema) if schema is not None else llm
            result = runnable.invoke(prompt)
            if pos > 0:
                logger.info(f"Fallback model '{model_name}' succeeded.")
            return result
        except Exception as e:
            rate_limited = is_rate_limit_error(e)
            unavailable = _is_unavailable_error(e)
            if rate_limited or unavailable:
                _model_unavailable_until[model_name] = time.monotonic() + MODEL_COOLDOWN_SECONDS
                all_rate_limited = all_rate_limited and rate_limited
                last_error = e
                reason = "rate limit (429)" if rate_limited else "service unavailable (503)"
                if pos + 1 < len(candidate_indices):
                    next_model = REASONING_MODELS[candidate_indices[pos + 1]]
                    logger.warning(
                        f"Model '{model_name}' hit {reason} (cooldown {MODEL_COOLDOWN_SECONDS}s). "
                        f"Falling back to '{next_model}'..."
                    )
                    continue
                logger.error(f"All candidate Gemini/Gemma models failed. Last error on '{model_name}': {e}")
                break
            raise

    if last_error is not None and all_rate_limited:
        raise APILimitError("Gemini")
    raise last_error or RuntimeError("All Gemini/Gemma fallback models failed.")


# -----------------
# 2. Nodes
# -----------------

class QueryFilters(BaseModel):
    optimized_query: str = Field(description="The rewritten search query optimized for embedding and keyword search.")
    metadata_filters: dict = Field(description="Extracted metadata filters like company, year, section, gstin. Keys must match path_metadata keys.")

def parse_query(state: GraphState):
    """
    Uses Groq API (qwen/qwen3.8-27b) to parse the user question into optimized keywords and strict metadata filters.
    """
    logger.info("Parsing user query for metadata extraction...")
    active_doc_id = state.get("active_document_id")
    try:
        llm = ChatGroq(
            model=GROQ_FAST_MODEL,
            groq_api_key=get_groq_api_key() or os.getenv("GROQ_API_KEY"),
            temperature=0
        )
        user_message = state["messages"][-1].content
        
        doc_context = f"\nLocked Document Context:\n- Document ID: {active_doc_id}\n" if active_doc_id else ""
        llm_with_tool = llm.with_structured_output(QueryFilters)
        prompt = (
            f"You are a financial query parser. Analyze this user query and extract an optimized search query "
            f"and any explicit metadata filters (company, year, section, gstin).{doc_context}\n\n"
            f"Query: {user_message}"
        )
        
        parsed = llm_with_tool.invoke(prompt)
        optimized_query = parsed.optimized_query
        filters = parsed.metadata_filters
        logger.info(f"Extracted filters: {filters} (active_document_id: {active_doc_id})")
    except Exception as e:
        if is_rate_limit_error(e):
            logger.error("Groq API limit reached during query parsing.")
            # Standard error message for UI to catch
            optimized_query = "ERROR_API_LIMIT_REACHED: Groq"
            filters = {}
        else:
            logger.error(f"Query parsing failed: {e}")
            optimized_query = state["messages"][-1].content
            filters = {}
    
    return {
        "query": optimized_query, 
        "metadata_filters": filters,
        "active_document_id": active_doc_id,
        "reflection_attempts": state.get("reflection_attempts", 0)
    }

def retrieve(state: GraphState):
    """
    Retrieves documents from Supabase using the RRF RPC function.
    """
    query = state["query"]
    filters = state["metadata_filters"]
    
    if "ERROR_API_LIMIT_REACHED" in query:
        return {"retrieved_docs": [], "retrieved_context": query}

    logger.info(f"Retrieving chunks for query: '{query}' with filters: {filters}")
    
    if not supabase:
        logger.error("Supabase client not initialized.")
        return {"retrieved_docs": [], "retrieved_context": "Supabase client not initialized."}

    from backend.services.ingestion import get_gemini_embeddings_model
    embeddings_model = get_gemini_embeddings_model(task_type="retrieval_query")
    
    max_retries = 3
    query_embedding = None
    for attempt in range(1, max_retries + 1):
        try:
            query_embedding = embeddings_model.embed_query(query)
            break
        except Exception as e:
            if is_rate_limit_error(e):
                if attempt < max_retries:
                    logger.warning(
                        f"Gemini API rate limit hit during embed_query (attempt {attempt}/{max_retries}). Retrying in 5s..."
                    )
                    time.sleep(5)
                    continue
                else:
                    logger.error("Gemini API limit reached during retrieval (embedding) after retries.")
                    return {"retrieved_docs": [], "retrieved_context": "ERROR_API_LIMIT_REACHED: Gemini"}
            else:
                logger.error(f"Failed to embed query: {e}")
                return {"retrieved_docs": [], "retrieved_context": f"Error during retrieval: {str(e)}"}

    try:
        response = supabase.rpc("match_chunks_rrf", {
            "query_text": query,
            "query_embedding": query_embedding,
            "metadata_filter": filters,
            "match_count": 25,
            "rrf_k": 60,
            "filter_document_id": state.get("active_document_id")
        }).execute()
        
        docs = response.data or []
        logger.info(f"Retrieved {len(docs)} raw chunks from Supabase.")
        return {"retrieved_docs": docs}
            
    except Exception as e:
        logger.error(f"Supabase retrieval failed: {e}")
        return {"retrieved_docs": [], "retrieved_context": f"Error during retrieval: {str(e)}"}

def rerank(state: GraphState):
    """
    Reranks the retrieved documents using FlashRank for higher precision.
    """
    query = state["query"]
    docs = state["retrieved_docs"]
    context = state.get("retrieved_context", "")
    
    if "ERROR_API_LIMIT_REACHED" in context:
        return {"retrieved_context": context}
    
    if not docs:
        logger.warning("No documents to rerank.")
        return {"retrieved_context": "No relevant documents found."}
    
    logger.info(f"Reranking {len(docs)} documents using FlashRank...")
    
    try:
        passages = []
        for doc in docs:
            passages.append({
                "id": doc.get("chunk_id"),
                "text": doc.get("content") or "",
                "meta": {
                    "title": doc.get("document_title"),
                    "path": doc.get("path_metadata")
                }
            })
        
        rerank_request = RerankRequest(query=query, passages=passages)
        reranked_results = ranker.rerank(rerank_request)
        
        top_results = reranked_results[:MAX_RERANK_CHUNKS]
        logger.info(f"Reranking complete. Top score: {top_results[0].get('score') if top_results else 'N/A'}")
        
        context_pieces = []
        for res in top_results:
            meta = res.get("meta", {})
            context_pieces.append(
                f"Document: {meta.get('title', 'Unknown')}\n"
                f"Path: {meta.get('path', {})}\n"
                f"Content:\n{res.get('text')}"
            )
        
        retrieved_context = _build_bounded_context(context_pieces, MAX_CONTEXT_TOKENS)
        logger.info(
            f"Prepared bounded context from {len(top_results)} chunks ({_count_tokens(retrieved_context)} tokens)."
        )
        return {"retrieved_context": retrieved_context}
    except Exception as e:
        logger.error(f"FlashRank reranking failed: {e}")
        fallback_pieces = [d.get("content") or "" for d in docs[:MAX_RERANK_CHUNKS]]
        return {"retrieved_context": _build_bounded_context(fallback_pieces, MAX_CONTEXT_TOKENS)}

class Grade(BaseModel):
    is_relevant: bool = Field(description="True if the context contains the answer, False otherwise")

def grade_context(state: GraphState):
    """
    Grade retrieved context relevance using the next available model in REASONING_MODELS
    after the current primary model (e.g. gemma-4-26b-a4b-it when gemma-4-31b-it is available,
    or gemini-3.5-flash-lite when gemma-4-26b-a4b-it is the active primary).
    """
    retry_count = state.get("retry_count", 0) + 1

    if "ERROR_API_LIMIT_REACHED" in state["retrieved_context"]:
        return {"context_is_relevant": True, "retry_count": retry_count} # Bypass to generate_answer to show error

    primary_idx = _get_primary_model_index()
    grade_idx = min(primary_idx + 1, len(REASONING_MODELS) - 1)
    logger.info(
        f"Grading retrieved context relevance using '{REASONING_MODELS[grade_idx]}' "
        f"(active primary: '{REASONING_MODELS[primary_idx]}')..."
    )
    try:
        preview = _build_grading_preview(state["retrieved_context"])
        prompt = f"Does the following context answer the user query?\nQuery: {state['query']}\nContext: {preview}"
        result = _invoke_gemini_with_fallback(prompt, schema=Grade, offset=1)
        is_relevant = result.is_relevant
        logger.info(f"Context relevance grade: {is_relevant}")
    except APILimitError:
        logger.error("Gemini API limit reached across grading fallback models.")
        return {"retrieved_context": "ERROR_API_LIMIT_REACHED: Gemini", "context_is_relevant": True, "retry_count": retry_count}
    except Exception as e:
        logger.error(f"Context grading failed: {e}")
        is_relevant = True
    
    return {"context_is_relevant": is_relevant, "retry_count": retry_count}

def reflect_and_rewrite(state: GraphState):
    """
    If context is poor, reflect on the failure and rewrite the query using the Gemini/Gemma fallback chain.
    """
    logger.info(f"Context irrelevant. Rewriting query (Attempt {state['reflection_attempts'] + 1})...")
    try:
        prompt = f"The previous query '{state['query']}' did not retrieve relevant context. Rewrite it to be more specific or use different keywords."
        result = _invoke_gemini_with_fallback(prompt)
        content = result.content
        new_query = content.strip() if isinstance(content, str) else str(content).strip()
        logger.info(f"New optimized query: '{new_query}'")
    except APILimitError:
        logger.error("Gemini API limit reached across all fallback models during query rewrite.")
        new_query = "ERROR_API_LIMIT_REACHED: Gemini"
    except Exception as e:
        logger.error(f"Query rewrite failed: {e}")
        new_query = state["query"]
    
    return {
        "query": new_query,
        "reflection_attempts": state["reflection_attempts"] + 1
    }

def generate_answer(state: GraphState):
    """
    Generate structured output based on context using the Gemini/Gemma fallback chain, validated.
    """
    context = state["retrieved_context"]
    
    # Handle API Limit propagation
    if "ERROR_API_LIMIT_REACHED" in context:
        provider = context.split(": ", 1)[1].strip()
        final_output = AnswerWithEvidence(
            answer=f"{provider} API limit reached. Add your own {provider} API key for this session or try again later.",
            reasoning=f"API_LIMIT_REACHED:{provider}",
            citations=[]
        )
        return {"final_output": final_output}

    logger.info("Generating final answer with evidence...")
    try:
        prompt = f"Answer the query based ONLY on the context. Provide exact quotes and bounding boxes if present in the context.\nQuery: {state['query']}\nContext: {context}"
        final_output = _invoke_gemini_with_fallback(prompt, schema=AnswerWithEvidence)
        logger.info("Final answer generated.")
    except APILimitError:
        logger.error("Gemini API limit reached across all fallback models during answer generation.")
        final_output = AnswerWithEvidence(
            answer="Gemini API limit reached. Add your own Gemini API key for this session or try again later.",
            reasoning="API_LIMIT_REACHED:Gemini",
            citations=[]
        )
    except Exception as e:
        if _is_unavailable_error(e):
            logger.error(f"All Gemini/Gemma models temporarily unavailable during answer generation: {e}")
            final_output = AnswerWithEvidence(
                answer="All AI reasoning models are currently experiencing high demand. Please try again in a moment.",
                reasoning="",
                citations=[]
            )
        else:
            logger.error(f"Answer generation failed: {e}")
            final_output = AnswerWithEvidence(answer=f"Error generating answer: {str(e)}", reasoning="", citations=[])
    
    return {"final_output": final_output}

# -----------------
# 3. Edges & Graph
# -----------------

def decide_next_step(state: GraphState):
    if state["context_is_relevant"]:
        return "generate_answer"
    if state.get("retry_count", 0) >= 3:
        return "fallback_node"
    return "reflect_and_rewrite"

def fallback_node(state: GraphState):
    """
    Fallback node when maximum retries are reached.
    """
    logger.warning("Max retry count reached. Returning fallback response.")
    final_output = AnswerWithEvidence(
        answer="I cannot find the exact answer in the provided documents.",
        reasoning="Max retry count reached and no relevant context found.",
        citations=[]
    )
    return {"final_output": final_output}

workflow = StateGraph(GraphState)

workflow.add_node("parse_query", parse_query)
workflow.add_node("retrieve", retrieve)
workflow.add_node("rerank", rerank)
workflow.add_node("grade_context", grade_context)
workflow.add_node("reflect_and_rewrite", reflect_and_rewrite)
workflow.add_node("generate_answer", generate_answer)
workflow.add_node("fallback_node", fallback_node)

workflow.set_entry_point("parse_query")
workflow.add_edge("parse_query", "retrieve")
workflow.add_edge("retrieve", "rerank")
workflow.add_edge("rerank", "grade_context")
workflow.add_conditional_edges("grade_context", decide_next_step)
workflow.add_edge("reflect_and_rewrite", "retrieve")
workflow.add_edge("generate_answer", END)
workflow.add_edge("fallback_node", END)

# Compile graph
rag_agent = workflow.compile()