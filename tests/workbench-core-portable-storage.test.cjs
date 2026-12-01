"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

const modulePath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "storage", "corePortableStorage.mjs");
const DB_NAME = "gpt-node-canvas";
const STORE_NAMES = ["projects", "assets", "runs", "libraryItems", "settings"];
const KEY_PATHS = { projects: "id", assets: "id", runs: "id", libraryItems: "id", settings: "key" };
const gateContext = { module: { exports: {} }, DOMException };
gateContext.globalThis = gateContext;
vm.runInNewContext(require("node:fs").readFileSync(path.join(__dirname, "..", "renderer", "canvas", "coreWriteGate.js"), "utf8"), gateContext);
const coreWriteGateApi = gateContext.module.exports;

class FakeStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function namedError(name, message = name) {
  const error = new Error(message);
  error.name = name;
  return error;
}

class FakeTransaction {
  constructor(database, storeNames, mode) {
    this.database = database;
    this.storeNames = new Set(Array.isArray(storeNames) ? storeNames : [storeNames]);
    this.mode = mode;
    this.error = null;
    this.aborted = false;
    this.pending = 0;
    this.finishScheduled = false;
    this.listeners = new Map();
    this.snapshot = mode === "readwrite"
      ? new Map([...this.storeNames].map((name) => [name, new Map([...database.stores.get(name).records].map(([key, value]) => [key, clone(value)]))]))
      : null;
  }

  objectStore(name) {
    if (!this.storeNames.has(name)) throw namedError("NotFoundError");
    return new FakeObjectStore(this, this.database.stores.get(name));
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  emit(type) { for (const listener of this.listeners.get(type) || []) listener({ target: this }); }

  request(operation) {
    const request = { result: undefined, error: null, onsuccess: null, onerror: null };
    this.pending += 1;
    queueMicrotask(() => {
      if (this.aborted) return;
      try {
        request.result = operation();
        request.onsuccess?.({ target: request });
      } catch (error) {
        request.error = error;
        this.error = error;
        request.onerror?.({ target: request });
        this.abort(error);
      } finally {
        this.pending -= 1;
        this.scheduleComplete();
      }
    });
    return request;
  }

  scheduleComplete() {
    if (this.aborted || this.pending !== 0 || this.finishScheduled) return;
    this.finishScheduled = true;
    setImmediate(() => {
      this.finishScheduled = false;
      if (!this.aborted && this.pending === 0) {
        this.oncomplete?.({ target: this });
        this.emit("complete");
      }
    });
  }

  abort(error = namedError("AbortError")) {
    if (this.aborted) return;
    this.aborted = true;
    this.error = error;
    if (this.snapshot) {
      for (const [name, records] of this.snapshot) this.database.stores.get(name).records = records;
    }
    setImmediate(() => { this.onabort?.({ target: this }); this.emit("abort"); });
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
      const key = value?.[this.keyPath];
      if (key === undefined || key === null) throw namedError("DataError");
      if (this.definition.records.has(key)) throw namedError("ConstraintError");
      this.definition.records.set(key, clone(value));
    });
  }

  count() {
    return this.transaction.request(() => this.definition.records.size);
  }

  getAll() {
    return this.transaction.request(() => [...this.definition.records.values()].map(clone));
  }

  clear() {
    if (this.transaction.mode !== "readwrite") throw namedError("ReadOnlyError");
    return this.transaction.request(() => this.definition.records.clear());
  }
}

class FakeDatabase {
  constructor(name = DB_NAME, version = 20, stores = STORE_NAMES) {
    this.name = name;
    this.version = version;
    this.stores = new Map(stores.map((name) => [name, { keyPath: KEY_PATHS[name] || "id", records: new Map() }]));
    this.closed = false;
    this.objectStoreNames = { contains: (storeName) => this.stores.has(storeName) };
  }

  transaction(storeNames, mode) {
    if (this.closed) throw namedError("InvalidStateError");
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    if (names.some((name) => !this.stores.has(name))) throw namedError("NotFoundError");
    return new FakeTransaction(this, names, mode);
  }

