"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { webcrypto } = require("node:crypto");
const { pathToFileURL } = require("node:url");

const servicePath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "storage", "portableBackupService.mjs");
const formatPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "storage", "portableBackup.mjs");

async function loadModules() {
  try {
    return { service: await import(pathToFileURL(servicePath)), format: await import(pathToFileURL(formatPath)) };
  } catch {
    return { service: null, format: null };
  }
}

async function digest(blob) {
  const hash = await webcrypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function backupInput() {
  const coreBlob = new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" });
  const favoriteBlob = new Blob([Uint8Array.from([4, 5, 6])], { type: "image/png" });
  const stores = {
    batches: [{ batchId: "batch-1", projectId: "project-1" }],
    batchItems: [],
    commandJournal: [{ commandId: "command-1", batchId: "batch-1", payload: { workflowMetadata: { prompt: "原样保留" } } }],
    workflowTemplates: [{ templateId: "template-1" }],
    workflowTemplateRevisions: [{ templateId: "template-1", revision: 1 }],
    workflowRuns: [{ workflowId: "run-1", templateId: "template-1", upstreamBatchId: "batch-1", paused: false, items: [] }],
    savedFavorites: [{ id: "favorite-1", assetId: "asset-1", name: "收藏", type: "image", mimeType: "image/png", size: 3,
      sha256: "a".repeat(64), sourceRefs: [], tags: [], savedAt: 1, updatedAt: 1 }],
    savedFavoriteBlobs: [{ id: "favorite-1" }],
    collections: [], collectionFavorites: [], resultTags: [], favoriteUses: [],
    refinementJobs: [], refinementTiles: [], refinementAssets: [], compositionAttempts: [],
    creativeProjects: [], creativeVersions: [], creativeAssets: [], creativeAssetBlobs: [], flowDefinitions: [],
    creativeRuns: [], creativeOperations: [], reviewDecisions: [], deliverySets: [],
    creationRecipes: [], recipeBatchRuns: [], recipeBatchItems: [], textLayers: []
  };
  return {
    coreSnapshot: {
      recordFiles: [
        { path: "core/records/projects.json", records: [{ id: "project-1", graph: { nodes: [] } }] },
        { path: "core/records/assets.json", records: [{ id: "asset-1", createdAt: 1, blobRef: "core/assets/00000001.blob" }] },
        { path: "core/records/runs.json", records: [] },
        { path: "core/records/libraryItems.json", records: [] },
        { path: "core/records/settings.json", records: [] }
      ],
      assets: [{ assetId: "asset-1", path: "core/assets/00000001.blob", mimeType: "image/png", size: 3, sha256: awaitHash(coreBlob), blob: coreBlob }],
      omittedSettings: [{ key: "material-library-directory", reason: "本地目录授权需重新连接" }]
    },
    stores,
    favoriteAssets: [{ assetId: "favorite-1", mimeType: "image/png", size: 3, blob: favoriteBlob }],
    featureSwitches: {
      workbench: true, batchPlanner: false, workflowRunner: true, assetLibrary: true, newExporter: false,
      refinementRunner: true, compositionEngine: true
    }
  };
}

function addRefinementFixture(input) {
  const blob = new Blob([Uint8Array.from([7, 8, 9])], { type: "image/png" });
  const metadata = {
    assetId: "ref-asset-1", jobId: "ref-job-1", role: "tile-result", mimeType: "image/png",
    size: blob.size, sha256: "", createdAt: 10
  };
  metadata.sha256 = "";
  input.stores.refinementJobs = [{ jobId: "ref-job-1", projectId: "project-1", status: "queued", revision: 1 }];
  input.stores.refinementTiles = [{
    key: '["ref-job-1","tile-1"]', jobId: "ref-job-1", tileId: "tile-1", taskId: "ref-task-1", status: "queued", revision: 1
  }];
  input.stores.refinementAssets = [metadata];
  input.stores.compositionAttempts = [{ compositionId: "composition-1", jobId: "ref-job-1", status: "pending", revision: 1 }];
  input.workbenchRefinementAssets = [{ ...metadata, blob }];
  return input;
}

function addCreativeAssetFixture(input) {
  const blob = new Blob([Uint8Array.from([13, 14, 15])], { type: "image/png" });
  input.stores.creativeProjects = [{ id: "creative-project-1" }];
  input.stores.creativeVersions = [{ id: "creative-version-1", projectId: "creative-project-1" }];
  input.stores.creativeAssets = [{ id: "creative-asset-1", projectId: "creative-project-1", blobId: "creative-blob-1" }];
  input.stores.creativeAssetBlobs = [{ blobId: "creative-blob-1", sha256: "", size: blob.size }];
  input.stores.flowDefinitions = [{ id: "flow-1", projectId: "creative-project-1" }];
  input.stores.creativeRuns = [{ id: "creative-run-1", projectId: "creative-project-1", flowId: "flow-1" }];
  input.stores.creativeOperations = [{ id: "creative-operation-1", runId: "creative-run-1" }];
  input.stores.reviewDecisions = [{ id: "review-1", projectId: "creative-project-1", versionId: "creative-version-1" }];
  input.stores.deliverySets = [{ id: "delivery-1", projectId: "creative-project-1", versionId: "creative-version-1" }];
  input.workbenchCreativeAssetBlobs = [{ blobId: "creative-blob-1", sha256: "", size: blob.size, blob }];
  return input;
}

function convertToV3Package(packageData) {
  const manifest = structuredClone(packageData.manifest);
  const legacyStores = [
    "batches", "batchItems", "commandJournal", "workflowTemplates", "workflowTemplateRevisions", "workflowRuns",
    "savedFavorites", "savedFavoriteBlobs", "collections", "collectionFavorites", "resultTags", "favoriteUses"
  ];
  const legacyFeatures = ["workbench", "batchPlanner", "workflowRunner", "assetLibrary", "newExporter"];
  manifest.databases.workbench.nativeVersion = 3;
  manifest.formatVersion = 1;
  manifest.databases.workbench.stores = Object.fromEntries(legacyStores.map((name) => [name, manifest.databases.workbench.stores[name]]));
  manifest.portableSettings.featureSwitches = Object.fromEntries(legacyFeatures.map((name) => [name, manifest.portableSettings.featureSwitches[name]]));
  const omittedStores = ["refinementJobs", "refinementTiles", "refinementAssets", "compositionAttempts", "creativeProjects",
    "creativeVersions", "creativeAssets", "creativeAssetBlobs", "flowDefinitions", "creativeRuns", "creativeOperations", "reviewDecisions", "deliverySets",
    "creationRecipes", "recipeBatchRuns", "recipeBatchItems", "textLayers"];
  manifest.files = manifest.files.filter((file) => !omittedStores.includes(file.store));
  manifest.assets = manifest.assets.filter((asset) => !omittedStores.includes(asset.store));
  manifest.totalBytes = manifest.files.reduce((total, file) => total + file.size, 0);
  const filesByPath = new Set(manifest.files.map((file) => file.path));
  return { manifest, files: packageData.files.filter((file) => filesByPath.has(file.path)) };
}

function convertToV4Package(packageData) {
  const manifest = structuredClone(packageData.manifest);
  const studioStores = ["creativeProjects", "creativeVersions", "creativeAssets", "creativeAssetBlobs", "flowDefinitions",
    "creativeRuns", "creativeOperations", "reviewDecisions", "deliverySets",
    "creationRecipes", "recipeBatchRuns", "recipeBatchItems", "textLayers"];
  manifest.formatVersion = 1;
  manifest.databases.workbench.nativeVersion = 4;
  manifest.databases.workbench.stores = Object.fromEntries(Object.entries(manifest.databases.workbench.stores)
    .filter(([name]) => !studioStores.includes(name)));
  manifest.files = manifest.files.filter((file) => !studioStores.includes(file.store));
  manifest.assets = manifest.assets.filter((asset) => !studioStores.includes(asset.store));
  manifest.totalBytes = manifest.files.reduce((total, file) => total + file.size, 0);
  const paths = new Set(manifest.files.map((file) => file.path));
  return { manifest, files: packageData.files.filter((file) => paths.has(file.path)) };
}

function convertToV5Package(packageData) {
  const packageV4 = convertToV4Package(packageData);
  packageV4.manifest.databases.workbench.nativeVersion = 5;
  return packageV4;
}

function convertToV7Package(packageData) {
  const manifest = structuredClone(packageData.manifest);
  manifest.formatVersion = 3;
  manifest.databases.workbench.nativeVersion = 7;
  delete manifest.databases.workbench.stores.textLayers;
  manifest.files = manifest.files.filter((file) => file.store !== "textLayers");
  manifest.assets = manifest.assets.filter((asset) => asset.store !== "textLayers");
  manifest.totalBytes = manifest.files.reduce((total, file) => total + file.size, 0);
  const paths = new Set(manifest.files.map((file) => file.path));
  return { manifest, files: packageData.files.filter((file) => paths.has(file.path)) };
}

async function buildPackageFromInput(format, input) {
  input.coreSnapshot.assets[0].sha256 = await digest(input.coreSnapshot.assets[0].blob);
  if (input.workbenchRefinementAssets?.length) {
    const sha256 = await digest(input.workbenchRefinementAssets[0].blob);
    input.workbenchRefinementAssets[0].sha256 = sha256;
    input.stores.refinementAssets[0].sha256 = sha256;
  }
  if (input.workbenchCreativeAssetBlobs?.length) {
    const sha256 = await digest(input.workbenchCreativeAssetBlobs[0].blob);
    input.workbenchCreativeAssetBlobs[0].sha256 = sha256;
    input.stores.creativeAssetBlobs[0].sha256 = sha256;
  }
  return format.buildPortableBackupPackage({
    coreSnapshot: input.coreSnapshot,
    workbenchRecords: input.stores,
    workbenchAssets: input.favoriteAssets,
    workbenchRefinementAssets: input.workbenchRefinementAssets || [],
    workbenchCreativeAssetBlobs: input.workbenchCreativeAssetBlobs || [],
    featureSwitches: input.featureSwitches,
    createdAt: "2026-11-03T00:00:00.000Z",
    digestBlob: digest
  });
}

function blankStarterProject() {
  return {
    id: "project-123e4567-e89b-12d3-a456-426614174000",
    name: "我的第一个画布",
    graph: { nodes: [], edges: [] },
    createdAt: 1700000000000,
    updatedAt: 1700000000000
  };
}

function awaitHash(blob) {
  // Test fixture asset hashes are calculated after the fixture is created.
  return blob.size ? "" : "";
}

function createFakeWorkbenchDb(seedStores) {
  let transfer = null;
  const records = Object.fromEntries(Object.entries(seedStores).map(([name, rows]) => [name, structuredClone(rows)]));
  const db = {
    async getActivePortableTransfer() { return transfer && ["in_progress", "blocked"].includes(transfer.status) ? structuredClone(transfer) : null; },
    async getPortableTransfer(id) { return transfer?.transferId === id ? structuredClone(transfer) : undefined; },
    async beginPortableTransfer(value, { requireEmptyTarget } = {}) {
      if (transfer && ["in_progress", "blocked"].includes(transfer.status)) throw new Error("already active");
      if (requireEmptyTarget && Object.entries(records).some(([name, rows]) => !["resultIndex", "thumbnailCache", "transferJournal"].includes(name) && rows.length)) {
        throw new Error("不是空白工作台");
      }
      transfer = structuredClone(value);
      return structuredClone(transfer);
    },
    async updatePortableTransfer(id, patch) {
      if (!transfer || transfer.transferId !== id) throw new Error("找不到转移");
      transfer = { ...transfer, ...structuredClone(patch) };
      return structuredClone(transfer);
    },
    async readPortableStorePage(storeName, offset, limit) {
      const rows = records[storeName] || [];
      const page = rows.slice(offset, offset + limit).map((row) => {
        if (storeName === "savedFavoriteBlobs") return { id: row.id };
        if (storeName === "refinementAssets") {
          const { blob, ...metadata } = row;
          return structuredClone(metadata);
        }
        if (storeName === "creativeAssetBlobs") {
          const { blob, ...metadata } = row;
          return structuredClone(metadata);
        }
        return structuredClone(row);
      });
      return { storeName, offset, records: page, nextOffset: offset + page.length, done: offset + page.length >= rows.length, totalCount: rows.length };
    },
    async loadFavoriteBlob(id) { return records.savedFavoriteBlobs.find((row) => row.id === id)?.blob; },
    async getFavorite(id) { return records.savedFavorites.find((row) => row.id === id); },
    async getRefinementAssetForTransfer(id) {
      const asset = records.refinementAssets.find((row) => row.assetId === id);
      return asset && structuredClone(asset);
    },
    async getCreativeAssetBlobForTransfer(id) {
      const asset = records.creativeAssetBlobs.find((row) => row.blobId === id);
      return asset && structuredClone(asset);
    },
    async writePortableStore(id, storeName, rows) {
      if (!transfer || transfer.transferId !== id || transfer.status !== "in_progress") throw new Error("恢复未进行");
      if ((records[storeName] || []).length) throw new Error("ConstraintError");
      records[storeName] = rows.map((row) => storeName === "batches"
        ? { ...structuredClone(row), restorePaused: true, restoreOrigin: "huajing-workbench-backup/v1" }
        : storeName === "workflowRuns"
          ? { ...structuredClone(row), paused: true, restorePaused: true, restoreOrigin: "huajing-workbench-backup/v1" }
          : storeName === "refinementJobs" || storeName === "refinementTiles"
            ? { ...structuredClone(row), status: "paused", restorePaused: true, restoreOrigin: "huajing-workbench-backup/v1" }
            : storeName === "refinementAssets"
              ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== "blobRef"))
            : storeName === "creativeAssetBlobs"
              ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== "blobRef"))
              : structuredClone(row));
    },
    async restoreFavoriteBlob(id, favoriteId, blob) {
      if (!transfer || transfer.transferId !== id || transfer.status !== "in_progress") throw new Error("恢复未进行");
      if ((records.savedFavoriteBlobs || []).some((row) => row.id === favoriteId)) throw new Error("ConstraintError");
      records.savedFavoriteBlobs.push({ id: favoriteId, blob });
    },
    async restoreRefinementAssetBlob(id, metadata, blob) {
      if (!transfer || transfer.transferId !== id || transfer.status !== "in_progress") throw new Error("恢复未进行");
      const row = records.refinementAssets.find((asset) => asset.assetId === metadata.assetId);
      if (!row || row.jobId !== metadata.jobId || row.role !== metadata.role || row.sha256 !== metadata.sha256
        || row.size !== metadata.size || row.mimeType !== metadata.mimeType || blob.size !== metadata.size || blob.type !== metadata.mimeType) {
        throw new Error("精修素材元数据与 Blob 不匹配");
      }
      row.blob = blob;
      return { assetId: metadata.assetId, size: blob.size, mimeType: blob.type };
    },
    async restoreCreativeAssetBlob(id, metadata, blob) {
      if (!transfer || transfer.transferId !== id || transfer.status !== "in_progress") throw new Error("恢复未进行");
      const row = records.creativeAssetBlobs.find((asset) => asset.blobId === metadata.blobId);
      if (!row || row.sha256 !== metadata.sha256 || row.size !== metadata.size
        || blob.size !== metadata.size || blob.type !== metadata.mimeType) throw new Error("创作素材元数据与 Blob 不匹配");
      if (row.blob) throw new Error("ConstraintError");
      row.blob = blob;
      return { blobId: metadata.blobId, size: blob.size, mimeType: blob.type };
    },
    async inspectPortableRestoreProgress(id, expected) {
      if (!transfer || transfer.transferId !== id) throw new Error("找不到转移");
      const completeStores = Object.keys(expected).filter((name) => name !== "savedFavoriteBlobs"
        && (records[name] || []).length === expected[name].length);
      const expectedBlobIds = (expected.savedFavoriteBlobs || []).map(({ id: favoriteId }) => favoriteId);
      const actualBlobIds = (records.savedFavoriteBlobs || []).map(({ id: favoriteId }) => favoriteId);
      const expectedRefinementIds = (expected.refinementAssets || []).map(({ assetId }) => assetId);
      const actualRefinementIds = (records.refinementAssets || []).filter(({ blob }) => blob).map(({ assetId }) => assetId);
      const expectedCreativeBlobIds = (expected.creativeAssetBlobs || []).map(({ blobId }) => blobId);
      const actualCreativeBlobIds = (records.creativeAssetBlobs || []).filter(({ blob }) => blob).map(({ blobId }) => blobId);
      return {
        completedStores: completeStores,
        nextStore: null,
        savedFavoriteBlobIds: actualBlobIds,
        refinementAssetIds: actualRefinementIds,
        creativeAssetBlobIds: actualCreativeBlobIds,
        complete: completeStores.length === Object.keys(expected).length - 1
          && JSON.stringify(actualBlobIds) === JSON.stringify(expectedBlobIds)
          && JSON.stringify(actualRefinementIds) === JSON.stringify(expectedRefinementIds)
          && JSON.stringify(actualCreativeBlobIds) === JSON.stringify(expectedCreativeBlobIds)
      };
    },
    async clearPortableRestoreTarget(id, expected) {
      if (!transfer || transfer.transferId !== id) throw new Error("找不到转移");
      for (const name of Object.keys(expected)) records[name] = [];
      return { cleared: true };
    },
    async close() {}
  };
  return { db, records, get transfer() { return transfer; } };
}

