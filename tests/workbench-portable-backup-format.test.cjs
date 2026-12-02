"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { webcrypto } = require("node:crypto");
const { pathToFileURL } = require("node:url");

const modulePath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "storage", "portableBackup.mjs");
const coreStoragePath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "storage", "corePortableStorage.mjs");
let formatModule;

async function loadFormat() {
  if (!formatModule) {
    try { formatModule = await import(pathToFileURL(modulePath)); } catch { return null; }
  }
  return formatModule;
}

async function digest(blob) {
  const hash = await webcrypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function createCoreStorageIndexedDB() {
  const stores = {
    projects: [],
    assets: [{ id: "asset-1", blob: new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" }), createdAt: 1 }],
    runs: [],
    libraryItems: [],
    settings: [
      { key: "material-library-directory", value: { handle: "directory-handle" } },
      { key: "unknown-setting", value: "private setting value" }
    ]
  };
  const database = {
    name: "gpt-node-canvas",
    version: 20,
    objectStoreNames: { contains: (name) => Object.hasOwn(stores, name) },
    transaction(names) {
      const transaction = { pending: 0, oncomplete: null, onabort: null, onerror: null };
      transaction.objectStore = (name) => ({
        getAll() {
          const request = { result: undefined, error: null, onsuccess: null, onerror: null };
          transaction.pending += 1;
          queueMicrotask(() => {
            request.result = structuredClone(stores[name]);
            request.onsuccess?.({ target: request });
            transaction.pending -= 1;
            if (transaction.pending === 0) setImmediate(() => transaction.oncomplete?.({ target: transaction }));
          });
          return request;
        }
      });
      return transaction;
    },
    close() {}
  };
  return {
    async databases() { return [{ name: database.name, version: database.version }]; },
    open(name) {
      const request = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        request.result = database;
        request.onsuccess?.({ target: request });
      });
      return request;
    }
  };
}

function fixture() {
  const coreBlob = new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" });
  const favoriteBlob = new Blob([Uint8Array.from([4, 5, 6])], { type: "image/png" });
  const workbenchRecords = {
    batches: [{ batchId: "batch-1", projectId: "project-1" }],
    batchItems: [{ key: "item-1", batchId: "batch-1", projectId: "project-1", itemId: "item-1" }],
    commandJournal: [{ commandId: "command-1", batchId: "batch-1", payload: { workflowMetadata: { keep: true } } }],
    workflowTemplates: [{ templateId: "template-1" }],
    workflowTemplateRevisions: [{ templateId: "template-1", revision: 1 }],
    workflowRuns: [{ workflowId: "run-1", templateId: "template-1", upstreamBatchId: "batch-1", paused: false, items: [] }],
    savedFavorites: [{ id: "favorite-1", assetId: "asset-1", name: "原图", type: "image", mimeType: "image/png", size: 3,
      sha256: "a".repeat(64), sourceRefs: [], tags: [], savedAt: 1, updatedAt: 1 }],
    savedFavoriteBlobs: [{ id: "favorite-1" }],
    collections: [{ id: "collection-1" }],
    collectionFavorites: [{ key: "collection-favorite-1", collectionId: "collection-1", favoriteId: "favorite-1" }],
    resultTags: [],
    favoriteUses: [{ key: "favorite-use-1", favoriteId: "favorite-1", kind: "template", ownerId: "template-1" }],
    refinementJobs: [],
    refinementTiles: [],
    refinementAssets: [],
    compositionAttempts: [],
    creativeProjects: [],
    creativeVersions: [],
    creativeAssets: [],
    creativeAssetBlobs: [],
    flowDefinitions: [],
    creativeRuns: [],
    creativeOperations: [],
    reviewDecisions: [],
    deliverySets: []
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
      assets: [{ assetId: "asset-1", path: "core/assets/00000001.blob", mimeType: "image/png", size: 3, sha256: "", blob: coreBlob }],
      omittedSettings: [{ key: "material-library-directory", reason: "本地目录授权需重新连接" }]
    },
    workbenchRecords,
    workbenchAssets: [{ assetId: "favorite-1", blob: favoriteBlob, mimeType: "image/png", size: 3 }],
    featureSwitches: {
      workbench: true, batchPlanner: false, workflowRunner: true, assetLibrary: false, newExporter: true,
      refinementRunner: true, compositionEngine: true
    },
    createdAt: "2026-11-03T00:00:00.000Z"
  };
}

