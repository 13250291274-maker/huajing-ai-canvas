const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const coordinatorPath = path.join(root, "renderer", "canvas", "workbench", "services", "workflowCoordinator.mjs");
const batchCreatePath = path.join(root, "renderer", "canvas", "workbench", "services", "batchCreateService.mjs");

async function loadModules() {
  const [{ createWorkflowCoordinator }, { createBatchCreateService }] = await Promise.all([
    import(pathToFileURL(coordinatorPath)),
    import(pathToFileURL(batchCreatePath))
  ]);
  return { createWorkflowCoordinator, createBatchCreateService };
}

function templateDefinition() {
  return {
    templateId: "workflow-template-coordinator",
    name: "背景到细节",
    revision: 1,
    variables: [{ name: "产品", values: ["杯子"] }],
    steps: [
      { stepId: "background", name: "背景", promptTemplate: "背景 {{产品}}", mode: "pair", repeatCount: 1, maxItems: 20, aspectRatio: "auto", transparentBackground: true },
      { stepId: "detail", name: "细节", promptTemplate: "{{产品}} 的细节图", mode: "pair", repeatCount: 1, maxItems: 20, aspectRatio: "auto", transparentBackground: false }
    ],
    bindings: [{ fromStepId: "background", toStepId: "detail", type: "image" }],
    resultRule: { mode: "all", maxResultsPerItem: 2 },
    source: { recipeId: "recipe-1", recipeRevision: 1, expandedText: "背景 {{产品}}" }
  };
}

function clone(value) {
  return structuredClone(value);
}

