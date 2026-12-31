import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp } from "../server.js";
import { createProviderSelector, getConfiguredProviders } from "../providers.js";
import { verifyFreeModel } from "../openRouterModels.js";
import { searchWeb } from "../webSearch.js";
import { createAiUsageMetrics } from "../aiUsageMetrics.js";

const env = {
  GEMINI_API_KEY: "test-gemini", GROQ_API_KEY: "test-groq", OPENROUTER_API_KEY: "test-router",
  AI_PROVIDER_MAX_ATTEMPTS: "1", AI_PROVIDER_ORDER: "gemini,groq,openrouter",
};
const messages = [
  { role: "user", content: "Remember 42." },
  { role: "assistant", content: "I will remember 42." },
  { role: "user", content: "Continue." },
];
function stream(parts) {
  return new Response(parts.map((content) => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n").join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
}
async function start(t, fetchImpl, overrides = {}) {
  const app = createApp({ env: { ...env, ...overrides }, fetchImpl, authResolver: async () => ({ id: "test-user", email: "test@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" }) });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  return async (body = messages) => {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/chat/stream", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: body }),
    });
    const raw = await response.text();
    const events = raw.split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)));
    return { status: response.status, events, text: events.map((x) => x.delta || "").join("") };
  };
}

test("routes from Gemini through Groq to a verified free OpenRouter model with history", async (t) => {
  const calls = [];
  let routerBody;
  const send = await start(t, async (url, options = {}) => {
    const address = String(url);
    if (address.includes("generativelanguage.googleapis.com")) {
      calls.push("gemini");
      return Response.json({ error: { message: "Daily quota exhausted" } }, { status: 429 });
    }
    if (address.includes("api.groq.com")) {
      calls.push("groq");
      return Response.json({ error: { message: "Overloaded" } }, { status: 503 });
    }
    if (address.endsWith("/api/v1/models")) {
      calls.push("catalog");
      return Response.json({ data: [{ id: "openrouter/free", pricing: { prompt: "0", completion: "0" } }] });
    }
    if (address.includes("openrouter.ai/api/v1/chat/completions")) {
      calls.push("openrouter");
      routerBody = JSON.parse(options.body);
      return stream(["A long ", "answer."]);
    }
    throw new Error("Unexpected request");
  });
  const result = await send();
  assert.equal(result.status, 200);
  assert.equal(result.text, "A long answer.");
  assert.deepEqual(calls, ["gemini", "groq", "catalog", "openrouter"]);
  assert.equal(result.events.at(-1).provider, "openrouter");
  assert.equal(routerBody.model, "openrouter/free");
  assert.equal(routerBody.provider.max_price.prompt, 0);
  assert.deepEqual(routerBody.messages.slice(1).map(({ role, content }) => ({ role, content })), messages);
});

test("rejects paid or unavailable OpenRouter models before inference", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return Response.json({ data: [{ id: "example/paid:free", pricing: { prompt: "0.01", completion: "0" } }] });
  };
  assert.equal(await verifyFreeModel("example/paid", { fetchImpl }), false);
  assert.equal(calls, 0);
  assert.equal(await verifyFreeModel("example/paid:free", { fetchImpl }), false);
  assert.equal(calls, 1);
});

test("provider priority recovers after cooldown", async () => {
  const providers = getConfiguredProviders(env);
  const selector = createProviderSelector(providers, { cooldownMs: 10, preferPrimary: true });
  selector.failure("gemini", { status: 503 });
  assert.equal(selector.order()[0].name, "groq");
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(selector.order()[0].name, "gemini");
});

test("search is optional and sources are included in streamed answers", async (t) => {
  const calls = [];
  const send = await start(t, async (url, options = {}) => {
    const address = String(url);
    if (address.includes("api.tavily.com")) {
      calls.push("search");
      return Response.json({ results: [{ title: "Official source", url: "https://example.com/news", content: "A current fact." }] });
    }
    if (address.includes("api.groq.com")) {
      calls.push("groq");
      const body = JSON.parse(options.body);
      assert.match(body.messages[0].content, /A current fact/);
      return stream(["Current answer."]);
    }
    if (address.includes("generativelanguage.googleapis.com")) {
      calls.push("gemini");
      return Response.json({ error: { message: "Daily quota exhausted" } }, { status: 429 });
    }
    throw new Error("Unexpected request");
  }, { GEMINI_API_KEY: "", OPENROUTER_API_KEY: "", TAVILY_API_KEY: "test-tavily" });
  const result = await send([{ role: "user", content: "What is the latest news?" }]);
  assert.match(result.text, /https:\/\/example.com\/news/);
  assert.deepEqual(calls, ["search", "groq"]);
});

test("search skips requests when not configured", async () => {
  const result = await searchWeb("hello", { env: {}, fetchImpl: () => { throw new Error("Unexpected request"); } });
  assert.deepEqual(result, []);
});

test("monitoring tracks active providers and last successful request", () => {
  let time = 0;
  const metrics = createAiUsageMetrics({ now: () => time });
  metrics.start("gemini");
  assert.equal(metrics.snapshot().activeProvider, "gemini");
  time = 1000;
  metrics.record({ provider: "gemini", model: "test", status: "success", elapsedMs: 20 });
  metrics.finish("gemini");
  const snapshot = metrics.snapshot([{ provider: "gemini", model: "test" }]);
  assert.equal(snapshot.activeProvider, null);
  assert.equal(snapshot.providers[0].lastSuccessfulAt, new Date(time).toISOString());
});

test("reports a missing Gemini model instead of hiding it behind a backup", async (t) => {
  const calls = [];
  const app = createApp({
    env,
    fetchImpl: async (url) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        calls.push("gemini");
        return Response.json({ error: { message: "Model not found" } }, { status: 404 });
      }
      calls.push("unexpected-backup");
      return stream(["Unexpected fallback."]);
    },
    authResolver: async () => ({ id: "test-user", email: "test@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" }),
  });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { app.locals.uploadStore.close(); server.close(); });
  const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/chat/stream", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }),
  });
  const payload = await response.json();
  assert.equal(response.status, 404);
  assert.match(payload.error, /configured Gemini model/);
  assert.deepEqual(calls, ["gemini"]);
});

test("Gemini receives image and PDF attachments with conversation context", async () => {
  const { openProviderStream } = await import("../providers.js");
  let request;
  const fetchImpl = async (url, options) => {
    const address = String(url);
    if (address.includes("/upload/v1beta/files")) return new Response(null, { headers: { "x-goog-upload-url": "https://uploads.example/file" } });
    if (address === "https://uploads.example/file") return Response.json({ file: { uri: "https://files.example/document" } });
    request = JSON.parse(options.body);
    const events = [
      { event_type: "step.delta", delta: { type: "text", text: "Read both files." } },
      { event_type: "interaction.completed" },
    ];
    return new Response(events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join(""), { headers: { "Content-Type": "text/event-stream" } });
  };
  const result = await openProviderStream({ name: "gemini", model: "gemini-3.8-flash", key: "test" }, {
    messages: [{ role: "user", content: "Read both files.", attachments: [
      { name: "image.png", mimeType: "image/png", buffer: Buffer.from("image") },
      { name: "document.pdf", mimeType: "application/pdf", buffer: Buffer.from("document") },
    ] }],
  }, { fetchImpl, env: {} });
  let text = "";
  for await (const delta of result.deltas) text += delta;
  assert.equal(text, "Read both files.");
  assert.equal(request.input[0].content.find((part) => part.type === "image").data, Buffer.from("image").toString("base64"));
  assert.equal(request.input[0].content.find((part) => part.type === "document").uri, "https://files.example/document");
});
