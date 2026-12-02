import { normalizeTags, readBlobFingerprint } from "../domain/assetCatalog.mjs";
import {
  assertNotTextCompositeForAI,
  buildTextCompositeLineage,
  computeTextRenderMetrics,
  normalizeTextLayer
} from "../domain/textLayer.mjs";

function wrapTextLines(ctx, text, maxWidth) {
  const paragraphs = String(text || "").split(/\r?\n/);
  const lines = [];
  for (const para of paragraphs) {
    if (!para) {
      lines.push("");
      continue;
    }
    if (!ctx || typeof ctx.measureText !== "function" || maxWidth <= 0) {
      lines.push(para);
      continue;
    }
    let current = "";
    for (const ch of para) {
      const candidate = current + ch;
      if (current && ctx.measureText(candidate).width > maxWidth) {
        lines.push(current);
        current = ch;
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

async function defaultDecodeImage(blob) {
  if (!(blob instanceof Blob)) throw new TypeError("底图数据不是可解码的二进制图片。");
  if (typeof globalThis.createImageBitmap === "function") {
    const bitmap = await globalThis.createImageBitmap(blob);
    return {
      image: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      close: () => bitmap.close?.()
    };
  }
  if (typeof globalThis.Image === "function" && typeof globalThis.URL?.createObjectURL === "function") {
    const url = globalThis.URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const image = new globalThis.Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("底图解码失败。"));
        image.src = url;
      });
      return {
        image: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        close: () => {}
      };
    } finally {
      globalThis.URL.revokeObjectURL?.(url);
    }
  }
  throw new Error("当前运行环境缺少图片解码能力，无法合成文字层。");
}

function defaultCreateCanvas(width, height) {
  if (typeof globalThis.OffscreenCanvas === "function") {
    return new globalThis.OffscreenCanvas(width, height);
  }
  if (globalThis.document?.createElement) {
    const canvas = globalThis.document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new Error("当前运行环境缺少画布合成接口。");
}

async function defaultCanvasToBlob(canvas, type = "image/png") {
  if (typeof canvas?.convertToBlob === "function") {
    return canvas.convertToBlob({ type });
  }
  if (typeof canvas?.toBlob === "function") {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("画布导出 PNG 失败。"));
      }, type);
    });
  }
  throw new Error("画布缺少导出二进制接口。");
}

function parsePngDimensions(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 24) return null;
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (!width || !height) return null;
  return { width, height };
}

