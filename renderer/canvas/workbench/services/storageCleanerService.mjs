import { classifyReclaimableAssets } from "../domain/storageCleanerPolicy.mjs";

const AUDIT_KEY = "jsbStorageCleanupLog";
const TOKEN_TTL_MS = 5 * 60 * 1000;

function safeSize(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function summarizeInventoryBytes(inventory, classified, tempBytes) {
  const refinementTotal = Array.isArray(inventory?.refinementAssets)
    ? inventory.refinementAssets.reduce((sum, item) => sum + safeSize(item?.size), 0)
    : 0;
  const creativeTotal = Array.isArray(inventory?.creativeAssets)
    ? inventory.creativeAssets.reduce((sum, item) => sum + safeSize(item?.size ?? item?.blobSize), 0)
    : 0;
  const thumbnailTotal = classified.bytes?.thumbnails || 0;
  const reclaimableDbBytes = (classified.bytes?.unselectedCandidates || 0)
    + (classified.bytes?.staleCompositions || 0)
    + thumbnailTotal;
  const totalDbBytes = refinementTotal + creativeTotal + thumbnailTotal;
  const protectedBytes = Math.max(0, totalDbBytes - reclaimableDbBytes);
  return {
    usedBytes: totalDbBytes + tempBytes,
    protectedBytes
  };
}

async function readBrowserStorageEstimate() {
  try {
    const estimate = await globalThis.navigator?.storage?.estimate?.();
    if (!estimate || typeof estimate !== "object") {
      return { browserUsageBytes: null, browserQuotaBytes: null };
    }
    return {
      browserUsageBytes: Number.isFinite(estimate.usage) && estimate.usage >= 0 ? estimate.usage : null,
      browserQuotaBytes: Number.isFinite(estimate.quota) && estimate.quota >= 0 ? estimate.quota : null
    };
  } catch {
    return { browserUsageBytes: null, browserQuotaBytes: null };
  }
}

export function createStorageCleanerService({
  storage,
  bridge,
  workbenchDb,
  now = () => Date.now(),
  uuid = () => globalThis.crypto?.randomUUID?.() || `scan-${Date.now()}`
} = {}) {
  if (!workbenchDb || !bridge) throw new TypeError("磁盘瘦身服务依赖无效。");
  let lastScan = null;

  function listAuditLogs() {
    try {
      const raw = storage?.getItem?.(AUDIT_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function appendAuditLog(entry) {
    if (!storage?.setItem) return;
    const next = [entry, ...listAuditLogs()].slice(0, 30);
    storage.setItem(AUDIT_KEY, JSON.stringify(next));
  }

  async function scan() {
    const inventory = await workbenchDb.listCleanupInventory();
    const classified = classifyReclaimableAssets(inventory, { now: now() });
    const tempScan = typeof bridge.scanTempCache === "function"
      ? await bridge.scanTempCache()
      : { itemCount: 0, totalBytes: 0, entries: [] };
    const tempBytes = tempScan.totalBytes || 0;
    const { usedBytes, protectedBytes } = summarizeInventoryBytes(inventory, classified, tempBytes);
    const { browserUsageBytes, browserQuotaBytes } = await readBrowserStorageEstimate();

    const scanToken = uuid();
    const result = {
      scanToken,
      scannedAt: now(),
      protectedCount: classified.protectedCount,
      usedBytes,
      protectedBytes,
      browserUsageBytes,
      browserQuotaBytes,
      counts: {
        ...classified.counts,
        tempFiles: tempScan.itemCount || 0
      },
      bytes: {
        ...classified.bytes,
        tempFiles: tempBytes
      },
      totalReclaimableBytes: classified.totalReclaimableBytes + tempBytes,
      plan: {
        unselectedCandidateIds: classified.unselectedCandidates.map((i) => i.assetId),
        staleCompositionIds: classified.staleCompositions.map((i) => i.assetId),
        thumbnailKeys: classified.thumbnails.map((i) => i.cacheKey),
        tempPaths: (tempScan.entries || []).map((e) => e.path)
      }
    };
    lastScan = result;
    return result;
  }

  async function execute({ scanToken, categories = ["unselectedCandidates", "staleCompositions", "thumbnails", "tempFiles"] } = {}) {
    if (!lastScan || lastScan.scanToken !== scanToken) {
      throw new Error("清理预览令牌无效或已失效，请重新扫描。");
    }
    if (now() - lastScan.scannedAt > TOKEN_TTL_MS) {
      throw new Error("清理预览已超过 5 分钟，请重新扫描后再执行。");
    }

    // Re-evaluate ProtectedAssetSet in real time before deleting anything (Fail-Closed).
    const freshInventory = await workbenchDb.listCleanupInventory();
    const freshClassified = classifyReclaimableAssets(freshInventory, { now: now() });
    const safeCandidateSet = new Set(freshClassified.unselectedCandidates.map((i) => i.assetId));
    const safeCompositionSet = new Set(freshClassified.staleCompositions.map((i) => i.assetId));

    const selectedCategories = new Set(Array.isArray(categories) ? categories : []);
    const deleteAssetIds = [];
    if (selectedCategories.has("unselectedCandidates")) {
      for (const id of lastScan.plan.unselectedCandidateIds) {
        if (safeCandidateSet.has(id)) deleteAssetIds.push(id);
      }
    }
    if (selectedCategories.has("staleCompositions")) {
      for (const id of lastScan.plan.staleCompositionIds) {
        if (safeCompositionSet.has(id)) deleteAssetIds.push(id);
      }
    }

    let deletedAssets = 0;
    let deletedThumbnails = 0;
    let freedTempBytes = 0;
    let deletedTempFiles = 0;

    if (deleteAssetIds.length > 0 && typeof workbenchDb.deleteUnselectedRefinementAssets === "function") {
      const res = await workbenchDb.deleteUnselectedRefinementAssets(deleteAssetIds);
      deletedAssets = res?.deleted || 0;
    }
    if (selectedCategories.has("thumbnails") && lastScan.plan.thumbnailKeys.length > 0
      && typeof workbenchDb.clearThumbnailCache === "function") {
      const res = await workbenchDb.clearThumbnailCache(lastScan.plan.thumbnailKeys);
      deletedThumbnails = res?.deleted || 0;
    }
    if (selectedCategories.has("tempFiles") && lastScan.plan.tempPaths.length > 0
      && typeof bridge.cleanTempCache === "function") {
      const res = await bridge.cleanTempCache({ paths: lastScan.plan.tempPaths });
      deletedTempFiles = res?.deletedCount || 0;
      freedTempBytes = res?.freedBytes || 0;
    }

    const summary = {
      executedAt: now(),
      deletedAssets,
      deletedThumbnails,
      deletedTempFiles,
      freedBytes: (selectedCategories.has("unselectedCandidates") ? freshClassified.bytes.unselectedCandidates : 0)
        + (selectedCategories.has("staleCompositions") ? freshClassified.bytes.staleCompositions : 0)
        + (selectedCategories.has("thumbnails") ? lastScan.bytes.thumbnails : 0)
        + freedTempBytes
    };
    appendAuditLog(summary);
    lastScan = null;
    return summary;
  }

  function getLastScan() {
    return lastScan;
  }

  return Object.freeze({
    scan,
    execute,
    listAuditLogs,
    getLastScan
  });
}
