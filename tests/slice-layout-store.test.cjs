const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const canvasRoot = path.join(__dirname, "..", "renderer", "canvas");

function loadModule(file, extras = {}) {
  const source = fs.readFileSync(path.join(canvasRoot, file), "utf8");
  const module = { exports: {} };
  vm.runInNewContext(source, { module, ...extras }, { filename: file });
  return module.exports;
}

test("places the stitched image after the rightmost result node for the completed batch", async () => {
  const batchPolicy = loadModule("sliceBatchPolicy.js");
  const sliceLayoutPolicy = loadModule("sliceLayoutPolicy.js");
  const nodes = [
    { id: "source", kind: "image", assetId: "source-asset", position: { x: 20, y: 30 } },
    { id: "slice-1", kind: "image", assetId: "slice-asset-1", position: { x: 500, y: 30 } },
    { id: "slice-2", kind: "image", assetId: "slice-asset-2", position: { x: 1420, y: 30 } },
    { id: "task-1", kind: "task", status: "completed", lastRunId: "run-1", lastDeliveryId: "delivery-1", position: { x: 500, y: 400 } },
    { id: "task-2", kind: "task", status: "completed", lastRunId: "run-2", lastDeliveryId: "delivery-2", position: { x: 1420, y: 400 } },
    { id: "result-1", kind: "result", taskId: "task-1", assetId: "asset-1", runId: "run-1", deliveryId: "delivery-1", position: { x: 1060, y: 400 } },
    { id: "result-2", kind: "result", taskId: "task-2", assetId: "asset-2", runId: "run-2", deliveryId: "delivery-2", position: { x: 1980, y: 400 } },
    { id: "stale-result", kind: "result", taskId: "task-2", assetId: "old-asset", runId: "old-run", deliveryId: "old-delivery", position: { x: 5000, y: 250 } }
  ];
  const project = { id: "project-1", graph: { nodes, edges: [] } };
  const projects = new Map([[project.id, project]]);
  const sliceBatchStore = loadModule("sliceBatchStore.js", { globalThis: {
    __jsbSliceBatchPolicy: batchPolicy,
    __jsbSliceLayoutPolicy: sliceLayoutPolicy
  } });
  const store = sliceBatchStore.createSliceBatchStore({
    projectRepository: {
      async loadProject(id) { return projects.get(id); },
      async mutateProject(id, update) {
        const updated = await update(projects.get(id));
        projects.set(id, updated);
        return updated;
      },
      async loadAsset() { return null; },
      async saveAsset() { return "stitched-asset"; }
    },
    projectWrites: { async run(_id, operation) { return operation(); } },
    policy: batchPolicy,
    decodeImage: async () => ({}),
    encodeImage: async () => "encoded"
  });
  const batch = {
    id: "batch-1", projectId: "project-1", sourceNodeId: "source", sourceTitle: "source",
    sourceWidth: 200, sourceHeight: 100, rows: 1, cols: 2,
    tiles: [
      { taskId: "task-1", sliceNodeId: "slice-1", row: 0, column: 0, rect: { x: 0, y: 0, width: 100, height: 100 } },
      { taskId: "task-2", sliceNodeId: "slice-2", row: 0, column: 1, rect: { x: 100, y: 0, width: 100, height: 100 } }
    ]
  };
  projects.set(project.id, batchPolicy.upsertBatch(project, batch));

  await store.complete("project-1", "batch-1", { type: "image/png", size: 10 }, "stitched.png", [
    { taskId: "task-1", runId: "run-1", deliveryId: "delivery-1", assetId: "asset-1" },
    { taskId: "task-2", runId: "run-2", deliveryId: "delivery-2", assetId: "asset-2" }
  ]);

  const output = projects.get(project.id).graph.nodes.find((node) => node.sliceRefinementBatchId === "batch-1");
  assert.equal(output.position.x, 2340, "stitched output follows the current run's rightmost result");
  assert.equal(output.position.y, 400);
});
