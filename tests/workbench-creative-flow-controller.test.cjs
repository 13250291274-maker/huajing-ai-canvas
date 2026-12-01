"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const controllerPath = pathToFileURL(path.join(root, "renderer", "canvas", "workbench", "services", "creativeFlowController.mjs"));

function clone(value) { return value === undefined ? value : structuredClone(value); }

function project(id = "creative-project-one") {
  return { id, name: "个人工作室", archived: false };
}

function createCreative() {
  const projects = new Map([["project-one", project("project-one")]]);
  const flows = new Map();
  const runs = new Map();
  const creative = {
    projects: {
      async getProject(id) { return clone(projects.get(id) || null); },
      async listProjects() { return [...projects.values()].map(clone); }
    },
    flows: {
      async getFlow(id) { return clone(flows.get(id) || null); },
      async createFlow(flow) {
        if (flows.has(flow.id)) throw new Error("duplicate flow");
        const saved = { ...clone(flow), revision: 1 };
        flows.set(saved.id, saved);
        return clone(saved);
      },
      async updateFlow(id, expectedRevision, patch) {
        const current = flows.get(id);
        if (!current) throw new Error("missing flow");
        if (current.revision !== expectedRevision) throw Object.assign(new Error("stale flow"), { name: "ConflictError" });
        const saved = { ...current, ...clone(patch), revision: expectedRevision + 1 };
        flows.set(id, saved);
        return clone(saved);
      },
      async listFlowsByProject(projectId) {
        return [...flows.values()].filter((flow) => flow.projectId === projectId).map(clone);
      }
    },
    runs: {
      async getRun(id) { return clone(runs.get(id) || null); },
      async listRunsByProject(projectId) { return [...runs.values()].filter((run) => run.projectId === projectId).map(clone); }
    }
  };
  return { creative, flows, runs };
}

function validGraph(flowId = "flow-one", projectId = "project-one") {
  return {
    flowId,
    projectId,
    name: "测试流程",
    revision: 1,
    nodes: [
      { nodeId: "reference-one", type: "reference-input", position: { x: 0, y: 0 }, config: { sourceType: "version", sourceId: "version-one", sha256: "a".repeat(64) } },
      { nodeId: "generation-one", type: "image-generation", position: { x: 100, y: 0 }, config: { promptTemplate: "商品图" } },
      { nodeId: "selection-one", type: "manual-selection", position: { x: 200, y: 0 }, config: {} },
      { nodeId: "delivery-one", type: "delivery-output", position: { x: 300, y: 0 }, config: { name: "交付" } }
    ],
    edges: [
      { edgeId: "edge-reference", from: { nodeId: "reference-one", portId: "image" }, to: { nodeId: "generation-one", portId: "references" } },
      { edgeId: "edge-generation", from: { nodeId: "generation-one", portId: "candidates" }, to: { nodeId: "selection-one", portId: "candidates" } },
      { edgeId: "edge-delivery", from: { nodeId: "selection-one", portId: "selectedSet" }, to: { nodeId: "delivery-one", portId: "images" } }
    ]
  };
}

function runServiceStub(overrides = {}) {
  return {
    async createRun() { return { runId: "run-one" }; },
    async resume() { return { status: "completed" }; },
    async pause() { return { status: "paused" }; },
    async select() { return { status: "completed" }; },
    async reconcile() { return { status: "paused" }; },
    async completeWaitingNode() { return { status: "completed" }; },
    async restoreWaitingNode() { return { status: "waiting-output" }; },
    async markWaitingUnknown() { return { status: "submission-unknown" }; },
    async failWaitingNode() { return { status: "failed" }; },
    async retryNode() { return { status: "completed" }; },
    ...overrides
  };
}

async function loadController() { return import(controllerPath); }

test("creates and refreshes only flows owned by the active creative project", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows } = createCreative();
  const snapshots = [];
  const controller = createCreativeFlowController({
    creative,
    runService: runServiceStub(),
    setFlowData: (data) => snapshots.push(clone(data)),
    uuid: () => "new-flow",
    now: () => 10
  });

  await controller.refresh({ projectId: "project-one" });
  const created = await controller.handleAction("creative-flow:create", { projectId: "project-one", name: "新品流程" });

  assert.equal(created.id, "flow-new-flow");
  assert.equal(created.projectId, "project-one");
  assert.deepEqual(created.graph, { nodes: [], edges: [], revision: 1 });
  assert.equal(flows.get(created.id).revision, 1);
  assert.equal(snapshots.at(-1).activeFlowId, created.id);
  assert.equal(snapshots.at(-1).flows[0].flowId, created.id);
});

