import { randomUUID } from "node:crypto";

export const MAX_UPLOAD_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_UPLOAD_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_STORED_BYTES = 150 * 1024 * 1024;
const UPLOAD_TTL_MS = 30 * 60 * 1000;

export const ALLOWED_UPLOAD_TYPES = new Set([
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif",
  "application/pdf", "text/plain", "text/markdown", "text/csv", "application/json",
]);

export function createUploadStore({ ttlMs = UPLOAD_TTL_MS, maxStoredBytes = MAX_STORED_BYTES } = {}) {
  const uploads = new Map();
  let storedBytes = 0;

  function remove(id) {
    const entry = uploads.get(id);
    if (!entry) return false;
    storedBytes -= entry.buffer.length;
    uploads.delete(id);
    return true;
  }

  function prune(now = Date.now()) {
    for (const [id, entry] of uploads) {
      if (now - entry.createdAt > ttlMs) remove(id);
    }
  }

  const timer = setInterval(prune, Math.min(ttlMs, 60_000));
  timer.unref?.();

  return {
    add({ userId, name, mimeType, buffer }) {
      if (!userId) {
        const error = new Error("A signed-in account is required to store uploads.");
        error.status = 401;
        throw error;
      }
      prune();
      if (storedBytes + buffer.length > maxStoredBytes) {
        const error = new Error("Temporary upload storage is full. Wait a moment and retry.");
        error.status = 507;
        throw error;
      }
      const id = randomUUID();
      const entry = { id, userId, name, mimeType, size: buffer.length, buffer, createdAt: Date.now(), geminiUri: null };
      uploads.set(id, entry);
      storedBytes += buffer.length;
      return entry;
    },
    get(id, userId) {
      prune();
      const entry = uploads.get(id);
      return entry && entry.userId === userId ? entry : null;
    },
    remove(id, userId) {
      const entry = uploads.get(id);
      if (!entry || (userId && entry.userId !== userId)) return false;
      return remove(id);
    },
    getStoredBytes() { prune(); return storedBytes; },
    close() { clearInterval(timer); uploads.clear(); storedBytes = 0; },
  };
}
