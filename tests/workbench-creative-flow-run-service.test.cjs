"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const servicePath = pathToFileURL(path.join(root, "renderer", "canvas", "workbench", "services", "creativeFlowRunService.mjs"));

function graphDefinition() {
  return {
    flowId: "flow-run-test",
    projectId: "project-run-test",
    name: "运行测试流程",
    revision: 3,
    nodes: [
      { nodeId: "reference", type: "reference-input", position: { x: 0, y: 0 }, config: { sourceType: "version", sourceId: "version-source", sha256: "a".repeat(64) } },
      { nodeId: "generation", type: "image-generation", position: { x: 100, y: 0 }, config: { promptTemplate: "  生成 {{产品}}  " } },
      { nodeId: "selection", type: "manual-selection", position: { x: 200, y: 0 }, config: {} },
      { nodeId: "refinement", type: "local-refinement", position: { x: 300, y: 0 }, config: { rows: 2, cols: 2, overlap: 32, promptTemplate: "精修" } },
      { nodeId: "delivery", type: "delivery-output", position: { x: 400, y: 0 }, config: { name: "交付" } }
    ],
    edges: [
      { edgeId: "edge-reference-generation", from: { nodeId: "reference", portId: "image" }, to: { nodeId: "generation", portId: "references" } },
      { edgeId: "edge-generation-selection", from: { nodeId: "generation", portId: "candidates" }, to: { nodeId: "selection", portId: "candidates" } },
      { edgeId: "edge-selection-refinement", from: { nodeId: "selection", portId: "selected" }, to: { nodeId: "refinement", portId: "source" } },
      { edgeId: "edge-refinement-delivery", from: { nodeId: "refinement", portId: "result" }, to: { nodeId: "delivery", portId: "images" } }
    ]
  };
}

function createRunsStore() {
  const records = new Map();
  const clone = (value) => structuredClone(value);
  return {
    records,
    async createRun(record) {
      if (records.has(record.runId)) throw new Error("run already exists");
      records.set(record.runId, clone(record));
      return clone(record);
    },
    async getRun(runId) {
      const record = records.get(runId);
      return record ? clone(record) : null;
    },
    async updateRun(runId, updater) {
      const current = records.get(runId);
      if (!current) return null;
      const next = updater(clone(current));
      if (next !== undefined) records.set(runId, clone(next));
      return clone(records.get(runId));
    }
  };
}

async function loadService() {
  return import(servicePath);
}

function defaultAdapters(overrides = {}) {
  return {
    generation: async () => ({ status: "completed", output: { candidates: ["candidate-1", "candidate-2"] } }),
    manualSelection: async ({ selection }) => ({ status: "completed", output: { selected: selection } }),
    refinement: async () => ({ status: "completed", output: { result: "refined-image" } }),
    delivery: async () => ({ status: "completed", output: { deliveryId: "delivery-1" } }),
    ...overrides
  };
}

async function setup(overrides = {}) {
  const { createCreativeFlowRunService } = await loadService();
  const runs = overrides.runs || createRunsStore();
  let nextRunId = 0;
  const service = createCreativeFlowRunService({
    runs,
    adapters: defaultAdapters(overrides.adapters),
    uuid: () => `run-${++nextRunId}`,
    now: (() => { let time = 10; return () => ++time; })()
  });
  const graph = overrides.graph || graphDefinition();
  const inputSummary = overrides.inputSummary || { references: [{ sourceId: "version-source", sha256: "a".repeat(64) }], tokenCount: 1 };
  const run = await service.createRun({ graph, inputSummary, runBudget: overrides.runBudget });
  return { service, runs, run, graph, inputSummary };
}

test("freezes the compiled graph and input summary in the run snapshot", async () => {
  const { createCreativeFlowRunService } = await loadService();
  const runs = createRunsStore();
  const graph = graphDefinition();
  const inputSummary = { selectedVersionIds: ["version-source"], digest: "abc123" };
  const runService = createCreativeFlowRunService({ runs, adapters: defaultAdapters(), uuid: () => "run-frozen" });
  const run = await runService.createRun({ graph, inputSummary });

  graph.name = "改过的图";
  inputSummary.selectedVersionIds.push("version-later");
  const resumed = await runService.resume(run.runId);

  assert.equal(resumed.snapshot.graph.name, "运行测试流程");
  assert.equal(resumed.runBudget, 100);
  assert.deepEqual(resumed.snapshot.inputSummary.selectedVersionIds, ["version-source"]);
  assert.equal(Object.isFrozen(resumed.snapshot), true);
  assert.equal(Object.isFrozen(resumed.snapshot.graph), true);
  assert.equal(Object.isFrozen(resumed.snapshot.inputSummary.selectedVersionIds), true);
});

