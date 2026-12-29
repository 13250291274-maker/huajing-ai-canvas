import {
  createWorkbenchDb,
  handleWorkbenchDbReadRequest,
  handleWorkbenchDbRpcRequest,
  handleWorkbenchAssetReadRequest,
  handleWorkbenchFavoriteBlobWriteRequest,
  handleWorkbenchFavoriteBlobReadRequest,
  handleWorkbenchFavoriteBlobAbortRequest,
  handleWorkbenchRefinementAssetWriteRequest,
  handleWorkbenchRefinementAssetReadRequest,
  handleWorkbenchRefinementAssetAbortRequest,
  handleWorkbenchCreativeAssetWriteRequest,
  handleWorkbenchCreativeAssetReadRequest,
  handleWorkbenchCreativeAssetAbortRequest,
  handleWorkbenchTaskRunQuery
} from "../../renderer/canvas/workbench/storage/workbenchDb.mjs";
import { buildBatchProject } from "../../renderer/canvas/workbench/domain/batchProjectGraph.mjs";
import { createBatchProjectCommandHandler } from "../../renderer/canvas/workbench/domain/batchProjectCreate.mjs";
import { createRefinementProjectCommandHandler } from "../../renderer/canvas/workbench/domain/refinementProjectCreate.mjs";
import { createRefinementCompositionBridge } from "../../renderer/canvas/workbench/domain/refinementCompositionBridge.mjs";
import {
  jsbDiagWrite,
  jsbReturnTraceWrite,
  readDiagnostics,
  readReturnTraceDiagnostics,
  readFailureDiagnostics
} from "../../renderer/canvas/background/diagnostics.js";
import { createTaskScopeKey, parseTaskScopeKey } from "../../renderer/canvas/background/taskScope.js";
import { createTaskNotificationId } from "../../renderer/canvas/background/notificationTarget.js";
import {
  queuePolicy,
  resultDeliveryPolicy,
  sequentialBatchPolicy,
  taskMetricsPolicy
} from "../runtime/policies.js";
import { emptyQueue, resolveEffectiveConcurrency } from "../domain/queueCore.js";
import { getTaskInputs } from "../domain/graph.js";
import { decodeBase64, updateTask } from "../integration/taskFlow.js";
import {
  openGeminiMirrorTab,
  resolveTaskConversationUrl,
  resolveTaskExecutionUrl,
  taskUsesGeminiMirrorSession
} from "../integration/geminiMirrorSession.js";
import {
  agentTestContextErrorCode,
  agentTestTaskContext,
  createAgentTestDetailProject,
  getAgentTestResult,
  inspectAgentTestTask,
  isTrustedAgentTestSender,
  listAgentTestSites,
  listAgentTestTasks,
  openAgentTestSite,
  prepareAgentTestTask,
  previewAgentTestApproval,
  waitForAgentTestTask
} from "../integration/agentTestFlow.js";
import { isExtensionMessage, safeResultPreviewDiagnostic } from "../shared/protocol.js";
import { database } from "../storage/database.js";
import { projectRepository } from "../storage/projectRepository.js";
import {
  expectedAiConversationMatches,
  isMirrorRootUrl,
  preferredMirrorRoot,
  providerIdForUrl
} from "../shared/chatopensMirror.js";
import {
  RESULT_RECOVERY_REASONS,
  ensureTaskMetricsLoaded,
  taskMetricsLogCache
} from "./failureAndMetrics.js";
import {
  CANVAS_DOWNLOAD_MAX_BYTES,
  fetchCanvasImportImage,
  fetchGeneratedImage,
  fetchImageFailureResponse,
  relayAdapterProbe
} from "./imageFetchAndVariants.js";
import {
  PROMPT_ENHANCER_BUILD,
  activePromptEnhancerRequest,
  activePromptEnhancerTabId,
  clearActivePromptEnhancement,
  enhanceCanvasPrompt,
  handlePromptEnhancementPageResult,
  readActivePromptEnhancement
} from "./promptEnhancerBridge.js";
import {
  ASPECT_VARIANT_RATIOS,
  EFFECTIVE_CONCURRENCY,
  QUEUE_PAUSED,
  acceptedRunTokens,
  agentTestApprovals,
  agentTestRunKeys,
  agentTestSubmissionStates,
  aspectVariantTasks,
  broadcast,
  broadcastSequentialBatchChange,
  browserSelected,
  browserTarget,
  cancelTask,
  cancelTaskKeyInScheduler,
  clearRateLimitCooldown,
  clearTaskRetryAlarm,
  clearTaskTimeoutAlarm,
  enqueue,
  enqueueSequentialCurrentTask,
  getActiveTaskMonitorForTab,
  handleBrowserEvent,
  handlePageTaskMessage,
  pendingScopes,
  persistAndBroadcast,
  projectWrites,
  providerHealthTracker,
  queue,
  queueSnapshotForDeck,
  recoverableTransfers,
  refreshActiveChatOpensMonitors,
  rememberActiveTaskMonitor,
  removeActiveScope,
  retryStates,
  schedulerReady,
  senderMayReportTask,
  sequentialBatches,
  setEffectiveConcurrency,
  setMaxConcurrency,
  setQueue,
  setQueuePaused,
  setRetryStates,
  sliceRefinementStore,
  tabRegistry,
  taskEventSequence,
  taskEventSequencePersisted,
  transferProgress,
  transferSource,
  updateScheduler,
  webProviderRegistry
} from "./taskScheduler.js";

function isTrustedSliceBatchSender(sender) {
  if (sender?.id && sender.id !== chrome.runtime.id) return false;
  if (sender?.tab) return false;
  if (sender?.url) return sender.url.split("?", 1)[0] === chrome.runtime.getURL("index.html");
  return true;
}

