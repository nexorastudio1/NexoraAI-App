// Character budgeting is a conservative, tokenizer-independent approximation.
// Keep the newest complete turns and always retain the latest user message.
export function limitConversationContext(messages, configuredLimit) {
  const limit = Math.max(8_000, Math.min(Number(configuredLimit) || 240_000, 1_000_000));
  const size = (message) => (message.content?.length || 0)
    + (message.attachments || []).reduce((sum, file) => sum + (file.text?.length
      || (file.buffer ? (file.mimeType?.startsWith("text/") ? file.buffer.length : 4096) : 0)), 0);
  let start = messages.length;
  let used = 0;
  while (start > 0) {
    const next = size(messages[start - 1]);
    if (used && used + next > limit) break;
    used += next;
    start--;
  }
  while (start < messages.length - 1 && messages[start].role !== "user") start++;
  return messages.slice(start);
}