test("runs nodes in topological order and persists each output before the next adapter", async () => {
  const order = [];
  let runs;
  let runId;
  const adapters = defaultAdapters({
    generation: async ({ operationKey, graph, inputSummary }) => {
      order.push("generation");
      const current = await runs.getRun(runId);
      assert.equal(current.nodes.find(({ nodeId }) => nodeId === "generation").status, "running");
      assert.equal(Object.isFrozen(graph), true);
      assert.equal(Object.isFrozen(inputSummary), true);
      assert.ok(operationKey.includes("generation"));
      return { status: "completed", output: { candidates: ["candidate-1"] } };
    },
    refinement: async () => {
      order.push("refinement");
      const current = await runs.getRun(runId);
      assert.equal(current.nodes.find(({ nodeId }) => nodeId === "selection").status, "completed");
      assert.deepEqual(current.nodes.find(({ nodeId }) => nodeId === "generation").output, { candidates: ["candidate-1"] });
      return { status: "completed", output: { result: "refined" } };
    },
    delivery: async () => { order.push("delivery"); return { status: "completed", output: { deliveryId: "done" } }; }
  });
  const result = await setup({ adapters });
  runs = result.runs;
  runId = result.run.runId;

  await result.service.resume(runId);
  await result.service.select(runId, "selection", ["candidate-1"]);

  assert.deepEqual(order, ["generation", "refinement", "delivery"]);
  const saved = await runs.getRun(runId);
  assert.equal(saved.status, "completed");
  assert.deepEqual(saved.nodes.find(({ nodeId }) => nodeId === "delivery").output, { deliveryId: "done" });
});

test("keeps a remotely running generation node resumable without submitting it twice", async () => {
  let generationCalls = 0;
  const result = await setup({ adapters: defaultAdapters({
    generation: async () => {
      generationCalls += 1;
      return { status: "waiting-output", operation: { batchId: "batch-one" } };
    }
  }) });

  const waiting = await result.service.resume(result.run.runId);
  assert.equal(waiting.status, "waiting-output");
  assert.equal(waiting.nodes.find(({ nodeId }) => nodeId === "generation").status, "waiting-output");
  assert.deepEqual(waiting.nodes.find(({ nodeId }) => nodeId === "generation").operation, { batchId: "batch-one" });
  assert.equal((await result.service.resume(result.run.runId)).status, "waiting-output");
  assert.equal(generationCalls, 1);

  const resumed = await result.service.completeWaitingNode(result.run.runId, "generation", {
    candidates: [{ id: "candidate-one" }]
  });
  assert.equal(resumed.status, "awaiting-selection");
  assert.equal(resumed.nodes.find(({ nodeId }) => nodeId === "generation").status, "completed");
  assert.equal(generationCalls, 1);
});

test("persists the stable operation identity when generation creation is unresolved", async () => {
  const result = await setup({ adapters: defaultAdapters({
    generation: async ({ operationKey }) => ({
      status: "submission-unknown", operation: { kind: "generation", operationKey }, error: "创建状态待核实。"
    })
  }) });

  const unknown = await result.service.resume(result.run.runId);

  assert.equal(unknown.status, "submission-unknown");
  assert.deepEqual(unknown.nodes.find(({ nodeId }) => nodeId === "generation").operation, {
    kind: "generation", operationKey: "creative-flow:creative-flow-run-run-1:generation"
  });
});

test("restores an interrupted remote node only after its existing submission is identified", async () => {
  const result = await setup({ adapters: defaultAdapters({
    generation: async ({ operationKey }) => ({
      status: "submission-unknown", operation: { kind: "generation", operationKey }, error: "创建状态待核实。"
    })
  }) });
  await result.service.resume(result.run.runId);

  const waiting = await result.service.restoreWaitingNode(result.run.runId, "generation", {
    kind: "generation", batchId: "batch-existing", workflowId: "workflow-existing", projectId: "canvas-existing"
  });

  assert.equal(waiting.nodes.find(({ nodeId }) => nodeId === "generation").status, "waiting-output");
  assert.deepEqual(waiting.nodes.find(({ nodeId }) => nodeId === "generation").operation, {
    kind: "generation", batchId: "batch-existing", workflowId: "workflow-existing", projectId: "canvas-existing"
  });
  assert.equal(waiting.nodes.find(({ nodeId }) => nodeId === "generation").operationKey,
    "creative-flow:creative-flow-run-run-1:generation");
});

