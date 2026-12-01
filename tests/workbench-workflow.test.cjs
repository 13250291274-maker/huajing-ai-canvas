const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const templatePath = path.join(root, "renderer", "canvas", "workbench", "domain", "workflowTemplate.mjs");
const templateServicePath = path.join(root, "renderer", "canvas", "workbench", "services", "workflowTemplateService.mjs");
const servicePath = path.join(root, "renderer", "canvas", "workbench", "services", "workflowRunService.mjs");

async function loadTemplateModules() {
  return import(pathToFileURL(templatePath));
}

async function loadWorkflowService() {
  return import(pathToFileURL(servicePath));
}

async function loadWorkflowModules() {
  const [{ createWorkflowTemplate, reviseWorkflowTemplate }, { createWorkflowRunService }] = await Promise.all([
    loadTemplateModules(),
    loadWorkflowService()
  ]);
  return { createWorkflowTemplate, reviseWorkflowTemplate, createWorkflowRunService };
}

function templateDefinition(overrides = {}) {
  return {
    templateId: "workflow-template-1",
    name: "背景到产品细节",
    revision: 1,
    variables: [{ name: "产品", values: ["杯子"] }],
    steps: [
      { stepId: "background", name: "背景", promptTemplate: "背景 {{产品}}", mode: "pair", repeatCount: 1, maxItems: 200 },
      { stepId: "detail", name: "细节", promptTemplate: "{{产品}} 的细节图", mode: "pair", repeatCount: 1, maxItems: 200 }
    ],
    bindings: [{ fromStepId: "background", toStepId: "detail", type: "image" }],
    resultRule: { mode: "all", maxResultsPerItem: 2 },
    source: { recipeId: "recipe-1", recipeRevision: 4, expandedText: "背景 {{产品}}" },
    ...overrides
  };
}

function createPersistentWorkflowStore({ strictJson = false } = {}) {
  const runs = new Map();
  const clone = (value) => structuredClone(value);
  const assertPersistable = (run) => {
    if (!strictJson) return;
    JSON.stringify(run, (_key, value) => {
      if (value === undefined) throw new TypeError("工作流运行记录只能包含普通 JSON 数据。");
      return value;
    });
  };
  return {
    runs,
    async createRun(run) {
      assertPersistable(run);
      if (runs.has(run.workflowId)) throw new Error("workflow already exists");
      runs.set(run.workflowId, clone(run));
      return clone(run);
    },
    async getRun(workflowId) {
      const run = runs.get(workflowId);
      return run ? clone(run) : null;
    },
    async listRuns() {
      return [...runs.values()].map(clone);
    },
    async updateRun(workflowId, update) {
      const current = runs.get(workflowId);
      if (!current) return null;
      const next = update(clone(current));
      if (next !== undefined) assertPersistable(next);
      if (next !== undefined) runs.set(workflowId, clone(next));
      return clone(runs.get(workflowId));
    }
  };
}

function makeFixture({ itemPrompts = ["背景 杯子"], resultNodes = [], blobs = new Map(), createResults = [], strictWorkflowStore = false } = {}) {
  const items = itemPrompts.map((prompt, index) => ({
    itemId: `up-item-${index + 1}`,
    taskId: `up-task-${index + 1}`,
    ordinal: index + 1,
    prompt,
    status: "created",
    runState: "not_started"
  }));
  const project = {
    id: "up-project",
    name: "上游画布",
    graph: {
      nodes: [
        ...items.map((item) => ({ id: item.taskId, kind: "task", prompt: item.prompt, status: "idle", runCount: 0 })),
        ...resultNodes
      ],
      edges: []
    }
  };
  const workbenchDb = {
    async getBatch(batchId) {
      return batchId === "up-batch" ? {
        batchId,
        projectId: "up-project",
        projectName: "上游画布",
        status: "created",
        itemCount: items.length
      } : null;
    },
    async listBatchItems(batchId) { return batchId === "up-batch" ? structuredClone(items) : []; }
  };
  const workflowStore = createPersistentWorkflowStore({ strictJson: strictWorkflowStore });
  const calls = { submits: [], creates: [], recoveries: [], loads: [] };
  const assetBlobs = blobs;
  const queuedCreateResults = [...createResults];
  let createIndex = 0;
  const uuid = (() => {
    let value = 0;
    return () => `uuid-${++value}`;
  })();
  const dependencies = {
    workbenchDb,
    workflowStore,
    projectRepository: {
      async loadProject(projectId) { return projectId === project.id ? structuredClone(project) : null; },
      async loadAsset(assetId) { calls.loads.push(assetId); return assetBlobs.get(assetId); }
    },
    async submitTask(request) {
      calls.submits.push(structuredClone(request));
      const task = project.graph.nodes.find((node) => node.kind === "task" && node.id === request.taskId);
      if (task) Object.assign(task, { status: "queued", runId: request.runId, lastRunId: request.runId });
      return { accepted: true, runId: request.runId };
    },
    async createStageBatch(request) {
      calls.creates.push(structuredClone(request));
      const configured = queuedCreateResults[createIndex++];
      if (configured) return configured;
      return {
        status: "created",
        batchId: `down-batch-${createIndex}`,
        projectId: `down-project-${createIndex}`,
        items: [{ itemId: `down-item-${createIndex}`, taskId: `down-task-${createIndex}`, ordinal: 1 }]
      };
    },
    async recoverStageBatch(request) {
      calls.recoveries.push(structuredClone(request));
      return { status: "created", batchId: request.batchId, projectId: "down-project-recovered", items: [] };
    },
    uuid,
    now: (() => { let time = 100; return () => ++time; })()
  };
  return {
    project,
    workbenchDb,
    workflowStore,
    calls,
    assetBlobs,
    createResults: queuedCreateResults,
    uuid: dependencies.uuid,
    now: dependencies.now,
    service: () => loadWorkflowModules().then(({ createWorkflowTemplate, createWorkflowRunService }) => createWorkflowRunService({
      ...dependencies,
      createTemplate: createWorkflowTemplate
    }))
  };
}

