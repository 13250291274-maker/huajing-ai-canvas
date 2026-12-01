import { assertThumbnailSize, MAX_THUMBNAIL_CACHE_BYTES, thumbnailCacheKey } from "../domain/assetCatalog.mjs";

function imageBlob(blob) {
  return typeof Blob !== "undefined" && blob instanceof Blob && blob.size > 0 && /^image\//i.test(blob.type);
}

async function createThumbnailBlob({ blob, width, height } = {}, document = globalThis.document) {
  if (!imageBlob(blob) || !Number.isSafeInteger(width) || width < 1 || width !== height) {
    throw new TypeError("缩略图生成参数无效。");
  }
  if (typeof globalThis.createImageBitmap !== "function") throw new Error("当前环境无法解码图片。");
  const bitmap = await globalThis.createImageBitmap(blob);
  try {
    if (!Number.isFinite(bitmap.width) || bitmap.width <= 0 || !Number.isFinite(bitmap.height) || bitmap.height <= 0) {
      throw new Error("无法读取图片尺寸。");
    }
    const canvas = typeof globalThis.OffscreenCanvas === "function"
      ? new globalThis.OffscreenCanvas(width, height)
      : document?.createElement?.("canvas");
    if (!canvas) throw new Error("当前环境无法生成缩略图。");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) throw new Error("当前环境无法生成缩略图。");
    const scale = Math.min(width / bitmap.width, height / bitmap.height);
    const drawWidth = Math.max(1, Math.round(bitmap.width * scale));
    const drawHeight = Math.max(1, Math.round(bitmap.height * scale));
    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, Math.floor((width - drawWidth) / 2), Math.floor((height - drawHeight) / 2), drawWidth, drawHeight);
    if (typeof canvas.convertToBlob === "function") {
      return await canvas.convertToBlob({ type: "image/webp", quality: 0.86 });
    }
    if (typeof canvas.toBlob !== "function") throw new Error("当前环境无法保存缩略图。");
    return await new Promise((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error("缩略图编码失败。")), "image/webp", 0.86);
    });
  } finally {
    bitmap.close?.();
  }
}

function cacheMatches(record, request, size, version) {
  return record?.cacheKey === request.cacheKey && record.sha256 === request.sha256
    && record.size === size && record.version === version && imageBlob(record.blob)
    && record.mimeType === record.blob.type && record.blobSize === record.blob.size;
}

export function createThumbnailService({
  store,
  createThumbnailRequest,
  generateThumbnail,
  version = "thumbnail-v1",
  maxBytes = MAX_THUMBNAIL_CACHE_BYTES,
  now = Date.now,
  document = globalThis.document
} = {}) {
  if (!store || typeof store.getThumbnailCache !== "function" || typeof store.saveThumbnailCache !== "function"
    || typeof store.pruneThumbnailCache !== "function" || typeof createThumbnailRequest !== "function") {
    throw new TypeError("缩略图服务依赖尚未准备好。");
  }
  if (typeof version !== "string" || !version.trim() || version.trim().length > 128
    || !Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_THUMBNAIL_CACHE_BYTES
    || typeof now !== "function" || (generateThumbnail !== undefined && typeof generateThumbnail !== "function")) {
    throw new TypeError("缩略图服务配置无效。");
  }
  const versionSnapshot = version.trim();
  const generate = generateThumbnail || ((request) => createThumbnailBlob(request, document));

  async function loadThumbnail({ item, size = 256 } = {}) {
    assertThumbnailSize(size);
    const request = await createThumbnailRequest({ item, size, version: versionSnapshot });
    const expectedKey = thumbnailCacheKey({ sha256: request?.sha256, size, version: versionSnapshot });
    if (!(request?.blob instanceof Blob) || request.width !== size || request.height !== size || request.cacheKey !== expectedKey) {
      throw new Error("原图校验或缩略图请求身份无效。");
    }
    const cached = await store.getThumbnailCache(expectedKey);
    if (cacheMatches(cached, request, size, versionSnapshot)) return { ...cached, cacheHit: true };

    const blob = await generate({
      blob: request.blob, width: size, height: size, sha256: request.sha256, cacheKey: expectedKey, version: versionSnapshot
    });
    if (!imageBlob(blob)) throw new TypeError("缩略图生成结果无效，必须是图片 Blob。");
    const lastUsedAt = now();
    if (!Number.isSafeInteger(lastUsedAt) || lastUsedAt < 0) throw new TypeError("缩略图缓存时间无效。");
    const record = {
      cacheKey: expectedKey,
      sha256: request.sha256,
      size,
      version: versionSnapshot,
      mimeType: blob.type,
      blobSize: blob.size,
      lastUsedAt
    };
    await store.saveThumbnailCache(record, blob);
    await store.pruneThumbnailCache(maxBytes);
    return { ...record, blob, cacheHit: false };
  }

  return Object.freeze({ loadThumbnail });
}