test("accepts a task result after a remote submission was marked unknown and never resends it", async () => {
  let generationCalls = 0;
  const result = await setup({ adapters: defaultAdapters({
    generation: async () => {
      generationCalls += 1;
      return { status: "waiting-output", operation: { batchId: "batch-unknown" } };
    }
  }) });

  await result.service.resume(result.run.runId);
  await result.service.markWaitingUnknown(result.run.runId, "generation", "任务提交结果待核实。");
  const completed = await result.service.completeWaitingNode(result.run.runId, "generation", {
    candidates: [{ id: "candidate-recovered" }]
  });

  assert.equal(completed.status, "awaiting-selection");
  assert.equal(generationCalls, 1);
});

test("turns a known failed remote operation into a non-retryable run failure", async () => {
  const result = await setup({ adapters: defaultAdapters({
    generation: async () => ({ status: "waiting-output", operation: { batchId: "batch-failed" } })
  }) });

  await result.service.resume(result.run.runId);
  const failed = await result.service.failWaitingNode(result.run.runId, "generation", "画布任务明确失败。");

  assert.equal(failed.status, "failed");
  assert.equal(failed.nodes.find(({ nodeId }) => nodeId === "generation").safeToRetry, false);
});

test("manual selection waits for an explicit choice before invoking its adapter", async () => {
  let manualCalls = 0;
  const { service, run, runs } = await setup({ adapters: defaultAdapters({
    manualSelection: async ({ selection }) => {
      manualCalls += 1;
      return { status: "completed", output: { selected: selection } };
    }
  }) });

  const waiting = await service.resume(run.runId);
  assert.equal(waiting.status, "awaiting-selection");
  assert.equal(manualCalls, 0);
  assert.equal((await runs.getRun(run.runId)).nodes.find(({ nodeId }) => nodeId === "selection").status, "awaiting-selection");

  const completed = await service.select(run.runId, "selection", ["candidate-2"]);
  assert.equal(manualCalls, 1);
  assert.equal(completed.status, "completed");
});

test("pausing during a node lets its output persist and prevents the next node from starting", async () => {
  let releaseGeneration;
  let generationStarted;
  const started = new Promise((resolve) => { generationStarted = resolve; });
  const { service, run, runs } = await setup({ adapters: defaultAdapters({
    generation: async () => {
      generationStarted();
      return new Promise((resolve) => { releaseGeneration = resolve; });
    }
  }) });

  const running = service.resume(run.runId);
  await started;
  await service.pause(run.runId);
  releaseGeneration({ status: "completed", output: { candidates: ["candidate-1"] } });
  const paused = await running;

  assert.equal(paused.status, "paused");
  assert.equal((await runs.getRun(run.runId)).nodes.find(({ nodeId }) => nodeId === "generation").status, "completed");
  assert.equal((await runs.getRun(run.runId)).nodes.find(({ nodeId }) => nodeId === "selection").status, "pending");
});

test("selection adapter stays active and honors pause before continuing downstream", async () => {
  let releaseSelection;
  let selectionStarted;
  const started = new Promise((resolve) => { selectionStarted = resolve; });
  const { service, run, runs } = await setup({ adapters: defaultAdapters({
    manualSelection: async () => {
      selectionStarted();
      return new Promise((resolve) => { releaseSelection = resolve; });
    }
  }) });
  await service.resume(run.runId);

  const selecting = service.select(run.runId, "selection", ["candidate-1"]);
  await started;
  const concurrentResume = service.resume(run.runId);
  await service.pause(run.runId);
  releaseSelection({ status: "completed", output: { selected: ["candidate-1"] } });
  const selected = await selecting;
  const resumed = await concurrentResume;

  assert.equal(selected.status, "paused");
  assert.equal(resumed.status, "paused");
  const saved = await runs.getRun(run.runId);
  assert.equal(saved.nodes.find(({ nodeId }) => nodeId === "selection").status, "completed");
  assert.equal(saved.nodes.find(({ nodeId }) => nodeId === "refinement").status, "pending");
});

