import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { createApp as createExpressApp, retryDelayFor } from "../server.js";
import { createProviderSelector, expandProviderModels, getConfiguredProviders } from "../providers.js";
import { createPythonSandboxRunner, validatePythonFiles } from "../codeExecution.js";

const MB = 1024 * 1024;

function createApp(options = {}) {
  return createExpressApp({
    ...options,
    authResolver: options.authResolver || (async () => ({ id: "test-user", email: "test@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" })),
  });
}

async function startTestServer(app) {
  const server = createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

function openAISse(parts = ["Hello", " there."]) {
  const events = parts.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\r\n\r\n`).join("");
  return new Response(`${events}data: [DONE]\r\n\r\n`, { headers: { "Content-Type": "text/event-stream" } });
}

function geminiSse(text = "Image analyzed.") {
  return new Response(`event: step.start\ndata: ${JSON.stringify({ event_type: "step.start", step: { type: "model_output" } })}\n\nevent: step.delta\ndata: ${JSON.stringify({ event_type: "step.delta", delta: { type: "text", text } })}\n\nevent: interaction.completed\ndata: ${JSON.stringify({ event_type: "interaction.completed" })}\n\nevent: done\ndata: [DONE]\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

test("falls back to the configured Gemini model after a temporary 503", async (t) => {
  const models = [];
  const app = createApp({
    env: { GEMINI_API_KEY: "test-key", GEMINI_MODEL: "primary", GEMINI_FALLBACK_MODELS: "fallback,primary", AI_PROVIDER_ORDER: "gemini", AI_PROVIDER_MAX_ATTEMPTS: "1" },
    fetchImpl: async (_url, options) => {
      models.push(JSON.parse(options.body).model);
      if (models.length === 1) return Response.json({ error: { message: "Service unavailable" } }, { status: 503 });
      return geminiSse("Recovered successfully.");
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Explain a triangle." }] }),
  });
  assert.equal(response.status, 200);
  assert.equal(await readSseText(response), "Recovered successfully.");
  assert.deepEqual(models, ["primary", "fallback"]);
  const next = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Explain a circle." }] }),
  });
  assert.equal(await readSseText(next), "Recovered successfully.");
  assert.deepEqual(models, ["primary", "fallback", "fallback"]);
});

test("falls back when the first token takes too long", async (t) => {
  const models = [];
  const app = createApp({
    env: { GEMINI_API_KEY: "test-key", GEMINI_MODEL: "primary", GEMINI_FALLBACK_MODELS: "fallback",
      AI_FIRST_TOKEN_TIMEOUT_MS: "1000", AI_REQUEST_TIMEOUT_MS: "10000", AI_PROVIDER_MAX_ATTEMPTS: "1" },
    fetchImpl: async (_url, options) => {
      models.push(JSON.parse(options.body).model);
      if (models.length === 1) return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      });
      return geminiSse("Recovered after timeout.");
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Explain a triangle." }] }),
  });
  assert.equal(await readSseText(response), "Recovered after timeout.");
  assert.deepEqual(models, ["primary", "fallback"]);
});

async function readSseText(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  const deltas = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    const events = pending.split(/\r?\n\r?\n/);
    pending = events.pop() || "";
    for (const event of events) {
      const data = event.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      const parsed = JSON.parse(data);
      if (parsed.delta) deltas.push(parsed.delta);
    }
  }
  return deltas.join("");
}

test("streams a normal answer and preserves conversation history", async (t) => {
  let captured;
  const app = createApp({
    env: { OPENAI_API_KEY: "test-key", OPENAI_MODEL: "test-model", AI_PROVIDER_ORDER: "openai" },
    fetchImpl: async (_url, options) => {
      captured = JSON.parse(options.body);
      return openAISse(["The answer", " is 42."]);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "coding",
      messages: [
        { role: "user", content: "What is 6 times 7?" },
        { role: "assistant", content: "Let me calculate." },
        { role: "user", content: "Please answer directly." },
      ],
    }),
  });

  assert.equal(response.status, 200);
  assert.equal(await readSseText(response), "The answer is 42.");
  assert.deepEqual(captured.messages.map((message) => message.role), ["system", "user", "assistant", "user"]);
  assert.equal(captured.messages.at(-1).content, "Please answer directly.");
});

