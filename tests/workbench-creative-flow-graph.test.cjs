"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const modulePath = pathToFileURL(path.join(__dirname, "..", "renderer", "canvas", "workbench", "domain", "creativeFlowGraph.mjs"));

function flowDefinition() {
  return {
    flowId: "flow-main",
    projectId: "project-main",
    name: "商品图流程",
    revision: 1,
    nodes: [
      { nodeId: "delivery-main", type: "delivery-output", position: { x: 700, y: 20 }, config: { name: "首轮交付" } },
      { nodeId: "refinement-main", type: "local-refinement", position: { x: 520, y: 20 }, config: { rows: 2, cols: 2, overlap: 32, promptTemplate: "  保持产品结构，只调整背景。  " } },
      { nodeId: "selection-main", type: "manual-selection", position: { x: 340, y: 20 }, config: {} },
      { nodeId: "generation-main", type: "image-generation", position: { x: 160, y: 20 }, config: { promptTemplate: "  {{产品}} 主图  " } },
      { nodeId: "parameter-main", type: "parameter-input", position: { x: 0, y: 140 }, config: { name: "产品", values: ["茶杯"] } },
      { nodeId: "reference-main", type: "reference-input", position: { x: 0, y: 20 }, config: { sourceType: "version", sourceId: "version-main", sha256: "a".repeat(64) } }
    ],
    edges: [
      { edgeId: "edge-reference-generation", from: { nodeId: "reference-main", portId: "image" }, to: { nodeId: "generation-main", portId: "references" } },
      { edgeId: "edge-parameters-generation", from: { nodeId: "parameter-main", portId: "parameters" }, to: { nodeId: "generation-main", portId: "parameters" } },
      { edgeId: "edge-generation-selection", from: { nodeId: "generation-main", portId: "candidates" }, to: { nodeId: "selection-main", portId: "candidates" } },
      { edgeId: "edge-selection-refinement", from: { nodeId: "selection-main", portId: "selected" }, to: { nodeId: "refinement-main", portId: "source" } },
      { edgeId: "edge-refinement-delivery", from: { nodeId: "refinement-main", portId: "result" }, to: { nodeId: "delivery-main", portId: "images" } }
    ]
  };
}

function issueFor(error, key) {
  return error.issues.find((issue) => issue[key] !== undefined);
}

test("compiles a normalized immutable graph and deterministic topological order", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const definition = flowDefinition();
  const compiled = compileCreativeFlowGraph(definition);

  assert.deepEqual(compiled.topologicalOrder, [
    "parameter-main",
    "reference-main",
    "generation-main",
    "selection-main",
    "refinement-main",
    "delivery-main"
  ]);
  assert.equal(compiled.snapshot.flowId, "flow-main");
  assert.equal(compiled.snapshot.name, "商品图流程");
  assert.equal(compiled.snapshot.nodes.find(({ type }) => type === "image-generation").config.promptTemplate, "  {{产品}} 主图  ");
  assert.equal(compiled.snapshot.nodes.find(({ type }) => type === "image-generation").config.mode, "pair");
  assert.deepEqual(compiled.snapshot.nodes.find(({ type }) => type === "parameter-input").config, { name: "产品", values: ["茶杯"] });
  assert.equal(compiled.snapshot.nodes.find(({ type }) => type === "local-refinement").config.promptTemplate, "  保持产品结构，只调整背景。  ");
  assert.equal(compiled.snapshot.nodes.find(({ type }) => type === "delivery-output").config.name, "首轮交付");
  assert.equal(Object.isFrozen(compiled), true);
  assert.equal(Object.isFrozen(compiled.snapshot), true);
  assert.equal(Object.isFrozen(compiled.snapshot.nodes[0].position), true);
  assert.equal(Object.isFrozen(compiled.snapshot.nodes.find(({ type }) => type === "parameter-input").config.values), true);
  assert.equal(Object.isFrozen(compiled.topologicalOrder), true);

  definition.nodes[0].config.name = "修改后的交付";
  definition.edges.pop();
  assert.equal(compiled.snapshot.nodes.find(({ type }) => type === "delivery-output").config.name, "首轮交付");
  assert.equal(compiled.snapshot.edges.length, 5);
});

