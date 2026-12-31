import "dotenv/config";
import express from "express";
import cors from "cors";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { validateBody } from "./validate.js";
import { createRateLimiter } from "./rateLimit.js";
import { createProviderSelector, getConfiguredProviders, getConfiguredImageProviders, expandProviderModels, openProviderStream, openGroundedCompletion, generateImage, publicProviderList, ProviderError, resolveMessages } from "./providers.js";
import { ALLOWED_UPLOAD_TYPES, createUploadStore, MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_TOTAL_BYTES } from "./uploadStore.js";
import { runPythonInDocker, validatePythonFiles } from "./codeExecution.js";
import { createAiUsageMetrics } from "./aiUsageMetrics.js";
import { createRequestGate } from "./requestGate.js";
import { limitConversationContext } from "./contextBudget.js";
import { searchWeb, webSourceSuffix } from "./webSearch.js";
import { azureSpeechConfigured, synthesizeSpeech } from "./speech.js";

const REQUEST_TIMEOUT_MS = 120_000;

function allowedOrigins(env) {
  const configured = (env.ALLOWED_ORIGIN || "http://localhost:5173")
    .split(",").map((origin) => origin.trim()).filter(Boolean);
  if (configured.includes("http://localhost:5173")) configured.push("http://127.0.0.1:5173");
  if (configured.includes("http://127.0.0.1:5173")) configured.push("http://localhost:5173");
  return [...new Set(configured)];
}

function cleanUploadName(value) {
  let name = "";
  try { name = decodeURIComponent(value || ""); } catch { name = ""; }
  return name.replace(/[\\/\u0000-\u001f\u007f]/g, "_").trim().slice(0, 180);
}

