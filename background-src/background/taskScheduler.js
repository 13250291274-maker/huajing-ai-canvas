import { createAgentTestApprovalRegistry } from "../../renderer/canvas/background/agentTestApprovalPolicy.mjs";
import {
  jsbDiagWrite,
  jsbReturnTraceWrite,
  jsbFailureDiagWrite
} from "../../renderer/canvas/background/diagnostics.js";
import { KeyedSerialQueue } from "../../renderer/canvas/background/serialQueue.js";
import { TaskTabGrouper } from "../../renderer/canvas/background/tabGroup.js";
import { createTaskScopeKey, parseTaskScopeKey } from "../../renderer/canvas/background/taskScope.js";
import { collectCompatibilityInfo } from "../../renderer/canvas/background/compat.js";
import {
  resultDeliveryPolicy,
  composeTaskPrompt,
  queuePolicy,
  tabLifecyclePolicy,
  sequentialBatchPolicy,
  taskMetricsPolicy,
  composeAspectVariantPrompt
} from "../runtime/policies.js";
import {
  COMPLETED_HISTORY_LIMIT,
  emptyQueue,
  resolveEffectiveConcurrency
} from "../domain/queueCore.js";
import { getTaskInputs, appendResult } from "../domain/graph.js";
import {
  decodeBase64,
  updateTask,
  applyTaskMessage
} from "../integration/taskFlow.js";
import {
  resolveTaskConversationUrl,
  resolveExecutionConversationUrl,
  resolveTaskExecutionUrl,
  taskUsesGeminiMirrorSession,
  taskUsesChatOpensWorkProfile
} from "../integration/geminiMirrorSession.js";
import { projectRepository } from "../storage/projectRepository.js";
import {
  expectedAiConversationMatches,
  isGeminiLoginUrl,
  preferredMirrorRoot,
  providerIdForUrl,
  sameAiProvider
} from "../shared/chatopensMirror.js";
import { ConversationUnavailableError, TabRegistry } from "./tabRegistry.js";
import { sendReadyChatOpensTask, sendWithCurrentChatOpensAdapter } from "./chatOpensBridge.js";
import { createDefaultWebProviders } from "../providers/webProviders.js";
import {
  createProviderHealthTracker,
  createProviderRegistry,
  createProviderRouter
} from "../providers/providerRouter.js";
import {
  RECOVERABLE_FAIL_REASONS,
  RESULT_RECOVERY_REASONS,
  classifyTaskError,
  countPendingRetries,
  deriveTaskErrorReason,
  recordTaskMetric,
  runningStartedAt,
  taskMetricsLogCache
} from "./failureAndMetrics.js";
import { notifyAspectVariant } from "./imageFetchAndVariants.js";
import { reconcileLongTaskKeepAlive } from "./lifecycleWatchdog.js";

void collectCompatibilityInfo;

const webProviderRegistry = createProviderRegistry(createDefaultWebProviders({
  chatopens: { preferredMirrorRoot },
  chatopensWork: { preferredMirrorRoot }
}));
const providerHealthTracker = createProviderHealthTracker();
const providerRouter = createProviderRouter({
  registry: webProviderRegistry,
  healthTracker: providerHealthTracker
});

function setQueue(nextQueue) {
  queue = nextQueue;
}
function setQueuePaused(paused) {
  QUEUE_PAUSED = paused;
}
function setMaxConcurrency(value) {
  MAX_CONCURRENCY = value;
}
function setEffectiveConcurrency(value) {
  EFFECTIVE_CONCURRENCY = value;
}
function resetRetryStates() {
  retryStates = new Map();
}
function setRetryStates(nextStates) {
  retryStates = nextStates;
}

var MAX_CONCURRENCY = 3;
var QUEUE_PAUSED = false;
// 声明期占位值，实际取值由 loadMaxConcurrency() 与冷启动恢复按用户配置解析。
var EFFECTIVE_CONCURRENCY = 1;
var CONCURRENCY_COOLDOWN_UNTIL = null;
var HEAL_STATS = { attempts: 0, recovered: 0 };
var retryStates = /* @__PURE__ */ new Map();
var sequentialBatches = /* @__PURE__ */ new Map();
async function loadMaxConcurrency() {
  try {
    const stored = await chrome.storage.local.get("maxConcurrency");
    const n = globalThis.__jsbFeaturesPolicy?.normalizeMaxConcurrency(stored.maxConcurrency) ?? null;
    if (n) {
      MAX_CONCURRENCY = n;
      EFFECTIVE_CONCURRENCY = resolveEffectiveConcurrency({ configured: n });
    }
  } catch (e) {}
}
var maxConcurrencyReady = loadMaxConcurrency();
async function loadQueuePaused() {
  try {
    const stored = await chrome.storage.session.get("manualQueuePaused");
    QUEUE_PAUSED = stored.manualQueuePaused === true;
  } catch (e) {}
}
void loadQueuePaused();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.maxConcurrency) return;
  const n = globalThis.__jsbFeaturesPolicy?.normalizeMaxConcurrency(changes.maxConcurrency.newValue) ?? null;
  if (!n || n === MAX_CONCURRENCY) return;
  MAX_CONCURRENCY = n;
  // v1.8.6.1：用户改了上限，有效并发必须跟着走，否则调大设置不生效。
  EFFECTIVE_CONCURRENCY = resolveEffectiveConcurrency({ configured: n, cooling: false });
  jsbDiagWrite("bg", "并发数已调整", { maxConcurrency: n, effectiveConcurrency: EFFECTIVE_CONCURRENCY });
  // 立即按新并发数尝试派发更多等待中的任务
  void globalThis.__hjSpool?.cleanup().catch(()=>{});
void updateScheduler(async () => void 0);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "session" || !changes.manualQueuePaused) return;
  QUEUE_PAUSED = changes.manualQueuePaused.newValue === true;
  if (!QUEUE_PAUSED) void updateScheduler(async () => void 0);
});
// v0.3.28：限流自动恢复——冷却到期后清掉暂停标记并恢复派发。
// v1.8.6.1：同时把有效并发还原到用户配置值。原实现只清暂停标记，
// applyRateLimitBackoff() 折半后的 EFFECTIVE_CONCURRENCY 会一直留在低位，
// 而唯一的回升路径是「每个任务成功 +1」，在限流环境下几乎回不去。
async function resumeAfterRateLimit({ notify = true } = {}) {
  try { await chrome.storage.session.remove("rateLimitPausedUntil"); } catch (e) {}
  CONCURRENCY_COOLDOWN_UNTIL = null;
  EFFECTIVE_CONCURRENCY = resolveEffectiveConcurrency({ configured: MAX_CONCURRENCY, cooling: false });
  try { await chrome.alarms.clear("jsb-rate-limit-resume"); } catch (e) {}
  jsbDiagWrite("bg", "限流冷却结束，恢复队列派发", {
    maxConcurrency: MAX_CONCURRENCY,
    effectiveConcurrency: EFFECTIVE_CONCURRENCY
  });
  if (notify) {
    try {
      await chrome.notifications.create("jsb-rate-limit-resumed", {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icon-128.png"),
        title: "限流暂停已解除",
        message: "任务队列已恢复自动派发。"
      });
    } catch (e) {}
  }
  await updateScheduler(async () => void 0);
  await broadcast({ type: "QUEUE_CHANGED", snapshot: queueSnapshotForDeck() });
  return {
    accepted: true,
    cooling: false,
    effectiveConcurrency: EFFECTIVE_CONCURRENCY
  };
}
async function clearRateLimitCooldown() {
  await schedulerReady;
  return resumeAfterRateLimit({ notify: false });
}
function createQueueSnapshot(queue2, pendingScopes2) {
  return {
    queue: structuredClone(queue2),
    pendingScopes: [...pendingScopes2],
    sequence: taskEventSequence,
    fleet: {
      effectiveConcurrency: EFFECTIVE_CONCURRENCY,
      concurrencyLimit: MAX_CONCURRENCY,
      cooldownUntil: Number.isFinite(CONCURRENCY_COOLDOWN_UNTIL) && CONCURRENCY_COOLDOWN_UNTIL > Date.now() ? CONCURRENCY_COOLDOWN_UNTIL : null,
      heal: {
        attempts: HEAL_STATS.attempts,
        recovered: HEAL_STATS.recovered,
        pendingRetry: countPendingRetries()
      }
    },
    retryStates: [...retryStates],
    sequentialBatches: [...sequentialBatches]
  };
}
function restoreQueueSnapshot(raw) {
  if (!raw || typeof raw !== "object") return { queue: emptyQueue(), pendingScopes: /* @__PURE__ */ new Map(), retryStates: /* @__PURE__ */ new Map(), sequentialBatches: /* @__PURE__ */ new Map(), sequence: 0 };
  const snapshot = raw;
  const queue2 = snapshot.queue;
  if (!queue2 || !Array.isArray(queue2.waiting) || !Array.isArray(queue2.running) || !Array.isArray(queue2.completed) || !queue2.failed || typeof queue2.failed !== "object") {
    return { queue: emptyQueue(), pendingScopes: /* @__PURE__ */ new Map(), retryStates: /* @__PURE__ */ new Map(), sequentialBatches: /* @__PURE__ */ new Map(), sequence: 0 };
  }
  const pendingScopes2 = [];
  if (Array.isArray(snapshot.pendingScopes)) {
    for (const entry of snapshot.pendingScopes) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string") continue;
      const parsed = parseTaskScopeKey(entry[0]);
      const storedScope = entry[1];
      const scope = storedScope && typeof storedScope === "object" ? storedScope : {
        projectId: typeof storedScope === "string" ? storedScope : parsed?.projectId,
        taskId: parsed?.taskId ?? entry[0]
      };
      if (typeof scope.projectId !== "string" || typeof scope.taskId !== "string") continue;
      pendingScopes2.push([entry[0], structuredClone(scope)]);
    }
  }
  const retryStates2 = Array.isArray(snapshot.retryStates) ? snapshot.retryStates.filter((entry) => {
    return Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && entry[1] && typeof entry[1] === "object";
  }).map(([key, state]) => [key, structuredClone(state)]) : [];
  const sequentialBatches2 = Array.isArray(snapshot.sequentialBatches) ? snapshot.sequentialBatches.filter((entry) => {
    return Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && entry[1] && typeof entry[1] === "object";
  }).map(([batchId, batch]) => [batchId, structuredClone(batch)]) : [];
  return {
    queue: structuredClone(queue2),
    pendingScopes: new Map(pendingScopes2),
    retryStates: new Map(retryStates2),
    sequentialBatches: new Map(sequentialBatches2),
    fleet: snapshot.fleet && typeof snapshot.fleet === "object" ? structuredClone(snapshot.fleet) : {},
    sequence: Number.isSafeInteger(snapshot.sequence) && snapshot.sequence >= 0 ? snapshot.sequence : 0
  };
}
function advance(queue2) {
  // v1.8.6.1：派发推进统一走 queuePolicy.advanceQueue，参数为「当前有效并发」。
  // 原实现在此处直接用 EFFECTIVE_CONCURRENCY 算 slots，而它恒为 1，
  // 导致无论用户把并发配成多少，一次只会放行 1 个任务。
  return queuePolicy.advanceQueue(queue2, EFFECTIVE_CONCURRENCY);
}
function enqueue(queue2, taskIds) {
  const known = /* @__PURE__ */ new Set([
    ...queue2.waiting,
    ...queue2.running
  ]);
  const waiting = [...queue2.waiting];
  const completed = queue2.completed.filter((taskId) => !taskIds.includes(taskId));
  const failed = { ...queue2.failed };
  for (const taskId of taskIds) {
    if (!known.has(taskId)) {
      known.add(taskId);
      waiting.push(taskId);
      delete failed[taskId];
    }
  }
  return advance({ ...queue2, waiting, completed, failed });
}
function complete(queue2, taskId) {
  if (!queue2.running.includes(taskId)) return queue2;
  return advance({
    ...queue2,
    running: queue2.running.filter((id) => id !== taskId),
    // [FIX] completed 只增不减，长时间批量生产后每次调度都要克隆并序列化上千个 key，
    // session 快照也会持续膨胀。这里只保留最近 COMPLETED_HISTORY_LIMIT 条。
    completed: [...queue2.completed, taskId].slice(-COMPLETED_HISTORY_LIMIT)
  });
}
function fail(queue2, taskId, reason) {
  if (!queue2.running.includes(taskId)) return queue2;
  return advance({
    ...queue2,
    running: queue2.running.filter((id) => id !== taskId),
    failed: { ...queue2.failed, [taskId]: reason }
  });
}
function cancelTask(queue2, taskId) {
  if (!queue2.waiting.includes(taskId) && !queue2.running.includes(taskId)) return queue2;
  return advance({
    ...queue2,
    waiting: queue2.waiting.filter((id) => id !== taskId),
    running: queue2.running.filter((id) => id !== taskId)
  });
}

var tabRegistry = new TabRegistry(chrome.tabs, new TaskTabGrouper(chrome.tabs, chrome.tabGroups), (taskId) => queue.running.includes(taskId));


