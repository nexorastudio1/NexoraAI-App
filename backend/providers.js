import { buildSystemPrompt } from "./systemPrompt.js";
import { verifyFreeModel } from "./openRouterModels.js";
import { webContextInstruction } from "./webSearch.js";
import { MAX_UPLOAD_FILE_BYTES } from "./uploadStore.js";
import { GoogleGenAI } from "@google/genai";

const DEFAULTS = {
  cloudflare: { key: "CLOUDFLARE_API_TOKEN", modelKey: "CLOUDFLARE_MODEL", model: "@cf/google/gemma-4-26b-a4b-it" },
  gemini: { key: "GEMINI_API_KEY", modelKey: "GEMINI_MODEL", model: "gemini-3.8-flash" },
  openai: { key: "OPENAI_API_KEY", modelKey: "OPENAI_MODEL", model: "gpt-6.2-sol" },
  groq: { key: "GROQ_API_KEY", modelKey: "GROQ_MODEL", model: "openai/gpt-oss-120b", visionModel: "qwen/qwen3.8-27b" },
  openrouter: { key: "OPENROUTER_API_KEY", modelKey: "OPENROUTER_MODEL", model: "openrouter/free" },
};

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

function isQuotaExhausted(payload) {
  const details = JSON.stringify(payload?.error?.details || []);
  const message = String(payload?.error?.message || "");
  const combined = details + " " + message;
  const shortWindow = /per.?minute|per.?second|\b(tpm|rpm|tps|rps)\b/i.test(combined);
  return /per.?day|per.?month|daily|monthly|\b(rpd|tpd)\b|spend.?cap|billing.?limit|insufficient[_ ]quota|insufficient credits|out of credits|prepay/i.test(combined)
    || (!shortWindow && /quota\s+(?:is\s+)?(?:exhausted|exceeded|depleted)|(?:exceeded|exhausted|depleted).*quota/i.test(message));
}

export class ProviderError extends Error {
  constructor(provider, status, message, { retryable = false, cause, retryAfterMs = 0, quotaExhausted = false } = {}) {
    super(message, { cause });
    this.name = "ProviderError";
    this.provider = provider;
    this.status = status;
    this.retryable = retryable;
    this.retryAfterMs = Number.isFinite(retryAfterMs) ? Math.max(0, retryAfterMs) : 0;
    this.quotaExhausted = Boolean(quotaExhausted);
  }
}

export function getConfiguredProviders(env = process.env) {
  const order = (env.AI_PROVIDER_ORDER || "gemini,groq,openrouter")
    .split(",").map((name) => name.trim().toLowerCase()).filter((name) => name in DEFAULTS);
  if (order.includes("gemini") || env.GEMINI_API_KEY?.trim()) {
    const priority = ["gemini", "groq", "openrouter"];
    order.unshift(...priority);
  } else if (order.includes("groq") && !order.includes("openrouter")) {
    order.push("openrouter");
  }
  const uniqueOrder = [...new Set(order)];

  return uniqueOrder.flatMap((name) => {
    const defaults = DEFAULTS[name];
    const key = env[defaults.key]?.trim();
    if (name === "cloudflare" && !env.CLOUDFLARE_ACCOUNT_ID?.trim()) return [];
    if (!key || key === "your-gemini-api-key-here" || key === "your-openai-api-key-here" || key === "your-groq-api-key-here") return [];
    return [{
      name,
      key,
      model: env[defaults.modelKey]?.trim() || defaults.model,
      ...(name === "cloudflare" ? { accountId: env.CLOUDFLARE_ACCOUNT_ID.trim() } : {}),
    }];
  });
}

// Model fallbacks are opt-in so deployments can choose models available to their keys.
export function expandProviderModels(providers, env = process.env, input = null) {
  const hasImageContext = input?.messages?.some((message) =>
    message.attachments?.some((attachment) => attachment.mimeType?.startsWith("image/")));
  const expanded = providers.flatMap((provider) => {
    if (provider.name === "groq" && hasImageContext) {
      const model = env.GROQ_VISION_MODEL?.trim() || DEFAULTS.groq.visionModel;
      return [{ ...provider, model }];
    }
    if (provider.name !== "gemini") return [provider];
    const fallbacks = (env.GEMINI_FALLBACK_MODELS || "").split(",").map((model) => model.trim()).filter(Boolean);
    return [...new Set([provider.model, ...fallbacks])].map((model) => ({ ...provider, model }));
  });
  if (providers.some((provider) => provider.name === "groq")) {
    const seen = new Set();
    const primary = [], extra = [];
    for (const provider of expanded) {
      if (seen.has(provider.name)) extra.push(provider);
      else { seen.add(provider.name); primary.push(provider); }
    }
    return [...primary, ...extra];
  }
  return expanded;
}