test("normalizes generation defaults without changing custom prompt text", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const definition = flowDefinition();
  const generation = definition.nodes.find(({ type }) => type === "image-generation");
  generation.config = { promptTemplate: "\n  原样保留  \n" };
  const config = compileCreativeFlowGraph(definition).snapshot.nodes.find(({ type }) => type === "image-generation").config;

  assert.deepEqual(config, {
    promptTemplate: "\n  原样保留  \n",
    mode: "pair",
    repeatCount: 1,
    inputMode: "once",
    maxItems: 100,
    aspectRatio: "auto",
    transparentBackground: false
  });

  generation.config.transparentBackground = null;
  assert.throws(() => compileCreativeFlowGraph(definition), (error) => error.issues.some(({ code, nodeId }) => code === "invalid-background-option" && nodeId === "generation-main"));
});

test("accepts image into image-set input and rejects image-set into single-image input", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const definition = flowDefinition();
  assert.doesNotThrow(() => compileCreativeFlowGraph(definition));

  definition.edges.push({
    edgeId: "edge-invalid-single-image",
    from: { nodeId: "selection-main", portId: "selectedSet" },
    to: { nodeId: "refinement-main", portId: "source" }
  });
  assert.throws(() => compileCreativeFlowGraph(definition), (error) => {
    const issue = issueFor(error, "edgeId");
    return error.name === "CreativeFlowGraphValidationError"
      && issue?.edgeId === "edge-invalid-single-image"
      && issue.code === "port-type-mismatch";
  });
});

test("checks parameters ports and reports a mismatched edge", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const definition = flowDefinition();
  definition.edges.push({
    edgeId: "edge-invalid-parameters",
    from: { nodeId: "selection-main", portId: "selectedSet" },
    to: { nodeId: "generation-main", portId: "parameters" }
  });

  assert.throws(() => compileCreativeFlowGraph(definition), (error) => {
    const issue = issueFor(error, "edgeId");
    return issue?.edgeId === "edge-invalid-parameters" && issue.code === "port-type-mismatch";
  });

  const duplicateNames = flowDefinition();
  duplicateNames.nodes.push({ nodeId: "parameter-second", type: "parameter-input", position: { x: 10, y: 140 }, config: { name: "产品", values: ["杯子"] } });
  duplicateNames.edges.push({
    edgeId: "edge-duplicate-parameter-name",
    from: { nodeId: "parameter-second", portId: "parameters" },
    to: { nodeId: "generation-main", portId: "parameters" }
  });
  assert.throws(() => compileCreativeFlowGraph(duplicateNames), (error) => error.issues.some(({ code, edgeId }) => code === "duplicate-parameter" && edgeId === "edge-duplicate-parameter-name"));
});

test("rejects unknown config fields with node location", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const definition = flowDefinition();
  definition.nodes.find(({ type }) => type === "image-generation").config.onSubmit = "run arbitrary code";

  assert.throws(() => compileCreativeFlowGraph(definition), (error) => {
    const issue = issueFor(error, "nodeId");
    return issue?.nodeId === "generation-main"
      && issue.path.endsWith("config.onSubmit")
      && issue.code === "unknown-field";
  });
});

test("rejects blank generation templates and preserves the failing node location", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const definition = flowDefinition();
  definition.nodes.find(({ type }) => type === "image-generation").config.promptTemplate = " \n\t ";

  assert.throws(() => compileCreativeFlowGraph(definition), (error) => {
    const issue = issueFor(error, "nodeId");
    return issue?.nodeId === "generation-main" && issue.code === "prompt-required";
  });
});

test("rejects invalid edges and cycles with edge locations", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const missingEndpoint = flowDefinition();
  missingEndpoint.edges[0].to.nodeId = "missing-node";
  assert.throws(() => compileCreativeFlowGraph(missingEndpoint), (error) => {
    const issue = issueFor(error, "edgeId");
    return issue?.edgeId === "edge-reference-generation" && issue.code === "missing-node";
  });

  const malformedEndpoint = flowDefinition();
  malformedEndpoint.edges[0].from = null;
  assert.throws(() => compileCreativeFlowGraph(malformedEndpoint), (error) => {
    const issue = issueFor(error, "edgeId");
    return issue?.edgeId === "edge-reference-generation" && issue.code === "invalid-object";
  });

  const cycle = flowDefinition();
  cycle.edges.push({
    edgeId: "edge-cycle",
    from: { nodeId: "selection-main", portId: "selected" },
    to: { nodeId: "generation-main", portId: "references" }
  });
  assert.throws(() => compileCreativeFlowGraph(cycle), (error) => {
    const issue = issueFor(error, "edgeId");
    return issue?.edgeId === "edge-cycle" && issue.code === "cycle";
  });
});

