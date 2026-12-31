function integer(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function usageTotals(usage = {}) {
  return {
    inputTokens: integer(usage.total_input_tokens ?? usage.prompt_tokens ?? usage.input_tokens),
    outputTokens: integer(usage.total_output_tokens ?? usage.completion_tokens ?? usage.output_tokens),
  };
}

export function createAiUsageMetrics({ now = () => Date.now() } = {}) {
  const startedAt = new Date(now()).toISOString();
  const totals = {
    requests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    rateLimitErrors: 0,
    inputTokens: 0,
    outputTokens: 0,
    responseTimeTotalMs: 0,
    responseTimeSamples: 0,
  };
  const providers = new Map();
  const active = new Map();
  function start(provider) { active.set(provider, (active.get(provider) || 0) + 1); }
  function finish(provider) { const count = (active.get(provider) || 1) - 1; if (count) active.set(provider, count); else active.delete(provider); }

  function record({ provider, model, status = "failed", httpStatus = 0, elapsedMs = 0, usage = null, kind = "chat" }) {
    if (!provider) return;
    const tokens = usageTotals(usage || {});
    const elapsed = Number.isFinite(elapsedMs) && elapsedMs >= 0 ? Math.round(elapsedMs) : 0;
    totals.requests += 1;
    if (status === "success") totals.successfulRequests += 1;
    else totals.failedRequests += 1;
    if (httpStatus === 429) totals.rateLimitErrors += 1;
    totals.inputTokens += tokens.inputTokens;
    totals.outputTokens += tokens.outputTokens;
    totals.responseTimeTotalMs += elapsed;
    totals.responseTimeSamples += 1;

    const prior = providers.get(provider) || {
      provider,
      model: model || null,
      requests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      rateLimitErrors: 0,
      inputTokens: 0,
      outputTokens: 0,
      responseTimeTotalMs: 0,
      responseTimeSamples: 0,
      health: "unknown",
      lastStatus: null,
      lastSeenAt: null,
    };
    prior.model = model || prior.model;
    prior.requests += 1;
    if (status === "success") {
      prior.successfulRequests += 1;
      prior.health = "healthy";
      prior.lastStatus = 200;
      prior.lastSuccessfulAt = new Date(now()).toISOString();
    } else {
      prior.failedRequests += 1;
      prior.lastStatus = Number(httpStatus) || null;
      prior.health = httpStatus === 429 ? "rate-limited" : httpStatus === 401 || httpStatus === 403 ? "key-or-access-error" : "unavailable";
    }
    if (httpStatus === 429) prior.rateLimitErrors += 1;
    prior.inputTokens += tokens.inputTokens;
    prior.outputTokens += tokens.outputTokens;
    prior.responseTimeTotalMs += elapsed;
    prior.responseTimeSamples += 1;
    prior.lastSeenAt = new Date(now()).toISOString();
    prior.lastKind = kind;
    providers.set(provider, prior);
  }

  function snapshot(configuredProviders = []) {
    const average = (total, samples) => samples ? Math.round(total / samples) : 0;
    const byProvider = new Map([...providers].map(([name, data]) => [name, {
      ...data,
      averageResponseTimeMs: average(data.responseTimeTotalMs, data.responseTimeSamples),
      responseTimeTotalMs: undefined,
      responseTimeSamples: undefined,
    }]));
    for (const provider of configuredProviders) {
      const current = byProvider.get(provider.provider);
      byProvider.set(provider.provider, {
        provider: provider.provider,
        model: current?.model || provider.model,
        configured: true,
        health: current?.health || "unknown",
        lastStatus: current?.lastStatus || null,
        requests: current?.requests || 0,
        successfulRequests: current?.successfulRequests || 0,
        failedRequests: current?.failedRequests || 0,
        rateLimitErrors: current?.rateLimitErrors || 0,
        inputTokens: current?.inputTokens || 0,
        outputTokens: current?.outputTokens || 0,
        averageResponseTimeMs: current?.averageResponseTimeMs || 0,
        lastSeenAt: current?.lastSeenAt || null,
        lastSuccessfulAt: current?.lastSuccessfulAt || null,
      });
    }
    return {
      scope: "since-backend-start",
      startedAt,
      generatedAt: new Date(now()).toISOString(),
      requests: totals.requests,
      successfulRequests: totals.successfulRequests,
      failedRequests: totals.failedRequests,
      rateLimitErrors: totals.rateLimitErrors,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      averageResponseTimeMs: average(totals.responseTimeTotalMs, totals.responseTimeSamples),
      providers: [...byProvider.values()],
      activeProviders: [...active.keys()],
      activeProvider: [...active.keys()].at(-1) || null,
      quotaStatus: "Check the provider dashboard; Gemini does not expose live project limits through the inference API.",
    };
  }

  return { record, snapshot, start, finish };
}
