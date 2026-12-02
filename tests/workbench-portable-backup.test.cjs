"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const modulePath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "storage", "workbenchDb.mjs");
const DATABASE_NAME = "huajing-workbench";

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function keyFor(value, keyPath) {
  const key = Array.isArray(keyPath) ? keyPath.map((name) => value?.[name]) : value?.[keyPath];
  return JSON.stringify(key);
}

class FakeTransaction {
  constructor(database, names, mode) {
    this.database = database;
    this.names = new Set(names);
    this.mode = mode;
    this.snapshot = mode === "readwrite"
      ? new Map([...this.names].map((name) => [name, new Map([...database.stores.get(name).records].map(([key, value]) => [key, clone(value)]))]))
      : null;
    this.error = null;
    this.aborted = false;
    setImmediate(() => { if (!this.aborted) this.oncomplete?.({ target: this }); });
  }

  objectStore(name) {
    if (!this.names.has(name)) throw new Error(`Store not in transaction: ${name}`);
    const definition = this.database.stores.get(name);
    const request = (run) => {
      const result = { result: undefined, error: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        if (this.aborted) return;
        try {
          result.result = run();
          result.onsuccess?.({ target: result });
        } catch (error) {
          result.error = error;
          this.error = error;
          result.onerror?.({ target: result });
          this.abort(error);
        }
      });
      return result;
    };
    return {
      get(key) { return request(() => clone(definition.records.get(JSON.stringify(key)))); },
      getAll() { return request(() => [...definition.records.values()].map(clone)); },
      add(value) {
        return request(() => {
          const key = keyFor(value, definition.keyPath);
          if (definition.records.has(key)) throw Object.assign(new Error("duplicate"), { name: "ConstraintError" });
          definition.records.set(key, clone(value));
        });
      },
      put(value) { return request(() => definition.records.set(keyFor(value, definition.keyPath), clone(value))); },
      delete(key) { return request(() => definition.records.delete(JSON.stringify(key))); },
      clear() { return request(() => definition.records.clear()); },
      createIndex(name, path, options = {}) { definition.indexes.set(name, { path, options }); }
    };
  }

  abort(error = new Error("aborted")) {
    if (this.aborted) return;
    this.aborted = true;
    this.error = error;
    if (this.snapshot) {
      for (const [name, records] of this.snapshot) this.database.stores.get(name).records = records;
    }
    setImmediate(() => this.onabort?.({ target: this }));
  }
}

class FakeDatabase {
  constructor(name, version) {
    this.name = name;
    this.version = version;
    this.stores = new Map();
    this.objectStoreNames = { contains: (name) => this.stores.has(name) };
  }

  createObjectStore(name, { keyPath }) {
    if (this.stores.has(name)) throw Object.assign(new Error("exists"), { name: "ConstraintError" });
    this.stores.set(name, { keyPath, indexes: new Map(), records: new Map() });
    return { createIndex: (indexName, path, options = {}) => this.stores.get(name).indexes.set(indexName, { path, options }) };
  }

  transaction(names, mode) {
    return new FakeTransaction(this, Array.isArray(names) ? names : [names], mode);
  }

  close() {}
}

class FakeIndexedDB {
  constructor(database) {
    this.database = database;
    this.databases = new Map([[database.name, database]]);
  }

  open(name, version) {
    const request = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        const database = this.databases.get(name) || new FakeDatabase(name, 0);
        this.databases.set(name, database);
        const oldVersion = database.version;
        if (version > oldVersion) {
          database.version = version;
          request.result = database;
          request.onupgradeneeded?.({ target: request, oldVersion, newVersion: version });
        }
        request.result = database;
        request.onsuccess?.({ target: request });
      } catch (error) {
        request.error = error;
        request.onerror?.({ target: request });
      }
    });
    return request;
  }
}

async function loadModule() {
  return import(pathToFileURL(modulePath));
}

async function createDb(fake) {
  const { createWorkbenchDb } = await loadModule();
  return createWorkbenchDb({ indexedDB: fake });
}