  close() {
    this.closed = true;
  }
}

class FakeIndexedDB {
  constructor(database = new FakeDatabase()) {
    this.entries = new Map([[database.name, database]]);
    this.openCalls = [];
  }

  async databases() {
    return [...this.entries.values()].map(({ name, version }) => ({ name, version }));
  }

  open(name, version) {
    this.openCalls.push({ name, version });
    const request = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, transaction: null };
    queueMicrotask(() => {
      let database = this.entries.get(name);
      if (!database) {
        database = new FakeDatabase(name, version || 1, []);
        this.entries.set(name, database);
        request.result = database;
        request.transaction = { abort: () => { request.error = namedError("AbortError"); request.onerror?.({ target: request }); } };
        request.onupgradeneeded?.({ target: request, oldVersion: 0, newVersion: version || 1 });
        if (!request.error) request.onsuccess?.({ target: request });
        return;
      }
      request.result = database;
      database.closed = false;
      request.onsuccess?.({ target: request });
    });
    return request;
  }
}

async function loadApi() {
  return import(pathToFileURL(modulePath));
}

function recordFiles(overrides = {}) {
  const records = {
    projects: [],
    assets: [],
    runs: [],
    libraryItems: [],
    settings: [],
    ...overrides
  };
  return STORE_NAMES.map((store) => ({ path: `core/records/${store}.json`, records: records[store] }));
}

async function digestBlob(blob) {
  return createHash("sha256").update(Buffer.from(await blob.arrayBuffer())).digest("hex");
}

function makeSnapshot({ projects = [], assets = [], runs = [], libraryItems = [], settings = [] } = {}) {
  return { recordFiles: recordFiles({ projects, assets, runs, libraryItems, settings }), assets: [], omittedSettings: [] };
}

function initialBlankProject(id = "project-123e4567-e89b-12d3-a456-426614174000", createdAt = 1700000000000) {
  return { id, name: "我的第一个画布", graph: { nodes: [], edges: [] }, createdAt, updatedAt: createdAt };
}

async function makeTwoAssetSnapshot() {
  const blobs = new Map([
    ["asset-1", new Blob(["first image"], { type: "image/png" })],
    ["asset-2", new Blob(["second image"], { type: "image/jpeg" })]
  ]);
  const assets = [];
  const records = [];
  for (const [index, [assetId, blob]] of [...blobs].entries()) {
    const assetPath = `core/assets/${String(index + 1).padStart(8, "0")}.blob`;
    records.push({ id: assetId, createdAt: index + 1, blobRef: assetPath });
    assets.push({ assetId, path: assetPath, mimeType: blob.type, size: blob.size, sha256: await digestBlob(blob) });
  }
  const snapshot = makeSnapshot({ assets: records });
  snapshot.assets = assets;
  return { snapshot, blobs };
}

function storeRecords(database, name) {
  return [...database.stores.get(name).records.values()].map(clone);
}

