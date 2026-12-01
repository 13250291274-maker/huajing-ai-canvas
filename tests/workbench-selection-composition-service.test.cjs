const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/services/selectionCompositionService.mjs");

function rgba(values) { return Uint8ClampedArray.from(values); }

async function fixture({ wrongMaskHash = false } = {}) {
  const { createSelectionCompositionService } = await import(pathToFileURL(modulePath));
  const sourceHash = "a".repeat(64);
  const maskHash = "b".repeat(64);
  const sourceBlob = new Blob(["source"], { type: "image/png" });
  const maskBlob = new Blob(["mask"], { type: "image/png" });
  const rawBlob = new Blob(["raw"], { type: "image/png" });
  const sourcePixels = { width: 4, height: 3, data: rgba(Array(12).fill([10, 20, 30, 255]).flat()) };
  const rawData = new Uint8ClampedArray(sourcePixels.data);
  rawData.set([200, 0, 0, 255], (1 * 4 + 1) * 4);
  rawData.set([0, 0, 200, 255], (1 * 4 + 2) * 4);
  const rawPixels = { width: 4, height: 3, data: rawData };
  const alphaMask = new Uint8Array(12);
  alphaMask[5] = 255;
  alphaMask[6] = 128;
  const job = {
    jobId: "job-selection",
    kind: "selection",
    projectId: "project-core",
    sourceAssetId: "source-asset",
    sourceHash,
    sourceWidth: 4,
    sourceHeight: 3,
    selectionMaskAssetId: "mask-asset",
    selectionMaskSha256: wrongMaskHash ? "c".repeat(64) : maskHash,
    selectionRect: { x: 1, y: 1, width: 2, height: 1 },
    planRevision: 1,
    selectionRevision: 1
  };
  const rawAttempt = {
    compositionId: "raw-composition",
    jobId: job.jobId,
    status: "ready",
    previewAssetId: "raw-preview",
    sourceAssetId: job.sourceAssetId,
    sourceHash,
    sourceWidth: 4,
    sourceHeight: 3,
    planRevision: 1,
    selectionRevision: 1,
    mode: "strict",
    featherWidth: 0,
    sha256: "d".repeat(64),
    tiles: [{ tileId: "selection" }]
  };
  const assets = new Map([
    [job.sourceAssetId, { metadata: { assetId: job.sourceAssetId, jobId: job.jobId, role: "source", sha256: sourceHash, size: sourceBlob.size, mimeType: sourceBlob.type }, blob: sourceBlob }],
    [job.selectionMaskAssetId, { metadata: { assetId: job.selectionMaskAssetId, jobId: job.jobId, role: "selection-mask", sha256: maskHash, size: maskBlob.size, mimeType: maskBlob.type }, blob: maskBlob }],
    [rawAttempt.previewAssetId, { metadata: { assetId: rawAttempt.previewAssetId, jobId: job.jobId, role: "composition", sha256: "d".repeat(64), size: rawBlob.size, mimeType: rawBlob.type }, blob: rawBlob }]
  ]);
  const attempts = new Map([[rawAttempt.compositionId, rawAttempt]]);
  let nextId = 0;
  const decodeCalls = [];
  const store = {
    async getRefinementJob(id) { return id === job.jobId ? structuredClone(job) : null; },
    async listRefinementTiles() { return [{ tileId: "selection", status: "completed" }]; },
    async getCompositionAttempt(id) { return attempts.get(id) || null; },
    async createCompositionAttempt(record) {
      if (attempts.has(record.compositionId)) throw new Error("duplicate composition");
      const saved = { ...structuredClone(record), revision: 1 };
      attempts.set(saved.compositionId, saved);
      return saved;
    },
    async updateCompositionAttempt(id, expectedRevision, patch) {
      const current = attempts.get(id);
      if (!current || current.revision !== expectedRevision) throw Object.assign(new Error("conflict"), { name: "ConflictError" });
      const updated = { ...current, ...structuredClone(patch), revision: expectedRevision + 1 };
      attempts.set(id, updated);
      return updated;
    },
    async getRefinementAssetMetadata(id) { return assets.get(id)?.metadata || null; },
    async loadRefinementAssetBlob(id) { return assets.get(id)?.blob || null; },
    async saveRefinementAsset(metadata, blob) {
      assets.set(metadata.assetId, { metadata: structuredClone(metadata), blob });
      return metadata;
    }
  };
  const compositionService = {
    async preview() { return { compositionId: rawAttempt.compositionId, assetId: rawAttempt.previewAssetId, status: "ready" }; },
    async save(_jobId, compositionId) { return { status: "saved", compositionId }; }
  };
  const service = createSelectionCompositionService({
    store,
    compositionService,
    fingerprintBlob: async (blob) => ({ sha256: blob === sourceBlob ? sourceHash : blob === maskBlob ? maskHash : blob === rawBlob ? "d".repeat(64) : "e".repeat(64), size: blob.size, mimeType: blob.type }),
    decodePixels: async (blob, width, height) => {
      decodeCalls.push({ blob, width, height });
      return blob === sourceBlob ? sourcePixels : rawPixels;
    },
    decodeMask: async () => alphaMask,
    encodePng: async (pixels) => new Blob([pixels.data], { type: "image/png" }),
    uuid: () => `derived-${++nextId}`,
    now: () => 100 + nextId
  });
  return { service, store, job, sourcePixels, rawPixels, alphaMask, assets, attempts, sourceBlob, maskBlob, rawBlob, decodeCalls };
}

test("strict candidate composition is masked onto the source and saved as a recoverable preview", async () => {
  const state = await fixture();
  const result = await state.service.preview(state.job.jobId);
  const finalBlob = state.assets.get(result.assetId).blob;
  const finalBytes = new Uint8ClampedArray(await finalBlob.arrayBuffer());
  const selectedOffset = (1 * 4 + 1) * 4;
  const softOffset = (1 * 4 + 2) * 4;

  assert.equal(result.status, "ready");
  assert.equal(result.masked, true);
  assert.equal(finalBlob.type, "image/png");
  assert.deepEqual([...finalBytes.slice(0, 4)], [...state.sourcePixels.data.slice(0, 4)]);
  assert.deepEqual([...finalBytes.slice(selectedOffset, selectedOffset + 4)], [200, 0, 0, 255]);
  assert.deepEqual([...finalBytes.slice(softOffset, softOffset + 4)], [5, 10, 115, 255]);
  const attempt = state.attempts.get(result.compositionId);
  assert.equal(attempt.status, "ready");
  assert.equal(attempt.selectionMaskAssetId, state.job.selectionMaskAssetId);
  assert.equal(attempt.selectionMaskSha256, state.job.selectionMaskSha256);
  assert.deepEqual(state.decodeCalls.map(({ width, height }) => ({ width, height })), [
    { width: state.job.sourceWidth, height: state.job.sourceHeight },
    { width: state.job.sourceWidth, height: state.job.sourceHeight }
  ]);
});

test("refuses mask or source identity drift and exposes safe save through the existing composition bridge", async () => {
  const state = await fixture({ wrongMaskHash: true });
  await assert.rejects(state.service.preview(state.job.jobId), /选区掩码|摘要/);
  assert.equal([...state.attempts.values()].filter((attempt) => attempt.selectionMaskAssetId).length, 0);

  const valid = await fixture();
  const preview = await valid.service.preview(valid.job.jobId);
  assert.deepEqual(await valid.service.save(valid.job.jobId, preview.compositionId), {
    status: "saved", compositionId: preview.compositionId
  });
});

