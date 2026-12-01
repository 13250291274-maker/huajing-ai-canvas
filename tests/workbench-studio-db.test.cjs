"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const modulePath = path.join(root, "renderer", "canvas", "workbench", "storage", "workbenchDb.mjs");
const backgroundPath = path.join(root, "renderer", "canvas", "background.js");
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

function matches(left, right) {
  return Array.isArray(left) || Array.isArray(right)
    ? JSON.stringify(left) === JSON.stringify(right)
    : left === right;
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
  constructor(transaction, definition, name) {
    this.transaction = transaction;
    this.definition = definition;
    this.name = name;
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

  get(key) {
    return this.transaction.request(() => clone(this.definition.records.get(keyToken(key))));
  }

  getAll(query) {
    this.transaction.database.getAllCalls.push(this.name);
    return this.transaction.request(() => [...this.definition.records.values()]
      .filter((record) => query === undefined || matches(pathValue(record, this.keyPath), query))
      .map(clone));
  }

  put(value) {
    if (this.transaction.mode !== "readwrite") throw namedError("ReadOnlyError");
    return this.transaction.request(() => {
      const key = pathValue(value, this.keyPath);
      if ((Array.isArray(key) ? key.some((part) => part == null) : key == null)) throw namedError("DataError");
      this.definition.records.set(keyToken(key), clone(value));
    });
  }

  delete(key) {
    if (this.transaction.mode !== "readwrite") throw namedError("ReadOnlyError");
    return this.transaction.request(() => this.definition.records.delete(keyToken(key)));
  }

  index(name) {
    const definition = this.definition.indexes.get(name);
    if (!definition) throw namedError("NotFoundError");
    return {
      getAll: (query) => {
        this.transaction.database.getAllCalls.push(this.name);
        return this.transaction.request(() => [...this.definition.records.values()]
          .filter((record) => query === undefined || matches(pathValue(record, definition.keyPath), query))
          .map(clone));
      },
      openCursor: (query, direction = "next") => {
        const entries = [...this.definition.records.entries()]
          .map(([token, value]) => ({ token, value, indexKey: pathValue(value, definition.keyPath), primaryKey: pathValue(value, this.keyPath) }))
          .filter(({ indexKey }) => query === undefined || matches(indexKey, query))
          .sort((left, right) => {
            const indexOrder = left.indexKey < right.indexKey ? -1 : left.indexKey > right.indexKey ? 1 : 0;
            return indexOrder || String(left.primaryKey).localeCompare(String(right.primaryKey));
          });
        if (direction === "prev" || direction === "prevunique") entries.reverse();
        const request = { result: null, error: null, onsuccess: null, onerror: null };
        const emit = (index) => queueMicrotask(() => {
          if (this.transaction.aborted) return;
          const entry = entries[index];
          if (!entry) {
            request.result = null;
            request.onsuccess?.({ target: request });
            return;
          }
          request.result = {
            key: entry.indexKey,
            primaryKey: entry.primaryKey,
            value: clone(entry.value),
            continue: () => emit(index + 1),
            delete: () => {
              if (this.transaction.mode !== "readwrite") throw namedError("ReadOnlyError");
              this.definition.records.delete(entry.token);
              return { result: undefined };
            }
          };
          request.onsuccess?.({ target: request });
        });
        queueMicrotask(() => emit(0));
        return request;
      }
    };
  }
}

class FakeDatabase {
  constructor(name, version = 0) {
    this.name = name;
    this.version = version;
    this.stores = new Map();
    this.getAllCalls = [];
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

function seedVersionOne(fake) {
  const database = new FakeDatabase(DATABASE_NAME, 1);
  const batches = database.createObjectStore("batches", { keyPath: "batchId" });
  batches.createIndex("updatedAt", "updatedAt");
  batches.createIndex("projectId", "projectId");
  const items = database.createObjectStore("batchItems", { keyPath: "key" });
  items.createIndex("byBatchId", "batchId");
  items.createIndex("projectId", "projectId");
  items.createIndex("taskId", "taskId");
  const commands = database.createObjectStore("commandJournal", { keyPath: "commandId" });
  commands.createIndex("byBatchId", "batchId");
  commands.createIndex("stage", "stage");
  database.stores.get("batches").records.set(keyToken("batch-existing"), {
    batchId: "batch-existing", projectId: "project-1", taskIds: ["task-1"], updatedAt: 20, status: "created"
  });
  database.stores.get("batchItems").records.set(keyToken("batch-item-key"), {
    key: "batch-item-key", batchId: "batch-existing", projectId: "project-1", itemId: "item-1", taskId: "task-1", ordinal: 1
  });
  database.stores.get("commandJournal").records.set(keyToken("command-existing"), {
    commandId: "command-existing", batchId: "batch-existing", stage: "coreApplied", payload: { kept: true }
  });
  fake.databases.set(DATABASE_NAME, database);
}

async function loadModule() {
  return import(pathToFileURL(modulePath));
}

async function createDb(fake = new FakeIndexedDB()) {
  const { createWorkbenchDb } = await loadModule();
  return { db: createWorkbenchDb({ indexedDB: fake }), fake };
}

function template(revision, name = `模板 ${revision}`) {
  return {
    templateId: "workflow-template-1",
    name,
    revision,
    steps: [{ stepId: "step-1", name: "阶段一", promptTemplate: "做一张图", mode: "pair", repeatCount: 1, maxItems: 20, aspectRatio: "auto", transparentBackground: false }],
    variables: [],
    bindings: [],
    resultRule: null,
    source: {}
  };
}

test("schema v1 to v6 preserves existing batches, items, and journal records", async () => {
  const fake = new FakeIndexedDB();
  seedVersionOne(fake);
  const { db } = await createDb(fake);

  assert.equal((await db.getBatch("batch-existing")).status, "created");
  assert.deepEqual(await db.listBatchItems("batch-existing"), [
    { key: "batch-item-key", batchId: "batch-existing", projectId: "project-1", itemId: "item-1", taskId: "task-1", ordinal: 1 }
  ]);
  assert.deepEqual(await db.getCommand("command-existing"), {
    commandId: "command-existing", batchId: "batch-existing", stage: "coreApplied", payload: { kept: true }
  });
  assert.deepEqual(await db.listBatchMetadata(), [
    { batchId: "batch-existing", projectId: "project-1", taskIds: ["task-1"] }
  ]);
  assert.equal(fake.databases.get(DATABASE_NAME).version, 7);
  assert.ok(fake.databases.get(DATABASE_NAME).objectStoreNames.contains("workflowTemplates"));
  assert.ok(fake.databases.get(DATABASE_NAME).objectStoreNames.contains("transferJournal"));
  await db.close();
});

test("template revision writes are atomic, append-only, and compare the expected current revision", async () => {
  const { db } = await createDb();
  await db.createTemplate(template(1));
  assert.deepEqual(await db.getCurrentTemplate("workflow-template-1"), template(1));

  await db.appendTemplateRevision(template(2), 1);

  assert.deepEqual(await db.getCurrentTemplate("workflow-template-1"), template(2));
  assert.deepEqual(await db.getTemplateRevision("workflow-template-1", 1), template(1));
  assert.deepEqual(await db.listTemplateRevisions("workflow-template-1"), [template(2), template(1)]);
  await assert.rejects(db.appendTemplateRevision(template(2), 1), (error) => error.name === "ConflictError");
  assert.equal(await db.getTemplateRevision("workflow-template-1", 3), undefined);
  await assert.rejects(db.createTemplate(template(1)), (error) => error.name === "ConstraintError");
});

test("lists current template snapshots and collection favorite IDs after reopening the database", async () => {
  const { db, fake } = await createDb();
  const firstTemplate = template(1);
  const latestTemplate = template(2);
  const secondTemplate = { ...template(1, "另一个模板"), templateId: "workflow-template-2" };
  await db.createTemplate(firstTemplate);
  await db.appendTemplateRevision(latestTemplate, 1);
  await db.createTemplate(secondTemplate);

  const firstBlob = new Blob([Uint8Array.from([1, 2])], { type: "image/png" });
  const secondBlob = new Blob([Uint8Array.from([3, 4])], { type: "image/png" });
  const favorite = (id, blob) => ({
    id, assetId: id, name: id, type: "image", mimeType: blob.type, size: blob.size,
    sha256: "d".repeat(64), sourceRefs: [], tags: [], savedAt: 1, updatedAt: 1
  });
  await db.createFavorite(favorite("favorite-one", firstBlob), firstBlob);
  await db.createFavorite(favorite("favorite-two", secondBlob), secondBlob);
  await db.createCollection({ id: "collection-one", name: "集合", tags: [], sortOrder: 0, createdAt: 1, updatedAt: 1 });
  await db.moveFavoritesToCollection(["favorite-two", "favorite-one"], "collection-one");
  await db.close();

  const { db: reopened } = await createDb(fake);
  assert.deepEqual(await reopened.listCurrentTemplates(), [latestTemplate, secondTemplate]);
  assert.deepEqual(await reopened.listCollectionFavorites("collection-one"), ["favorite-one", "favorite-two"]);
  assert.deepEqual(await reopened.listCollectionFavorites("collection-missing"), []);
  await reopened.close();
});

test("workflow runs support CRUD and synchronous callback updates only", async () => {
  const { db } = await createDb();
  const run = { workflowId: "workflow-batch-1", status: "ready", updatedAt: 10, items: [] };
  await db.createRun(run);

  const updated = await db.updateRun(run.workflowId, (current) => ({ ...current, status: "running", updatedAt: 20 }));

  assert.equal(updated.status, "running");
  assert.deepEqual(await db.getRun(run.workflowId), updated);
  assert.deepEqual(await db.listRuns(), [updated]);
  await assert.rejects(db.updateRun(run.workflowId, async (current) => current), /同步/);
  assert.deepEqual(await db.getRun(run.workflowId), updated);
});

test("favorites store metadata separately from their Blob and expose collections, result tags, batches, and blockers", async () => {
  const { db } = await createDb();
  const bytes = new TextEncoder().encode("saved image bytes");
  const blob = new Blob([bytes], { type: "image/png" });
  const favorite = {
    id: "favorite-one", assetId: "favorite-one", name: "收藏图", type: "image", mimeType: blob.type,
    size: blob.size, sha256: "a".repeat(64), sourceRefs: [{ projectId: "project-1", nodeId: "result-1" }],
    tags: ["灵感"], savedAt: 10, updatedAt: 10
  };
  await db.createFavorite(favorite, blob);

  assert.deepEqual(await db.listFavoriteMetadata(), [favorite]);
  assert.deepEqual(await db.findFavoritesByHash(favorite.sha256), [favorite]);
  const saved = await db.loadFavoriteBlob(favorite.id);
  assert.equal(saved.type, "image/png");
  assert.deepEqual(new Uint8Array(await saved.arrayBuffer()), bytes);
  assert.equal(Object.hasOwn((await db.listFavoriteMetadata())[0], "blob"), false);

  const collection = { id: "collection-one", name: "灵感", tags: ["常用"], sortOrder: 1, createdAt: 1, updatedAt: 1 };
  await db.createCollection(collection);
  assert.deepEqual(await db.listCollections(), [collection]);
  await db.updateCollection(collection.id, { tags: ["新品"], updatedAt: 2 });
  await db.moveFavoritesToCollection([favorite.id], collection.id);
  assert.deepEqual(await db.listFavoriteBlockers(favorite.id), [{ kind: "collection", id: collection.id }]);
  assert.deepEqual(await db.deleteFavorite(favorite.id), {
    deleted: false, blockedBy: [{ kind: "collection", id: collection.id }], deletedObjects: []
  });
  await db.removeFavoritesFromCollection([favorite.id], collection.id);
  assert.deepEqual(await db.listFavoriteBlockers(favorite.id), []);
  await db.registerFavoriteUse({ favoriteId: favorite.id, kind: "export", ownerId: "export-one" });
  assert.deepEqual(await db.listFavoriteBlockers(favorite.id), [{ kind: "export", id: "export-one" }]);
  await db.removeFavoriteUse({ favoriteId: favorite.id, kind: "export", ownerId: "export-one" });
  await db.setResultTags("project-1", "result-1", ["人物", "人物", "海报"]);
  assert.deepEqual(await db.listResultTags(), { [JSON.stringify(["project-1", "result-1"])]: ["人物", "海报"] });
  assert.deepEqual(await db.listBatchMetadata(), []);
  await db.close();
});

test("renderer studio client uses only RPC and provides W04/W05 stores without opening IndexedDB", async () => {
  const { createWorkbenchDbClient } = await loadModule();
  const requests = [];
  let indexedDbOpenCalls = 0;
  const client = createWorkbenchDbClient({
    indexedDB: { open() { indexedDbOpenCalls += 1; throw new Error("renderer must not open IndexedDB"); } },
    sendMessage: async (request) => {
      requests.push(request);
      return { accepted: true, result: null };
    }
  });

  assert.deepEqual(Object.keys(client.templateStore).sort(), [
    "appendTemplateRevision", "createTemplate", "getCurrentTemplate", "getTemplateRevision", "listCurrentTemplates", "listTemplateRevisions"
  ]);
  assert.deepEqual(Object.keys(client.workflowStore).sort(), ["createRun", "getRun", "listRuns", "updateRun"]);
  assert.equal(typeof client.collectionStore.listFavoriteMetadata, "function");
  assert.equal(typeof client.collectionStore.listCollectionFavorites, "function");
  assert.equal(typeof client.collectionStore.createFavorite, "function");
  assert.equal(typeof client.collectionStore.loadFavoriteBlob, "function");
  assert.equal(typeof client.loadAsset, "function");
  await client.collectionStore.listFavoriteMetadata();
  assert.deepEqual(requests, [{ type: "WORKBENCH_STUDIO_DB", operation: "listFavoriteMetadata" }]);
  assert.equal(indexedDbOpenCalls, 0);
});

test("collection index pages and selected metadata use the metadata-only studio RPCs", async () => {
  const { createWorkbenchDbClient, handleWorkbenchDbRpcRequest } = await loadModule();
  const requests = [];
  const client = createWorkbenchDbClient({
    sendMessage: async (request) => {
      requests.push(request);
      return handleWorkbenchDbRpcRequest({
        request,
        sender: { trusted: true },
        isTrustedSender: (sender) => sender.trusted,
        getWorkbenchDb: () => ({
          findStaleProjectIndexes: async () => [],
          replaceProjectResultIndex: async () => true,
          listProjectResultIndexPage: async () => ({ items: [], total: 0, offset: 0, limit: 50, nextOffset: null }),
          getProjectResultMetadataByIds: async () => [],
          listFavoriteMetadataPage: async () => ({ items: [], total: 0, offset: 0, limit: 50, nextOffset: null }),
          getFavoriteMetadataByIds: async () => []
        })
      });
    }
  });
  const summary = { id: "project-one", updatedAt: 10 };
  const resultId = "result-one";
  const entry = {
    id: JSON.stringify([summary.id, resultId]), origin: "project-result", type: "image", projectId: summary.id,
    projectName: "项目", resultId, nodeId: resultId, taskId: "task-one", runId: "run-one", deliveryId: "delivery-one",
    assetId: "asset-one", missing: false, date: 10, aspectRatio: "4:3", parameters: null, batchIds: [], tags: []
  };

  assert.deepEqual(await client.collectionStore.findStaleProjectIndexes([summary]), []);
  assert.equal(await client.collectionStore.replaceProjectResultIndex(summary, [entry]), true);
  assert.deepEqual(await client.collectionStore.listProjectResultIndexPage({ type: "image", offset: 0, limit: 50 }, [summary.id]), {
    items: [], total: 0, offset: 0, limit: 50, nextOffset: null
  });
  assert.deepEqual(await client.collectionStore.getProjectResultMetadataByIds([{ projectId: summary.id, resultId }]), []);
  assert.deepEqual(await client.collectionStore.listFavoriteMetadataPage({ type: "image", limit: 50 }), {
    items: [], total: 0, offset: 0, limit: 50, nextOffset: null
  });
  assert.deepEqual(await client.collectionStore.getFavoriteMetadataByIds(["favorite-one"]), []);

  assert.deepEqual(requests, [
    { type: "WORKBENCH_STUDIO_DB", operation: "findStaleProjectIndexes", summaries: [summary] },
    { type: "WORKBENCH_STUDIO_DB", operation: "replaceProjectResultIndex", summary, entries: [entry] },
    { type: "WORKBENCH_STUDIO_DB", operation: "listProjectResultIndexPage", filters: { type: "image", offset: 0, limit: 50 }, projectIds: [summary.id] },
    { type: "WORKBENCH_STUDIO_DB", operation: "getProjectResultMetadataByIds", references: [{ projectId: summary.id, resultId }] },
    { type: "WORKBENCH_STUDIO_DB", operation: "listFavoriteMetadataPage", filters: { type: "image", limit: 50 } },
    { type: "WORKBENCH_STUDIO_DB", operation: "getFavoriteMetadataByIds", ids: ["favorite-one"] }
  ]);
});

test("refinement job page uses a narrow RPC payload and validates filters before database access", async () => {
  const { createWorkbenchDbClient, handleWorkbenchDbRpcRequest } = await loadModule();
  const requests = [];
  let dbOpens = 0;
  const expected = { items: [{ jobId: "job-one", status: "paused", updatedAt: 10 }], total: 1, offset: 0, limit: 10, nextOffset: null };
  const client = createWorkbenchDbClient({
    sendMessage: async (request) => {
      requests.push(request);
      return handleWorkbenchDbRpcRequest({
        request,
        sender: { trusted: true },
        isTrustedSender: (sender) => sender.trusted,
        getWorkbenchDb() {
          dbOpens += 1;
          return {
            async listRefinementJobsPage(filters) {
              assert.deepEqual(filters, { status: "paused", projectId: "project-one", offset: 0, limit: 10 });
              return expected;
            }
          };
        }
      });
    }
  });

  assert.deepEqual(await client.refinementStore.listRefinementJobsPage({
    status: "paused", projectId: "project-one", offset: 0, limit: 10
  }), expected);
  assert.throws(() => client.refinementStore.listRefinementJobsPage({ limit: 501 }), /分页数量/);
  const invalidRpc = await handleWorkbenchDbRpcRequest({
    request: { type: "WORKBENCH_STUDIO_DB", operation: "listRefinementJobsPage", filters: { limit: 501 } },
    sender: { trusted: true },
    isTrustedSender: (sender) => sender.trusted,
    getWorkbenchDb() { dbOpens += 1; return {}; }
  });

  assert.equal(invalidRpc.accepted, false);
  assert.deepEqual(requests, [{
    type: "WORKBENCH_STUDIO_DB", operation: "listRefinementJobsPage",
    filters: { status: "paused", projectId: "project-one", offset: 0, limit: 10 }
  }]);
  assert.equal(dbOpens, 1);
});

test("studio RPC allowlist and argument validation reject untrusted, extra, and malformed requests before DB access", async () => {
  const { handleWorkbenchDbRpcRequest } = await loadModule();
  let opens = 0;
  const dispatch = (request, trusted = true) => handleWorkbenchDbRpcRequest({
    request,
    sender: { trusted },
    isTrustedSender: (sender) => sender.trusted,
    getWorkbenchDb() {
      opens += 1;
      return { listCollections: async () => [] };
    }
  });

  assert.deepEqual(await dispatch({ type: "WORKBENCH_STUDIO_DB", operation: "listCollections" }), { accepted: true, result: [] });
  assert.equal((await dispatch({ type: "WORKBENCH_STUDIO_DB", operation: "deleteDatabase" })).accepted, false);
  assert.equal((await dispatch({ type: "WORKBENCH_STUDIO_DB", operation: "listCollections", path: "batches" })).accepted, false);
  assert.equal((await dispatch({ type: "WORKBENCH_STUDIO_DB", operation: "getFavorite", favoriteId: "../secret" })).accepted, false);
  assert.equal((await dispatch({ type: "WORKBENCH_STUDIO_DB", operation: "listCollections" }, false)).accepted, false);
  assert.equal((await dispatch({
    type: "WORKBENCH_STUDIO_DB", operation: "createTemplate",
    template: { templateId: "workflow-template-1", name: "不完整模板", revision: 1 }
  })).accepted, false);
  assert.equal(opens, 1);
});

test("current template and collection favorite list RPCs validate narrow parameters", async () => {
  const { createWorkbenchDbClient, handleWorkbenchDbRpcRequest } = await loadModule();
  const requests = [];
  let dbOpens = 0;
  const values = {
    listCurrentTemplates: [template(2)],
    listCollectionFavorites: ["favorite-one"]
  };
  const sendMessage = async (request) => {
    requests.push(request);
    return handleWorkbenchDbRpcRequest({
      request,
      sender: { trusted: true },
      isTrustedSender: (sender) => sender.trusted,
      getWorkbenchDb() {
        dbOpens += 1;
        return {
          async listCurrentTemplates() { return values.listCurrentTemplates; },
          async listCollectionFavorites(collectionId) {
            assert.equal(collectionId, "collection-one");
            return values.listCollectionFavorites;
          }
        };
      }
    });
  };
  const client = createWorkbenchDbClient({ sendMessage });

  assert.deepEqual(await client.templateStore.listCurrentTemplates(), values.listCurrentTemplates);
  assert.deepEqual(await client.collectionStore.listCollectionFavorites("collection-one"), values.listCollectionFavorites);
  assert.throws(() => client.collectionStore.listCollectionFavorites("../outside"), /编号/);
  const extraField = await handleWorkbenchDbRpcRequest({
    request: { type: "WORKBENCH_STUDIO_DB", operation: "listCollectionFavorites", collectionId: "collection-one", path: "savedFavorites" },
    sender: { trusted: true },
    isTrustedSender: (sender) => sender.trusted,
    getWorkbenchDb() { dbOpens += 1; return {}; }
  });
  const extraTemplateField = await handleWorkbenchDbRpcRequest({
    request: { type: "WORKBENCH_STUDIO_DB", operation: "listCurrentTemplates", templateId: "workflow-template-1" },
    sender: { trusted: true },
    isTrustedSender: (sender) => sender.trusted,
    getWorkbenchDb() { dbOpens += 1; return {}; }
  });

  assert.equal(extraField.accepted, false);
  assert.equal(extraTemplateField.accepted, false);
  assert.deepEqual(requests, [
    { type: "WORKBENCH_STUDIO_DB", operation: "listCurrentTemplates" },
    { type: "WORKBENCH_STUDIO_DB", operation: "listCollectionFavorites", collectionId: "collection-one" }
  ]);
  assert.equal(dbOpens, 2);
});

test("asset read RPC returns bounded byte chunks only for a trusted asset ID and client restores a Blob", async () => {
  const { createWorkbenchDbClient, handleWorkbenchAssetReadRequest, MAX_ASSET_RPC_BYTES } = await loadModule();
  const bytes = Uint8Array.from([1, 2, 3, 4, 5]);
  const blob = new Blob([bytes], { type: "image/png" });
  const read = (request, trusted = true, source = blob) => handleWorkbenchAssetReadRequest({
    request,
    sender: { trusted },
    isTrustedSender: (sender) => sender.trusted,
    readAsset: async (assetId) => assetId === "asset-one" ? source : undefined
  });

  const chunk = await read({ type: "WORKBENCH_ASSET_READ", assetId: "asset-one", offset: 0 });
  assert.deepEqual(chunk, {
    accepted: true, result: { assetId: "asset-one", offset: 0, totalBytes: 5, mimeType: "image/png", bytes: [...bytes] }
  });
  assert.equal((await read({ type: "WORKBENCH_ASSET_READ", assetId: "../secret", offset: 0 })).accepted, false);
  assert.equal((await read({ type: "WORKBENCH_ASSET_READ", assetId: "asset-one", offset: 0, path: "batches" })).accepted, false);
  assert.equal((await read({ type: "WORKBENCH_ASSET_READ", assetId: "asset-one", offset: 0 }, false)).accepted, false);
  const oversized = { size: MAX_ASSET_RPC_BYTES + 1, type: "image/png", slice() { throw new Error("must not slice oversized asset"); } };
  assert.equal((await read({ type: "WORKBENCH_ASSET_READ", assetId: "asset-one", offset: 0 }, true, oversized)).accepted, false);

  const client = createWorkbenchDbClient({
    sendMessage: async (request) => read(request)
  });
  const restored = await client.loadAsset("asset-one");
  assert.equal(restored.type, "image/png");
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), bytes);
});

test("favorite Blob RPC round-trips binary data through bounded chunks", async () => {
  const {
    createWorkbenchDbClient,
    handleWorkbenchFavoriteBlobAbortRequest,
    handleWorkbenchFavoriteBlobReadRequest,
    handleWorkbenchFavoriteBlobWriteRequest,
    MAX_FAVORITE_BLOB_RPC_CHUNK_BYTES
  } = await loadModule();
  const { db } = await createDb();
  const transfers = new Map();
  const requests = [];
  const bytes = Uint8Array.from({ length: MAX_FAVORITE_BLOB_RPC_CHUNK_BYTES + 19 }, (_, index) => (index * 73) % 256);
  const blob = new Blob([bytes], { type: "image/webp" });
  const favorite = {
    id: "favorite-rpc-one", assetId: "favorite-rpc-one", name: "二进制收藏", type: "image", mimeType: blob.type,
    size: blob.size, sha256: "b".repeat(64), sourceRefs: [], tags: [], savedAt: 10, updatedAt: 10
  };
  const client = createWorkbenchDbClient({
    sendMessage: async (request) => {
      requests.push(request);
      const common = {
        request,
        sender: { trusted: true },
        isTrustedSender: (sender) => sender.trusted
      };
      if (request.type === "WORKBENCH_FAVORITE_BLOB_WRITE") {
        return handleWorkbenchFavoriteBlobWriteRequest({
          ...common,
          getWorkbenchDb: () => db,
          transfers
        });
      }
      if (request.type === "WORKBENCH_FAVORITE_BLOB_READ") {
        return handleWorkbenchFavoriteBlobReadRequest({ ...common, getWorkbenchDb: () => db });
      }
      if (request.type === "WORKBENCH_FAVORITE_BLOB_ABORT") {
        return handleWorkbenchFavoriteBlobAbortRequest({ ...common, transfers });
      }
      throw new Error(`unexpected message ${request.type}`);
    }
  });

  const saved = await client.collectionStore.createFavorite(favorite, blob);
  const restored = await client.collectionStore.loadFavoriteBlob(favorite.id);

  assert.equal(saved.id, favorite.id);
  assert.equal(restored.type, blob.type);
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), bytes);
  const writes = requests.filter((request) => request.type === "WORKBENCH_FAVORITE_BLOB_WRITE");
  assert.equal(writes.length, 2);
  assert.equal(writes[0].bytes.length, MAX_FAVORITE_BLOB_RPC_CHUNK_BYTES);
  assert.equal(writes[1].bytes.length, 19);
  assert.deepEqual(writes.map(({ offset }) => offset), [0, MAX_FAVORITE_BLOB_RPC_CHUNK_BYTES]);
  assert.ok(writes.every((request) => Array.isArray(request.bytes) && !Object.hasOwn(request, "blob")));
  await db.close();
});