export async function composeBaseImageWithTextLayers({
  baseBlob,
  baseWidth,
  baseHeight,
  layers = [],
  decodeImage = defaultDecodeImage,
  createCanvas = defaultCreateCanvas,
  canvasToBlob = defaultCanvasToBlob
} = {}) {
  if (!(baseBlob instanceof Blob) || baseBlob.size <= 0) {
    throw new TypeError("底图文件为空或不可读，无法合成导出。");
  }
  let decoded = null;
  try {
    decoded = await decodeImage(baseBlob);
    const naturalWidth = Number(decoded?.naturalWidth || decoded?.width || baseWidth);
    const naturalHeight = Number(decoded?.naturalHeight || decoded?.height || baseHeight);
    if (!Number.isFinite(naturalWidth) || naturalWidth <= 0 || !Number.isFinite(naturalHeight) || naturalHeight <= 0) {
      throw new RangeError("无法读取底图原始分辨率，已停止导出。");
    }

    const canvas = createCanvas(naturalWidth, naturalHeight);
    if (!canvas) throw new Error("无法创建合成画布。");
    if (canvas.width !== naturalWidth) canvas.width = naturalWidth;
    if (canvas.height !== naturalHeight) canvas.height = naturalHeight;
    const ctx = canvas.getContext?.("2d");
    if (!ctx) throw new Error("合成画布上下文不可用。");

    ctx.drawImage(decoded.image ?? decoded, 0, 0, naturalWidth, naturalHeight);

    const activeLayers = (Array.isArray(layers) ? layers : [])
      .map((entry) => normalizeTextLayer(entry))
      .filter((layer) => layer.visible !== false && layer.text.trim().length > 0)
      .sort((left, right) => left.zIndex - right.zIndex);

    for (const layer of activeLayers) {
      const metrics = computeTextRenderMetrics(layer, {
        baseWidth: naturalWidth,
        baseHeight: naturalHeight,
        renderWidth: naturalWidth,
        renderHeight: naturalHeight
      });
      ctx.save?.();
      ctx.font = `${layer.fontWeight === "bold" ? "bold " : ""}${metrics.fontSizePx}px "${layer.fontFamily}", sans-serif`;
      ctx.textBaseline = "top";
      ctx.textAlign = layer.align;

      if (layer.shadow.enabled) {
        ctx.shadowColor = layer.shadow.color;
        ctx.shadowBlur = metrics.shadowBlurPx;
        ctx.shadowOffsetX = metrics.shadowOffsetXPx;
        ctx.shadowOffsetY = metrics.shadowOffsetYPx;
      } else {
        ctx.shadowColor = "transparent";
        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
      }

      const drawX = layer.align === "center"
        ? metrics.boxX + metrics.boxWidth / 2
        : (layer.align === "right" ? metrics.boxX + metrics.boxWidth : metrics.boxX);
      const lines = wrapTextLines(ctx, layer.text, metrics.boxWidth);

      lines.forEach((line, index) => {
        const lineY = metrics.boxY + index * metrics.lineHeightPx;
        if (lineY > metrics.boxY + metrics.boxHeight) return;
        if (layer.stroke.enabled && metrics.strokeWidthPx > 0 && typeof ctx.strokeText === "function") {
          ctx.strokeStyle = layer.stroke.color;
          ctx.lineWidth = metrics.strokeWidthPx;
          ctx.lineJoin = "round";
          ctx.strokeText(line, drawX, lineY, metrics.boxWidth);
        }
        if (typeof ctx.fillText === "function") {
          ctx.fillStyle = layer.color;
          ctx.fillText(line, drawX, lineY, metrics.boxWidth);
        }
      });
      ctx.restore?.();
    }

    const blob = await canvasToBlob(canvas, "image/png");
    if (!(blob instanceof Blob) || blob.size <= 0) {
      throw new Error("文字层合成未生成有效图片文件。");
    }
    return { blob, width: naturalWidth, height: naturalHeight };
  } finally {
    try { decoded?.close?.(); } catch {}
  }
}