function isTrustedWorkbenchDbReader(sender) {
  return sender?.id === chrome.runtime.id
    && !sender.tab
    && sender.frameId === 0
    && typeof sender.url === "string"
    && sender.url.split(/[?#]/, 1)[0] === chrome.runtime.getURL("index.html");
}

var workbenchDbInstance = null;
var workbenchBatchProjectCommand = null;
var workbenchRefinementProjectCommand = null;
var workbenchRefinementCompositionBridge = null;

function getWorkbenchDb() {
  if (!workbenchDbInstance) workbenchDbInstance = createWorkbenchDb();
  return workbenchDbInstance;
}

async function queryWorkbenchTaskRun(projectId, taskId, runId) {
  await schedulerReady;
  const key = createTaskScopeKey(projectId, taskId);
  const scope = pendingScopes.get(key);
  if (scope?.runId === runId) {
    if (queue.waiting.includes(key)) return { status: "queued" };
    if (queue.running.includes(key)) return { status: "running" };
  }
  const project = await projectRepository.loadProject(projectId);
  const nodes = Array.isArray(project?.graph?.nodes) ? project.graph.nodes : [];
  const task = nodes.find((node) => node?.id === taskId && node.kind === "task");
  if (!task || task.lastRunId !== runId) return { status: "unknown" };
  if (nodes.some((node) => ["result", "text_result"].includes(node?.kind) && node.taskId === taskId && node.runId === runId)) {
    return { status: "completed" };
  }
  if (task.status === "completed") return { status: "completed" };
  if (task.status === "failed") return { status: "failed" };
  if (task.status === "queued") return { status: "queued" };
  if (["sending", "generating"].includes(task.status)) return { status: "running" };
  return { status: "unknown" };
}

function getWorkbenchBatchProjectCommand() {
  const workbenchDb = getWorkbenchDb();
  if (!workbenchBatchProjectCommand) {
    workbenchBatchProjectCommand = createBatchProjectCommandHandler({
      isTrustedSliceBatchSender,
      workbenchDb,
      database,
      projectWrites,
      projectRepository,
      buildBatchProject,
      aspectRatioValues: globalThis.__jsbBatchCreatePolicy?.ASPECT_RATIO_VALUES
    });
  }
  return workbenchBatchProjectCommand;
}

function getWorkbenchRefinementProjectCommand() {
  if (!workbenchRefinementProjectCommand) {
    workbenchRefinementProjectCommand = createRefinementProjectCommandHandler({
      isTrustedSender: isTrustedWorkbenchDbReader,
      workbenchDb: getWorkbenchDb(),
      database,
      projectWrites
    });
  }
  return workbenchRefinementProjectCommand;
}

function getWorkbenchRefinementCompositionBridge() {
  if (!workbenchRefinementCompositionBridge) {
    workbenchRefinementCompositionBridge = createRefinementCompositionBridge({
      isTrustedSender: isTrustedWorkbenchDbReader,
      workbenchDb: getWorkbenchDb(),
      database,
      projectWrites
    });
  }
  return workbenchRefinementCompositionBridge;
}

const PORTABLE_TRANSFER_GATED_MESSAGE_TYPES = new Set([
  "WORKBENCH_CREATE_BATCH_PROJECT",
  "WORKBENCH_CREATE_REFINEMENT_PROJECT",
  "WORKBENCH_SAVE_REFINEMENT_COMPOSITION",
  "IMPORT_CANVAS_IMAGE",
  "CANVAS_VARIANT_NODE_RENAMED",
  "RUN_ASPECT_VARIANTS",
  "START_SEQUENTIAL_BATCH",
  "SAVE_SLICE_REFINEMENT_BATCH",
  "REMOVE_SLICE_REFINEMENT_BATCH",
  "COMPLETE_SLICE_REFINEMENT_BATCH",
  "LINK_BATCH_IMAGES",
  "AGENT_TEST_CREATE_DETAIL_PROJECT",
  "RETRY_TASKS",
  "RESET_QUEUE",
  "CANCEL_ACTIVE_TASKS",
  "CANCEL_TASK",
  "STOP_SEQUENTIAL_BATCH",
  "TASK_STATUS",
  "TASK_RESULT",
  "TASK_ERROR",
  "RUN_TASK"
]);
const PORTABLE_TRANSFER_BEGIN_ALLOWED_MESSAGE_TYPES = new Set([
  "TASK_STATUS",
  "TASK_RESULT",
  "TASK_ERROR",
  "CANCEL_ACTIVE_TASKS",
  "CANCEL_TASK",
  "RESET_QUEUE",
  "STOP_SEQUENTIAL_BATCH"
]);
let portableTransferPending = false;
let portableTransferCommitting = false;
let portableTransferGatedRequestCount = 0;
let portableTransferGatedRequestWaiters = [];

function finishPortableTransferGatedRequest() {
  portableTransferGatedRequestCount -= 1;
  if (portableTransferGatedRequestCount !== 0) return;
  const waiters = portableTransferGatedRequestWaiters;
  portableTransferGatedRequestWaiters = [];
  for (const resolve of waiters) resolve();
}

function waitForPortableTransferGatedRequests() {
  if (portableTransferGatedRequestCount === 0) return Promise.resolve();
  return new Promise((resolve) => portableTransferGatedRequestWaiters.push(resolve));
}

function dispatchBackgroundMessageWithPortableTransferGate(raw, sender, sendResponse, dispatch) {
  if (!PORTABLE_TRANSFER_GATED_MESSAGE_TYPES.has(raw?.type)) return dispatch(raw, sender, sendResponse);
  const allowedWhileBeginning = PORTABLE_TRANSFER_BEGIN_ALLOWED_MESSAGE_TYPES.has(raw.type);
  if (portableTransferCommitting || (portableTransferPending && !allowedWhileBeginning)) {
    sendResponse({
      accepted: false,
      ok: false,
      code: "E_TRANSFER_ACTIVE",
      error: portableTransferCommitting ? "便携数据转移正在提交，已拒绝 Core 操作。" : "便携数据转移正在开始，已拒绝新的 Core 操作。"
    });
    return true;
  }

  portableTransferGatedRequestCount += 1;
  let responseSent = false;
  let requestFinished = false;
  const finish = () => {
    if (requestFinished) return;
    requestFinished = true;
    finishPortableTransferGatedRequest();
  };
  const respond = (response) => {
    if (responseSent) return;
    responseSent = true;
    try {
      sendResponse(response);
    } finally {
      finish();
    }
  };
  void (async () => {
    let activeTransfer;
    try {
      activeTransfer = await getWorkbenchDb().getActivePortableTransfer();
    } catch {
      respond({ accepted: false, ok: false, code: "E_TRANSFER_STATE_UNAVAILABLE", error: "便携数据转移状态无法读取，已拒绝 Core 操作。" });
      return;
    }
    if (activeTransfer !== null) {
      respond({ accepted: false, ok: false, code: "E_TRANSFER_ACTIVE", error: "便携数据转移进行中，已拒绝 Core 操作。" });
      return;
    }
    if (portableTransferCommitting || (portableTransferPending && !allowedWhileBeginning)) {
      respond({ accepted: false, ok: false, code: "E_TRANSFER_ACTIVE", error: "便携数据转移正在开始，已拒绝新的 Core 操作。" });
      return;
    }
    try {
      if (dispatch(raw, sender, respond) === false && !responseSent) {
        respond({ accepted: false, ok: false, error: "画布消息无效。" });
      }
    } catch (error) {
      respond({ accepted: false, ok: false, code: "E_BACKGROUND_MESSAGE_FAILED", error: error instanceof Error ? error.message : String(error) });
    }
  })();
  return true;
}

async function handlePortableTransferBeginMessage(raw, sender, sendResponse) {
  if (!isTrustedWorkbenchDbReader(sender)) {
    sendResponse({ accepted: false, code: "E_UNTRUSTED_SENDER", error: "便携数据转移请求来源无效。" });
    return;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)
    || Object.keys(raw).some((key) => !["type", "transfer", "requireEmptyTarget"].includes(key))
    || !Object.hasOwn(raw, "transfer")
    || (raw.requireEmptyTarget !== undefined && typeof raw.requireEmptyTarget !== "boolean")) {
    sendResponse({ accepted: false, code: "E_TRANSFER_BEGIN_INVALID", error: "便携数据转移开始参数无效。" });
    return;
  }
  if (portableTransferPending || portableTransferCommitting) {
    sendResponse({ accepted: false, code: "E_TRANSFER_BUSY", error: "已有便携数据转移正在开始。" });
    return;
  }

  portableTransferPending = true;
  let responseSent = false;
  const respond = (response) => {
    if (responseSent) return;
    responseSent = true;
    sendResponse(response);
  };
  try {
    await schedulerReady;
    while (true) {
      await waitForPortableTransferGatedRequests();
      const snapshot = await updateScheduler(async () => ({
        waiting: [...queue.waiting],
        running: [...queue.running],
        pendingRetryCount: retryStates && typeof retryStates.values === "function"
          ? Array.from(retryStates.values()).filter((state) => state?.pending === true).length
          : null
      }));
      if (!snapshot || !Array.isArray(snapshot.waiting) || !Array.isArray(snapshot.running)
        || !Number.isSafeInteger(snapshot.pendingRetryCount) || snapshot.pendingRetryCount < 0) {
        throw new Error("任务队列状态读取失败，便携数据转移未开始。");
      }
      if (snapshot.waiting.length || snapshot.running.length || snapshot.pendingRetryCount > 0) {
        respond({ accepted: false, code: "E_TRANSFER_BUSY", error: snapshot.pendingRetryCount > 0
          ? "请先让所有自动重试完成或停止，再进行便携数据转移。"
          : "请先让所有任务完成或停止，再进行便携数据转移。" });
        return;
      }
      if (portableTransferGatedRequestCount === 0) {
        portableTransferCommitting = true;
        break;
      }
    }
    const result = await getWorkbenchDb().beginPortableTransfer(raw.transfer, {
      requireEmptyTarget: raw.requireEmptyTarget === true
    });
    respond({ accepted: true, result: result ?? null });
  } catch (error) {
    respond({ accepted: false, code: "E_TRANSFER_BEGIN_FAILED", error: error instanceof Error ? error.message : "便携数据转移未能开始。" });
  } finally {
    portableTransferCommitting = false;
    portableTransferPending = false;
  }
}

function handleCanvasBackgroundMessage(raw, sender, sendResponse) {
  if (raw?.type === "HJ_STAGE" || raw?.type === "HJ_PREVIEW") {
    void (async()=>{
      await schedulerReady;
      const key=createTaskScopeKey(raw.projectId,raw.taskId),scope=transferSource(key);
      const live=()=>scope && scope.runId===raw.runId && (queue.running.includes(key) ||
        (raw.type==="HJ_STAGE" && RESULT_RECOVERY_REASONS.has(queue.failed?.[key]))) && transferSource(key)===scope;
      if (!live()) return {unsupported:true};
      if (!await senderMayReportTask(raw,sender.tab,key) || !live()) return {error:true};
      if (raw.type==="HJ_PREVIEW") {
        if (typeof raw.preview==="string" && raw.preview.length<150000 && /^data:image\/(jpeg|webp);base64,[a-z0-9+/=]+$/i.test(raw.preview)
          && Number.isInteger(raw.index) && raw.index>=0 && raw.index<raw.total && raw.total<=32) {
          transferProgress(scope,"preview",raw.index+1,raw.total,{index:raw.index,preview:raw.preview});
        }
        return {ok:true};
      }
      const spool=globalThis.__hjSpool;
      if(!raw.image) return {part:await spool.lookup(raw)};
      const {part,count,preview}=await spool.put(raw,live);
      if(live())transferProgress(scope,"download",count,raw.total,{preview,index:raw.index});
      return {part};
    })().then(sendResponse,()=>sendResponse({error:true}));
    return true;
  }
  if (raw?.type === "HJ_TRANSFER_PROGRESS") {
    void (async () => {
      const key=createTaskScopeKey(raw.projectId,raw.taskId), scope=pendingScopes.get(key);
      if (!scope || !queue.running.includes(key) || scope.runId!==raw.runId || !await senderMayReportTask(raw,sender.tab,key)
        || !["upload","sent","download"].includes(raw.phase) || !Number.isInteger(raw.count) || !Number.isInteger(raw.total)
        || raw.count<0 || raw.total<raw.count || raw.total>1000 || pendingScopes.get(key)!==scope) return false;
      transferProgress(scope,raw.phase,raw.count,raw.total,{ms:Math.min(3600000,Math.max(0,Number(raw.ms)||0))});
      return true;
    })().then(ok=>sendResponse({ok}),()=>sendResponse({ok:false}));
    return true;
  }
  if (raw?.type === "GEMINI_BROWSER_EVENT") {
    if (sender?.id !== "jsb-desktop" || sender.geminiBrowser !== true || sender.tab) return false;
    void handleBrowserEvent(raw).then(accepted => sendResponse({ accepted }), () => sendResponse({ accepted: false }));
    return true;
  }
  if (raw?.type === "WORKBENCH_PORTABLE_TRANSFER_BEGIN") {
    void handlePortableTransferBeginMessage(raw, sender, sendResponse).catch((error) => sendResponse({
      accepted: false,
      code: "E_TRANSFER_BEGIN_FAILED",
      error: error instanceof Error ? error.message : "便携数据转移未能开始。"
    }));
    return true;
  }
  if (raw?.type === "WORKBENCH_DB_CLOSE") {
    if (!isTrustedWorkbenchDbReader(sender)) {
      sendResponse({ accepted: false, error: "工作台数据库关闭请求来源无效。" });
      return false;
    }
    const database = workbenchDbInstance;
    if (!database) {
      sendResponse({ accepted: true, closed: false });
      return false;
    }
    void database.close().then(() => {
      if (workbenchDbInstance === database) {
        workbenchDbInstance = null;
        workbenchBatchProjectCommand = null;
        workbenchRefinementProjectCommand = null;
        workbenchRefinementCompositionBridge = null;
      }
      sendResponse({ accepted: true, closed: true });
    }, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "工作台数据库未能完成收尾。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_DB_READ") {
    void handleWorkbenchDbReadRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader,
      getWorkbenchDb
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "工作台记录读取失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_STUDIO_DB") {
    if (raw.operation === "beginPortableTransfer") {
      sendResponse({ accepted: false, code: "E_TRANSFER_BEGIN_REQUIRED", error: "请使用受保护的便携数据转移开始入口。" });
      return false;
    }
    void handleWorkbenchDbRpcRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader,
      getWorkbenchDb
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "工作台数据库操作失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_ASSET_READ") {
    void handleWorkbenchAssetReadRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader,
      readAsset: (assetId) => projectRepository.loadAsset(assetId)
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "工作台素材读取失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_FAVORITE_BLOB_WRITE") {
    void handleWorkbenchFavoriteBlobWriteRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader,
      getWorkbenchDb
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "收藏原图写入失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_FAVORITE_BLOB_READ") {
    void handleWorkbenchFavoriteBlobReadRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader,
      getWorkbenchDb
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "收藏原图读取失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_FAVORITE_BLOB_ABORT") {
    void handleWorkbenchFavoriteBlobAbortRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "收藏原图取消失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_REFINEMENT_ASSET_WRITE") {
    void handleWorkbenchRefinementAssetWriteRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader,
      getWorkbenchDb
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "精修素材写入失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_REFINEMENT_ASSET_READ") {
    void handleWorkbenchRefinementAssetReadRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader,
      getWorkbenchDb
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "精修素材读取失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_REFINEMENT_ASSET_ABORT") {
    void handleWorkbenchRefinementAssetAbortRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "精修素材取消失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_CREATIVE_ASSET_WRITE") {
    void handleWorkbenchCreativeAssetWriteRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader,
      getWorkbenchDb
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "创作素材 Blob 写入失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_CREATIVE_ASSET_READ") {
    void handleWorkbenchCreativeAssetReadRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader,
      getWorkbenchDb
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "创作素材 Blob 读取失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_CREATIVE_ASSET_ABORT") {
    void handleWorkbenchCreativeAssetAbortRequest({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "创作素材 Blob 取消失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_TASK_RUN_QUERY") {
    void handleWorkbenchTaskRunQuery({
      request: raw,
      sender,
      isTrustedSender: isTrustedWorkbenchDbReader,
      queryTaskRun: queryWorkbenchTaskRun
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "工作流任务状态读取失败。" }));
    return true;
  }
  if (raw?.type === "WORKBENCH_CREATE_BATCH_PROJECT") {
    if (!isTrustedSliceBatchSender(sender)) {
      sendResponse({ accepted: false, error: "批次画布创建请求来源无效。" });
      return false;
    }
    void Promise.resolve().then(() => getWorkbenchBatchProjectCommand()({
      sender,
      commandId: raw.commandId,
        planHash: raw.planHash,
        payload: raw.payload
    })).then(
      sendResponse,
      (error) => sendResponse(error?.outcomeUnknown === true
        ? { error: error.message }
        : { accepted: false, error: error instanceof Error ? error.message : "批次画布创建失败。" })
    );
    return true;
  }
  if (raw?.type === "WORKBENCH_CREATE_REFINEMENT_PROJECT") {
    if (!isTrustedWorkbenchDbReader(sender)) {
      sendResponse({ accepted: false, error: "精修画布创建请求来源无效。" });
      return false;
    }
    void Promise.resolve().then(() => getWorkbenchRefinementProjectCommand()({
      sender,
      jobId: raw.jobId
    })).then(
      sendResponse,
      (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "精修画布创建失败。" })
    );
    return true;
  }
  if (raw?.type === "WORKBENCH_SAVE_REFINEMENT_COMPOSITION") {
    if (!isTrustedWorkbenchDbReader(sender)) {
      sendResponse({ accepted: false, error: "合成保存请求来源无效。" });
      return false;
    }
    void Promise.resolve().then(() => getWorkbenchRefinementCompositionBridge().save({
      ...raw,
      sender
    })).then(
      (result) => sendResponse({ accepted: true, result }),
      (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "合成保存失败。" })
    );
    return true;
  }
  if (raw?.type === "WORKBENCH_QUERY_REFINEMENT_COMPOSITION") {
    if (!isTrustedWorkbenchDbReader(sender)) {
      sendResponse({ accepted: false, error: "合成状态查询请求来源无效。" });
      return false;
    }
    void Promise.resolve().then(() => getWorkbenchRefinementCompositionBridge().query({
      jobId: raw.jobId,
      compositionId: raw.compositionId,
      sender
    })).then(
      (result) => sendResponse({ accepted: true, result }),
      (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : "合成状态读取失败。" })
    );
    return true;
  }
  if (raw && raw.type === "JSB_RETURN_TRACE_WRITE") {
    if (sender?.id !== chrome.runtime.id) {
      sendResponse({ accepted: false });
      return false;
    }
    void jsbReturnTraceWrite(raw.trace).then(() => sendResponse({ accepted: true }));
    return true;
  }
  if (raw && raw.type === "ENHANCE_CANVAS_PROMPT") {
    if (sender?.id && sender.id !== chrome.runtime.id) {
      sendResponse({ accepted: false, code: "E_UNTRUSTED_SENDER", error: "提示词增强请求来源无效" });
      return false;
    }
    jsbDiagWrite("bg", "提示词增强: request.received", { build: PROMPT_ENHANCER_BUILD, requestId: raw.requestId, projectId: raw.projectId, taskId: raw.taskId, senderUrl: sender.url || "" });
    void enhanceCanvasPrompt(raw).then((result) => {
      jsbDiagWrite("bg", "提示词增强: request.ack", { build: PROMPT_ENHANCER_BUILD, requestId: raw.requestId, accepted: result?.accepted === true, code: result?.code || "" });
      sendResponse(result);
    }, (error) => sendResponse({
      ok: false,
      code: "E_ENHANCE_FAILED",
      error: error instanceof Error ? error.message : String(error),
    }));
    return true;
  }
  if (raw && raw.type === "CANCEL_PROMPT_ENHANCEMENT") {
    if (sender?.id && sender.id !== chrome.runtime.id) {
      sendResponse({ accepted: false, error: "提示词增强取消请求来源无效" });
      return false;
    }
    void (async () => {
      const active = activePromptEnhancerRequest || await readActivePromptEnhancement();
      if (!active || active.requestId !== raw.requestId) {
        sendResponse({ accepted: false, code: "E_ENHANCE_NOT_FOUND", error: "提示词增强请求已结束" });
        return;
      }
      const tabIdToNotify = activePromptEnhancerTabId;
      await clearActivePromptEnhancement(active.requestId);
      if (Number.isInteger(tabIdToNotify)) {
        void chrome.tabs.sendMessage(tabIdToNotify, {
          type: "CANCEL_PROMPT_ENHANCEMENT_IN_PAGE",
          requestId: active.requestId
        }).catch(() => {});
      }
      sendResponse({ accepted: true, requestId: active.requestId });
    })().catch((error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "PROMPT_ENHANCEMENT_PAGE_RESULT") {
    void handlePromptEnhancementPageResult(raw, sender.tab).then(
      (accepted) => sendResponse({ accepted }),
      (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (raw && (raw.type === "ADAPTER_GET_RULES" || raw.type === "ADAPTER_DIAGNOSTICS")) {
    const kind = raw.type === "ADAPTER_GET_RULES" ? "GET_ADAPTER_RULES" : "GET_ADAPTER_DIAGNOSTICS";
    void relayAdapterProbe(kind, raw.provider).then(
      (res) => sendResponse({ ok: Boolean(res), ...(res || {}) }),
      (error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (raw && raw.type === "GET_ACTIVE_TASK_MONITOR") {
    void getActiveTaskMonitorForTab(sender.tab?.id).then(
      (monitor) => sendResponse({ monitor }),
      (error) => sendResponse({ monitor: void 0, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (raw && raw.type === "GET_QUEUE_SNAPSHOT") {
    void schedulerReady.then(
      () => sendResponse({ accepted: true, snapshot: queueSnapshotForDeck() }),
      (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  // [升级] 导出诊断日志：画布侧一键把后台运行日志保存成文件，便于排障与反馈。
  if (raw && raw.type === "GET_DIAGNOSTICS") {
    void Promise.all([readDiagnostics(), readReturnTraceDiagnostics(), readFailureDiagnostics()]).then(
      ([entries, returnTrace, failureEntries]) => sendResponse({
        accepted: true,
        entries,
        returnTrace,
        failureEntries,
        queue: { running: [...queue.running], waiting: [...queue.waiting], completedCount: queue.completed.length },
        exportedAt: new Date().toISOString()
      }),
      (error) => sendResponse({ accepted: false, entries: [], returnTrace: [], failureEntries: [], error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (raw && raw.type === "GET_PROVIDER_HEALTH") {
    sendResponse({
      accepted: true,
      providers: providerHealthTracker.getHealthSnapshot(),
      capabilities: webProviderRegistry.listCapabilities()
    });
    return false;
  }
  if (raw && raw.type === "RESET_PROVIDER_HEALTH") {
    const targetId = typeof raw.providerId === "string" && raw.providerId.trim() ? raw.providerId.trim() : null;
    providerHealthTracker.reset(targetId);
    sendResponse({
      accepted: true,
      providers: providerHealthTracker.getHealthSnapshot()
    });
    return false;
  }
  if (raw && raw.type === "REMOVE_FAILED_TASK") {
    if (typeof raw.taskKey !== "string") {
      sendResponse({ accepted: false, removed: 0, error: "失败任务 key 无效" });
      return false;
    }
    void (async () => {
      await updateScheduler(async () => {
        const result = queuePolicy.removeFailedTask(queue, retryStates, raw.taskKey);
        if (result.removed && retryStates.has(raw.taskKey)) clearTaskRetryAlarm(raw.taskKey);
        setQueue(result.queue);
        setRetryStates(result.retryStates);
        return result.removed;
      }).then((removed) => sendResponse({ accepted: true, removed }), (error) => sendResponse({
        accepted: false,
        removed: 0,
        error: error instanceof Error ? error.message : String(error)
      }));
    })();
    return true;
  }
  if (raw && raw.type === "CLEAR_FAILED_TASKS") {
    void updateScheduler(async () => {
      const removableKeys = queuePolicy.removableFailedTaskKeys(queue, retryStates);
      const result = queuePolicy.clearFailedTasks(queue, retryStates);
      for (const key of removableKeys) clearTaskRetryAlarm(key);
      setQueue(result.queue);
      setRetryStates(result.retryStates);
      return result.removed;
    }).then(
      (removed) => sendResponse({ accepted: true, removed }),
      (error) => sendResponse({ accepted: false, removed: 0, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (raw && raw.type === "OPEN_GEMINI_MIRROR") {
    if (!isTrustedSliceBatchSender(sender)) {
      sendResponse({ accepted: false, error: "Gemini 镜像入口请求来源无效" });
      return false;
    }
    void openGeminiMirrorTab(true).then(
      ({ tabId, url }) => sendResponse({ accepted: true, tabId, url }),
      (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (raw && raw.type === "CANCEL_ACTIVE_TASKS") {
    void (async () => {
      await schedulerReady;
      const cancelled = [];
      const statusUpdates = [];
      const sequentialEvents = [];
      await updateScheduler(async () => {
        const candidateKeys = queuePolicy.activeTaskKeys(queue, retryStates);
        for (const key of candidateKeys) {
          const result = await cancelTaskKeyInScheduler(key);
          if (!result.wasActive) continue;
          cancelled.push(key);
          if (result.cancelledScope && !result.variantMeta) {
            statusUpdates.push(result.cancelledScope);
          }
          if (result.sequentialEvent) sequentialEvents.push(result.sequentialEvent);
        }
      });
      for (const scope of statusUpdates) {
        await persistAndBroadcast({
          type: "TASK_STATUS",
          projectId: scope.projectId,
          taskId: scope.taskId,
          status: "cancelled",
          detail: "用户已取消生成任务"
        });
      }
      for (const event of sequentialEvents) await broadcastSequentialBatchChange(event);
      sendResponse({ accepted: true, cancelled: cancelled.length });
    })().catch((error) => sendResponse({ accepted: false, cancelled: 0, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "CLEAR_RATE_LIMIT_COOLDOWN") {
    void clearRateLimitCooldown().then(
      (result) => sendResponse({ ...result, snapshot: queueSnapshotForDeck() }),
      (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (raw && raw.type === "SET_QUEUE_PAUSED") {
    const paused = raw.paused === true;
    void chrome.storage.session.set({ manualQueuePaused: paused }).then(async () => {
      setQueuePaused(paused);
      if (!paused) await updateScheduler(async () => void 0);
      await broadcast({ type: "QUEUE_CHANGED", snapshot: queueSnapshotForDeck() });
      sendResponse({ accepted: true, paused });
    }, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "SET_MAX_CONCURRENCY") {
    const normalized = globalThis.__jsbFeaturesPolicy?.normalizeMaxConcurrency(raw.value) ?? null;
    if (!normalized) {
      sendResponse({ accepted: false, error: "并发数必须是 1 到 8" });
      return false;
    }
    void chrome.storage.local.set({ maxConcurrency: normalized }).then(async () => {
      setMaxConcurrency(normalized);
      // v1.8.6.1：设置并发必须同时抬升有效并发。原实现只改 MAX_CONCURRENCY，
      // 而 advance() 用的是 EFFECTIVE_CONCURRENCY，于是「设置成功但实际仍串行」。
      setEffectiveConcurrency(resolveEffectiveConcurrency({ configured: normalized, cooling: false }));
      // 先派发再回执：让调用方看到的快照与新的并发宽度一致。
      await updateScheduler(async () => void 0);
      sendResponse({
        accepted: true,
        maxConcurrency: normalized,
        effectiveConcurrency: EFFECTIVE_CONCURRENCY
      });
    }, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "GET_TASK_METRICS") {
    void (async () => {
      await ensureTaskMetricsLoaded();
      const summary = taskMetricsPolicy?.summarizeTaskMetrics?.(taskMetricsLogCache || [], raw.scope || {}) || {
        total: 0, completed: 0, failed: 0, successRate: 0, autoRecoveredCount: 0, autoRecoveryRate: 0,
        avgDurationMs: 0, p50DurationMs: 0, byCategory: { auto_backoff: 0, manual_pause: 0, result_recovery_only: 0, other: 0 }, recentRuns: []
      };
      return { accepted: true, summary, recentRuns: summary.recentRuns };
    })().then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "RETRY_TASKS") {
    void (async () => {
      await schedulerReady;
      const mode = raw.mode === "recoverable-only" ? "recoverable-only" : "force";
      const requested = Array.isArray(raw.taskKeys) ? raw.taskKeys : Object.keys(queue.failed || {});
      const candidates = [...new Set(requested)].filter((key) => typeof key === "string" && parseTaskScopeKey(key));
      let skippedManualKeys = [];
      let filteredCandidates = candidates;
      if (mode === "recoverable-only" && queuePolicy.filterRetryableFailedKeys) {
        const failedPairs = candidates.map((key) => [key, queue.failed?.[key] || ""]);
        const filtered = queuePolicy.filterRetryableFailedKeys(failedPairs, { includeManual: false });
        filteredCandidates = filtered.retryableKeys;
        skippedManualKeys = filtered.skippedManualKeys;
      }
      const resultRecoveryKeys = filteredCandidates.filter((key) => RESULT_RECOVERY_REASONS.has(queue.failed?.[key]));
      const retryKeysRequested = filteredCandidates.filter((key) => !RESULT_RECOVERY_REASONS.has(queue.failed?.[key]));
      let retried = 0;
      await updateScheduler(async () => {
        const retryKeys = [];
        for (const key of retryKeysRequested) {
          if (queue.waiting.includes(key) || queue.running.includes(key)) continue;
          const scope = parseTaskScopeKey(key);
          const project = scope && await projectRepository.loadProject(scope.projectId);
          const task = project?.graph.nodes.find((node) => node.id === scope.taskId && node.kind === "task");
          if (!scope || !project || !task) continue;
          clearTaskRetryAlarm(key);
          retryStates.delete(key);
          pendingScopes.set(key, { projectId: scope.projectId, taskId: scope.taskId });
          await persistAndBroadcast({
            type: "TASK_STATUS",
            projectId: scope.projectId,
            taskId: scope.taskId,
            status: "queued",
            detail: "已重新加入任务队列，等待派发"
          });
          retryKeys.push(key);
        }
        setQueue(enqueue(queue, retryKeys));
        retried = retryKeys.length;
      });
      const resultRecovery = resultRecoveryKeys.length
        ? await refreshActiveChatOpensMonitors({ taskKeys: resultRecoveryKeys, allowResend: false })
        : null;
      return {
        accepted: true,
        retried,
        skippedManualCount: skippedManualKeys.length,
        skippedManualKeys,
        resultRecovery
      };
    })().then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "REFRESH_CHATOPENS_MONITORS") {
    void refreshActiveChatOpensMonitors().then(
      (summary) => sendResponse({ ok: true, ...summary }),
      (error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (raw && raw.type === "RESET_QUEUE") {
    void (async () => {
      await schedulerReady;
      const keys = [...new Set([...queue.running, ...queue.waiting, ...Object.keys(queue.failed || {}), ...retryStates.keys()])];
      await updateScheduler(async () => {
        for (const [batchId, batch] of sequentialBatches) {
          if (batch?.status === "running") sequentialBatches.set(batchId, { ...batch, status: "cancelled", updatedAt: Date.now(), lastFailureReason: "任务队列已被清空" });
        }
        for (const key of keys) {
          clearTaskTimeoutAlarm(key);
          clearTaskRetryAlarm(key);
          retryStates.delete(key);
          pendingScopes.delete(key);
          await removeActiveScope(key);
          await tabRegistry.close(key);
        }
        setQueue({ ...emptyQueue(), completed: queue.completed, failed: queue.failed });
      });
      return keys.length;
    })().then(
      (cleared) => sendResponse({ accepted: true, cleared }),
      (error) => sendResponse({ accepted: false, error: String(error) })
    );
    return true;
  }
  if (raw && raw.type === "CANVAS_VARIANT_NODE_RENAMED") {
    void (async () => {
      if (typeof raw.projectId !== "string" || typeof raw.taskId !== "string" || typeof raw.nodeId !== "string" || typeof raw.title !== "string" || !raw.title.trim()) throw new Error("比例变体节点命名参数无效");
      const updated = await projectRepository.mutateProject(raw.projectId, (project) => {
        let changed = false;
        const nodes = project.graph.nodes.map((node) => {
          if (node.id !== raw.nodeId || node.kind !== "image") return node;
          changed = true;
          return { ...node, title: raw.title.trim() };
        });
        if (!changed) throw new Error("找不到待命名的图片节点");
        return { ...project, graph: { ...project.graph, nodes } };
      });
      const parentTask = updated.graph.nodes.find((node) => node.id === raw.taskId && node.kind === "task");
      await broadcast({ type: "TASK_STATUS", projectId: raw.projectId, taskId: raw.taskId, status: parentTask?.status ?? "idle", statusDetail: parentTask?.statusDetail, persisted: true });
      return true;
    })().then((accepted) => sendResponse({ ok: accepted }), (error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "RUN_ASPECT_VARIANTS") {
    void (async () => {
      if (typeof raw.projectId !== "string" || typeof raw.taskId !== "string" || !Array.isArray(raw.ratios)) throw new Error("比例变体参数无效");
      const project = await projectRepository.loadProject(raw.projectId);
      const parentTask = project?.graph.nodes.find((node) => node.id === raw.taskId && node.kind === "task");
      if (!project || !parentTask) throw new Error("找不到父任务节点");
      const ratios = [...new Set(raw.ratios.filter((ratio) => typeof ratio === "string" && ASPECT_VARIANT_RATIOS.includes(ratio)))];
      if (ratios.length === 0) throw new Error("没有选择有效比例");
      const active = [...aspectVariantTasks.entries()].some(([key, meta]) => meta.projectId === raw.projectId && meta.parentTaskId === raw.taskId && (queue.waiting.includes(key) || queue.running.includes(key)));
      if (active) throw new Error("该任务已有比例变体正在执行");
      const staleEdges = (parentTask.inputEdgeOrder || []).filter((edgeId) => !project.graph.edges.some((edge) => edge.id === edgeId && edge.target === raw.taskId));
      if (staleEdges.length > 0) throw new Error(`${staleEdges.length} 条连线已失效，请重新连线`);
      getTaskInputs(project.graph, raw.taskId);
      const transparentBackground = typeof raw.transparent === "boolean" ? raw.transparent : Boolean(parentTask.transparentBackground);
      const created = [];
      await updateScheduler(async () => {
        for (const ratio of ratios) {
          const variantTaskId = `variant-${crypto.randomUUID()}`;
          const key = createTaskScopeKey(raw.projectId, variantTaskId);
          const meta = { projectId: raw.projectId, taskId: variantTaskId, parentTaskId: raw.taskId, parentTaskName: parentTask.name || parentTask.title || "生图任务", ratio, transparentBackground };
          aspectVariantTasks.set(key, meta);
          pendingScopes.set(key, { projectId: raw.projectId, taskId: variantTaskId });
          created.push({ taskId: variantTaskId, ratio });
        }
        setQueue(enqueue(queue, created.map((item) => createTaskScopeKey(raw.projectId, item.taskId))));
      });
      jsbDiagWrite("bg", "比例变体已入队", { projectId: raw.projectId, parentTaskId: raw.taskId, ratios, transparentBackground });
      return { accepted: true, count: created.length };
    })().then((result) => sendResponse(result), (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "GET_SEQUENTIAL_BATCH") {
    void schedulerReady.then(() => {
      const batches = [...sequentialBatches.values()]
        .filter((batch) => !raw.batchId || batch.batchId === raw.batchId)
        .map((batch) => ({ batch: structuredClone(batch), progress: sequentialBatchPolicy.progress(batch) }));
      sendResponse({ accepted: true, batches, sequence: taskEventSequence, sequencePersisted: taskEventSequencePersisted });
    }, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "START_SEQUENTIAL_BATCH") {
    void (async () => {
      if (typeof raw.projectId !== "string" || !Array.isArray(raw.taskIds) || raw.taskIds.length === 0) throw new Error("连续生产参数无效");
      const taskIds = raw.taskIds.filter((taskId) => typeof taskId === "string" && taskId.trim());
      if (taskIds.length !== raw.taskIds.length || new Set(taskIds).size !== taskIds.length) throw new Error("连续生产任务列表存在重复或无效任务");
      await schedulerReady;
      const project = await projectRepository.loadProject(raw.projectId);
      if (!project) throw new Error("找不到当前画布");
      for (const taskId of taskIds) {
        const task = project.graph.nodes.find((node) => node.id === taskId && node.kind === "task");
        const key = createTaskScopeKey(raw.projectId, taskId);
        if (!task) throw new Error("连续生产包含不存在的任务");
        if (["queued", "sending", "generating"].includes(task.status) || queue.waiting.includes(key) || queue.running.includes(key)) throw new Error(`任务“${task.name || task.title || taskId}”正在运行，不能加入连续生产`);
      }
      let event;
      await updateScheduler(async () => {
        const activeBatch = [...sequentialBatches.values()].find((candidate) =>
          candidate?.status === "running"
          && candidate.projectId === raw.projectId
          && Array.isArray(candidate.taskIds)
          && candidate.taskIds.some((taskId) => taskIds.includes(taskId))
        );
        if (activeBatch) throw new Error("连续生产任务已存在");
        const batch = sequentialBatchPolicy.createBatch({
          batchId: `sequential-${crypto.randomUUID()}`,
          projectId: raw.projectId,
          taskIds
        });
        if (!batch) throw new Error("连续生产任务列表为空");
        sequentialBatches.set(batch.batchId, batch);
        await enqueueSequentialCurrentTask(batch);
        event = { batch, progress: sequentialBatchPolicy.progress(batch) };
      });
      await broadcastSequentialBatchChange(event);
      return { accepted: true, batchId: event.batch.batchId, batch: event.batch, progress: event.progress };
    })().then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "STOP_SEQUENTIAL_BATCH") {
    void (async () => {
      await schedulerReady;
      let event;
      await updateScheduler(async () => {
        const batch = sequentialBatches.get(raw.batchId);
        if (!batch) throw new Error("找不到连续生产任务");
        if (batch.status !== "running") {
          event = { batch, progress: sequentialBatchPolicy.progress(batch) };
          return;
        }
        const stopped = { ...batch, status: "cancelled", updatedAt: Date.now(), lastFailureReason: "用户停止了后续任务" };
        sequentialBatches.set(stopped.batchId, stopped);
        const currentTaskId = sequentialBatchPolicy.currentTaskId(batch);
        const key = currentTaskId ? createTaskScopeKey(batch.projectId, currentTaskId) : "";
        if (key && queue.waiting.includes(key)) {
          setQueue(cancelTask(queue, key));
          pendingScopes.delete(key);
          clearTaskTimeoutAlarm(key);
          clearTaskRetryAlarm(key);
          retryStates.delete(key);
          await removeActiveScope(key);
          await tabRegistry.close(key);
        }
        event = { batch: stopped, progress: sequentialBatchPolicy.progress(stopped) };
      });
      await broadcastSequentialBatchChange(event);
      return { accepted: true, batch: event.batch, progress: event.progress };
    })().then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "SAVE_SLICE_REFINEMENT_BATCH") {
    if (!isTrustedSliceBatchSender(sender)) {
      sendResponse({ accepted: false, error: "切片批次请求来源无效" });
      return false;
    }
    void schedulerReady.then(() => {
      if (typeof raw.projectId !== "string" || !raw.projectId || !raw.batch || typeof raw.batch !== "object") throw new Error("切片批次参数无效");
      return sliceRefinementStore.save(raw.projectId, raw.batch);
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "GET_SLICE_REFINEMENT_BATCHES") {
    if (!isTrustedSliceBatchSender(sender)) {
      sendResponse({ accepted: false, batches: [], error: "切片批次请求来源无效" });
      return false;
    }
    void schedulerReady.then(() => {
      if (typeof raw.projectId !== "string" || !raw.projectId) throw new Error("项目 ID 无效");
      return sliceRefinementStore.list(raw.projectId);
    }).then(sendResponse, (error) => sendResponse({ accepted: false, batches: [], error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "GET_SLICE_REFINEMENT_TILE") {
    if (!isTrustedSliceBatchSender(sender)) {
      sendResponse({ accepted: false, error: "切片结果读取请求来源无效" });
      return false;
    }
    void schedulerReady.then(() => {
      if (typeof raw.projectId !== "string" || !raw.projectId || typeof raw.batchId !== "string" || typeof raw.taskId !== "string") throw new Error("切片结果读取参数无效");
      return sliceRefinementStore.readTile(raw.projectId, raw.batchId, raw.taskId);
    }).then((tile) => sendResponse({ accepted: Boolean(tile), tile }), (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "REMOVE_SLICE_REFINEMENT_BATCH") {
    if (!isTrustedSliceBatchSender(sender)) {
      sendResponse({ accepted: false, error: "切片批次请求来源无效" });
      return false;
    }
    void schedulerReady.then(() => {
      if (typeof raw.projectId !== "string" || !raw.projectId || typeof raw.batchId !== "string" || !raw.batchId) throw new Error("切片批次 ID 无效");
      return sliceRefinementStore.remove(raw.projectId, raw.batchId);
    }).then((outcome) => sendResponse({ accepted: true, ...outcome }), (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "COMPLETE_SLICE_REFINEMENT_BATCH") {
    if (!isTrustedSliceBatchSender(sender)) {
      sendResponse({ accepted: false, error: "切片批次请求来源无效" });
      return false;
    }
    void schedulerReady.then(() => {
      const tileResultsAreValid = Array.isArray(raw.tileResults) && raw.tileResults.length > 0
        && raw.tileResults.every((tile) => tile && [tile.taskId, tile.runId, tile.deliveryId, tile.assetId]
          .every((value) => typeof value === "string" && value.trim()))
        && new Set(raw.tileResults.map((tile) => tile.taskId)).size === raw.tileResults.length;
      if (typeof raw.projectId !== "string" || !raw.projectId || typeof raw.batchId !== "string" || !raw.batchId
        || typeof raw.imageBase64 !== "string" || !raw.imageBase64 || !/^image\//i.test(raw.mimeType || "") || !tileResultsAreValid) {
        throw new Error("AI 精修合成结果参数无效");
      }
      return sliceRefinementStore.complete(raw.projectId, raw.batchId, decodeBase64(raw.imageBase64, raw.mimeType), raw.title, raw.tileResults);
    }).then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && raw.type === "LINK_BATCH_IMAGES") {
    void (async () => {
      if (typeof raw.projectId !== "string" || typeof raw.taskId !== "string" || !Array.isArray(raw.imageNodeIds) || raw.imageNodeIds.length === 0) throw new Error("批量参考图连线参数无效");
      const imageNodeIds = [...new Set(raw.imageNodeIds.filter((id) => typeof id === "string" && id.trim()))];
      await schedulerReady;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const project = await projectRepository.loadProject(raw.projectId);
        if (!project) throw new Error("找不到画布项目");
        const nodes = project?.graph?.nodes || [];
        const taskReady = nodes.some((node) => node.id === raw.taskId && node.kind === "task");
        const imagesReady = imageNodeIds.every((id) => nodes.some((node) => node.id === id
          && (node.kind === "image" || node.kind === "result" || node.kind === "file")));
        if (taskReady && imagesReady) break;
        if (attempt === 19) throw new Error(taskReady ? "部分参考图节点不存在" : "找不到批量生产源任务");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const updated = await projectWrites.run(raw.projectId, () => projectRepository.mutateProject(raw.projectId, (project) => {
          const task = project.graph.nodes.find((node) => node.id === raw.taskId && node.kind === "task");
          if (!task) throw new Error("找不到批量生产源任务");
          const eligibleNodes = project.graph.nodes.filter((node) => imageNodeIds.includes(node.id) && (node.kind === "image" || node.kind === "result" || node.kind === "file"));
          const nodes = raw.preserveInputOrder === true
            ? imageNodeIds.map((id) => eligibleNodes.find((node) => node.id === id)).filter(Boolean)
            : eligibleNodes;
          if (nodes.length !== imageNodeIds.length) throw new Error("部分参考图节点不存在");
          const edges = [...project.graph.edges];
          const inputEdgeOrder = [...(task.inputEdgeOrder || [])];
          for (const node of nodes) {
            const existing = edges.find((edge) => edge.source === node.id && edge.target === task.id && edge.kind === "input");
            if (existing) {
              if (!inputEdgeOrder.includes(existing.id)) inputEdgeOrder.push(existing.id);
              continue;
            }
            const edge = { id: `edge-${crypto.randomUUID()}`, source: node.id, target: task.id, kind: "input" };
            edges.push(edge);
            inputEdgeOrder.push(edge.id);
          }
          return {
            ...project,
            graph: {
              ...project.graph,
              edges,
              nodes: project.graph.nodes.map((node) => node.id === task.id && node.kind === "task"
                ? { ...node, inputEdgeOrder, ...(typeof raw.prompt === "string" ? { prompt: raw.prompt } : {}) }
                : node)
            }
          };
        }));
      const task = updated.graph.nodes.find((node) => node.id === raw.taskId && node.kind === "task");
      await broadcast({ type: "TASK_STATUS", projectId: raw.projectId, taskId: raw.taskId, status: task?.status || "idle", detail: `已连接 ${imageNodeIds.length} 张批量参考图`, persisted: true });
      return { accepted: true, linked: imageNodeIds.length, promptPersisted: typeof raw.prompt === "string" };
    })().then(sendResponse, (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (raw && typeof raw.type === "string" && raw.type.startsWith("AGENT_TEST_")) {
    if (!isTrustedAgentTestSender(sender)) {
      sendResponse({ ok: false, error: "Untrusted agent test request." });
      return false;
    }
    void (async () => {
      await schedulerReady;
      switch (raw.type) {
        case "AGENT_TEST_STATUS":
          return {
            ok: true,
            runningCount: queue.running.length,
            waitingCount: queue.waiting.length,
            failedCount: Object.keys(queue.failed || {}).length,
            paused: QUEUE_PAUSED,
            sites: listAgentTestSites()
          };
        case "AGENT_TEST_SITES":
          return { ok: true, sites: listAgentTestSites() };
        case "AGENT_TEST_TASKS":
          return { ok: true, tasks: await listAgentTestTasks() };
        case "AGENT_TEST_CREATE_DETAIL_PROJECT":
          return await createAgentTestDetailProject(raw.projectName, raw.siteId, raw.tasks);
        case "AGENT_TEST_OPEN_SITE":
          return { ok: true, ...(await openAgentTestSite(raw.siteId)) };
        case "AGENT_TEST_INSPECT":
          return await inspectAgentTestTask(raw.projectId, raw.taskId, raw.siteId);
        case "AGENT_TEST_PREPARE":
          return { ok: true, ...(await prepareAgentTestTask(raw.projectId, raw.taskId, raw.siteId)) };
        case "AGENT_TEST_APPROVAL_PREVIEW":
          return await previewAgentTestApproval(raw.approvalId);
        case "AGENT_TEST_APPROVAL_DENY":
          return { ok: true, consumed: agentTestApprovals.deny(raw.approvalId) };
        case "AGENT_TEST_WAIT":
          return await waitForAgentTestTask(raw.projectId, raw.taskId, raw.timeoutMs);
        case "AGENT_TEST_RESULT":
          return await getAgentTestResult(raw.projectId, raw.taskId);
        default:
          return { ok: false, error: "Unsupported agent test operation." };
      }
    })().then(
      (result) => sendResponse(result),
      (error) => {
        const errorCode = agentTestContextErrorCode(error);
        sendResponse(errorCode ? { ok: false, errorCode } : { ok: false, error: "Agent test operation failed." });
      }
    );
    return true;
  }
  if (raw?.type === "RESULT_PREVIEW_DIAGNOSTIC") {
    const diagnostic = safeResultPreviewDiagnostic(raw);
    if (!diagnostic || !isTrustedSliceBatchSender(sender)) {
      sendResponse({ accepted: false });
      return false;
    }
    jsbDiagWrite("bg", "画布结果预览诊断", diagnostic);
    sendResponse({ accepted: true, deliveryId: diagnostic.deliveryId });
    return false;
  }
  if (!isExtensionMessage(raw)) return false;
  const message = raw;
  if (message.type === "TASK_MONITOR_STARTED") {
    void (async () => {
      await schedulerReady;
      const key = createTaskScopeKey(message.projectId, message.taskId);
      if (!providerIdForUrl(message.expectedConversationUrl) || !Number.isInteger(message.previousAssistantTurnCount) || message.previousAssistantTurnCount < 0) return false;
      const promotedAtStart = !expectedAiConversationMatches(sender.tab?.url, message.expectedConversationUrl)
        && globalThis.__jsbChatOpensPolicy?.isPromotedConversationTransition?.(message.expectedConversationUrl, sender.tab?.url) === true;
      if (!expectedAiConversationMatches(sender.tab?.url, message.expectedConversationUrl) && !promotedAtStart) return false;
      const canonicalUrl = promotedAtStart ? sender.tab.url : message.expectedConversationUrl;
      const scope = pendingScopes.get(key);
      if (message.runId && scope?.runId && message.runId !== scope.runId) return false;
      if (!queue.running.includes(key) || !await senderMayReportTask(message, sender.tab, key)) return false;
      if(scope?.boundTab) {
        if(scope.pinnedDelivery && scope.pinnedDelivery!==message.deliveryId)return false;
        scope.pinnedDelivery=message.deliveryId;
        scope.confirmedUrl=canonicalUrl;
      }
      const nextContext = message.resultContext && typeof message.resultContext === "object"
        ? { ...message.resultContext, conversationUrl: canonicalUrl }
        : undefined;
      await rememberActiveTaskMonitor(key, {
        projectId: message.projectId,
        taskId: message.taskId,
        expectedConversationUrl: canonicalUrl,
        previousAssistantTurnCount: message.previousAssistantTurnCount,
        requiresImageResult: Boolean(message.requiresImageResult),
        resultContext: nextContext,
        baselineGeneratedImageUrls: Array.isArray(message.baselineGeneratedImageUrls) ? message.baselineGeneratedImageUrls.filter((url) => typeof url === "string") : [],
        runId: message.runId, deliveryId: message.deliveryId
      });
      tabRegistry.updateConversation(key, canonicalUrl);
      if (promotedAtStart || !globalThis.__jsbChatOpensPolicy?.isTemporaryConversationUrl?.(canonicalUrl)) {
        await projectWrites.run(message.projectId, async () => {
          await projectRepository.mutateProject(message.projectId, (current) => updateTask(current, message.taskId, (node) => {
            if (!node.conversationUrl || globalThis.__jsbChatOpensPolicy?.isTemporaryConversationUrl?.(node.conversationUrl)) {
              return { ...node, conversationUrl: canonicalUrl };
            }
            return node;
          }));
        }).catch(() => {});
      }
      const confirmedGemini = providerIdForUrl(canonicalUrl) === "gemini" && Boolean(scope?.runId);
      if ((scope?.standardChatOpens || confirmedGemini) && message.runId === scope.runId && !aspectVariantTasks.has(key)
        && queue.running.includes(key) && pendingScopes.get(key)?.runId === scope.runId) {
        await persistAndBroadcast({
          type: "TASK_STATUS", projectId: message.projectId, taskId: message.taskId,
          runId: scope.runId, status: "generating", conversationUrl: canonicalUrl
        });
      }
      return true;
    })().then((accepted) => sendResponse({ accepted }), (error) => sendResponse({ accepted: false, error: String(error) }));
    return true;
  }
  if (message.type === "TASK_MONITOR_URL_UPDATED") {
    void (async () => {
      await schedulerReady;
      const key = createTaskScopeKey(message.projectId, message.taskId);
      const nextUrl = message.expectedConversationUrl;
      if (!providerIdForUrl(nextUrl) || !expectedAiConversationMatches(sender.tab?.url, nextUrl)) return false;
      if (!await senderMayReportTask(message, sender.tab, key)) return false;
      const scope = pendingScopes.get(key);
      const state = await chrome.storage.session.get("activeTaskMonitors");
      const monitors = new Map(Array.isArray(state.activeTaskMonitors) ? state.activeTaskMonitors : []);
      const existingMonitor = monitors.get(key);
      if (!existingMonitor && !queue.running.includes(key)) return false;
      const expectedRunId = existingMonitor?.runId || scope?.runId;
      if (message.runId && expectedRunId && message.runId !== expectedRunId) return false;
      const prevUrl = existingMonitor?.expectedConversationUrl || message.previousConversationUrl || "";
      const allowUpgrade = !prevUrl
        || expectedAiConversationMatches(nextUrl, prevUrl)
        || globalThis.__jsbChatOpensPolicy?.isPromotedConversationTransition?.(prevUrl, nextUrl) === true
        || (isMirrorRootUrl(prevUrl) && providerIdForUrl(nextUrl) === "chatopens" && /^\/c\/[^/]+$/i.test(new URL(nextUrl).pathname));
      if (!allowUpgrade) return false;
      if (existingMonitor) {
        const updatedContext = existingMonitor.resultContext && typeof existingMonitor.resultContext === "object"
          ? { ...existingMonitor.resultContext, ...(message.resultContext && typeof message.resultContext === "object" ? message.resultContext : {}), conversationUrl: nextUrl }
          : { conversationUrl: nextUrl };
        await rememberActiveTaskMonitor(key, {
          ...existingMonitor,
          expectedConversationUrl: nextUrl,
          resultContext: updatedContext
        });
      }
      if(scope?.boundTab)scope.confirmedUrl=nextUrl;
      tabRegistry.updateConversation(key, nextUrl);
      await projectWrites.run(message.projectId, async () => {
        await projectRepository.mutateProject(message.projectId, (current) => updateTask(current, message.taskId, (node) => ({
          ...node,
          conversationUrl: nextUrl
        })));
      }).catch(() => {});
      jsbDiagWrite("bg", "已同步升级后的对话地址", { projectId: message.projectId, taskId: message.taskId, previousUrl: prevUrl, nextUrl });
      return true;
    })().then((accepted) => sendResponse({ accepted }), (error) => sendResponse({ accepted: false, error: String(error) }));
    return true;
  }
  if (message.type === "TASK_STATUS") {
    void (async () => {
      await schedulerReady;
      const key = createTaskScopeKey(message.projectId, message.taskId);
      const scope = pendingScopes.get(key);
      if (!scope || typeof scope.runId !== "string" || !message.runId || message.runId !== scope.runId) return false;
      if (message.status !== "sending" && message.status !== "generating") return false;
      if (!await senderMayReportTask(message, sender.tab, key)) return false;
      const conversationUrl = resolveTaskConversationUrl(message, sender.tab?.url);
      if (conversationUrl) tabRegistry.updateConversation(key, conversationUrl);
      await persistAndBroadcast({ ...message, conversationUrl });
      return true;
    })().then((accepted) => sendResponse({ accepted }), (error) => sendResponse({ accepted: false, error: String(error) }));
    return true;
  }
  if (message.type === "FETCH_IMAGE") {
    const providerId = providerIdForUrl(sender.tab?.url);
    const sessionId = sender.tab?.siteId === "geminiMirror" ? "geminiMirror" : providerId;
    void (providerId && (!message.providerId || message.providerId === providerId)
      ? fetchGeneratedImage(message.url, providerId, sessionId)
      : Promise.reject(new Error("图片请求来源平台不匹配"))).then(
      (image) => sendResponse({ ok: true, ...image }),
      (error) => sendResponse(fetchImageFailureResponse(error))
    );
    return true;
  }
  if (message.type === "IMPORT_CANVAS_IMAGE") {
    void fetchCanvasImportImage(message.url).then(
      (image) => sendResponse({ ok: true, ...image }),
      (error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (message.type === "RUN_TASK") {
    void (async () => {
      const agentTestRun = message.agentTest === true;
      if (message.agentTest !== void 0 && (!agentTestRun || !isTrustedAgentTestSender(sender))) {
        sendResponse({ accepted: false, error: "后台测试提交来源无效" });
        return;
      }
      const runId = typeof message.runId === "string" && message.runId ? message.runId : "";
      // 预检连线一致性：入队前检查 task.inputEdgeOrder 里是否有“幽灵边”
      // （边已不在 graph.edges 中，通常是反复安装/卸载导致的数据不一致），
      // 若有则直接报错并拒绝入队，避免任务因缺图而卡“生成中”。
      const project = await projectRepository.loadProject(message.projectId);
      const task = project?.graph.nodes.find((node) => node.id === message.taskId && node.kind === "task");
      if (project && task) {
        const staleEdges = (task.inputEdgeOrder || []).filter((edgeId) => {
          return !project.graph.edges.some((e) => e.id === edgeId && e.target === message.taskId);
        });
        if (staleEdges.length > 0) {
          await projectRepository.mutateProject(message.projectId, (current) => ({
            ...current,
            graph: {
              ...current.graph,
              nodes: current.graph.nodes.map((node) => node.id === message.taskId && node.kind === "task"
                ? { ...node, inputEdgeOrder: (node.inputEdgeOrder || []).filter((edgeId) => current.graph.edges.some((edge) => edge.id === edgeId && edge.target === message.taskId)) }
                : node)
            }
          }));
          jsbDiagWrite("bg", "自动修复失效连线", { projectId: message.projectId, taskId: message.taskId, removed: staleEdges.length });
        }
      }
      let duplicate = false;
      let agentTestRejected = false;
      await updateScheduler(async () => {
        const key = createTaskScopeKey(message.projectId, message.taskId);
        if (agentTestRun) {
          try {
            const context = await agentTestTaskContext(message.projectId, message.taskId, message.siteId);
            const approval = agentTestApprovals.consume(message.approvalId, context.binding);
            if (!approval || !context.eligible) {
              agentTestRejected = true;
              agentTestApprovals.deny(message.approvalId);
              return;
            }
          } catch {
            agentTestRejected = true;
            agentTestApprovals.deny(message.approvalId);
            return;
          }
        }
        duplicate = queue.waiting.includes(key) || queue.running.includes(key) || (runId && acceptedRunTokens.has(runId));
        if (duplicate) return;
        if (runId) {
          acceptedRunTokens.set(runId, Date.now());
          while (acceptedRunTokens.size > 512) acceptedRunTokens.delete(acceptedRunTokens.keys().next().value);
        }
        const previousScope = pendingScopes.get(key);
        const previousSubmissionState = agentTestSubmissionStates.get(key);
        const wasAgentTestRun = agentTestRunKeys.has(key);
        agentTestSubmissionStates.set(key, "not_submitted");
        if (agentTestRun) agentTestRunKeys.add(key);
        else agentTestRunKeys.delete(key);
        pendingScopes.set(key, { projectId: message.projectId, taskId: message.taskId, runId, agentTest: agentTestRun });
        try {
          await persistAndBroadcast({
            type: "TASK_STATUS",
            projectId: message.projectId,
            taskId: message.taskId,
            status: "queued",
            detail: "已加入任务队列，等待派发"
          });
          setQueue(enqueue(queue, [key]));
        } catch (error) {
          if (runId) acceptedRunTokens.delete(runId);
          if (previousScope === undefined) pendingScopes.delete(key);
          else pendingScopes.set(key, previousScope);
          if (previousSubmissionState === void 0) agentTestSubmissionStates.delete(key);
          else agentTestSubmissionStates.set(key, previousSubmissionState);
          if (wasAgentTestRun) agentTestRunKeys.add(key);
          else agentTestRunKeys.delete(key);
          throw error;
        }
      });
      if (agentTestRejected) {
        sendResponse({ accepted: false, error: "审批已失效，或任务和输入已变化" });
        return;
      }
      sendResponse(duplicate ? { accepted: true, duplicate: true } : { accepted: true, duplicate: false });
    })().catch((error) => sendResponse({ accepted: false, error: String(error) }));
    return true;
  }
  if (message.type === "CANCEL_TASK") {
    void (async () => {
      const key = createTaskScopeKey(message.projectId, message.taskId);
      let result;
      await updateScheduler(async () => {
        result = await cancelTaskKeyInScheduler(key);
      });
      if (!result?.wasActive) {
        sendResponse({ accepted: false, error: "任务当前不在运行或排队状态" });
        return;
      }
      if (result.cancelledScope && !result.variantMeta) {
        await persistAndBroadcast({
          type: "TASK_STATUS",
          projectId: message.projectId,
          taskId: message.taskId,
          status: "cancelled",
          detail: "用户已取消生成任务"
        });
      }
      if (result.sequentialEvent) await broadcastSequentialBatchChange(result.sequentialEvent);
      sendResponse({ accepted: true, cancelled: true });
    })().catch((error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  }
  if (message.type === "OPEN_TASK_TAB") {
    void (async () => {
      const project = await projectRepository.loadProject(message.projectId);
      const task = project?.graph.nodes.find((node) => node.id === message.taskId && node.kind === "task");
      if (!project || !task) throw new Error("找不到要打开的任务");
      if (globalThis.jsbDesktop?.geminiBrowser && await browserSelected(task.id)) {
        return globalThis.jsbDesktop.geminiBrowser("open", { target: browserTarget(project.graph, task) });
      }
      const conversationUrl = task?.kind === "task" && project ? await resolveTaskExecutionUrl(project.graph, task) : void 0;
      return tabRegistry.open(
        createTaskScopeKey(message.projectId, message.taskId),
        conversationUrl ?? await preferredMirrorRoot(),
        await taskUsesGeminiMirrorSession(task) ? "geminiMirror" : void 0
      );
    })().then(
      (result) => sendResponse({ accepted: true, ...result }),
      (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (message.type === "CLOSE_TASK_TAB") {
    void tabRegistry.close(createTaskScopeKey(message.projectId, message.taskId)).then(
      () => sendResponse({ accepted: true }),
      (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if (message.type === "HIBERNATE_TASK_TABS") {
    void (async () => {
      await schedulerReady;
      const protectedTaskKeys = /* @__PURE__ */ new Set([...queue.waiting, ...queue.running]);
      const taskKeys = message.taskIds.map((taskId) => createTaskScopeKey(message.projectId, taskId)).filter((taskKey) => !protectedTaskKeys.has(taskKey));
      sendResponse({ released: await tabRegistry.hibernateMany(taskKeys) });
    })().catch(() => sendResponse({ error: "\u91CA\u653E\u7F51\u9875\u6807\u7B7E\u5931\u8D25" }));
    return true;
  }
  if (message.type === "DOWNLOAD_ASSET") {
    void projectRepository.loadAsset(message.assetId).then(async (blob) => {
      if (!blob) throw new Error("\u627E\u4E0D\u5230\u9700\u8981\u4E0B\u8F7D\u7684\u56FE\u7247");
      if (!Number.isFinite(blob.size) || blob.size < 0 || blob.size > CANVAS_DOWNLOAD_MAX_BYTES) {
        throw new Error("文件过大，已取消下载");
      }
      const bytes = await blob.arrayBuffer();
      if (bytes.byteLength > CANVAS_DOWNLOAD_MAX_BYTES) throw new Error("文件过大，已取消下载");
      // v0.3.28：未显式指定文件名时，附加时间戳，避免多张图重名难分辨。
      const defaultName = globalThis.__jsbFeaturesPolicy?.buildAssetFileName({
        prompt: message.prompt ?? "",
        fallback: String(message.assetId ?? "画布图片"),
        ext: (blob.type || "image/png").split("/")[1] || "png"
      }) ?? `${message.assetId}.png`;
      await chrome.downloads.download({
        url: "",
        bytes,
        filename: message.fileName ?? `GPT\u8282\u70B9\u753B\u5E03/${defaultName}`,
        saveAs: true
      });
    }).then(
      () => sendResponse({ accepted: true }),
      (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  if ((message.type === "TASK_RESULT" || message.type === "TASK_ERROR") && !message.persisted) {
    const key = createTaskScopeKey(message.projectId, message.taskId);
    const backgroundTestRun = pendingScopes.get(key)?.agentTest === true;
    const rejection = {};
    const messageStartedAt = Date.now();
    const staged = message.type==="TASK_RESULT" && message.images?.some(image=>image?.staged);
    const stagedScope=typeof transferSource==="function"?transferSource(key):pendingScopes.get(key);
    const processResult=async()=>{
      if (!staged) return handlePageTaskMessage(message,sender.tab,rejection);
      if(!await senderMayReportTask(message,sender.tab,key))return false;
      // Lost acknowledgements can arrive after staging cleanup. Only the stored delivery can be acknowledged.
      const project=await projectRepository.loadProject(message.projectId);
      const task=project?.graph.nodes.find(n=>n.id===message.taskId && n.kind==="task");
      if (task?.lastDeliveryId===message.deliveryId && task.lastRunId===message.runId && task.status==="completed"
        && !queue.running.includes(key) && !RESULT_RECOVERY_REASONS.has(queue.failed?.[key])) return true;
      if(message.taskId.startsWith("variant-") && !aspectVariantTasks.has(key)) {
        const receipt=project?.graph.nodes.find(n=>n.variantTaskId===message.taskId && n.variantRunId===message.runId && n.variantDeliveryId===message.deliveryId);
        return Boolean(receipt && resultDeliveryPolicy.sameConversation(sender.tab?.url,receipt.variantConversationUrl));
      }
      const restored=await globalThis.__hjSpool.hydrate(message);
      return handlePageTaskMessage(restored,sender.tab,rejection);
    };
    void processResult().then((accepted) => {
      if (accepted && message.type==="TASK_RESULT" && stagedScope && stagedScope.runId===message.runId) {
        recoverableTransfers.delete(key);
        transferProgress(stagedScope,"saved",message.images.length,message.images.length,{ms:Date.now()-messageStartedAt});
        if(staged)void globalThis.__hjSpool.cleanup(r=>r.scope===globalThis.__hjSpool.scopeKey(message)).catch(()=>{});
      }
      sendResponse({
        accepted,
        persisted: accepted && message.type === "TASK_RESULT",
        deliveryId: message.deliveryId,
        ...(message.type === "TASK_RESULT" && !accepted ? { code: rejection.code || "RESULT_REJECTED" } : {})
      });
      if (accepted && message.type === "TASK_RESULT") {
        setTimeout(() => {
          if (!backgroundTestRun) {
            void tabRegistry.hibernate(key).catch(() => {});
          }
          void chrome.notifications.create(createTaskNotificationId(message.projectId, message.taskId), {
            type: "basic", iconUrl: chrome.runtime.getURL("icon-128.png"), title: "任务结果已回传",
            message: message.images.length ? `已保存 ${message.images.length} 张图片` : "文字结果已保存"
          }).catch(() => {});
        }, 1000);
      }
    }, (error) => {
      if (message.type === "TASK_RESULT" && !rejection.code) void jsbReturnTraceWrite({
        deliveryId: message.deliveryId,
        stage: "result-handler",
        durationMs: Math.max(0, Date.now() - messageStartedAt),
        outcome: "error",
        errorCode: "RESULT_HANDLER_FAILED"
      });
      sendResponse({
        accepted: false,
        deliveryId: message.deliveryId,
        ...(message.type === "TASK_RESULT" ? { code: rejection.code || "RESULT_HANDLER_FAILED" } : {}),
        error: String(error)
      });
    });
    return true;
  }
  if (message.type === "SHOW_NOTIFICATION") {
    void chrome.notifications.create(createTaskNotificationId(message.projectId, message.taskId), {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icon-128.png"),
      title: message.title,
      message: message.message
    }).then(
      () => sendResponse({ accepted: true }),
      (error) => sendResponse({ accepted: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  }
  return false;
}


export {
  isTrustedSliceBatchSender,
  isTrustedWorkbenchDbReader,
  getWorkbenchDb,
  queryWorkbenchTaskRun,
  PORTABLE_TRANSFER_GATED_MESSAGE_TYPES,
  dispatchBackgroundMessageWithPortableTransferGate,
  handlePortableTransferBeginMessage,
  handleCanvasBackgroundMessage
};
