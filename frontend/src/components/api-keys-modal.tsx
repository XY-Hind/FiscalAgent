"use client";

import { useState, useEffect, useRef } from "react";
import { X, Eye, EyeOff, KeyRound, AlertCircle } from "lucide-react";

export type ApiProvider = "Gemini" | "Groq";

export interface SessionApiKeys {
  gemini: string;
  groq: string;
}

export const SESSION_STORAGE_KEYS = {
  gemini: "fiscalagent_gemini_api_key",
  groq: "fiscalagent_groq_api_key",
} as const;

export function buildApiKeyHeaders(keys: SessionApiKeys): Record<string, string> {
  const headers: Record<string, string> = {};
  if (keys.gemini.trim()) headers["X-Gemini-Api-Key"] = keys.gemini.trim();
  if (keys.groq.trim()) headers["X-Groq-Api-Key"] = keys.groq.trim();
  return headers;
}

export function normalizeProvider(value: unknown): ApiProvider | null {
  if (typeof value !== "string") return null;
  const lower = value.toLowerCase();
  if (lower.includes("groq")) return "Groq";
  if (lower.includes("gemini")) return "Gemini";
  return null;
}

interface ApiKeysModalProps {
  initialKeys: SessionApiKeys;
  promptProvider?: ApiProvider | null;
  onSave: (keys: SessionApiKeys) => void;
  onClose: () => void;
}

export function ApiKeysModal({
  initialKeys,
  promptProvider = null,
  onSave,
  onClose,
}: ApiKeysModalProps) {
  const [geminiKey, setGeminiKey] = useState(initialKeys.gemini);
  const [groqKey, setGroqKey] = useState(initialKeys.groq);
  const [showGemini, setShowGemini] = useState(false);
  const [showGroq, setShowGroq] = useState(false);

  const geminiInputRef = useRef<HTMLInputElement>(null);
  const groqInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (promptProvider === "Groq") {
      groqInputRef.current?.focus();
    } else if (promptProvider === "Gemini") {
      geminiInputRef.current?.focus();
    }
  }, [promptProvider]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      gemini: geminiKey.trim(),
      groq: groqKey.trim(),
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 bg-black/40 z-[60] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="api-keys-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-card border border-hairline rounded-2xl w-full max-w-md overflow-hidden animate-modal-in"
        style={{ boxShadow: "var(--shadow-float)" }}
      >
        <div className="h-14 px-6 border-b border-hairline flex justify-between items-center">
          <div className="flex items-center gap-2">
            <KeyRound size={16} strokeWidth={1.5} className="text-fg-secondary" aria-hidden="true" />
            <h2 id="api-keys-modal-title" className="text-[15px] font-medium text-fg">
              API keys
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close API keys dialog"
            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-fg-muted hover:bg-raised hover:text-fg transition-[background-color,color] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
          >
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {promptProvider && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-raised border border-hairline border-l-2 border-l-danger text-[13px] leading-5 text-fg-secondary">
              <AlertCircle
                size={16}
                strokeWidth={1.5}
                className="text-danger shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <p>
                <span className="font-medium text-fg">{promptProvider} API limit reached.</span>{" "}
                Add your own {promptProvider} key for this session to continue.
              </p>
            </div>
          )}

          <p className="text-[13px] leading-5 text-fg-secondary">
            Override the server&apos;s free-tier keys for this browser tab. Leave a field blank to
            use the default server key.
          </p>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="gemini-api-key" className="text-[13px] font-medium text-fg">
                  Gemini API key
                </label>
                {geminiKey && (
                  <button
                    type="button"
                    onClick={() => setGeminiKey("")}
                    className="text-[12px] text-fg-muted hover:text-fg transition-colors cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 h-10 px-3 rounded-lg bg-bg border border-hairline focus-within:border-accent transition-[border-color] duration-150 ease-[var(--ease-out-quart)]">
                <input
                  ref={geminiInputRef}
                  id="gemini-api-key"
                  type={showGemini ? "text" : "password"}
                  value={geminiKey}
                  onChange={(e) => setGeminiKey(e.target.value)}
                  placeholder="AIza..."
                  autoComplete="off"
                  spellCheck={false}
                  className="flex-1 min-w-0 bg-transparent text-[13px] font-mono text-fg placeholder:text-fg-muted focus:outline-none focus-visible:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowGemini((v) => !v)}
                  aria-label={showGemini ? "Hide Gemini API key" : "Show Gemini API key"}
                  className="w-7 h-7 rounded-md inline-flex items-center justify-center text-fg-muted hover:text-fg cursor-pointer"
                >
                  {showGemini ? (
                    <EyeOff size={15} strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <Eye size={15} strokeWidth={1.5} aria-hidden="true" />
                  )}
                </button>
              </div>
              <p className="text-[12px] text-fg-muted">
                Used for embeddings, relevance grading, and answer generation.
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="groq-api-key" className="text-[13px] font-medium text-fg">
                  Groq API key
                </label>
                {groqKey && (
                  <button
                    type="button"
                    onClick={() => setGroqKey("")}
                    className="text-[12px] text-fg-muted hover:text-fg transition-colors cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 h-10 px-3 rounded-lg bg-bg border border-hairline focus-within:border-accent transition-[border-color] duration-150 ease-[var(--ease-out-quart)]">
                <input
                  ref={groqInputRef}
                  id="groq-api-key"
                  type={showGroq ? "text" : "password"}
                  value={groqKey}
                  onChange={(e) => setGroqKey(e.target.value)}
                  placeholder="gsk_..."
                  autoComplete="off"
                  spellCheck={false}
                  className="flex-1 min-w-0 bg-transparent text-[13px] font-mono text-fg placeholder:text-fg-muted focus:outline-none focus-visible:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowGroq((v) => !v)}
                  aria-label={showGroq ? "Hide Groq API key" : "Show Groq API key"}
                  className="w-7 h-7 rounded-md inline-flex items-center justify-center text-fg-muted hover:text-fg cursor-pointer"
                >
                  {showGroq ? (
                    <EyeOff size={15} strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <Eye size={15} strokeWidth={1.5} aria-hidden="true" />
                  )}
                </button>
              </div>
              <p className="text-[12px] text-fg-muted">
                Used for prompt guard, query parsing, and PDF context summaries.
              </p>
            </div>
          </div>

          <p className="text-[12px] leading-4 text-fg-muted">
            Keys are kept only in <span className="font-mono">sessionStorage</span> for this tab,
            sent per request, and cleared when the tab closes.
          </p>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-3 rounded-lg text-[13px] font-medium text-fg-secondary border border-hairline bg-card hover:bg-raised hover:text-fg transition-[background-color,color,border-color] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-9 px-4 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg text-[13px] font-medium active:scale-[0.98] transition-[background-color,color,transform] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
            >
              Save for session
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
