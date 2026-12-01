const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const bundlePath = path.join(__dirname, "..", "renderer", "canvas", "assets", "index-DW_kZ87Q.js");
const clonePolicyPath = path.join(__dirname, "..", "renderer", "canvas", "canvasClonePolicy.js");

function createSourceGraph() {
  return {
    nodes: [
      { id: "reference-image", kind: "image", assetId: "asset-reference", position: { x: 20, y: 20 } },
      {
        id: "task-source",
        kind: "task",
        name: "Original",
        prompt: "Keep the ceramic cup and soft daylight",
        aspectRatio: "4:5",
        aspectRatioEnabled: true,
        inputEdgeOrder: ["edge-reference"],
        position: { x: 100, y: 100 },
        status: "completed",
        runCount: 3,
        runId: "run-active",
        lastRunId: "run-active",
        lastDeliveryId: "delivery-active",
        runAcceptedAt: 123456789,
        conversationUrl: "https://example.test/conversation"
      }
    ],
    edges: [
      { id: "edge-reference", source: "reference-image", target: "task-source", kind: "input" }
    ]
  };
}

function assertFreshClone(task) {
  assert.equal(task.status, "idle");
  assert.equal(task.runCount, 0);
  assert.equal(task.runId, undefined);
  assert.equal(task.lastRunId, undefined);
  assert.equal(task.lastDeliveryId, undefined);
  assert.equal(task.runAcceptedAt, undefined);
  assert.equal(task.prompt, "Keep the ceramic cup and soft daylight");
  assert.equal(task.aspectRatio, "4:5");
  assert.equal(task.aspectRatioEnabled, true);
}

function loadExplicitDuplicateHelper() {
  const bundle = fs.readFileSync(bundlePath, "utf8");
  const start = bundle.indexOf("function n0(");
  const end = bundle.indexOf("function u0(", start);
  assert.ok(start >= 0 && end > start, "explicit duplicate helper should exist in the canvas bundle");

  const sandbox = {
    bf(graph, taskId) {
      return graph.nodes.find((node) => node.id === taskId);
    },
    mf(kind) {
      return "generated-" + kind;
    },
    Sf(graph, taskId) {
      const task = graph.nodes.find((node) => node.id === taskId);
      return task.inputEdgeOrder.map((edgeId) => {
        const edge = graph.edges.find((candidate) => candidate.id === edgeId && candidate.target === taskId);
        return { node: graph.nodes.find((node) => node.id === edge.source) };
      });
    }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    bundle.slice(start, end) + "\nglobalThis.duplicateTaskForTest = n0;",
    sandbox,
    { filename: bundlePath }
  );
  return sandbox.duplicateTaskForTest;
}

function loadClonePolicy() {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(clonePolicyPath, "utf8"), sandbox, { filename: clonePolicyPath });
  return sandbox.__jsbCanvasClonePolicy;
}

test("explicit task duplication clears old run identity and retains references", () => {
  const graph = createSourceGraph();
  const duplicateTask = loadExplicitDuplicateHelper();
  const result = duplicateTask(graph, "task-source", { taskId: "task-copy", edgeIds: ["edge-copy"] });
  const clone = result.nodes.find((node) => node.id === "task-copy");
  const clonedInput = result.edges.find((edge) => edge.id === "edge-copy");

  assertFreshClone(clone);
  assert.deepEqual(Array.from(clone.inputEdgeOrder), ["edge-copy"]);
  assert.equal(clonedInput.source, "reference-image");
  assert.equal(clonedInput.target, "task-copy");
});

test("drag cloning clears old run identity and retains selected reference nodes", () => {
  const graph = createSourceGraph();
  const policy = loadClonePolicy();
  const result = policy.cloneGraphForDrop({
    graph,
    selectedNodeIds: ["reference-image", "task-source"],
    draggedNodeId: "task-source",
    dragStartPosition: { x: 100, y: 100 },
    dropPosition: { x: 250, y: 250 },
    createId: (kind) => kind + "-copy"
  });
  const clone = result.clones.find((node) => node.id === "task-copy");
  const clonedInput = result.edges.find((edge) => edge.id === "edge-copy");

  assertFreshClone(clone);
  assert.deepEqual(Array.from(clone.inputEdgeOrder), ["edge-copy"]);
  assert.equal(clonedInput.source, "image-copy");
  assert.equal(clonedInput.target, "task-copy");
});

