"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const adapterPath = pathToFileURL(path.join(__dirname, "..", "renderer", "canvas", "workbench", "services", "creativeFlowRunStoreAdapter.mjs"));

let adapterModule;
async function loadAdapter() {
  adapterModule ||= await import(adapterPath);
  return adapterModule;
}

function clone(value) {
  return value === null || value === undefined ? value : structuredClone(value);
}

function makeRun() {
  return {
    runId: "creative-flow-run-one",
    projectId: "project-one",
    flowId: "flow-one",
    flowRevision: 3,
    snapshot: { graph: { flowId: "flow-one", nodes: [] }, topologicalOrder: [], inputSummary: {} },
    status: "ready",
    paused: false,
    currentNodeId: null,
    nodes: [{ nodeId: "generation-one", type: "image-generation", status: "pending", attempt: 0 }],
    createdAt: 10,
    updatedAt: 10
  };
}

function createRunsFacade(seed = null) {
  const records = new Map(seed ? [[seed.id, clone(seed)]] : []);
  const updates = [];
  return {
    updates,
    records,
    async createRun(record) {
      if (records.has(record.id)) throw new Error("duplicate id");
      records.set(record.id, clone(record));
      return clone(record);
    },
    async getRun(id) {
      return clone(records.get(id) || null);
    },
    async updateRun(id, expectedRevision, patch) {
      const current = records.get(id);
      if (!current) throw Object.assign(new Error("missing run"), { name: "NotFoundError" });
      if (current.revision !== expectedRevision) throw Object.assign(new Error("stale revision"), { name: "ConflictError" });
      updates.push({ id, expectedRevision, patch: clone(patch) });
      const next = { ...current, ...clone(patch), revision: expectedRevision + 1 };
      records.set(id, next);
      return clone(next);
    }
  };
}

test("maps service runs into creative facade records and hides database metadata", async () => {
  const { createCreativeFlowRunStoreAdapter } = await loadAdapter();
  const facade = createRunsFacade();
  const port = createCreativeFlowRunStoreAdapter({ runs: facade });
  const serviceRun = makeRun();

  const created = await port.createRun(serviceRun);
  assert.equal(facade.records.get(serviceRun.runId).id, serviceRun.runId);
  assert.equal(facade.records.get(serviceRun.runId).revision, 1);
  assert.equal(created.runId, serviceRun.runId);
  assert.equal(Object.hasOwn(created, "id"), false);
  assert.equal(Object.hasOwn(created, "revision"), false);

  const loaded = await port.getRun(serviceRun.runId);
  assert.deepEqual(loaded, serviceRun);
  assert.equal(Object.hasOwn(loaded, "id"), false);
  assert.equal(Object.hasOwn(loaded, "revision"), false);
});

test("reads revision, writes the complete service payload with CAS, and returns the clean run", async () => {
  const { createCreativeFlowRunStoreAdapter } = await loadAdapter();
  const serviceRun = makeRun();
  const facade = createRunsFacade({ ...serviceRun, id: serviceRun.runId, revision: 1 });
  const port = createCreativeFlowRunStoreAdapter({ runs: facade });
  const updated = await port.updateRun(serviceRun.runId, (current) => ({
    ...current,
    status: "running",
    updatedAt: 11,
    nodes: [{ ...current.nodes[0], status: "running", attempt: 1 }]
  }));

  assert.deepEqual(facade.updates, [{
    id: serviceRun.runId,
    expectedRevision: 1,
    patch: { ...serviceRun, status: "running", updatedAt: 11, nodes: [{ ...serviceRun.nodes[0], status: "running", attempt: 1 }] }
  }]);
  assert.equal(facade.records.get(serviceRun.runId).revision, 2);
  assert.equal(updated.status, "running");
  assert.equal(updated.nodes[0].attempt, 1);
  assert.equal(Object.hasOwn(updated, "id"), false);
  assert.equal(Object.hasOwn(updated, "revision"), false);
});

test("does not invoke the updater when the run is missing and does not persist an undefined update", async () => {
  const { createCreativeFlowRunStoreAdapter } = await loadAdapter();
  const facade = createRunsFacade();
  const port = createCreativeFlowRunStoreAdapter({ runs: facade });
  let calls = 0;

  assert.equal(await port.getRun("missing-run"), null);
  assert.equal(await port.updateRun("missing-run", () => { calls += 1; return {}; }), null);
  assert.equal(await port.updateRun("still-missing", () => { calls += 1; return undefined; }), null);
  assert.equal(calls, 0);

  const serviceRun = makeRun();
  facade.records.set(serviceRun.runId, { ...serviceRun, id: serviceRun.runId, revision: 1 });
  const unchanged = await port.updateRun(serviceRun.runId, (current) => {
    calls += 1;
    current.status = "mutated without commit";
    return undefined;
  });
  assert.equal(calls, 1);
  assert.deepEqual(unchanged, serviceRun);
  assert.equal(facade.records.get(serviceRun.runId).status, "ready");
  assert.equal(facade.updates.length, 0);
});

test("propagates stale revision conflicts without rerunning updater callbacks", async () => {
  const { createCreativeFlowRunStoreAdapter } = await loadAdapter();
  const serviceRun = makeRun();
  const facade = createRunsFacade({ ...serviceRun, id: serviceRun.runId, revision: 2 });
  const originalGet = facade.getRun;
  facade.getRun = async (id) => ({ ...await originalGet(id), revision: 1 });
  const port = createCreativeFlowRunStoreAdapter({ runs: facade });
  let calls = 0;

  await assert.rejects(port.updateRun(serviceRun.runId, (current) => {
    calls += 1;
    return { ...current, status: "running" };
  }), { name: "ConflictError" });
  assert.equal(calls, 1);
  assert.equal(facade.records.get(serviceRun.runId).revision, 2);
  assert.equal(facade.updates.length, 0);
});

test("two concurrent updates use the same observed revision and expose one CAS conflict", async () => {
  const { createCreativeFlowRunStoreAdapter } = await loadAdapter();
  const serviceRun = makeRun();
  const facade = createRunsFacade({ ...serviceRun, id: serviceRun.runId, revision: 1 });
  const originalGet = facade.getRun;
  let reads = 0;
  let releaseReads;
  const bothRead = new Promise((resolve) => { releaseReads = resolve; });
  facade.getRun = async (id) => {
    const snapshot = await originalGet(id);
    reads += 1;
    if (reads === 2) releaseReads();
    await bothRead;
    return snapshot;
  };
  const port = createCreativeFlowRunStoreAdapter({ runs: facade });
  let updaterCalls = 0;
  const update = (status) => port.updateRun(serviceRun.runId, (current) => {
    updaterCalls += 1;
    return { ...current, status };
  });

  const results = await Promise.allSettled([update("running"), update("paused")]);
  assert.equal(results.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(results.filter(({ status, reason }) => status === "rejected" && reason?.name === "ConflictError").length, 1);
  assert.equal(updaterCalls, 2);
  assert.equal(facade.records.get(serviceRun.runId).revision, 2);
  assert.equal(facade.updates.length, 1);
});
