"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const modulePath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "storage", "workbenchDb.mjs");
const backgroundPath = path.join(__dirname, "..", "renderer", "canvas", "background.js");
const bootstrapPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "bootstrap.mjs");
const taskQueryPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "services", "taskQueryService.mjs");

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
    this.completed = false;
    this.snapshot = mode === "readwrite"
      ? new Map([...this.storeNames].map((name) => [name, new Map([...database.stores.get(name).records].map(([key, value]) => [key, clone(value)]))]))
      : null;
    this.database.pendingTransactions.add(this);
    if (!this.database.holdTransactions) setImmediate(() => this.complete());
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
    this.database.pendingTransactions.delete(this);
    if (this.snapshot) {
      for (const [name, records] of this.snapshot) this.database.stores.get(name).records = records;
    }
    setImmediate(() => this.onabort?.({ target: this }));
  }

  complete() {
    if (this.aborted || this.completed) return;
    this.completed = true;
    this.database.pendingTransactions.delete(this);
    this.oncomplete?.({ target: this });
  }
}

class FakeObjectStore {
  constructor(transaction, definition) {
    this.transaction = transaction;
    this.definition = definition;
    this.keyPath = definition.keyPath;
    this.indexNames = { contains: (name) => definition.indexes.has(name) };
  }

  add(value) {
    if (this.transaction.mode !== "readwrite") throw namedError("ReadOnlyError");
    return this.transaction.request(() => {
      const key = value?.[this.keyPath];
      if (key === undefined || key === null) throw namedError("DataError");
      if (this.definition.records.has(key)) throw namedError("ConstraintError");
      this.definition.records.set(key, clone(value));
    });
  }

  get(key) {
    return this.transaction.request(() => clone(this.definition.records.get(key)));
  }

  getAll() {
    const name = this.definition.name;
    this.transaction.database.getAllCounts.set(name, (this.transaction.database.getAllCounts.get(name) || 0) + 1);
    return this.transaction.request(() => [...this.definition.records.values()].map(clone));
  }

  openCursor() {
    return createFakeCursorRequest(this.transaction, this.definition, [...this.definition.records.entries()]);
  }

  put(value) {
    if (this.transaction.mode !== "readwrite") throw namedError("ReadOnlyError");
    return this.transaction.request(() => {
      const key = value?.[this.keyPath];
      if (key === undefined || key === null) throw namedError("DataError");
      this.definition.records.set(key, clone(value));
    });
  }

  index(name) {
    const definition = this.definition.indexes.get(name);
    if (!definition) throw namedError("NotFoundError");
    return {
      openCursor: (query, direction = "next") => {
        const expected = query == null ? undefined
          : query && typeof query === "object" && Object.hasOwn(query, "only") ? query.only : query;
        const entries = [...this.definition.records.entries()]
          .filter(([, record]) => record[definition.keyPath] !== undefined
            && (expected === undefined || record[definition.keyPath] === expected))
          .sort(([leftKey, left], [rightKey, right]) => {
            const leftIndex = left[definition.keyPath];
            const rightIndex = right[definition.keyPath];
            const byIndex = leftIndex < rightIndex ? -1 : leftIndex > rightIndex ? 1 : 0;
            return byIndex || String(leftKey).localeCompare(String(rightKey));
          });
        if (direction === "prev" || direction === "prevunique") entries.reverse();
        return createFakeIndexCursorRequest(this.transaction, this.definition, definition.keyPath, entries);
      },
      getAll: (value) => this.transaction.request(() => [...this.definition.records.values()]
        .filter((record) => record[definition.keyPath] === value)
        .map(clone))
    };
  }
}

function createFakeCursorRequest(transaction, definition, entries) {
  const request = { result: null, error: null, onsuccess: null, onerror: null };
  let position = 0;
  const emit = () => queueMicrotask(() => {
    if (transaction.aborted) return;
    transaction.database.cursorVisits += 1;
    if (position >= entries.length) {
      request.result = null;
      request.onsuccess?.({ target: request });
      return;
    }
    const [primaryKey, value] = entries[position];
    request.result = {
      key: primaryKey,
      primaryKey,
      value: clone(value),
      continue() { position += 1; emit(); },
      delete() { definition.records.delete(primaryKey); }
    };
    request.onsuccess?.({ target: request });
  });
  emit();
  return request;
}

function createFakeIndexCursorRequest(transaction, definition, indexKeyPath, entries) {
  const request = { result: null, error: null, onsuccess: null, onerror: null };
  let position = 0;
  const emit = () => queueMicrotask(() => {
    if (transaction.aborted) return;
    transaction.database.cursorVisits += 1;
    if (position >= entries.length) {
      request.result = null;
      request.onsuccess?.({ target: request });
      return;
    }
    const [primaryKey, value] = entries[position];
    request.result = {
      key: value[indexKeyPath],
      delete() {
        if (transaction.mode !== "readwrite") throw namedError("ReadOnlyError");
        definition.records.delete(primaryKey);
      },
      primaryKey,
      value: clone(value),
      continue() { position += 1; emit(); }
    };
    request.onsuccess?.({ target: request });
  });
  emit();
  return request;
}

class FakeUpgradeTransaction {
  constructor(database) {
    this.database = database;
  }