export function createProviderSelector(providers, { cooldownMs = 30_000, preferPrimary = false } = {}) {
  const preference = new Map(providers.map((provider, index) => [provider.name, index]));
  const health = new Map();
  const modelCooldowns = new Map();

  return {
    modelAvailable(provider) {
      return (modelCooldowns.get(`${provider.name}:${provider.model}`) || 0) <= Date.now();
    },
    modelSuccess(provider) {
      modelCooldowns.delete(`${provider.name}:${provider.model}`);
    },
    modelFailure(provider, error) {
      if ([408, 429, 500, 502, 503, 504].includes(error?.status)) {
        modelCooldowns.set(`${provider.name}:${provider.model}`, Date.now() + Math.max(cooldownMs, error.retryAfterMs || 0));
      }
    },
    order() {
      const now = Date.now();
      return [...providers].sort((a, b) => {
        const aState = health.get(a.name);
        const bState = health.get(b.name);
        const aCooling = Boolean(aState?.cooldownUntil > now);
        const bCooling = Boolean(bState?.cooldownUntil > now);
        if (aCooling !== bCooling) return aCooling ? 1 : -1;
        if (preferPrimary && providers[0]?.name === "gemini") {
          const rank = (name) => name === "gemini" ? 0 : name === "groq" ? 1 : name === "openrouter" ? 2 : 3 + preference.get(name);
          if (rank(a.name) !== rank(b.name)) return rank(a.name) - rank(b.name);
        }
        if (Number.isFinite(aState?.firstTokenMs) && Number.isFinite(bState?.firstTokenMs)) {
          return aState.firstTokenMs - bState.firstTokenMs;
        }
        return preference.get(a.name) - preference.get(b.name);
      });
    },
    success(name, firstTokenMs) {
      const prior = health.get(name) || {};
      const sample = Number.isFinite(firstTokenMs) ? Math.max(0, firstTokenMs) : prior.firstTokenMs;
      health.set(name, {
        firstTokenMs: Number.isFinite(prior.firstTokenMs) && Number.isFinite(sample)
          ? Math.round(prior.firstTokenMs * 0.7 + sample * 0.3)
          : sample,
        cooldownUntil: 0,
        consecutiveFailures: 0,
        lastSuccessAt: Date.now(),
        lastFailureAt: prior.lastFailureAt || null,
        lastErrorStatus: 0,
        quotaExhausted: false,
      });
    },
    failure(name, error) {
      const prior = health.get(name) || {};
      const duration = error?.quotaExhausted
        ? Math.max(error?.retryAfterMs || 0, 15 * 60_000)
        : error?.status === 401 || error?.status === 403
          ? Math.max(cooldownMs, 5 * 60_000)
          : name === "gemini" && error?.status === 404
            ? Math.max(cooldownMs, 15 * 60_000)
          : error?.status === 429
            ? Math.max(error?.retryAfterMs || 0, 5_000)
            : cooldownMs;
      health.set(name, {
        ...prior,
        cooldownUntil: Date.now() + duration,
        consecutiveFailures: (prior.consecutiveFailures || 0) + 1,
        lastFailureAt: Date.now(),
        lastErrorStatus: error?.status || 0,
        quotaExhausted: Boolean(error?.quotaExhausted),
      });
    },
    available() {
      const now = Date.now();
      return this.order().filter((provider) => !(health.get(provider.name)?.cooldownUntil > now));
    },
    retryAfterMs() {
      const now = Date.now();
      const deadlines = [...health.values()].map((entry) => entry.cooldownUntil || 0).filter((until) => until > now);
      return deadlines.length ? Math.min(...deadlines) - now : 0;
    },
    publicStatus() {
      const now = Date.now();
      return providers.map(({ name, model }) => {
        const state = health.get(name) || {};
        return {
          provider: name,
          model,
          configured: true,
          health: state.cooldownUntil > now
            ? state.quotaExhausted ? "quota-exhausted" : state.lastErrorStatus === 429 ? "rate-limited" : state.lastErrorStatus === 401 || state.lastErrorStatus === 403 ? "key-or-access-error" : "temporarily-unavailable"
            : state.lastSuccessAt && !state.lastErrorStatus ? "healthy" : state.lastErrorStatus ? "temporarily-unavailable" : "unknown",
          averageFirstTokenMs: Number.isFinite(state.firstTokenMs) ? Math.round(state.firstTokenMs) : null,
          cooldownRemainingMs: state.cooldownUntil > now ? Math.ceil(state.cooldownUntil - now) : 0,
          consecutiveFailures: state.consecutiveFailures || 0,
          lastSuccessAt: state.lastSuccessAt || null,
          lastFailureAt: state.lastFailureAt || null,
        };
      });
    },
  };
}

function getAttachmentData(attachment, uploadStore, userId) {
  if (attachment.uploadId) {
    const stored = uploadStore?.get(attachment.uploadId, userId);
    if (!stored) return { expired: true };
    return { ...stored, uploaded: true };
  }
  if (attachment.data) {
    return {
      name: attachment.name,
      mimeType: attachment.mimeType,
      size: Math.floor(attachment.data.length * 3 / 4),
      buffer: Buffer.from(attachment.data, "base64"),
    };
  }
  if (attachment.text) return { name: attachment.name, mimeType: attachment.mimeType, text: attachment.text, size: attachment.size || 0 };
  return { expired: true };
}