test("keeps health public but requires a Supabase-validated session for protected APIs", async (t) => {
  let authChecks = 0;
  const app = createExpressApp({
    env: { SUPABASE_URL: "https://project.test", SUPABASE_PUBLISHABLE_KEY: "publishable-test" },
    fetchImpl: async (_url, options) => {
      authChecks += 1;
      assert.equal(options.headers.Authorization, "Bearer invalid-session");
      return Response.json({ message: "invalid token" }, { status: 401 });
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  const missing = await fetch(`${baseUrl}/api/code/execute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "print(1)" }) });
  assert.equal(missing.status, 401);
  assert.equal(authChecks, 0);
  const invalid = await fetch(`${baseUrl}/api/code/execute`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer invalid-session" }, body: JSON.stringify({ code: "print(1)" }),
  });
  assert.equal(invalid.status, 401);
  assert.match((await invalid.json()).error, /invalid or expired/);
  assert.equal(authChecks, 1);
});

test("generates images through Gemini on the authenticated backend", async (t) => {
  let request;
  const imageData = Buffer.from("mock-png-bytes").toString("base64");
  const app = createApp({
    env: { GEMINI_API_KEY: "gemini-test-secret", GEMINI_IMAGE_MODEL: "test-image-model", AI_IMAGE_PROVIDER_ORDER: "gemini" },
    fetchImpl: async (url, options) => {
      request = { url: String(url), headers: options.headers, body: JSON.parse(options.body) };
      return Response.json({ status: "completed", steps: [{ type: "model_output", content: [{ type: "image", data: imageData, mime_type: "image/png" }] }] });
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const health = await fetch(`${baseUrl}/api/health`).then((response) => response.json());
  assert.equal(health.imageGenerationConfigured, true);
  assert.deepEqual(health.imageProviders, [{ provider: "gemini", model: "test-image-model" }]);
  assert.equal(JSON.stringify(health).includes("gemini-test-secret"), false);

  const response = await fetch(`${baseUrl}/api/images/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer user-session" },
    body: JSON.stringify({ prompt: "A mountain greenhouse at sunrise" }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: imageData, mimeType: "image/png", provider: "gemini", model: "test-image-model" });
  assert.equal(request.url, "https://generativelanguage.googleapis.com/v1beta/interactions");
  assert.equal(request.headers["x-goog-api-key"], "gemini-test-secret");
  assert.deepEqual(request.body, {
    model: "test-image-model", input: [{ type: "text", text: "A mountain greenhouse at sunrise" }],
    response_format: { type: "image", mime_type: "image/png" }, store: false,
  });
});

test("falls back from rate-limited Gemini image generation to configured OpenAI images", async (t) => {
  const requests = [];
  const imageData = Buffer.from("openai-mock-image").toString("base64");
  const app = createApp({
    env: {
      GEMINI_API_KEY: "gemini-test",
      OPENAI_API_KEY: "openai-test",
      OPENAI_IMAGE_MODEL: "openai-image-model",
      AI_PROVIDER_ORDER: "gemini,openai",
      AI_IMAGE_PROVIDER_ORDER: "gemini,openai",
    },
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).includes("generativelanguage.googleapis.com")) {
        return Response.json({ error: { message: "quota exceeded" } }, { status: 429 });
      }
      return Response.json({ data: [{ b64_json: imageData }] });
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const response = await fetch(`${baseUrl}/api/images/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer user-session" },
    body: JSON.stringify({ prompt: "A lighthouse" }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: imageData, mimeType: "image/png", provider: "openai", model: "openai-image-model" });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].url, "https://api.openai.com/v1/images/generations");
  assert.equal(requests[1].options.headers.Authorization, "Bearer openai-test");
  assert.deepEqual(JSON.parse(requests[1].options.body), { model: "openai-image-model", prompt: "A lighthouse", n: 1, size: "1024x1024", output_format: "png" });
});

test("image generation fails clearly when unconfigured or given an invalid prompt", async (t) => {
  let providerRequests = 0;
  const app = createApp({ env: {}, fetchImpl: async () => { providerRequests += 1; throw new Error("should not call a provider"); } });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const missing = await fetch(`${baseUrl}/api/images/generate`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer user-session" }, body: JSON.stringify({ prompt: "A lighthouse" }),
  });
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /Cloudflare Workers AI credentials/);

  const oversized = await fetch(`${baseUrl}/api/images/generate`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer user-session" }, body: JSON.stringify({ prompt: "x".repeat(3001) }),
  });
  assert.equal(oversized.status, 400);
  assert.match((await oversized.json()).error, /3,000 characters/);
  assert.equal(providerRequests, 0);
});

test("fails closed when backend Supabase authentication is not configured", async (t) => {
  const app = createExpressApp({ env: {} });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(`${baseUrl}/api/code/execute`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer some-token" }, body: JSON.stringify({ code: "print(1)" }),
  });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /SUPABASE_URL/);
});

test("does not allow an unverified email account through the API gate", async (t) => {
  const app = createApp({ authResolver: async () => ({ id: "unverified-user", email: "pending@example.com" }) });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(`${baseUrl}/api/code/execute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "print(1)" }) });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /Verify your email/);
});

test("temporary uploads are isolated by authenticated user", async (t) => {
  const app = createApp({
    env: { OPENAI_API_KEY: "test-key", AI_PROVIDER_ORDER: "openai" },
    authResolver: async (req) => ({ id: req.get("X-Test-User") || "user-a", email_confirmed_at: "2026-01-01T00:00:00Z" }),
    fetchImpl: async () => openAISse(["This should not be reached for a foreign upload."]),
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const upload = await fetch(`${baseUrl}/api/uploads`, {
    method: "POST", headers: { "Content-Type": "application/octet-stream", "X-File-Name": "private.jpg", "X-File-Type": "image/jpeg", "X-Test-User": "user-a" },
    body: Buffer.from("private test image"),
  });
  assert.equal(upload.status, 201);
  const file = await upload.json();
  const foreignChat = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Test-User": "user-b" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Analyze this", attachments: [{ name: file.name, mimeType: file.mimeType, size: file.size, uploadId: file.uploadId }] }] }),
  });
  assert.equal(foreignChat.status, 410);
  assert.match((await foreignChat.json()).error, /expired/);
});

test("keeps the JSON chat endpoint working", async (t) => {
  const app = createApp({
    env: { OPENAI_API_KEY: "test-key", AI_PROVIDER_ORDER: "openai" },
    fetchImpl: async () => openAISse(["JSON response works."]),
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(`${baseUrl}/api/chat`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] }),
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.text, "JSON response works.");
  assert.equal(body.provider, "openai");
});