async function startRun(fixture, template = templateDefinition()) {
  const modules = await loadWorkflowModules();
  const service = modules.createWorkflowRunService({
    workbenchDb: fixture.workbenchDb,
    workflowStore: fixture.workflowStore,
    projectRepository: {
      loadProject: async (id) => id === fixture.project.id ? structuredClone(fixture.project) : null,
      loadAsset: async (id) => { fixture.calls.loads.push(id); return fixture.assetBlobs.get(id); }
    },
    submitTask: async (request) => {
      fixture.calls.submits.push(structuredClone(request));
      const task = fixture.project.graph.nodes.find((node) => node.kind === "task" && node.id === request.taskId);
      if (task) Object.assign(task, { status: "queued", runId: request.runId, lastRunId: request.runId });
      return { accepted: true, runId: request.runId };
    },
    createStageBatch: async (request) => {
      fixture.calls.creates.push(structuredClone(request));
      const configured = fixture.createResults?.shift?.();
      if (configured) return configured;
      const ordinal = fixture.calls.creates.length;
      return { status: "created", batchId: `down-batch-${ordinal}`, projectId: `down-project-${ordinal}`, items: [{ itemId: `down-item-${ordinal}`, taskId: `down-task-${ordinal}`, ordinal: 1 }] };
    },
    recoverStageBatch: async (request) => {
      fixture.calls.recoveries.push(structuredClone(request));
      return { status: "created", batchId: request.batchId, projectId: "down-project-recovered", items: [] };
    },
    uuid: fixture.uuid,
    now: fixture.now
  });
  const workflow = await service.createRun({ template, upstreamBatchId: "up-batch", projectName: "工作流画布" });
  await service.start(workflow.workflowId);
  const current = await fixture.workflowStore.getRun(workflow.workflowId);
  return { service, workflow: current, sourceItems: current.items };
}

function setTaskResult(project, taskId, runId, { status = "completed", assetIds = [] } = {}) {
  const task = project.graph.nodes.find((node) => node.kind === "task" && node.id === taskId);
  Object.assign(task, { status, lastRunId: runId, runId });
  project.graph.nodes = project.graph.nodes.filter((node) => !(node.kind === "result" && node.taskId === taskId && node.runId === runId));
  for (const [index, assetId] of assetIds.entries()) {
    project.graph.nodes.push({
      id: `result-${taskId}-${runId}-${index + 1}`,
      kind: "result",
      taskId,
      runId,
      assetId,
      title: `结果 ${index + 1}`
    });
  }
}