test("validates local refinement grid against the real tile limits", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const graph = flowDefinition();
  graph.nodes.find(({ type }) => type === "local-refinement").config = {
    rows: 5,
    cols: 4,
    overlap: 32,
    promptTemplate: "局部调整"
  };

  assert.throws(() => compileCreativeFlowGraph(graph), (error) => error.issues.some(({ code, nodeId }) =>
    code === "invalid-refinement-grid" && nodeId === "refinement-main"));
});

test("rejects missing entry or delivery nodes", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const noEntry = flowDefinition();
  noEntry.nodes = noEntry.nodes.filter(({ type }) => type !== "reference-input");
  noEntry.edges = noEntry.edges.filter(({ from, to }) => from.nodeId !== "reference-main" && to.nodeId !== "reference-main");
  assert.throws(() => compileCreativeFlowGraph(noEntry), (error) => error.issues.some(({ code }) => code === "missing-entry"));

  const noOutput = flowDefinition();
  noOutput.nodes = noOutput.nodes.filter(({ type }) => type !== "delivery-output");
  noOutput.edges = noOutput.edges.filter(({ from, to }) => from.nodeId !== "delivery-main" && to.nodeId !== "delivery-main");
  assert.throws(() => compileCreativeFlowGraph(noOutput), (error) => error.issues.some(({ code }) => code === "missing-output"));
});

test("rejects duplicate IDs and graph size limits", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const duplicate = flowDefinition();
  duplicate.nodes[0].nodeId = duplicate.nodes[1].nodeId;
  assert.throws(() => compileCreativeFlowGraph(duplicate), (error) => error.issues.some(({ code, nodeId }) => code === "duplicate-id" && nodeId === "refinement-main"));

  const tooManyNodes = flowDefinition();
  for (let index = 0; index < 20; index += 1) {
    tooManyNodes.nodes.push({ nodeId: `extra-${index}`, type: "manual-selection", position: { x: index, y: index }, config: {} });
  }
  assert.throws(() => compileCreativeFlowGraph(tooManyNodes), (error) => error.issues.some(({ code, nodeId }) => code === "node-limit" && nodeId === "extra-18"));

  const tooManyEdges = flowDefinition();
  for (let index = 0; index < 45; index += 1) {
    tooManyEdges.edges.push({
      edgeId: `extra-edge-${index}`,
      from: { nodeId: "reference-main", portId: "image" },
      to: { nodeId: "generation-main", portId: "references" }
    });
  }
  assert.throws(() => compileCreativeFlowGraph(tooManyEdges), (error) => error.issues.some(({ code, edgeId }) => code === "edge-limit" && edgeId === "extra-edge-43"));

  const tooManyGenerators = flowDefinition();
  for (let index = 0; index < 6; index += 1) {
    tooManyGenerators.nodes.push({
      nodeId: `generation-extra-${index}`,
      type: "image-generation",
      position: { x: index, y: index },
      config: { promptTemplate: "生图" }
    });
  }
  assert.throws(() => compileCreativeFlowGraph(tooManyGenerators), (error) => error.issues.some(({ code }) => code === "generation-limit"));
});