test("uses Google Search grounding for current questions and returns clickable citations", async (t) => {
  let captured;
  const app = createApp({
    env: { GEMINI_API_KEY: "gemini-test", AI_PROVIDER_ORDER: "gemini" },
    fetchImpl: async (url, options) => {
      assert.match(String(url), /\/v1beta\/interactions$/);
      captured = JSON.parse(options.body);
      return Response.json({ steps: [{ type: "model_output", content: [{
        type: "text", text: "It is sunny in the example city.", annotations: [{ type: "url_citation", title: "Example Weather", url: "https://weather.example/current" }],
      }] }] });
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "What is the current weather today?" }] }),
  });
  assert.equal(response.status, 200);
  const text = await readSseText(response);
  assert.match(text, /Current web search/);
  assert.match(text, /\[Example Weather\]\(https:\/\/weather\.example\/current\)/);
  assert.deepEqual(captured.tools, [{ type: "google_search" }]);
  assert.equal(captured.model, "gemini-3.8-flash");
});

test("does not claim live search when no grounded provider is configured", async (t) => {
  let providerCalls = 0;
  const app = createApp({ env: { OPENAI_API_KEY: "openai-test", AI_PROVIDER_ORDER: "openai" }, fetchImpl: async () => { providerCalls += 1; return openAISse(["not used"]); } });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "What is the latest release?" }] }),
  });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /Live web search requires/);
  assert.equal(providerCalls, 0);
});

test("marks older attachment metadata as expired instead of silently dropping it", async (t) => {
  let captured;
  const app = createApp({
    env: { OPENAI_API_KEY: "test-key", AI_PROVIDER_ORDER: "openai" },
    fetchImpl: async (_url, options) => {
      captured = JSON.parse(options.body);
      return openAISse(["Please reattach the older file for more detail."]);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [
      { role: "user", content: "Analyze this", attachments: [{ name: "old.png", mimeType: "image/png", size: 9000 }] },
      { role: "assistant", content: "I saw the image." },
      { role: "user", content: "Tell me more." },
    ] }),
  });
  assert.equal(response.status, 200);
  const oldUserContent = Array.isArray(captured.messages[1].content)
    ? captured.messages[1].content.map((part) => part.text || "").join(" ")
    : captured.messages[1].content;
  assert.match(oldUserContent, /expired from temporary storage/);
  assert.equal(await readSseText(response), "Please reattach the older file for more detail.");
});

test("falls back to the next provider on a provider rate limit", async (t) => {
  const calls = [];
  const app = createApp({
    env: { GEMINI_API_KEY: "gemini-test", OPENAI_API_KEY: "openai-test", AI_PROVIDER_ORDER: "gemini,openai" },
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).includes("generativelanguage.googleapis.com")) {
        return Response.json({ error: { message: "quota exhausted" } }, { status: 429 });
      }
      return openAISse(["Fallback worked."]);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hi" }] }),
  });
  assert.equal(response.status, 200);
  assert.equal(await readSseText(response), "Fallback worked.");
  assert.equal(calls.length, 2);
  assert.match(calls[1], /api\.openai\.com/);
});

test("falls back after a provider timeout without retrying forever", async (t) => {
  let geminiCalls = 0;
  let openaiCalls = 0;
  const app = createApp({
    env: {
      GEMINI_API_KEY: "gemini-test", OPENAI_API_KEY: "openai-test",
      AI_PROVIDER_ORDER: "gemini,openai", AI_REQUEST_TIMEOUT_MS: "1000", AI_PROVIDER_MAX_ATTEMPTS: "1",
    },
    fetchImpl: async (url, options) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        geminiCalls += 1;
        return new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => {
          const error = new Error("timed out");
          error.name = "AbortError";
          reject(error);
        }, { once: true }));
      }
      openaiCalls += 1;
      return openAISse(["Recovered through fallback."]);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "test timeout fallback" }] }),
  });
  assert.equal(response.status, 200);
  assert.equal(await readSseText(response), "Recovered through fallback.");
  assert.equal(geminiCalls, 1);
  assert.equal(openaiCalls, 1);
});

test("prefers the faster recently healthy provider and cools down a rate-limited provider", () => {
  const selector = createProviderSelector([{ name: "gemini" }, { name: "openai" }]);
  assert.deepEqual(selector.order().map((provider) => provider.name), ["gemini", "openai"]);
  selector.success("gemini", 900);
  selector.success("openai", 200);
  assert.deepEqual(selector.order().map((provider) => provider.name), ["openai", "gemini"]);
  selector.failure("openai", { status: 429 });
  assert.deepEqual(selector.order().map((provider) => provider.name), ["gemini", "openai"]);
  const failed = selector.publicStatus().find((provider) => provider.provider === "openai");
  assert.equal(failed.consecutiveFailures, 1);
  assert.ok(failed.lastFailureAt);
  selector.failure("gemini", { status: 429, quotaExhausted: true });
  assert.equal(selector.publicStatus().find((provider) => provider.provider === "gemini").health, "quota-exhausted");
  selector.success("openai", 180);
  const recovered = selector.publicStatus().find((provider) => provider.provider === "openai");
  assert.equal(recovered.consecutiveFailures, 0);
  assert.equal(recovered.health, "healthy");
  assert.ok(recovered.lastSuccessAt);
});

test("uses a production Groq text model and a vision model for image conversations", () => {
  const env = { GROQ_API_KEY: "test-key", AI_PROVIDER_ORDER: "groq" };
  const providers = getConfiguredProviders(env);
  const textModels = expandProviderModels(providers, env, { messages: [{ attachments: [] }] });
  const imageModels = expandProviderModels(providers, env, { messages: [{ attachments: [{ mimeType: "image/png" }] }] });
  assert.equal(textModels[0].model, "openai/gpt-oss-120b");
  assert.equal(imageModels[0].model, "qwen/qwen3.8-27b");
});