test("favorite Blob RPC rejects oversized transfers before reading or writing data", async () => {
  const {
    handleWorkbenchFavoriteBlobReadRequest,
    handleWorkbenchFavoriteBlobWriteRequest,
    MAX_FAVORITE_BLOB_RPC_BYTES
  } = await loadModule();
  let dbCalls = 0;
  let readCalls = 0;
  let sliceCalls = 0;
  const getWorkbenchDb = () => {
    dbCalls += 1;
    return {
      async createFavorite() {},
      async loadFavoriteBlob() {
        readCalls += 1;
        return { size: MAX_FAVORITE_BLOB_RPC_BYTES + 1, type: "image/png", slice() { sliceCalls += 1; throw new Error("must not slice oversized blob"); } };
      }
    };
  };
  const base = {
    sender: { trusted: true },
    isTrustedSender: (sender) => sender.trusted,
    getWorkbenchDb,
    transfers: new Map()
  };
  const write = await handleWorkbenchFavoriteBlobWriteRequest({
    ...base,
    request: {
      type: "WORKBENCH_FAVORITE_BLOB_WRITE", transferId: "favorite-upload-one", favoriteId: "favorite-rpc-one",
      offset: 0, totalBytes: MAX_FAVORITE_BLOB_RPC_BYTES + 1, mimeType: "image/png",
      record: { id: "favorite-rpc-one", size: MAX_FAVORITE_BLOB_RPC_BYTES + 1, mimeType: "image/png" }, bytes: [0]
    }
  });
  const read = await handleWorkbenchFavoriteBlobReadRequest({
    ...base,
    request: { type: "WORKBENCH_FAVORITE_BLOB_READ", favoriteId: "favorite-rpc-one", offset: 0 }
  });

  assert.equal(write.accepted, false);
  assert.equal(read.accepted, false);
  assert.equal(dbCalls, 1, "read needs to inspect the stored Blob metadata");
  assert.equal(readCalls, 1);
  assert.equal(sliceCalls, 0, "oversized bytes must not be read");
});