function createFakeBridge(packages) {
  let selected = packages;
  const filesByRestore = new Map();
  const taskSubmissions = [];
  return {
    get taskSubmissions() { return taskSubmissions; },
    async sendMessage(message) {
      if (message?.type === "RUN_TASK") taskSubmissions.push(structuredClone(message));
      return { accepted: true };
    },
    setPackage(value) { selected = value; },
    async beginWorkbenchBackupRestore() {
      const restoreId = "restore-source-1";
      const byId = new Map(selected.files.map((file, index) => [String(index), file.blob]));
      filesByRestore.set(restoreId, byId);
      return {
        restoreId,
        manifest: selected.manifest,
        files: selected.manifest.files.map((file, index) => ({ fileId: String(index), path: file.path, size: file.size, sha256: file.sha256 }))
      };
    },
    async readWorkbenchBackupChunk(restoreId, fileId, offset) {
      const blob = filesByRestore.get(restoreId)?.get(fileId);
      if (!blob) throw new Error("找不到备份文件");
      const end = Math.min(blob.size, offset + 1024 * 1024);
      return { bytes: [...new Uint8Array(await blob.slice(offset, end).arrayBuffer())], totalBytes: blob.size };
    },
    async finishWorkbenchBackupRestore() {},
    async cancelWorkbenchBackupRestore() {}
  };
}

