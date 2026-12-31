// Input validation for /api/chat. Never trust anything from the browser:
// anyone can call this API directly (curl, scripts), not just our frontend.

export const LIMITS = {
  messages: 40,
  contentChars: 8000,
  memories: 50,
  memoryLabelChars: 60,
  memoryValueChars: 300,
  nameChars: 40,
  personalityChars: 600,
};

const MODES = ["friendly", "coding", "study", "creative"];
// Old clients still send base64 in JSON; new clients use /api/uploads for binary files.
const MAX_FILE_DATA_CHARS = 11_200_000;
const MAX_FILE_TEXT_CHARS = 250_000;
const ALLOWED_FILE_TYPES = new Set([
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif",
  "application/pdf", "text/plain", "text/markdown", "text/csv", "application/json",
]);

// Strip control characters and cap length.
export function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").slice(0, max);
}

// Single line, no angle brackets (so user text can't fake our prompt tags).
export function oneLine(value, max) {
  return cleanText(value, max).replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
}

export function validateBody(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.messages)) {
    return { error: "messages array is required" };
  }
  if (body.messages.some((message) => Array.isArray(message?.attachments) && message.attachments.length > 5)) {
    return { error: "You can attach up to five files per message." };
  }

  let messages = body.messages
    .slice(-LIMITS.messages)
    .map((m) => ({
      role: m && m.role === "assistant" ? "assistant" : "user",
      geminiSteps: m?.role === "assistant" && Array.isArray(m.geminiSteps) && m.geminiSteps.length <= 128
        && m.geminiSteps.every((step) => step && typeof step === "object" && typeof step.type === "string" && step.type !== "user_input")
        && JSON.stringify(m.geminiSteps).length <= 262144 ? m.geminiSteps : undefined,
      content: cleanText(m && m.content, LIMITS.contentChars),
      attachments: Array.isArray(m && m.attachments) ? m.attachments.slice(0, 5).map((file) => ({
        name: oneLine(file && file.name, 180),
        mimeType: typeof (file && file.mimeType) === "string" ? file.mimeType.toLowerCase() : "",
        size: Number.isFinite(file?.size) ? Math.max(0, Math.floor(file.size)) : 0,
        uploadId: typeof file?.uploadId === "string" ? file.uploadId : "",
        data: typeof (file && file.data) === "string" ? file.data : "",
        text: typeof (file && file.text) === "string" ? file.text : "",
      })) : [],
    }))
    .filter((m) => m.content.trim().length > 0 || m.attachments.length > 0);

  // The model expects the conversation to start with the user.
  while (messages.length && messages[0].role !== "user") messages.shift();
  if (messages.length === 0) return { error: "messages array is required" };
  let lastUserMessageIndex = -1;
  messages.forEach((message, index) => { if (message.role === "user") lastUserMessageIndex = index; });

  let totalFileChars = 0;
  let totalDeclaredFileBytes = 0;
  for (const message of messages) {
    if (message.attachments.length && message.role !== "user") return { error: "Files can only be attached to user messages" };
    for (const file of message.attachments) {
      if (!file.name || !ALLOWED_FILE_TYPES.has(file.mimeType)) return { error: "Unsupported file type" };
      if ([file.data, file.text, file.uploadId].filter(Boolean).length > 1) return { error: "File data format is invalid" };
      if (file.uploadId) {
        if (!/^[0-9a-f-]{36}$/i.test(file.uploadId)) return { error: "File upload reference is invalid" };
        if (!file.size || file.size > MAX_UPLOAD_FILE_BYTES) return { error: `Each file must be no larger than ${Math.floor(MAX_UPLOAD_FILE_BYTES / 1024 / 1024)} MB.` };
        if (message === messages[lastUserMessageIndex]) totalDeclaredFileBytes += file.size;
        continue;
      }
      // Older saved chats may contain only attachment metadata. The resolver will
      // turn those into an explicit expired-upload note instead of rejecting all history.
      if (!file.data && !file.text) continue;
      if (file.mimeType.startsWith("image/") || file.mimeType === "application/pdf") {
        if (!file.data || file.data.length > MAX_FILE_DATA_CHARS) return { error: "File is empty or too large" };
        totalFileChars += file.data.length;
        if (message === messages[lastUserMessageIndex]) totalDeclaredFileBytes += Math.floor(file.data.length * 3 / 4);
      } else {
        if (!file.text || file.text.length > MAX_FILE_TEXT_CHARS) return { error: "Text file is empty or too large" };
        totalFileChars += file.text.length;
        if (message === messages[lastUserMessageIndex]) totalDeclaredFileBytes += Buffer.byteLength(file.text, "utf8");
      }
    }
  }
  if (totalFileChars > MAX_FILE_DATA_CHARS || totalDeclaredFileBytes > MAX_UPLOAD_TOTAL_BYTES) return { error: `Combined attachments must be no larger than ${Math.floor(MAX_UPLOAD_TOTAL_BYTES / 1024 / 1024)} MB.` };

  const mode = MODES.includes(body.mode) ? body.mode : "friendly";

  const memories = (Array.isArray(body.memories) ? body.memories : [])
    .slice(0, LIMITS.memories)
    .map((m) => ({
      label: oneLine(m && m.label, LIMITS.memoryLabelChars),
      value: oneLine(m && m.value, LIMITS.memoryValueChars),
    }))
    .filter((m) => m.label && m.value);

  return {
    messages,
    mode,
    temporary: body.temporary === true,
    memories,
    userName: oneLine(body.userName, LIMITS.nameChars),
    personality: oneLine(body.personality, LIMITS.personalityChars),
  };
}
import { MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_TOTAL_BYTES } from "./uploadStore.js";