function makeEnvironment({ unknownCreateOn = 0, unknownRunSubmissionOn = 0, queriedStatus = "unknown", collectionService } = {}) {
  const batches = new Map();
  const batchItems = new Map();
  const commands = new Map();
  const templates = new Map();
  const workflowRuns = new Map();
  const projects = new Map();
  const assets = new Map();
  const messages = [];
  const queryRequests = [];
  const batchListLimits = [];
  const batchItemsRead = [];
  let createCount = 0;
  let runSubmissionCount = 0;
  let runIdCount = 0;
  let failNextWorkflowCreate = false;

  const storage = {
    batchReader: {
      async getBatch(batchId) { return clone(batches.get(batchId) || null); },
      async getCommand(commandId) { return clone(commands.get(commandId) || null); },
      async listBatches(limit = 100) {
        batchListLimits.push(limit);
        if (!Number.isSafeInteger(limit) || limit < 0 || limit > 100) throw new RangeError("batch list limit");
        return [...batches.values()].sort((left, right) => Number(right.updatedAt) - Number(left.updatedAt)).slice(0, limit).map(clone);
      },
      async listBatchItems(batchId) {
        batchItemsRead.push(batchId);
        return clone(batchItems.get(batchId) || []);
      }
    },
    templateStore: {
      async createTemplate(template) {
        if (templates.has(template.templateId)) throw new Error("template already exists");
        templates.set(template.templateId, new Map([[template.revision, clone(template)]]));
        return clone(template);
      },
      async appendTemplateRevision(template, expectedCurrentRevision) {
        const revisions = templates.get(template.templateId);
        const current = Math.max(...revisions.keys());
        if (current !== expectedCurrentRevision) throw new Error("stale revision");
        revisions.set(template.revision, clone(template));
        return clone(template);
      },
      async getCurrentTemplate(templateId) {
        const revisions = templates.get(templateId);
        return revisions ? clone(revisions.get(Math.max(...revisions.keys()))) : null;
      },
      async getTemplateRevision(templateId, revision) { return clone(templates.get(templateId)?.get(revision) || null); },
      async listTemplateRevisions(templateId) { return [...(templates.get(templateId)?.values() || [])].map(clone); }
    },
    workflowStore: {
      async createRun(run) {
        if (failNextWorkflowCreate) {
          failNextWorkflowCreate = false;
          throw new Error("workflow run write lost");
        }
        if (workflowRuns.has(run.workflowId)) throw new Error("workflow already exists");
        workflowRuns.set(run.workflowId, clone(run));
        return clone(run);
      },
      async getRun(workflowId) { return clone(workflowRuns.get(workflowId) || null); },
      async listRuns() { return [...workflowRuns.values()].map(clone); },
      async updateRun(workflowId, update) {
        const current = workflowRuns.get(workflowId);
        if (!current) return null;
        const next = update(clone(current));
        if (next && typeof next.then === "function") throw new TypeError("update callback must be synchronous");
        if (next !== undefined) workflowRuns.set(workflowId, clone(next));
        return clone(workflowRuns.get(workflowId));
      }
    },
    async queryTaskRun(request) {
      queryRequests.push(clone(request));
      return { status: queriedStatus };
    },
    async recoverTaskSubmission(request) {
      queryRequests.push(clone(request));
      return { status: queriedStatus };
    },
    async loadAsset(assetId) { return assets.get(assetId); }
  };

  const projectRepository = {
    async loadProject(projectId) { return clone(projects.get(projectId) || null); },
    async loadAsset(assetId) { return assets.get(assetId); }
  };

  function backgroundPrepare(message) {
    const payload = message.payload;
    const createdAt = 1234;
    batches.set(payload.batchId, {
      batchId: payload.batchId,
      projectId: payload.projectId,
      projectName: payload.projectName,
      sourceProjectId: payload.sourceProjectId,
      commandId: message.commandId,
      planHash: message.planHash,
      status: "creating",
      itemCount: payload.items.length,
      createdAt,
      updatedAt: createdAt
    });
    batchItems.set(payload.batchId, payload.items.map((item) => ({
      ...clone(item), batchId: payload.batchId, projectId: payload.projectId,
      status: "creating", runState: "not_started", createdAt, updatedAt: createdAt
    })));
    commands.set(message.commandId, {
      commandId: message.commandId, batchId: payload.batchId, stage: "prepared",
      planHash: message.planHash, payload: clone(payload), createdAt, updatedAt: createdAt
    });
    projects.set(payload.projectId, {
      id: payload.projectId,
      name: payload.projectName,
      graph: {
        nodes: [
          ...payload.items.map((item) => ({
            id: item.taskId, kind: "task", prompt: item.prompt, status: "idle", runCount: 0,
            aspectRatio: item.aspectRatio, transparentBackground: item.transparentBackground
          })),
          ...payload.referenceAssets.map((asset) => ({ id: asset.nodeId, kind: "image", assetId: asset.assetId, title: asset.title }))
        ],
        edges: []
      }
    });
  }

  function backgroundAccept(commandId) {
    const command = commands.get(commandId);
    const batch = batches.get(command.batchId);
    batch.status = "created";
    command.stage = "coreApplied";
    command.requestState = "accepted";
    for (const item of batchItems.get(command.batchId)) item.status = "created";
  }

  async function sendMessage(message) {
    messages.push(clone(message));
    if (message.type === "WORKBENCH_CREATE_BATCH_PROJECT") {
      createCount += 1;
      if (message.payload) backgroundPrepare(message);
      if (createCount === unknownCreateOn) throw new Error("reply lost");
      backgroundAccept(message.commandId);
      return { accepted: true };
    }
    if (message.type === "RUN_TASK") {
      runSubmissionCount += 1;
      if (runSubmissionCount === unknownRunSubmissionOn) throw new Error("reply lost");
      const project = projects.get(message.projectId);
      const task = project?.graph.nodes.find((node) => node.kind === "task" && node.id === message.taskId);
      if (task) Object.assign(task, { status: "queued", runId: message.runId, lastRunId: message.runId });
      return { accepted: true };
    }
    throw new Error(`unexpected message ${message.type}`);
  }

  const uuid = () => `run-${++runIdCount}`;
  const now = () => 1000;
  const digest = async (bytes) => createHash("sha256").update(bytes).digest("hex");

  async function createCoordinator() {
    const { createWorkflowCoordinator, createBatchCreateService } = await loadModules();
    const batchCreateService = createBatchCreateService({
      storage: storage.batchReader, sendMessage, uuid, now, digest
    });
    return createWorkflowCoordinator({ storage, projectRepository, batchCreateService, sendMessage, collectionService, uuid, now });
  }

  async function createIdleBatch(prompts = ["第一条批次提示词", "第二条批次提示词"]) {
    const { createBatchCreateService } = await loadModules();
    const batchCreateService = createBatchCreateService({ storage: storage.batchReader, sendMessage, uuid, now, digest });
    return batchCreateService.createBatch({
      plan: {
        valid: true,
        items: prompts.map((prompt, index) => ({
          ordinal: index + 1,
          prompt,
          aspectRatio: "auto",
          transparentBackground: false,
          referenceAssetIds: []
        }))
      },
      projectName: "手动启动批次"
    });
  }

  return {
    storage, projectRepository, messages, queryRequests, batchListLimits, batchItemsRead, batches, batchItems, commands, projects, assets, createCoordinator, createIdleBatch,
    removeWorkflowRun(workflowId) { workflowRuns.delete(workflowId); },
    failNextWorkflowCreate() { failNextWorkflowCreate = true; }
  };
}

