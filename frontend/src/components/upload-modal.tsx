"use client";

import { useState, useRef } from "react";
import { Upload, X, FileText, Check, Loader2 } from "lucide-react";

interface UploadModalProps {
  onClose: () => void;
  onUploadComplete: (documentId: string) => void;
}

const STAGES = [
  "Parse pages",
  "Extract tables",
  "Build context",
  "Index vectors",
];

export function UploadModal({ onClose, onUploadComplete }: UploadModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [activeStageIndex, setActiveStageIndex] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const selectFile = (selected: File | undefined) => {
    if (!selected) return;
    setErrorMessage(null);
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
    setActiveStageIndex(0);

    let stageIndex = 0;
    const progressInterval = setInterval(() => {
      stageIndex++;
      if (stageIndex < STAGES.length) {
        setActiveStageIndex(stageIndex);
      } else {
        clearInterval(progressInterval);
      }
    }, 15000);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch("http://localhost:8000/api/v1/documents/upload", {
        method: "POST",
        body: formData,
      });

      clearInterval(progressInterval);

      if (res.ok) {
        const data = await res.json();
        onUploadComplete(data.document_id);
      } else {
        throw new Error("Upload failed");
      }
    } catch (e) {
      console.error(e);
      clearInterval(progressInterval);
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
                <p className="text-[12px] text-danger">{errorMessage}</p>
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
            <div className="space-y-4">
              <div className="space-y-1">
                <h3 className="text-[15px] font-medium text-fg">Ingesting filing</h3>
                <p className="text-[13px] text-fg-secondary truncate">{file?.name}</p>
              </div>

              <ol className="border border-hairline rounded-xl divide-y divide-hairline overflow-hidden">
                {STAGES.map((stage, idx) => {
                  const isDone = idx < activeStageIndex;
                  const isActive = idx === activeStageIndex;
                  return (
                    <li
                      key={stage}
                      className={`flex items-center justify-between h-10 px-4 text-[13px] ${
                        isActive ? "bg-raised text-fg" : isDone ? "text-fg-secondary" : "text-fg-muted"
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <span className="font-mono tabular-nums text-[12px] text-fg-muted">
                          0{idx + 1}
                        </span>
                        <span className={isActive ? "font-medium" : "font-normal"}>{stage}</span>
                      </div>
                      {isDone ? (
                        <Check
                          size={16}
                          strokeWidth={1.5}
                          className="text-accent shrink-0"
                          aria-label="Completed"
                        />
                      ) : isActive ? (
                        <Loader2
                          size={16}
                          strokeWidth={1.5}
                          className="animate-spin text-accent shrink-0"
                          aria-label="In progress"
                        />
                      ) : (
                        <span className="w-4 h-4 shrink-0" aria-hidden="true" />
                      )}
                    </li>
                  );
                })}
              </ol>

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