test("rejects unknown node types, malformed IDs, and temporary or executable data", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const unknownType = flowDefinition();
  unknownType.nodes[0].type = "script";
  assert.throws(() => compileCreativeFlowGraph(unknownType), (error) => error.issues.some(({ code, nodeId }) => code === "unknown-node-type" && nodeId === "delivery-main"));

  const temporaryId = flowDefinition();
  temporaryId.nodes[0].nodeId = "tmp-delivery";
  assert.throws(() => compileCreativeFlowGraph(temporaryId), (error) => error.issues.some(({ code }) => code === "temporary-id"));

  const invalidFlowId = flowDefinition();
  invalidFlowId.flowId = "bad-flow";
  assert.throws(() => compileCreativeFlowGraph(invalidFlowId), (error) => error.issues.some(({ code, path }) => code === "invalid-id" && path === "flowId"));

  const temporaryObject = flowDefinition();
  temporaryObject.nodes[0].config.blobUrl = "blob:https://example.invalid/id";
  assert.throws(() => compileCreativeFlowGraph(temporaryObject), (error) => error.issues.some(({ code, nodeId }) => code === "temporary-value" && nodeId === "delivery-main"));

  const scriptData = flowDefinition();
  scriptData.nodes[0].config = { name: "delivery", script: "globalThis.compromised = true" };
  assert.throws(() => compileCreativeFlowGraph(scriptData), (error) => error.issues.some(({ code }) => code === "unknown-field"));

  const accessorData = flowDefinition();
  Object.defineProperty(accessorData.nodes[0], "nodeId", { enumerable: true, get() { throw new Error("getter must not run"); } });
  assert.throws(() => compileCreativeFlowGraph(accessorData), (error) => error.issues.some(({ code, nodeIndex }) => code === "unsafe-object" && nodeIndex === 0));
});

test("uses deterministic lexical tie breaking for independent nodes", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const definition = flowDefinition();
  definition.nodes.push({ nodeId: "manual-a", type: "manual-selection", position: { x: 0, y: 0 }, config: {} });
  definition.nodes.push({ nodeId: "manual-z", type: "manual-selection", position: { x: 0, y: 0 }, config: {} });
  const first = compileCreativeFlowGraph(definition).topologicalOrder;
  const second = compileCreativeFlowGraph({ ...definition, nodes: [...definition.nodes].reverse() }).topologicalOrder;

  assert.deepEqual(first, second);
  assert.ok(first.indexOf("manual-a") < first.indexOf("manual-z"));
});

test("compiles deterministic result selection nodes and rejects an ordinal beyond the hard ceiling", async () => {
  const { compileCreativeFlowGraph } = await import(modulePath);
  const definition = {
    flowId: "flow-result-selection",
    projectId: "project-result-selection",
    name: "旧模板转换",
    revision: 1,
    nodes: [
      { nodeId: "reference-result-selection", type: "reference-input", position: { x: 0, y: 0 },
        config: { sourceType: "favorite", sourceId: "favorite-reference", sha256: "a".repeat(64) } },
      { nodeId: "generation-result-selection", type: "image-generation", position: { x: 200, y: 0 },
        config: { promptTemplate: "生成主图" } },
      { nodeId: "selection-result-selection", type: "result-selection", position: { x: 400, y: 0 },
        config: { mode: "ordinal", ordinal: 2, maxResultsPerItem: 1 } },
      { nodeId: "delivery-result-selection", type: "delivery-output", position: { x: 600, y: 0 }, config: { name: "交付" } }
    ],
    edges: [
      { edgeId: "edge-reference-result-selection", from: { nodeId: "reference-result-selection", portId: "image" },
        to: { nodeId: "generation-result-selection", portId: "references" } },
      { edgeId: "edge-generation-result-selection", from: { nodeId: "generation-result-selection", portId: "candidates" },
        to: { nodeId: "selection-result-selection", portId: "candidates" } },
      { edgeId: "edge-selection-delivery", from: { nodeId: "selection-result-selection", portId: "selectedSet" },
        to: { nodeId: "delivery-result-selection", portId: "images" } }
    ]
  };
  const compiled = compileCreativeFlowGraph(definition);
  assert.deepEqual(compiled.snapshot.nodes.find(({ nodeId }) => nodeId === "selection-result-selection").config,
    { mode: "ordinal", ordinal: 2, maxResultsPerItem: 1 });

  const invalid = structuredClone(definition);
  invalid.nodes.find(({ type }) => type === "result-selection").config.ordinal = 201;
  assert.throws(() => compileCreativeFlowGraph(invalid), (error) => error.issues.some(({ code, nodeId }) =>
    code === "invalid-result-selection" && nodeId === "selection-result-selection"));
});

