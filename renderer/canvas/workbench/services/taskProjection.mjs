const TERMINAL_STATUSES = new Set(["completed", "failed", "manual_action", "cancelled"]);

function scopeKey(projectId, taskId) {
  return JSON.stringify([projectId, taskId]);
}

function taskQueueState(snapshot, key) {
  if ((snapshot.running || []).includes(key)) return "running";
  if ((snapshot.waiting || []).includes(key)) return "waiting";
  if ((snapshot.retrying || []).includes(key)) return "retrying";
  if ((snapshot.failed || []).includes(key)) return "failed";
  return null;
}

function failedReason(snapshot, key) {
  const reasons = snapshot.failedReasons;
  if (Array.isArray(reasons)) return reasons.find((entry) => entry?.key === key)?.reason || null;
  if (reasons && typeof reasons === "object") return reasons[key] || null;
  return null;
}

function retryState(snapshot, key) {
  return (snapshot.retryStates || []).find((entry) => entry?.key === key) || null;
}

function taskSite(task) {
  try {
    return new URL(task.conversationUrl).hostname;
  } catch {
    return null;
  }
}

function displayStatus(rawStatus, queueState) {
  if (rawStatus === "completed") return "completed";
  if (queueState === "waiting" || queueState === "retrying") return "waiting";
  if (queueState === "running") return "running";
  if (queueState === "failed") return "failed";
  if (rawStatus === "queued") return "waiting";
  if (rawStatus === "sending" || rawStatus === "generating") return "running";
  return rawStatus || "unknown";
}

function resultSources(project, taskId) {
  return (project.graph?.nodes || [])
    .filter((node) => (node?.kind === "result" || node?.kind === "text_result") && node.taskId === taskId)
    .map((node) => ({
      resultId: node.id,
      kind: node.kind,
      title: node.title || null,
      runId: node.runId || null,
      deliveryId: node.deliveryId || null,
      assetId: node.assetId || null,
      source: "saved-project-result"
    }));
}

function makeTask(project, task, queueSnapshot, batches, now) {
  const key = scopeKey(project.id, task.id);
  const queueState = taskQueueState(queueSnapshot, key);
  const retry = retryState(queueSnapshot, key);
  const cooldownUntil = Number(queueSnapshot.fleet?.cooldownUntil);
  const cooldownRemainingMs = Number.isFinite(cooldownUntil) ? Math.max(0, cooldownUntil - now) : 0;
  const statusDetail = typeof task.statusDetail === "string" ? task.statusDetail : null;
  const currentParameters = {
    prompt: typeof task.prompt === "string" ? task.prompt : "",
    aspectRatio: task.aspectRatio ?? null,
    aspectRatioEnabled: task.aspectRatioEnabled === true,
    transparentBackground: task.transparentBackground === true
  };
  return {
    key,
    projectId: project.id,
    projectName: String(project.name || "未命名画布"),
    taskId: task.id,
    name: String(task.name || task.title || task.prompt || task.id),
    rawStatus: task.status,
    displayStatus: displayStatus(task.status, queueState),
    statusDetail,
    runId: task.lastRunId || task.runId || null,
    source: "saved-project",
    updatedAt: project.updatedAt ?? task.updatedAt ?? null,
    queueState,
    waitReason: statusDetail || failedReason(queueSnapshot, key) || retry?.detail || null,
    cooldownRemainingMs: ["waiting", "retrying"].includes(queueState) ? cooldownRemainingMs : 0,
    site: taskSite(task),
    recoveryHint: ["failed", "manual_action"].includes(task.status) ? statusDetail : null,
    parameters: currentParameters,
    parameterSnapshotIsHistorical: false,
    resultSource: resultSources(project, task.id),
    batchIds: batches
      .filter(({ projectId, taskIds }) => projectId === project.id && taskIds.includes(task.id))
      .map(({ batchId }) => batchId)
  };
}

function countStats(tasks) {
  const stats = { total: tasks.length, waiting: 0, running: 0, completed: 0, failed: 0, other: 0 };
  for (const task of tasks) {
    if (task.displayStatus === "completed") stats.completed += 1;
    else if (task.displayStatus === "failed" || task.displayStatus === "manual_action") stats.failed += 1;
    else if (task.displayStatus === "waiting") stats.waiting += 1;
    else if (task.displayStatus === "running") stats.running += 1;
    else stats.other += 1;
  }
  return stats;
}