test("favorite Blob RPC rejects malformed chunks and malformed read responses", async () => {
  const {
    createWorkbenchDbClient,
    handleWorkbenchFavoriteBlobAbortRequest,
    handleWorkbenchFavoriteBlobReadRequest,
    handleWorkbenchFavoriteBlobWriteRequest,
    MAX_FAVORITE_BLOB_RPC_CHUNK_BYTES
  } = await loadModule();
  let dbCalls = 0;
  const transferArgs = {
    sender: { trusted: true },
    isTrustedSender: (sender) => sender.trusted,
    getWorkbenchDb() {
      dbCalls += 1;
      return { async createFavorite() {} };
    },
    transfers: new Map()
  };
  const malformedWrite = await handleWorkbenchFavoriteBlobWriteRequest({
    ...transferArgs,
    request: {
      type: "WORKBENCH_FAVORITE_BLOB_WRITE", transferId: "favorite-upload-one", favoriteId: "favorite-rpc-one",
      offset: 0, totalBytes: 2, mimeType: "image/png",
      record: { id: "favorite-rpc-one", size: 2, mimeType: "image/png" }, bytes: [1]
    }
  });
  const outOfOrderWrite = await handleWorkbenchFavoriteBlobWriteRequest({
    ...transferArgs,
    request: {
      type: "WORKBENCH_FAVORITE_BLOB_WRITE", transferId: "favorite-upload-two", favoriteId: "favorite-rpc-one",
      offset: MAX_FAVORITE_BLOB_RPC_CHUNK_BYTES, totalBytes: MAX_FAVORITE_BLOB_RPC_CHUNK_BYTES + 1,
      mimeType: "image/png", bytes: [1]
    }
  });
  const untrustedWrite = await handleWorkbenchFavoriteBlobWriteRequest({
    ...transferArgs,
    sender: { trusted: false },
    request: { type: "WORKBENCH_FAVORITE_BLOB_WRITE", transferId: "favorite-upload-three", path: "savedFavoriteBlobs" }
  });
  const validPartialWrite = await handleWorkbenchFavoriteBlobWriteRequest({
    ...transferArgs,
    request: {
      type: "WORKBENCH_FAVORITE_BLOB_WRITE", transferId: "favorite-upload-four", favoriteId: "favorite-rpc-one",
      offset: 0, totalBytes: MAX_FAVORITE_BLOB_RPC_CHUNK_BYTES + 1, mimeType: "image/png",
      record: {
        id: "favorite-rpc-one", assetId: "favorite-rpc-one", name: "测试", type: "image", mimeType: "image/png",
        size: MAX_FAVORITE_BLOB_RPC_CHUNK_BYTES + 1, sha256: "c".repeat(64), sourceRefs: [], tags: [], savedAt: 1, updatedAt: 1
      },
      bytes: Array(MAX_FAVORITE_BLOB_RPC_CHUNK_BYTES).fill(1)
    }
  });
  const abort = await handleWorkbenchFavoriteBlobAbortRequest({
    request: { type: "WORKBENCH_FAVORITE_BLOB_ABORT", transferId: "favorite-upload-four", favoriteId: "favorite-rpc-one" },
    sender: { trusted: true },
    isTrustedSender: (sender) => sender.trusted,
    transfers: transferArgs.transfers
  });
  const deniedRead = await handleWorkbenchFavoriteBlobReadRequest({
    request: { type: "WORKBENCH_FAVORITE_BLOB_READ", favoriteId: "favorite-rpc-one", offset: 0 },
    sender: { trusted: false },
    isTrustedSender: (sender) => sender.trusted,
    getWorkbenchDb() { dbCalls += 1; return {}; }
  });
  const client = createWorkbenchDbClient({
    sendMessage: async () => ({
      accepted: true,
      result: {
        favoriteId: "favorite-rpc-one", offset: 0, totalBytes: 2, mimeType: "image/png", bytes: [256, 1]
      }
    })
  });

  assert.equal(malformedWrite.accepted, false);
  assert.equal(outOfOrderWrite.accepted, false);
  assert.equal(untrustedWrite.accepted, false);
  assert.equal(validPartialWrite.accepted, true);
  assert.deepEqual(abort, { accepted: true, result: { aborted: true } });
  assert.equal(transferArgs.transfers.size, 0);
  assert.equal(deniedRead.accepted, false);
  assert.equal(dbCalls, 0);
  await assert.rejects(client.collectionStore.loadFavoriteBlob("favorite-rpc-one"), /分块/);
});