test("uses exponential retry delays with jitter and respects provider Retry-After", () => {
  const error = { status: 503, retryable: true };
  const env = { AI_RETRY_BASE_DELAY_MS: "1000", AI_RETRY_MAX_WAIT_MS: "5000" };
  assert.equal(retryDelayFor(error, 0, env, () => 0), 750);
  assert.equal(retryDelayFor(error, 0, env, () => 1), 1250);
  assert.equal(retryDelayFor(error, 1, env, () => 0.5), 2000);
  assert.equal(retryDelayFor({ ...error, retryAfterMs: 2000 }, 0, env, () => 0), 2000);
  assert.equal(retryDelayFor({ ...error, quotaExhausted: true }, 0, env, () => 0), null);
});

test("falls back from an empty Gemini stream to Groq without losing conversation history", async (t) => {
  let groqRequest;
  const app = createApp({
    env: { GEMINI_API_KEY: "test-key", GROQ_API_KEY: "test-key", AI_PROVIDER_MAX_ATTEMPTS: "1" },
    fetchImpl: async (url, options) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        return new Response("data: [DONE]\\n\\n", { headers: { "Content-Type": "text/event-stream" } });
      }
      groqRequest = JSON.parse(options.body);
      return openAISse(["Backup answer."]);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(baseUrl + "/api/chat/stream", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [
      { role: "user", content: "First question" },
      { role: "assistant", content: "Earlier answer" },
      { role: "user", content: "Follow up" },
    ] }),
  });
  assert.equal(await readSseText(response), "Backup answer.");
  assert.equal(groqRequest.model, "openai/gpt-oss-120b");
  assert.deepEqual(groqRequest.messages.slice(-3).map((message) => message.role), ["user", "assistant", "user"]);
  assert.match(groqRequest.messages.at(-2).content, /Earlier answer/);
});

test("returns an aggregate error only after every configured provider fails", async (t) => {
  const calls = [];
  const app = createApp({
    env: { GEMINI_API_KEY: "test-key", GROQ_API_KEY: "test-key", AI_PROVIDER_MAX_ATTEMPTS: "1" },
    fetchImpl: async (url) => {
      calls.push(String(url).includes("generativelanguage.googleapis.com") ? "gemini" : "groq");
      return Response.json({ error: { message: "Temporary service failure" } }, { status: 503 });
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(baseUrl + "/api/chat/stream", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Try all providers" }] }),
  });
  const payload = await response.json();
  assert.equal(response.status, 503);
  assert.deepEqual(calls, ["gemini", "groq"]);
  assert.match(payload.error, /gemini/i);
  assert.match(payload.error, /groq/i);
});

test("does not retry an exhausted quota just because the provider supplied Retry-After", async (t) => {
  let geminiCalls = 0;
  let groqCalls = 0;
  const app = createApp({
    env: { GEMINI_API_KEY: "test-key", GROQ_API_KEY: "test-key" },
    fetchImpl: async (url) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        geminiCalls += 1;
        return Response.json({ error: { message: "Quota exceeded" } }, { status: 429, headers: { "Retry-After": "1" } });
      }
      groqCalls += 1;
      return openAISse(["Groq recovered the request."]);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(baseUrl + "/api/chat/stream", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Continue without quota retry" }] }),
  });
  assert.equal(await readSseText(response), "Groq recovered the request.");
  assert.equal(geminiCalls, 1);
  assert.equal(groqCalls, 1);
});

test("returns clear errors for missing or invalid provider keys", async (t) => {
  const emptyApp = createApp({ env: {} });
  const emptyServer = await startTestServer(emptyApp);
  t.after(() => { emptyApp.locals.uploadStore.close(); emptyServer.server.close(); });
  const missing = await fetch(`${emptyServer.baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] }),
  });
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /No AI provider is configured/);

  const invalidApp = createApp({
    env: { OPENAI_API_KEY: "never-return-this-secret", AI_PROVIDER_ORDER: "openai" },
    fetchImpl: async () => Response.json({ error: { message: "bad api key" } }, { status: 401 }),
  });
  const invalidServer = await startTestServer(invalidApp);
  t.after(() => { invalidApp.locals.uploadStore.close(); invalidServer.server.close(); });
  const invalid = await fetch(`${invalidServer.baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] }),
  });
  const body = await invalid.json();
  assert.equal(invalid.status, 503);
  assert.match(body.error, /rejected its API key/);
  assert.doesNotMatch(JSON.stringify(body), /never-return-this-secret/);
});

test("applies the chat rate limit without consuming a provider request", async (t) => {
  let providerCalls = 0;
  const app = createApp({
    env: { OPENAI_API_KEY: "test-key", AI_PROVIDER_ORDER: "openai" },
    rateLimitMax: 1,
    fetchImpl: async () => { providerCalls += 1; return openAISse(["ok"]); },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const request = () => fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hi" }] }),
  });
  const first = await request();
  assert.equal(first.status, 200);
  await first.text();
  const limited = await request();
  assert.equal(limited.status, 429);
  assert.equal(providerCalls, 1);
});