test("portable package keeps JSON and binary files separate and records counts, sizes, and SHA-256", async () => {
  const format = await loadFormat();
  assert.equal(typeof format?.buildPortableBackupPackage, "function", "portable format builds a versioned, verified package");
  const input = fixture();
  const result = await format.buildPortableBackupPackage({ ...input, digestBlob: digest });

  assert.equal(result.manifest.format, "huajing-workbench-backup");
  assert.equal(result.manifest.formatVersion, 4);
  assert.equal(result.manifest.databases.core.nativeVersion, 20);
  assert.equal(result.manifest.databases.workbench.nativeVersion, 8);
  assert.equal(result.manifest.databases.workbench.stores.savedFavoriteBlobs, 1);
  assert.ok(result.files.some((file) => file.path === "core/assets/00000001.blob" && file.kind === "asset"));
  assert.ok(result.files.some((file) => file.path === "workbench/assets/00000001.blob" && file.kind === "asset"));
  const favoriteFile = result.files.find((file) => file.path === "workbench/records/savedFavoriteBlobs.json");
  const favoriteRows = JSON.parse(await favoriteFile.blob.text());
  assert.deepEqual(favoriteRows, [{ id: "favorite-1", blobRef: "workbench/assets/00000001.blob" }]);
  assert.equal(favoriteRows[0].blob, undefined);
  assert.equal(result.manifest.totalBytes, result.files.reduce((sum, file) => sum + file.size, 0));
  for (const file of result.files) {
    assert.equal(file.size, file.blob.size);
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
  }
  assert.deepEqual(result.manifest.portableSettings.featureSwitches, input.featureSwitches);
  assert.deepEqual(result.manifest.omittedSettings, input.coreSnapshot.omittedSettings);
});

test("portable v6 package stores refinement metadata separately from independently hashed Blobs", async () => {
  const format = await loadFormat();
  const input = fixture();
  const blob = new Blob([Uint8Array.from([7, 8, 9])], { type: "image/png" });
  const metadata = {
    assetId: "ref-asset-1", jobId: "ref-job-1", role: "tile-result", mimeType: "image/png",
    size: blob.size, sha256: await digest(blob), createdAt: 10
  };
  input.workbenchRecords.refinementJobs = [{ jobId: "ref-job-1", projectId: "project-1", status: "queued", revision: 1 }];
  input.workbenchRecords.refinementTiles = [{ key: '["ref-job-1","tile-1"]', jobId: "ref-job-1", tileId: "tile-1", status: "queued", revision: 1 }];
  input.workbenchRecords.compositionAttempts = [{ compositionId: "composition-1", jobId: "ref-job-1", status: "pending", revision: 1 }];
  input.workbenchRecords.refinementAssets = [metadata];

  const result = await format.buildPortableBackupPackage({
    ...input, workbenchRefinementAssets: [{ ...metadata, blob }], digestBlob: digest
  });

  assert.equal(result.manifest.formatVersion, 4);
  assert.equal(result.manifest.databases.workbench.nativeVersion, 8);
  assert.equal(result.manifest.databases.workbench.stores.refinementJobs, 1);
  assert.equal(result.manifest.databases.workbench.stores.refinementTiles, 1);
  assert.equal(result.manifest.databases.workbench.stores.compositionAttempts, 1);
  assert.equal(result.manifest.databases.workbench.stores.refinementAssets, 1);
  const recordFile = result.files.find((file) => file.path === "workbench/records/refinementAssets.json");
  const assetFile = result.files.find((file) => file.path.startsWith("workbench/refinement-assets/") && file.kind === "asset");
  const rows = JSON.parse(await recordFile.blob.text());
  assert.equal(rows[0].blob, undefined);
  assert.equal(rows[0].blobRef, assetFile.path);
  assert.equal(assetFile.size, blob.size);
  assert.equal(assetFile.sha256, await digest(blob));
  assert.deepEqual(await assetFile.blob.arrayBuffer(), await blob.arrayBuffer());
  assert.ok(result.manifest.assets.some((asset) => asset.store === "refinementAssets" && asset.path === assetFile.path));
});

