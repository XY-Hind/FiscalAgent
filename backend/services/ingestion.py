import os
import time
import random
import asyncio
import concurrent.futures
from typing import List, Dict, Any
from pydantic import BaseModel, Field
from langchain_google_genai import GoogleGenerativeAIEmbeddings
from langchain_groq import ChatGroq
from backend.utils.logger import logger
from backend.utils.api_keys import (
    APILimitError,
    get_gemini_api_key,
    get_groq_api_key,
    is_rate_limit_error,
)

class ChunkResult(BaseModel):
    text: str
    context_string: str
    embedding: List[float]
    path_metadata: Dict[str, Any] = Field(default_factory=dict)
    bounding_boxes: List[list] | None = None

class StructuralElement(BaseModel):
    text: str
    bounding_box: List[int]
    type: str # "paragraph" | "table_row" | "heading"

def get_gemini_embeddings_model(task_type: str, api_key: str | None = None):
    return GoogleGenerativeAIEmbeddings(
        model="models/gemini-embedding-2",
        google_api_key=get_gemini_api_key(api_key) or os.getenv("GEMINI_API_KEY"),
        task_type=task_type,
        output_dimensionality=768
    )

# 1. Groq context model fallback chain
GROQ_CONTEXT_MODELS = ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "openai/gpt-oss-20b"]


def _build_groq_clients(api_key: str | None) -> Dict[str, ChatGroq]:
    clients: Dict[str, ChatGroq] = {}
    if not api_key:
        return clients
    for model_name in GROQ_CONTEXT_MODELS:
        try:
            clients[model_name] = ChatGroq(
                model=model_name,
                groq_api_key=api_key
            )
        except Exception as e:
            logger.error(f"Failed to initialize Groq LLM '{model_name}': {e}")
    return clients


_default_groq_clients: Dict[str, ChatGroq] = _build_groq_clients(os.getenv("GROQ_API_KEY"))

def _is_daily_limit_error(error_msg: str) -> bool:
    """Detect exhausted daily request/token quota (RPD/TPD) vs transient RPM/TPM limits."""
    lower = error_msg.lower()
    return any(
        marker in lower
        for marker in ("requests per day", "(rpd)", "tokens per day", "(tpd)")
    )

# 2. Smart Rate Limiter for the Free Tier
MAX_CONCURRENT_REQUESTS = 3

async def _async_generate_single_context(
    clients: Dict[str, ChatGroq],
    semaphore: asyncio.Semaphore,
    batch_state: Dict[str, int],
    document_title: str,
    raw_chunk: str,
    max_retries: int = 3
) -> str:
    """Asynchronously generates a context string with model fallback and backoff for 429 limits."""
    # Fast-path check: skip LLM call for brief chunks (headers, captions, short notes)
    if len(raw_chunk.strip()) < 120:
        return f"Section from {document_title}"

    if not clients:
        return ""

    prompt = (
        f"You are a financial analyst. Below is a chunk of text from the document '{document_title}'.\n"
        f"Provide a concise 1-2 sentence summary that situates this chunk within the broader document context "
        f"to improve search accuracy. Do not repeat the text. Focus on entities, dates, and core financial themes.\n\n"
        f"Chunk Content:\n{raw_chunk}\n\n"
        f"Context Summary:"
    )

    hit_rate_limit = False
    while batch_state["model_idx"] < len(GROQ_CONTEXT_MODELS):
        current_idx = batch_state["model_idx"]
        model_name = GROQ_CONTEXT_MODELS[current_idx]
        active_llm = clients.get(model_name)
        if not active_llm:
            batch_state["model_idx"] = current_idx + 1
            continue

        switched_model = False
        for attempt in range(max_retries):
            # The semaphore prevents bursting the API by holding chunks in a queue
            async with semaphore:
                try:
                    # Tiny baseline delay to prevent sudden spikes
                    await asyncio.sleep(0.5)
                    response = await active_llm.ainvoke(prompt)
                    return response.content.strip() if response.content else ""

                except Exception as e:
                    error_msg = str(e)
                    if is_rate_limit_error(error_msg):
                        hit_rate_limit = True
                        if _is_daily_limit_error(error_msg) and batch_state["model_idx"] + 1 < len(GROQ_CONTEXT_MODELS):
                            next_idx = batch_state["model_idx"] + 1
                            next_model = GROQ_CONTEXT_MODELS[next_idx]
                            logger.warning(
                                f"Groq limit reached on '{model_name}'. Switching to fallback model '{next_model}'..."
                            )
                            batch_state["model_idx"] = next_idx
                            switched_model = True
                            break
                        if attempt < max_retries - 1:
                            # Wait 20 seconds, then 40 seconds to let the Groq RPM/TPM limit reset
                            wait_time = (attempt + 1) * 20
                            logger.warning(
                                f"Groq Free Tier limit hit on '{model_name}'. Yielding for {wait_time}s before retry..."
                            )
                            await asyncio.sleep(wait_time)
                            continue
                        else:
                            if batch_state["model_idx"] + 1 < len(GROQ_CONTEXT_MODELS):
                                next_idx = batch_state["model_idx"] + 1
                                next_model = GROQ_CONTEXT_MODELS[next_idx]
                                logger.warning(
                                    f"Groq retries exhausted on '{model_name}'. Switching to fallback model '{next_model}'..."
                                )
                                batch_state["model_idx"] = next_idx
                                switched_model = True
                                break
                            logger.error(f"Groq API limit reached on '{model_name}'. Max retries exhausted.")
                            raise APILimitError(
                                provider="Groq",
                                message="Groq API limit reached during PDF ingestion. Add your own Groq API key for this session and try again."
                            )

                    logger.error(f"Context generation failed on '{model_name}': {e}")
                    return ""

        if not switched_model:
            break

    if hit_rate_limit:
        raise APILimitError(
            provider="Groq",
            message="Groq API limit reached during PDF ingestion. Add your own Groq API key for this session and try again."
        )
    return ""