test("adapter exceptions pause the run and preserve the failing node", async () => {
  const { service, run, runs } = await setup({ adapters: defaultAdapters({
    refinement: async () => { throw new Error("精修适配器异常"); }
  }) });
  await service.resume(run.runId);

  const failed = await service.select(run.runId, "selection", ["candidate-1"]);
  const saved = await runs.getRun(run.runId);

  assert.equal(failed.status, "failed");
  assert.equal(failed.paused, true);
  assert.equal(failed.currentNodeId, "refinement");
  assert.equal(saved.nodes.find(({ nodeId }) => nodeId === "refinement").status, "failed");
  assert.match(saved.nodes.find(({ nodeId }) => nodeId === "refinement").error, /精修适配器异常/);
  assert.equal(saved.nodes.find(({ nodeId }) => nodeId === "delivery").status, "pending");
});

test("unknown generation submission pauses and resume never resubmits automatically", async () => {
  let generationCalls = 0;
  const { service, run, runs } = await setup({ adapters: defaultAdapters({
    generation: async () => { generationCalls += 1; return { status: "submission-unknown", error: "回执不明" }; }
  }) });

  const first = await service.resume(run.runId);
  const second = await service.resume(run.runId);

  assert.equal(first.status, "submission-unknown");
  assert.equal(second.status, "submission-unknown");
  assert.equal(generationCalls, 1);
  assert.equal((await runs.getRun(run.runId)).nodes.find(({ nodeId }) => nodeId === "generation").status, "submission-unknown");
});

test("an unknown submission continues only after explicit reconciliation and keeps its operation key", async () => {
  const operationKeys = [];
  let generationCalls = 0;
  const { service, run, runs } = await setup({ adapters: defaultAdapters({
    generation: async ({ operationKey }) => {
      operationKeys.push(operationKey);
      generationCalls += 1;
      return generationCalls === 1
        ? { status: "submission-unknown", error: "等待核对" }
        : { status: "completed", output: { candidates: ["candidate-1"] } };
    }
  }) });

  await service.resume(run.runId);
  assert.equal((await service.resume(run.runId)).status, "submission-unknown");
  const reconciled = await service.reconcile(run.runId, "generation", { status: "not-submitted" });
  assert.equal(reconciled.nodes.find(({ nodeId }) => nodeId === "generation").status, "pending");
  const resumed = await service.resume(run.runId);

  assert.equal(resumed.status, "awaiting-selection");
  assert.equal(generationCalls, 2);
  assert.equal(operationKeys[0], operationKeys[1]);
  assert.equal((await runs.getRun(run.runId)).nodes.find(({ nodeId }) => nodeId === "generation").status, "completed");
});

test("recovers a persisted running generation as unknown without calling it again", async () => {
  let generationCalls = 0;
  const result = await setup({ adapters: defaultAdapters({
    generation: async () => { generationCalls += 1; return { status: "completed", output: { candidates: [] } }; }
  }) });
  await result.runs.updateRun(result.run.runId, (current) => ({
    ...current,
    status: "running",
    nodes: current.nodes.map((node) => node.nodeId === "generation" ? { ...node, status: "running" } : node)
  }));
  const { createCreativeFlowRunService } = await loadService();
  const restartedService = createCreativeFlowRunService({ runs: result.runs, adapters: defaultAdapters({
    generation: async () => { generationCalls += 1; return { status: "completed", output: { candidates: [] } }; }
  }), uuid: () => "unused-run" });

  const recovered = await restartedService.resume(result.run.runId);

  assert.equal(recovered.status, "submission-unknown");
  assert.equal(generationCalls, 0);
  assert.equal((await result.runs.getRun(result.run.runId)).nodes.find(({ nodeId }) => nodeId === "generation").status, "submission-unknown");
});

test("retries an explicitly safe failed node in a new run with fresh operation keys", async () => {
  let generationCalls = 0;
  const operationKeys = [];
  const { service, run, runs } = await setup({ runBudget: 200, adapters: defaultAdapters({
    generation: async ({ operationKey }) => {
      generationCalls += 1;
      operationKeys.push(operationKey);
      return generationCalls === 1
        ? { status: "failed", safeToRetry: true, error: "明确未提交" }
        : { status: "completed", output: { candidates: ["candidate-1"] } };
    }
  }) });

  const failed = await service.resume(run.runId);
  assert.equal(failed.status, "failed");
  assert.equal(failed.runBudget, 200);
  assert.equal(generationCalls, 1);
  const completed = await service.retryNode(run.runId, "generation");

  assert.equal(completed.status, "awaiting-selection");
  assert.equal(completed.runBudget, 200);
  assert.notEqual(completed.runId, run.runId);
  assert.equal(generationCalls, 2);
  assert.notEqual(operationKeys[0], operationKeys[1]);
  assert.deepEqual(completed.snapshot, run.snapshot);
  assert.equal(completed.flowRevision, run.flowRevision);
  assert.ok(completed.nodes.every(({ operationKey }, index) => operationKey !== run.nodes[index].operationKey));
  assert.equal((await runs.getRun(run.runId)).status, "failed");
});

