"use client";

import { useState, useEffect, useCallback } from "react";
import { Chat } from "@/components/chat";
import { BrandMark } from "@/components/brand-mark";
import { Moon, Sun, SquarePen } from "lucide-react";
import { UploadModal } from "@/components/upload-modal";

export interface DocumentItem {
  id: string;
  title?: string;
  file_name?: string;
  fiscal_year?: number | null;
}

export default function Home() {
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [activeDocumentId, setActiveDocumentId] = useState<string | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [hasMessages, setHasMessages] = useState(false);
  const [resetSignal, setResetSignal] = useState(0);

  useEffect(() => {
    const root = document.documentElement;
    if (isDarkMode) {
      root.classList.add("dark");
      root.classList.remove("light");
    } else {
      root.classList.remove("dark");
      root.classList.add("light");
    }
  }, [isDarkMode]);

  const fetchDocuments = useCallback(async () => {
    try {
      const res = await fetch("http://localhost:8000/api/v1/documents");
      if (res.ok) {
        const data = await res.json();
        const docs: DocumentItem[] = data.documents || [];
        setDocuments(docs);
        setActiveDocumentId((prev) => (!prev && docs.length > 0 ? docs[0].id : prev));
      }
    } catch (e) {
      console.error("Failed to fetch documents", e);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadInitialDocuments() {
      try {
        const res = await fetch("http://localhost:8000/api/v1/documents");
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (cancelled) return;
        const docs: DocumentItem[] = data.documents || [];
        setDocuments(docs);
        setActiveDocumentId((prev) => (!prev && docs.length > 0 ? docs[0].id : prev));
      } catch (e) {
        if (!cancelled) {
          console.error("Failed to fetch documents", e);
        }
      }
    }

    void loadInitialDocuments();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleUploadComplete = (documentId: string) => {
    setIsUploadModalOpen(false);
    fetchDocuments().then(() => {
      setActiveDocumentId(documentId);
    });
  };

  const handleNewChat = () => {
    setResetSignal((n) => n + 1);
  };

  return (
    <main className="flex flex-col h-screen w-full bg-bg text-fg">
      <header className="flex items-center justify-between h-14 px-6 shrink-0 bg-bg border-b border-hairline">
        <div className="flex items-center gap-2">
          <BrandMark />
          <span className="text-[16px] font-medium leading-none tracking-[-0.01em] text-fg">
            FiscalAgent
          </span>
        </div>

        <div className="flex items-center gap-2">
          {hasMessages && (
            <button
              type="button"
              onClick={handleNewChat}
              className="h-8 px-3 rounded-lg inline-flex items-center gap-2 text-[13px] font-medium text-fg-secondary border border-hairline bg-card hover:bg-raised hover:text-fg active:scale-[0.98] transition-[background-color,color,border-color,transform] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
            >
              <SquarePen size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>New chat</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsDarkMode((prev) => !prev)}
            className="h-8 w-8 rounded-lg inline-flex items-center justify-center text-fg-secondary hover:bg-raised hover:text-fg active:scale-[0.98] transition-[background-color,color,transform] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
            aria-label={isDarkMode ? "Switch to light theme" : "Switch to dark theme"}
            title={isDarkMode ? "Light theme" : "Dark theme"}
          >
            {isDarkMode ? (
              <Sun size={16} strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <Moon size={16} strokeWidth={1.5} aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-hidden relative">
        <Chat
          activeDocumentId={activeDocumentId}
          setActiveDocumentId={setActiveDocumentId}
          documents={documents}
          onOpenUpload={() => setIsUploadModalOpen(true)}
          onHasMessagesChange={setHasMessages}
          resetSignal={resetSignal}
        />
      </div>

      {isUploadModalOpen && (
        <UploadModal
          onClose={() => setIsUploadModalOpen(false)}
          onUploadComplete={handleUploadComplete}
        />
      )}
    </main>
  );
}
