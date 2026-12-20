"use client";

import { FileText, Upload, ChevronDown, Lock } from "lucide-react";
import type { DocumentItem } from "@/app/page";

interface DocumentSelectorProps {
  documents: DocumentItem[];
  activeDocumentId: string | null;
  setActiveDocumentId: (id: string) => void;
  onOpenUpload: () => void;
  isLocked: boolean;
}

export function DocumentSelector({
  documents,
  activeDocumentId,
  setActiveDocumentId,
  onOpenUpload,
  isLocked,
}: DocumentSelectorProps) {
  if (isLocked) {
    const activeDoc = documents.find((d) => d.id === activeDocumentId);
    const docName = activeDoc ? activeDoc.title || activeDoc.file_name || "Untitled report" : "All documents";

    return (
      <div className="flex items-center gap-2 h-8 px-3 rounded-lg bg-card border border-hairline border-l-2 border-l-accent-rule text-[12px] text-fg-secondary">
        <Lock size={16} strokeWidth={1.5} className="shrink-0 text-accent" aria-hidden="true" />
        <span className="truncate">
          Locked to <span className="font-medium text-fg">{docName}</span>
        </span>
        <span className="ml-auto shrink-0 font-mono text-[12px] text-fg-muted hidden sm:inline">
          New chat to switch
        </span>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-2">
      <div className="relative flex items-center flex-1 max-w-sm h-8 rounded-lg bg-card border border-hairline hover:border-hairline-strong transition-[border-color] duration-150 ease-[var(--ease-out-quart)]">
        <FileText
          size={16}
          strokeWidth={1.5}
          className="text-fg-muted ml-2 shrink-0 pointer-events-none"
          aria-hidden="true"
        />
        <select
          value={activeDocumentId || ""}
          onChange={(e) => setActiveDocumentId(e.target.value)}
          aria-label="Select document scope"
          className="w-full h-full bg-transparent border-none outline-none pl-2 pr-8 text-[13px] font-medium text-fg cursor-pointer appearance-none rounded-lg focus-visible:outline-none truncate"
        >
          <option value="" className="bg-card text-fg">
            All documents
          </option>
          {documents.map((doc) => (
            <option key={doc.id} value={doc.id} className="bg-card text-fg">
              {doc.title || doc.file_name}
              {doc.fiscal_year ? ` · FY ${doc.fiscal_year}` : ""}
            </option>
          ))}
        </select>
        <ChevronDown
          size={16}
          strokeWidth={1.5}
          className="text-fg-muted absolute right-2 pointer-events-none"
          aria-hidden="true"
        />
      </div>

      <button
        type="button"
        onClick={onOpenUpload}
        className="h-8 px-3 rounded-lg shrink-0 inline-flex items-center gap-2 text-[13px] font-medium text-fg-secondary bg-card border border-hairline hover:bg-raised hover:text-fg hover:border-hairline-strong active:scale-[0.98] transition-[background-color,color,border-color,transform] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
      >
        <Upload size={16} strokeWidth={1.5} aria-hidden="true" />
        <span>Upload PDF</span>
      </button>
    </div>
  );
}
