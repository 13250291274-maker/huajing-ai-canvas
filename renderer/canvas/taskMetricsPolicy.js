(function installTaskMetricsPolicy(global) {
  "use strict";

  var STORAGE_KEY = "jsbTaskMetricsLog";
  var MAX_ENTRIES = 500;

  function sanitizeNumber(value, fallback) {
    var num = Number(value);
    return Number.isFinite(num) && num >= 0 ? num : fallback;
  }

  function normalizeEntry(entry) {
    if (!entry || typeof entry !== "object") return null;
    var status = entry.status === "completed" ? "completed" : "failed";
    return {
      taskKey: typeof entry.taskKey === "string" ? entry.taskKey : "",
      projectId: typeof entry.projectId === "string" ? entry.projectId : "",
      taskId: typeof entry.taskId === "string" ? entry.taskId : "",
      runId: typeof entry.runId === "string" ? entry.runId : "",
      provider: typeof entry.provider === "string" ? entry.provider : "",
      status: status,
      errorCategory: status === "completed" ? null : (typeof entry.errorCategory === "string" ? entry.errorCategory : "other"),
      reason: status === "completed" ? null : (typeof entry.reason === "string" ? entry.reason : null),
      durationMs: Math.round(sanitizeNumber(entry.durationMs, 0)),
      retryCount: Math.floor(sanitizeNumber(entry.retryCount, 0)),
      autoRecovered: status === "completed" && Boolean(entry.autoRecovered),
      finishedAt: Math.round(sanitizeNumber(entry.finishedAt, Date.now()))
    };
  }

  function appendMetricEntry(log, entry, maxEntries) {
    var limit = Number.isSafeInteger(maxEntries) && maxEntries > 0 ? maxEntries : MAX_ENTRIES;
    var list = Array.isArray(log) ? log.slice() : [];
    var normalized = normalizeEntry(entry);
    if (!normalized) return list.slice(-limit);
    list.push(normalized);
    if (list.length > limit) {
      list = list.slice(list.length - limit);
    }
    return list;
  }

  function summarizeTaskMetrics(log, options) {
    var opts = options && typeof options === "object" ? options : {};
    var projectId = typeof opts.projectId === "string" && opts.projectId ? opts.projectId : "";
    var recentLimit = Number.isSafeInteger(opts.limit) && opts.limit > 0 ? opts.limit : 20;
    var items = (Array.isArray(log) ? log : [])
      .map(normalizeEntry)
      .filter(function (item) { return item && (!projectId || item.projectId === projectId); });

    var completed = 0;
    var failed = 0;
    var autoRecoveredCount = 0;
    var durationSum = 0;
    var durations = [];
    var byCategory = {
      auto_backoff: 0,
      manual_pause: 0,
      result_recovery_only: 0,
      other: 0
    };

    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      if (item.status === "completed") {
        completed += 1;
        if (item.autoRecovered) autoRecoveredCount += 1;
      } else {
        failed += 1;
        if (Object.prototype.hasOwnProperty.call(byCategory, item.errorCategory)) {
          byCategory[item.errorCategory] += 1;
        } else {
          byCategory.other += 1;
        }
      }
      if (item.durationMs > 0) {
        durationSum += item.durationMs;
        durations.push(item.durationMs);
      }
    }

    durations.sort(function (a, b) { return a - b; });
    var total = items.length;
    var p50DurationMs = durations.length
      ? durations[Math.floor((durations.length - 1) / 2)]
      : 0;
    var avgDurationMs = durations.length ? Math.round(durationSum / durations.length) : 0;
    var successRate = total > 0 ? Number((completed / total).toFixed(4)) : 0;
    var recoveryPool = failed + autoRecoveredCount;
    var autoRecoveryRate = recoveryPool > 0 ? Number((autoRecoveredCount / recoveryPool).toFixed(4)) : 0;

    return {
      total: total,
      completed: completed,
      failed: failed,
      successRate: successRate,
      autoRecoveredCount: autoRecoveredCount,
      autoRecoveryRate: autoRecoveryRate,
      avgDurationMs: avgDurationMs,
      p50DurationMs: p50DurationMs,
      byCategory: byCategory,
      recentRuns: items.slice(-recentLimit).reverse()
    };
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    MAX_ENTRIES: MAX_ENTRIES,
    normalizeEntry: normalizeEntry,
    appendMetricEntry: appendMetricEntry,
    summarizeTaskMetrics: summarizeTaskMetrics
  };

  global.__jsbTaskMetricsPolicy = api;
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
