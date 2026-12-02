"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");

const modulePath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "storage", "workbenchDb.mjs");
const backgroundPath = path.join(__dirname, "..", "renderer", "canvas", "background.js");

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function namedError(name) {
  const error = new Error(name);
  error.name = name;
  return error;
}

class FakeTransaction {
  constructor(database, storeNames, mode) {
    this.database = database;
    this.storeNames = new Set(storeNames);
    this.mode = mode;
    this.error = null;
    this.aborted = false;
    this.snapshot = mode === "readwrite"
      ? new Map([...this.storeNames].map((name) => [name, new Map([...database.stores.get(name).records].map(([key, value]) => [key, clone(value)]))]))
      : null;
    setImmediate(() => {
      if (!this.aborted) this.oncomplete?.({ target: this });
    });
  }

  objectStore(name) {
    if (!this.storeNames.has(name)) throw namedError("NotFoundError");
    return new FakeObjectStore(this, this.database.stores.get(name));
  }

  request(operation) {
    const request = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      if (this.aborted) return;
      try {
        request.result = operation();
        request.onsuccess?.({ target: request });
      } catch (error) {
        request.error = error;
        this.error = error;
        this.onerror?.({ target: request });
        this.abort(error);
      }
    });
    return request;
  }

  abort(error = namedError("AbortError")) {
    if (this.aborted) return;
    this.aborted = true;
    this.error = error;
    if (this.snapshot) {
      for (const [name, records] of this.snapshot) this.database.stores.get(name).records = records;
    }
    setImmediate(() => this.onabort?.({ target: this }));
  }
}

function keyFromPath(value, keyPath) {
  if (Array.isArray(keyPath)) return JSON.stringify(keyPath.map((key) => value?.[key]));
  return value?.[keyPath];
}

class FakeObjectStore {
  constructor(transaction, definition) {
    this.transaction = transaction;
    this.definition = definition;
    this.keyPath = definition.keyPath;
  }

  add(value) {
    if (this.transaction.mode !== "readwrite") throw namedError("ReadOnlyError");
    return this.transaction.request(() => {
      const key = keyFromPath(value, this.keyPath);
      if (key === undefined || key === null) throw namedError("DataError");
      if (this.definition.records.has(key)) throw namedError("ConstraintError");
      this.definition.records.set(key, clone(value));
    });
  }

  get(key) {
    return this.transaction.request(() => clone(this.definition.records.get(key)));
  }

  getAll(query) {
    return this.transaction.request(() => [...this.definition.records.values()]
      .filter((record) => query === undefined || keyFromPath(record, this.keyPath) === query)
      .map(clone));
  }

  put(value) {
    if (this.transaction.mode !== "readwrite") throw namedError("ReadOnlyError");
    return this.transaction.request(() => {
      const key = keyFromPath(value, this.keyPath);
      if (key === undefined || key === null) throw namedError("DataError");
      this.definition.records.set(key, clone(value));
    });
  }

  index(name) {
    const index = this.definition.indexes.get(name);
    if (!index) throw namedError("NotFoundError");
    return {
      getAll: (query) => this.transaction.request(() => [...this.definition.records.values()]
        .filter((record) => record[index.keyPath] === query)
        .map(clone))
    };
  }
}

class FakeDatabase {
  constructor(name, version) {
    this.name = name;
    this.version = version;
    this.stores = new Map();
    this.closed = false;
    this.objectStoreNames = { contains: (storeName) => this.stores.has(storeName) };
  }

  createObjectStore(name, { keyPath }) {
    const definition = { keyPath, indexes: new Map(), records: new Map() };
    this.stores.set(name, definition);
    return {
      createIndex: (indexName, indexKeyPath, options = {}) => {
        definition.indexes.set(indexName, { keyPath: indexKeyPath, unique: options.unique === true });
      }
    };
  }

  transaction(storeNames, mode) {
    if (this.closed) throw namedError("InvalidStateError");
    return new FakeTransaction(this, Array.isArray(storeNames) ? storeNames : [storeNames], mode);
  }

  close() {
    this.closed = true;
  }
}

class FakeIndexedDB {
  constructor(database = null) {
    this.databases = new Map(database ? [[database.name, database]] : []);
  }

