/* Restore result preview URLs after the persisted event races the asset read. */
(function (global) {
  "use strict";

  const MAX_READ_ATTEMPTS = 3;
  const RETRY_DELAY_MS = 100;

  function hasText(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function isDiagnosticId(value) {
    return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
  }

  function sleep(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function recordRefreshDiagnostic(stage, details = {}) {
    const diagnostic = { at: Date.now(), stage };
    for (const key of [
      "projectId",
      "taskId",
      "runId",
      "deliveryId",
      "persisted",
      "projectMatches",
      "imageCount",
      "resultCount",
      "taskResultCount",
      "variantResultCount",
      "loadedResultCount",
      "recovered",
      "missingResultAssetUrls",
      "errorName",
      "attempt",
      "durationMs",
      "queueWaitMs",
      "refreshDurationMs"
    ]) {
      const value = details[key];
      if ((key === "projectId" || key === "taskId" || key === "runId" || key === "deliveryId")
        && isDiagnosticId(value)
        || typeof value === "boolean"
        || typeof value === "number" && Number.isFinite(value) && value >= 0
        || key === "errorName" && typeof value === "string" && /^[A-Za-z][A-Za-z0-9]*Error$/.test(value)) {
        diagnostic[key] = value;
      }
    }
    global.__jsbCanvasResultPreviewDiagnostic = diagnostic;
    if (diagnostic.projectId && diagnostic.taskId && diagnostic.deliveryId) {
      global.__jsbCanvasRefreshQueueContext = {
        projectId: diagnostic.projectId,
        taskId: diagnostic.taskId,
        runId: diagnostic.runId,
        deliveryId: diagnostic.deliveryId
      };
      try {
        const sendMessage = global.chrome?.runtime?.sendMessage;
        if (typeof sendMessage === "function") {
          Promise.resolve(sendMessage.call(global.chrome.runtime, {
            type: "RESULT_PREVIEW_DIAGNOSTIC",
            projectId: diagnostic.projectId,
            taskId: diagnostic.taskId,
            ...(diagnostic.runId ? { runId: diagnostic.runId } : {}),
            deliveryId: diagnostic.deliveryId,
            diagnostic
          })).catch(() => {});
        }
      } catch {
      }
    }
    try {
      const storage = global.chrome?.storage?.local;
      if (typeof storage?.set === "function") {
        Promise.resolve(storage.set({ jsbCanvasResultPreviewDiagnostic: diagnostic })).catch(() => {});
      }
    } catch {
    }
  }

  function resultNodes(project, message, count) {
    const nodes = project?.graph?.nodes;
    if (!Array.isArray(nodes)) return [];
    const variantNodes = nodes.filter((node) => node?.kind === "result"
      && node.variantTaskId === message.taskId
      && (!hasText(message.deliveryId) || node.variantDeliveryId === message.deliveryId)
      && (!hasText(message.runId) || node.variantRunId === message.runId));
    if (variantNodes.length) return variantNodes.slice(-count);
    return nodes.filter((node) => node?.kind === "result" && node.taskId === message.taskId).slice(-count);
  }

  function blobFromRecord(record) {
    if (typeof Blob !== "undefined" && record instanceof Blob) return record;
    if (typeof Blob !== "undefined" && record?.blob instanceof Blob) return record.blob;
    return null;
  }

  function blobFromImage(image) {
    if (typeof Blob === "undefined" || typeof global.atob !== "function"
      || typeof image?.base64 !== "string" || !image.base64
      || typeof image.mimeType !== "string" || !/^image\//.test(image.mimeType)) return null;
    try {
      const binary = global.atob(image.base64);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      return new Blob([bytes], { type: image.mimeType });
    } catch {
      return null;
    }
  }

  async function persistRecoveredAsset(assetId, blob, assets) {
    if (typeof assets.add !== "function") return;
    try {
      await assets.add({ id: assetId, blob, createdAt: Date.now() });
    } catch (error) {
      recordRefreshDiagnostic("asset-persist-failed", {
        errorName: typeof error?.name === "string" ? error.name : "Error"
      });
    }
  }

  async function recoverMissingResultAssets(project, message, assetUrls, assets) {
    if (!project || !hasText(project.id)
      || !message || message.type !== "TASK_RESULT"
      || message.projectId !== project.id || !hasText(message.taskId)
      || message.persisted !== true || !Array.isArray(message.images)
      || message.images.length === 0 || !assetUrls
      || typeof assetUrls !== "object" || !assets
      || typeof assets.get !== "function") return false;

    const nodes = resultNodes(project, message, message.images.length);
    if (nodes.length !== message.images.length) return false;

    const recoveryStartedAt = Date.now();
    const deliveryContext = {
      projectId: message.projectId,
      taskId: message.taskId,
      runId: message.runId,
      deliveryId: message.deliveryId
    };
    recordRefreshDiagnostic("asset-recovery-started", deliveryContext);
    let recovered = false;
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const assetId = node?.assetId;
      if (!hasText(assetId) || assetUrls[assetId]) continue;

      let blob = null;
      let recoveredFromPayload = false;
      for (let attempt = 0; attempt < MAX_READ_ATTEMPTS; attempt += 1) {
        if (attempt > 0) await sleep(RETRY_DELAY_MS);
        let record;
        try {
          record = await assets.get(assetId);
        } catch (error) {
          recordRefreshDiagnostic("asset-read-failed", {
            ...deliveryContext,
            attempt: attempt + 1,
            errorName: typeof error?.name === "string" ? error.name : "Error"
          });
          continue;
        }
        blob = blobFromRecord(record);
        if (!blob) {
          recordRefreshDiagnostic("asset-read-missing", { ...deliveryContext, attempt: attempt + 1 });
          continue;
        }
        recordRefreshDiagnostic("asset-read-succeeded", { ...deliveryContext, attempt: attempt + 1 });
        break;
      }

      if (!blob) {
        blob = blobFromImage(message.images[index]);
        recoveredFromPayload = !!blob;
      }
      if (!blob) continue;
      const createObjectURL = global.URL?.createObjectURL;
      if (typeof createObjectURL !== "function" || assetUrls[assetId]) continue;
      if (recoveredFromPayload) await persistRecoveredAsset(assetId, blob, assets);
      assetUrls[assetId] = createObjectURL(blob);
      recovered = true;
    }
    recordRefreshDiagnostic("asset-recovery-completed", {
      ...deliveryContext,
      recovered,
      durationMs: Math.max(0, Date.now() - recoveryStartedAt)
    });
    return recovered;
  }

  const api = { recoverMissingResultAssets, recordRefreshDiagnostic };
  global.__jsbResultAssetRecoveryPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