function createFakeCoreWriteGate(events = []) {
  let transferId = null;
  return {
    async begin(id) { events.push(`lock:${id}`); if (transferId && transferId !== id) throw new Error("Core gate already active"); transferId = id; },
    async adopt(id) { events.push(`adopt:${id}`); if (transferId && transferId !== id) throw new Error("Core gate transfer mismatch"); transferId = id; },
    async confirmStarted(id) { events.push(`confirmed:${id}`); if (transferId !== id) throw new Error("Core gate transfer mismatch"); },
    async releaseRejectedBegin(id) { events.push(`reject-release:${id}`); if (transferId !== id) throw new Error("Core gate transfer mismatch"); transferId = null; },
    async releaseTerminal(id, status) { events.push(`release:${id}:${status}`); if (transferId !== id) throw new Error("Core gate transfer mismatch"); transferId = null; },
    withPortableWritePermit(id, work) { if (transferId !== id) throw new Error("Core write permit mismatch"); return work(); },
    failClosed(error) { events.push(`fail-closed:${error?.message || "error"}`); },
    get transferId() { return transferId; }
  };
}

function makeRestoreCoordinator({ service, pack, workbench, uuid = "restore-v4-test", settings = new Map(), queueSnapshot } = {}) {
  let queueCalls = 0;
  const bridge = createFakeBridge(pack);
  const coordinator = service.createPortableBackupService({
    coreStorage: {
      async assertCorePortableTargetEmpty() { return { preservedStarterProject: null }; },
      async inspectCorePortableRestoreProgress() { return { complete: false, cursor: null, completedStores: [] }; },
      async restoreCorePortableRecords(snapshot, { readAsset, onProgress }) {
        for (const asset of snapshot.assets) await readAsset(asset.path, asset);
        await onProgress({ cursor: { storePath: "core/records/settings.json", lastKey: null, assetIndex: snapshot.assets.length } });
      },
      async clearCorePortableTarget() { return { cleared: true }; }
    },
    workbenchDb: workbench.db,
    coreWriteGate: createFakeCoreWriteGate(),
    beginTransfer: async (record, options) => ({ accepted: true, result: await workbench.db.beginPortableTransfer(record, options) }),
    bridge,
    indexedDB: {},
    settingsStorage: { getItem(key) { return settings.get(key) ?? null; }, setItem(key, value) { settings.set(key, value); } },
    getQueueSnapshot: async () => { queueCalls += 1; return queueSnapshot || { accepted: true, snapshot: { waiting: [], running: [] } }; },
    digestBlob: digest,
    uuid: () => uuid,
    now: () => "2026-11-03T00:00:01.000Z"
  });
  return { coordinator, bridge, settings, get queueCalls() { return queueCalls; } };
}

