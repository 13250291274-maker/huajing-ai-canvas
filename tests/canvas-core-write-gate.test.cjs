const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const canvasRoot = path.join(__dirname, "..", "renderer", "canvas");
const gateContext = { module: { exports: {} }, DOMException };
gateContext.globalThis = gateContext;
vm.runInNewContext(fs.readFileSync(path.join(canvasRoot, "coreWriteGate.js"), "utf8"), gateContext);
const gateApi = gateContext.module.exports;
const gates = [];
test.afterEach(() => {
  while (gates.length) gates.pop().dispose();
});

class FakeStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

class FakeTransaction {
  listeners = new Map();
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }
  complete() { for (const listener of this.listeners.get("complete") || []) listener(); }
  abort() { for (const listener of this.listeners.get("abort") || []) listener(); }
}

class FakeDatabase {
  constructor(name) { this.name = name; }
  transaction(_stores, mode = "readonly") {
    this.lastTransaction = new FakeTransaction();
    this.lastMode = mode;
    return this.lastTransaction;
  }
}

function createJournalIndexedDb(records) {
  return {
    async databases() { return [{ name: "huajing-workbench", version: 3 }]; },
    open() {
      const request = {};
      queueMicrotask(() => {
        request.result = {
          objectStoreNames: { contains: (name) => name === "transferJournal" },
          transaction() {
            const transaction = {
              objectStore() {
                return { getAll() {
                  const read = {};
                  queueMicrotask(() => {
                    read.result = structuredClone(records);
                    read.onsuccess?.({ target: read });
                    transaction.oncomplete?.({ target: transaction });
                  });
                  return read;
                } };
              }
            };
            return transaction;
          },
          close() {}
        };
        request.onsuccess?.({ target: request });
      });
      return request;
    }
  };
}

function createGate({ storage = new FakeStorage(), initialLockId = null } = {}) {
  const api = gateApi.createCoreWriteGate({
    IDBDatabase: FakeDatabase,
    storage,
    startupPending: false
  });
  gates.push(api);
  if (initialLockId) storage.setItem(api.lockKey, JSON.stringify({ transferId: initialLockId, phase: "active" }));
  return { api, storage };
}

test("only blocks ordinary gpt-node-canvas readwrite transactions while a transfer is locked", async () => {
  const { api } = createGate();
  const coreDb = new FakeDatabase("gpt-node-canvas");
  const otherDb = new FakeDatabase("huajing-workbench");

  assert.doesNotThrow(() => coreDb.transaction(["projects"], "readonly"));
  assert.doesNotThrow(() => otherDb.transaction(["batches"], "readwrite"));
  await api.begin("transfer-a");
  assert.throws(() => coreDb.transaction(["projects"], "readwrite"), { name: "InvalidStateError" });
  assert.doesNotThrow(() => coreDb.transaction(["projects"], { mode: "readonly" }));
});

test("sets the persistent lock before draining pre-existing Core write transactions", async () => {
  const { api, storage } = createGate();
  const db = new FakeDatabase("gpt-node-canvas");
  const pending = db.transaction(["projects"], "readwrite");

  let resolved = false;
  const waiting = api.begin("transfer-drain").then(() => { resolved = true; });
  assert.deepEqual(JSON.parse(storage.getItem(api.lockKey)), { transferId: "transfer-drain", phase: "pending" });
  assert.throws(() => db.transaction(["assets"], "readwrite"), { name: "InvalidStateError" });
  await Promise.resolve();
  assert.equal(resolved, false);
  pending.complete();
  await waiting;
  assert.equal(resolved, true);
  assert.equal(api.getPendingWriteCount(), 0);
});

test("a delayed renderer asset save after IMPORT_CANVAS_IMAGE is drained or blocked by BEGIN", async () => {
  const { api } = createGate();
  const db = new FakeDatabase("gpt-node-canvas");
  const importReply = { status: "imported", dataUrl: "data:image/png;base64,AA==" };

  assert.equal(importReply.status, "imported");
  const saveStartedBeforeBegin = db.transaction(["assets", "projects"], "readwrite");
  let transferReady = false;
  const begin = api.begin("transfer-import-race").then(() => { transferReady = true; });
  await Promise.resolve();
  assert.equal(transferReady, false, "BEGIN must drain renderer saves already started from the import reply");
  saveStartedBeforeBegin.complete();
  await begin;
  api.confirmStarted("transfer-import-race");

  assert.throws(
    () => db.transaction(["assets", "projects"], "readwrite"),
    { name: "InvalidStateError" },
    "a delayed save from the same import reply must not start after BEGIN"
  );
});

test("portable write permit lasts only for its synchronous transaction-creation scope", async () => {
  const { api } = createGate();
  const db = new FakeDatabase("gpt-node-canvas");
  await api.begin("transfer-permit");
  api.confirmStarted("transfer-permit");

  const tx = api.withPortableWritePermit("transfer-permit", () => db.transaction(["assets"], "readwrite"));
  assert.ok(tx instanceof FakeTransaction);
  assert.throws(() => db.transaction(["assets"], "readwrite"), { name: "InvalidStateError" });
  await api.releaseTerminal("transfer-permit", "complete");
  assert.doesNotThrow(() => db.transaction(["assets"], "readwrite"));
});

test("a permit requires the active transfer and callbacks cannot bypass asynchronously", async () => {
  const { api } = createGate();
  const db = new FakeDatabase("gpt-node-canvas");
  await api.begin("transfer-a");
  api.confirmStarted("transfer-a");
  assert.throws(() => api.withPortableWritePermit("transfer-b", () => db.transaction(["assets"], "readwrite")));

  const later = api.withPortableWritePermit("transfer-a", async () => {
    await Promise.resolve();
    return db.transaction(["assets"], "readwrite");
  });
  await assert.rejects(later, { name: "InvalidStateError" });
});