test("uploads a 13 MB image and sends it through Gemini Files API for vision", async (t) => {
  const calls = [];
  const app = createApp({
    env: { GEMINI_API_KEY: "gemini-test", GEMINI_MODEL: "test-vision", AI_PROVIDER_ORDER: "gemini" },
    fetchImpl: async (url, options) => {
      const address = String(url);
      calls.push({ url: address, method: options.method, body: options.body });
      if (address.endsWith("/upload/v1beta/files")) {
        return new Response(null, { status: 200, headers: { "x-goog-upload-url": "https://upload.test/file" } });
      }
      if (address === "https://upload.test/file") {
        assert.equal(options.body.length, 13 * MB);
        return Response.json({ file: { uri: "https://files.test/image" } });
      }
      const request = JSON.parse(options.body);
      assert.equal(request.input[0].content[1].uri, "https://files.test/image");
      assert.equal(request.input[0].content[1].type, "image");
      return geminiSse("This image contains the synthetic test picture.");
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const image = Buffer.alloc(13 * MB, 42);
  const upload = await fetch(`${baseUrl}/api/uploads`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "X-File-Name": "large-test.jpg", "X-File-Type": "image/jpeg" },
    body: image,
  });
  assert.equal(upload.status, 201);
  const uploaded = await upload.json();
  assert.equal(uploaded.size, 13 * MB);

  const analysis = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{
      role: "user", content: "What is in this image?",
      attachments: [{ name: uploaded.name, mimeType: uploaded.mimeType, size: uploaded.size, uploadId: uploaded.uploadId }],
    }] }),
  });
  assert.equal(analysis.status, 200);
  assert.equal(await readSseText(analysis), "This image contains the synthetic test picture.");
  assert.equal(calls.length, 3);
});

test("rejects files above the actual upload limit with a readable 413", async (t) => {
  const app = createApp({ env: {} });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const tooLarge = Buffer.alloc(25 * MB + 1);
  const response = await fetch(`${baseUrl}/api/uploads`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "X-File-Name": "too-large.jpg", "X-File-Type": "image/jpeg" },
    body: tooLarge,
  });
  assert.equal(response.status, 413);
  assert.match((await response.json()).error, /25 MB/);
});

test("validates and sends Python code to the isolated Docker runner", async (t) => {
  let received;
  const app = createApp({
    env: {},
    pythonRunner: async (files) => { received = files; return { stdout: "42\n", stderr: "", exitCode: 0, status: "completed" }; },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(`${baseUrl}/api/code/execute`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ files: [{ name: "main.py", content: "print(42)" }, { name: "helper.py", content: "VALUE = 42" }], mainFile: "main.py" }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(received, { files: [{ name: "main.py", content: "print(42)" }, { name: "helper.py", content: "VALUE = 42" }], mainFile: "main.py" });
  assert.equal((await response.json()).stdout, "42\n");

  const invalid = await fetch(`${baseUrl}/api/code/execute`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ files: [{ name: "../secret.py", content: "print('no')" }], mainFile: "../secret.py" }),
  });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /filenames/);
});

test("Docker runner enforces container isolation and never mounts host paths", async () => {
  let launch;
  let stdinText = "";
  const fakeSpawn = (binary, args, options) => {
    launch = { binary, args, options };
    const child = new EventEmitter();
    child.stdin = new Writable({ write(chunk, encoding, callback) { stdinText += chunk.toString(); callback(); } });
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    child.unref = () => {};
    setImmediate(() => { child.stdout.write("42\n"); child.emit("close", 0); });
    return child;
  };
  const runner = createPythonSandboxRunner({ spawnImpl: fakeSpawn, timeoutMs: 100 });
  const result = await runner({ code: "print(42)" });
  assert.equal(result.stdout, "42\n");
  assert.equal(launch.binary, "docker");
  for (const required of ["--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges:true", "--memory=128m", "--cpus=0.5", "--pids-limit=32", "--pull=never"]) assert.ok(launch.args.includes(required), `missing ${required}`);
  assert.equal(launch.args.some((arg) => arg === "--mount" || arg.startsWith("--mount=") || arg === "-v"), false);
  assert.equal("env" in launch.options, false);
  assert.deepEqual(JSON.parse(stdinText), { files: [{ name: "main.py", content: "print(42)" }], mainFile: "main.py" });
});

test("rejects Python path traversal, duplicate names, and oversized source files", () => {
  assert.throws(() => validatePythonFiles({ files: [{ name: "../x.py", content: "print(1)" }], mainFile: "../x.py" }), /filenames/);
  assert.throws(() => validatePythonFiles({ files: [{ name: "main.py", content: "x" }, { name: "main.py", content: "y" }] }), /appears more than once/);
  assert.throws(() => validatePythonFiles({ code: "x".repeat(33 * 1024) }), /up to 32 KB/);
});