test("portable restore verifies every file and reference before import, then imports with paused workflow markers", async () => {
  const { service, format } = await loadModules();
  assert.equal(typeof service?.createPortableBackupService, "function", "portable backup coordinator validates before restoring");
  const input = backupInput();
  input.coreSnapshot.assets[0].sha256 = await digest(input.coreSnapshot.assets[0].blob);
  const pack = await format.buildPortableBackupPackage({
    coreSnapshot: input.coreSnapshot,
    workbenchRecords: input.stores,
    workbenchAssets: input.favoriteAssets,
    featureSwitches: input.featureSwitches,
    createdAt: "2026-11-03T00:00:00.000Z",
    digestBlob: digest
  });
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.keys(input.stores).map((name) => [name, []])));
  const settings = new Map();
  let coreRestored = false;
  const coreStorage = {
    async assertCorePortableTargetEmpty() { return { preservedStarterProject: null }; },
    async inspectCorePortableRestoreProgress() { return { complete: false, cursor: null, completedStores: [] }; },
    async restoreCorePortableRecords(snapshot, { readAsset, onProgress, writePermit }) {
      assert.equal(snapshot.assets[0].blob, undefined, "the restore snapshot keeps metadata only");
      const asset = await readAsset("core/assets/00000001.blob", { assetId: "asset-1", size: 3, mimeType: "image/png" });
      assert.equal(asset.size, 3);
      await onProgress({ cursor: { storePath: "core/records/settings.json", lastKey: null, assetIndex: 1 } });
      writePermit(() => {});
      coreRestored = true;
    }
  };
  const bridge = createFakeBridge(pack);
  const coordinator = service.createPortableBackupService({
    coreStorage,
    workbenchDb: workbench.db,
    coreWriteGate: createFakeCoreWriteGate(),
    beginTransfer: async (record, options) => ({ accepted: true, result: await workbench.db.beginPortableTransfer(record, options) }),
    bridge,
    indexedDB: {},
    settingsStorage: { getItem(key) { return settings.get(key) ?? null; }, setItem(key, value) { settings.set(key, value); } },
    getQueueSnapshot: async () => ({ accepted: true, snapshot: { waiting: [], running: [] } }),
    digestBlob: digest,
    uuid: () => "restore-test",
    now: () => "2026-11-03T00:00:01.000Z"
  });

  const result = await coordinator.restoreBackup();
  assert.equal(result.status, "complete");
  assert.equal(coreRestored, true);
  assert.equal(workbench.transfer.status, "complete");
  assert.equal(workbench.records.batches[0].restorePaused, true);
  assert.equal(workbench.records.workflowRuns[0].paused, true);
  assert.deepEqual(workbench.records.commandJournal[0].payload.workflowMetadata, { prompt: "原样保留" });
  assert.deepEqual(JSON.parse(settings.get("jsb.workbench.feature-switches.v1")), input.featureSwitches);
});

test("portable restore rejects a corrupted asset hash before creating a transfer journal", async () => {
  const { service, format } = await loadModules();
  assert.equal(typeof service?.createPortableBackupService, "function");
  const input = backupInput();
  input.coreSnapshot.assets[0].sha256 = await digest(input.coreSnapshot.assets[0].blob);
  const pack = await format.buildPortableBackupPackage({
    coreSnapshot: input.coreSnapshot, workbenchRecords: input.stores, workbenchAssets: input.favoriteAssets,
    featureSwitches: input.featureSwitches, createdAt: "2026-11-03T00:00:00.000Z", digestBlob: digest
  });
  const corruptedFiles = pack.files.map((file) => ({ ...file }));
  const index = corruptedFiles.findIndex((file) => file.kind === "asset");
  corruptedFiles[index] = { ...corruptedFiles[index], blob: new Blob([Uint8Array.from([9, 9, 9])], { type: "image/png" }) };
  const corrupted = { manifest: pack.manifest, files: corruptedFiles };
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.keys(input.stores).map((name) => [name, []])));
  const coordinator = service.createPortableBackupService({
    coreStorage: { async assertCorePortableTargetEmpty() { throw new Error("should not reach target preflight"); } },
    workbenchDb: workbench.db,
    coreWriteGate: createFakeCoreWriteGate(),
    beginTransfer: async (record, options) => ({ accepted: true, result: await workbench.db.beginPortableTransfer(record, options) }),
    bridge: createFakeBridge(corrupted),
    indexedDB: {},
    settingsStorage: { getItem() { return null; }, setItem() {} },
    getQueueSnapshot: async () => ({ waiting: [], running: [] }),
    digestBlob: digest,
    uuid: () => "bad-test",
    now: () => "2026-11-03T00:00:01.000Z"
  });

  await assert.rejects(coordinator.restoreBackup(), /哈希/);
  assert.equal(workbench.transfer, null);
  assert.ok(Object.values(workbench.records).every((rows) => rows.length === 0));
});

test("portable v6 restore writes refinement metadata and Blob, then leaves jobs and tiles paused without RUN_TASK", async () => {
  const { service, format } = await loadModules();
  const input = addRefinementFixture(backupInput());
  const pack = await buildPackageFromInput(format, input);
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []])));
  const restore = makeRestoreCoordinator({ service, pack, workbench });

  const result = await restore.coordinator.restoreBackup();

  assert.equal(result.status, "complete");
  assert.equal(pack.manifest.databases.workbench.nativeVersion, 8);
  assert.equal(workbench.transfer.restoreTarget, "gpt-node-canvas@20+huajing-workbench@8");
  assert.equal(workbench.records.refinementJobs[0].status, "paused");
  assert.equal(workbench.records.refinementJobs[0].restorePaused, true);
  assert.equal(workbench.records.refinementTiles[0].status, "paused");
  assert.equal(workbench.records.refinementTiles[0].restorePaused, true);
  assert.equal(workbench.records.refinementAssets[0].blob.size, input.workbenchRefinementAssets[0].size);
  assert.equal(workbench.records.refinementAssets[0].blob.type, "image/png");
  assert.equal(workbench.records.refinementAssets[0].blobRef, undefined);
  assert.equal(restore.bridge.taskSubmissions.length, 0);
  assert.equal(restore.queueCalls, 3);
});

test("portable format v1 workbench v4 backups still restore into the v6 target", async () => {
  const { service, format } = await loadModules();
  const input = addRefinementFixture(backupInput());
  const pack = convertToV4Package(await buildPackageFromInput(format, input));
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []])));
  const restore = makeRestoreCoordinator({ service, pack, workbench, uuid: "restore-v4-test" });

  const result = await restore.coordinator.restoreBackup();

  assert.equal(result.status, "complete");
  assert.equal(workbench.transfer.restoreTarget, "gpt-node-canvas@20+huajing-workbench@8");
  assert.equal(workbench.records.refinementJobs[0].status, "paused");
  assert.equal(workbench.records.refinementAssets[0].blob.size, input.workbenchRefinementAssets[0].size);
  assert.equal(restore.bridge.taskSubmissions.length, 0);
});

test("portable format v1 workbench v5 backups still restore into the v6 target", async () => {
  const { service, format } = await loadModules();
  const input = addRefinementFixture(backupInput());
  const pack = convertToV5Package(await buildPackageFromInput(format, input));
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []])));
  const restore = makeRestoreCoordinator({ service, pack, workbench, uuid: "restore-v5-test" });

  const result = await restore.coordinator.restoreBackup();

  assert.equal(result.status, "complete");
  assert.equal(pack.manifest.formatVersion, 1);
  assert.equal(pack.manifest.databases.workbench.nativeVersion, 5);
  assert.equal(workbench.transfer.restoreTarget, "gpt-node-canvas@20+huajing-workbench@8");
  assert.equal(workbench.records.refinementAssets[0].blob.size, input.workbenchRefinementAssets[0].size);
});

test("portable v3 restore fills missing refinement tables and feature switches from v4 defaults", async () => {
  const { service, format } = await loadModules();
  const input = backupInput();
  const pack = convertToV3Package(await buildPackageFromInput(format, input));
  assert.equal(pack.manifest.databases.workbench.nativeVersion, 3);
  assert.equal(pack.manifest.formatVersion, 1);
  const seed = Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []]));
  seed.resultIndex = [{ resultId: "derived-result" }];
  seed.thumbnailCache = [{ cacheKey: "derived-thumbnail" }];
  seed.transferJournal = [{ transferId: "old-complete", status: "complete" }];
  const workbench = createFakeWorkbenchDb(seed);
  const settings = new Map();
  const restore = makeRestoreCoordinator({ service, pack, workbench, settings, uuid: "restore-v3-test" });

  const result = await restore.coordinator.restoreBackup();

  assert.equal(result.status, "complete");
  for (const storeName of ["refinementJobs", "refinementTiles", "refinementAssets", "compositionAttempts"]) {
    assert.deepEqual(workbench.records[storeName], []);
  }
  assert.deepEqual(workbench.records.resultIndex, [{ resultId: "derived-result" }]);
  assert.deepEqual(workbench.records.thumbnailCache, [{ cacheKey: "derived-thumbnail" }]);
  assert.equal(workbench.records.transferJournal[0].transferId, "old-complete");
  const restoredSwitches = JSON.parse(settings.get("jsb.workbench.feature-switches.v1"));
  assert.equal(restoredSwitches.refinementRunner, true);
  assert.equal(restoredSwitches.compositionEngine, true);
});