export function resolveMessages(messages, uploadStore, userId) {
  return messages.map((message, messageIndex) => ({
    ...message,
    attachments: message.attachments.map((attachment) => {
      const resolved = getAttachmentData(attachment, uploadStore, userId);
      if (resolved.expired && messageIndex === messages.length - 1 && message.role === "user") {
        throw new ProviderError("upload", 410, `The temporary upload for ${attachment.name} expired. Attach it again and retry.`);
      }
      return { ...attachment, ...resolved };
    }),
  }));
}

function getTextContent(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((part) => part?.text || "").join("");
  return "";
}

function getSseData(event) {
  return event.split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
}

export async function* readProviderDeltas(body, providerName, onUsage, response) {
  if (!body) throw new ProviderError(providerName, 502, "The AI provider returned no response stream.");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() || "";
      for (const event of events) {
        const data = getSseData(event);
        if (!data || data === "[DONE]") continue;
        yield parseDelta(data, providerName, onUsage, response);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const data = getSseData(buffer);
      if (data && data !== "[DONE]") yield parseDelta(data, providerName, onUsage, response);
    }
  } finally {
    reader.releaseLock();
  }
}

function streamErrorStatus(error) {
  const numeric = Number(error?.code);
  if (numeric >= 400 && numeric <= 599) return numeric;
  const code = String(error?.status || error?.type || "").toUpperCase();
  if (/RESOURCE_EXHAUSTED|RATE_LIMIT|QUOTA/.test(code)) return 429;
  if (/UNAVAILABLE|OVERLOAD/.test(code)) return 503;
  if (/DEADLINE|TIMEOUT/.test(code)) return 504;
  if (/INTERNAL/.test(code)) return 500;
  return 502;
}

function parseDelta(data, providerName, onUsage, response) {
  let parsed;
  try {
    parsed = JSON.parse(data);
  } catch {
    throw new ProviderError(providerName, 502, "The AI provider returned an invalid streaming response.");
  }
  if (parsed?.error) {
    const status = streamErrorStatus(parsed.error);
    const quotaExhausted = status === 429 && isQuotaExhausted(parsed);
    throw new ProviderError(providerName, status, status === 429 ? providerName + (quotaExhausted ? " has exhausted its quota." : " is temporarily rate-limited.") : providerName + " reported a streaming error.", {
      retryable: RETRYABLE_STATUS.has(status) && !quotaExhausted,
      quotaExhausted,
      retryAfterMs: retryAfterMs(response, parsed),
    });
  }

  if (providerName === "gemini" && parsed?.event_type === "error") {
    const status = streamErrorStatus(parsed.error);
    const quotaExhausted = status === 429 && isQuotaExhausted(parsed);
    throw new ProviderError("gemini", status, status === 429 ? (quotaExhausted ? "Gemini has exhausted its quota." : "Gemini is temporarily rate-limited.") : "Gemini reported a streaming error.", {
      retryable: RETRYABLE_STATUS.has(status) && !quotaExhausted,
      quotaExhausted,
      retryAfterMs: retryAfterMs(response, parsed),
    });
  }
  if (providerName === "gemini" && ["interaction.failed", "interaction.incomplete", "interaction.cancelled"].includes(parsed?.event_type)) {
    throw new ProviderError("gemini", 502, "Gemini did not complete the response. Please try again.");
  }
  if (providerName === "gemini" && parsed?.event_type === "step.delta") {
    return parsed.delta?.type === "text" ? parsed.delta.text || "" : "";
  }
  if (providerName === "gemini" && parsed?.event_type === "interaction.completed") {
    const interaction = parsed.interaction || parsed;
    if (interaction.usage) onUsage?.(interaction.usage);
    if (interaction.status === "incomplete") {
      throw new ProviderError("gemini", 502, "Gemini reached the configured answer limit before completing. Raise GEMINI_MAX_OUTPUT_TOKENS or ask for a shorter answer.");
    }
    if (interaction.status === "failed" || interaction.status === "cancelled") {
      throw new ProviderError("gemini", 502, "Gemini did not complete the response. Try again.");
    }
    return "";
  }
  if (providerName !== "gemini" && parsed?.usage) onUsage?.(parsed.usage);
  if (providerName !== "gemini" && parsed?.choices?.[0]?.finish_reason === "length") {
    throw new ProviderError(providerName, 502, `${providerName} reached the configured answer limit before completing. Raise its completion-token setting or ask for a shorter answer.`);
  }
  if (providerName === "gemini") {
    return (parsed?.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("");
  }
  const content = parsed?.choices?.[0]?.delta?.content;
  return getTextContent(content);
}

function makeTextParts(attachment) {
  if (attachment.expired) return `\n\n[Earlier attachment ${attachment.name} expired from temporary storage. Ask the user to attach it again.]`;
  if (attachment.text) return `\n\nAttached file: ${attachment.name}\n${attachment.text}`;
  if (attachment.buffer && attachment.mimeType.startsWith("text/")) return `\n\nAttached file: ${attachment.name}\n${attachment.buffer.toString("utf8")}`;
  return "";
}

async function uploadToGemini(attachment, provider, fetchImpl, signal, env) {
  if (attachment.geminiUri) return attachment.geminiUri;
  const base = new URL(env.GEMINI_API_BASE_URL || "https://generativelanguage.googleapis.com/v1beta");
  const uploadUrl = new URL("/upload/v1beta/files", base.origin);
  const start = await fetchImpl(uploadUrl, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": provider.key,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(attachment.buffer.length),
      "X-Goog-Upload-Header-Content-Type": attachment.mimeType,
    },
    body: JSON.stringify({ file: { displayName: attachment.name } }),
  });
  if (!start.ok) throw await makeProviderError(provider.name, start);
  const resumableUrl = start.headers.get("x-goog-upload-url");
  if (!resumableUrl) throw new ProviderError(provider.name, 502, "Gemini did not return a resumable upload URL.");

  const completed = await fetchImpl(resumableUrl, {
    method: "POST",
    signal,
    headers: {
      "Content-Length": String(attachment.buffer.length),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: attachment.buffer,
  });
  if (!completed.ok) throw await makeProviderError(provider.name, completed);
  const result = await completed.json().catch(() => null);
  const uri = result?.file?.uri || result?.uri;
  if (!uri) throw new ProviderError(provider.name, 502, "Gemini finished uploading the file but returned no file URI.");
  attachment.geminiUri = uri;
  return uri;
}

