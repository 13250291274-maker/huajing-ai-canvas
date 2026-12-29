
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

export {
  CHATOPENS_ADAPTER_VERSION,
  taskTypes,
  isExtensionMessage,
  safeResultPreviewDiagnostic
};