test("task-run query confirms only the exact run and never submits or reorders work", async () => {
  const { createWorkbenchDbClient, handleWorkbenchTaskRunQuery } = await loadModule();
  let queries = 0;
  const queryTaskRun = async (projectId, taskId, runId) => {
    queries += 1;
    assert.deepEqual([projectId, taskId, runId], ["project-one", "task-one", "run-one"]);
    return { status: "running" };
  };
  const request = { type: "WORKBENCH_TASK_RUN_QUERY", projectId: "project-one", taskId: "task-one", runId: "run-one" };

  assert.deepEqual(await handleWorkbenchTaskRunQuery({
    request,
    sender: { trusted: true },
    isTrustedSender: (sender) => sender.trusted,
    queryTaskRun
  }), { accepted: true, result: { status: "running" } });
  assert.equal((await handleWorkbenchTaskRunQuery({
    request: { ...request, taskId: "task-two" },
    sender: { trusted: false },
    isTrustedSender: (sender) => sender.trusted,
    queryTaskRun
  })).accepted, false);
  assert.equal((await handleWorkbenchTaskRunQuery({
    request: { ...request, queue: ["run-one"] },
    sender: { trusted: true },
    isTrustedSender: (sender) => sender.trusted,
    queryTaskRun
  })).accepted, false);
  assert.equal(queries, 1);

  const sent = [];
  const client = createWorkbenchDbClient({
    sendMessage: async (message) => {
      sent.push(message);
      return { accepted: true, result: { status: "unknown" } };
    }
  });
  assert.deepEqual(await client.recoverTaskSubmission({
    workflowId: "workflow-one", projectId: "project-one", itemId: "item-one", taskId: "task-one", runId: "run-one", operationKey: "ignored"
  }), { status: "unknown" });
  assert.deepEqual(sent, [request]);
  await assert.rejects(client.queryTaskRun({ projectId: "project-one", taskId: "task-one", runId: "../other" }), /编号/);
  assert.equal(sent.length, 1);
});

