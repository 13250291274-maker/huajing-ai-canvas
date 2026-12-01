const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const DEFAULT_MAX_OUTPUT_PIXELS = 16_000_000;
const DEFAULT_MAX_WORKING_BYTES = 256 * 1024 * 1024;
const BYTES_PER_PIXEL = 4;
const PNG_ENCODER_RESERVE_BYTES_PER_PIXEL = 9; // RGBA encoder scratch plus a filtered PNG byte-stream allowance.
const PNG_HASH_BUFFER_BYTES_PER_PIXEL = 5;
const PNG_FIXED_RESERVE_BYTES = 64 * 1024;

function requiredFunction(value, label) {
  if (typeof value !== "function") throw new TypeError(`${label}不可用。`);
}

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}无效。`);
  return value.trim();
}

function requiredRevision(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${label}无效。`);
  return value;
}

function requiredDimension(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${label}无效。`);
  return value;
}

function requiredRect(rect, label, sourceWidth, sourceHeight) {
  if (!rect || typeof rect !== "object" || Array.isArray(rect)) throw new TypeError(`${label}无效。`);
  const { x, y, width, height } = rect;
  for (const [value, part] of [[x, "x"], [y, "y"], [width, "width"], [height, "height"]]) {
    if (!Number.isSafeInteger(value)) throw new TypeError(`${label}.${part}无效。`);
  }
  if (x < 0 || y < 0 || width < 1 || height < 1 || x + width > sourceWidth || y + height > sourceHeight) {
    throw new RangeError(`${label}必须在原图范围内。`);
  }
  return { x, y, width, height };
}

function sameRect(left, right) {
  return left?.x === right?.x && left?.y === right?.y
    && left?.width === right?.width && left?.height === right?.height;
}

function overlaps(left, right) {
  return left.x < right.x + right.width && right.x < left.x + left.width
    && left.y < right.y + right.height && right.y < left.y + left.height;
}

function equalSelection(left, right) {
  if (!left || !right || left.type !== right.type) return false;
  const fields = left.type === "candidate"
    ? ["assetId", "runId", "deliveryId", "resultId", "sha256"]
    : ["assetId", "sha256"];
  return fields.every((field) => left[field] === right[field]);
}

function makeAbortError() {
  const error = new Error("合成已取消。");
  error.name = "AbortError";
  return error;
}

function isAbort(error, signal) {
  return error?.name === "AbortError" || signal?.aborted === true;
}

function makeWorker() {
  if (typeof globalThis.Worker !== "function") {
    throw new Error("当前环境不支持独立 Worker，无法安全合成图像。");
  }
  return new globalThis.Worker(new URL("../workers/compositionWorker.mjs", import.meta.url), { type: "module" });
}

function fingerprintHash(result) {
  const hash = typeof result === "string" ? result : result?.sha256;
  if (typeof hash !== "string" || !SHA256_PATTERN.test(hash.toLowerCase())) {
    throw new TypeError("素材 SHA-256 摘要无效。");
  }
  return hash.toLowerCase();
}

function knownCoreReceipt(result) {
  if (!result || typeof result !== "object" || result.found === false) return false;
  return !new Set(["unknown", "pending", "not_found", "missing", "failed", "error"]).has(String(result.status || "").toLowerCase());
}

function validateOptions({ mode, featherWidth, signal, onProgress }) {
  if (mode !== "strict" && mode !== "context") throw new TypeError("mode 必须是 strict 或 context。");
  if (!Number.isSafeInteger(featherWidth) || featherWidth < 0 || featherWidth > 4096) {
    throw new RangeError("featherWidth 必须是 0 到 4096 之间的整数。");
  }
  if (mode === "context" && featherWidth === 0) throw new RangeError("context 模式的 featherWidth 必须大于 0。");
  if (signal != null && (typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function")) {
    throw new TypeError("AbortSignal 无效。");
  }
  if (onProgress != null && typeof onProgress !== "function") throw new TypeError("进度接收方式无效。");
}

function normalizedSelection(job, tile, tileId) {
  const selection = tile.selection;
  if (selection?.type === "candidate" || selection?.type === "original") return selection;
  if (selection && typeof selection === "object" && !Array.isArray(selection)
    && (Object.hasOwn(selection, "candidateAssetId") || Object.hasOwn(selection, "keepOriginal"))) {
    if (selection.keepOriginal === true) {
      return { type: "original", assetId: job.sourceAssetId, sha256: job.sourceHash };
    }
    const candidateAssetId = selection.candidateAssetId;
    if (typeof candidateAssetId !== "string" || !candidateAssetId.trim()) {
      throw new TypeError(`瓦片“${tileId}”没有明确的候选选择或原图保留选择。`);
    }
    const candidate = (Array.isArray(tile.candidates) ? tile.candidates : [])
      .find((item) => item?.assetId === candidateAssetId);
    if (!candidate) throw new RangeError(`瓦片“${tileId}”所选候选“${candidateAssetId}”不存在或已失效。`);
    return {
      type: "candidate",
      assetId: candidate.assetId,
      runId: candidate.runId,
      deliveryId: candidate.deliveryId,
      resultId: candidate.resultId,
      sha256: candidate.sha256
    };
  }
  return selection;
}

function freezeTiles(job, sourceWidth, sourceHeight, tiles) {
  if (!Array.isArray(tiles) || tiles.length < 1 || tiles.length > 16) throw new RangeError("作业必须包含 1 到 16 个瓦片。");
  let coveredPixels = 0n;
  const snapshots = [];
  const tileIds = new Set();

  for (const tile of tiles) {
    const tileId = requiredText(tile?.tileId, "瓦片编号");
    if (tileIds.has(tileId)) throw new RangeError("瓦片编号不能重复。");
    tileIds.add(tileId);
    const coreRect = requiredRect(tile.coreRect, "coreRect", sourceWidth, sourceHeight);
    const expandedRect = requiredRect(tile.expandedRect, "expandedRect", sourceWidth, sourceHeight);
    const contentRect = requiredRect(tile.contentRect, "contentRect", expandedRect.width, expandedRect.height);
    if (expandedRect.x > coreRect.x || expandedRect.y > coreRect.y
      || expandedRect.x + expandedRect.width < coreRect.x + coreRect.width
      || expandedRect.y + expandedRect.height < coreRect.y + coreRect.height) {
      throw new RangeError("expandedRect 必须完整包含 coreRect。");
    }
    if (!sameRect(contentRect, {
      x: coreRect.x - expandedRect.x,
      y: coreRect.y - expandedRect.y,
      width: coreRect.width,
      height: coreRect.height
    })) throw new RangeError("contentRect 必须精确表示 coreRect 在 expandedRect 中的位置。");

    const rawSelection = normalizedSelection(job, tile, tileId);
    if (!rawSelection || typeof rawSelection !== "object" || Array.isArray(rawSelection)) {
      throw new TypeError(`瓦片“${tileId}”缺少明确选择。`);
    }
    let selection;
    if (rawSelection.type === "original") {
      if (rawSelection.assetId !== job.sourceAssetId || rawSelection.sha256 !== job.sourceHash) {
        throw new RangeError(`瓦片“${tileId}”的原图选择与作业原图不一致。`);
      }
      selection = { type: "original", assetId: job.sourceAssetId, sha256: job.sourceHash };
    } else if (rawSelection.type === "candidate") {
      selection = {
        type: "candidate",
        assetId: requiredText(rawSelection.assetId, `瓦片“${tileId}”候选素材编号`),
        runId: requiredText(rawSelection.runId, `瓦片“${tileId}”候选 runId`),
        deliveryId: requiredText(rawSelection.deliveryId, `瓦片“${tileId}”候选 deliveryId`),
        resultId: requiredText(rawSelection.resultId, `瓦片“${tileId}”候选 resultId`),
        sha256: requiredText(rawSelection.sha256, `瓦片“${tileId}”候选 SHA-256`).toLowerCase()
      };
      if (!SHA256_PATTERN.test(selection.sha256)) throw new TypeError(`瓦片“${tileId}”候选 SHA-256 无效。`);
      if (typeof tile.selectedForRun === "string" && tile.selectedForRun && tile.selectedForRun !== selection.runId) {
        throw new RangeError(`瓦片“${tileId}”候选 runId 与当前选择不一致。`);
      }
      const candidates = Array.isArray(tile.candidates) ? tile.candidates : [];
      const listed = candidates.some((candidate) => candidate?.assetId === selection.assetId
        && candidate.runId === selection.runId && candidate.deliveryId === selection.deliveryId
        && candidate.resultId === selection.resultId);
      if (!listed) throw new RangeError(`瓦片“${tileId}”的候选不属于当前作业结果。`);
    } else {
      throw new TypeError(`瓦片“${tileId}”选择类型必须是 candidate 或 original。`);
    }

    coveredPixels += BigInt(coreRect.width) * BigInt(coreRect.height);
    snapshots.push({
      tileId,
      inputAssetId: typeof tile.inputAssetId === "string" ? tile.inputAssetId : null,
      taskId: typeof tile.taskId === "string" ? tile.taskId : null,
      coreRect,
      expandedRect,
      contentRect,
      selection
    });
  }

  for (let index = 0; index < snapshots.length; index += 1) {
    for (let previous = 0; previous < index; previous += 1) {
      if (overlaps(snapshots[index].coreRect, snapshots[previous].coreRect)) {
        throw new RangeError("核心格坐标不能重叠。");
      }
    }
  }
  const outputPixels = BigInt(sourceWidth) * BigInt(sourceHeight);
  if (coveredPixels !== outputPixels) throw new RangeError("核心格必须完整覆盖源图。");
  return snapshots;
}

function validateCandidateMetadata(metadata, selection, jobId) {
  if (!metadata || metadata.assetId !== selection.assetId || metadata.jobId !== jobId
    || metadata.sha256 !== selection.sha256 || !Number.isSafeInteger(metadata.size) || metadata.size < 1
    || typeof metadata.mimeType !== "string" || !metadata.mimeType.toLowerCase().startsWith("image/")) {
    throw new Error(`候选图像“${selection.assetId}”的素材信息与冻结选择不一致。`);
  }
  return metadata;
}

function estimateMemory({ sourcePixels, sourceBlobBytes, candidateMetadata, tiles, mode }) {
  let maxCandidatePixels = 0;
  let maxCandidateBytes = 0;
  let maxKernelTilePixels = 0;
  for (const tile of tiles) {
    const kernelRect = mode === "context" ? tile.expandedRect : tile.coreRect;
    maxKernelTilePixels = Math.max(maxKernelTilePixels, kernelRect.width * kernelRect.height);
    const decodedRect = tile.selection.type === "candidate" && mode === "strict"
      ? tile.expandedRect
      : kernelRect;
    if (tile.selection.type === "candidate") {
      maxCandidatePixels = Math.max(maxCandidatePixels, decodedRect.width * decodedRect.height);
      maxCandidateBytes = Math.max(maxCandidateBytes, candidateMetadata.get(tile.selection.assetId).size);
    }
  }

  const pixels = BigInt(sourcePixels);
  const candidatePixels = BigInt(maxCandidatePixels);
  const kernelBytes = pixels * BigInt(BYTES_PER_PIXEL)
    + (mode === "context" ? pixels * 20n : 0n)
    + BigInt(maxKernelTilePixels) * BigInt(BYTES_PER_PIXEL);
  const sourceBitmapBytes = pixels * BigInt(BYTES_PER_PIXEL);
  const candidateBitmapBytes = candidatePixels * BigInt(BYTES_PER_PIXEL);
  const tileCanvasAndImageDataBytes = BigInt(maxKernelTilePixels) * 8n;
  const outputCanvasBytes = pixels * BigInt(BYTES_PER_PIXEL);
  const pngEncoderAndBlobBytes = pixels * BigInt(PNG_ENCODER_RESERVE_BYTES_PER_PIXEL) + BigInt(PNG_FIXED_RESERVE_BYTES);
  const outputDigestBytes = pixels * BigInt(PNG_HASH_BUFFER_BYTES_PER_PIXEL) + BigInt(PNG_FIXED_RESERVE_BYTES);
  const compressedInputsBytes = BigInt(sourceBlobBytes) + BigInt(maxCandidateBytes);
  const inputHashBuffersBytes = BigInt(sourceBlobBytes) + BigInt(maxCandidateBytes);
  const total = kernelBytes + sourceBitmapBytes + candidateBitmapBytes + tileCanvasAndImageDataBytes
    + outputCanvasBytes + pngEncoderAndBlobBytes + outputDigestBytes + compressedInputsBytes + inputHashBuffersBytes;
  return { total, kernelBytes };
}

function defaultWorkerFactory() {
  return makeWorker();
}

export function createCompositionService({
  store,
  fingerprintBlob,
  workerFactory = defaultWorkerFactory,
  saveCoreComposition,
  queryCoreComposition,
  uuid = () => globalThis.crypto?.randomUUID?.(),
  now = () => Date.now(),
  maxOutputPixels = DEFAULT_MAX_OUTPUT_PIXELS,
  maxWorkingBytes = DEFAULT_MAX_WORKING_BYTES
} = {}) {
  for (const method of ["getRefinementJob", "listRefinementTiles", "getRefinementAssetMetadata", "loadRefinementAssetBlob",
    "createCompositionAttempt", "getCompositionAttempt", "updateCompositionAttempt", "saveRefinementAsset"]) {
    requiredFunction(store?.[method], `精修存储 ${method}`);
  }
  requiredFunction(fingerprintBlob, "素材摘要服务");
  requiredFunction(workerFactory, "Worker 工厂");
  requiredFunction(saveCoreComposition, "核心合成保存服务");
  requiredFunction(queryCoreComposition, "核心合成查询服务");
  requiredFunction(uuid, "编号服务");
  requiredFunction(now, "时间服务");
  requiredDimension(maxOutputPixels, "最大输出像素数");
  requiredDimension(maxWorkingBytes, "最大工作内存");

  function emitProgress(onProgress, event) {
    try { onProgress?.(event); } catch { /* A UI progress listener cannot interrupt composition. */ }
  }

  async function patchAttempt(compositionId, patch) {
    const current = await store.getCompositionAttempt(compositionId);
    if (!current) throw new Error("合成尝试已不存在。");
    return store.updateCompositionAttempt(compositionId, current.revision, { ...patch, updatedAt: now() });
  }

  async function markAttempt(compositionId, status, error) {
    try {
      const current = await store.getCompositionAttempt(compositionId);
      if (!current || ["saved", "stale"].includes(current.status)) return current;
      const patch = { status, ...(error ? { error: error.message } : {}) };
      return await store.updateCompositionAttempt(compositionId, current.revision, { ...patch, updatedAt: now() });
    } catch {
      return null;
    }
  }

  async function loadAndCheckBlob(assetId, expectedHash, label, expectedSize) {
    const blob = await store.loadRefinementAssetBlob(assetId);
    if (!blob || typeof blob.arrayBuffer !== "function" || !Number.isSafeInteger(blob.size) || blob.size < 1) {
      throw new Error(`${label}不可读取。`);
    }
    if (expectedSize !== undefined && blob.size !== expectedSize) throw new Error(`${label}大小与素材信息不一致。`);
    const actualHash = fingerprintHash(await fingerprintBlob(blob));
    if (actualHash !== expectedHash) throw new Error(`${label}摘要与冻结选择不一致。`);
    return blob;
  }

  async function currentSnapshotMatches(jobId, attempt) {
    const currentJob = await store.getRefinementJob(jobId);
    const currentTiles = await store.listRefinementTiles(jobId);
    return frozenStateMatches(currentJob, currentTiles, attempt);
  }

  function frozenStateMatches(currentJob, currentTiles, attempt) {
    if (!currentJob || currentJob.sourceHash !== attempt.sourceHash
      || currentJob.planRevision !== attempt.planRevision
      || currentJob.selectionRevision !== attempt.selectionRevision
      || !Array.isArray(currentTiles) || currentTiles.length !== attempt.tiles.length) return false;
    const byId = new Map(currentTiles.map((tile) => [tile?.tileId, tile]));
    return attempt.tiles.every((snapshot) => {
      const tile = byId.get(snapshot.tileId);
      if (!tile) return false;
      let selection;
      try {
        selection = normalizedSelection(currentJob, tile, snapshot.tileId);
      } catch {
        return false;
      }
      return equalSelection(selection, snapshot.selection)
        && sameRect(tile.coreRect, snapshot.coreRect)
        && sameRect(tile.expandedRect, snapshot.expandedRect)
        && sameRect(tile.contentRect, snapshot.contentRect);
    });
  }

  async function markStale(compositionId) {
    await markAttempt(compositionId, "stale", new Error("作业选择、计划或原图已变化，预览已过期。"));
    throw new Error("作业选择、计划或原图已变化，预览已过期。");
  }

  function runWorker({ attempt, sourceBlob, options, candidateMetadata, signal, onProgress, maxKernelBytes }) {
    return new Promise((resolve, reject) => {
      let worker;
      let settled = false;
      const requestId = attempt.compositionId;
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener?.("abort", onAbort);
        try { worker?.terminate?.(); } catch { /* Worker cleanup cannot replace the composition result. */ }
        if (error) reject(error);
        else resolve(result);
      };
      const onAbort = () => finish(makeAbortError());
      const post = (message) => {
        if (settled || signal?.aborted) return;
        worker.postMessage(message);
      };
      const handleAssetRequest = async (message) => {
        try {
          const frozenTile = attempt.tiles.find((tile) => tile.tileId === message.tileId);
          if (!frozenTile || frozenTile.selection.type !== "candidate"
            || frozenTile.selection.assetId !== message.assetId || frozenTile.selection.sha256 !== message.sha256) {
            throw new Error("Worker 请求的候选不属于当前冻结预览。");
          }
          emitProgress(onProgress, {
            phase: "loading-candidate", completedTiles: attempt.tiles.findIndex((tile) => tile.tileId === message.tileId),
            totalTiles: attempt.tiles.length, tileId: message.tileId, assetId: message.assetId
          });
          const metadata = candidateMetadata.get(message.assetId);
          const blob = await loadAndCheckBlob(message.assetId, frozenTile.selection.sha256, `候选图像“${message.assetId}”`, metadata.size);
          if (settled || signal?.aborted) return;
          post({ type: "asset-response", requestId, tileId: message.tileId, assetId: message.assetId, blob });
        } catch (error) {
          try {
            post({
              type: "asset-error", requestId, tileId: message.tileId,
              name: error instanceof Error ? error.name : "Error",
              message: error instanceof Error ? error.message : String(error)
            });
          } catch (postError) {
            finish(postError);
          }
        }
      };

      try {
        if (signal?.aborted) throw makeAbortError();
        worker = workerFactory();
        if (!worker || typeof worker.postMessage !== "function" || typeof worker.terminate !== "function") {
          throw new TypeError("Worker 工厂返回了无效 Worker。");
        }
        worker.onmessage = (event) => {
          const message = event?.data;
          if (!message || message.requestId !== requestId || settled) return;
          if (message.type === "progress") {
            emitProgress(onProgress, message.progress);
          } else if (message.type === "asset-request") {
            void handleAssetRequest(message);
          } else if (message.type === "error") {
            finish(Object.assign(new Error(message.message || "Worker 合成失败。"), { name: message.name || "Error" }));
          } else if (message.type === "result") {
            if (!message.blob || message.blob.type !== "image/png" || message.blob.size < 1
              || message.width !== attempt.sourceWidth || message.height !== attempt.sourceHeight) {
              finish(new Error("Worker 未返回有效 PNG Blob。"));
            } else {
              finish(null, message.blob);
            }
          }
        };
        worker.onerror = (event) => {
          const error = event?.error instanceof Error
            ? event.error
            : new Error(event?.message || "Worker 合成失败。");
          finish(error);
        };
        signal?.addEventListener?.("abort", onAbort, { once: true });
        if (signal?.aborted) return onAbort();
        post({
          type: "compose", requestId,
          sourceBlob,
          sourceWidth: attempt.sourceWidth,
          sourceHeight: attempt.sourceHeight,
          tiles: attempt.tiles,
          options: { ...options, maxOutputPixels, maxWorkingBytes: maxKernelBytes }
        });
      } catch (error) {
        finish(error);
      }
    });
  }

  async function preview(jobId, { mode = "strict", featherWidth = 0, signal, onProgress } = {}) {
    requiredText(jobId, "精修作业编号");
    validateOptions({ mode, featherWidth, signal, onProgress });
    const job = await store.getRefinementJob(jobId);
    if (!job || job.jobId !== jobId) throw new Error("精修作业不存在。");
    const sourceAssetId = requiredText(job.sourceAssetId, "作业原图编号");
    const sourceHash = requiredText(job.sourceHash, "作业原图 SHA-256").toLowerCase();
    if (!SHA256_PATTERN.test(sourceHash)) throw new TypeError("作业原图 SHA-256 无效。");
    const sourceWidth = requiredDimension(job.sourceWidth, "源图宽度");
    const sourceHeight = requiredDimension(job.sourceHeight, "源图高度");
    const planRevision = requiredRevision(job.planRevision, "计划版本");
    const selectionRevision = requiredRevision(job.selectionRevision, "选择版本");
    const tiles = freezeTiles(job, sourceWidth, sourceHeight, await store.listRefinementTiles(jobId));
    if (mode === "context" && !tiles.some((tile, index) => tiles.slice(0, index).some((prior) => overlaps(tile.expandedRect, prior.expandedRect)))) {
      throw new RangeError("context 模式要求至少两个 expandedRect 存在面积重叠。");
    }

    const candidateMetadata = new Map();
    for (const tile of tiles) {
      if (tile.selection.type !== "candidate" || candidateMetadata.has(tile.selection.assetId)) continue;
      const metadata = validateCandidateMetadata(await store.getRefinementAssetMetadata(tile.selection.assetId), tile.selection, jobId);
      candidateMetadata.set(tile.selection.assetId, metadata);
    }
    const sourceMetadata = await store.getRefinementAssetMetadata(sourceAssetId);
    if (!sourceMetadata || sourceMetadata.assetId !== sourceAssetId || sourceMetadata.jobId !== jobId
      || sourceMetadata.sha256 !== sourceHash || !Number.isSafeInteger(sourceMetadata.size) || sourceMetadata.size < 1) {
      throw new Error("作业原图素材信息与冻结摘要不一致。");
    }

    const compositionId = requiredText(uuid(), "合成编号");
    const attempt = await store.createCompositionAttempt({
      compositionId,
      jobId,
      status: "preparing",
      sourceAssetId,
      sourceHash,
      sourceWidth,
      sourceHeight,
      planRevision,
      selectionRevision,
      mode,
      featherWidth,
      tiles,
      createdAt: now(),
      updatedAt: now()
    });

    try {
      emitProgress(onProgress, { phase: "preparing", compositionId, totalTiles: tiles.length });
      if (signal?.aborted) throw makeAbortError();

      const outputPixelsBig = BigInt(sourceWidth) * BigInt(sourceHeight);
      if (outputPixelsBig > BigInt(maxOutputPixels)) {
        throw new RangeError(`输出像素数超过限制 ${maxOutputPixels}。`);
      }
      const sourcePixels = Number(outputPixelsBig);
      const estimate = estimateMemory({
        sourcePixels,
        sourceBlobBytes: sourceMetadata.size,
        candidateMetadata,
        tiles,
        mode
      });
      if (estimate.total > BigInt(maxWorkingBytes)) {
        throw new RangeError(`预计工作内存 ${estimate.total} 字节超过限制 ${maxWorkingBytes} 字节。`);
      }
      const externalBytes = estimate.total - estimate.kernelBytes;
      const maxKernelBytes = Number(BigInt(maxWorkingBytes) - externalBytes);
      if (!Number.isSafeInteger(maxKernelBytes) || maxKernelBytes < 1) {
        throw new RangeError(`预计工作内存 ${estimate.total} 字节超过限制 ${maxWorkingBytes} 字节。`);
      }
      const sourceBlob = await loadAndCheckBlob(sourceAssetId, sourceHash, "作业原图", sourceMetadata.size);

      const outputBlob = await runWorker({
        attempt,
        sourceBlob,
        options: { mode, featherWidth },
        candidateMetadata,
        signal,
        onProgress,
        maxKernelBytes
      });
      if (signal?.aborted) throw makeAbortError();
      const outputHash = fingerprintHash(await fingerprintBlob(outputBlob));
      if (!await currentSnapshotMatches(jobId, attempt)) return await markStale(compositionId);

      const previewAssetId = `comp-${compositionId}`;
      const asset = {
        assetId: previewAssetId,
        jobId,
        role: "composition",
        sha256: outputHash,
        size: outputBlob.size,
        mimeType: "image/png",
        compositionId,
        sourceHash,
        planRevision,
        selectionRevision,
        mode,
        featherWidth
      };
      await store.saveRefinementAsset(asset, outputBlob);
      if (!await currentSnapshotMatches(jobId, attempt)) return await markStale(compositionId);

      const ready = await patchAttempt(compositionId, {
        status: "ready", previewAssetId, sha256: outputHash,
        width: sourceWidth, height: sourceHeight,
        estimatedWorkingBytes: Number(estimate.total), readyAt: now()
      });
      if (!await currentSnapshotMatches(jobId, ready)) return await markStale(compositionId);
      emitProgress(onProgress, { phase: "ready", compositionId, assetId: previewAssetId, sha256: outputHash });
      return { compositionId, assetId: previewAssetId, sha256: outputHash, width: sourceWidth, height: sourceHeight, status: "ready" };
    } catch (error) {
      await markAttempt(compositionId, isAbort(error, signal) ? "cancelled" : "failed", error);
      throw error;
    }
  }

  async function save(jobId, compositionId) {
    requiredText(jobId, "精修作业编号");
    requiredText(compositionId, "合成编号");
    const attempt = await store.getCompositionAttempt(compositionId);
    if (!attempt || attempt.jobId !== jobId) throw new Error("合成预览不存在或不属于当前作业。");
    if (attempt.status === "saved" && attempt.coreReceipt) return attempt.coreReceipt;

    const job = await store.getRefinementJob(jobId);
    const currentTiles = await store.listRefinementTiles(jobId);
    if (!frozenStateMatches(job, currentTiles, attempt)) return await markStale(compositionId);

    if (attempt.status === "saving") {
      const existing = await queryCoreComposition(jobId, compositionId);
      if (knownCoreReceipt(existing)) {
        await patchAttempt(compositionId, { status: "saved", coreReceipt: existing, savedAt: now() });
        return existing;
      }
      throw new Error("核心提交状态尚未确认；已保留同一合成编号，可再次查询。");
    }
    if (attempt.status !== "ready") throw new Error("只有有效的 ready 合成预览可以保存。");
    const blob = await store.loadRefinementAssetBlob(attempt.previewAssetId);
    if (!blob || blob.type !== "image/png" || blob.size < 1) throw new Error("合成预览 PNG 不可读取。");
    const saveJob = await store.getRefinementJob(jobId);
    const saveTiles = await store.listRefinementTiles(jobId);
    if (!frozenStateMatches(saveJob, saveTiles, attempt)) return await markStale(compositionId);

    const saving = await patchAttempt(compositionId, { status: "saving", coreCompositionId: compositionId, savingAt: now() });
    let receipt;
    let submitError;
    try {
      receipt = await saveCoreComposition({ job: saveJob, attempt: saving, blob });
    } catch (error) {
      submitError = error;
    }
    if (!knownCoreReceipt(receipt)) {
      let queried;
      try {
        queried = await queryCoreComposition(jobId, compositionId);
      } catch (queryError) {
        throw submitError || queryError;
      }
      if (!knownCoreReceipt(queried)) {
        throw submitError || new Error("核心提交状态尚未确认；为避免重复保存，未重新提交合成。");
      }
      receipt = queried;
    }
    if (receipt.compositionId && receipt.compositionId !== compositionId) {
      throw new Error("核心合成回执编号与当前预览不一致。");
    }
    await patchAttempt(compositionId, { status: "saved", coreReceipt: receipt, savedAt: now() });
    return receipt;
  }

  async function computeDiffHeatmap(jobId, compositionId, { threshold = 16, signal } = {}) {
    requiredText(jobId, "精修作业编号");
    requiredText(compositionId, "合成预览编号");
    if (signal != null && (typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function")) {
      throw new TypeError("AbortSignal 无效。");
    }
    const job = await store.getRefinementJob(jobId);
    if (!job || job.jobId !== jobId) throw new Error("精修作业不存在。");
    const attempts = await store.listCompositionAttempts(jobId);
    const attempt = (Array.isArray(attempts) ? attempts : []).find((entry) => entry?.compositionId === compositionId);
    if (!attempt || !attempt.previewAssetId) throw new Error("合成预览不存在或尚未完成。");

    const sourceMetadata = await store.getRefinementAssetMetadata(job.sourceAssetId);
    if (!sourceMetadata || sourceMetadata.sha256 !== job.sourceHash) {
      throw new Error("作业原图素材不存在或校验不一致。");
    }
    const sourceBlob = await loadAndCheckBlob(job.sourceAssetId, job.sourceHash, "作业原图", sourceMetadata.size);
    const composedMeta = await store.getRefinementAssetMetadata(attempt.previewAssetId);
    const composedBlob = composedMeta?.sha256
      ? await loadAndCheckBlob(attempt.previewAssetId, composedMeta.sha256, "合成预览图", composedMeta.size)
      : await store.loadRefinementAssetBlob(attempt.previewAssetId);
    const tiles = await store.listRefinementTiles(jobId);

    return new Promise((resolve, reject) => {
      let worker;
      let settled = false;
      const requestId = `diff-${compositionId}-${now()}`;
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener?.("abort", onAbort);
        try { worker?.terminate?.(); } catch { /* ignore */ }
        if (error) reject(error);
        else resolve(result);
      };
      const onAbort = () => finish(makeAbortError());
      try {
        if (signal?.aborted) throw makeAbortError();
        worker = workerFactory();
        if (!worker || typeof worker.postMessage !== "function" || typeof worker.terminate !== "function") {
          throw new TypeError("Worker 工厂返回了无效 Worker。");
        }
        worker.onmessage = (event) => {
          const message = event?.data;
          if (!message || message.requestId !== requestId || settled) return;
          if (message.type === "error") {
            finish(Object.assign(new Error(message.message || "热力图计算失败。"), { name: message.name || "Error" }));
          } else if (message.type === "diff-heatmap-result") {
            finish(null, {
              blob: message.blob,
              width: message.width,
              height: message.height,
              threshold: message.threshold,
              hotPixelCount: message.hotPixelCount,
              hotPixelRatio: message.hotPixelRatio,
              meanDiff: message.meanDiff,
              maxDiff: message.maxDiff,
              tileDiffStats: message.tileDiffStats || []
            });
          }
        };
        worker.onerror = (event) => {
          finish(event?.error instanceof Error ? event.error : new Error(event?.message || "热力图计算失败。"));
        };
        signal?.addEventListener?.("abort", onAbort, { once: true });
        if (signal?.aborted) return onAbort();
        worker.postMessage({
          type: "compute-diff-heatmap",
          requestId,
          sourceBlob,
          composedBlob,
          threshold: Number.isFinite(Number(threshold)) ? Number(threshold) : 16,
          tiles: Array.isArray(tiles) ? tiles.map((t) => ({ tileId: t.tileId, coreRect: t.coreRect })) : []
        });
      } catch (error) {
        finish(error);
      }
    });
  }

  return Object.freeze({ preview, save, computeDiffHeatmap });
}