test("persists node and edge edits with increasing revisions and removes incident edges", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows } = createCreative();
  flows.set("flow-one", { id: "flow-one", projectId: "project-one", name: "测试流程", graph: { nodes: [], edges: [] }, revision: 1, createdAt: 1, updatedAt: 1 });
  const controller = createCreativeFlowController({ creative, runService: runServiceStub(), setFlowData() {}, uuid: (() => { let id = 0; return () => `id-${++id}`; })(), now: () => 20 });
  await controller.refresh({ projectId: "project-one" });

  const first = await controller.handleAction("creative-flow:add-node", { flowId: "flow-one", type: "reference-input", position: { x: 0, y: 0 }, config: { sourceType: "version", sourceId: "version-one", sha256: "a".repeat(64) } });
  const second = await controller.handleAction("creative-flow:add-node", { flowId: "flow-one", type: "image-generation", position: { x: 100, y: 0 }, config: { promptTemplate: "图" } });
  const edge = await controller.handleAction("creative-flow:add-edge", { flowId: "flow-one", from: { nodeId: first.nodes[0].nodeId, portId: "image" }, to: { nodeId: second.nodes[1].nodeId, portId: "references" } });
  await controller.handleAction("creative-flow:update-node", { flowId: "flow-one", nodeId: second.nodes[1].nodeId, patch: { config: { promptTemplate: "  自定义原文  " } } });
  const removed = await controller.handleAction("creative-flow:remove-node", { flowId: "flow-one", nodeId: first.nodes[0].nodeId });

  assert.ok(Array.isArray(edge.edges), JSON.stringify({ first, second, edge, removed }));
  assert.equal(edge.edges[0].edgeId, "flow-edge-id-3");
  assert.equal(removed.nodes.length, 1);
  assert.deepEqual(removed.edges, []);
  assert.equal(removed.nodes[0].config.promptTemplate, "  自定义原文  ");
  assert.equal(flows.get("flow-one").revision, 6);
  assert.equal(removed.revision, 6);
});

test("accepts the result-selection editor node type", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows } = createCreative();
  flows.set("flow-one", { id: "flow-one", projectId: "project-one", name: "测试流程", graph: { nodes: [], edges: [] }, revision: 1, createdAt: 1, updatedAt: 1 });
  const controller = createCreativeFlowController({ creative, runService: runServiceStub(), setFlowData() {}, uuid: () => "result" });
  await controller.refresh({ projectId: "project-one" });

  const result = await controller.handleAction("creative-flow:add-node", {
    flowId: "flow-one", type: "result-selection", position: { x: 0, y: 0 },
    config: { mode: "ordinal", ordinal: 1, maxResultsPerItem: 1 }
  });

  assert.equal(result.nodes[0].type, "result-selection");
  assert.deepEqual(result.nodes[0].config, { mode: "ordinal", ordinal: 1, maxResultsPerItem: 1 });
});

test("undoes and redoes graph edits in the current session without touching runs", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows, runs } = createCreative();
  const graph = validGraph();
  flows.set("flow-one", { id: "flow-one", projectId: graph.projectId, name: graph.name, graph: { nodes: graph.nodes, edges: graph.edges }, revision: 1, createdAt: 1, updatedAt: 1 });
  runs.set("run-one", {
    runId: "run-one", flowId: "flow-one", projectId: graph.projectId, status: "waiting-output",
    nodes: [{ nodeId: "generation-one", status: "waiting-output", operation: { batchId: "batch-one" } }]
  });
  const runCalls = [];
  const snapshots = [];
  const controller = createCreativeFlowController({
    creative,
    runService: runServiceStub(Object.fromEntries([
      "createRun", "resume", "pause", "select", "reconcile", "completeWaitingNode", "restoreWaitingNode",
      "markWaitingUnknown", "failWaitingNode", "retryNode"
    ].map((method) => [method, async () => { runCalls.push(method); return {}; }]))),
    setFlowData: (data) => snapshots.push(clone(data)),
    resolveWaitingOperation: async () => ({ status: "completed", output: {} }),
    now: () => 20
  });
  await controller.refresh({ projectId: graph.projectId });
  runCalls.length = 0;
  await controller.handleAction("creative-flow:update-node", {
    flowId: "flow-one", nodeId: "reference-one", patch: { position: { x: 10, y: 5 } }
  });
  await controller.handleAction("creative-flow:update-node", {
    flowId: "flow-one", nodeId: "reference-one", patch: { position: { x: 20, y: 15 } }
  });

  const undone = await controller.handleAction("creative-flow:undo", { flowId: "flow-one" });
  const redone = await controller.handleAction("creative-flow:redo", { flowId: "flow-one" });

  assert.deepEqual(undone.nodes.find(({ nodeId }) => nodeId === "reference-one").position, { x: 10, y: 5 });
  assert.deepEqual(redone.nodes.find(({ nodeId }) => nodeId === "reference-one").position, { x: 20, y: 15 });
  assert.equal(snapshots.at(-1).canUndo, true);
  assert.equal(snapshots.at(-1).canRedo, false);
  assert.deepEqual(runCalls, []);
});