test("readCorePortableRecords exports JSON rows and separates asset Blobs", async () => {
  const { readCorePortableRecords } = await loadApi();
  const database = new FakeDatabase();
  const image = new Blob(["image bytes"], { type: "image/png" });
  database.stores.get("projects").records.set("project-1", {
    id: "project-1",
    name: "Canvas",
    graph: { nodes: [{ id: "node-1", kind: "image", assetId: "asset-1" }], edges: [] },
    sliceRefinementBatches: [{ batchId: "batch-1", status: "completed" }]
  });
  database.stores.get("assets").records.set("asset-1", { id: "asset-1", blob: image, createdAt: 12 });
  database.stores.get("runs").records.set("run-1", { id: "run-1", projectId: "project-1", status: "completed" });
  database.stores.get("libraryItems").records.set("item-1", { id: "item-1", assetId: "asset-1", name: "素材" });
  database.stores.get("settings").records.set("material-library-directory", { key: "material-library-directory", value: { handle: "opaque" } });
  database.stores.get("settings").records.set("unknown-setting", { key: "unknown-setting", value: "private" });
  const indexedDB = new FakeIndexedDB(database);

  const snapshot = await readCorePortableRecords({ indexedDB, digestBlob });

  assert.deepEqual(snapshot.recordFiles.map(({ path }) => path), STORE_NAMES.map((store) => `core/records/${store}.json`));
  const assetsFile = snapshot.recordFiles.find(({ path }) => path.endsWith("/assets.json"));
  assert.deepEqual(assetsFile.records, [{ id: "asset-1", createdAt: 12, blobRef: "core/assets/00000001.blob" }]);
  assert.equal(snapshot.assets.length, 1);
  assert.equal(snapshot.assets[0].assetId, "asset-1");
  assert.equal(snapshot.assets[0].path, "core/assets/00000001.blob");
  assert.equal(snapshot.assets[0].mimeType, "image/png");
  assert.equal(snapshot.assets[0].size, image.size);
  assert.equal(snapshot.assets[0].sha256, await digestBlob(image));
  assert.equal(snapshot.assets[0].blob instanceof Blob, true);
  assert.equal(await digestBlob(snapshot.assets[0].blob), await digestBlob(image));
  assert.equal(JSON.stringify(snapshot.recordFiles).includes("image bytes"), false);
  assert.deepEqual(snapshot.omittedSettings.map(({ key }) => key), ["material-library-directory", "unknown-setting"]);
  assert.ok(snapshot.omittedSettings.find(({ key }) => key === "material-library-directory").reason);
  assert.deepEqual(snapshot.recordFiles.find(({ path }) => path.endsWith("/projects.json")).records[0].sliceRefinementBatches,
    [{ batchId: "batch-1", status: "completed" }]);
});

test("assertCorePortableTargetEmpty checks an existing v20 database without creating one", async () => {
  const { assertCorePortableTargetEmpty } = await loadApi();
  const indexedDB = new FakeIndexedDB();

  assert.deepEqual(await assertCorePortableTargetEmpty({ indexedDB }), {
    databaseName: DB_NAME,
    version: 20,
    storeNames: STORE_NAMES,
    preservedStarterProject: null
  });
  assert.deepEqual(indexedDB.openCalls, [{ name: DB_NAME, version: undefined }]);

  const absent = new FakeIndexedDB();
  absent.entries.clear();
  await assert.rejects(assertCorePortableTargetEmpty({ indexedDB: absent }), /不存在|未创建/);
  assert.deepEqual(absent.openCalls, []);

  const nonemptyDatabase = new FakeDatabase();
  nonemptyDatabase.stores.get("projects").records.set("project-1", { id: "project-1" });
  await assert.rejects(assertCorePortableTargetEmpty({ indexedDB: new FakeIndexedDB(nonemptyDatabase) }), /空/);

  await assert.rejects(assertCorePortableTargetEmpty({ indexedDB: new FakeIndexedDB(new FakeDatabase(DB_NAME, 19)) }), /版本/);
  await assert.rejects(assertCorePortableTargetEmpty({ indexedDB: new FakeIndexedDB(new FakeDatabase(DB_NAME, 20, STORE_NAMES.slice(1))) }), /store|数据表|projects/i);
});

