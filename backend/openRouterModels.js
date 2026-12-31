// OpenRouter's free router and explicit free variants are the only supported choices.
const cache = new Map();
export async function verifyFreeModel(model, { fetchImpl = globalThis.fetch, signal } = {}) {
  if (model !== "openrouter/free" && !/^[a-z0-9][a-z0-9._/-]*:free$/i.test(model)) return false;
  const cached = cache.get(model);
  if (cached && cached.expires > Date.now()) return cached.value;
  const timeout = AbortSignal.timeout(10000);
  const response = await fetchImpl("https://openrouter.ai/api/v1/models", { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error("OpenRouter model catalog is unavailable.");
  const payload = await response.json();
  const entry = payload.data?.find((item) => item.id === model);
  const pricing = entry?.pricing;
  const isZero = (value) => value !== undefined && value !== null && value !== "" && Number.isFinite(Number(value)) && Number(value) === 0;
  const expiresAt = entry?.expiration_date ? Date.parse(entry.expiration_date) : Infinity;
  const overridesFree = !Array.isArray(pricing?.overrides) || pricing.overrides.every((override) => ["prompt", "completion", "request", "image", "internal_reasoning", "input_cache_read", "input_cache_write"].every((key) => override[key] == null || isZero(override[key])));
  const value = Boolean(entry && (!entry?.expiration_date || (Number.isFinite(expiresAt) && expiresAt > Date.now())) && overridesFree && (!entry.endpoints || entry.endpoints.includes("/api/v1/chat/completions")) && pricing && isZero(pricing.prompt) && isZero(pricing.completion)
    && ["request", "image", "internal_reasoning", "input_cache_read", "input_cache_write"].every((key) => pricing[key] == null || isZero(pricing[key])));
  cache.set(model, { value, expires: Date.now() + 300000 });
  return value;
}