test("portable v2 restore verifies and writes creative asset Blobs separately from v6 records", async () => {
  const { service, format } = await loadModules();
  const input = addCreativeAssetFixture(backupInput());
  const pack = await buildPackageFromInput(format, input);
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []])));
  const restore = makeRestoreCoordinator({ service, pack, workbench, uuid: "restore-creative-test" });

  const result = await restore.coordinator.restoreBackup();

  assert.equal(result.status, "complete");
  assert.equal(workbench.transfer.restoreTarget, "gpt-node-canvas@20+huajing-workbench@8");
  assert.equal(workbench.records.creativeProjects[0].id, "creative-project-1");
  assert.equal(workbench.records.creativeAssets[0].blobId, "creative-blob-1");
  assert.equal(workbench.records.creativeAssetBlobs[0].blob.size, 3);
  assert.equal(workbench.records.creativeAssetBlobs[0].blob.type, "image/png");
  assert.equal(workbench.records.creativeAssetBlobs[0].blobRef, undefined);
  assert.equal(await digest(workbench.records.creativeAssetBlobs[0].blob), input.stores.creativeAssetBlobs[0].sha256);
  assert.equal(restore.bridge.taskSubmissions.length, 0);
});

test("portable format v3 workbench v7 backups still restore into the v8 target", async () => {
  const { service, format } = await loadModules();
  const input = addCreativeAssetFixture(backupInput());
  input.stores.creationRecipes = [{
    recipeId: "recipe-v7-restore",
    name: "旧版配方",
    category: "通用",
    generation: { promptTemplate: "纯净背景产品主图" },
    createdAt: 1,
    updatedAt: 1
  }];
  const pack = convertToV7Package(await buildPackageFromInput(format, input));
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []])));
  const restore = makeRestoreCoordinator({ service, pack, workbench, uuid: "restore-v7-test" });

  const result = await restore.coordinator.restoreBackup();

  assert.equal(result.status, "complete");
  assert.equal(pack.manifest.formatVersion, 3);
  assert.equal(pack.manifest.databases.workbench.nativeVersion, 7);
  assert.equal(workbench.transfer.restoreTarget, "gpt-node-canvas@20+huajing-workbench@8");
  assert.deepEqual(workbench.records.textLayers, []);
  assert.equal(workbench.records.creationRecipes[0].recipeId, "recipe-v7-restore");
  assert.equal(workbench.records.creativeProjects[0].id, "creative-project-1");
  assert.equal(restore.bridge.taskSubmissions.length, 0);
});

test("portable v2 restore rejects a corrupted creative Blob before creating a transfer", async () => {
  const { service, format } = await loadModules();
  const input = addCreativeAssetFixture(backupInput());
  const pack = await buildPackageFromInput(format, input);
  const index = pack.files.findIndex((file) => file.store === "creativeAssetBlobs" && file.kind === "asset");
  pack.files[index] = { ...pack.files[index], blob: new Blob([Uint8Array.from([0, 0, 0])], { type: "image/png" }) };
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []])));
  const restore = makeRestoreCoordinator({ service, pack, workbench, uuid: "bad-creative-hash" });

  await assert.rejects(restore.coordinator.restoreBackup(), /SHA-256|哈希/);
  assert.equal(workbench.transfer, null);
  assert.deepEqual(workbench.records.creativeAssetBlobs, []);
});

test("portable v2 restore resumes after creative Blob metadata is written", async () => {
  const { service, format } = await loadModules();
  const input = addCreativeAssetFixture(backupInput());
  const pack = await buildPackageFromInput(format, input);
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []])));
  const restoreBlob = workbench.db.restoreCreativeAssetBlob.bind(workbench.db);
  let interruptOnce = true;
  workbench.db.restoreCreativeAssetBlob = async (...args) => {
    if (interruptOnce) {
      interruptOnce = false;
      throw new Error("simulated interruption before creative Blob restore");
    }
    return restoreBlob(...args);
  };
  const restore = makeRestoreCoordinator({ service, pack, workbench, uuid: "resume-creative-test" });

  await assert.rejects(restore.coordinator.restoreBackup(), /simulated interruption/);
  assert.equal(workbench.transfer.status, "blocked");
  assert.equal(workbench.records.creativeAssetBlobs[0].blob, undefined);

  const result = await restore.coordinator.restoreBackup();
  assert.equal(result.status, "complete");
  assert.equal(workbench.records.creativeAssetBlobs[0].blob.size, input.workbenchCreativeAssetBlobs[0].size);
  assert.equal(await digest(workbench.records.creativeAssetBlobs[0].blob), input.stores.creativeAssetBlobs[0].sha256);
});

test("portable v2 abandon refuses a creative Blob changed after an interrupted restore", async () => {
  const { service, format } = await loadModules();
  const input = addCreativeAssetFixture(backupInput());
  const pack = await buildPackageFromInput(format, input);
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []])));
  const restoreBlob = workbench.db.restoreCreativeAssetBlob.bind(workbench.db);
  workbench.db.restoreCreativeAssetBlob = async (...args) => {
    await restoreBlob(...args);
    throw new Error("simulated interruption after creative Blob write");
  };
  const restore = makeRestoreCoordinator({ service, pack, workbench, uuid: "abandon-creative-test" });

  await assert.rejects(restore.coordinator.restoreBackup(), /simulated interruption/);
  assert.equal(workbench.transfer.status, "blocked");
  workbench.records.creativeAssetBlobs[0].blob = new Blob([Uint8Array.from([0, 0, 0])], { type: "image/png" });

  await assert.rejects(restore.coordinator.abandonBackup(), /创作素材 Blob 与本次备份不匹配/);
  assert.equal(workbench.records.creativeAssetBlobs.length, 1);
  assert.equal(workbench.transfer.status, "blocked");
});

test("portable restore rejects a corrupted refinement Blob hash before creating a transfer", async () => {
  const { service, format } = await loadModules();
  const input = addRefinementFixture(backupInput());
  const pack = await buildPackageFromInput(format, input);
  const assetIndex = pack.files.findIndex((file) => file.store === "refinementAssets" && file.kind === "asset");
  pack.files[assetIndex] = { ...pack.files[assetIndex], blob: new Blob([Uint8Array.from([0, 0, 0])], { type: "image/png" }) };
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []])));
  const restore = makeRestoreCoordinator({ service, pack, workbench, uuid: "bad-refinement-hash" });

  await assert.rejects(restore.coordinator.restoreBackup(), /哈希/);
  assert.equal(workbench.transfer, null);
  assert.deepEqual(workbench.records.refinementAssets, []);
});

