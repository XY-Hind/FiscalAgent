import os
import shutil
import uuid
import tempfile
import fitz  # PyMuPDF
from typing import List
from fastapi import APIRouter, File, Header, UploadFile, HTTPException
from fastapi.responses import JSONResponse

from backend.utils.api_keys import APILimitError
from backend.utils.logger import logger
from backend.utils.supabase_client import supabase
from backend.services.ingestion import (
    process_document_text,
    process_structural_elements,
    StructuralElement
)

router = APIRouter(prefix="/documents", tags=["documents"])

def _overlaps_table(block_rect: List[int], table_bboxes: List[List[int]], threshold: float = 0.5) -> bool:
    """Check if block overlaps significantly (>= threshold) with any extracted table."""
    bx0, by0, bx1, by1 = block_rect
    b_area = max(1.0, float((bx1 - bx0) * (by1 - by0)))
    for tx0, ty0, tx1, ty1 in table_bboxes:
        ix0 = max(bx0, tx0)
        iy0 = max(by0, ty0)
        ix1 = min(bx1, tx1)
        iy1 = min(by1, ty1)
        if ix1 > ix0 and iy1 > iy0:
            inter_area = float((ix1 - ix0) * (iy1 - iy0))
            if (inter_area / b_area) >= threshold:
                return True
    return False

@router.get("", response_model=dict)
async def get_documents():
    if not supabase:
        raise HTTPException(status_code=500, detail="Supabase not configured")
    try:
        response = supabase.table("documents").select("*").order("created_at", desc=True).execute()
        return {"documents": response.data}
    except Exception as e:
        logger.error(f"Error fetching documents: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/upload")
def upload_document(
    file: UploadFile = File(...),
    x_groq_api_key: str | None = Header(default=None, alias="X-Groq-Api-Key"),
    x_gemini_api_key: str | None = Header(default=None, alias="X-Gemini-Api-Key"),
):
    if not supabase:
        raise HTTPException(status_code=500, detail="Supabase not configured")

    if not file.filename.endswith('.pdf'):
        raise HTTPException(status_code=400, detail="Only PDF files are supported")

    # Cross-platform temp file
    temp_dir = tempfile.gettempdir()
    temp_path = os.path.join(temp_dir, f"{uuid.uuid4()}_{file.filename}")
    with open(temp_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    doc_id = None
    try:
        # Step 1: Create Document Entry in Supabase
        doc_res = supabase.table("documents").insert({
            "title": file.filename,
            "file_name": file.filename,
            "is_preloaded": False
        }).execute()
        
        doc_id = doc_res.data[0]["id"]
        
        # Step 2: Layout-aware extraction with PyMuPDF
        elements: List[StructuralElement] = []
        full_text = ""

        with fitz.open(temp_path) as doc:
            for page_num, page in enumerate(doc, start=1):
                full_text += page.get_text() + "\n"
                page_tables: List[List[int]] = []

                # 1. Extract tables
                try:
                    tabs = page.find_tables()
                    if tabs and tabs.tables:
                        for table in tabs.tables:
                            table_bbox = [int(c) for c in table.bbox]
                            page_tables.append(table_bbox)
                            extracted_rows = table.extract()
                            for row in extracted_rows:
                                non_empty = [str(c).strip() for c in row if c is not None and str(c).strip()]
                                if non_empty:
                                    elements.append(
                                        StructuralElement(
                                            text=f"[Page {page_num}] " + " | ".join(non_empty),
                                            bounding_box=table_bbox,
                                            type="table_row"
                                        )
                                    )
                except Exception as e:
                    logger.warning(f"Table extraction failed on page {page_num}: {e}")

                # 2. Extract text blocks and figure blocks
                try:
                    blocks = page.get_text("blocks")
                    for block in blocks:
                        # (x0, y0, x1, y1, text, block_no, block_type)
                        x0, y0, x1, y1 = block[:4]
                        block_bbox = [int(x0), int(y0), int(x1), int(y1)]
                        block_type = block[6] if len(block) > 6 else 0

                        if block_type == 0:
                            # Skip text blocks substantially overlapping with extracted tables
                            if _overlaps_table(block_bbox, page_tables, threshold=0.5):
                                continue
                            text = block[4].strip() if len(block) > 4 else ""
                            if not text:
                                continue
                            el_type = "heading" if (len(text) < 80 and text.isupper()) else "paragraph"
                            elements.append(
                                StructuralElement(
                                    text=f"[Page {page_num}] {text}",
                                    bounding_box=block_bbox,
                                    type=el_type
                                )
                            )
                        elif block_type == 1:
                            elements.append(
                                StructuralElement(
                                    text=f"[Page {page_num}] [Visual Chart / Image Figure in {file.filename}]",
                                    bounding_box=block_bbox,
                                    type="paragraph"
                                )
                            )
                except Exception as e:
                    logger.warning(f"Block extraction failed on page {page_num}: {e}")

        path_metadata = {
            "document_id": doc_id,
            "file_name": file.filename
        }
        
        # Process and get chunks (structural elements preferred)
        if elements:
            chunks = process_structural_elements(
                file.filename,
                elements,
                path_metadata,
                groq_api_key=x_groq_api_key,
                gemini_api_key=x_gemini_api_key,
            )
        else:
            chunks = process_document_text(
                file.filename,
                full_text,
                path_metadata,
                groq_api_key=x_groq_api_key,
                gemini_api_key=x_gemini_api_key,
            )

        if not chunks:
            raise ValueError(f"No chunks extracted from document: {file.filename}")

        # Step 3: Batch Insert Chunks into Supabase (100 rows per call)
        rows_to_insert = [
            {
                "document_id": doc_id,
                "content": chunk.text,
                "context_string": chunk.context_string,
                "embedding": chunk.embedding,
                "path_metadata": chunk.path_metadata or path_metadata,
                "file_name": file.filename,
                "is_preloaded": False,
                "bounding_boxes": chunk.bounding_boxes
            }
            for chunk in chunks
        ]
        
        insert_batch_size = 100
        for i in range(0, len(rows_to_insert), insert_batch_size):
            batch = rows_to_insert[i:i + insert_batch_size]
            supabase.table("document_chunks").insert(batch).execute()

        logger.info(f"Successfully ingested document {doc_id} with {len(rows_to_insert)} chunks.")
        return {"status": "success", "document_id": doc_id}
    except APILimitError as e:
        if doc_id:
            try:
                logger.warning(f"Cleaning up orphaned document {doc_id} due to {e.provider} API limit...")
                supabase.table("documents").delete().eq("id", doc_id).execute()
            except Exception as cleanup_err:
                logger.error(f"Failed to cleanup orphaned document {doc_id}: {cleanup_err}")
        logger.error(f"{e.provider} API limit reached during upload: {e.message}")
        return JSONResponse(
            status_code=429,
            content={
                "code": "API_LIMIT_REACHED",
                "provider": e.provider,
                "detail": e.message,
            },
        )
    except Exception as e:
        if doc_id:
            try:
                logger.warning(f"Cleaning up orphaned document {doc_id} due to upload failure...")
                supabase.table("documents").delete().eq("id", doc_id).execute()
            except Exception as cleanup_err:
                logger.error(f"Failed to cleanup orphaned document {doc_id}: {cleanup_err}")
        logger.error(f"Error processing upload: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except Exception as cleanup_file_err:
                logger.warning(f"Failed to remove temp file {temp_path}: {cleanup_file_err}")
