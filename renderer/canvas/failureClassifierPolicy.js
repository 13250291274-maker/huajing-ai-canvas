(function installFailureClassifierPolicy(global) {
  "use strict";

  var CATEGORIES = {
    AUTO_BACKOFF: "auto_backoff",
    MANUAL_PAUSE: "manual_pause",
    RESULT_RECOVERY_ONLY: "result_recovery_only"
  };

  var MAX_RETRIES = 3;
  var TRANSIENT_DELAYS_MS = [5000, 15000, 45000];
  var RATE_LIMIT_DELAYS_MS = [20000, 60000, 120000];

  var RESULT_RECOVERY_REASONS = new Set([
    "image_download_failed",
    "result_delivery_pending",
    "result_capture_failed"
  ]);

  var MANUAL_PAUSE_REASONS = new Set([
    "submission_unconfirmed",
    "login_required",
    "verification_required",
    "captcha",
    "manual_action_required",
    "usage_limited",
    "quota_exhausted",
    "insufficient_balance",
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

  var RATE_LIMIT_REASONS = new Set([
    "rate_limited",
    "too_many_requests",
    "http_429"
  ]);

  var TRANSIENT_REASONS = new Set([
    "conversation_unavailable",
    "selector_missing",
    "composer_not_ready",
    "network_error",
    "page_not_ready",
    "timeout",
    "tab_closed",
    "server_error",
    "http_5xx"
  ]);

  function extractDetailText(detailOrError) {
    if (typeof detailOrError === "string") return detailOrError;
    if (detailOrError && typeof detailOrError === "object") {
      return [detailOrError.reason, detailOrError.detail, detailOrError.message, detailOrError.error]
        .filter(function (part) { return typeof part === "string" && part; })
        .join(" ");
    }
    return "";
  }

  function normalizeReason(reason, detailOrError) {
    var raw = String(reason || (detailOrError && detailOrError.reason) || "").trim().toLowerCase();
    var text = (raw + " " + extractDetailText(detailOrError).toLowerCase()).trim();

    if (raw === "submission_unconfirmed" || /submission_unconfirmed/.test(text)) return "submission_unconfirmed";
    if (RESULT_RECOVERY_REASONS.has(raw)) return raw;
    if (/login|signin|sign_in|unauthorized|node_list|未登录|需要登录/.test(text)) return "login_required";
    if (/captcha|verification_required|human.?verify|人机验证/.test(text)) return "verification_required";
    if (/usage_limited|quota|credit|balance|insufficient|额度耗尽|余额不足/.test(text)) return "usage_limited";
    if (/content.?policy|safety.?policy|policy.?blocked|safety.?violation|nsfw|审核|违规/.test(text)) return "content_policy";
    if (/invalid_prompt|invalid_parameter|invalid_aspect_ratio|attachment_invalid|参数无效|提示词为空/.test(text)) {
      return MANUAL_PAUSE_REASONS.has(raw) ? raw : "invalid_parameter";
    }
    if (MANUAL_PAUSE_REASONS.has(raw)) return raw;
    if (RATE_LIMIT_REASONS.has(raw) || /\b429\b|rate.?limit|too.?many.?requests|限流|频繁/.test(text)) return "rate_limited";
    if (TRANSIENT_REASONS.has(raw)) return raw;
    if (/tab.?closed|missing.?tab|window.?closed/.test(text)) return "tab_closed";
    if (/conversation.?unavailable|url.?mismatch|conversation.?mismatch/.test(text)) return "conversation_unavailable";
    if (/composer.?not.?ready|editor.?not.?ready/.test(text)) return "composer_not_ready";
    if (/selector|textarea|input.?not.?found/.test(text)) return "selector_missing";
    if (/page.?not.?ready|not ready/.test(text)) return "page_not_ready";
    if (/timeout|timed.?out|超时/.test(text)) return "timeout";
    if (/network|fetch|offline|econn|etimedout|err_connection|502|503|504/.test(text)) return "network_error";
    return raw || "unknown_error";
  }

  function metadataFor(reasonCode, category, isRateLimit) {
    if (reasonCode === "submission_unconfirmed") {
      return {
        summary: "任务提交状态未确认，已停止自动重发",
        action: "请先核对网页对话是否已生成，再手动决定是否恢复结果或重试"
      };
    }
    if (category === CATEGORIES.RESULT_RECOVERY_ONLY) {
      return {
        summary: "生图已提交，图片回传/下载中断",
        action: "点「重试」仅恢复原结果监听，不会重新生图"
      };
    }
    if (reasonCode === "usage_limited") {
      return {
        summary: "账户额度已耗尽或受限",
        action: "请切换可用账号或等待额度恢复后再手动重试"
      };
    }
    if (reasonCode === "login_required") {
      return {
        summary: "网页需要重新登录",
        action: "先在对应 AI 网页完成登录，再点「重试」"
      };
    }
    if (reasonCode === "verification_required") {
      return {
        summary: "触发人机或安全验证",
        action: "请先在网页端完成验证，再手动重试"
      };
    }
    if (reasonCode === "content_policy") {
      return {
        summary: "提示词或参考图触发内容安全审核",
        action: "请调整提示词或参考图后再重新提交"
      };
    }
    if (reasonCode === "invalid_prompt" || reasonCode === "invalid_parameter" || reasonCode === "invalid_aspect_ratio" || reasonCode === "attachment_invalid") {
      return {
        summary: "任务参数或附件格式不合法",
        action: "请检查提示词、比例或参考图后手动重试"
      };
    }
    if (isRateLimit) {
      return {
        summary: "触发网站频率限制（HTTP 429）",
        action: "系统已自动降级并发并按退避等待冷却后重试"
      };
    }
    if (category === CATEGORIES.AUTO_BACKOFF) {
      return {
        summary: "网络或网页状态瞬态异常",
        action: "系统将自动退避重试，也可稍后手动重试"
      };
    }
    return {
      summary: "未知或不可自动重试错误",
      action: "为防止浪费额度已暂停自动重试，请排查后手动操作"
    };
  }

  function classifyFailure(reason, detailOrError, context) {
    var ctx = context && typeof context === "object" ? context : {};
    var reasonCode = normalizeReason(reason, detailOrError);
    var dispatchedGuard = ctx.standardChatOpensDispatched === true;

    var category = CATEGORIES.MANUAL_PAUSE;
    var isRateLimit = false;
    var isResultRecovery = false;

    if (dispatchedGuard || reasonCode === "submission_unconfirmed") {
      category = CATEGORIES.MANUAL_PAUSE;
    } else if (RESULT_RECOVERY_REASONS.has(reasonCode)) {
      category = CATEGORIES.RESULT_RECOVERY_ONLY;
      isResultRecovery = true;
    } else if (RATE_LIMIT_REASONS.has(reasonCode) || reasonCode === "rate_limited") {
      category = CATEGORIES.AUTO_BACKOFF;
      isRateLimit = true;
    } else if (TRANSIENT_REASONS.has(reasonCode)) {
      category = CATEGORIES.AUTO_BACKOFF;
    } else {
      category = CATEGORIES.MANUAL_PAUSE;
    }

    var retryCount = Number.isInteger(ctx.retryCount) ? ctx.retryCount : 0;
    var shouldAutoRetry = category === CATEGORIES.AUTO_BACKOFF
      && !dispatchedGuard
      && retryCount >= 0
      && retryCount < MAX_RETRIES;

    var legacyClass = category === CATEGORIES.AUTO_BACKOFF
      ? "recoverable"
      : (MANUAL_PAUSE_REASONS.has(reasonCode) || category === CATEGORIES.MANUAL_PAUSE ? "manual" : "permanent");

    var meta = metadataFor(reasonCode, category, isRateLimit);

    return {
      category: category,
      legacyClass: legacyClass,
      reasonCode: reasonCode,
      severity: category === CATEGORIES.MANUAL_PAUSE ? "danger" : "warning",
      shouldAutoRetry: shouldAutoRetry,
      autoRetryBlocked: category !== CATEGORIES.AUTO_BACKOFF || dispatchedGuard,
      isRateLimit: isRateLimit,
      isResultRecovery: isResultRecovery,
      summary: meta.summary,
      action: meta.action
    };
  }

  function computeBackoffDelayMs(options) {
    var opts = options && typeof options === "object" ? options : {};
    var info = classifyFailure(opts.reason, opts.detail, opts);
    if (info.category !== CATEGORIES.AUTO_BACKOFF) return null;
    var retryCount = Number.isInteger(opts.retryCount) && opts.retryCount >= 0 ? opts.retryCount : 0;
    if (retryCount >= MAX_RETRIES) return null;

    var schedule = info.isRateLimit ? RATE_LIMIT_DELAYS_MS : TRANSIENT_DELAYS_MS;
    var baseDelay = schedule[Math.min(retryCount, schedule.length - 1)];
    var randomFn = typeof opts.random === "function" ? opts.random : Math.random;
    var jitter = Number.isFinite(opts.jitterMs)
      ? Math.max(0, Math.round(opts.jitterMs))
      : Math.round(randomFn() * Math.min(3000, baseDelay * 0.2));
    var delayMs = baseDelay + jitter;

    var now = Number.isFinite(opts.now) ? opts.now : Date.now();
    var cooldownUntil = Number(opts.cooldownUntil);
    if (info.isRateLimit && Number.isFinite(cooldownUntil) && cooldownUntil > now) {
      delayMs = Math.max(delayMs, (cooldownUntil - now) + jitter);
    }
    return delayMs;
  }

  function computeDegradedConcurrency(effectiveConcurrency, isRateLimit) {
    var current = Number.isFinite(Number(effectiveConcurrency)) && Number(effectiveConcurrency) >= 1
      ? Math.floor(Number(effectiveConcurrency))
      : 1;
    if (isRateLimit) return 1;
    return current;
  }

  var api = {
    CATEGORIES: CATEGORIES,
    MAX_RETRIES: MAX_RETRIES,
    TRANSIENT_DELAYS_MS: TRANSIENT_DELAYS_MS.slice(),
    RATE_LIMIT_DELAYS_MS: RATE_LIMIT_DELAYS_MS.slice(),
    RESULT_RECOVERY_REASONS: Array.from(RESULT_RECOVERY_REASONS),
    MANUAL_PAUSE_REASONS: Array.from(MANUAL_PAUSE_REASONS),
    normalizeReason: normalizeReason,
    classifyFailure: classifyFailure,
    computeBackoffDelayMs: computeBackoffDelayMs,
    computeDegradedConcurrency: computeDegradedConcurrency
  };

  global.__jsbFailureClassifierPolicy = api;
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
