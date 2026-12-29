/**
 * 网页生图 Provider 注册表、通道健康度追踪与主备降级路由器（P3 / 4.0.0-beta.1）。
 */

import {
  WEB_PROVIDER_IDS,
  assertImageProviderContract,
  mapProviderFailure,
  normalizeFallbackChain,
  normalizeWebProviderId,
  providerLabelFor,
  providerVariantFor
} from "./providerInterface.js";

const DEFAULT_FAILURE_THRESHOLD = 2;
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;

function createProviderRegistry(initialProviders = []) {
  const map = new Map();

  function register(provider) {
    assertImageProviderContract(provider);
    map.set(provider.id, provider);
    return provider;
  }

  for (const provider of initialProviders) {
    register(provider);
  }

  return Object.freeze({
    register,
    get(providerId) {
      const id = normalizeWebProviderId(providerId);
      return id ? (map.get(id) || null) : null;
    },
    has(providerId) {
      const id = normalizeWebProviderId(providerId);
      return Boolean(id && map.has(id));
    },
    list() {
      return [...map.values()];
    },
    listCapabilities() {
      return [...map.values()].map((p) => ({
        id: p.id,
        label: p.label,
        variant: p.variant,
        transport: p.transport,
        capabilities: p.capabilities()
      }));
    }
  });
}

function createProviderHealthTracker({
  providerIds = WEB_PROVIDER_IDS,
  failureThreshold = DEFAULT_FAILURE_THRESHOLD,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  now = () => Date.now()
} = {}) {
  const records = new Map();

  function ensureRecord(providerId) {
    const id = normalizeWebProviderId(providerId);
    if (!id) return null;
    if (!records.has(id)) {
      records.set(id, {
        id,
        label: providerLabelFor(id),
        variant: providerVariantFor(id),
        status: "healthy", // healthy | degraded | cooling
        consecutiveFailures: 0,
        totalSuccess: 0,
        totalFailure: 0,
        cooldownUntil: null,
        lastErrorReason: null,
        lastErrorAt: null,
        lastSuccessAt: null,
        totalDurationMs: 0,
        durationSamples: 0
      });
    }
    return records.get(id);
  }

  for (const id of providerIds) ensureRecord(id);

  function refreshStatus(rec) {
    if (!rec) return null;
    const current = now();
    if (rec.cooldownUntil && current >= rec.cooldownUntil) {
      rec.cooldownUntil = null;
      rec.consecutiveFailures = 0;
      rec.status = "healthy";
    }
    return rec;
  }

  function recordSuccess(providerId, durationMs = 0) {
    const rec = ensureRecord(providerId);
    if (!rec) return null;
    rec.consecutiveFailures = 0;
    rec.cooldownUntil = null;
    rec.status = "healthy";
    rec.totalSuccess += 1;
    rec.lastSuccessAt = now();
    const numericDuration = Number(durationMs);
    if (Number.isFinite(numericDuration) && numericDuration > 0) {
      rec.totalDurationMs += numericDuration;
      rec.durationSamples += 1;
    }
    return formatRecord(rec);
  }

  function recordFailure(providerId, reason, error, context = {}) {
    const rec = ensureRecord(providerId);
    if (!rec) return null;
    const classification = mapProviderFailure(reason, error, context);
    const ts = now();
    rec.totalFailure += 1;
    rec.lastErrorReason = classification.reasonCode;
    rec.lastErrorAt = ts;

    // 仅对通道级或瞬态故障计入健康降级；用户内容审核/参数错误/主动取消不拉黑通道。
    if (classification.isFailoverEligible || classification.triggersImmediateCooldown) {
      rec.consecutiveFailures += 1;
      if (classification.triggersImmediateCooldown || rec.consecutiveFailures >= failureThreshold) {
        rec.status = "cooling";
        rec.cooldownUntil = ts + cooldownMs;
      } else {
        rec.status = "degraded";
      }
    }
    return {
      record: formatRecord(rec),
      classification
    };
  }

  function isCooling(providerId) {
    const rec = refreshStatus(ensureRecord(providerId));
    if (!rec) return false;
    return rec.status === "cooling" && Number.isFinite(rec.cooldownUntil) && rec.cooldownUntil > now();
  }

  function reset(providerId = null) {
    if (providerId) {
      const rec = ensureRecord(providerId);
      if (!rec) return false;
      rec.consecutiveFailures = 0;
      rec.cooldownUntil = null;
      rec.status = "healthy";
      rec.lastErrorReason = null;
      return true;
    }
    for (const rec of records.values()) {
      rec.consecutiveFailures = 0;
      rec.cooldownUntil = null;
      rec.status = "healthy";
      rec.lastErrorReason = null;
    }
    return true;
  }

  function formatRecord(rec) {
    refreshStatus(rec);
    return {
      id: rec.id,
      label: rec.label,
      variant: rec.variant,
      status: rec.status,
      consecutiveFailures: rec.consecutiveFailures,
      totalSuccess: rec.totalSuccess,
      totalFailure: rec.totalFailure,
      cooldownUntil: rec.cooldownUntil,
      lastErrorReason: rec.lastErrorReason,
      lastErrorAt: rec.lastErrorAt,
      lastSuccessAt: rec.lastSuccessAt,
      avgDurationMs: rec.durationSamples > 0 ? Math.round(rec.totalDurationMs / rec.durationSamples) : null
    };
  }

  function getHealthSnapshot() {
    return [...records.values()].map(formatRecord);
  }

  return Object.freeze({
    recordSuccess,
    recordFailure,
    isCooling,
    reset,
    getHealthSnapshot
  });
}

