
import { appendResult } from "../domain/graph.js";
import { normalizeResultText } from "../domain/resultText.js";
import { providerIdForUrl } from "../shared/chatopensMirror.js";
import { classifyTaskError } from "../background/failureAndMetrics.js";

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


export {
  decodeBase64,
  updateTask,
  appendTextResult,
  applyTaskMessage
};
