"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const modulePath = path.join(root, "renderer", "canvas", "workbench", "storage", "workbenchDb.mjs");
const DATABASE_NAME = "huajing-workbench";

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function namedError(name, message = name) {
  const error = new Error(message);
  error.name = name;
  return error;
}

function keyToken(key) {
  return JSON.stringify(key);
}

function pathValue(record, keyPath) {
  return Array.isArray(keyPath) ? keyPath.map((key) => record?.[key]) : record?.[keyPath];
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
    return new FakeObjectStore(this, this.database.stores.get(name), name);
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
        request.onerror?.({ target: request });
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

class FakeObjectStore {
  constructor(transaction, definition) {
    this.transaction = transaction;
    this.definition = definition;
    this.keyPath = definition.keyPath;
  }

  add(value) {
    if (this.transaction.mode !== "readwrite") throw namedError("ReadOnlyError");
    return this.transaction.request(() => {
      const key = pathValue(value, this.keyPath);
      if ((Array.isArray(key) ? key.some((part) => part == null) : key == null)) throw namedError("DataError");
      const token = keyToken(key);
      if (this.definition.records.has(token)) throw namedError("ConstraintError");
      this.definition.records.set(token, clone(value));
    });
  }

  put(value) {
    if (this.transaction.mode !== "readwrite") throw namedError("ReadOnlyError");
    return this.transaction.request(() => {
      const key = pathValue(value, this.keyPath);
      if ((Array.isArray(key) ? key.some((part) => part == null) : key == null)) throw namedError("DataError");
      this.definition.records.set(keyToken(key), clone(value));
    });
  }

  get(key) {
    return this.transaction.request(() => clone(this.definition.records.get(keyToken(key))));
  }

  getAll(query) {
    return this.transaction.request(() => [...this.definition.records.values()]
      .filter((record) => query === undefined || JSON.stringify(pathValue(record, this.keyPath)) === JSON.stringify(query))
      .map(clone));
  }

  index(name) {
    const index = this.definition.indexes.get(name);
    if (!index) throw namedError("NotFoundError");
    return {
      getAll: (query) => this.transaction.request(() => [...this.definition.records.values()]
        .filter((record) => query === undefined || pathValue(record, index.keyPath) === query)
        .map(clone))
    };
  }
}

class FakeDatabase {
  constructor(name, version = 0) {
    this.name = name;
    this.version = version;
    this.stores = new Map();
    this.closed = false;
    this.objectStoreNames = { contains: (storeName) => this.stores.has(storeName) };
  }

  createObjectStore(name, { keyPath }) {
    if (this.stores.has(name)) throw namedError("ConstraintError");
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
  constructor() {
    this.databases = new Map();
  }

  open(name, version) {
    const request = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        let database = this.databases.get(name);
        if (!database) {
          database = new FakeDatabase(name);
          this.databases.set(name, database);
        }
        database.closed = false;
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

async function createDb(fake = new FakeIndexedDB()) {
  const { createWorkbenchDb } = await loadModule();
  return { db: createWorkbenchDb({ indexedDB: fake }), fake };
}

function project(id, name = id) {
  return { id, name, createdAt: 10, updatedAt: 10 };
}

test("creative projects use revision CAS and creative versions remain append-only", async () => {
  const { db } = await createDb();

  assert.deepEqual(await db.createCreativeProject(project("creative-project-one", "第一版")), {
    ...project("creative-project-one", "第一版"), revision: 1
  });
  assert.deepEqual(await db.getCreativeProject("creative-project-one"), {
    ...project("creative-project-one", "第一版"), revision: 1
  });
  assert.deepEqual(await db.listCreativeProjects(), [await db.getCreativeProject("creative-project-one")]);

  const updated = await db.updateCreativeProject("creative-project-one", 1, { name: "第二版", updatedAt: 20 });
  assert.equal(updated.revision, 2);
  assert.equal(updated.name, "第二版");
  await assert.rejects(db.updateCreativeProject("creative-project-one", 1, { name: "过期写入" }), (error) => error.name === "ConflictError");
  assert.throws(() => db.updateCreativeProject("creative-project-one", 2, { id: "creative-project-other" }), /字段/);

  const versionBlob = new Blob(["version source"], { type: "image/png" });
  await db.createCreativeAssetBlob({ blobId: "creative-blob-one", sha256: "b".repeat(64), size: versionBlob.size, blob: versionBlob });
  await db.createCreativeAsset({
    id: "creative-asset-one", projectId: "creative-project-one", blobId: "creative-blob-one",
    sha256: "b".repeat(64), size: versionBlob.size, mimeType: versionBlob.type
  });
  const version = {
    id: "version-one", projectId: "creative-project-one", assetId: "creative-asset-one",
    recipeSnapshot: { prompt: "a" }, createdAt: 30
  };
  await db.createCreativeVersion(version);
  await assert.rejects(db.createCreativeVersion({ ...version, recipeSnapshot: {}, createdAt: 40 }), (error) => error.name === "ConstraintError");
  assert.equal(typeof db.updateCreativeVersion, "undefined");
  assert.deepEqual(await db.getCreativeVersion(version.id), version);
  assert.deepEqual(await db.listCreativeVersionsByProject("creative-project-one"), [version]);
  assert.equal(typeof db.deleteCreativeVersion, "undefined");
  await db.close();
});

test("creative assets and blobs persist separately and hash candidates keep size and duplicate digests", async () => {
  const { db } = await createDb();
  const sha256 = "b".repeat(64);
  const sameSize = new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" });
  const otherSameSize = new Blob([Uint8Array.from([4, 5, 6])], { type: "image/png" });

  await db.createCreativeProject(project("creative-project-one"));
  await db.createCreativeAssetBlob({ blobId: "creative-blob-one", sha256, size: sameSize.size, blob: sameSize });
  await db.createCreativeAssetBlob({ blobId: "creative-blob-two", sha256, size: otherSameSize.size, blob: otherSameSize });
  await db.createCreativeAssetBlob({ blobId: "creative-blob-other-size", sha256, size: 4, blob: new Blob(["four"], { type: "image/png" }) });
  const asset = {
    id: "creative-asset-one", projectId: "creative-project-one", blobId: "creative-blob-one",
    sha256, size: sameSize.size, mimeType: sameSize.type, name: "源图", origin: "import", createdAt: 10
  };
  assert.deepEqual(await db.createCreativeAsset(asset), asset);
  assert.deepEqual(await db.getCreativeAsset(asset.id), asset);
  assert.deepEqual(await db.listCreativeAssetsByProject(asset.projectId), [asset]);
  assert.deepEqual(await db.findCreativeAssetBlobsByHashAndSize(sha256, sameSize.size), [
    { blobId: "creative-blob-one", sha256, size: sameSize.size },
    { blobId: "creative-blob-two", sha256, size: sameSize.size }
  ]);
  assert.deepEqual(new Uint8Array(await (await db.getCreativeAssetBlob("creative-blob-one")).arrayBuffer()), Uint8Array.from([1, 2, 3]));
  await assert.rejects(db.createCreativeAsset({ ...asset, id: "creative-asset-missing", blobId: "creative-blob-missing" }), /Blob/);
  await db.close();
});

test("flow, run, operation, and delivery updates use revision CAS; frozen snapshots cannot be replaced", async () => {
  const { db } = await createDb();
  await db.createCreativeProject(project("creative-project-one"));
  const flow = await db.createFlowDefinition({ id: "flow-one", projectId: "creative-project-one", name: "流程", graph: { nodes: [] } });
  assert.equal(flow.revision, 1);
  assert.deepEqual(await db.getFlowDefinition(flow.id), flow);
  assert.equal((await db.updateFlowDefinition(flow.id, 1, { name: "流程二" })).revision, 2);
  await assert.rejects(db.updateFlowDefinition(flow.id, 1, { name: "过期" }), (error) => error.name === "ConflictError");
  assert.deepEqual(await db.listFlowDefinitionsByProject("creative-project-one"), [
    { id: "flow-one", projectId: "creative-project-one", name: "流程二", graph: { nodes: [] }, revision: 2 }
  ]);

  const run = await db.createCreativeRun({ id: "run-one", projectId: "creative-project-one", flowId: flow.id, status: "queued" });
  const operation = await db.createCreativeOperation({ id: "operation-one", runId: run.id, status: "queued" });
  assert.deepEqual(await db.getCreativeRun(run.id), run);
  assert.deepEqual(await db.getCreativeOperation(operation.id), operation);
  assert.equal((await db.updateCreativeRun(run.id, 1, { status: "running" })).revision, 2);
  assert.equal((await db.updateCreativeOperation(operation.id, 1, { status: "completed" })).revision, 2);
  assert.deepEqual(await db.listCreativeRunsByProject("creative-project-one"), [
    { id: run.id, projectId: "creative-project-one", flowId: flow.id, status: "running", revision: 2 }
  ]);
  assert.deepEqual(await db.listCreativeOperationsByRun(run.id), [
    { id: operation.id, runId: run.id, status: "completed", revision: 2 }
  ]);

  const decision = { id: "review-one", projectId: "creative-project-one", versionId: "version-one", decision: "approved", createdAt: 40 };
  await db.appendReviewDecision(decision);
  await assert.rejects(db.appendReviewDecision(decision), (error) => error.name === "ConstraintError");
  assert.deepEqual(await db.listReviewDecisionsByProject("creative-project-one"), [decision]);
  assert.equal(typeof db.updateReviewDecision, "undefined");

  const delivery = await db.createDeliverySet({
    id: "delivery-one", projectId: "creative-project-one", status: "ready", frozen: false, snapshot: { versionIds: ["version-one"] }
  });
  assert.equal(delivery.revision, 1);
  assert.deepEqual(await db.getDeliverySet(delivery.id), delivery);
  assert.deepEqual(await db.listDeliverySetsByProject(delivery.projectId), [delivery]);
  await db.updateDeliverySet(delivery.id, 1, { frozen: true, status: "exporting" });
  await assert.rejects(db.updateDeliverySet(delivery.id, 2, { snapshot: { versionIds: [] } }), /冻结/);
  await assert.rejects(db.updateDeliverySet(delivery.id, 2, { frozen: false }), /冻结/);
  assert.equal((await db.updateDeliverySet(delivery.id, 2, { status: "exported" })).revision, 3);
  assert.deepEqual((await db.getDeliverySet(delivery.id)).snapshot, { versionIds: ["version-one"] });
  await db.close();
});

test("creative client exposes service ports and sends exact metadata RPCs without opening IndexedDB", async () => {
  const { createWorkbenchDbClient } = await loadModule();
  const requests = [];
  let opens = 0;
  const client = createWorkbenchDbClient({
    indexedDB: { open() { opens += 1; throw new Error("renderer must not open IndexedDB"); } },
    sendMessage: async (request) => {
      requests.push(request);
      return { accepted: true, result: request.operation === "creativeFindAssetBlobsByHashAndSize" ? [] : null };
    }
  });

  assert.deepEqual(Object.keys(client.creative).sort(), [
    "assetBlobs", "assets", "deliverySets", "flows", "operations", "projects", "reviewDecisions", "runs", "versions"
  ]);
  assert.equal(typeof client.creative.projects.getProject, "function");
  assert.equal(typeof client.creative.versions.createVersion, "function");
  assert.equal(typeof client.creative.assets.listAssetsByProject, "function");
  assert.equal(typeof client.creative.flows.updateFlow, "function");
  assert.equal(typeof client.creative.runs.updateRun, "function");
  assert.equal(typeof client.creative.operations.updateOperation, "function");
  assert.equal(typeof client.creative.reviewDecisions.appendDecision, "function");
  assert.equal(typeof client.creative.deliverySets.updateDeliverySet, "function");
  assert.deepEqual(Object.keys(client.creative.versions).sort(), ["createVersion", "getVersion", "listVersionsByProject"]);
  assert.deepEqual(Object.keys(client.creative.reviewDecisions).sort(), ["appendDecision", "listDecisionsByProject"]);

  await client.creative.projects.getProject("creative-project-one");
  await client.creative.projects.createProject(project("creative-project-one"));
  await client.creative.assetBlobs.findByHashAndSize("c".repeat(64), 3);
  assert.deepEqual(requests, [
    { type: "WORKBENCH_STUDIO_DB", operation: "creativeGetProject", id: "creative-project-one" },
    { type: "WORKBENCH_STUDIO_DB", operation: "creativeCreateProject", project: project("creative-project-one") },
    { type: "WORKBENCH_STUDIO_DB", operation: "creativeFindAssetBlobsByHashAndSize", sha256: "c".repeat(64), size: 3 }
  ]);
  assert.equal(opens, 0);
});

test("creative services persist through client RPC and local Blob transfer across database reopen", async () => {
  const { createWorkbenchDbClient, handleWorkbenchDbRpcRequest } = await loadModule();
  const { createCreativeAssetService } = await import(pathToFileURL(path.join(root, "renderer", "canvas", "workbench", "services", "creativeAssetService.mjs")));
  const { createCreativeVersionService } = await import(pathToFileURL(path.join(root, "renderer", "canvas", "workbench", "services", "creativeVersionService.mjs")));
  const fake = new FakeIndexedDB();
  const { db } = await createDb(fake);
  const transfers = new Map();
  const createClient = (workbenchDb) => createWorkbenchDbClient({
    sendMessage: async (request) => {
      if (request.type === "WORKBENCH_STUDIO_DB") {
        return handleWorkbenchDbRpcRequest({
          request,
          sender: { trusted: true },
          isTrustedSender: (sender) => sender.trusted,
          getWorkbenchDb: () => workbenchDb
        });
      }
      if (request.type === "WORKBENCH_CREATIVE_ASSET_WRITE") {
        let transfer = transfers.get(request.transferId);
        if (request.offset === 0) {
          transfer = { metadata: request.metadata, blobId: request.blobId, sha256: request.sha256,
            totalBytes: request.totalBytes, mimeType: request.mimeType, nextOffset: 0, chunks: [] };
          transfers.set(request.transferId, transfer);
        }
        if (!transfer || transfer.nextOffset !== request.offset || transfer.blobId !== request.blobId
          || transfer.sha256 !== request.sha256 || transfer.totalBytes !== request.totalBytes || transfer.mimeType !== request.mimeType) {
          return { accepted: false, error: "write transfer mismatch" };
        }
        transfer.chunks.push(Uint8Array.from(request.bytes));
        transfer.nextOffset += request.bytes.length;
        const complete = transfer.nextOffset === transfer.totalBytes;
        if (!complete) return { accepted: true, result: {
          transferId: request.transferId, blobId: request.blobId, nextOffset: transfer.nextOffset, complete: false
        } };
        const blob = new Blob(transfer.chunks, { type: transfer.mimeType });
        const metadata = await workbenchDb.createCreativeAssetBlob({ ...transfer.metadata, blob });
        transfers.delete(request.transferId);
        return { accepted: true, result: {
          transferId: request.transferId, blobId: request.blobId, nextOffset: transfer.totalBytes, complete: true, metadata
        } };
      }
      if (request.type === "WORKBENCH_CREATIVE_ASSET_READ") {
        const stored = await workbenchDb.getCreativeAssetBlobForTransfer(request.blobId);
        if (!stored?.blob || request.offset >= stored.size) return { accepted: false, error: "blob missing" };
        const end = Math.min(stored.size, request.offset + 1024 * 1024);
        const bytes = new Uint8Array(await stored.blob.slice(request.offset, end).arrayBuffer());
        return { accepted: true, result: {
          blobId: request.blobId, sha256: stored.sha256, totalBytes: stored.size, mimeType: stored.blob.type,
          offset: request.offset, bytes: Array.from(bytes)
        } };
      }
      if (request.type === "WORKBENCH_CREATIVE_ASSET_ABORT") {
        transfers.delete(request.transferId);
        return { accepted: true, result: { aborted: true } };
      }
      return { accepted: false, error: "unsupported request" };
    }
  });
  const client = createClient(db);

  const projectRecord = await client.creative.projects.createProject({ id: "project-one", name: "工作室", createdAt: 1 });
  assert.equal(projectRecord.revision, 1);
  await client.creative.projects.updateProject(projectRecord.id, 1, { name: "工作室项目", updatedAt: 2 });

  const assetService = createCreativeAssetService({
    projects: client.creative.projects,
    assets: client.creative.assets,
    blobs: client.creative.assetBlobs,
    uuid: () => "generated-one",
    now: () => 3
  });
  const sourceBlob = new Blob([Uint8Array.from([10, 20, 30])], { type: "image/png" });
  const asset = await assetService.importAsset({ projectId: projectRecord.id, blob: sourceBlob, name: "导入图" });
  assert.deepEqual(new Uint8Array(await (await assetService.loadBlob(asset.blobId)).arrayBuffer()), Uint8Array.from([10, 20, 30]));

  const versionService = createCreativeVersionService({
    projects: client.creative.projects,
    assets: client.creative.assets,
    versions: client.creative.versions,
    uuid: () => "version-one",
    now: () => 4
  });
  const version = await versionService.createVersion({ projectId: projectRecord.id, assetId: asset.id, recipeSnapshot: { prompt: "保持主体" } });
  assert.equal(version.id, "version-version-one");

  const flow = await client.creative.flows.createFlow({ id: "flow-one", projectId: projectRecord.id, name: "首图流程", graph: { nodes: [] } });
  await client.creative.flows.updateFlow(flow.id, flow.revision, { name: "已更新流程" });
  const run = await client.creative.runs.createRun({ id: "run-one", projectId: projectRecord.id, flowId: flow.id, status: "queued" });
  await client.creative.runs.updateRun(run.id, run.revision, { status: "completed" });
  const operation = await client.creative.operations.createOperation({ id: "operation-one", runId: run.id, status: "completed" });
  await client.creative.operations.updateOperation(operation.id, operation.revision, { status: "reviewed" });
  await client.creative.reviewDecisions.appendDecision({ id: "review-one", projectId: projectRecord.id, versionId: version.id, decision: "approved" });
  const delivery = await client.creative.deliverySets.createDeliverySet({
    id: "delivery-one", projectId: projectRecord.id, status: "ready", frozen: false,
    snapshot: { versionId: version.id, sha256: asset.sha256 }
  });
  await client.creative.deliverySets.updateDeliverySet(delivery.id, delivery.revision, { frozen: true, status: "frozen" });

  await db.close();
  const { db: reopened } = await createDb(fake);
  const reopenedClient = createClient(reopened);
  assert.equal((await reopenedClient.creative.projects.getProject(projectRecord.id)).name, "工作室项目");
  assert.equal((await reopenedClient.creative.assets.getAsset(asset.id)).blobId, asset.blobId);
  assert.equal((await reopenedClient.creative.versions.getVersion(version.id)).assetId, asset.id);
  assert.equal((await reopenedClient.creative.flows.getFlow(flow.id)).name, "已更新流程");
  assert.equal((await reopenedClient.creative.runs.getRun(run.id)).status, "completed");
  assert.equal((await reopenedClient.creative.operations.getOperation(operation.id)).status, "reviewed");
  assert.equal((await reopenedClient.creative.reviewDecisions.listDecisionsByProject(projectRecord.id)).length, 1);
  assert.equal((await reopenedClient.creative.deliverySets.getDeliverySet(delivery.id)).frozen, true);
  assert.deepEqual(new Uint8Array(await (await reopened.getCreativeAssetBlob(asset.blobId)).arrayBuffer()), Uint8Array.from([10, 20, 30]));
  await reopened.close();
});

test("creative Blob client uses only bounded dedicated chunk messages and rejects unstable reads", async () => {
  const { createWorkbenchDbClient } = await loadModule();
  const requests = [];
  const inputBytes = Uint8Array.from({ length: 1024 * 1024 + 9 }, (_, index) => index % 251);
  const inputBlob = new Blob([inputBytes], { type: "image/png" });
  const sha256 = "d".repeat(64);
  const transferId = "creative-blob-upload-test";
  let offset = 0;
  const client = createWorkbenchDbClient({
    sendMessage: async (request) => {
      requests.push(request);
      if (request.type === "WORKBENCH_CREATIVE_ASSET_WRITE") {
        const nextOffset = request.offset + request.bytes.length;
        offset = nextOffset;
        const complete = nextOffset === request.totalBytes;
        return { accepted: true, result: {
          transferId: request.transferId, blobId: request.blobId, nextOffset, complete,
          ...(complete ? { metadata: { blobId: request.blobId, sha256: request.sha256, size: request.totalBytes } } : {})
        } };
      }
      if (request.type === "WORKBENCH_CREATIVE_ASSET_READ") {
        const end = Math.min(inputBytes.length, request.offset + 1024 * 1024);
        return { accepted: true, result: {
          blobId: "creative-blob-one", sha256, totalBytes: inputBytes.length, mimeType: inputBlob.type,
          offset: request.offset, bytes: Array.from(inputBytes.slice(request.offset, end))
        } };
      }
      return { accepted: false, error: "unexpected RPC" };
    }
  });

  const saved = await client.creative.assetBlobs.createBlob({ blobId: "creative-blob-one", sha256, size: inputBlob.size, blob: inputBlob });
  assert.deepEqual(saved, { blobId: "creative-blob-one", sha256, size: inputBlob.size });
  assert.deepEqual(requests.filter((request) => request.type === "WORKBENCH_CREATIVE_ASSET_WRITE").map((request) => request.offset), [0, 1024 * 1024]);
  assert.ok(requests.filter((request) => request.type === "WORKBENCH_CREATIVE_ASSET_WRITE").every((request) => request.bytes.length <= 1024 * 1024));
  assert.equal(requests.every((request) => request.type !== "WORKBENCH_STUDIO_DB" || !Object.hasOwn(request, "blob")), true);

  const loaded = await client.creative.assetBlobs.getBlob("creative-blob-one");
  assert.deepEqual(new Uint8Array(await loaded.arrayBuffer()), inputBytes);
  assert.equal(loaded.type, "image/png");
  assert.equal(offset, inputBlob.size);
  assert.ok(requests.every((request) => request.type === "WORKBENCH_CREATIVE_ASSET_WRITE" || request.type === "WORKBENCH_CREATIVE_ASSET_READ"));

  let reads = 0;
  const unstableClient = createWorkbenchDbClient({
    sendMessage: async (request) => {
      if (request.type !== "WORKBENCH_CREATIVE_ASSET_READ") return { accepted: false, error: "unexpected" };
      reads += 1;
      const end = Math.min(inputBytes.length, request.offset + 1024 * 1024);
      return { accepted: true, result: {
        blobId: "creative-blob-one", sha256: reads === 1 ? sha256 : "e".repeat(64),
        totalBytes: inputBytes.length, mimeType: inputBlob.type, offset: request.offset,
        bytes: Array.from(inputBytes.slice(request.offset, end))
      } };
    }
  });
  await assert.rejects(unstableClient.creative.assetBlobs.getBlob("creative-blob-one"), /发生变化/);
  assert.equal(reads, 2);

  const failedWrites = [];
  const failedClient = createWorkbenchDbClient({
    sendMessage: async (request) => {
      failedWrites.push(request);
      return { accepted: false, error: "write failed" };
    }
  });
  await assert.rejects(failedClient.creative.assetBlobs.createBlob({
    blobId: "creative-blob-one", sha256, size: 3, blob: new Blob(["abc"], { type: "image/png" })
  }), /write failed/);
  assert.deepEqual(failedWrites.map((request) => request.type), ["WORKBENCH_CREATIVE_ASSET_WRITE", "WORKBENCH_CREATIVE_ASSET_ABORT"]);
});

test("creative metadata RPC rejects extra fields, non-JSON values, and malformed CAS before database access", async () => {
  const { handleWorkbenchDbRpcRequest } = await loadModule();
  let opens = 0;
  const dispatch = (request, trusted = true) => handleWorkbenchDbRpcRequest({
    request,
    sender: { trusted },
    isTrustedSender: (sender) => sender.trusted,
    getWorkbenchDb() {
      opens += 1;
      return { getCreativeProject: async () => null };
    }
  });

  assert.equal((await dispatch({ type: "WORKBENCH_STUDIO_DB", operation: "creativeGetProject", id: "creative-project-one", extra: true })).accepted, false);
  assert.equal((await dispatch({ type: "WORKBENCH_STUDIO_DB", operation: "creativeGetProject", id: "../unsafe" })).accepted, false);
  assert.equal((await dispatch({ type: "WORKBENCH_STUDIO_DB", operation: "creativeCreateProject", project: { id: "creative-project-one", blob: new Blob(["bytes"]) } })).accepted, false);
  assert.equal((await dispatch({ type: "WORKBENCH_STUDIO_DB", operation: "creativeCreateProject", project: { id: "creative-project-one", score: Number.NaN } })).accepted, false);
  assert.equal((await dispatch({ type: "WORKBENCH_STUDIO_DB", operation: "creativeUpdateProject", id: "creative-project-one", expectedRevision: 0, patch: { name: "x" } })).accepted, false);
  assert.equal((await dispatch({ type: "WORKBENCH_STUDIO_DB", operation: "creativeGetProject", id: "creative-project-one" }, false)).accepted, false);
  assert.equal(opens, 0);
});