function seedVersionTwoDatabase() {
  const database = new FakeDatabase(DATABASE_NAME, 2);
  database.createObjectStore("batches", { keyPath: "batchId" });
  database.stores.get("batches").records.set(JSON.stringify("batch-before-upgrade"), {
    batchId: "batch-before-upgrade", projectId: "project-1", status: "created", updatedAt: 123
  });
  return database;
}

test("schema v2 to v7 adds portable stores without changing existing workbench rows", async () => {
  const fake = new FakeIndexedDB(seedVersionTwoDatabase());
  const db = await createDb(fake);
  const database = fake.databases.get(DATABASE_NAME);

  assert.equal(database.version, 8);
  assert.equal(database.objectStoreNames.contains("transferJournal"), true);
  for (const storeName of ["refinementJobs", "refinementTiles", "refinementAssets", "compositionAttempts", "creativeProjects",
    "creativeVersions", "creativeAssets", "creativeAssetBlobs", "flowDefinitions", "creativeRuns", "creativeOperations",
    "reviewDecisions", "deliverySets", "creationRecipes", "recipeBatchRuns", "recipeBatchItems", "textLayers", "resultIndex", "thumbnailCache"]) {
    assert.equal(database.objectStoreNames.contains(storeName), true);
  }
  assert.equal(database.stores.get("refinementJobs").indexes.has("updatedAt"), true);
  assert.deepEqual(await db.getBatch("batch-before-upgrade"), {
    batchId: "batch-before-upgrade", projectId: "project-1", status: "created", updatedAt: 123
  });
  assert.equal(database.stores.get("batches").records.size, 1);
  await db.close();
});

test("an in-progress or blocked portable transfer blocks ordinary workbench writes until released", async () => {
  const fake = new FakeIndexedDB(new FakeDatabase(DATABASE_NAME, 2));
  const db = await createDb(fake);
  const database = fake.databases.get(DATABASE_NAME);
  const transfer = {
    transferId: "transfer-one",
    formatVersion: 1,
    direction: "restore",
    phase: "core-records",
    storeCursor: { storeName: "core/records/projects.json", lastKey: "project-one" },
    assetCursor: { index: 0, offset: 0 },
    owner: "local-canvas-profile",
    restoreTarget: "gpt-node-canvas@20+huajing-workbench@5",
    manifestSha256: "a".repeat(64),
    status: "in_progress",
    startedAt: "2026-11-03T00:00:00.000Z",
    updatedAt: "2026-11-03T00:00:00.000Z"
  };

  assert.equal(typeof db.beginPortableTransfer, "function", "workbench database exposes a persisted transfer journal");
  assert.equal(typeof db.updatePortableTransfer, "function", "transfer status and cursors can be updated");
  assert.equal(typeof db.getActivePortableTransfer, "function", "startup can discover an unfinished transfer");
  await db.beginPortableTransfer(transfer, { requireEmptyTarget: true });
  assert.deepEqual(await db.getActivePortableTransfer(), transfer);
  await db.close();
  const reopened = await createDb(fake);
  assert.deepEqual(await reopened.getActivePortableTransfer(), transfer, "a restart keeps the transfer barrier visible");
  await assert.rejects(reopened.updatePortableTransfer("transfer-one", { status: "unknown" }), /字段无效/);
  assert.deepEqual(await reopened.getActivePortableTransfer(), transfer, "invalid status updates abort without clearing the lock");
  database.stores.get("transferJournal").records.set(JSON.stringify("transfer-two"), { ...transfer, transferId: "transfer-two" });
  await assert.rejects(reopened.getActivePortableTransfer(), /记录冲突/);
  database.stores.get("transferJournal").records.delete(JSON.stringify("transfer-two"));
  await assert.rejects(reopened.prepareBatch({ batch: { batchId: "batch-new" }, items: [], command: { commandId: "command-new" } }), /备份恢复尚未结束/);

  await reopened.updatePortableTransfer("transfer-one", { status: "blocked", phase: "blocked" });
  await assert.rejects(reopened.patchBatch("batch-missing", { status: "created" }), /备份恢复尚未结束/);
  await reopened.updatePortableTransfer("transfer-one", { status: "complete", phase: "complete" });
  await reopened.prepareBatch({ batch: { batchId: "batch-after-release" }, items: [], command: { commandId: "command-after-release" } });
  await reopened.close();
});

