(() => {
  "use strict";

  const MAX_CONCURRENCY = 8;

  function statusGroup(status) {
    const value = String(status || "").toLowerCase();
    if (["queued", "waiting", "waiting_page", "uploading"].includes(value)) return "queued";
    if (["running", "sending", "generating"].includes(value)) return "running";
    if (value === "failed") return "failed";
    if (value === "completed") return "completed";
    return null;
  }

  function nonNegativeNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
  }

  function normalizeKeys(value) {
    return Array.isArray(value) ? [...new Set(value.filter((item) => typeof item === "string" && item))] : [];
  }

  function isTaskKey(value) {
    if (typeof value !== "string" || !value) return false;
    try {
      const scope = JSON.parse(value);
      return Array.isArray(scope) && scope.length === 2 && scope.every((part) => typeof part === "string");
    } catch {
      return false;
    }
  }

  function normalizeSnapshot(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const cooldown = Number(source.fleet?.cooldownUntil);
    return {
      waiting: normalizeKeys(source.waiting),
      running: normalizeKeys(source.running),
      failed: normalizeKeys(source.failed),
      retrying: normalizeKeys(source.retrying),
      completedCount: nonNegativeNumber(source.completedCount),
      failedCount: nonNegativeNumber(source.failedCount),
      paused: source.paused === true,
      cooldownUntil: Number.isFinite(cooldown) && cooldown > Date.now() ? cooldown : null,
      maxConcurrency: Math.min(MAX_CONCURRENCY, Math.max(1, Math.round(nonNegativeNumber(source.maxConcurrency, 3)))),
      etaMs: source.etaMs === 0 ? 0 : nonNegativeNumber(source.etaMs, null),
      updatedAt: nonNegativeNumber(source.updatedAt, null)
    };
  }

  function countStatuses(statuses) {
    const counts = { queued: 0, running: 0, failed: 0, completed: 0 };
    for (const status of Array.isArray(statuses) ? statuses : []) {
      const group = statusGroup(status);
      if (group) counts[group] += 1;
    }
    return counts;
  }

  function deriveStats(rawSnapshot, statuses) {
    const snapshot = normalizeSnapshot(rawSnapshot);
    const canvas = countStatuses(statuses);
    // A global queue and a current-project canvas are different scopes.
    const hasSnapshot = rawSnapshot && typeof rawSnapshot === "object";
    const queued = hasSnapshot ? snapshot.waiting.length : canvas.queued;
    const running = hasSnapshot ? snapshot.running.length : canvas.running;
    const failed = hasSnapshot ? Math.max(snapshot.failed.length, snapshot.failedCount) : canvas.failed;
    const completed = hasSnapshot ? snapshot.completedCount : canvas.completed;
    return {
      total: queued + running + completed + failed,
      queued,
      running,
      completed,
      failed,
      paused: snapshot.paused,
      cooldownUntil: snapshot.cooldownUntil,
      maxConcurrency: snapshot.maxConcurrency,
      etaMs: snapshot.etaMs,
      updatedAt: snapshot.updatedAt
    };
  }

  function formatEta(value) {
    if (value === null || value === undefined || value === "") return "暂无估算";
    const etaMs = Number(value);
    if (!Number.isFinite(etaMs) || etaMs < 0) return "暂无估算";
    if (etaMs === 0) return "即将完成";
    const minutes = Math.max(1, Math.round(etaMs / 60000));
    if (minutes < 60) return `约 ${minutes} 分钟`;
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    return remainder ? `约 ${hours} 小时 ${remainder} 分钟` : `约 ${hours} 小时`;
  }

  function actionAvailability(stats, targets = {}) {
    return {
      batchRun: Boolean(targets.batchRun),
      retry: Boolean(targets.retry) && Number(stats?.failed) > 0,
      export: Boolean(targets.export) && Number(stats?.completed) > 0
    };
  }

  function confirmBulkAction(message, count, confirmFn = globalThis.confirm) {
    if (!(Number(count) > 0) || typeof confirmFn !== "function") return false;
    return confirmFn(message) === true;
  }

  function queueControlTargets(rawSnapshot) {
    const snapshot = normalizeSnapshot(rawSnapshot);
    const retrying = new Set(snapshot.retrying);
    return {
      activeKeys: [...new Set([...snapshot.waiting, ...snapshot.running, ...snapshot.retrying])],
      removableFailedKeys: snapshot.failed.filter((taskKey) => isTaskKey(taskKey) && !retrying.has(taskKey))
    };
  }

  const api = { statusGroup, normalizeSnapshot, deriveStats, formatEta, actionAvailability, isTaskKey, queueControlTargets, confirmBulkAction };
  globalThis.__jsbProductivityCockpitPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})();
