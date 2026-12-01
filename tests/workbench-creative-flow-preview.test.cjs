"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const domainPath = pathToFileURL(path.join(__dirname, "..", "renderer", "canvas", "workbench", "domain", "creativeFlowGraph.mjs"));
const previewPath = pathToFileURL(path.join(__dirname, "..", "renderer", "canvas", "workbench", "domain", "creativeFlowPreview.mjs"));

let graphModule;
let previewModule;
async function loadGraph() {
  graphModule ||= await import(domainPath);
  return graphModule;
}
async function loadPreview() {
  previewModule ||= await import(previewPath);
  return previewModule;
}

function baseGraph() {
  return {
    flowId: "flow-preview",
    projectId: "project-preview",
    name: "预演流程",
    revision: 1,
    nodes: [],
    edges: []
  };
}

function addReference(graph, nodeId) {
  graph.nodes.push({
    nodeId,
    type: "reference-input",
    position: { x: graph.nodes.length * 100, y: 0 },
    config: { sourceType: "version", sourceId: `version-${nodeId}`, sha256: "a".repeat(64) }
  });
}

function addParameter(graph, nodeId, name, values) {
  graph.nodes.push({
    nodeId,
    type: "parameter-input",
    position: { x: graph.nodes.length * 100, y: 100 },
    config: { name, values }
  });
}

function addGeneration(graph, nodeId, config = {}) {
  graph.nodes.push({
    nodeId,
    type: "image-generation",
    position: { x: graph.nodes.length * 100, y: 0 },
    config: {
      promptTemplate: "产品 {{款式}}",
      mode: "pair",
      repeatCount: 1,
      inputMode: "once",
      maxItems: 100,
      aspectRatio: "auto",
      transparentBackground: false,
      ...config
    }
  });
}

function addSelection(graph, nodeId) {
  graph.nodes.push({ nodeId, type: "manual-selection", position: { x: 600, y: 100 }, config: {} });
}

function addDelivery(graph, fromNodeId, edgePrefix = "delivery") {
  graph.nodes.push({ nodeId: "delivery", type: "delivery-output", position: { x: 900, y: 0 }, config: { name: "交付" } });
  graph.edges.push({ edgeId: `${edgePrefix}-to-delivery`, from: { nodeId: fromNodeId, portId: "candidates" }, to: { nodeId: "delivery", portId: "images" } });
}

function connect(graph, edgeId, fromNodeId, fromPortId, toNodeId, toPortId) {
  graph.edges.push({ edgeId, from: { nodeId: fromNodeId, portId: fromPortId }, to: { nodeId: toNodeId, portId: toPortId } });
}

function generationPlan(preview, nodeId) {
  const plan = preview.nodes.find((entry) => entry.nodeId === nodeId);
  assert.ok(plan, `expected plan for ${nodeId}`);
  return plan;
}

async function compile(graph) {
  const { compileCreativeFlowGraph } = await loadGraph();
  return compileCreativeFlowGraph(graph);
}

test("previews reference × combine variables × repeats in per-image mode", async () => {
  const { previewCreativeFlowGraph } = await loadPreview();
  const graph = baseGraph();
  addReference(graph, "reference-one");
  addReference(graph, "reference-two");
  addParameter(graph, "parameter-style", "款式", ["圆形", "方形"]);
  addParameter(graph, "parameter-color", "颜色", ["红", "绿", "蓝"]);
  addGeneration(graph, "generation", { mode: "combine", repeatCount: 2, inputMode: "per-image", maxItems: 100 });
  addDelivery(graph, "generation");
  connect(graph, "reference-one-generation", "reference-one", "image", "generation", "references");
  connect(graph, "reference-two-generation", "reference-two", "image", "generation", "references");
  connect(graph, "style-generation", "parameter-style", "parameters", "generation", "parameters");
  connect(graph, "color-generation", "parameter-color", "parameters", "generation", "parameters");

  const preview = previewCreativeFlowGraph(await compile(graph));
  const plan = generationPlan(preview, "generation");

  assert.equal(plan.referenceCount, 2);
  assert.deepEqual(plan.referenceCountRange, { min: 2, max: 2 });
  assert.equal(plan.plannedItems, 24);
  assert.deepEqual(plan.plannedItemRange, { min: 24, max: 24 });
  assert.equal(preview.totalPlannedItems, 24);
  assert.deepEqual(preview.errors, []);
  assert.equal(preview.valid, true);
});

