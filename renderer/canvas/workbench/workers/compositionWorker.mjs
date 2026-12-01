import { composeRgbaTiles } from "../domain/compositionPixels.mjs";
import { computePixelDiffHeatmap, computeScaledDimensions, DEFAULT_DIFF_THRESHOLD, DEFAULT_MAX_DIFF_EDGE } from "../domain/refinementDiffHeatmap.mjs";

function namedError(name, message) {
  const error = new Error(message);
  error.name = name || "Error";
  return error;
}

function sameSize(bitmap, rect) {
  return bitmap.width === rect.width && bitmap.height === rect.height;
}

function requireWorkerFeatures(environment) {
  if (typeof environment.createImageBitmap !== "function") {
    throw new Error("当前 Worker 不支持 createImageBitmap，无法解码合成图像。");
  }
  if (typeof environment.OffscreenCanvas !== "function") {
    throw new Error("当前 Worker 不支持 OffscreenCanvas，无法合成和编码 PNG。");
  }
  if (typeof environment.ImageData !== "function") {
    throw new Error("当前 Worker 不支持 ImageData，无法写入合成结果。");
  }
}

function drawAndRead(canvas, rect, bitmap, crop = null) {
  canvas.width = rect.width;
  canvas.height = rect.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Worker 无法创建 2D 画布上下文。");
  context.clearRect(0, 0, rect.width, rect.height);
  if (crop) {
    context.drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, rect.width, rect.height);
  } else {
    context.drawImage(bitmap, 0, 0);
  }
  const imageData = context.getImageData(0, 0, rect.width, rect.height);
  return { width: imageData.width, height: imageData.height, data: imageData.data };
}

export async function composeImageBlobs(message, environment = globalThis) {
  requireWorkerFeatures(environment);
  if (!message || !message.sourceBlob || !Array.isArray(message.tiles)) {
    throw new TypeError("Worker 合成输入无效。");
  }

  const { sourceBlob, sourceWidth, sourceHeight, tiles, options = {} } = message;
  const { mode = "strict", featherWidth = 0 } = options;
  const loadCandidateBlob = environment.loadCandidateBlob || message.loadCandidateBlob;
  const onProgress = environment.onProgress || message.onProgress;
  const sourceCanvas = new environment.OffscreenCanvas(1, 1);
  let sourceBitmap;
  let loadedCount = 0;
  try {
    sourceBitmap = await environment.createImageBitmap(sourceBlob);
    if (sourceBitmap.width !== sourceWidth || sourceBitmap.height !== sourceHeight) {
      throw new RangeError("原图像素尺寸与作业源图尺寸不一致。");
    }

    const kernelTiles = tiles.map((tile) => ({
      tileId: tile.tileId,
      coreRect: tile.coreRect,
      expandedRect: tile.expandedRect,
      rgba: null
    }));
    const composed = await composeRgbaTiles({
      sourceWidth,
      sourceHeight,
      tiles: kernelTiles,
      mode,
      featherWidth,
      maxOutputPixels: options.maxOutputPixels,
      maxWorkingBytes: options.maxWorkingBytes,
      loadTilePixels: async (kernelTile) => {
        const tile = tiles.find((candidate) => candidate.tileId === kernelTile.tileId);
        const coreRect = tile.coreRect;
        const expandedRect = tile.expandedRect;
        const imageRect = mode === "context" ? expandedRect : coreRect;
        let pixelData;

        if (tile.selection?.type === "original") {
          pixelData = drawAndRead(sourceCanvas, imageRect, sourceBitmap, imageRect);
        } else if (tile.selection?.type === "candidate") {
          if (typeof loadCandidateBlob !== "function") {
            throw new Error("Worker 无法读取当前瓦片候选图像。");
          }
          const blob = await loadCandidateBlob({ tile, requestId: message.requestId });
          let candidateBitmap;
          try {
            candidateBitmap = await environment.createImageBitmap(blob);
            if (mode === "context") {
              if (!sameSize(candidateBitmap, expandedRect)) {
                throw new RangeError("context 模式候选像素尺寸必须与 expandedRect 完全一致。");
              }
              pixelData = drawAndRead(sourceCanvas, expandedRect, candidateBitmap);
            } else if (sameSize(candidateBitmap, coreRect)) {
              pixelData = drawAndRead(sourceCanvas, coreRect, candidateBitmap);
            } else if (sameSize(candidateBitmap, expandedRect)) {
              pixelData = drawAndRead(sourceCanvas, coreRect, candidateBitmap, tile.contentRect);
            } else {
              throw new RangeError("strict 模式候选像素必须与 coreRect 完全一致，或与 expandedRect 完全一致并可按 contentRect 裁剪。");
            }
          } finally {
            candidateBitmap?.close?.();
          }
        } else {
          throw new TypeError("每个瓦片都必须有明确的原图或候选选择。");
        }

        loadedCount += 1;
        try {
          onProgress?.({ phase: "tile-composed", completedTiles: loadedCount, totalTiles: tiles.length, tileId: tile.tileId });
        } catch { /* Progress listeners cannot interrupt pixel composition. */ }
        return pixelData;
      }
    });

    const outputCanvas = new environment.OffscreenCanvas(sourceWidth, sourceHeight);
    const outputContext = outputCanvas.getContext("2d");
    if (!outputContext || typeof outputCanvas.convertToBlob !== "function") {
      throw new Error("Worker 无法编码合成 PNG。");
    }
    outputContext.putImageData(new environment.ImageData(composed.data, sourceWidth, sourceHeight), 0, 0);
    const blob = await outputCanvas.convertToBlob({ type: "image/png" });
    if (!blob || blob.type !== "image/png" || !Number.isSafeInteger(blob.size) || blob.size < 1) {
      throw new Error("Worker PNG 编码失败。");
    }
    return { blob, width: sourceWidth, height: sourceHeight, estimatedPeakBytes: composed.estimatedPeakBytes };
  } finally {
    sourceBitmap?.close?.();
    sourceCanvas.width = 0;
    sourceCanvas.height = 0;
  }
}