test("workflow template revisions are immutable snapshots and reject ephemeral session data", async () => {
  const { createWorkflowTemplate, reviseWorkflowTemplate } = await loadTemplateModules();
  const definition = templateDefinition();
  const first = createWorkflowTemplate(definition);
  definition.steps[0].promptTemplate = "外部修改";
  definition.variables[0].values[0] = "外部修改";
  assert.equal(first.steps[0].promptTemplate, "背景 {{产品}}");
  assert.equal(first.variables[0].values[0], "杯子");
  assert.equal(Object.isFrozen(first.steps[0]), true);
  assert.equal(Object.isFrozen(first.bindings[0]), true);

  const second = reviseWorkflowTemplate(first, { steps: [{ ...first.steps[0], promptTemplate: "新背景 {{产品}}" }, first.steps[1]] });
  assert.equal(first.revision, 1);
  assert.equal(first.steps[0].promptTemplate, "背景 {{产品}}");
  assert.equal(second.revision, 2);
  assert.equal(second.templateId, first.templateId);
  assert.equal(second.steps[0].promptTemplate, "新背景 {{产品}}");
  assert.throws(() => createWorkflowTemplate(templateDefinition({ source: { blobUrl: "blob:https://example.invalid/id" } })), /临时|会话|本地引用/);
  assert.throws(() => createWorkflowTemplate(templateDefinition({ referenceInputs: [{ favoriteId: "favorite-stable", sha256: "a".repeat(64), siteId: "temporary-site" }] })), /临时|会话|本地引用/);
  assert.throws(() => createWorkflowTemplate(templateDefinition({ steps: [{ stepId: "a" }, { stepId: "b" }, { stepId: "c" }] })), /三个|两个阶段/);
});

test("workflow templates freeze stable favorite references and old templates default to none", async () => {
  const { createWorkflowTemplate, reviseWorkflowTemplate } = await loadTemplateModules();
  const input = templateDefinition({ referenceInputs: [{ favoriteId: "favorite-stable", sha256: "a".repeat(64), name: "白底参考" }] });
  const first = createWorkflowTemplate(input);
  input.referenceInputs[0].favoriteId = "changed";

  assert.deepEqual(first.referenceInputs, [{ favoriteId: "favorite-stable", sha256: "a".repeat(64), name: "白底参考" }]);
  assert.equal(Object.isFrozen(first.referenceInputs[0]), true);
  assert.deepEqual(createWorkflowTemplate(templateDefinition()).referenceInputs ?? [], []);
  const second = reviseWorkflowTemplate(first, { name: "新名称" });
  assert.deepEqual(second.referenceInputs, first.referenceInputs);
  assert.equal(second.revision, 2);
  assert.throws(() => createWorkflowTemplate(templateDefinition({ referenceInputs: [{ favoriteId: "favorite-stable", sha256: "not-a-sha" }] })), /摘要|SHA|收藏/);
});

test("workflow template snapshots serialize only declared fields and retain stage image options", async () => {
  const { createWorkflowTemplate } = await loadTemplateModules();
  const input = templateDefinition({
    ignored: "template-extra",
    variables: [{ name: "产品", values: ["杯子"], ignored: "variable-extra" }],
    steps: [
      { stepId: "background", name: "背景", promptTemplate: "背景 {{产品}}", mode: "pair", repeatCount: 1, maxItems: 200, aspectRatio: "1:1", transparentBackground: false, ignored: "step-extra" },
      { stepId: "detail", name: "细节", promptTemplate: "{{产品}} 的细节图", mode: "pair", repeatCount: 1, maxItems: 200, aspectRatio: "16:9", transparentBackground: true, ignored: "step-extra" }
    ],
    bindings: [{ fromStepId: "background", toStepId: "detail", type: "image", ignored: "binding-extra" }],
    source: { recipeId: "recipe-1", recipeRevision: 4, expandedText: "背景 {{产品}}", ignored: "source-extra" }
  });

  const snapshot = createWorkflowTemplate(input);

  assert.equal(Object.hasOwn(snapshot, "ignored"), false);
  assert.equal(Object.hasOwn(snapshot.variables[0], "ignored"), false);
  assert.equal(Object.hasOwn(snapshot.steps[0], "ignored"), false);
  assert.equal(Object.hasOwn(snapshot.bindings[0], "ignored"), false);
  assert.equal(Object.hasOwn(snapshot.source, "ignored"), false);
  assert.equal(snapshot.steps[0].aspectRatio, "1:1");
  assert.equal(snapshot.steps[1].aspectRatio, "16:9");
  assert.equal(snapshot.steps[1].transparentBackground, true);
});

