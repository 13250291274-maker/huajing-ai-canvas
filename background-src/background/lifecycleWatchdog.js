import { flushDiagnosticsNow, jsbDiagWrite } from "../../renderer/canvas/background/diagnostics.js";
import { notificationIdToCanvasUrl } from "../../renderer/canvas/background/notificationTarget.js";
import { parseTaskScopeKey } from "../../renderer/canvas/background/taskScope.js";
import { queuePolicy } from "../runtime/policies.js";
import { projectRepository } from "../storage/projectRepository.js";
import { countPendingRetries, runningStartedAt } from "./failureAndMetrics.js";
import {
  TASK_TIMEOUT_MS,
  aspectVariantTasks,
  failStuckTask,
  pendingScopes,
  queue,
  resumeAutomaticRetry,
  resumeAfterRateLimit,
  saveScheduler,
  schedulerReady,
  setQueue,
  tabRegistry,
  updateScheduler
} from "./taskScheduler.js";
import {
  dispatchBackgroundMessageWithPortableTransferGate,
  handleCanvasBackgroundMessage
} from "./workbenchRpcAndRouter.js";

chrome.runtime.onMessage.addListener((raw, sender, sendResponse) => {
  if (raw?.type === "WORKBENCH_PORTABLE_TRANSFER_BEGIN") {
    return handleCanvasBackgroundMessage(raw, sender, sendResponse);
  }
  return dispatchBackgroundMessageWithPortableTransferGate(raw, sender, sendResponse, handleCanvasBackgroundMessage);
});
void updateScheduler(async () => void 0);
chrome.notifications.onClicked.addListener((notificationId) => {
  const url = notificationIdToCanvasUrl(notificationId, chrome.runtime.getURL("index.html"));
  void chrome.tabs.create({ url });
});

// ---- 保活（按任务）+ 状态持久化 ----
// 防止长时间生成图片/文字时，Chrome 把 Service Worker 回收，导致队列/标签映射等运行态丢失。
//
// ── v1.8.6 增量合并（来源 [TRI]）───────────────────────────────────
// 原实现在 onStartup / onInstalled / 顶层各调用一次 ensureKeepAlive()，
// 等于浏览器开着就永久每 30 秒唤醒一次 Service Worker（耗电 + 占用 alarm 配额）。
// 现改为事件驱动：只有 queue.running 非空时才建心跳，任务全部结束后立即清除。
// 状态本身仍在每次 updateScheduler 后持久化，即使 SW 被回收也能恢复。
/** 心跳闹钟：有任务在跑时定期唤醒，避免运行态被回收。 */
const JSB_HEARTBEAT_ALARM = "jsb-heartbeat";
/**
 * [升级] 队列看门狗闹钟：每 2 分钟巡检一次。
 * 背景：任务可能因「缺少执行上下文」「超时闹钟创建失败」「派发时异常退出」
 * 等原因永久占着队列槽位，界面一直显示排队/生成中，只能手动清空队列。
 * 看门狗把这些情况识别出来并自动收尾，让队列能继续流转。
 */
const JSB_WATCHDOG_ALARM = "jsb-queue-watchdog";

function hasLongRunningWork() {
  return Array.isArray(queue?.running) && queue.running.length > 0;
}

/** 队列里是否还有任何待处理或处理中的工作（决定看门狗是否需要运行）。 */
function hasQueueWork() {
  return hasLongRunningWork()
    || (Array.isArray(queue?.waiting) && queue.waiting.length > 0)
    || countPendingRetries() > 0;
}

function reconcileLongTaskKeepAlive() {
  try {
    if (hasLongRunningWork()) {
      try {
        chrome.alarms.create(JSB_HEARTBEAT_ALARM, { periodInMinutes: 0.5 });
      } catch (e) {
        try { chrome.alarms.create(JSB_HEARTBEAT_ALARM, { periodInMinutes: 1 }); } catch (_) {}
      }
    } else {
      try { chrome.alarms.clear(JSB_HEARTBEAT_ALARM); } catch (_) {}
    }
    // [升级] 看门狗与心跳同理：有活才建，没活立刻撤，不做常驻轮询。
    if (hasQueueWork()) {
      try { chrome.alarms.create(JSB_WATCHDOG_ALARM, { periodInMinutes: 2 }); } catch (_) {}
    } else {
      try { chrome.alarms.clear(JSB_WATCHDOG_ALARM); } catch (_) {}
    }
  } catch (_) {}
}

/**
 * [升级] 队列巡检：把「永远等不到结果」的任务挑出来收尾。
 *
 * 判定三类异常：
 *   1. running 中但没有执行上下文（pendingScopes 缺失）——不可能再被推进；
 *   2. running 中且已超过 TASK_TIMEOUT_MS——超时闹钟可能因配额创建失败，这里兜底；
 *   3. waiting 中但没有执行上下文——派发时会被静默跳过，永远排不到。
 *
 * @returns {Promise<number>} 本次收尾的任务数量
 */