  objectStore(name) {
    const definition = this.database.stores.get(name);
    return {
      indexNames: { contains: (indexName) => definition.indexes.has(indexName) },
      createIndex(indexName, keyPath, options = {}) {
        definition.indexes.set(indexName, { keyPath, unique: options.unique === true });
      },
      openCursor() {
        const request = { result: null, error: null, onsuccess: null, onerror: null };
        const entries = [...definition.records.entries()];
        let position = 0;
        const emit = () => queueMicrotask(() => {
          if (position >= entries.length) {
            request.result = null;
            request.onsuccess?.({ target: request });
            return;
          }
          const [primaryKey, value] = entries[position];
          request.result = {
            primaryKey,
            value: clone(value),
            update(next) { definition.records.set(primaryKey, clone(next)); },
            continue() { position += 1; emit(); }
          };
          request.onsuccess?.({ target: request });
        });
        emit();
        return request;
      }
    };
  }
}

class FakeDatabase {
  constructor(name, version) {
    this.name = name;
    this.version = version;
    this.stores = new Map();
    this.closed = false;
    this.closeCalls = 0;
    this.holdTransactions = false;
    this.pendingTransactions = new Set();
    this.cursorVisits = 0;
    this.getAllCounts = new Map();
    this.objectStoreNames = { contains: (storeName) => this.stores.has(storeName) };
  }

  createObjectStore(name, { keyPath }) {
    const definition = { name, keyPath, indexes: new Map(), records: new Map() };
    this.stores.set(name, definition);
    return {
      indexNames: { contains: (indexName) => definition.indexes.has(indexName) },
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
    this.closeCalls += 1;
  }
}

class FakeIndexedDB {
  constructor() {
    this.databases = new Map();
    this.blockNextOpen = false;
    this.blockedOldVersion = 3;
    this.lastOpenRequest = null;
    this.keyRange = { only: (key) => ({ only: key }) };
  }