test("pair mode broadcasts singleton values and once mode does not multiply by references", async () => {
  const { previewCreativeFlowGraph } = await loadPreview();
  const graph = baseGraph();
  addReference(graph, "reference-one");
  addReference(graph, "reference-two");
  addParameter(graph, "parameter-style", "款式", ["圆形", "方形", "椭圆"]);
  addParameter(graph, "parameter-tone", "色调", ["暖"]);
  addGeneration(graph, "generation", { repeatCount: 2, inputMode: "once", maxItems: 100 });
  addDelivery(graph, "generation");
  connect(graph, "reference-one-generation", "reference-one", "image", "generation", "references");
  connect(graph, "reference-two-generation", "reference-two", "image", "generation", "references");
  connect(graph, "style-generation", "parameter-style", "parameters", "generation", "parameters");
  connect(graph, "tone-generation", "parameter-tone", "parameters", "generation", "parameters");

  const preview = previewCreativeFlowGraph(await compile(graph));
  const plan = generationPlan(preview, "generation");

  assert.equal(plan.referenceCount, 2);
  assert.equal(plan.plannedItems, 6);
  assert.deepEqual(plan.errors, []);
});

test("reports pair length mismatch and per-node item cap errors", async () => {
  const { previewCreativeFlowGraph } = await loadPreview();
  const graph = baseGraph();
  addReference(graph, "reference-one");
  addReference(graph, "reference-two");
  addParameter(graph, "parameter-style", "款式", ["圆形", "方形"]);
  addParameter(graph, "parameter-tone", "色调", ["暖", "冷", "中性"]);
  addGeneration(graph, "generation", { repeatCount: 2, inputMode: "per-image", maxItems: 7 });
  addDelivery(graph, "generation");
  connect(graph, "reference-one-generation", "reference-one", "image", "generation", "references");
  connect(graph, "reference-two-generation", "reference-two", "image", "generation", "references");
  connect(graph, "style-generation", "parameter-style", "parameters", "generation", "parameters");
  connect(graph, "tone-generation", "parameter-tone", "parameters", "generation", "parameters");

  const pairPreview = previewCreativeFlowGraph(await compile(graph));
  assert.equal(generationPlan(pairPreview, "generation").plannedItems, null);
  assert.ok(generationPlan(pairPreview, "generation").errors.some(({ code }) => code === "PAIR_LENGTH_MISMATCH"));

  graph.nodes.find(({ nodeId }) => nodeId === "parameter-tone").config.values = ["暖", "冷"];
  const cappedPreview = previewCreativeFlowGraph(await compile(graph));
  assert.equal(generationPlan(cappedPreview, "generation").plannedItems, 8);
  assert.ok(generationPlan(cappedPreview, "generation").errors.some(({ code }) => code === "NODE_ITEM_LIMIT_EXCEEDED"));
});

test("applies the default run budget and the hard total cap across generation branches", async () => {
  const { previewCreativeFlowGraph, CREATIVE_FLOW_HARD_LIMIT } = await loadPreview();
  const budgetGraph = baseGraph();
  addReference(budgetGraph, "reference-one");
  addGeneration(budgetGraph, "generation", { repeatCount: 101, maxItems: 150 });
  addDelivery(budgetGraph, "generation");
  connect(budgetGraph, "reference-generation", "reference-one", "image", "generation", "references");
  const budgetPreview = previewCreativeFlowGraph(await compile(budgetGraph));
  assert.equal(budgetPreview.runBudget, 100);
  assert.equal(budgetPreview.hardLimit, CREATIVE_FLOW_HARD_LIMIT);
  assert.equal(budgetPreview.totalPlannedItems, 101);
  assert.ok(budgetPreview.errors.some(({ code }) => code === "RUN_BUDGET_EXCEEDED"));
  assert.ok(generationPlan(budgetPreview, "generation").errors.some(({ code }) => code === "RUN_BUDGET_EXCEEDED"));

  const hardLimitGraph = baseGraph();
  addReference(hardLimitGraph, "reference-one");
  addGeneration(hardLimitGraph, "generation-one", { repeatCount: 120, maxItems: 200 });
  addGeneration(hardLimitGraph, "generation-two", { repeatCount: 120, maxItems: 200 });
  addDelivery(hardLimitGraph, "generation-two");
  connect(hardLimitGraph, "reference-one-generation-one", "reference-one", "image", "generation-one", "references");
  connect(hardLimitGraph, "reference-one-generation-two", "reference-one", "image", "generation-two", "references");
  const hardLimitPreview = previewCreativeFlowGraph(await compile(hardLimitGraph), { runBudget: 200 });

  assert.equal(hardLimitPreview.totalPlannedItems, 240);
  assert.ok(hardLimitPreview.errors.some(({ code }) => code === "HARD_LIMIT_EXCEEDED"));
  assert.ok(hardLimitPreview.errors.some(({ code }) => code === "RUN_BUDGET_EXCEEDED"));
});