async function runQueueWatchdog() {
  const now = Date.now();
  const collected = await updateScheduler(async () => {
    const invalidKeys = [];
    const timeoutKeys = [];
    for (const key of [...queue.running]) {
      if (!pendingScopes.has(key)) {
        invalidKeys.push(key);
        continue;
      }
      const startedAt = Number(runningStartedAt.get(key));
      if (Number.isFinite(startedAt) && startedAt > 0 && now - startedAt > TASK_TIMEOUT_MS) {
        timeoutKeys.push(key);
      }
    }
    // waiting 里没有执行上下文的条目永远不会被推进，直接从队列摘除，
    // 避免它们堵在队首影响后续任务的显示与统计。
    const orphanWaiting = queue.waiting.filter((key) => !pendingScopes.has(key));
    if (orphanWaiting.length) {
      setQueue({ ...queue, waiting: queue.waiting.filter((key) => pendingScopes.has(key)) });
      jsbDiagWrite("bg", "巡检清理无上下文的排队项", { count: orphanWaiting.length });
    }
    return { invalidKeys, timeoutKeys, orphanCount: orphanWaiting.length };
  });
  let healed = collected.orphanCount;
  for (const key of collected.invalidKeys) {
    if (!queue.running.includes(key)) continue;
    if (await failStuckTask(key, "invalid_scope", "巡检发现任务缺少执行上下文，已自动移出队列")) healed += 1;
  }
  for (const key of collected.timeoutKeys) {
    if (!queue.running.includes(key)) continue;
    if (await failStuckTask(key, "timeout", "巡检发现任务已超出总时限，已自动取消")) healed += 1;
  }
  if (healed) jsbDiagWrite("bg", "队列巡检已自动收尾", { healed });
  reconcileLongTaskKeepAlive();
  return healed;
}
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === JSB_HEARTBEAT_ALARM) {
    // [TRI] 心跳回调里也做 reconcile：队列已清空就顺手撤掉 alarm，实现自愈。
    void schedulerReady.then(async () => {
      if (hasLongRunningWork()) await saveScheduler();
      reconcileLongTaskKeepAlive();
      // [升级] 诊断日志是缓冲写入的，趁心跳把缓冲区落盘，避免进程退出时丢日志。
      void flushDiagnosticsNow();
    }).catch(() => {});
    return;
  }
  if (alarm.name === JSB_WATCHDOG_ALARM) {
    // [升级] 队列看门狗：定时巡检并自动收尾卡死的任务。
    void schedulerReady.then(async () => {
      try {
        await runQueueWatchdog();
      } catch (error) {
        jsbDiagWrite("bg", "队列巡检失败", { error: error instanceof Error ? error.message : String(error) });
      }
    }).catch(() => {});
    return;
  }
  if (alarm.name.startsWith("jsb-task-timeout:")) {
    const key = alarm.name.slice("jsb-task-timeout:".length);
    void failStuckTask(key, "timeout", "任务执行超时，已自动取消");
    return;
  }
  if (alarm.name.startsWith("jsb-task-retry:")) {
    const key = queuePolicy.parseRetryAlarmName(alarm.name);
    if (key) void resumeAutomaticRetry(key);
    return;
  }
  if (alarm.name === "jsb-rate-limit-resume") {
    void resumeAfterRateLimit();
  }
});
chrome.runtime.onStartup.addListener(() => {
  // [TRI] 启动时按当前队列状态 reconcile，而不是无条件常驻心跳。
  void schedulerReady.then(reconcileLongTaskKeepAlive).catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => {
  void schedulerReady.then(reconcileLongTaskKeepAlive).catch(() => {});
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: "jsb-reset-queue",
        title: "清空卡死的任务队列",
        contexts: ["action"]
      });
    });
  } catch (e) {
  }
});
chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId !== "jsb-reset-queue") return;
  void chrome.runtime.sendMessage({ type: "RESET_QUEUE" }).then((res) => {
    void chrome.notifications.create("jsb-reset-queue-done", {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icon-128.png"),
      title: "任务队列已清空",
      message: res?.accepted ? `已清空 ${res.cleared} 个卡死的任务` : "清空失败"
    });
  }, () => {
  });
});
// [TRI] 顶层启动入口同样走 reconcile：SW 每次冷启动都会跑到这里，
// 有 running 任务则恢复心跳，空闲则保持安静。
void schedulerReady.then(reconcileLongTaskKeepAlive).catch(() => {});

// 标签页被关闭时，把关联的 running 任务自动 fail，释放队列槽位，避免永久卡“排队”。
chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    await schedulerReady;
    const keys = [...tabRegistry.taskTabs.entries()]
      .filter(([, entry]) => entry.tabId === tabId)
      .map(([k]) => k);
    for (const key of keys) {
      if (queue.running.includes(key)) {
        void failStuckTask(key, "tab_closed", "任务标签页已关闭");
      }
    }
  })();
});

// 启动自愈：service worker 唤醒后，清理已失效的 running 任务（标识无效/项目缺失/标签页已关闭）。
// 放在 schedulerReady resolve 之后执行，避免在恢复阶段自调用导致死锁。
void schedulerReady.then(async () => {
  const runningKeys = [...queue.running];
  for (const key of runningKeys) {
    const scope = parseTaskScopeKey(key);
    if (!scope) {
      void failStuckTask(key, "invalid_scope", "任务标识无效");
      continue;
    }
    const project = await projectRepository.loadProject(scope.projectId);
    const variantMeta = aspectVariantTasks.get(key);
    const sourceTaskId = variantMeta?.parentTaskId ?? scope.taskId;
    const task = project?.graph.nodes.find((node) => node.id === sourceTaskId && node.kind === "task");
    if (!project || !task) {
      void failStuckTask(key, "missing_task", "任务或项目已不存在");
      continue;
    }
    const mapped = tabRegistry.taskTabs.get(key);
    if (mapped?.tabId !== void 0) {
      try {
        await chrome.tabs.get(mapped.tabId);
      } catch {
        void failStuckTask(key, "tab_closed", "任务标签页已关闭");
      }
    }
  }
});



export {
  JSB_HEARTBEAT_ALARM,
  JSB_WATCHDOG_ALARM,
  hasLongRunningWork,
  hasQueueWork,
  reconcileLongTaskKeepAlive,
  runQueueWatchdog
};