  open(name, version) {
    const request = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
    this.lastOpenRequest = request;
    if (this.blockNextOpen) {
      this.blockNextOpen = false;
      queueMicrotask(() => request.onblocked?.({ target: request, oldVersion: this.blockedOldVersion, newVersion: version }));
      return request;
    }
    queueMicrotask(() => {
      try {
        let database = this.databases.get(name);
        if (!database) {
          database = new FakeDatabase(name, 0);
          this.databases.set(name, database);
        }
        if (database.version < version) {
          const oldVersion = database.version;
          database.version = version;
          request.result = database;
          request.transaction = new FakeUpgradeTransaction(database);
          request.onupgradeneeded?.({ target: request, oldVersion, newVersion: version });
        }
        request.result = database;
        setImmediate(() => request.onsuccess?.({ target: request }));
      } catch (error) {
        request.error = error;
        request.onerror?.({ target: request });
      }
    });
    return request;
  }
}

async function createDb(fake = new FakeIndexedDB(), options = {}) {
  assert.equal(fs.existsSync(modulePath), true, "workbench database module must exist");
  const { createWorkbenchDb } = await import(pathToFileURL(modulePath));
  return { db: createWorkbenchDb({ indexedDB: fake, idbKeyRange: fake.keyRange, ...options }), fake };
}

function batch(batchId, updatedAt, projectId = "project-1") {
  return { batchId, projectId, updatedAt, status: "prepared" };
}

function item(batchId, itemId, ordinal, projectId = "project-1") {
  return {
    key: JSON.stringify([batchId, itemId]),
    batchId,
    itemId,
    projectId,
    taskId: `task-${itemId}`,
    ordinal,
    status: "queued"
  };
}

function command(commandId, batchId, stage = "prepared") {
  return { commandId, batchId, stage, createdAt: 10 };
}

function projectResultEntry(projectId, resultId, ordinal, type = "image") {
  return {
    id: JSON.stringify([projectId, resultId]), origin: "project-result", type, projectId,
    projectName: `项目 ${projectId}`, resultId, nodeId: resultId, taskId: "task-one", runId: "run-one",
    deliveryId: null, assetId: type === "image" ? `asset-${resultId}` : null, missing: false,
    date: ordinal, aspectRatio: "4:3", parameters: null, batchIds: [], tags: [], ordinal
  };
}

test("workbench database opens schema v7 with creative asset blob and recipe lookup indexes", async () => {
  const { db, fake } = await createDb();

  assert.deepEqual(await db.listBatches(), []);
  const database = fake.databases.get("huajing-workbench");
  assert.equal(database.version, 8);
  const stores = [...database.stores].map(([name, store]) => [name, store.keyPath, [...store.indexes].map(([indexName, index]) => [indexName, index.keyPath])]);
  assert.deepEqual(stores.filter(([name]) => ["batches", "batchItems", "commandJournal"].includes(name)), [
    ["batches", "batchId", [["updatedAt", "updatedAt"], ["projectId", "projectId"]]],
    ["batchItems", "key", [["byBatchId", "batchId"], ["projectId", "projectId"], ["taskId", "taskId"]]],
    ["commandJournal", "commandId", [["byBatchId", "batchId"], ["stage", "stage"]]]
  ]);
  assert.ok(["workflowTemplates", "workflowTemplateRevisions", "workflowRuns", "savedFavorites", "savedFavoriteBlobs", "collections", "collectionFavorites", "resultTags", "favoriteUses"].every((name) => stores.some(([storeName]) => storeName === name)));
  assert.deepEqual(stores.find(([name]) => name === "transferJournal"), ["transferJournal", "transferId", [["status", "status"], ["updatedAt", "updatedAt"]]]);
  assert.deepEqual(stores.find(([name]) => name === "refinementJobs"), ["refinementJobs", "jobId", [["updatedAt", "updatedAt"]]]);
  assert.deepEqual(stores.filter(([name]) => [
    "creativeProjects", "creativeVersions", "creativeAssets", "creativeAssetBlobs", "flowDefinitions",
    "creativeRuns", "creativeOperations", "reviewDecisions", "deliverySets"
  ].includes(name)).map(([name, keyPath, indexes]) => [name, keyPath, indexes]), [
    ["creativeProjects", "id", []],
    ["creativeVersions", "id", []],
    ["creativeAssets", "id", [["blobId", "blobId"]]],
    ["creativeAssetBlobs", "blobId", [["sha256", "sha256"]]],
    ["flowDefinitions", "id", []],
    ["creativeRuns", "id", []],
    ["creativeOperations", "id", []],
    ["reviewDecisions", "id", []],
    ["deliverySets", "id", []]
  ]);

  await db.close();
  assert.equal(database.closed, true);
});

test("schema v5 to v6 adds creative stores without reading or rewriting existing media", async () => {
  const fake = new FakeIndexedDB();
  const database = new FakeDatabase("huajing-workbench", 5);
  database.createObjectStore("savedFavoriteBlobs", { keyPath: "id" });
  database.createObjectStore("refinementAssets", { keyPath: "assetId" });
  const favoriteBlob = { id: "favorite-existing", blob: new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" }) };
  const refinementBlob = { assetId: "refinement-existing", blob: new Blob([Uint8Array.from([4, 5, 6])], { type: "image/png" }) };
  database.stores.get("savedFavoriteBlobs").records.set(favoriteBlob.id, favoriteBlob);
  database.stores.get("refinementAssets").records.set(refinementBlob.assetId, refinementBlob);
  fake.databases.set("huajing-workbench", database);

  const { db } = await createDb(fake);

  assert.equal(database.version, 8);
  assert.deepEqual(database.stores.get("savedFavoriteBlobs").records.get(favoriteBlob.id), favoriteBlob);
  assert.deepEqual(database.stores.get("refinementAssets").records.get(refinementBlob.assetId), refinementBlob);
  assert.equal(database.getAllCounts.size, 0);
  await db.close();
});

test("v4 refinement job migration adds the timestamp index and backfills legacy rows", async () => {
  const fake = new FakeIndexedDB();
  const database = new FakeDatabase("huajing-workbench", 4);
  database.createObjectStore("refinementJobs", { keyPath: "jobId" });
  database.stores.get("refinementJobs").records.set("job-missing-time", {
    jobId: "job-missing-time", status: "paused", createdAt: 12
  });
  database.stores.get("refinementJobs").records.set("job-keeps-time", {
    jobId: "job-keeps-time", status: "ready", createdAt: 20, updatedAt: 25
  });
  fake.databases.set("huajing-workbench", database);
  const { db } = await createDb(fake);

  assert.equal(database.version, 8);
  assert.equal((await db.getRefinementJob("job-missing-time")).updatedAt, 12);
  assert.equal((await db.getRefinementJob("job-keeps-time")).updatedAt, 25);
  assert.deepEqual(await db.listRefinementJobsPage({ limit: 5 }), {
    items: [
      { jobId: "job-keeps-time", status: "ready", createdAt: 20, updatedAt: 25 },
      { jobId: "job-missing-time", status: "paused", createdAt: 12, updatedAt: 12 }
    ],
    total: 2, offset: 0, limit: 5, nextOffset: null
  });
  await db.close();
});

test("refinement job pages use the updatedAt index with bounded results and preserve the legacy list API", async () => {
  const { db, fake } = await createDb();
  for (const job of [
    { jobId: "job-old", projectId: "project-one", status: "paused", updatedAt: 10 },
    { jobId: "job-new", projectId: "project-one", status: "ready", updatedAt: 30 },
    { jobId: "job-middle", projectId: "project-two", status: "paused", updatedAt: 20 },
    { jobId: "job-latest", projectId: "project-one", status: "paused", updatedAt: 40 }
  ]) await db.createRefinementJob(job, []);

  const first = await db.listRefinementJobsPage({ limit: 2 });
  const next = await db.listRefinementJobsPage({ offset: 2, limit: 2 });
  const paused = await db.listRefinementJobsPage({ status: "paused", projectId: "project-one", limit: 2 });

  assert.deepEqual(first.items.map(({ jobId }) => jobId), ["job-latest", "job-new"]);
  assert.deepEqual(first, { items: first.items, total: 4, offset: 0, limit: 2, nextOffset: 2 });
  assert.deepEqual(next.items.map(({ jobId }) => jobId), ["job-middle", "job-old"]);
  assert.equal(next.total, 4);
  assert.equal(next.nextOffset, null);
  assert.deepEqual(paused.items.map(({ jobId }) => jobId), ["job-latest", "job-old"]);
  assert.equal(paused.total, 2);
  assert.equal(paused.nextOffset, null);
  assert.equal(fake.databases.get("huajing-workbench").getAllCounts.get("refinementJobs") || 0, 0,
    "refinement pages must stream the updatedAt index instead of loading every row before slicing");

  assert.deepEqual((await db.listRefinementJobs()).map(({ jobId }) => jobId), ["job-latest", "job-new", "job-middle", "job-old"]);
  assert.throws(() => db.listRefinementJobsPage({ limit: 501 }), /分页数量/);
  await db.close();
});

test("project result indexes refresh only stale project summaries and page through storage cursors", async () => {
  const { db, fake } = await createDb();
  const summaries = [
    { id: "project-one", updatedAt: 10 },
    { id: "project-two", updatedAt: 20 }
  ];
  const firstProjectEntries = [1, 2, 3].map((ordinal) => projectResultEntry("project-one", `result-${ordinal}`, ordinal));
  await db.replaceProjectResultIndex(summaries[0], firstProjectEntries);
  await db.replaceProjectResultIndex(summaries[1], [projectResultEntry("project-two", "result-2", 1)]);

  assert.deepEqual(await db.findStaleProjectIndexes(summaries), []);
  assert.deepEqual(await db.findStaleProjectIndexes([
    { id: "project-one", updatedAt: 10 },
    { id: "project-two", updatedAt: 21 }
  ]), [{ id: "project-two", updatedAt: 21 }]);

  await db.setResultTags("project-one", "result-2", ["重点"]);
  await db.prepareBatch({
    batch: { batchId: "batch-project-one", projectId: "project-one", taskIds: ["task-one"], updatedAt: 10 },
    items: [], command: command("command-project-one", "batch-project-one")
  });

  const page = await db.listProjectResultIndexPage({ limit: 2 }, summaries.map(({ id }) => id));
  assert.equal(page.total, 4);
  assert.equal(page.items.length, 2);
  assert.equal(page.items[0].resultId, "result-1");
  assert.deepEqual(page.items[1].tags, ["重点"]);
  assert.deepEqual(page.items[1].batchIds, ["batch-project-one"]);
  assert.equal(page.nextOffset, 2);

  const nextPage = await db.listProjectResultIndexPage({ offset: 2, limit: 2 }, summaries.map(({ id }) => id));
  assert.deepEqual(nextPage.items.map(({ projectId, resultId }) => [projectId, resultId]), [
    ["project-one", "result-3"], ["project-two", "result-2"]
  ]);
  const duplicateNodeIds = await db.getProjectResultMetadataByIds([
    { projectId: "project-one", resultId: "result-2" },
    { projectId: "project-two", resultId: "result-2" },
    { projectId: "project-one", resultId: "missing" }
  ]);
  assert.deepEqual(duplicateNodeIds.map((entry) => entry?.assetId || null), ["asset-result-2", "asset-result-2", null]);
  assert.deepEqual(duplicateNodeIds.map((entry) => entry?.projectId || null), ["project-one", "project-two", null]);
  assert.equal(page.total, nextPage.total);
  assert.equal(fake.databases.get("huajing-workbench").getAllCounts.get("resultIndex") || 0, 0,
    "result metadata pages must be read through a cursor instead of loading all rows before slicing");
  assert.ok(fake.databases.get("huajing-workbench").cursorVisits > 0);
  await db.close();
});

test("favorite metadata pages filter and count in storage cursors and fetch selected IDs directly", async () => {
  const { db, fake } = await createDb();
  const makeFavorite = (id, savedAt, projectId, tags) => ({
    id, assetId: id, name: id, type: "image", mimeType: "image/png", size: 1, sha256: id === "favorite-a" ? "a".repeat(64) : "b".repeat(64),
    sourceRefs: [{ projectId, nodeId: `result-${id}`, taskId: "task-one", runId: "run-one", deliveryId: "delivery-one",
      parameters: { prompt: "产品", aspectRatio: "4:3", aspectRatioEnabled: true, transparentBackground: false },
      batchIds: ["batch-one"], savedAt }],
    tags, savedAt, updatedAt: savedAt
  });
  for (const favorite of [
    makeFavorite("favorite-a", 100, "project-one", ["茶壶"]),
    makeFavorite("favorite-b", 150, "project-one", ["茶壶", "收藏"]),
    makeFavorite("favorite-c", 120, "project-two", ["茶壶"])
  ]) await db.createFavorite(favorite, new Blob(["x"], { type: "image/png" }));

  const filters = { type: "image", projectId: "project-one", dateFrom: 100, dateTo: 150, tags: ["茶壶"], limit: 1 };
  const first = await db.listFavoriteMetadataPage(filters);
  const next = await db.listFavoriteMetadataPage({ ...filters, offset: 1 });
  const [selected, missing] = await db.getFavoriteMetadataByIds(["favorite-b", "missing"]);

  assert.equal(first.total, 2);
  assert.equal(first.items[0].id, "favorite-a");
  assert.equal(first.nextOffset, 1);
  assert.equal(next.total, 2);
  assert.equal(next.items[0].id, "favorite-b");
  assert.equal(next.nextOffset, null);
  assert.equal(selected.id, "favorite-b");
  assert.equal(missing, null);
  assert.equal(fake.databases.get("huajing-workbench").getAllCounts.get("savedFavorites") || 0, 0);
  await db.close();
});

test("versionchange stops accepting work, drains accepted transactions, then closes the database", async () => {
  const events = [];
  const { db, fake } = await createDb(new FakeIndexedDB(), { onLifecycle: (event) => events.push(event) });
  await db.listBatches();
  const database = fake.databases.get("huajing-workbench");
  database.holdTransactions = true;
  const acceptedWork = db.prepareBatch({
    batch: batch("batch-before-versionchange", 1), items: [],
    command: command("command-before-versionchange", "batch-before-versionchange")
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(database.pendingTransactions.size, 1);

  database.onversionchange?.({ oldVersion: 5, newVersion: 6 });
  const followupWork = db.listBatches();
  const followupOutcome = Promise.race([
    followupWork.then(() => ({ type: "resolved" }), (error) => ({ type: "rejected", error })),
    new Promise((resolve) => setImmediate(() => resolve({ type: "pending" })))
  ]);
  const observedFollowup = await followupOutcome;
  const close = db.close();
  const closedBeforeDrain = database.closed;
  for (const transaction of [...database.pendingTransactions]) transaction.complete();
  await acceptedWork;
  await followupWork.catch(() => {});
  await close;

  assert.equal(observedFollowup.type, "rejected", "work submitted after versionchange must not be accepted");
  assert.match(observedFollowup.error.message, /版本变更|关闭/);
  assert.equal(closedBeforeDrain, false, "accepted transaction must drain before closing the connection");
  assert.equal(events[0]?.type, "versionchange");
  assert.equal(events[0]?.oldVersion, 5);
  assert.equal(events[0]?.newVersion, 6);
  assert.equal(database.closed, true);
  assert.equal(database.closeCalls, 1);
  assert.equal(database.stores.get("batches").records.has("batch-before-versionchange"), true);
});

test("blocked upgrades report feedback and reject pending database work instead of waiting forever", async () => {
  const fake = new FakeIndexedDB();
  fake.blockNextOpen = true;
  fake.blockedOldVersion = 5;
  const events = [];
  const { db } = await createDb(fake, { onLifecycle: (event) => events.push(event) });
  const work = db.listBatches();
  const outcome = await Promise.race([
    work.then(() => ({ type: "resolved" }), (error) => ({ type: "rejected", error })),
    new Promise((resolve) => setImmediate(() => resolve({ type: "pending" })))
  ]);
  const lateDatabase = new FakeDatabase("huajing-workbench", 5);
  fake.lastOpenRequest.result = lateDatabase;
  fake.lastOpenRequest.onsuccess?.({ target: fake.lastOpenRequest });
  await work.catch(() => {});
  await db.close();

  assert.equal(outcome.type, "rejected", "blocked open must release waiting callers with an error");
  assert.match(outcome.error.message, /升级被其他窗口阻止/);
  assert.equal(events[0]?.type, "blocked");
  assert.equal(events[0]?.oldVersion, 5);
  assert.equal(events[0]?.newVersion, 8);
  assert.equal(lateDatabase.closed, true, "a connection that opens after blocked feedback must close immediately");
});

test("renderer workbench reader uses validated runtime RPC and never opens IndexedDB", async () => {

  const { createWorkbenchDbReader } = await import(pathToFileURL(modulePath));
  const indexedDB = new FakeIndexedDB();
  let openCalls = 0;
  const open = indexedDB.open.bind(indexedDB);
  indexedDB.open = (...args) => { openCalls += 1; return open(...args); };
  const messages = [];
  const sendMessage = async (message) => {
    messages.push(message);
    return { accepted: true, result: { operation: message.operation, id: message.batchId || message.commandId } };
  };
  const reader = createWorkbenchDbReader({ indexedDB, sendMessage });

  assert.deepEqual(Object.keys(reader).sort(), ["getBatch", "getCommand", "listBatchItems", "listBatches"]);
  assert.deepEqual(await reader.getBatch("batch-1"), { operation: "getBatch", id: "batch-1" });
  assert.deepEqual(await reader.getCommand("command-1"), { operation: "getCommand", id: "command-1" });
  assert.deepEqual(await reader.listBatches(), { operation: "listBatches", id: undefined });
  assert.deepEqual(await reader.listBatchItems("batch-1"), { operation: "listBatchItems", id: "batch-1" });
  assert.deepEqual(messages, [
    { type: "WORKBENCH_DB_READ", operation: "getBatch", batchId: "batch-1" },
    { type: "WORKBENCH_DB_READ", operation: "getCommand", commandId: "command-1" },
    { type: "WORKBENCH_DB_READ", operation: "listBatches", limit: 100 },
    { type: "WORKBENCH_DB_READ", operation: "listBatchItems", batchId: "batch-1" }
  ]);
  assert.equal(openCalls, 0);
  await assert.rejects(reader.getBatch(" "), /编号/);
  await assert.rejects(reader.getCommand("bad-command-id"), /编号/);
  await assert.rejects(reader.listBatches(101), /数量/);
  await assert.rejects(reader.listBatchItems(""), /编号/);
  assert.equal(messages.length, 4, "invalid read parameters must not reach background");
});

test("renderer workbench reader returns background read errors", async () => {
  const { createWorkbenchDbReader } = await import(pathToFileURL(modulePath));
  const reader = createWorkbenchDbReader({
    sendMessage: async () => ({ accepted: false, error: "database unavailable" })
  });
  await assert.rejects(reader.getBatch("batch-1"), /database unavailable/);
});

test("background read RPC validates sender, operation, and parameters before dispatch", async () => {
  const { handleWorkbenchDbReadRequest } = await import(pathToFileURL(modulePath));
  const calls = [];
  let opens = 0;
  const workbenchDb = {
    async getBatch(batchId) { calls.push(["getBatch", batchId]); return { batchId }; },
    async getCommand(commandId) { calls.push(["getCommand", commandId]); return { commandId }; },
    async listBatches(limit) { calls.push(["listBatches", limit]); return [{ batchId: "batch-1" }]; },
    async listBatchItems(batchId) { calls.push(["listBatchItems", batchId]); return [{ batchId, itemId: "item-1" }]; }
  };
  const dispatch = (request, sender = { trusted: true }, db = workbenchDb) => handleWorkbenchDbReadRequest({
    request,
    sender,
    isTrustedSender: (candidate) => candidate?.trusted === true,
    getWorkbenchDb() { opens += 1; return db; }
  });

  assert.deepEqual(await dispatch({ type: "WORKBENCH_DB_READ", operation: "getBatch", batchId: "batch-1" }), {
    accepted: true, result: { batchId: "batch-1" }
  });
  assert.deepEqual(await dispatch({ type: "WORKBENCH_DB_READ", operation: "getCommand", commandId: "command-1" }), {
    accepted: true, result: { commandId: "command-1" }
  });
  assert.deepEqual(await dispatch({ type: "WORKBENCH_DB_READ", operation: "listBatches", limit: 5 }), {
    accepted: true, result: [{ batchId: "batch-1" }]
  });
  assert.deepEqual(await dispatch({ type: "WORKBENCH_DB_READ", operation: "listBatchItems", batchId: "batch-1" }), {
    accepted: true, result: [{ batchId: "batch-1", itemId: "item-1" }]
  });
  assert.deepEqual(calls, [
    ["getBatch", "batch-1"],
    ["getCommand", "command-1"],
    ["listBatches", 5],
    ["listBatchItems", "batch-1"]
  ]);
  assert.equal(opens, 4);

  const untrusted = await dispatch({ type: "WORKBENCH_DB_READ", operation: "getBatch", batchId: "batch-1" }, { trusted: false });
  assert.equal(untrusted.accepted, false);
  const unknownOperation = await dispatch({ type: "WORKBENCH_DB_READ", operation: "prepareBatch" });
  assert.equal(unknownOperation.accepted, false);
  const invalidParams = await dispatch({ type: "WORKBENCH_DB_READ", operation: "getBatch", batchId: "" });
  assert.equal(invalidParams.accepted, false);
  const invalidLimit = await dispatch({ type: "WORKBENCH_DB_READ", operation: "listBatches", limit: 101 });
  assert.equal(invalidLimit.accepted, false);
  const extraParams = await dispatch({ type: "WORKBENCH_DB_READ", operation: "getBatch", batchId: "batch-1", projectId: "project-1" });
  assert.equal(extraParams.accepted, false);
  assert.equal(opens, 4, "rejected requests must not open or access the database");
});

test("background read RPC turns database errors into a safe rejection response", async () => {
  const { handleWorkbenchDbReadRequest } = await import(pathToFileURL(modulePath));
  const response = await handleWorkbenchDbReadRequest({
    request: { type: "WORKBENCH_DB_READ", operation: "getBatch", batchId: "batch-1" },
    sender: { trusted: true },
    isTrustedSender: (sender) => sender.trusted === true,
    getWorkbenchDb: () => ({ getBatch: async () => { throw new Error("database read failed"); } })
  });
  assert.deepEqual(response, { accepted: false, error: "database read failed" });
});

test("bootstrap and background route renderer reads through the trusted background gateway", () => {
  const background = fs.readFileSync(backgroundPath, "utf8");
  const bootstrap = fs.readFileSync(bootstrapPath, "utf8");
  const taskQuery = fs.readFileSync(taskQueryPath, "utf8");

  assert.match(bootstrap, /createWorkbenchDbClient\(\{ sendMessage \}\)/);
  assert.match(bootstrap, /createWorkbenchDb\(\{[\s\S]*?indexedDB: windowObject\.indexedDB,[\s\S]*?onLifecycle: onWorkbenchDbLifecycle[\s\S]*?\}\)/);
  assert.match(bootstrap, /workbenchDbReader/);
  assert.match(taskQuery, /workbenchDbReader/);
  assert.doesNotMatch(taskQuery, /workbenchDb\./);
  assert.match(background, /createWorkbenchDb\(\)/);
  assert.match(background, /handleWorkbenchDbReadRequest/);
  assert.match(background, /isTrustedWorkbenchDbReader/);
  assert.match(background, /function isTrustedWorkbenchDbReader\(sender\)[\s\S]*sender\?\.id === chrome\.runtime\.id[\s\S]*sender\.frameId === 0[\s\S]*chrome\.runtime\.getURL\("index\.html"\)/);
  const branch = background.match(/if \(raw\?\.type === "WORKBENCH_DB_READ"\) \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(branch, "background must route WORKBENCH_DB_READ");
  assert.match(branch, /isTrustedSender:\s*isTrustedWorkbenchDbReader/);
  assert.match(branch, /handleWorkbenchDbReadRequest/);
});

test("prepareBatch atomically adds the batch, items, and journal and rejects duplicate IDs", async () => {
  const { db } = await createDb();
  await db.prepareBatch({
    batch: batch("batch-1", 10),
    items: [item("batch-1", "item-1", 1), item("batch-1", "item-2", 2)],
    command: command("command-1", "batch-1")
  });

  assert.equal((await db.getBatch("batch-1")).status, "prepared");
  assert.equal((await db.getCommand("command-1")).stage, "prepared");
  assert.deepEqual((await db.listBatchItems("batch-1")).map(({ itemId }) => itemId), ["item-1", "item-2"]);

  await assert.rejects(db.prepareBatch({
    batch: batch("batch-2", 20),
    items: [item("batch-2", "item-3", 1)],
    command: command("command-1", "batch-2")
  }), (error) => error.name === "ConstraintError");
  assert.equal(await db.getBatch("batch-2"), undefined, "the new batch must roll back when the command ID is duplicate");
  assert.deepEqual(await db.listBatchItems("batch-2"), [], "the new items must roll back with the batch");
  assert.equal((await db.getCommand("command-1")).batchId, "batch-1");
  await db.close();
});

test("patch methods preserve record keys and list batches and items in the requested order", async () => {
  const { db } = await createDb();
  await db.prepareBatch({ batch: batch("batch-a", 10), items: [item("batch-a", "item-2", 2), item("batch-a", "item-1", 1)], command: command("command-a", "batch-a") });
  await db.prepareBatch({ batch: batch("batch-b", 30), items: [item("batch-b", "item-1", 1)], command: command("command-b", "batch-b") });
  await db.prepareBatch({ batch: batch("batch-c", 20), items: [], command: command("command-c", "batch-c") });

  assert.deepEqual((await db.listBatches(2)).map(({ batchId }) => batchId), ["batch-b", "batch-c"]);
  assert.deepEqual((await db.listBatchItems("batch-a")).map(({ itemId }) => itemId), ["item-1", "item-2"]);

  await db.patchCommand("command-a", { stage: "committed", commandId: "wrong-command" });
  await db.patchBatch("batch-a", { status: "running", updatedAt: 40, batchId: "wrong-batch" });
  await db.patchBatchItem("batch-a", "item-2", { status: "completed", itemId: "wrong-item", key: "wrong-key" });

  assert.deepEqual(await db.getCommand("command-a"), { ...command("command-a", "batch-a"), stage: "committed" });
  assert.deepEqual(await db.getBatch("batch-a"), { ...batch("batch-a", 10), status: "running", updatedAt: 40 });
  const items = await db.listBatchItems("batch-a");
  assert.deepEqual(items.map(({ itemId, status }) => ({ itemId, status })), [
    { itemId: "item-1", status: "queued" },
    { itemId: "item-2", status: "completed" }
  ]);
  await db.close();
});

test("P01 workflow uses strict IndexedDB JSON and routes downstream completion by exact run identity", async () => {
  const { db } = await createDb();
  const workflowPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "services", "workflowRunService.mjs");
  const { createWorkflowRunService } = await import(pathToFileURL(workflowPath));
  const sourceProject = {
    id: "up-project",
    graph: { nodes: [{ id: "up-task", kind: "task", status: "idle", runCount: 0 }], edges: [] }
  };
  const projects = new Map([[sourceProject.id, sourceProject]]);
  const assets = new Map();
  const submissions = [];
  let nextRunId = 0;
  let now = 10;
  const service = createWorkflowRunService({
    workbenchDb: {
      async getBatch(batchId) {
        return batchId === "up-batch" ? { batchId, projectId: "up-project", status: "created", itemCount: 1 } : null;
      },
      async listBatchItems() {
        return [{ itemId: "up-item", taskId: "up-task", ordinal: 1, prompt: "背景 杯子", status: "created" }];
      },
      async listBatchItemsForBatch() { return []; }
    },
    workflowStore: db,
    projectRepository: {
      async loadProject(projectId) { return structuredClone(projects.get(projectId) || null); },
      async loadAsset(assetId) { return assets.get(assetId); }
    },
    async createStageBatch() {
      const project = {
        id: "down-project",
        graph: { nodes: [{ id: "down-task", kind: "task", status: "idle", runCount: 0 }], edges: [] }
      };
      projects.set(project.id, project);
      return {
        status: "created",
        batchId: "down-batch",
        projectId: project.id,
        items: [{ itemId: "down-item", taskId: "down-task", ordinal: 1 }]
      };
    },
    async recoverStageBatch() { return { status: "unknown" }; },
    async submitTask(request) {
      submissions.push(structuredClone(request));
      const task = projects.get(request.projectId)?.graph.nodes.find((node) => node.id === request.taskId);
      if (task) Object.assign(task, { status: "queued", runId: request.runId, lastRunId: request.runId });
      return { accepted: true };
    },
    uuid: () => `run-${++nextRunId}`,
    now: () => ++now
  });
  const template = {
    templateId: "p01-template",
    name: "背景到细节",
    revision: 1,
    variables: [{ name: "产品", values: ["杯子"] }],
    steps: [
      { stepId: "stage-1", name: "背景", promptTemplate: "背景 {{产品}}", mode: "pair", repeatCount: 1, maxItems: 10, aspectRatio: "auto", transparentBackground: false },
      { stepId: "stage-2", name: "细节", promptTemplate: "{{产品}} 细节图", mode: "pair", repeatCount: 1, maxItems: 10, aspectRatio: "auto", transparentBackground: false }
    ],
    bindings: [{ fromStepId: "stage-1", toStepId: "stage-2", type: "image" }],
    resultRule: { mode: "all", maxResultsPerItem: 2 },
    source: {}
  };

  try {
    const created = await service.createRun({ template, upstreamBatchId: "up-batch", projectName: "P01 严格持久化" });
    await service.start(created.workflowId);
    const run = await db.getRun(created.workflowId);
    const upstream = sourceProject.graph.nodes.find((node) => node.id === "up-task");
    const upstreamRunId = run.items[0].stage1RunId;
    Object.assign(upstream, { status: "completed", runId: upstreamRunId, lastRunId: upstreamRunId });
    sourceProject.graph.nodes.push({ id: "up-result", kind: "result", taskId: "up-task", runId: upstreamRunId, assetId: "up-asset", title: "上游结果" });
    assets.set("up-asset", new Blob(["upstream"], { type: "image/png" }));

    await service.handleTaskUpdate(created.workflowId, { projectId: "up-project", taskId: "up-task", runId: upstreamRunId });
    const afterUpstream = await db.getRun(created.workflowId);
    assert.equal(afterUpstream.items[0].downstream.status, "created");
    assert.equal(afterUpstream.items[0].downstream.referenceNodes[0].mimeType, "image/png", "MIME must come from the readable asset Blob when the result node omits it");
    assert.equal(Object.hasOwn(afterUpstream.items[0].downstream, "candidateAssetIds"), false);
    assert.equal(Object.hasOwn(afterUpstream.items[0].downstream, "missingAssetIds"), false);
    const downstream = afterUpstream.items[0].downstream.items[0];
    assert.equal(downstream.submitState, "queued");

    const downstreamProject = projects.get("down-project");
    const downstreamTask = downstreamProject.graph.nodes.find((node) => node.id === "down-task");
    Object.assign(downstreamTask, { status: "completed", runId: downstream.runId, lastRunId: downstream.runId });
    downstreamProject.graph.nodes.push({ id: "down-result", kind: "result", taskId: "down-task", runId: downstream.runId, assetId: "down-asset" });
    assets.set("down-asset", new Blob(["downstream"], { type: "image/png" }));

    const completed = await service.handleTaskUpdate(created.workflowId, {
      projectId: "down-project", taskId: "down-task", runId: downstream.runId
    });
    const finalRun = await db.getRun(created.workflowId);
    assert.equal(completed.status, "completed");
    assert.equal(finalRun.status, "completed");
    assert.equal(finalRun.items[0].downstream.items[0].submitState, "queued");
    assert.equal(finalRun.items[0].downstream.items[0].executionState, "completed");
    assert.equal(submissions.length, 2);
  } finally {
    await db.close();
  }
});

test("pre-title indexes are rebuilt once and batch options include matches beyond the first page", async () => {
  const { db, fake } = await createDb();
  const summary = { id: "my-project", updatedAt: 42 };
  const entries = [1, 2, 3].map(n => ({
    ...projectResultEntry(summary.id, "item-" + n, n), title: "包装 " + n
  }));
  await db.replaceProjectResultIndex(summary, entries);
  const records = fake.databases.get("huajing-workbench").stores.get("resultIndex").records;
  const previous = [...records.values()].find(row => row.recordType === "project-summary");
  delete previous.indexVersion;
  assert.deepEqual(await db.findStaleProjectIndexes([summary]), [summary]);
  await db.replaceProjectResultIndex(summary, entries);
  assert.deepEqual(await db.findStaleProjectIndexes([summary]), []);
  await db.setResultTags(summary.id, "item-3", ["批次:春装"]);
  const filters = { limit: 1, includeBatchTags: true };
  const first = await db.listProjectResultIndexPage(filters, [summary.id]);
  assert.equal(first.total, 3);
  assert.deepEqual(first.batchTags, ["批次:春装"]);
  const matched = await db.listProjectResultIndexPage({ ...filters, searchText: "包装", batchTag: "批次:春装" }, [summary.id]);
  assert.deepEqual(matched.items.map(row => row.resultId), ["item-3"]);
  assert.equal(matched.total, 1);
  assert.equal(matched.nextOffset, null);
  await db.close();
});