function retryAfterMs(response, payload) {
  const header = response?.headers?.get?.("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  const retryInfo = payload?.error?.details?.find?.((item) => item?.retryDelay)?.retryDelay;
  if (typeof retryInfo === "string") {
    const match = retryInfo.match(/^\s*(\d+(?:\.\d+)?)\s*s\s*$/i);
    if (match) return Math.max(0, Math.round(Number(match[1]) * 1000));
  }
  const message = String(payload?.error?.message || "");
  const hint = message.match(/try again in\s+(\d+(?:\.\d+)?)\s*(ms|s)\b/i);
  if (hint) return Math.round(Number(hint[1]) * (hint[2].toLowerCase() === "s" ? 1000 : 1));
  return 0;
}

async function makeProviderError(providerName, response) {
  const text = await response.text().catch(() => "");
  let payload = null;
  try { payload = JSON.parse(text); } catch { /* provider error bodies are not always JSON */ }
  const detail = String(payload?.error?.message || "");
  const message = detail.toLowerCase();
  const retryDelay = retryAfterMs(response, payload);
  const exhaustedQuota = (response.status === 429 || response.status === 402) && isQuotaExhausted(payload);
  let userMessage;
  if (response.status === 401 || response.status === 403) {
    userMessage = `${providerName} rejected its API key or model access. Check that provider's key and model permissions.`;
  } else if (response.status === 429) {
    userMessage = exhaustedQuota
      ? `${providerName} project or daily quota is exhausted. Check the provider's rate-limit and billing dashboard; this quota cannot be fixed by retrying immediately.`
      : `${providerName} is temporarily rate-limited. Nexora will retry after the provider's suggested delay when it is short enough.`;
  } else if (response.status === 402 && exhaustedQuota) {
    userMessage = `${providerName} has no available credits or quota. Check that provider's account limits before relying on it again.`;
  } else if (providerName === "gemini" && response.status === 404) {
    userMessage = "The configured Gemini model or endpoint was not found. Check GEMINI_MODEL and model availability for this API key.";
  } else if (response.status === 400 && /model|not found|unsupported/.test(message)) {
    userMessage = `${providerName} rejected the configured model. Check the model name in the backend environment.`;
  } else if (response.status === 413) {
    userMessage = `${providerName} rejected the request size. Try a smaller image or a provider with larger file support.`;
  } else if (response.status === 503) {
    userMessage = `${providerName} is temporarily busy. Please try again shortly.`;
  } else {
    userMessage = `${providerName} request failed (HTTP ${response.status}).`;
  }
  return new ProviderError(providerName, response.status, userMessage, {
    retryable: RETRYABLE_STATUS.has(response.status) && !exhaustedQuota,
    retryAfterMs: retryDelay,
    quotaExhausted: exhaustedQuota,
  });
}

async function prepareGeminiInteractionInput(messages, provider, fetchImpl, signal, env) {
  const steps = [];
  for (const message of messages) {
    if (message.role === "assistant" && message.geminiSteps?.length) {
      steps.push(...message.geminiSteps);
      continue;
    }
    const content = [];
    if (message.content) content.push({ type: "text", text: message.content });
    for (const attachment of message.attachments) {
      if (attachment.expired) {
        content.push({ type: "text", text: makeTextParts(attachment) });
      } else if (attachment.buffer && attachment.mimeType.startsWith("image/")) {
        if (attachment.buffer.length > 12 * 1024 * 1024) {
          const uri = await uploadToGemini(attachment, provider, fetchImpl, signal, env);
          content.push({ type: "image", uri, mime_type: attachment.mimeType });
        } else {
          content.push({ type: "image", data: attachment.buffer.toString("base64"), mime_type: attachment.mimeType });
        }
      } else if (attachment.buffer && attachment.mimeType === "application/pdf") {
        const uri = await uploadToGemini(attachment, provider, fetchImpl, signal, env);
        content.push({ type: "document", uri, mime_type: attachment.mimeType });
      } else {
        const text = makeTextParts(attachment);
        if (text) content.push({ type: "text", text });
      }
    }
    if (!content.length) content.push({ type: "text", text: " " });
    steps.push({ type: message.role === "assistant" ? "model_output" : "user_input", content });
  }
  return steps;
}

async function geminiInteractionRequest(provider, input, { fetchImpl, signal, env, stream }) {
  const apiInput = await prepareGeminiInteractionInput(input.messages, provider, fetchImpl, signal, env);
  const systemPrompt = input.requiresWebSearch
    ? `${buildSystemPrompt(input.mode, input.memories, input.userName, input.personality)}\n\nFor this answer, use Google Search to verify the current information. Be clear about what the current web results establish and do not present unsupported current claims as verified.`
    : buildSystemPrompt(input.mode, input.memories, input.userName, input.personality);
  const contextPrompt = systemPrompt + webContextInstruction(input.webSources);
  const configuredOutputLimit = Number.parseInt(env.GEMINI_MAX_OUTPUT_TOKENS || "8192", 10);
  const maxOutputTokens = Number.isFinite(configuredOutputLimit) ? Math.max(1024, Math.min(configuredOutputLimit, 65_536)) : 8192;
  const thinkingLevel = ["low", "medium", "high"].includes(String(env.GEMINI_THINKING_LEVEL || "low").toLowerCase())
    ? String(env.GEMINI_THINKING_LEVEL || "low").toLowerCase()
    : "low";
  const base = new URL(env.GEMINI_API_BASE_URL || "https://generativelanguage.googleapis.com/v1beta");
  const version = base.pathname.replace(/\/+$/, "").split("/").pop() || "v1beta";
  const basePath = base.pathname.replace(/\/+$/, "").slice(0, -(version.length + 1));
  let failureResponse;
  const client = new GoogleGenAI({
    apiKey: provider.key,
    apiVersion: version,
    httpOptions: {
      baseUrl: `${base.origin}${basePath}`,
      fetch: async (request, init) => {
        const prepared = new Request(request, init);
        const response = await fetchImpl(prepared.url, {
          method: prepared.method,
          headers: Object.fromEntries(prepared.headers),
          body: await prepared.text(),
          signal,
        });
        if (!response.ok) failureResponse = response.clone();
        return response;
      },
    },
  });
  const params = {
      model: provider.model,
      input: apiInput,
      system_instruction: contextPrompt,
      stream,
      store: false,
      generation_config: { max_output_tokens: maxOutputTokens, thinking_level: thinkingLevel },
      ...(input.requiresWebSearch ? { tools: [{ type: "google_search" }] } : {}),
  };
  try {
    // The application owns retries so a single attempt cannot trigger hidden SDK retries.
    return await client.interactions.create(params, { signal, retries: { strategy: "none" } });
  } catch (error) {
    if (failureResponse) throw await makeProviderError(provider.name, failureResponse);
    if (signal?.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") {
      throw new ProviderError(provider.name, 408, "Gemini timed out. Please try again.", { retryable: true, cause: error });
    }
    throw new ProviderError(provider.name, 503, "Gemini is unreachable. Please try again shortly.", { retryable: true, cause: error });
  }
}

export async function openGroundedCompletion(provider, input, { fetchImpl = globalThis.fetch, signal, env = process.env } = {}) {
  const result = await geminiInteractionRequest(provider, input, { fetchImpl, signal, env, stream: false });
  const interaction = result?.interaction || result;
  if (interaction?.status === "incomplete") {
    throw new ProviderError(provider.name, 502, "Gemini Search reached the configured answer limit before completing. Raise GEMINI_MAX_OUTPUT_TOKENS or ask for a shorter answer.");
  }
  if (interaction?.status === "failed" || interaction?.status === "cancelled") {
    throw new ProviderError(provider.name, 502, "Gemini Search did not complete the response. Try again.");
  }
  const steps = interaction?.steps || [];
  const textBlocks = steps.filter((step) => step.type === "model_output").flatMap((step) => step.content || []).filter((part) => part.type === "text");
  const text = textBlocks.map((part) => part.text || "").join("\n").trim();
  if (!text) throw new ProviderError(provider.name, 502, "Gemini Search returned an empty answer.");
  const seen = new Set();
  const sources = textBlocks.flatMap((part) => part.annotations || [])
    .filter((annotation) => annotation.type === "url_citation" && typeof annotation.url === "string")
    .flatMap((annotation) => {
      try {
        const url = new URL(annotation.url);
        if (url.protocol !== "https:" && url.protocol !== "http:") return [];
        if (seen.has(url.href)) return [];
        seen.add(url.href);
        return [{ title: String(annotation.title || url.hostname).slice(0, 120), url: url.href }];
      } catch { return []; }
    }).slice(0, 8);
  return { text, sources, usage: interaction?.usage || null, geminiSteps: steps };
}

// Generate image bytes with Gemini's image model through the same Interactions
// API already used for grounded search. The API key never leaves this server.
function configuredSecret(env, name, placeholder) {
  const value = env[name]?.trim();
  return value && value !== placeholder ? value : "";
}

function imageResult(data, mimeType, provider, model) {
  if (typeof data !== "string" || !data || !/^image\/(png|jpeg|webp)$/.test(mimeType)) {
    throw new ProviderError(provider, 502, `${provider} did not return a supported image. Check the configured image model.`);
  }
  const buffer = Buffer.from(data, "base64");
  if (!buffer.length || buffer.length > MAX_UPLOAD_FILE_BYTES) {
    throw new ProviderError(provider, 413, "The generated image exceeded the supported 25 MB limit.");
  }
  return { data: buffer.toString("base64"), mimeType, provider, model };
}

const CLOUDFLARE_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";

export function getConfiguredImageProviders(env = process.env) {
  // Paid legacy image providers are only used when explicitly listed.
  const order = [...new Set((env.AI_IMAGE_PROVIDER_ORDER || "cloudflare")
    .split(",").map((name) => name.trim().toLowerCase()))];
  return order.flatMap((name) => {
    if (name === "cloudflare" && env.CLOUDFLARE_ACCOUNT_ID?.trim() && env.CLOUDFLARE_API_TOKEN?.trim()) {
      return [{ name, model: env.CLOUDFLARE_IMAGE_MODEL?.trim() || CLOUDFLARE_IMAGE_MODEL }];
    }
    if (name === "gemini" && configuredSecret(env, "GEMINI_API_KEY", "your-gemini-api-key-here")) {
      return [{ name, model: env.GEMINI_IMAGE_MODEL?.trim() || "gemini-3.1-flash-image" }];
    }
    if (name === "openai" && configuredSecret(env, "OPENAI_API_KEY", "your-openai-api-key-here")) {
      return [{ name, model: env.OPENAI_IMAGE_MODEL?.trim() || "gpt-image-2.5-sunburst" }];
    }
    return [];
  });
}

async function generateCloudflareImage(prompt, { fetchImpl, signal, env }) {
  if (prompt.length > 2048) throw new ProviderError("cloudflare", 400, "Cloudflare image prompts must be 2,048 characters or fewer.");
  const model = env.CLOUDFLARE_IMAGE_MODEL?.trim() || CLOUDFLARE_IMAGE_MODEL;
  const account = env.CLOUDFLARE_ACCOUNT_ID.trim();
  const base = (env.CLOUDFLARE_API_BASE_URL || "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");
  let response;
  try {
    response = await fetchImpl(`${base}/accounts/${encodeURIComponent(account)}/ai/run/${model}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN.trim()}` },
      body: JSON.stringify({ prompt }),
      signal,
    });
  } catch (error) {
    const timedOut = error?.name === "AbortError" || error?.name === "TimeoutError";
    throw new ProviderError("cloudflare", timedOut ? 408 : 503, timedOut ? "Image generation timed out. Try again." : "Cloudflare image generation is temporarily unreachable.", { retryable: true, cause: error });
  }
  if (!response.ok) throw await makeProviderError("cloudflare", response);
  const payload = await response.json().catch(() => null);
  if (payload?.success === false) throw new ProviderError("cloudflare", 502, "Cloudflare could not generate the image. Check the Workers AI account and model availability.");
  return imageResult(payload?.result?.image || payload?.image, "image/jpeg", "cloudflare", model);
}