test("workflow template catalog appends immutable revisions and reads current and history", async () => {
  const { createWorkflowTemplateService } = await import(pathToFileURL(templateServicePath));
  const templates = new Map();
  const copy = (value) => structuredClone(value);
  const store = {
    async createTemplate(snapshot) {
      if (templates.has(snapshot.templateId)) throw new Error("template already exists");
      const revisions = new Map([[snapshot.revision, copy(snapshot)]]);
      templates.set(snapshot.templateId, { currentRevision: snapshot.revision, revisions });
      return copy(snapshot);
    },
    async appendTemplateRevision(snapshot, expectedCurrentRevision) {
      const entry = templates.get(snapshot.templateId);
      if (!entry || entry.currentRevision !== expectedCurrentRevision) throw new Error("stale template revision");
      if (entry.revisions.has(snapshot.revision)) throw new Error("template revision already exists");
      entry.revisions.set(snapshot.revision, copy(snapshot));
      entry.currentRevision = snapshot.revision;
      return copy(snapshot);
    },
    async getCurrentTemplate(templateId) {
      const entry = templates.get(templateId);
      return entry ? copy(entry.revisions.get(entry.currentRevision)) : null;
    },
    async getTemplateRevision(templateId, revision) {
      const entry = templates.get(templateId);
      return entry ? copy(entry.revisions.get(revision) || null) : null;
    },
    async listTemplateRevisions(templateId) {
      const entry = templates.get(templateId);
      return entry ? [...entry.revisions.values()].sort((left, right) => right.revision - left.revision).map(copy) : [];
    }
  };
  const service = createWorkflowTemplateService({ store });
  const favoriteInputs = [{ favoriteId: "favorite-stable", sha256: "b".repeat(64), name: "固定底图" }];
  const input = templateDefinition({ referenceInputs: favoriteInputs });
  const first = await service.create(input);
  input.steps[0].promptTemplate = "外部修改";
  const second = await service.revise(first.templateId, {
    steps: [{ ...first.steps[0], promptTemplate: "新版背景 {{产品}}" }, first.steps[1]]
  });

  assert.equal(first.revision, 1);
  assert.equal(second.revision, 2);
  assert.equal((await service.get(first.templateId)).revision, 2);
  assert.equal((await service.getRevision(first.templateId, 1)).steps[0].promptTemplate, "背景 {{产品}}" );
  assert.deepEqual((await service.getRevision(first.templateId, 1)).referenceInputs, favoriteInputs);
  assert.deepEqual(second.referenceInputs, favoriteInputs);
  assert.deepEqual((await service.listRevisions(first.templateId)).map(({ revision }) => revision), [2, 1]);
  await assert.rejects(service.create({ ...templateDefinition(), name: "覆盖模板" }), /already exists|重复/);
  assert.equal((await service.get(first.templateId)).name, first.name);
});

test("one source W03 batch cannot be attached to two workflow runs", async () => {
  const fixture = makeFixture();
  const { createWorkflowRunService } = await loadWorkflowService();
  let nextId = 0;
  const service = createWorkflowRunService({
    workbenchDb: fixture.workbenchDb,
    workflowStore: fixture.workflowStore,
    projectRepository: { loadProject: async () => null, loadAsset: async () => null },
    createStageBatch: async () => ({ status: "created" }),
    recoverStageBatch: async () => ({ status: "unknown" }),
    submitTask: async () => ({ accepted: true }),
    uuid: () => `id-${++nextId}`,
    now: () => 1
  });
  await service.createRun({ template: templateDefinition(), upstreamBatchId: "up-batch" });
  await assert.rejects(service.createRun({ template: templateDefinition(), upstreamBatchId: "up-batch" }), /already exists|already attached|重复/);
});

test("zero upstream results stay waiting without creating a downstream batch", async () => {
  const fixture = makeFixture();
  const { service, workflow, sourceItems } = await startRun(fixture, templateDefinition({
    resultRule: { mode: "ordinal", ordinal: 1 }
  }));
  const source = sourceItems[0];
  setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: [] });

  const result = await service.handleTaskUpdate(workflow.workflowId, {
    projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId
  });

  assert.equal(result.status, "waiting-results");
  assert.equal(fixture.calls.creates.length, 0);
});

test("single-stage work completes only after a readable persisted result exists", async () => {
  const fixture = makeFixture({ blobs: new Map([ ["one-stage-result", new Blob(["image"], { type: "image/png" })] ]) });
  const template = templateDefinition({ steps: [templateDefinition().steps[0]], bindings: [] });
  delete template.resultRule;
  const { service, workflow, sourceItems } = await startRun(fixture, template);
  const source = sourceItems[0];
  setTaskResult(fixture.project, source.taskId, source.stage1RunId);

  const waiting = await service.handleTaskUpdate(workflow.workflowId, {
    projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId
  });
  const waitingRun = await service.getRun(workflow.workflowId);
  assert.equal(waiting.status, "waiting-results");
  assert.notEqual(waitingRun.status, "completed");

  setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: ["one-stage-result"] });
  const completed = await service.handleTaskUpdate(workflow.workflowId, {
    projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId
  });
  const finalRun = await service.getRun(workflow.workflowId);

  assert.equal(completed.status, "completed");
  assert.equal(finalRun.status, "completed");
  assert.deepEqual(finalRun.items[0].downstream.sourceAssetIds, ["one-stage-result"]);
});

