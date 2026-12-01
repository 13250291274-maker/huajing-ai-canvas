"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const panelPath = pathToFileURL(path.join(__dirname, "..", "renderer", "canvas", "workbench", "ui", "creativeFlowPanel.mjs"));

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.multiple = false;
    this.textContent = "";
    this.className = "";
    this.type = "";
    this.capturedPointerId = null;
  }

  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue;
      node.parentElement = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "class") this.className = String(value);
    if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatch(type, properties = {}) {
    const event = { target: this, preventDefault() {}, ...properties };
    for (const listener of this.listeners.get(type) || []) listener(event);
  }

  setPointerCapture(pointerId) {
    this.capturedPointerId = pointerId;
  }
}

class FakeDocument {
  createElement(tagName) {
    return new FakeElement(tagName);
  }
}

function graphDefinition() {
  return {
    flowId: "flow-panel",
    projectId: "project-panel",
    name: "商品图流程",
    revision: 1,
    nodes: [
      { nodeId: "reference-panel", type: "reference-input", position: { x: 0, y: 0 }, config: { sourceType: "version", sourceId: "version-panel", sha256: "a".repeat(64) } },
      { nodeId: "generation-panel", type: "image-generation", position: { x: 100, y: 0 }, config: { promptTemplate: "商品图 {{产品}}" } },
      { nodeId: "selection-panel", type: "manual-selection", position: { x: 200, y: 0 }, config: {} },
      { nodeId: "refinement-panel", type: "local-refinement", position: { x: 300, y: 0 }, config: { rows: 2, cols: 2, overlap: 32, promptTemplate: "精修" } },
      { nodeId: "delivery-panel", type: "delivery-output", position: { x: 400, y: 0 }, config: { name: "主图交付" } }
    ],
    edges: [
      { edgeId: "edge-1", from: { nodeId: "reference-panel", portId: "image" }, to: { nodeId: "generation-panel", portId: "references" } },
      { edgeId: "edge-2", from: { nodeId: "generation-panel", portId: "candidates" }, to: { nodeId: "selection-panel", portId: "candidates" } },
      { edgeId: "edge-3", from: { nodeId: "selection-panel", portId: "selected" }, to: { nodeId: "refinement-panel", portId: "source" } },
      { edgeId: "edge-4", from: { nodeId: "refinement-panel", portId: "result" }, to: { nodeId: "delivery-panel", portId: "images" } }
    ]
  };
}

function walk(root) {
  return [root, ...root.children.flatMap(walk)];
}

function allWith(root, attribute, value) {
  return walk(root).filter((element) => element.getAttribute(attribute) === value);
}

function oneWith(root, attribute, value) {
  const result = allWith(root, attribute, value)[0];
  assert.ok(result, `expected ${attribute}=${value}`);
  return result;
}

function textContent(root) {
  return walk(root).map((element) => element.textContent).filter(Boolean).join(" ");
}

let panelModule;
async function requirePanel() {
  panelModule ||= await import(panelPath);
  return panelModule;
}

function baseData(overrides = {}) {
  return {
    activeProjectId: "project-panel",
    flows: [graphDefinition()],
    activeFlowId: "flow-panel",
    runs: [],
    ...overrides
  };
}