var projectWrites = new KeyedSerialQueue();
var sliceRefinementStore = globalThis.__jsbSliceBatchStore?.createSliceBatchStore({
  projectRepository,
  projectWrites,
  policy: globalThis.__jsbSliceBatchPolicy,
  decodeImage: async (blob) => createImageBitmap(blob),
  encodeImage: async (blob) => bytesToBase64(await blob.arrayBuffer()),
  // The canvas store refreshes for persisted TASK_STATUS messages; the batch ID avoids invalidating a tile retry.
  notifyProjectUpdated: (projectId, batchId) => broadcast({
    type: "TASK_STATUS",
    projectId,
    taskId: batchId,
    persisted: true
  })
});
var schedulerWrites = new KeyedSerialQueue();
var activeTabWrites = new KeyedSerialQueue();
var dailyStatsWrites = new KeyedSerialQueue();
var taskEventSequenceWrites = new KeyedSerialQueue();
var taskEventSequence = 0;
var taskEventSequencePersisted = true;
var queue = emptyQueue();
var pendingScopes = /* @__PURE__ */ new Map();
// Failed transfers may keep the original tab for a result-only retry. Never resurrect a queue entry.
const recoverableTransfers=new Map();
function transferSource(key) {
  const active=pendingScopes.get(key);
  if(active)return active;
  const row=recoverableTransfers.get(key);
  if(row && row.until>Date.now() && RESULT_RECOVERY_REASONS.has(queue.failed?.[key]))return row.scope;
  recoverableTransfers.delete(key);
}
var agentTestSubmissionStates = /* @__PURE__ */ new Map();
var agentTestRunKeys = /* @__PURE__ */ new Set();
var agentTestApprovals = createAgentTestApprovalRegistry({ ttlMs: 60_000 });
var agentTestProjectWrites = new KeyedSerialQueue();
var AGENT_TEST_SITES = [
  { siteId: "chatopens", label: "ChatOpens GPT", provider: "chatopens" },
  { siteId: "chatopensWork", label: "ChatOpens GPT 工作", provider: "chatopens" },
  { siteId: "geminiMirror", label: "Gemini 镜像", provider: "chatopens" },
  { siteId: "chatgpt", label: "ChatGPT", provider: "chatgpt" }
];
var schedulerRestorePending = true;
var acceptedRunTokens = /* @__PURE__ */ new Map();
var aspectVariantTasks = /* @__PURE__ */ new Map();
var ASPECT_VARIANT_RATIOS = ["auto", "1:1", "3:4", "4:3", "4:5", "5:4", "2:3", "3:2", "9:16", "16:9", "21:9"];
var ASPECT_VARIANT_META_KEY = "aspectVariantTasks";
var schedulerReady = Promise.all([
  maxConcurrencyReady,
  chrome.storage.session.get(["schedulerState", "activeTaskTabs", ASPECT_VARIANT_META_KEY, "rateLimitPausedUntil", "taskEventSequence"])
]).then(([, { schedulerState, activeTaskTabs, aspectVariantTasks: storedVariants, rateLimitPausedUntil, taskEventSequence: storedTaskEventSequence }]) => {
  const restored = restoreQueueSnapshot(schedulerState);
  taskEventSequence = Math.max(restored.sequence, Number.isSafeInteger(storedTaskEventSequence) && storedTaskEventSequence >= 0 ? storedTaskEventSequence : 0);
  taskEventSequencePersisted = true;
  queue = restored.queue;
  for (const [key, scope] of restored.pendingScopes) pendingScopes.set(key, scope);
  retryStates = restored.retryStates;
  sequentialBatches = restored.sequentialBatches;
  const fleet = restored.fleet || {};
  const storedCooldown = Math.max(Number(rateLimitPausedUntil) || 0, Number(fleet.cooldownUntil) || 0);
  CONCURRENCY_COOLDOWN_UNTIL = storedCooldown > Date.now() ? storedCooldown : null;
  // v1.8.6.1：恢复顺序调整 —— 先确定退避状态，再解析有效并发。
  // 原实现的默认分支是 Math.min(1, MAX_CONCURRENCY)，等于每次 Service Worker 冷启动
  // （MV3 下非常频繁）都把有效并发重置回 1，用户配置的 4 被彻底忽略。
  const restoredEffective = Number(fleet.effectiveConcurrency);
  EFFECTIVE_CONCURRENCY = resolveEffectiveConcurrency({
    configured: MAX_CONCURRENCY,
    persisted: Number.isFinite(restoredEffective) ? restoredEffective : null,
    cooling: Boolean(CONCURRENCY_COOLDOWN_UNTIL)
  });
  const storedHeal = fleet.heal && typeof fleet.heal === "object" ? fleet.heal : {};
  HEAL_STATS = {
    attempts: Math.max(0, Number(storedHeal.attempts) || 0),
    recovered: Math.max(0, Number(storedHeal.recovered) || 0)
  };
  for (const [key, state] of retryStates) {
    if (!state || state.pending !== true || typeof state.retryAt !== "number") continue;
    try { chrome.alarms.create(taskRetryAlarmName(key), { when: Math.max(Date.now(), state.retryAt) }); } catch (e) {}
  }
  if (CONCURRENCY_COOLDOWN_UNTIL) {
    try { chrome.alarms.create("jsb-rate-limit-resume", { when: CONCURRENCY_COOLDOWN_UNTIL }); } catch (e) {}
  }
  if (Array.isArray(activeTaskTabs)) {
    for (const entry of activeTaskTabs) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "number") {
        tabRegistry.map(entry[0], entry[1]);
      }
    }
  }
  if (Array.isArray(storedVariants)) {
    for (const entry of storedVariants) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || !entry[1] || typeof entry[1] !== "object") continue;
      const meta = entry[1];
      if (typeof meta.projectId !== "string" || typeof meta.taskId !== "string" || typeof meta.parentTaskId !== "string" || typeof meta.ratio !== "string") continue;
      aspectVariantTasks.set(entry[0], meta);
    }
  }
});
async function saveScheduler() {
  await chrome.storage.session.set({
    schedulerState: createQueueSnapshot(
      queue,
      pendingScopes
    ),
    [ASPECT_VARIANT_META_KEY]: [...aspectVariantTasks]
  });
}
chrome.action.onClicked.addListener(() => {
  void chrome.tabs.create({ url: chrome.runtime.getURL("index.html") });
});
function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 32768;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}
async function waitForTabReady(tabId, timeoutMs = 30_000, timeoutErrorCode) {
  const result = await tabLifecyclePolicy.waitForTabReady({
    tabId,
    timeoutMs,
    tabsApi: chrome.tabs
  });
  if (result.ready) return;
  if (result.reason === "tab_closed") throw new Error("任务标签页已关闭");
  const error = new Error("任务标签页加载超时");
  if (result.reason === "timeout" && timeoutErrorCode) error.errorCode = timeoutErrorCode;
  throw error;
}
async function broadcast(message) {
  const sequenceTypes = ["TASK_STATUS", "TASK_ERROR", "TASK_RESULT", "QUEUE_CHANGED", "SEQUENTIAL_BATCH_CHANGED"];
  const isQueueChange = message?.type === "QUEUE_CHANGED";
  const isBatchChange = message?.type === "SEQUENTIAL_BATCH_CHANGED"
    && typeof message.batch?.batchId === "string" && typeof message.batch?.projectId === "string";
  const isTaskCommit = ["TASK_STATUS", "TASK_ERROR", "TASK_RESULT"].includes(message?.type)
    && message.persisted === true
    && typeof message.projectId === "string" && typeof message.taskId === "string"
    && (message.type !== "TASK_STATUS" || typeof message.status === "string");
  if (sequenceTypes.includes(message?.type) && (isQueueChange || isBatchChange || isTaskCommit)) {
    await schedulerReady;
    const sequence = ++taskEventSequence;
    let sequencePersisted = false;
    taskEventSequencePersisted = false;
    try {
      await taskEventSequenceWrites.run("task-event-sequence", () => chrome.storage.session.set({ taskEventSequence: sequence }));
      sequencePersisted = true;
      taskEventSequencePersisted = true;
    } catch {
      taskEventSequencePersisted = false;
    }
    message = {
      ...message,
      sequence,
      sequencePersisted,
      ...(message.type === "QUEUE_CHANGED" && message.snapshot
        ? { snapshot: { ...message.snapshot, sequence, sequencePersisted } }
        : {})
    };
  }
  try {
    // [FIX] sendMessage 在「有接收方但永不回调」时会永久挂起；
    // 它被多处 await 在 updateScheduler 的串行链里，一旦挂住，
    // 后续所有取消/清空/改并发请求都会石沉大海。这里统一加超时。
    return await resultDeliveryPolicy.withTimeout(
      () => chrome.runtime.sendMessage(message),
      BROADCAST_TIMEOUT_MS,
      "画布回执超时"
    );
  } catch (error) {
    if (message?.type === "TASK_RESULT" && message.persisted === true) {
      jsbDiagWrite("bg", "持久化图片结果转发失败", {
        imageCount: Array.isArray(message.images) ? message.images.length : 0,
        errorName: error?.name || "Error"
      });
    }
    return undefined;
  }
}
function queueSnapshotForDeck() {
  return {
    waiting: Array.isArray(queue.waiting) ? [...queue.waiting] : [],
    running: Array.isArray(queue.running) ? [...queue.running] : [],
    failed: queue.failed && typeof queue.failed === "object" ? Object.keys(queue.failed) : [],
    retrying: [...retryStates.entries()].filter(([, state]) => state?.pending === true).map(([key]) => key),
    completedCount: Array.isArray(queue.completed) ? queue.completed.length : 0,
    failedCount: queue.failed && typeof queue.failed === "object" ? Object.keys(queue.failed).length : 0,
    failedReasons: Object.entries(queue.failed && typeof queue.failed === "object" ? queue.failed : {}).map(([key, reason]) => ({ key, reason })),
    retryStates: [...retryStates.entries()].filter(([, state]) => state?.pending === true).map(([key, state]) => ({
      key,
      retryAt: Number(state.retryAt) || null,
      reason: typeof state.reason === "string" ? state.reason : null,
      detail: typeof state.detail === "string" ? state.detail : null
    })),
    paused: QUEUE_PAUSED,
    sequence: taskEventSequence,
    sequencePersisted: taskEventSequencePersisted,
    maxConcurrency: MAX_CONCURRENCY,
    metrics: taskMetricsPolicy?.summarizeTaskMetrics?.(taskMetricsLogCache || []) || null,
    fleet: {
      effectiveConcurrency: EFFECTIVE_CONCURRENCY,
      concurrencyLimit: MAX_CONCURRENCY,
      cooldownUntil: Number.isFinite(CONCURRENCY_COOLDOWN_UNTIL) && CONCURRENCY_COOLDOWN_UNTIL > Date.now() ? CONCURRENCY_COOLDOWN_UNTIL : null,
      heal: {
        attempts: HEAL_STATS.attempts,
        recovered: HEAL_STATS.recovered,
        pendingRetry: countPendingRetries()
      }
    }
  };
}
function queueSnapshotSignature() {
  const snapshot = queueSnapshotForDeck();
  return JSON.stringify({
    waiting: snapshot.waiting,
    running: snapshot.running,
    failed: snapshot.failed,
    retrying: snapshot.retrying,
    completedCount: snapshot.completedCount,
    failedCount: snapshot.failedCount,
    fleet: snapshot.fleet
  });
}
var queueChangedTimer = 0;
var queueChangedPending = false;
function scheduleQueueChangedBroadcast() {
  queueChangedPending = true;
  if (queueChangedTimer) return;
  queueChangedTimer = setTimeout(async () => {
    queueChangedTimer = 0;
    if (!queueChangedPending) return;
    queueChangedPending = false;
    await broadcast({ type: "QUEUE_CHANGED", snapshot: queueSnapshotForDeck() });
  }, 1e3);
}
function localStatsDateKey() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}
async function recordDailyStats(message) {
  if (!message || (message.type !== "TASK_RESULT" && message.type !== "TASK_ERROR")) return;
  await dailyStatsWrites.run("daily-stats", async () => {
    try {
      const key = "jsbDailyStats";
      const today = localStatsDateKey();
      const stored = await chrome.storage.local.get(key);
      const previous = stored?.[key];
      const stats = previous?.date === today ? {
        date: today,
        completed: Number(previous.completed) || 0,
        failed: Number(previous.failed) || 0,
        images: Number(previous.images) || 0,
        totalDurationMs: Number(previous.totalDurationMs) || 0
      } : { date: today, completed: 0, failed: 0, images: 0, totalDurationMs: 0 };
      if (message.type === "TASK_RESULT") {
        stats.completed += 1;
        stats.images += Array.isArray(message.images) ? message.images.length : 0;
        const startedAt = Number(message.started_at ?? message.startedAt);
        const completedAt = Number(message.completed_at ?? message.completedAt);
        if (Number.isFinite(startedAt) && Number.isFinite(completedAt) && completedAt >= startedAt) {
          stats.totalDurationMs += completedAt - startedAt;
        }
      } else {
        stats.failed += 1;
      }
      await chrome.storage.local.set({ [key]: stats });
    } catch {
    }
  });
}
function taskResultMetadata(project, message) {
  const nodes = Array.isArray(project?.graph?.nodes) ? project.graph.nodes : [];
  const task = nodes.find((node) => node?.kind === "task" && node.id === message.taskId);
  const runId = typeof message.runId === "string" ? message.runId : task?.lastRunId;
  const deliveryId = typeof message.deliveryId === "string" ? message.deliveryId : task?.lastDeliveryId;
  if (typeof runId !== "string" || !runId || typeof deliveryId !== "string" || !deliveryId) return [];
  return nodes
    .filter((node) => (node?.kind === "result" || node?.kind === "text_result")
      && node.taskId === message.taskId && node.runId === runId && node.deliveryId === deliveryId)
    .map((node) => ({
      resultId: node.id,
      kind: node.kind,
      title: typeof node.title === "string" ? node.title : null,
      runId: node.runId,
      deliveryId: node.deliveryId,
      assetId: typeof node.assetId === "string" ? node.assetId : null
    }));
}
async function persistAndBroadcast(message, resultContext) {
  const noteResultFailure = (stage, reason) => {
    if (resultContext && typeof resultContext === "object") {
      resultContext.failureStage = stage;
      resultContext.failureReason = reason;
    }
  };
  const persistenceStartedAt = Date.now();
  let persistedProject;
  try {
    await projectWrites.run(message.projectId, async () => {
      persistedProject = await projectRepository.mutateProject(
        message.projectId,
        (project) => applyTaskMessage(project, message, (blob) => projectRepository.saveAsset(blob))
      );
    });
  } catch (error) {
    if (message.type === "TASK_RESULT") {
      noteResultFailure("project-persist", "PROJECT_PERSIST_FAILED");
      const errorName = typeof error?.name === "string" && /^[A-Za-z][A-Za-z0-9]*$/.test(error.name) ? error.name : "Error";
      const errorCode = typeof error?.code === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(error.code) ? error.code : undefined;
      jsbDiagWrite("bg", "结果持久化阶段失败", {
        projectId: message.projectId, taskId: message.taskId, runId: message.runId, deliveryId: message.deliveryId,
        stage: "project-persist", reason: "PROJECT_PERSIST_FAILED",
        durationMs: Math.max(0, Date.now() - persistenceStartedAt), errorName, errorCode
      });
    }
    throw error;
  }
  if (message.type === "TASK_RESULT") {
    message = { ...message, resultMetadata: taskResultMetadata(persistedProject, message) };
  }
  const projectPersistenceMs = Math.max(0, Date.now() - persistenceStartedAt);
  if (message.type === "TASK_RESULT") void jsbReturnTraceWrite({ deliveryId: message.deliveryId, stage: "project-persist", durationMs: projectPersistenceMs, outcome: "success" });
  await recordDailyStats(message);
  const canvasAckStartedAt = Date.now();
  let response;
  try {
    response = await broadcast({ ...message, persisted: true });
  } catch (error) {
    if (message.type === "TASK_RESULT") {
      noteResultFailure("canvas-ack", "CANVAS_BROADCAST_FAILED");
      const errorName = typeof error?.name === "string" && /^[A-Za-z][A-Za-z0-9]*$/.test(error.name) ? error.name : "Error";
      const errorCode = typeof error?.code === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(error.code) ? error.code : undefined;
      jsbDiagWrite("bg", "结果画布回执阶段失败", {
        projectId: message.projectId, taskId: message.taskId, runId: message.runId, deliveryId: message.deliveryId,
        stage: "canvas-ack", reason: "CANVAS_BROADCAST_FAILED",
        durationMs: Math.max(0, Date.now() - canvasAckStartedAt), errorName, errorCode
      });
    }
    throw error;
  }
  const canvasAckMs = Math.max(0, Date.now() - canvasAckStartedAt);
  const canvasQueued = resultDeliveryPolicy.isCanvasQueuedAck(response);
  if (message.type === "TASK_RESULT") {
    void jsbReturnTraceWrite({
      deliveryId: message.deliveryId,
      stage: "canvas-ack",
      durationMs: canvasAckMs,
      outcome: canvasQueued ? "acknowledged" : "not_acknowledged",
      ...(canvasQueued ? {} : { errorCode: "CANVAS_ACK_MISSING" }),
      projectPersistenceMs,
      canvasAckMs,
      canvasQueued
    });
    jsbDiagWrite("bg", "结果持久化与画布队列确认耗时", {
      projectId: message.projectId,
      taskId: message.taskId,
      runId: message.runId,
      deliveryId: message.deliveryId,
      projectPersistenceMs,
      canvasAckMs,
      canvasQueued
    });
  }
  if (message.type === "TASK_RESULT" && !canvasQueued) {
    noteResultFailure("canvas-ack", "CANVAS_ACK_MISSING");
    jsbDiagWrite("bg", "画布未确认接收持久化结果", {
      projectId: message.projectId,
      taskId: message.taskId,
      runId: message.runId,
      deliveryId: message.deliveryId,
      stage: "canvas-ack",
      reason: "CANVAS_ACK_MISSING",
      imageCount: Array.isArray(message.images) ? message.images.length : 0
    });
    throw new Error("画布未确认接收任务结果");
  }
}
async function removeActiveScope(key) {
  if (typeof geminiBrowserRuns !== "undefined" && geminiBrowserRuns.has(key)) {
    const { runId } = geminiBrowserRuns.get(key);
    geminiBrowserRuns.delete(key);
    await globalThis.jsbDesktop.geminiBrowser("revoke", { key, runId }).catch(() => {});
  }
  await activeTabWrites.run("active-tabs", async () => {
    const state = await chrome.storage.session.get(["activeTaskScopes", "activeTaskTabs", "activeTaskMonitors"]);
    const active = new Map(
      Array.isArray(state.activeTaskScopes) ? state.activeTaskScopes : []
    );
    active.delete(key);
    const tabs = new Map(
      Array.isArray(state.activeTaskTabs) ? state.activeTaskTabs : []
    );
    tabs.delete(key);
    const monitors = new Map(
      Array.isArray(state.activeTaskMonitors) ? state.activeTaskMonitors : []
    );
    monitors.delete(key);
    await chrome.storage.session.set({ activeTaskScopes: [...active], activeTaskTabs: [...tabs], activeTaskMonitors: [...monitors] });
  });
}
// 移除“运行中”标记与恢复记录，但保留“网页标签”映射，
// 以便“刷新源页并回传”仍能定位到该任务的标签页，同时允许任务重新运行（重新发送）。
async function removeActiveScopeButKeepTab(key) {
  await activeTabWrites.run("active-tabs", async () => {
    const state = await chrome.storage.session.get(["activeTaskScopes", "activeTaskMonitors"]);
    const active = new Map(
      Array.isArray(state.activeTaskScopes) ? state.activeTaskScopes : []
    );
    active.delete(key);
    const monitors = new Map(
      Array.isArray(state.activeTaskMonitors) ? state.activeTaskMonitors : []
    );
    monitors.delete(key);
    await chrome.storage.session.set({ activeTaskScopes: [...active], activeTaskMonitors: [...monitors] });
  });
}
async function removeActiveScopeKeepSourceState(key) {
  await activeTabWrites.run("active-tabs", async () => {
    const state = await chrome.storage.session.get("activeTaskScopes");
    const active = new Map(Array.isArray(state.activeTaskScopes) ? state.activeTaskScopes : []);
    active.delete(key);
    await chrome.storage.session.set({ activeTaskScopes: [...active] });
  });
}
async function rememberActiveTab(key, tabId) {
  await activeTabWrites.run("active-tabs", async () => {
    const state = await chrome.storage.session.get("activeTaskTabs");
    const tabs = new Map(
      Array.isArray(state.activeTaskTabs) ? state.activeTaskTabs : []
    );
    tabs.set(key, tabId);
    await chrome.storage.session.set({ activeTaskTabs: [...tabs] });
  });
}
async function rememberActiveTaskMonitor(key, monitor) {
  await activeTabWrites.run("active-tabs", async () => {
    const state = await chrome.storage.session.get("activeTaskMonitors");
    const monitors = new Map(
      Array.isArray(state.activeTaskMonitors) ? state.activeTaskMonitors : []
    );
    monitors.set(key, monitor);
    await chrome.storage.session.set({ activeTaskMonitors: [...monitors] });
  });
}
async function getActiveTaskMonitorForTab(tabId) {
  await schedulerReady;
  if (typeof tabId !== "number") return void 0;
  const state = await chrome.storage.session.get(["activeTaskTabs", "activeTaskMonitors"]);
  const tabs = new Map(Array.isArray(state.activeTaskTabs) ? state.activeTaskTabs : []);
  const monitors = new Map(Array.isArray(state.activeTaskMonitors) ? state.activeTaskMonitors : []);
  for (const [key, monitor] of monitors) {
    if (tabs.get(key) !== tabId) continue;
    if (monitor && typeof monitor.projectId === "string" && typeof monitor.taskId === "string" && typeof monitor.expectedConversationUrl === "string" && Number.isInteger(monitor.previousAssistantTurnCount)) {
      return monitor;
    }
  }
  return void 0;
}