function createSupabaseAuthResolver(env, fetchImpl) {
  return async (req) => {
    const baseUrl = env.SUPABASE_URL?.trim().replace(/\/+$/, "");
    const publicKey = (env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || "").trim();
    if (!baseUrl || !publicKey) {
      const error = new Error("Authentication is not configured on the backend. Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.");
      error.status = 503;
      throw error;
    }
    const authorization = req.get("Authorization") || "";
    const token = authorization.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) {
      const error = new Error("Sign in to Nexora before using this API.");
      error.status = 401;
      throw error;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const response = await fetchImpl(`${baseUrl}/auth/v1/user`, {
        headers: { apikey: publicKey, Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) {
        const error = new Error("Your sign-in session is invalid or expired. Sign in again.");
        error.status = 401;
        throw error;
      }
      if (!response.ok) {
        const error = new Error("The authentication service could not validate your session.");
        error.status = 503;
        throw error;
      }
      const user = await response.json();
      if (!user?.id) {
        const error = new Error("The authentication service returned an invalid session.");
        error.status = 401;
        throw error;
      }
      return user;
    } catch (error) {
      if (error?.status) throw error;
      const unavailable = new Error(controller.signal.aborted
        ? "The authentication service timed out. Try again."
        : "The authentication service is unreachable. Check the backend connection.");
      unavailable.status = 503;
      throw unavailable;
    } finally {
      clearTimeout(timeout);
    }
  };
}

function getSupabasePublicKey(env) {
  return (env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || "").trim();
}

function getBearerToken(req) {
  return (req.get("Authorization") || "").match(/^Bearer\s+(\S+)$/i)?.[1] || "";
}

async function supabaseRestRequest({ env, fetchImpl, token, path, method = "GET", body, prefer, timeoutMs = 8_000 }) {
  const baseUrl = env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const publicKey = getSupabasePublicKey(env);
  if (!baseUrl || !publicKey) {
    const error = new Error("Supabase is not configured on the backend.");
    error.status = 503;
    throw error;
  }
  if (!token) {
    const error = new Error("A verified account session is required.");
    error.status = 401;
    throw error;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${baseUrl}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: publicKey,
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(prefer ? { Prefer: prefer } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const error = new Error(payload?.message || payload?.details || "Supabase could not complete the request.");
      error.status = response.status >= 500 ? 503 : response.status;
      throw error;
    }
    if (method === "HEAD" || response.status === 204) return null;
    const responseText = await response.text();
    return responseText ? JSON.parse(responseText) : null;
  } catch (error) {
    if (error?.status) throw error;
    const unavailable = new Error(controller.signal.aborted
      ? "Supabase took too long to respond. Try again."
      : "Supabase could not be reached. Check the backend connection.");
    unavailable.status = 503;
    throw unavailable;
  } finally {
    clearTimeout(timeout);
  }
}

async function recordActivity(req, env, fetchImpl, activityType, details = {}) {
  if (!req.authUser?.id || !req.accessToken || !env.SUPABASE_URL || !getSupabasePublicKey(env)) return;
  try {
    await supabaseRestRequest({
      env,
      fetchImpl,
      token: req.accessToken,
      path: "user_activity",
      method: "POST",
      prefer: "return=minimal",
      body: { user_id: req.authUser.id, activity_type: activityType, details },
    });
  } catch {
    // Audit logging is best effort; it must not block chat or uploads.
  }
}

function lastUserQuery(messages) {
  const message = [...messages].reverse().find((entry) => entry.role === "user");
  return (message?.content || "").trim().slice(0, 1000);
}

function classifySearch(query) {
  if (/\b(news|breaking|election|current events)\b/i.test(query)) return "news";
  if (/\b(documentation|docs|changelog|release notes|api reference)\b/i.test(query)) return "docs";
  return "web";
}

function recordSuccessfulChat(req, env, fetchImpl, input) {
  if (input.temporary) {
    // Keep temporary prompts out of both searchable history and normal chat logs.
    // Only this countable event is stored, with no message text or prompt details.
    void recordActivity(req, env, fetchImpl, "temporary_chat");
    return;
  }
  void recordActivity(req, env, fetchImpl, input.requiresWebSearch ? "web_search" : "chat");
  if (!input.requiresWebSearch) return;
  const query = lastUserQuery(input.messages);
  if (!query) return;
  void supabaseRestRequest({
    env,
    fetchImpl,
    token: req.accessToken,
    path: "search_history",
    method: "POST",
    prefer: "return=minimal",
    body: { user_id: req.authUser.id, query, search_type: classifySearch(query) },
  }).catch(() => {
    // Search-history persistence should not fail an otherwise successful answer.
  });
}

function collectResolvedUploadBytes(messages) {
  const latestUser = [...messages].reverse().find((message) => message.role === "user");
  return latestUser?.attachments.reduce((sum, file) => sum + (file.buffer?.length || file.size || 0), 0) || 0;
}

export function requiresWebSearch(messages) {
  const recentUserText = messages.filter((message) => message.role === "user").at(-1)?.content || "";
  return /\b(current(?:ly)?|latest|newest|today|tonight|right now|recent|this week|this month|this year|breaking news|weather|stock price|market price|pricing|president|prime minister|ceo|election|standings|current events|search the web|look up online)\b/i.test(recentUserText);
}

function isUnsupportedGeminiModel(error) {
  return error?.provider === "gemini" && (error.status === 404 || error.status === 400 && /configured model/.test(error.message));
}

function providerErrorResponse(errors) {
  if (!errors.length) {
    return { status: 503, error: "No AI provider is configured. Set GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY in the backend environment." };
  }
  const modelError = errors.find(isUnsupportedGeminiModel);
  if (modelError) return { status: modelError.status, error: modelError.message };
  const uploadError = errors.find((error) => error.status === 410);
  if (uploadError) return { status: 410, error: uploadError.message };
  const messages = [...new Set(errors.map((error) => error.message))];
  const allRateLimited = errors.every((error) => error.status === 429 || error.quotaExhausted);
  const allAuthFailed = errors.every((error) => error.status === 401 || error.status === 403);
  const allTimedOut = errors.every((error) => error.status === 408);
  const allUnavailable = errors.every((error) => error.status === 503);
  const status = allRateLimited ? 429 : allAuthFailed || allUnavailable ? 503 : allTimedOut ? 504 : 502;
  const summary = allRateLimited
    ? `All configured AI providers are rate-limited or out of quota. ${messages.join(" ")}`
    : allAuthFailed
      ? `No configured AI provider accepted its API key. ${messages.join(" ")}`
      : allUnavailable
        ? messages.join(" ")
      : allTimedOut
        ? `All configured AI providers timed out. ${messages.join(" ")}`
      : messages.join(" ");
  return { status, error: summary || "Every configured AI provider failed. Check backend configuration and try again." };
}

function maxProviderAttempts(env) {
  const configured = Number(env.AI_PROVIDER_MAX_ATTEMPTS);
  return Number.isFinite(configured) && configured > 0 ? Math.min(4, Math.max(1, Math.floor(configured))) : 4;
}

function logProviderFailure(error, attempt) {
  const status = Number(error?.status) || 0;
  const reason = error?.quotaExhausted ? "quota-exhausted"
    : status === 401 || status === 403 ? "access-rejected"
    : status === 429 ? "rate-limited" : status === 408 ? "timeout" : "provider-failure";
  console.warn("AI provider request failed", { provider: error?.provider, status, attempt, reason });
}

function retryFitsBudget(delay, deadlineAt, env, hasFallback, attemptBudget = firstTokenLimit(env)) {
  if (!hasFallback) return true;
  const fallbackReserve = firstTokenLimit(env) + 1000;
  return Date.now() + delay + attemptBudget + fallbackReserve < deadlineAt;
}

export function retryDelayFor(error, attempt, env, random = Math.random) {
  if (!error?.retryable || error?.quotaExhausted || ![408, 429, 500, 502, 503, 504].includes(error.status)) return null;
  const baseDelay = Math.max(100, Math.min(Number(env.AI_RETRY_BASE_DELAY_MS) || 500, 10_000));
  const maxWait = Math.max(0, Math.min(Number(env.AI_RETRY_MAX_WAIT_MS) || 30_000, 120_000));
  const exponential = Math.min(baseDelay * (2 ** attempt), maxWait || baseDelay);
  const jittered = Math.round(exponential * (0.75 + random() * 0.5));
  const delay = Math.max(error.retryAfterMs || 0, Math.min(jittered, maxWait || baseDelay));
  return delay <= maxWait ? delay : null;
}

function waitForRetry(milliseconds, signal) {
  if (!milliseconds) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(signal.reason || new Error("Request canceled."));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal.reason || new Error("Request canceled."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function normalizeProviderFailure(provider, error, signal, fallbackMessage) {
  if (error instanceof ProviderError) return error;
  if (signal?.aborted) return new ProviderError(provider, 408, `${provider} timed out.`, { retryable: true, cause: error });
  const networkFailure = error instanceof TypeError || error?.name === "AbortError" || error?.name === "TimeoutError";
  return new ProviderError(provider, Number(error?.status) || (networkFailure ? 503 : 502), fallbackMessage, {
    retryable: networkFailure || Boolean(error?.retryable),
    retryAfterMs: Number(error?.retryAfterMs) || 0,
    cause: error,
  });
}

function setRetryAfterHeader(res, milliseconds) {
  if (Number.isFinite(milliseconds) && milliseconds > 0) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(milliseconds / 1000))));
  }
}

