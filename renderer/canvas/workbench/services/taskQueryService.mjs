import { applyTaskEvent, projectTaskSnapshot } from "./taskProjection.mjs";

const CHANGE_TYPES = new Set(["QUEUE_CHANGED", "SEQUENTIAL_BATCH_CHANGED", "TASK_STATUS", "TASK_ERROR", "TASK_RESULT"]);
const RESULT_RECOVERY_REASONS = new Set(["image_download_failed", "result_delivery_pending", "result_capture_failed", "submission_unconfirmed"]);
const DISABLED_ACTIONS = Object.freeze({
  stopBatch: "现有停止方式会移除当前排队任务，却不更新已保存的任务状态。",
  locateTask: "当前没有已验证的跨画布任务定位入口。"
});

function isChangeMessage(message) {
  if (!CHANGE_TYPES.has(message?.type)) return false;
  if (message.type === "QUEUE_CHANGED") return true;
  if (message.type === "SEQUENTIAL_BATCH_CHANGED") {
    return typeof message.batch?.batchId === "string" && typeof message.batch?.projectId === "string";
  }
  if (message.persisted !== true || typeof message.projectId !== "string" || typeof message.taskId !== "string") return false;
  return message.type !== "TASK_STATUS" || typeof message.status === "string";
}

function validateRequest(request) {
  if (!request || typeof request !== "object") throw new RangeError("请选择任务范围。");
  if (request.scope === "all-projects") {
    if (request.projectId || request.batchId) throw new RangeError("全部项目范围不能带画布或批次编号。");
    return { scope: "all-projects" };
  }
  if (request.scope === "current-project" && typeof request.projectId === "string" && request.projectId && !request.batchId) {
    return { scope: "current-project", projectId: request.projectId };
  }
  if (request.scope === "batch" && typeof request.projectId === "string" && request.projectId && typeof request.batchId === "string" && request.batchId) {
    return { scope: "batch", projectId: request.projectId, batchId: request.batchId };
  }
  throw new RangeError("请选择画布或批次的明确范围。");
}

function requireAccepted(response, name) {
  if (!response || response.accepted !== true) throw new Error(response?.error || `${name}暂时不可用。`);
  return response;
}

function taskScopeKey(projectId, taskId) {
  return JSON.stringify([projectId, taskId]);
}

function sameScope(left, right) {
  if (!left || !right || left.scope !== right.scope) return false;
  if (left.scope === "all-projects") return true;
  if (left.projectId !== right.projectId) return false;
  return left.scope !== "batch" || left.batchId === right.batchId;
}

function queueFailureReason(queueSnapshot, key) {
  const reasons = queueSnapshot?.failedReasons;
  if (Array.isArray(reasons)) return reasons.find((entry) => entry?.key === key)?.reason || null;
  if (reasons && typeof reasons === "object") return reasons[key] || null;
  return null;
}

function resultRecoveryReason(task, queueSnapshot) {
  if (task?.rawStatus !== "failed") return null;
  const reasons = [task.recoveryHint, task.waitReason, task.statusDetail, queueFailureReason(queueSnapshot, task.key)];
  return reasons.find((reason) => RESULT_RECOVERY_REASONS.has(reason)) || null;
}

function annotateResultRecovery(snapshot, queueSnapshot) {
  return {
    ...snapshot,
    tasks: snapshot.tasks.map((task) => {
      const recoveryReason = resultRecoveryReason(task, queueSnapshot);
      return { ...task, resultRecovery: Boolean(recoveryReason), resultRecoveryReason: recoveryReason };
    })
  };
}

function taskProjectSource(project) {
  const taskFields = ["id", "kind", "name", "title", "status", "statusDetail", "lastRunId", "runId", "conversationUrl", "prompt", "aspectRatio", "aspectRatioEnabled", "transparentBackground", "updatedAt"];
  const resultFields = ["id", "kind", "taskId", "title", "runId", "deliveryId", "assetId"];
  const nodes = Array.isArray(project.graph?.nodes) ? project.graph.nodes : [];
  const relevantNodes = nodes.filter((node) => node?.kind === "task" || node?.kind === "result" || node?.kind === "text_result");
  return {
    id: project.id,
    name: project.name,
    updatedAt: project.updatedAt,
    graph: {
      nodes: relevantNodes.map((node) => {
        const fields = node.kind === "task" ? taskFields : resultFields;
        return Object.fromEntries(fields.filter((field) => node[field] !== undefined).map((field) => [field, node[field]]));
      })
    }
  };
}