test("portable restore verifies existing refinement Blob hashes when resuming an interrupted restore", async () => {
  const { service, format } = await loadModules();
  const input = addRefinementFixture(backupInput());
  const pack = await buildPackageFromInput(format, input);
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []])));
  const writeBlob = workbench.db.restoreRefinementAssetBlob.bind(workbench.db);
  let interruptAfterFirstBlob = true;
  workbench.db.restoreRefinementAssetBlob = async (...args) => {
    const result = await writeBlob(...args);
    if (interruptAfterFirstBlob) {
      interruptAfterFirstBlob = false;
      throw new Error("simulated interruption after refinement Blob write");
    }
    return result;
  };
  const restore = makeRestoreCoordinator({ service, pack, workbench, uuid: "resume-refinement-test" });

  await assert.rejects(restore.coordinator.restoreBackup(), /simulated interruption/);
  assert.equal(workbench.transfer.status, "blocked");
  workbench.records.refinementAssets[0].blob = new Blob([Uint8Array.from([0, 0, 0])], { type: "image/png" });

  await assert.rejects(restore.coordinator.restoreBackup(), /已恢复的精修素材.*不匹配/);
  assert.equal(workbench.transfer.status, "blocked");
  await assert.rejects(restore.coordinator.abandonBackup(), /Blob 与本次备份不匹配/);
  assert.equal(workbench.records.refinementAssets.length, 1);
  assert.equal(workbench.records.refinementAssets[0].blob.size, 3);
  assert.equal(workbench.transfer.status, "blocked");
});

test("abandoning portable restore clears only its owned refinement Blobs and leaves derived tables alone", async () => {
  const { service, format } = await loadModules();
  const input = addRefinementFixture(backupInput());
  const pack = await buildPackageFromInput(format, input);
  const seed = Object.fromEntries(Object.entries(input.stores).map(([name]) => [name, []]));
  seed.resultIndex = [{ resultId: "derived-result" }];
  seed.thumbnailCache = [{ cacheKey: "derived-thumbnail" }];
  const workbench = createFakeWorkbenchDb(seed);
  const writeBlob = workbench.db.restoreRefinementAssetBlob.bind(workbench.db);
  workbench.db.restoreRefinementAssetBlob = async (...args) => {
    await writeBlob(...args);
    throw new Error("simulated interruption after refinement Blob write");
  };
  const restore = makeRestoreCoordinator({ service, pack, workbench, uuid: "abandon-refinement-test" });

  await assert.rejects(restore.coordinator.restoreBackup(), /simulated interruption/);
  assert.equal(workbench.records.refinementAssets[0].blob.size, 3);
  assert.equal((await restore.coordinator.abandonBackup()).status, "abandoned");

  assert.deepEqual(workbench.records.refinementAssets, []);
  assert.deepEqual(workbench.records.resultIndex, [{ resultId: "derived-result" }]);
  assert.deepEqual(workbench.records.thumbnailCache, [{ cacheKey: "derived-thumbnail" }]);
});

test("portable export refuses a waiting or running queue before opening a transfer or folder picker", async () => {
  const { service } = await loadModules();
  const input = backupInput();
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.keys(input.stores).map((name) => [name, []])));
  let beginCalls = 0;
  let pickerCalls = 0;
  let queue = { accepted: true, snapshot: { waiting: [{ taskId: "task-1" }], running: [] } };
  const coordinator = service.createPortableBackupService({
    coreStorage: {},
    workbenchDb: workbench.db,
    coreWriteGate: createFakeCoreWriteGate(),
    beginTransfer: async () => { beginCalls += 1; return { accepted: true }; },
    bridge: { async beginWorkbenchBackupExport() { pickerCalls += 1; } },
    indexedDB: {},
    settingsStorage: { getItem() { return null; }, setItem() {} },
    getQueueSnapshot: async () => queue,
    uuid: () => "busy-test",
    now: () => "2026-11-03T00:00:01.000Z"
  });

  await assert.rejects(coordinator.exportBackup(), /先让所有任务完成或停止/);
  assert.equal(beginCalls, 0);
  assert.equal(pickerCalls, 0);
  assert.equal(workbench.transfer, null);

  queue = { accepted: true, snapshot: { waiting: [], running: [{ taskId: "task-2" }] } };
  await assert.rejects(coordinator.exportBackup(), /先让所有任务完成或停止/);
  assert.equal(beginCalls, 0);
  assert.equal(pickerCalls, 0);
  assert.equal(workbench.transfer, null);
});

test("an explicit BEGIN rejection releases only the pending Core lock", async () => {
  const { service } = await loadModules();
  const input = backupInput();
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.keys(input.stores).map((name) => [name, []])));
  const coreWriteGate = createFakeCoreWriteGate();
  const coordinator = service.createPortableBackupService({
    coreStorage: {}, workbenchDb: workbench.db, coreWriteGate,
    beginTransfer: async () => ({ accepted: false, error: "队列仍有任务" }),
    bridge: {}, indexedDB: {}, settingsStorage: { getItem() { return null; }, setItem() {} },
    getQueueSnapshot: async () => ({ waiting: [], running: [] }), uuid: () => "begin-busy-test"
  });

  await assert.rejects(coordinator.exportBackup(), /队列仍有任务/);
  assert.equal(coreWriteGate.transferId, null);
  assert.equal(workbench.transfer, null);
});

test("an uncertain BEGIN result and unreadable journal preserve the Core lock", async () => {
  const { service } = await loadModules();
  const input = backupInput();
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.keys(input.stores).map((name) => [name, []])));
  const originalReadActive = workbench.db.getActivePortableTransfer;
  let reads = 0;
  workbench.db.getActivePortableTransfer = async () => {
    reads += 1;
    if (reads > 1) throw new Error("journal read failed");
    return originalReadActive();
  };
  const events = [];
  const coreWriteGate = createFakeCoreWriteGate(events);
  const coordinator = service.createPortableBackupService({
    coreStorage: {}, workbenchDb: workbench.db, coreWriteGate,
    beginTransfer: async () => undefined,
    bridge: {}, indexedDB: {}, settingsStorage: { getItem() { return null; }, setItem() {} },
    getQueueSnapshot: async () => ({ waiting: [], running: [] }), uuid: () => "begin-unknown-test"
  });

  await assert.rejects(coordinator.exportBackup(), /开始结果无法确认/);
  assert.equal(coreWriteGate.transferId, "begin-unknown-test");
  assert.ok(events.includes("fail-closed:journal read failed"));
});

test("restore locks and drains Core writes before rechecking the exact starter and sending BEGIN", async () => {
  const { service, format } = await loadModules();
  const input = backupInput();
  input.coreSnapshot.assets[0].sha256 = await digest(input.coreSnapshot.assets[0].blob);
  const pack = await format.buildPortableBackupPackage({
    coreSnapshot: input.coreSnapshot, workbenchRecords: input.stores, workbenchAssets: input.favoriteAssets,
    featureSwitches: input.featureSwitches, createdAt: "2026-11-03T00:00:00.000Z", digestBlob: digest
  });
  const starter = blankStarterProject();
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.keys(input.stores).map((name) => [name, []])));
  const events = [];
  const gate = createFakeCoreWriteGate(events);
  let targetChecks = 0;
  let beginCalls = 0;
  const coordinator = service.createPortableBackupService({
    coreStorage: {
      async assertCorePortableTargetEmpty(options) {
        targetChecks += 1;
        events.push(`target-check-${targetChecks}:${gate.transferId || "unlocked"}`);
        assert.ok(Array.isArray(options.snapshot.recordFiles));
        if (targetChecks === 1) return { preservedStarterProject: starter };
        assert.deepEqual(options.expectedPreservedStarterProject, starter);
        throw new Error("已有画布变化，取消转移");
      }
    },
    workbenchDb: workbench.db,
    coreWriteGate: gate,
    beginTransfer: async (record, options) => {
      beginCalls += 1;
      events.push(`BEGIN:${gate.transferId}`);
      return { accepted: true, result: await workbench.db.beginPortableTransfer(record, options) };
    },
    bridge: createFakeBridge(pack), indexedDB: {},
    settingsStorage: { getItem() { return null; }, setItem() {} },
    getQueueSnapshot: async () => ({ waiting: [], running: [] }), digestBlob: digest,
    uuid: () => "starter-order-test", now: () => "2026-11-03T00:00:01.000Z"
  });

  await assert.rejects(coordinator.restoreBackup(), /已有画布变化/);
  assert.equal(beginCalls, 0);
  assert.equal(workbench.transfer, null);
  assert.equal(gate.transferId, null);
  assert.ok(events.indexOf("lock:starter-order-test") < events.indexOf("target-check-2:starter-order-test"));
  assert.equal(events.some((event) => event.startsWith("BEGIN:")), false);
});

