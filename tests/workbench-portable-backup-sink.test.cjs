"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createWorkbenchBackupSink } = require("../src/platform/workbenchBackupSink.js");

const sender = {};
const coreStores = ["projects", "assets", "runs", "libraryItems", "settings"];
const workbenchStores = ["batches", "batchItems", "commandJournal", "workflowTemplates", "workflowTemplateRevisions", "workflowRuns",
  "savedFavorites", "savedFavoriteBlobs", "collections", "collectionFavorites", "resultTags", "favoriteUses"];
const workbenchV6Stores = [...workbenchStores, "refinementJobs", "refinementTiles", "refinementAssets", "compositionAttempts",
  "creativeProjects", "creativeVersions", "creativeAssets", "creativeAssetBlobs", "flowDefinitions", "creativeRuns",
  "creativeOperations", "reviewDecisions", "deliverySets"];
const refinementStores = ["refinementJobs", "refinementTiles", "refinementAssets", "compositionAttempts"];
const studioStores = ["creativeProjects", "creativeVersions", "creativeAssets", "creativeAssetBlobs", "flowDefinitions",
  "creativeRuns", "creativeOperations", "reviewDecisions", "deliverySets"];
const digest = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

async function withTempDirectory(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "huajing-portable-backup-test-"));
  try { await run(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}

function makePackage() {
  const entries = [];
  const payloads = new Map();
  const coreCounts = Object.fromEntries(coreStores.map((store) => [store, store === "assets" ? 1 : 0]));
  const workbenchCounts = Object.fromEntries(workbenchStores.map((store) => [store, 0]));
  for (const [database, stores] of [["core", coreStores], ["workbench", workbenchStores]]) {
    for (const store of stores) {
      const pathName = `${database}/records/${store}.json`;
      const data = Buffer.from(JSON.stringify(store === "assets" ? [{ id: "asset-1", blobRef: "core/assets/00000001.blob" }] : []));
      payloads.set(pathName, data);
      entries.push({ path: pathName, kind: "records", database, store, recordCount: database === "core" ? coreCounts[store] : workbenchCounts[store], size: data.length, sha256: digest(data) });
    }
  }
  const asset = Buffer.from("image-data");
  const assetPath = "core/assets/00000001.blob";
  payloads.set(assetPath, asset);
  entries.push({ path: assetPath, kind: "asset", database: "core", store: "assets", assetId: "asset-1", mimeType: "image/png", size: asset.length, sha256: digest(asset) });
  entries.sort((left, right) => left.path.localeCompare(right.path, "en"));
  return {
    payloads,
    manifest: {
      format: "huajing-workbench-backup",
      formatVersion: 1,
      createdAt: "2026-11-03T00:00:00.000Z",
      databases: {
        core: { name: "gpt-node-canvas", nativeVersion: 20, stores: coreCounts },
        workbench: { name: "huajing-workbench", nativeVersion: 3, stores: workbenchCounts }
      },
      files: entries,
      assets: [{ database: "core", store: "assets", assetId: "asset-1", path: assetPath, mimeType: "image/png", size: asset.length, sha256: digest(asset) }],
      omittedSettings: [],
      portableSettings: { featureSwitches: { workbench: true, batchPlanner: true, workflowRunner: true, assetLibrary: true, newExporter: true } },
      totalBytes: entries.reduce((sum, file) => sum + file.size, 0)
    }
  };
}

function makeV2Package() {
  const legacy = makePackage();
  const payloads = legacy.payloads;
  const entries = legacy.manifest.files.slice();
  const creativeBlob = Buffer.from("creative-asset-bytes");
  const creativeBlobPath = "workbench/creative-assets/00000001.blob";
  const blobHash = digest(creativeBlob);
  const records = {
    refinementJobs: [], refinementTiles: [], refinementAssets: [], compositionAttempts: [],
    creativeProjects: [{ id: "creative-project-1" }],
    creativeVersions: [{ id: "creative-version-1", projectId: "creative-project-1" }],
    creativeAssets: [{ id: "creative-asset-1", projectId: "creative-project-1", blobId: "creative-blob-1" }],
    creativeAssetBlobs: [{ blobId: "creative-blob-1", sha256: blobHash, size: creativeBlob.length, blobRef: creativeBlobPath }],
    flowDefinitions: [{ id: "flow-1", projectId: "creative-project-1" }],
    creativeRuns: [{ id: "run-1", projectId: "creative-project-1", flowId: "flow-1" }],
    creativeOperations: [{ id: "operation-1", runId: "run-1" }],
    reviewDecisions: [{ id: "review-1", projectId: "creative-project-1", versionId: "creative-version-1" }],
    deliverySets: [{ id: "delivery-1", projectId: "creative-project-1", versionId: "creative-version-1" }]
  };
  for (const store of [...refinementStores, ...studioStores]) {
    const pathName = `workbench/records/${store}.json`;
    const data = Buffer.from(`${JSON.stringify(records[store])}\n`);
    payloads.set(pathName, data);
    entries.push({ path: pathName, kind: "records", database: "workbench", store,
      recordCount: records[store].length, size: data.length, sha256: digest(data) });
  }
  payloads.set(creativeBlobPath, creativeBlob);
  entries.push({ path: creativeBlobPath, kind: "asset", database: "workbench", store: "creativeAssetBlobs",
    assetId: "creative-blob-1", mimeType: "image/png", size: creativeBlob.length, sha256: blobHash });
  entries.sort((left, right) => left.path.localeCompare(right.path, "en"));
  const manifest = structuredClone(legacy.manifest);
  manifest.formatVersion = 2;
  manifest.databases.workbench.nativeVersion = 6;
  manifest.databases.workbench.stores = Object.fromEntries(workbenchV6Stores.map((store) => [
    store, records[store]?.length ?? manifest.databases.workbench.stores[store] ?? 0
  ]));
  manifest.files = entries;
  manifest.assets.push({ database: "workbench", store: "creativeAssetBlobs", assetId: "creative-blob-1",
    path: creativeBlobPath, mimeType: "image/png", size: creativeBlob.length, sha256: blobHash });
  manifest.portableSettings.featureSwitches = { ...manifest.portableSettings.featureSwitches,
    refinementRunner: true, compositionEngine: true };
  manifest.totalBytes = entries.reduce((sum, file) => sum + file.size, 0);
  return { manifest, payloads };
}

function legacyV1Package(packageData, nativeVersion) {
  const manifest = structuredClone(packageData.manifest);
  const stores = nativeVersion === 3 ? workbenchStores : [...workbenchStores, ...refinementStores];
  const omitted = nativeVersion === 3 ? [...refinementStores, ...studioStores] : studioStores;
  manifest.formatVersion = 1;
  manifest.databases.workbench.nativeVersion = nativeVersion;
  manifest.databases.workbench.stores = Object.fromEntries(stores.map((store) => [store, manifest.databases.workbench.stores[store]]));
  manifest.files = manifest.files.filter((file) => !omitted.includes(file.store));
  manifest.assets = manifest.assets.filter((asset) => !omitted.includes(asset.store));
  if (nativeVersion === 3) {
    const legacyFeatures = ["workbench", "batchPlanner", "workflowRunner", "assetLibrary", "newExporter"];
    manifest.portableSettings.featureSwitches = Object.fromEntries(legacyFeatures.map((name) => [name, manifest.portableSettings.featureSwitches[name]]));
  }
  manifest.totalBytes = manifest.files.reduce((sum, file) => sum + file.size, 0);
  const paths = new Set(manifest.files.map((file) => file.path));
  return { manifest, payloads: new Map([...packageData.payloads].filter(([filePath]) => paths.has(filePath))) };
}

function makeSink(parent, select = () => parent) {
  return createWorkbenchBackupSink({
    dialog: { async showOpenDialog() { return { canceled: false, filePaths: [select() || parent] }; } },
    getOwner: () => undefined
  });
}

test("portable backup sink writes a verified package and reads it back through fixed file IDs", async () => {
  await withTempDirectory(async (parent) => {
    const { manifest, payloads } = makePackage();
    let selectedPath = parent;
    const sink = makeSink(parent, () => selectedPath);
    const started = await sink.beginExport(sender, { transferId: "transfer-1", manifest });
    assert.equal(started.status, "started");
    for (const file of manifest.files) {
      const bytes = payloads.get(file.path);
      for (let offset = 0; offset < bytes.length; offset += 3) {
        const result = await sink.writeChunk(sender, started.jobId, file.path, offset, bytes.subarray(offset, offset + 3));
        assert.equal(result.nextOffset, Math.min(bytes.length, offset + 3));
      }
      await sink.finishFile(sender, started.jobId, file.path);
    }
    assert.equal((await sink.finishExport(sender, started.jobId)).status, "completed");
    const packageDirectory = path.join(parent, "画境AI画布备份-transfer-1");
    assert.deepEqual(await fs.readFile(path.join(packageDirectory, "manifest.json")), Buffer.from(`${JSON.stringify(manifest)}\n`));
    assert.deepEqual(await fs.readFile(path.join(packageDirectory, "core", "assets", "00000001.blob")), payloads.get("core/assets/00000001.blob"));

    selectedPath = packageDirectory;
    const restore = await sink.beginRestore(sender);
    assert.equal(restore.status, "ready");
    const descriptor = restore.files.find(({ path: filePath }) => filePath === "core/assets/00000001.blob");
    const chunk = await sink.readChunk(sender, restore.restoreId, descriptor.fileId, 0);
    assert.deepEqual(Buffer.from(chunk.bytes), payloads.get(descriptor.path));
    assert.equal((await sink.finishRestore(sender, restore.restoreId)).status, "completed");
    await sink.shutdown();
  });
});

test("portable backup sink accepts v2 creative Blob files and retains v1 workbench v3-v5 reads", async () => {
  await withTempDirectory(async (parent) => {
    const { manifest, payloads } = makeV2Package();
    const sink = makeSink(parent);
    const started = await sink.beginExport(sender, { transferId: "transfer-v2", manifest });
    assert.equal(started.status, "started");
    for (const file of manifest.files) {
      const bytes = payloads.get(file.path);
      assert.ok(bytes, `fixture contains ${file.path}`);
      const written = await sink.writeChunk(sender, started.jobId, file.path, 0, bytes);
      assert.equal(written.nextOffset, bytes.length);
      await sink.finishFile(sender, started.jobId, file.path);
    }
    assert.equal((await sink.finishExport(sender, started.jobId)).status, "completed");
    const packageDirectory = path.join(parent, "画境AI画布备份-transfer-v2");
    assert.deepEqual(await fs.readFile(path.join(packageDirectory, "workbench", "creative-assets", "00000001.blob")), payloads.get("workbench/creative-assets/00000001.blob"));

    for (const nativeVersion of [3, 4, 5]) {
      const legacy = legacyV1Package({ manifest, payloads }, nativeVersion);
      const accepted = await sink.beginExport(sender, { transferId: `legacy-v${nativeVersion}`, manifest: legacy.manifest });
      assert.equal(accepted.status, "started");
      await sink.cancelExport(sender, accepted.jobId);
    }
    await sink.shutdown();
  });
});

test("portable backup sink rejects unsafe paths before creating staging output", async () => {
  await withTempDirectory(async (parent) => {
    const { manifest } = makePackage();
    manifest.files[0].path = "../../outside.json";
    const sink = makeSink(parent);
    await assert.rejects(sink.beginExport(sender, { transferId: "transfer-2", manifest }), /路径|清单/);
    assert.deepEqual(await fs.readdir(parent), []);
    await sink.shutdown();
  });
});

test("portable backup sink isolates jobs by sender and removes only its owned partial folder", async () => {
  await withTempDirectory(async (parent) => {
    const { manifest } = makePackage();
    const sink = makeSink(parent);
    const started = await sink.beginExport(sender, { transferId: "transfer-3", manifest });
    await assert.rejects(sink.writeChunk({}, started.jobId, manifest.files[0].path, 0, Buffer.from("x")), /来源|任务/);
    await sink.cancelExport(sender, started.jobId);
    assert.deepEqual(await fs.readdir(parent), []);
    await sink.shutdown();
  });
});

test("portable backup sink hashes arbitrary Blob sizes incrementally without a whole-file path", async () => {
  const sink = makeSink(".");
  const bytes = Buffer.from("streamed hash bytes");
  const hash = await sink.beginHash(sender, bytes.length);
  for (let offset = 0; offset < bytes.length; offset += 4) {
    const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + 4));
    assert.deepEqual(await sink.writeHashChunk(sender, hash.hashId, offset, chunk), { accepted: true, nextOffset: offset + chunk.length });
  }
  assert.deepEqual(await sink.finishHash(sender, hash.hashId), { sha256: digest(bytes) });
  assert.throws(() => sink.writeHashChunk({}, hash.hashId, 0, Buffer.from("x")), /来源|编号/);
  await sink.shutdown();
});

test("portable backup sink removes only its marker-owned partial output on shutdown", async () => {
  await withTempDirectory(async (parent) => {
    const { manifest } = makePackage();
    const sink = makeSink(parent);
    await sink.beginExport(sender, { transferId: "transfer-shutdown", manifest });

    await sink.shutdown();

    assert.deepEqual(await fs.readdir(parent), []);
  });
});

test("portable backup sink leaves a pre-existing same-name partial directory untouched", async () => {
  await withTempDirectory(async (parent) => {
    const partialDirectory = path.join(parent, ".画境AI画布备份-transfer-existing.partial");
    await fs.mkdir(partialDirectory);
    await fs.writeFile(path.join(partialDirectory, "keep.txt"), "existing user file");
    const { manifest } = makePackage();
    const sink = makeSink(parent);

    await assert.rejects(sink.beginExport(sender, { transferId: "transfer-existing", manifest }), /同名备份或临时目录已存在/);

    assert.equal(await fs.readFile(path.join(partialDirectory, "keep.txt"), "utf8"), "existing user file");
    await sink.shutdown();
  });
});

