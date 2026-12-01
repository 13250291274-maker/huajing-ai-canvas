const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/domain/legacyWorkflowToCreativeFlow.mjs");

function template(overrides = {}) {
  return {
    templateId: "legacy-template-a",
    name: "产品主图流程",
    revision: 3,
    referenceInputs: [{ favoriteId: "favorite-ref-a", sha256: "a".repeat(64), name: "参考图" }],
    variables: [{ name: "风格", values: ["自然光", "棚拍"] }],
    steps: [
      { stepId: "stage-one", name: "打底", promptTemplate: "原样保留 {风格}", mode: "pair", repeatCount: 1,
        maxItems: 20, aspectRatio: "1:1", transparentBackground: false },
      { stepId: "stage-two", name: "细化", promptTemplate: "细节 {风格}", mode: "combine", repeatCount: 2,
        maxItems: 40, aspectRatio: "auto", transparentBackground: true }
    ],
    bindings: [{ fromStepId: "stage-one", toStepId: "stage-two", type: "image" }],
    resultRule: { mode: "ordinal", ordinal: 2 },
    ...overrides
  };
}

test("converts a legacy two-stage template into new graph IDs with an explicit deterministic result rule", async () => {
  const { convertLegacyWorkflowTemplate } = await import(pathToFileURL(modulePath));
  let id = 0;
  const converted = convertLegacyWorkflowTemplate(template(), {
    flowId: "flow-converted-a",
    projectId: "creative-project-a",
    uuid: () => `new-${++id}`
  });

  assert.deepEqual(converted.sourceTemplate, { templateId: "legacy-template-a", revision: 3 });
  assert.equal(converted.graph.flowId, "flow-converted-a");
  assert.equal(converted.graph.projectId, "creative-project-a");
  assert.equal(converted.graph.revision, 1);
  assert.equal(converted.graph.nodes.filter(({ type }) => type === "image-generation").length, 2);
  assert.equal(converted.graph.nodes.filter(({ type }) => type === "result-selection").length, 2);
  const [generatorOne, generatorTwo] = converted.graph.nodes.filter(({ type }) => type === "image-generation");
  assert.equal(generatorOne.config.promptTemplate, "原样保留 {风格}");
  assert.equal(generatorTwo.config.promptTemplate, "细节 {风格}");
  assert.equal(generatorOne.config.aspectRatio, "1:1");
  assert.equal(generatorTwo.config.transparentBackground, true);
  assert.equal(generatorTwo.config.inputMode, "per-image");
  const selection = converted.graph.nodes.find(({ type }) => type === "result-selection");
  assert.deepEqual(selection.config, { mode: "ordinal", ordinal: 2, maxResultsPerItem: 1 });
  assert.ok(converted.graph.edges.some((edge) => edge.from.nodeId === generatorOne.nodeId && edge.to.nodeId === selection.nodeId));
  assert.ok(converted.graph.edges.some((edge) => edge.from.nodeId === selection.nodeId && edge.to.nodeId === generatorTwo.nodeId));
  const finalSelection = converted.graph.nodes.filter(({ type }) => type === "result-selection").at(-1);
  assert.ok(converted.graph.edges.some(({ from, to }) => from.nodeId === finalSelection.nodeId && to.portId === "images"));
  assert.ok(converted.graph.nodes.every((node) => node.nodeId !== "stage-one" && node.nodeId !== "stage-two"));
});

test("converts an all-results rule with its original per-item maximum", async () => {
  const { convertLegacyWorkflowTemplate } = await import(pathToFileURL(modulePath));
  const converted = convertLegacyWorkflowTemplate(template({
    resultRule: { mode: "all", maxResultsPerItem: 7 }
  }), { flowId: "flow-converted-b", projectId: "creative-project-a", uuid: () => "unique-id" });
  const selection = converted.graph.nodes.find(({ type }) => type === "result-selection");
  assert.deepEqual(selection.config, { mode: "all", ordinal: 1, maxResultsPerItem: 7 });
});

test("refuses legacy settings that cannot fit the 200 task ceiling instead of silently changing them", async () => {
  const { convertLegacyWorkflowTemplate } = await import(pathToFileURL(modulePath));
  assert.throws(() => convertLegacyWorkflowTemplate(template({
    steps: [
      { stepId: "stage-one", promptTemplate: "one", mode: "pair", repeatCount: 1, maxItems: 1000,
        aspectRatio: "auto", transparentBackground: false }
    ], bindings: [], resultRule: null
  }), { flowId: "flow-converted-c", projectId: "creative-project-a", uuid: () => "unique-id" }), /200/);
});
