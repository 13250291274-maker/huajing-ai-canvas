
import { canPrepareAgentTestTask } from "../../renderer/canvas/background/agentTestApprovalPolicy.mjs";
import { createTaskScopeKey } from "../../renderer/canvas/background/taskScope.js";
import { composeTaskPrompt } from "../runtime/policies.js";
import { getTaskInputs } from "../domain/graph.js";
import { projectRepository } from "../storage/projectRepository.js";
import {
  CHATOPENS_MIRROR_ROOTS,
  preferredMirrorRoot,
  providerIdForUrl
} from "../shared/chatopensMirror.js";
import {
  openGeminiMirrorTab,
  resolveExecutionConversationUrl,
  resolveTaskExecutionUrl
} from "./geminiMirrorSession.js";
import {
  AGENT_TEST_SITES,
  agentTestApprovals,
  agentTestProjectWrites,
  agentTestSubmissionStates,
  pendingScopes,
  queue,
  retryStates,
  schedulerReady,
  tabRegistry,
  waitForTabReady
} from "../background/taskScheduler.js";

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


export {
  resolveAgentTestSiteId,
  listAgentTestSites,
  agentTestSiteLabel,
  createAgentTestDetailProject,
  isSafeAgentTestId,
  sanitizeAgentTestName,
  safeAgentTestPromptPreview,
  AGENT_TEST_CONTEXT_ERROR_CODES,
  agentTestContextErrorCode,
  agentTestContextErrorKind,
  createAgentTestContextFailure,
  agentTestSha256,
  agentTestTaskContext,
  listAgentTestTasks,
  openAgentTestSite,
  inspectAgentTestTask,
  prepareAgentTestTask,
  previewAgentTestApproval,
  isTrustedAgentTestSender,
  getAgentTestTaskStatus,
  waitForAgentTestTask,
  getAgentTestResult
};
