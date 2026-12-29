/**
 * 画境 AI 画布 4.0 统一网页生图 Provider 接口定义（P3 / 4.0.0-beta.1）。
 *
 * 按 D1 已拍板决策：仅统一封装本地浏览器/网页生图通道，不接入任何第三方付费官方 API 或 API Key。
 */

const WEB_PROVIDER_IDS = Object.freeze([
  "chatopens",
  "chatopensWork",
  "gemini",
  "chatgpt"
]);

const WEB_PROVIDER_LABELS = Object.freeze({
  chatopens: "ChatOpens",
  chatopensWork: "ChatOpens 工作版",
  gemini: "Gemini 网页",
  chatgpt: "ChatGPT 网页"
});

const WEB_PROVIDER_VARIANTS = Object.freeze({
  chatopens: "web-tab",
  chatopensWork: "chatopens-work",
  gemini: "gemini-browser",
  chatgpt: "web-tab"
});

// 严格禁止自动切换备用通道的失败原因：防止“已提交但未确认”重复生图，或内容违规/参数错误盲目重发。
const FAILOVER_BLOCKED_REASONS = new Set([
  "submission_unconfirmed",
  "image_download_failed",
  "result_delivery_pending",
  "result_capture_failed",
  "content_policy",
  "policy_blocked",
  "safety_policy",
  "safety_violation",
  "invalid_prompt",
  "invalid_parameter",
  "invalid_aspect_ratio",
  "attachment_invalid",
  "invalid_scope",
  "cancelled",
  "aborted"
]);

// 确认发生于“生图提交之前”或属于通道级不可用时，允许按降级链切至备用网页通道。
const FAILOVER_ELIGIBLE_REASONS = new Set([
  "rate_limited",
  "too_many_requests",
  "http_429",
  "usage_limited",
  "quota_exhausted",
  "insufficient_balance",
  "login_required",
  "verification_required",
  "captcha",
  "manual_action_required",
  "selector_missing",
  "composer_not_ready",
  "network_error",
  "page_not_ready",
  "timeout",
  "tab_closed",
  "conversation_unavailable",
  "server_error",
  "http_5xx"
]);

// 这些通道级错误发生一次即刻触发该通道冷却，优先把后续任务路由至备用通道。
const IMMEDIATE_COOLDOWN_REASONS = new Set([
  "rate_limited",
  "too_many_requests",
  "http_429",
  "usage_limited",
  "quota_exhausted",
  "login_required",
  "verification_required"
]);

function normalizeWebProviderId(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return WEB_PROVIDER_IDS.includes(trimmed) ? trimmed : "";
}

function providerLabelFor(providerId) {
  return WEB_PROVIDER_LABELS[providerId] || String(providerId || "");
}

function providerVariantFor(providerId, explicitVariant = "") {
  if (typeof explicitVariant === "string" && explicitVariant.trim()) return explicitVariant.trim();
  return WEB_PROVIDER_VARIANTS[providerId] || "web-tab";
}

function normalizeFallbackChain(primaryProvider, fallbackProviders = []) {
  const primary = normalizeWebProviderId(primaryProvider);
  const seen = new Set(primary ? [primary] : []);
  const fallbacks = [];
  if (Array.isArray(fallbackProviders)) {
    for (const candidate of fallbackProviders) {
      const id = normalizeWebProviderId(candidate);
      if (id && !seen.has(id)) {
        seen.add(id);
        fallbacks.push(id);
      }
    }
  }
  return {
    primaryProvider: primary,
    fallbackProviders: fallbacks,
    chain: primary ? [primary, ...fallbacks] : [...fallbacks]
  };
}

function mapProviderFailure(reason, detailOrError, context = {}) {
  const policy = globalThis.__jsbFailureClassifierPolicy;
  const ctx = context && typeof context === "object" ? context : {};
  let classified;
  if (policy && typeof policy.classifyFailure === "function") {
    classified = policy.classifyFailure(reason, detailOrError, ctx);
  } else {
    const rawCode = String(reason || detailOrError?.reason || "unknown_error").trim().toLowerCase() || "unknown_error";
    classified = {
      reasonCode: rawCode,
      category: FAILOVER_BLOCKED_REASONS.has(rawCode) ? "manual_pause" : "auto_backoff",
      isRateLimit: rawCode === "rate_limited" || rawCode === "http_429" || rawCode === "too_many_requests",
      isResultRecovery: ["image_download_failed", "result_delivery_pending", "result_capture_failed"].includes(rawCode),
      summary: rawCode,
      action: ""
    };
  }

  const reasonCode = classified.reasonCode || "unknown_error";
  const isDispatchedGuard = ctx.standardChatOpensDispatched === true || ctx.submittedConfirmed === true;
  const isFailoverEligible = !isDispatchedGuard
    && !classified.isResultRecovery
    && !FAILOVER_BLOCKED_REASONS.has(reasonCode)
    && FAILOVER_ELIGIBLE_REASONS.has(reasonCode);

  return {
    ...classified,
    reasonCode,
    isFailoverEligible,
    triggersImmediateCooldown: IMMEDIATE_COOLDOWN_REASONS.has(reasonCode)
  };
}

function assertImageProviderContract(provider) {
  if (!provider || typeof provider !== "object") {
    throw new TypeError("ImageProvider 必须是对象。");
  }
  if (!normalizeWebProviderId(provider.id)) {
    throw new TypeError(`不支持的网页生图 Provider 标识：${String(provider.id)}`);
  }
  if (provider.transport !== "web") {
    throw new TypeError(`Provider ${provider.id} 必须声明 transport="web"（不接入付费 API）。`);
  }
  for (const method of ["capabilities", "resolveTargetUrl", "submit", "poll", "fetchResult", "cancel", "mapFailure"]) {
    if (typeof provider[method] !== "function") {
      throw new TypeError(`Provider ${provider.id} 缺少必需方法：${method}`);
    }
  }
  const caps = provider.capabilities();
  if (!caps || typeof caps !== "object" || caps.requiresApiKey !== false || caps.transport !== "web") {
    throw new TypeError(`Provider ${provider.id} 的 capabilities 必须声明 transport="web" 且 requiresApiKey=false。`);
  }
  return provider;
}

export {
  WEB_PROVIDER_IDS,
  WEB_PROVIDER_LABELS,
  WEB_PROVIDER_VARIANTS,
  FAILOVER_BLOCKED_REASONS,
  FAILOVER_ELIGIBLE_REASONS,
  IMMEDIATE_COOLDOWN_REASONS,
  normalizeWebProviderId,
  providerLabelFor,
  providerVariantFor,
  normalizeFallbackChain,
  mapProviderFailure,
  assertImageProviderContract
};