test("all selected outputs wait for readable blobs, bind the exact run, and resist duplicate events", async () => {
  const fixture = makeFixture({ blobs: new Map([
    ["result-a", new Blob(["a"], { type: "image/png" })],
    ["result-b", new Blob(["b"], { type: "image/jpeg" })]
  ]) });
  const { service, workflow, sourceItems } = await startRun(fixture);
  const source = sourceItems[0];
  setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: ["result-a", "result-b"] });
  const event = { projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId };

  const first = await service.handleTaskUpdate(workflow.workflowId, event);
  const duplicate = await service.handleTaskUpdate(workflow.workflowId, event);

  assert.equal(first.status, "created");
  assert.equal(duplicate.status, "duplicate");
  assert.equal(fixture.calls.creates.length, 1);
  assert.deepEqual(fixture.calls.creates[0].plan.items[0].referenceAssetIds, ["result-a", "result-b"]);
  assert.deepEqual(fixture.calls.creates[0].binding, {
    upstreamItemId: source.itemId,
    upstreamRunId: source.stage1RunId,
    sourceAssetIds: ["result-a", "result-b"]
  });
});

test("a missing result blob waits and a late local blob can complete the same binding", async () => {
  const fixture = makeFixture();
  const { service, workflow, sourceItems } = await startRun(fixture, templateDefinition({
    resultRule: { mode: "ordinal", ordinal: 1 }
  }));
  const source = sourceItems[0];
  setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: ["late-asset"] });
  const event = { projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId };

  const waiting = await service.handleTaskUpdate(workflow.workflowId, event);
  assert.equal(waiting.status, "waiting-assets");
  assert.equal(fixture.calls.creates.length, 0);
  fixture.assetBlobs.set("late-asset", new Blob(["late"], { type: "image/png" }));

  const completed = await service.handleTaskUpdate(workflow.workflowId, event);
  assert.equal(completed.status, "created");
  assert.equal(fixture.calls.creates.length, 1);
  const saved = await service.getRun(workflow.workflowId);
  assert.equal(Object.hasOwn(saved.items[0].downstream, "missingAssetIds"), false);
});

test("unreadable image bytes cannot authorize a downstream batch", async () => {
  const unreadableBlob = {
    size: 16,
    type: "image/png",
    slice() { return { arrayBuffer: async () => { throw new Error("backing bytes unavailable"); } }; }
  };
  const fixture = makeFixture({ blobs: new Map([["broken-asset", unreadableBlob]]) });
  const { service, workflow, sourceItems } = await startRun(fixture, templateDefinition({
    resultRule: { mode: "ordinal", ordinal: 1 }
  }));
  const source = sourceItems[0];
  setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: ["broken-asset"] });

  const waiting = await service.handleTaskUpdate(workflow.workflowId, {
    projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId
  });

  assert.equal(waiting.status, "waiting-assets");
  assert.deepEqual(waiting.missingAssetIds, ["broken-asset"]);
  assert.equal(fixture.calls.creates.length, 0);
});

test("stage ratio and transparent background reach every downstream plan item", async () => {
  const previousPolicy = globalThis.__jsbBatchCreatePolicy;
  globalThis.__jsbBatchCreatePolicy = {
    ...(previousPolicy || {}),
    ASPECT_RATIO_VALUES: ["auto", "1:1", "16:9"]
  };
  try {
    const fixture = makeFixture({ blobs: new Map([["result-1", new Blob(["one"], { type: "image/png" })]]) });
    const template = templateDefinition({
      steps: [
        templateDefinition().steps[0],
        { ...templateDefinition().steps[1], aspectRatio: "16:9", transparentBackground: true }
      ]
    });
    const { service, workflow, sourceItems } = await startRun(fixture, template);
    const source = sourceItems[0];
    setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: ["result-1"] });

    await service.handleTaskUpdate(workflow.workflowId, {
      projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId
    });

    assert.equal(fixture.calls.creates.length, 1);
    assert.deepEqual(fixture.calls.creates[0].plan.items.map(({ aspectRatio, transparentBackground }) => ({ aspectRatio, transparentBackground })), [
      { aspectRatio: "16:9", transparentBackground: true }
    ]);
  } finally {
    if (previousPolicy === undefined) delete globalThis.__jsbBatchCreatePolicy;
    else globalThis.__jsbBatchCreatePolicy = previousPolicy;
  }
});