test("background registers trusted studio DB and core asset read RPC routes", () => {
  const background = fs.readFileSync(backgroundPath, "utf8");
  assert.match(background, /handleWorkbenchDbRpcRequest/);
  assert.match(background, /handleWorkbenchAssetReadRequest/);
  assert.match(background, /isTrustedWorkbenchDbReader/);
  assert.match(background, /WORKBENCH_STUDIO_DB/);
  assert.match(background, /WORKBENCH_ASSET_READ/);
  assert.match(background, /readAsset:\s*\(assetId\)\s*=>\s*projectRepository\.loadAsset\(assetId\)/);
  assert.match(background, /handleWorkbenchFavoriteBlobWriteRequest/);
  assert.match(background, /handleWorkbenchFavoriteBlobReadRequest/);
  assert.match(background, /handleWorkbenchFavoriteBlobAbortRequest/);
  assert.match(background, /WORKBENCH_FAVORITE_BLOB_WRITE/);
  assert.match(background, /WORKBENCH_FAVORITE_BLOB_READ/);
  assert.match(background, /WORKBENCH_FAVORITE_BLOB_ABORT/);
  assert.match(background, /WORKBENCH_TASK_RUN_QUERY/);
  assert.match(background, /pendingScopes\.get\(key\)[\s\S]*scope\?\.runId === runId/);
});