  open(name, version) {
    const request = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        let database = this.databases.get(name);
        const oldVersion = database?.version || 0;
        if (!database) {
          database = new FakeDatabase(name, version);
          this.databases.set(name, database);
        }
        request.result = database;
        if (oldVersion < version) {
          request.onupgradeneeded?.({ target: request, oldVersion, newVersion: version });
          database.version = version;
        }
        request.onsuccess?.({ target: request });
      } catch (error) {
        request.error = error;
        request.onerror?.({ target: request });
      }
    });
    return request;
  }
}

function defineStore(database, name, keyPath, indexes = []) {
  const store = database.createObjectStore(name, { keyPath });
  for (const [indexName, indexKeyPath] of indexes) store.createIndex(indexName, indexKeyPath);
}

function seededV3Database() {
  const database = new FakeDatabase("huajing-workbench", 3);
  defineStore(database, "batches", "batchId", [["updatedAt", "updatedAt"], ["projectId", "projectId"]]);
  defineStore(database, "batchItems", "key", [["byBatchId", "batchId"], ["projectId", "projectId"], ["taskId", "taskId"]]);
  defineStore(database, "commandJournal", "commandId", [["byBatchId", "batchId"], ["stage", "stage"]]);
  defineStore(database, "workflowTemplates", "templateId");
  defineStore(database, "workflowTemplateRevisions", ["templateId", "revision"], [["byTemplateId", "templateId"]]);
  defineStore(database, "workflowRuns", "workflowId");
  defineStore(database, "savedFavorites", "id", [["sha256", "sha256"], ["updatedAt", "updatedAt"]]);
  defineStore(database, "savedFavoriteBlobs", "id");
  defineStore(database, "collections", "id", [["sortOrder", "sortOrder"]]);
  defineStore(database, "collectionFavorites", "key", [["byFavoriteId", "favoriteId"], ["byCollectionId", "collectionId"]]);
  defineStore(database, "resultTags", "key", [["byProjectId", "projectId"], ["byResultId", "resultId"]]);
  defineStore(database, "favoriteUses", "key", [["byFavoriteId", "favoriteId"]]);
  defineStore(database, "transferJournal", "transferId", [["status", "status"], ["updatedAt", "updatedAt"]]);
  database.stores.get("batches").records.set("old-batch", { batchId: "old-batch", projectId: "project-1", updatedAt: 1 });
  return database;
}

async function imports() {
  return import(pathToFileURL(modulePath));
}

function job(jobId = "job-1") {
  return { jobId, projectId: "project-1", status: "queued", createdAt: 1, updatedAt: 1 };
}

function tile(jobId, tileId, ordinal = 0) {
  return { jobId, tileId, ordinal, status: "queued" };
}

function composition(compositionId = "composition-1", jobId = "job-1") {
  return { compositionId, jobId, status: "pending", createdAt: 1, updatedAt: 1 };
}

function transferRecord() {
  const now = new Date().toISOString();
  return {
    transferId: "restore-1", formatVersion: 1, direction: "restore", phase: "staging",
    status: "in_progress", owner: "test", restoreTarget: "test-target", manifestSha256: null,
    startedAt: now, updatedAt: now, storeCursor: null, assetCursor: null
  };
}

function metadata(bytes, overrides = {}) {
  return {
    assetId: "asset-1",
    jobId: "job-1",
    role: "tile-result",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    mimeType: "image/png",
    ...overrides
  };
}

function trusted() {
  return { trusted: true };
}