test("portable store pages omit favorite Blob bytes and restore batch and run pause markers", async () => {
  const fake = new FakeIndexedDB(new FakeDatabase(DATABASE_NAME, 2));
  const db = await createDb(fake);
  const transfer = {
    transferId: "transfer-restore",
    formatVersion: 1,
    direction: "restore",
    phase: "workbench-records",
    storeCursor: null,
    assetCursor: null,
    owner: "local-canvas-profile",
    restoreTarget: "gpt-node-canvas@20+huajing-workbench@5",
    manifestSha256: "b".repeat(64),
    status: "in_progress",
    startedAt: "2026-11-03T00:00:00.000Z",
    updatedAt: "2026-11-03T00:00:00.000Z"
  };

  assert.equal(typeof db.readPortableStorePage, "function", "portable backup reads fixed workbench stores in pages");
  assert.equal(typeof db.writePortableStore, "function", "portable restore writes fixed workbench stores without overwriting");
  assert.equal(typeof db.restoreFavoriteBlob, "function", "favorite originals restore as binary records");
  await db.beginPortableTransfer(transfer, { requireEmptyTarget: true });
  const command = { commandId: "command-restore", batchId: "batch-restore", payload: { workflowMetadata: { keep: true } } };
  await db.writePortableStore("transfer-restore", "batches", [{ batchId: "batch-restore", projectId: "project-1" }]);
  await db.writePortableStore("transfer-restore", "commandJournal", [command]);
  await db.writePortableStore("transfer-restore", "workflowRuns", [{ workflowId: "run-restore", paused: false }]);
  await db.writePortableStore("transfer-restore", "savedFavorites", [{ id: "favorite-restore", size: 3, mimeType: "image/png" }]);
  await db.restoreFavoriteBlob("transfer-restore", "favorite-restore", new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" }));

  const batchPage = await db.readPortableStorePage("batches", 0, 20);
  const commandPage = await db.readPortableStorePage("commandJournal", 0, 20);
  const runPage = await db.readPortableStorePage("workflowRuns", 0, 20);
  const blobPage = await db.readPortableStorePage("savedFavoriteBlobs", 0, 20);
  assert.deepEqual(batchPage.records[0], {
    batchId: "batch-restore", projectId: "project-1", restorePaused: true, restoreOrigin: "huajing-workbench-backup/v1"
  });
  assert.deepEqual(commandPage.records[0], command, "workflowMetadata remains byte-for-byte structured data");
  assert.deepEqual(runPage.records[0], {
    workflowId: "run-restore", paused: true, restorePaused: true, restoreOrigin: "huajing-workbench-backup/v1"
  });
  assert.deepEqual(blobPage.records, [{ id: "favorite-restore" }], "Blob bytes stay out of JSON store pages");
  assert.deepEqual([...new Uint8Array(await (await db.loadFavoriteBlob("favorite-restore")).arrayBuffer())], [1, 2, 3]);
  await assert.rejects(db.writePortableStore("transfer-restore", "batches", [{ batchId: "batch-restore" }]), (error) => error.name === "ConstraintError");
  await db.close();
});

test("restore progress resumes only exact stores and explicit abandon clears only verified transfer data", async () => {
  const fake = new FakeIndexedDB(new FakeDatabase(DATABASE_NAME, 2));
  const db = await createDb(fake);
  const database = fake.databases.get(DATABASE_NAME);
  const transfer = {
    transferId: "transfer-cleanup",
    formatVersion: 1,
    direction: "restore",
    phase: "workbench-records",
    storeCursor: null,
    assetCursor: null,
    owner: "local-canvas-profile",
    restoreTarget: "gpt-node-canvas@20+huajing-workbench@5",
    manifestSha256: "c".repeat(64),
    status: "in_progress",
    startedAt: "2026-11-03T00:00:00.000Z",
    updatedAt: "2026-11-03T00:00:00.000Z"
  };
  const expected = {
    batches: [{ batchId: "batch-owned", projectId: "project-1" }],
    savedFavorites: [{ id: "favorite-owned", size: 3, mimeType: "image/png" }],
    savedFavoriteBlobs: [{ id: "favorite-owned", blobRef: "workbench/assets/00000000.blob" }]
  };

  assert.equal(typeof db.inspectPortableRestoreProgress, "function", "recovery compares saved rows to this backup before continuing");
  assert.equal(typeof db.clearPortableRestoreTarget, "function", "explicit abandon has a verified cleanup path");
  await db.beginPortableTransfer(transfer, { requireEmptyTarget: true });
  await db.writePortableStore("transfer-cleanup", "batches", expected.batches);
  await db.writePortableStore("transfer-cleanup", "savedFavorites", expected.savedFavorites);
  await db.restoreFavoriteBlob("transfer-cleanup", "favorite-owned", new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" }));
  const progress = await db.inspectPortableRestoreProgress("transfer-cleanup", expected);
  assert.ok(progress.completedStores.includes("batches"));
  assert.deepEqual(progress.savedFavoriteBlobIds, ["favorite-owned"]);

  database.stores.get("collections").records.set(JSON.stringify("foreign-collection"), { id: "foreign-collection" });
  await assert.rejects(db.clearPortableRestoreTarget("transfer-cleanup", expected), /无法证明|目标数据不匹配/);
  assert.equal((await db.readPortableStorePage("batches", 0, 10)).records.length, 1, "unknown target data prevents cleanup");
  database.stores.get("collections").records.delete(JSON.stringify("foreign-collection"));
  await db.clearPortableRestoreTarget("transfer-cleanup", expected);
  assert.equal((await db.readPortableStorePage("batches", 0, 10)).records.length, 0);
  assert.deepEqual(await db.getActivePortableTransfer(), transfer, "cleanup keeps the lock until the caller records abandon");
  await db.updatePortableTransfer("transfer-cleanup", { status: "abandoned", phase: "abandoned" });
  assert.equal(await db.getActivePortableTransfer(), null);
  await db.close();
});

test("empty-target checks include persistent refinement rows and ignore derived stores and transfer history", async () => {
  const fake = new FakeIndexedDB(new FakeDatabase(DATABASE_NAME, 2));
  const db = await createDb(fake);
  const database = fake.databases.get(DATABASE_NAME);
  database.stores.get("refinementJobs").records.set(JSON.stringify("job-existing"), { jobId: "job-existing" });
  database.stores.get("resultIndex").records.set(JSON.stringify("result-derived"), { resultId: "result-derived" });
  database.stores.get("thumbnailCache").records.set(JSON.stringify("thumb-derived"), { cacheKey: "thumb-derived" });
  database.stores.get("transferJournal").records.set(JSON.stringify("transfer-complete"), {
    transferId: "transfer-complete", formatVersion: 1, direction: "restore", phase: "complete", status: "complete",
    owner: "local-canvas-profile", restoreTarget: "gpt-node-canvas@20+huajing-workbench@5", manifestSha256: "e".repeat(64),
    startedAt: "2026-11-03T00:00:00.000Z", updatedAt: "2026-11-03T00:00:00.000Z", storeCursor: null, assetCursor: null
  });
  const transfer = {
    transferId: "transfer-empty-check", formatVersion: 1, direction: "restore", phase: "preflight", storeCursor: null,
    assetCursor: null, owner: "local-canvas-profile", restoreTarget: "gpt-node-canvas@20+huajing-workbench@5",
    manifestSha256: "f".repeat(64), status: "in_progress", startedAt: "2026-11-03T00:00:01.000Z", updatedAt: "2026-11-03T00:00:01.000Z"
  };

  await assert.rejects(db.beginPortableTransfer(transfer, { requireEmptyTarget: true }), /不是空白工作台副本/);
  database.stores.get("refinementJobs").records.clear();
  await db.beginPortableTransfer(transfer, { requireEmptyTarget: true });
  assert.equal((await db.getActivePortableTransfer()).transferId, transfer.transferId);
  assert.equal(database.stores.get("resultIndex").records.size, 1);
  assert.equal(database.stores.get("thumbnailCache").records.size, 1);
  await db.close();
});

test("refinement metadata and Blobs resume independently and abandon clears only portable user stores", async () => {
  const fake = new FakeIndexedDB(new FakeDatabase(DATABASE_NAME, 2));
  const db = await createDb(fake);
  const database = fake.databases.get(DATABASE_NAME);
  database.stores.get("resultIndex").records.set(JSON.stringify("result-derived"), { resultId: "result-derived" });
  database.stores.get("thumbnailCache").records.set(JSON.stringify("thumb-derived"), { cacheKey: "thumb-derived" });
  database.stores.get("transferJournal").records.set(JSON.stringify("transfer-complete"), {
    transferId: "transfer-complete", formatVersion: 1, direction: "restore", phase: "complete", status: "complete",
    owner: "local-canvas-profile", restoreTarget: "gpt-node-canvas@20+huajing-workbench@5", manifestSha256: "a".repeat(64),
    startedAt: "2026-11-03T00:00:00.000Z", updatedAt: "2026-11-03T00:00:00.000Z", storeCursor: null, assetCursor: null
  });
  const transfer = {
    transferId: "transfer-refinement", formatVersion: 1, direction: "restore", phase: "preflight", storeCursor: null,
    assetCursor: null, owner: "local-canvas-profile", restoreTarget: "gpt-node-canvas@20+huajing-workbench@5",
    manifestSha256: "b".repeat(64), status: "in_progress", startedAt: "2026-11-03T00:00:01.000Z", updatedAt: "2026-11-03T00:00:01.000Z"
  };
  const blob = new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" });
  const asset = {
    assetId: "asset-refinement", jobId: "job-refinement", role: "tile-result", sha256: "c".repeat(64),
    size: blob.size, mimeType: blob.type, blobRef: "workbench/refinement-assets/00000001.blob"
  };
  const expected = {
    refinementJobs: [{ jobId: "job-refinement", projectId: "project-1", status: "queued", revision: 1 }],
    refinementTiles: [{ key: '["job-refinement","tile-refinement"]', jobId: "job-refinement", tileId: "tile-refinement", status: "queued", revision: 1 }],
    refinementAssets: [asset],
    compositionAttempts: [{ compositionId: "composition-refinement", jobId: "job-refinement", status: "pending", revision: 1 }]
  };

  await db.beginPortableTransfer(transfer, { requireEmptyTarget: true });
  for (const [storeName, records] of Object.entries(expected)) await db.writePortableStore(transfer.transferId, storeName, records);
  const metadataPage = await db.readPortableStorePage("refinementAssets", 0, 10);
  assert.equal(metadataPage.records[0].blob, undefined);
  assert.equal(metadataPage.records[0].blobRef, undefined);
  assert.equal((await db.getRefinementJob("job-refinement")).status, "paused");
  assert.equal((await db.getRefinementTile("job-refinement", "tile-refinement")).status, "paused");
  let progress = await db.inspectPortableRestoreProgress(transfer.transferId, expected);
  assert.equal(progress.complete, false, "metadata alone does not mark a refinement asset complete");
  assert.deepEqual(progress.refinementAssetIds, []);

  await db.restoreRefinementAssetBlob(transfer.transferId, asset, blob);
  progress = await db.inspectPortableRestoreProgress(transfer.transferId, expected);
  assert.equal(progress.complete, true);
  assert.deepEqual(progress.refinementAssetIds, [asset.assetId]);
  await db.clearPortableRestoreTarget(transfer.transferId, expected);

  assert.equal(await db.getRefinementJob("job-refinement"), undefined);
  assert.equal(await db.getRefinementAssetForTransfer(asset.assetId), undefined);
  assert.equal(database.stores.get("resultIndex").records.size, 1);
  assert.equal(database.stores.get("thumbnailCache").records.size, 1);
  assert.equal(database.stores.get("transferJournal").records.has(JSON.stringify(transfer.transferId)), true);
  assert.equal(database.stores.get("transferJournal").records.has(JSON.stringify("transfer-complete")), true);
  await db.close();
});

test("creative asset metadata and Blobs resume independently and clear only verified transfer data", async () => {
  const fake = new FakeIndexedDB(new FakeDatabase(DATABASE_NAME, 5));
  const db = await createDb(fake);
  const database = fake.databases.get(DATABASE_NAME);
  const transfer = {
    transferId: "transfer-creative", formatVersion: 2, direction: "restore", phase: "preflight", storeCursor: null,
    assetCursor: null, owner: "local-canvas-profile", restoreTarget: "gpt-node-canvas@20+huajing-workbench@6",
    manifestSha256: "d".repeat(64), status: "in_progress", startedAt: "2026-11-03T00:00:01.000Z", updatedAt: "2026-11-03T00:00:01.000Z"
  };
  const blob = new Blob([Uint8Array.from([4, 5, 6])], { type: "image/png" });
  const expected = {
    creativeProjects: [{ id: "creative-project" }],
    creativeAssets: [{ id: "creative-asset", projectId: "creative-project", blobId: "blob-sha" }],
    creativeAssetBlobs: [{ blobId: "blob-sha", sha256: "e".repeat(64), size: blob.size, blobRef: "workbench/creative-assets/00000001.blob" }]
  };

  await db.beginPortableTransfer(transfer, { requireEmptyTarget: true });
  for (const [storeName, rows] of Object.entries(expected)) await db.writePortableStore(transfer.transferId, storeName, rows);
  const metadataPage = await db.readPortableStorePage("creativeAssetBlobs", 0, 10);
  assert.deepEqual(metadataPage.records, [{ blobId: "blob-sha", sha256: "e".repeat(64), size: 3 }]);
  let progress = await db.inspectPortableRestoreProgress(transfer.transferId, expected);
  assert.equal(progress.complete, false, "metadata without bytes cannot complete restoration");
  assert.deepEqual(progress.creativeAssetBlobIds, []);

  await db.restoreCreativeAssetBlob(transfer.transferId, { ...expected.creativeAssetBlobs[0], mimeType: "image/png" }, blob);
  progress = await db.inspectPortableRestoreProgress(transfer.transferId, expected);
  assert.equal(progress.complete, true);
  assert.deepEqual(progress.creativeAssetBlobIds, ["blob-sha"]);
  assert.deepEqual(await db.getCreativeAssetBlobForTransfer("blob-sha"), {
    blobId: "blob-sha", sha256: "e".repeat(64), size: 3, blob
  });
  await db.clearPortableRestoreTarget(transfer.transferId, expected);

  assert.deepEqual(await db.readPortableStorePage("creativeAssets", 0, 10).then(({ records }) => records), []);
  assert.deepEqual(await db.readPortableStorePage("creativeAssetBlobs", 0, 10).then(({ records }) => records), []);
  assert.equal(database.stores.get("transferJournal").records.has(JSON.stringify(transfer.transferId)), true);
  await db.close();
});

test("direct portable restore accepts a favorite Blob larger than the RPC chunk limit", async () => {
  const fake = new FakeIndexedDB(new FakeDatabase(DATABASE_NAME, 2));
  const db = await createDb(fake);
  const transfer = {
    transferId: "transfer-large-favorite",
    formatVersion: 1,
    direction: "restore",
    phase: "workbench-assets",
    storeCursor: null,
    assetCursor: null,
    owner: "local-canvas-profile",
    restoreTarget: "gpt-node-canvas@20+huajing-workbench@5",
    manifestSha256: "d".repeat(64),
    status: "in_progress",
    startedAt: "2026-11-03T00:00:00.000Z",
    updatedAt: "2026-11-03T00:00:00.000Z"
  };
  const size = 32 * 1024 * 1024 + 1;
  await db.beginPortableTransfer(transfer, { requireEmptyTarget: true });
  await db.writePortableStore("transfer-large-favorite", "savedFavorites", [{ id: "favorite-large", size, mimeType: "image/png" }]);

  await db.restoreFavoriteBlob("transfer-large-favorite", "favorite-large", new Blob([new Uint8Array(size)], { type: "image/png" }));

  assert.equal((await db.loadFavoriteBlob("favorite-large")).size, size);
  await db.close();
});
