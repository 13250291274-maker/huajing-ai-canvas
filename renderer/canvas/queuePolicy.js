(function installQueuePolicy(global) {
  "use strict";

  const RETRYABLE_REASONS = new Set([
    "conversation_unavailable",
    "selector_missing",
    "composer_not_ready",
    "network_error",
    "page_not_ready",
    "timeout",
    "tab_closed",
    "rate_limited",
    "too_many_requests",
    "http_429",
    "server_error",
    "http_5xx"
  ]);
  const MAX_RETRIES = 3;
  const RETRY_DELAYS_MS = [5_000, 15_000, 45_000];

  function classifier() {
    return global.__jsbFailureClassifierPolicy || null;
  }

  function buildRetryAlarmName(taskKey) {
    return `jsb-task-retry:${encodeURIComponent(String(taskKey || ""))}`;
  }

  function parseRetryAlarmName(alarmName) {
    const prefix = "jsb-task-retry:";
    if (typeof alarmName !== "string" || !alarmName.startsWith(prefix)) return null;
    try {
      const taskKey = decodeURIComponent(alarmName.slice(prefix.length));
      return taskKey || null;
    } catch {
      return null;
    }
  }

  function shouldAutoRetry(reason, retryCount, context = {}) {
    if (!Number.isInteger(retryCount) || retryCount < 0 || retryCount >= MAX_RETRIES) return false;
    const cls = classifier();
    if (cls && typeof cls.classifyFailure === "function") {
      return cls.classifyFailure(reason, context?.detail, { ...context, retryCount }).shouldAutoRetry;
    }
    return RETRYABLE_REASONS.has(String(reason || ""));
  }

  function createRetryPlan({
    taskKey,
    projectId,
    taskId,
    rootRunId = "",
    reason = "network_error",
    detail = "",
    retryCount,
    now = Date.now(),
    cooldownUntil = null,
    jitterMs = undefined,
    random = undefined,
    standardChatOpensDispatched = false,
    createId
  }) {
    if (typeof taskKey !== "string" || !taskKey || typeof projectId !== "string" || !projectId
      || typeof taskId !== "string" || !taskId || !shouldAutoRetry(reason, retryCount, { detail, standardChatOpensDispatched })
      || !Number.isFinite(now) || typeof createId !== "function") {
      return null;
    }
    const nextRetryCount = retryCount + 1;
    const runId = rootRunId
      ? `${rootRunId}:retry:${nextRetryCount}:${createId()}`
      : `retry:${createId()}`;
    const cls = classifier();
    let delayMs = RETRY_DELAYS_MS[retryCount];
    let errorCategory = "auto_backoff";
    let isRateLimit = false;
    if (cls && typeof cls.computeBackoffDelayMs === "function") {
      const info = cls.classifyFailure(reason, detail, { retryCount, standardChatOpensDispatched });
      errorCategory = info.category;
      isRateLimit = info.isRateLimit;
      const computed = cls.computeBackoffDelayMs({
        reason,
        detail,
        retryCount,
        now,
        cooldownUntil,
        jitterMs,
        random,
        standardChatOpensDispatched
      });
      if (Number.isFinite(computed)) delayMs = computed;
    }
    return {
      taskKey,
      projectId,
      taskId,
      rootRunId: String(rootRunId || ""),
      retryCount: nextRetryCount,
      retryAt: now + delayMs,
      runId,
      errorCategory,
      isRateLimit,
      pending: true
    };
  }

  function filterRetryableFailedKeys(failedEntries, { includeManual = false } = {}) {
    const entries = Array.isArray(failedEntries)
      ? failedEntries
      : (failedEntries && typeof failedEntries === "object" ? Object.entries(failedEntries) : []);
    const cls = classifier();
    const retryableKeys = [];
    const skippedManualKeys = [];
    for (const entry of entries) {
      const key = Array.isArray(entry) ? entry[0] : entry?.key;
      const reason = Array.isArray(entry) ? entry[1] : entry?.reason;
      if (!isTaskKey(key)) continue;
      if (includeManual) {
        retryableKeys.push(key);
        continue;
      }
      const info = cls?.classifyFailure?.(reason, entry?.detail);
      const isManual = info ? info.category === "manual_pause" : !RETRYABLE_REASONS.has(String(reason || ""));
      if (isManual) skippedManualKeys.push(key);
      else retryableKeys.push(key);
    }
    return { retryableKeys, skippedManualKeys };
  }

  // v1.8.6.1：队列派发推进 —— 按「当前有效并发」把 waiting 头部任务移入 running。
  // limit 非法（NaN/0/负数）时回落到 1，保证队列不会因配置异常而停摆或越界。
  // 这里是并发是否真正生效的唯一判定点，抽成纯函数以便直接单测。
  function advanceQueue(queue, limit) {
    const source = queue && typeof queue === "object" ? queue : {};
    const waiting = Array.isArray(source.waiting) ? source.waiting : [];
    const running = Array.isArray(source.running) ? source.running : [];
    const numeric = Number(limit);
    const effective = Number.isFinite(numeric) && numeric >= 1 ? Math.floor(numeric) : 1;
    const slots = Math.max(0, effective - running.length);
    // [FIX] 补齐 completed / failed：调用方 complete() 用 `[...queue.completed, taskId]`，
    // 快照若缺少这两项会直接抛 TypeError，整条调度链随之中断。
    return {
      ...source,
      completed: Array.isArray(source.completed) ? source.completed : [],
      failed: source.failed && typeof source.failed === "object" ? source.failed : {},
      running: slots > 0 ? [...running, ...waiting.slice(0, slots)] : [...running],
      waiting: waiting.slice(slots)
    };
  }

  function isMapLike(value) {
    return Boolean(value && typeof value.get === "function" && typeof value.set === "function" && typeof value.entries === "function");
  }

  function isTaskKey(value) {
    if (typeof value !== "string" || !value) return false;
    try {
      const scope = JSON.parse(value);
      return Array.isArray(scope)
        && scope.length === 2
        && scope.every((part) => typeof part === "string");
    } catch {
      return false;
    }
  }

  function isPendingRetry(retryStates, taskKey) {
    if (isMapLike(retryStates)) return retryStates.get(taskKey)?.pending === true;
    return retryStates && typeof retryStates === "object" && retryStates[taskKey]?.pending === true;
  }

  function activeTaskKeys(queue, retryStates) {
    const source = queue && typeof queue === "object" ? queue : {};
    const keys = [
      ...(Array.isArray(source.waiting) ? source.waiting : []),
      ...(Array.isArray(source.running) ? source.running : []),
      ...((isMapLike(retryStates) ? [...retryStates.entries()] : Object.entries(retryStates || {}))
        .filter(([, state]) => state?.pending === true)
        .map(([taskKey]) => taskKey))
    ];
    return [...new Set(keys.filter((taskKey) => typeof taskKey === "string" && taskKey))];
  }

  function removableFailedTaskKeys(queue, retryStates) {
    const failed = queue?.failed && typeof queue.failed === "object" ? queue.failed : {};
    return Object.keys(failed).filter((taskKey) => isTaskKey(taskKey) && !isPendingRetry(retryStates, taskKey));
  }

  function cloneRetryStates(retryStates) {
    return isMapLike(retryStates) ? new Map(retryStates) : { ...(retryStates || {}) };
  }

  function removeFailedTask(queue, retryStates, taskKey) {
    const source = queue && typeof queue === "object" ? queue : {};
    if (!isTaskKey(taskKey) || !Object.prototype.hasOwnProperty.call(source.failed || {}, taskKey)
      || isPendingRetry(retryStates, taskKey)) {
      return { queue: source, retryStates, removed: 0 };
    }
    const failed = { ...(source.failed || {}) };
    delete failed[taskKey];
    const nextRetryStates = cloneRetryStates(retryStates);
    if (isMapLike(nextRetryStates)) nextRetryStates.delete(taskKey);
    else delete nextRetryStates[taskKey];
    return { queue: { ...source, failed }, retryStates: nextRetryStates, removed: 1 };
  }

  function clearFailedTasks(queue, retryStates) {
    const source = queue && typeof queue === "object" ? queue : {};
    const removable = new Set(removableFailedTaskKeys(source, retryStates));
    if (!removable.size) return { queue: source, retryStates, removed: 0 };
    const failed = Object.fromEntries(Object.entries(source.failed || {}).filter(([taskKey]) => !removable.has(taskKey)));
    const nextRetryStates = cloneRetryStates(retryStates);
    if (isMapLike(nextRetryStates)) {
      for (const taskKey of removable) nextRetryStates.delete(taskKey);
    } else {
      for (const taskKey of removable) delete nextRetryStates[taskKey];
    }
    return { queue: { ...source, failed }, retryStates: nextRetryStates, removed: removable.size };
  }

  global.__jsbQueuePolicy = {
    MAX_RETRIES,
    RETRY_DELAYS_MS: RETRY_DELAYS_MS.slice(),
    buildRetryAlarmName,
    parseRetryAlarmName,
    shouldAutoRetry,
    createRetryPlan,
    filterRetryableFailedKeys,
    advanceQueue,
    activeTaskKeys,
    isTaskKey,
    removableFailedTaskKeys,
    removeFailedTask,
    clearFailedTasks
  };
  if (typeof module === "object" && module.exports) module.exports = global.__jsbQueuePolicy;
})(typeof globalThis !== "undefined" ? globalThis : this);