async function generateGeminiImage(prompt, { fetchImpl, signal, env }) {
  const key = configuredSecret(env, "GEMINI_API_KEY", "your-gemini-api-key-here");
  const model = env.GEMINI_IMAGE_MODEL?.trim() || "gemini-3.1-flash-image";
  const base = (env.GEMINI_API_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
  let response;
  try {
    response = await fetchImpl(`${base}/interactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ model, input: [{ type: "text", text: prompt }], response_format: { type: "image", mime_type: "image/png" }, store: false }),
      signal,
    });
  } catch (error) {
    if (error?.name === "AbortError" || error?.name === "TimeoutError") {
      throw new ProviderError("gemini", 408, "Image generation timed out. Try again with a simpler prompt.", { retryable: true, cause: error });
    }
    throw new ProviderError("gemini", 503, "Gemini image generation is unreachable. Check the backend network connection.", { retryable: true, cause: error });
  }
  if (!response.ok) throw await makeProviderError("gemini", response);
  const result = await response.json().catch(() => null);
  const interaction = result?.interaction || result;
  const image = interaction?.output_image
    || interaction?.steps?.filter((step) => step.type === "model_output")
      .flatMap((step) => Array.isArray(step.content) ? step.content : [])
      .find((item) => item.type === "image" && item.data)
    || interaction?.output?.find?.((item) => item?.type === "image");
  return imageResult(image?.data, String(image?.mime_type || image?.mimeType || "image/png").toLowerCase(), "gemini", model);
}

async function generateOpenAIImage(prompt, { fetchImpl, signal, env }) {
  const key = configuredSecret(env, "OPENAI_API_KEY", "your-openai-api-key-here");
  const model = env.OPENAI_IMAGE_MODEL?.trim() || "gpt-image-2.5-sunburst";
  const base = (env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
  let response;
  try {
    response = await fetchImpl(`${base}/images/generations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, prompt, n: 1, size: "1024x1024", output_format: "png" }),
      signal,
    });
  } catch (error) {
    if (error?.name === "AbortError" || error?.name === "TimeoutError") {
      throw new ProviderError("openai", 408, "OpenAI image generation timed out.", { retryable: true, cause: error });
    }
    throw new ProviderError("openai", 503, "OpenAI image generation is unreachable. Check the backend network connection.", { retryable: true, cause: error });
  }
  if (!response.ok) throw await makeProviderError("openai", response);
  const result = await response.json().catch(() => null);
  return imageResult(result?.data?.[0]?.b64_json, "image/png", "openai", model);
}