async function prepareTemplate(coordinator) {
  await coordinator.templateService.create(templateDefinition());
}

test("startByTemplate creates a W03 plan and sends RUN_TASK through the original message", async () => {
  const environment = makeEnvironment();
  const coordinator = await environment.createCoordinator();
  await prepareTemplate(coordinator);

  const result = await coordinator.startByTemplate({ templateId: "workflow-template-coordinator", projectName: "背景批次" });

  assert.equal(result.status, "started");
  assert.equal(result.batch.status, "created");
  assert.equal(typeof result.operationKey, "string");
  const createMessage = environment.messages.find(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT");
  assert.deepEqual(createMessage.payload.items.map(({ prompt, aspectRatio, transparentBackground }) => ({ prompt, aspectRatio, transparentBackground })), [
    { prompt: "背景 杯子", aspectRatio: "auto", transparentBackground: true }
  ]);
  assert.equal(Object.hasOwn(createMessage, "operationKey"), false);
  const runMessages = environment.messages.filter(({ type }) => type === "RUN_TASK");
  assert.equal(runMessages.length, 1);
  assert.deepEqual(Object.keys(runMessages[0]), ["type", "projectId", "taskId", "runId"]);
  assert.equal(runMessages[0].projectId, result.batch.projectId);
  assert.equal(runMessages[0].taskId, result.workflow.items[0].taskId);
  assert.equal(runMessages[0].runId, result.workflow.items[0].stage1RunId);
});

test("template preview and start freeze fixed and runtime favorite references without persisting runtime inputs", async () => {
  const fixedBlob = new Blob(["fixed image"], { type: "image/png" });
  const runtimeBlob = new Blob(["runtime image"], { type: "image/png" });
  const fixedSha = createHash("sha256").update(Buffer.from("fixed image")).digest("hex");
  const runtimeSha = createHash("sha256").update(Buffer.from("runtime image")).digest("hex");
  const blobs = new Map([["favorite-fixed", fixedBlob], ["favorite-runtime", runtimeBlob]]);
  const calls = [];
  const collectionService = {
    async loadOriginalWithFingerprint({ origin, id, sha256 }) {
      calls.push({ origin, id, sha256 });
      const blob = blobs.get(id);
      if (!blob) throw new Error("收藏原图缺失。");
      const bytes = Buffer.from(await blob.arrayBuffer());
      const actualSha = createHash("sha256").update(bytes).digest("hex");
      if (actualSha !== sha256) throw new Error("收藏原图校验失败。");
      return { blob, fingerprint: { sha256: actualSha, size: blob.size, mimeType: blob.type } };
    }
  };
  const environment = makeEnvironment({ collectionService });
  const coordinator = await environment.createCoordinator();
  const fixed = { favoriteId: "favorite-fixed", sha256: fixedSha, name: "固定底图" };
  const runtime = { favoriteId: "favorite-runtime", sha256: runtimeSha, name: "本次参考" };
  await coordinator.templateService.create({ ...templateDefinition(), referenceInputs: [fixed] });

  const preview = await coordinator.previewByTemplate({
    templateId: "workflow-template-coordinator",
    runtimeReferenceInputs: [runtime]
  });
  assert.equal(preview.status, "ready");
  assert.deepEqual(preview.plan.items[0].referenceAssetIds, ["favorite:favorite-fixed", "favorite:favorite-runtime"]);
  assert.deepEqual(preview.referenceSnapshot, { fixed: [fixed], runtime: [runtime] });
  assert.doesNotMatch(JSON.stringify(preview), /blob:/i);

  const started = await coordinator.startByTemplate({
    templateId: "workflow-template-coordinator",
    projectName: "固定与临时参考",
    runtimeReferenceInputs: [runtime]
  });
  assert.equal(started.status, "started");
  assert.deepEqual(started.workflow.templateSnapshot.referenceInputs, [fixed]);
  assert.deepEqual(started.workflow.referenceSnapshot, { fixed: [fixed], runtime: [runtime] });
  assert.deepEqual((await coordinator.templateService.get("workflow-template-coordinator")).referenceInputs, [fixed]);
  assert.equal(started.workflow.templateSnapshot.referenceInputs.some(({ favoriteId }) => favoriteId === runtime.favoriteId), false);
  assert.equal(started.workflow.items[0].prompt, "背景 杯子");
  assert.deepEqual(environment.commands.get(started.batch.commandId).payload.favoriteAssets.map(({ favoriteId, sha256 }) => ({ favoriteId, sha256 })), [
    { favoriteId: fixed.favoriteId, sha256: fixed.sha256 },
    { favoriteId: runtime.favoriteId, sha256: runtime.sha256 }
  ]);
  assert.equal(environment.commands.get(started.batch.commandId).payload.favoriteAssets.some((entry) => Object.hasOwn(entry, "blob")), false);
  assert.equal(calls.filter(({ origin }) => origin === "favorite").length >= 4, true);
});

test("template start rejects a missing or changed favorite before batch creation", async () => {
  const collectionService = {
    async loadOriginalWithFingerprint() { throw new Error("收藏原图校验失败。"); }
  };
  const environment = makeEnvironment({ collectionService });
  const coordinator = await environment.createCoordinator();
  await coordinator.templateService.create({
    ...templateDefinition(),
    referenceInputs: [{ favoriteId: "favorite-missing", sha256: "a".repeat(64) }]
  });

  await assert.rejects(coordinator.startByTemplate({ templateId: "workflow-template-coordinator" }), /收藏原图校验失败/);
  assert.equal(environment.messages.some(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT"), false);
});

test("each new start intent with the same template and project name creates a distinct batch and run", async () => {
  const environment = makeEnvironment();
  const coordinator = await environment.createCoordinator();
  await prepareTemplate(coordinator);
  const input = { templateId: "workflow-template-coordinator", projectName: "重复名称" };

  const first = await coordinator.startByTemplate(input);
  const second = await coordinator.startByTemplate(input);

  assert.notEqual(second.operationKey, first.operationKey);
  assert.notEqual(second.batch.batchId, first.batch.batchId);
  assert.notEqual(second.workflow.workflowId, first.workflow.workflowId);
  assert.equal(environment.messages.filter(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT").length, 2);
  assert.equal(environment.messages.filter(({ type }) => type === "RUN_TASK").length, 2);
});

test("the same explicit operation key reuses its batch and run without resubmitting", async () => {
  const environment = makeEnvironment();
  const coordinator = await environment.createCoordinator();
  await prepareTemplate(coordinator);
  const input = {
    templateId: "workflow-template-coordinator",
    projectName: "显式幂等键",
    operationKey: "workflow-start:caller-operation-1"
  };

  const first = await coordinator.startByTemplate(input);
  const second = await coordinator.startByTemplate(input);

  assert.equal(second.operationKey, first.operationKey);
  assert.equal(second.batch.batchId, first.batch.batchId);
  assert.equal(second.workflow.workflowId, first.workflow.workflowId);
  assert.equal(environment.messages.filter(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT").length, 1);
  assert.equal(environment.messages.filter(({ type }) => type === "RUN_TASK").length, 1);
});

test("unknown initial batch is not resent by start; explicit operation-key recovery resumes it", async () => {
  const environment = makeEnvironment({ unknownCreateOn: 1 });
  const firstCoordinator = await environment.createCoordinator();
  await prepareTemplate(firstCoordinator);
  const input = { templateId: "workflow-template-coordinator", projectName: "待恢复批次" };

  const first = await firstCoordinator.startByTemplate(input);
  const restarted = await environment.createCoordinator();
  const replay = await restarted.startByTemplate({ ...input, operationKey: first.operationKey });

  assert.equal(first.status, "creation-unknown");
  assert.equal(replay.status, "creation-unknown");
  assert.equal(replay.operationKey, first.operationKey);
  assert.equal(environment.messages.filter(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT").length, 1);
  assert.equal(environment.messages.some(({ type }) => type === "RUN_TASK"), false);

  await restarted.restore();
  assert.equal(environment.messages.filter(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT").length, 1, "restore must leave unknown batch creation untouched");
  const recovered = await restarted.recoverStartByTemplate(first.operationKey);

  assert.equal(recovered.status, "started");
  assert.equal(recovered.workflow.templateRevision, 1);
  const createMessages = environment.messages.filter(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT");
  assert.equal(createMessages.length, 2);
  assert.equal(Object.hasOwn(createMessages[0], "payload"), true);
  assert.equal(Object.hasOwn(createMessages[1], "payload"), false);
  assert.equal(createMessages[1].commandId, createMessages[0].commandId);
  assert.equal(createMessages[1].planHash, createMessages[0].planHash);
  assert.equal(environment.messages.filter(({ type }) => type === "RUN_TASK").length, 1);
});

test("explicit template-start recovery after a template revision uses the journaled original snapshot", async () => {
  const environment = makeEnvironment({ unknownCreateOn: 1 });
  const firstCoordinator = await environment.createCoordinator();
  await prepareTemplate(firstCoordinator);
  const first = await firstCoordinator.startByTemplate({ templateId: "workflow-template-coordinator", projectName: "保持旧修订" });
  const current = await firstCoordinator.templateService.get("workflow-template-coordinator");
  const revised = {
    ...current,
    steps: current.steps.map((step, index) => index === 0 ? { ...step, promptTemplate: "新版 {{产品}}" } : step)
  };
  await firstCoordinator.templateService.revise("workflow-template-coordinator", revised);
  const restarted = await environment.createCoordinator();

  const recovered = await restarted.recoverStartByTemplate(first.operationKey);

  assert.equal(recovered.status, "started");
  assert.equal(recovered.workflow.templateRevision, 1);
  assert.equal(recovered.workflow.templateSnapshot.steps[0].promptTemplate, "背景 {{产品}}");
  assert.equal(environment.messages.filter(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT").length, 2);
  assert.equal(environment.messages.filter(({ type }) => type === "RUN_TASK").length, 1);
});

test("restore safely links a created batch whose workflow run was not yet persisted", async () => {
  const environment = makeEnvironment();
  const coordinator = await environment.createCoordinator();
  await prepareTemplate(coordinator);
  environment.failNextWorkflowCreate();

  await assert.rejects(coordinator.startByTemplate({ templateId: "workflow-template-coordinator", projectName: "断线后补链" }), /workflow run write lost/);
  assert.equal(environment.batches.size, 1);
  assert.equal(environment.storage.workflowStore.listRuns ? (await environment.storage.workflowStore.listRuns()).length : -1, 0);

  const restarted = await environment.createCoordinator();
  await restarted.restore();
  const runs = await environment.storage.workflowStore.listRuns();

  assert.equal(runs.length, 1);
  assert.equal(runs[0].templateRevision, 1);
  assert.equal(runs[0].projectName, "断线后补链");
  assert.equal(environment.messages.filter(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT").length, 1);
  assert.equal(environment.messages.filter(({ type }) => type === "RUN_TASK").length, 1);
  assert.ok(environment.batchListLimits.every((limit) => limit <= 100));
});

test("restore keeps imported workflow batches paused until an explicit resume", async () => {
  const environment = makeEnvironment();
  const coordinator = await environment.createCoordinator();
  await prepareTemplate(coordinator);
  const started = await coordinator.startByTemplate({ templateId: "workflow-template-coordinator", projectName: "导入后暂停" });
  environment.removeWorkflowRun(started.workflow.workflowId);
  environment.messages.length = 0;
  environment.batches.get(started.batch.batchId).restorePaused = true;
  environment.batches.get(started.batch.batchId).restoreOrigin = "huajing-workbench-backup/v1";

  const restored = await coordinator.restore();
  const run = restored.find(({ upstreamBatchId }) => upstreamBatchId === started.batch.batchId);

  assert.equal(run.paused, true);
  assert.equal(run.restorePaused, true);
  assert.equal(run.restoreOrigin, "huajing-workbench-backup/v1");
  assert.equal(environment.commands.get(started.batch.commandId).payload.workflowMetadata.schemaVersion, 1);
  assert.equal(environment.messages.filter(({ type }) => type === "RUN_TASK").length, 0);

  const resumed = await coordinator.workflowRunService.resume(run.workflowId);
  assert.equal(resumed.paused, false);
  assert.equal(environment.messages.filter(({ type }) => type === "RUN_TASK").length, 1);
});

test("unknown RUN_TASK is checked by exact project, task, and run without resubmission", async () => {
  const environment = makeEnvironment({ unknownRunSubmissionOn: 1 });
  const coordinator = await environment.createCoordinator();
  await prepareTemplate(coordinator);
  const started = await coordinator.startByTemplate({ templateId: "workflow-template-coordinator", projectName: "待核对任务" });
  const item = started.workflow.items[0];

  const recovered = await coordinator.recover(started.workflow.workflowId, item.itemId);

  assert.equal(item.stage1State, "submission-unknown");
  assert.equal(recovered.status, "submission-unknown");
  assert.deepEqual(environment.queryRequests, [{
    projectId: started.workflow.upstreamProjectId,
    taskId: item.taskId,
    runId: item.stage1RunId
  }]);
  assert.equal(environment.messages.filter(({ type }) => type === "RUN_TASK").length, 1);
});

test("persisted stage-one events route to W04 and downstream creation recovers by its operation key", async () => {
  const environment = makeEnvironment({ unknownCreateOn: 2 });
  const coordinator = await environment.createCoordinator();
  await prepareTemplate(coordinator);
  const started = await coordinator.startByTemplate({ templateId: "workflow-template-coordinator", projectName: "两阶段批次" });
  const item = started.workflow.items[0];
  const project = environment.projects.get(started.workflow.upstreamProjectId);
  const task = project.graph.nodes.find((node) => node.id === item.taskId);
  Object.assign(task, { status: "completed", lastRunId: item.stage1RunId, runId: item.stage1RunId });
  project.graph.nodes.push({ id: "source-result", kind: "result", taskId: item.taskId, runId: item.stage1RunId, assetId: "source-asset", title: "阶段一结果" });
  environment.assets.set("source-asset", new Blob(["image"], { type: "image/png" }));

  const unpersisted = await coordinator.handleTaskEvent({
    type: "TASK_RESULT", persisted: false, projectId: project.id, taskId: item.taskId, runId: item.stage1RunId
  });
  const stale = await coordinator.handleTaskEvent({
    type: "TASK_RESULT", persisted: true, projectId: project.id, taskId: item.taskId, runId: "old-run"
  });
  const routed = await coordinator.handleTaskEvent({
    type: "TASK_RESULT", persisted: true, projectId: project.id, taskId: item.taskId, runId: item.stage1RunId
  });
  const run = await coordinator.workflowRunService.getRun(started.workflow.workflowId);
  const operationKey = run.items[0].downstream.operationKey;
  const duplicate = await coordinator.handleTaskEvent({
    type: "TASK_RESULT", persisted: true, projectId: project.id, taskId: item.taskId, runId: item.stage1RunId
  });

  assert.equal(unpersisted.status, "ignored");
  assert.equal(stale.status, "ignored");
  assert.equal(routed.status, "creation-unknown");
  assert.equal(duplicate.status, "creation-unknown");
  assert.equal(environment.messages.filter(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT").length, 2);
  assert.equal(typeof operationKey, "string");

  const recovered = await coordinator.recover(started.workflow.workflowId, item.itemId);

  assert.equal(recovered.status, "created");
  const createMessages = environment.messages.filter(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT");
  assert.equal(createMessages.length, 3);
  assert.equal(Object.hasOwn(createMessages[2], "payload"), false);
  assert.equal(createMessages[2].commandId, createMessages[1].commandId);
  const stageTwoCreate = createMessages[1].payload;
  assert.equal(stageTwoCreate.sourceProjectId, project.id);
  assert.deepEqual(stageTwoCreate.referenceAssets.map(({ sourceAssetId }) => sourceAssetId), ["source-asset"]);
  assert.equal(environment.messages.filter(({ type }) => type === "RUN_TASK").length, 2);
});

test("persisted downstream events route by exact project, task, and run identity", async () => {
  const environment = makeEnvironment();
  const coordinator = await environment.createCoordinator();
  await prepareTemplate(coordinator);
  const started = await coordinator.startByTemplate({ templateId: "workflow-template-coordinator", projectName: "下游精确路由" });
  const item = started.workflow.items[0];
  const upstreamProject = environment.projects.get(started.workflow.upstreamProjectId);
  const upstreamTask = upstreamProject.graph.nodes.find(({ id }) => id === item.taskId);
  Object.assign(upstreamTask, { status: "completed", lastRunId: item.stage1RunId });
  upstreamProject.graph.nodes.push({ id: "source-result", kind: "result", taskId: item.taskId, runId: item.stage1RunId, assetId: "source-asset" });
  environment.assets.set("source-asset", new Blob(["source"], { type: "image/png" }));
  await coordinator.handleTaskEvent({
    type: "TASK_RESULT", persisted: true, projectId: upstreamProject.id, taskId: item.taskId, runId: item.stage1RunId
  });
  const run = await coordinator.workflowRunService.getRun(started.workflow.workflowId);
  const child = run.items[0].downstream.items[0];
  const downstreamProject = environment.projects.get(run.items[0].downstream.projectId);
  const downstreamTask = downstreamProject.graph.nodes.find(({ id }) => id === child.taskId);
  Object.assign(downstreamTask, { status: "running", lastRunId: child.runId });

  const running = await coordinator.handleTaskEvent({
    type: "TASK_STATUS", persisted: true, projectId: downstreamProject.id, taskId: child.taskId, runId: child.runId
  });
  const runningRun = await coordinator.workflowRunService.getRun(started.workflow.workflowId);
  assert.equal(running.status, "running");
  assert.equal(runningRun.items[0].downstream.items[0].submitState, "queued");
  assert.equal(runningRun.items[0].downstream.items[0].executionState, "running");
  assert.equal(runningRun.status, "running");

  Object.assign(downstreamTask, { status: "completed" });
  downstreamProject.graph.nodes.push({ id: "final-result", kind: "result", taskId: child.taskId, runId: child.runId, assetId: "final-asset" });
  environment.assets.set("final-asset", new Blob(["final"], { type: "image/png" }));

  const lateFailure = await coordinator.handleTaskEvent({
    type: "TASK_ERROR", persisted: true, projectId: downstreamProject.id, taskId: child.taskId, runId: child.runId
  });
  const stale = await coordinator.handleTaskEvent({
    type: "TASK_STATUS", persisted: true, projectId: downstreamProject.id, taskId: child.taskId, runId: "old-run"
  });
  const wrongProject = await coordinator.handleTaskEvent({
    type: "TASK_STATUS", persisted: true, projectId: "wrong-project", taskId: child.taskId, runId: child.runId
  });
  const completed = await coordinator.handleTaskEvent({
    type: "TASK_RESULT", persisted: true, projectId: downstreamProject.id, taskId: child.taskId, runId: child.runId
  });
  const finalRun = await coordinator.workflowRunService.getRun(started.workflow.workflowId);

  assert.equal(lateFailure.status, "ignored");
  assert.equal(stale.status, "ignored");
  assert.equal(wrongProject.status, "ignored");
  assert.equal(completed.status, "completed");
  assert.equal(finalRun.items[0].downstream.items[0].submitState, "queued");
  assert.equal(finalRun.items[0].downstream.items[0].executionState, "completed");
  assert.equal(finalRun.status, "completed");
});

test("startBatch starts only a confirmed batch from its persisted prompt rows", async () => {
  const environment = makeEnvironment();
  const batch = await environment.createIdleBatch(["已保存提示词 A", "已保存提示词 B"]);
  const coordinator = await environment.createCoordinator();
  const readsBeforeStart = environment.batchItemsRead.length;

  const result = await coordinator.startBatch(batch.batchId);

  assert.equal(result.status, "started");
  assert.equal(result.batch.status, "created");
  assert.ok(environment.batchItemsRead.slice(readsBeforeStart).length >= 1);
  assert.ok(environment.batchItemsRead.slice(readsBeforeStart).every((batchItemId) => batchItemId === batch.batchId));
  assert.equal(result.workflow.templateSnapshot.steps.length, 1);
  assert.deepEqual(result.workflow.templateSnapshot.variables, [
    { name: "批次提示词", values: ["已保存提示词 A", "已保存提示词 B"] }
  ]);
  assert.deepEqual(result.workflow.items.map(({ itemId, taskId, prompt }) => ({ itemId, taskId, prompt })),
    environment.batchItems.get(batch.batchId).map(({ itemId, taskId, prompt }) => ({ itemId, taskId, prompt })));
  assert.deepEqual(environment.messages.filter(({ type }) => type === "RUN_TASK").map(({ projectId, taskId }) => ({ projectId, taskId })),
    environment.batchItems.get(batch.batchId).map(({ projectId, taskId }) => ({ projectId, taskId })));
});

test("startBatch rejects missing, unknown, and incomplete batches without submitting", async () => {
  const missingEnvironment = makeEnvironment();
  const missingCoordinator = await missingEnvironment.createCoordinator();
  await assert.rejects(missingCoordinator.startBatch("missing-batch"), /批次|batch/i);

  const unknownEnvironment = makeEnvironment({ unknownCreateOn: 1 });
  const unknownBatch = await unknownEnvironment.createIdleBatch(["状态未知的批次"]);
  const unknownCoordinator = await unknownEnvironment.createCoordinator();
  assert.equal(unknownBatch.status, "creation-unknown");
  await assert.rejects(unknownCoordinator.startBatch(unknownBatch.batchId), /创建|created|确认/i);
  assert.equal(unknownEnvironment.messages.filter(({ type }) => type === "WORKBENCH_CREATE_BATCH_PROJECT").length, 1);
  assert.equal(unknownEnvironment.messages.some(({ type }) => type === "RUN_TASK"), false);

  const incompleteEnvironment = makeEnvironment();
  const incompleteBatch = await incompleteEnvironment.createIdleBatch(["缺少持久批次项"]);
  incompleteEnvironment.batchItems.set(incompleteBatch.batchId, []);
  const incompleteCoordinator = await incompleteEnvironment.createCoordinator();
  await assert.rejects(incompleteCoordinator.startBatch(incompleteBatch.batchId), /批次|任务|项|item/i);
  assert.equal(incompleteEnvironment.messages.some(({ type }) => type === "RUN_TASK"), false);
});

test("startBatch reuses its durable run and never resubmits already handled items", async () => {
  const environment = makeEnvironment();
  const batch = await environment.createIdleBatch(["只运行一次 A", "只运行一次 B"]);
  const firstCoordinator = await environment.createCoordinator();
  const first = await firstCoordinator.startBatch(batch.batchId);
  const secondCoordinator = await environment.createCoordinator();

  const second = await secondCoordinator.startBatch(batch.batchId);

  assert.equal(second.workflow.workflowId, first.workflow.workflowId);
  assert.deepEqual(second.workflow, await environment.storage.workflowStore.getRun(first.workflow.workflowId));
  assert.equal(environment.storage.workflowStore.listRuns ? (await environment.storage.workflowStore.listRuns()).length : -1, 1);
  assert.equal(environment.messages.filter(({ type }) => type === "RUN_TASK").length, 2);
});

test("startBatch rebuilds from the created batch after interruption and preserves unknown submissions", async () => {
  const environment = makeEnvironment({ unknownRunSubmissionOn: 1 });
  const batch = await environment.createIdleBatch(["提交状态待核对", "正常继续提交"]);
  const interruptedCoordinator = await environment.createCoordinator();
  environment.failNextWorkflowCreate();

  await assert.rejects(interruptedCoordinator.startBatch(batch.batchId), /workflow run write lost/);
  assert.equal(environment.messages.some(({ type }) => type === "RUN_TASK"), false);

  const recoveredCoordinator = await environment.createCoordinator();
  const recovered = await recoveredCoordinator.startBatch(batch.batchId);
  assert.equal(recovered.workflow.items[0].stage1State, "submission-unknown");
  assert.equal(recovered.workflow.items[1].stage1State, "queued");
  const savedRun = await environment.storage.workflowStore.getRun(recovered.workflow.workflowId);
  const runMessagesBeforeResume = environment.messages.filter(({ type }) => type === "RUN_TASK").length;

  const resumedCoordinator = await environment.createCoordinator();
  const resumed = await resumedCoordinator.startBatch(batch.batchId);

  assert.deepEqual(resumed.workflow, savedRun);
  assert.equal(environment.messages.filter(({ type }) => type === "RUN_TASK").length, runMessagesBeforeResume);
  assert.equal(environment.queryRequests.length, 0, "startBatch must return the durable unknown run without querying or resending it");
});
