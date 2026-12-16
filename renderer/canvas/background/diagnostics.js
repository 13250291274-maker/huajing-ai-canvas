import { storageGet, storageSet } from "./storage.js";
/** Background diagnostic writer reconstructed from the v1.8.6.7 bundle. */
const JSB_DIAG_KEY = "jsbDiagLog";
const JSB_RETURN_TRACE_KEY = "jsbReturnTraceLog";
const JSB_FAILURE_DIAG_KEY = "jsbFailureDiagLog";
/** 单条日志在 storage 里保留的条数上限。 */
const DIAG_KEEP = 60;
const RETURN_TRACE_KEEP = 100;
const FAILURE_DIAG_KEEP = 50;
const RETURN_TRACE_STAGES = new Set([
  "page-fetch", "background-fallback", "page-stabilize", "result-serialization", "background-ack", "canvas-ack-attempt",
  "project-persist", "canvas-ack", "result-handler", "payload-validation", "variant-result", "sender-validation",
  "temporary-progress", "task-lookup", "recovery-scope", "run-validation", "task-state", "scheduler"
]);
const RETURN_TRACE_OUTCOMES = new Set(["success", "error", "http_error", "not_attempted", "rejected", "not_acknowledged", "acknowledged"]);
/**
 * [升级] 诊断写入缓冲区。
 * 旧实现每写一条都要「全量读 + 全量写」一次 storage，而派发路径上的诊断非常密集
 * （每个任务至少 5~8 条），长批次下会持续产生 storage I/O。
 * 现在改为 300ms 合并写入：同一时间窗内的多条日志只做一次读 + 一次写。
 */
const FLUSH_DELAY_MS = 300;
let writeQueue = Promise.resolve();
let buffer = [];
let flushTimer = 0;
let returnTraceWriteQueue = Promise.resolve();
let failureDiagWriteQueue = Promise.resolve();

function safeReturnTraceEntry(trace) {
  if (!trace || typeof trace !== "object") return null;
  const entry = { at: Date.now() };
  if (typeof trace.deliveryId === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(trace.deliveryId)) entry.deliveryId = trace.deliveryId;
  if (typeof trace.stage === "string" && RETURN_TRACE_STAGES.has(trace.stage)) entry.stage = trace.stage;
  if (!entry.stage) return null;
  for (const key of ["attempt", "durationMs", "settledToStableMs", "settledToSerializationMs", "settledToBackgroundAckMs", "acknowledgmentDurationMs", "projectPersistenceMs", "canvasAckMs", "stableWaitMs", "waitDurationMs", "stableChecks", "requiredStableChecks", "imageCount"]) {
    if (typeof trace[key] === "number" && Number.isFinite(trace[key]) && trace[key] >= 0) entry[key] = Math.round(trace[key]);
  }
  if (typeof trace.status === "number" && Number.isFinite(trace.status)) entry.status = Math.round(trace.status);
  for (const key of ["outcome", "errorCode", "responseCode"]) {
    if (key === "outcome" && RETURN_TRACE_OUTCOMES.has(trace[key])) entry[key] = trace[key];
    else if (key !== "outcome" && typeof trace[key] === "string" && /^[A-Za-z0-9._:-]{1,80}$/.test(trace[key])) entry[key] = trace[key];
  }
  if (typeof trace.canvasQueued === "boolean") entry.canvasQueued = trace.canvasQueued;
  if (typeof trace.generationSettled === "boolean") entry.generationSettled = trace.generationSettled;
  return entry;
}

function returnTraceFromBackgroundDiagnostic(src, msg, data) {
  if (src !== "bg" || !data || typeof data !== "object") return null;
  if (msg === "结果持久化阶段失败") {
    const errorCode = data.reason || data.errorCode || "PROJECT_PERSIST_FAILED";
    const trace = {
      deliveryId: data.deliveryId,
      stage: "project-persist",
      durationMs: data.durationMs,
      outcome: "error",
      errorCode
    };
    if (data.errorCode && data.errorCode !== errorCode) trace.responseCode = data.errorCode;
    return trace;
  }
  if (msg === "结果画布回执阶段失败") {
    const errorCode = data.reason || data.errorCode || "CANVAS_BROADCAST_FAILED";
    const trace = {
      deliveryId: data.deliveryId,
      stage: "canvas-ack",
      durationMs: data.durationMs,
      outcome: "error",
      errorCode
    };
    if (data.errorCode && data.errorCode !== errorCode) trace.responseCode = data.errorCode;
    return trace;
  }
  return null;
}

function scrubDiagnosticText(value) {
  return value.replace(/https?:\/\/[^\s"']+/gi, "[站点地址]").replace(/data:[^\s]+/gi, "[数据]");
}

function safeDiagnosticValue(value, depth = 0) {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return scrubDiagnosticText(value).slice(0, 500);
  if (depth >= 2) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => safeDiagnosticValue(item, depth + 1));
  if (typeof value === "object") {
    const result = {};
    for (const key of Object.keys(value).slice(0, 30)) {
      if (/url|cookie|token|credential|account|authorization|base64|prompt$|responseText|^text$|^html$|^content$|^title$/i.test(key)) continue;
      result[key] = safeDiagnosticValue(value[key], depth + 1);
    }
    return result;
  }
  return String(value).slice(0, 500);
}

/** 把缓冲区里的日志一次性合并落盘。 */
function flushDiagnostics() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = 0;
  }
  if (!buffer.length) return writeQueue;
  const batch = buffer;
  buffer = [];
  writeQueue = writeQueue
    .catch(() => undefined)
    .then(() => storageGet("local", JSB_DIAG_KEY))
    .then((stored) => {
      const list = Array.isArray(stored?.[JSB_DIAG_KEY]) ? stored[JSB_DIAG_KEY] : [];
      return storageSet("local", { [JSB_DIAG_KEY]: [...list, ...batch].slice(-DIAG_KEEP) });
    })
    .catch(() => {});
  return writeQueue;
}

