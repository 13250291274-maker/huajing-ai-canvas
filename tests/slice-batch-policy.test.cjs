const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "renderer", "canvas", "sliceBatchPolicy.js");
const source = fs.existsSync(sourcePath) ? fs.readFileSync(sourcePath, "utf8") : "";
const canvasHtml = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "index.html"), "utf8");
const lazyLoader = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "lazyLoader.js"), "utf8");

function loadPolicy() {
  const policyModule = { exports: {} };
  const context = { module: policyModule, URLSearchParams };
  vm.runInNewContext(source, context, { filename: "sliceBatchPolicy.js" });
  return policyModule.exports;
}

function batch() {
  return {
    id: "batch-1",
    projectId: "project-1",
    sourceNodeId: "image-source",
    sourceWidth: 100,
    sourceHeight: 80,
    rows: 1,
    cols: 2,
    tiles: [
      { taskId: "task-left", sliceNodeId: "slice-left", row: 0, column: 0, rect: { x: 0, y: 0, width: 50, height: 80 } },
      { taskId: "task-right", sliceNodeId: "slice-right", row: 0, column: 1, rect: { x: 50, y: 0, width: 50, height: 80 } }
    ]
  };
}

test("normalizes and stores a complete, bounded refinement batch", () => {
  const policy = loadPolicy();
  assert.equal(typeof policy.normalizeBatch, "function");
  assert.equal(typeof policy.upsertBatch, "function");
  const project = { id: "project-1", graph: { nodes: [] }, sliceRefinementBatches: [] };

  const updated = policy.upsertBatch(project, batch());

  assert.equal(updated.sliceRefinementBatches.length, 1);
  assert.equal(updated.sliceRefinementBatches[0].tiles.length, 2);
  assert.equal(project.sliceRefinementBatches.length, 0);
});

test("rejects duplicate tile positions, out-of-bounds crops, and mismatched batch identity", () => {
  const policy = loadPolicy();
  const duplicate = batch();
  duplicate.tiles[1].column = 0;
  assert.throws(() => policy.normalizeBatch(duplicate), /切片|网格|位置/);

  const outOfBounds = batch();
  outOfBounds.tiles[1].rect.x = 60;
  assert.throws(() => policy.normalizeBatch(outOfBounds), /裁切|范围|尺寸/);

  assert.throws(() => policy.normalizeBatch({ ...batch(), projectId: "other-project" }, "project-1"), /项目/);
});

test("reads saved image assets only from the exact task's current run and delivery", () => {
  const policy = loadPolicy();
  assert.equal(typeof policy.getTileSnapshot, "function");
  const project = {
    id: "project-1",
    ...{ sliceRefinementBatches: [batch()] },
    graph: {
      nodes: [
        { id: "task-left", kind: "task", status: "completed", lastRunId: "run-left", lastDeliveryId: "delivery-left" },
        { id: "task-right", kind: "task", status: "generating", lastRunId: "run-right", lastDeliveryId: "delivery-right" },
        { id: "result-left-1", kind: "result", taskId: "task-left", assetId: "asset-first", runId: "run-left", deliveryId: "delivery-left" },
        { id: "result-other", kind: "result", taskId: "task-unrelated", assetId: "asset-wrong" },
        { id: "result-left-2", kind: "result", taskId: "task-left", assetId: "asset-second", runId: "run-left", deliveryId: "delivery-left" }
      ]
    }
  };

  assert.deepEqual(JSON.parse(JSON.stringify(policy.getTileSnapshot(project, "batch-1", "task-left").assetIds)), ["asset-first", "asset-second"]);
  assert.deepEqual(JSON.parse(JSON.stringify(policy.getTileSnapshot(project, "batch-1", "task-right").assetIds)), []);
  assert.equal(policy.getTileSnapshot(project, "batch-1", "task-unrelated"), null);
});

test("resolves the selected canvas project before a deep-link query fallback", () => {
  const policy = loadPolicy();

  assert.equal(policy.resolveProjectId("project-selected", "?projectId=project-from-url"), "project-selected");
  assert.equal(policy.resolveProjectId("", "?projectId=project-from-url"), "project-from-url");
  assert.equal(policy.resolveProjectId("", ""), "");
});

test("loads the batch policy in the canvas renderer before the slice tool", () => {
  const policyScript = canvasHtml.indexOf('<script src="./sliceBatchPolicy.js"></script>');
  const lazyLoaderScript = canvasHtml.indexOf('<script src="./lazyLoader.js"></script>');

  assert.ok(policyScript >= 0);
  assert.ok(lazyLoaderScript > policyScript);
  assert.match(lazyLoader, /sliceTool\.js/);
});

test("exposes an in-progress task's saved image only when it matches the current run and delivery", () => {
  const policy = loadPolicy();
  const project = {
    id: "project-1",
    sliceRefinementBatches: [batch()],
    graph: {
      nodes: [
        { id: "task-left", kind: "task", status: "completed", lastRunId: "run-current", lastDeliveryId: "delivery-current" },
        { id: "task-right", kind: "task", status: "generating", lastRunId: "run-right", lastDeliveryId: "delivery-right" },
        { id: "result-old", kind: "result", taskId: "task-left", assetId: "asset-old", runId: "run-old", deliveryId: "delivery-old" },
        { id: "result-current", kind: "result", taskId: "task-left", assetId: "asset-current", runId: "run-current", deliveryId: "delivery-current" },
        { id: "result-right", kind: "result", taskId: "task-right", assetId: "asset-right", runId: "run-right", deliveryId: "delivery-right" }
      ]
    }
  };

  assert.deepEqual(JSON.parse(JSON.stringify(policy.getTileSnapshot(project, "batch-1", "task-left").assetIds)), ["asset-current"]);
  assert.deepEqual(JSON.parse(JSON.stringify(policy.getTileSnapshot(project, "batch-1", "task-right").assetIds)), ["asset-right"]);
});

test("leaves a retrying tile without a usable previous-run image", () => {
  const policy = loadPolicy();
  const project = {
    id: "project-1",
    sliceRefinementBatches: [batch()],
    graph: {
      nodes: [
        { id: "task-left", kind: "task", status: "queued", lastRunId: "run-new", lastDeliveryId: "delivery-old" },
        { id: "result-old", kind: "result", taskId: "task-left", assetId: "asset-old", runId: "run-old", deliveryId: "delivery-old" }
      ]
    }
  };

  assert.deepEqual(JSON.parse(JSON.stringify(policy.getTileSnapshot(project, "batch-1", "task-left").assetIds)), []);
});

test("removes only the requested completed or abandoned batch", () => {
  const policy = loadPolicy();
  assert.equal(typeof policy.removeBatch, "function");
  const project = { id: "project-1", sliceRefinementBatches: [batch(), { ...batch(), id: "batch-2" }] };

  const updated = policy.removeBatch(project, "batch-1");

  assert.deepEqual(updated.sliceRefinementBatches.map((item) => item.id), ["batch-2"]);
  assert.equal(project.sliceRefinementBatches.length, 2);
});