test("v3 database upgrades incrementally to v6 and keeps all old stores and records", async () => {
  const { createWorkbenchDb } = await imports();
  const existing = seededV3Database();
  const fake = new FakeIndexedDB(existing);
  const db = createWorkbenchDb({ indexedDB: fake });

  assert.equal((await db.getBatch("old-batch")).batchId, "old-batch");
  const database = fake.databases.get("huajing-workbench");
  assert.equal(database.version, 8);
  assert.deepEqual([...database.stores.keys()].slice(0, 13), [
    "batches", "batchItems", "commandJournal", "workflowTemplates", "workflowTemplateRevisions",
    "workflowRuns", "savedFavorites", "savedFavoriteBlobs", "collections", "collectionFavorites",
    "resultTags", "favoriteUses", "transferJournal"
  ]);
  assert.deepEqual([...database.stores].filter(([name]) => ["refinementJobs", "refinementTiles", "refinementAssets", "compositionAttempts", "resultIndex", "thumbnailCache"].includes(name)).map(([name, store]) => [name, store.keyPath, [...store.indexes].map(([key, index]) => [key, index.keyPath])]), [
    ["refinementJobs", "jobId", [["updatedAt", "updatedAt"]]],
    ["refinementTiles", "key", [["byJobId", "jobId"], ["byJobStatus", ["jobId", "status"]]]],
    ["refinementAssets", "assetId", [["byJobId", "jobId"], ["sha256", "sha256"], ["role", "role"]]],
    ["compositionAttempts", "compositionId", [["byJobId", "jobId"], ["status", "status"]]],
    ["resultIndex", "resultId", [["byProjectId", "projectId"], ["updatedAt", "updatedAt"]]],
    ["thumbnailCache", "cacheKey", [["sha256", "sha256"], ["lastUsedAt", "lastUsedAt"]]]
  ]);
});

test("job and all tiles are created atomically and updates use revision CAS", async () => {
  const { createWorkbenchDb } = await imports();
  const db = createWorkbenchDb({ indexedDB: new FakeIndexedDB() });
  await assert.rejects(db.createRefinementJob(job(), [tile("job-1", "same"), tile("job-1", "same")]), /ConstraintError/);
  assert.equal(await db.getRefinementJob("job-1"), undefined);
  assert.deepEqual(await db.listRefinementTiles("job-1"), []);

  await db.createRefinementJob(job(), [tile("job-1", "tile-1"), tile("job-1", "tile-2", 1)]);
  const updated = await db.updateRefinementJob("job-1", 1, { status: "running" });
  assert.equal(updated.revision, 2);
  await assert.rejects(db.updateRefinementJob("job-1", 1, { status: "failed" }), (error) => error.name === "ConflictError");
  const tileUpdated = await db.updateRefinementTile("job-1", "tile-1", 1, { status: "running" });
  assert.equal(tileUpdated.revision, 2);
  await assert.rejects(db.updateRefinementTile("job-1", "tile-1", 1, { status: "failed" }), (error) => error.name === "ConflictError");

  await db.createCompositionAttempt(composition());
  const attempt = await db.updateCompositionAttempt("composition-1", 1, { status: "completed" });
  assert.equal(attempt.revision, 2);
  await assert.rejects(db.updateCompositionAttempt("composition-1", 1, { status: "failed" }), (error) => error.name === "ConflictError");
});

test("Studio DB client exposes the same refinement metadata operations without carrying Blob values", async () => {
  const { createWorkbenchDb, createWorkbenchDbClient, handleWorkbenchDbRpcRequest } = await imports();
  const db = createWorkbenchDb({ indexedDB: new FakeIndexedDB() });
  const messages = [];
  const client = createWorkbenchDbClient({
    async sendMessage(request) {
      messages.push(request);
      return handleWorkbenchDbRpcRequest({
        request, sender: trusted(), isTrustedSender: (sender) => sender?.trusted === true, getWorkbenchDb: () => db
      });
    }
  });
  await client.createRefinementJob(job(), [tile("job-1", "tile-1")]);
  assert.equal((await client.getRefinementJob("job-1")).revision, 1);
  assert.deepEqual((await client.listRefinementJobs()).map(({ jobId }) => jobId), ["job-1"]);
  assert.equal((await client.getRefinementTile("job-1", "tile-1")).key, JSON.stringify(["job-1", "tile-1"]));
  assert.equal((await client.listRefinementTiles("job-1")).length, 1);
  assert.equal((await client.updateRefinementJob("job-1", 1, { status: "running" })).revision, 2);
  await assert.rejects(client.updateRefinementJob("job-1", 1, { status: "failed" }), (error) => error.name === "ConflictError");
  await client.createCompositionAttempt(composition());
  assert.equal((await client.getCompositionAttempt("composition-1")).revision, 1);
  assert.equal((await client.listCompositionAttempts("job-1")).length, 1);
  assert.equal((await client.updateCompositionAttempt("composition-1", 1, { status: "completed" })).revision, 2);

  const asset = metadata(Buffer.from([3]));
  await client.saveRefinementAssetMetadata(asset);
  assert.equal((await client.getRefinementAssetMetadata(asset.assetId)).sha256, asset.sha256);
  assert.equal((await client.listRefinementAssetMetadata(asset.jobId)).length, 1);
  const requestCount = messages.length;
  await assert.rejects(async () => client.saveRefinementAssetMetadata({
    ...asset, blob: new Blob(["not json metadata"], { type: asset.mimeType })
  }), /JSON|普通/);
  assert.equal(messages.length, requestCount, "Blob metadata must be rejected before Studio JSON RPC");
  assert.ok(messages.every((request) => request.type === "WORKBENCH_STUDIO_DB"
    && !Object.values(request).some((value) => value instanceof Blob)));
});

