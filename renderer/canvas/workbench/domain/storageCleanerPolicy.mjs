export const CANDIDATE_PROTECTION_WINDOW_MS = 10 * 60 * 1000;

function addIfId(set, value) {
  if (typeof value === "string" && value.trim()) set.add(value.trim());
}

export function buildProtectedAssetSet(inventory) {
  if (!inventory || typeof inventory !== "object" || Array.isArray(inventory)) {
    throw new TypeError("资产盘点数据无效，已中止清理保护集合构建。");
  }
  const requiredArrays = ["refinementJobs", "refinementTiles", "refinementAssets"];
  for (const key of requiredArrays) {
    if (!Array.isArray(inventory[key])) {
      throw new TypeError(`资产盘点缺少 ${key} 列表，已按 Fail-Closed 原则中止清理。`);
    }
  }

  const protectedAssetIds = new Set();
  const protectedCoreIds = new Set();

  for (const fav of Array.isArray(inventory.savedFavorites) ? inventory.savedFavorites : []) {
    addIfId(protectedAssetIds, fav?.id);
    addIfId(protectedCoreIds, fav?.assetId);
  }
  for (const ds of Array.isArray(inventory.deliverySets) ? inventory.deliverySets : []) {
    for (const id of Array.isArray(ds?.assetIds) ? ds.assetIds : []) addIfId(protectedAssetIds, id);
    addIfId(protectedAssetIds, ds?.versionId);
  }
  for (const asset of Array.isArray(inventory.creativeAssets) ? inventory.creativeAssets : []) {
    if (protectedAssetIds.has(asset?.versionId) || asset?.delivered === true) {
      addIfId(protectedAssetIds, asset?.id);
      addIfId(protectedAssetIds, asset?.blobId);
    }
  }
  for (const job of inventory.refinementJobs) {
    addIfId(protectedAssetIds, job?.sourceAssetId);
    addIfId(protectedAssetIds, job?.selectionMaskAssetId);
    if (["running", "preparing", "waiting", "submission-pending"].includes(job?.status)) {
      addIfId(protectedAssetIds, job?.latestCompositionAssetId);
    }
  }
  for (const tile of inventory.refinementTiles) {
    addIfId(protectedAssetIds, tile?.inputAssetId);
    addIfId(protectedAssetIds, tile?.selection?.candidateAssetId);
    if (["running", "waiting", "submission-pending", "submission-unknown"].includes(tile?.status)) {
      for (const c of Array.isArray(tile?.candidates) ? tile.candidates : []) {
        addIfId(protectedAssetIds, c?.assetId);
      }
    }
  }
  for (const attempt of Array.isArray(inventory.compositionAttempts) ? inventory.compositionAttempts : []) {
    if (["saved", "saving", "ready", "preparing"].includes(attempt?.status)) {
      addIfId(protectedAssetIds, attempt?.previewAssetId);
      addIfId(protectedAssetIds, attempt?.rawCompositionId);
    }
  }
  for (const batchItem of Array.isArray(inventory.recipeBatchItems) ? inventory.recipeBatchItems : []) {
    addIfId(protectedAssetIds, batchItem?.sourceAssetId);
    addIfId(protectedAssetIds, batchItem?.sourceBlobId);
    for (const id of Array.isArray(batchItem?.outputAssetIds) ? batchItem.outputAssetIds : []) {
      addIfId(protectedAssetIds, id);
    }
  }

  return Object.freeze({
    assetIds: protectedAssetIds,
    coreIds: protectedCoreIds
  });
}

export function classifyReclaimableAssets(inventory, {
  now = Date.now(),
  protectionWindowMs = CANDIDATE_PROTECTION_WINDOW_MS
} = {}) {
  const protectedSet = buildProtectedAssetSet(inventory);
  const unselectedCandidates = [];
  const staleCompositions = [];
  const thumbnails = [];

  for (const asset of inventory.refinementAssets) {
    if (!asset || typeof asset.assetId !== "string") continue;
    if (protectedSet.assetIds.has(asset.assetId)) continue;
    if (asset.role === "source" || asset.role === "selection-mask") continue;

    const size = Number.isSafeInteger(asset.size) && asset.size >= 0 ? asset.size : 0;
    const createdAt = Number(asset.createdAt) || 0;
    if (asset.role === "candidate") {
      if (now - createdAt < protectionWindowMs) continue;
      unselectedCandidates.push({ assetId: asset.assetId, jobId: asset.jobId || null, size });
    } else if (asset.role === "composition") {
      staleCompositions.push({ assetId: asset.assetId, jobId: asset.jobId || null, size });
    }
  }

  for (const thumb of Array.isArray(inventory.thumbnailCache) ? inventory.thumbnailCache : []) {
    if (!thumb || typeof thumb.cacheKey !== "string") continue;
    const size = Number.isSafeInteger(thumb.blobSize) && thumb.blobSize >= 0 ? thumb.blobSize : 0;
    thumbnails.push({ cacheKey: thumb.cacheKey, size });
  }

  const sumBytes = (list) => list.reduce((sum, item) => sum + item.size, 0);
  const candidateBytes = sumBytes(unselectedCandidates);
  const compositionBytes = sumBytes(staleCompositions);
  const thumbnailBytes = sumBytes(thumbnails);

  return {
    protectedCount: protectedSet.assetIds.size,
    unselectedCandidates,
    staleCompositions,
    thumbnails,
    counts: {
      unselectedCandidates: unselectedCandidates.length,
      staleCompositions: staleCompositions.length,
      thumbnails: thumbnails.length
    },
    bytes: {
      unselectedCandidates: candidateBytes,
      staleCompositions: compositionBytes,
      thumbnails: thumbnailBytes
    },
    totalReclaimableBytes: candidateBytes + compositionBytes + thumbnailBytes
  };
}