export function jsbDiagWrite(src, msg, data) {
  buffer.push({
    t: new Date().toLocaleTimeString("zh-CN", { hour12: false }) + "." + String(Date.now() % 1e3).padStart(3, "0"),
    src: String(src || "").slice(0, 40),
    msg: scrubDiagnosticText(String(msg || "")).slice(0, 240),
    data: safeDiagnosticValue(data ?? null)
  });
  if (!flushTimer) flushTimer = setTimeout(flushDiagnostics, FLUSH_DELAY_MS);
  const returnTrace = returnTraceFromBackgroundDiagnostic(src, msg, data);
  if (returnTrace) void jsbReturnTraceWrite(returnTrace);
  return writeQueue;
}

/** 立即落盘（导出诊断前调用，保证最新日志不会丢）。 */
export function flushDiagnosticsNow() {
  return flushDiagnostics();
}

/** 读取已持久化的诊断日志，供「导出诊断」使用。 */
export async function readDiagnostics() {
  await flushDiagnostics();
  const stored = await storageGet("local", JSB_DIAG_KEY).catch(() => ({}));
  return Array.isArray(stored?.[JSB_DIAG_KEY]) ? stored[JSB_DIAG_KEY] : [];
}

export function jsbReturnTraceWrite(trace) {
  const entry = safeReturnTraceEntry(trace);
  if (!entry) return returnTraceWriteQueue;
  returnTraceWriteQueue = returnTraceWriteQueue
    .catch(() => undefined)
    .then(() => storageGet("local", JSB_RETURN_TRACE_KEY))
    .then((stored) => {
      const list = Array.isArray(stored?.[JSB_RETURN_TRACE_KEY]) ? stored[JSB_RETURN_TRACE_KEY] : [];
      return storageSet("local", { [JSB_RETURN_TRACE_KEY]: [...list, entry].slice(-RETURN_TRACE_KEEP) });
    })
    .catch(() => {});
  return returnTraceWriteQueue;
}

export async function readReturnTraceDiagnostics() {
  await returnTraceWriteQueue;
  const stored = await storageGet("local", JSB_RETURN_TRACE_KEY).catch(() => ({}));
  return Array.isArray(stored?.[JSB_RETURN_TRACE_KEY]) ? stored[JSB_RETURN_TRACE_KEY] : [];
}

function safeFailureDiagEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const now = Date.now();
  const safe = {
    at: now,
    t: new Date(now).toLocaleTimeString("zh-CN", { hour12: false }) + "." + String(now % 1e3).padStart(3, "0")
  };
  for (const [key, maxLen] of [
    ["src", 40],
    ["stage", 64],
    ["reason", 80],
    ["provider", 40],
    ["projectId", 120],
    ["taskId", 120],
    ["runId", 120],
    ["deliveryId", 120],
    ["tabUrl", 300],
    ["expectedUrl", 300],
    ["detail", 240]
  ]) {
    if (typeof entry[key] === "string" && entry[key]) safe[key] = entry[key].slice(0, maxLen);
  }
  if (typeof entry.attempt === "number" && Number.isFinite(entry.attempt)) safe.attempt = Math.round(entry.attempt);
  if (typeof entry.recoverable === "boolean") safe.recoverable = entry.recoverable;
  return safe;
}

export function jsbFailureDiagWrite(entry) {
  const safe = safeFailureDiagEntry(entry);
  if (!safe) return failureDiagWriteQueue;
  failureDiagWriteQueue = failureDiagWriteQueue
    .catch(() => undefined)
    .then(() => storageGet("local", JSB_FAILURE_DIAG_KEY))
    .then((stored) => {
      const list = Array.isArray(stored?.[JSB_FAILURE_DIAG_KEY]) ? stored[JSB_FAILURE_DIAG_KEY] : [];
      return storageSet("local", { [JSB_FAILURE_DIAG_KEY]: [...list, safe].slice(-FAILURE_DIAG_KEEP) });
    })
    .catch(() => {});
  return failureDiagWriteQueue;
}

export async function readFailureDiagnostics() {
  await failureDiagWriteQueue;
  const stored = await storageGet("local", JSB_FAILURE_DIAG_KEY).catch(() => ({}));
  return Array.isArray(stored?.[JSB_FAILURE_DIAG_KEY]) ? stored[JSB_FAILURE_DIAG_KEY] : [];
}

export const DIAGNOSTIC_STORAGE_KEY = JSB_DIAG_KEY;
export const FAILURE_DIAGNOSTIC_STORAGE_KEY = JSB_FAILURE_DIAG_KEY;