function createProviderRouter({ registry, healthTracker } = {}) {
  if (!registry || typeof registry.get !== "function") {
    throw new TypeError("ProviderRouter 需要有效的 registry。");
  }
  const tracker = healthTracker || createProviderHealthTracker();

  function selectRoute({
    primaryProvider = "",
    fallbackProviders = [],
    attemptedProviders = [],
    preferredDefault = "chatopens"
  } = {}) {
    const normalized = normalizeFallbackChain(primaryProvider || preferredDefault, fallbackProviders);
    const attempted = new Set(Array.isArray(attemptedProviders) ? attemptedProviders : []);
    const candidates = normalized.chain.filter((id) => registry.has(id) && !attempted.has(id));
    if (candidates.length === 0) {
      return {
        providerId: null,
        provider: null,
        isFallback: false,
        skippedCooling: [],
        remainingFallbacks: []
      };
    }

    const skippedCooling = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const id = candidates[i];
      if (!tracker.isCooling(id)) {
        return {
          providerId: id,
          provider: registry.get(id),
          isFallback: id !== normalized.primaryProvider,
          skippedCooling,
          remainingFallbacks: candidates.slice(i + 1)
        };
      }
      skippedCooling.push(id);
    }

    // 全部候选均处于冷却期时，退回第一个未尝试候选避免彻底死锁。
    const fallbackId = candidates[0];
    return {
      providerId: fallbackId,
      provider: registry.get(fallbackId),
      isFallback: fallbackId !== normalized.primaryProvider,
      skippedCooling: [],
      remainingFallbacks: candidates.slice(1),
      allCandidatesCooling: true
    };
  }

  function resolveFailover({
    primaryProvider = "",
    fallbackProviders = [],
    failedProviderId,
    reason,
    error,
    context = {},
    attemptedProviders = []
  } = {}) {
    const failedId = normalizeWebProviderId(failedProviderId);
    const failure = tracker.recordFailure(failedId, reason, error, context);
    const classification = failure?.classification || mapProviderFailure(reason, error, context);
    const nextAttempted = [...new Set([...(Array.isArray(attemptedProviders) ? attemptedProviders : []), ...(failedId ? [failedId] : [])])];

    if (!classification.isFailoverEligible) {
      return {
        shouldFailover: false,
        classification,
        nextProviderId: null,
        nextProvider: null,
        attemptedProviders: nextAttempted
      };
    }

    const route = selectRoute({
      primaryProvider,
      fallbackProviders,
      attemptedProviders: nextAttempted,
      preferredDefault: primaryProvider || failedId || "chatopens"
    });

    return {
      shouldFailover: Boolean(route.providerId),
      classification,
      nextProviderId: route.providerId,
      nextProvider: route.provider,
      skippedCooling: route.skippedCooling,
      attemptedProviders: nextAttempted
    };
  }

  async function executeWithFailover(taskContext, {
    primaryProvider = "chatopens",
    fallbackProviders = [],
    idempotencyKey = "",
    onSwitch = () => {}
  } = {}) {
    const attempted = [];
    const attempts = [];
    const initialRoute = selectRoute({ primaryProvider, fallbackProviders, attemptedProviders: attempted });
    let currentId = initialRoute.providerId;
    let currentProvider = initialRoute.provider;
    let isFallback = initialRoute.isFallback;

    while (currentId && currentProvider) {
      const attemptKey = idempotencyKey ? `${idempotencyKey}:${currentId}` : undefined;
      const startedAt = Date.now();
      let handle = null;
      try {
        handle = await currentProvider.submit(taskContext, { idempotencyKey: attemptKey });
        const result = await currentProvider.fetchResult(handle);
        const durationMs = Math.max(0, Date.now() - startedAt);
        tracker.recordSuccess(currentId, durationMs);
        attempts.push({ providerId: currentId, status: "succeeded", durationMs, isFallback });
        return {
          ok: true,
          providerId: currentId,
          providerVariant: currentProvider.variant,
          durationMs,
          isFallback,
          attempts,
          result
        };
      } catch (error) {
        const durationMs = Math.max(0, Date.now() - startedAt);
        const reason = error?.reason || error?.code || "unknown_error";
        const decision = resolveFailover({
          primaryProvider,
          fallbackProviders,
          failedProviderId: currentId,
          reason,
          error,
          context: { submittedConfirmed: Boolean(handle?.submitted && error?.afterConfirmedSubmit) },
          attemptedProviders: attempted
        });
        attempted.push(currentId);
        attempts.push({
          providerId: currentId,
          status: "failed",
          durationMs,
          reasonCode: decision.classification.reasonCode,
          isFailoverEligible: decision.classification.isFailoverEligible
        });

        if (!decision.shouldFailover || !decision.nextProviderId) {
          const finalError = error instanceof Error ? error : new Error(String(error || reason));
          finalError.providerId = currentId;
          finalError.classification = decision.classification;
          finalError.attempts = attempts;
          throw finalError;
        }

        onSwitch({
          fromProviderId: currentId,
          toProviderId: decision.nextProviderId,
          reasonCode: decision.classification.reasonCode
        });
        currentId = decision.nextProviderId;
        currentProvider = decision.nextProvider;
        isFallback = true;
      }
    }

    throw new Error("没有可用的网页生图 Provider。");
  }

  return Object.freeze({
    registry,
    healthTracker: tracker,
    selectRoute,
    resolveFailover,
    executeWithFailover
  });
}

export {
  DEFAULT_FAILURE_THRESHOLD,
  DEFAULT_COOLDOWN_MS,
  createProviderRegistry,
  createProviderHealthTracker,
  createProviderRouter
};