test("bounds graph undo history to the most recent fifty edits", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows } = createCreative();
  const graph = validGraph();
  flows.set("flow-one", { id: "flow-one", projectId: graph.projectId, name: graph.name, graph: { nodes: graph.nodes, edges: graph.edges }, revision: 1, createdAt: 1, updatedAt: 1 });
  const controller = createCreativeFlowController({ creative, runService: runServiceStub(), setFlowData() {}, now: () => 20 });
  await controller.refresh({ projectId: graph.projectId });
  for (let position = 1; position <= 55; position += 1) {
    await controller.handleAction("creative-flow:update-node", {
      flowId: "flow-one", nodeId: "reference-one", patch: { position: { x: position, y: 0 } }
    });
  }

  let result;
  for (let edit = 0; edit < 50; edit += 1) result = await controller.handleAction("creative-flow:undo", { flowId: "flow-one" });

  assert.deepEqual(result.nodes.find(({ nodeId }) => nodeId === "reference-one").position, { x: 5, y: 0 });
});

test("duplicates a flow as an isolated template with fresh graph IDs and no run records", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows, runs } = createCreative();
  const graph = validGraph();
  flows.set("flow-one", { id: "flow-one", projectId: graph.projectId, name: graph.name, graph: { nodes: graph.nodes, edges: graph.edges }, revision: 3, createdAt: 1, updatedAt: 2 });
  runs.set("run-one", { runId: "run-one", flowId: "flow-one", projectId: graph.projectId, status: "completed", nodes: [] });
  const runCalls = [];
  let uuid = 0;
  const controller = createCreativeFlowController({
    creative,
    runService: runServiceStub({ async createRun() { runCalls.push("createRun"); return { runId: "unexpected" }; } }),
    setFlowData() {},
    uuid: () => `copy-${++uuid}`,
    now: () => 10
  });
  await controller.refresh({ projectId: graph.projectId });

  const copied = await controller.handleAction("creative-flow:duplicate-template", { flowId: "flow-one" });

  assert.equal(copied.id, "flow-copy-1");
  assert.equal(copied.projectId, "project-one");
  assert.equal(copied.name, "测试流程（模板）");
  assert.equal(copied.revision, 1);
  assert.equal(copied.graph.revision, 1);
  assert.equal(copied.graph.nodes.length, graph.nodes.length);
  assert.equal(copied.graph.edges.length, graph.edges.length);
  assert.ok(copied.graph.nodes.every(({ nodeId }) => !graph.nodes.some((node) => node.nodeId === nodeId)));
  assert.ok(copied.graph.edges.every(({ edgeId }) => !graph.edges.some((edge) => edge.edgeId === edgeId)));
  assert.ok(copied.graph.edges.every(({ from, to }) => copied.graph.nodes.some(({ nodeId }) => nodeId === from.nodeId)
    && copied.graph.nodes.some(({ nodeId }) => nodeId === to.nodeId)));
  assert.equal(copied.graph.nodes.find(({ type }) => type === "image-generation").config.promptTemplate, "商品图");
  assert.equal(runs.size, 1);
  assert.deepEqual(runCalls, []);
});

test("validates and freezes the current flow before starting a durable run", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows } = createCreative();
  const graph = validGraph();
  flows.set("flow-one", { id: "flow-one", projectId: graph.projectId, name: graph.name, graph: { nodes: graph.nodes, edges: graph.edges }, revision: 1, createdAt: 1, updatedAt: 1 });
  const calls = [];
  const runService = runServiceStub({
    async createRun(input) { calls.push({ action: "create", input: clone(input) }); return { runId: "run-one", projectId: graph.projectId, flowId: graph.flowId }; },
    async resume(runId) { calls.push({ action: "resume", runId }); return { runId, status: "awaiting-selection" }; }
  });
  const controller = createCreativeFlowController({ creative, runService, setFlowData() {}, now: () => 21 });
  await controller.refresh({ projectId: graph.projectId });

  const result = await controller.handleAction("creative-flow:start", { flowId: "flow-one", inputSummary: { selection: "approved" } });

  assert.notEqual(result.status, "rejected", result.error);
  assert.deepEqual(calls.map(({ action }) => action), ["create", "resume"]);
  assert.deepEqual(calls[0].input.inputSummary, { selection: "approved" });
  assert.equal(calls[0].input.runBudget, 100);
  assert.equal(calls[0].input.graph.revision, 1);
  assert.equal(result.status, "awaiting-selection");
});