test("missing ordinal and over-limit result sets wait for explicit selection", async () => {
  const fixture = makeFixture({ blobs: new Map([1, 2, 3].map((index) => [`asset-${index}`, new Blob([String(index)], { type: "image/png" })])) });
  const template = templateDefinition({ resultRule: { mode: "all", maxResultsPerItem: 2 } });
  const { service, workflow, sourceItems } = await startRun(fixture, template);
  const source = sourceItems[0];
  setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: ["asset-1", "asset-2", "asset-3"] });
  const event = { projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId };

  const waiting = await service.handleTaskUpdate(workflow.workflowId, event);
  assert.equal(waiting.status, "awaiting-selection");
  assert.equal(fixture.calls.creates.length, 0);
  const selected = await service.selectResults(workflow.workflowId, source.itemId, ["asset-1", "asset-3"]);
  assert.equal(selected.status, "created");
  assert.deepEqual(fixture.calls.creates[0].binding.sourceAssetIds, ["asset-1", "asset-3"]);
  assert.deepEqual(fixture.calls.creates[0].plan.items[0].referenceAssetIds, ["asset-1", "asset-3"]);
});

test("a missing fixed result ordinal waits for selection instead of submitting an empty reference", async () => {
  const fixture = makeFixture({ blobs: new Map([["only-result", new Blob(["one"], { type: "image/png" })]]) });
  const { service, workflow, sourceItems } = await startRun(fixture, templateDefinition({
    resultRule: { mode: "ordinal", ordinal: 2 }
  }));
  const source = sourceItems[0];
  setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: ["only-result"] });
  const event = { projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId };

  const waiting = await service.handleTaskUpdate(workflow.workflowId, event);
  assert.equal(waiting.status, "awaiting-selection");
  assert.equal(fixture.calls.creates.length, 0);
  const selected = await service.selectResults(workflow.workflowId, source.itemId, ["only-result"]);
  assert.equal(selected.status, "created");
  assert.equal(fixture.calls.creates.length, 1);
});

test("late run events are ignored and an upstream failure blocks only its dependent item", async () => {
  const fixture = makeFixture({ itemPrompts: ["背景 杯子", "背景 茶壶"], blobs: new Map([
    ["result-2", new Blob(["2"], { type: "image/png" })]
  ]) });
  const { service, workflow, sourceItems } = await startRun(fixture, templateDefinition({
    variables: [{ name: "产品", values: ["杯子", "茶壶"] }]
  }));
  const [failed, successful] = sourceItems;
  const late = await service.handleTaskUpdate(workflow.workflowId, {
    projectId: "up-project", taskId: successful.taskId, runId: "old-run"
  });
  assert.equal(late.status, "ignored");
  assert.equal(fixture.calls.loads.length, 0);

  setTaskResult(fixture.project, failed.taskId, failed.stage1RunId, { status: "failed" });
  const blocked = await service.handleTaskUpdate(workflow.workflowId, {
    projectId: "up-project", taskId: failed.taskId, runId: failed.stage1RunId
  });
  setTaskResult(fixture.project, successful.taskId, successful.stage1RunId, { assetIds: ["result-2"] });
  const continued = await service.handleTaskUpdate(workflow.workflowId, {
    projectId: "up-project", taskId: successful.taskId, runId: successful.stage1RunId
  });

  assert.equal(blocked.status, "dependency-failed");
  assert.equal(continued.status, "created");
  assert.equal(fixture.calls.creates.length, 1);
  assert.equal(fixture.calls.creates[0].binding.upstreamItemId, successful.itemId);
});

test("pause holds ready downstream work and resume submits it once", async () => {
  const fixture = makeFixture({ blobs: new Map([["result-1", new Blob(["one"], { type: "image/png" })]]) });
  const { service, workflow, sourceItems } = await startRun(fixture);
  const source = sourceItems[0];
  await service.pause(workflow.workflowId);
  setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: ["result-1"] });
  const held = await service.handleTaskUpdate(workflow.workflowId, {
    projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId
  });
  assert.equal(held.status, "ready" );
  assert.equal(fixture.calls.creates.length, 0);

  await service.resume(workflow.workflowId);
  assert.equal(fixture.calls.creates.length, 1);
  await service.resume(workflow.workflowId);
  assert.equal(fixture.calls.creates.length, 1);
});