test("client transfers refinement Blob only through trusted chunk RPC and reconstructs it", async () => {
  const {
    createWorkbenchDb, createWorkbenchDbClient, handleWorkbenchDbRpcRequest,
    handleWorkbenchRefinementAssetWriteRequest, handleWorkbenchRefinementAssetReadRequest,
    handleWorkbenchRefinementAssetAbortRequest
  } = await imports();
  const db = createWorkbenchDb({ indexedDB: new FakeIndexedDB() });
  const transfers = new Map();
  const messages = [];
  const client = createWorkbenchDbClient({
    async sendMessage(request) {
      messages.push(request);
      const common = { request, sender: trusted(), isTrustedSender: (sender) => sender?.trusted === true, getWorkbenchDb: () => db };
      if (request.type === "WORKBENCH_STUDIO_DB") return handleWorkbenchDbRpcRequest(common);
      if (request.type === "WORKBENCH_REFINEMENT_ASSET_WRITE") return handleWorkbenchRefinementAssetWriteRequest({ ...common, transfers });
      if (request.type === "WORKBENCH_REFINEMENT_ASSET_READ") return handleWorkbenchRefinementAssetReadRequest(common);
      if (request.type === "WORKBENCH_REFINEMENT_ASSET_ABORT") return handleWorkbenchRefinementAssetAbortRequest({ ...common, transfers });
      return { accepted: false, error: "unexpected RPC" };
    }
  });
  const bytes = Buffer.from([1, 2, 3, 4, 5]);
  const asset = metadata(bytes);
  const blob = new Blob([bytes], { type: asset.mimeType });

  await client.saveRefinementAsset(asset, blob);
  const loaded = await client.loadRefinementAssetBlob(asset.assetId);
  assert.deepEqual(Buffer.from(await loaded.arrayBuffer()), bytes);
  assert.equal(loaded.type, "image/png");
  assert.equal(messages.some((message) => message.type === "WORKBENCH_STUDIO_DB" && Object.values(message).some((value) => value instanceof Blob)), false);
  assert.ok(messages.some((message) => message.type === "WORKBENCH_REFINEMENT_ASSET_WRITE"));
  assert.ok(messages.some((message) => message.type === "WORKBENCH_REFINEMENT_ASSET_READ"));
});