test("denies admin APIs before loading data when the signed-in user has no admin role", async (t) => {
  const requested = [];
  const app = createApp({
    env: { SUPABASE_URL: "https://project.test", SUPABASE_PUBLISHABLE_KEY: "public-test" },
    authResolver: async () => ({ id: "user-a", email: "user@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" }),
    fetchImpl: async (url, options) => {
      requested.push(String(url));
      assert.equal(options.headers.Authorization, "Bearer user-session");
      return Response.json([]);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const response = await fetch(`${baseUrl}/api/admin/stats`, { headers: { Authorization: "Bearer user-session" } });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /Administrator access is required/);
  assert.equal(requested.length, 1);
  assert.match(requested[0], /user_roles/);
  assert.match(requested[0], /user_id=eq\.user-a/);
});

test("admin data loads only after the backend verifies an explicit role", async (t) => {
  const requested = [];
  const app = createApp({
    env: { SUPABASE_URL: "https://project.test", SUPABASE_PUBLISHABLE_KEY: "public-test" },
    authResolver: async () => ({ id: "admin-a", email: "admin@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" }),
    fetchImpl: async (url, options) => {
      requested.push({ url: String(url), options });
      if (String(url).includes("/user_roles?")) return Response.json([{ role: "admin" }]);
      if (String(url).endsWith("/rpc/nexora_admin_stats")) {
        return Response.json({ totalAccounts: 4, activeAccounts: 4, suspendedAccounts: 0, createdLast30Days: 2, loggedInLast30Days: 3 });
      }
      return Response.json([]);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const response = await fetch(`${baseUrl}/api/admin/stats`, { headers: { Authorization: "Bearer admin-session" } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).totalAccounts, 4);
  assert.equal(requested.length, 2);
  assert.match(requested[0].url, /user_roles/);
  assert.match(requested[1].url, /nexora_admin_stats/);
  assert.equal(requested[1].options.headers.Authorization, "Bearer admin-session");
});

test("search history endpoints always scope requests to the authenticated user", async (t) => {
  const requested = [];
  const app = createApp({
    env: { SUPABASE_URL: "https://project.test", SUPABASE_PUBLISHABLE_KEY: "public-test" },
    authResolver: async () => ({ id: "user-a", email_confirmed_at: "2026-01-01T00:00:00Z" }),
    fetchImpl: async (url, options) => {
      requested.push({ url: String(url), method: options.method || "GET" });
      return new Response(null, { status: 204 });
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const response = await fetch(`${baseUrl}/api/search-history?user_id=user-b`, { headers: { Authorization: "Bearer user-session" } });
  assert.equal(response.status, 200);
  assert.match(requested[0].url, /user_id=eq\.user-a/);
  assert.doesNotMatch(requested[0].url, /user_id=eq\.user-b/);

  const searchId = "123e4567-e89b-12d3-a456-426614174000";
  const deletion = await fetch(`${baseUrl}/api/search-history/${searchId}`, { method: "DELETE", headers: { Authorization: "Bearer user-session" } });
  assert.equal(deletion.status, 204);
  assert.match(requested[1].url, /user_id=eq\.user-a/);
  assert.match(requested[1].url, new RegExp(`id=eq\\.${searchId}`));
});

test("activity API accepts a narrow event allowlist and binds events to the verified user", async (t) => {
  const inserted = [];
  const app = createApp({
    env: { SUPABASE_URL: "https://project.test", SUPABASE_PUBLISHABLE_KEY: "public-test" },
    authResolver: async () => ({ id: "user-a", email_confirmed_at: "2026-01-01T00:00:00Z" }),
    fetchImpl: async (url, options) => {
      inserted.push({ url: String(url), body: JSON.parse(options.body) });
      return new Response(null, { status: 201 });
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const headers = { "Content-Type": "application/json", Authorization: "Bearer user-session" };
  const forged = await fetch(`${baseUrl}/api/activity`, { method: "POST", headers, body: JSON.stringify({ type: "login", user_id: "other-user" }) });
  assert.equal(forged.status, 400);
  assert.equal(inserted.length, 0);

  const logout = await fetch(`${baseUrl}/api/activity`, { method: "POST", headers, body: JSON.stringify({ type: "logout", user_id: "other-user" }) });
  assert.equal(logout.status, 202);
  assert.equal(inserted.length, 1);
  assert.deepEqual(inserted[0].body, { user_id: "user-a", activity_type: "logout" });
});

test("serves four consecutive chat requests without the old three-chat failure", async (t) => {
  let providerCalls = 0;
  const app = createApp({
    env: { OPENAI_API_KEY: "test-secret", AI_PROVIDER_ORDER: "openai", AI_PROVIDER_MAX_ATTEMPTS: "1" },
    fetchImpl: async () => { providerCalls += 1; return openAISse(["Still working."]); },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  for (let index = 0; index < 4; index += 1) {
    const response = await fetch(`${baseUrl}/api/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: `Question ${index + 1}` }] }),
    });
    assert.equal(response.status, 200);
    assert.equal(await readSseText(response), "Still working.");
  }
  assert.equal(providerCalls, 4);
});

test("keeps the latest forty turns of a long conversation in order", async (t) => {
  let captured;
  const app = createApp({
    env: { OPENAI_API_KEY: "test-secret", AI_PROVIDER_ORDER: "openai", AI_PROVIDER_MAX_ATTEMPTS: "1" },
    fetchImpl: async (_url, options) => { captured = JSON.parse(options.body); return openAISse(["History retained."]); },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const messages = Array.from({ length: 50 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: `Turn ${index}`,
  }));

  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
  });
  assert.equal(response.status, 200);
  assert.equal(await readSseText(response), "History retained.");
  assert.equal(captured.messages.length, 41);
  assert.equal(captured.messages[1].content, "Turn 10");
  assert.equal(captured.messages.at(-1).content, "Turn 49");
});

test("retries a temporary 429 after Retry-After and then streams the answer", async (t) => {
  let calls = 0;
  const app = createApp({
    env: {
      OPENAI_API_KEY: "test-secret", AI_PROVIDER_ORDER: "openai",
      AI_PROVIDER_MAX_ATTEMPTS: "3", AI_RETRY_BASE_DELAY_MS: "100", AI_RETRY_MAX_WAIT_MS: "1000",
    },
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return Response.json({ error: { message: "rate limit exceeded" } }, { status: 429, headers: { "Retry-After": "0.1" } });
      return openAISse(["Recovered after backoff."]);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const startedAt = Date.now();
  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Please answer." }] }),
  });
  assert.equal(response.status, 200);
  assert.equal(await readSseText(response), "Recovered after backoff.");
  assert.equal(calls, 2);
  assert.ok(Date.now() - startedAt >= 80, "the Retry-After delay should be observed");
});

test("does not retry daily quota exhaustion or invalid provider credentials", async (t) => {
  let quotaCalls = 0;
  const quotaApp = createApp({
    env: { GEMINI_API_KEY: "test-secret", AI_PROVIDER_ORDER: "gemini", AI_PROVIDER_MAX_ATTEMPTS: "3" },
    fetchImpl: async () => {
      quotaCalls += 1;
      return Response.json({ error: { message: "daily requests per day quota exceeded" } }, { status: 429 });
    },
  });
  const quotaServer = await startTestServer(quotaApp);
  t.after(() => { quotaApp.locals.uploadStore.close(); quotaServer.server.close(); });
  const quota = await fetch(`${quotaServer.baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] }),
  });
  assert.equal(quota.status, 429);
  assert.equal(quotaCalls, 1);
  assert.match((await quota.json()).error, /daily quota is exhausted/i);

  let keyCalls = 0;
  const keyApp = createApp({
    env: { OPENAI_API_KEY: "invalid-test-secret", AI_PROVIDER_ORDER: "openai", AI_PROVIDER_MAX_ATTEMPTS: "3" },
    fetchImpl: async () => {
      keyCalls += 1;
      return Response.json({ error: { message: "invalid API key" } }, { status: 401 });
    },
  });
  const keyServer = await startTestServer(keyApp);
  t.after(() => { keyApp.locals.uploadStore.close(); keyServer.server.close(); });
  const invalidKey = await fetch(`${keyServer.baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] }),
  });
  assert.equal(invalidKey.status, 503);
  assert.equal(keyCalls, 1);
  assert.match((await invalidKey.json()).error, /rejected its API key/);
});

test("supports a higher configured output limit and accounts for streamed token usage", async (t) => {
  let captured;
  const answer = "A detailed answer. ".repeat(300);
  const usageEvent = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 321, completion_tokens: 876 } })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  const app = createApp({
    env: { OPENAI_API_KEY: "test-secret", OPENAI_MODEL: "test-model", AI_PROVIDER_ORDER: "openai", AI_MAX_OUTPUT_TOKENS: "9000" },
    fetchImpl: async (_url, options) => {
      captured = JSON.parse(options.body);
      return new Response(usageEvent, { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Explain in detail." }] }),
  });
  assert.equal(response.status, 200);
  assert.equal((await readSseText(response)), answer);
  assert.equal(captured.max_completion_tokens, 9000);
  assert.equal(captured.stream_options.include_usage, true);
});

test("exposes protected AI usage metrics without returning configured API keys", async (t) => {
  const secret = "provider-secret-that-must-not-leak";
  const app = createApp({
    env: { OPENAI_API_KEY: secret, AI_PROVIDER_ORDER: "openai", SUPABASE_URL: "https://project.test", SUPABASE_PUBLISHABLE_KEY: "public-test" },
    authResolver: async () => ({ id: "admin-a", email: "admin@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" }),
    fetchImpl: async (url, options) => {
      if (String(url).includes("/chat/completions")) {
        const data = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Tracked answer" } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 7 } })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return new Response(data, { headers: { "Content-Type": "text/event-stream" } });
      }
      assert.equal(options.headers.Authorization, "Bearer admin-session");
      return Response.json([{ role: "admin" }]);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const chat = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] }),
  });
  assert.equal(chat.status, 200);
  await readSseText(chat);

  const response = await fetch(`${baseUrl}/api/admin/ai-usage`, { headers: { Authorization: "Bearer admin-session" } });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.usage.scope, "since-backend-start");
  assert.equal(payload.usage.requests, 1);
  assert.equal(payload.usage.inputTokens, 10);
  assert.equal(payload.usage.outputTokens, 7);
  assert.deepEqual(payload.providerStatus.map((provider) => provider.provider), ["openai"]);
  assert.equal(JSON.stringify(payload).includes(secret), false);
});

test("records grounded web searches and activity without storing regular chat text", async (t) => {
  const inserted = [];
  const app = createApp({
    env: {
      SUPABASE_URL: "https://project.test",
      SUPABASE_PUBLISHABLE_KEY: "public-test",
      GEMINI_API_KEY: "gemini-test",
      AI_PROVIDER_ORDER: "gemini",
    },
    authResolver: async () => ({ id: "user-a", email_confirmed_at: "2026-01-01T00:00:00Z" }),
    fetchImpl: async (url, options) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        return Response.json({ steps: [{ type: "model_output", content: [{ type: "text", text: "Current answer", annotations: [] }] }] });
      }
      if (String(url).includes("/rest/v1/")) {
        inserted.push({ url: String(url), body: JSON.parse(options.body) });
        return new Response(null, { status: 201 });
      }
      throw new Error(`Unexpected mocked request: ${url}`);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer user-session" },
    body: JSON.stringify({ messages: [{ role: "user", content: "What is the latest weather today?" }] }),
  });
  assert.equal(response.status, 200);
  await readSseText(response);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const search = inserted.find((entry) => entry.url.includes("/search_history"));
  const activity = inserted.find((entry) => entry.url.includes("/user_activity"));
  assert.deepEqual(search?.body, { user_id: "user-a", query: "What is the latest weather today?", search_type: "web" });
  assert.equal(activity?.body.user_id, "user-a");
  assert.equal(activity?.body.activity_type, "web_search");
  assert.equal(JSON.stringify(inserted).includes("regular chat"), false);
});

test("temporary chats record only an activity count and never persist searched prompts", async (t) => {
  const inserted = [];
  const app = createApp({
    env: {
      SUPABASE_URL: "https://project.test",
      SUPABASE_PUBLISHABLE_KEY: "public-test",
      GEMINI_API_KEY: "gemini-test",
      AI_PROVIDER_ORDER: "gemini",
    },
    authResolver: async () => ({ id: "user-a", email_confirmed_at: "2026-01-01T00:00:00Z" }),
    fetchImpl: async (url, options) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        return Response.json({ steps: [{ type: "model_output", content: [{ type: "text", text: "Current answer", annotations: [] }] }] });
      }
      if (String(url).includes("/rest/v1/")) {
        inserted.push({ url: String(url), body: JSON.parse(options.body) });
        return new Response(null, { status: 201 });
      }
      throw new Error(`Unexpected mocked request: ${url}`);
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });

  const response = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer user-session" },
    body: JSON.stringify({ temporary: true, messages: [{ role: "user", content: "Temporary confidential query: what is today's weather?" }] }),
  });
  assert.equal(response.status, 200);
  await readSseText(response);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(inserted.length, 1);
  assert.match(inserted[0].url, /\/user_activity$/);
  assert.deepEqual(inserted[0].body, { user_id: "user-a", activity_type: "temporary_chat", details: {} });
  assert.equal(JSON.stringify(inserted).includes("Temporary confidential query"), false);
  assert.equal(inserted.some((entry) => entry.url.includes("/search_history")), false);
});


test("uses Gemini 3.8 Flash by default and streams long contextual answers", async (t) => {
  let captured;
  const chunks = Array.from({ length: 120 }, (_, index) => "Part " + index + ". ");
  const app = createApp({
    env: { GEMINI_API_KEY: "test-key" },
    fetchImpl: async (_url, options) => {
      captured = JSON.parse(options.body);
      const events = chunks.map((text) => "data: " + JSON.stringify({ event_type: "step.delta", delta: { type: "text", text } }) + "\n\n").join("");
      return new Response(events + 'data: {"event_type":"interaction.completed","interaction":{"status":"completed"}}\n\n',
        { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(baseUrl + "/api/chat/stream", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [
      { role: "user", content: "Remember the number 42." },
      { role: "assistant", content: "I will remember 42." },
      { role: "user", content: "Write a long explanation." },
    ] }),
  });
  assert.equal(response.status, 200);
  assert.equal(await readSseText(response), chunks.join(""));
  assert.equal(captured.model, "gemini-3.8-flash");
  assert.equal(captured.stream, true);
  assert.deepEqual(captured.input.map((step) => step.type), ["user_input", "model_output", "user_input"]);
});

test("reports an unavailable Gemini model without silently changing models", async (t) => {
  const models = [];
  const app = createApp({
    env: { GEMINI_API_KEY: "test-key", GEMINI_FALLBACK_MODELS: "other-model",
      GROQ_API_KEY: "test-key", AI_PROVIDER_ORDER: "gemini,groq" },
    fetchImpl: async (_url, options) => {
      models.push(JSON.parse(options.body).model);
      return Response.json({ error: { message: "Model not found" } }, { status: 404 });
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(baseUrl + "/api/chat/stream", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] }),
  });
  assert.equal(response.status, 404);
  assert.match((await response.json()).error, /configured Gemini model/);
  assert.deepEqual(models, ["gemini-3.8-flash"]);
});

test("retries a temporary Gemini overload on the same model", async (t) => {
  const models = [];
  const app = createApp({
    env: { GEMINI_API_KEY: "test-key", AI_PROVIDER_ORDER: "gemini", AI_RETRY_BASE_DELAY_MS: "100" },
    fetchImpl: async (_url, options) => {
      models.push(JSON.parse(options.body).model);
      return models.length === 1
        ? Response.json({ error: { message: "Service unavailable" } }, { status: 503 })
        : geminiSse("Recovered.");
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(baseUrl + "/api/chat/stream", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] }),
  });
  assert.equal(await readSseText(response), "Recovered.");
  assert.deepEqual(models, ["gemini-3.8-flash", "gemini-3.8-flash"]);
});


test("carries Gemini thought signatures into the next conversation turn", async (t) => {
  const requests = [];
  const events = [
    { event_type: "step.start", index: 0, step: { type: "thought" } },
    { event_type: "step.delta", index: 0, delta: { type: "thought_signature", signature: "opaque-test-signature" } },
    { event_type: "step.stop", index: 0 },
    { event_type: "step.start", index: 1, step: { type: "model_output" } },
    { event_type: "step.delta", index: 1, delta: { type: "text", text: "Hello " } },
    { event_type: "step.delta", index: 1, delta: { type: "text", text: "there." } },
    { event_type: "step.stop", index: 1 },
    { event_type: "interaction.completed", interaction: { status: "completed" } },
  ];
  const app = createApp({
    env: { GEMINI_API_KEY: "test-key", AI_PROVIDER_ORDER: "gemini" },
    fetchImpl: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return new Response(events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join(""),
        { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const send = (messages) => fetch(baseUrl + "/api/chat/stream", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }),
  });
  const first = await send([{ role: "user", content: "Hello" }]);
  const payloads = (await first.text()).split("\n\n").filter(Boolean)
    .map((event) => JSON.parse(event.slice(6)));
  const steps = payloads.find((event) => event.done).geminiSteps;
  assert.deepEqual(steps, [
    { type: "thought", signature: "opaque-test-signature" },
    { type: "model_output", content: [{ type: "text", text: "Hello there." }] },
  ]);
  const next = await send([
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hello there.", geminiSteps: steps },
    { role: "user", content: "Continue." },
  ]);
  assert.equal(next.status, 200);
  await next.text();
  assert.deepEqual(requests[1].input.slice(1, 3), steps);
  assert.equal(requests[1].input.at(-1).type, "user_input");
});

test("reports a Gemini stream that ends before completion", async (t) => {
  const app = createApp({
    env: { GEMINI_API_KEY: "test-key", AI_PROVIDER_ORDER: "gemini" },
    fetchImpl: async () => new Response(
      'data: {"event_type":"step.delta","delta":{"type":"text","text":"Partial"}}\n\n',
      { headers: { "Content-Type": "text/event-stream" } }),
  });
  const { server, baseUrl } = await startTestServer(app);
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch(baseUrl + "/api/chat/stream", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] }),
  });
  assert.match(await response.text(), /response stream was interrupted/);
});
