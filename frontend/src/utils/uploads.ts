import { API_URL } from "../constants";
import type { AttachmentInfo } from "../types";
import { getAuthHeaders } from "../lib/supabase";

export interface FilePayload extends AttachmentInfo {
  uploadId: string;
  previewUrl?: string;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  html: "text/plain",
  htm: "text/plain",
  xml: "text/plain",
  js: "text/plain",
  jsx: "text/plain",
  ts: "text/plain",
  tsx: "text/plain",
  css: "text/plain",
  py: "text/plain",
  java: "text/plain",
  c: "text/plain",
  cpp: "text/plain",
  h: "text/plain",
  cs: "text/plain",
  sql: "text/plain",
  yml: "text/plain",
  yaml: "text/plain",
  toml: "text/plain",
  log: "text/plain",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
};

export const ACCEPTED_UPLOADS = ".pdf,.txt,.md,.csv,.json,image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif";
export const ACCEPTED_DOCUMENT_UPLOADS = ".pdf,.txt,.md,.csv,.json,.html,.htm,.xml,.js,.jsx,.ts,.tsx,.css,.py,.java,.c,.cpp,.h,.cs,.sql,.yml,.yaml,.toml,.log";
export const MAX_UPLOAD_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_UPLOAD_TOTAL_BYTES = 50 * 1024 * 1024;
export const MAX_TEXT_FILE_BYTES = 240 * 1024;

export function getSupportedMimeType(file: File): string | null {
  const extension = file.name.split(".").pop()?.toLowerCase() || "";
  const extensionMime = MIME_BY_EXTENSION[extension];
  if (extensionMime) return extensionMime;
  const mime = file.type || "";
  return Object.values(MIME_BY_EXTENSION).includes(mime) ? mime : null;
}

async function uploadFile(file: File, mimeType: string, onProgress?: (loaded: number, total: number) => void) {
  const authHeaders = await getAuthHeaders();
  return new Promise<{ uploadId: string; size: number }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}/api/uploads`);
    xhr.timeout = 120_000;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
    xhr.setRequestHeader("X-File-Type", mimeType);
    xhr.setRequestHeader("Authorization", authHeaders.Authorization);
    xhr.upload.onprogress = (event) => onProgress?.(event.loaded, event.lengthComputable ? event.total : file.size);
    xhr.onerror = () => reject(new Error("Upload failed because the backend could not be reached. Check the connection and retry."));
    xhr.ontimeout = () => reject(new Error("Upload timed out. Check the connection and retry."));
    xhr.onload = () => {
      let result: { uploadId?: string; size?: number; error?: string } = {};
      try { result = JSON.parse(xhr.responseText); } catch { /* report a useful status below */ }
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(result.error || `Upload failed (HTTP ${xhr.status}).`));
        return;
      }
      if (!result.uploadId) {
        reject(new Error("The backend stored the file but did not return an upload reference."));
        return;
      }
      resolve({ uploadId: result.uploadId, size: result.size ?? file.size });
    };
    xhr.send(file);
  });
}

export async function prepareUpload(
  file: File,
  onProgress?: (loaded: number, total: number) => void,
): Promise<FilePayload> {
  const mimeType = getSupportedMimeType(file);
  if (!mimeType) throw new Error(`${file.name} is not a supported file type. Use an image, PDF, text, data, or source file.`);
  if (file.size > MAX_UPLOAD_FILE_BYTES) throw new Error(`${file.name} is too large. Each file can be up to 25 MB.`);
  if ((mimeType.startsWith("text/") || mimeType === "application/json") && file.size > MAX_TEXT_FILE_BYTES) {
    throw new Error(`${file.name} is too large. Text files must be under 240 KB.`);
  }

  const stored = await uploadFile(file, mimeType, onProgress);
  return {
    name: file.name,
    mimeType,
    size: stored.size,
    uploadId: stored.uploadId,
    ...(mimeType.startsWith("image/") ? { previewUrl: URL.createObjectURL(file) } : {}),
  };
}

export function removeUpload(uploadId: string) {
  void getAuthHeaders().then((headers) => fetch(`${API_URL}/api/uploads/${encodeURIComponent(uploadId)}`, {
    method: "DELETE",
    headers,
    signal: AbortSignal.timeout(5_000),
  })).catch(() => {});
}

export function formatFileSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