export async function computeDiffHeatmapBlobs(message, environment = globalThis) {
  requireWorkerFeatures(environment);
  if (!message || !message.sourceBlob || !message.composedBlob) {
    throw new TypeError("热力图对比输入图像无效。");
  }
  const threshold = message.threshold ?? DEFAULT_DIFF_THRESHOLD;
  const maxEdge = message.maxEdge ?? DEFAULT_MAX_DIFF_EDGE;
  let sourceBitmap;
  let composedBitmap;
  const workCanvas = new environment.OffscreenCanvas(1, 1);
  try {
    sourceBitmap = await environment.createImageBitmap(message.sourceBlob);
    composedBitmap = await environment.createImageBitmap(message.composedBlob);
    const dims = computeScaledDimensions(sourceBitmap.width, sourceBitmap.height, maxEdge);

    workCanvas.width = dims.width;
    workCanvas.height = dims.height;
    const context = workCanvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Worker 无法创建热力图 2D 上下文。");

    context.clearRect(0, 0, dims.width, dims.height);
    context.drawImage(sourceBitmap, 0, 0, sourceBitmap.width, sourceBitmap.height, 0, 0, dims.width, dims.height);
    const sourceRgba = context.getImageData(0, 0, dims.width, dims.height).data;

    context.clearRect(0, 0, dims.width, dims.height);
    context.drawImage(composedBitmap, 0, 0, composedBitmap.width, composedBitmap.height, 0, 0, dims.width, dims.height);
    const composedRgba = context.getImageData(0, 0, dims.width, dims.height).data;

    const result = computePixelDiffHeatmap({
      sourceRgba,
      composedRgba,
      width: dims.width,
      height: dims.height,
      threshold,
      tiles: Array.isArray(message.tiles) ? message.tiles : [],
      scaleX: dims.scaleX,
      scaleY: dims.scaleY
    });

    const outputCanvas = new environment.OffscreenCanvas(dims.width, dims.height);
    const outputContext = outputCanvas.getContext("2d");
    if (!outputContext || typeof outputCanvas.convertToBlob !== "function") {
      throw new Error("Worker 无法编码热力图 PNG。");
    }
    outputContext.putImageData(new environment.ImageData(result.heatmapRgba, dims.width, dims.height), 0, 0);
    const blob = await outputCanvas.convertToBlob({ type: "image/png" });
    if (!blob || blob.type !== "image/png" || !Number.isSafeInteger(blob.size) || blob.size < 1) {
      throw new Error("Worker 热力图 PNG 编码失败。");
    }
    return {
      blob,
      width: dims.width,
      height: dims.height,
      threshold: result.threshold,
      hotPixelCount: result.hotPixelCount,
      hotPixelRatio: result.hotPixelRatio,
      meanDiff: result.meanDiff,
      maxDiff: result.maxDiff,
      tileDiffStats: result.tileDiffStats
    };
  } finally {
    sourceBitmap?.close?.();
    composedBitmap?.close?.();
    workCanvas.width = 0;
    workCanvas.height = 0;
  }
}