function normalizeBatch(entry) {
  const batch = entry?.batch || entry;
  if (!batch || typeof batch.batchId !== "string" || typeof batch.projectId !== "string" || !Array.isArray(batch.taskIds)) return null;
  const taskIds = batch.taskIds.filter((taskId) => typeof taskId === "string");
  const progress = entry?.progress || batch.progress || {};
  const count = (value, fallback) => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : fallback;
  return {
    ...batch,
    taskIds,
    progress: {
      completed: count(progress.completed, Array.isArray(batch.completedTaskIds) ? batch.completedTaskIds.length : 0),
      failed: count(progress.failed, Array.isArray(batch.failedTaskIds) ? batch.failedTaskIds.length : 0),
      total: count(progress.total, taskIds.length),
      currentTaskId: progress.currentTaskId || null,
      status: progress.status || batch.status || "unknown"
    }
  };
}

export function projectTaskSnapshot({ request, projects, queueSnapshot = {}, batches = [], now = Date.now() } = {}) {
  const scope = request?.scope;
  if (scope === "all-projects") {
    if (request.projectId || request.batchId) throw new RangeError("全部项目范围不能带画布或批次编号。");
  } else if (scope === "current-project") {
    if (typeof request.projectId !== "string" || !request.projectId || request.batchId) throw new RangeError("当前画布范围需要明确的画布编号。");
  } else if (scope === "batch") {
    if (typeof request.projectId !== "string" || !request.projectId || typeof request.batchId !== "string" || !request.batchId) throw new RangeError("指定批次范围需要明确的画布和批次编号。");
  } else {
    throw new RangeError("任务范围无效。");
  }

  const allProjects = Array.isArray(projects) ? projects : [];
  const allBatches = (Array.isArray(batches) ? batches : []).map(normalizeBatch).filter(Boolean);
  let actualScope;
  let selectedProjects = allProjects;
  let batch = null;
  if (scope === "current-project") {
    selectedProjects = allProjects.filter((project) => project?.id === request.projectId);
    if (!selectedProjects.length) throw new RangeError("找不到指定画布，未切换任务范围。");
    actualScope = { scope, projectId: request.projectId };
  } else if (scope === "batch") {
    batch = allBatches.find((entry) => entry.batchId === request.batchId);
    if (!batch || batch.projectId !== request.projectId) throw new RangeError("批次与画布编号不匹配，未切换任务范围。");
    selectedProjects = allProjects.filter((project) => project?.id === request.projectId);
    if (!selectedProjects.length) throw new RangeError("批次对应的画布不存在。");
    actualScope = { scope, projectId: request.projectId, batchId: request.batchId };
  } else {
    actualScope = { scope };
  }

  const selectedProjectIds = new Set(selectedProjects.map((project) => project?.id).filter(Boolean));
  const taskBatches = (batch ? [batch] : allBatches)
    .filter((entry) => scope === "all-projects" || selectedProjectIds.has(entry.projectId))
    .map((entry) => ({ ...entry, taskIds: [...entry.taskIds] }));
  const tasks = selectedProjects.flatMap((project) => {
    const projectTasks = (project?.graph?.nodes || []).filter((node) => node?.kind === "task" && typeof node.id === "string");
    return projectTasks
      .filter((task) => !batch || batch.taskIds.includes(task.id))
      .map((task) => makeTask(project, task, queueSnapshot, taskBatches, now));
  });
  const sequence = Number.isSafeInteger(queueSnapshot.sequence) && queueSnapshot.sequence >= 0 ? queueSnapshot.sequence : null;
  return {
    actualScope,
    projectIds: selectedProjects.map((project) => project.id),
    sequence,
    sequenceAvailable: sequence !== null && queueSnapshot.sequencePersisted !== false,
    paused: queueSnapshot.paused === true,
    stats: countStats(tasks),
    tasks,
    batches: taskBatches
  };
}

