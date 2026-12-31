import "dotenv/config";
import { getConfiguredProviders, getConfiguredImageProviders, openProviderStream, generateImage } from "../providers.js";
import { searchWeb } from "../webSearch.js";
import { GoogleGenAI } from "@google/genai";
import { verifyFreeModel } from "../openRouterModels.js";

const env = process.env;
const configured = getConfiguredProviders(env);
let failures = 0;
function report(name, model, status) {
  console.log(JSON.stringify({ provider: name, model: model || null, status }));
}
if (process.argv.includes("--metadata-only")) {
  for (const name of ["gemini", "groq", "openrouter"]) {
    const provider = configured.find((item) => item.name === name);
    if (!provider) { report(name, null, "not configured"); continue; }
    try {
      let found = false;
      if (name === "gemini") {
        const client = new GoogleGenAI({ apiKey: provider.key });
        await client.models.get({ model: provider.model });
        found = true;
      } else if (name === "groq") {
        const response = await fetch("https://api.groq.com/openai/v1/models", {
          headers: { Authorization: "Bearer " + provider.key }, signal: AbortSignal.timeout(15000),
        });
        const data = response.ok ? await response.json() : {};
        found = data.data?.some((item) => item.id === provider.model) || false;
      } else found = await verifyFreeModel(provider.model);
      report(name, provider.model, found ? "model listed" : "model not verified");
      if (!found) failures++;
    } catch {
      failures++;
      report(name, provider.model, "metadata check failed");
    }
  }
  if (failures) process.exitCode = 1;
} else {
for (const name of ["gemini", "groq", "openrouter"]) {
  const provider = configured.find((item) => item.name === name);
  if (!provider) { report(name, null, "not configured"); continue; }
  try {
    const stream = await openProviderStream(provider, {
      messages: [{ role: "user", content: "Reply with OK.", attachments: [] }],
      mode: "friendly",
    }, { env, signal: AbortSignal.timeout(45000) });
    let text = "";
    for await (const delta of stream.deltas) text += delta;
    if (!text.trim()) throw new Error("Empty response");
    report(name, provider.model, "generation succeeded");
  } catch (error) {
    failures++;
    report(name, provider.model, "failed" + (Number.isInteger(error.status) ? " (HTTP " + error.status + ")" : ""));
  }
}
const image = getConfiguredImageProviders({ ...env, AI_IMAGE_PROVIDER_ORDER: "cloudflare" })[0];
if (!image) report("cloudflare-image", null, "not configured");
else {
  try {
    await generateImage("A small blue circle on a plain white background.", {
      env: { ...env, AI_IMAGE_PROVIDER_ORDER: "cloudflare" }, signal: AbortSignal.timeout(90000),
    });
    report("cloudflare-image", image.model, "generation succeeded");
  } catch (error) {
    failures++;
    report("cloudflare-image", image.model, "failed" + (Number.isInteger(error.status) ? " (HTTP " + error.status + ")" : ""));
  }
}
if (!env.TAVILY_API_KEY?.trim()) report("tavily", null, "not configured");
else {
  try {
    const results = await searchWeb("NexoraAI test query", { env });
    if (!results.length) throw new Error("No search results");
    report("tavily", null, "search succeeded");
  } catch {
    failures++;
    report("tavily", null, "search failed");
  }
}
if (failures) process.exitCode = 1;

}