test("asset chunk RPC rejects untrusted sender, wrong offset, MIME, and oversized metadata", async () => {
  const {
    createWorkbenchDb, handleWorkbenchRefinementAssetWriteRequest, handleWorkbenchRefinementAssetAbortRequest
  } = await imports();
  const db = createWorkbenchDb({ indexedDB: new FakeIndexedDB() });
  const transfers = new Map();
  const handler = (request, isTrusted = true) => handleWorkbenchRefinementAssetWriteRequest({
    request, sender: { trusted: isTrusted }, isTrustedSender: (sender) => sender?.trusted === true,
    getWorkbenchDb: () => db, transfers
  });
  const bytes = Buffer.alloc(512 * 1024 + 1, 7);
  const asset = metadata(bytes);

  assert.equal((await handler({ type: "WORKBENCH_REFINEMENT_ASSET_WRITE", transferId: "upload-1", ...asset, totalBytes: asset.size, offset: 0, metadata: asset, bytes: Array.from(bytes.subarray(0, 256 * 1024)) }, false)).accepted, false);
  const first = await handler({
    type: "WORKBENCH_REFINEMENT_ASSET_WRITE", transferId: "upload-1", assetId: asset.assetId, jobId: asset.jobId,
    role: asset.role, sha256: asset.sha256, totalBytes: asset.size, mimeType: asset.mimeType,
    offset: 0, metadata: asset, bytes: Array.from(bytes.subarray(0, 256 * 1024))
  });
  assert.equal(first.accepted, true);
  const wrongOffset = await handler({
    type: "WORKBENCH_REFINEMENT_ASSET_WRITE", transferId: "upload-1", assetId: asset.assetId, jobId: asset.jobId,
    role: asset.role, sha256: asset.sha256, totalBytes: asset.size, mimeType: asset.mimeType,
    offset: 512 * 1024, bytes: [7]
  });
  assert.equal(wrongOffset.accepted, false);
  await handleWorkbenchRefinementAssetAbortRequest({
    request: { type: "WORKBENCH_REFINEMENT_ASSET_ABORT", transferId: "upload-1", assetId: asset.assetId },
    sender: trusted(), isTrustedSender: (sender) => sender?.trusted === true, transfers
  });
  assert.equal(transfers.size, 0);

  const badMime = await handler({
    type: "WORKBENCH_REFINEMENT_ASSET_WRITE", transferId: "upload-2", assetId: asset.assetId, jobId: asset.jobId,
    role: asset.role, sha256: asset.sha256, totalBytes: asset.size, mimeType: "text/plain",
    offset: 0, metadata: { ...asset, mimeType: "text/plain" }, bytes: [1]
  });
  assert.equal(badMime.accepted, false);
  const oversized = { ...asset, size: 64 * 1024 * 1024 + 1 };
  const tooLarge = await handler({
    type: "WORKBENCH_REFINEMENT_ASSET_WRITE", transferId: "upload-3", assetId: oversized.assetId, jobId: oversized.jobId,
    role: oversized.role, sha256: oversized.sha256, totalBytes: oversized.size, mimeType: oversized.mimeType,
    offset: 0, metadata: oversized, bytes: [1]
  });
  assert.equal(tooLarge.accepted, false);

  transfers.set("already-staged", { bufferedBytes: 64 * 1024 * 1024 });
  const tinyBytes = Buffer.from([1]);
  const tiny = metadata(tinyBytes, { assetId: "asset-tiny" });
  const overMemory = await handler({
    type: "WORKBENCH_REFINEMENT_ASSET_WRITE", transferId: "upload-4", assetId: tiny.assetId, jobId: tiny.jobId,
    role: tiny.role, sha256: tiny.sha256, totalBytes: tiny.size, mimeType: tiny.mimeType,
    offset: 0, metadata: tiny, bytes: [1]
  });
  assert.equal(overMemory.accepted, false);
  assert.equal(transfers.size, 1, "over-cap chunks must not reserve additional staging memory");
});

test("refinement asset writes stay behind an active portable-transfer gate", async () => {
  const {
    createWorkbenchDb, createWorkbenchDbClient, handleWorkbenchRefinementAssetWriteRequest
  } = await imports();
  const db = createWorkbenchDb({ indexedDB: new FakeIndexedDB() });
  await db.beginPortableTransfer(transferRecord());
  const transfers = new Map();
  const client = createWorkbenchDbClient({
    sendMessage: (request) => handleWorkbenchRefinementAssetWriteRequest({
      request, sender: trusted(), isTrustedSender: (sender) => sender?.trusted === true,
      getWorkbenchDb: () => db, transfers
    })
  });
  const bytes = Buffer.from([9, 8, 7]);
  const asset = metadata(bytes);
  await assert.rejects(client.saveRefinementAsset(asset, new Blob([bytes], { type: asset.mimeType })), /备份恢复/);
  assert.equal(transfers.size, 0, "failed final write must release transfer staging memory");
});