test("restoreCorePortableRecords writes verified Blobs and records to the empty core database", async () => {
  const { restoreCorePortableRecords } = await loadApi();
  const database = new FakeDatabase();
  const indexedDB = new FakeIndexedDB(database);
  const blob = new Blob(["image bytes"], { type: "image/png" });
  const snapshot = makeSnapshot({
    projects: [{ id: "project-1", graph: { nodes: [{ kind: "image", assetId: "asset-1" }], edges: [] } }],
    assets: [{ id: "asset-1", createdAt: 12, blobRef: "core/assets/00000001.blob" }],
    runs: [{ id: "run-1", projectId: "project-1", status: "completed" }],
    libraryItems: [{ id: "item-1", assetId: "asset-1", name: "素材" }]
  });
  snapshot.assets = [{ assetId: "asset-1", path: "core/assets/00000001.blob", mimeType: "image/png", size: blob.size, sha256: await digestBlob(blob) }];
  const progress = [];

  const result = await restoreCorePortableRecords(snapshot, {
    indexedDB,
    readAsset: async (assetPath) => assetPath === snapshot.assets[0].path ? blob : null,
    digestBlob,
    onProgress: (value) => progress.push(value)
  });

  assert.deepEqual(storeRecords(database, "assets"), [{ id: "asset-1", createdAt: 12, blob }]);
  assert.deepEqual(storeRecords(database, "projects"), snapshot.recordFiles[0].records);
  assert.equal(result.restoredCounts.assets, 1);
  assert.equal(result.restoredCounts.projects, 1);
  assert.equal(progress.length, STORE_NAMES.length);
  assert.ok(progress.every(({ completed }) => completed === true));
  assert.deepEqual(indexedDB.openCalls, [{ name: DB_NAME, version: undefined }]);
});

test("restoreCorePortableRecords can resume only a complete matching store prefix", async () => {
  const { inspectCorePortableRestoreProgress, restoreCorePortableRecords } = await loadApi();
  const database = new FakeDatabase();
  const indexedDB = new FakeIndexedDB(database);
  const snapshot = makeSnapshot({ projects: [{ id: "project-1", name: "Canvas" }], runs: [{ id: "run-1", projectId: "project-1" }] });
  const progress = [];
  await assert.rejects(restoreCorePortableRecords(snapshot, {
    indexedDB,
    digestBlob,
    onProgress: (value) => {
      progress.push(value);
      if (progress.length === 1) throw new Error("simulated interruption after commit");
    }
  }), /simulated interruption/);
  assert.deepEqual(storeRecords(database, "projects"), [{ id: "project-1", name: "Canvas" }]);
  await assert.rejects(restoreCorePortableRecords(snapshot, { indexedDB, digestBlob }), /必须为空|游标|默认空白画布/);
  const inspected = await inspectCorePortableRestoreProgress(snapshot, { indexedDB, digestBlob });
  assert.deepEqual(inspected.completedStores, ["projects", "assets"]);
  assert.equal(inspected.cursor.storePath, "core/records/assets.json");
  await assert.rejects(restoreCorePortableRecords(snapshot, {
    indexedDB,
    resumeCursor: { storePath: "core/records/runs.json", lastKey: "run-1", assetIndex: 0 },
    digestBlob
  }), /超前|不匹配/);
  assert.deepEqual(storeRecords(database, "runs"), []);

  const resumed = await restoreCorePortableRecords(snapshot, {
    indexedDB,
    resumeCursor: progress[0].cursor,
    digestBlob
  });

  assert.deepEqual(storeRecords(database, "projects"), [{ id: "project-1", name: "Canvas" }]);
  assert.deepEqual(storeRecords(database, "runs"), [{ id: "run-1", projectId: "project-1" }]);
  assert.deepEqual(resumed.restoredCounts.projects, 1);
  assert.deepEqual(resumed.restoredCounts.runs, 1);
});

test("clearCorePortableTarget clears only a fully verified transfer snapshot", async () => {
  const { clearCorePortableTarget, restoreCorePortableRecords } = await loadApi();
  const database = new FakeDatabase();
  const indexedDB = new FakeIndexedDB(database);
  const snapshot = makeSnapshot({ projects: [{ id: "project-1", name: "Canvas" }] });
  const restored = await restoreCorePortableRecords(snapshot, { indexedDB, digestBlob });

  const cleared = await clearCorePortableTarget({ indexedDB, snapshot, resumeCursor: restored.cursor });

  assert.equal(cleared.cleared, true);
  assert.deepEqual(cleared.clearedStores, STORE_NAMES);
  assert.ok(STORE_NAMES.every((name) => storeRecords(database, name).length === 0));

  const mismatch = await restoreCorePortableRecords(snapshot, { indexedDB, digestBlob });
  database.stores.get("projects").records.set("project-1", { id: "project-1", name: "Changed" });
  await assert.rejects(clearCorePortableTarget({ indexedDB, snapshot, resumeCursor: mismatch.cursor }), /不匹配|不完整/);
  assert.deepEqual(storeRecords(database, "projects"), [{ id: "project-1", name: "Changed" }]);
});