test("portable format v2 retains strict format v1 reads for workbench v3, v4, and v5 packages", async () => {
  const format = await loadFormat();
  const { manifest } = await format.buildPortableBackupPackage({ ...fixture(), digestBlob: digest });
  assert.equal(manifest.formatVersion, 4);
  assert.equal(manifest.databases.workbench.nativeVersion, 8);
  const legacyStores = [
    "batches", "batchItems", "commandJournal", "workflowTemplates", "workflowTemplateRevisions", "workflowRuns",
    "savedFavorites", "savedFavoriteBlobs", "collections", "collectionFavorites", "resultTags", "favoriteUses"
  ];
  const refinementStores = ["refinementJobs", "refinementTiles", "refinementAssets", "compositionAttempts"];
  const legacyFeatures = ["workbench", "batchPlanner", "workflowRunner", "assetLibrary", "newExporter"];

  for (const nativeVersion of [3, 4, 5]) {
    const legacy = structuredClone(manifest);
    const stores = nativeVersion === 3 ? legacyStores : [...legacyStores, ...refinementStores];
    legacy.formatVersion = 1;
    legacy.databases.workbench.nativeVersion = nativeVersion;
    legacy.databases.workbench.stores = Object.fromEntries(stores.map((name) => [name, manifest.databases.workbench.stores[name]]));
    if (nativeVersion === 3) {
      legacy.portableSettings.featureSwitches = Object.fromEntries(legacyFeatures.map((name) => [name, manifest.portableSettings.featureSwitches[name]]));
    }
    legacy.files = legacy.files.filter((file) => file.kind !== "records"
      || file.database !== "workbench" || stores.includes(file.store));
    legacy.files = legacy.files.filter((file) => file.store !== "creativeAssetBlobs");
    legacy.assets = legacy.assets.filter((asset) => asset.store !== "creativeAssetBlobs");
    legacy.totalBytes = legacy.files.reduce((total, file) => total + file.size, 0);
    assert.equal(format.validatePortableBackupManifest(legacy), true, `legacy v${nativeVersion} backup remains readable`);
  }
});

test("portable v2 includes creative stores and validates content-addressed Blob references", async () => {
  const format = await loadFormat();
  const input = fixture();
  const blob = new Blob([Uint8Array.from([10, 11, 12])], { type: "image/png" });
  const sha256 = await digest(blob);
  input.workbenchRecords.creativeProjects = [{ id: "creative-project-1" }];
  input.workbenchRecords.creativeVersions = [{ id: "version-1", projectId: "creative-project-1" }];
  input.workbenchRecords.creativeAssets = [{ id: "creative-asset-1", projectId: "creative-project-1", blobId: "blob-1" }];
  input.workbenchRecords.creativeAssetBlobs = [{ blobId: "blob-1", sha256, size: blob.size }];
  input.workbenchRecords.flowDefinitions = [{ id: "flow-1", projectId: "creative-project-1" }];
  input.workbenchRecords.creativeRuns = [{ id: "run-1", projectId: "creative-project-1", flowId: "flow-1" }];
  input.workbenchRecords.creativeOperations = [{ id: "operation-1", runId: "run-1" }];
  input.workbenchRecords.reviewDecisions = [{ id: "review-1", projectId: "creative-project-1", versionId: "version-1" }];
  input.workbenchRecords.deliverySets = [{ id: "delivery-1", projectId: "creative-project-1", versionId: "version-1" }];

  const result = await format.buildPortableBackupPackage({
    ...input,
    workbenchCreativeAssetBlobs: [{ blobId: "blob-1", sha256, size: blob.size, blob }],
    digestBlob: digest
  });

  assert.equal(result.manifest.databases.workbench.stores.creativeProjects, 1);
  assert.equal(result.manifest.databases.workbench.stores.creativeAssetBlobs, 1);
  const blobFile = result.files.find((file) => file.store === "creativeAssetBlobs" && file.kind === "asset");
  const recordsFile = result.files.find((file) => file.path === "workbench/records/creativeAssetBlobs.json");
  assert.equal(blobFile.path, "workbench/creative-assets/00000001.blob");
  assert.equal(blobFile.sha256, sha256);
  assert.deepEqual(JSON.parse(await recordsFile.blob.text()), [{ blobId: "blob-1", sha256, size: 3, blobRef: blobFile.path }]);
  assert.ok(result.manifest.assets.some((asset) => asset.store === "creativeAssetBlobs" && asset.assetId === "blob-1"));

  const missingReference = structuredClone(input);
  missingReference.workbenchRecords.creativeAssets[0].blobId = "missing-blob";
  await assert.rejects(format.buildPortableBackupPackage({
    ...missingReference,
    workbenchCreativeAssetBlobs: [{ blobId: "blob-1", sha256, size: blob.size, blob }],
    digestBlob: digest
  }), /不存在|引用/);
  await assert.rejects(format.buildPortableBackupPackage({
    ...input,
    workbenchCreativeAssetBlobs: [{ blobId: "blob-1", sha256: "0".repeat(64), size: blob.size, blob }],
    digestBlob: digest
  }), /哈希/);
});