function taskRetryAlarmName(key) {
  return queuePolicy.buildRetryAlarmName(key);
}
function clearTaskRetryAlarm(key) {
  try { void chrome.alarms.clear(taskRetryAlarmName(key)); } catch (e) {}
}
function clearTaskTimeoutAlarm(key) {
  try { void chrome.alarms.clear(`jsb-task-timeout:${key}`); } catch (e) {}
  // [升级] 任务收尾时同步清掉派发时间戳，避免看门狗把它误判为超时。
  runningStartedAt.delete(key);
}
async function scheduleAutomaticRetry(key, scope, reason, detail) {
  // Closing/navigating may race with the send acknowledgement. Never run the same task again automatically after handoff.
  if (scope?.geminiDispatched || scope?.geminiBrowser || scope?.siteDispatched) return false;
  if (scope?.standardChatOpensDispatched || classifyTaskError(reason, detail) !== "recoverable") return false;
  const current = retryStates.get(key);
  if (current?.pending === true) return true;
  const previousAttempts = Number(current?.retryCount) || 0;
  if (!queuePolicy.shouldAutoRetry(reason, previousAttempts, { detail, standardChatOpensDispatched: scope?.standardChatOpensDispatched === true })) {
    retryStates.delete(key);
    return false;
  }
  const clsPolicy = globalThis.__jsbFailureClassifierPolicy;
  const failureInfo = clsPolicy?.classifyFailure?.(reason, detail, {
    retryCount: previousAttempts,
    standardChatOpensDispatched: scope?.standardChatOpensDispatched === true
  });
  if (failureInfo?.isRateLimit) {
    EFFECTIVE_CONCURRENCY = clsPolicy.computeDegradedConcurrency(EFFECTIVE_CONCURRENCY, true);
    const cooldownMs = globalThis.__jsbFeaturesPolicy?.rateLimitCooldownMs?.() ?? 120_000;
    const nextCooldown = Math.max(Number(CONCURRENCY_COOLDOWN_UNTIL) || 0, Date.now() + Math.min(cooldownMs, 120_000));
    CONCURRENCY_COOLDOWN_UNTIL = nextCooldown;
    try { await chrome.storage.session.set({ rateLimitPausedUntil: nextCooldown }); } catch {}
  }
  const parsed = parseTaskScopeKey(key);
  const projectId = scope?.projectId ?? parsed?.projectId;
  const taskId = scope?.taskId ?? parsed?.taskId;
  if (typeof projectId !== "string" || typeof taskId !== "string") return false;
  const rootRunId = current?.rootRunId || scope?.rootRunId || scope?.runId || "";
  const plan = queuePolicy.createRetryPlan({
    taskKey: key,
    projectId,
    taskId,
    rootRunId,
    reason,
    detail,
    retryCount: previousAttempts,
    now: Date.now(),
    cooldownUntil: typeof CONCURRENCY_COOLDOWN_UNTIL !== "undefined" ? CONCURRENCY_COOLDOWN_UNTIL : null,
    standardChatOpensDispatched: scope?.standardChatOpensDispatched === true,
    createId: () => crypto.randomUUID()
  });
  if (!plan) return false;
  const nextState = {
    ...plan,
    reason,
    detail: String(detail || ""),
    deliveryId: current?.deliveryId ?? scope?.deliveryId ?? null
  };
  retryStates.set(key, nextState);
  try {
    await chrome.alarms.create(taskRetryAlarmName(key), { when: plan.retryAt });
  } catch (e) {
    retryStates.delete(key);
    return false;
  }
  HEAL_STATS.attempts += 1;
  return true;
}
async function resumeAutomaticRetry(key) {
  await updateScheduler(async () => {
    const state = retryStates.get(key);
    if (!state?.pending) return false;
    const scope = parseTaskScopeKey(key);
    const project = scope ? await projectRepository.loadProject(scope.projectId) : null;
    const task = project?.graph.nodes.find((node) => node.id === scope.taskId && node.kind === "task");
    if (!scope || !project || !task || task.status === "completed" || queue.waiting.includes(key) || queue.running.includes(key)) {
      clearTaskRetryAlarm(key);
      retryStates.delete(key);
      return false;
    }
    retryStates.set(key, { ...state, pending: false });
    pendingScopes.set(key, {
      projectId: scope.projectId,
      taskId: scope.taskId,
      runId: state.runId,
      rootRunId: state.rootRunId,
      deliveryId: state.deliveryId
    });
    queue = enqueue(queue, [key]);
    await persistAndBroadcast({
      type: "TASK_STATUS",
      projectId: scope.projectId,
      taskId: scope.taskId,
      status: "queued",
      detail: `正在进行第 ${state.retryCount} 次自动重试`
    });
    return true;
  });
}
function noteTaskSuccess(key) {
  EFFECTIVE_CONCURRENCY = Math.min(MAX_CONCURRENCY, Math.max(1, EFFECTIVE_CONCURRENCY + 1));
  const retry = retryStates.get(key);
  if (retry && Number(retry.retryCount) > 0) {
    HEAL_STATS.recovered += 1;
    clearTaskRetryAlarm(key);
    retryStates.delete(key);
  }
}
function sequentialBatchForTaskKey(key) {
  const scope = parseTaskScopeKey(key);
  if (!scope) return null;
  for (const batch of sequentialBatches.values()) {
    if (batch?.status === "running" && batch.projectId === scope.projectId && sequentialBatchPolicy.currentTaskId(batch) === scope.taskId) return batch;
  }
  return null;
}
async function enqueueSequentialCurrentTask(batch, detail = "已加入连续生产队列，等待派发") {
  const taskId = sequentialBatchPolicy.currentTaskId(batch);
  if (!taskId) return false;
  const key = createTaskScopeKey(batch.projectId, taskId);
  if (queue.waiting.includes(key) || queue.running.includes(key)) return false;
  const runId = crypto.randomUUID();
  pendingScopes.set(key, {
    projectId: batch.projectId,
    taskId,
    runId,
    rootRunId: batch.batchId,
    sequentialBatchId: batch.batchId
  });
  queue = enqueue(queue, [key]);
  await persistAndBroadcast({
    type: "TASK_STATUS",
    projectId: batch.projectId,
    taskId,
    status: "queued",
    detail
  });
  return true;
}
async function advanceSequentialBatch(key, outcome, reason) {
  const batch = sequentialBatchForTaskKey(key);
  if (!batch) return null;
  const scope = pendingScopes.get(key) ?? parseTaskScopeKey(key);
  const next = sequentialBatchPolicy.advance(batch, {
    taskId: scope?.taskId,
    outcome,
    reason,
    now: Date.now()
  });
  if (!next) return null;
  sequentialBatches.set(next.batchId, next);
  if (next.status === "running") {
    const nextTaskId = sequentialBatchPolicy.currentTaskId(next);
    const project = await projectRepository.loadProject(next.projectId);
    const nextTask = project?.graph.nodes.find((node) => node.id === nextTaskId && node.kind === "task");
    if (!nextTask) {
      const failedBatch = {
        ...next,
        status: "failed",
        lastFailureReason: "连续生产中的任务已不存在",
        updatedAt: Date.now()
      };
      sequentialBatches.set(failedBatch.batchId, failedBatch);
      return { batch: failedBatch, progress: sequentialBatchPolicy.progress(failedBatch) };
    }
    await enqueueSequentialCurrentTask(next);
  }
  return { batch: next, progress: sequentialBatchPolicy.progress(next) };
}
async function broadcastSequentialBatchChange(event) {
  if (!event?.batch) return;
  await broadcast({
    type: "SEQUENTIAL_BATCH_CHANGED",
    batch: event.batch,
    progress: event.progress || sequentialBatchPolicy.progress(event.batch)
  });
}
async function applyRateLimitBackoff() {
  const state = await chrome.storage.session.get("rateLimitPausedUntil");
  const existingUntil = Number(state?.rateLimitPausedUntil) || 0;
  const cooldownMs = globalThis.__jsbFeaturesPolicy?.rateLimitCooldownMs() ?? 10 * 60 * 1000;
  const until = Math.max(existingUntil, Date.now() + cooldownMs);
  EFFECTIVE_CONCURRENCY = Math.max(1, Math.floor(EFFECTIVE_CONCURRENCY / 2));
  CONCURRENCY_COOLDOWN_UNTIL = until;
  await chrome.storage.session.set({ rateLimitPausedUntil: until });
  try { chrome.alarms.create("jsb-rate-limit-resume", { when: until }); } catch (e) {}
  return until;
}
async function waitForTabComplete(tabId, timeoutMs = 30000) {
  const result = await tabLifecyclePolicy.waitForTabReady({
    tabId,
    timeoutMs,
    tabsApi: chrome.tabs,
  });
  return result.ready === true;
}
async function recoverSubmissionUnconfirmedResult(key, scope, summary) {
  const project = await projectRepository.loadProject(scope.projectId);
  const task = project?.graph.nodes.find((node) => node.id === scope.taskId && node.kind === "task");
  if (!project || !task || queue.failed?.[key] !== "submission_unconfirmed"
    || task.status !== "manual_action" || typeof task.prompt !== "string" || !task.prompt.trim()
    || typeof task.lastRunId !== "string" || !task.lastRunId
    || project.graph.nodes.some((node) => node.kind === "result" && node.taskId === task.id && node.runId === task.lastRunId)
    || !task.conversationUrl || !providerIdForUrl(task.conversationUrl)) {
    summary.resultOnlySkipped += 1;
    return;
  }
  if (queue.running.includes(key) || queue.waiting.includes(key) || pendingScopes.has(key)) {
    summary.resultOnlyAlreadyRunning += 1;
    return;
  }
  const openTabs = await chrome.tabs.query({});
  let tab = openTabs.find((candidate) => candidate.id !== void 0
    && expectedAiConversationMatches(candidate.url, task.conversationUrl));
  if (!tab && globalThis.__jsbChatOpensPolicy?.isTemporaryConversationUrl?.(task.conversationUrl) === true) {
    const tabState = await chrome.storage.session.get("activeTaskTabs").catch(() => ({}));
    const activeTabs = new Map(Array.isArray(tabState?.activeTaskTabs) ? tabState.activeTaskTabs : []);
    const mappedTabId = activeTabs.get(key);
    tab = openTabs.find((candidate) => candidate.id !== void 0
      && (mappedTabId === void 0 || candidate.id === mappedTabId)
      && globalThis.__jsbChatOpensPolicy?.isPromotedConversationTransition?.(task.conversationUrl, candidate.url) === true);
  }
  if (!tab) {
    summary.resultOnlyMissingTab += 1;
    summary.missingTab += 1;
    if (typeof jsbFailureDiagWrite === "function") jsbFailureDiagWrite({
      src: "bg", stage: "result-only-recovery", reason: "missing_tab",
      provider: providerIdForUrl(task.conversationUrl), projectId: scope.projectId, taskId: scope.taskId,
      runId: task.lastRunId, expectedUrl: task.conversationUrl, detail: "只读回收未找到原任务网页"
    });
    return;
  }
  const runId = task.lastRunId;
  let deliveryId = "";
  let stillEligible = false;
  await projectWrites.run(scope.projectId, async () => {
    await projectRepository.mutateProject(scope.projectId, (current) => {
      const currentTask = current.graph.nodes.find((node) => node.id === scope.taskId && node.kind === "task");
      if (!currentTask || queue.failed?.[key] !== "submission_unconfirmed" || currentTask.status !== "manual_action"
        || currentTask.lastRunId !== runId || currentTask.prompt !== task.prompt || currentTask.conversationUrl !== task.conversationUrl
        || current.graph.nodes.some((node) => node.kind === "result" && node.taskId === currentTask.id && node.runId === runId)) return current;
      deliveryId = currentTask.resultRecoveryRunId === runId && typeof currentTask.resultRecoveryDeliveryId === "string"
        ? currentTask.resultRecoveryDeliveryId : crypto.randomUUID();
      stillEligible = true;
      if (currentTask.resultRecoveryRunId === runId && currentTask.resultRecoveryDeliveryId === deliveryId) return current;
      return updateTask(current, scope.taskId, (node) => ({
        ...node, resultRecoveryRunId: runId, resultRecoveryDeliveryId: deliveryId
      }));
    });
  });
  if (!stillEligible || !deliveryId) {
    summary.resultOnlySkipped += 1;
    return;
  }
  let started = false;
  await updateScheduler(async () => {
    if (queue.failed?.[key] !== "submission_unconfirmed" || queue.running.includes(key)
      || queue.waiting.includes(key) || pendingScopes.has(key)) return;
    pendingScopes.set(key, { projectId: scope.projectId, taskId: scope.taskId, runId, deliveryId, resultOnlyRecovery: true });
    queue = advance({ ...queue, running: [...queue.running, key] });
    started = true;
  });
  if (!started) {
    summary.resultOnlyAlreadyRunning += 1;
    return;
  }
  try {
    await rememberActiveTab(key, tab.id);
    const response = await chrome.tabs.sendMessage(tab.id, {
      type: "RECOVER_EXISTING_RESULT_ONLY_V1",
      projectId: scope.projectId,
      taskId: scope.taskId,
      providerId: providerIdForUrl(task.conversationUrl),
      expectedConversationUrl: task.conversationUrl,
      prompt: task.prompt,
      runId,
      deliveryId
    });
    if (response?.accepted !== true) throw new Error("原对话未接受只读结果回收请求");
    summary.resultOnlyStarted += 1;
  } catch (error) {
    if (typeof jsbFailureDiagWrite === "function") jsbFailureDiagWrite({
      src: "bg", stage: "result-only-recovery", reason: "recovery_rejected",
      provider: providerIdForUrl(task.conversationUrl), projectId: scope.projectId, taskId: scope.taskId,
      runId, deliveryId, tabUrl: tab.url, expectedUrl: task.conversationUrl,
      detail: error instanceof Error ? error.message : String(error)
    });
    await updateScheduler(async () => {
      queue = advance({ ...queue, running: queue.running.filter((runningKey) => runningKey !== key) });
      if (pendingScopes.get(key)?.deliveryId === deliveryId) pendingScopes.delete(key);
    });
    summary.resultOnlyFailed += 1;
  }
}
async function refreshActiveChatOpensMonitors() {
  const options = arguments[0] || {};
  await schedulerReady;
  const state = await chrome.storage.session.get(["activeTaskTabs", "activeTaskMonitors"]);
  const tabs = new Map(Array.isArray(state.activeTaskTabs) ? state.activeTaskTabs : []);
  const monitors = new Map(Array.isArray(state.activeTaskMonitors) ? state.activeTaskMonitors : []);
  const requestedKeys = Array.isArray(options.taskKeys) ? new Set(options.taskKeys) : null;
  const allowResend = options.allowResend !== false;
  const summary = {
    resend: 0,
    resumed: 0,
    noMonitor: 0,
    manualActionRequired: 0,
    loginRequired: 0,
    verificationRequired: 0,
    missingTab: 0,
    resultOnlyStarted: 0,
    resultOnlyMissingTab: 0,
    resultOnlySkipped: 0,
    resultOnlyAlreadyRunning: 0,
    resultOnlyFailed: 0,
    failed: 0
  };
  // 仍在生成中的任务 + 因“可手动恢复”原因失败的任务，都纳入刷新范围。
  const recoverableKeys = requestedKeys ?? new Set([...queue.running, ...monitors.keys()]);
  if (!requestedKeys) {
    for (const [failedKey, reason] of Object.entries(queue.failed || {})) {
      if (RECOVERABLE_FAIL_REASONS.has(reason) || RESULT_RECOVERY_REASONS.has(reason)) recoverableKeys.add(failedKey);
    }
  }
  for (const key of recoverableKeys) {
    const scope = parseTaskScopeKey(key);
    if (!scope) continue;
    if (queue.failed?.[key] === "submission_unconfirmed") {
      await recoverSubmissionUnconfirmedResult(key, scope, summary);
      continue;
    }
    if (typeof geminiBrowserRuns !== "undefined" && geminiBrowserRuns.has(key)) {
      summary.manualActionRequired += 1;
      continue;
    }
    const monitor = monitors.get(key);
    if (agentTestRunKeys.has(key) && !monitor && !RESULT_RECOVERY_REASONS.has(queue.failed?.[key])) {
      summary.noMonitor += 1;
      continue;
    }
    if (!monitor && (!allowResend || RESULT_RECOVERY_REASONS.has(queue.failed?.[key]))) {
      summary.noMonitor += 1;
      continue;
    }
    let provider = providerIdForUrl(monitor?.expectedConversationUrl);
    if (!provider) {
      const project = await projectRepository.loadProject(scope.projectId);
      const variantMeta = aspectVariantTasks.get(key);
      const sourceTaskId = variantMeta?.parentTaskId ?? scope.taskId;
      const task = project?.graph.nodes.find((node) => node.id === sourceTaskId && node.kind === "task");
      const conversationUrl = task && project ? await resolveTaskExecutionUrl(project.graph, task) : void 0;
      provider = providerIdForUrl(conversationUrl);
    }
    if (!provider) {
      if (!allowResend) summary.failed += 1;
      continue;
    }
    if (!monitor && provider === "gemini") {
      summary.manualActionRequired += 1;
      continue;
    }
    const tabId = tabs.get(key);
    if (typeof tabId !== "number") {
      summary.missingTab += 1;
      continue;
    }
    try {
      await chrome.tabs.reload(tabId);
      const loaded = await waitForTabComplete(tabId);
      if (!loaded) {
        summary.failed += 1;
        continue;
      }
      const currentTab = await chrome.tabs.get(tabId);
      if (provider === "gemini" && isGeminiLoginUrl(currentTab?.url)) {
        summary.loginRequired += 1;
        continue;
      }
      // 等 content script 注入后探测页面实际状态，而不是只看 reload 是否成功。
      let diag = null;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          diag = await chrome.tabs.sendMessage(tabId, { type: "GET_ADAPTER_DIAGNOSTICS" });
          if (diag) break;
        } catch {
          diag = null;
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      if (!diag) {
        summary.failed += 1;
        continue;
      }
      if (monitor) {
        // Reloaded content script resumes this committed submission. Do not submit it again.
        summary.resumed += 1;
        continue;
      }
      if (diag.pageReady) {
        // 刷新后页面就绪：清除“运行中”标记并重新入队，让调度器重新发送任务
        // （重新输入图片+提示词+发送），而不是只恢复监听。
        await updateScheduler(async () => {
          await removeActiveScope(key);
          if (!queue.running.includes(key) && !queue.waiting.includes(key)) {
            queue = enqueue(queue, [key]);
          }
          pendingScopes.set(key, { projectId: scope.projectId, taskId: scope.taskId });
        });
        summary.resend += 1;
      } else {
        const head = String(diag.pageTextHead || "").toLowerCase();
        if (/开始对话|会员节点|免费节点|立即使用|请选择|选择节点|节点列表|解锁|镜像节点|节点已满/.test(head)) summary.manualActionRequired += 1;
        else if (/登录|登入|log\s*in|sign\s*in/.test(head)) summary.loginRequired += 1;
        else if (/验证码|安全检查|verify you are human|captcha|checking your browser/.test(head)) summary.verificationRequired += 1;
        else summary.failed += 1;
      }
    } catch {
      summary.failed += 1;
    }
  }
  return summary;
}
/**
 * [升级] 收集任务的全部参考图（连线上的 image/result/file 节点，或全局参考图）。
 * 生图执行（executeTask）与「带参考图增强」（runCanvasPromptEnhancement）共用，
 * 保证两个链路看到的参考图完全一致。
 *
 * 注意：refMode === "global" 且全局图未设置时，返回 globalMissing = true 而不抛错，
 * 由调用方决定如何处理（执行任务时报错，增强时降级为无图继续）。
 */