function recalculate(snapshot, tasks, sequence) {
  return { ...snapshot, sequence, tasks, stats: countStats(tasks) };
}

function mergeResultSources(task, event) {
  const existing = Array.isArray(task.resultSource) ? task.resultSource : [];
  const sources = new Map(existing.filter((entry) => typeof entry?.resultId === "string").map((entry) => [entry.resultId, entry]));
  for (const entry of Array.isArray(event.resultMetadata) ? event.resultMetadata : []) {
    if (typeof entry?.resultId !== "string" || !["result", "text_result"].includes(entry.kind)
      || typeof event.runId !== "string" || entry.runId !== event.runId
      || typeof event.deliveryId !== "string" || entry.deliveryId !== event.deliveryId) continue;
    sources.set(entry.resultId, {
      resultId: entry.resultId,
      kind: entry.kind,
      title: typeof entry.title === "string" ? entry.title : null,
      runId: entry.runId,
      deliveryId: entry.deliveryId,
      assetId: typeof entry.assetId === "string" ? entry.assetId : null,
      source: "saved-project-result"
    });
  }
  return [...sources.values()];
}

export function applyQueueSnapshot(snapshot, queueSnapshot) {
  if (!snapshot || !queueSnapshot || queueSnapshot.sequencePersisted !== true
    || !Number.isSafeInteger(queueSnapshot.sequence) || queueSnapshot.sequence !== snapshot.sequence + 1) return null;
  const now = Date.now();
  const tasks = snapshot.tasks.map((task) => {
    const key = scopeKey(task.projectId, task.taskId);
    const queueState = taskQueueState(queueSnapshot, key);
    const retry = retryState(queueSnapshot, key);
    const cooldownUntil = Number(queueSnapshot.fleet?.cooldownUntil);
    return {
      ...task,
      queueState,
      displayStatus: displayStatus(task.rawStatus, queueState),
      waitReason: task.statusDetail || failedReason(queueSnapshot, key) || retry?.detail || null,
      cooldownRemainingMs: ["waiting", "retrying"].includes(queueState) && Number.isFinite(cooldownUntil)
        ? Math.max(0, cooldownUntil - now)
        : 0
    };
  });
  return {
    ...recalculate(snapshot, tasks, queueSnapshot.sequence),
    sequenceAvailable: true,
    paused: queueSnapshot.paused === true
  };
}

function applyBatchSnapshot(snapshot, batch, sequence) {
  const actualScope = snapshot.actualScope;
  if (actualScope.scope === "current-project" && batch.projectId !== actualScope.projectId) {
    return { ...snapshot, sequence };
  }
  if (actualScope.scope === "batch" && (batch.projectId !== actualScope.projectId || batch.batchId !== actualScope.batchId)) {
    return { ...snapshot, sequence };
  }
  const previous = snapshot.batches.find((entry) => entry.batchId === batch.batchId);
  if (previous && (previous.projectId !== batch.projectId
    || previous.taskIds.length !== batch.taskIds.length
    || previous.taskIds.some((taskId, index) => taskId !== batch.taskIds[index]))) return null;
  if (!previous && batch.taskIds.some((taskId) => !snapshot.tasks.some((task) => task.projectId === batch.projectId && task.taskId === taskId))) return null;
  const batches = previous
    ? snapshot.batches.map((entry) => entry.batchId === batch.batchId ? batch : entry)
    : [...snapshot.batches, batch];
  const tasks = snapshot.tasks.map((task) => {
    if (task.projectId !== batch.projectId) return task;
    const batchIds = new Set(task.batchIds || []);
    if (batch.taskIds.includes(task.taskId)) batchIds.add(batch.batchId);
    else batchIds.delete(batch.batchId);
    return { ...task, batchIds: [...batchIds] };
  });
  return { ...recalculate(snapshot, tasks, sequence), batches };
}

