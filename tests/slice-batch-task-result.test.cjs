const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const background = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "background.js"), "utf8");
const start = background.indexOf("async function applyTaskMessage(");
const end = background.indexOf("\n\n// background-src/shared/protocol.js", start);
assert.ok(start >= 0 && end > start, "background must contain the persisted task message handler");
const applyTaskMessageSource = background.slice(start, end);

test("tags persisted result nodes with their completed run and delivery", async () => {
  const context = {
    updateTask(project, taskId, update) {
      return { ...project, graph: { ...project.graph, nodes: project.graph.nodes.map((node) => node.id === taskId ? update(node) : node) } };
    },
    appendResult(graph, taskId, assetId) {
      return { ...graph, nodes: [...graph.nodes, { id: "result-new", kind: "result", taskId, assetId }] };
    },
    normalizeResultText() { return ""; },
    providerIdForUrl() { return ""; },
    decodeBase64() { return { type: "image/png" }; }
  };
  vm.runInNewContext(`${applyTaskMessageSource}\nglobalThis.applyTaskMessage = applyTaskMessage`, context);
  const project = {
    id: "project-1",
    graph: {
      nodes: [
        { id: "task-1", kind: "task", status: "generating", runCount: 0, lastRunId: "run-current" },
        { id: "result-old", kind: "result", taskId: "task-1", assetId: "asset-old", runId: "run-old", deliveryId: "delivery-old" }
      ],
      edges: []
    }
  };

  const updated = await context.applyTaskMessage(project, {
    type: "TASK_RESULT",
    projectId: "project-1",
    taskId: "task-1",
    runId: "run-current",
    deliveryId: "delivery-current",
    images: [{ base64: "encoded", mimeType: "image/png" }],
    responseText: ""
  }, async () => "asset-current");

  const current = updated.graph.nodes.find((node) => node.assetId === "asset-current");
  const task = updated.graph.nodes.find((node) => node.id === "task-1");
  assert.equal(current.runId, "run-current");
  assert.equal(current.deliveryId, "delivery-current");
  assert.equal(task.lastRunId, "run-current");
  assert.equal(task.lastDeliveryId, "delivery-current");
});