test("portable restore and clear require the short Core write permit while ordinary Core writes stay blocked", async () => {
  const { clearCorePortableTarget, restoreCorePortableRecords } = await loadApi();
  const storage = new FakeStorage();
  const gate = coreWriteGateApi.createCoreWriteGate({ IDBDatabase: FakeDatabase, storage });
  const database = new FakeDatabase();
  const indexedDB = new FakeIndexedDB(database);
  const snapshot = makeSnapshot({ projects: [{ id: "project-locked", name: "Canvas" }] });
  await gate.begin("transfer-core-permit");
  gate.confirmStarted("transfer-core-permit");

  await assert.rejects(restoreCorePortableRecords(snapshot, { indexedDB, digestBlob }), /正在备份或恢复/);
  assert.deepEqual(storeRecords(database, "projects"), []);

  const writePermit = (work) => gate.withPortableWritePermit("transfer-core-permit", work);
  const restored = await restoreCorePortableRecords(snapshot, { indexedDB, digestBlob, writePermit });
  assert.deepEqual(storeRecords(database, "projects"), snapshot.recordFiles[0].records);
  await assert.rejects(clearCorePortableTarget({ indexedDB, snapshot, resumeCursor: restored.cursor, digestBlob }), /正在备份或恢复/);
  await clearCorePortableTarget({ indexedDB, snapshot, resumeCursor: restored.cursor, digestBlob, writePermit });
  assert.deepEqual(storeRecords(database, "projects"), []);
  assert.throws(() => database.transaction("projects", "readwrite"), { name: "InvalidStateError" });
  await gate.releaseTerminal("transfer-core-permit", "abandoned");
  const reopened = await new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME);
    request.onsuccess = () => resolve(request.result);
  });
  assert.doesNotThrow(() => reopened.transaction("projects", "readwrite"));
  gate.dispose();
});

test("blank-target check allows only the exact default empty canvas and returns its preserved row", async () => {
  const { assertCorePortableTargetEmpty } = await loadApi();
  const starter = initialBlankProject();
  const database = new FakeDatabase();
  database.stores.get("projects").records.set(starter.id, clone(starter));

  const target = await assertCorePortableTargetEmpty({ indexedDB: new FakeIndexedDB(database) });
  assert.deepEqual(target.preservedStarterProject, starter);

  const withAsset = new FakeDatabase();
  withAsset.stores.get("projects").records.set(starter.id, clone(starter));
  withAsset.stores.get("assets").records.set("asset-1", { id: "asset-1", blob: new Blob(["x"], { type: "image/png" }), createdAt: 1 });
  await assert.rejects(assertCorePortableTargetEmpty({ indexedDB: new FakeIndexedDB(withAsset) }), /必须为空|已有资料/);

  const withContent = new FakeDatabase();
  withContent.stores.get("projects").records.set(starter.id, { ...starter, graph: { nodes: [{ id: "node-1" }], edges: [] } });
  await assert.rejects(assertCorePortableTargetEmpty({ indexedDB: new FakeIndexedDB(withContent) }), /空白|默认/);

  const withAnotherProject = new FakeDatabase();
  withAnotherProject.stores.get("projects").records.set(starter.id, clone(starter));
  withAnotherProject.stores.get("projects").records.set("project-other", { id: "project-other", name: "另一张画布" });
  await assert.rejects(assertCorePortableTargetEmpty({ indexedDB: new FakeIndexedDB(withAnotherProject) }), /必须为空|已有资料|只能保留/);
});

