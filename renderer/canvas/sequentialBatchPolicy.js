(function (root) {
  "use strict";

  function uniqueTaskIds(taskIds) {
    if (!Array.isArray(taskIds) || taskIds.length === 0) return null;
    const normalized = taskIds.filter((taskId) => typeof taskId === "string" && taskId.trim());
    if (normalized.length !== taskIds.length || new Set(normalized).size !== normalized.length) return null;
    return normalized;
  }

  function createBatch({ batchId, projectId, taskIds, now = Date.now() } = {}) {
    const ids = uniqueTaskIds(taskIds);
    if (typeof batchId !== "string" || !batchId || typeof projectId !== "string" || !projectId || !ids) return null;
    const timestamp = Number.isFinite(now) ? now : Date.now();
    return {
      batchId,
      projectId,
      taskIds: [...ids],
      currentIndex: 0,
      completedTaskIds: [],
      failedTaskIds: [],
      status: "running",
      createdAt: timestamp,
      updatedAt: timestamp
    };
  }

  function currentTaskId(batch) {
    if (!batch || batch.status !== "running") return null;
    return batch.taskIds?.[batch.currentIndex] ?? null;
  }

  function progress(batch) {
    return {
      completed: Array.isArray(batch?.completedTaskIds) ? batch.completedTaskIds.length : 0,
      failed: Array.isArray(batch?.failedTaskIds) ? batch.failedTaskIds.length : 0,
      total: Array.isArray(batch?.taskIds) ? batch.taskIds.length : 0,
      currentTaskId: currentTaskId(batch),
      status: batch?.status || "unknown"
    };
  }

  function advance(batch, { taskId, outcome, reason, now = Date.now() } = {}) {
    if (!batch || batch.status !== "running" || currentTaskId(batch) !== taskId) return null;
    const next = {
      ...batch,
      taskIds: [...batch.taskIds],
      completedTaskIds: [...(batch.completedTaskIds || [])],
      failedTaskIds: [...(batch.failedTaskIds || [])],
      updatedAt: Number.isFinite(now) ? now : Date.now()
    };
    if (outcome === "completed") next.completedTaskIds.push(taskId);
    else if (outcome === "failed") next.failedTaskIds.push(taskId);
    else return null;
    if (reason) next.lastFailureReason = String(reason);
    next.currentIndex += 1;
    if (next.currentIndex >= next.taskIds.length) next.status = "completed";
    return next;
  }

  root.__jsbSequentialBatchPolicy = { createBatch, currentTaskId, progress, advance };
})(globalThis);
