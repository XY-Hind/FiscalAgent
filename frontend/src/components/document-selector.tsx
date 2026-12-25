"use client";

import { FileText, ChevronDown, Lock } from "lucide-react";
import type { DocumentItem } from "@/app/page";

interface DocumentSelectorProps {
  documents: DocumentItem[];
  activeDocumentId: string | null;
  setActiveDocumentId: (id: string) => void;
  isLocked: boolean;
}

export function DocumentSelector({
  documents,
  activeDocumentId,
  setActiveDocumentId,
  isLocked,
}: DocumentSelectorProps) {
  if (isLocked) {
    const activeDoc = documents.find((d) => d.id === activeDocumentId);
    const docName = activeDoc ? activeDoc.title || activeDoc.file_name || "Untitled report" : "Selected report";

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
    <div className="flex items-center gap-2">
      <div className="relative flex items-center flex-1 max-w-sm h-8 rounded-lg bg-card border border-hairline hover:border-hairline-strong focus-within:border-accent focus-within:ring-3 focus-within:ring-accent/20 transition-[border-color,box-shadow] duration-150 ease-[var(--ease-out-quart)]">
        <FileText
          size={16}
          strokeWidth={1.5}
          className="text-fg-muted ml-2 shrink-0 pointer-events-none"
          aria-hidden="true"
        />
        <select
          value={documents.length > 0 ? activeDocumentId || "" : ""}
          onChange={(e) => setActiveDocumentId(e.target.value)}
          disabled={documents.length === 0}
          aria-label="Select document scope"
          className="w-full h-full bg-transparent border-none outline-none pl-2 pr-8 text-[13px] font-medium text-fg cursor-pointer disabled:cursor-not-allowed disabled:text-fg-muted appearance-none rounded-lg focus-visible:outline-none truncate"
        >
          {documents.length === 0 ? (
            <option value="" disabled className="bg-card text-fg-muted">
              No reports available
            </option>
          ) : (
            documents.map((doc) => (
              <option key={doc.id} value={doc.id} className="bg-card text-fg">
                {doc.title || doc.file_name}
                {doc.fiscal_year ? ` · FY ${doc.fiscal_year}` : ""}
              </option>
            ))
          )}
        </select>
        <ChevronDown
          size={16}
          strokeWidth={1.5}
          className="text-fg-muted absolute right-2 pointer-events-none"
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