test("restore preserves the target starter, resumes only its exact row, and clears only imported records", async () => {
  const { assertCorePortableTargetEmpty, clearCorePortableTarget, inspectCorePortableRestoreProgress, restoreCorePortableRecords } = await loadApi();
  const starter = initialBlankProject();
  const archived = { id: "project-archive", name: "存档画布", graph: { nodes: [], edges: [] }, createdAt: 10, updatedAt: 11 };
  const database = new FakeDatabase();
  database.stores.get("projects").records.set(starter.id, clone(starter));
  const indexedDB = new FakeIndexedDB(database);
  const snapshot = makeSnapshot({ projects: [archived] });
  const target = await assertCorePortableTargetEmpty({ indexedDB, snapshot });
  const progress = [];

  await assert.rejects(restoreCorePortableRecords(snapshot, {
    indexedDB, digestBlob, preservedStarterProject: target.preservedStarterProject,
    onProgress: (entry) => { progress.push(entry); if (progress.length === 1) throw new Error("interrupt after projects"); }
  }), /interrupt after projects/);
  assert.deepEqual(storeRecords(database, "projects"), [starter, archived]);
  assert.equal(progress[0].cursor.storePath, "core/records/settings.json");
  assert.equal(progress[0].cursor.lastKey, null);

  const resumedProgress = await inspectCorePortableRestoreProgress(snapshot, {
    indexedDB, digestBlob, preservedStarterProject: starter
  });
  assert.equal(resumedProgress.cursor.storePath, "core/records/settings.json");
  const resumed = await restoreCorePortableRecords(snapshot, {
    indexedDB, digestBlob, preservedStarterProject: starter, resumeCursor: progress[0].cursor
  });
  assert.equal((await inspectCorePortableRestoreProgress(snapshot, { indexedDB, digestBlob, preservedStarterProject: starter })).complete, true);
  assert.deepEqual(storeRecords(database, "projects"), [starter, archived]);

  database.stores.get("projects").records.set(starter.id, { ...starter, updatedAt: starter.updatedAt + 1 });
  await assert.rejects(inspectCorePortableRestoreProgress(snapshot, {
    indexedDB, digestBlob, preservedStarterProject: starter
  }), /不匹配|保留|starter|默认/i);
  database.stores.get("projects").records.set(starter.id, clone(starter));

  const cleared = await clearCorePortableTarget({ indexedDB, snapshot, preservedStarterProject: starter, resumeCursor: resumed.cursor, digestBlob });
  assert.equal(cleared.cleared, true);
  assert.deepEqual(storeRecords(database, "projects"), [starter]);
  assert.ok(STORE_NAMES.filter((name) => name !== "projects").every((name) => storeRecords(database, name).length === 0));
});

test("a target project ID collision is accepted only when the backup row is byte-for-byte equivalent", async () => {
  const { assertCorePortableTargetEmpty } = await loadApi();
  const starter = initialBlankProject();
  const matching = new FakeDatabase();
  matching.stores.get("projects").records.set(starter.id, clone(starter));
  const sameSnapshot = makeSnapshot({ projects: [clone(starter)] });
  const target = await assertCorePortableTargetEmpty({ indexedDB: new FakeIndexedDB(matching), snapshot: sameSnapshot });
  assert.deepEqual(target.preservedStarterProject, starter);

  const conflict = new FakeDatabase();
  conflict.stores.get("projects").records.set(starter.id, clone(starter));
  const conflictingSnapshot = makeSnapshot({ projects: [{ ...starter, name: "不同画布" }] });
  await assert.rejects(assertCorePortableTargetEmpty({ indexedDB: new FakeIndexedDB(conflict), snapshot: conflictingSnapshot }), /ID|编号|冲突|不匹配/);
  assert.deepEqual(storeRecords(conflict, "projects"), [starter]);
});

