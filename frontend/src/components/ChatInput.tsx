import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { ModeSelector } from "./ModeSelector";
import { ArrowUpIcon, CloseIcon, FileIcon, ImageIcon, MicIcon, PaperclipIcon, StopIcon } from "./Icons";
import type { BuddyMode } from "../types";
import { ACCEPTED_DOCUMENT_UPLOADS, ACCEPTED_UPLOADS, formatFileSize, getSupportedMimeType, MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_TOTAL_BYTES, prepareUpload, removeUpload, type FilePayload } from "../utils/uploads";

interface Props {
  onSend: (text: string, attachments?: FilePayload[]) => void;
  disabled?: boolean;
  voiceSupported?: boolean;
  isListening?: boolean;
  onToggleListening?: () => void;
  liveTranscript?: string;
  mode: BuddyMode;
  onModeChange: (mode: BuddyMode) => void;
  autoFocus?: boolean;
  imageAnalysisEnabled: boolean;
  documentAnalysisEnabled: boolean;
  uploadsEnabled?: boolean;
  imageGenerationEnabled?: boolean;
  draftRequest?: { id: number; text: string } | null;
  onDraftConsumed?: () => void;
}

export interface ChatInputHandle { openFiles: () => void; setDraft: (text: string) => void }

export const ChatInput = forwardRef<ChatInputHandle, Props>(function ChatInput({
  onSend, disabled, voiceSupported, isListening, onToggleListening, liveTranscript,
  mode, onModeChange, autoFocus, imageAnalysisEnabled, documentAnalysisEnabled, uploadsEnabled = true, imageGenerationEnabled = true, draftRequest, onDraftConsumed,
}: Props, ref) {
  const [value, setValue] = useState("");
  const [attachments, setAttachments] = useState<FilePayload[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ name: string; loaded: number; total: number } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pendingUploadsRef = useRef(new Map<string, string | undefined>());
  useImperativeHandle(ref, () => ({
    openFiles: () => fileRef.current?.click(),
    setDraft: (text) => { setValue(text); textareaRef.current?.focus(); },
  }), []);
  useEffect(() => {
    if (draftRequest) { setValue(draftRequest.text); textareaRef.current?.focus(); onDraftConsumed?.(); }
  }, [draftRequest, onDraftConsumed]);

  useEffect(() => () => {
    for (const [uploadId, previewUrl] of pendingUploadsRef.current) {
      removeUpload(uploadId);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    }
    pendingUploadsRef.current.clear();
  }, []);

  useEffect(() => {
    if (liveTranscript !== undefined) setValue(liveTranscript);
  }, [liveTranscript]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 180) + "px";
  }, [value]);

  const processFiles = async (fileList: FileList | File[]) => {
    if (!uploadsEnabled) return;
    if (uploadProgress) return;
    setUploadError(null);
    const incoming = Array.from(fileList);
    if (!incoming.length) return;
    if (attachments.length + incoming.length > 5) {
      setUploadError("You can attach up to five files per message.");
      return;
    }
    if (attachments.reduce((sum, item) => sum + item.size, 0) + incoming.reduce((sum, file) => sum + file.size, 0) > MAX_UPLOAD_TOTAL_BYTES) {
      setUploadError("Attachments in one message must total no more than 50 MB.");
      return;
    }
    for (const file of incoming) {
      if (file.size > MAX_UPLOAD_FILE_BYTES) {
        setUploadError(`${file.name} is too large. Each file can be up to 25 MB.`);
        return;
      }
      if ((file.type.startsWith("text/") || /\.(txt|md|csv|json|html?|xml|js|jsx|ts|tsx|css|py|java|c|cpp|h|cs|sql|ya?ml|toml|log)$/i.test(file.name)) && file.size > 240 * 1024) {
        setUploadError(`${file.name} is too large. Text files must be under 240 KB.`);
        return;
      }
    }
    setUploadProgress({ name: incoming[0].name, loaded: 0, total: incoming[0].size });
    for (let index = 0; index < incoming.length; index += 1) {
      const source = incoming[index];
      const mimeType = getSupportedMimeType(source);
      if (!mimeType) {
        setUploadError(`${source.name} is not a supported file type. Use an image, PDF, text, data, or source file.`);
        break;
      }
      const isImage = mimeType.startsWith("image/");
      if (isImage && !imageAnalysisEnabled) {
        setUploadError("Enable the Image understanding plugin to attach photos.");
        break;
      }
      if (!isImage && !documentAnalysisEnabled) {
        setUploadError("Enable the Document analysis plugin to attach files.");
        break;
      }
      try {
        const prepared = await prepareUpload(source, (loaded, total) => setUploadProgress({ name: source.name, loaded, total }));
        pendingUploadsRef.current.set(prepared.uploadId, prepared.previewUrl);
        setAttachments((current) => [...current, prepared]);
      } catch (error) {
        setUploadError(error instanceof Error ? error.message : "Could not upload that file.");
        break;
      }
    }
    setUploadProgress(null);
  };

  const handleSend = () => {
    const trimmed = value.trim();
    if ((!trimmed && !attachments.length) || disabled) return;
    const prompt = trimmed || "Please analyze the attached file(s) and summarize the key details.";
    onSend(prompt, attachments);
    setValue("");
    for (const previewUrl of pendingUploadsRef.current.values()) {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    }
    pendingUploadsRef.current.clear();
    setAttachments([]);
    setUploadError(null);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (!uploadsEnabled) return;
    void processFiles(event.dataTransfer.files);
  };

  const accept = [
    uploadsEnabled && imageAnalysisEnabled ? "image/*" : "",
    uploadsEnabled && documentAnalysisEnabled ? ACCEPTED_DOCUMENT_UPLOADS : "",
  ].filter(Boolean).join(",");

  return (
    <div className="chat-composer w-full max-w-[800px] mx-auto" onDragEnter={(event) => { event.preventDefault(); setIsDragging(true); }} onDragOver={(event) => event.preventDefault()} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setIsDragging(false); }} onDrop={handleDrop}>
      <div className={`composer-shell rounded-[24px] border transition-all ${isDragging ? "border-ember ring-2 ring-ember/20" : "border-white/10 focus-within:border-white/20"}`}>
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-3 sm:px-4 sm:pt-4">
            {attachments.map((file, index) => (
              <div key={`${file.name}-${index}`} className="attachment-preview group relative flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.045] p-2 pr-9 max-w-full min-w-[150px]">
                {file.mimeType.startsWith("image/") && file.previewUrl ? (
                  <img src={file.previewUrl} alt={`Preview of ${file.name}`} className="w-10 h-10 rounded-lg object-cover shrink-0" />
                ) : (
                  <span className="w-10 h-10 rounded-lg bg-white/[0.06] flex items-center justify-center text-base-50/60 shrink-0">
                    {file.mimeType.startsWith("image/") ? <ImageIcon /> : <FileIcon />}
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block max-w-40 truncate text-xs font-medium text-base-50/90">{file.name}</span>
                  <span className="block text-[11px] text-base-50/45">{formatFileSize(file.size)}</span>
                </span>
                <button type="button" onClick={() => {
                  pendingUploadsRef.current.delete(file.uploadId);
                  removeUpload(file.uploadId);
                  if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
                  setAttachments((items) => items.filter((_, i) => i !== index));
                }} aria-label={`Remove ${file.name}`} className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full text-base-50/50 hover:bg-white/10 hover:text-base-50">
                  <CloseIcon width={14} height={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          aria-label="Message Nexora"
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={attachments.length ? "Add a question about these files…" : "Message Nexora…"}
          rows={1}
          className="block w-full resize-none bg-transparent outline-none text-base-50 placeholder:text-base-50/40 px-4 pt-4 pb-2 sm:px-5 max-h-44 leading-relaxed"
        />

        <div className="composer-actions flex items-center gap-1 px-2 pb-2 sm:px-3">
          <input ref={fileRef} type="file" accept={accept || ACCEPTED_UPLOADS} multiple className="hidden" onChange={(e) => { if (e.target.files) void processFiles(e.target.files); e.target.value = ""; }} />
          {uploadsEnabled && <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={disabled || Boolean(uploadProgress) || (!imageAnalysisEnabled && !documentAnalysisEnabled)}
            title="Attach an image or document"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-base-50/55 transition-colors hover:bg-white/10 hover:text-base-50 disabled:opacity-30"
          >
            <PaperclipIcon width={18} height={18} />
          </button>}
          {uploadsEnabled && imageGenerationEnabled && <button type="button" title="Generate an image in chat" aria-label="Generate an image in chat" disabled={disabled} onClick={() => { setValue((current) => current.startsWith("/image ") ? current : "/image " + current); textareaRef.current?.focus(); }} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-base-50/55 hover:bg-white/10 hover:text-base-50 disabled:opacity-40"><ImageIcon width={18} height={18} /></button>}
          <ModeSelector value={mode} onChange={onModeChange} compact />
          {isDragging && <span className="hidden sm:inline text-xs text-ember/90 ml-1">Drop files to attach</span>}
          <span className="flex-1" />
          {voiceSupported && (
            <button type="button" onClick={onToggleListening} title={isListening ? "Stop listening" : "Voice input"} className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors ${isListening ? "bg-ember text-onaccent" : "text-base-50/55 hover:bg-white/10 hover:text-base-50"}`}>
              {isListening ? <StopIcon width={16} height={16} /> : <MicIcon />}
            </button>
          )}
          <button type="button" onClick={handleSend} disabled={(!value.trim() && !attachments.length) || disabled || Boolean(uploadProgress)} title="Send message" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl accent-gradient text-onaccent shadow-glow transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-35">
            <ArrowUpIcon width={19} height={19} />
          </button>
        </div>
      </div>
      <div className="flex min-h-5 items-center justify-between px-2 pt-1.5">
        {uploadError ? <p role="alert" className="text-xs text-red-300">{uploadError}</p> : uploadProgress ? (
          <div className="flex min-w-0 flex-1 items-center gap-2 text-[11px] text-base-50/45" role="status" aria-live="polite">
            <span className="min-w-0 truncate">Uploading {uploadProgress.name}</span>
            <progress className="h-1.5 w-24 accent-ember" max={uploadProgress.total || 1} value={uploadProgress.loaded} />
            <span>{Math.round((uploadProgress.loaded / Math.max(uploadProgress.total, 1)) * 100)}%</span>
          </div>
        ) : <p className="text-[11px] text-base-50/35">{uploadsEnabled ? "Drop files here · Images, PDF and text documents · 25 MB per file, 50 MB per message" : "Local demo · data stays in this browser · live AI and uploads require setup"}</p>}
        {attachments.length > 0 && <span className="text-[11px] text-base-50/35">{attachments.length}/5</span>}
      </div>
    </div>
  );
});