function providerCooldownFailure(selector) {
  const statuses = selector.publicStatus();
  const retryAfterMs = selector.retryAfterMs();
  const allRateLimited = statuses.length > 0 && statuses.every((status) => status.health === "rate-limited" || status.health === "quota-exhausted");
  const error = new ProviderError("providers", allRateLimited ? 429 : 503,
    allRateLimited
      ? "All configured AI providers are temporarily rate-limited or out of quota. Wait for the provider cooldown or add a provider with available quota."
      : "All configured AI providers are temporarily unavailable. Wait for the provider cooldown and try again.",
    { retryAfterMs });
  return error;
}

async function fallbackWithoutSearch(input, providers, options, failures, deadline) {
  const last = failures.at(-1);
  const fallbacks = providers.filter((provider) => provider.name === "groq" || provider.name === "openrouter");
  if (!fallbacks.length || options.deferSearchFallback) {
    last.details = failures;
    throw last;
  }
  try {
    const completion = await collectCompletion({ ...input, requiresWebSearch: false, searchUnavailable: true }, fallbacks, { ...options, deadline });
    return { ...completion, searchUnavailable: true,
      text: "Live web search was unavailable. This answer is not based on verified web results.\n\n" + completion.text };
  } catch (error) {
    const combined = [...failures, ...(error.details || [error])];
    const response = providerErrorResponse(combined);
    const failure = new ProviderError("providers", response.status, response.error);
    failure.details = combined;
    throw failure;
  }
}

async function collectCompletion(input, providers, options) {
  const totalMs = Math.max(1000, Math.min(Number(options.env.AI_TOTAL_TIMEOUT_MS) || 300_000, 600_000));
  const deadlineAt = options.deadlineAt || Date.now() + totalMs;
  const deadline = options.deadline || AbortSignal.timeout(totalMs);
  if (!providers.length) throw new ProviderError("configuration", 503, providerErrorResponse([]).error);
  if (input.requiresWebSearch) {
    const primary = providers.find((candidate) => candidate.name === "gemini");
    if (!primary) return fallbackWithoutSearch(input, providers, { ...options, deadlineAt }, [new ProviderError("search", 503, "Live web search requires a configured Gemini provider and is currently unavailable.")], deadline);
    const models = expandProviderModels([primary], options.env).filter((model) => !options.selector || options.selector.modelAvailable(model));
    const errors = [];
    const maxAttempts = maxProviderAttempts(options.env);
    for (let modelIndex = 0; modelIndex < models.length; modelIndex++) {
    if (deadline.aborted) break;
    const provider = models[modelIndex];
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, deadline]);
      const searchBudget = providers.some((candidate) => candidate.name === "groq" || candidate.name === "openrouter")
        ? Math.min(options.timeoutMs, Math.max(1000, deadlineAt - Date.now() - firstTokenLimit(options.env) - 1000)) : options.timeoutMs;
      const timeout = setTimeout(() => controller.abort(new DOMException("Web search timed out", "TimeoutError")), searchBudget);
      const requestStartedAt = performance.now();
      try {
        const result = await (options.runProvider
          ? options.runProvider(provider.name, () => openGroundedCompletion(provider, input, { ...options, signal }), { signal })
          : openGroundedCompletion(provider, input, { ...options, signal }));
        options.selector?.modelSuccess(provider);
        options.selector?.success(provider.name, performance.now() - requestStartedAt);
        options.metrics?.record({ provider: provider.name, model: provider.model, status: "success", httpStatus: 200, elapsedMs: performance.now() - requestStartedAt, usage: result.usage, kind: "search" });
        return { ...result, provider: provider.name, model: provider.model };
      } catch (error) {
        const normalized = normalizeProviderFailure(provider.name, error, signal, "Gemini web search failed.");
        logProviderFailure(normalized, attempt + 1);
        if (error?.name !== "RequestQueueFullError") {
          options.selector?.modelFailure(provider, normalized);
          options.selector?.failure(provider.name, normalized);
          options.metrics?.record({ provider: provider.name, model: provider.model, status: "failed", httpStatus: normalized.status, elapsedMs: performance.now() - requestStartedAt, kind: "search" });
        }
        errors.push(normalized);
        if (!normalized.retryable && modelIndex + 1 < models.length) { modelIndex = models.length; break; }
        const delay = retryDelayFor(normalized, attempt, options.env);
        if (delay === null || attempt + 1 >= maxAttempts
          || !retryFitsBudget(delay, deadlineAt, options.env, providers.some((candidate) => candidate.name === "groq"), searchBudget)) break;
        clearTimeout(timeout);
        try { await waitForRetry(delay, signal); } catch { break; }
      } finally {
        clearTimeout(timeout);
      }
    }
    }
    const last = errors.at(-1) || new ProviderError(primary.name, 502, "Gemini web search failed.");
    return fallbackWithoutSearch(input, providers, { ...options, deadlineAt }, errors.length ? errors : [last], deadline);
  }
  const errors = [];
  const models = expandProviderModels(providers, options.env, input).filter((model) => !options.selector || options.selector.modelAvailable(model));
  for (let index = 0; index < models.length; index += 1) {
    if (deadline.aborted) break;
    const provider = models[index];
    const maxAttempts = maxProviderAttempts(options.env);
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, deadline]);
      const timeout = setTimeout(() => controller.abort(new DOMException("AI request timed out", "TimeoutError")), options.timeoutMs);
      const firstTokenTimeout = setTimeout(() => controller.abort(new DOMException("AI response timed out", "TimeoutError")), firstTokenLimit(options.env));
      const requestStartedAt = performance.now();
      let stream = null;
      try {
        const run = async () => {
          stream = await openProviderStream(provider, input, { ...options, signal });
          let text = "";
          for await (const delta of stream.deltas) {
            if (delta) clearTimeout(firstTokenTimeout);
            text += delta;
          }
          if (!text.trim()) throw new ProviderError(provider.name, 502, `${provider.name} returned an empty answer.`);
          return text;
        };
        const text = await (options.runProvider ? options.runProvider(provider.name, run, { signal }) : run());
        options.selector?.modelSuccess(provider);
        options.selector?.success(provider.name, performance.now() - requestStartedAt);
        options.metrics?.record({ provider: provider.name, model: provider.model, status: "success", httpStatus: 200, elapsedMs: performance.now() - requestStartedAt, usage: stream?.getUsage?.(), kind: "chat" });
        return { text, provider: provider.name, model: provider.model, usage: stream?.getUsage?.() || null };
      } catch (error) {
        const normalized = normalizeProviderFailure(provider.name, error, signal, `${provider.name} could not complete the request.`);
        logProviderFailure(normalized, attempt + 1);
        if (error?.name !== "RequestQueueFullError") {
          options.selector?.modelFailure(provider, normalized);
          options.selector?.failure(provider.name, normalized);
          options.metrics?.record({ provider: provider.name, model: provider.model, status: "failed", httpStatus: normalized.status, elapsedMs: performance.now() - requestStartedAt, usage: stream?.getUsage?.(), kind: "chat" });
        }
        errors.push(normalized);
        if (isUnsupportedGeminiModel(normalized)) {
          normalized.details = errors;
          throw normalized;
        }
        if (!normalized.retryable) {
          while (models[index + 1]?.name === provider.name) index++;
        }
        const delay = retryDelayFor(normalized, attempt, options.env);
        if (delay === null || attempt + 1 >= maxAttempts
          || !retryFitsBudget(delay, deadlineAt, options.env, models.slice(index + 1).some((candidate) => candidate.name !== provider.name))) break;
        clearTimeout(timeout);
        clearTimeout(firstTokenTimeout);
        try { await waitForRetry(delay, signal); } catch { break; }
      } finally {
        clearTimeout(timeout);
        clearTimeout(firstTokenTimeout);
      }
    }
  }
  const response = providerErrorResponse(errors);
  const error = new ProviderError("providers", response.status, response.error);
  error.details = errors;
  throw error;
}