export function createTextLayerCompositeService({
  store,
  canvasReader,
  readOriginal,
  decodeImage = defaultDecodeImage,
  createCanvas = defaultCreateCanvas,
  canvasToBlob = defaultCanvasToBlob,
  uuid = () => globalThis.crypto?.randomUUID?.(),
  now = Date.now,
  digest
} = {}) {
  if (!store || typeof store.createFavorite !== "function") {
    throw new TypeError("文字层合成服务缺少收藏/结果写入能力。");
  }

  async function resolveBaseBlob(baseItem) {
    if (typeof readOriginal === "function") {
      const result = await readOriginal(baseItem);
      if (result?.blob instanceof Blob) return result.blob;
      if (result instanceof Blob) return result;
    }
    if (baseItem?.origin === "favorite" && typeof store.loadFavoriteBlob === "function") {
      return store.loadFavoriteBlob(baseItem.id || baseItem.favoriteId);
    }
    if (typeof canvasReader?.loadAsset === "function" && baseItem?.assetId) {
      return canvasReader.loadAsset(baseItem.assetId);
    }
    throw new Error("无法读取底图原始图片数据。");
  }

  function allocateSafeId(prefix) {
    const raw = typeof uuid === "function" ? uuid() : "";
    const cleaned = String(raw || `${now()}-${Math.random().toString(16).slice(2, 10)}`).replace(/[^A-Za-z0-9_-]/g, "");
    return `${prefix}_${cleaned}`;
  }

  return Object.freeze({
    async readBaseDimensions(baseItem) {
      assertNotTextCompositeForAI(baseItem);
      const blob = await resolveBaseBlob(baseItem);
      const buffer = await blob.arrayBuffer();
      const pngDims = parsePngDimensions(new Uint8Array(buffer));
      if (pngDims) return pngDims;
      let decoded = null;
      try {
        decoded = await decodeImage(blob);
        return {
          width: Number(decoded?.naturalWidth || decoded?.width || baseItem?.width || 0),
          height: Number(decoded?.naturalHeight || decoded?.height || baseItem?.height || 0)
        };
      } finally {
        try { decoded?.close?.(); } catch {}
      }
    },

    async exportCompositeToGallery({ projectId = null, baseItem, layers = [], title } = {}) {
      assertNotTextCompositeForAI(baseItem);
      const activeLayers = (Array.isArray(layers) ? layers : [])
        .map((entry) => normalizeTextLayer(entry))
        .filter((layer) => layer.visible !== false && layer.text.trim().length > 0);
      if (!activeLayers.length) {
        throw new TypeError("请至少保留一个非空可见文字层后再导出合成图。");
      }

      const baseBlob = await resolveBaseBlob(baseItem);
      const composed = await composeBaseImageWithTextLayers({
        baseBlob,
        baseWidth: baseItem?.width,
        baseHeight: baseItem?.height,
        layers: activeLayers,
        decodeImage,
        createCanvas,
        canvasToBlob
      });

      const fingerprint = typeof digest === "function"
        ? { bytes: new Uint8Array(await composed.blob.arrayBuffer()), size: composed.blob.size, mimeType: composed.blob.type || "image/png", sha256: await digest(composed.blob) }
        : await readBlobFingerprint(composed.blob);

      const savedAt = now();
      const compositeId = allocateSafeId("textcomp");
      const copyGroupId = allocateSafeId("copy");
      const lineage = buildTextCompositeLineage({
        baseItem,
        copyGroupId,
        width: composed.width,
        height: composed.height
      });

      const firstSnippet = activeLayers[0].text.trim().replace(/\s+/g, " ").slice(0, 18);
      const displayName = String(title || "").trim()
        || `${lineage.parentName} · ${firstSnippet || "文字合成"}`;

      const record = {
        id: compositeId,
        assetId: compositeId,
        name: displayName,
        type: "image",
        kind: "text-composite",
        isTextComposite: true,
        width: composed.width,
        height: composed.height,
        mimeType: fingerprint.mimeType || "image/png",
        size: fingerprint.size,
        sha256: fingerprint.sha256,
        parentResultId: lineage.parentResultId,
        parentAssetId: lineage.parentAssetId,
        parentFavoriteId: lineage.parentFavoriteId,
        parentName: lineage.parentName,
        copyGroupId,
        textLayersSnapshot: activeLayers.map((layer) => structuredClone(layer)),
        sourceRefs: [{
          kind: "text-composite",
          projectId: projectId || baseItem?.projectId || null,
          nodeId: lineage.parentResultId,
          baseResultId: lineage.parentResultId,
          baseAssetId: lineage.parentAssetId,
          baseFavoriteId: lineage.parentFavoriteId,
          copyGroupId,
          width: composed.width,
          height: composed.height,
          layerCount: activeLayers.length,
          savedAt
        }],
        tags: normalizeTags(lineage.tags),
        savedAt,
        updatedAt: savedAt
      };

      const saved = await store.createFavorite(record, composed.blob);
      return {
        favorite: saved,
        width: composed.width,
        height: composed.height,
        copyGroupId,
        layersSnapshot: record.textLayersSnapshot
      };
    }
  });
}
