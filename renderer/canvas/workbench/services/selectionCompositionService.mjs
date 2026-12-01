import { composeMaskedCandidatePixels } from "../domain/selectionComposition.mjs";
import { extractStraightAlphaSelection } from "../domain/selectionAlphaExtract.mjs";

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/;
const DEFAULT_MAX_OUTPUT_PIXELS = 16_000_000;
const DEFAULT_MAX_WORKING_BYTES = 256 * 1024 * 1024;

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}无效。`);
  return value;
}

function requireDependencies({ store, compositionService, fingerprintBlob, decodePixels, decodeMask, encodePng, uuid, now }) {
  for (const name of ["getRefinementJob", "getCompositionAttempt", "createCompositionAttempt", "updateCompositionAttempt",
    "getRefinementAssetMetadata", "loadRefinementAssetBlob", "saveRefinementAsset"]) {
    if (typeof store?.[name] !== "function") throw new TypeError(`选区合成存储 ${name} 不可用。`);
  }
  for (const [name, value] of Object.entries({
    preview: compositionService?.preview,
    save: compositionService?.save,
    fingerprintBlob,
    decodePixels,
    decodeMask,
    encodePng,
    uuid,
    now
  })) if (typeof value !== "function") throw new TypeError(`选区合成服务 ${name} 不可用。`);
}

function fingerprint(value, blob, label) {
  const sha256 = typeof value?.sha256 === "string" ? value.sha256.toLowerCase() : "";
  if (!SHA256_PATTERN.test(sha256) || !Number.isSafeInteger(value?.size) || value.size !== blob.size
    || typeof value.mimeType !== "string" || value.mimeType !== blob.type) {
    throw new TypeError(`${label}摘要与素材不匹配。`);
  }
  return { sha256, size: value.size, mimeType: value.mimeType };
}

function readRect(rect, sourceWidth, sourceHeight) {
  if (!rect || typeof rect !== "object" || Array.isArray(rect)) throw new TypeError("选区范围无效。");
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 1 || height < 1
    || x + width > sourceWidth || y + height > sourceHeight) throw new RangeError("选区范围超出原图。");
  return { x, y, width, height };
}

function validatePixels(pixels, width, height, label) {
  if (!pixels || pixels.width !== width || pixels.height !== height
    || !(pixels.data instanceof Uint8Array || pixels.data instanceof Uint8ClampedArray)
    || BigInt(pixels.data.length) !== BigInt(width) * BigInt(height) * 4n) {
    throw new RangeError(`${label}像素尺寸或数据长度无效。`);
  }
  return pixels;
}

function cropPixels(pixels, rect) {
  const output = new Uint8ClampedArray(rect.width * rect.height * 4);
  for (let row = 0; row < rect.height; row += 1) {
    const sourceOffset = ((rect.y + row) * pixels.width + rect.x) * 4;
    const outputOffset = row * rect.width * 4;
    output.set(pixels.data.subarray(sourceOffset, sourceOffset + rect.width * 4), outputOffset);
  }
  return { width: rect.width, height: rect.height, data: output };
}

function sameSelectionIdentity(job, attempt) {
  return job?.kind === "selection" && job.jobId === attempt.jobId
    && job.sourceAssetId === attempt.sourceAssetId && job.sourceHash === attempt.sourceHash
    && job.sourceWidth === attempt.sourceWidth && job.sourceHeight === attempt.sourceHeight
    && job.planRevision === attempt.planRevision && job.selectionRevision === attempt.selectionRevision
    && job.selectionMaskAssetId === attempt.selectionMaskAssetId
    && job.selectionMaskSha256 === attempt.selectionMaskSha256;
}

export function createSelectionCompositionService({
  store,
  compositionService,
  fingerprintBlob,
  decodePixels,
  decodeMask,
  encodePng,
  uuid = () => globalThis.crypto?.randomUUID?.(),
  now = () => Date.now(),
  maxOutputPixels = DEFAULT_MAX_OUTPUT_PIXELS,
  maxWorkingBytes = DEFAULT_MAX_WORKING_BYTES
} = {}) {
  requireDependencies({ store, compositionService, fingerprintBlob, decodePixels, decodeMask, encodePng, uuid, now });
  if (!Number.isSafeInteger(maxOutputPixels) || maxOutputPixels < 1
    || !Number.isSafeInteger(maxWorkingBytes) || maxWorkingBytes < 1) throw new RangeError("选区合成内存限制无效。");

  async function requireSelectionJob(jobId) {
    requiredText(jobId, "精修作业编号");
    const job = await store.getRefinementJob(jobId);
    if (!job || job.jobId !== jobId || job.kind !== "selection") throw new Error("找不到选区精修作业。");
    if (typeof job.sourceHash !== "string" || !SHA256_PATTERN.test(job.sourceHash)
      || typeof job.selectionMaskSha256 !== "string" || !SHA256_PATTERN.test(job.selectionMaskSha256)) {
      throw new TypeError("选区作业冻结摘要无效。");
    }
    readRect(job.selectionRect, job.sourceWidth, job.sourceHeight);
    if (BigInt(job.sourceWidth) * BigInt(job.sourceHeight) > BigInt(maxOutputPixels)) {
      throw new RangeError(`输出像素数超过限制 ${maxOutputPixels}。`);
    }
    return job;
  }

  async function loadVerifiedAsset(job, assetId, expectedRole, expectedSha256, label) {
    const [metadata, blob] = await Promise.all([
      store.getRefinementAssetMetadata(assetId),
      store.loadRefinementAssetBlob(assetId)
    ]);
    if (!metadata || metadata.assetId !== assetId || metadata.jobId !== job.jobId || metadata.role !== expectedRole
      || metadata.sha256 !== expectedSha256 || !(blob instanceof Blob) || blob.size !== metadata.size
      || blob.type !== metadata.mimeType || !blob.size) throw new Error(`${label}素材信息无效。`);
    const actual = fingerprint(await fingerprintBlob(blob), blob, label);
    if (actual.sha256 !== expectedSha256) throw new Error(`${label}摘要校验失败。`);
    return { metadata, blob };
  }

  async function validateMask(job) {
    return loadVerifiedAsset(job, job.selectionMaskAssetId, "selection-mask", job.selectionMaskSha256, "选区掩码");
  }

  function newCompositionId() {
    const id = uuid();
    if (typeof id !== "string" || !SAFE_ID.test(id)) throw new Error("选区合成编号服务不可用。");
    return id;
  }

  async function patchAttempt(compositionId, patch) {
    const current = await store.getCompositionAttempt(compositionId);
    if (!current) throw new Error("选区合成记录已不存在。");
    return store.updateCompositionAttempt(compositionId, current.revision, { ...patch, updatedAt: now() });
  }

  async function failAttempt(compositionId, error, signal) {
    try {
      const current = await store.getCompositionAttempt(compositionId);
      if (current?.status === "preparing") {
        await store.updateCompositionAttempt(compositionId, current.revision, {
          status: signal?.aborted || error?.name === "AbortError" ? "cancelled" : "failed",
          error: error instanceof Error ? error.message : String(error),
          updatedAt: now()
        });
      }
    } catch {}
  }

  async function composeFromRaw(jobId, compositionId, { signal, onProgress } = {}) {
    let attempt = await store.getCompositionAttempt(compositionId);
    if (!attempt || attempt.jobId !== jobId || !attempt.selectionMaskSha256 || !attempt.rawCompositionId) {
      throw new Error("选区合成恢复记录无效。");
    }
    if (attempt.status === "ready") return {
      compositionId,
      assetId: attempt.previewAssetId,
      sha256: attempt.sha256,
      width: attempt.width,
      height: attempt.height,
      status: "ready",
      masked: true
    };
    if (!["preparing", "failed"].includes(attempt.status)) throw new Error("此选区合成当前不能恢复。");
    const job = await requireSelectionJob(jobId);
    if (!sameSelectionIdentity(job, attempt)) throw new Error("选区或原图已变化；该合成不能恢复。");
    if (signal?.aborted) throw Object.assign(new Error("合成已取消。"), { name: "AbortError" });

    attempt = attempt.status === "failed"
      ? await patchAttempt(compositionId, { status: "preparing", error: null })
      : attempt;
    try {
      const [source, maskAsset, rawAttempt] = await Promise.all([
        loadVerifiedAsset(job, job.sourceAssetId, "source", job.sourceHash, "源图"),
        validateMask(job),
        store.getCompositionAttempt(attempt.rawCompositionId)
      ]);
      if (!rawAttempt || rawAttempt.jobId !== jobId || rawAttempt.status !== "ready"
        || rawAttempt.sourceHash !== job.sourceHash || rawAttempt.planRevision !== job.planRevision
        || rawAttempt.selectionRevision !== job.selectionRevision || !rawAttempt.previewAssetId) {
        throw new Error("严格坐标合成预览不存在或已过期。");
      }
      const raw = await loadVerifiedAsset(job, rawAttempt.previewAssetId, "composition", rawAttempt.sha256, "严格坐标合成");
      const [sourcePixels, rawPixels, alphaMask] = await Promise.all([
        decodePixels(source.blob, job.sourceWidth, job.sourceHeight),
        decodePixels(raw.blob, job.sourceWidth, job.sourceHeight),
        decodeMask(maskAsset.blob, job.sourceWidth, job.sourceHeight)
      ]);
      validatePixels(sourcePixels, job.sourceWidth, job.sourceHeight, "源图");
      validatePixels(rawPixels, job.sourceWidth, job.sourceHeight, "坐标合成");
      if (!(alphaMask instanceof Uint8Array || alphaMask instanceof Uint8ClampedArray)
        || BigInt(alphaMask.length) !== BigInt(job.sourceWidth) * BigInt(job.sourceHeight)) {
        throw new RangeError("选区掩码像素与源图尺寸不匹配。");
      }
      const candidateRect = readRect(job.selectionRect, job.sourceWidth, job.sourceHeight);
      const candidate = cropPixels(rawPixels, candidateRect);
      const composed = composeMaskedCandidatePixels({
        source: sourcePixels,
        candidate,
        candidateRect,
        mask: alphaMask,
        maxOutputPixels,
        maxWorkingBytes
      });
      if (signal?.aborted) throw Object.assign(new Error("合成已取消。"), { name: "AbortError" });

      const latestJob = await requireSelectionJob(jobId);
      if (!sameSelectionIdentity(latestJob, attempt)) throw new Error("选区或原图已变化；请重新生成合成预览。");
      const outputBlob = await encodePng(composed);
      if (!(outputBlob instanceof Blob) || outputBlob.type !== "image/png" || outputBlob.size < 1) {
        throw new TypeError("选区合成 PNG 输出无效。");
      }
      const outputFingerprint = fingerprint(await fingerprintBlob(outputBlob), outputBlob, "选区合成");
      const previewAssetId = `comp-${compositionId}`;
      const metadata = {
        assetId: previewAssetId,
        jobId,
        role: "composition",
        ...outputFingerprint,
        compositionId,
        sourceHash: job.sourceHash,
        planRevision: job.planRevision,
        selectionRevision: job.selectionRevision,
        mode: "strict",
        featherWidth: 0,
        selectionMaskAssetId: job.selectionMaskAssetId,
        selectionMaskSha256: job.selectionMaskSha256
      };
      await store.saveRefinementAsset(metadata, outputBlob);
      const ready = await patchAttempt(compositionId, {
        status: "ready",
        previewAssetId,
        sha256: outputFingerprint.sha256,
        width: job.sourceWidth,
        height: job.sourceHeight,
        estimatedWorkingBytes: composed.estimatedPeakBytes,
        readyAt: now(),
        error: null
      });
      try { onProgress?.({ phase: "ready", compositionId, assetId: previewAssetId, sha256: outputFingerprint.sha256 }); } catch {}
      return { compositionId, assetId: previewAssetId, sha256: outputFingerprint.sha256,
        width: job.sourceWidth, height: job.sourceHeight, status: ready.status, masked: true };
    } catch (error) {
      await failAttempt(compositionId, error, signal);
      throw error;
    }
  }

  async function preview(jobId, options = {}) {
    const job = await requireSelectionJob(jobId);
    await validateMask(job);
    if (options.signal?.aborted) throw Object.assign(new Error("合成已取消。"), { name: "AbortError" });
    const rawPreview = await compositionService.preview(jobId, {
      mode: "strict",
      featherWidth: 0,
      signal: options.signal,
      onProgress: options.onProgress
    });
    if (rawPreview?.status !== "ready" || typeof rawPreview.compositionId !== "string") {
      throw new Error("严格坐标合成未准备好。");
    }
    const rawAttempt = await store.getCompositionAttempt(rawPreview.compositionId);
    if (!rawAttempt || rawAttempt.jobId !== jobId || rawAttempt.status !== "ready") throw new Error("严格坐标合成记录无效。");
    const compositionId = newCompositionId();
    await store.createCompositionAttempt({
      compositionId,
      jobId,
      status: "preparing",
      sourceAssetId: job.sourceAssetId,
      sourceHash: job.sourceHash,
      sourceWidth: job.sourceWidth,
      sourceHeight: job.sourceHeight,
      planRevision: job.planRevision,
      selectionRevision: job.selectionRevision,
      mode: "strict",
      featherWidth: 0,
      tiles: structuredClone(rawAttempt.tiles),
      rawCompositionId: rawAttempt.compositionId,
      selectionMaskAssetId: job.selectionMaskAssetId,
      selectionMaskSha256: job.selectionMaskSha256,
      createdAt: now(),
      updatedAt: now()
    });
    return composeFromRaw(jobId, compositionId, options);
  }

  async function resume(jobId, compositionId, options = {}) {
    requiredText(compositionId, "选区合成编号");
    const attempt = await store.getCompositionAttempt(compositionId);
    if (!attempt || attempt.jobId !== jobId || !attempt.selectionMaskSha256) throw new Error("选区合成恢复记录不存在。");
    return composeFromRaw(jobId, compositionId, options);
  }

  async function save(jobId, compositionId) {
    const [job, attempt] = await Promise.all([
      requireSelectionJob(jobId),
      store.getCompositionAttempt(compositionId)
    ]);
    if (!attempt || attempt.jobId !== jobId || attempt.status !== "ready" || !sameSelectionIdentity(job, attempt)) {
      throw new Error("选区合成已过期，不能保存。");
    }
    await validateMask(job);
    return compositionService.save(jobId, compositionId);
  }

  async function extractBackfillPng(jobId, compositionId) {
    const [job, attempt] = await Promise.all([
      requireSelectionJob(jobId),
      store.getCompositionAttempt(requiredText(compositionId, "选区合成编号"))
    ]);
    if (!attempt || attempt.jobId !== jobId || !attempt.previewAssetId) {
      throw new Error("选区合成预览不存在或尚未完成。");
    }
    const maskAsset = await validateMask(job);
    const previewAsset = await loadVerifiedAsset(job, attempt.previewAssetId, "composition", attempt.sha256, "选区合成预览");
    const [composedPixels, alphaMask] = await Promise.all([
      decodePixels(previewAsset.blob, job.sourceWidth, job.sourceHeight),
      decodeMask(maskAsset.blob, job.sourceWidth, job.sourceHeight)
    ]);
    const selectionRect = readRect(job.selectionRect, job.sourceWidth, job.sourceHeight);
    const extracted = extractStraightAlphaSelection({
      sourceRgba: composedPixels,
      sourceWidth: job.sourceWidth,
      sourceHeight: job.sourceHeight,
      selectionRect,
      alphaMask
    });
    const pngBlob = await encodePng({ width: extracted.width, height: extracted.height, data: extracted.rgba });
    return {
      blob: pngBlob,
      width: extracted.width,
      height: extracted.height,
      placement: extracted.placement,
      psContext: job.sourceRef?.psContext || null
    };
  }

  return Object.freeze({ preview, resume, save, extractBackfillPng });
}