async function collectTaskReferenceImages(graph, sourceTaskId, scope) {
  const inputs = getTaskInputs(graph, sourceTaskId);
  const refKey = "taskRefMode:" + sourceTaskId, configKey = "transferPrefs:" + sourceTaskId;
  const stored = await chrome.storage.local.get([refKey,configKey]);
  const refMode = stored[refKey] === "global" ? "global" : "";
  const prefs = stored[configKey] || {};
  const globals = refMode ? (await chrome.storage.local.get("globalRefImages")).globalRefImages || [] : null;
  const media = globalThis.__hjMedia;
  const slots = media.slots(inputs,globals,prefs);
  const current = () => !scope || pendingScopes.get(createTaskScopeKey(scope.projectId,scope.taskId)) === scope;
  const started = Date.now();
  const images = await media.prepare(slots,prefs,id=>projectRepository.loadAsset(id),(count,total,file)=>{
    if (scope) transferProgress(scope,"prepare",count,total,{index:file.index,size:file.size});
  },current);
  if (scope) scope.prepareMs = Date.now()-started;
  return { inputs, images, refMode, globalMissing: Boolean(refMode && !globals.length) };
}
function transferProgress(scope,phase,count,total,extra={}) {
  const { projectId,taskId,runId } = scope;
  void chrome.runtime.sendMessage({type:"HJ_TRANSFER_VIEW",projectId,taskId:scope.parentTaskId||taskId,runId,phase,count,total,
    platform:scope.transferRoute || "", ...extra}).catch(()=>{});
}
// 官网联动只属于显式选择的任务，绝不复用 Electron 的站点标签。
const geminiBrowserRuns = new Map();
function browserTarget(graph, task) {
  const saved = resolveExecutionConversationUrl(graph, task);
  const match = /^https:\/\/gemini\.google\.com\/(?:u\/\d{1,4}\/)?app\/[\w-]{1,128}(?=[?#]|$)/.exec(saved || "");
  return match?.[0] || "https://gemini.google.com/app";
}
async function browserSelected(taskId) {
  const key = "taskAiProvider:" + taskId;
  return (await chrome.storage.local.get(key))?.[key] === "geminiBrowser";
}
async function prepareBrowserTask(project, task, key, runId, variantMeta, agentTestRun) {
  const projectId = project.id, taskId = task.id;
  const scope = pendingScopes.get(key);
  const current = () => queue.running.includes(key) && scope?.runId === runId && scope === pendingScopes.get(key);
  if (!current()) return;
  if (agentTestRun || variantMeta) throw new Error("官网联动需要人工确认，请从普通任务卡运行");
  scope.geminiBrowser = true;
  geminiBrowserRuns.set(key, scope);
  const { inputs, images, globalMissing } = await collectTaskReferenceImages(project.graph, taskId, scope);
  if (globalMissing) throw new Error("请先设置全局参考图");
  const text = inputs.filter(({ node }) => ["text", "text_result"].includes(node.kind))
    .map(({ node }) => node.text).filter(Boolean);
  const modeKey = "taskGeminiOutput:" + taskId;
  const mode = (await chrome.storage.local.get(modeKey))?.[modeKey] === "image" ? "image" : "text";
  const prompt = composeTaskPrompt({
    connectedText: text.length === 1 && text[0].trim() === String(task.prompt || "").trim() ? [] : text,
    prompt: task.prompt, aspectRatio: task.aspectRatio ?? "auto",
    aspectRatioEnabled: mode === "image" && Boolean(task.aspectRatioEnabled),
    transparentBackground: mode === "image" && Boolean(task.transparentBackground)
  });
  const target = browserTarget(project.graph, task);
  if (!current()) return;
  await persistAndBroadcast({ type: "TASK_STATUS", projectId, taskId, runId, status: "sending",
    detail: "官网联动 · 请确认画布预览，随后在 Chrome 或 Edge 点击画境扩展。只有你能在官网发送。" });
  if (!current()) return;
  if (globalThis.__hjMedia) {
    scope.transferRoute="geminiBrowser";
    globalThis.__hjMedia.preflight(prompt,images.length,Boolean(task.conversationParentTaskId || task.conversationUrl));
    scope.snapshot=globalThis.__hjMedia.snapshot(task,prompt,images,"geminiBrowser",mode);
    scope.snapshot.manualWebsite = true;
    transferProgress(scope,"ready",0,images.length,{ms:scope.prepareMs});
  }
  await globalThis.jsbDesktop.geminiBrowser("prepare", { key, projectId, taskId, runId, mode, target, images, prompt });
  if (!current()) await globalThis.jsbDesktop.geminiBrowser("revoke", { key, runId });
}
async function handleBrowserEvent(m) {
  await schedulerReady;
  const { projectId, taskId, runId, deliveryId, conversationUrl } = m;
  const key = createTaskScopeKey(projectId, taskId);
  const scope = geminiBrowserRuns.get(key);
  const current = () => scope?.geminiBrowser && scope.runId === runId && pendingScopes.get(key) === scope && queue.running.includes(key);
  if (!current() || !deliveryId || (scope.browserDelivery && scope.browserDelivery !== deliveryId)) return false;
  scope.browserDelivery = deliveryId;
  if (m.event === "sent") return updateScheduler(async () => {
    if (!current()) return false;
    if (scope.browserUrl) return scope.browserUrl === conversationUrl;
    await persistAndBroadcast({ type: "TASK_STATUS", projectId, taskId, runId, status: "generating",
      detail: "官网已出现本轮提问 · 等待你选择本轮结果并回传" });
    scope.browserUrl = conversationUrl;
    if (scope.snapshot) {
      if (m.actualText) Object.assign(scope.snapshot,{prompt:m.actualText,manualWebsite:false});
      transferProgress(scope,"sent",scope.snapshot.slots.length,scope.snapshot.slots.length);
    }
    return true;
  });
  const base = { projectId, taskId, runId, deliveryId, conversationUrl };
  const context = { browserScope: scope };
  if (m.event === "result" && conversationUrl && scope.browserUrl === conversationUrl) {
    if(globalThis.__hjSpool) {
      for (const [index,img] of m.images.entries()) {
        const blob=decodeBase64(img.base64,img.mimeType);
        const preview=await globalThis.__hjSpool.verify(blob);
        if(!current())return false;
        img.sourceKind="selected";
        transferProgress(scope,"download",index+1,m.images.length,{index,preview});
      }
    }
    const accepted=await handlePageTaskMessage({ ...base, type: "TASK_RESULT", images: m.images,
      responseText: m.responseText, imageResultExpected: m.imageResultExpected }, null, context);
    if (accepted && scope.snapshot) transferProgress(scope,"saved",m.images.length,m.images.length);
    return accepted;
  }
  if (!["cancelled", "declined", "refused"].includes(m.event)) return false;
  return handlePageTaskMessage({ ...base, type: "TASK_ERROR", reason: "manual_action_required",
    detail: m.event === "refused" ? "Gemini 疑似通用拒答，请查看原会话。画境未重发" : "官网联动已取消。网页上的草稿和已发送的提问由你处理" }, null, context);
}
async function executeTask(projectId, taskId, runId, agentTestRun = false) {
  const key = createTaskScopeKey(projectId, taskId);
  runId = runId || crypto.randomUUID();
  if(typeof recoverableTransfers!=="undefined")recoverableTransfers.delete(key);
  pendingScopes.set(key, { ...(pendingScopes.get(key) || {}), projectId, taskId, runId });
  const variantMeta = aspectVariantTasks.get(key);
  const sourceTaskId = variantMeta?.parentTaskId ?? taskId;
  // [升级] 记录派发时间，供队列看门狗兜底判断总时限。
  if (!runningStartedAt.has(key)) runningStartedAt.set(key, Date.now());
  try {
    chrome.alarms.create("jsb-task-timeout:" + key, { when: Date.now() + TASK_TIMEOUT_MS });
  } catch (e) {
    // [FIX] 原先静默吞掉：闹钟配额受限时该任务将没有任何超时保护，
    // 只能干等到手动清空。这里留下诊断，并由队列看门狗兜底收尾。
    jsbDiagWrite("bg", "创建超时闹钟失败，改由队列巡检兜底", { key: String(key).slice(0, 60), error: String(e) });
  }
  let conversationUrl = void 0;
  try {
    const project = await projectRepository.loadProject(projectId);
    const task = project?.graph.nodes.find(
      (node) => node.id === sourceTaskId && node.kind === "task"
    );
    if (!project || !task) throw new Error("找不到本地任务");
    if (!variantMeta) await projectRepository.mutateProject(projectId, (current) => updateTask(current, taskId, (node) => ({ ...node, lastRunId: runId })));
    if (globalThis.jsbDesktop?.geminiBrowser && await browserSelected(sourceTaskId)) {
      try {
        await prepareBrowserTask(project, task, key, runId, variantMeta, agentTestRun);
      } catch (error) {
        throw Object.assign(new Error(error.message || "官网联动未就绪"), { reason: "manual_action_required" });
      }
      return;
    }
    conversationUrl = await resolveTaskExecutionUrl(project.graph, task) ?? await preferredMirrorRoot();
    let targetSiteId;
    if (await taskUsesChatOpensWorkProfile(project.graph, task)) targetSiteId = "chatopensWork";
    else if (await taskUsesGeminiMirrorSession(task)) targetSiteId = "geminiMirror";
    const standardChatOpens = providerIdForUrl(conversationUrl) === "chatopens" && !targetSiteId;
    if (standardChatOpens) {
      const scope = pendingScopes.get(key);
      if (scope?.runId === runId) scope.standardChatOpens = true;
    }
    const mapped = await tabRegistry.ensure(key, conversationUrl, targetSiteId, standardChatOpens);
    const actualConversationUrl = mapped.conversationUrl ?? conversationUrl;
    // v0.3.23：激活任务标签页——QQ 浏览器对后台标签页不注入 content_scripts 且页面可能被节流/丢弃，
    // 前台加载可确保自动注入在每次导航后重新生效（ChatOpens 根地址会自动跳转，跳转后脚本会丢失）。
    if (!agentTestRun) {
      try {
        await chrome.tabs.update(mapped.tabId, { active: true });
      } catch (e) {}
      jsbDiagWrite("bg", "executeTask \u6253\u5F00/\u590D\u7528\u6807\u7B7E\u9875\uff08\u5DF2\u6FC0\u6D3B\uff09", { tabId: mapped.tabId, requestedUrl: conversationUrl, actualUrl: actualConversationUrl });
    }
    await rememberActiveTab(key, mapped.tabId);
    if (!variantMeta) await persistAndBroadcast({ type: "TASK_STATUS", projectId, taskId, status: "sending" });
    if (!standardChatOpens) {
      await waitForTabReady(mapped.tabId);
      const currentTab = await chrome.tabs.get(mapped.tabId);
      if (providerIdForUrl(conversationUrl) === "gemini" && isGeminiLoginUrl(currentTab?.url)) {
        const loginError = new Error("内置 Gemini 尚未登录，任务未发送。若 Google 拦截登录，可用顶部「Gemini 官网 ↗」手动聊天。官网登录不会同步到画境");
        loginError.reason = "login_required";
        throw loginError;
      }
      await tabRegistry.assertExpected(mapped.tabId, mapped.conversationUrl);
    }
    // [升级] 参考图收集已抽成 collectTaskReferenceImages（与「带参考图增强」共用同一份逻辑）。
    const transferScope=pendingScopes.get(key);
    if (transferScope?.runId !== runId || !queue.running.includes(key)) return;
    transferScope.transferRoute=(targetSiteId || providerIdForUrl(conversationUrl))+" · "+new URL(actualConversationUrl).hostname;
    transferScope.boundTab=mapped.tabId;
    if(variantMeta)transferScope.parentTaskId=variantMeta.parentTaskId;
    transferScope.initialUrl=actualConversationUrl;
    transferScope.profile=targetSiteId || providerIdForUrl(conversationUrl);
    const { inputs, images, refMode, globalMissing } = await collectTaskReferenceImages(project.graph, sourceTaskId, transferScope);
    const text = inputs.filter((input) => input.node.kind === "text" || input.node.kind === "text_result").map((input) => input.node.kind === "text" || input.node.kind === "text_result" ? input.node.text : "").filter(Boolean);
    if (refMode === "global" && globalMissing) {
      throw new Error("该任务已选择“全局参考图”，但尚未设置：请打开画布右上角“适配/备份”面板，在“全局参考图”里选择图片后再运行。");
    }
    // 诊断：任务没有关联任何图片，但画布上存在图片节点时，直接报错并说明原因，
    // 避免只把文字发出去、图片被遗漏，导致任务卡在“生成中”。
    // v0.3.28 例外：续对话任务（复用上一轮上下文、只发文字改图）与全局参考图任务不在此列。
    const skipOrphanCheck = globalThis.__jsbFeaturesPolicy?.shouldSkipOrphanImageCheck({
      refMode,
      hasConversationParent: Boolean(task.conversationParentTaskId)
    }) ?? false;
    const officialGemini = providerIdForUrl(conversationUrl) === "gemini";
    let geminiOutput = "auto";
    if (officialGemini && !variantMeta) {
      const modeKey = `taskGeminiOutput:${sourceTaskId}`;
      const providerKey = `taskAiProvider:${sourceTaskId}`;
      const pref = await chrome.storage.local.get([providerKey, modeKey, "preferredAiProvider"]);
      const effectiveGemini = pref[providerKey] === "gemini" || (!pref[providerKey] && pref.preferredAiProvider === "gemini");
      if (effectiveGemini && ["text", "image"].includes(pref[modeKey])) {
        geminiOutput = pref[modeKey];
      }
    }
    if (images.length === 0 && !skipOrphanCheck && geminiOutput !== "text") {
      const orphanImageNodes = project.graph.nodes.filter(
        (node) => node.kind === "image" || node.kind === "file"
      );
      if (orphanImageNodes.length > 0) {
        throw new Error(
          `任务未关联到任何图片：画布上有 ${orphanImageNodes.length} 张图片，但都没有连线到该任务节点。请把图片节点连到任务的输入端口（或把图片直接拖到任务节点上）后再运行。`
        );
      }
    }
    if (officialGemini) jsbDiagWrite("bg", "Gemini 任务输入核对", {
      promptLength: String(task.prompt || "").trim().length, connectedCount: text.length, imageCount: images.length,
      sameInput: text.length === 1 && text[0].trim() === String(task.prompt || "").trim(), geminiOutput
    });
    const message = {
      type: "EXECUTE_IN_CHATOPENS",
      projectId,
      taskId,
      runId,
      transfer: true,
      ...(officialGemini ? { geminiOutput } : {}),
      expectedConversationUrl: standardChatOpens ? mapped.entryUrl ?? conversationUrl : actualConversationUrl,
      uiAdapterProfile: targetSiteId === "geminiMirror" ? "geminiMirror" : targetSiteId === "chatopensWork" ? "chatopensWork" : "chatopens",
      prompt: variantMeta
        ? composeAspectVariantPrompt(task, text, variantMeta.ratio, variantMeta.transparentBackground)
        : composeTaskPrompt({
          // 仅合并「一条连线文字」和「一份任务正文」完全相同的情况。
          connectedText: providerIdForUrl(conversationUrl) === "gemini"
            && text.length === 1 && typeof text[0] === "string"
            && text[0].trim() && text[0].trim() === String(task.prompt || "").trim()
            ? [] : text,
          prompt: task.prompt,
          aspectRatio: task.aspectRatio ?? "auto",
          aspectRatioEnabled: geminiOutput !== "text" && (task.aspectRatioEnabled ?? false),
          transparentBackground: geminiOutput !== "text" && (task.transparentBackground ?? false)
        }),
      images
    };
    if (pendingScopes.get(key)!==transferScope || !queue.running.includes(key)) return;
    globalThis.__hjMedia.preflight(message.prompt,images.length,Boolean(task.conversationParentTaskId || task.conversationUrl));
    transferScope.snapshot=globalThis.__hjMedia.snapshot(task,message.prompt,images,transferScope.transferRoute,geminiOutput);
    if(variantMeta) Object.assign(transferScope.snapshot,{ratio:variantMeta.ratio,transparent:Boolean(variantMeta.transparentBackground)});
    transferProgress(transferScope,"ready",0,images.length,{ms:transferScope.prepareMs});
    jsbDiagWrite("bg", "\u53D1\u9001 EXECUTE_IN_CHATOPENS \u5230 tab " + mapped.tabId, { conversationUrl, promptLen: (message.prompt || "").length, imageCount: message.images.length, uiAdapterProfile: message.uiAdapterProfile });
    if (standardChatOpens) {
      const isCurrent = () => queue.running.includes(key) && pendingScopes.get(key)?.runId === runId;
      await sendReadyChatOpensTask(chrome.tabs, mapped.tabId, message, {
        isCurrent,
        onInteractiveWait: async (waitReason) => {
          if (variantMeta || !isCurrent()) return;
          const detailByReason = {
            login_required: "等待 ChatOpens 完成登录，请在任务网页登录后自动继续（尚未发送）",
            verification_required: "等待 ChatOpens 完成安全验证，完成后将自动继续（尚未发送）",
            manual_action_required: "等待 ChatOpens 聊天页，请在任务网页选择节点（尚未发送）"
          };
          await persistAndBroadcast({
            type: "TASK_STATUS",
            projectId,
            taskId,
            status: "sending",
            detail: detailByReason[waitReason] || "等待 ChatOpens 页面就绪（尚未发送）"
          });
        },
        onSubmitAttempt: () => {
          pendingScopes.get(key).standardChatOpensDispatched = true;
          if (agentTestRun) agentTestSubmissionStates.set(key, "submitted");
        }
      });
      jsbDiagWrite("bg", "ChatOpens 聊天页已接单，等待实际发送确认", { tabId: mapped.tabId });
    } else {
      if (officialGemini) {
        const live = pendingScopes.get(key);
        if (live?.runId !== runId || !queue.running.includes(key)) return;
        live.geminiDispatched = true;
      }
      transferScope.siteDispatched=true;
      const receipt = await sendWithCurrentChatOpensAdapter(chrome.tabs, chrome.scripting, mapped.tabId, message, {
        allowResend: !agentTestRun && !officialGemini,
        onSubmitAttempt: agentTestRun ? () => agentTestSubmissionStates.set(key, "submitted") : undefined
      });
      if (officialGemini) {
        if (!queue.running.includes(key) || pendingScopes.get(key)?.runId !== runId) return;
        if (receipt?.accepted !== true || receipt.runId !== runId) {
          const rejected = receipt?.accepted === false;
          throw Object.assign(new Error(rejected
            ? "Gemini 页面未接受本次任务，请核对打开的会话"
            : "无法确认 Gemini 是否接单，请核对原会话，避免重复发送"), {
            reason: rejected ? "manual_action_required" : "submission_unconfirmed"
          });
        }
        // 接单只说明脚本开始运行。确认网页出现本次提问后才显示生成中。
        return;
      }
      jsbDiagWrite("bg", "EXECUTE_IN_CHATOPENS \u5DF2\u53D1\u9001\uff0c\u7B49\u5F85\u9875\u9762\u56DE\u62A5", { tabId: mapped.tabId });
      if (!variantMeta) await persistAndBroadcast({ type: "TASK_STATUS", projectId, taskId, status: "generating" });
    }
  } catch (error) {
    const reason = error instanceof ConversationUnavailableError ? "conversation_unavailable" : deriveTaskErrorReason(error);
    const detail = (error instanceof Error ? error.message : "\u4EFB\u52A1\u542F\u52A8\u5931\u8D25") + (conversationUrl ? " | \u76EE\u6807URL=" + conversationUrl : "");
    const classification = agentTestRun ? "non-recoverable" : classifyTaskError(reason, error);
    let autoRetryScheduled = false;
    let sequentialEvent = null;
    jsbDiagWrite("bg", "executeTask \u5931\u8D25: " + reason, { conversationUrl, error: error instanceof Error ? error.message : String(error) });
    if (typeof jsbFailureDiagWrite === "function") jsbFailureDiagWrite({
      src: "bg", stage: "execute-task", reason,
      provider: providerIdForUrl(conversationUrl), projectId, taskId, runId,
      expectedUrl: conversationUrl,
      detail: error instanceof Error ? error.message : String(error),
      recoverable: classification === "recoverable"
    });
    const handled = await updateScheduler(async () => {
      if (!queue.running.includes(key) || pendingScopes.get(key)?.runId !== runId) return false;
      clearTaskTimeoutAlarm(key);
      const scope = pendingScopes.get(key);
      queue = fail(queue, key, reason);
      if (classification === "recoverable") autoRetryScheduled = await scheduleAutomaticRetry(key, scope, reason, detail);
      if (typeof recoverableTransfers !== "undefined" && scope?.snapshot
        && RESULT_RECOVERY_REASONS.has(reason)) {
        if (recoverableTransfers.size>=64) recoverableTransfers.delete(recoverableTransfers.keys().next().value);
        recoverableTransfers.set(key,{scope,until:Date.now()+86400000});
        transferProgress(scope,"waiting",0,0);
      }
      if (!autoRetryScheduled) retryStates.delete(key);
      pendingScopes.delete(key);
      if (!autoRetryScheduled) sequentialEvent = await advanceSequentialBatch(key, "failed", reason);
      // 可手动恢复的失败（登录/验证码/选节点等）只移除“运行中”标记，
      // 保留网页标签映射，允许“刷新源页并回传”定位页面并重新发送。
      if (autoRetryScheduled) await removeActiveScopeButKeepTab(key);
      else if (RECOVERABLE_FAIL_REASONS.has(reason)) await removeActiveScopeKeepSourceState(key);
      else await removeActiveScope(key);
      return true;
    });
    if (!handled) return;
    if (sequentialEvent) await broadcastSequentialBatchChange(sequentialEvent);
    if (variantMeta) {
      await updateScheduler(async () => {
        aspectVariantTasks.delete(key);
      });
      jsbDiagWrite("bg", "比例变体启动失败", { projectId, taskId, parentTaskId: variantMeta.parentTaskId, ratio: variantMeta.ratio, reason });
      await notifyAspectVariant(projectId, variantMeta, `变体 ${variantMeta.ratio} 失败：${error instanceof Error ? error.message : "任务启动失败"}`);
    } else {
      await persistAndBroadcast({
        type: "TASK_ERROR",
        projectId,
        taskId,
        reason,
        detail
      });
      // [FIX] retryStates 若已被取消/重试路径提前删除，retryAt 为 undefined，
      // `undefined - Date.now()` 得到 NaN，用户界面会显示「将在 NaN 秒后自动重试」。
      const retryWaitMs = Number(retryStates.get(key)?.retryAt) || Date.now();
      if (autoRetryScheduled) await persistAndBroadcast({ type: "TASK_STATUS", projectId, taskId, status: "queued", detail: `\u5DF2\u89C6\u4E3A\u53EF\u6062\u590D\u9519\u8BEF\uFF0C\u5C06\u5728 ${Math.max(0, Math.ceil((retryWaitMs - Date.now()) / 1000))} \u79D2\u540E\u81EA\u52A8\u91CD\u8BD5` });
    }
  }
}
const TASK_TIMEOUT_MS = 90 * 60 * 1000;
/** 后台向画布广播消息的等待上限（毫秒），避免接收方不回执时挂死调度串行链。 */
const BROADCAST_TIMEOUT_MS = 10_000;
// 统一失败入口：把卡住/失效的 running 任务移出队列并清理相关状态，
// 供 tab 关闭、超时、启动自愈、重置队列等场景复用。
async function failStuckTask(key, reason, detail) {
  if (pendingScopes.get(key)?.geminiBrowser) {
    reason = "manual_action_required";
    detail = "官网联动已过期。请先核对网页，画境不会自动重发";
  }
  const variantMeta = aspectVariantTasks.get(key);
  const resultRecovery = RESULT_RECOVERY_REASONS.has(reason);
  const classification = pendingScopes.get(key)?.agentTest === true ? "non-recoverable" : classifyTaskError(reason, detail);
  let autoRetryScheduled = false;
  let sequentialEvent = null;
  const handled = await updateScheduler(async () => {
    if (!queue.running.includes(key)) return false;
    clearTaskTimeoutAlarm(key);
    const scope = pendingScopes.get(key) ?? parseTaskScopeKey(key);
    queue = fail(queue, key, reason);
    if (classification === "recoverable") autoRetryScheduled = await scheduleAutomaticRetry(key, scope, reason, detail);
    if (!autoRetryScheduled) retryStates.delete(key);
    pendingScopes.delete(key);
    if (resultRecovery) await removeActiveScopeKeepSourceState(key);
    else {
      await removeActiveScope(key);
      await tabRegistry.close(key);
    }
    if (scope && variantMeta) {
      if (!autoRetryScheduled && !resultRecovery) aspectVariantTasks.delete(key);
      if (autoRetryScheduled || resultRecovery) return true;
      jsbDiagWrite("bg", "比例变体异常结束", { projectId: scope.projectId, taskId: scope.taskId, parentTaskId: variantMeta.parentTaskId, ratio: variantMeta.ratio, reason });
      void notifyAspectVariant(scope.projectId, variantMeta, `变体 ${variantMeta.ratio} 失败：${detail}`);
    } else if (scope) {
      if (typeof jsbFailureDiagWrite === "function") jsbFailureDiagWrite({
        src: "bg", stage: "fail-stuck-task", reason,
        projectId: scope.projectId, taskId: scope.taskId, runId: scope.runId,
        detail: String(detail || ""), recoverable: classification === "recoverable"
      });
      await persistAndBroadcast({
        type: "TASK_ERROR",
        projectId: scope.projectId,
        taskId: scope.taskId,
        reason,
        detail
      });
      if (autoRetryScheduled) await persistAndBroadcast({ type: "TASK_STATUS", projectId: scope.projectId, taskId: scope.taskId, status: "queued", detail: "\u5DF2\u89C6\u4E3A\u53EF\u6062\u590D\u9519\u8BEF\uFF0C\u5C06\u81EA\u52A8\u91CD\u8BD5" });
      if (!autoRetryScheduled && !resultRecovery) sequentialEvent = await advanceSequentialBatch(key, "failed", reason);
    }
    return true;
  });
  if (sequentialEvent) await broadcastSequentialBatchChange(sequentialEvent);
  return handled;
}
/**
 * 统一兜底：把「不关心返回值」的异步任务接上错误处理。
 * [FIX] 代码里大量 `void asyncFn()` 只表示不关心结果，并不处理拒绝；
 * 后台运行时没有任何 unhandledrejection 兜底，一次异常就会污染诊断日志。
 * @param {unknown} work Promise 或任意值
 * @param {string} label 诊断日志标签
 */
function runSafe(work, label) {
  Promise.resolve(work).catch((error) => {
    jsbDiagWrite("bg", label || "后台异步任务失败", { error: error instanceof Error ? error.message : String(error) });
  });
}

async function startWaitingTasks() {
  if (QUEUE_PAUSED) return;
  // v0.3.28：限流暂停期间不派发新任务（已在运行的任务不受影响），等冷却到期自动恢复。
  try {
    const pauseState = await chrome.storage.session.get("rateLimitPausedUntil");
    const pausedUntil = Number(pauseState?.rateLimitPausedUntil) || 0;
    if (pausedUntil > Date.now()) return;
  } catch (e) {}
  const restorePending = schedulerRestorePending;
  const restoredRunning = new Set(restorePending ? queue.running : []);
  schedulerRestorePending = false;
  queue = advance(queue);
  const running = new Set(queue.running);
  const state = await chrome.storage.session.get(["activeTaskScopes", "activeTaskMonitors"]);
  const active = new Map(
    Array.isArray(state.activeTaskScopes) ? state.activeTaskScopes : []
  );
  const monitors = new Map(
    Array.isArray(state.activeTaskMonitors) ? state.activeTaskMonitors : []
  );
  // [FIX] 执行上下文缺失的任务原先被静默跳过：它仍占着队列槽位却永远不会被执行，
  // 界面上一直显示「排队中」，只能靠手动清空队列解除。这里收集后转失败态。
  const orphanKeys = [];
  const unconfirmedKeys = [];
  const dispatchedKeys = [];
  for (const key of running) {
    const scope = pendingScopes.get(key);
    if (!scope) {
      orphanKeys.push({
        key,
        reason: restorePending && restoredRunning.has(key) ? "submission_unconfirmed" : "invalid_scope"
      });
      continue;
    }
    // A live dispatch already owns this slot. Its submitted state is not a restart-recovery signal.
    if (!restorePending && active.has(key)) continue;
    if (scope.agentTest === true && agentTestSubmissionStates.get(key) !== "not_submitted") {
      unconfirmedKeys.push(key);
      continue;
    }
    if (restorePending && restoredRunning.has(key)) {
      const monitor = monitors.get(key);
      const monitorCanResume = monitor?.projectId === scope.projectId
        && monitor?.taskId === scope.taskId
        && typeof monitor.expectedConversationUrl === "string"
        && Boolean(providerIdForUrl(monitor.expectedConversationUrl))
        && Number.isInteger(monitor.previousAssistantTurnCount)
        && monitor.previousAssistantTurnCount >= 0
        && typeof scope.runId === "string"
        && monitor.runId === scope.runId
        && typeof monitor.deliveryId === "string"
        && Boolean(monitor.deliveryId);
      if (monitorCanResume) {
        if (!runningStartedAt.has(key)) runningStartedAt.set(key, Date.now());
        continue;
      }
      unconfirmedKeys.push(key);
      continue;
    }
    active.set(key, scope.projectId);
    dispatchedKeys.push(key);
  }
  // [FIX] activeTaskScopes 的读-改-写统一走 activeTabWrites 这把锁，
  // 原先派发侧（此处）与清理侧（removeActiveScope）用两条互不相干的串行队列，
  // 交叉执行会丢失更新，进而让任务永久占用并发槽且不执行。
  const scopeOf = new Map(dispatchedKeys.map((key) => [key, pendingScopes.get(key)?.projectId]));
  await activeTabWrites.run("active-tabs", async () => {
    const latest = await chrome.storage.session.get("activeTaskScopes");
    const merged = new Map(Array.isArray(latest.activeTaskScopes) ? latest.activeTaskScopes : []);
    for (const [key, projectId] of scopeOf) merged.set(key, projectId);
    await chrome.storage.session.set({ activeTaskScopes: [...merged] });
  });
  dispatchedKeys.forEach((key, index) => {
    const scope = pendingScopes.get(key);
    if (!scope) return;
    // [升级] 记录派发时间，供队列看门狗判断是否已超出总时限。
    if (!runningStartedAt.has(key)) runningStartedAt.set(key, Date.now());
    const launch = () => runSafe(
      executeTask(scope.projectId, scope.taskId, scope.runId, scope.agentTest === true),
      `派发任务异常: ${String(key).slice(0, 60)}`
    );
    if (index > 0 && dispatchedKeys.length > 1 && scope.agentTest !== true) {
      setTimeout(() => {
        if (!queue.running.includes(key) || pendingScopes.get(key)?.runId !== scope.runId) return;
        launch();
      }, index * 2500);
      return;
    }
    launch();
  });
  // 放到锁外延迟执行，避免在 updateScheduler 内部重入 schedulerWrites 造成自锁。
  for (const { key, reason } of orphanKeys) {
    const detail = reason === "submission_unconfirmed"
      ? "应用重启时任务仍处于运行中；为避免重复生图，已停止自动重新提交，请只回收原对话中已有的结果"
      : "任务缺少执行上下文，已移出队列";
    runSafe(failStuckTask(key, reason, detail), "清理孤儿任务失败");
  }
  for (const key of unconfirmedKeys) {
    runSafe(
      failStuckTask(key, "submission_unconfirmed", "应用重启时任务仍处于运行中；为避免重复生图，已停止自动重新提交，请只回收原对话中已有的结果"),
      "恢复任务时避免重复提交失败"
    );
  }
}
  async function updateScheduler(work) {
    return schedulerWrites.run("scheduler", async () => {
      await schedulerReady;
      const beforeSignature = queueSnapshotSignature();
      const result = await work();
      // [FIX] 先派发再持久化：旧顺序会把「waiting→running」的迁移漏掉一拍，
      // 冷启动恢复时把已在跑的任务又派发一次，白白消耗额度。
      // [FIX] 两者都兜住异常：一次 session 写入失败不应让整条调度链停摆。
      try {
        await startWaitingTasks();
      } catch (error) {
        jsbDiagWrite("bg", "派发任务失败", { error: error instanceof Error ? error.message : String(error) });
      }
      try {
        await saveScheduler();
      } catch (error) {
        jsbDiagWrite("bg", "调度快照持久化失败", { error: error instanceof Error ? error.message : String(error) });
      }
      // [TRI] 每次调度状态变更后 reconcile 心跳：任务起来时开，全部结束即关。
      reconcileLongTaskKeepAlive();
      if (beforeSignature !== queueSnapshotSignature()) scheduleQueueChangedBroadcast();
      return result;
    });
  }
void schedulerReady.then(() => schedulerWrites.run("scheduler", startWaitingTasks)).catch(() => {});
async function senderMayReportTask(message, senderTab, key) {
  if (typeof geminiBrowserRuns !== "undefined" && geminiBrowserRuns.has(key)) return false;
  const pinned = typeof transferSource==="function" ? transferSource(key) : typeof pendingScopes !== "undefined" && pendingScopes.get(key);
  if (pinned?.boundTab && (pinned.boundTab !== senderTab?.id || !message.runId || message.runId !== pinned.runId)) return false;
  if (pinned?.boundTab && ["HJ_STAGE","HJ_PREVIEW","TASK_RESULT"].includes(message.type)) {
    if(pinned.pinnedDelivery && message.deliveryId!==pinned.pinnedDelivery)return false;
    const confirmed=pinned.confirmedUrl;
    if(confirmed && !expectedAiConversationMatches(senderTab.url,confirmed)
      && !globalThis.__jsbChatOpensPolicy?.isPromotedConversationTransition?.(confirmed,senderTab.url))return false;
    if(message.conversationUrl && !expectedAiConversationMatches(senderTab.url,message.conversationUrl)
      && !globalThis.__jsbChatOpensPolicy?.isPromotedConversationTransition?.(message.conversationUrl,senderTab.url))return false;
  }
  if (!senderTab?.id || !senderTab.url) return false;
  const mapped = tabRegistry.taskTabs.get(key);
  if (tabRegistry.ownsTab(key, senderTab.id)) {
    if (mapped?.conversationUrl && providerIdForUrl(mapped.conversationUrl) === "chatopens") {
      return sameAiProvider(senderTab.url, mapped.conversationUrl);
    }
    return mapped?.conversationUrl
      ? expectedAiConversationMatches(senderTab.url, mapped.conversationUrl)
      : Boolean(providerIdForUrl(senderTab.url));
  }
  const state = await chrome.storage.session.get("activeTaskTabs");
  const activeTabs = new Map(Array.isArray(state.activeTaskTabs) ? state.activeTaskTabs : []);
  if (activeTabs.get(key) === senderTab.id) return Boolean(providerIdForUrl(senderTab.url));
  // Service worker/tab registry may have restarted while the AI was generating. In that case, allow the content script
  // that still knows this exact project/task pair to return a late result from the same AI provider.
  const project = await projectRepository.loadProject(message.projectId);
  const variantMeta = aspectVariantTasks.get(key);
  const sourceTaskId = variantMeta?.parentTaskId ?? message.taskId;
  const task = project?.graph.nodes.find((node) => node.id === sourceTaskId && node.kind === "task");
  if (!project || !task) return false;
  const expected = await resolveTaskExecutionUrl(project.graph, task) ?? message.conversationUrl;
  return expected ? expectedAiConversationMatches(senderTab.url, expected) : Boolean(providerIdForUrl(senderTab.url));
}
async function handleAspectVariantMessage(message, senderTab, key, variantMeta) {
  if (!await senderMayReportTask(message, senderTab, key)) {
    jsbDiagWrite("bg", "任务结果回传因来源校验被拒绝", {
      taskId: message.taskId,
      tabId: senderTab?.id,
      provider: providerIdForUrl(senderTab?.url)
    });
    return false;
  }
  const conversationUrl = resolveTaskConversationUrl(message, senderTab?.url);
  return updateScheduler(async () => {
    const scope = pendingScopes.get(key);
    if (message.runId && scope?.runId && message.runId !== scope.runId) return false;
    const project = await projectRepository.loadProject(message.projectId);
    const parent = project?.graph.nodes.find((node) => node.id === variantMeta.parentTaskId && node.kind === "task");
    if (!parent) return false;
    if (message.type === "TASK_ERROR") {
      if (scope?.snapshot && RESULT_RECOVERY_REASONS.has(message.reason) && typeof recoverableTransfers!=="undefined") {
        if(recoverableTransfers.size>=64)recoverableTransfers.delete(recoverableTransfers.keys().next().value);
        recoverableTransfers.set(key,{scope,until:Date.now()+86400000});
      }
      queue = fail(queue, key, message.reason);
      pendingScopes.delete(key); clearTaskTimeoutAlarm(key);
      if (!RESULT_RECOVERY_REASONS.has(message.reason)) {
        await removeActiveScope(key); aspectVariantTasks.delete(key);
      }
      await notifyAspectVariant(message.projectId, variantMeta, `变体 ${variantMeta.ratio}：${message.detail || message.reason}`);
      return true;
    }
    if (!message.images?.length) return false;
    // Persist directly through the same repository as ordinary results. A DOM drop
    // acknowledgement or downloads API acceptance is not a durable canvas receipt.
    await projectWrites.run(message.projectId, async () => {
      await projectRepository.mutateProject(message.projectId, async (current) => {
        if (current.graph.nodes.some((node) => node.variantTaskId === message.taskId && node.variantDeliveryId === message.deliveryId)) return current;
        let graph = current.graph;
        const source=scope || (typeof transferSource==="function" && transferSource(key));
        for (const [resultIndex,image] of message.images.entries()) {
          const assetId = await projectRepository.saveAsset(globalThis.__hjSpool?.blobFor(image) || decodeBase64(image.base64, image.mimeType));
          graph = appendResult(graph, variantMeta.parentTaskId, assetId);
          graph = { ...graph, nodes: graph.nodes.map((node) => node.assetId === assetId ? {
            ...node, title: `${variantMeta.parentTaskName || "生图任务"}·${variantMeta.ratio}`,
            resultIndex,sourceKind:image.sourceKind,resultHash:image.sha256,
            ...(source?.snapshot && source.runId===message.runId ? {generationSnapshot:source.snapshot}:{}),
            variantTaskId: message.taskId, variantDeliveryId: message.deliveryId,
            variantRunId: message.runId, variantConversationUrl: conversationUrl
          } : node) };
        }
        return { ...current, graph, updatedAt: Date.now() };
      });
    });
    const ack=await broadcast({ ...message, conversationUrl, persisted: true });
    if(!resultDeliveryPolicy.isCanvasQueuedAck(ack))return false;
    const failed = { ...queue.failed }; delete failed[key];
    queue = advance({ ...queue, failed, running: queue.running.filter((id) => id !== key),
      waiting: queue.waiting.filter((id) => id !== key),
      completed: [...new Set([...queue.completed, key])].slice(-COMPLETED_HISTORY_LIMIT) });
    pendingScopes.delete(key); clearTaskTimeoutAlarm(key); clearTaskRetryAlarm(key);
    retryStates.delete(key); noteTaskSuccess(key);
    await removeActiveScope(key); aspectVariantTasks.delete(key);
    await recordDailyStats(message);
    return true;
  });
}
async function handlePageTaskMessage(message, senderTab, rejectionContext) {
  await schedulerReady;
  const normalizedMessage = {
    ...message,
    images: Array.isArray(message.images) ? message.images : [],
    responseText: typeof message.responseText === "string" ? message.responseText : ""
  };
  message = normalizedMessage;
  const resultStartedAt = Date.now();
  const resultFailureContext = rejectionContext && typeof rejectionContext === "object" ? rejectionContext : {};
  let resultRejectionCode = "";
  const rejectResult = (stage, reason, details = {}, label = "任务结果回传拒绝", recordReturnTrace = true) => {
    if (message.type === "TASK_RESULT") {
      resultRejectionCode = reason;
      if (rejectionContext && typeof rejectionContext === "object") rejectionContext.code = reason;
      if (recordReturnTrace) void jsbReturnTraceWrite({
        deliveryId: message.deliveryId,
        stage,
        durationMs: Math.max(0, Date.now() - resultStartedAt),
        outcome: "rejected",
        errorCode: reason
      });
      jsbDiagWrite("bg", label, {
        projectId: message.projectId,
        taskId: message.taskId,
        runId: message.runId,
        deliveryId: message.deliveryId,
        stage,
        reason,
        durationMs: Math.max(0, Date.now() - resultStartedAt),
        ...details
      });
    }
    return false;
  };
  if (message.type === "TASK_RESULT" && message.images.some((image) => !image || (!globalThis.__hjSpool?.blobFor(image) && (typeof image.base64 !== "string" || !image.base64)) || !/^image\//.test(image.mimeType || ""))) {
    return rejectResult("payload-validation", "INVALID_IMAGE_PAYLOAD");
  }
  const key = createTaskScopeKey(message.projectId, message.taskId);
  const variantMeta = aspectVariantTasks.get(key);
  if (variantMeta) {
    const accepted = await handleAspectVariantMessage(message, senderTab, key, variantMeta);
    return accepted ? true : rejectResult("variant-result", "VARIANT_RESULT_REJECTED");
  }
  if (message.type === "TASK_RESULT" && message.taskId.startsWith("variant-") && message.deliveryId) {
    const project = await projectRepository.loadProject(message.projectId);
    const receipt = project?.graph.nodes.find((node) => node.variantTaskId === message.taskId
      && node.variantDeliveryId === message.deliveryId && node.variantRunId === message.runId);
    if (receipt && resultDeliveryPolicy.sameConversation(senderTab?.url, receipt.variantConversationUrl)) return true;
  }
  // browserScope comes only from the main process event handler, never from the message payload.
  const browserScope = rejectionContext?.browserScope;
  const browserAuthorized = browserScope && browserScope === geminiBrowserRuns.get(key)
    && browserScope === pendingScopes.get(key) && browserScope.runId === message.runId
    && browserScope.browserDelivery === message.deliveryId && queue.running.includes(key);
  if (browserScope ? !browserAuthorized : !await senderMayReportTask(message, senderTab, key)) {
    return rejectResult("sender-validation", "SENDER_NOT_ALLOWED", {
      tabId: senderTab?.id,
      provider: providerIdForUrl(senderTab?.url)
    }, "任务结果回传因来源校验被拒绝");
  }
  const conversationUrl = resolveTaskConversationUrl(message, senderTab?.url);
  if (conversationUrl && !browserAuthorized) tabRegistry.updateConversation(key, conversationUrl);
  const recoveryScope = pendingScopes.get(key);
  if (message.type === "TASK_ERROR" && queue.failed?.[key] === "submission_unconfirmed"
    && recoveryScope?.resultOnlyRecovery === true) {
    return updateScheduler(async () => {
      const currentScope = pendingScopes.get(key);
      if (!queue.running.includes(key) || queue.failed?.[key] !== "submission_unconfirmed"
        || currentScope?.resultOnlyRecovery !== true || currentScope.runId !== message.runId
        || currentScope.deliveryId !== message.deliveryId) return false;
      queue = advance({ ...queue, running: queue.running.filter((runningKey) => runningKey !== key) });
      pendingScopes.delete(key);
      clearTaskTimeoutAlarm(key);
      await removeActiveScopeKeepSourceState(key);
      return true;
    });
  }
  if (message.type === "TASK_RESULT" && providerIdForUrl(conversationUrl) === "chatopens" && message.images.length === 0 && globalThis.__jsbChatOpensPolicy?.isTemporaryProgressText({ provider: "chatopens", text: message.responseText })) {
    await persistAndBroadcast({
      type: "TASK_STATUS",
      projectId: message.projectId,
      taskId: message.taskId,
      status: "generating",
      detail: "ChatOpens 正在处理图片，等待实际生成结果",
      conversationUrl
    });
    return rejectResult("temporary-progress", "TEMPORARY_PROGRESS_TEXT");
  }
  let sequentialEvent = null;
  let autoRetryScheduled = false;
  const handled = await updateScheduler(async () => {
    const project = await projectRepository.loadProject(message.projectId);
    const task = project?.graph.nodes.find((node) => node.id === message.taskId && node.kind === "task");
    if (!project) return rejectResult("task-lookup", "PROJECT_MISSING");
    if (!task) return rejectResult("task-lookup", "TASK_MISSING");
    const scope = pendingScopes.get(key);
    if (browserAuthorized && (scope !== browserScope || !queue.running.includes(key) || task.lastRunId !== message.runId)) {
      return rejectResult("run-validation", "STALE_BROWSER_RUN");
    }
    if (queue.failed?.[key] === "submission_unconfirmed" && !scope?.resultOnlyRecovery) return rejectResult("recovery-scope", "RECOVERY_SCOPE_MISSING");
    if (scope?.resultOnlyRecovery && message.type === "TASK_RESULT" && message.images.length === 0) return rejectResult("recovery-scope", "RECOVERY_REQUIRES_IMAGE");
    const currentRunId = scope?.runId || task.lastRunId;
    if (message.runId && currentRunId && message.runId !== currentRunId) return rejectResult("run-validation", "STALE_RUN");
    const lateConversationResult = message.type === "TASK_RESULT" && message.images.length > 0
      && queue.failed?.[key] === "conversation_unavailable";
    const lateSubmissionResult = message.type === "TASK_RESULT" && message.images.length > 0
      && queue.failed?.[key] === "submission_unconfirmed";
    const duplicateResult = message.type === "TASK_RESULT" && message.deliveryId && task.lastDeliveryId === message.deliveryId;
    if (duplicateResult) {
      const response = await broadcast({
        ...message,
        conversationUrl,
        persisted: true,
        resultMetadata: taskResultMetadata(project, message)
      });
      if (!resultDeliveryPolicy.isCanvasQueuedAck(response)) return rejectResult("canvas-ack", "CANVAS_ACK_MISSING");
      if (!queue.running.includes(key) && !RESULT_RECOVERY_REASONS.has(queue.failed?.[key]) && !lateConversationResult) return true;
    }
    // A late successful result is allowed to rescue a task that was previously marked failed because a DOM confirmation
    // selector changed. Conversely, a late error must never overwrite a completed result.
    if (message.type === "TASK_ERROR" && task.status === "completed") {
      if (queue.running.includes(key)) {
        queue = complete(queue, key);
        pendingScopes.delete(key);
        clearTaskTimeoutAlarm(key);
        clearTaskRetryAlarm(key);
        retryStates.delete(key);
        noteTaskSuccess(key);
        sequentialEvent = await advanceSequentialBatch(key, "completed");
        await removeActiveScope(key);
      }
      return true;
    }
    if (!scope && !queue.running.includes(key) && !RESULT_RECOVERY_REASONS.has(queue.failed?.[key]) && !lateConversationResult) return rejectResult("task-state", "TASK_INACTIVE");
    if (!duplicateResult) {
      try {
        const committed = { ...message, conversationUrl };
        delete committed.generationSnapshot;
        const origin=scope || (typeof transferSource==="function" && transferSource(key));
        if (origin?.snapshot && origin.runId===message.runId && message.type === "TASK_RESULT") committed.generationSnapshot=origin.snapshot;
        await persistAndBroadcast(committed, resultFailureContext);
      } catch (error) {
        if (message.type === "TASK_RESULT") {
          const errorName = typeof error?.name === "string" && /^[A-Za-z][A-Za-z0-9]*$/.test(error.name) ? error.name : "Error";
          const errorCode = typeof error?.code === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(error.code) ? error.code : undefined;
          const isCanvasAckFailure = resultFailureContext.failureStage === "canvas-ack";
          const reason = isCanvasAckFailure && resultFailureContext.failureReason === "CANVAS_ACK_MISSING"
            ? "CANVAS_ACK_MISSING"
            : isCanvasAckFailure ? "CANVAS_BROADCAST_FAILED" : "PROJECT_PERSIST_FAILED";
          rejectResult(isCanvasAckFailure ? "canvas-ack" : "project-persist", reason, { errorName, errorCode }, "任务结果回传拒绝", false);
        }
        throw error;
      }
    }
    if (queue.running.includes(key)) {
      const scope = pendingScopes.get(key) ?? parseTaskScopeKey(key);
      const startedAt = typeof runningStartedAt !== "undefined" ? (Number(runningStartedAt.get(key)) || 0) : 0;
      const durationMs = startedAt > 0 ? Math.max(0, Date.now() - startedAt) : 0;
      const retryCount = Number(retryStates.get(key)?.retryCount) || 0;
      if (message.type === "TASK_RESULT") queue = complete(queue, key);
      else queue = fail(queue, key, message.reason);
      if (message.type === "TASK_ERROR" && scope?.agentTest !== true && classifyTaskError(message.reason, message) === "recoverable") {
        autoRetryScheduled = await scheduleAutomaticRetry(key, scope, message.reason, message.detail);
      }
      const execProviderId = typeof providerIdForUrl === "function"
        ? (providerIdForUrl(conversationUrl || senderTab?.url) || "")
        : "";
      if (typeof providerHealthTracker !== "undefined" && execProviderId) {
        if (message.type === "TASK_RESULT") providerHealthTracker.recordSuccess(execProviderId, durationMs);
        else providerHealthTracker.recordFailure(execProviderId, message.reason, message);
      }
      if (!autoRetryScheduled && typeof recordTaskMetric === "function") {
        const clsInfo = message.type === "TASK_ERROR"
          ? globalThis.__jsbFailureClassifierPolicy?.classifyFailure?.(message.reason, message)
          : null;
        recordTaskMetric({
          taskKey: key,
          projectId: message.projectId,
          taskId: message.taskId,
          runId: message.runId || scope?.runId || "",
          provider: typeof providerIdForUrl === "function" ? (providerIdForUrl(conversationUrl || senderTab?.url) || "") : "",
          status: message.type === "TASK_RESULT" ? "completed" : "failed",
          errorCategory: clsInfo?.category || null,
          reason: message.type === "TASK_ERROR" ? (message.reason || null) : null,
          durationMs,
          retryCount,
          autoRecovered: message.type === "TASK_RESULT" && retryCount > 0,
          finishedAt: Date.now()
        });
      }
      if (message.type === "TASK_ERROR" && typeof jsbFailureDiagWrite === "function") {
        jsbFailureDiagWrite({
          src: "bg", stage: "task-error", reason: message.reason,
          provider: providerIdForUrl(conversationUrl || senderTab?.url),
          projectId: message.projectId, taskId: message.taskId,
          runId: message.runId, deliveryId: message.deliveryId,
          tabUrl: senderTab?.url, expectedUrl: conversationUrl,
          detail: message.detail, recoverable: autoRetryScheduled
        });
      }
      if (!autoRetryScheduled) retryStates.delete(key);
      pendingScopes.delete(key);
      clearTaskTimeoutAlarm(key);
      if (message.type === "TASK_RESULT") noteTaskSuccess(key);
      if (!autoRetryScheduled) sequentialEvent = await advanceSequentialBatch(key, message.type === "TASK_RESULT" ? "completed" : "failed", message.reason);
      // 成功或不可手动恢复的失败：彻底清理；可手动恢复的失败：保留标签页映射。
      if (message.type === "TASK_ERROR" && RESULT_RECOVERY_REASONS.has(message.reason)) await removeActiveScopeKeepSourceState(key);
      else if (message.type === "TASK_ERROR" && RECOVERABLE_FAIL_REASONS.has(message.reason) && !autoRetryScheduled) await removeActiveScopeKeepSourceState(key);
      else if (message.type === "TASK_RESULT" || !RECOVERABLE_FAIL_REASONS.has(message.reason) || !autoRetryScheduled) await removeActiveScope(key);
      else await removeActiveScopeButKeepTab(key);
    }
    if (message.type === "TASK_RESULT" && (RESULT_RECOVERY_REASONS.has(queue.failed?.[key]) || lateConversationResult || lateSubmissionResult)) {
      const failed = { ...queue.failed }; delete failed[key];
      queue = advance({ ...queue, failed, waiting: queue.waiting.filter((id) => id !== key),
        completed: [...new Set([...queue.completed, key])] });
      clearTaskTimeoutAlarm(key); clearTaskRetryAlarm(key); retryStates.delete(key);
      await removeActiveScope(key);
    }
    return true;
  });
  if (!handled) return resultRejectionCode ? false : rejectResult("scheduler", "RESULT_NOT_HANDLED");
  if (sequentialEvent) await broadcastSequentialBatchChange(sequentialEvent);
  // v0.3.28：任务因限流失败时，自动暂停队列派发一段时间并弹通知，避免连环浪费重试。
  if (message.type === "TASK_ERROR" && message.reason === "usage_limited") {
    const until = Date.now() + (globalThis.__jsbFeaturesPolicy?.rateLimitCooldownMs() ?? 10 * 60 * 1000);
    CONCURRENCY_COOLDOWN_UNTIL = until;
    try { await chrome.storage.session.set({ rateLimitPausedUntil: until }); } catch (e) {}
    try { chrome.alarms.create("jsb-rate-limit-resume", { when: until }); } catch (e) {}
    await broadcast({ type: "QUEUE_CHANGED", snapshot: queueSnapshotForDeck() });
    try {
      await chrome.notifications.create("jsb-rate-limit-paused", {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icon-128.png"),
        title: "已检测到平台限流",
        message: "任务队列已暂停，将在 " + new Date(until).toLocaleTimeString("zh-CN", { hour12: false }) + " 自动恢复派发。"
      });
    } catch (e) {}
    jsbDiagWrite("bg", "限流触发，队列已暂停", { resumeAt: new Date(until).toLocaleTimeString("zh-CN", { hour12: false }) });
  }
  // Hibernation and notifications happen only after the sender receives its ACK.
  return true;
}

async function cancelTaskKeyInScheduler(key) {
  const wasActive = queue.waiting.includes(key) || queue.running.includes(key) || pendingScopes.has(key) || retryStates.has(key);
  if (!wasActive) return { wasActive: false, cancelledScope: null, variantMeta: null, sequentialEvent: null };
  const cancelledScope = pendingScopes.get(key) ?? parseTaskScopeKey(key);
  if(cancelledScope?.runId)void globalThis.__hjSpool?.cleanup(r=>r.projectId===cancelledScope.projectId && r.taskId===cancelledScope.taskId && r.runId===cancelledScope.runId).catch(()=>{});
  const variantMeta = aspectVariantTasks.get(key) ?? null;
  let sequentialEvent = null;
  const batch = sequentialBatchForTaskKey(key);
  if (batch) {
    const stopped = { ...batch, status: "cancelled", updatedAt: Date.now(), lastFailureReason: "用户取消了当前任务" };
    sequentialBatches.set(stopped.batchId, stopped);
    sequentialEvent = { batch: stopped, progress: sequentialBatchPolicy.progress(stopped) };
  }
  clearTaskTimeoutAlarm(key);
  clearTaskRetryAlarm(key);
  retryStates.delete(key);
  const scope = cancelledScope ?? {};
  await tabRegistry.cancelGeneration(key, { projectId: scope.projectId, taskId: scope.taskId });
  queue = cancelTask(queue, key);
  pendingScopes.delete(key);
  aspectVariantTasks.delete(key);
  await removeActiveScope(key);
  await tabRegistry.close(key);
  return { wasActive: true, cancelledScope, variantMeta, sequentialEvent };
}


export {
  AGENT_TEST_SITES,
  ASPECT_VARIANT_META_KEY,
  ASPECT_VARIANT_RATIOS,
  BROADCAST_TIMEOUT_MS,
  CONCURRENCY_COOLDOWN_UNTIL,
  EFFECTIVE_CONCURRENCY,
  HEAL_STATS,
  MAX_CONCURRENCY,
  QUEUE_PAUSED,
  TASK_TIMEOUT_MS,
  acceptedRunTokens,
  advance,
  advanceSequentialBatch,
  agentTestApprovals,
  agentTestProjectWrites,
  agentTestRunKeys,
  agentTestSubmissionStates,
  applyRateLimitBackoff,
  aspectVariantTasks,
  broadcast,
  broadcastSequentialBatchChange,
  browserSelected,
  browserTarget,
  bytesToBase64,
  cancelTask,
  cancelTaskKeyInScheduler,
  clearRateLimitCooldown,
  clearTaskRetryAlarm,
  clearTaskTimeoutAlarm,
  collectTaskReferenceImages,
  complete,
  createQueueSnapshot,
  enqueue,
  enqueueSequentialCurrentTask,
  executeTask,
  fail,
  failStuckTask,
  getActiveTaskMonitorForTab,
  handleBrowserEvent,
  handlePageTaskMessage,
  pendingScopes,
  persistAndBroadcast,
  projectWrites,
  providerHealthTracker,
  providerRouter,
  queue,
  queueSnapshotForDeck,
  recoverableTransfers,
  refreshActiveChatOpensMonitors,
  rememberActiveTab,
  rememberActiveTaskMonitor,
  removeActiveScope,
  removeActiveScopeButKeepTab,
  removeActiveScopeKeepSourceState,
  resetRetryStates,
  restoreQueueSnapshot,
  resumeAfterRateLimit,
  resumeAutomaticRetry,
  retryStates,
  saveScheduler,
  schedulerReady,
  senderMayReportTask,
  sequentialBatches,
  setEffectiveConcurrency,
  setMaxConcurrency,
  setQueue,
  setQueuePaused,
  setRetryStates,
  sliceRefinementStore,
  startWaitingTasks,
  tabRegistry,
  taskEventSequence,
  taskEventSequencePersisted,
  transferProgress,
  transferSource,
  updateScheduler,
  waitForTabComplete,
  waitForTabReady,
  webProviderRegistry
};