test("a restarted gate stays locked until the journal confirms a terminal record", async () => {
  const storage = new FakeStorage();
  const { api: first } = createGate({ storage });
  await first.begin("transfer-restart");
  first.confirmStarted("transfer-restart");

  const { api: restarted } = createGate({ storage, initialLockId: "transfer-restart" });
  const db = new FakeDatabase("gpt-node-canvas");
  assert.throws(() => db.transaction(["projects"], "readwrite"), { name: "InvalidStateError" });
  assert.equal(restarted.reconcileJournal({ records: [], active: null }).status, "unavailable");
  assert.throws(() => db.transaction(["projects"], "readwrite"), { name: "InvalidStateError" });

  const result = restarted.reconcileJournal({
    records: [{ transferId: "transfer-restart", status: "complete" }],
    active: null
  });
  assert.equal(result.status, "terminal-cleared");
  assert.doesNotThrow(() => db.transaction(["projects"], "readwrite"));
});

test("a restarted pending marker clears only after a successful journal read proves BEGIN never committed", async () => {
  const storage = new FakeStorage();
  const { api: first } = createGate({ storage });
  await first.begin("transfer-pending-crash");
  first.dispose();

  const { api: restarted } = createGate({ storage });
  const db = new FakeDatabase("gpt-node-canvas");
  assert.throws(() => db.transaction(["projects"], "readwrite"), { name: "InvalidStateError" });
  assert.equal(restarted.reconcileJournal({ records: [], active: null }).status, "pending-cleared");
  assert.doesNotThrow(() => db.transaction(["projects"], "readwrite"));
});

test("journal read failure keeps startup writes fail-closed", async () => {
  const { api } = createGate();
  const storage = new FakeStorage();
  const fresh = gateApi.createCoreWriteGate({ IDBDatabase: FakeDatabase, storage, startupPending: true });
  gates.push(fresh);
  const db = new FakeDatabase("gpt-node-canvas");

  assert.throws(() => db.transaction(["projects"], "readwrite"), { name: "InvalidStateError" });
  fresh.failClosed(new Error("journal unavailable"));
  assert.throws(() => db.transaction(["projects"], "readwrite"), { name: "InvalidStateError" });
  assert.throws(() => fresh.withPortableWritePermit("transfer-a", () => db.transaction(["projects"], "readwrite")));
  assert.equal(api.getStatus().startupPending, false);
});

test("startup IndexedDB journal read errors are converted into a persistent fail-closed gate", async () => {
  const storage = new FakeStorage();
  const gate = gateApi.installCoreWriteGate({
    IDBDatabase: FakeDatabase,
    storage,
    indexedDB: { databases: async () => { throw new Error("journal unreadable"); } }
  });
  gates.push(gate);
  const result = await gate.ready;
  assert.equal(result.status, "unavailable");
  assert.equal(gate.getStatus().locked, true);
  assert.throws(() => new FakeDatabase("gpt-node-canvas").transaction(["projects"], "readwrite"), { name: "InvalidStateError" });
});

test("startup adopts a durable active journal marker before allowing any Core writes", async () => {
  const storage = new FakeStorage();
  const gate = gateApi.installCoreWriteGate({
    IDBDatabase: FakeDatabase,
    storage,
    indexedDB: createJournalIndexedDb([{ transferId: "transfer-restart-active", status: "in_progress" }])
  });
  gates.push(gate);
  const result = await gate.ready;
  assert.equal(result.status, "active");
  assert.deepEqual(JSON.parse(storage.getItem(gateApi.lockKey)), { transferId: "transfer-restart-active", phase: "active" });
  assert.throws(() => new FakeDatabase("gpt-node-canvas").transaction(["projects"], "readwrite"), { name: "InvalidStateError" });
});

test("the HTML gate loads before the dynamically started Core canvas bundle", () => {
  const html = fs.readFileSync(path.join(canvasRoot, "index.html"), "utf8");
  const entry = fs.readFileSync(path.join(canvasRoot, "workbench", "coreWriteGateEntry.mjs"), "utf8");
  const gateScript = html.indexOf("./coreWriteGate.js");
  const entryScript = html.indexOf("./workbench/coreWriteGateEntry.mjs");
  assert.ok(gateScript >= 0 && entryScript > gateScript);
  assert.match(entry, /await gate\.ready/);
  assert.ok(entry.indexOf("await import(\"\.\/\.\.\/assets\/index-DW_kZ87Q.js\")")
    < entry.indexOf("await import(\"\.\/bootstrap.mjs\")"));
  assert.match(entry, /if \(gate\.getStatus\(\)\.locked\)/);
  assert.match(entry, /await workbench\.open\(\)/);
  assert.match(entry, /workbench\?\.navigate\?\.\("backup"\)/);
  const bootstrap = fs.readFileSync(path.join(canvasRoot, "workbench", "bootstrap.mjs"), "utf8");
  assert.match(bootstrap, /windowObject\.location\?\.reload\?\.\(\)/, "terminal unlock must reload the canvas for startup writes");
  assert.match(bootstrap, /startupWasLocked && \(result\?\.status === "complete" \|\| result\?\.status === "abandoned"\)/,
    "ordinary new transfers must not reload an already initialized canvas");
  assert.match(bootstrap, /studioController && !activeTransfer && !gateLocked/, "locked startup must not restore running producers");
});
