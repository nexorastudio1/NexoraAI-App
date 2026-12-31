import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp } from "../server.js";

const env = {
  GEMINI_API_KEY: "test-gemini", GROQ_API_KEY: "test-groq",
  AI_PROVIDER_ORDER: "gemini,cloudflare,groq",
  AI_PROVIDER_MAX_ATTEMPTS: "99", AI_RETRY_BASE_DELAY_MS: "100",
};

function groqStream(parts) {
  const events = parts.map((content) => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n");
  return new Response(events.join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
}

async function start(t, fetchImpl, overrides = {}) {
  const app = createApp({
    env: { ...env, ...overrides }, fetchImpl,
    authResolver: async () => ({ id: "test-user", email: "test@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" }),
  });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  return async (messages) => {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/chat/stream", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }),
    });
    const text = await response.text();
    const events = text.split("\n\n").filter((part) => part.startsWith("data: "))
      .map((part) => JSON.parse(part.slice(6)));
    return { status: response.status, text: events.map((event) => event.delta || "").join(""), events, raw: text };
  };
}

test("retries each temporary status at most three times before streaming through Groq", async (t) => {
  await Promise.all([408, 429, 500, 502, 503, 504].map(async (status) => {
    let gemini = 0, groq = 0;
    let history;
    const send = await start(t, async (url, options) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        gemini++;
        return Response.json({ error: { message: status === 429 ? "Quota exceeded per minute" : "Temporary failure" } }, { status });
      }
      groq++;
      history = JSON.parse(options.body).messages;
      return groqStream(["Recovered ", "answer."]);
    });
    const result = await send([
      { role: "user", content: "Remember 42." },
      { role: "assistant", content: "I will remember 42." },
      { role: "user", content: "Continue." },
    ]);
    assert.equal(result.status, 200);
    assert.equal(result.text, "Recovered answer.");
    assert.equal(gemini, 4);
    assert.equal(groq, 1);
    assert.deepEqual(history.slice(1).map((m) => [m.role, m.content]), [
      ["user", "Remember 42."], ["assistant", "I will remember 42."], ["user", "Continue."],
    ]);
  }));
});

test("uses Groq immediately for exhausted daily quota and rejected access", async (t) => {
  for (const status of [429, 401, 403]) {
    let gemini = 0, groq = 0;
    const send = await start(t, async (url) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        gemini++;
        return Response.json({ error: { message: status === 429 ? "Daily quota exhausted" : "Access rejected" } }, { status });
      }
      groq++;
      return groqStream(["Fallback."]);
    });
    assert.equal((await send([{ role: "user", content: "Hello" }])).text, "Fallback.");
    assert.equal(gemini, 1);
    assert.equal(groq, 1);
  }
});

test("streams long answers across consecutive turns without duplicating messages", async (t) => {
  let gemini = 0, groq = 0;
  const requests = [];
  const parts = Array.from({ length: 300 }, (_, i) => "Section " + i + ". ");
  const send = await start(t, async (url, options) => {
    if (String(url).includes("generativelanguage.googleapis.com")) {
      gemini++;
      return Response.json({ error: { message: "Daily quota exhausted" } }, { status: 429 });
    }
    groq++;
    requests.push(JSON.parse(options.body).messages);
    return groqStream(parts);
  });
  const messages = [];
  for (let i = 0; i < 5; i++) {
    messages.push({ role: "user", content: "Turn " + i });
    const response = await send(messages);
    assert.equal(response.text, parts.join(""));
    messages.push({ role: "assistant", content: response.text });
    assert.equal(requests.at(-1).length, messages.length);
  }
  assert.equal(gemini, 1);
  assert.equal(groq, 5);
});

test("does not switch providers after emitting partial text", async (t) => {
  let groq = 0;
  const send = await start(t, async (url) => {
    if (!String(url).includes("generativelanguage.googleapis.com")) { groq++; return groqStream(["Duplicate"]); }
    const events = [
      { event_type: "step.start", index: 0, step: { type: "model_output" } },
      { event_type: "step.delta", index: 0, delta: { type: "text", text: "Partial answer" } },
      { event_type: "error", error: { code: 503, message: "Temporary failure" } },
    ];
    return new Response(events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
      { headers: { "Content-Type": "text/event-stream" } });
  });
  const result = await send([{ role: "user", content: "Hello" }]);
  assert.equal(result.text, "Partial answer");
  assert.ok(result.events.some((event) => /interrupted/.test(event.error || "")));
  assert.equal(groq, 0);
});

test("labels streamed fallback when live search is unavailable", async (t) => {
  const send = await start(t, async (url) => String(url).includes("generativelanguage.googleapis.com")
    ? Response.json({ error: { message: "Daily quota exhausted" } }, { status: 429 })
    : groqStream(["An unverified answer."]));
  const result = await send([{ role: "user", content: "What is the latest release?" }]);
  assert.equal(result.status, 200);
  assert.match(result.text, /not based on verified web results/);
  assert.match(result.text, /An unverified answer/);
});

test("keeps time for Groq when Gemini consumes the request budget", async (t) => {
  let gemini = 0, groq = 0;
  const send = await start(t, async (url, options) => {
    if (String(url).includes("generativelanguage.googleapis.com")) {
      gemini++;
      return new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }));
    }
    groq++;
    return groqStream(["Recovered before the deadline."]);
  }, { AI_FIRST_TOKEN_TIMEOUT_MS: "1000", AI_TOTAL_TIMEOUT_MS: "2200" });
  const result = await send([{ role: "user", content: "Hello" }]);
  assert.equal(result.text, "Recovered before the deadline.");
  assert.equal(gemini, 1);
  assert.equal(groq, 1);
});