test("restore journals the exact preserved starter only after the locked pre-BEGIN check", async () => {
  const { service, format } = await loadModules();
  const input = backupInput();
  input.coreSnapshot.assets[0].sha256 = await digest(input.coreSnapshot.assets[0].blob);
  const pack = await format.buildPortableBackupPackage({
    coreSnapshot: input.coreSnapshot, workbenchRecords: input.stores, workbenchAssets: input.favoriteAssets,
    featureSwitches: input.featureSwitches, createdAt: "2026-11-03T00:00:00.000Z", digestBlob: digest
  });
  const starter = blankStarterProject();
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.keys(input.stores).map((name) => [name, []])));
  const events = [];
  const gate = createFakeCoreWriteGate(events);
  let targetChecks = 0;
  let capturedRestoreOptions;
  const coordinator = service.createPortableBackupService({
    coreStorage: {
      async assertCorePortableTargetEmpty(options) {
        targetChecks += 1;
        if (targetChecks === 2) events.push(`target-check-2:${gate.transferId}`);
        return { preservedStarterProject: starter };
      },
      async inspectCorePortableRestoreProgress(_snapshot, options) {
        capturedRestoreOptions = options;
        return { complete: true, cursor: null, completedStores: [] };
      },
      async restoreCorePortableRecords() { throw new Error("complete restore should not rewrite Core"); }
    },
    workbenchDb: workbench.db, coreWriteGate: gate,
    beginTransfer: async (record, options) => {
      events.push(`BEGIN:${gate.transferId}`);
      return { accepted: true, result: await workbench.db.beginPortableTransfer(record, options) };
    },
    bridge: createFakeBridge(pack), indexedDB: {},
    settingsStorage: { getItem() { return null; }, setItem() {} },
    getQueueSnapshot: async () => ({ waiting: [], running: [] }), digestBlob: digest,
    uuid: () => "starter-journal-test", now: () => "2026-11-03T00:00:01.000Z"
  });

  const result = await coordinator.restoreBackup();
  assert.equal(result.status, "complete");
  assert.deepEqual(workbench.transfer.preservedStarterProject, starter);
  assert.deepEqual(capturedRestoreOptions.preservedStarterProject, starter);
  assert.ok(events.indexOf("lock:starter-journal-test") < events.indexOf("target-check-2:starter-journal-test"));
  assert.ok(events.indexOf("target-check-2:starter-journal-test") < events.indexOf("BEGIN:starter-journal-test"));
});

function createExportBridge({ failPath } = {}) {
  let manifest;
  let jobId;
  const written = new Map();
  const finished = new Set();
  let cancelled = false;
  return {
    get written() { return written; },
    get cancelled() { return cancelled; },
    async beginWorkbenchBackupExport(request) {
      manifest = request.manifest;
      jobId = "export-job-1";
      return { status: "started", jobId };
    },
    async writeWorkbenchBackupChunk(currentJobId, filePath, offset, bytes) {
      assert.equal(currentJobId, jobId);
      if (filePath === failPath) throw new Error("模拟磁盘写入失败");
      const current = written.get(filePath) || [];
      assert.equal(offset, current.length);
      current.push(...bytes);
      written.set(filePath, current);
      return { accepted: true, nextOffset: offset + bytes.length };
    },
    async finishWorkbenchBackupFile(currentJobId, filePath) {
      assert.equal(currentJobId, jobId);
      finished.add(filePath);
    },
    async finishWorkbenchBackupExport(currentJobId) {
      assert.equal(currentJobId, jobId);
      for (const file of manifest.files) {
        const bytes = written.get(file.path) || [];
        if (bytes.length !== file.size || await digest(new Blob([Uint8Array.from(bytes)])) !== file.sha256 || !finished.has(file.path)) {
          return { status: "failed", error: "磁盘备份校验失败" };
        }
      }
      return { status: "completed" };
    },
    async cancelWorkbenchBackupExport() { cancelled = true; return { status: "cancelled" }; }
  };
}

function makeExportCoordinator({ service, format, failedPath, events = [], input = backupInput() } = {}) {
  const favoriteRows = input.stores.savedFavoriteBlobs.map(({ id }) => ({
    id, blob: input.favoriteAssets.find((asset) => asset.assetId === id)?.blob
  }));
  const refinementRows = input.stores.refinementAssets.map((metadata) => ({
    ...metadata, blob: input.workbenchRefinementAssets?.find((asset) => asset.assetId === metadata.assetId)?.blob
  }));
  const creativeBlobRows = input.stores.creativeAssetBlobs.map((metadata) => ({
    ...metadata, blob: input.workbenchCreativeAssetBlobs?.find((asset) => asset.blobId === metadata.blobId)?.blob
  }));
  const seedStores = { ...input.stores, savedFavoriteBlobs: favoriteRows, refinementAssets: refinementRows, creativeAssetBlobs: creativeBlobRows };
  const workbench = createFakeWorkbenchDb(seedStores);
  const coreStorage = { async readCorePortableRecords() { return input.coreSnapshot; } };
  const bridge = createExportBridge({ failPath: failedPath });
  const coreWriteGate = createFakeCoreWriteGate(events);
  let nextId = 0;
  const coordinator = service.createPortableBackupService({
    coreStorage,
    workbenchDb: workbench.db,
    coreWriteGate,
    beginTransfer: async (record, options) => {
      events.push("begin-ipc");
      const result = await workbench.db.beginPortableTransfer(record, options);
      events.push("journal-started");
      return { accepted: true, result };
    },
    bridge,
    indexedDB: {},
    settingsStorage: { getItem() { return null; }, setItem() {} },
    getQueueSnapshot: async () => ({ accepted: true, snapshot: { waiting: [], running: [] } }),
    digestBlob: digest,
    uuid: () => `export-test-${++nextId}`,
    now: () => "2026-11-03T00:00:01.000Z"
  });
  return { coordinator, workbench, bridge, input, coreWriteGate };
}

test("portable export locks Core before BEGIN IPC and releases only after the journal is complete", async () => {
  const { service, format } = await loadModules();
  assert.equal(typeof service?.createPortableBackupService, "function");
  assert.equal(typeof format?.buildPortableBackupPackage, "function");
  const events = [];
  const { coordinator, workbench, bridge } = makeExportCoordinator({ service, format, events });

  const result = await coordinator.exportBackup();

  assert.equal(result.status, "complete");
  assert.equal(workbench.transfer.direction, "export");
  assert.equal(workbench.transfer.status, "complete");
  assert.ok(events.indexOf("lock:export-test-1") < events.indexOf("begin-ipc"));
  assert.ok(events.indexOf("journal-started") < events.indexOf("release:export-test-1:complete"));
  assert.ok(bridge.written.has("core/assets/00000001.blob"));
  assert.ok(bridge.written.has("workbench/assets/00000001.blob"));
  const metadata = JSON.parse(Buffer.from(bridge.written.get("workbench/records/savedFavoriteBlobs.json")).toString("utf8"));
  assert.deepEqual(metadata, [{ id: "favorite-1", blobRef: "workbench/assets/00000001.blob" }]);
});

