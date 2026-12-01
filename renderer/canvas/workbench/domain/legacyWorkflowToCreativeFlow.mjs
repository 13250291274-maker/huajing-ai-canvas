import { createWorkflowTemplate } from "./workflowTemplate.mjs";

const MAX_NODES = 24;
const MAX_EDGES = 48;
const MAX_ITEMS = 200;

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}不能为空。`);
  return value.trim();
}

export function convertLegacyWorkflowTemplate(templateInput, { flowId, projectId, uuid = () => globalThis.crypto?.randomUUID?.() } = {}) {
  if (typeof uuid !== "function") throw new TypeError("新流程编号服务无效。");
  flowId = requiredText(flowId, "新流程编号");
  projectId = requiredText(projectId, "创作项目编号");
  if (!flowId.startsWith("flow-") || !projectId.startsWith("creative-project-")) {
    throw new TypeError("新流程或创作项目编号格式无效。");
  }
  const template = createWorkflowTemplate(templateInput);
  for (const step of template.steps) {
    if (step.maxItems > MAX_ITEMS) throw new RangeError(`旧模板单阶段上限 ${step.maxItems} 超过新流程硬上限 ${MAX_ITEMS}；未自动修改。`);
  }
  if (template.resultRule?.mode === "ordinal" && template.resultRule.ordinal > MAX_ITEMS) {
    throw new RangeError(`旧模板固定结果序号超过新流程硬上限 ${MAX_ITEMS}；未自动修改。`);
  }
  if (template.resultRule?.mode === "all" && template.resultRule.maxResultsPerItem > MAX_ITEMS) {
    throw new RangeError(`旧模板每项结果上限超过新流程硬上限 ${MAX_ITEMS}；未自动修改。`);
  }

  let nextId = 0;
  function makeId(prefix) {
    const value = requiredText(uuid(), "新流程节点编号");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) throw new TypeError("新流程节点编号格式无效。");
    nextId += 1;
    return `${prefix}-${nextId}-${value}`;
  }

  const nodes = [];
  const edges = [];
  function addNode(type, config, position) {
    const node = { nodeId: makeId("flow-node"), type, position, config };
    nodes.push(node);
    return node;
  }
  function connect(from, fromPort, to, toPort) {
    edges.push({
      edgeId: makeId("flow-edge"),
      from: { nodeId: from.nodeId, portId: fromPort },
      to: { nodeId: to.nodeId, portId: toPort }
    });
  }

  const storedReferences = template.referenceInputs || [];
  const referenceInputs = storedReferences.length
    ? storedReferences
    : [{ favoriteId: "", sha256: "", name: "" }];
  const references = referenceInputs.map((reference, index) => addNode("reference-input", {
    sourceType: "favorite",
    sourceId: reference.favoriteId,
    sha256: reference.sha256
  }, { x: 0, y: index * 140 }));
  const parameters = template.variables.map((variable, index) => addNode("parameter-input", {
    name: variable.name,
    values: [...variable.values]
  }, { x: 240, y: index * 140 }));

  const generators = template.steps.map((step, index) => {
    const generator = addNode("image-generation", {
      promptTemplate: step.promptTemplate,
      mode: step.mode,
      repeatCount: step.repeatCount,
      inputMode: index === 0 ? "once" : "per-image",
      maxItems: step.maxItems,
      aspectRatio: step.aspectRatio,
      transparentBackground: step.transparentBackground
    }, { x: 520 + index * 560, y: 0 });
    if (index === 0) for (const reference of references) connect(reference, "image", generator, "references");
    for (const parameter of parameters) connect(parameter, "parameters", generator, "parameters");
    return generator;
  });

  if (generators.length === 2) {
    const resultRule = template.resultRule;
    const selection = addNode("result-selection", {
      mode: resultRule.mode,
      ordinal: resultRule.mode === "ordinal" ? resultRule.ordinal : 1,
      maxResultsPerItem: resultRule.mode === "all" ? resultRule.maxResultsPerItem : 1
    }, { x: 800, y: 180 });
    connect(generators[0], "candidates", selection, "candidates");
    connect(selection, "selectedSet", generators[1], "references");
  }

  const finalX = generators.at(-1).position.x;
  const finalSelection = addNode("result-selection", {
    mode: "all", ordinal: 1, maxResultsPerItem: MAX_ITEMS
  }, { x: finalX + 240, y: 0 });
  const output = addNode("delivery-output", { name: "交付输出" }, { x: finalX + 480, y: 0 });
  connect(generators.at(-1), "candidates", finalSelection, "candidates");
  connect(finalSelection, "selectedSet", output, "images");
  if (nodes.length > MAX_NODES || edges.length > MAX_EDGES) {
    throw new RangeError(`旧模板转换后超过新流程规模上限（${MAX_NODES} 节点、${MAX_EDGES} 连线）；原模板未更改。`);
  }

  return Object.freeze({
    sourceTemplate: Object.freeze({ templateId: template.templateId, revision: template.revision }),
    graph: Object.freeze({
      flowId,
      projectId,
      name: `${template.name} · 图形流程`,
      revision: 1,
      nodes: Object.freeze(nodes),
      edges: Object.freeze(edges)
    })
  });
}