test("restoreCorePortableRecords writes and checkpoints assets one at a time", async () => {
  const { restoreCorePortableRecords } = await loadApi();
  const database = new FakeDatabase();
  const indexedDB = new FakeIndexedDB(database);
  const { snapshot, blobs } = await makeTwoAssetSnapshot();
  const readOrder = [];
  const progress = [];
  let activeReads = 0;
  let maxActiveReads = 0;

  await restoreCorePortableRecords(snapshot, {
    indexedDB,
    digestBlob,
    readAsset: async (assetPath, context) => {
      activeReads += 1;
      maxActiveReads = Math.max(maxActiveReads, activeReads);
      readOrder.push([assetPath, context.assetId]);
      await Promise.resolve();
      activeReads -= 1;
      return blobs.get(context.assetId);
    },
    onProgress: (value) => progress.push(value)
  });

  assert.deepEqual(readOrder, [
    ["core/assets/00000001.blob", "asset-1"],
    ["core/assets/00000002.blob", "asset-2"]
  ]);
  assert.equal(maxActiveReads, 1);
  assert.deepEqual(progress.filter(({ storePath }) => storePath === "core/records/assets.json").map(({ cursor }) => [cursor.lastKey, cursor.assetIndex]), [
    ["asset-1", 1],
    ["asset-2", 2]
  ]);
  assert.deepEqual(storeRecords(database, "assets").map(({ id }) => id), ["asset-1", "asset-2"]);
});

test("restoreCorePortableRecords resumes after the first committed asset", async () => {
  const { inspectCorePortableRestoreProgress, restoreCorePortableRecords } = await loadApi();
  const database = new FakeDatabase();
  const indexedDB = new FakeIndexedDB(database);
  const { snapshot, blobs } = await makeTwoAssetSnapshot();
  const firstReads = [];
  let savedCursor = null;

  await assert.rejects(restoreCorePortableRecords(snapshot, {
    indexedDB,
    digestBlob,
    readAsset: async (assetPath, context) => {
      firstReads.push(context.assetId);
      return blobs.get(context.assetId);
    },
    onProgress: ({ storePath, cursor }) => {
      if (storePath === "core/records/assets.json" && cursor.assetIndex === 1) {
        savedCursor = cursor;
        throw new Error("simulated interruption after first asset");
      }
    }
  }), /simulated interruption/);

  assert.deepEqual(firstReads, ["asset-1"]);
  const inspected = await inspectCorePortableRestoreProgress(snapshot, { indexedDB, digestBlob });
  assert.equal(inspected.cursor.storePath, "core/records/assets.json");
  assert.equal(inspected.cursor.lastKey, "asset-1");
  assert.equal(inspected.assetIndex, 1);

  const resumedReads = [];
  await restoreCorePortableRecords(snapshot, {
    indexedDB,
    resumeCursor: savedCursor,
    digestBlob,
    readAsset: async (assetPath, context) => {
      resumedReads.push(context.assetId);
      return blobs.get(context.assetId);
    }
  });

  assert.deepEqual(resumedReads, ["asset-2"]);
  assert.deepEqual(storeRecords(database, "assets").map(({ id }) => id), ["asset-1", "asset-2"]);
});

test("restore rejects out-of-order or damaged asset prefixes before extending them", async () => {
  const { inspectCorePortableRestoreProgress, restoreCorePortableRecords } = await loadApi();
  const { snapshot, blobs } = await makeTwoAssetSnapshot();
  const outOfOrderDatabase = new FakeDatabase();
  outOfOrderDatabase.stores.get("assets").records.set("asset-2", {
    id: "asset-2", createdAt: 2, blob: blobs.get("asset-2")
  });
  await assert.rejects(inspectCorePortableRestoreProgress(snapshot, {
    indexedDB: new FakeIndexedDB(outOfOrderDatabase), digestBlob
  }), /前缀|不匹配|不完整/);

  const damagedDatabase = new FakeDatabase();
  const indexedDB = new FakeIndexedDB(damagedDatabase);
  await assert.rejects(restoreCorePortableRecords(snapshot, {
    indexedDB,
    digestBlob,
    readAsset: async (_assetPath, context) => context.assetId === "asset-1"
      ? new Blob(["wrong image"], { type: "image/png" })
      : blobs.get(context.assetId)
  }), /SHA-256/);
  assert.deepEqual(storeRecords(damagedDatabase, "assets"), []);
});