test("portable v2 export snapshots refinement metadata without Blob fields and writes each refinement Blob separately", async () => {
  const { service, format } = await loadModules();
  const input = addRefinementFixture(backupInput());
  const sha256 = await digest(input.workbenchRefinementAssets[0].blob);
  input.workbenchRefinementAssets[0].sha256 = sha256;
  input.stores.refinementAssets[0].sha256 = sha256;
  const { coordinator, bridge } = makeExportCoordinator({ service, format, input });

  const result = await coordinator.exportBackup();

  assert.equal(result.manifest.databases.workbench.nativeVersion, 8);
  const assetFile = result.manifest.files.find((file) => file.store === "refinementAssets" && file.kind === "asset");
  assert.ok(assetFile);
  const records = JSON.parse(Buffer.from(bridge.written.get("workbench/records/refinementAssets.json")).toString("utf8"));
  assert.equal(records[0].blob, undefined);
  assert.equal(records[0].blobRef, assetFile.path);
  assert.equal(await digest(new Blob([Uint8Array.from(bridge.written.get(assetFile.path))], { type: "image/png" })), sha256);
});

test("portable v2 export writes creativeAssetBlobs as separately hashed binary files", async () => {
  const { service, format } = await loadModules();
  const input = addCreativeAssetFixture(backupInput());
  input.workbenchCreativeAssetBlobs[0].sha256 = await digest(input.workbenchCreativeAssetBlobs[0].blob);
  input.stores.creativeAssetBlobs[0].sha256 = input.workbenchCreativeAssetBlobs[0].sha256;
  const { coordinator, bridge } = makeExportCoordinator({ service, format, input });

  const result = await coordinator.exportBackup();

  assert.equal(result.manifest.formatVersion, 4);
  assert.equal(result.manifest.databases.workbench.nativeVersion, 8);
  const assetFile = result.manifest.files.find((file) => file.store === "creativeAssetBlobs" && file.kind === "asset");
  assert.equal(assetFile.path, "workbench/creative-assets/00000001.blob");
  const records = JSON.parse(Buffer.from(bridge.written.get("workbench/records/creativeAssetBlobs.json")).toString("utf8"));
  assert.deepEqual(records, [{ blobId: "creative-blob-1", sha256: input.stores.creativeAssetBlobs[0].sha256,
    size: 3, blobRef: assetFile.path }]);
  assert.equal(await digest(new Blob([Uint8Array.from(bridge.written.get(assetFile.path))], { type: "image/png" })), assetFile.sha256);
});

test("a disk write failure leaves the transfer blocked, and explicit abandon allows a new export", async () => {
  const { service, format } = await loadModules();
  const { coordinator, workbench, bridge, coreWriteGate } = makeExportCoordinator({ service, format, failedPath: "core/records/projects.json" });

  await assert.rejects(coordinator.exportBackup(), /模拟磁盘写入失败/);
  assert.equal(bridge.cancelled, true);
  assert.equal(workbench.transfer.status, "blocked");
  assert.equal(coreWriteGate.transferId, "export-test-1");
  await assert.rejects(coordinator.exportBackup(), /已有备份恢复或导出尚未结束/);
  assert.equal((await coordinator.abandonBackup()).status, "abandoned");
  assert.equal(workbench.transfer.status, "abandoned");
  assert.equal(coreWriteGate.transferId, null);
});

test("portable Blob digest sends bounded chunks to the desktop hasher", async () => {
  const { service } = await loadModules();
  const bytes = new Uint8Array(2 * 1024 * 1024 + 17).map((_, index) => index % 251);
  const sent = [];
  const bridge = {
    async beginWorkbenchBackupHash(size) { assert.equal(size, bytes.byteLength); return { hashId: "hash-1" }; },
    async writeWorkbenchBackupHashChunk(hashId, offset, chunk) {
      assert.equal(hashId, "hash-1");
      assert.equal(offset, sent.reduce((sum, prior) => sum + prior.length, 0));
      assert.ok(chunk.byteLength <= 1024 * 1024);
      sent.push(Buffer.from(chunk));
      return { accepted: true, nextOffset: offset + chunk.byteLength };
    },
    async finishWorkbenchBackupHash() { return { sha256: require("node:crypto").createHash("sha256").update(Buffer.concat(sent)).digest("hex") }; },
    async cancelWorkbenchBackupHash() { throw new Error("hash should not cancel"); }
  };
  const hashBlob = service.createPortableBlobDigest(bridge);

  const actual = await hashBlob(new Blob([bytes]));

  assert.equal(actual, await digest(new Blob([bytes])));
  assert.equal(sent.length, 3);
  assert.deepEqual(Buffer.concat(sent), Buffer.from(bytes));
});

test("restore journals possible setting changes before writing and abandon restores prior flags", async () => {
  const { service, format } = await loadModules();
  const input = backupInput();
  const pack = await format.buildPortableBackupPackage({
    coreSnapshot: input.coreSnapshot,
    workbenchRecords: input.stores,
    workbenchAssets: input.favoriteAssets,
    featureSwitches: input.featureSwitches,
    createdAt: "2026-11-03T00:00:00.000Z",
    digestBlob: digest
  });
  const workbench = createFakeWorkbenchDb(Object.fromEntries(Object.keys(input.stores).map((name) => [name, []])));
  const oldFlags = {
    workbench: false, batchPlanner: true, workflowRunner: true, assetLibrary: true, newExporter: true,
    refinementRunner: true, compositionEngine: true
  };
  const settings = new Map([["jsb.workbench.feature-switches.v1", JSON.stringify(oldFlags)]]);
  let failFirstWrite = true;
  const settingsStorage = {
    getItem(key) { return settings.get(key) ?? null; },
    setItem(key, value) {
      if (failFirstWrite) {
        failFirstWrite = false;
        throw new Error("simulate interruption after journal premark");
      }
      settings.set(key, value);
    }
  };
  const coreStorage = {
    async assertCorePortableTargetEmpty() { return { preservedStarterProject: null }; },
    async inspectCorePortableRestoreProgress() { return { complete: false, cursor: null, completedStores: [] }; },
    async restoreCorePortableRecords(snapshot, { readAsset, onProgress }) {
      await readAsset("core/assets/00000001.blob", { assetId: "asset-1", size: 3, mimeType: "image/png" });
      await onProgress({ cursor: { storePath: "core/records/settings.json", lastKey: null, assetIndex: 1 } });
    },
    async clearCorePortableTarget() { return { cleared: true }; }
  };
  const coordinator = service.createPortableBackupService({
    coreStorage,
    workbenchDb: workbench.db,
    coreWriteGate: createFakeCoreWriteGate(),
    beginTransfer: async (record, options) => ({ accepted: true, result: await workbench.db.beginPortableTransfer(record, options) }),
    bridge: createFakeBridge(pack),
    indexedDB: {},
    settingsStorage,
    getQueueSnapshot: async () => ({ accepted: true, snapshot: { waiting: [], running: [] } }),
    digestBlob: digest,
    uuid: () => "restore-settings-crash",
    now: () => "2026-11-03T00:00:01.000Z"
  });

  await assert.rejects(coordinator.restoreBackup(), /simulate interruption/);
  assert.equal(workbench.transfer.status, "blocked");
  assert.equal(workbench.transfer.settingsMayHaveApplied, true);
  assert.deepEqual(JSON.parse(settings.get("jsb.workbench.feature-switches.v1")), oldFlags);

  assert.equal((await coordinator.abandonBackup()).status, "abandoned");
  assert.deepEqual(JSON.parse(settings.get("jsb.workbench.feature-switches.v1")), oldFlags);
});
