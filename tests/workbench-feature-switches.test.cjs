const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const featureSwitchesPath = path.join(process.cwd(), "renderer", "canvas", "workbench", "services", "featureSwitches.mjs");

async function loadFactory() {
  return (await import(pathToFileURL(featureSwitchesPath))).createWorkbenchFeatureSwitches;
}

function createStorage(initial = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    getItem(key) { return entries.has(key) ? entries.get(key) : null; },
    setItem(key, value) { entries.set(key, value); }
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("feature switches use true defaults and restore independently persisted settings", async () => {
  const createWorkbenchFeatureSwitches = await loadFactory();
  const storage = createStorage();
  const switches = createWorkbenchFeatureSwitches({ storage, defaults: { newExporter: false } });

  assert.deepEqual(switches.getSettings(), {
    workbench: true,
    batchPlanner: true,
    workflowRunner: true,
    assetLibrary: true,
    newExporter: false,
    refinementRunner: true,
    compositionEngine: true
  });

  await switches.setEnabled("batchPlanner", false);
  const [key] = storage.entries.keys();
  assert.match(key, /v1/i, "the persisted setting key should be versioned");
  assert.deepEqual(JSON.parse(storage.entries.get(key)), {
    workbench: true,
    batchPlanner: false,
    workflowRunner: true,
    assetLibrary: true,
    newExporter: false,
    refinementRunner: true,
    compositionEngine: true
  });

  const restored = createWorkbenchFeatureSwitches({ storage, defaults: { batchPlanner: true } });
  assert.equal(restored.isEnabled("batchPlanner"), false);
  assert.equal(restored.isEnabled("workflowRunner"), true);
  assert.equal(restored.isEnabled("newExporter"), false);
});

test("disabling a child closes its producer gate immediately and drains accepted work", async () => {
  const createWorkbenchFeatureSwitches = await loadFactory();
  const switches = createWorkbenchFeatureSwitches({ storage: createStorage() });
  const gate = deferred();
  const started = deferred();
  let calls = 0;
  const accepted = switches.withProducer("assetLibrary", async () => {
    calls += 1;
    started.resolve();
    await gate.promise;
    return "finished";
  });
  await started.promise;

  let drained = false;
  const disabling = switches.setEnabled("assetLibrary", false).then(() => { drained = true; });
  assert.equal(switches.isEnabled("assetLibrary"), false);
  assert.equal(drained, false);
  await assert.rejects(switches.withProducer("assetLibrary", () => { calls += 1; }), /disabled/i);
  assert.equal(calls, 1);

  gate.resolve();
  assert.equal(await accepted, "finished");
  await disabling;
  assert.equal(drained, true);
});

test("disabling the parent drains every child producer and preserves child choices", async () => {
  const createWorkbenchFeatureSwitches = await loadFactory();
  const switches = createWorkbenchFeatureSwitches({ storage: createStorage() });
  const plannerGate = deferred();
  const exporterGate = deferred();
  const plannerStarted = deferred();
  const exporterStarted = deferred();
  let calls = 0;
  const planner = switches.withProducer("batchPlanner", async () => {
    calls += 1;
    plannerStarted.resolve();
    await plannerGate.promise;
  });
  const exporter = switches.withProducer("newExporter", async () => {
    calls += 1;
    exporterStarted.resolve();
    await exporterGate.promise;
  });
  await Promise.all([plannerStarted.promise, exporterStarted.promise]);

  await switches.setEnabled("workflowRunner", false);
  let drained = false;
  const disabling = switches.setEnabled("workbench", false).then(() => { drained = true; });
  assert.equal(switches.isEnabled("workbench"), false);
  for (const feature of ["batchPlanner", "workflowRunner", "assetLibrary", "newExporter", "refinementRunner", "compositionEngine"]) {
    assert.equal(switches.isEnabled(feature), false);
    await assert.rejects(switches.withProducer(feature, () => { calls += 1; }), /disabled/i);
  }
  assert.equal(calls, 2);
  assert.equal(drained, false);

  plannerGate.resolve();
  await planner;
  assert.equal(drained, false, "parent disable waits for every accepted child producer");
  exporterGate.resolve();
  await Promise.all([exporter, disabling]);
  assert.equal(drained, true);

  await switches.setEnabled("workbench", true);
  assert.equal(switches.isEnabled("batchPlanner"), true);
  assert.equal(switches.isEnabled("workflowRunner"), false);
  assert.equal(switches.isEnabled("assetLibrary"), true);
  assert.equal(switches.isEnabled("newExporter"), true);
  assert.equal(switches.isEnabled("refinementRunner"), true);
  assert.equal(switches.isEnabled("compositionEngine"), true);
});

test("a child disable only waits for that child's producers", async () => {
  const createWorkbenchFeatureSwitches = await loadFactory();
  const switches = createWorkbenchFeatureSwitches({ storage: createStorage() });
  const plannerGate = deferred();
  const exporterGate = deferred();
  const plannerStarted = deferred();
  const exporterStarted = deferred();
  const planner = switches.withProducer("batchPlanner", async () => {
    plannerStarted.resolve();
    await plannerGate.promise;
  });
  const exporter = switches.withProducer("newExporter", async () => {
    exporterStarted.resolve();
    await exporterGate.promise;
  });
  await Promise.all([plannerStarted.promise, exporterStarted.promise]);

  let drained = false;
  const disabling = switches.setEnabled("batchPlanner", false).then(() => { drained = true; });
  assert.equal(switches.isEnabled("batchPlanner"), false);
  assert.equal(switches.isEnabled("newExporter"), true);
  plannerGate.resolve();
  await planner;
  await disabling;
  assert.equal(drained, true);
  assert.equal(switches.isEnabled("newExporter"), true);

  exporterGate.resolve();
  await exporter;
});

test("refinement and composition switches independently stop new work and drain accepted work", async () => {
  const createWorkbenchFeatureSwitches = await loadFactory();
  const switches = createWorkbenchFeatureSwitches({ storage: createStorage() });
  const gate = deferred();
  const started = deferred();
  const accepted = switches.withProducer("compositionEngine", async () => {
    started.resolve();
    await gate.promise;
  });
  await started.promise;

  let drained = false;
  const disabling = switches.setEnabled("compositionEngine", false).then(() => { drained = true; });
  assert.equal(switches.isEnabled("compositionEngine"), false);
  assert.equal(switches.isEnabled("refinementRunner"), true);
  await assert.rejects(switches.withProducer("compositionEngine", () => assert.fail("disabled composition ran")), /disabled/i);
  assert.equal(drained, false);
  gate.resolve();
  await Promise.all([accepted, disabling]);
  assert.equal(drained, true);
});

test("shutdown freezes every producer without changing saved settings and drains accepted work", async () => {
  const createWorkbenchFeatureSwitches = await loadFactory();
  const storage = createStorage();
  const switches = createWorkbenchFeatureSwitches({ storage });
  const before = switches.getSettings();
  const gate = deferred();
  const started = deferred();
  const accepted = switches.withProducer("refinementRunner", async () => {
    started.resolve();
    await gate.promise;
    return "saved";
  });
  await started.promise;

  let drained = false;
  const shutdown = switches.freezeAndDrain().then(() => { drained = true; });
  assert.equal(switches.isEnabled("refinementRunner"), false);
  assert.equal(drained, false);
  assert.deepEqual(switches.getSettings(), before);
  await assert.rejects(switches.withProducer("assetLibrary", () => assert.fail("shutdown accepted new work")), /disabled|shutting down/i);
  gate.resolve();
  await Promise.all([accepted, shutdown]);
  assert.equal(drained, true);
  assert.deepEqual(switches.getSettings(), before);
  assert.equal(storage.entries.size, 0, "shutdown must not rewrite the user's feature preferences");
});

test("failed persistence while disabling remains fail-closed and drains accepted work", async () => {
  const createWorkbenchFeatureSwitches = await loadFactory();
  const gate = deferred();
  const started = deferred();
  const storage = {
    getItem() { return null; },
    setItem() { throw new Error("storage unavailable"); }
  };
  const switches = createWorkbenchFeatureSwitches({ storage });
  const accepted = switches.withProducer("newExporter", async () => {
    started.resolve();
    await gate.promise;
  });
  await started.promise;

  let settled = false;
  const disabling = switches.setEnabled("newExporter", false).finally(() => { settled = true; });
  assert.equal(switches.isEnabled("newExporter"), false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  gate.resolve();
  await accepted;
  await assert.rejects(disabling, /storage unavailable/);
  assert.equal(switches.isEnabled("newExporter"), false);
  await assert.rejects(switches.withProducer("newExporter", () => assert.fail("disabled producer ran")), /disabled/i);
});

test("subscriptions receive settings changes and can unsubscribe", async () => {
  const createWorkbenchFeatureSwitches = await loadFactory();
  const switches = createWorkbenchFeatureSwitches({ storage: createStorage() });
  const updates = [];
  const unsubscribe = switches.subscribe((settings) => updates.push(settings));

  await switches.setEnabled("assetLibrary", false);
  unsubscribe();
  await switches.setEnabled("workbench", false);

  assert.equal(updates.length, 1);
  assert.equal(updates[0].assetLibrary, false);
  assert.equal(updates[0].workbench, true);
  updates[0].assetLibrary = true;
  assert.equal(switches.isEnabled("assetLibrary"), false);
});

test("invalid feature names, toggle values, defaults, and listeners are rejected", async () => {
  const createWorkbenchFeatureSwitches = await loadFactory();
  const switches = createWorkbenchFeatureSwitches({ storage: createStorage() });

  assert.throws(() => switches.isEnabled("unknown"), /feature/i);
  await assert.rejects(switches.setEnabled("batchPlanner", "false"), /boolean/i);
  assert.throws(() => switches.subscribe(null), /listener/i);
  assert.throws(() => createWorkbenchFeatureSwitches({ storage: createStorage(), defaults: { unknown: true } }), /feature/i);
  assert.throws(() => createWorkbenchFeatureSwitches({ storage: createStorage(), defaults: { assetLibrary: 1 } }), /boolean/i);
  assert.throws(() => createWorkbenchFeatureSwitches({ storage: createStorage(), defaults: null }), /object/i);
});