test("creates and switches flows through host actions", async () => {
  const { createCreativeFlowPanel } = await requirePanel();
  const calls = [];
  const document = new FakeDocument();
  const panel = createCreativeFlowPanel({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  const container = document.createElement("main");
  panel.render(container, baseData({ flows: [graphDefinition(), { ...graphDefinition(), flowId: "flow-second", name: "第二个流程" }] }));

  const name = oneWith(container, "data-field", "new-flow-name");
  name.value = "新品流程";
  oneWith(container, "data-action", "creative-flow:create").dispatch("click");
  const switcher = oneWith(container, "data-field", "active-flow");
  switcher.value = "flow-second";
  switcher.dispatch("change");

  assert.deepEqual(calls, [
    { action: "creative-flow:create", payload: { projectId: "project-panel", name: "新品流程" } },
    { action: "creative-flow:switch", payload: { flowId: "flow-second" } }
  ]);
});

test("offers explicit template duplication and current-session graph undo and redo controls", async () => {
  const { createCreativeFlowPanel } = await requirePanel();
  const calls = [];
  const document = new FakeDocument();
  const panel = createCreativeFlowPanel({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  const container = document.createElement("main");
  panel.render(container, baseData({ canUndo: true, canRedo: false }));

  assert.equal(oneWith(container, "data-action", "creative-flow:undo").disabled, false);
  assert.equal(oneWith(container, "data-action", "creative-flow:redo").disabled, true);
  oneWith(container, "data-action", "creative-flow:undo").dispatch("click");
  oneWith(container, "data-action", "creative-flow:redo").dispatch("click");
  oneWith(container, "data-action", "creative-flow:duplicate-template").dispatch("click");

  assert.deepEqual(calls, [
    { action: "creative-flow:undo", payload: { flowId: "flow-panel" } },
    { action: "creative-flow:redo", payload: { flowId: "flow-panel" } },
    { action: "creative-flow:duplicate-template", payload: { flowId: "flow-panel" } }
  ]);
});

test("moves a node with native pointer events and submits only its new position", async () => {
  const { createCreativeFlowPanel } = await requirePanel();
  const calls = [];
  const document = new FakeDocument();
  const panel = createCreativeFlowPanel({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  const container = document.createElement("main");
  panel.render(container, baseData());
  const card = oneWith(container, "data-node-id", "generation-panel");

  card.dispatch("pointerdown", { pointerId: 7, button: 0, clientX: 10, clientY: 20 });
  card.dispatch("pointermove", { pointerId: 7, clientX: 45, clientY: 70 });
  assert.deepEqual(calls, []);
  card.dispatch("pointerup", { pointerId: 7, clientX: 50, clientY: 80 });

  assert.deepEqual(calls, [{
    action: "creative-flow:update-node",
    payload: { flowId: "flow-panel", nodeId: "generation-panel", patch: { position: { x: 140, y: 60 } } }
  }]);
  assert.equal(card.capturedPointerId, 7);
});

test("adds and configures the result-selection node with candidates and selected-set ports", async () => {
  const { createCreativeFlowPanel } = await requirePanel();
  const calls = [];
  const document = new FakeDocument();
  const panel = createCreativeFlowPanel({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  const container = document.createElement("main");
  panel.render(container, baseData());

  oneWith(container, "data-field", "new-node-type").value = "result-selection";
  oneWith(container, "data-action", "creative-flow:add-node").dispatch("click");

  assert.deepEqual(calls[0], {
    action: "creative-flow:add-node",
    payload: {
      flowId: "flow-panel",
      type: "result-selection",
      position: { x: 500, y: 0 },
      config: { mode: "ordinal", ordinal: 1, maxResultsPerItem: 1 }
    }
  });
  const graph = graphDefinition();
  graph.nodes.push({
    nodeId: "result-selection-panel", type: "result-selection", position: { x: 500, y: 0 },
    config: { mode: "ordinal", ordinal: 1, maxResultsPerItem: 1 }
  });
  const graphContainer = document.createElement("main");
  panel.render(graphContainer, baseData({ flows: [graph] }));
  assert.ok(oneWith(graphContainer, "data-node-config", "result-selection-panel:mode"));
  assert.ok(oneWith(graphContainer, "data-node-config", "result-selection-panel:ordinal"));
  assert.ok(oneWith(graphContainer, "data-node-config", "result-selection-panel:maxResultsPerItem"));
  const mode = oneWith(graphContainer, "data-node-config", "result-selection-panel:mode");
  assert.deepEqual(mode.children.map(({ value }) => value), ["ordinal", "all"]);
  assert.ok(allWith(graphContainer, "data-field", "edge-from")[0].children.some((option) =>
    option.value === JSON.stringify({ nodeId: "result-selection-panel", portId: "selectedSet" })));
  assert.ok(allWith(graphContainer, "data-field", "edge-to")[0].children.some((option) =>
    option.value === JSON.stringify({ nodeId: "result-selection-panel", portId: "candidates" })));
});

test("adds nodes with safe defaults and emits only allowed config patches", async () => {
  const { createCreativeFlowPanel } = await requirePanel();
  const calls = [];
  const document = new FakeDocument();
  const panel = createCreativeFlowPanel({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  const container = document.createElement("main");
  panel.render(container, baseData());

  const nodeType = oneWith(container, "data-field", "new-node-type");
  nodeType.value = "image-generation";
  oneWith(container, "data-action", "creative-flow:add-node").dispatch("click");
  const generationPrompt = oneWith(container, "data-node-config", "generation-panel:promptTemplate");
  generationPrompt.value = "  原文 {{产品}}  ";
  generationPrompt.dispatch("change");

  assert.deepEqual(calls[0], {
    action: "creative-flow:add-node",
    payload: {
      flowId: "flow-panel",
      type: "image-generation",
      position: { x: 500, y: 0 },
      config: {
        promptTemplate: "",
        mode: "pair",
        repeatCount: 1,
        inputMode: "once",
        maxItems: 100,
        aspectRatio: "auto",
        transparentBackground: false
      }
    }
  });
  assert.deepEqual(calls[1], {
    action: "creative-flow:update-node",
    payload: {
      flowId: "flow-panel",
      nodeId: "generation-panel",
      patch: { config: { promptTemplate: "  原文 {{产品}}  " } }
    }
  });
});

test("renders the approved configuration fields for all seven node types", async () => {
  const { createCreativeFlowPanel } = await requirePanel();
  const document = new FakeDocument();
  const panel = createCreativeFlowPanel({ document });
  const graph = graphDefinition();
  graph.nodes.push({ nodeId: "parameter-panel", type: "parameter-input", position: { x: 0, y: 100 }, config: { name: "产品", values: ["茶杯"] } });
  graph.nodes.push({ nodeId: "result-selection-panel", type: "result-selection", position: { x: 500, y: 0 }, config: { mode: "ordinal", ordinal: 1, maxResultsPerItem: 1 } });
  const container = document.createElement("main");
  panel.render(container, baseData({ flows: [graph] }));

  for (const field of ["sourceType", "sourceId", "sha256", "name", "values", "promptTemplate", "mode", "repeatCount", "inputMode", "maxItems", "aspectRatio", "transparentBackground", "rows", "cols", "overlap", "ordinal", "maxResultsPerItem"]) {
    assert.ok(allWith(container, "data-node-config", `reference-panel:${field}`).length
      || allWith(container, "data-node-config", `parameter-panel:${field}`).length
      || allWith(container, "data-node-config", `generation-panel:${field}`).length
      || allWith(container, "data-node-config", `refinement-panel:${field}`).length
      || allWith(container, "data-node-config", `delivery-panel:${field}`).length
      || allWith(container, "data-node-config", `result-selection-panel:${field}`).length,
    `expected a control for ${field}`);
  }
  assert.match(textContent(oneWith(container, "data-node-id", "selection-panel")), /等待用户明确选择/);
  assert.doesNotMatch(textContent(container), /提示词预审|逐块审核/);
});

test("shows compiler errors with node and edge locations and exposes edge edit actions", async () => {
  const { createCreativeFlowPanel } = await requirePanel();
  const calls = [];
  const document = new FakeDocument();
  const panel = createCreativeFlowPanel({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  const graph = graphDefinition();
  graph.nodes.find(({ nodeId }) => nodeId === "generation-panel").config.promptTemplate = "  ";
  graph.edges[0].to.portId = "missing-port";
  const container = document.createElement("main");
  panel.render(container, baseData({ flows: [graph] }));

  assert.match(textContent(container), /generation-panel/);
  assert.match(textContent(container), /edge-1/);
  assert.equal(oneWith(container, "data-validation-node", "generation-panel").getAttribute("data-validation-code"), "prompt-required");
  assert.equal(oneWith(container, "data-validation-edge", "edge-1").getAttribute("data-validation-code"), "invalid-target-port");
  assert.equal(oneWith(container, "data-action", "creative-flow:start").disabled, true);

  const source = oneWith(container, "data-field", "edge-from");
  const target = oneWith(container, "data-field", "edge-to");
  source.value = JSON.stringify({ nodeId: "reference-panel", portId: "image" });
  target.value = JSON.stringify({ nodeId: "generation-panel", portId: "references" });
  oneWith(container, "data-action", "creative-flow:add-edge").dispatch("click");
  oneWith(container, "data-edge-remove", "edge-1").dispatch("click");

  assert.deepEqual(calls, [
    {
      action: "creative-flow:add-edge",
      payload: {
        flowId: "flow-panel",
        from: { nodeId: "reference-panel", portId: "image" },
        to: { nodeId: "generation-panel", portId: "references" }
      }
    },
    { action: "creative-flow:remove-edge", payload: { flowId: "flow-panel", edgeId: "edge-1" } }
  ]);
});

test("previews generation counts and pending selection ranges within the 200 item hard limit", async () => {
  const { createCreativeFlowPanel } = await requirePanel();
  const calls = [];
  const document = new FakeDocument();
  const panel = createCreativeFlowPanel({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  const graph = graphDefinition();
  graph.nodes.find(({ nodeId }) => nodeId === "generation-panel").config.repeatCount = 3;
  graph.nodes.push({
    nodeId: "generation-next",
    type: "image-generation",
    position: { x: 500, y: 0 },
    config: { promptTemplate: "二次生图", mode: "pair", repeatCount: 1, inputMode: "per-image", maxItems: 100, aspectRatio: "auto", transparentBackground: false }
  });
  graph.edges.push({
    edgeId: "edge-selection-next",
    from: { nodeId: "selection-panel", portId: "selectedSet" },
    to: { nodeId: "generation-next", portId: "references" }
  });
  const container = document.createElement("main");
  panel.render(container, baseData({ flows: [graph] }));

  const budget = oneWith(container, "data-field", "run-budget");
  assert.equal(budget.value, "100");
  assert.equal(budget.getAttribute("min"), "1");
  assert.equal(budget.getAttribute("max"), "200");
  assert.match(textContent(container), /generation-panel.*3 项/);
  assert.match(textContent(container), /generation-next.*1–3 项/);
  assert.match(textContent(container), /人工选片待定.*1–3 项/);
  assert.match(textContent(container), /流程总计.*4–6 项/);

  const start = oneWith(container, "data-action", "creative-flow:start");
  start.dispatch("click");
  assert.deepEqual(calls.at(-1), { action: "creative-flow:start", payload: { flowId: "flow-panel", runBudget: 100 } });

  budget.value = "201";
  budget.dispatch("input");
  assert.equal(start.disabled, true);
  budget.value = "200";
  budget.dispatch("input");
  assert.equal(start.disabled, false);
  start.dispatch("click");
  assert.deepEqual(calls.at(-1), { action: "creative-flow:start", payload: { flowId: "flow-panel", runBudget: 200 } });
});

test("renders run states and gives manual selection, pause, retry, and unknown reconciliation actions", async () => {
  const { createCreativeFlowPanel } = await requirePanel();
  const calls = [];
  const document = new FakeDocument();
  const panel = createCreativeFlowPanel({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  const graph = graphDefinition();
  const run = (runId, status, nodeStates) => ({
    runId,
    flowId: graph.flowId,
    status,
    currentNodeId: nodeStates.find(({ status: nodeStatus }) => ["running", "awaiting-selection", "submission-unknown", "failed"].includes(nodeStatus))?.nodeId || null,
    snapshot: { graph },
    nodes: nodeStates
  });
  const common = [
    { nodeId: "reference-panel", type: "reference-input", status: "completed", output: { image: { sourceId: "version-panel" } }, safeToRetry: false },
    { nodeId: "generation-panel", type: "image-generation", status: "completed", output: { candidates: [{ candidateId: "candidate-1", title: "候选一" }, { candidateId: "candidate-2", title: "候选二" }] }, safeToRetry: false },
    { nodeId: "selection-panel", type: "manual-selection", status: "awaiting-selection", output: null, safeToRetry: false },
    { nodeId: "refinement-panel", type: "local-refinement", status: "pending", output: null, safeToRetry: false },
    { nodeId: "delivery-panel", type: "delivery-output", status: "pending", output: null, safeToRetry: false }
  ];
  const runs = [
    run("run-select", "awaiting-selection", common),
    run("run-waiting-output", "waiting-output", common.map((state) => state.nodeId === "generation-panel"
      ? { ...state, status: "waiting-output" }
      : state.nodeId === "selection-panel" ? { ...state, status: "pending" } : state)),
    run("run-running", "running", common.map((state) => state.nodeId === "generation-panel"
      ? { ...state, status: "running" }
      : state.nodeId === "selection-panel" ? { ...state, status: "pending" } : state)),
    run("run-paused", "paused", common.map((state) => state.nodeId === "selection-panel" ? { ...state, status: "pending" } : state)),
    run("run-safe-failure", "failed", common.map((state) => state.nodeId === "generation-panel" ? { ...state, status: "failed", safeToRetry: true } : state)),
    run("run-unsafe-failure", "failed", common.map((state) => state.nodeId === "generation-panel" ? { ...state, status: "failed", safeToRetry: false } : state)),
    run("run-unknown", "submission-unknown", common.map((state) => state.nodeId === "generation-panel" ? { ...state, status: "submission-unknown", output: null } : state)),
    run("run-paused-unknown", "paused", common.map((state) => state.nodeId === "generation-panel" ? { ...state, status: "submission-unknown", output: null } : state))
  ];
  const container = document.createElement("main");
  panel.render(container, baseData({ runs }));

  const selectCard = oneWith(container, "data-run-id", "run-select");
  const choices = allWith(selectCard, "data-candidate-id", "candidate-1");
  assert.equal(choices.length, 1);
  choices[0].checked = true;
  oneWith(selectCard, "data-action", "creative-flow:select").dispatch("click");
  oneWith(oneWith(container, "data-run-id", "run-running"), "data-action", "creative-flow:pause").dispatch("click");
  oneWith(oneWith(container, "data-run-id", "run-paused"), "data-action", "creative-flow:resume").dispatch("click");
  oneWith(oneWith(container, "data-run-id", "run-safe-failure"), "data-action", "creative-flow:retry-node").dispatch("click");
  assert.equal(allWith(oneWith(container, "data-run-id", "run-unsafe-failure"), "data-action", "creative-flow:retry-node").length, 0);
  const unknownCard = oneWith(container, "data-run-id", "run-unknown");
  const waitingOutputCard = oneWith(container, "data-run-id", "run-waiting-output");
  assert.match(textContent(waitingOutputCard), /等待画布任务完成/);
  assert.equal(allWith(waitingOutputCard, "data-action", "creative-flow:resume").length, 0);
  assert.equal(allWith(unknownCard, "data-action", "creative-flow:resume").length, 0);
  const reconcileNotSubmitted = allWith(unknownCard, "data-action", "creative-flow:reconcile")
    .find((button) => button.getAttribute("data-resolution") === "not-submitted");
  assert.ok(reconcileNotSubmitted);
  reconcileNotSubmitted.dispatch("click");
  assert.equal(allWith(oneWith(container, "data-run-id", "run-paused-unknown"), "data-action", "creative-flow:resume").length, 0);

  assert.deepEqual(calls, [
    { action: "creative-flow:select", payload: { runId: "run-select", nodeId: "selection-panel", selection: ["candidate-1"] } },
    { action: "creative-flow:pause", payload: { runId: "run-running" } },
    { action: "creative-flow:resume", payload: { runId: "run-paused" } },
    { action: "creative-flow:retry-node", payload: { runId: "run-safe-failure", nodeId: "generation-panel" } },
    { action: "creative-flow:reconcile", payload: { runId: "run-unknown", nodeId: "generation-panel", resolution: { status: "not-submitted" } } }
  ]);
});

test("offers a direct path from a waiting refinement node to its saved refinement job", async () => {
  const { createCreativeFlowPanel } = await requirePanel();
  const calls = [];
  const document = new FakeDocument();
  const panel = createCreativeFlowPanel({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  const graph = graphDefinition();
  const run = {
    runId: "run-refinement",
    flowId: graph.flowId,
    status: "waiting-output",
    snapshot: { graph },
    nodes: graph.nodes.map((node) => node.nodeId === "refinement-panel"
      ? { nodeId: node.nodeId, type: node.type, status: "waiting-output", operation: { kind: "refinement", jobId: "job-saved" } }
      : { nodeId: node.nodeId, type: node.type, status: "completed", output: {} })
  };
  const container = document.createElement("main");
  panel.render(container, baseData({ runs: [run] }));

  oneWith(container, "data-action", "creative-flow:open-refinement-job").dispatch("click");
  assert.deepEqual(calls, [{
    action: "creative-flow:open-refinement-job",
    payload: { runId: "run-refinement", nodeId: "refinement-panel", jobId: "job-saved" }
  }]);
});