test("rejects run budgets outside the integer range from 1 to 200", async () => {
  const { createCreativeFlowRunService } = await loadService();
  const runs = createRunsStore();
  const service = createCreativeFlowRunService({ runs, adapters: defaultAdapters(), uuid: () => "run-budget" });

  for (const runBudget of [0, 201, 1.5, Number.NaN]) {
    await assert.rejects(service.createRun({ graph: graphDefinition(), runBudget }), /运行预算|run budget/i);
  }
  assert.equal(runs.records.size, 0);
});

test("reuses only verified successful nodes outside the retried branch", async () => {
  let generationCalls = 0;
  let selectionCalls = 0;
  let refinementCalls = 0;
  const { service, run, runs } = await setup({ adapters: defaultAdapters({
    generation: async () => {
      generationCalls += 1;
      return { status: "completed", output: { candidates: ["candidate-1"] } };
    },
    manualSelection: async ({ selection }) => {
      selectionCalls += 1;
      return { status: "completed", output: { selected: selection } };
    },
    refinement: async () => {
      refinementCalls += 1;
      return refinementCalls === 1
        ? { status: "failed", safeToRetry: true, error: "本地精修可安全重试" }
        : { status: "completed", output: { result: "refined-again" } };
    }
  }) });

  await service.resume(run.runId);
  const failed = await service.select(run.runId, "selection", ["candidate-1"]);
  assert.equal(failed.status, "failed");
  const retried = await service.retryNode(run.runId, "refinement");
  const original = await runs.getRun(run.runId);

  assert.notEqual(retried.runId, run.runId);
  assert.equal(retried.status, "completed");
  assert.deepEqual(retried.snapshot, original.snapshot);
  assert.equal(retried.flowRevision, original.flowRevision);
  const reusedNodeIds = ["reference", "generation", "selection"];
  assert.deepEqual(retried.nodes.filter(({ nodeId }) => reusedNodeIds.includes(nodeId)).map(({ nodeId, status, output }) => ({ nodeId, status, output })),
    original.nodes.filter(({ nodeId }) => reusedNodeIds.includes(nodeId)).map(({ nodeId, status, output }) => ({ nodeId, status, output })));
  assert.ok(retried.nodes.every(({ operationKey }, index) => operationKey !== original.nodes[index].operationKey));
  assert.equal(original.status, "failed");
  assert.equal(original.nodes.find(({ nodeId }) => nodeId === "refinement").status, "failed");
  assert.equal(generationCalls, 1);
  assert.equal(selectionCalls, 1);
  assert.equal(refinementCalls, 2);
});

test("does not reuse a completed node whose operation identity does not match its source run", async () => {
  let generationCalls = 0;
  let refinementCalls = 0;
  const { service, run, runs } = await setup({ adapters: defaultAdapters({
    generation: async () => {
      generationCalls += 1;
      return { status: "completed", output: { candidates: ["candidate-1"] } };
    },
    refinement: async () => {
      refinementCalls += 1;
      return { status: "failed", safeToRetry: true, error: "本地精修可安全重试" };
    }
  }) });

  await service.resume(run.runId);
  await service.select(run.runId, "selection", ["candidate-1"]);
  await runs.updateRun(run.runId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => node.nodeId === "generation" ? { ...node, operationKey: "foreign-operation" } : node)
  }));
  const retried = await service.retryNode(run.runId, "refinement");

  assert.notEqual(retried.runId, run.runId);
  assert.equal(retried.status, "awaiting-selection");
  assert.equal(generationCalls, 2);
  assert.equal(refinementCalls, 1);
  assert.equal(retried.nodes.find(({ nodeId }) => nodeId === "generation").status, "completed");
  assert.notEqual(retried.nodes.find(({ nodeId }) => nodeId === "generation").operationKey, "foreign-operation");
});