test("background routes only the three refinement asset IPCs through the trusted workbench sender", () => {
  const background = fs.readFileSync(backgroundPath, "utf8");
  for (const [type, handler] of [
    ["WORKBENCH_REFINEMENT_ASSET_WRITE", "handleWorkbenchRefinementAssetWriteRequest"],
    ["WORKBENCH_REFINEMENT_ASSET_READ", "handleWorkbenchRefinementAssetReadRequest"],
    ["WORKBENCH_REFINEMENT_ASSET_ABORT", "handleWorkbenchRefinementAssetAbortRequest"]
  ]) {
    const branch = background.match(new RegExp(`if \\(raw\\?\\.type === "${type}"\\) \\{[\\s\\S]*?\\n  \\}`))?.[0];
    assert.ok(branch, `background must route ${type}`);
    assert.ok(branch.includes(handler));
    assert.ok(branch.includes("isTrustedSender: isTrustedWorkbenchDbReader"));
  }
});

test("creative Blob client uploads and reads through the trusted dedicated chunk handlers", async () => {
  const {
    createWorkbenchDb, createWorkbenchDbClient,
    handleWorkbenchCreativeAssetWriteRequest, handleWorkbenchCreativeAssetReadRequest,
    handleWorkbenchCreativeAssetAbortRequest
  } = await imports();
  const db = createWorkbenchDb({ indexedDB: new FakeIndexedDB() });
  const transfers = new Map();
  const messages = [];
  const client = createWorkbenchDbClient({
    async sendMessage(request) {
      messages.push(request);
      const common = { request, sender: trusted(), isTrustedSender: (sender) => sender?.trusted === true, getWorkbenchDb: () => db };
      if (request.type === "WORKBENCH_CREATIVE_ASSET_WRITE") return handleWorkbenchCreativeAssetWriteRequest({ ...common, transfers });
      if (request.type === "WORKBENCH_CREATIVE_ASSET_READ") return handleWorkbenchCreativeAssetReadRequest(common);
      if (request.type === "WORKBENCH_CREATIVE_ASSET_ABORT") return handleWorkbenchCreativeAssetAbortRequest({ ...common, transfers });
      return { accepted: false, error: "unexpected RPC" };
    }
  });
  const bytes = Buffer.alloc(1024 * 1024 + 7, 23);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const source = new Blob([bytes], { type: "image/png" });
  const metadata = { blobId: "creative-blob-route", sha256, size: source.size };

  assert.deepEqual(await client.creative.assetBlobs.createBlob({ ...metadata, blob: source }), metadata);
  const loaded = await client.creative.assetBlobs.getBlob(metadata.blobId);
  assert.deepEqual(Buffer.from(await loaded.arrayBuffer()), bytes);
  assert.equal(loaded.type, source.type);
  assert.equal(transfers.size, 0);
  assert.ok(messages.some((message) => message.type === "WORKBENCH_CREATIVE_ASSET_WRITE"));
  assert.ok(messages.some((message) => message.type === "WORKBENCH_CREATIVE_ASSET_READ"));
  assert.equal(messages.some((message) => message.type === "WORKBENCH_STUDIO_DB" && Object.values(message).some((value) => value instanceof Blob)), false);
});