export function createTaskQueryService({ bridge, sendMessage, runtime, resumeTargets = [], isVisible = () => true, now = Date.now, workbenchDbReader } = {}) {
  if (typeof bridge?.queryProject !== "function" || typeof bridge?.listProjects !== "function") {
    throw new TypeError("画布读取服务尚未准备好。");
  }
  if (typeof sendMessage !== "function") throw new TypeError("后台队列通信尚未准备好。");
  if (workbenchDbReader && (typeof workbenchDbReader.listBatches !== "function" || typeof workbenchDbReader.listBatchItems !== "function")) {
    throw new TypeError("工作台批次存储服务尚未准备好。");
  }

  const subscriptions = new Set();
  const resumeHandlers = new Map();
  let runtimeHandler = null;

  async function readProjects(request) {
    let ids;
    if (request.scope === "all-projects") {
      const summaries = await bridge.listProjects();
      if (!Array.isArray(summaries) || summaries.some((entry) => typeof entry?.id !== "string" || !entry.id)) {
        throw new Error("无法读取全部画布，任务范围不完整。");
      }
      ids = summaries.map((entry) => entry.id);
    } else {
      ids = [request.projectId];
    }
    const projects = [];
    for (const id of ids) {
      const project = await bridge.queryProject(id);
      if (!project || project.id !== id) {
        throw new Error(request.scope === "all-projects" ? "无法读取全部画布，任务范围不完整。" : "无法读取指定画布。");
      }
      projects.push(taskProjectSource(project));
    }
    return projects;
  }

  async function readQueueAndBatches(request) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const batchMessage = request.scope === "batch"
        ? { type: "GET_SEQUENTIAL_BATCH", batchId: request.batchId }
        : { type: "GET_SEQUENTIAL_BATCH" };
      const [queueResponse, batchResponse] = await Promise.all([
        sendMessage({ type: "GET_QUEUE_SNAPSHOT" }),
        sendMessage(batchMessage)
      ]);
      const queue = requireAccepted(queueResponse, "任务队列").snapshot;
      const batchResult = requireAccepted(batchResponse, "连续生产记录");
      if (!queue || !Array.isArray(batchResult.batches)) throw new Error("后台返回的任务数据不完整。");
      const queueSequence = Number.isSafeInteger(queue.sequence) ? queue.sequence : null;
      const batchSequence = Number.isSafeInteger(batchResult.sequence) ? batchResult.sequence : null;
      if (queueSequence === null || batchSequence === null || queueSequence === batchSequence) {
        return {
          queue: {
            ...queue,
            sequencePersisted: queue.sequencePersisted !== false && queueSequence !== null && batchSequence === queueSequence
          },
          batches: batchResult.batches
        };
      }
    }
    throw new Error("任务状态正在更新，请稍后重新读取。");
  }

  async function readWorkbenchBatches() {
    if (!workbenchDbReader) return [];
    const batches = await workbenchDbReader.listBatches();
    if (!Array.isArray(batches)) throw new Error("工作台批次数据不完整。");
    return Promise.all(batches.map(async (batch) => {
      const items = await workbenchDbReader.listBatchItems(batch.batchId);
      if (!Array.isArray(items)) throw new Error("工作台批次项数据不完整。");
      return {
        batch: {
          ...batch,
          taskIds: Array.isArray(batch.taskIds) ? [...batch.taskIds] : items.map((item) => item.taskId),
          items: [...items].sort((left, right) => Number(left.ordinal) - Number(right.ordinal))
        }
      };
    }));
  }

  function mergeBatches(sequentialBatches, workbenchBatches) {
    const sequentialIds = new Set(sequentialBatches.map((entry) => entry.batch?.batchId || entry.batchId));
    return [
      ...sequentialBatches,
      ...workbenchBatches.filter((entry) => !sequentialIds.has(entry.batch.batchId))
    ];
  }

  function changesWorkbenchBatch(snapshot, message) {
    return Boolean(workbenchDbReader
      && message.type === "SEQUENTIAL_BATCH_CHANGED"
      && snapshot?.batches?.some((batch) =>
        batch.batchId === message.batch?.batchId
        && batch.projectId === message.batch?.projectId
        && Array.isArray(batch.items)));
  }

  async function query(rawRequest) {
    const request = validateRequest(rawRequest);
    const [projects, state, workbenchBatches] = await Promise.all([
      readProjects(request),
      readQueueAndBatches(request),
      readWorkbenchBatches()
    ]);
    const snapshot = annotateResultRecovery(projectTaskSnapshot({
      request,
      projects,
      queueSnapshot: state.queue,
      batches: mergeBatches(state.batches, workbenchBatches),
      now: now()
    }), state.queue);
    return {
      ...snapshot,
      operations: {
        pauseAll: { enabled: true, scope: "all-projects" },
        stopBatch: { enabled: false, reason: DISABLED_ACTIONS.stopBatch },
        cancelTask: { enabled: true, scope: "selected-active-task" },
        retryTask: { enabled: true, scope: "selected-failed-task" },
        locateTask: { enabled: false, reason: DISABLED_ACTIONS.locateTask }
      }
    };
  }

  function detachListeners() {
    if (runtimeHandler && runtime?.onMessage?.removeListener) runtime.onMessage.removeListener(runtimeHandler);
    runtimeHandler = null;
    for (const [target, handlers] of resumeHandlers) {
      for (const [type, handler] of handlers) target.removeEventListener?.(type, handler);
    }
    resumeHandlers.clear();
  }

  async function refreshSubscription(subscription) {
    const generation = ++subscription.generation;
    try {
      const value = await query(subscription.request);
      if (!subscription.active || generation !== subscription.generation) return null;
      subscription.sequence = value.sequence;
      subscription.value = value;
      subscription.listener(value);
      return value;
    } catch (error) {
      if (subscription.active && generation === subscription.generation) subscription.onError?.(error);
      return null;
    }
  }

  function ensureListeners() {
    if (!runtimeHandler && runtime?.onMessage?.addListener) {
      runtimeHandler = (message) => {
        if (!isChangeMessage(message)) return;
        for (const subscription of subscriptions) {
          const refreshWorkbench = changesWorkbenchBatch(subscription.value, message);
          const applied = applyTaskEvent(subscription.value, message);
          if (applied.refreshRequired) void refreshSubscription(subscription);
          else {
            subscription.value = annotateResultRecovery(applied.snapshot, message.type === "QUEUE_CHANGED" ? message.snapshot : null);
            subscription.sequence = applied.snapshot.sequence;
            if (applied.applied) subscription.listener(subscription.value);
            if (refreshWorkbench && applied.applied) void refreshSubscription(subscription);
          }
        }
      };
      runtime.onMessage.addListener(runtimeHandler);
    }
    for (const target of resumeTargets) {
      if (!target || resumeHandlers.has(target) || typeof target.addEventListener !== "function") continue;
      const onResume = () => {
        if (isVisible() && (!target.visibilityState || target.visibilityState !== "hidden")) {
          for (const subscription of subscriptions) void refreshSubscription(subscription);
        }
      };
      const handlers = [["focus", onResume], ["pageshow", onResume], ["visibilitychange", onResume]];
      for (const [type, handler] of handlers) target.addEventListener(type, handler);
      resumeHandlers.set(target, handlers);
    }
  }

  function subscribe(request, listener, onError) {
    if (typeof listener !== "function") throw new TypeError("任务更新回调无效。");
    const subscription = {
      request: validateRequest(request),
      listener,
      onError,
      active: true,
      generation: 0,
      sequence: null,
      value: null
    };
    subscriptions.add(subscription);
    ensureListeners();
    const ready = refreshSubscription(subscription);
    return {
      ready,
      refresh: () => refreshSubscription(subscription),
      unsubscribe() {
        if (!subscription.active) return;
        subscription.active = false;
        subscription.generation += 1;
        subscriptions.delete(subscription);
        if (subscriptions.size === 0) detachListeners();
      }
    };
  }

  async function setGlobalPaused(paused) {
    if (typeof paused !== "boolean") throw new TypeError("全局暂停状态无效。");
    const response = requireAccepted(await sendMessage({ type: "SET_QUEUE_PAUSED", paused }), "全局队列控制");
    return { accepted: true, paused: response.paused === true, scope: "all-projects" };
  }

  function findTaskActionContext(request) {
    if (!request || typeof request !== "object") throw new RangeError("请选择当前范围内的任务。");
    const scope = validateRequest(request.scope);
    if (typeof request.projectId !== "string" || !request.projectId || typeof request.taskId !== "string" || !request.taskId) {
      throw new RangeError("请提供明确的画布和任务编号。");
    }
    const subscription = [...subscriptions].filter((entry) => entry.active).at(-1);
    if (!subscription || !sameScope(subscription.request, scope)) throw new RangeError("任务范围已变化，请先刷新当前任务。");
    if (!subscription.value || !sameScope(subscription.value.actualScope, scope)) {
      throw new RangeError("任务范围已变化，请先刷新当前任务。");
    }
    if (subscription.value.sequenceAvailable !== true || !Number.isSafeInteger(subscription.value.sequence)) {
      throw new RangeError("任务状态尚未确认，请刷新后重试。");
    }
    const task = subscription.value.tasks.find((entry) => entry.projectId === request.projectId && entry.taskId === request.taskId);
    if (!task || (task.source !== "saved-project" && task.source !== "committed-event")) {
      throw new RangeError("任务不在当前查询范围或状态尚未保存。");
    }
    return { scope, subscription, task };
  }

  async function refreshTaskActionContext(request) {
    const previous = findTaskActionContext(request);
    const snapshot = await refreshSubscription(previous.subscription);
    if (!snapshot || !previous.subscription.active) throw new Error("无法刷新任务状态，请稍后重试。");
    const current = findTaskActionContext(request);
    if (current.subscription !== previous.subscription) throw new RangeError("任务范围已变化，请先刷新当前任务。");
    return current;
  }

  async function cancelTask(request) {
    const { subscription, task } = await refreshTaskActionContext(request);
    if (!["waiting", "running"].includes(task.queueState) || !["waiting", "running"].includes(task.displayStatus)) {
      throw new RangeError("仅可取消当前排队或运行中的任务。");
    }
    requireAccepted(await sendMessage({ type: "CANCEL_TASK", projectId: request.projectId, taskId: request.taskId }), "任务取消请求");
    const refreshed = await refreshSubscription(subscription);
    const confirmedCancelled = refreshed?.tasks?.some((entry) => entry.projectId === request.projectId
      && entry.taskId === request.taskId && entry.rawStatus === "cancelled") === true;
    return { status: "cancel-requested", confirmedCancelled, projectId: request.projectId, taskId: request.taskId };
  }

  async function retryTask(request) {
    const { subscription, task } = await refreshTaskActionContext(request);
    if (task.rawStatus !== "failed" || ["waiting", "running", "retrying"].includes(task.queueState)) {
      throw new RangeError("仅可重试当前已保存为失败且不在队列中的任务。");
    }
    if (task.resultRecovery || resultRecoveryReason(task, null)) {
      throw new RangeError("该任务正在恢复原运行结果，不能重新提交。");
    }
    const response = requireAccepted(await sendMessage({
      type: "RETRY_TASKS",
      taskKeys: [taskScopeKey(request.projectId, request.taskId)]
    }), "任务重试请求");
    const refreshed = await refreshSubscription(subscription);
    if (response.resultRecovery) {
      const recovered = refreshed?.tasks?.find((entry) => entry.projectId === request.projectId && entry.taskId === request.taskId);
      const originalResultSaved = Boolean(task.runId && recovered?.rawStatus === "completed" && recovered.runId === task.runId
        && recovered.resultSource?.some((entry) => entry.runId === task.runId));
      return {
        status: originalResultSaved ? "original-result-recovered" : "result-recovery-requested",
        retried: 0,
        resultRecovery: response.resultRecovery
      };
    }
    return response.retried === 1
      ? { status: "retry-queued", retried: 1 }
      : { status: "retry-not-queued", retried: 0 };
  }

  return Object.freeze({
    query,
    subscribe,
    setGlobalPaused,
    cancelTask,
    retryTask,
    capabilities: () => Object.freeze({
      query: true,
      subscribe: Boolean(runtime?.onMessage?.addListener),
      globalPause: true,
      stopBatch: false,
      cancelTask: true,
      retryTask: true,
      locateTask: false
    }),
    close() {
      for (const subscription of [...subscriptions]) subscription.unsubscribe();
      detachListeners();
    }
  });
}