test("requires a valid local preflight budget before creating or resuming a run", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows } = createCreative();
  const graph = validGraph();
  graph.nodes.find(({ nodeId }) => nodeId === "generation-one").config.repeatCount = 2;
  flows.set("flow-one", { id: "flow-one", projectId: graph.projectId, name: graph.name, graph: { nodes: graph.nodes, edges: graph.edges }, revision: 1, createdAt: 1, updatedAt: 1 });
  let createCalls = 0;
  let resumeCalls = 0;
  const controller = createCreativeFlowController({
    creative,
    runService: runServiceStub({
      async createRun() { createCalls += 1; return { runId: "run-one" }; },
      async resume() { resumeCalls += 1; return { status: "running" }; }
    }),
    setFlowData() {}
  });
  await controller.refresh({ projectId: graph.projectId });

  const overBudget = await controller.handleAction("creative-flow:start", { flowId: "flow-one", runBudget: 1 });
  const overHardLimit = await controller.handleAction("creative-flow:start", { flowId: "flow-one", runBudget: 201 });

  assert.equal(overBudget.status, "rejected");
  assert.equal(overHardLimit.status, "rejected");
  assert.equal(createCalls, 0);
  assert.equal(resumeCalls, 0);
});

test("rejects an invalid flow without creating a run", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows } = createCreative();
  const graph = validGraph();
  graph.nodes.find(({ nodeId }) => nodeId === "generation-one").config.promptTemplate = "  ";
  flows.set("flow-one", { id: "flow-one", projectId: graph.projectId, name: graph.name, graph: { nodes: graph.nodes, edges: graph.edges }, revision: 1, createdAt: 1, updatedAt: 1 });
  let createdRuns = 0;
  const controller = createCreativeFlowController({
    creative,
    runService: runServiceStub({ async createRun() { createdRuns += 1; } }),
    setFlowData() {},
    onStatus() {}
  });
  await controller.refresh({ projectId: graph.projectId });

  const result = await controller.handleAction("creative-flow:start", { flowId: "flow-one" });

  assert.equal(result.status, "rejected");
  assert.equal(createdRuns, 0);
});

test("refresh reconciles a completed remote operation and reloads its durable run", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows, runs } = createCreative();
  const graph = validGraph();
  flows.set("flow-one", { id: "flow-one", projectId: graph.projectId, name: graph.name, graph: { nodes: graph.nodes, edges: graph.edges }, revision: 1, createdAt: 1, updatedAt: 1 });
  const storedRun = {
    id: "run-one", revision: 1, runId: "run-one", flowId: "flow-one", projectId: graph.projectId,
    status: "waiting-output", paused: true, snapshot: { graph },
    nodes: [{ nodeId: "generation-one", type: "image-generation", status: "waiting-output", operation: { batchId: "batch-one" } }]
  };
  runs.set(storedRun.id, storedRun);
  const calls = [];
  const runService = runServiceStub({
    async completeWaitingNode(runId, nodeId, output) {
      calls.push({ runId, nodeId, output: clone(output) });
      const current = runs.get(runId);
      runs.set(runId, {
        ...current,
        revision: current.revision + 1,
        status: "awaiting-selection",
        nodes: current.nodes.map((node) => node.nodeId === nodeId ? { ...node, status: "completed", output } : node)
      });
      return clone(runs.get(runId));
    }
  });
  const snapshots = [];
  const controller = createCreativeFlowController({
    creative,
    runService,
    setFlowData: (data) => snapshots.push(clone(data)),
    resolveWaitingOperation: async (_run, node) => ({
      status: "completed",
      output: { candidates: [{ id: node.operation.batchId, title: "已完成候选" }] }
    })
  });

  await controller.refresh({ projectId: graph.projectId });

  assert.deepEqual(calls, [{ runId: "run-one", nodeId: "generation-one", output: { candidates: [{ id: "batch-one", title: "已完成候选" }] } }]);
  assert.equal(snapshots.at(-1).runs[0].status, "awaiting-selection");
  assert.equal(snapshots.at(-1).runs[0].nodes[0].status, "completed");
});

