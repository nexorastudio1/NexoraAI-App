import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { API_URL } from "../constants";
import { getAuthHeaders, supabase } from "../lib/supabase";
import { DownloadIcon, ImageIcon, TrashIcon } from "./Icons";

const IMAGE_BUCKET = "generated-images";

interface ImageRow {
  id: string;
  user_id: string;
  prompt: string;
  model: string;
  mime_type: string;
  storage_path: string;
  created_at: string;
}

interface SavedImage extends ImageRow { url: string }
interface GeneratedImage { data: string; mimeType: string; model: string; prompt: string; id: string }
type ImageStyle = "auto" | "photorealistic" | "digital art" | "anime illustration" | "logo and brand design" | "watercolor illustration" | "3D render";

function base64Blob(data: string, mimeType: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mimeType });
}

function extensionFor(mimeType: string) {
  return mimeType === "image/jpeg" ? "jpg" : mimeType === "image/webp" ? "webp" : "png";
}

async function downloadUrl(url: string, filename: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("The image could not be downloaded. Try again.");
  const localUrl = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = localUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(localUrl), 1000);
}

export function ImagesPanel({ user, onAddToChat }: { user: User; onAddToChat?: (imageId: string, prompt: string) => void }) {
  const [prompt, setPrompt] = useState("");
  const [style, setStyle] = useState<ImageStyle>("auto");
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [results, setResults] = useState<GeneratedImage[]>([]);
  const [count, setCount] = useState(1);
  const [progress, setProgress] = useState(0);
  const generation = useRef<AbortController | null>(null);
  const [images, setImages] = useState<SavedImage[]>([]);
  const [loadingImages, setLoadingImages] = useState(true);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [promptLimit, setPromptLimit] = useState(3000);
  const [error, setError] = useState<string | null>(null);

  const loadImages = useCallback(async () => {
    if (!supabase) {
      setError("Supabase is not configured for this build.");
      setLoadingImages(false);
      return;
    }
    setLoadingImages(true);
    setError(null);
    try {
      const { data, error: queryError } = await supabase
        .from("generated_images")
        .select("id,user_id,prompt,model,mime_type,storage_path,created_at")
        .order("created_at", { ascending: false })
        .limit(60);
      if (queryError) throw new Error(`Saved image history is not available. Apply supabase/migrations/20261204_generated_image_library.sql. ${queryError.message}`);
      const rows = (data || []) as ImageRow[];
      if (!rows.length) { setImages([]); return; }

      const { data: signed, error: signedError } = await supabase.storage.from(IMAGE_BUCKET)
        .createSignedUrls(rows.map((row) => row.storage_path), 60 * 60);
      if (signedError) throw new Error(`Saved images could not be opened. Check the generated-images Storage policies. ${signedError.message}`);
      const signedByPath = new Map<string, string>();
      for (const item of signed || []) if (item.path && item.signedUrl) signedByPath.set(item.path, item.signedUrl);
      setImages(rows.flatMap((row) => {
        const url = signedByPath.get(row.storage_path);
        return url ? [{ ...row, url }] : [];
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Saved images could not be loaded. Check your Supabase connection and Storage policies.");
      setImages([]);
    } finally {
      setLoadingImages(false);
    }
  }, []);

  useEffect(() => {
    let current = true;
    void fetch(`${API_URL}/api/health`).then((response) => response.json()).then((health: { imageGenerationConfigured?: boolean; imagePromptMaxChars?: number }) => {
      if (current) {
        setConfigured(Boolean(health.imageGenerationConfigured));
        if (health.imagePromptMaxChars) setPromptLimit(health.imagePromptMaxChars);
      }
    }).catch(() => { if (current) setConfigured(null); });
    void loadImages();
    return () => { current = false; };
  }, [loadImages]);

  useEffect(() => () => generation.current?.abort(), []);

  const generate = async () => {
    if (generation.current) return;
    const cleaned = prompt.trim();
    if (!cleaned) { setError("Describe the image you want to generate."); return; }
    const imagePrompt = style === "auto" ? cleaned : `Visual style: ${style}.\n${cleaned}`;
    if (imagePrompt.length > promptLimit) { setError(`This prompt and style exceed the ${promptLimit.toLocaleString()} character limit. Shorten the description or choose Auto style.`); return; }
    setGenerating(true);
    setError(null);
    const controller = new AbortController();
    generation.current = controller;
    setProgress(0);
    try {
      const headers = { "Content-Type": "application/json", ...await getAuthHeaders() };
      for (let index = 0; index < count; index++) {
        setProgress(index + 1);
        const timeout = window.setTimeout(() => controller.abort(), 150_000);
        try {
          const response = await fetch(`${API_URL}/api/images/generate`, {
            method: "POST", headers, signal: controller.signal,
            body: JSON.stringify({ prompt: imagePrompt }),
          });
          const payload = await response.json().catch(() => null) as (Omit<GeneratedImage, "id" | "prompt"> & { error?: string }) | null;
          if (!response.ok) throw new Error(payload?.error || "Image generation failed. Try again.");
          if (!payload?.data || !payload.mimeType) throw new Error("The image provider returned no image. Try again.");
          setResults((current) => [...current, { ...payload, prompt: imagePrompt, id: crypto.randomUUID() }]);
        } finally {
          window.clearTimeout(timeout);
        }
      }
      setConfigured(true);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Image generation failed. Check your connection and try again.");
      else setError("Image generation stopped or timed out. Any completed images are still available below.");
    } finally {
      generation.current = null;
      setGenerating(false);
    }
  };

  const saveResult = async (result: GeneratedImage, addToChat = false) => {
    if (!supabase || saving) return;
    setSaving(true);
    setError(null);
    const storagePath = `${user.id}/${crypto.randomUUID()}.${extensionFor(result.mimeType)}`;
    try {
      const image = base64Blob(result.data, result.mimeType);
      const { error: uploadError } = await supabase.storage.from(IMAGE_BUCKET).upload(storagePath, image, {
        contentType: result.mimeType,
        upsert: false,
      });
      if (uploadError) throw uploadError;
      const { data: saved, error: insertError } = await supabase.from("generated_images").insert({
        user_id: user.id,
        prompt: result.prompt,
        model: result.model,
        mime_type: result.mimeType,
        storage_path: storagePath,
      }).select("id").single();
      if (insertError) {
        await supabase.storage.from(IMAGE_BUCKET).remove([storagePath]);
        throw insertError;
      }
      await loadImages();
      setResults((current) => current.filter((item) => item.id !== result.id));
      if (addToChat && saved?.id) onAddToChat?.(saved.id, result.prompt);
    } catch (cause) {
      setError(cause instanceof Error ? `The image was generated but could not be saved. ${cause.message}` : "The image was generated but could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const deleteImage = async (image: SavedImage) => {
    if (!supabase || !confirm("Delete this saved image?")) return;
    setError(null);
    const { error: fileError } = await supabase.storage.from(IMAGE_BUCKET).remove([image.storage_path]);
    if (fileError) { setError(`The saved image could not be deleted. ${fileError.message}`); return; }
    const { error: rowError } = await supabase.from("generated_images").delete().eq("id", image.id).eq("user_id", user.id);
    if (rowError) { setError(`The image file was removed, but its history record could not be deleted. ${rowError.message}`); return; }
    setImages((current) => current.filter((item) => item.id !== image.id));
  };

  const downloadGenerated = async (result: GeneratedImage) => {
    try {
      const url = URL.createObjectURL(base64Blob(result.data, result.mimeType));
      const link = document.createElement("a");
      link.href = url;
      link.download = `nexora-image.${extensionFor(result.mimeType)}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError("The generated image could not be downloaded.");
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl px-4 py-7 sm:px-8 sm:py-10">
        <div className="mb-7">
          <p className="eyebrow mb-2">CREATE WITH NEXORA</p>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-base-50 sm:text-4xl">Image studio</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-base-50/55">Turn a description into an image, then save it to your private library or download it.</p>
        </div>

        {configured === false && <div className="mb-5 rounded-xl border border-amber-300/20 bg-amber-300/[0.07] px-4 py-3 text-sm leading-6 text-amber-100/85">To enable free image generation, add <code className="rounded bg-black/20 px-1.5 py-0.5">CLOUDFLARE_ACCOUNT_ID</code> and <code className="rounded bg-black/20 px-1.5 py-0.5">CLOUDFLARE_API_TOKEN</code> to the backend environment, then restart the API.</div>}
        {error && <p role="alert" className="mb-4 rounded-xl border border-red-400/20 bg-red-400/[0.06] px-4 py-3 text-sm leading-6 text-red-200">{error}</p>}

        <section className="feature-card rounded-2xl border border-white/[0.085] p-4 sm:p-6">
          <label htmlFor="image-prompt" className="mb-2 block text-sm font-medium text-base-50/85">Describe the image</label>
          <textarea
            id="image-prompt"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            maxLength={promptLimit}
            rows={4}
            placeholder="A quiet glass greenhouse in the mountains at sunrise, soft film photography…"
            className="w-full resize-y rounded-xl border border-white/10 bg-black/15 p-3.5 text-sm leading-6 text-base-50 outline-none placeholder:text-base-50/35 focus:border-ember/50"
          />
          <label htmlFor="image-style" className="mb-2 mt-4 block text-sm font-medium text-base-50/85">Style</label>
          <select id="image-style" value={style} onChange={(event) => setStyle(event.target.value as ImageStyle)} className="w-full rounded-xl border border-white/10 bg-base-900 px-3.5 py-3 text-sm text-base-50 outline-none focus:border-ember/50 sm:max-w-sm">
            <option value="auto">Choose from prompt</option>
            <option value="photorealistic">Photorealistic</option>
            <option value="digital art">Digital art</option>
            <option value="anime illustration">Anime illustration</option>
            <option value="logo and brand design">Logo and brand design</option>
            <option value="watercolor illustration">Watercolor illustration</option>
            <option value="3D render">3D render</option>
          </select>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-base-50/40">{prompt.length}/{promptLimit.toLocaleString()} · Generated images are private to your account when saved.</span>
            <label className="flex items-center gap-2 text-xs text-base-50/70">Images
              <select value={count} disabled={generating} onChange={(event) => setCount(Number(event.target.value))} className="rounded-lg bg-surface-light px-3 py-2 text-base-50">
                {[1, 2, 3, 4].map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <button type="button" onClick={() => void generate()} disabled={generating || configured === false || !prompt.trim()} className="flex min-h-10 items-center gap-2 rounded-xl accent-gradient px-4 py-2 text-sm font-medium text-onaccent shadow-glow transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45">
              {generating ? <><span className="generation-spinner" /> Creating {progress}/{count}…</> : <><ImageIcon width={17} height={17} /> Generate image{count > 1 ? "s" : ""}</>}
            </button>
          </div>
        </section>

        {results.map((result) => <section key={result.id} className="mt-6 feature-card overflow-hidden rounded-2xl border border-white/[0.085]">
          <img src={`data:${result.mimeType};base64,${result.data}`} alt={result.prompt} className="mx-auto max-h-[70vh] w-full object-contain bg-black/15" />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] p-4 sm:px-5">
            <p className="min-w-0 flex-1 text-sm leading-5 text-base-50/65">{result.prompt}</p>
            <div className="flex shrink-0 gap-2">
              <button type="button" onClick={() => void downloadGenerated(result)} className="flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-sm text-base-50/75 hover:bg-white/5"><DownloadIcon width={16} height={16} /> Download</button>
              <button type="button" onClick={() => void saveResult(result)} disabled={saving} className="rounded-lg border border-white/10 px-3 py-2 text-sm text-base-50/75 hover:bg-white/5 disabled:opacity-50">Save to library</button>
              <button type="button" onClick={() => void saveResult(result, true)} disabled={saving || results.length > 1 || generating} title={results.length > 1 ? "Save the other generated images first" : undefined} className="rounded-lg bg-ember px-3 py-2 text-sm font-medium text-onaccent hover:brightness-110 disabled:opacity-50">Add to chat</button>
            </div>
          </div>
        </section>)}

        <section className="mt-10">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-base-50">Saved images</h2>
              <p className="mt-1 text-sm text-base-50/45">Private images saved to your Nexora account.</p>
            </div>
            <span className="text-xs text-base-50/40">Showing up to 60 recent images</span>
          </div>
          {loadingImages ? <div className="flex items-center gap-2 py-8 text-sm text-base-50/45"><span className="generation-spinner" /> Loading your library…</div> : images.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 px-5 py-10 text-center">
              <ImageIcon width={25} height={25} className="mx-auto text-base-50/30" />
              <p className="mt-3 text-sm text-base-50/55">No saved images yet.</p>
              <p className="mt-1 text-xs text-base-50/35">Generated images appear here after you save them.</p>
            </div>
          ) : <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {images.map((image) => <article key={image.id} className="feature-card overflow-hidden rounded-2xl border border-white/[0.085]">
              <img src={image.url} alt={image.prompt} loading="lazy" className="aspect-square w-full bg-black/15 object-contain" />
              <div className="p-4">
                <p className="line-clamp-3 min-h-[3.75rem] text-sm leading-5 text-base-50/70">{image.prompt}</p>
                <p className="mt-2 text-[11px] text-base-50/35">{new Date(image.created_at).toLocaleDateString()} · {image.model}</p>
                <div className="mt-3 flex items-center justify-between border-t border-white/[0.07] pt-3">
                  <button type="button" onClick={() => void downloadUrl(image.url, `nexora-image-${image.id}.${extensionFor(image.mime_type)}`).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "The image could not be downloaded."))} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-base-50/65 hover:bg-white/5"><DownloadIcon width={15} height={15} /> Download</button>
                  <button type="button" onClick={() => void deleteImage(image)} aria-label="Delete saved image" className="flex h-8 w-8 items-center justify-center rounded-lg text-base-50/45 hover:bg-red-400/10 hover:text-red-300"><TrashIcon width={15} height={15} /></button>
                </div>
              </div>
            </article>)}
          </div>}
        </section>
      </div>
    </div>
  );
}