test("creative Blob chunk RPC checks sender, range, ordering, hash, abort ownership, and failure cleanup", async () => {
  const {
    createWorkbenchDb, handleWorkbenchCreativeAssetWriteRequest,
    handleWorkbenchCreativeAssetAbortRequest
  } = await imports();
  const db = createWorkbenchDb({ indexedDB: new FakeIndexedDB() });
  const transfers = new Map();
  let saves = 0;
  const handler = (request, { isTrusted = true, database = db } = {}) => handleWorkbenchCreativeAssetWriteRequest({
    request, sender: { trusted: isTrusted }, isTrustedSender: (sender) => sender?.trusted === true,
    getWorkbenchDb: () => ({
      createCreativeAssetBlob: (...args) => {
        saves += 1;
        return database.createCreativeAssetBlob(...args);
      }
    }), transfers
  });
  const chunkBytes = 1024 * 1024;
  const stagedSize = 3 * chunkBytes + 1;
  const stagedId = "creative-blob-staged";
  const stagedHash = "a".repeat(64);
  const makeChunk = (transferId, blobId, sha256, totalBytes, offset, length, metadata) => ({
    type: "WORKBENCH_CREATIVE_ASSET_WRITE", transferId, blobId, sha256, totalBytes,
    mimeType: "image/png", offset,
    ...(metadata ? { metadata } : {}), bytes: Array(length).fill(23)
  });

  const untrusted = await handler(makeChunk("creative-upload-untrusted", stagedId, stagedHash, stagedSize, 0, chunkBytes, {
    blobId: stagedId, sha256: stagedHash, size: stagedSize
  }), { isTrusted: false });
  assert.equal(untrusted.accepted, false);
  assert.equal(transfers.size, 0);

  const outOfRange = await handler(makeChunk("creative-upload-range", stagedId, stagedHash, stagedSize, chunkBytes, 1));
  assert.equal(outOfRange.accepted, false);
  assert.equal(transfers.size, 0);
  const oversized = await handler(makeChunk("creative-upload-oversized", stagedId, stagedHash, 64 * 1024 * 1024 + 1, 0, 1, {
    blobId: stagedId, sha256: stagedHash, size: 64 * 1024 * 1024 + 1
  }));
  assert.equal(oversized.accepted, false);
  assert.equal(transfers.size, 0);
  const sparseBytes = [];
  sparseBytes.length = 1;
  const sparse = await handler({
    type: "WORKBENCH_CREATIVE_ASSET_WRITE", transferId: "creative-upload-sparse", blobId: "creative-blob-sparse",
    sha256: stagedHash, totalBytes: 1, mimeType: "image/png", offset: 0,
    metadata: { blobId: "creative-blob-sparse", sha256: stagedHash, size: 1 }, bytes: sparseBytes
  });
  assert.equal(sparse.accepted, false);
  assert.equal(transfers.size, 0);
  transfers.set("creative-upload-memory-cap", { bufferedBytes: 64 * 1024 * 1024 });
  const overMemory = await handler({
    type: "WORKBENCH_CREATIVE_ASSET_WRITE", transferId: "creative-upload-over-cap", blobId: "creative-blob-over-cap",
    sha256: stagedHash, totalBytes: 1, mimeType: "image/png", offset: 0,
    metadata: { blobId: "creative-blob-over-cap", sha256: stagedHash, size: 1 }, bytes: [23]
  });
  assert.equal(overMemory.accepted, false);
  assert.equal(transfers.size, 1, "over-cap chunks must not add a staging entry");
  transfers.clear();

  const first = await handler(makeChunk("creative-upload-order", stagedId, stagedHash, stagedSize, 0, chunkBytes, {
    blobId: stagedId, sha256: stagedHash, size: stagedSize
  }));
  assert.deepEqual(first.result, {
    transferId: "creative-upload-order", blobId: stagedId, nextOffset: chunkBytes, complete: false
  });
  const skippedChunk = await handler(makeChunk("creative-upload-order", stagedId, stagedHash, stagedSize, 2 * chunkBytes, chunkBytes));
  assert.equal(skippedChunk.accepted, false);
  assert.equal(transfers.has("creative-upload-order"), false, "bad sequence releases staged bytes");

  await handler(makeChunk("creative-upload-metadata", stagedId, stagedHash, stagedSize, 0, chunkBytes, {
    blobId: stagedId, sha256: stagedHash, size: stagedSize
  }));
  const repeatedMetadata = await handler(makeChunk("creative-upload-metadata", stagedId, stagedHash, stagedSize, chunkBytes, chunkBytes, {
    blobId: stagedId, sha256: stagedHash, size: stagedSize
  }));
  assert.equal(repeatedMetadata.accepted, false);
  assert.equal(transfers.has("creative-upload-metadata"), false, "malformed continuation releases staged bytes");

  const abortFirst = await handler(makeChunk("creative-upload-abort", stagedId, stagedHash, stagedSize, 0, chunkBytes, {
    blobId: stagedId, sha256: stagedHash, size: stagedSize
  }));
  assert.equal(abortFirst.accepted, true);
  const abortWrongBlob = await handleWorkbenchCreativeAssetAbortRequest({
    request: { type: "WORKBENCH_CREATIVE_ASSET_ABORT", transferId: "creative-upload-abort", blobId: "creative-blob-other" },
    sender: trusted(), isTrustedSender: (sender) => sender?.trusted === true, transfers
  });
  assert.deepEqual(abortWrongBlob, { accepted: true, result: { aborted: false } });
  assert.equal(transfers.has("creative-upload-abort"), true);
  const aborted = await handleWorkbenchCreativeAssetAbortRequest({
    request: { type: "WORKBENCH_CREATIVE_ASSET_ABORT", transferId: "creative-upload-abort", blobId: stagedId },
    sender: trusted(), isTrustedSender: (sender) => sender?.trusted === true, transfers
  });
  assert.deepEqual(aborted, { accepted: true, result: { aborted: true } });
  assert.equal(transfers.size, 0);

  const badBytes = Buffer.alloc(3, 23);
  const wrongHash = "f".repeat(64);
  const hashRejected = await handler(makeChunk("creative-upload-hash", "creative-blob-hash", wrongHash, badBytes.length, 0, badBytes.length, {
    blobId: "creative-blob-hash", sha256: wrongHash, size: badBytes.length
  }));
  assert.equal(hashRejected.accepted, false);
  assert.equal(transfers.has("creative-upload-hash"), false);

  const goodHash = createHash("sha256").update(badBytes).digest("hex");
  const saveFailed = await handler(makeChunk("creative-upload-save-fail", "creative-blob-save-fail", goodHash, badBytes.length, 0, badBytes.length, {
    blobId: "creative-blob-save-fail", sha256: goodHash, size: badBytes.length
  }), { database: { createCreativeAssetBlob: async () => { throw new Error("disk failure"); } } });
  assert.equal(saveFailed.accepted, false);
  assert.equal(transfers.has("creative-upload-save-fail"), false, "failed store writes release staged bytes");
  assert.equal(saves, 1);
});