export async function generateImage(prompt, { fetchImpl = globalThis.fetch, signal, env = process.env, runProvider, onAttempt } = {}) {
  const order = getConfiguredImageProviders(env);
  if (!order.length) {
    throw new ProviderError("configuration", 503, "Image generation is not configured. Add Cloudflare Workers AI credentials to the backend environment.");
  }

  const errors = [];
  for (const { name, model } of order) {
    const startedAt = performance.now();
    try {
      const task = () => name === "cloudflare"
        ? generateCloudflareImage(prompt, { fetchImpl, signal, env })
        : name === "gemini" ? generateGeminiImage(prompt, { fetchImpl, signal, env })
          : generateOpenAIImage(prompt, { fetchImpl, signal, env });
      const generated = await (runProvider ? runProvider(name, task, { signal }) : task());
      onAttempt?.({ provider: name, model: generated.model, status: "success", httpStatus: 200, elapsedMs: performance.now() - startedAt });
      return generated;
    } catch (error) {
      const normalized = error instanceof ProviderError
        ? error
        : new ProviderError(name, error?.status || 502, error?.message || `${name} image generation failed.`, { retryable: Boolean(error?.retryable), cause: error });
      onAttempt?.({ provider: name, model, status: "failed", httpStatus: normalized.status, elapsedMs: performance.now() - startedAt, queued: error?.name === "RequestQueueFullError" });
      errors.push(normalized);
      // Bad prompts and model errors should be shown directly; retrying them
      // through another provider could bypass that provider's safety decision.
      if (normalized.status < 500 && normalized.status !== 401 && normalized.status !== 403 && normalized.status !== 408 && normalized.status !== 429) break;
      if (signal?.aborted) break;
    }
  }

  if (errors.length === 1) throw errors[0];
  const allRateLimited = errors.every((error) => error.status === 429);
  const allUnavailable = errors.every((error) => error.status === 503);
  const status = allRateLimited ? 429 : allUnavailable ? 503 : errors.every((error) => error.status === 408) ? 504 : 502;
  const details = [...new Set(errors.map((error) => error.message))].join(" ");
  const error = new ProviderError("image", status, `Image generation failed across the configured providers. ${details}`, {
    retryAfterMs: errors.reduce((maximum, item) => Math.max(maximum, item.retryAfterMs || 0), 0),
    quotaExhausted: errors.length > 0 && errors.every((item) => item.quotaExhausted),
  });
  error.details = errors;
  throw error;
}

