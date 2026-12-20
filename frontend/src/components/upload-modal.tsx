"use client";

import { useState, useRef } from "react";
import { Upload, X, FileText, Loader2, KeyRound } from "lucide-react";
import {
  buildApiKeyHeaders,
  normalizeProvider,
  type ApiProvider,
  type SessionApiKeys,
} from "@/components/api-keys-modal";

interface UploadModalProps {
  onClose: () => void;
  onUploadComplete: (documentId: string) => void;
  apiKeys: SessionApiKeys;
  onRequireApiKey: (provider: ApiProvider) => void;
}

export function UploadModal({
  onClose,
  onUploadComplete,
  apiKeys,
  onRequireApiKey,
}: UploadModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [limitProvider, setLimitProvider] = useState<ApiProvider | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const selectFile = (selected: File | undefined) => {
    if (!selected) return;
    setErrorMessage(null);
    setLimitProvider(null);
    setFile(selected);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    selectFile(e.target.files?.[0]);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped && dropped.type === "application/pdf") {
      selectFile(dropped);
    } else if (dropped) {
      setErrorMessage("Only PDF files are supported");
    }
  };

  const handleUpload = async () => {
    if (!file) return;

    setIsUploading(true);
    setErrorMessage(null);
    setLimitProvider(null);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch("http://localhost:8000/api/v1/documents/upload", {
        method: "POST",
        headers: buildApiKeyHeaders(apiKeys),
        body: formData,
      });

      if (res.ok) {
        const data = await res.json();
        onUploadComplete(data.document_id);
      } else if (res.status === 429) {
        const errData = await res.json().catch(() => null);
        const provider = normalizeProvider(errData?.provider);
        setIsUploading(false);
        setLimitProvider(provider);
        setErrorMessage(
          errData?.detail ||
            `${provider || "API"} limit reached. Add your own key for this session and try again.`
        );
        if (provider) {
          onRequireApiKey(provider);
        }
      } else {
        throw new Error("Upload failed");
      }
    } catch (e) {
      console.error(e);
      setIsUploading(false);
      setErrorMessage("Upload failed. Check the server log and try again");
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
    >
      <div
        className="bg-card border border-hairline rounded-2xl w-full max-w-md overflow-hidden animate-modal-in"
        style={{ boxShadow: "var(--shadow-float)" }}
      >
        <div className="h-14 px-6 border-b border-hairline flex justify-between items-center">
          <h2 id="upload-modal-title" className="text-[15px] font-medium text-fg">
            Upload report
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isUploading}
            aria-label="Close upload dialog"
            className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-fg-muted hover:bg-raised hover:text-fg disabled:opacity-40 transition-[background-color,color] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
          >
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>

        <div className="p-6">
          {!isUploading ? (
            <div className="space-y-4">
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={`border border-dashed rounded-xl p-8 flex flex-col items-center justify-center gap-3 cursor-pointer transition-[border-color,background-color] duration-150 ease-[var(--ease-out-quart)] ${
                  isDragging
                    ? "border-accent bg-accent-soft"
                    : "border-hairline-strong hover:border-fg-muted hover:bg-raised"
                }`}
              >
                <div className="w-8 h-8 rounded-lg bg-raised border border-hairline flex items-center justify-center text-fg-secondary">
                  <Upload size={16} strokeWidth={1.5} aria-hidden="true" />
                </div>
                <div className="text-center space-y-1">
                  <p className="text-[14px] font-medium text-fg">Drop a PDF or browse</p>
                  <p className="text-[12px] text-fg-muted">Corporate annual reports in PDF format</p>
                </div>
                <input
                  type="file"
                  accept="application/pdf"
                  className="hidden"
                  ref={fileInputRef}
                  onChange={handleFileChange}
                />
              </div>

              {file && (
                <div className="flex items-center gap-3 bg-raised border border-hairline px-3 py-2 rounded-lg">
                  <FileText
                    size={16}
                    strokeWidth={1.5}
                    className="text-fg-secondary shrink-0"
                    aria-hidden="true"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-[13px] font-medium text-fg truncate">{file.name}</p>
                  </div>
                  <span className="font-mono tabular-nums text-[12px] text-fg-muted shrink-0">
                    {(file.size / 1024 / 1024).toFixed(2)} MB
                  </span>
                </div>
              )}

              {errorMessage && (
                <div className="space-y-2 rounded-lg bg-raised border border-hairline border-l-2 border-l-danger px-3 py-2.5">
                  <p className="text-[12px] leading-5 text-fg-secondary">{errorMessage}</p>
                  {limitProvider && (
                    <button
                      type="button"
                      onClick={() => onRequireApiKey(limitProvider)}
                      className="h-8 px-3 rounded-lg inline-flex items-center gap-1.5 text-[12px] font-medium bg-card border border-hairline hover:bg-bg hover:border-hairline-strong text-fg transition-[background-color,border-color] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
                    >
                      <KeyRound size={13} strokeWidth={1.5} aria-hidden="true" />
                      <span>Add {limitProvider} key</span>
                    </button>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={handleUpload}
                disabled={!file}
                className="w-full h-10 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg text-[14px] font-medium active:scale-[0.98] disabled:bg-raised disabled:text-fg-muted disabled:cursor-not-allowed transition-[background-color,color,transform] duration-150 ease-[var(--ease-out-quart)] cursor-pointer"
              >
                Upload report
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-8 gap-3 text-center">
              <Loader2
                size={20}
                strokeWidth={1.5}
                className="animate-spin text-accent"
                aria-hidden="true"
              />
              <div className="space-y-1 max-w-full">
                <h3 className="text-[15px] font-medium text-fg">Ingesting filing</h3>
                <p className="text-[13px] text-fg-secondary truncate">{file?.name}</p>
              </div>
              <p className="text-[12px] text-fg-muted">
                Extracting tables and indexing passages for retrieval
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
