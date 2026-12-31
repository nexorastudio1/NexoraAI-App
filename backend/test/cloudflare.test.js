import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp } from "../server.js";
import { getConfiguredProviders, getConfiguredImageProviders, generateImage } from "../providers.js";

const env = { CLOUDFLARE_ACCOUNT_ID: "example-account", CLOUDFLARE_API_TOKEN: "example-token" };

async function startApp(options) {
  const app = createApp({ ...options, authResolver: async () => ({ id: "example-user", email_confirmed_at: "2026-01-01" }) });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { app.locals.uploadStore.close(); server.close(); } };
}

function stream(text) {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

test("Gemini is preferred for text and Cloudflare remains the default image provider", () => {
  assert.equal(getConfiguredProviders({ ...env, GEMINI_API_KEY: "test-gemini" })[0].name, "gemini");
  assert.deepEqual(getConfiguredImageProviders({ ...env, GEMINI_API_KEY: "old" }).map((p) => p.name), ["cloudflare"]);
  assert.deepEqual(getConfiguredImageProviders({ GEMINI_API_KEY: "old" }), []);
});

test("streams consecutive Cloudflare conversations and falls back on temporary failure", async (t) => {
  const calls = [];
  const app = await startApp({ env: { ...env, GROQ_API_KEY: "example-groq", AI_PROVIDER_ORDER: "cloudflare,groq", AI_PROVIDER_MAX_ATTEMPTS: "1" },
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url: String(url), body });
      if (body.messages?.at(-1)?.content === "second" && String(url).includes("cloudflare.com")) return Response.json({ error: { message: "busy" } }, { status: 503 });
      return stream("answer");
    } });
  t.after(app.close);
  for (const question of ["first", "second", "third"]) {
    const response = await fetch(`${app.url}/api/chat/stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: question }] }) });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /answer/);
  }
  assert.match(calls[0].url, /accounts\/example-account\/ai\/v1\/chat\/completions/);
  assert.equal(calls[0].body.model, "@cf/google/gemma-4-26b-a4b-it");
  assert.ok(calls.some((call) => call.url.includes("groq.com")));
});

test("returns Cloudflare image bytes and retries a temporary image failure once", async (t) => {
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
  let calls = 0;
  const app = await startApp({ env, fetchImpl: async (url, options) => {
    assert.match(String(url), /ai\/run\/@cf\/black-forest-labs\/flux-1-schnell/);
    assert.equal(JSON.parse(options.body).prompt, "a mountain");
    calls++;
    return calls === 1 ? Response.json({ error: { message: "busy" } }, { status: 503 }) : Response.json({ success: true, result: { image } });
  } });
  t.after(app.close);
  const response = await fetch(`${app.url}/api/images/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt: "a mountain" }) });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.data, image);
  assert.equal(result.mimeType, "image/jpeg");
  assert.equal(result.provider, "cloudflare");
  assert.equal(calls, 2);
});

test("reports image quotas, invalid prompts and timeouts without endless retries", async () => {
  let calls = 0;
  await assert.rejects(generateImage("x".repeat(2049), { env, fetchImpl: async () => { calls++; } }), { status: 400 });
  assert.equal(calls, 0);
  await assert.rejects(generateImage("image", { env, fetchImpl: async () => Response.json({ error: { message: "quota exceeded" } }, { status: 429 }) }), { status: 429 });
  const controller = new AbortController();
  controller.abort(new DOMException("Timed out", "TimeoutError"));
  await assert.rejects(generateImage("image", { env, signal: controller.signal, fetchImpl: async () => { throw controller.signal.reason; } }), { status: 408 });
});