async def _async_batch_generate_context(
    document_title: str,
    raw_chunks: List[str],
    groq_api_key: str | None = None
) -> List[str]:
    """Fires requests concurrently under a per-batch semaphore with isolated fallback state."""
    override_key = get_groq_api_key(groq_api_key)
    clients = _build_groq_clients(override_key) if override_key else _default_groq_clients
    semaphore = asyncio.Semaphore(MAX_CONCURRENT_REQUESTS)
    batch_state = {"model_idx": 0}
    tasks = [
        _async_generate_single_context(clients, semaphore, batch_state, document_title, chunk)
        for chunk in raw_chunks
    ]
    return await asyncio.gather(*tasks)

def process_structural_elements(
    document_title: str,
    elements: List[StructuralElement],
    path_metadata: Dict[str, Any],
    groq_api_key: str | None = None,
    gemini_api_key: str | None = None
) -> List[ChunkResult]:
    """
    Robust layout-aware grouping logic. 
    Groups structural elements based on type, spatial proximity, and semantic flow.
    Applies Header Injection for tables and Sliding Window Overlap for paragraphs.
    Batches API requests asynchronously with backoff, then batches embeddings.
    """
    logger.info(f"Processing {len(elements)} structural elements for '{document_title}'")
    embeddings_model = get_gemini_embeddings_model(task_type="retrieval_document", api_key=gemini_api_key)
    results = []
    
    grouped_chunks = []
    current_group = []
    
    # Track the active table header to inject if a table gets split
    current_table_header = None
    
    for i, el in enumerate(elements):
        if el.type == "table_row":
            if i == 0 or elements[i-1].type != "table_row":
                current_table_header = el
        else:
            current_table_header = None

        if el.type == "heading" and len(current_group) > 2:
            grouped_chunks.append(list(current_group))
            current_group = []
            
        current_group.append(el)
        
        if len(current_group) >= 15:
            grouped_chunks.append(list(current_group))
            
            # Smart split logic
            if el.type == "table_row" and current_table_header:
                current_group = [current_table_header]
            else:
                current_group = list(current_group[-3:])
            
    if current_group:
        grouped_chunks.append(current_group)
        
    logger.info(f"Grouped elements into {len(grouped_chunks)} chunks.")

    # Prepare all text blocks
    encoded_texts = []
    chunk_bboxes_list = []
    
    for chunk in grouped_chunks:
        table_rows = [e for e in chunk if e.type == "table_row"]
        others = [e for e in chunk if e.type != "table_row"]
        
        toon_parts = []
        for item in others:
            if item.type == "heading":
                toon_parts.append(f"heading: {item.text}")
            else:
                toon_parts.append(f"paragraph: {item.text}")
                
        if table_rows:
            toon_parts.append(
                "table: extracted_table\n"
                + "\n".join(f"  row_{i}: content: {tr.text}" for i, tr in enumerate(table_rows))
            )
            
        encoded_texts.append("\n".join(toon_parts))
        chunk_bboxes_list.append([e.bounding_box for e in chunk])

    # Run asynchronous context generation concurrently
    logger.info("Generating contextual summaries concurrently via Groq...")
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None

    if loop and loop.is_running():
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            context_strings = pool.submit(
                asyncio.run,
                _async_batch_generate_context(document_title, encoded_texts, groq_api_key=groq_api_key)
            ).result()
    else:
        context_strings = asyncio.run(
            _async_batch_generate_context(document_title, encoded_texts, groq_api_key=groq_api_key)
        )

    # Recombine the concurrent results
    pending_chunks = []
    enriched_texts = []
    
    for idx, encoded_text in enumerate(encoded_texts):
        context_str = context_strings[idx]
        enriched_text = f"Context: {context_str}\n\n{encoded_text}"
        
        pending_chunks.append({
            "text": encoded_text,
            "context_string": context_str,
            "bounding_boxes": chunk_bboxes_list[idx]
        })
        enriched_texts.append(enriched_text)

    logger.info("Batch generating embeddings using Gemini Embedding 2 (gemini-embedding-2)...")
    batch_size = 20
    batch_delay_seconds = 2.5
    max_retries = 5
    total_batches = (len(enriched_texts) + batch_size - 1) // batch_size

    for i in range(0, len(enriched_texts), batch_size):
        batch_num = (i // batch_size) + 1
        batch_texts = enriched_texts[i:i + batch_size]
        batch_successful = False

        for attempt in range(1, max_retries + 1):
            try:
                vectors = embeddings_model.embed_documents(batch_texts)

                for j, vector in enumerate(vectors):
                    chunk_data = pending_chunks[i + j]
                    results.append(
                        ChunkResult(
                            text=chunk_data["text"],
                            context_string=chunk_data["context_string"],
                            embedding=vector,
                            path_metadata=path_metadata,
                            bounding_boxes=chunk_data["bounding_boxes"]
                        )
                    )
                logger.info(f"Embedded batch {batch_num}/{total_batches} ({len(results)}/{len(enriched_texts)} chunks)")
                batch_successful = True
                break

            except Exception as e:
                if is_rate_limit_error(e):
                    if attempt < max_retries:
                        wait_time = (15 * (2 ** (attempt - 1))) + random.uniform(1.0, 3.0)
                        logger.warning(
                            f"Gemini rate limit hit on batch {batch_num}/{total_batches} "
                            f"(attempt {attempt}/{max_retries}). Waiting {wait_time:.2f}s before retry..."
                        )
                        time.sleep(wait_time)
                        continue
                    else:
                        logger.error(f"Gemini API limit reached after {max_retries} retries on batch {batch_num}.")
                        raise APILimitError(
                            provider="Gemini",
                            message="Gemini API limit reached during PDF ingestion. Add your own Gemini API key for this session and try again."
                        )
                else:
                    logger.error(f"Failed to generate embeddings for batch {batch_num}: {e}")
                    raise RuntimeError(f"Embedding batch {batch_num}/{total_batches} failed with unexpected error: {e}")

        if not batch_successful:
            raise RuntimeError(f"Failed to embed batch {batch_num}/{total_batches}.")

        # Add delay between batches to prevent hitting RPM/TPM rate limits (skip sleep after final batch)
        if batch_num < total_batches:
            time.sleep(batch_delay_seconds)

    logger.info(f"Successfully processed {len(results)} chunks for '{document_title}'")
    return results

def process_document_text(
    document_title: str,
    full_text: str,
    path_metadata: Dict[str, Any],
    groq_api_key: str | None = None,
    gemini_api_key: str | None = None
) -> List[ChunkResult]:
    """
    Fallback entry point. Converts raw text to basic structural elements if needed.
    """
    lines = full_text.split('\n')
    elements = []
    for line in lines:
        if not line.strip(): continue
        
        el_type = "paragraph"
        if len(line.strip()) < 60 and line.strip().isupper():
            el_type = "heading"
            
        elements.append(StructuralElement(
            text=line.strip(),
            bounding_box=[0,0,0,0], 
            type=el_type
        ))
        
    return process_structural_elements(
        document_title,
        elements,
        path_metadata,
        groq_api_key=groq_api_key,
        gemini_api_key=gemini_api_key
    )