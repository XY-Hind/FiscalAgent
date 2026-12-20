"use client";

import { useState, useEffect, useCallback, useSyncExternalStore } from "react";
import { Chat } from "@/components/chat";
import { BrandMark } from "@/components/brand-mark";
import { Moon, Sun, SquarePen, KeyRound } from "lucide-react";
import { UploadModal } from "@/components/upload-modal";
import {
  ApiKeysModal,
  SESSION_STORAGE_KEYS,
  type ApiProvider,
  type SessionApiKeys,
} from "@/components/api-keys-modal";

export interface DocumentItem {
  id: string;
  title?: string;
  file_name?: string;
  fiscal_year?: number | null;
}

const API_KEYS_EVENT = "fiscalagent-api-keys-change";

function subscribeSessionApiKeys(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(API_KEYS_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(API_KEYS_EVENT, callback);
  };
}

function getSessionApiKeysSnapshot(): string {
  try {
    const gemini = sessionStorage.getItem(SESSION_STORAGE_KEYS.gemini) || "";
    const groq = sessionStorage.getItem(SESSION_STORAGE_KEYS.groq) || "";
    return `${gemini}\n${groq}`;
  } catch {
    return "\n";
  }
}

export default function Home() {
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [activeDocumentId, setActiveDocumentId] = useState<string | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [isApiKeysModalOpen, setIsApiKeysModalOpen] = useState(false);
  const [apiKeysPromptProvider, setApiKeysPromptProvider] = useState<ApiProvider | null>(null);
  const [hasMessages, setHasMessages] = useState(false);
  const [resetSignal, setResetSignal] = useState(0);

  const storedKeysSnapshot = useSyncExternalStore(
    subscribeSessionApiKeys,
    getSessionApiKeysSnapshot,
    () => "\n"
  );
  const [storedGemini = "", storedGroq = ""] = storedKeysSnapshot.split("\n");
  const apiKeys: SessionApiKeys = { gemini: storedGemini, groq: storedGroq };

  const handleSaveApiKeys = useCallback((nextKeys: SessionApiKeys) => {
    try {
      if (nextKeys.gemini) {
        sessionStorage.setItem(SESSION_STORAGE_KEYS.gemini, nextKeys.gemini);
      } else {
        sessionStorage.removeItem(SESSION_STORAGE_KEYS.gemini);
      }
      if (nextKeys.groq) {
        sessionStorage.setItem(SESSION_STORAGE_KEYS.groq, nextKeys.groq);
      } else {
        sessionStorage.removeItem(SESSION_STORAGE_KEYS.groq);
      }
    } catch {
      // Ignore storage access errors
    }
    window.dispatchEvent(new Event(API_KEYS_EVENT));
  }, []);

  const openApiKeysModal = useCallback((provider: ApiProvider | null = null) => {
    setApiKeysPromptProvider(provider);
    setIsApiKeysModalOpen(true);
  }, []);

  const hasCustomApiKeys = Boolean(apiKeys.gemini || apiKeys.groq);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", isDarkMode);
    root.classList.toggle("light", !isDarkMode);
  }, [isDarkMode]);

  const fetchDocuments = useCallback(async (signal?: AbortSignal): Promise<DocumentItem[] | null> => {
    try {
      const res = await fetch("http://localhost:8000/api/v1/documents", { signal });
      if (!res.ok) return null;
      const data = await res.json();
      return data.documents || [];
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) {
        console.error("Failed to fetch documents", e);
      }
      return null;
    }
  }, []);

  const refreshDocuments = useCallback(
    async (signal?: AbortSignal) => {
      const docs = await fetchDocuments(signal);
      if (!docs) return;
      setDocuments(docs);
      setActiveDocumentId((prev) => (!prev && docs.length > 0 ? docs[0].id : prev));
    },
    [fetchDocuments]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchDocuments(controller.signal).then((docs) => {
      if (!docs || controller.signal.aborted) return;
      setDocuments(docs);
      setActiveDocumentId((prev) => (!prev && docs.length > 0 ? docs[0].id : prev));
    });
    return () => controller.abort();
  }, [fetchDocuments]);

  const handleUploadComplete = (documentId: string) => {
    setIsUploadModalOpen(false);
    refreshDocuments().then(() => {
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
            onClick={() => openApiKeysModal(null)}
            className="relative h-8 w-8 rounded-lg inline-flex items-center justify-center text-fg-secondary hover:bg-raised hover:text-fg active:scale-[0.98] transition-[background-color,color,transform] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
            aria-label={hasCustomApiKeys ? "API keys (custom session keys active)" : "API keys"}
            title={hasCustomApiKeys ? "API keys (session override active)" : "API keys"}
          >
            <KeyRound size={16} strokeWidth={1.5} aria-hidden="true" />
            {hasCustomApiKeys && (
              <span
                className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-accent"
                aria-hidden="true"
              />
            )}
          </button>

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
          apiKeys={apiKeys}
          onRequireApiKey={(provider) => openApiKeysModal(provider)}
        />
      </div>

      {isUploadModalOpen && (
        <UploadModal
          onClose={() => setIsUploadModalOpen(false)}
          onUploadComplete={handleUploadComplete}
          apiKeys={apiKeys}
          onRequireApiKey={(provider) => openApiKeysModal(provider)}
        />
      )}

      {isApiKeysModalOpen && (
        <ApiKeysModal
          initialKeys={apiKeys}
          promptProvider={apiKeysPromptProvider}
          onSave={handleSaveApiKeys}
          onClose={() => {
            setIsApiKeysModalOpen(false);
            setApiKeysPromptProvider(null);
          }}
        />
      )}
    </main>
  );
}
