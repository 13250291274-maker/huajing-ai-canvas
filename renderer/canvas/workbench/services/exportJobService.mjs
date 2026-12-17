const MAX_CHUNK_BYTES = 1024 * 1024;

function abortError() {
  const error = new Error("导出已取消。");
  error.name = "AbortError";
  return error;
}

export function createExportJobService({ bridge = globalThis.jsbDesktop, readAsset, chunkSize = MAX_CHUNK_BYTES } = {}) {
  if (!bridge) throw new TypeError("桌面导出服务不可用。");
  if (typeof readAsset !== "function") throw new TypeError("结果读取服务不可用。");
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1 || chunkSize > MAX_CHUNK_BYTES) {
    throw new RangeError("单次读取不能超过 1 MiB。");
  }

  async function run(plan, { signal, onProgress } = {}) {
    if (!plan || plan.valid !== true || !Array.isArray(plan.items)) {
      return { status: "rejected", error: "请先处理缺失结果或修正导出计划。" };
    }
    if (typeof onProgress !== "undefined" && typeof onProgress !== "function") {
      return { status: "rejected", error: "进度接收方式无效。" };
    }

    let jobId = null;
    let progressListenerId = null;
    let cancellationRequested = false;
    let cancellationPromise = null;
    const progress = (event) => {
      try { onProgress?.(event); } catch { /* A view listener cannot interrupt the file transfer. */ }
    };
    const cancel = (reason) => {
      if (!jobId) return Promise.resolve({ status: "cancelled" });
      if (!cancellationPromise) cancellationPromise = Promise.resolve(bridge.cancelWorkbenchExport(jobId, reason));
      return cancellationPromise;
    };
    const onAbort = () => {
      cancellationRequested = true;
      void cancel("user-cancelled").catch(() => {});
    };
    const ensureActive = () => {
      if (cancellationRequested || signal?.aborted) throw abortError();
    };

    if (typeof bridge.onWorkbenchExportProgress === "function") {
      progressListenerId = bridge.onWorkbenchExportProgress(event => {
        if (event?.exportId !== plan.exportId || (jobId && event.jobId !== jobId)) return;
        progress(event);
      });
    }
    signal?.addEventListener?.("abort", onAbort, { once: true });
    try {
      ensureActive();
      progress({ phase: "preparing", itemCount: plan.items.length, totalBytes: plan.items.reduce((total, item) => total + item.size, 0) });
      const started = await bridge.beginWorkbenchExport(plan);
      if (started?.status === "cancelled") return { status: "cancelled" };
      if (started?.status !== "started" || typeof started.jobId !== "string" || !started.jobId) {
        return { status: "failed", error: started?.error || "无法开始导出。" };
      }
      jobId = started.jobId;
      ensureActive();

      let completedBytes = 0;
      const totalBytes = plan.items.reduce((total, item) => total + item.size, 0);
      for (const [itemIndex, item] of plan.items.entries()) {
        ensureActive();
        if (typeof item?.assetId !== "string" || !item.assetId || !Number.isSafeInteger(item.size) || item.size < 0) {
          throw new Error("导出计划中的结果信息无效。");
        }
        progress({ jobId, phase: "reading", itemIndex, assetId: item.assetId, completedBytes, totalBytes });
        const asset = await readAsset(item.assetId, item);
        if (!asset || typeof asset.slice !== "function" || !Number.isSafeInteger(asset.size) || asset.size !== item.size) {
          throw new Error(`结果“${item.assetId}”已缺失或与确认时不同。`);
        }
        for (let offset = 0; offset < item.size; offset += chunkSize) {
          ensureActive();
          const chunkBlob = asset.slice(offset, Math.min(item.size, offset + chunkSize));
          if (!chunkBlob || typeof chunkBlob.arrayBuffer !== "function") throw new Error("结果分块读取失败。");
          const chunk = new Uint8Array(await chunkBlob.arrayBuffer());
          if (!chunk.byteLength || chunk.byteLength > chunkSize || chunk.byteLength !== Math.min(chunkSize, item.size - offset)) {
            throw new Error("结果分块大小不正确。");
          }
          ensureActive();
          const acknowledgement = await bridge.writeWorkbenchExportChunk(jobId, item.assetId, offset, chunk);
          if (acknowledgement?.status === "failed") throw new Error(acknowledgement.error || "结果写入失败。");
          if (acknowledgement?.accepted !== true || acknowledgement.nextOffset !== offset + chunk.byteLength) {
            throw new Error("主进程没有确认结果分块。");
          }
          completedBytes += chunk.byteLength;
          progress({ jobId, phase: "writing", itemIndex, assetId: item.assetId, completedBytes, totalBytes });
        }
        ensureActive();
        const finished = await bridge.finishWorkbenchExportAsset(jobId, item.assetId);
        if (finished?.accepted !== true) throw new Error(`结果“${item.assetId}”校验失败。`);
        progress({ jobId, phase: "writing", completedItems: itemIndex + 1, completedBytes, totalBytes });
      }
      ensureActive();
      progress({ jobId, phase: "verifying", completedBytes, totalBytes });
      const completed = await bridge.finishWorkbenchExport(jobId);
      if (!new Set(["completed", "completed-partial"]).has(completed?.status)) {
        if (completed?.status === "cancelled") return { status: "cancelled", partial: true, jobId };
        return { status: "failed", partial: Boolean(jobId), jobId, error: completed?.error || "导出尚未完成校验。" };
      }
      progress({ jobId, phase: "completed", completedBytes, totalBytes });
      return completed;
    } catch (error) {
      if (jobId) {
        try { await cancel(error?.name === "AbortError" ? "user-cancelled" : "transfer-failed"); } catch { /* Preserve the original transfer error. */ }
      }
      if (error?.name === "AbortError" || cancellationRequested || signal?.aborted) {
        return { status: "cancelled", jobId, partial: Boolean(jobId) };
      }
      return { status: "failed", jobId, partial: Boolean(jobId), error: error instanceof Error ? error.message : String(error) };
    } finally {
      signal?.removeEventListener?.("abort", onAbort);
      if (progressListenerId !== null && typeof bridge.removeWorkbenchExportProgress === "function") {
        bridge.removeWorkbenchExportProgress(progressListenerId);
      }
    }
  }

  return Object.freeze({ run });
}