function buildOpenAIStyleMessages(messages, systemPrompt, providerName) {
  const output = [{ role: "system", content: systemPrompt }];
  for (const message of messages) {
    const content = [];
    if (message.content) content.push({ type: "text", text: message.content });
    for (const attachment of message.attachments) {
      if (attachment.expired) {
        content.push({ type: "text", text: makeTextParts(attachment) });
        continue;
      }
      if (attachment.mimeType === "application/pdf") {
        throw new ProviderError(providerName, 400, `${providerName} does not support PDF attachments in chat. Configure Gemini for PDF analysis.`);
      }
      if (attachment.buffer && attachment.mimeType.startsWith("image/")) {
        if (providerName === "groq" && attachment.buffer.length > 15 * 1024 * 1024) {
          throw new ProviderError(providerName, 413, "Groq's vision API accepts image data up to 20 MB after encoding. This image is too large for the Groq fallback.");
        }
        content.push({
          type: "image_url",
          image_url: { url: `data:${attachment.mimeType};base64,${attachment.buffer.toString("base64")}` },
        });
      } else if (attachment.data && attachment.mimeType.startsWith("image/")) {
        content.push({ type: "image_url", image_url: { url: `data:${attachment.mimeType};base64,${attachment.data}` } });
      } else {
        const text = makeTextParts(attachment);
        if (text) content.push({ type: "text", text });
      }
    }
    output.push({ role: message.role === "assistant" ? "assistant" : "user", content: content.length === 1 && content[0].type === "text" ? content[0].text : content });
  }
  return output;
}

