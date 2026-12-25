"use client";

import { useState, useRef, useEffect } from "react";
import { ArrowUp, FileText, Loader2, Upload, KeyRound } from "lucide-react";
import { DocumentSelector } from "@/components/document-selector";
import { BrandMark } from "@/components/brand-mark";
import {
  buildApiKeyHeaders,
  normalizeProvider,
  type ApiProvider,
  type SessionApiKeys,
} from "@/components/api-keys-modal";
import type { DocumentItem } from "@/app/page";

interface Citation {
  exact_quote: string;
  bounding_box: number[];
  page_number?: number;
  section_name?: string;
}

interface Message {
  role: "user" | "assistant";
  content: string;
  citations?: Citation[];
  isError?: boolean;
  limitProvider?: ApiProvider;
}

interface ChatProps {
  activeDocumentId: string | null;
  setActiveDocumentId: (id: string) => void;
  documents: DocumentItem[];
  onOpenUpload: () => void;
  onHasMessagesChange: (hasMessages: boolean) => void;
  resetSignal: number;
  apiKeys: SessionApiKeys;
  onRequireApiKey: (provider: ApiProvider) => void;
}

export function Chat({
  activeDocumentId,
  setActiveDocumentId,
  documents,
  onOpenUpload,
  onHasMessagesChange,
  resetSignal,
  apiKeys,
  onRequireApiKey,
}: ChatProps) {
  const [query, setQuery] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);

  // Session State
  const [isLocked, setIsLocked] = useState(false);
  const [chatSessionId, setChatSessionId] = useState<string>(() => crypto.randomUUID());

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const prevResetSignalRef = useRef(resetSignal);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    onHasMessagesChange(messages.length > 0);
  }, [messages.length, onHasMessagesChange]);

  useEffect(() => {
    if (resetSignal !== prevResetSignalRef.current) {
      prevResetSignalRef.current = resetSignal;
      setMessages([]);
      setChatSessionId(crypto.randomUUID());
      setIsLocked(false);
      setQuery("");
      setIsStreaming(false);
    }
  }, [resetSignal]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || isStreaming || !activeDocumentId) return;

    const userMessage = query.trim();
    setQuery("");

    // Lock the session to the current document on the first message
    if (!isLocked) {
      setIsLocked(true);
    }

    setMessages((prev) => [...prev, { role: "user", content: userMessage }]);
    setIsStreaming(true);

    try {
      const response = await fetch("http://localhost:8000/api/v1/chat/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...buildApiKeyHeaders(apiKeys),
        },
        body: JSON.stringify({
          session_id: chatSessionId,
          message: userMessage,
          document_id: activeDocumentId,
        }),
        cache: "no-store",
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        throw new Error(errText || `Request failed (${response.status})`);
      }

      if (!response.body) throw new Error("No response body");

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");

      let currentAssistantMessage = "";
      setMessages((prev) => [...prev, { role: "assistant", content: "" }]);

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split("\n\n");

        for (const line of lines) {
          if (line.startsWith("data: ")) {
            const dataStr = line.replace("data: ", "").trim();
            if (dataStr === "[DONE]") {
              setIsStreaming(false);
              break;
            }

            try {
              const parsed = JSON.parse(dataStr);
              if (parsed.type === "token") {
                currentAssistantMessage += parsed.content;
                setMessages((prev) => {
                  const newMessages = [...prev];
                  newMessages[newMessages.length - 1] = {
                    ...newMessages[newMessages.length - 1],
                    content: currentAssistantMessage,
                  };
                  return newMessages;
                });
              } else if (parsed.type === "final") {
                const finalData = parsed.data;
                setMessages((prev) => {
                  const newMessages = [...prev];
                  newMessages[newMessages.length - 1] = {
                    role: "assistant",
                    content: finalData.answer,
                    citations: finalData.citations,
                  };
                  return newMessages;
                });
              } else if (parsed.type === "error" || parsed.error) {
                const errorMessage =
                  parsed.message || parsed.error || "Something went wrong. Please try again.";
                const limitProvider =
                  parsed.code === "API_LIMIT_REACHED"
                    ? normalizeProvider(parsed.provider)
                    : null;

                setMessages((prev) => {
                  const newMessages = [...prev];
                  newMessages[newMessages.length - 1] = {
                    role: "assistant",
                    content: errorMessage,
                    isError: true,
                    limitProvider: limitProvider || undefined,
                  };
                  return newMessages;
                });
                setIsStreaming(false);
                if (limitProvider) {
                  onRequireApiKey(limitProvider);
                }
              }
            } catch {
              // Ignore parse errors from partial chunks
            }
          }
        }
      }
      setIsStreaming(false);
    } catch (error) {
      console.error("Error streaming chat:", error);
      const message =
        error instanceof Error ? error.message : "Unable to reach the server. Please try again.";
      setMessages((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.role === "assistant" && !last.content) {
          next[next.length - 1] = { role: "assistant", content: message, isError: true };
          return next;
        }
        return [...next, { role: "assistant", content: message, isError: true }];
      });
      setIsStreaming(false);
    }
  };

  const lastMessage = messages[messages.length - 1];
  const showDraftingStatus =
    isStreaming && (!lastMessage || lastMessage.role === "user" || !lastMessage.content);

  return (
    <div className="flex flex-col h-full bg-bg">
      {/* Scrollable reading column */}
      <div className="flex-1 overflow-y-auto px-6 py-8">
        <div className="max-w-3xl mx-auto min-h-full flex flex-col">
          {messages.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-12 animate-rise-in">
              <div className="mb-4">
                <BrandMark />
              </div>
              <h1 className="text-[28px] sm:text-[32px] font-medium leading-[1.15] tracking-[-0.02em] text-fg">
                Query your annual reports
              </h1>
              <p className="mt-2 text-[14px] leading-5 text-fg-secondary max-w-md">
                Every answer returns verbatim excerpts with page citations from the selected filing
              </p>
              <button
                type="button"
                onClick={onOpenUpload}
                className="mt-5 h-8 px-3 rounded-lg shrink-0 inline-flex items-center gap-2 text-[13px] font-medium text-fg-secondary bg-card border border-hairline hover:bg-raised hover:text-fg hover:border-hairline-strong active:scale-[0.98] transition-[background-color,color,border-color,transform] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
              >
                <Upload size={16} strokeWidth={1.5} aria-hidden="true" />
                <span>Upload PDF</span>
              </button>
            </div>
          ) : (
            <div className="space-y-8 pb-8">
              {messages.map((msg, idx) => (
                <div
                  key={idx}
                  className={`animate-rise-in ${
                    msg.role === "user" ? "flex justify-end" : "flex flex-col gap-4"
                  }`}
                >
                  {msg.role === "user" ? (
                    <div className="max-w-[80%] px-4 py-3 rounded-xl bg-raised border border-hairline text-[14px] leading-6 text-fg">
                      <p className="whitespace-pre-wrap">{msg.content}</p>
                    </div>
                  ) : (
                    <>
                      {msg.content && (
                        <div
                          className={
                            msg.isError
                              ? "max-w-[68ch] rounded-lg bg-raised border border-hairline border-l-2 border-l-danger px-4 py-3 text-[14px] leading-6 text-fg-secondary space-y-2.5"
                              : "text-[15px] leading-7 text-fg max-w-[68ch]"
                          }
                        >
                          <p className="whitespace-pre-wrap">{msg.content}</p>
                          {msg.limitProvider && (
                            <button
                              type="button"
                              onClick={() => onRequireApiKey(msg.limitProvider!)}
                              className="h-8 px-3 rounded-lg inline-flex items-center gap-1.5 text-[13px] font-medium bg-card border border-hairline hover:bg-bg hover:border-hairline-strong text-fg transition-[background-color,border-color] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
                            >
                              <KeyRound size={14} strokeWidth={1.5} aria-hidden="true" />
                              <span>Add {msg.limitProvider} key</span>
                            </button>
                          )}
                        </div>
                      )}

                      {msg.citations && msg.citations.length > 0 && (
                        <div className="pt-2 space-y-2">
                          <div className="flex items-center gap-2 text-[12px] text-fg-muted">
                            <span className="font-medium text-fg-secondary">Sources</span>
                            <span className="font-mono tabular-nums">{msg.citations.length}</span>
                          </div>
                          <div className="space-y-2">
                            {msg.citations.map((cit, cIdx) => (
                              <article
                                key={cIdx}
                                className="bg-card border border-hairline border-l-2 border-l-accent-rule rounded-lg px-4 py-3"
                                style={{ boxShadow: "var(--shadow-control)" }}
                              >
                                <div className="flex items-center justify-between gap-4">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <FileText
                                      size={16}
                                      strokeWidth={1.5}
                                      className="text-fg-muted shrink-0"
                                      aria-hidden="true"
                                    />
                                    <span className="text-[13px] font-medium text-fg truncate">
                                      {cit.section_name || "Filing excerpt"}
                                    </span>
                                  </div>
                                  {cit.page_number != null && (
                                    <span className="font-mono tabular-nums text-[12px] text-accent shrink-0">
                                      p. {cit.page_number}
                                    </span>
                                  )}
                                </div>
                                <blockquote className="mt-2 pl-6 text-[13px] leading-5 text-fg-secondary">
                                  {cit.exact_quote}
                                </blockquote>
                              </article>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              ))}

              {showDraftingStatus && (
                <div className="flex items-center gap-2 text-[13px] text-fg-muted">
                  <Loader2
                    size={16}
                    strokeWidth={1.5}
                    className="animate-spin text-accent"
                    aria-hidden="true"
                  />
                  <span className="font-mono">Reading filing</span>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          )}
        </div>
      </div>

      {/* Composer */}
      <div className="shrink-0 bg-bg border-t border-hairline px-6 pt-4 pb-6">
        <div className="max-w-3xl mx-auto flex flex-col gap-3">
          <DocumentSelector
            documents={documents}
            activeDocumentId={activeDocumentId}
            setActiveDocumentId={setActiveDocumentId}
            isLocked={isLocked}
          />

          <form onSubmit={handleSubmit}>
            <div className="flex items-center gap-2 p-2 rounded-2xl bg-card border border-hairline shadow-[var(--shadow-control)] focus-within:border-accent focus-within:ring-3 focus-within:ring-accent/20 transition-[border-color,box-shadow] duration-150 ease-[var(--ease-out-quart)]">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Ask about this filing"
                aria-label="Ask about this filing"
                className="flex-1 min-w-0 bg-transparent text-fg placeholder:text-fg-muted px-2 h-8 text-[14px] focus:outline-none focus-visible:outline-none"
                disabled={isStreaming}
              />
              <button
                type="submit"
                disabled={isStreaming || !query.trim() || !activeDocumentId}
                aria-label="Send question"
                className="w-8 h-8 rounded-lg shrink-0 inline-flex items-center justify-center bg-accent text-accent-fg hover:bg-accent-hover active:scale-[0.97] disabled:bg-raised disabled:text-fg-muted disabled:cursor-not-allowed transition-[background-color,color,transform] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
              >
                <ArrowUp size={16} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </div>
            <p className="text-center mt-2 text-[12px] text-fg-muted">
              Verify cited figures against the original filing
            </p>
          </form>
        </div>
      </div>
    </div>
  );
}