test("shows the pending selected-set range for downstream per-image generation", async () => {
  const { previewCreativeFlowGraph } = await loadPreview();
  const graph = baseGraph();
  addReference(graph, "reference-one");
  addParameter(graph, "parameter-upstream", "款式", ["圆形", "方形"]);
  addParameter(graph, "parameter-color", "颜色", ["红", "蓝"]);
  addParameter(graph, "parameter-downstream", "背景", ["浅", "深"]);
  addGeneration(graph, "generation-upstream", { mode: "combine", maxItems: 100 });
  addSelection(graph, "selection");
  addGeneration(graph, "generation-downstream", { repeatCount: 2, inputMode: "per-image", maxItems: 100 });
  addDelivery(graph, "generation-downstream");
  connect(graph, "reference-upstream", "reference-one", "image", "generation-upstream", "references");
  connect(graph, "upstream-style", "parameter-upstream", "parameters", "generation-upstream", "parameters");
  connect(graph, "upstream-color", "parameter-color", "parameters", "generation-upstream", "parameters");
  connect(graph, "upstream-selection", "generation-upstream", "candidates", "selection", "candidates");
  connect(graph, "selection-downstream", "selection", "selectedSet", "generation-downstream", "references");
  connect(graph, "downstream-parameter", "parameter-downstream", "parameters", "generation-downstream", "parameters");

  const preview = previewCreativeFlowGraph(await compile(graph));
  const upstream = generationPlan(preview, "generation-upstream");
  const downstream = generationPlan(preview, "generation-downstream");

  assert.equal(upstream.plannedItems, 4);
  assert.equal(downstream.referenceCount, null);
  assert.deepEqual(downstream.referenceCountRange, { min: 1, max: 4 });
  assert.deepEqual(downstream.pendingSelectionRange, { min: 1, max: 4 });
  assert.deepEqual(downstream.pendingSelectionNodeIds, ["selection"]);
  assert.equal(downstream.waitingForSelection, true);
  assert.equal(downstream.plannedItems, null);
  assert.deepEqual(downstream.plannedItemRange, { min: 4, max: 16 });
  assert.deepEqual(preview.totalPlannedItemRange, { min: 8, max: 20 });
});

test("previews deterministic legacy result rules as a bounded range without waiting for manual selection", async () => {
  const { previewCreativeFlowGraph } = await loadPreview();
  const graph = baseGraph();
  addReference(graph, "reference-one");
  addGeneration(graph, "generation-upstream", { repeatCount: 2, maxItems: 50 });
  graph.nodes.push({ nodeId: "result-rule", type: "result-selection", position: { x: 500, y: 0 },
    config: { mode: "all", ordinal: 1, maxResultsPerItem: 3 } });
  addGeneration(graph, "generation-downstream", { inputMode: "per-image", maxItems: 50 });
  addDelivery(graph, "generation-downstream");
  connect(graph, "reference-upstream", "reference-one", "image", "generation-upstream", "references");
  connect(graph, "generation-to-rule", "generation-upstream", "candidates", "result-rule", "candidates");
  connect(graph, "rule-to-downstream", "result-rule", "selectedSet", "generation-downstream", "references");

  const preview = previewCreativeFlowGraph(await compile(graph));
  const downstream = generationPlan(preview, "generation-downstream");

  assert.deepEqual(downstream.referenceCountRange, { min: 0, max: 6 });
  assert.deepEqual(downstream.pendingSelectionRange, null);
  assert.deepEqual(downstream.pendingSelectionNodeIds, []);
  assert.deepEqual(downstream.plannedItemRange, { min: 0, max: 6 });
  assert.deepEqual(preview.totalPlannedItemRange, { min: 2, max: 8 });
});

test("rejects an invalid run budget and does not invoke any execution service", async () => {
  const { previewCreativeFlowGraph } = await loadPreview();
  const graph = baseGraph();
  addReference(graph, "reference-one");
  addGeneration(graph, "generation");
  addDelivery(graph, "generation");
  connect(graph, "reference-generation", "reference-one", "image", "generation", "references");
  const compiled = await compile(graph);

  const preview = previewCreativeFlowGraph(compiled, { runBudget: 201 });
  assert.equal(preview.valid, false);
  assert.ok(preview.errors.some(({ code }) => code === "INVALID_RUN_BUDGET"));
  assert.equal(preview.nodes.length, 1);
});
