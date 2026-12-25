# FiscalAgent: Financial Report RAG

A full-stack RAG system for querying corporate annual reports in PDF format. It combines local layout-aware PDF extraction (PyMuPDF), contextual chunk summaries (Groq), hybrid dense/full-text search with Reciprocal Rank Fusion (Supabase `pgvector` + `tsvector`), FlashRank reranking, and a 7-node LangGraph Reflexion agent returning structured answers with verbatim source citations and page numbers.

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Frontend** | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, `lucide-react` |
| **Backend** | FastAPI (Python), LangGraph (Reflexion pattern) |
| **Database** | Supabase — Postgres, `pgvector` (HNSW), `tsvector` (GIN) |
| **PDF Extraction** | PyMuPDF (`fitz`) — table extraction + text/image block parsing |
| **Context Summaries** | Groq (`langchain-groq`) — `qwen/qwen3.8-27b` → `openai/gpt-oss-120b` → `openai/gpt-oss-20b` fallback chain |
| **Query Parsing** | Groq (`qwen/qwen3.8-27b`) — structured query rewrite + metadata filter extraction |
| **Reasoning LLM** | Gemini / Gemma (`langchain-google-genai`) — `gemma-4-31b-it` → `gemma-4-26b-a4b-it` → `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` fallback chain |
| **Embeddings** | `models/gemini-embedding-2` — 768-dim dense vectors (`retrieval_document` / `retrieval_query`) |
| **Reranker** | FlashRank — local cross-encoder (top 5 of 25 retrieved, capped at 4,000 tokens) |
| **Security** | Prompt injection defense (`injection_defense.py`: regex + Groq `meta-llama/llama-prompt-guard-2-86m`), token budget middleware (`tiktoken` `cl100k_base`) |
| **Observability** | Langfuse (`@observe`, enabled when `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are set) |
| **Checkpointing** | LangGraph `AsyncPostgresSaver` (falls back to `MemorySaver` if `DATABASE_URL` is missing, placeholder, or unreachable) |

---

## Project Structure

```text
FiscalAgent/
├── backend/
│   ├── api/
│   │   ├── chat.py                # SSE streaming endpoint (POST /api/v1/chat/stream)
│   │   └── documents.py           # Document listing & PDF upload/ingestion endpoints
│   ├── middleware/
│   │   ├── injection_defense.py   # Regex + Groq Llama Prompt Guard sanitization
│   │   └── token_budget.py        # Max input token check (default 4,000 tokens)
│   ├── models/
│   │   └── output.py              # AnswerWithEvidence + Citation Pydantic schemas
│   ├── services/
│   │   ├── graph.py               # 7-node LangGraph Reflexion agent + fallback chains
│   │   └── ingestion.py           # Chunking, Groq summaries, batched Gemini embeddings
│   ├── utils/
│   │   ├── api_keys.py            # ContextVar per-request API key overrides + rate-limit helpers
│   │   ├── logger.py              # Console + rotating file logger (10 MB × 5 backups)
│   │   └── supabase_client.py     # Supabase client initialization
│   ├── main.py                    # FastAPI app, CORS, checkpointer lifespan, /health
│   └── requirements.txt
├── frontend/
│   └── src/
│       ├── app/
│       │   ├── globals.css        # Light/dark theme tokens
│       │   ├── layout.tsx
│       │   └── page.tsx           # Main shell, header, document state, modals
│       └── components/
│           ├── api-keys-modal.tsx # Session-only BYOK overrides (sessionStorage)
│           ├── brand-mark.tsx
│           ├── chat.tsx           # SSE streaming chat UI & source citation cards
│           ├── document-selector.tsx # Document dropdown with session lock indicator
│           └── upload-modal.tsx   # Drag-and-drop PDF upload modal
└── supabase/
    ├── config.toml
    └── migrations/
        └── 20240101_init.sql      # pgvector, GIN FTS, tables, match_chunks_rrf function
```

---

## Ingestion Pipeline

PDF uploads are handled directly by `POST /api/v1/documents/upload` in `backend/api/documents.py`:

1. **Local Extraction (PyMuPDF)** — Opens the uploaded PDF in a temporary file and processes each page:
   - Extracts tables via `page.find_tables()` as `table_row` elements prefixed with `[Page N]`.
   - Extracts text blocks via `page.get_text("blocks")` (skipping blocks with ≥ 50% overlap with already-extracted tables) and labels short uppercase blocks (`< 80` chars) as `heading` and others as `paragraph`.
   - Marks image blocks as `[Page N] [Visual Chart / Image Figure in <file>]` placeholders.
2. **Layout-Aware Chunking (`services/ingestion.py`)**:
   - Groups elements into chunks of up to 15 elements, splitting on headings when a group exceeds 2 elements.
   - Reinjects the active table header row when splitting a table; uses a 3-element sliding overlap for non-table chunks.
   - Serializes tables in an inline pipe-delimited text format (`table: extracted_table` / `row_i: content: ...`) and prefixes headings and paragraphs with their type.
3. **Contextual Summaries (Groq)** — Generates a 1–2 sentence search-oriented summary per chunk concurrently (`MAX_CONCURRENT_REQUESTS = 3`, short chunks `< 120` chars fast-pathed). Falls back across `qwen/qwen3.8-27b` → `openai/gpt-oss-120b` → `openai/gpt-oss-20b` with 20s/40s backoff on rate limits.
4. **Batched Embeddings (Gemini)** — Embeds `"Context: <summary>\n\n<chunk>"` strings using `models/gemini-embedding-2` (768-dim, `retrieval_document`) in batches of 20 with a 2.5s delay between batches and up to 5 exponential-backoff retries.
5. **Persistence & Cleanup** — Inserts chunks into Supabase `document_chunks` in batches of 100. The temporary PDF file is removed after ingestion, and orphaned `documents` rows are deleted if ingestion fails.

> **Note:** Uploaded PDFs are discarded after text/table extraction. The UI renders source citations as inline cards with verbatim excerpts and page numbers rather than a side-by-side PDF viewer.

---

## Query & Retrieval Pipeline (LangGraph Reflexion Agent)

The compiled `rag_agent` in `backend/services/graph.py` executes 7 nodes:

```text
parse_query → retrieve → rerank → grade_context
                  ↑                     |
                  └── reflect_and_rewrite ┘  (if irrelevant, max 3 retries)
                                        |
                             generate_answer / fallback_node → END
```

| Node | Model / Component | Role |
|---|---|---|
| `parse_query` | Groq `qwen/qwen3.8-27b` | Extracts `optimized_query` + `metadata_filters` (`company`, `year`, `section`, `gstin`) via structured output |
| `retrieve` | `gemini-embedding-2` + Supabase RPC | Embeds query (`retrieval_query`, up to 3 retries on 429) and calls `match_chunks_rrf` for 25 candidates |
| `rerank` | FlashRank (local) | Cross-encodes candidates, keeps top 5 (`MAX_RERANK_CHUNKS`), caps combined context at 4,000 tokens |
| `grade_context` | Next available model in `REASONING_MODELS` (`offset=1`) | Binary relevance check on truncated previews (700 chars/chunk) |
| `reflect_and_rewrite` | `REASONING_MODELS` fallback chain | Rewrites query with different keywords and loops back to `retrieve` |
| `generate_answer` | `REASONING_MODELS` fallback chain | Generates structured `AnswerWithEvidence` (`answer`, `reasoning`, `citations`) |
| `fallback_node` | — | Returns a fallback response after 3 failed retries |

Models returning HTTP `429` (rate limit) or `503` (unavailable) are placed on a 60-second cooldown while requests fail over to the next model in `REASONING_MODELS`.

### Hybrid Search (RRF)
`match_chunks_rrf` in Supabase fuses:
- **Dense retrieval** — cosine distance via HNSW index on `embedding VECTOR(768)`
- **Sparse retrieval** — full-text search via GIN index on `fts TSVECTOR`

Scores are combined using Reciprocal Rank Fusion: `score(d) = Σ 1 / (k + rank_d)` with `k = 60`.

---

## Output Schema

Defined in `backend/models/output.py`:

```python
class Citation(BaseModel):
    exact_quote: str         # Verbatim quote from the document
    bounding_box: List[int]  # [ymin, xmin, ymax, xmax] coordinates
    page_number: int | None  # Page number if available

class AnswerWithEvidence(BaseModel):
    answer: str
    reasoning: str
    citations: List[Citation]
```

> **Note:** `bounding_boxes` extracted by PyMuPDF are stored in Supabase, but the current query path only forwards chunk text, document title, and `path_metadata` to the reasoning model. The frontend displays each citation's `exact_quote`, optional `section_name`, and `page_number`.

---

## API Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/v1/chat/stream` | SSE streaming chat backed by LangGraph `astream_events` (`v2`) |
| `GET` | `/api/v1/documents` | Lists ingested documents ordered by `created_at` descending |
| `POST` | `/api/v1/documents/upload` | Uploads and ingests a PDF (returns `429` with `API_LIMIT_REACHED` on quota exhaustion) |
| `GET` | `/health` | Health check |

Both `/chat/stream` and `/documents/upload` accept optional per-request API key override headers:
- `X-Gemini-Api-Key`
- `X-Groq-Api-Key`

The frontend stores user-supplied overrides only in `sessionStorage` for the current browser tab and prompts for them automatically if a server key hits a rate limit.

`/api/v1/chat/stream` also enforces:
1. **Token budget** — rejects prompts over 4,000 tokens (`HTTP 413`).
2. **Injection defense** — regex filter plus Groq `meta-llama/llama-prompt-guard-2-86m` check (`HTTP 400`).
3. **Session locking** — locks each conversation thread to the first `active_document_id` used in that session.

---

## Setup Instructions

### 1. Environment Variables
Create a `.env` file in the project root:

```env
GEMINI_API_KEY=...
GROQ_API_KEY=...
SUPABASE_URL=...
SUPABASE_SERVICE_ROLE_KEY=...
DATABASE_URL=postgresql://...   # Optional; falls back to in-memory MemorySaver if unset

# Optional observability (Langfuse)
LANGFUSE_PUBLIC_KEY=...
LANGFUSE_SECRET_KEY=...
```

### 2. Database
Run `supabase/migrations/20240101_init.sql` against your Supabase Postgres database (SQL Editor or `psql`):

```bash
psql "$DATABASE_URL" -f supabase/migrations/20240101_init.sql
```

### 3. Backend
Run from the project root so `backend.*` imports resolve cleanly:

```bash
python -m venv venv
.\venv\Scripts\Activate.ps1   # On macOS/Linux: source venv/bin/activate
pip install -r backend/requirements.txt
uvicorn backend.main:app --reload
```

The API runs on `http://localhost:8000` (CORS is configured for `http://localhost:3000`).

### 4. Frontend
```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000`, upload a PDF via the **Upload PDF** modal, select it from the document dropdown, and ask questions.