export async function openProviderStream(provider, input, {
  env = process.env,
  fetchImpl = globalThis.fetch,
  uploadStore,
  signal,
} = {}) {
  const systemPrompt = buildSystemPrompt(input.mode, input.memories, input.userName, input.personality)
    + webContextInstruction(input.webSources)
    + (input.searchUnavailable ? "\n\nLive web search is unavailable. Do not claim to have verified current information. Clearly qualify time-sensitive claims." : "");
  if (provider.name === "gemini") {
    const events = await geminiInteractionRequest(provider, input, { fetchImpl, signal, env, stream: true });
    let usage = null;
    const steps = [];
    let reconstructable = true;
    async function* deltas() {
      try {
        let completed = false;
        for await (const event of events) {
          if (event.event_type === "interaction.completed") completed = true;
          if (event.event_type === "step.start") {
            if (!Number.isInteger(event.index) || !["thought", "model_output"].includes(event.step?.type)) reconstructable = false;
            else steps[event.index] = structuredClone(event.step);
          }
          if (event.event_type === "step.delta") {
            const step = steps[event.index];
            const delta = event.delta;
            if (!step || !delta) reconstructable = false;
            else if (step.type === "thought" && delta.type === "thought_signature" && delta.signature) step.signature = delta.signature;
            else if (step.type === "thought" && delta.type === "thought_summary" && delta.content) (step.summary ||= []).push(delta.content);
            else if (step.type === "model_output" && delta.type === "text") {
              const content = step.content ||= [];
              const last = content.at(-1);
              if (last?.type === "text") last.text += delta.text || "";
              else content.push({ type: "text", text: delta.text || "" });
            } else reconstructable = false;
          }
          yield parseDelta(JSON.stringify(event), "gemini", (value) => { usage = value; });
        }
        if (!completed) throw new ProviderError("gemini", 503, "The Gemini stream ended before completion. Please try again.", { retryable: true });
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        if (signal?.aborted) throw new ProviderError("gemini", 408, "Gemini timed out. Please try again.", { retryable: true, cause: error });
        throw new ProviderError("gemini", 503, "The Gemini stream was interrupted. Please try again.", { retryable: true, cause: error });
      }
    }
    return { deltas: deltas(), getUsage: () => usage,
      getGeminiSteps: () => reconstructable && steps.some((step) => step?.type === "thought" && step.signature) ? steps : undefined };
  }
  if (provider.name === "openrouter") {
    let verified;
    try { verified = await verifyFreeModel(provider.model, { fetchImpl, signal }); }
    catch (cause) { throw new ProviderError("openrouter", 503, "The OpenRouter free-model catalog is temporarily unavailable.", { retryable: true, cause }); }
    if (!verified) throw new ProviderError("openrouter", 400, "The configured OpenRouter model is not an available free model.");
  }
  let url;
  let headers;
  let body;

  {
    const base = (provider.name === "cloudflare"
      ? `${(env.CLOUDFLARE_API_BASE_URL || "https://api.cloudflare.com/client/v4").replace(/\/+$/, "")}/accounts/${encodeURIComponent(provider.accountId)}/ai/v1`
      : provider.name === "openrouter" ? "https://openrouter.ai/api/v1"
        : provider.name === "openai" ? env.OPENAI_BASE_URL || "https://api.openai.com/v1"
        : env.GROQ_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/$/, "");
    url = `${base}/chat/completions`;
    headers = { "Content-Type": "application/json", Authorization: `Bearer ${provider.key}` };
    const outputLimit = Number.parseInt(env.AI_MAX_OUTPUT_TOKENS || "4096", 10);
    const maxCompletionTokens = Number.isFinite(outputLimit) ? Math.max(1024, Math.min(outputLimit, 16_384)) : 4096;
    body = JSON.stringify({
      model: provider.model,
      messages: buildOpenAIStyleMessages(input.messages, systemPrompt, provider.name),
      max_completion_tokens: maxCompletionTokens,
      stream: true,
      stream_options: { include_usage: true },
      ...(provider.name === "openrouter" ? { provider: { max_price: { prompt: 0, completion: 0, request: 0, image: 0 } } } : {}),
    });
  }

  let response;
  try {
    response = await fetchImpl(url, { method: "POST", headers, body, signal });
  } catch (error) {
    if (error?.name === "AbortError" || error?.name === "TimeoutError") {
      throw new ProviderError(provider.name, 408, `${provider.name} timed out.`, { retryable: true, cause: error });
    }
    throw new ProviderError(provider.name, 503, `${provider.name} is unreachable. Check the backend network connection.`, { retryable: true, cause: error });
  }

  if (!response.ok) throw await makeProviderError(provider.name, response);
  let usage = null;
  return {
    response,
    deltas: readProviderDeltas(response.body, provider.name, (nextUsage) => { usage = nextUsage; }, response),
    getUsage: () => usage,
  };
}

export function publicProviderList(providers) {
  return providers.map(({ name, model }) => ({ provider: name, model }));
}