test("restart leaves unknown downstream creation for explicit recovery without resubmitting", async () => {
  const fixture = makeFixture({
    blobs: new Map([["result-1", new Blob(["one"], { type: "image/png" })]]),
    createResults: [{ status: "creation-unknown", batchId: "down-uncertain", projectId: "down-project" }]
  });
  const { service, workflow, sourceItems } = await startRun(fixture);
  const source = sourceItems[0];
  setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: ["result-1"] });
  const event = { projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId };
  const uncertain = await service.handleTaskUpdate(workflow.workflowId, event);
  assert.equal(uncertain.status, "creation-unknown");

  const restarted = await fixture.service();
  await restarted.restore();
  await restarted.resume(workflow.workflowId);
  assert.equal(fixture.calls.creates.length, 1, "restoring and resuming cannot reissue an uncertain create command");
  assert.equal(fixture.calls.recoveries.length, 0, "recovery requires explicit user action");

  const recovered = await restarted.recover(workflow.workflowId, source.itemId);
  assert.equal(recovered.status, "created");
  assert.equal(fixture.calls.recoveries.length, 1);
  assert.equal(fixture.calls.recoveries[0].operationKey, fixture.calls.creates[0].operationKey);
  assert.equal(fixture.calls.creates.length, 1);
});

test("an existing run retains its template revision after a newer revision is created", async () => {
  const fixture = makeFixture({ blobs: new Map([["result-1", new Blob(["one"], { type: "image/png" })]]) });
  const { createWorkflowTemplate, reviseWorkflowTemplate } = await loadTemplateModules();
  const original = createWorkflowTemplate(templateDefinition());
  const { service, workflow, sourceItems } = await startRun(fixture, original);
  const revised = reviseWorkflowTemplate(original, {
    steps: [original.steps[0], { ...original.steps[1], promptTemplate: "新版 {{产品}}" }]
  });
  assert.equal(revised.revision, 2);
  assert.equal((await service.getRun(workflow.workflowId)).templateSnapshot.revision, 1);
  const source = sourceItems[0];
  setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: ["result-1"] });

  await service.handleTaskUpdate(workflow.workflowId, {
    projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId
  });

  assert.equal(fixture.calls.creates[0].plan.items[0].prompt, "杯子 的细节图");
});

test("retry uses a new run and preserves the previous downstream branch until explicit continuation", async () => {
  const fixture = makeFixture({ blobs: new Map([
    ["first-result", new Blob(["first"], { type: "image/png" })],
    ["second-result", new Blob(["second"], { type: "image/png" })]
  ]) });
  const { service, workflow, sourceItems } = await startRun(fixture, templateDefinition({
    resultRule: { mode: "ordinal", ordinal: 1 }
  }));
  const source = sourceItems[0];
  setTaskResult(fixture.project, source.taskId, source.stage1RunId, { assetIds: ["first-result"] });
  await service.handleTaskUpdate(workflow.workflowId, {
    projectId: "up-project", taskId: source.taskId, runId: source.stage1RunId
  });
  const first = await service.getRun(workflow.workflowId);
  const firstBranch = first.items[0].downstream;
  await fixture.workflowStore.updateRun(workflow.workflowId, (current) => ({
    ...current,
    items: current.items.map((entry) => entry.itemId === source.itemId ? {
      ...entry,
      downstream: {
        ...entry.downstream,
        status: "running",
        items: entry.downstream.items.map((child) => ({ ...child, executionState: "running" }))
      }
    } : entry)
  }));

  const retried = await service.retryItem(workflow.workflowId, source.itemId);
  const newRunId = retried.items[0].stage1RunId;
  assert.notEqual(newRunId, source.stage1RunId);
  assert.equal(retried.items[0].branches[0].downstream.batchId, firstBranch.batchId);
  assert.equal(retried.items[0].downstream.status, "awaiting-branch-confirmation");
  setTaskResult(fixture.project, source.taskId, newRunId, { assetIds: ["second-result"] });
  const waiting = await service.handleTaskUpdate(workflow.workflowId, {
    projectId: "up-project", taskId: source.taskId, runId: newRunId
  });

  assert.equal(waiting.status, "awaiting-branch-confirmation");
  assert.equal(fixture.calls.creates.length, 1, "a new upstream result cannot silently replace its completed downstream branch");
  const continued = await service.continueFromResult(workflow.workflowId, source.itemId, newRunId);
  assert.equal(continued.status, "created");
  assert.equal(fixture.calls.creates.length, 2);
  assert.equal(fixture.calls.creates[1].binding.upstreamRunId, newRunId);
});