test("does not create a retry run while another node has an unresolved submitted operation", async () => {
  let generationCalls = 0;
  const { service, run, runs } = await setup({ adapters: defaultAdapters({
    generation: async () => {
      generationCalls += 1;
      return { status: "completed", output: { candidates: ["candidate-1"] } };
    },
    refinement: async () => ({ status: "failed", safeToRetry: true, error: "精修可安全重试" })
  }) });

  await service.resume(run.runId);
  await service.select(run.runId, "selection", ["candidate-1"]);
  await runs.updateRun(run.runId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => node.nodeId === "generation"
      ? { ...node, status: "submission-unknown", operation: { kind: "generation", batchId: "batch-uncertain" }, safeToRetry: false }
      : node)
  }));

  await assert.rejects(service.retryNode(run.runId, "refinement"), /核对|状态|安全|retry/i);
  assert.equal(runs.records.size, 1);
  assert.equal(generationCalls, 1);
});

test("does not retry an unsafe failure or treat it as completed", async () => {
  let generationCalls = 0;
  const { service, run } = await setup({ adapters: defaultAdapters({
    generation: async () => { generationCalls += 1; return { status: "failed", safeToRetry: false, error: "状态未核实" }; }
  }) });

  const failed = await service.resume(run.runId);
  await assert.rejects(service.retryNode(run.runId, "generation"), /safe|安全|retry/i);

  assert.equal(failed.status, "failed");
  assert.equal(generationCalls, 1);
});

test("selects legacy results by task and sends owned versions downstream", async () => {
  for (const [rule, expected] of [
    [{ mode: "ordinal", ordinal: 2, maxResultsPerItem: 1 }, ["a2", "b2"]],
    [{ mode: "all", ordinal: 1, maxResultsPerItem: 2 }, ["a1", "a2", "b1", "b2"]]
  ]) {
    const graph = graphDefinition();
    Object.assign(graph.nodes[2], { type: "result-selection", config: rule });
    graph.nodes.splice(3, 1);
    graph.edges.splice(2, 2, { edgeId: "selection-delivery", from: { nodeId: "selection", portId: "selectedSet" }, to: { nodeId: "delivery", portId: "images" } });
    const candidates = ["a1", "b1", "a2", "a3", "b2"].map((id) => ({ id, taskId: id[0] }));
    let actual;
    const { service, run } = await setup({ graph, adapters: {
      generation: async () => ({ status: "completed", output: { candidates } }),
      manualSelection: async ({ selection }) => ({ status: "completed", output: { selectedSet: selection.map((id) => ({ sourceType: "version", sourceId: id })) } }),
      delivery: async ({ inputs }) => { actual = inputs.images; return { status: "completed", output: {} }; }
    } });
    assert.equal((await service.resume(run.runId)).status, "completed");
    assert.deepEqual(actual, expected.map((id) => ({ sourceType: "version", sourceId: id })));
  }
});

test("reserves generation capacity before submitting and counts retries against the same budget", async () => {
  const graph = graphDefinition();
  graph.nodes[1].config.repeatCount = 2;
  let calls = 0;
  const { service, run, runs } = await setup({ graph, runBudget: 3, adapters: {
    generation: async () => {
      calls += 1;
      assert.equal((await runs.getRun(run.runId)).generationItemsSubmitted, 2);
      return { status: "failed", safeToRetry: true };
    }
  } });
  assert.equal((await service.resume(run.runId)).status, "failed");
  const retry = await service.retryNode(run.runId, "generation");
  assert.notEqual(retry.runId, run.runId);
  assert.equal(retry.generationItemsSubmitted, 2);
  assert.match(retry.nodes.find(({ nodeId }) => nodeId === "generation").error, /预算/);
  assert.equal(calls, 1);
});

test("starts at a node of a completed run with verified upstream results and fresh operation identity", async () => {
  let generated = 0;
  let delivered = 0;
  const { service, run } = await setup({ adapters: {
    generation: async () => { generated += 1; return { status: "completed", output: { candidates: ["candidate-1"] } }; },
    delivery: async () => { delivered += 1; return { status: "completed", output: { deliveryId: `delivery-${delivered}` } }; }
  } });
  await service.resume(run.runId);
  await assert.rejects(service.startFromNode(run.runId, "delivery"), /已完成/);
  const original = await service.select(run.runId, "selection", ["candidate-1"]);
  const replay = await service.startFromNode(run.runId, "delivery");
  assert.equal(replay.status, "completed");
  assert.notEqual(replay.runId, original.runId);
  assert.equal(generated, 1);
  assert.equal(delivered, 2);
  assert.equal(replay.generationItemsSubmitted, 1);
  assert.notEqual(replay.nodes.at(-1).operationKey, original.nodes.at(-1).operationKey);
});
