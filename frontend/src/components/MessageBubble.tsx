import { useEffect, useState } from "react";
import { Markdown } from "./Markdown";
import { CheckIcon, CopyIcon, DownloadIcon, FileIcon, ImageIcon, SpeakerIcon } from "./Icons";
import type { ChatMessage } from "../types";
import { formatFileSize } from "../utils/uploads";
import { supabase } from "../lib/supabase";

function GeneratedImagePreview({ imageId }: { imageId: string }) {
  const [image, setImage] = useState<{ url: string; mimeType: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [downloadError, setDownloadError] = useState(false);

  useEffect(() => {
    let current = true;
    if (!supabase) { setFailed(true); return () => { current = false; }; }
    void (async () => {
      const { data, error } = await supabase.from("generated_images")
        .select("storage_path,mime_type").eq("id", imageId).maybeSingle();
      if (error || !data) { if (current) setFailed(true); return; }
      const { data: signed, error: signedError } = await supabase.storage
        .from("generated-images").createSignedUrl(data.storage_path, 60 * 60);
      if (current) {
        if (signedError || !signed?.signedUrl) setFailed(true);
        else setImage({ url: signed.signedUrl, mimeType: data.mime_type });
      }
    })().catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [imageId]);

  if (failed) return <p role="status" className="mt-3 text-xs text-base-50/45">This saved image is no longer available.</p>;
  if (!image) return <div className="mt-3 flex h-48 max-w-xl items-center justify-center rounded-xl border border-white/10 bg-black/10 text-xs text-base-50/45"><span className="generation-spinner mr-2" />Loading saved image…</div>;
  const ext = image.mimeType === "image/jpeg" ? "jpg" : image.mimeType === "image/webp" ? "webp" : "png";
  const download = async () => {
    setDownloadError(false);
    try {
      const response = await fetch(image.url);
      if (!response.ok) throw new Error("Image download failed.");
      const objectUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = `nexora-image-${imageId}.${ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      setDownloadError(true);
    }
  };
  return (
    <div className="mt-3 max-w-xl overflow-hidden rounded-xl border border-white/10 bg-black/15">
      <a href={image.url} target="_blank" rel="noreferrer" aria-label="Open generated image">
        <img src={image.url} alt="Generated image" loading="lazy" className="max-h-[32rem] w-full object-contain" />
      </a>
      <div className="border-t border-white/[0.07] p-2.5">
        <button type="button" onClick={() => void download()} className="inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-base-50/65 hover:bg-white/5">
          <DownloadIcon width={14} height={14} /> Download image
        </button>
        {downloadError && <p role="alert" className="mt-1 text-xs text-red-300">Could not download the image. Open it in a new tab and try again.</p>}
      </div>
    </div>
  );
}

interface Props {
  message: ChatMessage;
  onSpeak?: (text: string) => void;
  canSpeak?: boolean;
}

export function MessageBubble({ message, onSpeak, canSpeak }: Props) {
  const [copied, setCopied] = useState(false);
  const isUser = message.role === "user";

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API unavailable - silently ignore
    }
  };

  if (isUser) {
    return (
      <div className="flex justify-end animate-fade-in-up">
        <div className="max-w-[90%] sm:max-w-[78%] rounded-3xl rounded-br-lg user-message px-4 py-3 sm:px-5 whitespace-pre-wrap break-words leading-relaxed">
          {message.content}
          {message.attachments?.length ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {message.attachments.map((file, i) => (
                <div key={`${file.name}-${i}`} className="flex max-w-full items-center gap-2 rounded-xl border border-white/15 bg-black/10 px-2.5 py-2 text-left">
                  <span className="shrink-0 opacity-80">{file.mimeType.startsWith("image/") ? <ImageIcon width={15} height={15} /> : <FileIcon width={15} height={15} />}</span>
                  <span className="min-w-0"><span className="block max-w-40 truncate text-xs font-medium">{file.name}</span><span className="text-[10px] opacity-65">{formatFileSize(file.size)}</span></span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="flex justify-start gap-3 animate-fade-in-up group">
      <img src="/logo-mark.png" alt="" className="w-6 h-6 mt-1 object-contain shrink-0" />
      <div className="min-w-0 flex-1">
        {message.provider && <p className="mb-1 text-[11px] capitalize text-base-50/45">{message.provider === "openrouter" ? "OpenRouter" : message.provider}</p>}
        <Markdown text={message.content} />
        {message.generatedImageId && <GeneratedImagePreview imageId={message.generatedImageId} />}
        {message.generatedImageDataUrl && <div className="mt-3 max-w-xl"><img src={message.generatedImageDataUrl} alt="Generated image" className="max-h-[32rem] w-full rounded-xl object-contain" /><a href={message.generatedImageDataUrl} download="nexora-image" className="mt-2 inline-block text-xs text-base-50/65">Download image</a></div>}
        <div className="flex items-center gap-1 mt-1 -ml-2 text-base-50/40">
          <button
            onClick={handleCopy}
            title="Copy"
            className="p-2 rounded-lg hover:bg-white/5 hover:text-base-50 transition-colors"
          >
            {copied ? <CheckIcon width={16} height={16} /> : <CopyIcon width={16} height={16} />}
          </button>
          {canSpeak && onSpeak && (
            <button
              onClick={() => onSpeak(message.content)}
              title="Read aloud"
              className="p-2 rounded-lg hover:bg-white/5 hover:text-base-50 transition-colors"
            >
              <SpeakerIcon width={16} height={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
