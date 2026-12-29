// GENERATED - DO NOT EDIT DIRECTLY.
// Source: background-src/ | Rebuild: npm run build:background

import "./background/policies.js";
import "./batchCreatePolicy.js";
import "./sliceLayoutPolicy.js";
import "./sliceBatchPolicy.js";
import "./sliceBatchStore.js";
import { jsbDiagWrite, jsbReturnTraceWrite, jsbFailureDiagWrite, readDiagnostics, readReturnTraceDiagnostics, readFailureDiagnostics, flushDiagnosticsNow } from "./background/diagnostics.js";
import { canPrepareAgentTestTask, createAgentTestApprovalRegistry } from "./background/agentTestApprovalPolicy.mjs";
import { createTaskScopeKey, parseTaskScopeKey } from "./background/taskScope.js";
import { KeyedSerialQueue } from "./background/serialQueue.js";
import { TaskTabGrouper } from "./background/tabGroup.js";
import { collectCompatibilityInfo } from "./background/compat.js";
import { fetchBlobWithBudget } from "./background/network.js";
import { createWorkbenchDb, handleWorkbenchDbReadRequest, handleWorkbenchDbRpcRequest, handleWorkbenchAssetReadRequest, handleWorkbenchFavoriteBlobWriteRequest, handleWorkbenchFavoriteBlobReadRequest, handleWorkbenchFavoriteBlobAbortRequest, handleWorkbenchRefinementAssetWriteRequest, handleWorkbenchRefinementAssetReadRequest, handleWorkbenchRefinementAssetAbortRequest, handleWorkbenchCreativeAssetWriteRequest, handleWorkbenchCreativeAssetReadRequest, handleWorkbenchCreativeAssetAbortRequest, handleWorkbenchTaskRunQuery } from "./workbench/storage/workbenchDb.mjs";
import { buildBatchProject } from "./workbench/domain/batchProjectGraph.mjs";
import { createBatchProjectCommandHandler } from "./workbench/domain/batchProjectCreate.mjs";
import { createRefinementProjectCommandHandler } from "./workbench/domain/refinementProjectCreate.mjs";
import { createRefinementCompositionBridge } from "./workbench/domain/refinementCompositionBridge.mjs";
import { createTaskNotificationId, notificationIdToCanvasUrl } from "./background/notificationTarget.js";

// background-src/runtime/policies.js
const resultDeliveryPolicy = globalThis.__jsbResultDeliveryPolicy;
const { composeTaskPrompt } = globalThis.__jsbTaskPromptPolicy;
const promptEnhancerPolicy = globalThis.__jsbPromptEnhancerPolicy;
const failureClassifierPolicy = globalThis.__jsbFailureClassifierPolicy;
const taskMetricsPolicy = globalThis.__jsbTaskMetricsPolicy;
const queuePolicy = globalThis.__jsbQueuePolicy;
const tabLifecyclePolicy = globalThis.__jsbTabLifecyclePolicy;
const sequentialBatchPolicy = globalThis.__jsbSequentialBatchPolicy;
const featuresPolicy = globalThis.__jsbFeaturesPolicy;

// v0.4.1：比例变体与普通任务共用同一套提示词策略，仅替换比例并强制启用比例注入。
function composeAspectVariantPrompt(task, connectedText, ratio, transparentBackground) {
  return composeTaskPrompt({
    connectedText,
    prompt: task.prompt,
    aspectRatio: ratio,
    aspectRatioEnabled: true,
    transparentBackground
  });
}

// background-src/domain/queueCore.js
// 有效并发解析统一入口：策略缺失时按「配置值」兜底，绝不默默退回单任务串行。
function resolveEffectiveConcurrency(options) {
  const source = options || {};
  const policy = globalThis.__jsbFeaturesPolicy;
  if (policy?.resolveEffectiveConcurrency) return policy.resolveEffectiveConcurrency(source);
  const configured = Number(source.configured);
  return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : 1;
}

function emptyQueue() {
  return { waiting: [], running: [], completed: [], failed: {} };
}

/** 队列完成记录最多保留的条数，避免快照无限膨胀。 */
const COMPLETED_HISTORY_LIMIT = 200;

function advanceQueueWithConcurrency(queueState, effectiveConcurrency) {
  return queuePolicy.advanceQueue(queueState, effectiveConcurrency);
}

// background-src/domain/graph.js
function makeId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}
function findNode(graph, id) {
  const node = graph.nodes.find((candidate) => candidate.id === id);
  if (!node) throw new Error(`\u627E\u4E0D\u5230\u8282\u70B9\uFF1A${id}`);
  return node;
}
function findTask(graph, id) {
  const node = findNode(graph, id);
  if (node.kind !== "task") throw new Error(`\u8282\u70B9\u4E0D\u662F\u4EFB\u52A1\uFF1A${id}`);
  return node;
}
function getTaskInputs(graph, taskId) {
  const task = findTask(graph, taskId);
  let imageIndex = 0;
  let textIndex = 0;
  let fileIndex = 0;
  const inputs = [];
  for (const edgeId of task.inputEdgeOrder) {
    const edge = graph.edges.find((candidate) => candidate.id === edgeId && candidate.target === taskId);
    if (!edge) continue;
    const node = findNode(graph, edge.source);
    if (node.kind === "task") continue;
    if (node.kind === "file") {
      fileIndex += 1;
      inputs.push({ edgeId, node, label: `\u6587\u4EF6${fileIndex}` });
      continue;
    }
    if (node.kind === "text" || node.kind === "text_result") {
      textIndex += 1;
      inputs.push({ edgeId, node, label: `\u6587\u5B57${textIndex}` });
      continue;
    }
    imageIndex += 1;
    inputs.push({ edgeId, node, label: `\u56FE\u7247${imageIndex}` });
  }
  return inputs;
}
function appendResult(graph, taskId, imageAssetId) {
  const task = findTask(graph, taskId);
  const existingResults = graph.edges.filter(
    (edge) => edge.source === taskId && edge.kind === "output"
  ).length;
  const resultId = makeId("result");
  const result = {
    id: resultId,
    kind: "result",
    assetId: imageAssetId,
    taskId,
    title: `\u751F\u6210\u7ED3\u679C ${existingResults + 1}`,
    position: { x: task.position.x + 560, y: task.position.y + existingResults * 260 }
  };
  return {
    ...graph,
    nodes: [...graph.nodes, result],
    edges: [
      ...graph.edges,
      { id: makeId("edge"), source: taskId, target: resultId, kind: "output" }
    ]
  };
}

// background-src/domain/resultText.js
function compactText(text) {
  return text.replace(/\s+/g, " ").trim();
}
function isImageOnlyAcknowledgement(text) {
  const compact = compactText(text);
  if (!compact || compact.length > 300) return false;
  return /^(?:已按.{0,20}(?:要求|指示).{0,12}(?:处理|修改|生成)?完成|已完成(?:本次)?(?:处理|修改|生成)?|已为你(?:完成|生成|修改|处理)|(?:图片|图像|生成|修改|处理)(?:已)?完成)(?:[：:，,。.!！\s]|$)/.test(compact);
}
function normalizeResultText(text, hasImages, provider) {
  const trimmed = text?.trim() ?? "";
  if (globalThis.__jsbChatOpensPolicy?.isTemporaryProgressText({ provider, text: trimmed })) return "";
  if (!hasImages) return trimmed;
  if (compactText(trimmed).length <= 2 || isImageOnlyAcknowledgement(trimmed)) return "";
  return trimmed;
}

// background-src/integration/geminiMirrorSession.js
function resolveTaskConversationUrl(message, senderUrl) {
  if (message.type === "TASK_ERROR" && message.reason === "conversation_unavailable") {
    return void 0;
  }
  return providerIdForUrl(senderUrl) ? senderUrl : message.conversationUrl;
}
function resolveExecutionConversationUrl(graph, task) {
  const isTemp = (url) => Boolean(url) && (
    globalThis.__jsbChatOpensPolicy?.isTemporaryConversationUrl?.(url) === true
    || /^https:\/\/[^/]+\/c\/local-/i.test(String(url))
  );
  if (task.conversationUrl && !isTemp(task.conversationUrl)) return task.conversationUrl;
  if (!task.conversationParentTaskId) return void 0;
  const parent = graph.nodes.find(
    (node) => node.id === task.conversationParentTaskId && node.kind === "task"
  );
  return parent?.conversationUrl && !isTemp(parent.conversationUrl) ? parent.conversationUrl : void 0;
}
function isGeminiMirrorConversationUrl(url, title = "") {
  try {
    const parsed = new URL(url);
    const isGeminiTitle = /gemini/i.test(String(title)) && !/镜像/.test(String(title));
    const isVehicleSelectionPage = /^\/Web\/List\.html$/i.test(parsed.pathname);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.port
      && isChatOpensHostname(parsed.hostname)
      && !isVehicleSelectionPage
      && (/^\/app(?:\/|$)/i.test(parsed.pathname) || isGeminiTitle);
  } catch {
    return false;
  }
}
function isGeminiMirrorConversationTab(tab) {
  const title = String(tab?.title || "");
  const isGeminiMirrorSession = tab?.siteId === "geminiMirror";
  const isGeminiChatOpensSession = tab?.siteId === "chatopens" && /gemini/i.test(title) && !/镜像/.test(title);
  return (isGeminiMirrorSession || isGeminiChatOpensSession)
    && isGeminiMirrorConversationUrl(tab?.url, title);
}
async function getSavedGeminiMirrorSession() {
  const stored = await chrome.storage.local.get("geminiMirrorSession");
  const session = stored.geminiMirrorSession;
  const title = typeof session?.title === "string" ? session.title : "";
  return typeof session?.url === "string" && isGeminiMirrorConversationUrl(session.url, title)
    ? { url: session.url, title }
    : null;
}
async function rememberGeminiMirrorSession(tab) {
  if (!isGeminiMirrorConversationTab(tab)) return false;
  await chrome.storage.local.set({ geminiMirrorSession: { url: tab.url, title: String(tab.title || "") } });
  return true;
}
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete") void rememberGeminiMirrorSession(tab).catch(() => {});
});
async function openGeminiMirrorTab(active = true) {
  const tabs = await chrome.tabs.query({});
  const saved = await getSavedGeminiMirrorSession();
  const conversations = tabs.filter(isGeminiMirrorConversationTab);
  const selected = conversations.find((tab) => saved && tab.url === saved.url)
    ?? conversations.find((tab) => tab.active)
    ?? conversations.at(-1);
  if (selected) {
    await rememberGeminiMirrorSession(selected);
    if (active && selected.active !== true) await chrome.tabs.update(selected.id, { active: true });
    return { opened: false, reused: true, tabId: selected.id, url: selected.url };
  }
  const url = saved?.url ?? "https://www.chatopens.net/Web/List.html";
  const existing = saved ? null : tabs.find((tab) => tab.siteId === "geminiMirror");
  if (existing) {
    if (active && existing.active !== true) await chrome.tabs.update(existing.id, { active: true });
    return { opened: false, reused: true, tabId: existing.id, url: existing.url };
  }
  const tab = await chrome.tabs.create({ url, active, siteId: "geminiMirror" });
  return { opened: true, reused: false, tabId: tab?.id, url: tab?.url ?? url };
}
async function resolveGeminiMirrorConversationUrl(savedUrl) {
  const tabs = await chrome.tabs.query({});
  const conversations = tabs.filter(isGeminiMirrorConversationTab);
  const selected = conversations.find((tab) => savedUrl && tab.url === savedUrl)
    ?? conversations.find((tab) => tab.active)
    ?? conversations.at(-1);
  if (!selected) {
    const savedSession = await getSavedGeminiMirrorSession();
    if (savedSession) return savedSession.url;
    jsbDiagWrite("bg", "Gemini 镜像会话路由未找到可用会话", {
      tabCount: tabs.length,
      tabSummary: tabs.slice(0, 20).map((tab) => {
        let isChatOpensPage = false;
        let pathname = "";
        try {
          const parsed = new URL(tab.url);
          isChatOpensPage = parsed.protocol === "https:" && isChatOpensHostname(parsed.hostname);
          pathname = parsed.pathname;
        } catch {}
        const siteId = typeof tab.siteId === "string" ? tab.siteId : "";
        const isAppPath = /^\/app(?:\/|$)/i.test(pathname);
        const isVehicleSelectionPage = /^\/Web\/List\.html$/i.test(pathname);
        const isGeminiTitle = /gemini/i.test(String(tab.title || "")) && !/镜像/.test(String(tab.title || ""));
        return [
          Number.isInteger(tab.id) ? tab.id : "",
          siteId,
          tab.active === true ? 1 : 0,
          isChatOpensPage ? 1 : 0,
          isAppPath ? 1 : 0,
          isVehicleSelectionPage ? 1 : 0,
          isGeminiTitle ? 1 : 0
        ].join("|");
      })
    });
    throw new Error("请先点击“Gemini 镜像”入口，在选车页选车并进入 Gemini 对话后再运行任务");
  }
  return selected.url;
}
async function resolveExecutionMirrorRoot(task, savedUrl) {
  const taskProviderKey = task ? `taskAiProvider:${task.id}` : "";
  const mirrorKey = task ? `taskMirror:${task.id}` : "";
  const legacyKey = task ? `taskProvider:${task.id}` : "";
  const stored = await chrome.storage.local.get([taskProviderKey, mirrorKey, legacyKey, "preferredAiProvider"]);
  const selectedProvider = stored[taskProviderKey];
  if (selectedProvider === "geminiMirror") return resolveGeminiMirrorConversationUrl(savedUrl);
  if (selectedProvider === "gemini" || selectedProvider === "chatgpt") {
    return globalThis.__jsbAiProviderPolicy?.rootForProvider(selectedProvider);
  }
  if (selectedProvider === "chatopens" || selectedProvider === "chatopensWork") {
    const mirror = stored[mirrorKey];
    return CHATOPENS_MIRROR_ROOTS[mirror] ?? await preferredMirrorRoot();
  }
  // Existing per-task mirror choices stay attached to ChatOpens and never share the new platform setting.
  const mirror = stored[mirrorKey];
  if (CHATOPENS_MIRROR_ROOTS[mirror]) return CHATOPENS_MIRROR_ROOTS[mirror];
  const legacy = stored[legacyKey];
  if (legacy === "chatopens") return await preferredMirrorRoot();
  if (CHATOPENS_MIRROR_ROOTS[legacy]) return CHATOPENS_MIRROR_ROOTS[legacy];
  if (stored.preferredAiProvider === "geminiMirror") return resolveGeminiMirrorConversationUrl(savedUrl);
  return preferredAiProviderRoot(stored.preferredAiProvider);
}
async function resolveTaskExecutionUrl(graph, task) {
  const savedUrl = resolveExecutionConversationUrl(graph, task);
  const selection = task ? await chrome.storage.local.get(`taskAiProvider:${task.id}`) : {};
  const selectedProvider = selection?.[`taskAiProvider:${task.id}`];
  if (selectedProvider === "geminiMirror") return resolveExecutionMirrorRoot(task, savedUrl);
  if (["chatopens", "chatopensWork", "gemini", "chatgpt"].includes(selectedProvider)) {
    const expectedProvider = selectedProvider === "chatopensWork" ? "chatopens" : selectedProvider;
    if (providerIdForUrl(savedUrl) === expectedProvider) return savedUrl;
    return resolveExecutionMirrorRoot(task);
  }
  return savedUrl ?? resolveExecutionMirrorRoot(task);
}
async function taskUsesGeminiMirrorSession(task) {
  if (!task?.id) return false;
  const stored = await chrome.storage.local.get([
    `taskAiProvider:${task.id}`, `taskMirror:${task.id}`, `taskProvider:${task.id}`, "preferredAiProvider"
  ]);
  const selectedProvider = stored[`taskAiProvider:${task.id}`];
  if (selectedProvider) return selectedProvider === "geminiMirror";
  if (CHATOPENS_MIRROR_ROOTS[stored[`taskMirror:${task.id}`]]) return false;
  const legacy = stored[`taskProvider:${task.id}`];
  if (legacy === "chatopens" || CHATOPENS_MIRROR_ROOTS[legacy]) return false;
  return stored.preferredAiProvider === "geminiMirror";
}
async function taskUsesChatOpensWorkProfile(graph, task) {
  if (!task?.id) return false;
  const taskProviderKey = `taskAiProvider:${task.id}`;
  const mirrorKey = `taskMirror:${task.id}`;
  const legacyKey = `taskProvider:${task.id}`;
  const stored = await chrome.storage.local.get([taskProviderKey, mirrorKey, legacyKey, "preferredAiProvider"]);
  const selectedProvider = stored[taskProviderKey];
  if (selectedProvider) return selectedProvider === "chatopensWork";
  if (CHATOPENS_MIRROR_ROOTS[stored[mirrorKey]]) return false;
  const legacy = stored[legacyKey];
  if (legacy === "chatopens" || CHATOPENS_MIRROR_ROOTS[legacy]) return false;
  if (resolveExecutionConversationUrl(graph, task)) {
    if (!task.conversationParentTaskId) return false;
    const parentProviderKey = `taskAiProvider:${task.conversationParentTaskId}`;
    const parentStored = await chrome.storage.local.get(parentProviderKey);
    if (parentStored[parentProviderKey] !== "chatopensWork") return false;
  } else if (stored.preferredAiProvider !== "chatopensWork") {
    return false;
  }
  await chrome.storage.local.set({ [taskProviderKey]: "chatopensWork" });
  return true;
}

// background-src/integration/agentTestFlow.js
async function resolveAgentTestSiteId(graph, task) {
  const taskProviderKey = `taskAiProvider:${task.id}`;
  const mirrorKey = `taskMirror:${task.id}`;
  const legacyKey = `taskProvider:${task.id}`;
  const stored = await chrome.storage.local.get([taskProviderKey, mirrorKey, legacyKey, "preferredAiProvider"]);
  const selectedProvider = stored[taskProviderKey];
  if (["chatopens", "chatopensWork", "gemini", "chatgpt", "geminiMirror"].includes(selectedProvider)) return selectedProvider;
  const localChatOpensChoice = CHATOPENS_MIRROR_ROOTS[stored[mirrorKey]]
    || stored[legacyKey] === "chatopens"
    || CHATOPENS_MIRROR_ROOTS[stored[legacyKey]];
  if (!localChatOpensChoice && stored.preferredAiProvider === "geminiMirror") return "geminiMirror";
  const savedProvider = providerIdForUrl(resolveExecutionConversationUrl(graph, task));
  if (savedProvider) return savedProvider;
  if (localChatOpensChoice) return "chatopens";
  return ["chatopens", "chatopensWork", "gemini", "chatgpt", "geminiMirror"].includes(stored.preferredAiProvider)
    ? stored.preferredAiProvider
    : "chatopens";
}
function listAgentTestSites() {
  return AGENT_TEST_SITES.map(({ siteId, label, provider }) => ({ siteId, label, provider }));
}
function agentTestSiteLabel(siteId) {
  return AGENT_TEST_SITES.find((site) => site.siteId === siteId)?.label;
}
async function createAgentTestDetailProject(projectName, siteId, tasks) {
  if (!agentTestSiteLabel(siteId)) return { ok: false, error: "Unregistered site identifier." };
  return agentTestProjectWrites.run("create-detail-project", async () => {
    const name = projectName.trim();
    const existingProjects = await projectRepository.listProjects();
    if (existingProjects.some((project) => typeof project.name === "string" && project.name.trim() === name)) {
      return { ok: false, error: "Project name already exists." };
    }
    const now = Date.now();
    const nodes = tasks.map((task, index) => ({
      id: `task-${crypto.randomUUID()}`,
      kind: "task",
      name: task.name,
      prompt: task.prompt,
      aspectRatio: task.aspectRatio,
      aspectRatioEnabled: true,
      position: { x: 80 + (index % 3) * 760, y: 80 + Math.floor(index / 3) * 560 },
      inputEdgeOrder: [],
      runCount: 0,
      status: "idle"
    }));
    const project = {
      id: `project-${crypto.randomUUID()}`,
      name,
      graph: { nodes, edges: [] },
      createdAt: now,
      updatedAt: now
    };
    const providerSettings = Object.fromEntries(
      nodes.map((task) => [`taskAiProvider:${task.id}`, siteId])
    );
    await chrome.storage.local.set(providerSettings);
    try {
      await projectRepository.database.projects.add(project);
    } catch (error) {
      await chrome.storage.local.remove(Object.keys(providerSettings)).catch(() => {});
      throw error;
    }
    return {
      ok: true,
      projectId: project.id,
      projectName: project.name,
      tasks: nodes.map(({ id, name: taskName, status, aspectRatio }) => ({
        id,
        name: taskName,
        status,
        aspectRatio,
        referenceCount: 0
      }))
    };
  });
}
function isSafeAgentTestId(value, prefix) {
  return typeof value === "string"
    && value.length <= 128
    && new RegExp(`^${prefix}-[A-Za-z0-9][A-Za-z0-9_-]*$`).test(value);
}
function sanitizeAgentTestName(value) {
  if (typeof value !== "string") return "未命名任务";
  const name = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return name || "未命名任务";
}
function safeAgentTestPromptPreview(value) {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 180)
    : "";
}
var AGENT_TEST_CONTEXT_ERROR_CODES = new Set([
  "agent_test_inspect_tab_ready_timeout",
  "agent_test_context_project_load_failed",
  "agent_test_context_task_lookup_failed",
  "agent_test_context_site_resolution_failed",
  "agent_test_context_conversation_url_resolution_failed",
  "agent_test_context_platform_validation_failed",
  "agent_test_context_requested_site_validation_failed",
  "agent_test_context_input_collection_failed",
  "agent_test_context_prompt_composition_failed",
  "agent_test_context_reference_mode_read_failed",
  "agent_test_context_global_references_read_failed",
  "agent_test_context_reference_hash_failed",
  "agent_test_context_task_state_lookup_failed",
  "agent_test_context_eligibility_check_failed",
  "agent_test_context_prompt_hash_failed",
  "agent_test_context_summary_site_label_failed",
  "agent_test_context_summary_task_name_failed",
  "agent_test_context_summary_prompt_preview_failed",
  "agent_test_context_summary_reference_count_failed",
  "agent_test_context_summary_task_status_failed",
  "agent_test_context_summary_aspect_ratio_failed",
  "agent_test_context_summary_object_build_failed",
  "agent_test_context_binding_object_build_failed",
  "agent_test_context_result_reference_count_failed",
  "agent_test_context_result_assembly_failed_type_error",
  "agent_test_context_result_assembly_failed_reference_error",
  "agent_test_context_result_assembly_failed_range_error",
  "agent_test_context_result_assembly_failed_syntax_error",
  "agent_test_context_result_assembly_failed_other_error"
]);
function agentTestContextErrorCode(error) {
  return AGENT_TEST_CONTEXT_ERROR_CODES.has(error?.errorCode) ? error.errorCode : undefined;
}
function agentTestContextErrorKind(error) {
  try {
    switch (error?.name) {
      case "TypeError": return "type_error";
      case "ReferenceError": return "reference_error";
      case "RangeError": return "range_error";
      case "SyntaxError": return "syntax_error";
      default: return "other_error";
    }
  } catch {
    return "other_error";
  }
}
function createAgentTestContextFailure(errorCode, cause) {
  const reportedCode = errorCode === "agent_test_context_result_assembly_failed"
    ? `${errorCode}_${agentTestContextErrorKind(cause)}`
    : errorCode;
  const error = new Error("Agent test task context failed.");
  if (AGENT_TEST_CONTEXT_ERROR_CODES.has(reportedCode)) error.errorCode = reportedCode;
  return error;
}
async function agentTestSha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function agentTestTaskContext(projectId, taskId, requestedSiteId) {
  let errorCode = "agent_test_context_project_load_failed";
  try {
    const project = await projectRepository.loadProject(projectId);
    if (!project) throw new Error();
    errorCode = "agent_test_context_task_lookup_failed";
    const task = project.graph.nodes.find((node) => node.id === taskId && node.kind === "task");
    if (!task) throw new Error();
    errorCode = "agent_test_context_site_resolution_failed";
    const siteId = await resolveAgentTestSiteId(project.graph, task);
    errorCode = "agent_test_context_conversation_url_resolution_failed";
    const conversationUrl = await resolveTaskExecutionUrl(project.graph, task);
    errorCode = "agent_test_context_platform_validation_failed";
    if (!agentTestSiteLabel(siteId) || siteId === "gemini") throw new Error();
    errorCode = "agent_test_context_requested_site_validation_failed";
    if (requestedSiteId && requestedSiteId !== siteId) throw new Error();

    errorCode = "agent_test_context_input_collection_failed";
    const inputs = getTaskInputs(project.graph, taskId);
    const connectedText = inputs
      .filter((input) => input.node.kind === "text" || input.node.kind === "text_result")
      .map((input) => input.node.text)
      .filter((value) => typeof value === "string" && value);
    errorCode = "agent_test_context_prompt_composition_failed";
    const prompt = composeTaskPrompt({
      connectedText,
      prompt: task.prompt,
      aspectRatio: task.aspectRatio ?? "auto",
      aspectRatioEnabled: task.aspectRatioEnabled ?? false,
      transparentBackground: task.transparentBackground ?? false
    });
    errorCode = "agent_test_context_input_collection_failed";
    const inputNodeIds = inputs.map((input) => input.node.id);
    errorCode = "agent_test_context_reference_mode_read_failed";
    const refModeStored = await chrome.storage.local.get(`taskRefMode:${taskId}`);
    const refMode = refModeStored[`taskRefMode:${taskId}`] === "global" ? "global" : "linked";
    errorCode = "agent_test_context_global_references_read_failed";
    const globalStored = refMode === "global" ? await chrome.storage.local.get("globalRefImages").catch(() => ({})) : {};
    const globalRefs = Array.isArray(globalStored.globalRefImages) ? globalStored.globalRefImages : [];
    errorCode = "agent_test_context_input_collection_failed";
    const linkedReferences = inputs
      .filter((input) => input.node.kind === "image" || input.node.kind === "file" || input.node.kind === "result")
      .map((input) => ({ id: input.node.id, kind: input.node.kind, assetId: input.node.assetId }));
    errorCode = "agent_test_context_reference_hash_failed";
    const globalReferenceHashes = [];
    for (const reference of globalRefs) {
      globalReferenceHashes.push(await agentTestSha256(String(reference?.base64 || "")));
    }
    const referenceHash = await agentTestSha256(JSON.stringify({ linkedReferences, globalReferenceHashes }));
    errorCode = "agent_test_context_task_state_lookup_failed";
    const key = createTaskScopeKey(projectId, taskId);
    const submissionState = agentTestSubmissionStates.get(key)
      || (task.status === "idle" && !task.lastRunId ? "not_submitted" : "unknown");
    errorCode = "agent_test_context_eligibility_check_failed";
    const eligibility = canPrepareAgentTestTask({
      taskStatus: task.status || "idle",
      queueFailure: queue.failed?.[key] || "none",
      submissionState,
      isRunning: queue.running.includes(key),
      isWaiting: queue.waiting.includes(key),
      hasPendingScope: pendingScopes.has(key),
      hasPendingRetry: retryStates.get(key)?.pending === true
    });
    errorCode = "agent_test_context_prompt_hash_failed";
    const promptHash = await agentTestSha256(prompt);
    errorCode = "agent_test_context_summary_site_label_failed";
    const summarySiteLabel = agentTestSiteLabel(siteId);
    errorCode = "agent_test_context_summary_task_name_failed";
    const summaryTaskName = sanitizeAgentTestName(task.title || task.name);
    errorCode = "agent_test_context_summary_prompt_preview_failed";
    const summaryPromptPreview = safeAgentTestPromptPreview(prompt);
    errorCode = "agent_test_context_summary_reference_count_failed";
    const summaryReferenceCount = refMode === "global" ? globalRefs.length : linkedReferences.length;
    errorCode = "agent_test_context_summary_task_status_failed";
    const summaryTaskStatus = task.status || "idle";
    errorCode = "agent_test_context_summary_aspect_ratio_failed";
    const summaryAspectRatio = ["1:1", "3:4", "4:3", "4:5", "5:4", "2:3", "3:2", "9:16", "16:9", "21:9"].includes(task.aspectRatio)
      ? task.aspectRatio
      : "auto";
    errorCode = "agent_test_context_summary_object_build_failed";
    const summary = {
      projectId,
      taskId,
      siteId,
      siteLabel: summarySiteLabel,
      taskName: summaryTaskName,
      promptPreview: summaryPromptPreview,
      aspectRatio: summaryAspectRatio,
      referenceCount: summaryReferenceCount,
      status: summaryTaskStatus
    };
    errorCode = "agent_test_context_binding_object_build_failed";
    const binding = {
      projectId,
      taskId,
      siteId,
      promptHash,
      inputNodeIds,
      referenceHash
    };
    errorCode = "agent_test_context_result_reference_count_failed";
    const resultReferenceCount = summary.referenceCount;
    errorCode = "agent_test_context_result_assembly_failed";
    return {
      project,
      task,
      key,
      siteId,
      conversationUrl,
      prompt,
      binding,
      eligible: eligibility,
      referenceCount: resultReferenceCount,
      summary
    };
  } catch (cause) {
    throw createAgentTestContextFailure(errorCode, cause);
  }
}
async function listAgentTestTasks() {
  await schedulerReady;
  const projects = await projectRepository.listProjects();
  const entries = [];
  for (const project of projects) {
    if (!isSafeAgentTestId(project.id, "project")) continue;
    for (const task of project.graph.nodes.filter((node) => node.kind === "task")) {
      if (!isSafeAgentTestId(task.id, "task")) continue;
      entries.push({ project, task, inputs: getTaskInputs(project.graph, task.id) });
    }
  }
  const referenceModeKeys = entries.map(({ task }) => `taskRefMode:${task.id}`);
  const stored = await chrome.storage.local.get([...referenceModeKeys, "globalRefImages"]);
  const globalRefs = Array.isArray(stored.globalRefImages) ? stored.globalRefImages : [];
  const tasks = [];
  for (const { project, task, inputs } of entries) {
    const resolvedSiteId = await resolveAgentTestSiteId(project.graph, task);
    const siteId = agentTestSiteLabel(resolvedSiteId) ? resolvedSiteId : "unsupported";
    const usesGlobalReferences = stored[`taskRefMode:${task.id}`] === "global";
    const referenceCount = usesGlobalReferences
      ? globalRefs.length
      : inputs.filter((input) => ["image", "file", "result"].includes(input.node.kind)).length;
    tasks.push({
      projectId: project.id,
      projectName: sanitizeAgentTestName(project.name),
      taskId: task.id,
      taskName: sanitizeAgentTestName(task.title || task.name),
      siteId,
      provider: AGENT_TEST_SITES.find((site) => site.siteId === siteId)?.provider || "unsupported",
      status: task.status || "idle",
      referenceCount
    });
  }
  return tasks;
}
async function openAgentTestSite(siteId) {
  if (!agentTestSiteLabel(siteId)) throw new Error("Unregistered agent test site.");
  if (siteId === "geminiMirror") {
    const { opened, reused } = await openGeminiMirrorTab(false);
    return { opened, reused, siteId };
  }
  const tabs = await chrome.tabs.query({});
  if (tabs.some((tab) => tab?.siteId === siteId)) {
    return { opened: false, reused: true, siteId };
  }
  const url = siteId === "chatopens" || siteId === "chatopensWork"
    ? await preferredMirrorRoot()
    : "https://chatgpt.com/";
  await chrome.tabs.create({
    url,
    active: false,
    siteId
  });
  return { opened: true, reused: false, siteId };
}
async function inspectAgentTestTask(projectId, taskId, siteId) {
  await schedulerReady;
  const context = await agentTestTaskContext(projectId, taskId, siteId);
  const mapped = await tabRegistry.ensure(context.key, context.conversationUrl, context.siteId);
  if (mapped?.tabId === void 0) return { ok: true, mapped: false, siteId: context.siteId, siteLabel: agentTestSiteLabel(context.siteId), summary: context.summary };
  await waitForTabReady(mapped.tabId, 12_000, "agent_test_inspect_tab_ready_timeout");
  const tab = await chrome.tabs.get(mapped.tabId);
  if (!tab || !tabRegistry.matchesTargetSite(tab, context.siteId)
    || !tabRegistry.matchesTargetConversation(tab, mapped.conversationUrl || context.conversationUrl, context.siteId)) {
    return { ok: true, mapped: false, siteId: context.siteId, siteLabel: agentTestSiteLabel(context.siteId), summary: context.summary };
  }
  const snapshot = await chrome.tabs.sendMessage(mapped.tabId, { type: "AGENT_TEST_INSPECT" });
  if (!snapshot || snapshot.ok !== true) return { ok: true, mapped: true, ready: false, siteId: context.siteId, siteLabel: agentTestSiteLabel(context.siteId), summary: context.summary };
  return {
    ok: true,
    mapped: true,
    ready: snapshot.composerState === "ready",
    siteId: context.siteId,
    siteLabel: agentTestSiteLabel(context.siteId),
    summary: context.summary,
    snapshot: {
      origin: snapshot.origin,
      composerLabel: snapshot.composerLabel,
      composerState: snapshot.composerState,
      visibleControls: snapshot.visibleControls,
      uploadMenuLabels: snapshot.uploadMenuLabels,
      fileInputs: snapshot.fileInputs,
      attachmentCount: snapshot.attachmentCount,
      diagnosticSteps: snapshot.diagnosticSteps
    }
  };
}
async function prepareAgentTestTask(projectId, taskId, siteId) {
  await schedulerReady;
  const inspection = await inspectAgentTestTask(projectId, taskId, siteId);
  if (!inspection.mapped || !inspection.ready) throw new Error("目标页面输入框尚未就绪，不能准备后台测试");
  const context = await agentTestTaskContext(projectId, taskId, siteId);
  if (!context.eligible) throw new Error("该任务正在运行、已提交或提交状态不明确，不能准备后台测试");
  return agentTestApprovals.prepare(context.binding, context.summary);
}
async function previewAgentTestApproval(approvalId) {
  await schedulerReady;
  const approval = agentTestApprovals.peek(approvalId);
  if (!approval) return { ok: false, error: "审批已过期或不存在" };
  try {
    const context = await agentTestTaskContext(approval.binding.projectId, approval.binding.taskId, approval.binding.siteId);
    if (!context.eligible || !agentTestApprovals.read(approvalId, context.binding)) {
      agentTestApprovals.deny(approvalId);
      return { ok: false, error: "任务或输入已变化，请重新准备" };
    }
    const inspection = await inspectAgentTestTask(approval.binding.projectId, approval.binding.taskId, approval.binding.siteId);
    if (!inspection.mapped || !inspection.ready) {
      agentTestApprovals.deny(approvalId);
      return { ok: false, error: "目标页面输入框尚未就绪，请重新准备" };
    }
    return { ok: true, approvalId, expiresAt: approval.expiresAt, ...context.summary };
  } catch {
    agentTestApprovals.deny(approvalId);
    return { ok: false, error: "任务或平台已变化，请重新准备" };
  }
}
function isTrustedAgentTestSender(sender) {
  return sender?.id === chrome.runtime.id && sender?.agentTestBridge === true && !sender?.tab;
}
async function getAgentTestTaskStatus(projectId, taskId) {
  await schedulerReady;
  const project = await projectRepository.loadProject(projectId);
  const task = project?.graph.nodes.find((node) => node.id === taskId && node.kind === "task");
  if (!project || !task) return { ok: false, error: "任务不存在" };
  const key = createTaskScopeKey(projectId, taskId);
  const siteId = await resolveAgentTestSiteId(project.graph, task);
  const inputs = getTaskInputs(project.graph, taskId);
  const refModeStored = await chrome.storage.local.get(`taskRefMode:${taskId}`);
  let referenceCount = inputs.filter((input) => ["image", "file", "result"].includes(input.node.kind)).length;
  if (refModeStored[`taskRefMode:${taskId}`] === "global") {
    const globalStored = await chrome.storage.local.get("globalRefImages").catch(() => ({}));
    referenceCount = Array.isArray(globalStored.globalRefImages) ? globalStored.globalRefImages.length : 0;
  }
  const status = queue.running.includes(key) ? "running"
    : queue.waiting.includes(key) ? "queued"
      : task.status || "idle";
  return {
    ok: true,
    projectId,
    taskId,
    taskName: sanitizeAgentTestName(task.title || task.name),
    siteId: agentTestSiteLabel(siteId) ? siteId : "unsupported",
    status,
    failure: typeof queue.failed?.[key] === "string" ? queue.failed[key] : undefined,
    referenceCount
  };
}
async function waitForAgentTestTask(projectId, taskId, timeoutMs = 30_000) {
  const startedAt = Date.now();
  let status;
  do {
    status = await getAgentTestTaskStatus(projectId, taskId);
    if (!status.ok || !["running", "queued", "generating", "sending"].includes(status.status)) return status;
    const remaining = timeoutMs - (Date.now() - startedAt);
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, remaining)));
  } while (Date.now() - startedAt < timeoutMs);
  return { ...status, timedOut: true };
}
async function getAgentTestResult(projectId, taskId) {
  await schedulerReady;
  const project = await projectRepository.loadProject(projectId);
  const task = project?.graph.nodes.find((node) => node.id === taskId && node.kind === "task");
  if (!project || !task) return { ok: false, error: "任务不存在" };
  const key = createTaskScopeKey(projectId, taskId);
  const outputs = project.graph.nodes.filter((node) => node.kind === "result" && node.taskId === taskId);
  return {
    ok: true,
    projectId,
    taskId,
    status: queue.running.includes(key) ? "running" : queue.waiting.includes(key) ? "queued" : task.status || "idle",
    deliveryId: typeof task.lastDeliveryId === "string" ? task.lastDeliveryId : undefined,
    resultCount: outputs.length,
    results: outputs.slice(-20).map((result) => ({ resultId: result.id, assetId: result.assetId }))
  };
}

// background-src/integration/taskFlow.js
function decodeBase64(base64, mimeType) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mimeType });
}
function updateTask(project, taskId, update) {
  return {
    ...project,
    graph: {
      ...project.graph,
      nodes: project.graph.nodes.map(
        (node) => node.id === taskId && node.kind === "task" ? update(node) : node
      )
    },
    updatedAt: Date.now()
  };
}
function appendTextResult(graph, taskId, text, runId, deliveryId) {
  const task = graph.nodes.find((node) => node.id === taskId && node.kind === "task");
  if (!task || task.kind !== "task") return graph;
  const outputCount = graph.edges.filter((edge) => edge.source === taskId && edge.kind === "output").length;
  const textResultCount = graph.nodes.filter(
    (node) => node.kind === "text_result" && node.taskId === taskId
  ).length;
  const id = `text-result-${crypto.randomUUID()}`;
  return {
    ...graph,
    nodes: [...graph.nodes, {
      id,
      kind: "text_result",
      taskId,
      title: `\u6587\u5B57\u7ED3\u679C ${textResultCount + 1}`,
      ...(runId ? { runId } : {}),
      ...(deliveryId ? { deliveryId } : {}),
      text,
      position: { x: task.position.x + 560, y: task.position.y + outputCount * 260 }
    }],
    edges: [...graph.edges, {
      id: `edge-${crypto.randomUUID()}`,
      source: taskId,
      target: id,
      kind: "output"
    }]
  };
}
async function applyTaskMessage(project, message, saveAsset) {
  if (message.projectId !== project.id) return project;
  const existingTask = project.graph.nodes.find((node) => node.id === message.taskId && node.kind === "task");
  if (message.type === "TASK_RESULT" && message.deliveryId && existingTask?.lastDeliveryId === message.deliveryId) return project;
  if (message.type === "TASK_STATUS") {
    return updateTask(project, message.taskId, (task) => ({
      ...task,
      status: message.status,
      statusDetail: message.detail
    }));
  }
  if (message.type === "TASK_ERROR") {
    const manual = classifyTaskError(message.reason) !== "recoverable";
    return updateTask(project, message.taskId, (task) => ({
      ...task,
      status: manual ? "manual_action" : "failed",
      statusDetail: message.detail,
      conversationUrl: message.reason === "conversation_unavailable" ? task.conversationUrl : message.conversationUrl ?? task.conversationUrl
    }));
  }
  let graph = project.graph;
  const resolvedProviderId = typeof message.providerId === "string" && message.providerId
    ? message.providerId
    : (providerIdForUrl(message.conversationUrl) || existingTask?.lastProviderId || "");
  const resolvedProviderVariant = typeof message.providerVariant === "string" && message.providerVariant
    ? message.providerVariant
    : (existingTask?.lastProviderVariant || "");
  const resolvedDurationMs = Number.isFinite(Number(message.executionDurationMs)) && Number(message.executionDurationMs) > 0
    ? Math.round(Number(message.executionDurationMs))
    : null;
  for (const [resultIndex,image] of message.images.entries()) {
    const assetId = await saveAsset(globalThis.__hjSpool?.blobFor(image) || decodeBase64(image.base64, image.mimeType));
    graph = appendResult(graph, message.taskId, assetId);
    graph = { ...graph, nodes: graph.nodes.map((node) => node.kind === "result" && node.taskId === message.taskId && node.assetId === assetId
      ? { ...node, runId: message.runId ?? existingTask?.lastRunId, deliveryId: message.deliveryId,
          ...(message.generationSnapshot ? {generationSnapshot:message.generationSnapshot} : {}),
          ...(resolvedProviderId ? { providerId: resolvedProviderId } : {}),
          ...(resolvedProviderVariant ? { providerVariant: resolvedProviderVariant } : {}),
          ...(resolvedDurationMs ? { executionDurationMs: resolvedDurationMs } : {}),
          resultIndex, ...(image.sha256?{resultHash:image.sha256}:{}),
          ...(image.sourceKind ? {sourceKind:image.sourceKind} : {}) }
      : node) };
  }
  const responseText = normalizeResultText(message.responseText, message.images.length > 0, providerIdForUrl(message.conversationUrl));
  const hasResponseText = Boolean(responseText);
  if (hasResponseText) graph = appendTextResult(graph, message.taskId, responseText, message.runId ?? existingTask?.lastRunId, message.deliveryId);
  // 要图却只回文字：任务算完成（文字已经作为「文字结果」节点挂在任务右侧），
  // 但要把原因写在任务卡上，避免用户以为图漏了。
  if (hasResponseText && (message.generationSnapshot || resolvedProviderId || resolvedProviderVariant)) graph = { ...graph, nodes:graph.nodes.map(node =>
    node.kind==="text_result" && node.taskId===message.taskId && node.deliveryId===message.deliveryId
      ? {
          ...node,
          ...(message.generationSnapshot ? { generationSnapshot: message.generationSnapshot } : {}),
          ...(resolvedProviderId ? { providerId: resolvedProviderId } : {}),
          ...(resolvedProviderVariant ? { providerVariant: resolvedProviderVariant } : {})
        } : node) };
  const wantedImageButGotText = Boolean(message.imageResultExpected) && message.images.length === 0;
  const withResults = { ...project, graph, updatedAt: Date.now() };
  return updateTask(withResults, message.taskId, (task) => ({
    ...task,
    status: "completed",
    statusDetail: wantedImageButGotText
      ? "AI 只返回了文字，没有生成图片（文字结果已挂在任务右侧）"
      : message.images.length || hasResponseText
        ? void 0
        : "\u5DF2\u5B8C\u6210\uFF0C\u4F46\u6CA1\u6709\u751F\u6210\u5185\u5BB9",
    runCount: task.runCount + 1,
    conversationUrl: message.conversationUrl ?? task.conversationUrl,
    ...(resolvedProviderId ? { lastProviderId: resolvedProviderId } : {}),
    ...(resolvedProviderVariant ? { lastProviderVariant: resolvedProviderVariant } : {}),
    ...(resolvedDurationMs ? { lastDurationMs: resolvedDurationMs } : {}),
    lastResponseText: responseText || void 0,
    lastDeliveryId: message.deliveryId
  }));
}

// background-src/shared/protocol.js
var CHATOPENS_ADAPTER_VERSION = 15;
var taskTypes = /* @__PURE__ */ new Set([
  "RUN_TASK",
  "RUN_ASPECT_VARIANTS",
  "CANCEL_TASK",
  "OPEN_TASK_TAB",
  "CLOSE_TASK_TAB",
  "OPEN_GEMINI_MIRROR",
  "HIBERNATE_TASK_TABS",
  "TASK_STATUS",
  "TASK_RESULT",
  "TASK_ERROR",
  "TASK_MONITOR_STARTED",
  "TASK_MONITOR_URL_UPDATED",
  "DOWNLOAD_ASSET",
  "SHOW_NOTIFICATION",
  "FETCH_IMAGE",
  "IMPORT_CANVAS_IMAGE",
  "CHECK_CHATOPENS_ADAPTER",
  "CHECK_CHATOPENS_ADAPTER_V11",
  "CHECK_CHATOPENS_ADAPTER_V12",
  "EXECUTE_IN_CHATOPENS",
  "EXECUTE_IN_CHATOPENS_V2",
  "EXECUTE_IN_CHATOPENS_V3",
  "EXECUTE_IN_CHATOPENS_V4",
  "EXECUTE_IN_CHATOPENS_V5",
  "EXECUTE_AI_TASK_V1"
]);
function isExtensionMessage(value) {
  if (!value || typeof value !== "object") return false;
  const message = value;
  if (message.type === "OPEN_GEMINI_MIRROR") return true;
  if (message.type === "HIBERNATE_TASK_TABS") {
    return typeof message.projectId === "string" && Array.isArray(message.taskIds) && message.taskIds.every((taskId) => typeof taskId === "string");
  }
  return typeof message.type === "string" && taskTypes.has(message.type) && typeof message.projectId === "string" && typeof message.taskId === "string";
}
function safeResultPreviewDiagnostic(message) {
  const isDiagnosticId = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
  if (!message || typeof message !== "object" || message.type !== "RESULT_PREVIEW_DIAGNOSTIC"
    || !isDiagnosticId(message.projectId) || !isDiagnosticId(message.taskId)
    || !isDiagnosticId(message.deliveryId)
    || !message.diagnostic || typeof message.diagnostic !== "object") return null;
  const source = message.diagnostic;
  if (typeof source.stage !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(source.stage)) return null;
  const diagnostic = { stage: source.stage };
  for (const key of ["projectId", "taskId", "runId", "deliveryId"]) {
    const value = source[key];
    if (isDiagnosticId(value)) diagnostic[key] = value;
  }
  for (const key of [
    "at", "imageCount", "resultCount", "taskResultCount", "variantResultCount", "loadedResultCount",
    "missingResultAssetUrls", "queueWaitMs", "refreshDurationMs", "durationMs", "settledAtMs", "stableAtMs",
    "settledToStableMs", "settledToSerializationMs", "settledToBackgroundAckMs", "projectPersistenceMs",
    "canvasAckMs", "attempt", "status"
  ]) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) diagnostic[key] = value;
  }
  if (typeof source.recovered === "boolean") diagnostic.recovered = source.recovered;
  if (typeof source.persisted === "boolean") diagnostic.persisted = source.persisted;
  if (typeof source.projectMatches === "boolean") diagnostic.projectMatches = source.projectMatches;
  if (typeof source.errorName === "string" && /^[A-Za-z][A-Za-z0-9]*Error$/.test(source.errorName)) diagnostic.errorName = source.errorName;
  return {
    type: "RESULT_PREVIEW_DIAGNOSTIC",
    projectId: message.projectId,
    taskId: message.taskId,
    ...(isDiagnosticId(message.runId) ? { runId: message.runId } : {}),
    deliveryId: message.deliveryId,
    diagnostic
  };
}

var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// node_modules/dexie/dist/dexie.js
var require_dexie = __commonJS({
  "node_modules/dexie/dist/dexie.js"(exports, module) {
    (function(global2, factory) {
      typeof exports === "object" && typeof module !== "undefined" ? module.exports = factory() : typeof define === "function" && define.amd ? define(factory) : (global2 = typeof globalThis !== "undefined" ? globalThis : global2 || self, global2.Dexie = factory());
    })(exports, (function() {
      "use strict";
      var extendStatics = function(d, b) {
        extendStatics = Object.setPrototypeOf || { __proto__: [] } instanceof Array && function(d2, b2) {
          d2.__proto__ = b2;
        } || function(d2, b2) {
          for (var p in b2) if (Object.prototype.hasOwnProperty.call(b2, p)) d2[p] = b2[p];
        };
        return extendStatics(d, b);
      };
      function __extends(d, b) {
        if (typeof b !== "function" && b !== null)
          throw new TypeError("Class extends value " + String(b) + " is not a constructor or null");
        extendStatics(d, b);
        function __() {
          this.constructor = d;
        }
        d.prototype = b === null ? Object.create(b) : (__.prototype = b.prototype, new __());
      }
      var __assign = function() {
        __assign = Object.assign || function __assign2(t) {
          for (var s, i = 1, n = arguments.length; i < n; i++) {
            s = arguments[i];
            for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p)) t[p] = s[p];
          }
          return t;
        };
        return __assign.apply(this, arguments);
      };
      function __spreadArray(to, from, pack) {
        if (pack || arguments.length === 2) for (var i = 0, l = from.length, ar; i < l; i++) {
          if (ar || !(i in from)) {
            if (!ar) ar = Array.prototype.slice.call(from, 0, i);
            ar[i] = from[i];
          }
        }
        return to.concat(ar || Array.prototype.slice.call(from));
      }
      typeof SuppressedError === "function" ? SuppressedError : function(error, suppressed, message) {
        var e = new Error(message);
        return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
      };
      var _global = typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : typeof window !== "undefined" ? window : global;
      var keys = Object.keys;
      var isArray = Array.isArray;
      if (typeof Promise !== "undefined" && !_global.Promise) {
        _global.Promise = Promise;
      }
      function extend(obj, extension) {
        if (typeof extension !== "object")
          return obj;
        keys(extension).forEach(function(key) {
          obj[key] = extension[key];
        });
        return obj;
      }
      var getProto = Object.getPrototypeOf;
      var _hasOwn = {}.hasOwnProperty;
      function hasOwn(obj, prop) {
        return _hasOwn.call(obj, prop);
      }
      function props(proto, extension) {
        if (typeof extension === "function")
          extension = extension(getProto(proto));
        (typeof Reflect === "undefined" ? keys : Reflect.ownKeys)(extension).forEach(function(key) {
          setProp(proto, key, extension[key]);
        });
      }
      var defineProperty = Object.defineProperty;
      function setProp(obj, prop, functionOrGetSet, options) {
        defineProperty(obj, prop, extend(functionOrGetSet && hasOwn(functionOrGetSet, "get") && typeof functionOrGetSet.get === "function" ? {
          get: functionOrGetSet.get,
          set: functionOrGetSet.set,
          configurable: true
        } : { value: functionOrGetSet, configurable: true, writable: true }, options));
      }
      function derive(Child) {
        return {
          from: function(Parent) {
            Child.prototype = Object.create(Parent.prototype);
            setProp(Child.prototype, "constructor", Child);
            return {
              extend: props.bind(null, Child.prototype)
            };
          }
        };
      }
      var getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
      function getPropertyDescriptor(obj, prop) {
        var pd = getOwnPropertyDescriptor(obj, prop);
        var proto;
        return pd || (proto = getProto(obj)) && getPropertyDescriptor(proto, prop);
      }
      var _slice = [].slice;
      function slice(args, start, end) {
        return _slice.call(args, start, end);
      }
      function override(origFunc, overridedFactory) {
        return overridedFactory(origFunc);
      }
      function assert(b) {
        if (!b)
          throw new Error("Assertion Failed");
      }
      function asap$1(fn) {
        if (_global.setImmediate)
          setImmediate(fn);
        else
          setTimeout(fn, 0);
      }
      function arrayToObject(array, extractor) {
        return array.reduce(function(result, item, i) {
          var nameAndValue = extractor(item, i);
          if (nameAndValue)
            result[nameAndValue[0]] = nameAndValue[1];
          return result;
        }, {});
      }
      function getByKeyPath(obj, keyPath) {
        if (typeof keyPath === "string" && hasOwn(obj, keyPath))
          return obj[keyPath];
        if (!keyPath)
          return obj;
        if (typeof keyPath !== "string") {
          var rv = [];
          for (var i = 0, l = keyPath.length; i < l; ++i) {
            var val = getByKeyPath(obj, keyPath[i]);
            rv.push(val);
          }
          return rv;
        }
        var period = keyPath.indexOf(".");
        if (period !== -1) {
          var innerObj = obj[keyPath.substr(0, period)];
          return innerObj == null ? void 0 : getByKeyPath(innerObj, keyPath.substr(period + 1));
        }
        return void 0;
      }
      function setByKeyPath(obj, keyPath, value) {
        if (!obj || keyPath === void 0)
          return;
        if ("isFrozen" in Object && Object.isFrozen(obj))
          return;
        if (typeof keyPath !== "string" && "length" in keyPath) {
          assert(typeof value !== "string" && "length" in value);
          for (var i = 0, l = keyPath.length; i < l; ++i) {
            setByKeyPath(obj, keyPath[i], value[i]);
          }
        } else {
          var period = keyPath.indexOf(".");
          if (period !== -1) {
            var currentKeyPath = keyPath.substr(0, period);
            var remainingKeyPath = keyPath.substr(period + 1);
            if (remainingKeyPath === "")
              if (value === void 0) {
                if (isArray(obj) && !isNaN(parseInt(currentKeyPath)))
                  obj.splice(currentKeyPath, 1);
                else
                  delete obj[currentKeyPath];
              } else
                obj[currentKeyPath] = value;
            else {
              var innerObj = obj[currentKeyPath];
              if (!innerObj || !hasOwn(obj, currentKeyPath)) {
                if (value === void 0)
                  return;
                innerObj = obj[currentKeyPath] = {};
              }
              setByKeyPath(innerObj, remainingKeyPath, value);
            }
          } else {
            if (value === void 0) {
              if (isArray(obj) && !isNaN(parseInt(keyPath)))
                obj.splice(keyPath, 1);
              else
                delete obj[keyPath];
            } else
              obj[keyPath] = value;
          }
        }
      }
      function delByKeyPath(obj, keyPath) {
        if (typeof keyPath === "string")
          setByKeyPath(obj, keyPath, void 0);
        else if ("length" in keyPath)
          [].map.call(keyPath, function(kp) {
            setByKeyPath(obj, kp, void 0);
          });
      }
      function shallowClone(obj) {
        var rv = {};
        for (var m in obj) {
          if (hasOwn(obj, m))
            rv[m] = obj[m];
        }
        return rv;
      }
      var concat = [].concat;
      function flatten(a) {
        return concat.apply([], a);
      }
      var intrinsicTypeNames = "BigUint64Array,BigInt64Array,Array,Boolean,String,Date,RegExp,Blob,File,FileList,FileSystemFileHandle,FileSystemDirectoryHandle,ArrayBuffer,DataView,Uint8ClampedArray,ImageBitmap,ImageData,Map,Set,CryptoKey".split(",").concat(flatten([8, 16, 32, 64].map(function(num) {
        return ["Int", "Uint", "Float"].map(function(t) {
          return t + num + "Array";
        });
      }))).filter(function(t) {
        return _global[t];
      });
      var intrinsicTypes = new Set(intrinsicTypeNames.map(function(t) {
        return _global[t];
      }));
      function cloneSimpleObjectTree(o) {
        var rv = {};
        for (var k in o)
          if (hasOwn(o, k)) {
            var v = o[k];
            rv[k] = !v || typeof v !== "object" || intrinsicTypes.has(v.constructor) ? v : cloneSimpleObjectTree(v);
          }
        return rv;
      }
      var circularRefs = null;
      function deepClone(any) {
        circularRefs = /* @__PURE__ */ new WeakMap();
        var rv = innerDeepClone(any);
        circularRefs = null;
        return rv;
      }
      function innerDeepClone(x) {
        if (!x || typeof x !== "object")
          return x;
        var rv = circularRefs.get(x);
        if (rv)
          return rv;
        if (isArray(x)) {
          rv = [];
          circularRefs.set(x, rv);
          for (var i = 0, l = x.length; i < l; ++i) {
            rv.push(innerDeepClone(x[i]));
          }
        } else if (intrinsicTypes.has(x.constructor)) {
          rv = x;
        } else {
          var proto = getProto(x);
          rv = proto === Object.prototype ? {} : Object.create(proto);
          circularRefs.set(x, rv);
          for (var prop in x) {
            if (hasOwn(x, prop)) {
              rv[prop] = innerDeepClone(x[prop]);
            }
          }
        }
        return rv;
      }
      var toString = {}.toString;
      function toStringTag(o) {
        return toString.call(o).slice(8, -1);
      }
      var iteratorSymbol = typeof Symbol !== "undefined" ? Symbol.iterator : "@@iterator";
      var getIteratorOf = typeof iteratorSymbol === "symbol" ? function(x) {
        var i;
        return x != null && (i = x[iteratorSymbol]) && i.apply(x);
      } : function() {
        return null;
      };
      function delArrayItem(a, x) {
        var i = a.indexOf(x);
        if (i >= 0)
          a.splice(i, 1);
        return i >= 0;
      }
      var NO_CHAR_ARRAY = {};
      function getArrayOf(arrayLike) {
        var i, a, x, it;
        if (arguments.length === 1) {
          if (isArray(arrayLike))
            return arrayLike.slice();
          if (this === NO_CHAR_ARRAY && typeof arrayLike === "string")
            return [arrayLike];
          if (it = getIteratorOf(arrayLike)) {
            a = [];
            while (x = it.next(), !x.done)
              a.push(x.value);
            return a;
          }
          if (arrayLike == null)
            return [arrayLike];
          i = arrayLike.length;
          if (typeof i === "number") {
            a = new Array(i);
            while (i--)
              a[i] = arrayLike[i];
            return a;
          }
          return [arrayLike];
        }
        i = arguments.length;
        a = new Array(i);
        while (i--)
          a[i] = arguments[i];
        return a;
      }
      var isAsyncFunction = typeof Symbol !== "undefined" ? function(fn) {
        return fn[Symbol.toStringTag] === "AsyncFunction";
      } : function() {
        return false;
      };
      var dexieErrorNames = [
        "Modify",
        "Bulk",
        "OpenFailed",
        "VersionChange",
        "Schema",
        "Upgrade",
        "InvalidTable",
        "MissingAPI",
        "NoSuchDatabase",
        "InvalidArgument",
        "SubTransaction",
        "Unsupported",
        "Internal",
        "DatabaseClosed",
        "PrematureCommit",
        "ForeignAwait"
      ];
      var idbDomErrorNames = [
        "Unknown",
        "Constraint",
        "Data",
        "TransactionInactive",
        "ReadOnly",
        "Version",
        "NotFound",
        "InvalidState",
        "InvalidAccess",
        "Abort",
        "Timeout",
        "QuotaExceeded",
        "Syntax",
        "DataClone"
      ];
      var errorList = dexieErrorNames.concat(idbDomErrorNames);
      var defaultTexts = {
        VersionChanged: "Database version changed by other database connection",
        DatabaseClosed: "Database has been closed",
        Abort: "Transaction aborted",
        TransactionInactive: "Transaction has already completed or failed",
        MissingAPI: "IndexedDB API missing. Please visit https://tinyurl.com/y2uuvskb"
      };
      function DexieError(name, msg) {
        this.name = name;
        this.message = msg;
      }
      derive(DexieError).from(Error).extend({
        toString: function() {
          return this.name + ": " + this.message;
        }
      });
      function getMultiErrorMessage(msg, failures) {
        return msg + ". Errors: " + Object.keys(failures).map(function(key) {
          return failures[key].toString();
        }).filter(function(v, i, s) {
          return s.indexOf(v) === i;
        }).join("\n");
      }
      function ModifyError(msg, failures, successCount, failedKeys) {
        this.failures = failures;
        this.failedKeys = failedKeys;
        this.successCount = successCount;
        this.message = getMultiErrorMessage(msg, failures);
      }
      derive(ModifyError).from(DexieError);
      function BulkError(msg, failures) {
        this.name = "BulkError";
        this.failures = Object.keys(failures).map(function(pos) {
          return failures[pos];
        });
        this.failuresByPos = failures;
        this.message = getMultiErrorMessage(msg, this.failures);
      }
      derive(BulkError).from(DexieError);
      var errnames = errorList.reduce(function(obj, name) {
        return obj[name] = name + "Error", obj;
      }, {});
      var BaseException = DexieError;
      var exceptions = errorList.reduce(function(obj, name) {
        var fullName = name + "Error";
        function DexieError2(msgOrInner, inner) {
          this.name = fullName;
          if (!msgOrInner) {
            this.message = defaultTexts[name] || fullName;
            this.inner = null;
          } else if (typeof msgOrInner === "string") {
            this.message = "".concat(msgOrInner).concat(!inner ? "" : "\n " + inner);
            this.inner = inner || null;
          } else if (typeof msgOrInner === "object") {
            this.message = "".concat(msgOrInner.name, " ").concat(msgOrInner.message);
            this.inner = msgOrInner;
          }
        }
        derive(DexieError2).from(BaseException);
        obj[name] = DexieError2;
        return obj;
      }, {});
      exceptions.Syntax = SyntaxError;
      exceptions.Type = TypeError;
      exceptions.Range = RangeError;
      var exceptionMap = idbDomErrorNames.reduce(function(obj, name) {
        obj[name + "Error"] = exceptions[name];
        return obj;
      }, {});
      function mapError(domError, message) {
        if (!domError || domError instanceof DexieError || domError instanceof TypeError || domError instanceof SyntaxError || !domError.name || !exceptionMap[domError.name])
          return domError;
        var rv = new exceptionMap[domError.name](message || domError.message, domError);
        if ("stack" in domError) {
          setProp(rv, "stack", {
            get: function() {
              return this.inner.stack;
            }
          });
        }
        return rv;
      }
      var fullNameExceptions = errorList.reduce(function(obj, name) {
        if (["Syntax", "Type", "Range"].indexOf(name) === -1)
          obj[name + "Error"] = exceptions[name];
        return obj;
      }, {});
      fullNameExceptions.ModifyError = ModifyError;
      fullNameExceptions.DexieError = DexieError;
      fullNameExceptions.BulkError = BulkError;
      function nop() {
      }
      function mirror(val) {
        return val;
      }
      function pureFunctionChain(f1, f2) {
        if (f1 == null || f1 === mirror)
          return f2;
        return function(val) {
          return f2(f1(val));
        };
      }
      function callBoth(on1, on2) {
        return function() {
          on1.apply(this, arguments);
          on2.apply(this, arguments);
        };
      }
      function hookCreatingChain(f1, f2) {
        if (f1 === nop)
          return f2;
        return function() {
          var res = f1.apply(this, arguments);
          if (res !== void 0)
            arguments[0] = res;
          var onsuccess = this.onsuccess, onerror = this.onerror;
          this.onsuccess = null;
          this.onerror = null;
          var res2 = f2.apply(this, arguments);
          if (onsuccess)
            this.onsuccess = this.onsuccess ? callBoth(onsuccess, this.onsuccess) : onsuccess;
          if (onerror)
            this.onerror = this.onerror ? callBoth(onerror, this.onerror) : onerror;
          return res2 !== void 0 ? res2 : res;
        };
      }
      function hookDeletingChain(f1, f2) {
        if (f1 === nop)
          return f2;
        return function() {
          f1.apply(this, arguments);
          var onsuccess = this.onsuccess, onerror = this.onerror;
          this.onsuccess = this.onerror = null;
          f2.apply(this, arguments);
          if (onsuccess)
            this.onsuccess = this.onsuccess ? callBoth(onsuccess, this.onsuccess) : onsuccess;
          if (onerror)
            this.onerror = this.onerror ? callBoth(onerror, this.onerror) : onerror;
        };
      }
      function hookUpdatingChain(f1, f2) {
        if (f1 === nop)
          return f2;
        return function(modifications) {
          var res = f1.apply(this, arguments);
          extend(modifications, res);
          var onsuccess = this.onsuccess, onerror = this.onerror;
          this.onsuccess = null;
          this.onerror = null;
          var res2 = f2.apply(this, arguments);
          if (onsuccess)
            this.onsuccess = this.onsuccess ? callBoth(onsuccess, this.onsuccess) : onsuccess;
          if (onerror)
            this.onerror = this.onerror ? callBoth(onerror, this.onerror) : onerror;
          return res === void 0 ? res2 === void 0 ? void 0 : res2 : extend(res, res2);
        };
      }
      function reverseStoppableEventChain(f1, f2) {
        if (f1 === nop)
          return f2;
        return function() {
          if (f2.apply(this, arguments) === false)
            return false;
          return f1.apply(this, arguments);
        };
      }
      function promisableChain(f1, f2) {
        if (f1 === nop)
          return f2;
        return function() {
          var res = f1.apply(this, arguments);
          if (res && typeof res.then === "function") {
            var thiz = this, i = arguments.length, args = new Array(i);
            while (i--)
              args[i] = arguments[i];
            return res.then(function() {
              return f2.apply(thiz, args);
            });
          }
          return f2.apply(this, arguments);
        };
      }
      var debug = typeof location !== "undefined" && /^(http|https):\/\/(localhost|127\.0\.0\.1)/.test(location.href);
      function setDebug(value, filter) {
        debug = value;
      }
      var INTERNAL = {};
      var ZONE_ECHO_LIMIT = 100, _a$1 = typeof Promise === "undefined" ? [] : (function() {
        var globalP = Promise.resolve();
        if (typeof crypto === "undefined" || !crypto.subtle)
          return [globalP, getProto(globalP), globalP];
        var nativeP = crypto.subtle.digest("SHA-512", new Uint8Array([0]));
        return [nativeP, getProto(nativeP), globalP];
      })(), resolvedNativePromise = _a$1[0], nativePromiseProto = _a$1[1], resolvedGlobalPromise = _a$1[2], nativePromiseThen = nativePromiseProto && nativePromiseProto.then;
      var NativePromise = resolvedNativePromise && resolvedNativePromise.constructor;
      var patchGlobalPromise = !!resolvedGlobalPromise;
      function schedulePhysicalTick() {
        queueMicrotask(physicalTick);
      }
      var asap = function(callback, args) {
        microtickQueue.push([callback, args]);
        if (needsNewPhysicalTick) {
          schedulePhysicalTick();
          needsNewPhysicalTick = false;
        }
      };
      var isOutsideMicroTick = true, needsNewPhysicalTick = true, unhandledErrors = [], rejectingErrors = [], rejectionMapper = mirror;
      var globalPSD = {
        id: "global",
        global: true,
        ref: 0,
        unhandleds: [],
        onunhandled: nop,
        pgp: false,
        env: {},
        finalize: nop
      };
      var PSD = globalPSD;
      var microtickQueue = [];
      var numScheduledCalls = 0;
      var tickFinalizers = [];
      function DexiePromise(fn) {
        if (typeof this !== "object")
          throw new TypeError("Promises must be constructed via new");
        this._listeners = [];
        this._lib = false;
        var psd = this._PSD = PSD;
        if (typeof fn !== "function") {
          if (fn !== INTERNAL)
            throw new TypeError("Not a function");
          this._state = arguments[1];
          this._value = arguments[2];
          if (this._state === false)
            handleRejection(this, this._value);
          return;
        }
        this._state = null;
        this._value = null;
        ++psd.ref;
        executePromiseTask(this, fn);
      }
      var thenProp = {
        get: function() {
          var psd = PSD, microTaskId = totalEchoes;
          function then(onFulfilled, onRejected) {
            var _this = this;
            var possibleAwait = !psd.global && (psd !== PSD || microTaskId !== totalEchoes);
            var cleanup = possibleAwait && !decrementExpectedAwaits();
            var rv = new DexiePromise(function(resolve, reject) {
              propagateToListener(_this, new Listener(nativeAwaitCompatibleWrap(onFulfilled, psd, possibleAwait, cleanup), nativeAwaitCompatibleWrap(onRejected, psd, possibleAwait, cleanup), resolve, reject, psd));
            });
            if (this._consoleTask)
              rv._consoleTask = this._consoleTask;
            return rv;
          }
          then.prototype = INTERNAL;
          return then;
        },
        set: function(value) {
          setProp(this, "then", value && value.prototype === INTERNAL ? thenProp : {
            get: function() {
              return value;
            },
            set: thenProp.set
          });
        }
      };
      props(DexiePromise.prototype, {
        then: thenProp,
        _then: function(onFulfilled, onRejected) {
          propagateToListener(this, new Listener(null, null, onFulfilled, onRejected, PSD));
        },
        catch: function(onRejected) {
          if (arguments.length === 1)
            return this.then(null, onRejected);
          var type2 = arguments[0], handler = arguments[1];
          return typeof type2 === "function" ? this.then(null, function(err) {
            return err instanceof type2 ? handler(err) : PromiseReject(err);
          }) : this.then(null, function(err) {
            return err && err.name === type2 ? handler(err) : PromiseReject(err);
          });
        },
        finally: function(onFinally) {
          return this.then(function(value) {
            return DexiePromise.resolve(onFinally()).then(function() {
              return value;
            });
          }, function(err) {
            return DexiePromise.resolve(onFinally()).then(function() {
              return PromiseReject(err);
            });
          });
        },
        timeout: function(ms, msg) {
          var _this = this;
          return ms < Infinity ? new DexiePromise(function(resolve, reject) {
            var handle = setTimeout(function() {
              return reject(new exceptions.Timeout(msg));
            }, ms);
            _this.then(resolve, reject).finally(clearTimeout.bind(null, handle));
          }) : this;
        }
      });
      if (typeof Symbol !== "undefined" && Symbol.toStringTag)
        setProp(DexiePromise.prototype, Symbol.toStringTag, "Dexie.Promise");
      globalPSD.env = snapShot();
      function Listener(onFulfilled, onRejected, resolve, reject, zone) {
        this.onFulfilled = typeof onFulfilled === "function" ? onFulfilled : null;
        this.onRejected = typeof onRejected === "function" ? onRejected : null;
        this.resolve = resolve;
        this.reject = reject;
        this.psd = zone;
      }
      props(DexiePromise, {
        all: function() {
          var values = getArrayOf.apply(null, arguments).map(onPossibleParallellAsync);
          return new DexiePromise(function(resolve, reject) {
            if (values.length === 0)
              resolve([]);
            var remaining = values.length;
            values.forEach(function(a, i) {
              return DexiePromise.resolve(a).then(function(x) {
                values[i] = x;
                if (!--remaining)
                  resolve(values);
              }, reject);
            });
          });
        },
        resolve: function(value) {
          if (value instanceof DexiePromise)
            return value;
          if (value && typeof value.then === "function")
            return new DexiePromise(function(resolve, reject) {
              value.then(resolve, reject);
            });
          var rv = new DexiePromise(INTERNAL, true, value);
          return rv;
        },
        reject: PromiseReject,
        race: function() {
          var values = getArrayOf.apply(null, arguments).map(onPossibleParallellAsync);
          return new DexiePromise(function(resolve, reject) {
            values.map(function(value) {
              return DexiePromise.resolve(value).then(resolve, reject);
            });
          });
        },
        PSD: {
          get: function() {
            return PSD;
          },
          set: function(value) {
            return PSD = value;
          }
        },
        totalEchoes: { get: function() {
          return totalEchoes;
        } },
        newPSD: newScope,
        usePSD,
        scheduler: {
          get: function() {
            return asap;
          },
          set: function(value) {
            asap = value;
          }
        },
        rejectionMapper: {
          get: function() {
            return rejectionMapper;
          },
          set: function(value) {
            rejectionMapper = value;
          }
        },
        follow: function(fn, zoneProps) {
          return new DexiePromise(function(resolve, reject) {
            return newScope(function(resolve2, reject2) {
              var psd = PSD;
              psd.unhandleds = [];
              psd.onunhandled = reject2;
              psd.finalize = callBoth(function() {
                var _this = this;
                run_at_end_of_this_or_next_physical_tick(function() {
                  _this.unhandleds.length === 0 ? resolve2() : reject2(_this.unhandleds[0]);
                });
              }, psd.finalize);
              fn();
            }, zoneProps, resolve, reject);
          });
        }
      });
      if (NativePromise) {
        if (NativePromise.allSettled)
          setProp(DexiePromise, "allSettled", function() {
            var possiblePromises = getArrayOf.apply(null, arguments).map(onPossibleParallellAsync);
            return new DexiePromise(function(resolve) {
              if (possiblePromises.length === 0)
                resolve([]);
              var remaining = possiblePromises.length;
              var results = new Array(remaining);
              possiblePromises.forEach(function(p, i) {
                return DexiePromise.resolve(p).then(function(value) {
                  return results[i] = { status: "fulfilled", value };
                }, function(reason) {
                  return results[i] = { status: "rejected", reason };
                }).then(function() {
                  return --remaining || resolve(results);
                });
              });
            });
          });
        if (NativePromise.any && typeof AggregateError !== "undefined")
          setProp(DexiePromise, "any", function() {
            var possiblePromises = getArrayOf.apply(null, arguments).map(onPossibleParallellAsync);
            return new DexiePromise(function(resolve, reject) {
              if (possiblePromises.length === 0)
                reject(new AggregateError([]));
              var remaining = possiblePromises.length;
              var failures = new Array(remaining);
              possiblePromises.forEach(function(p, i) {
                return DexiePromise.resolve(p).then(function(value) {
                  return resolve(value);
                }, function(failure) {
                  failures[i] = failure;
                  if (!--remaining)
                    reject(new AggregateError(failures));
                });
              });
            });
          });
        if (NativePromise.withResolvers)
          DexiePromise.withResolvers = NativePromise.withResolvers;
      }
      function executePromiseTask(promise, fn) {
        try {
          fn(function(value) {
            if (promise._state !== null)
              return;
            if (value === promise)
              throw new TypeError("A promise cannot be resolved with itself.");
            var shouldExecuteTick = promise._lib && beginMicroTickScope();
            if (value && typeof value.then === "function") {
              executePromiseTask(promise, function(resolve, reject) {
                value instanceof DexiePromise ? value._then(resolve, reject) : value.then(resolve, reject);
              });
            } else {
              promise._state = true;
              promise._value = value;
              propagateAllListeners(promise);
            }
            if (shouldExecuteTick)
              endMicroTickScope();
          }, handleRejection.bind(null, promise));
        } catch (ex) {
          handleRejection(promise, ex);
        }
      }
      function handleRejection(promise, reason) {
        rejectingErrors.push(reason);
        if (promise._state !== null)
          return;
        var shouldExecuteTick = promise._lib && beginMicroTickScope();
        reason = rejectionMapper(reason);
        promise._state = false;
        promise._value = reason;
        addPossiblyUnhandledError(promise);
        propagateAllListeners(promise);
        if (shouldExecuteTick)
          endMicroTickScope();
      }
      function propagateAllListeners(promise) {
        var listeners = promise._listeners;
        promise._listeners = [];
        for (var i = 0, len = listeners.length; i < len; ++i) {
          propagateToListener(promise, listeners[i]);
        }
        var psd = promise._PSD;
        --psd.ref || psd.finalize();
        if (numScheduledCalls === 0) {
          ++numScheduledCalls;
          asap(function() {
            if (--numScheduledCalls === 0)
              finalizePhysicalTick();
          }, []);
        }
      }
      function propagateToListener(promise, listener) {
        if (promise._state === null) {
          promise._listeners.push(listener);
          return;
        }
        var cb = promise._state ? listener.onFulfilled : listener.onRejected;
        if (cb === null) {
          return (promise._state ? listener.resolve : listener.reject)(promise._value);
        }
        ++listener.psd.ref;
        ++numScheduledCalls;
        asap(callListener, [cb, promise, listener]);
      }
      function callListener(cb, promise, listener) {
        try {
          var ret, value = promise._value;
          if (!promise._state && rejectingErrors.length)
            rejectingErrors = [];
          ret = debug && promise._consoleTask ? promise._consoleTask.run(function() {
            return cb(value);
          }) : cb(value);
          if (!promise._state && rejectingErrors.indexOf(value) === -1) {
            markErrorAsHandled(promise);
          }
          listener.resolve(ret);
        } catch (e) {
          listener.reject(e);
        } finally {
          if (--numScheduledCalls === 0)
            finalizePhysicalTick();
          --listener.psd.ref || listener.psd.finalize();
        }
      }
      function physicalTick() {
        usePSD(globalPSD, function() {
          beginMicroTickScope() && endMicroTickScope();
        });
      }
      function beginMicroTickScope() {
        var wasRootExec = isOutsideMicroTick;
        isOutsideMicroTick = false;
        needsNewPhysicalTick = false;
        return wasRootExec;
      }
      function endMicroTickScope() {
        var callbacks, i, l;
        do {
          while (microtickQueue.length > 0) {
            callbacks = microtickQueue;
            microtickQueue = [];
            l = callbacks.length;
            for (i = 0; i < l; ++i) {
              var item = callbacks[i];
              item[0].apply(null, item[1]);
            }
          }
        } while (microtickQueue.length > 0);
        isOutsideMicroTick = true;
        needsNewPhysicalTick = true;
      }
      function finalizePhysicalTick() {
        var unhandledErrs = unhandledErrors;
        unhandledErrors = [];
        unhandledErrs.forEach(function(p) {
          p._PSD.onunhandled.call(null, p._value, p);
        });
        var finalizers = tickFinalizers.slice(0);
        var i = finalizers.length;
        while (i)
          finalizers[--i]();
      }
      function run_at_end_of_this_or_next_physical_tick(fn) {
        function finalizer() {
          fn();
          tickFinalizers.splice(tickFinalizers.indexOf(finalizer), 1);
        }
        tickFinalizers.push(finalizer);
        ++numScheduledCalls;
        asap(function() {
          if (--numScheduledCalls === 0)
            finalizePhysicalTick();
        }, []);
      }
      function addPossiblyUnhandledError(promise) {
        if (!unhandledErrors.some(function(p) {
          return p._value === promise._value;
        }))
          unhandledErrors.push(promise);
      }
      function markErrorAsHandled(promise) {
        var i = unhandledErrors.length;
        while (i)
          if (unhandledErrors[--i]._value === promise._value) {
            unhandledErrors.splice(i, 1);
            return;
          }
      }
      function PromiseReject(reason) {
        return new DexiePromise(INTERNAL, false, reason);
      }
      function wrap(fn, errorCatcher) {
        var psd = PSD;
        return function() {
          var wasRootExec = beginMicroTickScope(), outerScope = PSD;
          try {
            switchToZone(psd, true);
            return fn.apply(this, arguments);
          } catch (e) {
            errorCatcher && errorCatcher(e);
          } finally {
            switchToZone(outerScope, false);
            if (wasRootExec)
              endMicroTickScope();
          }
        };
      }
      var task = { awaits: 0, echoes: 0, id: 0 };
      var taskCounter = 0;
      var zoneStack = [];
      var zoneEchoes = 0;
      var totalEchoes = 0;
      var zone_id_counter = 0;
      function newScope(fn, props2, a1, a2) {
        var parent = PSD, psd = Object.create(parent);
        psd.parent = parent;
        psd.ref = 0;
        psd.global = false;
        psd.id = ++zone_id_counter;
        globalPSD.env;
        psd.env = patchGlobalPromise ? {
          Promise: DexiePromise,
          PromiseProp: {
            value: DexiePromise,
            configurable: true,
            writable: true
          },
          all: DexiePromise.all,
          race: DexiePromise.race,
          allSettled: DexiePromise.allSettled,
          any: DexiePromise.any,
          resolve: DexiePromise.resolve,
          reject: DexiePromise.reject
        } : {};
        if (props2)
          extend(psd, props2);
        ++parent.ref;
        psd.finalize = function() {
          --this.parent.ref || this.parent.finalize();
        };
        var rv = usePSD(psd, fn, a1, a2);
        if (psd.ref === 0)
          psd.finalize();
        return rv;
      }
      function incrementExpectedAwaits() {
        if (!task.id)
          task.id = ++taskCounter;
        ++task.awaits;
        task.echoes += ZONE_ECHO_LIMIT;
        return task.id;
      }
      function decrementExpectedAwaits() {
        if (!task.awaits)
          return false;
        if (--task.awaits === 0)
          task.id = 0;
        task.echoes = task.awaits * ZONE_ECHO_LIMIT;
        return true;
      }
      if (("" + nativePromiseThen).indexOf("[native code]") === -1) {
        incrementExpectedAwaits = decrementExpectedAwaits = nop;
      }
      function onPossibleParallellAsync(possiblePromise) {
        if (task.echoes && possiblePromise && possiblePromise.constructor === NativePromise) {
          incrementExpectedAwaits();
          return possiblePromise.then(function(x) {
            decrementExpectedAwaits();
            return x;
          }, function(e) {
            decrementExpectedAwaits();
            return rejection(e);
          });
        }
        return possiblePromise;
      }
      function zoneEnterEcho(targetZone) {
        ++totalEchoes;
        if (!task.echoes || --task.echoes === 0) {
          task.echoes = task.awaits = task.id = 0;
        }
        zoneStack.push(PSD);
        switchToZone(targetZone, true);
      }
      function zoneLeaveEcho() {
        var zone = zoneStack[zoneStack.length - 1];
        zoneStack.pop();
        switchToZone(zone, false);
      }
      function switchToZone(targetZone, bEnteringZone) {
        var currentZone = PSD;
        if (bEnteringZone ? task.echoes && (!zoneEchoes++ || targetZone !== PSD) : zoneEchoes && (!--zoneEchoes || targetZone !== PSD)) {
          queueMicrotask(bEnteringZone ? zoneEnterEcho.bind(null, targetZone) : zoneLeaveEcho);
        }
        if (targetZone === PSD)
          return;
        PSD = targetZone;
        if (currentZone === globalPSD)
          globalPSD.env = snapShot();
        if (patchGlobalPromise) {
          var GlobalPromise = globalPSD.env.Promise;
          var targetEnv = targetZone.env;
          if (currentZone.global || targetZone.global) {
            Object.defineProperty(_global, "Promise", targetEnv.PromiseProp);
            GlobalPromise.all = targetEnv.all;
            GlobalPromise.race = targetEnv.race;
            GlobalPromise.resolve = targetEnv.resolve;
            GlobalPromise.reject = targetEnv.reject;
            if (targetEnv.allSettled)
              GlobalPromise.allSettled = targetEnv.allSettled;
            if (targetEnv.any)
              GlobalPromise.any = targetEnv.any;
          }
        }
      }
      function snapShot() {
        var GlobalPromise = _global.Promise;
        return patchGlobalPromise ? {
          Promise: GlobalPromise,
          PromiseProp: Object.getOwnPropertyDescriptor(_global, "Promise"),
          all: GlobalPromise.all,
          race: GlobalPromise.race,
          allSettled: GlobalPromise.allSettled,
          any: GlobalPromise.any,
          resolve: GlobalPromise.resolve,
          reject: GlobalPromise.reject
        } : {};
      }
      function usePSD(psd, fn, a1, a2, a3) {
        var outerScope = PSD;
        try {
          switchToZone(psd, true);
          return fn(a1, a2, a3);
        } finally {
          switchToZone(outerScope, false);
        }
      }
      function nativeAwaitCompatibleWrap(fn, zone, possibleAwait, cleanup) {
        return typeof fn !== "function" ? fn : function() {
          var outerZone = PSD;
          if (possibleAwait)
            incrementExpectedAwaits();
          switchToZone(zone, true);
          try {
            return fn.apply(this, arguments);
          } finally {
            switchToZone(outerZone, false);
            if (cleanup)
              queueMicrotask(decrementExpectedAwaits);
          }
        };
      }
      function execInGlobalContext(cb) {
        if (Promise === NativePromise && task.echoes === 0) {
          if (zoneEchoes === 0) {
            cb();
          } else {
            enqueueNativeMicroTask(cb);
          }
        } else {
          setTimeout(cb, 0);
        }
      }
      var rejection = DexiePromise.reject;
      function tempTransaction(db, mode, storeNames, fn) {
        if (!db.idbdb || !db._state.openComplete && !PSD.letThrough && !db._vip) {
          if (db._state.openComplete) {
            return rejection(new exceptions.DatabaseClosed(db._state.dbOpenError));
          }
          if (!db._state.isBeingOpened) {
            if (!db._state.autoOpen)
              return rejection(new exceptions.DatabaseClosed());
            db.open().catch(nop);
          }
          return db._state.dbReadyPromise.then(function() {
            return tempTransaction(db, mode, storeNames, fn);
          });
        } else {
          var trans = db._createTransaction(mode, storeNames, db._dbSchema);
          try {
            trans.create();
            db._state.PR1398_maxLoop = 3;
          } catch (ex) {
            if (ex.name === errnames.InvalidState && db.isOpen() && --db._state.PR1398_maxLoop > 0) {
              console.warn("Dexie: Need to reopen db");
              db.close({ disableAutoOpen: false });
              return db.open().then(function() {
                return tempTransaction(db, mode, storeNames, fn);
              });
            }
            return rejection(ex);
          }
          return trans._promise(mode, function(resolve, reject) {
            return newScope(function() {
              PSD.trans = trans;
              return fn(resolve, reject, trans);
            });
          }).then(function(result) {
            if (mode === "readwrite")
              try {
                trans.idbtrans.commit();
              } catch (_a2) {
              }
            return mode === "readonly" ? result : trans._completion.then(function() {
              return result;
            });
          });
        }
      }
      var DEXIE_VERSION = "4.4.5";
      var maxString = String.fromCharCode(65535);
      var minKey = -Infinity;
      var INVALID_KEY_ARGUMENT = "Invalid key provided. Keys must be of type string, number, Date or Array<string | number | Date>.";
      var STRING_EXPECTED = "String expected.";
      var DEFAULT_MAX_CONNECTIONS = 1e3;
      var DBNAMES_DB = "__dbnames";
      var READONLY = "readonly";
      var READWRITE = "readwrite";
      function combine(filter1, filter2) {
        return filter1 ? filter2 ? function() {
          return filter1.apply(this, arguments) && filter2.apply(this, arguments);
        } : filter1 : filter2;
      }
      var AnyRange = {
        type: 3,
        lower: -Infinity,
        lowerOpen: false,
        upper: [[]],
        upperOpen: false
      };
      function workaroundForUndefinedPrimKey(keyPath) {
        return typeof keyPath === "string" && !/\./.test(keyPath) ? function(obj) {
          if (obj[keyPath] === void 0 && keyPath in obj) {
            obj = deepClone(obj);
            delete obj[keyPath];
          }
          return obj;
        } : function(obj) {
          return obj;
        };
      }
      function Entity2() {
        throw exceptions.Type("Entity instances must never be new:ed. Instances are generated by the framework bypassing the constructor.");
      }
      function cmp2(a, b) {
        try {
          var ta = type(a);
          var tb = type(b);
          if (ta !== tb) {
            if (ta === "Array")
              return 1;
            if (tb === "Array")
              return -1;
            if (ta === "binary")
              return 1;
            if (tb === "binary")
              return -1;
            if (ta === "string")
              return 1;
            if (tb === "string")
              return -1;
            if (ta === "Date")
              return 1;
            if (tb !== "Date")
              return NaN;
            return -1;
          }
          switch (ta) {
            case "number":
            case "Date":
            case "string":
              return a > b ? 1 : a < b ? -1 : 0;
            case "binary": {
              return compareUint8Arrays(getUint8Array(a), getUint8Array(b));
            }
            case "Array":
              return compareArrays(a, b);
          }
        } catch (_a2) {
        }
        return NaN;
      }
      function compareArrays(a, b) {
        var al = a.length;
        var bl = b.length;
        var l = al < bl ? al : bl;
        for (var i = 0; i < l; ++i) {
          var res = cmp2(a[i], b[i]);
          if (res !== 0)
            return res;
        }
        return al === bl ? 0 : al < bl ? -1 : 1;
      }
      function compareUint8Arrays(a, b) {
        var al = a.length;
        var bl = b.length;
        var l = al < bl ? al : bl;
        for (var i = 0; i < l; ++i) {
          if (a[i] !== b[i])
            return a[i] < b[i] ? -1 : 1;
        }
        return al === bl ? 0 : al < bl ? -1 : 1;
      }
      function type(x) {
        var t = typeof x;
        if (t !== "object")
          return t;
        if (ArrayBuffer.isView(x))
          return "binary";
        var tsTag = toStringTag(x);
        return tsTag === "ArrayBuffer" ? "binary" : tsTag;
      }
      function getUint8Array(a) {
        if (a instanceof Uint8Array)
          return a;
        if (ArrayBuffer.isView(a))
          return new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
        return new Uint8Array(a);
      }
      function builtInDeletionTrigger(table, keys2, res) {
        var yProps = table.schema.yProps;
        if (!yProps)
          return res;
        if (keys2 && res.numFailures > 0)
          keys2 = keys2.filter(function(_, i) {
            return !res.failures[i];
          });
        return Promise.all(yProps.map(function(_a2) {
          var updatesTable = _a2.updatesTable;
          return keys2 ? table.db.table(updatesTable).where("k").anyOf(keys2).delete() : table.db.table(updatesTable).clear();
        })).then(function() {
          return res;
        });
      }
      var PropModification2 = (function() {
        function PropModification3(spec) {
          this["@@propmod"] = spec;
        }
        PropModification3.prototype.execute = function(value) {
          var _a2;
          var spec = this["@@propmod"];
          if (spec.add !== void 0) {
            var term = spec.add;
            if (isArray(term)) {
              return __spreadArray(__spreadArray([], isArray(value) ? value : [], true), term, true).sort();
            }
            if (typeof term === "number")
              return (Number(value) || 0) + term;
            if (typeof term === "bigint") {
              try {
                return BigInt(value) + term;
              } catch (_b) {
                return BigInt(0) + term;
              }
            }
            throw new TypeError("Invalid term ".concat(term));
          }
          if (spec.remove !== void 0) {
            var subtrahend_1 = spec.remove;
            if (isArray(subtrahend_1)) {
              return isArray(value) ? value.filter(function(item) {
                return !subtrahend_1.includes(item);
              }).sort() : [];
            }
            if (typeof subtrahend_1 === "number")
              return Number(value) - subtrahend_1;
            if (typeof subtrahend_1 === "bigint") {
              try {
                return BigInt(value) - subtrahend_1;
              } catch (_c) {
                return BigInt(0) - subtrahend_1;
              }
            }
            throw new TypeError("Invalid subtrahend ".concat(subtrahend_1));
          }
          var prefixToReplace = (_a2 = spec.replacePrefix) === null || _a2 === void 0 ? void 0 : _a2[0];
          if (prefixToReplace && typeof value === "string" && value.startsWith(prefixToReplace)) {
            return spec.replacePrefix[1] + value.substring(prefixToReplace.length);
          }
          return value;
        };
        return PropModification3;
      })();
      function applyUpdateSpec(obj, changes) {
        var keyPaths = keys(changes);
        var numKeys = keyPaths.length;
        var anythingModified = false;
        for (var i = 0; i < numKeys; ++i) {
          var keyPath = keyPaths[i];
          var value = changes[keyPath];
          var origValue = getByKeyPath(obj, keyPath);
          if (value instanceof PropModification2) {
            setByKeyPath(obj, keyPath, value.execute(origValue));
            anythingModified = true;
          } else if (origValue !== value) {
            setByKeyPath(obj, keyPath, value);
            anythingModified = true;
          }
        }
        return anythingModified;
      }
      var Table = (function() {
        function Table2() {
        }
        Table2.prototype._trans = function(mode, fn, writeLocked) {
          var trans = this._tx || PSD.trans;
          var tableName = this.name;
          var task2 = debug && typeof console !== "undefined" && console.createTask && console.createTask("Dexie: ".concat(mode === "readonly" ? "read" : "write", " ").concat(this.name));
          function checkTableInTransaction(resolve, reject, trans2) {
            if (!trans2.schema[tableName])
              throw new exceptions.NotFound("Table " + tableName + " not part of transaction");
            return fn(trans2.idbtrans, trans2);
          }
          var wasRootExec = beginMicroTickScope();
          try {
            var p = trans && trans.db._novip === this.db._novip ? trans === PSD.trans ? trans._promise(mode, checkTableInTransaction, writeLocked) : newScope(function() {
              return trans._promise(mode, checkTableInTransaction, writeLocked);
            }, { trans, transless: PSD.transless || PSD }) : tempTransaction(this.db, mode, [this.name], checkTableInTransaction);
            if (task2) {
              p._consoleTask = task2;
              p = p.catch(function(err) {
                console.trace(err);
                return rejection(err);
              });
            }
            return p;
          } finally {
            if (wasRootExec)
              endMicroTickScope();
          }
        };
        Table2.prototype.get = function(keyOrCrit, cb) {
          var _this = this;
          if (keyOrCrit && keyOrCrit.constructor === Object)
            return this.where(keyOrCrit).first(cb);
          if (keyOrCrit == null)
            return rejection(new exceptions.Type("Invalid argument to Table.get()"));
          return this._trans("readonly", function(trans) {
            return _this.core.get({ trans, key: keyOrCrit }).then(function(res) {
              return _this.hook.reading.fire(res);
            });
          }).then(cb);
        };
        Table2.prototype.where = function(indexOrCrit) {
          if (typeof indexOrCrit === "string")
            return new this.db.WhereClause(this, indexOrCrit);
          if (isArray(indexOrCrit))
            return new this.db.WhereClause(this, "[".concat(indexOrCrit.join("+"), "]"));
          var keyPaths = keys(indexOrCrit);
          if (keyPaths.length === 1)
            return this.where(keyPaths[0]).equals(indexOrCrit[keyPaths[0]]);
          var compoundIndex = this.schema.indexes.concat(this.schema.primKey).filter(function(ix) {
            if (ix.compound && keyPaths.every(function(keyPath) {
              return ix.keyPath.indexOf(keyPath) >= 0;
            })) {
              for (var i = 0; i < keyPaths.length; ++i) {
                if (keyPaths.indexOf(ix.keyPath[i]) === -1)
                  return false;
              }
              return true;
            }
            return false;
          }).sort(function(a, b) {
            return a.keyPath.length - b.keyPath.length;
          })[0];
          if (compoundIndex && this.db._maxKey !== maxString) {
            var keyPathsInValidOrder = compoundIndex.keyPath.slice(0, keyPaths.length);
            return this.where(keyPathsInValidOrder).equals(keyPathsInValidOrder.map(function(kp) {
              return indexOrCrit[kp];
            }));
          }
          if (!compoundIndex && debug)
            console.warn("The query ".concat(JSON.stringify(indexOrCrit), " on ").concat(this.name, " would benefit from a ") + "compound index [".concat(keyPaths.join("+"), "]"));
          var idxByName = this.schema.idxByName;
          function equals(a, b) {
            return cmp2(a, b) === 0;
          }
          var _a2 = keyPaths.reduce(function(_a3, keyPath) {
            var prevIndex = _a3[0], prevFilterFn = _a3[1];
            var index = idxByName[keyPath];
            var value = indexOrCrit[keyPath];
            return [
              prevIndex || index,
              prevIndex || !index ? combine(prevFilterFn, index && index.multi ? function(x) {
                var prop = getByKeyPath(x, keyPath);
                return isArray(prop) && prop.some(function(item) {
                  return equals(value, item);
                });
              } : function(x) {
                return equals(value, getByKeyPath(x, keyPath));
              }) : prevFilterFn
            ];
          }, [null, null]), idx = _a2[0], filterFunction = _a2[1];
          return idx ? this.where(idx.name).equals(indexOrCrit[idx.keyPath]).filter(filterFunction) : compoundIndex ? this.filter(filterFunction) : this.where(keyPaths).equals("");
        };
        Table2.prototype.filter = function(filterFunction) {
          return this.toCollection().and(filterFunction);
        };
        Table2.prototype.count = function(thenShortcut) {
          return this.toCollection().count(thenShortcut);
        };
        Table2.prototype.offset = function(offset) {
          return this.toCollection().offset(offset);
        };
        Table2.prototype.limit = function(numRows) {
          return this.toCollection().limit(numRows);
        };
        Table2.prototype.each = function(callback) {
          return this.toCollection().each(callback);
        };
        Table2.prototype.toArray = function(thenShortcut) {
          return this.toCollection().toArray(thenShortcut);
        };
        Table2.prototype.toCollection = function() {
          return new this.db.Collection(new this.db.WhereClause(this));
        };
        Table2.prototype.orderBy = function(index) {
          return new this.db.Collection(new this.db.WhereClause(this, isArray(index) ? "[".concat(index.join("+"), "]") : index));
        };
        Table2.prototype.reverse = function() {
          return this.toCollection().reverse();
        };
        Table2.prototype.mapToClass = function(constructor) {
          var _a2 = this, db = _a2.db, tableName = _a2.name;
          this.schema.mappedClass = constructor;
          if (constructor.prototype instanceof Entity2) {
            constructor = (function(_super) {
              __extends(class_1, _super);
              function class_1() {
                return _super !== null && _super.apply(this, arguments) || this;
              }
              Object.defineProperty(class_1.prototype, "db", {
                get: function() {
                  return db;
                },
                enumerable: false,
                configurable: true
              });
              class_1.prototype.table = function() {
                return tableName;
              };
              return class_1;
            })(constructor);
          }
          var inheritedProps = /* @__PURE__ */ new Set();
          for (var proto = constructor.prototype; proto; proto = getProto(proto)) {
            Object.getOwnPropertyNames(proto).forEach(function(propName) {
              return inheritedProps.add(propName);
            });
          }
          var readHook = function(obj) {
            if (!obj)
              return obj;
            var res = Object.create(constructor.prototype);
            for (var m in obj)
              if (!inheritedProps.has(m))
                try {
                  res[m] = obj[m];
                } catch (_) {
                }
            return res;
          };
          if (this.schema.readHook) {
            this.hook.reading.unsubscribe(this.schema.readHook);
          }
          this.schema.readHook = readHook;
          this.hook("reading", readHook);
          return constructor;
        };
        Table2.prototype.defineClass = function() {
          function Class(content) {
            extend(this, content);
          }
          return this.mapToClass(Class);
        };
        Table2.prototype.add = function(obj, key) {
          var _this = this;
          var _a2 = this.schema.primKey, auto = _a2.auto, keyPath = _a2.keyPath;
          var objToAdd = obj;
          if (keyPath && auto) {
            objToAdd = workaroundForUndefinedPrimKey(keyPath)(obj);
          }
          return this._trans("readwrite", function(trans) {
            return _this.core.mutate({
              trans,
              type: "add",
              keys: key != null ? [key] : null,
              values: [objToAdd]
            });
          }).then(function(res) {
            return res.numFailures ? DexiePromise.reject(res.failures[0]) : res.lastResult;
          }).then(function(lastResult) {
            if (keyPath) {
              try {
                setByKeyPath(obj, keyPath, lastResult);
              } catch (_) {
              }
            }
            return lastResult;
          });
        };
        Table2.prototype.upsert = function(key, modifications) {
          var _this = this;
          var keyPath = this.schema.primKey.keyPath;
          return this._trans("readwrite", function(trans) {
            return _this.core.get({ trans, key }).then(function(existing) {
              var obj = existing !== null && existing !== void 0 ? existing : {};
              applyUpdateSpec(obj, modifications);
              if (keyPath)
                setByKeyPath(obj, keyPath, key);
              return _this.core.mutate({
                trans,
                type: "put",
                values: [obj],
                keys: [key],
                upsert: true,
                updates: { keys: [key], changeSpecs: [modifications] }
              }).then(function(res) {
                return res.numFailures ? DexiePromise.reject(res.failures[0]) : !!existing;
              });
            });
          });
        };
        Table2.prototype.update = function(keyOrObject, modifications) {
          if (typeof keyOrObject === "object" && !isArray(keyOrObject)) {
            var key = getByKeyPath(keyOrObject, this.schema.primKey.keyPath);
            if (key === void 0)
              return rejection(new exceptions.InvalidArgument("Given object does not contain its primary key"));
            return this.where(":id").equals(key).modify(modifications);
          } else {
            return this.where(":id").equals(keyOrObject).modify(modifications);
          }
        };
        Table2.prototype.put = function(obj, key) {
          var _this = this;
          var _a2 = this.schema.primKey, auto = _a2.auto, keyPath = _a2.keyPath;
          var objToAdd = obj;
          if (keyPath && auto) {
            objToAdd = workaroundForUndefinedPrimKey(keyPath)(obj);
          }
          return this._trans("readwrite", function(trans) {
            return _this.core.mutate({
              trans,
              type: "put",
              values: [objToAdd],
              keys: key != null ? [key] : null
            });
          }).then(function(res) {
            return res.numFailures ? DexiePromise.reject(res.failures[0]) : res.lastResult;
          }).then(function(lastResult) {
            if (keyPath) {
              try {
                setByKeyPath(obj, keyPath, lastResult);
              } catch (_) {
              }
            }
            return lastResult;
          });
        };
        Table2.prototype.delete = function(key) {
          var _this = this;
          return this._trans("readwrite", function(trans) {
            return _this.core.mutate({ trans, type: "delete", keys: [key] }).then(function(res) {
              return builtInDeletionTrigger(_this, [key], res);
            }).then(function(res) {
              return res.numFailures ? DexiePromise.reject(res.failures[0]) : void 0;
            });
          });
        };
        Table2.prototype.clear = function() {
          var _this = this;
          return this._trans("readwrite", function(trans) {
            return _this.core.mutate({ trans, type: "deleteRange", range: AnyRange }).then(function(res) {
              return builtInDeletionTrigger(_this, null, res);
            });
          }).then(function(res) {
            return res.numFailures ? DexiePromise.reject(res.failures[0]) : void 0;
          });
        };
        Table2.prototype.bulkGet = function(keys2) {
          var _this = this;
          return this._trans("readonly", function(trans) {
            return _this.core.getMany({
              keys: keys2,
              trans
            }).then(function(result) {
              return result.map(function(res) {
                return _this.hook.reading.fire(res);
              });
            });
          });
        };
        Table2.prototype.bulkAdd = function(objects, keysOrOptions, options) {
          var _this = this;
          var keys2 = Array.isArray(keysOrOptions) ? keysOrOptions : void 0;
          options = options || (keys2 ? void 0 : keysOrOptions);
          var wantResults = options ? options.allKeys : void 0;
          return this._trans("readwrite", function(trans) {
            var _a2 = _this.schema.primKey, auto = _a2.auto, keyPath = _a2.keyPath;
            if (keyPath && keys2)
              throw new exceptions.InvalidArgument("bulkAdd(): keys argument invalid on tables with inbound keys");
            if (keys2 && keys2.length !== objects.length)
              throw new exceptions.InvalidArgument("Arguments objects and keys must have the same length");
            var numObjects = objects.length;
            var objectsToAdd = keyPath && auto ? objects.map(workaroundForUndefinedPrimKey(keyPath)) : objects;
            return _this.core.mutate({
              trans,
              type: "add",
              keys: keys2,
              values: objectsToAdd,
              wantResults
            }).then(function(_a3) {
              var numFailures = _a3.numFailures, results = _a3.results, lastResult = _a3.lastResult, failures = _a3.failures;
              var result = wantResults ? results : lastResult;
              if (numFailures === 0)
                return result;
              throw new BulkError("".concat(_this.name, ".bulkAdd(): ").concat(numFailures, " of ").concat(numObjects, " operations failed"), failures);
            });
          });
        };
        Table2.prototype.bulkPut = function(objects, keysOrOptions, options) {
          var _this = this;
          var keys2 = Array.isArray(keysOrOptions) ? keysOrOptions : void 0;
          options = options || (keys2 ? void 0 : keysOrOptions);
          var wantResults = options ? options.allKeys : void 0;
          return this._trans("readwrite", function(trans) {
            var _a2 = _this.schema.primKey, auto = _a2.auto, keyPath = _a2.keyPath;
            if (keyPath && keys2)
              throw new exceptions.InvalidArgument("bulkPut(): keys argument invalid on tables with inbound keys");
            if (keys2 && keys2.length !== objects.length)
              throw new exceptions.InvalidArgument("Arguments objects and keys must have the same length");
            var numObjects = objects.length;
            var objectsToPut = keyPath && auto ? objects.map(workaroundForUndefinedPrimKey(keyPath)) : objects;
            return _this.core.mutate({
              trans,
              type: "put",
              keys: keys2,
              values: objectsToPut,
              wantResults
            }).then(function(_a3) {
              var numFailures = _a3.numFailures, results = _a3.results, lastResult = _a3.lastResult, failures = _a3.failures;
              var result = wantResults ? results : lastResult;
              if (numFailures === 0)
                return result;
              throw new BulkError("".concat(_this.name, ".bulkPut(): ").concat(numFailures, " of ").concat(numObjects, " operations failed"), failures);
            });
          });
        };
        Table2.prototype.bulkUpdate = function(keysAndChanges) {
          var _this = this;
          var coreTable = this.core;
          var keys2 = keysAndChanges.map(function(entry) {
            return entry.key;
          });
          var changeSpecs = keysAndChanges.map(function(entry) {
            return entry.changes;
          });
          var offsetMap = [];
          return this._trans("readwrite", function(trans) {
            return coreTable.getMany({ trans, keys: keys2, cache: "clone" }).then(function(objs) {
              var resultKeys = [];
              var resultObjs = [];
              keysAndChanges.forEach(function(_a2, idx) {
                var key = _a2.key, changes = _a2.changes;
                var obj = objs[idx];
                if (obj) {
                  for (var _i = 0, _b = Object.keys(changes); _i < _b.length; _i++) {
                    var keyPath = _b[_i];
                    var value = changes[keyPath];
                    if (keyPath === _this.schema.primKey.keyPath) {
                      if (cmp2(value, key) !== 0) {
                        throw new exceptions.Constraint("Cannot update primary key in bulkUpdate()");
                      }
                    } else {
                      setByKeyPath(obj, keyPath, value);
                    }
                  }
                  offsetMap.push(idx);
                  resultKeys.push(key);
                  resultObjs.push(obj);
                }
              });
              var numEntries = resultKeys.length;
              return coreTable.mutate({
                trans,
                type: "put",
                keys: resultKeys,
                values: resultObjs,
                updates: {
                  keys: keys2,
                  changeSpecs
                }
              }).then(function(_a2) {
                var numFailures = _a2.numFailures, failures = _a2.failures;
                if (numFailures === 0)
                  return numEntries;
                for (var _i = 0, _b = Object.keys(failures); _i < _b.length; _i++) {
                  var offset = _b[_i];
                  var mappedOffset = offsetMap[Number(offset)];
                  if (mappedOffset != null) {
                    var failure = failures[offset];
                    delete failures[offset];
                    failures[mappedOffset] = failure;
                  }
                }
                throw new BulkError("".concat(_this.name, ".bulkUpdate(): ").concat(numFailures, " of ").concat(numEntries, " operations failed"), failures);
              });
            });
          });
        };
        Table2.prototype.bulkDelete = function(keys2) {
          var _this = this;
          var numKeys = keys2.length;
          return this._trans("readwrite", function(trans) {
            return _this.core.mutate({ trans, type: "delete", keys: keys2 }).then(function(res) {
              return builtInDeletionTrigger(_this, keys2, res);
            });
          }).then(function(_a2) {
            var numFailures = _a2.numFailures, lastResult = _a2.lastResult, failures = _a2.failures;
            if (numFailures === 0)
              return lastResult;
            throw new BulkError("".concat(_this.name, ".bulkDelete(): ").concat(numFailures, " of ").concat(numKeys, " operations failed"), failures);
          });
        };
        return Table2;
      })();
      function Events(ctx) {
        var evs = {};
        var rv = function(eventName, subscriber) {
          if (subscriber) {
            var i2 = arguments.length, args = new Array(i2 - 1);
            while (--i2)
              args[i2 - 1] = arguments[i2];
            evs[eventName].subscribe.apply(null, args);
            return ctx;
          } else if (typeof eventName === "string") {
            return evs[eventName];
          }
        };
        rv.addEventType = add3;
        for (var i = 1, l = arguments.length; i < l; ++i) {
          add3(arguments[i]);
        }
        return rv;
        function add3(eventName, chainFunction, defaultFunction) {
          if (typeof eventName === "object")
            return addConfiguredEvents(eventName);
          if (!chainFunction)
            chainFunction = reverseStoppableEventChain;
          if (!defaultFunction)
            defaultFunction = nop;
          var context = {
            subscribers: [],
            fire: defaultFunction,
            subscribe: function(cb) {
              if (context.subscribers.indexOf(cb) === -1) {
                context.subscribers.push(cb);
                context.fire = chainFunction(context.fire, cb);
              }
            },
            unsubscribe: function(cb) {
              context.subscribers = context.subscribers.filter(function(fn) {
                return fn !== cb;
              });
              context.fire = context.subscribers.reduce(chainFunction, defaultFunction);
            }
          };
          evs[eventName] = rv[eventName] = context;
          return context;
        }
        function addConfiguredEvents(cfg) {
          keys(cfg).forEach(function(eventName) {
            var args = cfg[eventName];
            if (isArray(args)) {
              add3(eventName, cfg[eventName][0], cfg[eventName][1]);
            } else if (args === "asap") {
              var context = add3(eventName, mirror, function fire() {
                var i2 = arguments.length, args2 = new Array(i2);
                while (i2--)
                  args2[i2] = arguments[i2];
                context.subscribers.forEach(function(fn) {
                  asap$1(function fireEvent() {
                    fn.apply(null, args2);
                  });
                });
              });
            } else
              throw new exceptions.InvalidArgument("Invalid event config");
          });
        }
      }
      function makeClassConstructor(prototype, constructor) {
        derive(constructor).from({ prototype });
        return constructor;
      }
      function createTableConstructor(db) {
        return makeClassConstructor(Table.prototype, function Table2(name, tableSchema, trans) {
          this.db = db;
          this._tx = trans;
          this.name = name;
          this.schema = tableSchema;
          this.hook = db._allTables[name] ? db._allTables[name].hook : Events(null, {
            creating: [hookCreatingChain, nop],
            reading: [pureFunctionChain, mirror],
            updating: [hookUpdatingChain, nop],
            deleting: [hookDeletingChain, nop]
          });
        });
      }
      function isPlainKeyRange(ctx, ignoreLimitFilter) {
        return !(ctx.filter || ctx.algorithm || ctx.or) && (ignoreLimitFilter ? ctx.justLimit : !ctx.replayFilter);
      }
      function addFilter(ctx, fn) {
        ctx.filter = combine(ctx.filter, fn);
      }
      function addReplayFilter(ctx, factory, isLimitFilter) {
        var curr = ctx.replayFilter;
        ctx.replayFilter = curr ? function() {
          return combine(curr(), factory());
        } : factory;
        ctx.justLimit = isLimitFilter && !curr;
      }
      function addMatchFilter(ctx, fn) {
        ctx.isMatch = combine(ctx.isMatch, fn);
      }
      function getIndexOrStore(ctx, coreSchema) {
        if (ctx.isPrimKey)
          return coreSchema.primaryKey;
        var index = coreSchema.getIndexByKeyPath(ctx.index);
        if (!index)
          throw new exceptions.Schema("KeyPath " + ctx.index + " on object store " + coreSchema.name + " is not indexed");
        return index;
      }
      function openCursor(ctx, coreTable, trans) {
        var index = getIndexOrStore(ctx, coreTable.schema);
        return coreTable.openCursor({
          trans,
          values: !ctx.keysOnly,
          reverse: ctx.dir === "prev",
          unique: !!ctx.unique,
          query: {
            index,
            range: ctx.range
          }
        });
      }
      function iter(ctx, fn, coreTrans, coreTable) {
        var filter = ctx.replayFilter ? combine(ctx.filter, ctx.replayFilter()) : ctx.filter;
        if (!ctx.or) {
          return iterate(openCursor(ctx, coreTable, coreTrans), combine(ctx.algorithm, filter), fn, !ctx.keysOnly && ctx.valueMapper);
        } else {
          var set_1 = {};
          var union = function(item, cursor, advance) {
            if (!filter || filter(cursor, advance, function(result) {
              return cursor.stop(result);
            }, function(err) {
              return cursor.fail(err);
            })) {
              var primaryKey = cursor.primaryKey;
              var key = "" + primaryKey;
              if (key === "[object ArrayBuffer]")
                key = "" + new Uint8Array(primaryKey);
              if (!hasOwn(set_1, key)) {
                set_1[key] = true;
                fn(item, cursor, advance);
              }
            }
          };
          return Promise.all([
            ctx.or._iterate(union, coreTrans),
            iterate(openCursor(ctx, coreTable, coreTrans), ctx.algorithm, union, !ctx.keysOnly && ctx.valueMapper)
          ]);
        }
      }
      function iterate(cursorPromise, filter, fn, valueMapper) {
        var mappedFn = valueMapper ? function(x, c, a) {
          return fn(valueMapper(x), c, a);
        } : fn;
        var wrappedFn = wrap(mappedFn);
        return cursorPromise.then(function(cursor) {
          if (cursor) {
            return cursor.start(function() {
              var c = function() {
                return cursor.continue();
              };
              if (!filter || filter(cursor, function(advancer) {
                return c = advancer;
              }, function(val) {
                cursor.stop(val);
                c = nop;
              }, function(e) {
                cursor.fail(e);
                c = nop;
              }))
                wrappedFn(cursor.value, cursor, function(advancer) {
                  return c = advancer;
                });
              c();
            });
          }
        });
      }
      var Collection = (function() {
        function Collection2() {
        }
        Collection2.prototype._read = function(fn, cb) {
          var ctx = this._ctx;
          return ctx.error ? ctx.table._trans(null, rejection.bind(null, ctx.error)) : ctx.table._trans("readonly", fn).then(cb);
        };
        Collection2.prototype._write = function(fn) {
          var ctx = this._ctx;
          return ctx.error ? ctx.table._trans(null, rejection.bind(null, ctx.error)) : ctx.table._trans("readwrite", fn, "locked");
        };
        Collection2.prototype._addAlgorithm = function(fn) {
          var ctx = this._ctx;
          ctx.algorithm = combine(ctx.algorithm, fn);
        };
        Collection2.prototype._iterate = function(fn, coreTrans) {
          return iter(this._ctx, fn, coreTrans, this._ctx.table.core);
        };
        Collection2.prototype.clone = function(props2) {
          var rv = Object.create(this.constructor.prototype), ctx = Object.create(this._ctx);
          if (props2)
            extend(ctx, props2);
          rv._ctx = ctx;
          return rv;
        };
        Collection2.prototype.raw = function() {
          this._ctx.valueMapper = null;
          return this;
        };
        Collection2.prototype.each = function(fn) {
          var ctx = this._ctx;
          return this._read(function(trans) {
            return iter(ctx, fn, trans, ctx.table.core);
          });
        };
        Collection2.prototype.count = function(cb) {
          var _this = this;
          return this._read(function(trans) {
            var ctx = _this._ctx;
            var coreTable = ctx.table.core;
            if (isPlainKeyRange(ctx, true)) {
              return coreTable.count({
                trans,
                query: {
                  index: getIndexOrStore(ctx, coreTable.schema),
                  range: ctx.range
                }
              }).then(function(count2) {
                return Math.min(count2, ctx.limit);
              });
            } else {
              var count = 0;
              return iter(ctx, function() {
                ++count;
                return false;
              }, trans, coreTable).then(function() {
                return count;
              });
            }
          }).then(cb);
        };
        Collection2.prototype.sortBy = function(keyPath, cb) {
          var parts = keyPath.split(".").reverse(), lastPart = parts[0], lastIndex = parts.length - 1;
          function getval(obj, i) {
            if (i)
              return getval(obj[parts[i]], i - 1);
            return obj[lastPart];
          }
          var order = this._ctx.dir === "next" ? 1 : -1;
          function sorter(a, b) {
            var aVal = getval(a, lastIndex), bVal = getval(b, lastIndex);
            return cmp2(aVal, bVal) * order;
          }
          return this.toArray(function(a) {
            return a.slice().sort(sorter);
          }).then(cb);
        };
        Collection2.prototype.toArray = function(cb) {
          var _this = this;
          return this._read(function(trans) {
            var ctx = _this._ctx;
            if (isPlainKeyRange(ctx, true) && ctx.limit > 0) {
              var valueMapper_1 = ctx.valueMapper;
              var index = getIndexOrStore(ctx, ctx.table.core.schema);
              return ctx.table.core.query({
                trans,
                limit: ctx.limit,
                values: true,
                direction: ctx.dir === "prev" ? "prev" : void 0,
                query: {
                  index,
                  range: ctx.range
                }
              }).then(function(_a2) {
                var result = _a2.result;
                return valueMapper_1 ? result.map(valueMapper_1) : result;
              });
            } else {
              var a_1 = [];
              return iter(ctx, function(item) {
                return a_1.push(item);
              }, trans, ctx.table.core).then(function() {
                return a_1;
              });
            }
          }, cb);
        };
        Collection2.prototype.offset = function(offset) {
          var ctx = this._ctx;
          if (offset <= 0)
            return this;
          ctx.offset += offset;
          if (isPlainKeyRange(ctx)) {
            addReplayFilter(ctx, function() {
              var offsetLeft = offset;
              return function(cursor, advance) {
                if (offsetLeft === 0)
                  return true;
                if (offsetLeft === 1) {
                  --offsetLeft;
                  return false;
                }
                advance(function() {
                  cursor.advance(offsetLeft);
                  offsetLeft = 0;
                });
                return false;
              };
            });
          } else {
            addReplayFilter(ctx, function() {
              var offsetLeft = offset;
              return function() {
                return --offsetLeft < 0;
              };
            });
          }
          return this;
        };
        Collection2.prototype.limit = function(numRows) {
          this._ctx.limit = Math.min(this._ctx.limit, numRows);
          addReplayFilter(this._ctx, function() {
            var rowsLeft = numRows;
            return function(cursor, advance, resolve) {
              if (--rowsLeft <= 0)
                advance(resolve);
              return rowsLeft >= 0;
            };
          }, true);
          return this;
        };
        Collection2.prototype.until = function(filterFunction, bIncludeStopEntry) {
          addFilter(this._ctx, function(cursor, advance, resolve) {
            if (filterFunction(cursor.value)) {
              advance(resolve);
              return bIncludeStopEntry;
            } else {
              return true;
            }
          });
          return this;
        };
        Collection2.prototype.first = function(cb) {
          return this.limit(1).toArray(function(a) {
            return a[0];
          }).then(cb);
        };
        Collection2.prototype.last = function(cb) {
          return this.reverse().first(cb);
        };
        Collection2.prototype.filter = function(filterFunction) {
          addFilter(this._ctx, function(cursor) {
            return filterFunction(cursor.value);
          });
          addMatchFilter(this._ctx, filterFunction);
          return this;
        };
        Collection2.prototype.and = function(filter) {
          return this.filter(filter);
        };
        Collection2.prototype.or = function(indexName) {
          return new this.db.WhereClause(this._ctx.table, indexName, this);
        };
        Collection2.prototype.reverse = function() {
          this._ctx.dir = this._ctx.dir === "prev" ? "next" : "prev";
          if (this._ondirectionchange)
            this._ondirectionchange(this._ctx.dir);
          return this;
        };
        Collection2.prototype.desc = function() {
          return this.reverse();
        };
        Collection2.prototype.eachKey = function(cb) {
          var ctx = this._ctx;
          ctx.keysOnly = !ctx.isMatch;
          return this.each(function(val, cursor) {
            cb(cursor.key, cursor);
          });
        };
        Collection2.prototype.eachUniqueKey = function(cb) {
          this._ctx.unique = "unique";
          return this.eachKey(cb);
        };
        Collection2.prototype.eachPrimaryKey = function(cb) {
          var ctx = this._ctx;
          ctx.keysOnly = !ctx.isMatch;
          return this.each(function(val, cursor) {
            cb(cursor.primaryKey, cursor);
          });
        };
        Collection2.prototype.keys = function(cb) {
          var ctx = this._ctx;
          ctx.keysOnly = !ctx.isMatch;
          var a = [];
          return this.each(function(item, cursor) {
            a.push(cursor.key);
          }).then(function() {
            return a;
          }).then(cb);
        };
        Collection2.prototype.primaryKeys = function(cb) {
          var ctx = this._ctx;
          if (isPlainKeyRange(ctx, true) && ctx.limit > 0) {
            return this._read(function(trans) {
              var index = getIndexOrStore(ctx, ctx.table.core.schema);
              return ctx.table.core.query({
                trans,
                values: false,
                limit: ctx.limit,
                direction: ctx.dir === "prev" ? "prev" : void 0,
                query: {
                  index,
                  range: ctx.range
                }
              });
            }).then(function(_a2) {
              var result = _a2.result;
              return result;
            }).then(cb);
          }
          ctx.keysOnly = !ctx.isMatch;
          var a = [];
          return this.each(function(item, cursor) {
            a.push(cursor.primaryKey);
          }).then(function() {
            return a;
          }).then(cb);
        };
        Collection2.prototype.uniqueKeys = function(cb) {
          this._ctx.unique = "unique";
          return this.keys(cb);
        };
        Collection2.prototype.firstKey = function(cb) {
          return this.limit(1).keys(function(a) {
            return a[0];
          }).then(cb);
        };
        Collection2.prototype.lastKey = function(cb) {
          return this.reverse().firstKey(cb);
        };
        Collection2.prototype.distinct = function() {
          var ctx = this._ctx, idx = ctx.index && ctx.table.schema.idxByName[ctx.index];
          if (!idx || !idx.multi)
            return this;
          var set = {};
          addFilter(this._ctx, function(cursor) {
            var strKey = cursor.primaryKey.toString();
            var found = hasOwn(set, strKey);
            set[strKey] = true;
            return !found;
          });
          return this;
        };
        Collection2.prototype.modify = function(changes) {
          var _this = this;
          var ctx = this._ctx;
          return this._write(function(trans) {
            var modifyer;
            if (typeof changes === "function") {
              modifyer = changes;
            } else {
              modifyer = function(item) {
                return applyUpdateSpec(item, changes);
              };
            }
            var coreTable = ctx.table.core;
            var _a2 = coreTable.schema.primaryKey, outbound = _a2.outbound, extractKey = _a2.extractKey;
            var limit = 200;
            var modifyChunkSize = _this.db._options.modifyChunkSize;
            if (modifyChunkSize) {
              if (typeof modifyChunkSize == "object") {
                limit = modifyChunkSize[coreTable.name] || modifyChunkSize["*"] || 200;
              } else {
                limit = modifyChunkSize;
              }
            }
            var totalFailures = [];
            var successCount = 0;
            var failedKeys = [];
            var applyMutateResult = function(expectedCount, res) {
              var failures = res.failures, numFailures = res.numFailures;
              successCount += expectedCount - numFailures;
              for (var _i = 0, _a3 = keys(failures); _i < _a3.length; _i++) {
                var pos = _a3[_i];
                totalFailures.push(failures[pos]);
              }
            };
            var isUnconditionalDelete = changes === deleteCallback;
            return _this.clone().primaryKeys().then(function(keys2) {
              var criteria = isPlainKeyRange(ctx) && ctx.limit === Infinity && (typeof changes !== "function" || isUnconditionalDelete) && {
                index: ctx.index,
                range: ctx.range
              };
              var nextChunk = function(offset) {
                var count = Math.min(limit, keys2.length - offset);
                var keysInChunk = keys2.slice(offset, offset + count);
                return (isUnconditionalDelete ? Promise.resolve([]) : coreTable.getMany({
                  trans,
                  keys: keysInChunk,
                  cache: "immutable"
                })).then(function(values) {
                  var addValues = [];
                  var putValues = [];
                  var putKeys = outbound ? [] : null;
                  var deleteKeys = isUnconditionalDelete ? keysInChunk : [];
                  if (!isUnconditionalDelete)
                    for (var i = 0; i < count; ++i) {
                      var origValue = values[i];
                      var ctx_1 = {
                        value: deepClone(origValue),
                        primKey: keys2[offset + i]
                      };
                      if (modifyer.call(ctx_1, ctx_1.value, ctx_1) !== false) {
                        if (ctx_1.value == null) {
                          deleteKeys.push(keys2[offset + i]);
                        } else if (!outbound && cmp2(extractKey(origValue), extractKey(ctx_1.value)) !== 0) {
                          deleteKeys.push(keys2[offset + i]);
                          addValues.push(ctx_1.value);
                        } else {
                          putValues.push(ctx_1.value);
                          if (outbound)
                            putKeys.push(keys2[offset + i]);
                        }
                      }
                    }
                  return Promise.resolve(addValues.length > 0 && coreTable.mutate({ trans, type: "add", values: addValues }).then(function(res) {
                    for (var pos in res.failures) {
                      deleteKeys.splice(parseInt(pos), 1);
                    }
                    applyMutateResult(addValues.length, res);
                  })).then(function() {
                    return (putValues.length > 0 || criteria && typeof changes === "object") && coreTable.mutate({
                      trans,
                      type: "put",
                      keys: putKeys,
                      values: putValues,
                      criteria,
                      changeSpec: typeof changes !== "function" && changes,
                      isAdditionalChunk: offset > 0
                    }).then(function(res) {
                      return applyMutateResult(putValues.length, res);
                    });
                  }).then(function() {
                    return (deleteKeys.length > 0 || criteria && isUnconditionalDelete) && coreTable.mutate({
                      trans,
                      type: "delete",
                      keys: deleteKeys,
                      criteria,
                      isAdditionalChunk: offset > 0
                    }).then(function(res) {
                      return builtInDeletionTrigger(ctx.table, deleteKeys, res);
                    }).then(function(res) {
                      return applyMutateResult(deleteKeys.length, res);
                    });
                  }).then(function() {
                    return keys2.length > offset + count && nextChunk(offset + limit);
                  });
                });
              };
              return nextChunk(0).then(function() {
                if (totalFailures.length > 0)
                  throw new ModifyError("Error modifying one or more objects", totalFailures, successCount, failedKeys);
                return keys2.length;
              });
            });
          });
        };
        Collection2.prototype.delete = function() {
          var ctx = this._ctx, range = ctx.range;
          if (isPlainKeyRange(ctx) && !ctx.table.schema.yProps && (ctx.isPrimKey || range.type === 3)) {
            return this._write(function(trans) {
              var primaryKey = ctx.table.core.schema.primaryKey;
              var coreRange = range;
              return ctx.table.core.count({ trans, query: { index: primaryKey, range: coreRange } }).then(function(count) {
                return ctx.table.core.mutate({ trans, type: "deleteRange", range: coreRange }).then(function(_a2) {
                  var failures = _a2.failures, numFailures = _a2.numFailures;
                  if (numFailures)
                    throw new ModifyError("Could not delete some values", Object.keys(failures).map(function(pos) {
                      return failures[pos];
                    }), count - numFailures);
                  return count - numFailures;
                });
              });
            });
          }
          return this.modify(deleteCallback);
        };
        return Collection2;
      })();
      var deleteCallback = function(value, ctx) {
        return ctx.value = null;
      };
      function createCollectionConstructor(db) {
        return makeClassConstructor(Collection.prototype, function Collection2(whereClause, keyRangeGenerator) {
          this.db = db;
          var keyRange = AnyRange, error = null;
          if (keyRangeGenerator)
            try {
              keyRange = keyRangeGenerator();
            } catch (ex) {
              error = ex;
            }
          var whereCtx = whereClause._ctx;
          var table = whereCtx.table;
          var readingHook = table.hook.reading.fire;
          this._ctx = {
            table,
            index: whereCtx.index,
            isPrimKey: !whereCtx.index || table.schema.primKey.keyPath && whereCtx.index === table.schema.primKey.name,
            range: keyRange,
            keysOnly: false,
            dir: "next",
            unique: "",
            algorithm: null,
            filter: null,
            replayFilter: null,
            justLimit: true,
            isMatch: null,
            offset: 0,
            limit: Infinity,
            error,
            or: whereCtx.or,
            valueMapper: readingHook !== mirror ? readingHook : null
          };
        });
      }
      function simpleCompare(a, b) {
        return a < b ? -1 : a === b ? 0 : 1;
      }
      function simpleCompareReverse(a, b) {
        return a > b ? -1 : a === b ? 0 : 1;
      }
      function fail(collectionOrWhereClause, err, T) {
        var collection = collectionOrWhereClause instanceof WhereClause ? new collectionOrWhereClause.Collection(collectionOrWhereClause) : collectionOrWhereClause;
        collection._ctx.error = T ? new T(err) : new TypeError(err);
        return collection;
      }
      function emptyCollection(whereClause) {
        return new whereClause.Collection(whereClause, function() {
          return rangeEqual("");
        }).limit(0);
      }
      function upperFactory(dir) {
        return dir === "next" ? function(s) {
          return s.toUpperCase();
        } : function(s) {
          return s.toLowerCase();
        };
      }
      function lowerFactory(dir) {
        return dir === "next" ? function(s) {
          return s.toLowerCase();
        } : function(s) {
          return s.toUpperCase();
        };
      }
      function nextCasing(key, lowerKey, upperNeedle, lowerNeedle, cmp3, dir) {
        var length = Math.min(key.length, lowerNeedle.length);
        var llp = -1;
        for (var i = 0; i < length; ++i) {
          var lwrKeyChar = lowerKey[i];
          if (lwrKeyChar !== lowerNeedle[i]) {
            if (cmp3(key[i], upperNeedle[i]) < 0)
              return key.substr(0, i) + upperNeedle[i] + upperNeedle.substr(i + 1);
            if (cmp3(key[i], lowerNeedle[i]) < 0)
              return key.substr(0, i) + lowerNeedle[i] + upperNeedle.substr(i + 1);
            if (llp >= 0)
              return key.substr(0, llp) + lowerKey[llp] + upperNeedle.substr(llp + 1);
            return null;
          }
          if (cmp3(key[i], lwrKeyChar) < 0)
            llp = i;
        }
        if (length < lowerNeedle.length && dir === "next")
          return key + upperNeedle.substr(key.length);
        if (length < key.length && dir === "prev")
          return key.substr(0, upperNeedle.length);
        return llp < 0 ? null : key.substr(0, llp) + lowerNeedle[llp] + upperNeedle.substr(llp + 1);
      }
      function addIgnoreCaseAlgorithm(whereClause, match, needles, suffix) {
        var upper, lower, compare, upperNeedles, lowerNeedles, direction, nextKeySuffix, needlesLen = needles.length;
        if (!needles.every(function(s) {
          return typeof s === "string";
        })) {
          return fail(whereClause, STRING_EXPECTED);
        }
        function initDirection(dir) {
          upper = upperFactory(dir);
          lower = lowerFactory(dir);
          compare = dir === "next" ? simpleCompare : simpleCompareReverse;
          var needleBounds = needles.map(function(needle) {
            return { lower: lower(needle), upper: upper(needle) };
          }).sort(function(a, b) {
            return compare(a.lower, b.lower);
          });
          upperNeedles = needleBounds.map(function(nb) {
            return nb.upper;
          });
          lowerNeedles = needleBounds.map(function(nb) {
            return nb.lower;
          });
          direction = dir;
          nextKeySuffix = dir === "next" ? "" : suffix;
        }
        initDirection("next");
        var c = new whereClause.Collection(whereClause, function() {
          return createRange(upperNeedles[0], lowerNeedles[needlesLen - 1] + suffix);
        });
        c._ondirectionchange = function(direction2) {
          initDirection(direction2);
        };
        var firstPossibleNeedle = 0;
        c._addAlgorithm(function(cursor, advance, resolve) {
          var key = cursor.key;
          if (typeof key !== "string")
            return false;
          var lowerKey = lower(key);
          if (match(lowerKey, lowerNeedles, firstPossibleNeedle)) {
            return true;
          } else {
            var lowestPossibleCasing = null;
            for (var i = firstPossibleNeedle; i < needlesLen; ++i) {
              var casing = nextCasing(key, lowerKey, upperNeedles[i], lowerNeedles[i], compare, direction);
              if (casing === null && lowestPossibleCasing === null)
                firstPossibleNeedle = i + 1;
              else if (lowestPossibleCasing === null || compare(lowestPossibleCasing, casing) > 0) {
                lowestPossibleCasing = casing;
              }
            }
            if (lowestPossibleCasing !== null) {
              advance(function() {
                cursor.continue(lowestPossibleCasing + nextKeySuffix);
              });
            } else {
              advance(resolve);
            }
            return false;
          }
        });
        return c;
      }
      function createRange(lower, upper, lowerOpen, upperOpen) {
        return {
          type: 2,
          lower,
          upper,
          lowerOpen,
          upperOpen
        };
      }
      function rangeEqual(value) {
        return {
          type: 1,
          lower: value,
          upper: value
        };
      }
      var WhereClause = (function() {
        function WhereClause2() {
        }
        Object.defineProperty(WhereClause2.prototype, "Collection", {
          get: function() {
            return this._ctx.table.db.Collection;
          },
          enumerable: false,
          configurable: true
        });
        WhereClause2.prototype.between = function(lower, upper, includeLower, includeUpper) {
          includeLower = includeLower !== false;
          includeUpper = includeUpper === true;
          try {
            if (this._cmp(lower, upper) > 0 || this._cmp(lower, upper) === 0 && (includeLower || includeUpper) && !(includeLower && includeUpper))
              return emptyCollection(this);
            return new this.Collection(this, function() {
              return createRange(lower, upper, !includeLower, !includeUpper);
            });
          } catch (e) {
            return fail(this, INVALID_KEY_ARGUMENT);
          }
        };
        WhereClause2.prototype.equals = function(value) {
          if (value == null)
            return fail(this, INVALID_KEY_ARGUMENT);
          return new this.Collection(this, function() {
            return rangeEqual(value);
          });
        };
        WhereClause2.prototype.above = function(value) {
          if (value == null)
            return fail(this, INVALID_KEY_ARGUMENT);
          return new this.Collection(this, function() {
            return createRange(value, void 0, true);
          });
        };
        WhereClause2.prototype.aboveOrEqual = function(value) {
          if (value == null)
            return fail(this, INVALID_KEY_ARGUMENT);
          return new this.Collection(this, function() {
            return createRange(value, void 0, false);
          });
        };
        WhereClause2.prototype.below = function(value) {
          if (value == null)
            return fail(this, INVALID_KEY_ARGUMENT);
          return new this.Collection(this, function() {
            return createRange(void 0, value, false, true);
          });
        };
        WhereClause2.prototype.belowOrEqual = function(value) {
          if (value == null)
            return fail(this, INVALID_KEY_ARGUMENT);
          return new this.Collection(this, function() {
            return createRange(void 0, value);
          });
        };
        WhereClause2.prototype.startsWith = function(str) {
          if (typeof str !== "string")
            return fail(this, STRING_EXPECTED);
          return this.between(str, str + maxString, true, true);
        };
        WhereClause2.prototype.startsWithIgnoreCase = function(str) {
          if (str === "")
            return this.startsWith(str);
          return addIgnoreCaseAlgorithm(this, function(x, a) {
            return x.indexOf(a[0]) === 0;
          }, [str], maxString);
        };
        WhereClause2.prototype.equalsIgnoreCase = function(str) {
          return addIgnoreCaseAlgorithm(this, function(x, a) {
            return x === a[0];
          }, [str], "");
        };
        WhereClause2.prototype.anyOfIgnoreCase = function() {
          var set = getArrayOf.apply(NO_CHAR_ARRAY, arguments);
          if (set.length === 0)
            return emptyCollection(this);
          return addIgnoreCaseAlgorithm(this, function(x, a) {
            return a.indexOf(x) !== -1;
          }, set, "");
        };
        WhereClause2.prototype.startsWithAnyOfIgnoreCase = function() {
          var set = getArrayOf.apply(NO_CHAR_ARRAY, arguments);
          if (set.length === 0)
            return emptyCollection(this);
          return addIgnoreCaseAlgorithm(this, function(x, a) {
            return a.some(function(n) {
              return x.indexOf(n) === 0;
            });
          }, set, maxString);
        };
        WhereClause2.prototype.anyOf = function() {
          var _this = this;
          var set = getArrayOf.apply(NO_CHAR_ARRAY, arguments);
          var compare = this._cmp;
          try {
            set.sort(compare);
          } catch (e) {
            return fail(this, INVALID_KEY_ARGUMENT);
          }
          if (set.length === 0)
            return emptyCollection(this);
          var c = new this.Collection(this, function() {
            return createRange(set[0], set[set.length - 1]);
          });
          c._ondirectionchange = function(direction) {
            compare = direction === "next" ? _this._ascending : _this._descending;
            set.sort(compare);
          };
          var i = 0;
          c._addAlgorithm(function(cursor, advance, resolve) {
            var key = cursor.key;
            while (compare(key, set[i]) > 0) {
              ++i;
              if (i === set.length) {
                advance(resolve);
                return false;
              }
            }
            if (compare(key, set[i]) === 0) {
              return true;
            } else {
              advance(function() {
                cursor.continue(set[i]);
              });
              return false;
            }
          });
          return c;
        };
        WhereClause2.prototype.notEqual = function(value) {
          return this.inAnyRange([
            [minKey, value],
            [value, this.db._maxKey]
          ], { includeLowers: false, includeUppers: false });
        };
        WhereClause2.prototype.noneOf = function() {
          var set = getArrayOf.apply(NO_CHAR_ARRAY, arguments);
          if (set.length === 0)
            return new this.Collection(this);
          try {
            set.sort(this._ascending);
          } catch (e) {
            return fail(this, INVALID_KEY_ARGUMENT);
          }
          var ranges = set.reduce(function(res, val) {
            return res ? res.concat([[res[res.length - 1][1], val]]) : [[minKey, val]];
          }, null);
          ranges.push([set[set.length - 1], this.db._maxKey]);
          return this.inAnyRange(ranges, {
            includeLowers: false,
            includeUppers: false
          });
        };
        WhereClause2.prototype.inAnyRange = function(ranges, options) {
          var _this = this;
          var cmp3 = this._cmp, ascending = this._ascending, descending = this._descending, min = this._min, max = this._max;
          if (ranges.length === 0)
            return emptyCollection(this);
          if (!ranges.every(function(range) {
            return range[0] !== void 0 && range[1] !== void 0 && ascending(range[0], range[1]) <= 0;
          })) {
            return fail(this, "First argument to inAnyRange() must be an Array of two-value Arrays [lower,upper] where upper must not be lower than lower", exceptions.InvalidArgument);
          }
          var includeLowers = !options || options.includeLowers !== false;
          var includeUppers = options && options.includeUppers === true;
          function addRange2(ranges2, newRange) {
            var i = 0, l = ranges2.length;
            for (; i < l; ++i) {
              var range = ranges2[i];
              if (cmp3(newRange[0], range[1]) < 0 && cmp3(newRange[1], range[0]) > 0) {
                range[0] = min(range[0], newRange[0]);
                range[1] = max(range[1], newRange[1]);
                break;
              }
            }
            if (i === l)
              ranges2.push(newRange);
            return ranges2;
          }
          var sortDirection = ascending;
          function rangeSorter(a, b) {
            return sortDirection(a[0], b[0]);
          }
          var set;
          try {
            set = ranges.reduce(addRange2, []);
            set.sort(rangeSorter);
          } catch (ex) {
            return fail(this, INVALID_KEY_ARGUMENT);
          }
          var rangePos = 0;
          var keyIsBeyondCurrentEntry = includeUppers ? function(key) {
            return ascending(key, set[rangePos][1]) > 0;
          } : function(key) {
            return ascending(key, set[rangePos][1]) >= 0;
          };
          var keyIsBeforeCurrentEntry = includeLowers ? function(key) {
            return descending(key, set[rangePos][0]) > 0;
          } : function(key) {
            return descending(key, set[rangePos][0]) >= 0;
          };
          function keyWithinCurrentRange(key) {
            return !keyIsBeyondCurrentEntry(key) && !keyIsBeforeCurrentEntry(key);
          }
          var checkKey = keyIsBeyondCurrentEntry;
          var c = new this.Collection(this, function() {
            return createRange(set[0][0], set[set.length - 1][1], !includeLowers, !includeUppers);
          });
          c._ondirectionchange = function(direction) {
            if (direction === "next") {
              checkKey = keyIsBeyondCurrentEntry;
              sortDirection = ascending;
            } else {
              checkKey = keyIsBeforeCurrentEntry;
              sortDirection = descending;
            }
            set.sort(rangeSorter);
          };
          c._addAlgorithm(function(cursor, advance, resolve) {
            var key = cursor.key;
            while (checkKey(key)) {
              ++rangePos;
              if (rangePos === set.length) {
                advance(resolve);
                return false;
              }
            }
            if (keyWithinCurrentRange(key)) {
              return true;
            } else if (_this._cmp(key, set[rangePos][1]) === 0 || _this._cmp(key, set[rangePos][0]) === 0) {
              return false;
            } else {
              advance(function() {
                if (sortDirection === ascending)
                  cursor.continue(set[rangePos][0]);
                else
                  cursor.continue(set[rangePos][1]);
              });
              return false;
            }
          });
          return c;
        };
        WhereClause2.prototype.startsWithAnyOf = function() {
          var set = getArrayOf.apply(NO_CHAR_ARRAY, arguments);
          if (!set.every(function(s) {
            return typeof s === "string";
          })) {
            return fail(this, "startsWithAnyOf() only works with strings");
          }
          if (set.length === 0)
            return emptyCollection(this);
          return this.inAnyRange(set.map(function(str) {
            return [str, str + maxString];
          }));
        };
        return WhereClause2;
      })();
      function createWhereClauseConstructor(db) {
        return makeClassConstructor(WhereClause.prototype, function WhereClause2(table, index, orCollection) {
          this.db = db;
          this._ctx = {
            table,
            index: index === ":id" ? null : index,
            or: orCollection
          };
          this._cmp = this._ascending = cmp2;
          this._descending = function(a, b) {
            return cmp2(b, a);
          };
          this._max = function(a, b) {
            return cmp2(a, b) > 0 ? a : b;
          };
          this._min = function(a, b) {
            return cmp2(a, b) < 0 ? a : b;
          };
          this._IDBKeyRange = db._deps.IDBKeyRange;
          if (!this._IDBKeyRange)
            throw new exceptions.MissingAPI();
        });
      }
      function eventRejectHandler(reject) {
        return wrap(function(event) {
          preventDefault(event);
          reject(event.target.error);
          return false;
        });
      }
      function preventDefault(event) {
        if (event.stopPropagation)
          event.stopPropagation();
        if (event.preventDefault)
          event.preventDefault();
      }
      var DEXIE_STORAGE_MUTATED_EVENT_NAME = "storagemutated";
      var STORAGE_MUTATED_DOM_EVENT_NAME = "x-storagemutated-1";
      var globalEvents = Events(null, DEXIE_STORAGE_MUTATED_EVENT_NAME);
      var Transaction = (function() {
        function Transaction2() {
        }
        Transaction2.prototype._lock = function() {
          assert(!PSD.global);
          ++this._reculock;
          if (this._reculock === 1 && !PSD.global)
            PSD.lockOwnerFor = this;
          return this;
        };
        Transaction2.prototype._unlock = function() {
          assert(!PSD.global);
          if (--this._reculock === 0) {
            if (!PSD.global)
              PSD.lockOwnerFor = null;
            while (this._blockedFuncs.length > 0 && !this._locked()) {
              var fnAndPSD = this._blockedFuncs.shift();
              try {
                usePSD(fnAndPSD[1], fnAndPSD[0]);
              } catch (e) {
              }
            }
          }
          return this;
        };
        Transaction2.prototype._locked = function() {
          return this._reculock && PSD.lockOwnerFor !== this;
        };
        Transaction2.prototype.create = function(idbtrans) {
          var _this = this;
          if (!this.mode)
            return this;
          var idbdb = this.db.idbdb;
          var dbOpenError = this.db._state.dbOpenError;
          assert(!this.idbtrans);
          if (!idbtrans && !idbdb) {
            switch (dbOpenError && dbOpenError.name) {
              case "DatabaseClosedError":
                throw new exceptions.DatabaseClosed(dbOpenError);
              case "MissingAPIError":
                throw new exceptions.MissingAPI(dbOpenError.message, dbOpenError);
              default:
                throw new exceptions.OpenFailed(dbOpenError);
            }
          }
          if (!this.active)
            throw new exceptions.TransactionInactive();
          assert(this._completion._state === null);
          idbtrans = this.idbtrans = idbtrans || (this.db.core ? this.db.core.transaction(this.storeNames, this.mode, { durability: this.chromeTransactionDurability }) : idbdb.transaction(this.storeNames, this.mode, {
            durability: this.chromeTransactionDurability
          }));
          idbtrans.onerror = wrap(function(ev) {
            preventDefault(ev);
            _this._reject(idbtrans.error);
          });
          idbtrans.onabort = wrap(function(ev) {
            preventDefault(ev);
            _this.active && _this._reject(new exceptions.Abort(idbtrans.error));
            _this.active = false;
            _this.on("abort").fire(ev);
          });
          idbtrans.oncomplete = wrap(function() {
            _this.active = false;
            _this._resolve();
            if ("mutatedParts" in idbtrans) {
              globalEvents.storagemutated.fire(idbtrans["mutatedParts"]);
            }
          });
          return this;
        };
        Transaction2.prototype._promise = function(mode, fn, bWriteLock) {
          var _this = this;
          if (mode === "readwrite" && this.mode !== "readwrite")
            return rejection(new exceptions.ReadOnly("Transaction is readonly"));
          if (!this.active)
            return rejection(new exceptions.TransactionInactive());
          if (this._locked()) {
            return new DexiePromise(function(resolve, reject) {
              _this._blockedFuncs.push([
                function() {
                  _this._promise(mode, fn, bWriteLock).then(resolve, reject);
                },
                PSD
              ]);
            });
          } else if (bWriteLock) {
            return newScope(function() {
              var p2 = new DexiePromise(function(resolve, reject) {
                _this._lock();
                var rv = fn(resolve, reject, _this);
                if (rv && rv.then)
                  rv.then(resolve, reject);
              });
              p2.finally(function() {
                return _this._unlock();
              });
              p2._lib = true;
              return p2;
            });
          } else {
            var p = new DexiePromise(function(resolve, reject) {
              var rv = fn(resolve, reject, _this);
              if (rv && rv.then)
                rv.then(resolve, reject);
            });
            p._lib = true;
            return p;
          }
        };
        Transaction2.prototype._root = function() {
          return this.parent ? this.parent._root() : this;
        };
        Transaction2.prototype.waitFor = function(promiseLike) {
          var root = this._root();
          var promise = DexiePromise.resolve(promiseLike);
          if (root._waitingFor) {
            root._waitingFor = root._waitingFor.then(function() {
              return promise;
            });
          } else {
            root._waitingFor = promise;
            root._waitingQueue = [];
            var store = root.idbtrans.objectStore(root.storeNames[0]);
            (function spin() {
              ++root._spinCount;
              while (root._waitingQueue.length)
                root._waitingQueue.shift()();
              if (root._waitingFor)
                store.get(-Infinity).onsuccess = spin;
            })();
          }
          var currentWaitPromise = root._waitingFor;
          return new DexiePromise(function(resolve, reject) {
            promise.then(function(res) {
              return root._waitingQueue.push(wrap(resolve.bind(null, res)));
            }, function(err) {
              return root._waitingQueue.push(wrap(reject.bind(null, err)));
            }).finally(function() {
              if (root._waitingFor === currentWaitPromise) {
                root._waitingFor = null;
              }
            });
          });
        };
        Transaction2.prototype.abort = function() {
          if (this.active) {
            this.active = false;
            if (this.idbtrans)
              this.idbtrans.abort();
            this._reject(new exceptions.Abort());
          }
        };
        Transaction2.prototype.table = function(tableName) {
          var memoizedTables = this._memoizedTables || (this._memoizedTables = {});
          if (hasOwn(memoizedTables, tableName))
            return memoizedTables[tableName];
          var tableSchema = this.schema[tableName];
          if (!tableSchema) {
            throw new exceptions.NotFound("Table " + tableName + " not part of transaction");
          }
          var transactionBoundTable = new this.db.Table(tableName, tableSchema, this);
          transactionBoundTable.core = this.db.core.table(tableName);
          memoizedTables[tableName] = transactionBoundTable;
          return transactionBoundTable;
        };
        return Transaction2;
      })();
      function createTransactionConstructor(db) {
        return makeClassConstructor(Transaction.prototype, function Transaction2(mode, storeNames, dbschema, chromeTransactionDurability, parent) {
          var _this = this;
          if (mode !== "readonly")
            storeNames.forEach(function(storeName) {
              var _a2;
              var yProps = (_a2 = dbschema[storeName]) === null || _a2 === void 0 ? void 0 : _a2.yProps;
              if (yProps)
                storeNames = storeNames.concat(yProps.map(function(p) {
                  return p.updatesTable;
                }));
            });
          this.db = db;
          this.mode = mode;
          this.storeNames = storeNames;
          this.schema = dbschema;
          this.chromeTransactionDurability = chromeTransactionDurability;
          this.idbtrans = null;
          this.on = Events(this, "complete", "error", "abort");
          this.parent = parent || null;
          this.active = true;
          this._reculock = 0;
          this._blockedFuncs = [];
          this._resolve = null;
          this._reject = null;
          this._waitingFor = null;
          this._waitingQueue = null;
          this._spinCount = 0;
          this._completion = new DexiePromise(function(resolve, reject) {
            _this._resolve = resolve;
            _this._reject = reject;
          });
          this._completion.then(function() {
            _this.active = false;
            _this.on.complete.fire();
          }, function(e) {
            var wasActive = _this.active;
            _this.active = false;
            _this.on.error.fire(e);
            _this.parent ? _this.parent._reject(e) : wasActive && _this.idbtrans && _this.idbtrans.abort();
            return rejection(e);
          });
        });
      }
      function createIndexSpec(name, keyPath, unique, multi, auto, compound, isPrimKey, type2) {
        return {
          name,
          keyPath,
          unique,
          multi,
          auto,
          compound,
          src: (unique && !isPrimKey ? "&" : "") + (multi ? "*" : "") + (auto ? "++" : "") + nameFromKeyPath(keyPath),
          type: type2
        };
      }
      function nameFromKeyPath(keyPath) {
        return typeof keyPath === "string" ? keyPath : keyPath ? "[" + [].join.call(keyPath, "+") + "]" : "";
      }
      function createTableSchema(name, primKey, indexes) {
        return {
          name,
          primKey,
          indexes,
          mappedClass: null,
          idxByName: arrayToObject(indexes, function(index) {
            return [index.name, index];
          })
        };
      }
      function safariMultiStoreFix(storeNames) {
        return storeNames.length === 1 ? storeNames[0] : storeNames;
      }
      var getMaxKey = function(IdbKeyRange) {
        try {
          IdbKeyRange.only([[]]);
          getMaxKey = function() {
            return [[]];
          };
          return [[]];
        } catch (e) {
          getMaxKey = function() {
            return maxString;
          };
          return maxString;
        }
      };
      function getKeyExtractor(keyPath) {
        if (keyPath == null) {
          return function() {
            return void 0;
          };
        } else if (typeof keyPath === "string") {
          return getSinglePathKeyExtractor(keyPath);
        } else {
          return function(obj) {
            return getByKeyPath(obj, keyPath);
          };
        }
      }
      function getSinglePathKeyExtractor(keyPath) {
        var split = keyPath.split(".");
        if (split.length === 1) {
          return function(obj) {
            return obj[keyPath];
          };
        } else {
          return function(obj) {
            return getByKeyPath(obj, keyPath);
          };
        }
      }
      function arrayify(arrayLike) {
        return [].slice.call(arrayLike);
      }
      var _id_counter = 0;
      function getKeyPathAlias(keyPath) {
        return keyPath == null ? ":id" : typeof keyPath === "string" ? keyPath : "[".concat(keyPath.join("+"), "]");
      }
      function createDBCore(db, IdbKeyRange, tmpTrans) {
        function extractSchema(db2, trans) {
          var tables2 = arrayify(db2.objectStoreNames);
          var tempStore = tables2.length > 0 ? trans.objectStore(tables2[0]) : {};
          return {
            schema: {
              name: db2.name,
              tables: tables2.map(function(table) {
                return trans.objectStore(table);
              }).map(function(store) {
                var keyPath = store.keyPath, autoIncrement = store.autoIncrement;
                var compound = isArray(keyPath);
                var outbound = keyPath == null;
                var indexByKeyPath = {};
                var result = {
                  name: store.name,
                  primaryKey: {
                    name: null,
                    isPrimaryKey: true,
                    outbound,
                    compound,
                    keyPath,
                    autoIncrement,
                    unique: true,
                    extractKey: getKeyExtractor(keyPath)
                  },
                  indexes: arrayify(store.indexNames).map(function(indexName) {
                    return store.index(indexName);
                  }).map(function(index) {
                    var name = index.name, unique = index.unique, multiEntry = index.multiEntry, keyPath2 = index.keyPath;
                    var compound2 = isArray(keyPath2);
                    var result2 = {
                      name,
                      compound: compound2,
                      keyPath: keyPath2,
                      unique,
                      multiEntry,
                      extractKey: getKeyExtractor(keyPath2)
                    };
                    indexByKeyPath[getKeyPathAlias(keyPath2)] = result2;
                    return result2;
                  }),
                  getIndexByKeyPath: function(keyPath2) {
                    return indexByKeyPath[getKeyPathAlias(keyPath2)];
                  }
                };
                indexByKeyPath[":id"] = result.primaryKey;
                if (keyPath != null) {
                  indexByKeyPath[getKeyPathAlias(keyPath)] = result.primaryKey;
                }
                return result;
              })
            },
            hasGetAll: tables2.length > 0 && "getAll" in tempStore && !(typeof navigator !== "undefined" && /Safari/.test(navigator.userAgent) && !/(Chrome\/|Edge\/)/.test(navigator.userAgent) && [].concat(navigator.userAgent.match(/Safari\/(\d*)/))[1] < 604),
            hasIdb3Features: "getAllRecords" in tempStore
          };
        }
        function makeIDBKeyRange(range) {
          if (range.type === 3)
            return null;
          if (range.type === 4)
            throw new Error("Cannot convert never type to IDBKeyRange");
          var lower = range.lower, upper = range.upper, lowerOpen = range.lowerOpen, upperOpen = range.upperOpen;
          var idbRange = lower === void 0 ? upper === void 0 ? null : IdbKeyRange.upperBound(upper, !!upperOpen) : upper === void 0 ? IdbKeyRange.lowerBound(lower, !!lowerOpen) : IdbKeyRange.bound(lower, upper, !!lowerOpen, !!upperOpen);
          return idbRange;
        }
        function createDbCoreTable(tableSchema) {
          var tableName = tableSchema.name;
          function mutate(_a3) {
            var trans = _a3.trans, type2 = _a3.type, keys2 = _a3.keys, values = _a3.values, range = _a3.range;
            return new Promise(function(resolve, reject) {
              resolve = wrap(resolve);
              var store = trans.objectStore(tableName);
              var outbound = store.keyPath == null;
              var isAddOrPut = type2 === "put" || type2 === "add";
              if (!isAddOrPut && type2 !== "delete" && type2 !== "deleteRange")
                throw new Error("Invalid operation type: " + type2);
              var length = (keys2 || values || { length: 1 }).length;
              if (keys2 && values && keys2.length !== values.length) {
                throw new Error("Given keys array must have same length as given values array.");
              }
              if (length === 0)
                return resolve({
                  numFailures: 0,
                  failures: {},
                  results: [],
                  lastResult: void 0
                });
              var req;
              var reqs = [];
              var failures = [];
              var numFailures = 0;
              var errorHandler = function(event) {
                ++numFailures;
                preventDefault(event);
              };
              if (type2 === "deleteRange") {
                if (range.type === 4)
                  return resolve({
                    numFailures,
                    failures,
                    results: [],
                    lastResult: void 0
                  });
                if (range.type === 3)
                  reqs.push(req = store.clear());
                else
                  reqs.push(req = store.delete(makeIDBKeyRange(range)));
              } else {
                var _a4 = isAddOrPut ? outbound ? [values, keys2] : [values, null] : [keys2, null], args1 = _a4[0], args2 = _a4[1];
                if (isAddOrPut) {
                  for (var i = 0; i < length; ++i) {
                    reqs.push(req = args2 && args2[i] !== void 0 ? store[type2](args1[i], args2[i]) : store[type2](args1[i]));
                    req.onerror = errorHandler;
                  }
                } else {
                  for (var i = 0; i < length; ++i) {
                    reqs.push(req = store[type2](args1[i]));
                    req.onerror = errorHandler;
                  }
                }
              }
              var done = function(event) {
                var lastResult = event.target.result;
                reqs.forEach(function(req2, i2) {
                  return req2.error != null && (failures[i2] = req2.error);
                });
                resolve({
                  numFailures,
                  failures,
                  results: type2 === "delete" ? keys2 : reqs.map(function(req2) {
                    return req2.result;
                  }),
                  lastResult
                });
              };
              req.onerror = function(event) {
                errorHandler(event);
                done(event);
              };
              req.onsuccess = done;
            });
          }
          function openCursor2(_a3) {
            var trans = _a3.trans, values = _a3.values, query2 = _a3.query, reverse = _a3.reverse, unique = _a3.unique;
            return new Promise(function(resolve, reject) {
              resolve = wrap(resolve);
              var index = query2.index, range = query2.range;
              var store = trans.objectStore(tableName);
              var source = index.isPrimaryKey ? store : store.index(index.name);
              var direction = reverse ? unique ? "prevunique" : "prev" : unique ? "nextunique" : "next";
              var req = values || !("openKeyCursor" in source) ? source.openCursor(makeIDBKeyRange(range), direction) : source.openKeyCursor(makeIDBKeyRange(range), direction);
              req.onerror = eventRejectHandler(reject);
              req.onsuccess = wrap(function(ev) {
                var cursor = req.result;
                if (!cursor) {
                  resolve(null);
                  return;
                }
                cursor.___id = ++_id_counter;
                cursor.done = false;
                var _cursorContinue = cursor.continue.bind(cursor);
                var _cursorContinuePrimaryKey = cursor.continuePrimaryKey;
                if (_cursorContinuePrimaryKey)
                  _cursorContinuePrimaryKey = _cursorContinuePrimaryKey.bind(cursor);
                var _cursorAdvance = cursor.advance.bind(cursor);
                var doThrowCursorIsNotStarted = function() {
                  throw new Error("Cursor not started");
                };
                var doThrowCursorIsStopped = function() {
                  throw new Error("Cursor not stopped");
                };
                cursor.trans = trans;
                cursor.stop = cursor.continue = cursor.continuePrimaryKey = cursor.advance = doThrowCursorIsNotStarted;
                cursor.fail = wrap(reject);
                cursor.next = function() {
                  var _this = this;
                  var gotOne = 1;
                  return this.start(function() {
                    return gotOne-- ? _this.continue() : _this.stop();
                  }).then(function() {
                    return _this;
                  });
                };
                cursor.start = function(callback) {
                  var iterationPromise = new Promise(function(resolveIteration, rejectIteration) {
                    resolveIteration = wrap(resolveIteration);
                    req.onerror = eventRejectHandler(rejectIteration);
                    cursor.fail = rejectIteration;
                    cursor.stop = function(value) {
                      cursor.stop = cursor.continue = cursor.continuePrimaryKey = cursor.advance = doThrowCursorIsStopped;
                      resolveIteration(value);
                    };
                  });
                  var guardedCallback = function() {
                    if (req.result) {
                      try {
                        callback();
                      } catch (err) {
                        cursor.fail(err);
                      }
                    } else {
                      cursor.done = true;
                      cursor.start = function() {
                        throw new Error("Cursor behind last entry");
                      };
                      cursor.stop();
                    }
                  };
                  req.onsuccess = wrap(function(ev2) {
                    req.onsuccess = guardedCallback;
                    guardedCallback();
                  });
                  cursor.continue = _cursorContinue;
                  cursor.continuePrimaryKey = _cursorContinuePrimaryKey;
                  cursor.advance = _cursorAdvance;
                  guardedCallback();
                  return iterationPromise;
                };
                resolve(cursor);
              }, reject);
            });
          }
          function query(hasGetAll2, hasIdb3Features2) {
            return function(request) {
              return new Promise(function(resolve, reject) {
                var _a3;
                resolve = wrap(resolve);
                var trans = request.trans, values = request.values, limit = request.limit, query2 = request.query;
                var direction = (_a3 = request.direction) !== null && _a3 !== void 0 ? _a3 : "next";
                var nonInfinitLimit = limit === Infinity ? void 0 : limit;
                var index = query2.index, range = query2.range;
                var store = trans.objectStore(tableName);
                var source = index.isPrimaryKey ? store : store.index(index.name);
                var idbKeyRange = makeIDBKeyRange(range);
                if (limit === 0)
                  return resolve({ result: [] });
                if (hasIdb3Features2) {
                  var options = {
                    query: idbKeyRange,
                    count: nonInfinitLimit,
                    direction
                  };
                  var req = values ? source.getAll(options) : source.getAllKeys(options);
                  req.onsuccess = function(event) {
                    return resolve({ result: event.target.result });
                  };
                  req.onerror = eventRejectHandler(reject);
                } else if (hasGetAll2 && direction === "next") {
                  var req = values ? source.getAll(idbKeyRange, nonInfinitLimit) : source.getAllKeys(idbKeyRange, nonInfinitLimit);
                  req.onsuccess = function(event) {
                    return resolve({ result: event.target.result });
                  };
                  req.onerror = eventRejectHandler(reject);
                } else {
                  var count_1 = 0;
                  var req_1 = values || !("openKeyCursor" in source) ? source.openCursor(idbKeyRange, direction) : source.openKeyCursor(idbKeyRange, direction);
                  var result_1 = [];
                  req_1.onsuccess = function() {
                    var cursor = req_1.result;
                    if (!cursor)
                      return resolve({ result: result_1 });
                    result_1.push(values ? cursor.value : cursor.primaryKey);
                    if (++count_1 === limit)
                      return resolve({ result: result_1 });
                    cursor.continue();
                  };
                  req_1.onerror = eventRejectHandler(reject);
                }
              });
            };
          }
          return {
            name: tableName,
            schema: tableSchema,
            mutate,
            getMany: function(_a3) {
              var trans = _a3.trans, keys2 = _a3.keys;
              return new Promise(function(resolve, reject) {
                resolve = wrap(resolve);
                var store = trans.objectStore(tableName);
                var length = keys2.length;
                var result = new Array(length);
                var keyCount = 0;
                var callbackCount = 0;
                var req;
                var successHandler = function(event) {
                  var req2 = event.target;
                  if ((result[req2._pos] = req2.result) != null)
                    ;
                  if (++callbackCount === keyCount)
                    resolve(result);
                };
                var errorHandler = eventRejectHandler(reject);
                for (var i = 0; i < length; ++i) {
                  var key = keys2[i];
                  if (key != null) {
                    req = store.get(keys2[i]);
                    req._pos = i;
                    req.onsuccess = successHandler;
                    req.onerror = errorHandler;
                    ++keyCount;
                  }
                }
                if (keyCount === 0)
                  resolve(result);
              });
            },
            get: function(_a3) {
              var trans = _a3.trans, key = _a3.key;
              return new Promise(function(resolve, reject) {
                resolve = wrap(resolve);
                var store = trans.objectStore(tableName);
                var req = store.get(key);
                req.onsuccess = function(event) {
                  return resolve(event.target.result);
                };
                req.onerror = eventRejectHandler(reject);
              });
            },
            query: query(hasGetAll, hasIdb3Features),
            openCursor: openCursor2,
            count: function(_a3) {
              var query2 = _a3.query, trans = _a3.trans;
              var index = query2.index, range = query2.range;
              return new Promise(function(resolve, reject) {
                var store = trans.objectStore(tableName);
                var source = index.isPrimaryKey ? store : store.index(index.name);
                var idbKeyRange = makeIDBKeyRange(range);
                var req = idbKeyRange ? source.count(idbKeyRange) : source.count();
                req.onsuccess = wrap(function(ev) {
                  return resolve(ev.target.result);
                });
                req.onerror = eventRejectHandler(reject);
              });
            }
          };
        }
        var _a2 = extractSchema(db, tmpTrans), schema = _a2.schema, hasGetAll = _a2.hasGetAll, hasIdb3Features = _a2.hasIdb3Features;
        var tables = schema.tables.map(function(tableSchema) {
          return createDbCoreTable(tableSchema);
        });
        var tableMap = {};
        tables.forEach(function(table) {
          return tableMap[table.name] = table;
        });
        return {
          stack: "dbcore",
          transaction: db.transaction.bind(db),
          table: function(name) {
            var result = tableMap[name];
            if (!result)
              throw new Error("Table '".concat(name, "' not found"));
            return tableMap[name];
          },
          MIN_KEY: -Infinity,
          MAX_KEY: getMaxKey(IdbKeyRange),
          schema
        };
      }
      function createMiddlewareStack(stackImpl, middlewares) {
        return middlewares.reduce(function(down, _a2) {
          var create = _a2.create;
          return __assign(__assign({}, down), create(down));
        }, stackImpl);
      }
      function createMiddlewareStacks(middlewares, idbdb, _a2, tmpTrans) {
        var IDBKeyRange = _a2.IDBKeyRange;
        _a2.indexedDB;
        var dbcore = createMiddlewareStack(createDBCore(idbdb, IDBKeyRange, tmpTrans), middlewares.dbcore);
        return {
          dbcore
        };
      }
      function generateMiddlewareStacks(db, tmpTrans) {
        var idbdb = tmpTrans.db;
        var stacks = createMiddlewareStacks(db._middlewares, idbdb, db._deps, tmpTrans);
        db.core = stacks.dbcore;
        db.tables.forEach(function(table) {
          var tableName = table.name;
          if (db.core.schema.tables.some(function(tbl) {
            return tbl.name === tableName;
          })) {
            table.core = db.core.table(tableName);
            if (db[tableName] instanceof db.Table) {
              db[tableName].core = table.core;
            }
          }
        });
      }
      function setApiOnPlace(db, objs, tableNames, dbschema) {
        tableNames.forEach(function(tableName) {
          var schema = dbschema[tableName];
          objs.forEach(function(obj) {
            var propDesc = getPropertyDescriptor(obj, tableName);
            if (!propDesc || "value" in propDesc && propDesc.value === void 0) {
              if (obj === db.Transaction.prototype || obj instanceof db.Transaction) {
                setProp(obj, tableName, {
                  get: function() {
                    return this.table(tableName);
                  },
                  set: function(value) {
                    defineProperty(this, tableName, {
                      value,
                      writable: true,
                      configurable: true,
                      enumerable: true
                    });
                  }
                });
              } else {
                obj[tableName] = new db.Table(tableName, schema);
              }
            }
          });
        });
      }
      function removeTablesApi(db, objs) {
        objs.forEach(function(obj) {
          for (var key in obj) {
            if (obj[key] instanceof db.Table)
              delete obj[key];
          }
        });
      }
      function lowerVersionFirst(a, b) {
        return a._cfg.version - b._cfg.version;
      }
      function runUpgraders(db, oldVersion, idbUpgradeTrans, reject) {
        var globalSchema = db._dbSchema;
        if (idbUpgradeTrans.objectStoreNames.contains("$meta") && !globalSchema.$meta) {
          globalSchema.$meta = createTableSchema("$meta", parseIndexSyntax("")[0], []);
          db._storeNames.push("$meta");
        }
        var trans = db._createTransaction("readwrite", db._storeNames, globalSchema);
        trans.create(idbUpgradeTrans);
        trans._completion.catch(reject);
        var rejectTransaction = trans._reject.bind(trans);
        var transless = PSD.transless || PSD;
        newScope(function() {
          PSD.trans = trans;
          PSD.transless = transless;
          if (oldVersion === 0) {
            keys(globalSchema).forEach(function(tableName) {
              createTable(idbUpgradeTrans, tableName, globalSchema[tableName].primKey, globalSchema[tableName].indexes);
            });
            generateMiddlewareStacks(db, idbUpgradeTrans);
            DexiePromise.follow(function() {
              return db.on.populate.fire(trans);
            }).catch(rejectTransaction);
          } else {
            generateMiddlewareStacks(db, idbUpgradeTrans);
            return getExistingVersion(db, trans, oldVersion).then(function(oldVersion2) {
              return updateTablesAndIndexes(db, oldVersion2, trans, idbUpgradeTrans);
            }).catch(rejectTransaction);
          }
        });
      }
      function patchCurrentVersion(db, idbUpgradeTrans) {
        createMissingTables(db._dbSchema, idbUpgradeTrans);
        if (idbUpgradeTrans.db.version % 10 === 0 && !idbUpgradeTrans.objectStoreNames.contains("$meta")) {
          idbUpgradeTrans.db.createObjectStore("$meta").add(Math.ceil(idbUpgradeTrans.db.version / 10 - 1), "version");
        }
        var globalSchema = buildGlobalSchema(db, db.idbdb, idbUpgradeTrans);
        adjustToExistingIndexNames(db, db._dbSchema, idbUpgradeTrans);
        var diff = getSchemaDiff(globalSchema, db._dbSchema);
        var _loop_1 = function(tableChange2) {
          if (tableChange2.change.length || tableChange2.recreate) {
            console.warn("Unable to patch indexes of table ".concat(tableChange2.name, " because it has changes on the type of index or primary key."));
            return { value: void 0 };
          }
          var store = idbUpgradeTrans.objectStore(tableChange2.name);
          tableChange2.add.forEach(function(idx) {
            if (debug)
              console.debug("Dexie upgrade patch: Creating missing index ".concat(tableChange2.name, ".").concat(idx.src));
            addIndex(store, idx);
          });
        };
        for (var _i = 0, _a2 = diff.change; _i < _a2.length; _i++) {
          var tableChange = _a2[_i];
          var state_1 = _loop_1(tableChange);
          if (typeof state_1 === "object")
            return state_1.value;
        }
      }
      function getExistingVersion(db, trans, oldVersion) {
        if (trans.storeNames.includes("$meta")) {
          return trans.table("$meta").get("version").then(function(metaVersion) {
            return metaVersion != null ? metaVersion : oldVersion;
          });
        } else {
          return DexiePromise.resolve(oldVersion);
        }
      }
      function updateTablesAndIndexes(db, oldVersion, trans, idbUpgradeTrans) {
        var queue = [];
        var versions = db._versions;
        var globalSchema = db._dbSchema = buildGlobalSchema(db, db.idbdb, idbUpgradeTrans);
        var versToRun = versions.filter(function(v) {
          return v._cfg.version >= oldVersion;
        });
        if (versToRun.length === 0) {
          return DexiePromise.resolve();
        }
        versToRun.forEach(function(version) {
          queue.push(function() {
            var oldSchema = globalSchema;
            var newSchema = version._cfg.dbschema;
            adjustToExistingIndexNames(db, oldSchema, idbUpgradeTrans);
            adjustToExistingIndexNames(db, newSchema, idbUpgradeTrans);
            globalSchema = db._dbSchema = newSchema;
            var diff = getSchemaDiff(oldSchema, newSchema);
            diff.add.forEach(function(tuple) {
              createTable(idbUpgradeTrans, tuple[0], tuple[1].primKey, tuple[1].indexes);
            });
            diff.change.forEach(function(change) {
              if (change.recreate) {
                throw new exceptions.Upgrade("Not yet support for changing primary key");
              } else {
                var store_1 = idbUpgradeTrans.objectStore(change.name);
                change.add.forEach(function(idx) {
                  return addIndex(store_1, idx);
                });
                change.change.forEach(function(idx) {
                  store_1.deleteIndex(idx.name);
                  addIndex(store_1, idx);
                });
                change.del.forEach(function(idxName) {
                  return store_1.deleteIndex(idxName);
                });
              }
            });
            var contentUpgrade = version._cfg.contentUpgrade;
            if (contentUpgrade && version._cfg.version > oldVersion) {
              generateMiddlewareStacks(db, idbUpgradeTrans);
              trans._memoizedTables = {};
              var upgradeSchema_1 = shallowClone(newSchema);
              diff.del.forEach(function(table) {
                upgradeSchema_1[table] = oldSchema[table];
              });
              removeTablesApi(db, [db.Transaction.prototype]);
              setApiOnPlace(db, [db.Transaction.prototype], keys(upgradeSchema_1), upgradeSchema_1);
              trans.schema = upgradeSchema_1;
              var contentUpgradeIsAsync_1 = isAsyncFunction(contentUpgrade);
              if (contentUpgradeIsAsync_1) {
                incrementExpectedAwaits();
              }
              var returnValue_1;
              var promiseFollowed = DexiePromise.follow(function() {
                returnValue_1 = contentUpgrade(trans);
                if (returnValue_1) {
                  if (contentUpgradeIsAsync_1) {
                    var decrementor = decrementExpectedAwaits.bind(null, null);
                    returnValue_1.then(decrementor, decrementor);
                  }
                }
              });
              return returnValue_1 && typeof returnValue_1.then === "function" ? DexiePromise.resolve(returnValue_1) : promiseFollowed.then(function() {
                return returnValue_1;
              });
            }
          });
          queue.push(function(idbtrans) {
            var newSchema = version._cfg.dbschema;
            deleteRemovedTables(newSchema, idbtrans);
            removeTablesApi(db, [db.Transaction.prototype]);
            setApiOnPlace(db, [db.Transaction.prototype], db._storeNames, db._dbSchema);
            trans.schema = db._dbSchema;
          });
          queue.push(function(idbtrans) {
            if (db.idbdb.objectStoreNames.contains("$meta")) {
              if (Math.ceil(db.idbdb.version / 10) === version._cfg.version) {
                db.idbdb.deleteObjectStore("$meta");
                delete db._dbSchema.$meta;
                db._storeNames = db._storeNames.filter(function(name) {
                  return name !== "$meta";
                });
              } else {
                idbtrans.objectStore("$meta").put(version._cfg.version, "version");
              }
            }
          });
        });
        function runQueue() {
          return queue.length ? DexiePromise.resolve(queue.shift()(trans.idbtrans)).then(runQueue) : DexiePromise.resolve();
        }
        return runQueue().then(function() {
          createMissingTables(globalSchema, idbUpgradeTrans);
        });
      }
      function getSchemaDiff(oldSchema, newSchema) {
        var diff = {
          del: [],
          add: [],
          change: []
        };
        var table;
        for (table in oldSchema) {
          if (!newSchema[table])
            diff.del.push(table);
        }
        for (table in newSchema) {
          var oldDef = oldSchema[table], newDef = newSchema[table];
          if (!oldDef) {
            diff.add.push([table, newDef]);
          } else {
            var change = {
              name: table,
              def: newDef,
              recreate: false,
              del: [],
              add: [],
              change: []
            };
            if ("" + (oldDef.primKey.keyPath || "") !== "" + (newDef.primKey.keyPath || "") || oldDef.primKey.auto !== newDef.primKey.auto) {
              change.recreate = true;
              diff.change.push(change);
            } else {
              var oldIndexes = oldDef.idxByName;
              var newIndexes = newDef.idxByName;
              var idxName = void 0;
              for (idxName in oldIndexes) {
                if (!newIndexes[idxName])
                  change.del.push(idxName);
              }
              for (idxName in newIndexes) {
                var oldIdx = oldIndexes[idxName], newIdx = newIndexes[idxName];
                if (!oldIdx)
                  change.add.push(newIdx);
                else if (oldIdx.src !== newIdx.src)
                  change.change.push(newIdx);
              }
              if (change.del.length > 0 || change.add.length > 0 || change.change.length > 0) {
                diff.change.push(change);
              }
            }
          }
        }
        return diff;
      }
      function createTable(idbtrans, tableName, primKey, indexes) {
        var store = idbtrans.db.createObjectStore(tableName, primKey.keyPath ? { keyPath: primKey.keyPath, autoIncrement: primKey.auto } : { autoIncrement: primKey.auto });
        indexes.forEach(function(idx) {
          return addIndex(store, idx);
        });
        return store;
      }
      function createMissingTables(newSchema, idbtrans) {
        keys(newSchema).forEach(function(tableName) {
          if (!idbtrans.db.objectStoreNames.contains(tableName)) {
            if (debug)
              console.debug("Dexie: Creating missing table", tableName);
            createTable(idbtrans, tableName, newSchema[tableName].primKey, newSchema[tableName].indexes);
          }
        });
      }
      function deleteRemovedTables(newSchema, idbtrans) {
        [].slice.call(idbtrans.db.objectStoreNames).forEach(function(storeName) {
          return newSchema[storeName] == null && idbtrans.db.deleteObjectStore(storeName);
        });
      }
      function addIndex(store, idx) {
        store.createIndex(idx.name, idx.keyPath, {
          unique: idx.unique,
          multiEntry: idx.multi
        });
      }
      function buildGlobalSchema(db, idbdb, tmpTrans) {
        var globalSchema = {};
        var dbStoreNames = slice(idbdb.objectStoreNames, 0);
        dbStoreNames.forEach(function(storeName) {
          var store = tmpTrans.objectStore(storeName);
          var keyPath = store.keyPath;
          var primKey = createIndexSpec(nameFromKeyPath(keyPath), keyPath || "", true, false, !!store.autoIncrement, keyPath && typeof keyPath !== "string", true);
          var indexes = [];
          for (var j = 0; j < store.indexNames.length; ++j) {
            var idbindex = store.index(store.indexNames[j]);
            keyPath = idbindex.keyPath;
            var index = createIndexSpec(idbindex.name, keyPath, !!idbindex.unique, !!idbindex.multiEntry, false, keyPath && typeof keyPath !== "string", false);
            indexes.push(index);
          }
          globalSchema[storeName] = createTableSchema(storeName, primKey, indexes);
        });
        return globalSchema;
      }
      function readGlobalSchema(db, idbdb, tmpTrans) {
        db.verno = idbdb.version / 10;
        var globalSchema = db._dbSchema = buildGlobalSchema(db, idbdb, tmpTrans);
        db._storeNames = slice(idbdb.objectStoreNames, 0);
        setApiOnPlace(db, [db._allTables], keys(globalSchema), globalSchema);
      }
      function verifyInstalledSchema(db, tmpTrans) {
        var installedSchema = buildGlobalSchema(db, db.idbdb, tmpTrans);
        var diff = getSchemaDiff(installedSchema, db._dbSchema);
        return !(diff.add.length || diff.change.some(function(ch) {
          return ch.add.length || ch.change.length;
        }));
      }
      function adjustToExistingIndexNames(db, schema, idbtrans) {
        var storeNames = idbtrans.db.objectStoreNames;
        for (var i = 0; i < storeNames.length; ++i) {
          var storeName = storeNames[i];
          var store = idbtrans.objectStore(storeName);
          db._hasGetAll = "getAll" in store;
          for (var j = 0; j < store.indexNames.length; ++j) {
            var indexName = store.indexNames[j];
            var keyPath = store.index(indexName).keyPath;
            var dexieName = typeof keyPath === "string" ? keyPath : "[" + slice(keyPath).join("+") + "]";
            if (schema[storeName]) {
              var indexSpec = schema[storeName].idxByName[dexieName];
              if (indexSpec) {
                indexSpec.name = indexName;
                delete schema[storeName].idxByName[dexieName];
                schema[storeName].idxByName[indexName] = indexSpec;
              }
            }
          }
        }
        if (typeof navigator !== "undefined" && /Safari/.test(navigator.userAgent) && !/(Chrome\/|Edge\/)/.test(navigator.userAgent) && _global.WorkerGlobalScope && _global instanceof _global.WorkerGlobalScope && [].concat(navigator.userAgent.match(/Safari\/(\d*)/))[1] < 604) {
          db._hasGetAll = false;
        }
      }
      function parseIndexSyntax(primKeyAndIndexes) {
        return primKeyAndIndexes.split(",").map(function(index, indexNum) {
          var _a2;
          var typeSplit = index.split(":");
          var type2 = (_a2 = typeSplit[1]) === null || _a2 === void 0 ? void 0 : _a2.trim();
          index = typeSplit[0].trim();
          var name = index.replace(/([&*]|\+\+)/g, "");
          var keyPath = /^\[/.test(name) ? name.match(/^\[(.*)\]$/)[1].split("+") : name;
          return createIndexSpec(name, keyPath || null, /\&/.test(index), /\*/.test(index), /\+\+/.test(index), isArray(keyPath), indexNum === 0, type2);
        });
      }
      var Version = (function() {
        function Version2() {
        }
        Version2.prototype._createTableSchema = function(name, primKey, indexes) {
          return createTableSchema(name, primKey, indexes);
        };
        Version2.prototype._parseIndexSyntax = function(primKeyAndIndexes) {
          return parseIndexSyntax(primKeyAndIndexes);
        };
        Version2.prototype._parseStoresSpec = function(stores, outSchema) {
          var _this = this;
          keys(stores).forEach(function(tableName) {
            if (stores[tableName] !== null) {
              var indexes = _this._parseIndexSyntax(stores[tableName]);
              var primKey = indexes.shift();
              if (!primKey) {
                throw new exceptions.Schema("Invalid schema for table " + tableName + ": " + stores[tableName]);
              }
              primKey.unique = true;
              if (primKey.multi)
                throw new exceptions.Schema("Primary key cannot be multiEntry*");
              indexes.forEach(function(idx) {
                if (idx.auto)
                  throw new exceptions.Schema("Only primary key can be marked as autoIncrement (++)");
                if (!idx.keyPath)
                  throw new exceptions.Schema("Index must have a name and cannot be an empty string");
              });
              var tblSchema = _this._createTableSchema(tableName, primKey, indexes);
              outSchema[tableName] = tblSchema;
            }
          });
        };
        Version2.prototype.stores = function(stores) {
          var db = this.db;
          this._cfg.storesSource = this._cfg.storesSource ? extend(this._cfg.storesSource, stores) : stores;
          var versions = db._versions;
          var storesSpec = {};
          var dbschema = {};
          versions.forEach(function(version) {
            extend(storesSpec, version._cfg.storesSource);
            dbschema = version._cfg.dbschema = {};
            version._parseStoresSpec(storesSpec, dbschema);
          });
          db._dbSchema = dbschema;
          removeTablesApi(db, [db._allTables, db, db.Transaction.prototype]);
          setApiOnPlace(db, [db._allTables, db, db.Transaction.prototype, this._cfg.tables], keys(dbschema), dbschema);
          db._storeNames = keys(dbschema);
          return this;
        };
        Version2.prototype.upgrade = function(upgradeFunction) {
          this._cfg.contentUpgrade = promisableChain(this._cfg.contentUpgrade || nop, upgradeFunction);
          return this;
        };
        return Version2;
      })();
      function createVersionConstructor(db) {
        return makeClassConstructor(Version.prototype, function Version2(versionNumber) {
          this.db = db;
          this._cfg = {
            version: versionNumber,
            storesSource: null,
            dbschema: {},
            tables: {},
            contentUpgrade: null
          };
        });
      }
      var connections = createConnectionsManager();
      function createConnectionsManager() {
        if (typeof FinalizationRegistry !== "undefined" && typeof WeakRef !== "undefined") {
          var _refs_1 = /* @__PURE__ */ new Set();
          var _registry_1 = new FinalizationRegistry(function(ref) {
            _refs_1.delete(ref);
          });
          var toArray = function() {
            return Array.from(_refs_1).map(function(ref) {
              return ref.deref();
            }).filter(function(db) {
              return db !== void 0;
            });
          };
          var add3 = function(db) {
            var ref = new WeakRef(db._novip);
            _refs_1.add(ref);
            _registry_1.register(db._novip, ref, ref);
            if (_refs_1.size > db._options.maxConnections) {
              var oldestRef = _refs_1.values().next().value;
              _refs_1.delete(oldestRef);
              _registry_1.unregister(oldestRef);
            }
          };
          var remove3 = function(db) {
            if (!db)
              return;
            var iterator = _refs_1.values();
            var result = iterator.next();
            while (!result.done) {
              var ref = result.value;
              if (ref.deref() === db._novip) {
                _refs_1.delete(ref);
                _registry_1.unregister(ref);
                return;
              }
              result = iterator.next();
            }
          };
          return { toArray, add: add3, remove: remove3 };
        } else {
          var connections_1 = [];
          var toArray = function() {
            return connections_1;
          };
          var add3 = function(db) {
            connections_1.push(db._novip);
          };
          var remove3 = function(db) {
            if (!db)
              return;
            var index = connections_1.indexOf(db._novip);
            if (index !== -1) {
              connections_1.splice(index, 1);
            }
          };
          return { toArray, add: add3, remove: remove3 };
        }
      }
      function getDbNamesTable(indexedDB2, IDBKeyRange) {
        var dbNamesDB = indexedDB2["_dbNamesDB"];
        if (!dbNamesDB) {
          dbNamesDB = indexedDB2["_dbNamesDB"] = new Dexie$1(DBNAMES_DB, {
            addons: [],
            indexedDB: indexedDB2,
            IDBKeyRange
          });
          dbNamesDB.version(1).stores({ dbnames: "name" });
        }
        return dbNamesDB.table("dbnames");
      }
      function hasDatabasesNative(indexedDB2) {
        return indexedDB2 && typeof indexedDB2.databases === "function";
      }
      function getDatabaseNames(_a2) {
        var indexedDB2 = _a2.indexedDB, IDBKeyRange = _a2.IDBKeyRange;
        return hasDatabasesNative(indexedDB2) ? Promise.resolve(indexedDB2.databases()).then(function(infos) {
          return infos.map(function(info) {
            return info.name;
          }).filter(function(name) {
            return name !== DBNAMES_DB;
          });
        }) : getDbNamesTable(indexedDB2, IDBKeyRange).toCollection().primaryKeys();
      }
      function _onDatabaseCreated(_a2, name) {
        var indexedDB2 = _a2.indexedDB, IDBKeyRange = _a2.IDBKeyRange;
        !hasDatabasesNative(indexedDB2) && name !== DBNAMES_DB && getDbNamesTable(indexedDB2, IDBKeyRange).put({ name }).catch(nop);
      }
      function _onDatabaseDeleted(_a2, name) {
        var indexedDB2 = _a2.indexedDB, IDBKeyRange = _a2.IDBKeyRange;
        !hasDatabasesNative(indexedDB2) && name !== DBNAMES_DB && getDbNamesTable(indexedDB2, IDBKeyRange).delete(name).catch(nop);
      }
      function vip(fn) {
        return newScope(function() {
          PSD.letThrough = true;
          return fn();
        });
      }
      function idbReady() {
        var isSafari = !navigator.userAgentData && /Safari\//.test(navigator.userAgent) && !/Chrom(e|ium)\//.test(navigator.userAgent);
        if (!isSafari || !indexedDB.databases)
          return Promise.resolve();
        var intervalId;
        return new Promise(function(resolve) {
          var tryIdb = function() {
            return indexedDB.databases().finally(resolve);
          };
          intervalId = setInterval(tryIdb, 100);
          tryIdb();
        }).finally(function() {
          return clearInterval(intervalId);
        });
      }
      var _a;
      function isEmptyRange(node) {
        return !("from" in node);
      }
      var RangeSet2 = function(fromOrTree, to) {
        if (this) {
          extend(this, arguments.length ? { d: 1, from: fromOrTree, to: arguments.length > 1 ? to : fromOrTree } : { d: 0 });
        } else {
          var rv = new RangeSet2();
          if (fromOrTree && "d" in fromOrTree) {
            extend(rv, fromOrTree);
          }
          return rv;
        }
      };
      props(RangeSet2.prototype, (_a = {
        add: function(rangeSet) {
          mergeRanges2(this, rangeSet);
          return this;
        },
        addKey: function(key) {
          addRange(this, key, key);
          return this;
        },
        addKeys: function(keys2) {
          var _this = this;
          keys2.forEach(function(key) {
            return addRange(_this, key, key);
          });
          return this;
        },
        hasKey: function(key) {
          var node = getRangeSetIterator(this).next(key).value;
          return node && cmp2(node.from, key) <= 0 && cmp2(node.to, key) >= 0;
        }
      }, _a[iteratorSymbol] = function() {
        return getRangeSetIterator(this);
      }, _a));
      function addRange(target, from, to) {
        var diff = cmp2(from, to);
        if (isNaN(diff))
          return;
        if (diff > 0)
          throw RangeError();
        if (isEmptyRange(target))
          return extend(target, { from, to, d: 1 });
        var left = target.l;
        var right = target.r;
        if (cmp2(to, target.from) < 0) {
          left ? addRange(left, from, to) : target.l = { from, to, d: 1, l: null, r: null };
          return rebalance(target);
        }
        if (cmp2(from, target.to) > 0) {
          right ? addRange(right, from, to) : target.r = { from, to, d: 1, l: null, r: null };
          return rebalance(target);
        }
        if (cmp2(from, target.from) < 0) {
          target.from = from;
          target.l = null;
          target.d = right ? right.d + 1 : 1;
        }
        if (cmp2(to, target.to) > 0) {
          target.to = to;
          target.r = null;
          target.d = target.l ? target.l.d + 1 : 1;
        }
        var rightWasCutOff = !target.r;
        if (left && !target.l) {
          mergeRanges2(target, left);
        }
        if (right && rightWasCutOff) {
          mergeRanges2(target, right);
        }
      }
      function mergeRanges2(target, newSet) {
        function _addRangeSet(target2, _a2) {
          var from = _a2.from, to = _a2.to, l = _a2.l, r = _a2.r;
          addRange(target2, from, to);
          if (l)
            _addRangeSet(target2, l);
          if (r)
            _addRangeSet(target2, r);
        }
        if (!isEmptyRange(newSet))
          _addRangeSet(target, newSet);
      }
      function rangesOverlap2(rangeSet1, rangeSet2) {
        var i1 = getRangeSetIterator(rangeSet2);
        var nextResult1 = i1.next();
        if (nextResult1.done)
          return false;
        var a = nextResult1.value;
        var i2 = getRangeSetIterator(rangeSet1);
        var nextResult2 = i2.next(a.from);
        var b = nextResult2.value;
        while (!nextResult1.done && !nextResult2.done) {
          if (cmp2(b.from, a.to) <= 0 && cmp2(b.to, a.from) >= 0)
            return true;
          cmp2(a.from, b.from) < 0 ? a = (nextResult1 = i1.next(b.from)).value : b = (nextResult2 = i2.next(a.from)).value;
        }
        return false;
      }
      function getRangeSetIterator(node) {
        var state = isEmptyRange(node) ? null : { s: 0, n: node };
        return {
          next: function(key) {
            var keyProvided = arguments.length > 0;
            while (state) {
              switch (state.s) {
                case 0:
                  state.s = 1;
                  if (keyProvided) {
                    while (state.n.l && cmp2(key, state.n.from) < 0)
                      state = { up: state, n: state.n.l, s: 1 };
                  } else {
                    while (state.n.l)
                      state = { up: state, n: state.n.l, s: 1 };
                  }
                case 1:
                  state.s = 2;
                  if (!keyProvided || cmp2(key, state.n.to) <= 0)
                    return { value: state.n, done: false };
                case 2:
                  if (state.n.r) {
                    state.s = 3;
                    state = { up: state, n: state.n.r, s: 0 };
                    continue;
                  }
                case 3:
                  state = state.up;
              }
            }
            return { done: true };
          }
        };
      }
      function rebalance(target) {
        var _a2, _b;
        var diff = (((_a2 = target.r) === null || _a2 === void 0 ? void 0 : _a2.d) || 0) - (((_b = target.l) === null || _b === void 0 ? void 0 : _b.d) || 0);
        var r = diff > 1 ? "r" : diff < -1 ? "l" : "";
        if (r) {
          var l = r === "r" ? "l" : "r";
          var rootClone = __assign({}, target);
          var oldRootRight = target[r];
          target.from = oldRootRight.from;
          target.to = oldRootRight.to;
          target[r] = oldRootRight[r];
          rootClone[r] = oldRootRight[l];
          target[l] = rootClone;
          rootClone.d = computeDepth(rootClone);
        }
        target.d = computeDepth(target);
      }
      function computeDepth(_a2) {
        var r = _a2.r, l = _a2.l;
        return (r ? l ? Math.max(r.d, l.d) : r.d : l ? l.d : 0) + 1;
      }
      function extendObservabilitySet(target, newSet) {
        keys(newSet).forEach(function(part) {
          if (target[part])
            mergeRanges2(target[part], newSet[part]);
          else
            target[part] = cloneSimpleObjectTree(newSet[part]);
        });
        return target;
      }
      function obsSetsOverlap(os1, os2) {
        return os1.all || os2.all || Object.keys(os1).some(function(key) {
          return os2[key] && rangesOverlap2(os2[key], os1[key]);
        });
      }
      var cache = {};
      var unsignaledParts = {};
      var isTaskEnqueued = false;
      function signalSubscribersLazily(part, optimistic) {
        extendObservabilitySet(unsignaledParts, part);
        if (!isTaskEnqueued) {
          isTaskEnqueued = true;
          setTimeout(function() {
            isTaskEnqueued = false;
            var parts = unsignaledParts;
            unsignaledParts = {};
            signalSubscribersNow(parts, false);
          }, 0);
        }
      }
      function signalSubscribersNow(updatedParts, deleteAffectedCacheEntries) {
        if (deleteAffectedCacheEntries === void 0) {
          deleteAffectedCacheEntries = false;
        }
        var queriesToSignal = /* @__PURE__ */ new Set();
        if (updatedParts.all) {
          for (var _i = 0, _a2 = Object.values(cache); _i < _a2.length; _i++) {
            var tblCache = _a2[_i];
            collectTableSubscribers(tblCache, updatedParts, queriesToSignal, deleteAffectedCacheEntries);
          }
        } else {
          for (var key in updatedParts) {
            var parts = /^idb\:\/\/(.*)\/(.*)\//.exec(key);
            if (parts) {
              var dbName = parts[1], tableName = parts[2];
              var tblCache = cache["idb://".concat(dbName, "/").concat(tableName)];
              if (tblCache)
                collectTableSubscribers(tblCache, updatedParts, queriesToSignal, deleteAffectedCacheEntries);
            }
          }
        }
        queriesToSignal.forEach(function(requery) {
          return requery();
        });
      }
      function collectTableSubscribers(tblCache, updatedParts, outQueriesToSignal, deleteAffectedCacheEntries) {
        var updatedEntryLists = [];
        for (var _i = 0, _a2 = Object.entries(tblCache.queries.query); _i < _a2.length; _i++) {
          var _b = _a2[_i], indexName = _b[0], entries = _b[1];
          var filteredEntries = [];
          for (var _c = 0, entries_1 = entries; _c < entries_1.length; _c++) {
            var entry = entries_1[_c];
            if (obsSetsOverlap(updatedParts, entry.obsSet)) {
              entry.subscribers.forEach(function(requery) {
                return outQueriesToSignal.add(requery);
              });
            } else if (deleteAffectedCacheEntries) {
              filteredEntries.push(entry);
            }
          }
          if (deleteAffectedCacheEntries)
            updatedEntryLists.push([indexName, filteredEntries]);
        }
        if (deleteAffectedCacheEntries) {
          for (var _d = 0, updatedEntryLists_1 = updatedEntryLists; _d < updatedEntryLists_1.length; _d++) {
            var _e = updatedEntryLists_1[_d], indexName = _e[0], filteredEntries = _e[1];
            tblCache.queries.query[indexName] = filteredEntries;
          }
        }
      }
      function dexieOpen(db) {
        var state = db._state;
        var indexedDB2 = db._deps.indexedDB;
        if (state.isBeingOpened || db.idbdb)
          return state.dbReadyPromise.then(function() {
            return state.dbOpenError ? rejection(state.dbOpenError) : db;
          });
        state.isBeingOpened = true;
        state.dbOpenError = null;
        state.openComplete = false;
        var openCanceller = state.openCanceller;
        var nativeVerToOpen = Math.round(db.verno * 10);
        var schemaPatchMode = false;
        function throwIfCancelled() {
          if (state.openCanceller !== openCanceller)
            throw new exceptions.DatabaseClosed("db.open() was cancelled");
        }
        var resolveDbReady = state.dbReadyResolve, upgradeTransaction = null, wasCreated = false;
        var tryOpenDB = function() {
          return new DexiePromise(function(resolve, reject) {
            throwIfCancelled();
            if (!indexedDB2)
              throw new exceptions.MissingAPI();
            var dbName = db.name;
            var req = state.autoSchema || !nativeVerToOpen ? indexedDB2.open(dbName) : indexedDB2.open(dbName, nativeVerToOpen);
            if (!req)
              throw new exceptions.MissingAPI();
            req.onerror = eventRejectHandler(reject);
            req.onblocked = wrap(db._fireOnBlocked);
            req.onupgradeneeded = wrap(function(e) {
              upgradeTransaction = req.transaction;
              if (state.autoSchema && !db._options.allowEmptyDB) {
                req.onerror = preventDefault;
                upgradeTransaction.abort();
                req.result.close();
                var delreq = indexedDB2.deleteDatabase(dbName);
                delreq.onsuccess = delreq.onerror = wrap(function() {
                  reject(new exceptions.NoSuchDatabase("Database ".concat(dbName, " doesnt exist")));
                });
              } else {
                upgradeTransaction.onerror = eventRejectHandler(reject);
                var oldVer = e.oldVersion > Math.pow(2, 62) ? 0 : e.oldVersion;
                wasCreated = oldVer < 1;
                db.idbdb = req.result;
                if (schemaPatchMode) {
                  patchCurrentVersion(db, upgradeTransaction);
                }
                runUpgraders(db, oldVer / 10, upgradeTransaction, reject);
              }
            }, reject);
            req.onsuccess = wrap(function() {
              upgradeTransaction = null;
              var idbdb = db.idbdb = req.result;
              var objectStoreNames = slice(idbdb.objectStoreNames);
              if (objectStoreNames.length > 0)
                try {
                  var tmpTrans = idbdb.transaction(safariMultiStoreFix(objectStoreNames), "readonly");
                  if (state.autoSchema)
                    readGlobalSchema(db, idbdb, tmpTrans);
                  else {
                    adjustToExistingIndexNames(db, db._dbSchema, tmpTrans);
                    if (!verifyInstalledSchema(db, tmpTrans) && !schemaPatchMode) {
                      console.warn("Dexie SchemaDiff: Schema was extended without increasing the number passed to db.version(). Dexie will add missing parts and increment native version number to workaround this.");
                      idbdb.close();
                      nativeVerToOpen = idbdb.version + 1;
                      schemaPatchMode = true;
                      return resolve(tryOpenDB());
                    }
                  }
                  generateMiddlewareStacks(db, tmpTrans);
                } catch (e) {
                }
              connections.add(db);
              idbdb.onversionchange = wrap(function(ev) {
                state.vcFired = true;
                db.on("versionchange").fire(ev);
              });
              idbdb.onclose = wrap(function() {
                db.close({ disableAutoOpen: false });
              });
              if (wasCreated)
                _onDatabaseCreated(db._deps, dbName);
              resolve();
            }, reject);
          }).catch(function(err) {
            switch (err === null || err === void 0 ? void 0 : err.name) {
              case "UnknownError":
                if (state.PR1398_maxLoop > 0) {
                  state.PR1398_maxLoop--;
                  console.warn("Dexie: Workaround for Chrome UnknownError on open()");
                  return tryOpenDB();
                }
                break;
              case "VersionError":
                if (nativeVerToOpen > 0) {
                  nativeVerToOpen = 0;
                  return tryOpenDB();
                }
                break;
            }
            return DexiePromise.reject(err);
          });
        };
        return DexiePromise.race([
          openCanceller,
          (typeof navigator === "undefined" ? DexiePromise.resolve() : idbReady()).then(tryOpenDB)
        ]).then(function() {
          throwIfCancelled();
          state.onReadyBeingFired = [];
          return DexiePromise.resolve(vip(function() {
            return db.on.ready.fire(db.vip);
          })).then(function fireRemainders() {
            if (state.onReadyBeingFired.length > 0) {
              var remainders_1 = state.onReadyBeingFired.reduce(promisableChain, nop);
              state.onReadyBeingFired = [];
              return DexiePromise.resolve(vip(function() {
                return remainders_1(db.vip);
              })).then(fireRemainders);
            }
          });
        }).finally(function() {
          if (state.openCanceller === openCanceller) {
            state.onReadyBeingFired = null;
            state.isBeingOpened = false;
          }
        }).catch(function(err) {
          state.dbOpenError = err;
          try {
            upgradeTransaction && upgradeTransaction.abort();
          } catch (_a2) {
          }
          if (openCanceller === state.openCanceller) {
            db._close();
          }
          return rejection(err);
        }).finally(function() {
          state.openComplete = true;
          resolveDbReady();
        }).then(function() {
          if (wasCreated) {
            var everything_1 = {};
            db.tables.forEach(function(table) {
              table.schema.indexes.forEach(function(idx) {
                if (idx.name)
                  everything_1["idb://".concat(db.name, "/").concat(table.name, "/").concat(idx.name)] = new RangeSet2(-Infinity, [[[]]]);
              });
              everything_1["idb://".concat(db.name, "/").concat(table.name, "/")] = everything_1["idb://".concat(db.name, "/").concat(table.name, "/:dels")] = new RangeSet2(-Infinity, [[[]]]);
            });
            globalEvents(DEXIE_STORAGE_MUTATED_EVENT_NAME).fire(everything_1);
            signalSubscribersNow(everything_1, true);
          }
          return db;
        });
      }
      function awaitIterator(iterator) {
        var callNext = function(result) {
          return iterator.next(result);
        }, doThrow = function(error) {
          return iterator.throw(error);
        }, onSuccess = step(callNext), onError = step(doThrow);
        function step(getNext) {
          return function(val) {
            var next = getNext(val), value = next.value;
            return next.done ? value : !value || typeof value.then !== "function" ? isArray(value) ? Promise.all(value).then(onSuccess, onError) : onSuccess(value) : value.then(onSuccess, onError);
          };
        }
        return step(callNext)();
      }
      function extractTransactionArgs(mode, _tableArgs_, scopeFunc) {
        var i = arguments.length;
        if (i < 2)
          throw new exceptions.InvalidArgument("Too few arguments");
        var args = new Array(i - 1);
        while (--i)
          args[i - 1] = arguments[i];
        scopeFunc = args.pop();
        var tables = flatten(args);
        return [mode, tables, scopeFunc];
      }
      function enterTransactionScope(db, mode, storeNames, parentTransaction, scopeFunc) {
        return DexiePromise.resolve().then(function() {
          var transless = PSD.transless || PSD;
          var trans = db._createTransaction(mode, storeNames, db._dbSchema, parentTransaction);
          trans.explicit = true;
          var zoneProps = {
            trans,
            transless
          };
          if (parentTransaction) {
            trans.idbtrans = parentTransaction.idbtrans;
          } else {
            try {
              trans.create();
              trans.idbtrans._explicit = true;
              db._state.PR1398_maxLoop = 3;
            } catch (ex) {
              if (ex.name === errnames.InvalidState && db.isOpen() && --db._state.PR1398_maxLoop > 0) {
                console.warn("Dexie: Need to reopen db");
                db.close({ disableAutoOpen: false });
                return db.open().then(function() {
                  return enterTransactionScope(db, mode, storeNames, null, scopeFunc);
                });
              }
              return rejection(ex);
            }
          }
          var scopeFuncIsAsync = isAsyncFunction(scopeFunc);
          if (scopeFuncIsAsync) {
            incrementExpectedAwaits();
          }
          var returnValue;
          var promiseFollowed = DexiePromise.follow(function() {
            returnValue = scopeFunc.call(trans, trans);
            if (returnValue) {
              if (scopeFuncIsAsync) {
                var decrementor = decrementExpectedAwaits.bind(null, null);
                returnValue.then(decrementor, decrementor);
              } else if (typeof returnValue.next === "function" && typeof returnValue.throw === "function") {
                returnValue = awaitIterator(returnValue);
              }
            }
          }, zoneProps);
          return (returnValue && typeof returnValue.then === "function" ? DexiePromise.resolve(returnValue).then(function(x) {
            return trans.active ? x : rejection(new exceptions.PrematureCommit("Transaction committed too early. See http://bit.ly/2kdckMn"));
          }) : promiseFollowed.then(function() {
            return returnValue;
          })).then(function(x) {
            if (parentTransaction)
              trans._resolve();
            return trans._completion.then(function() {
              return x;
            });
          }).catch(function(e) {
            trans._reject(e);
            return rejection(e);
          });
        });
      }
      function pad(a, value, count) {
        var result = isArray(a) ? a.slice() : [a];
        for (var i = 0; i < count; ++i)
          result.push(value);
        return result;
      }
      function createVirtualIndexMiddleware(down) {
        return __assign(__assign({}, down), { table: function(tableName) {
          var table = down.table(tableName);
          var schema = table.schema;
          var indexLookup = /* @__PURE__ */ Object.create(null);
          var allVirtualIndexes = [];
          function addVirtualIndexes(keyPath, keyTail, lowLevelIndex) {
            var keyPathAlias = getKeyPathAlias(keyPath);
            var indexList = indexLookup[keyPathAlias] = indexLookup[keyPathAlias] || [];
            var keyLength = keyPath == null ? 0 : typeof keyPath === "string" ? 1 : keyPath.length;
            var isVirtual = keyTail > 0;
            var virtualIndex = __assign(__assign({}, lowLevelIndex), { name: isVirtual ? "".concat(keyPathAlias, "(virtual-from:").concat(lowLevelIndex.name, ")") : lowLevelIndex.name, lowLevelIndex, isVirtual, keyTail, keyLength, extractKey: getKeyExtractor(keyPath), unique: !isVirtual && lowLevelIndex.unique });
            indexList.push(virtualIndex);
            if (!virtualIndex.isPrimaryKey) {
              allVirtualIndexes.push(virtualIndex);
            }
            if (keyLength > 1) {
              var virtualKeyPath = keyLength === 2 ? keyPath[0] : keyPath.slice(0, keyLength - 1);
              addVirtualIndexes(virtualKeyPath, keyTail + 1, lowLevelIndex);
            }
            indexList.sort(function(a, b) {
              return a.keyTail - b.keyTail;
            });
            return virtualIndex;
          }
          var primaryKey = addVirtualIndexes(schema.primaryKey.keyPath, 0, schema.primaryKey);
          indexLookup[":id"] = [primaryKey];
          for (var _i = 0, _a2 = schema.indexes; _i < _a2.length; _i++) {
            var index = _a2[_i];
            addVirtualIndexes(index.keyPath, 0, index);
          }
          function findBestIndex(keyPath) {
            var result2 = indexLookup[getKeyPathAlias(keyPath)];
            return result2 && result2[0];
          }
          function translateRange(range, keyTail) {
            return {
              type: range.type === 1 ? 2 : range.type,
              lower: pad(range.lower, range.lowerOpen ? down.MAX_KEY : down.MIN_KEY, keyTail),
              lowerOpen: true,
              upper: pad(range.upper, range.upperOpen ? down.MIN_KEY : down.MAX_KEY, keyTail),
              upperOpen: true
            };
          }
          function translateRequest(req) {
            var index2 = req.query.index;
            return index2.isVirtual ? __assign(__assign({}, req), { query: {
              index: index2.lowLevelIndex,
              range: translateRange(req.query.range, index2.keyTail)
            } }) : req;
          }
          var result = __assign(__assign({}, table), { schema: __assign(__assign({}, schema), { primaryKey, indexes: allVirtualIndexes, getIndexByKeyPath: findBestIndex }), count: function(req) {
            return table.count(translateRequest(req));
          }, query: function(req) {
            return table.query(translateRequest(req));
          }, openCursor: function(req) {
            var _a3 = req.query.index, keyTail = _a3.keyTail, isVirtual = _a3.isVirtual, keyLength = _a3.keyLength;
            if (!isVirtual)
              return table.openCursor(req);
            function createVirtualCursor(cursor) {
              function _continue(key) {
                key != null ? cursor.continue(pad(key, req.reverse ? down.MAX_KEY : down.MIN_KEY, keyTail)) : req.unique ? cursor.continue(cursor.key.slice(0, keyLength).concat(req.reverse ? down.MIN_KEY : down.MAX_KEY, keyTail)) : cursor.continue();
              }
              var virtualCursor = Object.create(cursor, {
                continue: { value: _continue },
                continuePrimaryKey: {
                  value: function(key, primaryKey2) {
                    cursor.continuePrimaryKey(pad(key, down.MAX_KEY, keyTail), primaryKey2);
                  }
                },
                primaryKey: {
                  get: function() {
                    return cursor.primaryKey;
                  }
                },
                key: {
                  get: function() {
                    var key = cursor.key;
                    return keyLength === 1 ? key[0] : key.slice(0, keyLength);
                  }
                },
                value: {
                  get: function() {
                    return cursor.value;
                  }
                }
              });
              return virtualCursor;
            }
            return table.openCursor(translateRequest(req)).then(function(cursor) {
              return cursor && createVirtualCursor(cursor);
            });
          } });
          return result;
        } });
      }
      var virtualIndexMiddleware = {
        stack: "dbcore",
        name: "VirtualIndexMiddleware",
        level: 1,
        create: createVirtualIndexMiddleware
      };
      function getObjectDiff(a, b, rv, prfx) {
        rv = rv || {};
        prfx = prfx || "";
        keys(a).forEach(function(prop) {
          if (!hasOwn(b, prop)) {
            rv[prfx + prop] = void 0;
          } else {
            var ap = a[prop], bp = b[prop];
            if (typeof ap === "object" && typeof bp === "object" && ap && bp) {
              var apTypeName = toStringTag(ap);
              var bpTypeName = toStringTag(bp);
              if (apTypeName !== bpTypeName) {
                rv[prfx + prop] = b[prop];
              } else if (apTypeName === "Object") {
                getObjectDiff(ap, bp, rv, prfx + prop + ".");
              } else if (ap !== bp) {
                rv[prfx + prop] = b[prop];
              }
            } else if (ap !== bp)
              rv[prfx + prop] = b[prop];
          }
        });
        keys(b).forEach(function(prop) {
          if (!hasOwn(a, prop)) {
            rv[prfx + prop] = b[prop];
          }
        });
        return rv;
      }
      function getEffectiveKeys(primaryKey, req) {
        if (req.type === "delete")
          return req.keys;
        return req.keys || req.values.map(primaryKey.extractKey);
      }
      var hooksMiddleware = {
        stack: "dbcore",
        name: "HooksMiddleware",
        level: 2,
        create: function(downCore) {
          return __assign(__assign({}, downCore), { table: function(tableName) {
            var downTable = downCore.table(tableName);
            var primaryKey = downTable.schema.primaryKey;
            var tableMiddleware = __assign(__assign({}, downTable), { mutate: function(req) {
              var dxTrans = PSD.trans;
              var _a2 = dxTrans.table(tableName).hook, deleting = _a2.deleting, creating = _a2.creating, updating = _a2.updating;
              switch (req.type) {
                case "add":
                  if (creating.fire === nop)
                    break;
                  return dxTrans._promise("readwrite", function() {
                    return addPutOrDelete(req);
                  }, true);
                case "put":
                  if (creating.fire === nop && updating.fire === nop)
                    break;
                  return dxTrans._promise("readwrite", function() {
                    return addPutOrDelete(req);
                  }, true);
                case "delete":
                  if (deleting.fire === nop)
                    break;
                  return dxTrans._promise("readwrite", function() {
                    return addPutOrDelete(req);
                  }, true);
                case "deleteRange":
                  if (deleting.fire === nop)
                    break;
                  return dxTrans._promise("readwrite", function() {
                    return deleteRange(req);
                  }, true);
              }
              return downTable.mutate(req);
              function addPutOrDelete(req2) {
                var dxTrans2 = PSD.trans;
                var keys2 = req2.keys || getEffectiveKeys(primaryKey, req2);
                if (!keys2)
                  throw new Error("Keys missing");
                req2 = req2.type === "add" || req2.type === "put" ? __assign(__assign({}, req2), { keys: keys2 }) : __assign({}, req2);
                if (req2.type !== "delete")
                  req2.values = __spreadArray([], req2.values, true);
                if (req2.keys)
                  req2.keys = __spreadArray([], req2.keys, true);
                return getExistingValues(downTable, req2, keys2).then(function(existingValues) {
                  var contexts = keys2.map(function(key, i) {
                    var existingValue = existingValues[i];
                    var ctx = { onerror: null, onsuccess: null };
                    if (req2.type === "delete") {
                      deleting.fire.call(ctx, key, existingValue, dxTrans2);
                    } else if (req2.type === "add" || existingValue === void 0) {
                      var generatedPrimaryKey = creating.fire.call(ctx, key, req2.values[i], dxTrans2);
                      if (key == null && generatedPrimaryKey != null) {
                        key = generatedPrimaryKey;
                        req2.keys[i] = key;
                        if (!primaryKey.outbound) {
                          setByKeyPath(req2.values[i], primaryKey.keyPath, key);
                        }
                      }
                    } else {
                      var objectDiff = getObjectDiff(existingValue, req2.values[i]);
                      var additionalChanges_1 = updating.fire.call(ctx, objectDiff, key, existingValue, dxTrans2);
                      if (additionalChanges_1) {
                        var requestedValue_1 = req2.values[i];
                        Object.keys(additionalChanges_1).forEach(function(keyPath) {
                          if (hasOwn(requestedValue_1, keyPath)) {
                            requestedValue_1[keyPath] = additionalChanges_1[keyPath];
                          } else {
                            setByKeyPath(requestedValue_1, keyPath, additionalChanges_1[keyPath]);
                          }
                        });
                      }
                    }
                    return ctx;
                  });
                  return downTable.mutate(req2).then(function(_a3) {
                    var failures = _a3.failures, results = _a3.results, numFailures = _a3.numFailures, lastResult = _a3.lastResult;
                    for (var i = 0; i < keys2.length; ++i) {
                      var primKey = results ? results[i] : keys2[i];
                      var ctx = contexts[i];
                      if (primKey == null) {
                        ctx.onerror && ctx.onerror(failures[i]);
                      } else {
                        ctx.onsuccess && ctx.onsuccess(
                          req2.type === "put" && existingValues[i] ? req2.values[i] : primKey
                        );
                      }
                    }
                    return { failures, results, numFailures, lastResult };
                  }).catch(function(error) {
                    contexts.forEach(function(ctx) {
                      return ctx.onerror && ctx.onerror(error);
                    });
                    return Promise.reject(error);
                  });
                });
              }
              function deleteRange(req2) {
                return deleteNextChunk(req2.trans, req2.range, 1e4);
              }
              function deleteNextChunk(trans, range, limit) {
                return downTable.query({
                  trans,
                  values: false,
                  query: { index: primaryKey, range },
                  limit
                }).then(function(_a3) {
                  var result = _a3.result;
                  return addPutOrDelete({
                    type: "delete",
                    keys: result,
                    trans
                  }).then(function(res) {
                    if (res.numFailures > 0)
                      return Promise.reject(res.failures[0]);
                    if (result.length < limit) {
                      return {
                        failures: [],
                        numFailures: 0,
                        lastResult: void 0
                      };
                    } else {
                      return deleteNextChunk(trans, __assign(__assign({}, range), { lower: result[result.length - 1], lowerOpen: true }), limit);
                    }
                  });
                });
              }
            } });
            return tableMiddleware;
          } });
        }
      };
      function getExistingValues(table, req, effectiveKeys) {
        return req.type === "add" ? Promise.resolve([]) : table.getMany({
          trans: req.trans,
          keys: effectiveKeys,
          cache: "immutable"
        });
      }
      function getFromTransactionCache(keys2, cache2, clone) {
        try {
          if (!cache2)
            return null;
          if (cache2.keys.length < keys2.length)
            return null;
          var result = [];
          for (var i = 0, j = 0; i < cache2.keys.length && j < keys2.length; ++i) {
            if (cmp2(cache2.keys[i], keys2[j]) !== 0)
              continue;
            result.push(clone ? deepClone(cache2.values[i]) : cache2.values[i]);
            ++j;
          }
          return result.length === keys2.length ? result : null;
        } catch (_a2) {
          return null;
        }
      }
      var cacheExistingValuesMiddleware = {
        stack: "dbcore",
        level: -1,
        create: function(core) {
          return {
            table: function(tableName) {
              var table = core.table(tableName);
              return __assign(__assign({}, table), { getMany: function(req) {
                if (!req.cache) {
                  return table.getMany(req);
                }
                var cachedResult = getFromTransactionCache(req.keys, req.trans["_cache"], req.cache === "clone");
                if (cachedResult) {
                  return DexiePromise.resolve(cachedResult);
                }
                return table.getMany(req).then(function(res) {
                  req.trans["_cache"] = {
                    keys: req.keys,
                    values: req.cache === "clone" ? deepClone(res) : res
                  };
                  return res;
                });
              }, mutate: function(req) {
                if (req.type !== "add")
                  req.trans["_cache"] = null;
                return table.mutate(req);
              } });
            }
          };
        }
      };
      function isCachableContext(ctx, table) {
        return ctx.trans.mode === "readonly" && !!ctx.subscr && !ctx.trans.explicit && ctx.trans.db._options.cache !== "disabled" && !table.schema.primaryKey.outbound;
      }
      function isCachableRequest(type2, req) {
        switch (type2) {
          case "query":
            return req.values && !req.unique;
          case "get":
            return false;
          case "getMany":
            return false;
          case "count":
            return false;
          case "openCursor":
            return false;
        }
      }
      var observabilityMiddleware = {
        stack: "dbcore",
        level: 0,
        name: "Observability",
        create: function(core) {
          var dbName = core.schema.name;
          var FULL_RANGE = new RangeSet2(core.MIN_KEY, core.MAX_KEY);
          return __assign(__assign({}, core), { transaction: function(stores, mode, options) {
            if (PSD.subscr && mode !== "readonly") {
              throw new exceptions.ReadOnly("Readwrite transaction in liveQuery context. Querier source: ".concat(PSD.querier));
            }
            return core.transaction(stores, mode, options);
          }, table: function(tableName) {
            var table = core.table(tableName);
            var schema = table.schema;
            var primaryKey = schema.primaryKey, indexes = schema.indexes;
            var extractKey = primaryKey.extractKey, outbound = primaryKey.outbound;
            var indexesWithAutoIncPK = primaryKey.autoIncrement && indexes.filter(function(index) {
              return index.compound && index.keyPath.includes(primaryKey.keyPath);
            });
            var tableClone = __assign(__assign({}, table), { mutate: function(req) {
              var _a2, _b;
              var trans = req.trans;
              var mutatedParts = req.mutatedParts || (req.mutatedParts = {});
              var getRangeSet = function(indexName) {
                var part = "idb://".concat(dbName, "/").concat(tableName, "/").concat(indexName);
                return mutatedParts[part] || (mutatedParts[part] = new RangeSet2());
              };
              var pkRangeSet = getRangeSet("");
              var delsRangeSet = getRangeSet(":dels");
              var type2 = req.type;
              var _c = req.type === "deleteRange" ? [req.range] : req.type === "delete" ? [req.keys] : req.values.length < 50 ? [
                getEffectiveKeys(primaryKey, req).filter(function(id) {
                  return id;
                }),
                req.values
              ] : [], keys2 = _c[0], newObjs = _c[1];
              var oldCache = req.trans["_cache"];
              if (isArray(keys2)) {
                pkRangeSet.addKeys(keys2);
                var oldObjs = type2 === "delete" || keys2.length === newObjs.length ? getFromTransactionCache(keys2, oldCache) : null;
                if (!oldObjs) {
                  delsRangeSet.addKeys(keys2);
                }
                if (oldObjs || newObjs) {
                  trackAffectedIndexes(getRangeSet, schema, oldObjs, newObjs);
                }
              } else if (keys2) {
                var range = {
                  from: (_a2 = keys2.lower) !== null && _a2 !== void 0 ? _a2 : core.MIN_KEY,
                  to: (_b = keys2.upper) !== null && _b !== void 0 ? _b : core.MAX_KEY
                };
                delsRangeSet.add(range);
                pkRangeSet.add(range);
              } else {
                pkRangeSet.add(FULL_RANGE);
                delsRangeSet.add(FULL_RANGE);
                schema.indexes.forEach(function(idx) {
                  return getRangeSet(idx.name).add(FULL_RANGE);
                });
              }
              return table.mutate(req).then(function(res) {
                if (keys2 && (req.type === "add" || req.type === "put")) {
                  pkRangeSet.addKeys(res.results);
                  if (indexesWithAutoIncPK) {
                    indexesWithAutoIncPK.forEach(function(idx) {
                      var idxVals = req.values.map(function(v) {
                        return idx.extractKey(v);
                      });
                      var pkPos = idx.keyPath.findIndex(function(prop) {
                        return prop === primaryKey.keyPath;
                      });
                      for (var i = 0, len = res.results.length; i < len; ++i) {
                        idxVals[i][pkPos] = res.results[i];
                      }
                      getRangeSet(idx.name).addKeys(idxVals);
                    });
                  }
                }
                trans.mutatedParts = extendObservabilitySet(trans.mutatedParts || {}, mutatedParts);
                return res;
              });
            } });
            var getRange = function(_a2) {
              var _b, _c;
              var _d = _a2.query, index = _d.index, range = _d.range;
              return [
                index,
                new RangeSet2((_b = range.lower) !== null && _b !== void 0 ? _b : core.MIN_KEY, (_c = range.upper) !== null && _c !== void 0 ? _c : core.MAX_KEY)
              ];
            };
            var readSubscribers = {
              get: function(req) {
                return [primaryKey, new RangeSet2(req.key)];
              },
              getMany: function(req) {
                return [primaryKey, new RangeSet2().addKeys(req.keys)];
              },
              count: getRange,
              query: getRange,
              openCursor: getRange
            };
            keys(readSubscribers).forEach(function(method) {
              tableClone[method] = function(req) {
                var subscr = PSD.subscr;
                var isLiveQuery = !!subscr;
                var cachable = isCachableContext(PSD, table) && isCachableRequest(method, req);
                var obsSet = cachable ? req.obsSet = {} : subscr;
                if (isLiveQuery) {
                  var getRangeSet = function(indexName) {
                    var part = "idb://".concat(dbName, "/").concat(tableName, "/").concat(indexName);
                    return obsSet[part] || (obsSet[part] = new RangeSet2());
                  };
                  var pkRangeSet_1 = getRangeSet("");
                  var delsRangeSet_1 = getRangeSet(":dels");
                  var _a2 = readSubscribers[method](req), queriedIndex = _a2[0], queriedRanges = _a2[1];
                  if (method === "query" && queriedIndex.isPrimaryKey && !req.values) {
                    delsRangeSet_1.add(queriedRanges);
                  } else {
                    getRangeSet(queriedIndex.name || "").add(queriedRanges);
                  }
                  if (!queriedIndex.isPrimaryKey) {
                    if (method === "count") {
                      delsRangeSet_1.add(FULL_RANGE);
                    } else {
                      var keysPromise_1 = method === "query" && outbound && req.values && table.query(__assign(__assign({}, req), { values: false }));
                      return table[method].apply(this, arguments).then(function(res) {
                        if (method === "query") {
                          if (outbound && req.values) {
                            return keysPromise_1.then(function(_a3) {
                              var resultingKeys = _a3.result;
                              pkRangeSet_1.addKeys(resultingKeys);
                              return res;
                            });
                          }
                          var pKeys = req.values ? res.result.map(extractKey) : res.result;
                          if (req.values) {
                            pkRangeSet_1.addKeys(pKeys);
                          } else {
                            delsRangeSet_1.addKeys(pKeys);
                          }
                        } else if (method === "openCursor") {
                          var cursor_1 = res;
                          var wantValues_1 = req.values;
                          return cursor_1 && Object.create(cursor_1, {
                            key: {
                              get: function() {
                                delsRangeSet_1.addKey(cursor_1.primaryKey);
                                return cursor_1.key;
                              }
                            },
                            primaryKey: {
                              get: function() {
                                var pkey = cursor_1.primaryKey;
                                delsRangeSet_1.addKey(pkey);
                                return pkey;
                              }
                            },
                            value: {
                              get: function() {
                                wantValues_1 && pkRangeSet_1.addKey(cursor_1.primaryKey);
                                return cursor_1.value;
                              }
                            }
                          });
                        }
                        return res;
                      });
                    }
                  }
                }
                return table[method].apply(this, arguments);
              };
            });
            return tableClone;
          } });
        }
      };
      function trackAffectedIndexes(getRangeSet, schema, oldObjs, newObjs) {
        function addAffectedIndex(ix) {
          var rangeSet = getRangeSet(ix.name || "");
          function extractKey(obj) {
            return obj != null ? ix.extractKey(obj) : null;
          }
          var addKeyOrKeys = function(key) {
            return ix.multiEntry && isArray(key) ? key.forEach(function(key2) {
              return rangeSet.addKey(key2);
            }) : rangeSet.addKey(key);
          };
          (oldObjs || newObjs).forEach(function(_, i) {
            var oldKey = oldObjs && extractKey(oldObjs[i]);
            var newKey = newObjs && extractKey(newObjs[i]);
            if (cmp2(oldKey, newKey) !== 0) {
              if (oldKey != null)
                addKeyOrKeys(oldKey);
              if (newKey != null)
                addKeyOrKeys(newKey);
            }
          });
        }
        schema.indexes.forEach(addAffectedIndex);
      }
      function adjustOptimisticFromFailures(tblCache, req, res) {
        if (res.numFailures === 0)
          return req;
        if (req.type === "deleteRange") {
          return null;
        }
        var numBulkOps = req.keys ? req.keys.length : "values" in req && req.values ? req.values.length : 1;
        if (res.numFailures === numBulkOps) {
          return null;
        }
        var clone = __assign({}, req);
        if (isArray(clone.keys)) {
          clone.keys = clone.keys.filter(function(_, i) {
            return !(i in res.failures);
          });
        }
        if ("values" in clone && isArray(clone.values)) {
          clone.values = clone.values.filter(function(_, i) {
            return !(i in res.failures);
          });
        }
        return clone;
      }
      function isAboveLower(key, range) {
        return range.lower === void 0 ? true : range.lowerOpen ? cmp2(key, range.lower) > 0 : cmp2(key, range.lower) >= 0;
      }
      function isBelowUpper(key, range) {
        return range.upper === void 0 ? true : range.upperOpen ? cmp2(key, range.upper) < 0 : cmp2(key, range.upper) <= 0;
      }
      function isWithinRange(key, range) {
        return isAboveLower(key, range) && isBelowUpper(key, range);
      }
      function applyOptimisticOps(result, req, ops, table, cacheEntry, immutable) {
        if (!ops || ops.length === 0)
          return result;
        var index = req.query.index;
        var multiEntry = index.multiEntry;
        var queryRange = req.query.range;
        var primaryKey = table.schema.primaryKey;
        var extractPrimKey = primaryKey.extractKey;
        var extractIndex = index.extractKey;
        var extractLowLevelIndex = (index.lowLevelIndex || index).extractKey;
        var finalResult = ops.reduce(function(result2, op) {
          var modifedResult = result2;
          var includedValues = [];
          if (op.type === "add" || op.type === "put") {
            var includedPKs = new RangeSet2();
            for (var i = op.values.length - 1; i >= 0; --i) {
              var value = op.values[i];
              var pk = extractPrimKey(value);
              if (includedPKs.hasKey(pk))
                continue;
              var key = extractIndex(value);
              if (multiEntry && isArray(key) ? key.some(function(k) {
                return isWithinRange(k, queryRange);
              }) : isWithinRange(key, queryRange)) {
                includedPKs.addKey(pk);
                includedValues.push(value);
              }
            }
          }
          switch (op.type) {
            case "add": {
              var existingKeys_1 = new RangeSet2().addKeys(req.values ? result2.map(function(v) {
                return extractPrimKey(v);
              }) : result2);
              modifedResult = result2.concat(req.values ? includedValues.filter(function(v) {
                var key2 = extractPrimKey(v);
                if (existingKeys_1.hasKey(key2))
                  return false;
                existingKeys_1.addKey(key2);
                return true;
              }) : includedValues.map(function(v) {
                return extractPrimKey(v);
              }).filter(function(k) {
                if (existingKeys_1.hasKey(k))
                  return false;
                existingKeys_1.addKey(k);
                return true;
              }));
              break;
            }
            case "put": {
              var keySet_1 = new RangeSet2().addKeys(op.values.map(function(v) {
                return extractPrimKey(v);
              }));
              modifedResult = result2.filter(
                function(item) {
                  return !keySet_1.hasKey(req.values ? extractPrimKey(item) : item);
                }
              ).concat(
                req.values ? includedValues : includedValues.map(function(v) {
                  return extractPrimKey(v);
                })
              );
              break;
            }
            case "delete":
              var keysToDelete_1 = new RangeSet2().addKeys(op.keys);
              modifedResult = result2.filter(function(item) {
                return !keysToDelete_1.hasKey(req.values ? extractPrimKey(item) : item);
              });
              break;
            case "deleteRange":
              var range_1 = op.range;
              modifedResult = result2.filter(function(item) {
                return !isWithinRange(extractPrimKey(item), range_1);
              });
              break;
          }
          return modifedResult;
        }, result);
        if (finalResult === result)
          return result;
        var sorter = function(a, b) {
          return cmp2(extractLowLevelIndex(a), extractLowLevelIndex(b)) || cmp2(extractPrimKey(a), extractPrimKey(b));
        };
        finalResult.sort(req.direction === "prev" || req.direction === "prevunique" ? function(a, b) {
          return sorter(b, a);
        } : sorter);
        if (req.limit && req.limit < Infinity) {
          if (finalResult.length > req.limit) {
            finalResult.length = req.limit;
          } else if (result.length === req.limit && finalResult.length < req.limit) {
            cacheEntry.dirty = true;
          }
        }
        return immutable ? Object.freeze(finalResult) : finalResult;
      }
      function areRangesEqual(r1, r2) {
        return cmp2(r1.lower, r2.lower) === 0 && cmp2(r1.upper, r2.upper) === 0 && !!r1.lowerOpen === !!r2.lowerOpen && !!r1.upperOpen === !!r2.upperOpen;
      }
      function compareLowers(lower1, lower2, lowerOpen1, lowerOpen2) {
        if (lower1 === void 0)
          return lower2 !== void 0 ? -1 : 0;
        if (lower2 === void 0)
          return 1;
        var c = cmp2(lower1, lower2);
        if (c === 0) {
          if (lowerOpen1 && lowerOpen2)
            return 0;
          if (lowerOpen1)
            return 1;
          if (lowerOpen2)
            return -1;
        }
        return c;
      }
      function compareUppers(upper1, upper2, upperOpen1, upperOpen2) {
        if (upper1 === void 0)
          return upper2 !== void 0 ? 1 : 0;
        if (upper2 === void 0)
          return -1;
        var c = cmp2(upper1, upper2);
        if (c === 0) {
          if (upperOpen1 && upperOpen2)
            return 0;
          if (upperOpen1)
            return -1;
          if (upperOpen2)
            return 1;
        }
        return c;
      }
      function isSuperRange(r1, r2) {
        return compareLowers(r1.lower, r2.lower, r1.lowerOpen, r2.lowerOpen) <= 0 && compareUppers(r1.upper, r2.upper, r1.upperOpen, r2.upperOpen) >= 0;
      }
      function findCompatibleQuery(dbName, tableName, type2, req) {
        var _a2;
        var tblCache = cache["idb://".concat(dbName, "/").concat(tableName)];
        if (!tblCache)
          return [];
        var queries = tblCache.queries[type2];
        if (!queries)
          return [null, false, tblCache, null];
        var indexName = req.query ? req.query.index.name : null;
        var entries = queries[indexName || ""];
        if (!entries)
          return [null, false, tblCache, null];
        switch (type2) {
          case "query":
            var reqDirection_1 = (_a2 = req.direction) !== null && _a2 !== void 0 ? _a2 : "next";
            var equalEntry = entries.find(function(entry) {
              var _a3;
              return entry.req.limit === req.limit && entry.req.values === req.values && ((_a3 = entry.req.direction) !== null && _a3 !== void 0 ? _a3 : "next") === reqDirection_1 && areRangesEqual(entry.req.query.range, req.query.range);
            });
            if (equalEntry)
              return [
                equalEntry,
                true,
                tblCache,
                entries
              ];
            var superEntry = entries.find(function(entry) {
              var _a3;
              var limit = "limit" in entry.req ? entry.req.limit : Infinity;
              return limit >= req.limit && ((_a3 = entry.req.direction) !== null && _a3 !== void 0 ? _a3 : "next") === reqDirection_1 && (req.values ? entry.req.values : true) && isSuperRange(entry.req.query.range, req.query.range);
            });
            return [superEntry, false, tblCache, entries];
          case "count":
            var countQuery = entries.find(function(entry) {
              return areRangesEqual(entry.req.query.range, req.query.range);
            });
            return [countQuery, !!countQuery, tblCache, entries];
        }
      }
      function subscribeToCacheEntry(cacheEntry, container, requery, signal) {
        cacheEntry.subscribers.add(requery);
        signal.addEventListener("abort", function() {
          cacheEntry.subscribers.delete(requery);
          if (cacheEntry.subscribers.size === 0) {
            enqueForDeletion(cacheEntry, container);
          }
        });
      }
      function enqueForDeletion(cacheEntry, container) {
        setTimeout(function() {
          if (cacheEntry.subscribers.size === 0) {
            delArrayItem(container, cacheEntry);
          }
        }, 3e3);
      }
      var cacheMiddleware = {
        stack: "dbcore",
        level: 0,
        name: "Cache",
        create: function(core) {
          var dbName = core.schema.name;
          var coreMW = __assign(__assign({}, core), { transaction: function(stores, mode, options) {
            var idbtrans = core.transaction(stores, mode, options);
            if (mode === "readwrite") {
              var ac_1 = new AbortController();
              var signal = ac_1.signal;
              var endTransaction = function(wasCommitted) {
                return function() {
                  ac_1.abort();
                  if (mode === "readwrite") {
                    var affectedSubscribers_1 = /* @__PURE__ */ new Set();
                    for (var _i = 0, stores_1 = stores; _i < stores_1.length; _i++) {
                      var storeName = stores_1[_i];
                      var tblCache = cache["idb://".concat(dbName, "/").concat(storeName)];
                      if (tblCache) {
                        var table = core.table(storeName);
                        var ops = tblCache.optimisticOps.filter(function(op) {
                          return op.trans === idbtrans;
                        });
                        if (idbtrans._explicit && wasCommitted && idbtrans.mutatedParts) {
                          for (var _a2 = 0, _b = Object.values(tblCache.queries.query); _a2 < _b.length; _a2++) {
                            var entries = _b[_a2];
                            for (var _c = 0, _d = entries.slice(); _c < _d.length; _c++) {
                              var entry = _d[_c];
                              if (obsSetsOverlap(entry.obsSet, idbtrans.mutatedParts)) {
                                delArrayItem(entries, entry);
                                entry.subscribers.forEach(function(requery) {
                                  return affectedSubscribers_1.add(requery);
                                });
                              }
                            }
                          }
                        } else if (ops.length > 0) {
                          tblCache.optimisticOps = tblCache.optimisticOps.filter(function(op) {
                            return op.trans !== idbtrans;
                          });
                          for (var _e = 0, _f = Object.values(tblCache.queries.query); _e < _f.length; _e++) {
                            var entries = _f[_e];
                            for (var _g = 0, _h = entries.slice(); _g < _h.length; _g++) {
                              var entry = _h[_g];
                              if (entry.res != null && idbtrans.mutatedParts) {
                                if (wasCommitted && !entry.dirty) {
                                  var freezeResults = Object.isFrozen(entry.res);
                                  var modRes = applyOptimisticOps(entry.res, entry.req, ops, table, entry, freezeResults);
                                  if (entry.dirty) {
                                    delArrayItem(entries, entry);
                                    entry.subscribers.forEach(function(requery) {
                                      return affectedSubscribers_1.add(requery);
                                    });
                                  } else if (modRes !== entry.res) {
                                    entry.res = modRes;
                                    entry.promise = DexiePromise.resolve({
                                      result: modRes
                                    });
                                  }
                                } else {
                                  if (entry.dirty) {
                                    delArrayItem(entries, entry);
                                  }
                                  entry.subscribers.forEach(function(requery) {
                                    return affectedSubscribers_1.add(requery);
                                  });
                                }
                              }
                            }
                          }
                        }
                      }
                    }
                    affectedSubscribers_1.forEach(function(requery) {
                      return requery();
                    });
                  }
                };
              };
              idbtrans.addEventListener("abort", endTransaction(false), {
                signal
              });
              idbtrans.addEventListener("error", endTransaction(false), {
                signal
              });
              idbtrans.addEventListener("complete", endTransaction(true), {
                signal
              });
            }
            return idbtrans;
          }, table: function(tableName) {
            var downTable = core.table(tableName);
            var primKey = downTable.schema.primaryKey;
            var tableMW = __assign(__assign({}, downTable), { mutate: function(req) {
              var trans = PSD.trans;
              if (primKey.outbound || trans.db._options.cache === "disabled" || trans.explicit || trans.idbtrans.mode !== "readwrite") {
                return downTable.mutate(req);
              }
              var tblCache = cache["idb://".concat(dbName, "/").concat(tableName)];
              if (!tblCache)
                return downTable.mutate(req);
              var promise = downTable.mutate(req);
              if ((req.type === "add" || req.type === "put") && (req.values.length >= 50 || getEffectiveKeys(primKey, req).some(function(key) {
                return key == null;
              }))) {
                promise.then(function(res) {
                  var reqWithResolvedKeys = __assign(__assign({}, req), { values: req.values.map(function(value, i) {
                    var _a2;
                    if (res.failures[i])
                      return value;
                    var valueWithKey = ((_a2 = primKey.keyPath) === null || _a2 === void 0 ? void 0 : _a2.includes(".")) ? deepClone(value) : __assign({}, value);
                    setByKeyPath(valueWithKey, primKey.keyPath, res.results[i]);
                    return valueWithKey;
                  }) });
                  var adjustedReq = adjustOptimisticFromFailures(tblCache, reqWithResolvedKeys, res);
                  tblCache.optimisticOps.push(adjustedReq);
                  queueMicrotask(function() {
                    return req.mutatedParts && signalSubscribersLazily(req.mutatedParts);
                  });
                });
              } else {
                tblCache.optimisticOps.push(req);
                req.mutatedParts && signalSubscribersLazily(req.mutatedParts);
                promise.then(function(res) {
                  if (res.numFailures > 0) {
                    delArrayItem(tblCache.optimisticOps, req);
                    var adjustedReq = adjustOptimisticFromFailures(tblCache, req, res);
                    if (adjustedReq) {
                      tblCache.optimisticOps.push(adjustedReq);
                    }
                    req.mutatedParts && signalSubscribersLazily(req.mutatedParts);
                  }
                });
                promise.catch(function() {
                  delArrayItem(tblCache.optimisticOps, req);
                  req.mutatedParts && signalSubscribersLazily(req.mutatedParts);
                });
              }
              return promise;
            }, query: function(req) {
              var _a2;
              if (!isCachableContext(PSD, downTable) || !isCachableRequest("query", req))
                return downTable.query(req);
              var freezeResults = ((_a2 = PSD.trans) === null || _a2 === void 0 ? void 0 : _a2.db._options.cache) === "immutable";
              var _b = PSD, requery = _b.requery, signal = _b.signal;
              var _c = findCompatibleQuery(dbName, tableName, "query", req), cacheEntry = _c[0], exactMatch = _c[1], tblCache = _c[2], container = _c[3];
              if (cacheEntry && exactMatch) {
                cacheEntry.obsSet = req.obsSet;
              } else {
                var promise = downTable.query(req).then(function(res) {
                  var result = res.result;
                  if (cacheEntry)
                    cacheEntry.res = result;
                  if (freezeResults) {
                    for (var i = 0, l = result.length; i < l; ++i) {
                      Object.freeze(result[i]);
                    }
                    Object.freeze(result);
                  }
                  return res;
                }).catch(function(error) {
                  if (container && cacheEntry)
                    delArrayItem(container, cacheEntry);
                  return Promise.reject(error);
                });
                cacheEntry = {
                  obsSet: req.obsSet,
                  promise,
                  subscribers: /* @__PURE__ */ new Set(),
                  type: "query",
                  req,
                  dirty: false
                };
                if (container) {
                  container.push(cacheEntry);
                } else {
                  container = [cacheEntry];
                  if (!tblCache) {
                    tblCache = cache["idb://".concat(dbName, "/").concat(tableName)] = {
                      queries: {
                        query: {},
                        count: {}
                      },
                      objs: /* @__PURE__ */ new Map(),
                      optimisticOps: [],
                      unsignaledParts: {}
                    };
                  }
                  tblCache.queries.query[req.query.index.name || ""] = container;
                }
              }
              subscribeToCacheEntry(cacheEntry, container, requery, signal);
              return cacheEntry.promise.then(function(res) {
                var result = applyOptimisticOps(res.result, req, tblCache === null || tblCache === void 0 ? void 0 : tblCache.optimisticOps, downTable, cacheEntry, freezeResults);
                return {
                  result: freezeResults ? result : deepClone(result)
                };
              });
            } });
            return tableMW;
          } });
          return coreMW;
        }
      };
      function vipify(target, vipDb) {
        return new Proxy(target, {
          get: function(target2, prop, receiver) {
            if (prop === "db")
              return vipDb;
            return Reflect.get(target2, prop, receiver);
          }
        });
      }
      var Dexie$1 = (function() {
        function Dexie3(name, options) {
          var _this = this;
          this._middlewares = {};
          this.verno = 0;
          var deps = Dexie3.dependencies;
          this._options = options = __assign({
            addons: Dexie3.addons,
            autoOpen: true,
            indexedDB: deps.indexedDB,
            IDBKeyRange: deps.IDBKeyRange,
            cache: "cloned",
            maxConnections: DEFAULT_MAX_CONNECTIONS
          }, options);
          this._deps = {
            indexedDB: options.indexedDB,
            IDBKeyRange: options.IDBKeyRange
          };
          var addons = options.addons;
          this._dbSchema = {};
          this._versions = [];
          this._storeNames = [];
          this._allTables = {};
          this.idbdb = null;
          this._novip = this;
          var state = {
            dbOpenError: null,
            isBeingOpened: false,
            onReadyBeingFired: null,
            openComplete: false,
            dbReadyResolve: nop,
            dbReadyPromise: null,
            cancelOpen: nop,
            openCanceller: null,
            autoSchema: true,
            PR1398_maxLoop: 3,
            autoOpen: options.autoOpen
          };
          state.dbReadyPromise = new DexiePromise(function(resolve) {
            state.dbReadyResolve = resolve;
          });
          state.openCanceller = new DexiePromise(function(_, reject) {
            state.cancelOpen = reject;
          });
          this._state = state;
          this.name = name;
          this.on = Events(this, "populate", "blocked", "versionchange", "close", {
            ready: [promisableChain, nop]
          });
          this.once = function(event, callback) {
            var fn = function() {
              var args = [];
              for (var _i = 0; _i < arguments.length; _i++) {
                args[_i] = arguments[_i];
              }
              _this.on(event).unsubscribe(fn);
              callback.apply(_this, args);
            };
            return _this.on(event, fn);
          };
          this.on.ready.subscribe = override(this.on.ready.subscribe, function(subscribe) {
            return function(subscriber, bSticky) {
              Dexie3.vip(function() {
                var state2 = _this._state;
                if (state2.openComplete) {
                  if (!state2.dbOpenError)
                    DexiePromise.resolve().then(subscriber);
                  if (bSticky)
                    subscribe(subscriber);
                } else if (state2.onReadyBeingFired) {
                  state2.onReadyBeingFired.push(subscriber);
                  if (bSticky)
                    subscribe(subscriber);
                } else {
                  subscribe(subscriber);
                  var db_1 = _this;
                  if (!bSticky)
                    subscribe(function unsubscribe() {
                      db_1.on.ready.unsubscribe(subscriber);
                      db_1.on.ready.unsubscribe(unsubscribe);
                    });
                }
              });
            };
          });
          this.Collection = createCollectionConstructor(this);
          this.Table = createTableConstructor(this);
          this.Transaction = createTransactionConstructor(this);
          this.Version = createVersionConstructor(this);
          this.WhereClause = createWhereClauseConstructor(this);
          this.on("versionchange", function(ev) {
            if (ev.newVersion > 0)
              console.warn("Another connection wants to upgrade database '".concat(_this.name, "'. Closing db now to resume the upgrade."));
            else
              console.warn("Another connection wants to delete database '".concat(_this.name, "'. Closing db now to resume the delete request."));
            _this.close({ disableAutoOpen: false });
          });
          this.on("blocked", function(ev) {
            if (!ev.newVersion || ev.newVersion < ev.oldVersion)
              console.warn("Dexie.delete('".concat(_this.name, "') was blocked"));
            else
              console.warn("Upgrade '".concat(_this.name, "' blocked by other connection holding version ").concat(ev.oldVersion / 10));
          });
          this._maxKey = getMaxKey(options.IDBKeyRange);
          this._createTransaction = function(mode, storeNames, dbschema, parentTransaction) {
            return new _this.Transaction(mode, storeNames, dbschema, _this._options.chromeTransactionDurability, parentTransaction);
          };
          this._fireOnBlocked = function(ev) {
            _this.on("blocked").fire(ev);
            connections.toArray().filter(function(c) {
              return c.name === _this.name && c !== _this && !c._state.vcFired;
            }).map(function(c) {
              return c.on("versionchange").fire(ev);
            });
          };
          this.use(cacheExistingValuesMiddleware);
          this.use(cacheMiddleware);
          this.use(observabilityMiddleware);
          this.use(virtualIndexMiddleware);
          this.use(hooksMiddleware);
          var vipDB = new Proxy(this, {
            get: function(_, prop, receiver) {
              if (prop === "_vip")
                return true;
              if (prop === "table")
                return function(tableName) {
                  return vipify(_this.table(tableName), vipDB);
                };
              var rv = Reflect.get(_, prop, receiver);
              if (rv instanceof Table)
                return vipify(rv, vipDB);
              if (prop === "tables")
                return rv.map(function(t) {
                  return vipify(t, vipDB);
                });
              if (prop === "_createTransaction")
                return function() {
                  var tx = rv.apply(this, arguments);
                  return vipify(tx, vipDB);
                };
              return rv;
            }
          });
          this.vip = vipDB;
          addons.forEach(function(addon) {
            return addon(_this);
          });
        }
        Dexie3.prototype.version = function(versionNumber) {
          if (isNaN(versionNumber) || versionNumber < 0.1)
            throw new exceptions.Type("Given version is not a positive number");
          versionNumber = Math.round(versionNumber * 10) / 10;
          if (this.idbdb || this._state.isBeingOpened)
            throw new exceptions.Schema("Cannot add version when database is open");
          this.verno = Math.max(this.verno, versionNumber);
          var versions = this._versions;
          var versionInstance = versions.filter(function(v) {
            return v._cfg.version === versionNumber;
          })[0];
          if (versionInstance)
            return versionInstance;
          versionInstance = new this.Version(versionNumber);
          versions.push(versionInstance);
          versions.sort(lowerVersionFirst);
          versionInstance.stores({});
          this._state.autoSchema = false;
          return versionInstance;
        };
        Dexie3.prototype._whenReady = function(fn) {
          var _this = this;
          return this.idbdb && (this._state.openComplete || PSD.letThrough || this._vip) ? fn() : new DexiePromise(function(resolve, reject) {
            if (_this._state.openComplete) {
              return reject(new exceptions.DatabaseClosed(_this._state.dbOpenError));
            }
            if (!_this._state.isBeingOpened) {
              if (!_this._state.autoOpen) {
                reject(new exceptions.DatabaseClosed());
                return;
              }
              _this.open().catch(nop);
            }
            _this._state.dbReadyPromise.then(resolve, reject);
          }).then(fn);
        };
        Dexie3.prototype.use = function(_a2) {
          var stack = _a2.stack, create = _a2.create, level = _a2.level, name = _a2.name;
          if (name)
            this.unuse({ stack, name });
          var middlewares = this._middlewares[stack] || (this._middlewares[stack] = []);
          middlewares.push({
            stack,
            create,
            level: level == null ? 10 : level,
            name
          });
          middlewares.sort(function(a, b) {
            return a.level - b.level;
          });
          return this;
        };
        Dexie3.prototype.unuse = function(_a2) {
          var stack = _a2.stack, name = _a2.name, create = _a2.create;
          if (stack && this._middlewares[stack]) {
            this._middlewares[stack] = this._middlewares[stack].filter(function(mw) {
              return create ? mw.create !== create : name ? mw.name !== name : false;
            });
          }
          return this;
        };
        Dexie3.prototype.open = function() {
          var _this = this;
          return usePSD(
            globalPSD,
            function() {
              return dexieOpen(_this);
            }
          );
        };
        Dexie3.prototype._close = function() {
          this.on.close.fire(new CustomEvent("close"));
          var state = this._state;
          connections.remove(this);
          if (this.idbdb) {
            try {
              this.idbdb.close();
            } catch (e) {
            }
            this.idbdb = null;
          }
          if (!state.isBeingOpened) {
            state.dbReadyPromise = new DexiePromise(function(resolve) {
              state.dbReadyResolve = resolve;
            });
            state.openCanceller = new DexiePromise(function(_, reject) {
              state.cancelOpen = reject;
            });
          }
        };
        Dexie3.prototype.close = function(_a2) {
          var _b = _a2 === void 0 ? { disableAutoOpen: true } : _a2, disableAutoOpen = _b.disableAutoOpen;
          var state = this._state;
          if (disableAutoOpen) {
            if (state.isBeingOpened) {
              state.cancelOpen(new exceptions.DatabaseClosed());
            }
            this._close();
            state.autoOpen = false;
            state.dbOpenError = new exceptions.DatabaseClosed();
          } else {
            this._close();
            state.autoOpen = this._options.autoOpen || state.isBeingOpened;
            state.openComplete = false;
            state.dbOpenError = null;
          }
        };
        Dexie3.prototype.delete = function(closeOptions) {
          var _this = this;
          if (closeOptions === void 0) {
            closeOptions = { disableAutoOpen: true };
          }
          var hasInvalidArguments = arguments.length > 0 && typeof arguments[0] !== "object";
          var state = this._state;
          return new DexiePromise(function(resolve, reject) {
            var doDelete = function() {
              _this.close(closeOptions);
              var req = _this._deps.indexedDB.deleteDatabase(_this.name);
              req.onsuccess = wrap(function() {
                _onDatabaseDeleted(_this._deps, _this.name);
                resolve();
              });
              req.onerror = eventRejectHandler(reject);
              req.onblocked = _this._fireOnBlocked;
            };
            if (hasInvalidArguments)
              throw new exceptions.InvalidArgument("Invalid closeOptions argument to db.delete()");
            if (state.isBeingOpened) {
              state.dbReadyPromise.then(doDelete);
            } else {
              doDelete();
            }
          });
        };
        Dexie3.prototype.backendDB = function() {
          return this.idbdb;
        };
        Dexie3.prototype.isOpen = function() {
          return this.idbdb !== null;
        };
        Dexie3.prototype.hasBeenClosed = function() {
          var dbOpenError = this._state.dbOpenError;
          return dbOpenError && dbOpenError.name === "DatabaseClosed";
        };
        Dexie3.prototype.hasFailed = function() {
          return this._state.dbOpenError !== null;
        };
        Dexie3.prototype.dynamicallyOpened = function() {
          return this._state.autoSchema;
        };
        Object.defineProperty(Dexie3.prototype, "tables", {
          get: function() {
            var _this = this;
            return keys(this._allTables).map(function(name) {
              return _this._allTables[name];
            });
          },
          enumerable: false,
          configurable: true
        });
        Dexie3.prototype.transaction = function() {
          var args = extractTransactionArgs.apply(this, arguments);
          return this._transaction.apply(this, args);
        };
        Dexie3.prototype._transaction = function(mode, tables, scopeFunc) {
          var _this = this;
          var parentTransaction = PSD.trans;
          if (!parentTransaction || parentTransaction.db !== this || mode.indexOf("!") !== -1)
            parentTransaction = null;
          var onlyIfCompatible = mode.indexOf("?") !== -1;
          mode = mode.replace("!", "").replace("?", "");
          var idbMode, storeNames;
          try {
            storeNames = tables.map(function(table) {
              var storeName = table instanceof _this.Table ? table.name : table;
              if (typeof storeName !== "string")
                throw new TypeError("Invalid table argument to Dexie.transaction(). Only Table or String are allowed");
              return storeName;
            });
            if (mode == "r" || mode === READONLY)
              idbMode = READONLY;
            else if (mode == "rw" || mode == READWRITE)
              idbMode = READWRITE;
            else
              throw new exceptions.InvalidArgument("Invalid transaction mode: " + mode);
            if (parentTransaction) {
              if (parentTransaction.mode === READONLY && idbMode === READWRITE) {
                if (onlyIfCompatible) {
                  parentTransaction = null;
                } else
                  throw new exceptions.SubTransaction("Cannot enter a sub-transaction with READWRITE mode when parent transaction is READONLY");
              }
              if (parentTransaction) {
                storeNames.forEach(function(storeName) {
                  if (parentTransaction && parentTransaction.storeNames.indexOf(storeName) === -1) {
                    if (onlyIfCompatible) {
                      parentTransaction = null;
                    } else
                      throw new exceptions.SubTransaction("Table " + storeName + " not included in parent transaction.");
                  }
                });
              }
              if (onlyIfCompatible && parentTransaction && !parentTransaction.active) {
                parentTransaction = null;
              }
            }
          } catch (e) {
            return parentTransaction ? parentTransaction._promise(null, function(_, reject) {
              reject(e);
            }) : rejection(e);
          }
          var enterTransaction = enterTransactionScope.bind(null, this, idbMode, storeNames, parentTransaction, scopeFunc);
          return parentTransaction ? parentTransaction._promise(idbMode, enterTransaction, "lock") : PSD.trans ? usePSD(PSD.transless, function() {
            return _this._whenReady(enterTransaction);
          }) : this._whenReady(enterTransaction);
        };
        Dexie3.prototype.table = function(tableName) {
          if (!hasOwn(this._allTables, tableName)) {
            throw new exceptions.InvalidTable("Table ".concat(tableName, " does not exist"));
          }
          return this._allTables[tableName];
        };
        return Dexie3;
      })();
      var symbolObservable = typeof Symbol !== "undefined" && "observable" in Symbol ? Symbol.observable : "@@observable";
      var Observable = (function() {
        function Observable2(subscribe) {
          this._subscribe = subscribe;
        }
        Observable2.prototype.subscribe = function(x, error, complete) {
          return this._subscribe(!x || typeof x === "function" ? { next: x, error, complete } : x);
        };
        Observable2.prototype[symbolObservable] = function() {
          return this;
        };
        return Observable2;
      })();
      var domDeps;
      try {
        domDeps = {
          indexedDB: _global.indexedDB || _global.mozIndexedDB || _global.webkitIndexedDB || _global.msIndexedDB,
          IDBKeyRange: _global.IDBKeyRange || _global.webkitIDBKeyRange
        };
      } catch (e) {
        domDeps = { indexedDB: null, IDBKeyRange: null };
      }
      function liveQuery2(querier) {
        var hasValue = false;
        var currentValue;
        var observable = new Observable(function(observer) {
          var scopeFuncIsAsync = isAsyncFunction(querier);
          function execute(ctx) {
            var wasRootExec = beginMicroTickScope();
            try {
              if (scopeFuncIsAsync) {
                incrementExpectedAwaits();
              }
              var rv = newScope(querier, ctx);
              if (scopeFuncIsAsync) {
                rv = rv.finally(decrementExpectedAwaits);
              }
              return rv;
            } finally {
              wasRootExec && endMicroTickScope();
            }
          }
          var closed = false;
          var abortController;
          var accumMuts = {};
          var currentObs = {};
          var subscription = {
            get closed() {
              return closed;
            },
            unsubscribe: function() {
              if (closed)
                return;
              closed = true;
              if (abortController)
                abortController.abort();
              if (startedListening)
                globalEvents.storagemutated.unsubscribe(mutationListener);
            }
          };
          observer.start && observer.start(subscription);
          var startedListening = false;
          var doQuery = function() {
            return execInGlobalContext(_doQuery);
          };
          function shouldNotify() {
            return obsSetsOverlap(currentObs, accumMuts);
          }
          var mutationListener = function(parts) {
            extendObservabilitySet(accumMuts, parts);
            if (shouldNotify()) {
              doQuery();
            }
          };
          var _doQuery = function() {
            if (closed || !domDeps.indexedDB) {
              return;
            }
            accumMuts = {};
            var subscr = {};
            if (abortController)
              abortController.abort();
            abortController = new AbortController();
            var ctx = {
              subscr,
              signal: abortController.signal,
              requery: doQuery,
              querier,
              trans: null
            };
            var ret = execute(ctx);
            if (!startedListening) {
              globalEvents.storagemutated.subscribe(mutationListener);
              startedListening = true;
            }
            Promise.resolve(ret).then(function(result) {
              hasValue = true;
              currentValue = result;
              if (closed || ctx.signal.aborted) {
                return;
              }
              if (shouldNotify()) {
                doQuery();
              } else {
                currentObs = subscr;
                if (shouldNotify()) {
                  doQuery();
                } else {
                  accumMuts = {};
                  execInGlobalContext(function() {
                    return !closed && observer.next && observer.next(result);
                  });
                }
              }
            }, function(err) {
              hasValue = false;
              if (!["DatabaseClosedError", "AbortError"].includes(err === null || err === void 0 ? void 0 : err.name)) {
                if (!closed)
                  execInGlobalContext(function() {
                    if (closed)
                      return;
                    observer.error && observer.error(err);
                  });
              }
            });
          };
          setTimeout(doQuery, 0);
          return subscription;
        });
        observable.hasValue = function() {
          return hasValue;
        };
        observable.getValue = function() {
          return currentValue;
        };
        return observable;
      }
      var Dexie2 = Dexie$1;
      props(Dexie2, __assign(__assign({}, fullNameExceptions), {
        delete: function(databaseName) {
          var db = new Dexie2(databaseName, { addons: [] });
          return db.delete();
        },
        exists: function(name) {
          return new Dexie2(name, { addons: [] }).open().then(function(db) {
            db.close();
            return true;
          }).catch("NoSuchDatabaseError", function() {
            return false;
          });
        },
        getDatabaseNames: function(cb) {
          try {
            return getDatabaseNames(Dexie2.dependencies).then(cb);
          } catch (_a2) {
            return rejection(new exceptions.MissingAPI());
          }
        },
        defineClass: function() {
          function Class(content) {
            extend(this, content);
          }
          return Class;
        },
        ignoreTransaction: function(scopeFunc) {
          return PSD.trans ? usePSD(PSD.transless || globalPSD, scopeFunc) : scopeFunc();
        },
        vip,
        async: function(generatorFn) {
          return function() {
            try {
              var rv = awaitIterator(generatorFn.apply(this, arguments));
              if (!rv || typeof rv.then !== "function")
                return DexiePromise.resolve(rv);
              return rv;
            } catch (e) {
              return rejection(e);
            }
          };
        },
        spawn: function(generatorFn, args, thiz) {
          try {
            var rv = awaitIterator(generatorFn.apply(thiz, args || []));
            if (!rv || typeof rv.then !== "function")
              return DexiePromise.resolve(rv);
            return rv;
          } catch (e) {
            return rejection(e);
          }
        },
        currentTransaction: {
          get: function() {
            return PSD.trans || null;
          }
        },
        waitFor: function(promiseOrFunction, optionalTimeout) {
          var promise = DexiePromise.resolve(typeof promiseOrFunction === "function" ? Dexie2.ignoreTransaction(promiseOrFunction) : promiseOrFunction).timeout(optionalTimeout || 6e4);
          return PSD.trans ? PSD.trans.waitFor(promise) : promise;
        },
        Promise: DexiePromise,
        debug: {
          get: function() {
            return debug;
          },
          set: function(value) {
            setDebug(value);
          }
        },
        derive,
        extend,
        props,
        override,
        Events,
        on: globalEvents,
        liveQuery: liveQuery2,
        extendObservabilitySet,
        getByKeyPath,
        setByKeyPath,
        delByKeyPath,
        shallowClone,
        deepClone,
        getObjectDiff,
        cmp: cmp2,
        asap: asap$1,
        minKey,
        addons: [],
        connections: {
          get: connections.toArray
        },
        errnames,
        dependencies: domDeps,
        cache,
        semVer: DEXIE_VERSION,
        version: DEXIE_VERSION.split(".").map(function(n) {
          return parseInt(n);
        }).reduce(function(p, c, i) {
          return p + c / Math.pow(10, i * 2);
        })
      }));
      Dexie2.maxKey = getMaxKey(Dexie2.dependencies.IDBKeyRange);
      if (typeof dispatchEvent !== "undefined" && typeof addEventListener !== "undefined") {
        globalEvents(DEXIE_STORAGE_MUTATED_EVENT_NAME, function(updatedParts) {
          if (!propagatingLocally) {
            var event_1;
            event_1 = new CustomEvent(STORAGE_MUTATED_DOM_EVENT_NAME, {
              detail: updatedParts
            });
            propagatingLocally = true;
            dispatchEvent(event_1);
            propagatingLocally = false;
          }
        });
        addEventListener(STORAGE_MUTATED_DOM_EVENT_NAME, function(_a2) {
          var detail = _a2.detail;
          if (!propagatingLocally) {
            propagateLocally(detail);
          }
        });
      }
      function propagateLocally(updateParts) {
        var wasMe = propagatingLocally;
        try {
          propagatingLocally = true;
          globalEvents.storagemutated.fire(updateParts);
          signalSubscribersNow(updateParts, true);
        } finally {
          propagatingLocally = wasMe;
        }
      }
      var propagatingLocally = false;
      var bc;
      var createBC = function() {
      };
      if (typeof BroadcastChannel !== "undefined") {
        createBC = function() {
          bc = new BroadcastChannel(STORAGE_MUTATED_DOM_EVENT_NAME);
          bc.onmessage = function(ev) {
            return ev.data && propagateLocally(ev.data);
          };
        };
        createBC();
        if (typeof bc.unref === "function") {
          bc.unref();
        }
        globalEvents(DEXIE_STORAGE_MUTATED_EVENT_NAME, function(changedParts) {
          if (!propagatingLocally) {
            bc.postMessage(changedParts);
          }
        });
      }
      if (typeof addEventListener !== "undefined") {
        addEventListener("pagehide", function(event) {
          if (!Dexie$1.disableBfCache && event.persisted) {
            if (debug)
              console.debug("Dexie: handling persisted pagehide");
            bc === null || bc === void 0 ? void 0 : bc.close();
            for (var _i = 0, _a2 = connections.toArray(); _i < _a2.length; _i++) {
              var db = _a2[_i];
              db.close({ disableAutoOpen: false });
            }
          }
        });
        addEventListener("pageshow", function(event) {
          if (!Dexie$1.disableBfCache && event.persisted) {
            if (debug)
              console.debug("Dexie: handling persisted pageshow");
            createBC();
            propagateLocally({ all: new RangeSet2(-Infinity, [[]]) });
          }
        });
      }
      function add2(value) {
        return new PropModification2({ add: value });
      }
      function remove2(value) {
        return new PropModification2({ remove: value });
      }
      function replacePrefix2(a, b) {
        return new PropModification2({ replacePrefix: [a, b] });
      }
      DexiePromise.rejectionMapper = mapError;
      setDebug(debug);
      var namedExports = /* @__PURE__ */ Object.freeze({
        __proto__: null,
        DEFAULT_MAX_CONNECTIONS,
        Dexie: Dexie$1,
        Entity: Entity2,
        PropModification: PropModification2,
        RangeSet: RangeSet2,
        add: add2,
        cmp: cmp2,
        default: Dexie$1,
        liveQuery: liveQuery2,
        mergeRanges: mergeRanges2,
        rangesOverlap: rangesOverlap2,
        remove: remove2,
        replacePrefix: replacePrefix2
      });
      __assign(Dexie$1, namedExports, { default: Dexie$1 });
      return Dexie$1;
    }));
  }
});

// node_modules/dexie/import-wrapper.mjs
var import_dexie = __toESM(require_dexie(), 1);
var DexieSymbol = /* @__PURE__ */ Symbol.for("Dexie");
var Dexie = globalThis[DexieSymbol] || (globalThis[DexieSymbol] = import_dexie.default);
if (import_dexie.default.semVer !== Dexie.semVer) {
  throw new Error(`Two different versions of Dexie loaded in the same app: ${import_dexie.default.semVer} and ${Dexie.semVer}`);
}
var {
  liveQuery,
  mergeRanges,
  rangesOverlap,
  RangeSet,
  cmp,
  Entity,
  PropModification,
  replacePrefix,
  add,
  remove,
  DexieYProvider
} = Dexie;
var import_wrapper_default = Dexie;

// background-src/storage/database.js
var NodeCanvasDatabase = class extends Dexie {
  projects;
  assets;
  runs;
  libraryItems;
  settings;
  constructor(name = "gpt-node-canvas") {
    super(name);
    this.version(1).stores({
      projects: "id, updatedAt, name",
      assets: "id, createdAt",
      runs: "id, [projectId+taskId], startedAt"
    });
    this.version(2).stores({
      projects: "id, updatedAt, name",
      assets: "id, createdAt",
      runs: "id, [projectId+taskId], startedAt",
      libraryItems: "id, updatedAt, name, sourceKey",
      settings: "key"
    });
  }
};
var database = new NodeCanvasDatabase();

// background-src/storage/projectRepository.js
function newId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}
var ProjectRepository = class {
  constructor(database2) {
    this.database = database2;
  }
  async createProject(name) {
    const now = Date.now();
    const project = {
      id: newId("project"),
      name: name.trim() || "\u672A\u547D\u540D\u753B\u5E03",
      graph: { nodes: [], edges: [] },
      createdAt: now,
      updatedAt: now
    };
    await this.database.projects.add(project);
    return structuredClone(project);
  }
  async listProjects() {
    return this.database.projects.orderBy("updatedAt").reverse().toArray();
  }
  async loadProject(id) {
    return this.database.projects.get(id);
  }
  async saveProject(project) {
    await this.database.projects.put({ ...structuredClone(project), updatedAt: project.updatedAt });
  }
  async mutateProject(projectId, update) {
    return this.database.transaction("rw", this.database.projects, this.database.assets, async () => {
      const current = await this.database.projects.get(projectId);
      if (!current) throw new Error("\u627E\u4E0D\u5230\u753B\u5E03\u9879\u76EE");
      const updated = { ...await update(structuredClone(current)), updatedAt: Date.now() };
      await this.database.projects.put(structuredClone(updated));
      return structuredClone(updated);
    });
  }
  async renameProject(projectId, name) {
    return this.mutateProject(projectId, (project) => ({
      ...project,
      name: name.trim() || project.name
    }));
  }
  async deleteProject(projectId) {
    await this.database.transaction(
      "rw",
      this.database.projects,
      this.database.assets,
      this.database.runs,
      async () => {
        const project = await this.database.projects.get(projectId);
        if (!project) return;
        const assetIds = [...new Set(project.graph.nodes.flatMap((node) => node.kind === "image" || node.kind === "result" || node.kind === "file" ? [node.assetId] : []))];
        await this.database.projects.delete(projectId);
        await this.database.runs.where("projectId").equals(projectId).delete();
        await this.database.assets.bulkDelete(assetIds);
      }
    );
  }
  async saveAsset(blob) {
    const id = newId("asset");
    await this.database.assets.add({ id, blob, createdAt: Date.now() });
    return id;
  }
  async loadAsset(id) {
    return (await this.database.assets.get(id))?.blob;
  }
  async deleteLocalTask(projectId, taskId) {
    return this.database.transaction("rw", this.database.projects, this.database.runs, async () => {
      const project = await this.database.projects.get(projectId);
      if (!project) throw new Error("\u627E\u4E0D\u5230\u753B\u5E03\u9879\u76EE");
      const task = project.graph.nodes.find((node) => node.id === taskId);
      if (!task || task.kind !== "task") throw new Error("\u627E\u4E0D\u5230\u4EFB\u52A1\u8282\u70B9");
      project.graph = {
        nodes: project.graph.nodes.filter((node) => node.id !== taskId),
        edges: project.graph.edges.filter(
          (edge) => edge.source !== taskId && edge.target !== taskId
        )
      };
      project.updatedAt = Date.now();
      await this.database.projects.put(project);
      await this.database.runs.where("[projectId+taskId]").equals([projectId, taskId]).delete();
      return {
        conversationUrl: task.conversationUrl,
        onlineConversationDeleted: false
      };
    });
  }
};
var projectRepository = new ProjectRepository(database);

// background-src/shared/chatopensMirror.js
// v0.3.32：仅保留 ChatOpens 镜像平台。4 个镜像网址功能等价，可按可用性切换。
var CHATOPENS_MIRRORS = [
  { id: "com", label: "ChatOpens · com", note: "www.chatopens.com", root: "https://www.chatopens.com/" },
  { id: "ai", label: "ChatOpens · ai", note: "www.chatopens.ai", root: "https://www.chatopens.ai/" },
  { id: "net", label: "ChatOpens · net", note: "www.chatopens.net", root: "https://www.chatopens.net/" },
  { id: "vip", label: "ChatOpens · vip", note: "www.chatopens.vip", root: "https://www.chatopens.vip/" }
];
var DEFAULT_MIRROR_ID = "ai";
var CHATOPENS_MIRROR_ROOTS = CHATOPENS_MIRRORS.reduce(function (acc, m) {
  acc[m.id] = m.root;
  return acc;
}, {});
var MIRROR_HOST_SUFFIXES = [".chatopens.com", ".chatopens.ai", ".chatopens.net", ".chatopens.vip"];
function isChatOpensHostname(hostname) {
  var h = String(hostname || "").toLowerCase();
  if (!h) return false;
  return MIRROR_HOST_SUFFIXES.some(function (suffix) {
    return h === suffix.slice(1) || h.endsWith(suffix);
  });
}
function mirrorIdForUrl(url) {
  try {
    var h = String(new URL(url).hostname || "").toLowerCase().replace(/^www\./, "");
    if (h === "chatopens.com" || h.endsWith(".chatopens.com")) return "com";
    if (h === "chatopens.ai" || h.endsWith(".chatopens.ai")) return "ai";
    if (h === "chatopens.net" || h.endsWith(".chatopens.net")) return "net";
    if (h === "chatopens.vip" || h.endsWith(".chatopens.vip")) return "vip";
  } catch (e) {
  }
  return void 0;
}
function providerIdForUrl(url) {
  return globalThis.__jsbAiProviderPolicy?.providerIdForUrl(url);
}
function isGeminiLoginUrl(url) {
  try {
    const parsed = new URL(url);
    const authority = String(url).match(/^https:\/\/([^/?#]*)/i)?.[1];
    return parsed.protocol === "https:" && parsed.hostname.toLowerCase() === "accounts.google.com"
      && !parsed.username && !parsed.password && !parsed.port && authority && !authority.includes(":");
  } catch {
    return false;
  }
}
function defaultMirrorRoot() {
  return CHATOPENS_MIRROR_ROOTS[DEFAULT_MIRROR_ID];
}
function safeChatOpensUrl(url) {
  return providerIdForUrl(url) ? url : defaultMirrorRoot();
}
function safeAiProviderUrl(url) {
  return providerIdForUrl(url) ? url : defaultMirrorRoot();
}
function comparableChatOpensUrl(url) {
  var parsed = new URL(safeChatOpensUrl(url));
  var pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  return parsed.origin + pathname;
}
function isMirrorRootUrl(url) {
  if (providerIdForUrl(url) !== "chatopens") return false;
  var parsed = new URL(safeAiProviderUrl(url));
  return (parsed.pathname.replace(/\/+$/, "") || "/") === "/";
}
function isProviderRootUrl(url) {
  const provider = providerIdForUrl(url);
  if (!provider) return false;
  if (provider === "chatopens") return isMirrorRootUrl(url);
  const parsed = new URL(url);
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  return provider === "gemini" ? pathname === "/app" : pathname === "/";
}
function sameAiProvider(actualUrl, expectedUrl) {
  var actual = providerIdForUrl(actualUrl);
  var expected = providerIdForUrl(expectedUrl);
  return Boolean(actual && expected && actual === expected);
}
function expectedChatOpensConversationMatches(actualUrl, expectedUrl) {
  return providerIdForUrl(actualUrl) === "chatopens"
    && providerIdForUrl(expectedUrl) === "chatopens"
    && (globalThis.__jsbChatOpensPolicy?.matchesConversation(actualUrl, expectedUrl) ?? false);
}
function expectedAiConversationMatches(actualUrl, expectedUrl) {
  const provider = providerIdForUrl(expectedUrl);
  if (!provider || !sameAiProvider(actualUrl, expectedUrl)) return false;
  return provider === "chatopens"
    ? expectedChatOpensConversationMatches(actualUrl, expectedUrl)
    : globalThis.__jsbAiProviderPolicy?.matchesConversation(actualUrl, expectedUrl) === true;
}
function mirrorSearchPattern() {
  return MIRROR_HOST_SUFFIXES.reduce(function (acc, suffix) {
    var bare = suffix.slice(1);
    acc.push("https://" + bare + "/*", "https://*" + suffix + "/*");
    return acc;
  }, []);
}
function aiProviderSearchPatterns() {
  return [
    ...mirrorSearchPattern(),
    "https://gemini.google.com/*",
    "https://chatgpt.com/*",
    "https://*.chatgpt.com/*"
  ];
}
/** 新建会话时的镜像顺序：首选镜像排头，其余依次作为回退备选 */
function mirrorFallbackOrder(preferredMirrorId) {
  var order = CHATOPENS_MIRRORS.map(function (m) {
    return m.id;
  });
  var idx = order.indexOf(preferredMirrorId);
  if (idx > 0) return [order[idx]].concat(order.slice(0, idx), order.slice(idx + 1));
  return order;
}
async function readPreferredMirrorId() {
  try {
    var stored = await chrome.storage.local.get("preferredMirror");
    return CHATOPENS_MIRROR_ROOTS[stored.preferredMirror] ? stored.preferredMirror : DEFAULT_MIRROR_ID;
  } catch (e) {
    return DEFAULT_MIRROR_ID;
  }
}
async function preferredMirrorRoot() {
  return CHATOPENS_MIRROR_ROOTS[await readPreferredMirrorId()] ?? defaultMirrorRoot();
}
async function preferredAiProviderRoot(preferredProvider) {
  let provider = preferredProvider;
  if (!provider) {
    try {
      provider = (await chrome.storage.local.get("preferredAiProvider")).preferredAiProvider;
    } catch {
      provider = "chatopens";
    }
  }
  if (provider === "chatopens" || provider === "chatopensWork") return preferredMirrorRoot();
  return globalThis.__jsbAiProviderPolicy?.rootForProvider(provider) ?? preferredMirrorRoot();
}

// background-src/background/tabRegistry.js
var ConversationUnavailableError = class extends Error {
  constructor() {
    super("\u4FDD\u5B58\u7684 ChatOpens \u5BF9\u8BDD\u5DF2\u5931\u6548\uFF0C\u6216\u6807\u7B7E\u9875\u5DF2\u5207\u6362\u5230\u5176\u4ED6\u5BF9\u8BDD");
    this.name = "ConversationUnavailableError";
  }
};
var TabRegistry = class {
  constructor(tabs, grouping, isTaskRunning = () => false) {
    this.tabs = tabs;
    this.grouping = grouping;
    this.isTaskRunning = isTaskRunning;
  }
  taskTabs = /* @__PURE__ */ new Map();
  async groupTab(tabId) {
    try {
      await this.grouping?.group(tabId);
    } catch {
    }
  }
  matchesTargetSite(tab, targetSiteId) {
    if (targetSiteId === "geminiMirror") return isGeminiMirrorConversationTab(tab);
    if (targetSiteId === "chatopens") {
      return tab.siteId === "chatopens" && !isGeminiMirrorConversationTab(tab);
    }
    if (targetSiteId === "chatopensWork") {
      const title = String(tab?.title || "");
      return providerIdForUrl(tab?.url) === "chatopens"
        && !isGeminiMirrorConversationTab(tab)
        && !(/gemini/i.test(title) && !/镜像/.test(title));
    }
    return targetSiteId ? tab.siteId === targetSiteId : tab.siteId !== "geminiMirror";
  }
  matchesTargetConversation(tab, expectedUrl, targetSiteId) {
    if (targetSiteId === "geminiMirror") {
      return isGeminiMirrorConversationTab(tab) && isGeminiMirrorConversationUrl(expectedUrl);
    }
    return expectedAiConversationMatches(tab.url, expectedUrl);
  }
  isTabClaimed(tabId, taskId, targetSiteId) {
    return [...this.taskTabs.entries()].some(([ownerTaskId, entry]) => {
      if (ownerTaskId === taskId || entry.tabId !== tabId) return false;
      return targetSiteId === "geminiMirror" ? this.isTaskRunning(ownerTaskId) : true;
    });
  }
  map(taskId, tabId, conversationUrl) {
    this.taskTabs.set(taskId, { tabId, conversationUrl: safeAiProviderUrl(conversationUrl) });
  }
  async restoreProject(tasks) {
    for (const task of tasks) {
      this.taskTabs.set(task.taskId, { conversationUrl: task.conversationUrl });
    }
  }
  async ensure(taskId, conversationUrl, targetSiteId, allowChatOpensEntry = false) {
    const mapped = this.taskTabs.get(taskId);
    const expectedUrl = safeAiProviderUrl(conversationUrl ?? mapped?.conversationUrl);
    if (mapped?.tabId !== void 0) {
      try {
        const tab2 = await this.tabs.get(mapped.tabId);
        const siteMatches = this.matchesTargetSite(tab2, targetSiteId);
        const claimedByAnotherTask = tab2.id !== void 0 && this.isTabClaimed(tab2.id, taskId, targetSiteId);
        if (tab2.id !== void 0 && siteMatches && !claimedByAnotherTask
          && (this.matchesTargetConversation(tab2, expectedUrl, targetSiteId)
            || (allowChatOpensEntry && chatOpensNodeListMatchesRoot(tab2.url, expectedUrl)))) {
          await this.groupTab(tab2.id);
          return { tabId: tab2.id, conversationUrl: tab2.url ?? mapped.conversationUrl };
        }
        if (tab2.id !== void 0) {
          if (!siteMatches || claimedByAnotherTask) {
            this.taskTabs.set(taskId, { conversationUrl: expectedUrl, siteId: targetSiteId });
          } else {
            const actualProvider = providerIdForUrl(tab2.url);
            const expectedProvider = providerIdForUrl(expectedUrl);
            if (actualProvider && expectedProvider && actualProvider !== expectedProvider) {
              this.taskTabs.set(taskId, { conversationUrl: expectedUrl, siteId: targetSiteId });
            } else {
              throw new ConversationUnavailableError();
            }
          }
        }
      } catch (error) {
        if (error instanceof ConversationUnavailableError) throw error;
        this.taskTabs.set(taskId, { conversationUrl: mapped.conversationUrl });
      }
    }
    if (this.tabs.query && !isProviderRootUrl(expectedUrl)) {
      try {
        const candidates = await this.tabs.query({ url: aiProviderSearchPatterns() });
        const geminiMirrorSession = targetSiteId === "geminiMirror" ? candidates.find(
          (candidate) => candidate.id !== void 0
            && this.matchesTargetSite(candidate, targetSiteId)
            && this.matchesTargetConversation(candidate, expectedUrl, targetSiteId)
        ) : null;
        const existing = candidates.find(
          (candidate) => candidate.id !== void 0 && !this.isTabClaimed(candidate.id, taskId, targetSiteId)
            && this.matchesTargetSite(candidate, targetSiteId)
            && this.matchesTargetConversation(candidate, expectedUrl, targetSiteId)
        );
        if (existing?.id !== void 0) {
          this.taskTabs.set(taskId, { tabId: existing.id, conversationUrl: existing.url ?? expectedUrl, siteId: targetSiteId });
          await this.groupTab(existing.id);
          return { tabId: existing.id, conversationUrl: existing.url ?? expectedUrl };
        }
        if (geminiMirrorSession) {
          const created = await this.tabs.create({
            url: geminiMirrorSession.url ?? expectedUrl,
            active: false,
            siteId: "geminiMirror"
          });
          if (created.id !== void 0) {
            this.taskTabs.set(taskId, { tabId: created.id, conversationUrl: created.url ?? expectedUrl, siteId: "geminiMirror" });
            await this.groupTab(created.id);
            jsbDiagWrite("bg", "Gemini 镜像会话已被其他任务占用，为当前任务打开独立页面", {
              sourceTabId: geminiMirrorSession.id,
              tabId: created.id
            });
            return { tabId: created.id, conversationUrl: created.url ?? expectedUrl };
          }
        }
      } catch {
      }
    }
    if (targetSiteId === "geminiMirror") {
      const savedSession = await getSavedGeminiMirrorSession().catch(() => null);
      if (savedSession) {
        const created = await this.tabs.create({
          url: savedSession.url,
          active: false,
          siteId: "geminiMirror"
        });
        if (created.id !== void 0) {
          this.taskTabs.set(taskId, { tabId: created.id, conversationUrl: created.url ?? savedSession.url, siteId: "geminiMirror" });
          await this.groupTab(created.id);
          return { tabId: created.id, conversationUrl: created.url ?? savedSession.url };
        }
      }
      throw new Error("Gemini 镜像会话已关闭或切换，请重新打开 Gemini 镜像并选车后重试");
    }
    if (providerIdForUrl(expectedUrl) === "chatopens" && isMirrorRootUrl(expectedUrl)) {
      const order = mirrorFallbackOrder(mirrorIdForUrl(expectedUrl) ?? await readPreferredMirrorId());
      let lastError = void 0;
      for (const mirrorId of order) {
        const root = CHATOPENS_MIRROR_ROOTS[mirrorId];
        try {
          const created = await this.tabs.create({ url: root, active: false });
          if (created.id === void 0) continue;
          this.taskTabs.set(taskId, { tabId: created.id, conversationUrl: created.url ?? root, siteId: targetSiteId });
          await this.groupTab(created.id);
          if (mirrorId !== mirrorIdForUrl(expectedUrl)) {
            jsbDiagWrite("bg", "\u955C\u50CF\u56DE\u9000\uFF1A\u539F\u955C\u50CF\u65E0\u6CD5\u6253\u5F00\uFF0C\u5DF2\u6539\u7528 " + mirrorId, { taskId: String(taskId).slice(0, 40), from: expectedUrl, to: root });
          }
          return { tabId: created.id, conversationUrl: created.url ?? root, entryUrl: root };
        } catch (error) {
          lastError = error;
          jsbDiagWrite("bg", "\u955C\u50CF " + mirrorId + " \u6253\u5F00\u5931\u8D25\uFF0C\u5C1D\u8BD5\u4E0B\u4E00\u4E2A\u955C\u50CF", { taskId: String(taskId).slice(0, 40), error: String(error) });
        }
      }
      throw lastError ?? new Error("\u6240\u6709 ChatOpens \u955C\u50CF\u90FD\u65E0\u6CD5\u6253\u5F00");
    }
    const url = expectedUrl;
    const tab = await this.tabs.create({ url, active: false });
    if (tab.id === void 0) throw new Error("\u6D4F\u89C8\u5668\u6CA1\u6709\u8FD4\u56DE\u65B0\u6807\u7B7E\u9875\u7F16\u53F7");
    this.taskTabs.set(taskId, { tabId: tab.id, conversationUrl: tab.url ?? url, siteId: targetSiteId });
    await this.groupTab(tab.id);
    return { tabId: tab.id, conversationUrl: tab.url ?? url };
  }
  async assertExpected(tabId, conversationUrl) {
    const tab = await this.tabs.get(tabId);
    if (tab.id !== tabId || !expectedAiConversationMatches(tab.url, conversationUrl)) {
      throw new ConversationUnavailableError();
    }
  }
  async open(taskId, conversationUrl, targetSiteId) {
    const mapped = await this.ensure(taskId, conversationUrl, targetSiteId);
    await this.tabs.update(mapped.tabId, { active: true });
    jsbDiagWrite("bg", "open \u4EFB\u52A1\u6807\u7B7E\u9875", { tabId: mapped.tabId, url: mapped.conversationUrl, taskId: String(taskId).slice(0, 40) });
    return mapped;
  }
  updateConversation(taskId, conversationUrl) {
    const mapped = this.taskTabs.get(taskId) ?? {};
    this.taskTabs.set(taskId, { ...mapped, conversationUrl: safeAiProviderUrl(conversationUrl) });
  }
  ownsTab(taskId, tabId) {
    return tabId !== void 0 && this.taskTabs.get(taskId)?.tabId === tabId;
  }
  async cancelGeneration(taskId, payload = {}) {
    const mapped = this.taskTabs.get(taskId);
    if (mapped?.tabId === void 0 || !this.tabs.sendMessage) return false;
    try {
      await this.tabs.sendMessage(mapped.tabId, { type: "CANCEL_TASK_GENERATION", ...payload });
      return true;
    } catch {
      return false;
    }
  }
  async close(taskId) {
    const mapped = this.taskTabs.get(taskId);
    this.taskTabs.delete(taskId);
    if (mapped?.tabId === void 0) return;
    // [FIX] 本方法大量被 chrome.tabs.onRemoved 触发，此时标签页必然已不存在，
    // tabs.remove 几乎必然抛错；原实现未捕获，会中断调用方的失败上报
    // （failStuckTask 在 await close() 之后的 TASK_ERROR 广播全部被跳过）。
    try {
      await this.tabs.remove(mapped.tabId);
    } catch {
      /* 标签页可能已被用户或页面自身关闭 */
    }
  }
  async hibernate(taskId) {
    const mapped = this.taskTabs.get(taskId);
    if (!mapped || mapped.tabId === void 0) return false;
    this.taskTabs.set(taskId, { conversationUrl: mapped.conversationUrl });
    try {
      await this.tabs.remove(mapped.tabId);
      return true;
    } catch {
      return false;
    }
  }
  async hibernateMany(taskIds) {
    let released = 0;
    for (const taskId of taskIds) {
      if (await this.hibernate(taskId)) released += 1;
    }
    return released;
  }
};

// background-src/background/chatOpensBridge.js
function isCurrentAdapter(value) {
  return Boolean(
    value && typeof value === "object" && value.adapterVersion === CHATOPENS_ADAPTER_VERSION
  );
}
async function probeAdapter(tabs, tabId, message) {
  try {
    return isCurrentAdapter(await tabs.sendMessage(tabId, {
      type: "CHECK_CHATOPENS_ADAPTER_V12",
      projectId: message.projectId,
      taskId: message.taskId
    }));
  } catch {
    return false;
  }
}
function chatOpensNodeListMatchesRoot(url, expectedRoot) {
  if (!isMirrorRootUrl(expectedRoot) || providerIdForUrl(url) !== "chatopens") return false;
  const actual = new URL(url);
  return /^\/Web\/List\.html$/i.test(actual.pathname)
    && expectedChatOpensConversationMatches(new URL("/", actual).href, expectedRoot);
}
function chatOpensInteractiveEntryReason(url, expectedRoot) {
  if (!isMirrorRootUrl(expectedRoot)) return "";
  let actual;
  try { actual = new URL(url); } catch { return ""; }
  if (actual.protocol !== "https:") return "";
  if (chatOpensNodeListMatchesRoot(url, expectedRoot)) return "manual_action_required";
  const pathname = actual.pathname.replace(/\/+$/, "") || "/";
  const provider = providerIdForUrl(url);
  if (provider === "chatopens") {
    if (/^\/(?:c|g|chat|conversation)(?:\/|$)/i.test(pathname)) return "";
    const sameOrigin = expectedChatOpensConversationMatches(new URL("/", actual).href, expectedRoot);
    if (sameOrigin) {
      if (/^\/(?:Web\/Login\.html|Web\/[^/]*login[^/]*\.html|login|signin|sign-in|auth(?:\/|$)|oauth(?:\/|$)|sso(?:\/|$)|passport(?:\/|$)|callback(?:\/|$)|account\/login|user\/login)/i.test(pathname)) {
        return "login_required";
      }
      if (pathname === "/" && /(?:^|[?&])(?:redirect|callback|next|return|returnUrl|code|state|token|login|auth)=/i.test(actual.search)) {
        return "login_required";
      }
      if (/^\/Web\/[^/]+\.html$/i.test(pathname)) return "manual_action_required";
      return "";
    }
    if (/^(?:auth|login|signin|sso|oauth|accounts|passport)\./i.test(actual.hostname)
      || /^\/(?:login|signin|sign-in|auth|oauth|sso|passport|callback)(?:\/|$)/i.test(pathname)) {
      return "login_required";
    }
    return "";
  }
  if (!provider && (/^(?:auth|login|signin|sso|oauth|accounts|passport)\./i.test(actual.hostname)
    || /\/(?:oauth2?|authorize|login|signin|sign-in|sso|auth|passport|callback)(?:\/|$)/i.test(pathname))) {
    return "login_required";
  }
  return "";
}
async function sendReadyChatOpensTask(tabs, tabId, message, {
  isCurrent,
  onNodeList,
  onInteractiveWait,
  onSubmitAttempt,
  timeoutMs = 45_000,
  interactiveTimeoutMs = 300_000
}) {
  const failDispatch = (reason, detail) => Object.assign(new Error(detail), { reason });
  const expected = message.expectedConversationUrl;
  const startedAt = Date.now();
  let deadline = startedAt + timeoutMs;
  let notifiedNodeList = false;
  let lastNotifiedWaitReason = "";
  let interactiveReason = "";
  let reason = "page_not_ready";
  const enterInteractiveWait = async (nextReason) => {
    reason = nextReason;
    interactiveReason = nextReason;
    deadline = Math.max(deadline, startedAt + Math.max(timeoutMs, interactiveTimeoutMs));
    if (lastNotifiedWaitReason !== nextReason) {
      lastNotifiedWaitReason = nextReason;
      await onInteractiveWait?.(nextReason);
    }
    if (nextReason === "manual_action_required" && !notifiedNodeList) {
      notifiedNodeList = true;
      await onNodeList?.();
    }
  };
  while (Date.now() < deadline) {
    if (!isCurrent()) throw failDispatch("task_cancelled", "任务已取消，未发送");
    const tab = await tabs.get(tabId).catch(() => null);
    if (!tab || tab.id !== tabId) throw failDispatch("tab_closed", "任务网页已关闭，未发送");
    const entryWaitReason = chatOpensInteractiveEntryReason(tab.url, expected);
    if (entryWaitReason) {
      await enterInteractiveWait(entryWaitReason);
    } else if (tab.status === "complete") {
      if (!expectedChatOpensConversationMatches(tab.url, expected)) {
        throw failDispatch("conversation_unavailable", "任务网页不是指定的 ChatOpens 对话，未发送");
      }
      // Do not pass the prompt or attachments during readiness polling.
      reason = interactiveReason || "page_not_ready";
      const probe = await tabs.sendMessage(tabId, {
        type: "CHECK_CHATOPENS_TASK_READY", projectId: message.projectId, taskId: message.taskId
      }).catch(() => null);
      if (isCurrentAdapter(probe) && expectedChatOpensConversationMatches(probe.url, expected)) {
        if (["page_error", "usage_limited"].includes(probe.reason)) {
          throw failDispatch(probe.reason, "ChatOpens 网页暂不可用，请在任务网页处理提示后重试；未发送");
        }
        if (["login_required", "verification_required", "manual_action_required"].includes(probe.reason)) {
          await enterInteractiveWait(probe.reason);
        } else if (probe.ready === true && typeof probe.documentId === "string" && probe.documentId) {
          if (!isCurrent()) throw failDispatch("task_cancelled", "任务已取消，未发送");
          onSubmitAttempt?.();
          const receipt = await tabs.sendMessage(tabId, {
            ...message, type: "EXECUTE_IN_CHATOPENS_V5", dispatchDocumentId: probe.documentId
          }).catch(() => null);
          if (receipt?.accepted !== true || receipt.runId !== message.runId) {
            throw failDispatch("submission_unconfirmed", "未收到当前任务网页接单确认，已停止自动重发；请核对网页后再操作");
          }
          return receipt;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (reason === "login_required") {
    throw failDispatch(reason, "等待 ChatOpens 完成登录超时（未发送）；请先在任务网页完成登录后重试");
  }
  if (reason === "verification_required") {
    throw failDispatch(reason, "等待 ChatOpens 完成安全验证超时（未发送）；请在任务网页完成验证后重试");
  }
  if (reason === "manual_action_required") {
    throw failDispatch(reason, "ChatOpens 还停在选节点页：请在该任务网页进入聊天后重试，未发送");
  }
  throw failDispatch(reason, "等待 ChatOpens 聊天输入框就绪超时，未发送");
}
async function sendWithCurrentChatOpensAdapter(tabs, scripting, tabId, message, { allowResend = true, onSubmitAttempt } = {}) {
  const provider = providerIdForUrl(message.expectedConversationUrl);
  if (!provider) throw new Error("AI 网页地址不受支持");
  // v0.3.22/0.3.23：ChatOpens 根地址会自动整页跳转到真实对话页，跳转会丢失已注入的脚本。
  // 先轮询等待脚本就绪（给自动注入/导航留时间），失败再强制注入（幂等安全），注入后再次轮询。
  async function probeUntilReady(maxAttempts, gapMs) {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (await probeAdapter(tabs, tabId, message)) return true;
      await new Promise((resolve) => setTimeout(resolve, gapMs));
    }
    return false;
  }
  if (await probeUntilReady(5, 1e3)) {
    jsbDiagWrite("bg", "脚本就绪（自动注入），开始发送任务", { tabId });
  } else {
      jsbDiagWrite("bg", "未探测到脚本，强制注入网页适配器", { tabId, provider });
    try {
      await scripting.executeScript({
        target: { tabId },
      files: ["aiProviderPolicy.js", "policyUtils.js", "promptEnhancerPolicy.js", "featuresPolicy.js", "chatopensAdapterPolicy.js", "uploadDedupePolicy.js", "runGatePolicy.js", "resultDeliveryPolicy.js", "contentScript.js"]
      });
      jsbDiagWrite("bg", "强制注入完成，再次等待脚本就绪", { tabId });
    } catch (e) {
      jsbDiagWrite("bg", "强制注入失败", { tabId, error: String(e) });
      throw new Error(`${provider} 网页脚本注入失败，请刷新该网页后重试`);
    }
    if (!await probeUntilReady(5, 1e3)) {
      jsbDiagWrite("bg", "注入后仍未探测到脚本，可能页面仍在导航", { tabId });
      throw new Error(`${provider} 网页脚本未就绪，请刷新该网页后重试`);
    }
  }
  const outbound = { ...message, type: provider === "chatopens" ? "EXECUTE_IN_CHATOPENS_V5" : "EXECUTE_AI_TASK_V1" };
  try {
    onSubmitAttempt?.();
    return await tabs.sendMessage(tabId, outbound);
  } catch (e) {
    if (provider === "gemini") {
      throw Object.assign(new Error("Gemini 接单回执丢失，请先检查原会话。未自动重发"), {
        reason: "submission_unconfirmed"
      });
    }
    if (message.transfer) throw Object.assign(new Error("网页接单情况不明，请检查原会话，不会自动重发"),{reason:"submission_unconfirmed"});
    if (!allowResend) throw new Error(`${provider} 网页提交状态不明确，已停止重发`);
    // v0.3.24：发送时脚本已失效（页面刚导航完），重新注入后再重试一次
    jsbDiagWrite("bg", "首次发送失败，重新注入后重试", { tabId, error: String(e) });
    try {
      await scripting.executeScript({
        target: { tabId },
        files: ["aiProviderPolicy.js", "policyUtils.js", "promptEnhancerPolicy.js", "featuresPolicy.js", "chatopensAdapterPolicy.js", "uploadDedupePolicy.js", "runGatePolicy.js", "resultDeliveryPolicy.js", "contentScript.js"]
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      onSubmitAttempt?.();
      return await tabs.sendMessage(tabId, outbound);
    } catch (e2) {
      jsbDiagWrite("bg", "重试发送仍失败", { tabId, error: String(e2) });
      throw new Error(`${provider} 网页脚本重连失败，请刷新该网页后重试`);
    }
  }
}

// background-src/providers/providerInterface.js
/**
 * 画境 AI 画布 4.0 统一网页生图 Provider 接口定义（P3 / 4.0.0-beta.1）。
 *
 * 按 D1 已拍板决策：仅统一封装本地浏览器/网页生图通道，不接入任何第三方付费官方 API 或 API Key。
 */

const WEB_PROVIDER_IDS = Object.freeze([
  "chatopens",
  "chatopensWork",
  "gemini",
  "chatgpt"
]);

const WEB_PROVIDER_LABELS = Object.freeze({
  chatopens: "ChatOpens",
  chatopensWork: "ChatOpens 工作版",
  gemini: "Gemini 网页",
  chatgpt: "ChatGPT 网页"
});

const WEB_PROVIDER_VARIANTS = Object.freeze({
  chatopens: "web-tab",
  chatopensWork: "chatopens-work",
  gemini: "gemini-browser",
  chatgpt: "web-tab"
});

// 严格禁止自动切换备用通道的失败原因：防止“已提交但未确认”重复生图，或内容违规/参数错误盲目重发。
const FAILOVER_BLOCKED_REASONS = new Set([
  "submission_unconfirmed",
  "image_download_failed",
  "result_delivery_pending",
  "result_capture_failed",
  "content_policy",
  "policy_blocked",
  "safety_policy",
  "safety_violation",
  "invalid_prompt",
  "invalid_parameter",
  "invalid_aspect_ratio",
  "attachment_invalid",
  "invalid_scope",
  "cancelled",
  "aborted"
]);

// 确认发生于“生图提交之前”或属于通道级不可用时，允许按降级链切至备用网页通道。
const FAILOVER_ELIGIBLE_REASONS = new Set([
  "rate_limited",
  "too_many_requests",
  "http_429",
  "usage_limited",
  "quota_exhausted",
  "insufficient_balance",
  "login_required",
  "verification_required",
  "captcha",
  "manual_action_required",
  "selector_missing",
  "composer_not_ready",
  "network_error",
  "page_not_ready",
  "timeout",
  "tab_closed",
  "conversation_unavailable",
  "server_error",
  "http_5xx"
]);

// 这些通道级错误发生一次即刻触发该通道冷却，优先把后续任务路由至备用通道。
const IMMEDIATE_COOLDOWN_REASONS = new Set([
  "rate_limited",
  "too_many_requests",
  "http_429",
  "usage_limited",
  "quota_exhausted",
  "login_required",
  "verification_required"
]);

function normalizeWebProviderId(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return WEB_PROVIDER_IDS.includes(trimmed) ? trimmed : "";
}

function providerLabelFor(providerId) {
  return WEB_PROVIDER_LABELS[providerId] || String(providerId || "");
}

function providerVariantFor(providerId, explicitVariant = "") {
  if (typeof explicitVariant === "string" && explicitVariant.trim()) return explicitVariant.trim();
  return WEB_PROVIDER_VARIANTS[providerId] || "web-tab";
}

function normalizeFallbackChain(primaryProvider, fallbackProviders = []) {
  const primary = normalizeWebProviderId(primaryProvider);
  const seen = new Set(primary ? [primary] : []);
  const fallbacks = [];
  if (Array.isArray(fallbackProviders)) {
    for (const candidate of fallbackProviders) {
      const id = normalizeWebProviderId(candidate);
      if (id && !seen.has(id)) {
        seen.add(id);
        fallbacks.push(id);
      }
    }
  }
  return {
    primaryProvider: primary,
    fallbackProviders: fallbacks,
    chain: primary ? [primary, ...fallbacks] : [...fallbacks]
  };
}

function mapProviderFailure(reason, detailOrError, context = {}) {
  const policy = globalThis.__jsbFailureClassifierPolicy;
  const ctx = context && typeof context === "object" ? context : {};
  let classified;
  if (policy && typeof policy.classifyFailure === "function") {
    classified = policy.classifyFailure(reason, detailOrError, ctx);
  } else {
    const rawCode = String(reason || detailOrError?.reason || "unknown_error").trim().toLowerCase() || "unknown_error";
    classified = {
      reasonCode: rawCode,
      category: FAILOVER_BLOCKED_REASONS.has(rawCode) ? "manual_pause" : "auto_backoff",
      isRateLimit: rawCode === "rate_limited" || rawCode === "http_429" || rawCode === "too_many_requests",
      isResultRecovery: ["image_download_failed", "result_delivery_pending", "result_capture_failed"].includes(rawCode),
      summary: rawCode,
      action: ""
    };
  }

  const reasonCode = classified.reasonCode || "unknown_error";
  const isDispatchedGuard = ctx.standardChatOpensDispatched === true || ctx.submittedConfirmed === true;
  const isFailoverEligible = !isDispatchedGuard
    && !classified.isResultRecovery
    && !FAILOVER_BLOCKED_REASONS.has(reasonCode)
    && FAILOVER_ELIGIBLE_REASONS.has(reasonCode);

  return {
    ...classified,
    reasonCode,
    isFailoverEligible,
    triggersImmediateCooldown: IMMEDIATE_COOLDOWN_REASONS.has(reasonCode)
  };
}

function assertImageProviderContract(provider) {
  if (!provider || typeof provider !== "object") {
    throw new TypeError("ImageProvider 必须是对象。");
  }
  if (!normalizeWebProviderId(provider.id)) {
    throw new TypeError(`不支持的网页生图 Provider 标识：${String(provider.id)}`);
  }
  if (provider.transport !== "web") {
    throw new TypeError(`Provider ${provider.id} 必须声明 transport="web"（不接入付费 API）。`);
  }
  for (const method of ["capabilities", "resolveTargetUrl", "submit", "poll", "fetchResult", "cancel", "mapFailure"]) {
    if (typeof provider[method] !== "function") {
      throw new TypeError(`Provider ${provider.id} 缺少必需方法：${method}`);
    }
  }
  const caps = provider.capabilities();
  if (!caps || typeof caps !== "object" || caps.requiresApiKey !== false || caps.transport !== "web") {
    throw new TypeError(`Provider ${provider.id} 的 capabilities 必须声明 transport="web" 且 requiresApiKey=false。`);
  }
  return provider;
}

// background-src/providers/webProviders.js
/**
 * 现有四条网页生图通道的统一 WebImageProvider 封装（P3 / 4.0.0-beta.1）。
 *
 * 严格保持既有 ChatOpens / ChatOpens 工作版 / Gemini 网页 / ChatGPT 网页的脚本协议不变，
 * 通过统一 submit / poll / fetchResult / cancel 生命周期与幂等键防重入进行收口。
 */


const COMMON_ASPECT_RATIOS = Object.freeze([
  "auto", "1:1", "3:4", "4:3", "4:5", "5:4", "2:3", "3:2", "9:16", "16:9", "21:9"
]);

function createWebImageProvider({
  id,
  variant = WEB_PROVIDER_VARIANTS[id] || "web-tab",
  label = WEB_PROVIDER_LABELS[id] || id,
  capabilities: rawCaps = {},
  resolveTargetUrl,
  dispatchTask,
  pollTask,
  fetchTaskResult,
  cancelTask
}) {
  const caps = Object.freeze({
    transport: "web",
    requiresLogin: true,
    requiresApiKey: false,
    supportsInpaint: false,
    supportsBrowserBridge: false,
    maxReferences: 8,
    aspectRatios: COMMON_ASPECT_RATIOS,
    ...rawCaps
  });

  // 按 idempotencyKey 跟踪在途提交，避免连点或重入造成同一通道重复派发。
  const inflightByIdempotencyKey = new Map();

  const provider = Object.freeze({
    id,
    variant,
    label,
    transport: "web",
    capabilities() {
      return caps;
    },
    async resolveTargetUrl(taskContext = {}) {
      if (typeof resolveTargetUrl === "function") {
        return resolveTargetUrl(taskContext);
      }
      return taskContext.conversationUrl || "";
    },
    async submit(taskContext, { idempotencyKey } = {}) {
      const key = typeof idempotencyKey === "string" && idempotencyKey.trim()
        ? idempotencyKey.trim()
        : `${id}:${taskContext?.projectId || ""}:${taskContext?.taskId || ""}:${taskContext?.runId || ""}`;

      if (inflightByIdempotencyKey.has(key)) {
        return { ...inflightByIdempotencyKey.get(key), deduplicated: true };
      }

      const startedAt = Date.now();
      const targetUrl = await provider.resolveTargetUrl(taskContext);
      let dispatchResult = null;
      if (typeof dispatchTask === "function") {
        dispatchResult = await dispatchTask({
          providerId: id,
          providerVariant: variant,
          targetUrl,
          idempotencyKey: key,
          taskContext
        });
      }

      const handle = {
        providerId: id,
        providerVariant: variant,
        idempotencyKey: key,
        targetUrl,
        startedAt,
        tabId: dispatchResult?.tabId ?? null,
        submitted: dispatchResult?.submitted !== false,
        raw: dispatchResult
      };
      inflightByIdempotencyKey.set(key, handle);
      return { ...handle, deduplicated: false };
    },
    async poll(handle) {
      if (typeof pollTask === "function") {
        return pollTask(handle);
      }
      return {
        providerId: id,
        status: handle?.submitted ? "running" : "pending",
        done: false
      };
    },
    async fetchResult(handle) {
      try {
        if (typeof fetchTaskResult === "function") {
          const result = await fetchTaskResult(handle);
          return {
            providerId: id,
            providerVariant: variant,
            ...result
          };
        }
        return {
          providerId: id,
          providerVariant: variant,
          images: [],
          responseText: ""
        };
      } finally {
        if (handle?.idempotencyKey) {
          inflightByIdempotencyKey.delete(handle.idempotencyKey);
        }
      }
    },
    async cancel(handle) {
      if (handle?.idempotencyKey) {
        inflightByIdempotencyKey.delete(handle.idempotencyKey);
      }
      if (typeof cancelTask === "function") {
        return cancelTask(handle);
      }
      return { cancelled: true, providerId: id };
    },
    mapFailure(reason, error, context = {}) {
      return mapProviderFailure(reason, error, {
        ...context,
        providerId: id
      });
    }
  });

  return assertImageProviderContract(provider);
}

function createChatOpensWebProvider(hooks = {}) {
  return createWebImageProvider({
    id: "chatopens",
    variant: "web-tab",
    label: WEB_PROVIDER_LABELS.chatopens,
    capabilities: {
      maxReferences: 10,
      supportsInpaint: true,
      supportsBrowserBridge: false
    },
    resolveTargetUrl: hooks.resolveTargetUrl || (async (ctx) => {
      if (typeof hooks.preferredMirrorRoot === "function") return hooks.preferredMirrorRoot();
      return ctx?.conversationUrl || "https://www.chatopens.ai/";
    }),
    dispatchTask: hooks.dispatchTask,
    pollTask: hooks.pollTask,
    fetchTaskResult: hooks.fetchTaskResult,
    cancelTask: hooks.cancelTask
  });
}

function createChatOpensWorkWebProvider(hooks = {}) {
  return createWebImageProvider({
    id: "chatopensWork",
    variant: "chatopens-work",
    label: WEB_PROVIDER_LABELS.chatopensWork,
    capabilities: {
      maxReferences: 10,
      supportsInpaint: true,
      supportsBrowserBridge: false
    },
    resolveTargetUrl: hooks.resolveTargetUrl || (async (ctx) => {
      if (typeof hooks.preferredMirrorRoot === "function") return hooks.preferredMirrorRoot();
      return ctx?.conversationUrl || "https://www.chatopens.ai/";
    }),
    dispatchTask: hooks.dispatchTask,
    pollTask: hooks.pollTask,
    fetchTaskResult: hooks.fetchTaskResult,
    cancelTask: hooks.cancelTask
  });
}

function createGeminiWebProvider(hooks = {}) {
  return createWebImageProvider({
    id: "gemini",
    variant: "gemini-browser",
    label: WEB_PROVIDER_LABELS.gemini,
    capabilities: {
      maxReferences: 10,
      supportsInpaint: false,
      supportsBrowserBridge: true
    },
    resolveTargetUrl: hooks.resolveTargetUrl || (async (ctx) => ctx?.conversationUrl || "https://gemini.google.com/app"),
    dispatchTask: hooks.dispatchTask,
    pollTask: hooks.pollTask,
    fetchTaskResult: hooks.fetchTaskResult,
    cancelTask: hooks.cancelTask
  });
}

function createChatGptWebProvider(hooks = {}) {
  return createWebImageProvider({
    id: "chatgpt",
    variant: "web-tab",
    label: WEB_PROVIDER_LABELS.chatgpt,
    capabilities: {
      maxReferences: 8,
      supportsInpaint: false,
      supportsBrowserBridge: false
    },
    resolveTargetUrl: hooks.resolveTargetUrl || (async (ctx) => ctx?.conversationUrl || "https://chatgpt.com/"),
    dispatchTask: hooks.dispatchTask,
    pollTask: hooks.pollTask,
    fetchTaskResult: hooks.fetchTaskResult,
    cancelTask: hooks.cancelTask
  });
}

function createDefaultWebProviders(hooksByProvider = {}) {
  return [
    createChatOpensWebProvider(hooksByProvider.chatopens),
    createChatOpensWorkWebProvider(hooksByProvider.chatopensWork),
    createGeminiWebProvider(hooksByProvider.gemini),
    createChatGptWebProvider(hooksByProvider.chatgpt)
  ];
}

// background-src/providers/providerRouter.js
/**
 * 网页生图 Provider 注册表、通道健康度追踪与主备降级路由器（P3 / 4.0.0-beta.1）。
 */


const DEFAULT_FAILURE_THRESHOLD = 2;
const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;

function createProviderRegistry(initialProviders = []) {
  const map = new Map();

  function register(provider) {
    assertImageProviderContract(provider);
    map.set(provider.id, provider);
    return provider;
  }

  for (const provider of initialProviders) {
    register(provider);
  }

  return Object.freeze({
    register,
    get(providerId) {
      const id = normalizeWebProviderId(providerId);
      return id ? (map.get(id) || null) : null;
    },
    has(providerId) {
      const id = normalizeWebProviderId(providerId);
      return Boolean(id && map.has(id));
    },
    list() {
      return [...map.values()];
    },
    listCapabilities() {
      return [...map.values()].map((p) => ({
        id: p.id,
        label: p.label,
        variant: p.variant,
        transport: p.transport,
        capabilities: p.capabilities()
      }));
    }
  });
}

function createProviderHealthTracker({
  providerIds = WEB_PROVIDER_IDS,
  failureThreshold = DEFAULT_FAILURE_THRESHOLD,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  now = () => Date.now()
} = {}) {
  const records = new Map();

  function ensureRecord(providerId) {
    const id = normalizeWebProviderId(providerId);
    if (!id) return null;
    if (!records.has(id)) {
      records.set(id, {
        id,
        label: providerLabelFor(id),
        variant: providerVariantFor(id),
        status: "healthy", // healthy | degraded | cooling
        consecutiveFailures: 0,
        totalSuccess: 0,
        totalFailure: 0,
        cooldownUntil: null,
        lastErrorReason: null,
        lastErrorAt: null,
        lastSuccessAt: null,
        totalDurationMs: 0,
        durationSamples: 0
      });
    }
    return records.get(id);
  }

  for (const id of providerIds) ensureRecord(id);

  function refreshStatus(rec) {
    if (!rec) return null;
    const current = now();
    if (rec.cooldownUntil && current >= rec.cooldownUntil) {
      rec.cooldownUntil = null;
      rec.consecutiveFailures = 0;
      rec.status = "healthy";
    }
    return rec;
  }

  function recordSuccess(providerId, durationMs = 0) {
    const rec = ensureRecord(providerId);
    if (!rec) return null;
    rec.consecutiveFailures = 0;
    rec.cooldownUntil = null;
    rec.status = "healthy";
    rec.totalSuccess += 1;
    rec.lastSuccessAt = now();
    const numericDuration = Number(durationMs);
    if (Number.isFinite(numericDuration) && numericDuration > 0) {
      rec.totalDurationMs += numericDuration;
      rec.durationSamples += 1;
    }
    return formatRecord(rec);
  }

  function recordFailure(providerId, reason, error, context = {}) {
    const rec = ensureRecord(providerId);
    if (!rec) return null;
    const classification = mapProviderFailure(reason, error, context);
    const ts = now();
    rec.totalFailure += 1;
    rec.lastErrorReason = classification.reasonCode;
    rec.lastErrorAt = ts;

    // 仅对通道级或瞬态故障计入健康降级；用户内容审核/参数错误/主动取消不拉黑通道。
    if (classification.isFailoverEligible || classification.triggersImmediateCooldown) {
      rec.consecutiveFailures += 1;
      if (classification.triggersImmediateCooldown || rec.consecutiveFailures >= failureThreshold) {
        rec.status = "cooling";
        rec.cooldownUntil = ts + cooldownMs;
      } else {
        rec.status = "degraded";
      }
    }
    return {
      record: formatRecord(rec),
      classification
    };
  }

  function isCooling(providerId) {
    const rec = refreshStatus(ensureRecord(providerId));
    if (!rec) return false;
    return rec.status === "cooling" && Number.isFinite(rec.cooldownUntil) && rec.cooldownUntil > now();
  }

  function reset(providerId = null) {
    if (providerId) {
      const rec = ensureRecord(providerId);
      if (!rec) return false;
      rec.consecutiveFailures = 0;
      rec.cooldownUntil = null;
      rec.status = "healthy";
      rec.lastErrorReason = null;
      return true;
    }
    for (const rec of records.values()) {
      rec.consecutiveFailures = 0;
      rec.cooldownUntil = null;
      rec.status = "healthy";
      rec.lastErrorReason = null;
    }
    return true;
  }

  function formatRecord(rec) {
    refreshStatus(rec);
    return {
      id: rec.id,
      label: rec.label,
      variant: rec.variant,
      status: rec.status,
      consecutiveFailures: rec.consecutiveFailures,
      totalSuccess: rec.totalSuccess,
      totalFailure: rec.totalFailure,
      cooldownUntil: rec.cooldownUntil,
      lastErrorReason: rec.lastErrorReason,
      lastErrorAt: rec.lastErrorAt,
      lastSuccessAt: rec.lastSuccessAt,
      avgDurationMs: rec.durationSamples > 0 ? Math.round(rec.totalDurationMs / rec.durationSamples) : null
    };
  }

  function getHealthSnapshot() {
    return [...records.values()].map(formatRecord);
  }

  return Object.freeze({
    recordSuccess,
    recordFailure,
    isCooling,
    reset,
    getHealthSnapshot
  });
}

function createProviderRouter({ registry, healthTracker } = {}) {
  if (!registry || typeof registry.get !== "function") {
    throw new TypeError("ProviderRouter 需要有效的 registry。");
  }
  const tracker = healthTracker || createProviderHealthTracker();

  function selectRoute({
    primaryProvider = "",
    fallbackProviders = [],
    attemptedProviders = [],
    preferredDefault = "chatopens"
  } = {}) {
    const normalized = normalizeFallbackChain(primaryProvider || preferredDefault, fallbackProviders);
    const attempted = new Set(Array.isArray(attemptedProviders) ? attemptedProviders : []);
    const candidates = normalized.chain.filter((id) => registry.has(id) && !attempted.has(id));
    if (candidates.length === 0) {
      return {
        providerId: null,
        provider: null,
        isFallback: false,
        skippedCooling: [],
        remainingFallbacks: []
      };
    }

    const skippedCooling = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const id = candidates[i];
      if (!tracker.isCooling(id)) {
        return {
          providerId: id,
          provider: registry.get(id),
          isFallback: id !== normalized.primaryProvider,
          skippedCooling,
          remainingFallbacks: candidates.slice(i + 1)
        };
      }
      skippedCooling.push(id);
    }

    // 全部候选均处于冷却期时，退回第一个未尝试候选避免彻底死锁。
    const fallbackId = candidates[0];
    return {
      providerId: fallbackId,
      provider: registry.get(fallbackId),
      isFallback: fallbackId !== normalized.primaryProvider,
      skippedCooling: [],
      remainingFallbacks: candidates.slice(1),
      allCandidatesCooling: true
    };
  }

  function resolveFailover({
    primaryProvider = "",
    fallbackProviders = [],
    failedProviderId,
    reason,
    error,
    context = {},
    attemptedProviders = []
  } = {}) {
    const failedId = normalizeWebProviderId(failedProviderId);
    const failure = tracker.recordFailure(failedId, reason, error, context);
    const classification = failure?.classification || mapProviderFailure(reason, error, context);
    const nextAttempted = [...new Set([...(Array.isArray(attemptedProviders) ? attemptedProviders : []), ...(failedId ? [failedId] : [])])];

    if (!classification.isFailoverEligible) {
      return {
        shouldFailover: false,
        classification,
        nextProviderId: null,
        nextProvider: null,
        attemptedProviders: nextAttempted
      };
    }

    const route = selectRoute({
      primaryProvider,
      fallbackProviders,
      attemptedProviders: nextAttempted,
      preferredDefault: primaryProvider || failedId || "chatopens"
    });

    return {
      shouldFailover: Boolean(route.providerId),
      classification,
      nextProviderId: route.providerId,
      nextProvider: route.provider,
      skippedCooling: route.skippedCooling,
      attemptedProviders: nextAttempted
    };
  }

  async function executeWithFailover(taskContext, {
    primaryProvider = "chatopens",
    fallbackProviders = [],
    idempotencyKey = "",
    onSwitch = () => {}
  } = {}) {
    const attempted = [];
    const attempts = [];
    const initialRoute = selectRoute({ primaryProvider, fallbackProviders, attemptedProviders: attempted });
    let currentId = initialRoute.providerId;
    let currentProvider = initialRoute.provider;
    let isFallback = initialRoute.isFallback;

    while (currentId && currentProvider) {
      const attemptKey = idempotencyKey ? `${idempotencyKey}:${currentId}` : undefined;
      const startedAt = Date.now();
      let handle = null;
      try {
        handle = await currentProvider.submit(taskContext, { idempotencyKey: attemptKey });
        const result = await currentProvider.fetchResult(handle);
        const durationMs = Math.max(0, Date.now() - startedAt);
        tracker.recordSuccess(currentId, durationMs);
        attempts.push({ providerId: currentId, status: "succeeded", durationMs, isFallback });
        return {
          ok: true,
          providerId: currentId,
          providerVariant: currentProvider.variant,
          durationMs,
          isFallback,
          attempts,
          result
        };
      } catch (error) {
        const durationMs = Math.max(0, Date.now() - startedAt);
        const reason = error?.reason || error?.code || "unknown_error";
        const decision = resolveFailover({
          primaryProvider,
          fallbackProviders,
          failedProviderId: currentId,
          reason,
          error,
          context: { submittedConfirmed: Boolean(handle?.submitted && error?.afterConfirmedSubmit) },
          attemptedProviders: attempted
        });
        attempted.push(currentId);
        attempts.push({
          providerId: currentId,
          status: "failed",
          durationMs,
          reasonCode: decision.classification.reasonCode,
          isFailoverEligible: decision.classification.isFailoverEligible
        });

        if (!decision.shouldFailover || !decision.nextProviderId) {
          const finalError = error instanceof Error ? error : new Error(String(error || reason));
          finalError.providerId = currentId;
          finalError.classification = decision.classification;
          finalError.attempts = attempts;
          throw finalError;
        }

        onSwitch({
          fromProviderId: currentId,
          toProviderId: decision.nextProviderId,
          reasonCode: decision.classification.reasonCode
        });
        currentId = decision.nextProviderId;
        currentProvider = decision.nextProvider;
        isFallback = true;
      }
    }

    throw new Error("没有可用的网页生图 Provider。");
  }

  return Object.freeze({
    registry,
    healthTracker: tracker,
    selectRoute,
    resolveFailover,
    executeWithFailover
  });
}

// background-src/background/failureAndMetrics.js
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

// background-src/background/taskScheduler.js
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

// background-src/background/imageFetchAndVariants.js
function isAllowedGeneratedImageUrl(url, providerId) {
  const provider = providerId || providerIdForUrl(url);
  if (provider) return globalThis.__jsbAiProviderPolicy?.isAllowedGeneratedImageUrl(url, provider) === true;
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname;
    // GPT 系生成图图床（ChatOpens 镜像出图仍走这里，不可删除）
    if (hostname === "files.oaiusercontent.com" || hostname.endsWith(".oaiusercontent.com")) return true;
    if (isChatOpensHostname(hostname) && /\/(?:backend-api\/)?(?:estuary\/content|files)(?:\/|$)/i.test(parsed.pathname)) return true;
    return false;
  } catch {
    return false;
  }
}
async function fetchGeneratedImage(url, providerId, sessionId = providerId) {
  if (!isAllowedGeneratedImageUrl(url, providerId)) throw new Error("图片地址不在当前 AI 网页允许的生成图域名范围内");
  const blob = await fetchBlobWithBudget(url, { credentials: "include", maxBytes: 20 * 1024 * 1024, providerId, sessionId });
  const mimeType = resultDeliveryPolicy.imageMime(new Uint8Array(await blob.slice(0, 40).arrayBuffer()), blob.type);
  if (!mimeType || !blob.size) throw new Error("图片地址返回的不是有效图片（可能是登录页或临时错误）");
  return { base64: bytesToBase64(await blob.arrayBuffer()), mimeType };
}
function fetchImageFailureResponse(error) {
  const status = Number(error?.status);
  const hasHttpStatus = Number.isInteger(status) && status >= 100 && status <= 599;
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    ...(hasHttpStatus ? { status, code: `HTTP_${status}` } : {})
  };
}
const CANVAS_IMPORT_MAX_BYTES = 20 * 1024 * 1024;
const CANVAS_DOWNLOAD_MAX_BYTES = 200 * 1024 * 1024;
const CANVAS_IMPORT_TIMEOUT_MS = 20000;
async function fetchCanvasImportImage(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("只支持 http/https 图片地址");
  const blob = await fetchBlobWithBudget(url, {
    credentials: "omit",
    maxBytes: CANVAS_IMPORT_MAX_BYTES,
    timeoutMs: CANVAS_IMPORT_TIMEOUT_MS,
    retries: 2,
    retryDelayMs: 1200
  });
  const mimeType = resultDeliveryPolicy.imageMime(new Uint8Array(await blob.slice(0, 40).arrayBuffer()), blob.type);
  if (!mimeType) throw new Error("拖入地址不是有效图片");
  return { base64: bytesToBase64(await blob.arrayBuffer()), mimeType };
}
function aspectVariantFileName(meta, index, mimeType) {
  const ext = (mimeType || "image/png").split("/")[1] || "png";
  const parentName = String(meta.parentTaskName || "生图任务").replace(/[\\/:*?"<>|]/g, "_").slice(0, 80);
  return `GPT节点画布/${parentName}·${meta.ratio}-${index + 1}.${ext}`;
}
async function downloadAspectVariantImage(meta, image, index) {
  const url = `data:${image.mimeType || "image/png"};base64,${image.base64}`;
  await chrome.downloads.download({
    url,
    filename: aspectVariantFileName(meta, index, image.mimeType),
    saveAs: false
  });
}
async function sendAspectVariantImageToCanvas(projectId, meta, image, index) {
  try {
    const response = await chrome.runtime.sendMessage({
      type: "IMPORT_ASPECT_VARIANT_IMAGE",
      projectId,
      taskId: meta.taskId,
      parentTaskId: meta.parentTaskId,
      parentTaskName: meta.parentTaskName,
      ratio: meta.ratio,
      image,
      index
    });
    return response?.ok === true;
  } catch {
    return false;
  }
}
async function notifyAspectVariant(projectId, meta, message) {
  try {
    const response = await chrome.runtime.sendMessage({
      type: "SHOW_ASPECT_VARIANT_TOAST",
      projectId,
      taskId: meta.taskId,
      message
    });
    if (response?.ok === true) return;
  } catch {
  }
  try {
    await chrome.notifications.create(`aspect-variant:${projectId}:${meta.taskId}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icon-128.png"),
      title: "比例变体",
      message
    });
  } catch {
  }
}
async function deliverAspectVariantResult(projectId, meta, images) {
  let imported = 0;
  let downloaded = 0;
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index];
    if (await sendAspectVariantImageToCanvas(projectId, meta, image, index)) {
      imported += 1;
      continue;
    }
    try {
      await downloadAspectVariantImage(meta, image, index);
      downloaded += 1;
    } catch (error) {
      jsbDiagWrite("bg", "比例变体图片下载失败", { projectId, taskId: meta.taskId, ratio: meta.ratio, index, error: String(error) });
    }
  }
  const suffix = downloaded > 0 ? `（画布页未接收，已自动下载 ${downloaded} 张）` : "";
  jsbDiagWrite("bg", "比例变体完成", { projectId, taskId: meta.taskId, parentTaskId: meta.parentTaskId, ratio: meta.ratio, imported, downloaded });
  await notifyAspectVariant(projectId, meta, `变体 ${meta.ratio} 已完成${suffix}`);
}
async function relayAdapterProbe(kind, provider) {
  const patterns = mirrorSearchPattern();
  const tabs = (await chrome.tabs.query({})).filter((tab) => tab.url && patterns.some((pat) => tabMatchesPattern(tab.url, pat)));
  for (const tab of tabs) {
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { type: kind });
      if (res && (kind === "GET_ADAPTER_RULES" ? res.rules : res.provider)) return { ...res, tabId: tab.id, url: tab.url };
    } catch (e) {}
  }
  return null;
}
function tabMatchesPattern(url, pattern) {
  try {
    if (!pattern || pattern === "<all_urls>") return Boolean(url);
    const host = pattern.replace(/^https?:\/\//, "").split("/")[0];
    const u = new URL(url);
    if (host === "*") return true;
    if (host.startsWith("*.")) return u.hostname.endsWith(host.slice(2)) || u.hostname === host.slice(2);
    return u.hostname === host;
  } catch {
    return false;
  }
}

// background-src/background/promptEnhancerBridge.js
let promptEnhancerInFlight = false;
let activePromptEnhancerRequest = null;
let activePromptEnhancerTabId = null;

const PROMPT_ENHANCER_BUILD = "1.8.0";
const PROMPT_ENHANCER_SESSION_KEY = "jsbPromptEnhancerActive";

const PROMPT_ENHANCER_RESPONSE_TIMEOUT_MS = 210000;
const PROMPT_ENHANCER_CONTENT_VERSION = 4;
const PROMPT_ENHANCER_INJECTION_FILES = [
  "promptEnhancerPolicy.js",
  "featuresPolicy.js",
  "chatopensAdapterPolicy.js",
  "uploadDedupePolicy.js",
  "runGatePolicy.js",
  "resultDeliveryPolicy.js",
  "contentScript.js",
];

function waitForPromptEnhancerResponse(promise) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("ChatOpens 改写等待超时，请检查新打开的网页是否已登录并完成验证")), PROMPT_ENHANCER_RESPONSE_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function readActivePromptEnhancement() {
  try {
    const stored = await chrome.storage.session.get(PROMPT_ENHANCER_SESSION_KEY);
    const session = stored?.[PROMPT_ENHANCER_SESSION_KEY];
    if (!session || !promptEnhancerPolicy.isActiveEnhancementSession(session, session, Date.now())) {
      if (session) await chrome.storage.session.remove(PROMPT_ENHANCER_SESSION_KEY);
      return null;
    }
    return session;
  } catch {
    return activePromptEnhancerRequest;
  }
}

async function clearActivePromptEnhancement(requestId) {
  if (activePromptEnhancerRequest?.requestId === requestId) {
    activePromptEnhancerRequest = null;
    activePromptEnhancerTabId = null;
  }
  if (!activePromptEnhancerRequest) promptEnhancerInFlight = false;
  try {
    const stored = await chrome.storage.session.get(PROMPT_ENHANCER_SESSION_KEY);
    if (stored?.[PROMPT_ENHANCER_SESSION_KEY]?.requestId === requestId) {
      await chrome.storage.session.remove(PROMPT_ENHANCER_SESSION_KEY);
    }
  } catch {
  }
}

async function probePromptEnhancer(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: "CHECK_PROMPT_ENHANCER_V2" });
    return response?.promptEnhancerVersion === PROMPT_ENHANCER_CONTENT_VERSION;
  } catch {
    return false;
  }
}

async function preparePromptEnhancerTab(tabId) {
  const probeUntilReady = async (attempts, gapMs) => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (await probePromptEnhancer(tabId)) return true;
      await new Promise((resolve) => setTimeout(resolve, gapMs));
    }
    return false;
  };

  if (!await waitForTabComplete(tabId, 30000)) {
    const currentTab = await chrome.tabs.get(tabId).catch(() => null);
    if (!promptEnhancerPolicy.isUsableEnhancementTab(currentTab)) {
      throw new Error("ChatOpens 新网页加载超时，请检查网络后重试");
    }
    jsbDiagWrite("bg", "提示词增强: 页面未报告 complete，但仍是有效 ChatOpens 标签页，继续探测", {
      tabId,
      status: currentTab.status,
      url: currentTab.url || ""
    });
  }
  if (await probeUntilReady(8, 500)) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: PROMPT_ENHANCER_INJECTION_FILES });
  } catch (error) {
    const currentTab = await chrome.tabs.get(tabId).catch(() => null);
    if (!promptEnhancerPolicy.isUsableEnhancementTab(currentTab) || currentTab.status !== "loading") {
      throw new Error(`ChatOpens 网页脚本注入失败：${error instanceof Error ? error.message : String(error)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: PROMPT_ENHANCER_INJECTION_FILES });
    } catch (retryError) {
      throw new Error(`ChatOpens 网页脚本注入失败：${retryError instanceof Error ? retryError.message : String(retryError)}`);
    }
  }
  if (!await probeUntilReady(8, 500)) {
    throw new Error("ChatOpens 网页脚本尚未就绪，请刷新新打开的网页后重试");
  }
}

async function sendPromptEnhancementToTab(tabId, request) {
  await preparePromptEnhancerTab(tabId);
  const send = () => chrome.tabs.sendMessage(tabId, request);
  try {
    return await waitForPromptEnhancerResponse(send());
  } catch (error) {
    // 根网址跳转到真实对话页时，第一次探测后脚本可能刚好失效；重新注入并只重试一次。
    if (!/Receiving end|message port|Could not establish connection/i.test(String(error))) throw error;
    await chrome.scripting.executeScript({ target: { tabId }, files: PROMPT_ENHANCER_INJECTION_FILES });
    return waitForPromptEnhancerResponse(send());
  }
}

async function finishPromptEnhancement(result) {
  const active = activePromptEnhancerRequest || await readActivePromptEnhancement();
  if (!active || active.requestId !== result.requestId) return false;
  await clearActivePromptEnhancement(result.requestId);
  await broadcast({ type: "PROMPT_ENHANCEMENT_RESULT", ...result });
  return true;
}

async function runCanvasPromptEnhancement(request, requestId) {
  let tab = null;
  let stage = "runner.enter";
  try {
    jsbDiagWrite("bg", "提示词增强: runner.enter", { build: PROMPT_ENHANCER_BUILD, requestId, projectId: request.projectId, taskId: request.taskId });
    stage = "root.resolve";
    jsbDiagWrite("bg", "提示词增强: root.resolve.begin", { build: PROMPT_ENHANCER_BUILD, requestId });
    const url = await preferredMirrorRoot();
    jsbDiagWrite("bg", "提示词增强: root.resolve.ok", { build: PROMPT_ENHANCER_BUILD, requestId, url });
    stage = "tabs.create";
    jsbDiagWrite("bg", "提示词增强: tabs.create.begin", { build: PROMPT_ENHANCER_BUILD, requestId, url, active: true });
    tab = await chrome.tabs.create({ url, active: true });
    if (!Number.isInteger(tab?.id)) {
      throw new Error("浏览器没有返回新 ChatOpens 网页的标签页编号");
    }
    if (activePromptEnhancerRequest?.requestId === requestId) activePromptEnhancerTabId = tab.id;
    jsbDiagWrite("bg", "提示词增强: tabs.create.ok", { build: PROMPT_ENHANCER_BUILD, requestId, tabId: tab.id, windowId: tab.windowId, active: tab.active });
    try {
      await tabRegistry.groupTab(tab.id);
    } catch {
    }
    stage = "collect.images";
    // [升级] 只有「带参考图发送」入口（request.withImages）才附带参考图。
    // 「提示词增强」是纯文本改写，一律不上传图片；
    // 带图增强中「图片1/图片2」这类指代必须让模型看到附件，否则会无视改写要求直接生图。
    let enhanceImages = [];
    if (request.withImages === true) {
      try {
        const project = await projectRepository.loadProject(request.projectId);
        if (project) {
          const collected = await collectTaskReferenceImages(project.graph, request.taskId);
          enhanceImages = collected.images;
          if (collected.refMode === "global" && collected.globalMissing) {
            jsbDiagWrite("bg", "提示词增强: 全局参考图未设置，降级为无图增强", { taskId: request.taskId });
          }
        }
      } catch (collectError) {
        jsbDiagWrite("bg", "提示词增强: 收集参考图失败（降级为无图增强）", {
          taskId: request.taskId,
          error: collectError instanceof Error ? collectError.message : String(collectError)
        });
      }
    }
    stage = "page.request";
    jsbDiagWrite("bg", "提示词增强: page.request.begin", { build: PROMPT_ENHANCER_BUILD, requestId, tabId: tab.id, imageCount: enhanceImages.length });
    const started = await sendPromptEnhancementToTab(tab.id, {
      type: "ENHANCE_PROMPT_IN_PAGE",
      requestId,
      projectId: request.projectId,
      taskId: request.taskId,
      expectedConversationUrl: tab.url || url,
      text: request.text,
      mode: request.mode,
      language: request.language,
      images: enhanceImages,
    });
    if (started?.accepted !== true) {
      throw new Error(started?.error || "ChatOpens 网页没有接收改写请求");
    }
    jsbDiagWrite("bg", "提示词增强: page.request.accepted", { build: PROMPT_ENHANCER_BUILD, requestId, tabId: tab.id });
  } catch (error) {
    jsbDiagWrite("bg", "提示词增强: runner.error", { build: PROMPT_ENHANCER_BUILD, requestId, stage, tabId: tab?.id, error: error instanceof Error ? error.message : String(error) });
    await finishPromptEnhancement({
      ok: false,
      requestId,
      projectId: request.projectId,
      taskId: request.taskId,
      code: "E_PAGE_UNAVAILABLE",
      error: `无法打开或启动 ChatOpens 改写（阶段：${stage}）${tab?.id ? `（新网页标签 ${tab.id}）` : ""}：${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

async function enhanceCanvasPrompt(message) {
  const request = promptEnhancerPolicy.validateEnhanceRequest(message);
  if (!request.ok) return request;
  const storedActive = await readActivePromptEnhancement();
  if (promptEnhancerInFlight || storedActive) {
    return { ok: false, code: "E_ENHANCE_BUSY", error: "已有提示词增强请求正在执行，请稍候" };
  }
  const requestId = typeof message.requestId === "string" && message.requestId ? message.requestId : crypto.randomUUID();
  const session = promptEnhancerPolicy.createEnhancementSession({
    requestId,
    projectId: request.projectId,
    taskId: request.taskId,
    mode: request.mode,
  });
  if (!session) return { ok: false, code: "E_ENHANCE_SESSION", error: "无法创建提示词增强会话" };
  promptEnhancerInFlight = true;
  activePromptEnhancerRequest = session;
  try {
    await chrome.storage.session.set({ [PROMPT_ENHANCER_SESSION_KEY]: session });
  } catch (error) {
    promptEnhancerInFlight = false;
    activePromptEnhancerRequest = null;
    throw error;
  }
  void runCanvasPromptEnhancement(request, requestId);
  return { accepted: true, requestId };
}

async function handlePromptEnhancementPageResult(message, senderTab) {
  const active = activePromptEnhancerRequest || await readActivePromptEnhancement();
  if (!active || !promptEnhancerPolicy.isActiveEnhancementSession(active, message, Date.now())) return false;
  if (!promptEnhancerPolicy.isChatOpensUrl(senderTab?.url || "")) return false;
  const text = promptEnhancerPolicy.cleanEnhancedPrompt(message.text);
  const ok = message.ok === true && Boolean(text) && !promptEnhancerPolicy.isEnhancementFailureText(text);
  await finishPromptEnhancement({
    ok,
    requestId: active.requestId,
    projectId: active.projectId,
    taskId: active.taskId,
    text: ok ? text : "",
    code: ok ? undefined : (message.code || "E_ENHANCE_FAILED"),
    error: ok ? undefined : (message.error || "ChatOpens 网页没有返回有效的改写结果"),
    tabId: senderTab?.id,
    url: senderTab?.url,
  });
  return true;
}

// background-src/background/workbenchRpcAndRouter.js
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

// background-src/background/lifecycleWatchdog.js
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
