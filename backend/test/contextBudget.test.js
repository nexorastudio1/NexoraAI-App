import test from "node:test";
import assert from "node:assert/strict";
import { limitConversationContext } from "../contextBudget.js";

test("keeps recent complete turns within the context budget", () => {
  const messages = [
    { role: "user", content: "a".repeat(7000) },
    { role: "assistant", content: "b".repeat(3000) },
    { role: "user", content: "Recent question" },
  ];
  assert.deepEqual(limitConversationContext(messages, 8000), [messages[2]]);
});

test("retains the latest request even when its attachment exceeds the budget", () => {
  const latest = { role: "user", content: "Read this", attachments: [{ text: "x".repeat(9000) }] };
  assert.deepEqual(limitConversationContext([{ role: "user", content: "Earlier" }, latest], 8000), [latest]);
});