test("accepted workflow submissions remain compatible with strict JSON persistence", async () => {
  const fixture = makeFixture({ strictWorkflowStore: true });
  const service = await fixture.service();
  const workflow = await service.createRun({ template: templateDefinition(), upstreamBatchId: "up-batch" });

  const result = await service.start(workflow.workflowId);
  const saved = await fixture.workflowStore.getRun(workflow.workflowId);

  assert.equal(result.items[0].stage1State, "queued");
  assert.equal(saved.items[0].stage1State, "queued");
  assert.equal(Object.hasOwn(saved.items[0], "error"), false);
});

test("workflow creation claims tasks once and recovers interrupted submissions without automatic resend", async () => {
  const fixture = makeFixture({ itemPrompts: ["背景 杯子", "背景 茶壶"] });
  const modules = await loadWorkflowModules();
  let firstCall = true;
  const submitTask = async (request) => {
    fixture.calls.submits.push(structuredClone(request));
    if (firstCall) {
      firstCall = false;
      throw new Error("reply lost");
    }
    return { accepted: true, runId: request.runId };
  };
  const createService = () => modules.createWorkflowRunService({
    workbenchDb: fixture.workbenchDb,
    workflowStore: fixture.workflowStore,
    projectRepository: { loadProject: async () => structuredClone(fixture.project), loadAsset: async () => null },
    submitTask,
    recoverTaskSubmission: async (request) => {
      fixture.calls.recoveries.push(structuredClone(request));
      return { accepted: true, runId: request.runId };
    },
    createStageBatch: async () => ({ status: "created", batchId: "down", projectId: "down-project", items: [] }),
    recoverStageBatch: async () => ({ status: "created", batchId: "down", projectId: "down-project", items: [] }),
    uuid: (() => { let id = 0; return () => `retry-${++id}`; })(),
    now: () => 5
  });
  const service = createService();
  const workflow = await service.createRun({
    template: templateDefinition({ variables: [{ name: "产品", values: ["杯子", "茶壶"] }] }),
    upstreamBatchId: "up-batch"
  });
  await service.start(workflow.workflowId);
  const afterStart = await fixture.workflowStore.getRun(workflow.workflowId);
  assert.equal(afterStart.items[0].stage1State, "submission-unknown");
  assert.equal(afterStart.items[1].stage1State, "queued");

  const restarted = createService();
  await restarted.restore();
  await restarted.start(workflow.workflowId);
  assert.equal(fixture.calls.submits.length, 2, "unknown and accepted items must not be submitted again on restart");
  const recovery = await restarted.recover(workflow.workflowId, afterStart.items[0].itemId);
  assert.equal(recovery.status, "queued");
  assert.equal(fixture.calls.recoveries.length, 1, "explicit recovery checks the original run ID");
  assert.equal(fixture.calls.recoveries[0].runId, afterStart.items[0].stage1RunId);
  assert.equal(fixture.calls.submits.length, 2, "recovery must not create a new run or enqueue again");
});

test("explicit restart recovery consumes an upstream result already persisted as completed", async () => {
  const fixture = makeFixture({ blobs: new Map([["recovered-result", new Blob(["saved"], { type: "image/png" })]]) });
  const modules = await loadWorkflowModules();
  const service = modules.createWorkflowRunService({
    workbenchDb: fixture.workbenchDb,
    workflowStore: fixture.workflowStore,
    projectRepository: {
      loadProject: async () => structuredClone(fixture.project),
      loadAsset: async (id) => fixture.assetBlobs.get(id)
    },
    submitTask: async () => { throw new Error("reply lost"); },
    recoverTaskSubmission: async () => ({ status: "completed" }),
    createStageBatch: async (request) => {
      fixture.calls.creates.push(structuredClone(request));
      return { status: "created", batchId: "recovered-down-batch", projectId: "recovered-down-project", items: [] };
    },
    recoverStageBatch: async () => ({ status: "unknown" }),
    uuid: () => "recovered-run-id",
    now: () => 6
  });
  const run = await service.createRun({ template: templateDefinition(), upstreamBatchId: "up-batch" });
  await service.start(run.workflowId);
  const uncertain = await fixture.workflowStore.getRun(run.workflowId);
  setTaskResult(fixture.project, uncertain.items[0].taskId, uncertain.items[0].stage1RunId, { assetIds: ["recovered-result"] });

  const recovered = await service.recover(run.workflowId, uncertain.items[0].itemId);

  assert.equal(recovered.status, "completed");
  assert.equal(fixture.calls.creates.length, 1);
  assert.deepEqual(fixture.calls.creates[0].binding, {
    upstreamItemId: uncertain.items[0].itemId,
    upstreamRunId: uncertain.items[0].stage1RunId,
    sourceAssetIds: ["recovered-result"]
  });
});