function firstTokenLimit(env) {
  return Math.max(1000, Math.min(Number(env.AI_FIRST_TOKEN_TIMEOUT_MS) || 35_000, 120_000));
}

function setEventStreamHeaders(res) {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
}

function writeEvent(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

export function createApp({ env = process.env, fetchImpl = globalThis.fetch, rateLimitMax, uploadStore = createUploadStore(), pythonRunner = runPythonInDocker, authResolver } = {}) {
  const app = express();
  app.disable("x-powered-by");
  if (env.TRUST_PROXY) app.set("trust proxy", Number(env.TRUST_PROXY) || 1);

  const limiter = createRateLimiter({ windowMs: 60_000, max: rateLimitMax || Number(env.RATE_LIMIT_PER_MIN) || 20 });
  const uploadLimiter = createRateLimiter({ windowMs: 60_000, max: Number(env.UPLOAD_RATE_LIMIT_PER_MIN) || 30 });
  const codeLimiter = createRateLimiter({ windowMs: 60_000, max: Number(env.CODE_EXECUTION_PER_MIN) || 10 });
  const imageLimiter = createRateLimiter({ windowMs: 60_000, max: Number(env.IMAGE_GENERATION_PER_MIN) || 5 });
  const activityLimiter = createRateLimiter({ windowMs: 60_000, max: 60 });
  const requestTimeoutMs = Math.min(120_000, Math.max(1_000, Number(env.AI_REQUEST_TIMEOUT_MS) || REQUEST_TIMEOUT_MS));
  const providers = getConfiguredProviders(env);
  const providerSelector = createProviderSelector(providers, { preferPrimary: true });
  const aiMetrics = createAiUsageMetrics();
  const providerGates = new Map(providers.map(({ name }) => {
    const rpm = Number.parseInt(env[`${name.toUpperCase()}_REQUESTS_PER_MINUTE`] || "0", 10);
    return [name, createRequestGate({
      maxConcurrent: Number.parseInt(env.AI_PROVIDER_MAX_CONCURRENT || "2", 10),
      requestsPerMinute: Number.isFinite(rpm) ? rpm : 0,
      maxQueue: Number.parseInt(env.AI_PROVIDER_MAX_QUEUE || "25", 10),
    })];
  }));
  const runProvider = (name, task, { signal } = {}) => {
    const gate = providerGates.get(name);
    const tracked = async () => {
      aiMetrics.start(name);
      try { return await task(); } finally { aiMetrics.finish(name); }
    };
    return gate ? gate.run(tracked, { signal }) : tracked();
  };
  const injectedAuthResolver = typeof authResolver === "function";

  app.locals.uploadStore = uploadStore;
  app.locals.aiUsageMetrics = aiMetrics;
  app.locals.providerGates = providerGates;
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins(env).includes(origin)) return callback(null, true);
      return callback(new Error("This origin is not allowed by the backend CORS policy."));
    },
  }));
  app.get("/api/health", (req, res) => {
    const imageProviders = publicProviderList(getConfiguredImageProviders(env));
    res.json({
      ok: true,
      hasApiKey: providers.length > 0,
      providers: publicProviderList(providers),
      maxUploadFileBytes: MAX_UPLOAD_FILE_BYTES,
      maxUploadTotalBytes: MAX_UPLOAD_TOTAL_BYTES,
      cloudSpeechAvailable: azureSpeechConfigured(env),
      imageGenerationConfigured: imageProviders.length > 0,
      imageProviders,
      imagePromptMaxChars: imageProviders[0]?.provider === "cloudflare" ? 2048 : 3000,
    });
  });

  const resolveAuth = authResolver || createSupabaseAuthResolver(env, fetchImpl);
  app.use("/api", async (req, res, next) => {
    try {
      req.accessToken = getBearerToken(req);
      const user = await resolveAuth(req);
      if (!user.email_confirmed_at && !user.confirmed_at) {
        return res.status(403).json({ error: "Verify your email address before using Nexora." });
      }
      req.authUser = user;
      if (!injectedAuthResolver) {
        const query = new URLSearchParams({ select: "account_status", id: `eq.${user.id}`, limit: "1" });
        const profiles = await supabaseRestRequest({ env, fetchImpl, token: req.accessToken, path: `profiles?${query}` });
        if (!profiles?.length) return res.status(403).json({ error: "This account does not have an active Nexora profile." });
        if (profiles[0].account_status !== "active") return res.status(403).json({ error: "This Nexora account is suspended. Contact an administrator." });
      }
      return next();
    } catch (error) {
      return res.status(error.status || 503).json({ error: error.message || "Could not validate your account." });
    }
  });

  app.use(express.json({ limit: "13mb" }));

  app.post("/api/speech", limiter, async (req, res) => {
    try {
      const audio = await synthesizeSpeech(req.body || {}, { env, fetchImpl });
      res.type("audio/mpeg").send(audio);
    } catch (error) {
      res.status(error.status || 502).json({ error: error.status ? error.message : "Speech synthesis is temporarily unavailable." });
    }
  });

  app.post("/api/images/generate", imageLimiter, async (req, res) => {
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) return res.status(400).json({ error: "Describe the image you want to generate." });
    if (prompt.length > 3000) return res.status(400).json({ error: "Image prompts can be up to 3,000 characters." });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const generated = await generateImage(prompt, {
        env,
        fetchImpl,
        signal: controller.signal,
        runProvider: (name, task, options) => runProvider(name, async () => {
          try { return await task(); }
          catch (error) {
            if (name !== "cloudflare" || ![503, 504].includes(error.status) || controller.signal.aborted) throw error;
            await waitForRetry(500, controller.signal);
            return task();
          }
        }, options),
        onAttempt: (attempt) => { if (!attempt.queued) aiMetrics.record({ ...attempt, kind: "image" }); },
      });
      void recordActivity(req, env, fetchImpl, "image_generation", { provider: generated.provider, model: generated.model });
      return res.json(generated);
    } catch (error) {
      const status = error instanceof ProviderError ? error.status : controller.signal.aborted ? 504 : 502;
      setRetryAfterHeader(res, error.retryAfterMs || error.details?.map((detail) => detail.retryAfterMs || 0).reduce((max, value) => Math.max(max, value), 0));
      return res.status(status).json({ error: error.message || "Image generation failed. Try again." });
    } finally {
      clearTimeout(timeout);
    }
  });

  async function requireAdmin(req, res, next) {
    try {
      const query = new URLSearchParams({
        select: "role",
        user_id: `eq.${req.authUser.id}`,
        role: "eq.admin",
        limit: "1",
      });
      const roles = await supabaseRestRequest({ env, fetchImpl, token: req.accessToken, path: `user_roles?${query}` });
      if (!roles?.some((entry) => entry.role === "admin")) {
        return res.status(403).json({ error: "Administrator access is required." });
      }
      req.isAdmin = true;
      return next();
    } catch (error) {
      const status = error.status === 401 || error.status === 403 ? error.status : 503;
      return res.status(status).json({ error: status === 403 ? "Administrator access is required." : error.message || "Administrator permissions could not be verified." });
    }
  }

  app.get("/api/search-history", async (req, res) => {
    const requestedLimit = Number.parseInt(String(req.query.limit || "50"), 10);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(requestedLimit, 100)) : 50;
    const query = new URLSearchParams({
      select: "id,query,search_type,created_at",
      user_id: `eq.${req.authUser.id}`,
      order: "created_at.desc",
      limit: String(limit),
    });
    try {
      const rows = await supabaseRestRequest({ env, fetchImpl, token: req.accessToken, path: `search_history?${query}` });
      res.json({ items: rows || [] });
    } catch (error) {
      res.status(error.status || 503).json({ error: error.message || "Search history could not be loaded." });
    }
  });

  app.delete("/api/search-history/:id", async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "Search-history reference is invalid." });
    const query = new URLSearchParams({ id: `eq.${req.params.id}`, user_id: `eq.${req.authUser.id}` });
    try {
      await supabaseRestRequest({ env, fetchImpl, token: req.accessToken, path: `search_history?${query}`, method: "DELETE", prefer: "return=minimal" });
      res.status(204).end();
    } catch (error) {
      res.status(error.status || 503).json({ error: error.message || "Search history could not be deleted." });
    }
  });

  app.post("/api/activity", activityLimiter, async (req, res) => {
    const allowedTypes = new Set(["logout", "password_updated", "profile_updated", "avatar_uploaded", "avatar_removed"]);
    const activityType = req.body?.type;
    if (!allowedTypes.has(activityType)) return res.status(400).json({ error: "That activity type is not allowed." });
    try {
      await supabaseRestRequest({
        env,
        fetchImpl,
        token: req.accessToken,
        path: "user_activity",
        method: "POST",
        prefer: "return=minimal",
        body: { user_id: req.authUser.id, activity_type: activityType },
      });
      res.status(202).json({ ok: true });
    } catch (error) {
      res.status(error.status || 503).json({ error: error.message || "The activity could not be recorded." });
    }
  });

  app.use("/api/admin", requireAdmin);
  app.get("/api/admin/me", (req, res) => {
    res.json({ id: req.authUser.id, email: req.authUser.email || null, role: "admin" });
  });
  app.get("/api/admin/ai-usage", (req, res) => {
    const configured = publicProviderList(providers);
    const imageOnly = publicProviderList(getConfiguredImageProviders(env)).filter((item) => !configured.some((entry) => entry.provider === item.provider));
    const usage = aiMetrics.snapshot([...configured, ...imageOnly]);
    res.json({
      usage,
      providerStatus: [...providerSelector.publicStatus(), ...imageOnly.map((item) => ({
        ...item, configured: true, health: usage.providers.find((entry) => entry.provider === item.provider)?.health || "unknown",
        averageFirstTokenMs: null, cooldownRemainingMs: 0, consecutiveFailures: 0, lastSuccessAt: null, lastFailureAt: null,
      }))],
      requestGates: [...providerGates].map(([provider, gate]) => ({
        provider,
        requestsPerMinute: gate.requestsPerMinute,
        active: gate.active,
        queued: gate.pending,
      })),
    });
  });
  app.get("/api/admin/stats", async (req, res) => {
    try {
      const stats = await supabaseRestRequest({
        env,
        fetchImpl,
        token: req.accessToken,
        path: "rpc/nexora_admin_stats",
        method: "POST",
        body: {},
      });
      res.json(stats || {});
    } catch (error) {
      res.status(error.status || 503).json({ error: error.message || "Account statistics could not be loaded." });
    }
  });
  app.get("/api/admin/accounts", async (req, res) => {
    const search = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 120) : "";
    const requestedLimit = Number.parseInt(String(req.query.limit || "50"), 10);
    const requestedOffset = Number.parseInt(String(req.query.offset || "0"), 10);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(requestedLimit, 100)) : 50;
    const offset = Number.isFinite(requestedOffset) ? Math.max(0, requestedOffset) : 0;
    try {
      const accounts = await supabaseRestRequest({
        env,
        fetchImpl,
        token: req.accessToken,
        path: "rpc/nexora_admin_search_accounts",
        method: "POST",
        body: { p_query: search, p_limit: limit, p_offset: offset },
      });
      res.json({ items: accounts || [] });
    } catch (error) {
      res.status(error.status || 503).json({ error: error.message || "Accounts could not be loaded." });
    }
  });
  app.get("/api/admin/accounts/:userId/search-history", async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.userId)) return res.status(400).json({ error: "Account reference is invalid." });
    const query = new URLSearchParams({
      select: "id,user_id,query,search_type,created_at",
      user_id: `eq.${req.params.userId}`,
      order: "created_at.desc",
      limit: "100",
    });
    try {
      const rows = await supabaseRestRequest({ env, fetchImpl, token: req.accessToken, path: `search_history?${query}` });
      res.json({ items: rows || [] });
    } catch (error) {
      res.status(error.status || 503).json({ error: error.message || "Account search history could not be loaded." });
    }
  });
  app.get("/api/admin/accounts/:userId/activity", async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.userId)) return res.status(400).json({ error: "Account reference is invalid." });
    const query = new URLSearchParams({
      select: "id,user_id,actor_user_id,activity_type,details,created_at",
      user_id: `eq.${req.params.userId}`,
      order: "created_at.desc",
      limit: "100",
    });
    try {
      const rows = await supabaseRestRequest({ env, fetchImpl, token: req.accessToken, path: `user_activity?${query}` });
      res.json({ items: rows || [] });
    } catch (error) {
      res.status(error.status || 503).json({ error: error.message || "Account activity could not be loaded." });
    }
  });
  app.patch("/api/admin/accounts/:userId/status", async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.userId)) return res.status(400).json({ error: "Account reference is invalid." });
    const status = req.body?.status;
    if (status !== "active" && status !== "suspended") return res.status(400).json({ error: "Status must be active or suspended." });
    try {
      await supabaseRestRequest({
        env,
        fetchImpl,
        token: req.accessToken,
        path: "rpc/nexora_admin_set_account_status",
        method: "POST",
        body: { p_user_id: req.params.userId, p_status: status },
      });
      res.json({ ok: true, status });
    } catch (error) {
      const statusCode = error.status === 401 || error.status === 403 || error.status === 404 || error.status === 400 ? error.status : 503;
      res.status(statusCode).json({ error: error.message || "The account status could not be changed." });
    }
  });

  app.post("/api/uploads", uploadLimiter, express.raw({ type: "application/octet-stream", limit: `${MAX_UPLOAD_FILE_BYTES}` }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: "The upload was empty or was not sent as binary data." });
    if (req.body.length > MAX_UPLOAD_FILE_BYTES) return res.status(413).json({ error: `Each file can be up to ${Math.floor(MAX_UPLOAD_FILE_BYTES / 1024 / 1024)} MB.` });

    const name = cleanUploadName(req.get("X-File-Name"));
    const mimeType = (req.get("X-File-Type") || "").toLowerCase();
    if (!name || !ALLOWED_UPLOAD_TYPES.has(mimeType)) return res.status(415).json({ error: "Unsupported file type. Use a supported image, PDF, or text file." });
    try {
      const entry = uploadStore.add({ userId: req.authUser.id, name, mimeType, buffer: req.body });
      void recordActivity(req, env, fetchImpl, "upload", { mimeType: entry.mimeType, size: entry.size });
      res.status(201).json({ uploadId: entry.id, name: entry.name, mimeType: entry.mimeType, size: entry.size });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Could not store that upload." });
    }
  });

  app.delete("/api/uploads/:uploadId", (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.uploadId)) return res.status(400).json({ error: "File upload reference is invalid." });
    uploadStore.remove(req.params.uploadId, req.authUser.id);
    res.status(204).end();
  });

  async function parseChatRequest(req, res) {
    const validated = validateBody(req.body);
    if (validated.error) {
      res.status(400).json({ error: validated.error });
      return null;
    }
    if (!providers.length) {
      res.status(503).json({ error: providerErrorResponse([]).error });
      return null;
    }
    try {
      const messages = resolveMessages(validated.messages, uploadStore, req.authUser.id);
      if (collectResolvedUploadBytes(messages) > MAX_UPLOAD_TOTAL_BYTES) {
        res.status(413).json({ error: `Combined attachments must be no larger than ${Math.floor(MAX_UPLOAD_TOTAL_BYTES / 1024 / 1024)} MB.` });
        return null;
      }
      const input = { ...validated, messages: limitConversationContext(messages, env.AI_CONTEXT_MAX_CHARS), requiresWebSearch: req.body.webSearchEnabled !== false && requiresWebSearch(messages) };
      if (input.requiresWebSearch && env.TAVILY_API_KEY?.trim()) {
        try {
          const query = messages.filter((message) => message.role === "user").at(-1)?.content || "";
          const sources = await searchWeb(query, { env, fetchImpl });
          if (sources.length) { input.webSources = sources; input.requiresWebSearch = false; }
        } catch { /* The existing grounded-search path can still be tried. */ }
      }
      return input;
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
      return null;
    }
  }

  app.post("/api/chat", limiter, async (req, res) => {
    const input = await parseChatRequest(req, res);
    if (!input) return;
    const candidates = providerSelector.available();
    if (!candidates.length) {
      const failure = providerCooldownFailure(providerSelector);
      setRetryAfterHeader(res, failure.retryAfterMs);
      return res.status(failure.status).json({ error: failure.message });
    }
    try {
      const completion = await collectCompletion(input, candidates, { env, fetchImpl, uploadStore, timeoutMs: requestTimeoutMs, selector: providerSelector, metrics: aiMetrics, runProvider });
      recordSuccessfulChat(req, env, fetchImpl, input);
      res.json({ text: completion.text + webSourceSuffix(input.webSources), provider: completion.provider, model: completion.model, ...(input.webSources ? { sources: input.webSources.map(({ title, url }) => ({ title, url })), searched: true } : {}), ...(completion.searchUnavailable ? { searched: false, searchUnavailable: true } : completion.sources ? { sources: completion.sources, searched: true } : {}) });
    } catch (error) {
      setRetryAfterHeader(res, error.retryAfterMs || error.details?.map((detail) => detail.retryAfterMs || 0).reduce((max, value) => Math.max(max, value), 0));
      res.status(error.status || 502).json({ error: error.message || "All configured AI providers failed." });
    }
  });

  app.post("/api/chat/stream", limiter, async (req, res) => {
    const input = await parseChatRequest(req, res);
    if (!input) return;
    if (!providers.length) return res.status(503).json({ error: providerErrorResponse([]).error });

    const errors = [];
    let candidates = providerSelector.available();
    if (!candidates.length) {
      const failure = providerCooldownFailure(providerSelector);
      setRetryAfterHeader(res, failure.retryAfterMs);
      return res.status(failure.status).json({ error: failure.message });
    }
    if (input.requiresWebSearch) {
      try {
        const completion = await collectCompletion(input, candidates, { env, fetchImpl, uploadStore, timeoutMs: requestTimeoutMs, selector: providerSelector, metrics: aiMetrics, runProvider, deferSearchFallback: true });
        recordSuccessfulChat(req, env, fetchImpl, input);
        setEventStreamHeaders(res);
        if (completion.searchUnavailable) {
          writeEvent(res, { delta: completion.text });
          writeEvent(res, { done: true, provider: completion.provider, model: completion.model });
          res.end();
          return;
        }
        const sources = completion.sources || [];
        const citationText = sources.length
          ? `\n\n**Web sources**\n\n${sources.map((source) => `- [${source.title.replace(/[\[\]]/g, "")}](${source.url})`).join("\n")}`
          : "\n\n**Web sources could not be verified for this answer. Treat current details as unconfirmed.**";
        writeEvent(res, { delta: `**Current web search**\n\n${completion.text}${citationText}` });
        writeEvent(res, { done: true, provider: completion.provider, model: completion.model, geminiSteps: completion.geminiSteps });
        res.end();
        return;
      } catch (error) {
        const failure = error instanceof ProviderError ? error : new ProviderError("search", 502, "Live web search could not be completed.");
        const fallbacks = candidates.filter((provider) => provider.name === "groq" || provider.name === "openrouter");
        if (fallbacks.length) {
          input.requiresWebSearch = false;
          input.searchUnavailable = true;
          candidates = [...fallbacks, ...candidates.filter((provider) => !["groq", "openrouter", "gemini"].includes(provider.name))];
        } else {
          setRetryAfterHeader(res, failure.retryAfterMs || error.details?.map((detail) => detail.retryAfterMs || 0).reduce((max, value) => Math.max(max, value), 0));
          res.status(failure.status || 502).json({ error: failure.message });
          return;
        }
      }
    }
    const models = expandProviderModels(candidates, env, input).filter((model) => providerSelector.modelAvailable(model));
    const totalMs = Math.max(1000, Math.min(Number(env.AI_TOTAL_TIMEOUT_MS) || 300_000, 600_000));
    const deadlineAt = Date.now() + totalMs;
    const deadline = AbortSignal.timeout(totalMs);
    for (let providerIndex = 0; providerIndex < models.length; providerIndex += 1) {
      if (deadline.aborted) break;
      const provider = models[providerIndex];
      const maxAttempts = maxProviderAttempts(env);
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, deadline]);
        const timeout = setTimeout(() => controller.abort(new DOMException("AI stream timed out", "TimeoutError")), requestTimeoutMs);
        const firstTokenTimeout = setTimeout(() => controller.abort(new DOMException("AI response timed out", "TimeoutError")), firstTokenLimit(env));
        const requestStartedAt = performance.now();
        let firstTokenAt = null;
        let stream = null;
        let clientDisconnected = false;
        const onClientClose = () => {
          if (!res.writableEnded) {
            clientDisconnected = true;
            controller.abort(new Error("Client disconnected"));
          }
        };
        res.once("close", onClientClose);
        try {
          let receivedText = false;
          const run = async () => {
            stream = await openProviderStream(provider, input, { env, fetchImpl, uploadStore, signal });
            for await (const delta of stream.deltas) {
              if (!delta) continue;
              clearTimeout(firstTokenTimeout);
              const firstToken = firstTokenAt === null;
              if (firstToken) firstTokenAt = performance.now();
              if (!res.headersSent) setEventStreamHeaders(res);
              if (firstToken && input.searchUnavailable) writeEvent(res, { provider: provider.name, delta: "Live web search was unavailable. This answer is not based on verified web results.\n\n" });
              receivedText = true;
              writeEvent(res, firstToken ? { delta, provider: provider.name, model: provider.model } : { delta });
            }
          };
          await runProvider(provider.name, run, { signal });
          if (!receivedText) throw new ProviderError(provider.name, 502, `${provider.name} returned an empty answer.`);
          providerSelector.modelSuccess(provider);
          providerSelector.success(provider.name, firstTokenAt - requestStartedAt);
          aiMetrics.record({ provider: provider.name, model: provider.model, status: "success", httpStatus: 200, elapsedMs: performance.now() - requestStartedAt, usage: stream?.getUsage?.(), kind: "chat" });
          recordSuccessfulChat(req, env, fetchImpl, input);
          if (input.webSources) writeEvent(res, { delta: webSourceSuffix(input.webSources) });
          writeEvent(res, { done: true, provider: provider.name, model: provider.model, geminiSteps: stream?.getGeminiSteps?.() });
          res.end();
          return;
        } catch (error) {
          if (clientDisconnected) return;
          const normalized = normalizeProviderFailure(provider.name, error, signal, `${provider.name} could not complete the request.`);
          logProviderFailure(normalized, attempt + 1);
          if (error?.name !== "RequestQueueFullError") {
            providerSelector.modelFailure(provider, normalized);
            providerSelector.failure(provider.name, normalized);
            aiMetrics.record({ provider: provider.name, model: provider.model, status: "failed", httpStatus: normalized.status, elapsedMs: performance.now() - requestStartedAt, usage: stream?.getUsage?.(), kind: "chat" });
          }
          errors.push(normalized);
          if (isUnsupportedGeminiModel(normalized)) {
            const failure = providerErrorResponse([normalized]);
            setRetryAfterHeader(res, normalized.retryAfterMs);
            res.status(failure.status).json({ error: failure.error });
            return;
          }
          if (res.headersSent) {
            writeEvent(res, { error: "The response stream was interrupted. Your partial answer is shown; retry to continue." });
            writeEvent(res, { done: true });
            res.end();
            return;
          }
          if (!normalized.retryable) {
            while (models[providerIndex + 1]?.name === provider.name) providerIndex++;
          }
          const delay = retryDelayFor(normalized, attempt, env);
          if (delay === null || attempt + 1 >= maxAttempts
            || !retryFitsBudget(delay, deadlineAt, env, models.slice(providerIndex + 1).some((candidate) => candidate.name !== provider.name))) break;
          clearTimeout(timeout);
          clearTimeout(firstTokenTimeout);
          try { await waitForRetry(delay, signal); } catch { break; }
        } finally {
          clearTimeout(timeout);
          clearTimeout(firstTokenTimeout);
          res.off("close", onClientClose);
        }
      }
    }

    if (!res.headersSent) {
      const failure = providerErrorResponse(errors);
      setRetryAfterHeader(res, errors.map((error) => error.retryAfterMs || 0).reduce((max, value) => Math.max(max, value), 0));
      res.status(failure.status).json({ error: failure.error });
    }
  });

  app.post("/api/code/execute", codeLimiter, async (req, res) => {
    try {
      const source = validatePythonFiles({ code: req.body?.code, files: req.body?.files, mainFile: req.body?.mainFile });
      const result = await pythonRunner(source);
      return res.json(result);
    } catch (error) {
      return res.status(error.status || 500).json({
        error: error.status === 503 ? error.message : error.message || "Python code could not be run.",
      });
    }
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error?.type === "entity.too.large") {
      const message = req.path === "/api/uploads"
        ? `Each file can be up to ${Math.floor(MAX_UPLOAD_FILE_BYTES / 1024 / 1024)} MB.`
        : "Request body is too large. Upload files through /api/uploads instead.";
      return res.status(413).json({ error: message });
    }
    if (error instanceof SyntaxError && "body" in error) return res.status(400).json({ error: "Request body must be valid JSON." });
    if (error.message?.includes("CORS")) return res.status(403).json({ error: "This website origin is not allowed by the backend." });
    console.error("Unhandled API error:", error.message);
    return res.status(500).json({ error: "The backend could not process that request." });
  });

  return app;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const app = createApp();
  const port = process.env.PORT || 3001;
  app.listen(port, () => {
    const providers = publicProviderList(getConfiguredProviders(process.env));
    console.log(`Nexora AI backend running on http://localhost:${port}; configured providers: ${providers.map((entry) => entry.provider).join(", ") || "none"}`);
  });
}