test("portable v6 package refuses refinement Blobs whose content does not match metadata SHA-256", async () => {
  const format = await loadFormat();
  const input = fixture();
  const blob = new Blob([Uint8Array.from([7, 8, 9])], { type: "image/png" });
  const metadata = {
    assetId: "ref-asset-1", jobId: "ref-job-1", role: "tile-result", mimeType: "image/png",
    size: blob.size, sha256: "0".repeat(64)
  };
  input.workbenchRecords.refinementJobs = [{ jobId: "ref-job-1", projectId: "project-1", status: "queued", revision: 1 }];
  input.workbenchRecords.refinementAssets = [metadata];

  await assert.rejects(format.buildPortableBackupPackage({
    ...input, workbenchRefinementAssets: [{ ...metadata, blob }], digestBlob: digest
  }), /哈希不匹配/);
});

test("portable package accepts the real core snapshot asset paths without mutating the snapshot", async () => {
  const [format, coreStorage] = await Promise.all([
    loadFormat(),
    import(pathToFileURL(coreStoragePath))
  ]);
  assert.equal(typeof coreStorage.readCorePortableRecords, "function");
  const coreSnapshot = await coreStorage.readCorePortableRecords({ indexedDB: createCoreStorageIndexedDB(), digestBlob: digest });
  const assetBefore = { ...coreSnapshot.assets[0] };
  const input = fixture();
  input.coreSnapshot = coreSnapshot;
  input.workbenchRecords.batches = [];
  input.workbenchRecords.batchItems = [];
  input.workbenchRecords.commandJournal = [];
  input.workbenchRecords.workflowRuns = [];
  input.workbenchRecords.savedFavorites = [];
  input.workbenchRecords.savedFavoriteBlobs = [];
  input.workbenchRecords.collections = [];
  input.workbenchRecords.collectionFavorites = [];
  input.workbenchRecords.favoriteUses = [];
  input.workbenchAssets = [];

  const result = await format.buildPortableBackupPackage({ ...input, digestBlob: digest });

  assert.equal(coreSnapshot.assets[0].path, "core/assets/00000001.blob");
  assert.ok(result.files.some((file) => file.path === coreSnapshot.assets[0].path && file.blob === coreSnapshot.assets[0].blob));
  assert.equal(coreSnapshot.assets[0].sha256, assetBefore.sha256);
  assert.deepEqual(coreSnapshot.assets[0], assetBefore);
  assert.deepEqual(coreSnapshot.omittedSettings.map(({ key }) => key), ["material-library-directory", "unknown-setting"]);
  assert.deepEqual(coreSnapshot.omittedSettings.map(({ reason }) => typeof reason), ["string", "string"]);
  const settingsFile = result.files.find((file) => file.path === "core/records/settings.json");
  assert.deepEqual(JSON.parse(await settingsFile.blob.text()), []);
  assert.equal(await Promise.all(result.files.map((file) => file.blob.text())).then((contents) => contents.join("").includes("private setting value")), false);
});

