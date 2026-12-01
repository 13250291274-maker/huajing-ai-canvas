const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const policyUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/storageCleanerPolicy.mjs")).href;

test("storageCleanerPolicy protects favorites, deliveries, selected candidates, sources, masks, and recent candidates", async () => {
  const { classifyReclaimableAssets } = await import(policyUrl);
  const now = 1_000_000_000;
  const inventory = {
    savedFavorites: [{ id: "fav-1", assetId: "core-1" }],
    deliverySets: [{ id: "ds-1", versionId: "ver-1", assetIds: ["delivered-1"] }],
    creativeAssets: [],
    refinementJobs: [{ jobId: "job-1", sourceAssetId: "src-1", selectionMaskAssetId: "mask-1", status: "completed" }],
    refinementTiles: [{
      key: '["job-1","r1c1"]',
      jobId: "job-1",
      tileId: "r1c1",
      status: "completed",
      selection: { candidateAssetId: "cand-selected" }
    }],
    compositionAttempts: [{ compositionId: "comp-1", jobId: "job-1", status: "saved", previewAssetId: "comp-saved" }],
    recipeBatchItems: [],
    refinementAssets: [
      { assetId: "src-1", jobId: "job-1", role: "source", size: 1000, createdAt: 1 },
      { assetId: "mask-1", jobId: "job-1", role: "selection-mask", size: 500, createdAt: 1 },
      { assetId: "cand-selected", jobId: "job-1", role: "candidate", size: 2000, createdAt: 1 },
      { assetId: "cand-recent", jobId: "job-1", role: "candidate", size: 3000, createdAt: now - 60_000 },
      { assetId: "cand-old-unselected", jobId: "job-1", role: "candidate", size: 4000, createdAt: now - 3_600_000 },
      { assetId: "comp-saved", jobId: "job-1", role: "composition", size: 5000, createdAt: 1 },
      { assetId: "comp-stale", jobId: "job-1", role: "composition", size: 6000, createdAt: 1 }
    ],
    thumbnailCache: [{ cacheKey: "thumb-1", blobSize: 700 }]
  };

  const result = classifyReclaimableAssets(inventory, { now });
  assert.deepEqual(result.unselectedCandidates.map((i) => i.assetId), ["cand-old-unselected"]);
  assert.deepEqual(result.staleCompositions.map((i) => i.assetId), ["comp-stale"]);
  assert.deepEqual(result.thumbnails.map((i) => i.cacheKey), ["thumb-1"]);
  assert.equal(result.totalReclaimableBytes, 4000 + 6000 + 700);
});

test("storageCleanerPolicy fails closed when inventory is incomplete", async () => {
  const { buildProtectedAssetSet } = await import(policyUrl);
  assert.throws(() => buildProtectedAssetSet({ refinementJobs: [] }), /Fail-Closed|缺少/);
});