test("clearCorePortableTarget removes only a verified partial asset prefix", async () => {
  const { clearCorePortableTarget, restoreCorePortableRecords } = await loadApi();
  const database = new FakeDatabase();
  const indexedDB = new FakeIndexedDB(database);
  const { snapshot, blobs } = await makeTwoAssetSnapshot();
  let savedCursor = null;
  await assert.rejects(restoreCorePortableRecords(snapshot, {
    indexedDB,
    digestBlob,
    readAsset: async (_assetPath, context) => blobs.get(context.assetId),
    onProgress: ({ storePath, cursor }) => {
      if (storePath === "core/records/assets.json" && cursor.assetIndex === 1) {
        savedCursor = cursor;
        throw new Error("stop after one asset");
      }
    }
  }), /stop after one asset/);
  const cleared = await clearCorePortableTarget({ indexedDB, snapshot, resumeCursor: savedCursor, digestBlob });
  assert.equal(cleared.cleared, true);
  assert.deepEqual(storeRecords(database, "assets"), []);

  database.stores.get("assets").records.set("asset-2", { id: "asset-2", createdAt: 2, blob: blobs.get("asset-2") });
  await assert.rejects(clearCorePortableTarget({ indexedDB, snapshot, resumeCursor: savedCursor, digestBlob }), /前缀|不匹配|不完整/);
  assert.equal(database.stores.get("assets").records.has("asset-2"), true);
});

test("restoreCorePortableRecords rejects mismatched nonempty data before writing", async () => {
  const { restoreCorePortableRecords } = await loadApi();
  const database = new FakeDatabase();
  database.stores.get("projects").records.set("other-project", { id: "other-project" });
  const snapshot = makeSnapshot({ projects: [{ id: "project-1" }] });

  await assert.rejects(restoreCorePortableRecords(snapshot, { indexedDB: new FakeIndexedDB(database), digestBlob }), /不匹配|空/);
  assert.deepEqual(storeRecords(database, "projects"), [{ id: "other-project" }]);
});

test("restoreCorePortableRecords validates JSON and asset references before modifying the target", async () => {
  const { restoreCorePortableRecords } = await loadApi();
  const blob = new Blob(["bytes"], { type: "image/png" });
  const database = new FakeDatabase();
  const indexedDB = new FakeIndexedDB(database);
  const missingAsset = makeSnapshot({ projects: [{ id: "project-1", graph: { nodes: [{ kind: "image", assetId: "missing" }] } }] });
  await assert.rejects(restoreCorePortableRecords(missingAsset, { indexedDB, digestBlob }), /asset|素材|资源|引用/i);
  assert.deepEqual(storeRecords(database, "projects"), []);

  const invalidJson = makeSnapshot({ projects: [{ id: "project-1", createdAt: new Date(0) }] });
  await assert.rejects(restoreCorePortableRecords(invalidJson, { indexedDB, digestBlob }), /JSON|普通/);

  const invalidHash = makeSnapshot({ assets: [{ id: "asset-1", blobRef: "core/assets/00000001.blob" }] });
  invalidHash.assets = [{ assetId: "asset-1", path: "core/assets/00000001.blob", mimeType: "image/png", size: blob.size, sha256: "0".repeat(64) }];
  await assert.rejects(restoreCorePortableRecords(invalidHash, {
    indexedDB,
    readAsset: async () => blob,
    digestBlob
  }), /SHA|校验|hash|摘要/i);
  assert.deepEqual(storeRecords(database, "assets"), []);
  assert.deepEqual(storeRecords(database, "projects"), []);
});