test("thumbnail cache persists through its narrow API, refreshes LRU use, and prunes only thumbnails", async () => {
  const { db, fake } = await createDb();
  const favoriteBlob = new Blob(["favorite-original"], { type: "image/png" });
  const favorite = {
    id: "favorite-thumb", assetId: "asset-thumb", name: "原始收藏", type: "image", mimeType: favoriteBlob.type,
    size: favoriteBlob.size, sha256: "d".repeat(64), sourceRefs: [], tags: [], savedAt: 1, updatedAt: 1
  };
  await db.createFavorite(favorite, favoriteBlob);

  const firstBlob = new Blob(["first"], { type: "image/webp" });
  const secondBlob = new Blob(["other"], { type: "image/webp" });
  const first = {
    cacheKey: "a".repeat(64) + ":256:thumb-v1", sha256: "a".repeat(64), size: 256,
    version: "thumb-v1", mimeType: firstBlob.type, blobSize: firstBlob.size, lastUsedAt: 1
  };
  const second = {
    cacheKey: "b".repeat(64) + ":256:thumb-v1", sha256: "b".repeat(64), size: 256,
    version: "thumb-v1", mimeType: secondBlob.type, blobSize: secondBlob.size, lastUsedAt: 2
  };
  await db.saveThumbnailCache(first, firstBlob);
  await db.saveThumbnailCache(second, secondBlob);

  const hit = await db.getThumbnailCache(first.cacheKey);
  fake.databases.get(DATABASE_NAME).getAllCalls.length = 0;
  const prune = await db.pruneThumbnailCache(firstBlob.size);

  assert.equal(fake.databases.get(DATABASE_NAME).getAllCalls.includes("thumbnailCache"), false);
  assert.equal(hit.blob.type, "image/webp");
  assert.equal(hit.lastUsedAt >= Date.now() - 1000, true);
  assert.deepEqual(prune, { deletedCount: 1, deletedBytes: secondBlob.size, totalBytes: firstBlob.size });
  assert.equal(await db.getThumbnailCache(second.cacheKey), undefined);
  assert.equal((await db.loadFavoriteBlob(favorite.id)).size, favoriteBlob.size);
  await db.close();

  const { db: reopened } = await createDb(fake);
  const persisted = await reopened.getThumbnailCache(first.cacheKey);
  assert.deepEqual(new Uint8Array(await persisted.blob.arrayBuffer()), new Uint8Array(await firstBlob.arrayBuffer()));
  assert.deepEqual(await reopened.loadFavoriteBlob(favorite.id).then((blob) => blob.arrayBuffer()), await favoriteBlob.arrayBuffer());
  await reopened.close();
});

