import { taskMetricsPolicy } from "../runtime/policies.js";
import { retryStates } from "./taskScheduler.js";

const RESULT_RECOVERY_REASONS = new Set(["image_download_failed", "result_delivery_pending", "result_capture_failed", "submission_unconfirmed"]);
const AUTO_RECOVERABLE_FAIL_REASONS = new Set([
  "conversation_unavailable",
  "selector_missing",
  "composer_not_ready",
  "work_mode_unverified",
  "network_error",
  "page_not_ready",
  "timeout",
  "tab_closed"
]);
const MANUAL_FAIL_REASONS = new Set([
  "login_required",
  "verification_required",
  "content_policy",
  "policy_blocked",
  "safety_policy",
  "safety_violation",
  "manual_action_required",
  "usage_limited",
  "submission_unconfirmed"
]);
const RECOVERABLE_FAIL_REASONS = AUTO_RECOVERABLE_FAIL_REASONS;
function deriveTaskErrorReason(error, fallbackReason = "unknown_error") {
  if (typeof error === "string" && error) return error;
  if (error && typeof error.reason === "string" && error.reason) return error.reason;
  const clsPolicy = globalThis.__jsbFailureClassifierPolicy;
  if (clsPolicy?.normalizeReason) {
    const normalized = clsPolicy.normalizeReason("", error);
    if (normalized && normalized !== "unknown_error") return normalized;
  }
  const text = String(error?.message || error || "").toLowerCase();
  if (/login|sign\s*in|登录|登入/.test(text)) return "login_required";
  if (/captcha|verification|content policy|safety policy|policy blocked/.test(text)) return "manual_action_required";
  if (/fetch|network|connection|offline|disconnected|service unavailable/.test(text)) return "network_error";
  if (/not ready|loading|page unavailable|page not ready/.test(text)) return "page_not_ready";
  if (/selector|composer|input box|send button/.test(text)) return "selector_missing";
  return fallbackReason;
}
function classifyTaskError(reason, error) {
  const clsPolicy = globalThis.__jsbFailureClassifierPolicy;
  if (clsPolicy?.classifyFailure) {
    return clsPolicy.classifyFailure(reason, error).legacyClass;
  }
  const normalized = String(reason || error?.reason || "").toLowerCase().trim();
  const text = `${normalized} ${String(error?.message || "").toLowerCase()}`;
  if (MANUAL_FAIL_REASONS.has(normalized) || /usage_limited|rate.?limit|login_required|verification_required|captcha|content.?policy|safety.?policy|policy.?blocked|policy.?violation/.test(text)) return "manual";
  if (AUTO_RECOVERABLE_FAIL_REASONS.has(normalized) || /selector_missing|composer_not_ready|network_error|page_not_ready|conversation_unavailable|tab_closed|timeout/.test(text)) return "recoverable";
  return "permanent";
}
let taskMetricsLogCache = null;
async function ensureTaskMetricsLoaded() {
  if (Array.isArray(taskMetricsLogCache)) return taskMetricsLogCache;
  try {
    const stored = await chrome.storage.local.get(taskMetricsPolicy?.STORAGE_KEY || "jsbTaskMetricsLog");
    const list = stored?.[taskMetricsPolicy?.STORAGE_KEY || "jsbTaskMetricsLog"];
    taskMetricsLogCache = Array.isArray(list) ? list : [];
  } catch {
    taskMetricsLogCache = [];
  }
  return taskMetricsLogCache;
}
function recordTaskMetric(entry) {
  if (!taskMetricsPolicy?.appendMetricEntry) return;
  const current = Array.isArray(taskMetricsLogCache) ? taskMetricsLogCache : [];
  taskMetricsLogCache = taskMetricsPolicy.appendMetricEntry(current, entry);
  void chrome.storage.local.set({ [taskMetricsPolicy.STORAGE_KEY]: taskMetricsLogCache }).catch(() => {});
}
function countPendingRetries() {
  let count = 0;
  for (const state of retryStates.values()) {
    if (state?.pending === true) count += 1;
  }
  return count;
}
/** 任务派发时间戳，供队列看门狗判断是否已超出总时限。 */
const runningStartedAt = new Map();


export {
  RESULT_RECOVERY_REASONS,
  AUTO_RECOVERABLE_FAIL_REASONS,
  MANUAL_FAIL_REASONS,
  RECOVERABLE_FAIL_REASONS,
  deriveTaskErrorReason,
  classifyTaskError,
  ensureTaskMetricsLoaded,
  recordTaskMetric,
  countPendingRetries,
  runningStartedAt,
  taskMetricsLogCache
};