export function applyTaskEvent(snapshot, event) {
  const sequence = Number(event?.sequence);
  if (event?.sequencePersisted !== true) return { snapshot, applied: false, refreshRequired: true };
  if (!snapshot || snapshot.sequenceAvailable === false || !Number.isSafeInteger(sequence) || sequence < 0 || !Number.isSafeInteger(snapshot.sequence)) {
    return { snapshot, applied: false, refreshRequired: true };
  }
  if (sequence <= snapshot.sequence) return { snapshot, applied: false, refreshRequired: false };
  if (sequence !== snapshot.sequence + 1) return { snapshot, applied: false, refreshRequired: true };
  if (event.type === "QUEUE_CHANGED") {
    const queueSnapshot = event.snapshot;
    if (queueSnapshot?.sequence !== sequence || queueSnapshot?.sequencePersisted !== true) {
      return { snapshot, applied: false, refreshRequired: true };
    }
    const updated = applyQueueSnapshot(snapshot, queueSnapshot);
    return updated
      ? { snapshot: updated, applied: true, refreshRequired: false }
      : { snapshot, applied: false, refreshRequired: true };
  }
  const nextSequence = sequence;
  if (event.type === "SEQUENTIAL_BATCH_CHANGED") {
    const batch = normalizeBatch({ batch: event.batch, progress: event.progress });
    const updated = batch ? applyBatchSnapshot(snapshot, batch, nextSequence) : null;
    return updated
      ? { snapshot: updated, applied: true, refreshRequired: false }
      : { snapshot: { ...snapshot, sequence: nextSequence }, applied: false, refreshRequired: true };
  }
  if (event.persisted !== true || !["TASK_STATUS", "TASK_RESULT"].includes(event.type)) {
    return { snapshot: { ...snapshot, sequence: nextSequence }, applied: false, refreshRequired: true };
  }
  const actualScope = snapshot.actualScope;
  if (actualScope?.scope === "current-project" && event.projectId !== actualScope.projectId) {
    return { snapshot: { ...snapshot, sequence: nextSequence }, applied: false, refreshRequired: false };
  }
  if (actualScope?.scope === "batch") {
    if (event.projectId !== actualScope.projectId) {
      return { snapshot: { ...snapshot, sequence: nextSequence }, applied: false, refreshRequired: false };
    }
    const selectedBatch = snapshot.batches.find((batch) => batch.batchId === actualScope.batchId && batch.projectId === actualScope.projectId);
    if (selectedBatch && !selectedBatch.taskIds.includes(event.taskId)) {
      return { snapshot: { ...snapshot, sequence: nextSequence }, applied: false, refreshRequired: false };
    }
  }
  if (actualScope?.scope === "all-projects" && !snapshot.projectIds?.includes(event.projectId)) {
    return { snapshot: { ...snapshot, sequence: nextSequence }, applied: false, refreshRequired: true };
  }
  const index = snapshot.tasks.findIndex((task) => task.projectId === event.projectId && task.taskId === event.taskId);
  if (index < 0) return { snapshot: { ...snapshot, sequence: nextSequence }, applied: false, refreshRequired: true };
  const current = snapshot.tasks[index];
  if (event.runId && current.runId && event.runId !== current.runId) {
    return { snapshot: { ...snapshot, sequence: nextSequence }, applied: false, refreshRequired: true };
  }
  const nextStatus = event.type === "TASK_RESULT" ? "completed" : event.status;
  if (typeof nextStatus !== "string") return { snapshot: { ...snapshot, sequence: nextSequence }, applied: false, refreshRequired: true };
  const isTerminal = TERMINAL_STATUSES.has(current.rawStatus);
  if (isTerminal && nextStatus !== current.rawStatus) {
    return { snapshot: recalculate(snapshot, snapshot.tasks, nextSequence), applied: false, refreshRequired: true };
  }
  const nextTask = {
    ...current,
    rawStatus: nextStatus,
    displayStatus: displayStatus(nextStatus, current.queueState),
    statusDetail: typeof event.detail === "string" ? event.detail : current.statusDetail,
    runId: event.runId || current.runId,
    resultSource: event.type === "TASK_RESULT" ? mergeResultSources(current, event) : current.resultSource,
    source: "committed-event"
  };
  const tasks = snapshot.tasks.map((task, taskIndex) => taskIndex === index ? nextTask : task);
  return { snapshot: recalculate(snapshot, tasks, nextSequence), applied: true, refreshRequired: false };
}