test("manifest validation rejects unsafe, missing, duplicate, or unhashed archive paths", async () => {
  const format = await loadFormat();
  assert.equal(typeof format?.validatePortableBackupManifest, "function", "portable format validates fixed file paths and hashes");
  const input = fixture();
  const { manifest } = await format.buildPortableBackupPackage({ ...input, digestBlob: digest });

  assert.equal(format.validatePortableBackupManifest(manifest), true);
  const unsafe = structuredClone(manifest);
  unsafe.files[0].path = "../../secrets.json";
  assert.throws(() => format.validatePortableBackupManifest(unsafe), /路径/);
  const missing = structuredClone(manifest);
  missing.files.pop();
  assert.throws(() => format.validatePortableBackupManifest(missing), /清单|文件/);
  const unhashed = structuredClone(manifest);
  unhashed.files[0].sha256 = "";
  assert.throws(() => format.validatePortableBackupManifest(unhashed), /哈希/);
});

test("portable workbench references reject missing parents and never rewrite workflowMetadata", async () => {
  const format = await loadFormat();
  assert.equal(typeof format?.assertPortableWorkbenchReferences, "function", "portable format checks references before restore");
  const input = fixture();
  const valid = await format.assertPortableWorkbenchReferences(input.workbenchRecords, input.coreSnapshot.recordFiles);
  assert.equal(valid, true);

  const invalid = structuredClone(input.workbenchRecords);
  invalid.commandJournal[0].payload.workflowMetadata = { keep: true };
  invalid.commandJournal[0].batchId = "missing-batch";
  assert.throws(() => format.assertPortableWorkbenchReferences(invalid, input.coreSnapshot.recordFiles), /引用/);
  assert.deepEqual(input.workbenchRecords.commandJournal[0].payload.workflowMetadata, { keep: true });
});

test("portable package accepts an empty asset library and reports omitted setting keys without values", async () => {
  const format = await loadFormat();
  const input = fixture();
  input.coreSnapshot.recordFiles.find(({ path }) => path.endsWith("/assets.json")).records = [];
  input.coreSnapshot.assets = [];
  input.coreSnapshot.recordFiles.find(({ path }) => path.endsWith("/settings.json")).records = [];
  input.coreSnapshot.omittedSettings = [
    { key: "material-library-directory", reason: "目录授权需重新连接" },
    { key: "unknown-setting", reason: "不在可导出白名单" }
  ];
  input.workbenchRecords.savedFavorites = [];
  input.workbenchRecords.savedFavoriteBlobs = [];
  input.workbenchRecords.collections = [];
  input.workbenchRecords.collectionFavorites = [];
  input.workbenchRecords.favoriteUses = [];
  input.workbenchAssets = [];

  const result = await format.buildPortableBackupPackage({ ...input, digestBlob: digest });

  assert.equal(result.manifest.databases.core.stores.assets, 0);
  assert.equal(result.manifest.assets.length, 0);
  assert.ok(!result.files.some((file) => file.kind === "asset"));
  assert.deepEqual(result.manifest.omittedSettings, input.coreSnapshot.omittedSettings);
  assert.equal(JSON.stringify(result.manifest).includes("private setting value"), false);
});

test("portable package rejects missing Blobs and mismatched source SHA-256 without mutating input", async () => {
  const format = await loadFormat();
  const missingBlob = fixture();
  missingBlob.coreSnapshot.assets[0].blob = null;
  await assert.rejects(format.buildPortableBackupPackage({ ...missingBlob, digestBlob: digest }), /核心素材二进制备份索引无效/);

  const mismatch = fixture();
  mismatch.coreSnapshot.assets[0].sha256 = "0".repeat(64);
  const originalHash = mismatch.coreSnapshot.assets[0].sha256;
  await assert.rejects(format.buildPortableBackupPackage({ ...mismatch, digestBlob: digest }), /哈希不匹配/);
  assert.equal(mismatch.coreSnapshot.assets[0].sha256, originalHash);
});