export function attachCompositionWorker(scope = globalThis) {
  const pendingAssets = new Map();
  const keyFor = (requestId, tileId) => `${requestId}:${tileId}`;

  scope.onmessage = async (event) => {
    const message = event?.data;
    if (message?.type === "asset-response" || message?.type === "asset-error") {
      const key = keyFor(message.requestId, message.tileId);
      const pending = pendingAssets.get(key);
      if (!pending) return;
      pendingAssets.delete(key);
      if (message.type === "asset-error") pending.reject(namedError(message.name, message.message));
      else pending.resolve(message.blob);
      return;
    }
    if (message?.type === "compute-diff-heatmap" && typeof message.requestId === "string") {
      try {
        const result = await computeDiffHeatmapBlobs(message, {
          createImageBitmap: scope.createImageBitmap?.bind(scope),
          OffscreenCanvas: scope.OffscreenCanvas,
          ImageData: scope.ImageData
        });
        scope.postMessage({ type: "diff-heatmap-result", requestId: message.requestId, ...result });
      } catch (error) {
        scope.postMessage({
          type: "error",
          requestId: message.requestId,
          name: error instanceof Error ? error.name : "Error",
          message: error instanceof Error ? error.message : String(error)
        });
      }
      return;
    }
    if (message?.type !== "compose" || typeof message.requestId !== "string") return;

    const loadCandidateBlob = ({ tile, requestId }) => new Promise((resolve, reject) => {
      const key = keyFor(requestId, tile.tileId);
      pendingAssets.set(key, { resolve, reject });
      scope.postMessage({
        type: "asset-request",
        requestId,
        tileId: tile.tileId,
        assetId: tile.selection.assetId,
        sha256: tile.selection.sha256
      });
    });

    try {
      const result = await composeImageBlobs({
        ...message,
        loadCandidateBlob,
        onProgress: (progress) => scope.postMessage({ type: "progress", requestId: message.requestId, progress })
      }, {
        createImageBitmap: scope.createImageBitmap?.bind(scope),
        OffscreenCanvas: scope.OffscreenCanvas,
        ImageData: scope.ImageData,
        onProgress: (progress) => scope.postMessage({ type: "progress", requestId: message.requestId, progress })
      });
      scope.postMessage({ type: "result", requestId: message.requestId, blob: result.blob, width: result.width, height: result.height });
    } catch (error) {
      scope.postMessage({
        type: "error", requestId: message.requestId,
        name: error instanceof Error ? error.name : "Error",
        message: error instanceof Error ? error.message : String(error)
      });
    }
  };

}

if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope) {
  attachCompositionWorker(globalThis);
}