test("thumbnail cache client transports bounded bytes through the trusted studio DB API", async () => {
  const { createWorkbenchDbClient, handleWorkbenchDbRpcRequest } = await loadModule();
  const requests = [];
  const blob = new Blob(["thumbnail-rpc"], { type: "image/webp" });
  const record = {
    cacheKey: "c".repeat(64) + ":256:thumb-v1", sha256: "c".repeat(64), size: 256,
    version: "thumb-v1", mimeType: blob.type, blobSize: blob.size, lastUsedAt: 10
  };
  const client = createWorkbenchDbClient({
    sendMessage: async (request) => {
      requests.push(request);
      const response = await handleWorkbenchDbRpcRequest({
        request,
        sender: { trusted: true },
        isTrustedSender: (sender) => sender.trusted,
        getWorkbenchDb: () => ({
          saveThumbnailCache: async (savedRecord, savedBlob) => ({ ...savedRecord, blobSize: savedBlob.size }),
          getThumbnailCache: async () => ({ ...record, blob }),
          pruneThumbnailCache: async (maxBytes) => ({ deletedCount: 0, deletedBytes: 0, totalBytes: maxBytes })
        })
      });
      return response;
    }
  });

  await client.thumbnailStore.saveThumbnailCache(record, blob);
  const restored = await client.thumbnailStore.getThumbnailCache(record.cacheKey);
  await client.thumbnailStore.pruneThumbnailCache(1000);

  assert.deepEqual(new Uint8Array(await restored.blob.arrayBuffer()), new Uint8Array(await blob.arrayBuffer()));
  assert.deepEqual(requests.map(({ operation }) => operation), ["saveThumbnailCache", "getThumbnailCache", "pruneThumbnailCache"]);
  assert.equal(requests[0].record.blob, undefined);
  assert.deepEqual(requests[0].bytes, [...new Uint8Array(await blob.arrayBuffer())]);
  assert.equal(requests[2].maxBytes, 1000);
});