test("opens only the refinement job recorded on the matching waiting node", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows, runs } = createCreative();
  const graph = validGraph();
  flows.set("flow-one", { id: "flow-one", projectId: graph.projectId, name: graph.name, graph: { nodes: graph.nodes, edges: graph.edges }, revision: 1, createdAt: 1, updatedAt: 1 });
  runs.set("run-one", {
    runId: "run-one", flowId: "flow-one", projectId: graph.projectId, status: "waiting-output",
    nodes: [{ nodeId: "refine-one", type: "local-refinement", status: "waiting-output", operation: { kind: "refinement", jobId: "job-one" } }]
  });
  const controller = createCreativeFlowController({ creative, runService: runServiceStub(), setFlowData() {} });
  await controller.refresh({ projectId: graph.projectId });

  assert.deepEqual(await controller.handleAction("creative-flow:open-refinement-job", {
    runId: "run-one", nodeId: "refine-one", jobId: "job-one"
  }), { status: "open-refinement-job", jobId: "job-one" });
  const rejected = await controller.handleAction("creative-flow:open-refinement-job", {
    runId: "run-one", nodeId: "refine-one", jobId: "job-other"
  });
  assert.equal(rejected.status, "rejected");
});

test("restores an unknown submission to waiting only after the resolver identifies its operation", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows, runs } = createCreative();
  const graph = validGraph();
  flows.set("flow-one", { id: "flow-one", projectId: graph.projectId, name: graph.name, graph: { nodes: graph.nodes, edges: graph.edges }, revision: 1, createdAt: 1, updatedAt: 1 });
  runs.set("run-one", {
    runId: "run-one", flowId: "flow-one", projectId: graph.projectId, status: "submission-unknown",
    nodes: [{ nodeId: "generation-one", type: "image-generation", status: "submission-unknown", operationKey: "operation-stable" }]
  });
  const restoredOperation = { kind: "generation", batchId: "batch-one", workflowId: "workflow-one", projectId: "canvas-one" };
  const controller = createCreativeFlowController({
    creative,
    runService: runServiceStub({
      async restoreWaitingNode(runId, nodeId, operation) {
        assert.equal(runId, "run-one");
        assert.equal(nodeId, "generation-one");
        assert.deepEqual(operation, restoredOperation);
        const current = runs.get(runId);
        runs.set(runId, { ...current, status: "waiting-output", nodes: current.nodes.map((node) => ({
          ...node, status: "waiting-output", operation
        })) });
        return clone(runs.get(runId));
      }
    }),
    setFlowData() {},
    resolveWaitingOperation: async (_run, node) => {
      assert.equal(node.operationKey, "operation-stable");
      return { status: "waiting-output", operation: restoredOperation };
    }
  });

  await controller.refresh({ projectId: graph.projectId });

  assert.equal(runs.get("run-one").status, "waiting-output");
  assert.deepEqual(runs.get("run-one").nodes[0].operation, restoredOperation);
});

test("copies the chosen legacy template revision into a new project flow without editing it", async () => {
  const { createCreativeFlowController } = await loadController();
  const { creative, flows } = createCreative();
  const projectId = "creative-project-legacy";
  creative.projects.getProject = async (id) => id === projectId ? project(id) : null;
  const template = { templateId: "legacy-one", revision: 2, name: "旧流程", variables: [],
    steps: [{ stepId: "first", name: "第一步", promptTemplate: "  原样  ", maxItems: 20 }] };
  const before = structuredClone(template);
  let sequence = 0;
  let data;
  const controller = createCreativeFlowController({ creative, runService: runServiceStub(), setFlowData: (next) => { data = next; },
    uuid: () => `legacy-copy-${++sequence}`, legacyTemplateStore: { listCurrentTemplates: async () => [template],
      getTemplateRevision: async (id, revision) => id === template.templateId && revision === template.revision ? template : null } });
  await controller.refresh({ projectId });
  assert.deepEqual(data.legacyTemplates, [{ templateId: "legacy-one", revision: 2, name: "旧流程" }]);
  assert.equal(flows.size, 0);
  const copied = await controller.handleAction("creative-flow:convert-legacy-template", { projectId, templateId: "legacy-one", revision: 2 });
  assert.equal(data.activeFlowId, copied.id);
  assert.deepEqual(copied.sourceTemplate, { templateId: "legacy-one", revision: 2 });
  assert.equal(copied.graph.nodes.find(({ type }) => type === "image-generation").config.promptTemplate, "  原样  ");
  assert.deepEqual(template, before);
  assert.equal((await controller.handleAction("creative-flow:convert-legacy-template", { projectId: "foreign-project", templateId: "legacy-one", revision: 2 })).status, "rejected");
  assert.equal(flows.size, 1);
});