test("creative Blob reads reject invalid ranges and background routes the three dedicated IPCs", async () => {
  const {
    createWorkbenchDb, handleWorkbenchCreativeAssetReadRequest
  } = await imports();
  const db = createWorkbenchDb({ indexedDB: new FakeIndexedDB() });
  const bytes = Buffer.alloc(1024 * 1024 + 5, 8);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await db.createCreativeAssetBlob({
    blobId: "creative-blob-read", sha256, size: bytes.length,
    blob: new Blob([bytes], { type: "image/png" })
  });
  const read = (request, isTrusted = true) => handleWorkbenchCreativeAssetReadRequest({
    request, sender: { trusted: isTrusted }, isTrustedSender: (sender) => sender?.trusted === true,
    getWorkbenchDb: () => db
  });
  const first = await read({ type: "WORKBENCH_CREATIVE_ASSET_READ", blobId: "creative-blob-read", offset: 0 });
  assert.equal(first.accepted, true);
  assert.equal(first.result.bytes.length, 1024 * 1024);
  assert.deepEqual(Buffer.from(first.result.bytes), bytes.subarray(0, 1024 * 1024));
  const last = await read({ type: "WORKBENCH_CREATIVE_ASSET_READ", blobId: "creative-blob-read", offset: 1024 * 1024 });
  assert.deepEqual(Buffer.from(last.result.bytes), bytes.subarray(1024 * 1024));
  assert.equal((await read({ type: "WORKBENCH_CREATIVE_ASSET_READ", blobId: "creative-blob-read", offset: 1 })).accepted, false);
  assert.equal((await read({ type: "WORKBENCH_CREATIVE_ASSET_READ", blobId: "creative-blob-read", offset: 2 * 1024 * 1024 })).accepted, false);
  assert.equal((await read({ type: "WORKBENCH_CREATIVE_ASSET_READ", blobId: "creative-blob-read", offset: 0 }, false)).accepted, false);

  const background = fs.readFileSync(backgroundPath, "utf8");
  for (const [type, handler] of [
    ["WORKBENCH_CREATIVE_ASSET_WRITE", "handleWorkbenchCreativeAssetWriteRequest"],
    ["WORKBENCH_CREATIVE_ASSET_READ", "handleWorkbenchCreativeAssetReadRequest"],
    ["WORKBENCH_CREATIVE_ASSET_ABORT", "handleWorkbenchCreativeAssetAbortRequest"]
  ]) {
    const branch = background.match(new RegExp(`if \\(raw\\?\\.type === "${type}"\\) \\{[\\s\\S]*?\\n  \\}`))?.[0];
    assert.ok(branch, `background must route ${type}`);
    assert.ok(branch.includes(handler));
    assert.ok(branch.includes("isTrustedSender: isTrustedWorkbenchDbReader"));
  }
});

