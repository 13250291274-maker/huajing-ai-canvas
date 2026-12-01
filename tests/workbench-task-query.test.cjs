const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const workbenchDir = path.join(__dirname, "..", "renderer", "canvas", "workbench");
const projectionPath = path.join(workbenchDir, "services", "taskProjection.mjs");
const servicePath = path.join(workbenchDir, "services", "taskQueryService.mjs");

function project(id, tasks, updatedAt = 100) {
  return {
    id,
    name: `画布 ${id}`,
    updatedAt,
    graph: {
      nodes: tasks.map((task) => ({
        id: task.id,
        kind: "task",
        name: task.name,
        status: task.status,
        statusDetail: task.statusDetail,
        lastRunId: task.lastRunId,
        conversationUrl: task.conversationUrl,
        prompt: task.prompt,
        aspectRatio: task.aspectRatio,
        transparentBackground: task.transparentBackground,
        ...task.overrides
      })).concat(tasks.flatMap((task) => task.results || [])),
      edges: []
    }
  };
}

function taskKey(projectId, taskId) {
  return JSON.stringify([projectId, taskId]);
}

test("task projection keeps same-named tasks scoped by project and preserves saved details", async () => {
  assert.ok(fs.existsSync(projectionPath), "task projection module must exist");
  const { projectTaskSnapshot } = await import(pathToFileURL(projectionPath));
  const projects = [
    project("project-a", [{
      id: "task-1", name: "同名任务", status: "completed", lastRunId: "run-a",
      conversationUrl: "https://chatgpt.com/c/one", prompt: "A", aspectRatio: "16:9",
      results: [
        { id: "result-a", kind: "result", taskId: "task-1", runId: "run-a", deliveryId: "delivery-a", assetId: "asset-a" },
        { id: "text-a", kind: "text_result", taskId: "task-1", title: "说明文字", runId: "run-a", deliveryId: "text-delivery-a" }
      ]
    }], 101),
    project("project-b", [
      { id: "task-1", name: "同名任务", status: "failed", statusDetail: "network_error", lastRunId: "run-b" },
      { id: "task-2", name: "失败任务", status: "failed", statusDetail: "network_error", lastRunId: "run-w" }
    ], 202)
  ];
  const projected = projectTaskSnapshot({
    request: { scope: "all-projects" },
    projects,
    queueSnapshot: {
      waiting: [taskKey("project-b", "task-1")],
      running: [taskKey("project-a", "task-1")], failed: [taskKey("project-b", "task-2")],
      failedReasons: [{ key: taskKey("project-b", "task-2"), reason: "network_error" }],
      retrying: [], completedCount: 1, failedCount: 1,
      paused: false, sequence: 17, fleet: { cooldownUntil: 1200 }
    },
    batches: [],
    now: 1100
  });

  assert.equal(projected.actualScope.scope, "all-projects");
  assert.deepEqual(projected.projectIds, ["project-a", "project-b"]);
  assert.equal(projected.sequence, 17);
  assert.deepEqual(projected.tasks.map(({ projectId, taskId, name, rawStatus, runId }) => ({ projectId, taskId, name, rawStatus, runId })), [
    { projectId: "project-a", taskId: "task-1", name: "同名任务", rawStatus: "completed", runId: "run-a" },
    { projectId: "project-b", taskId: "task-1", name: "同名任务", rawStatus: "failed", runId: "run-b" },
    { projectId: "project-b", taskId: "task-2", name: "失败任务", rawStatus: "failed", runId: "run-w" }
  ]);
  assert.equal(projected.tasks[0].updatedAt, 101);
  assert.equal(projected.tasks[0].source, "saved-project");
  assert.equal(projected.tasks[0].displayStatus, "completed", "a completed saved result takes priority over a stale running queue entry");
  assert.equal(projected.tasks[0].parameters.prompt, "A");
  assert.equal(projected.tasks[0].site, "chatgpt.com");
  assert.equal(projected.tasks[0].resultSource[0].deliveryId, "delivery-a");
  assert.equal(projected.tasks[0].resultSource[1].kind, "text_result");
  assert.equal(projected.tasks[1].rawStatus, "failed");
  assert.equal(projected.tasks[1].queueState, "waiting");
  assert.equal(projected.tasks[1].displayStatus, "waiting", "a verified queue waiting state must override stale idle or failed status");
  assert.equal(projected.tasks[1].cooldownRemainingMs, 100);
  assert.equal(projected.tasks[2].queueState, "failed");
  assert.equal(projected.tasks[2].waitReason, "network_error");
  assert.deepEqual(projected.stats, { total: 3, waiting: 1, running: 0, completed: 1, failed: 1, other: 0 });
});

test("task projection applies only the requested project or verified batch scope", async () => {
  assert.ok(fs.existsSync(projectionPath), "task projection module must exist");
  const { projectTaskSnapshot } = await import(pathToFileURL(projectionPath));
  const projects = [
    project("project-a", [{ id: "task-1", name: "A", status: "idle" }, { id: "task-2", name: "B", status: "failed" }]),
    project("project-b", [{ id: "task-1", name: "A", status: "completed" }])
  ];
  const projectScope = projectTaskSnapshot({ request: { scope: "current-project", projectId: "project-b" }, projects, queueSnapshot: {}, batches: [] });
  assert.deepEqual(projectScope.tasks.map(({ projectId }) => projectId), ["project-b"]);
  assert.deepEqual(projectScope.actualScope, { scope: "current-project", projectId: "project-b" });

  const batchScope = projectTaskSnapshot({
    request: { scope: "batch", projectId: "project-a", batchId: "batch-1" },
    projects,
    queueSnapshot: {},
    batches: [{ batch: { batchId: "batch-1", projectId: "project-a", taskIds: ["task-2"], status: "running", updatedAt: 300 } }]
  });
  assert.deepEqual(batchScope.actualScope, { scope: "batch", projectId: "project-a", batchId: "batch-1" });
  assert.deepEqual(batchScope.tasks.map(({ taskId }) => taskId), ["task-2"]);
  assert.throws(() => projectTaskSnapshot({
    request: { scope: "batch", projectId: "project-b", batchId: "batch-1" }, projects, queueSnapshot: {},
    batches: [{ batch: { batchId: "batch-1", projectId: "project-a", taskIds: ["task-2"] } }]
  }), /范围|批次|项目/);
});

test("committed task events ignore duplicates, old sequence numbers, and same-run terminal regressions", async () => {
  assert.ok(fs.existsSync(projectionPath), "task projection module must exist");
  const { applyTaskEvent } = await import(pathToFileURL(projectionPath));
  const initial = {
    actualScope: { scope: "current-project", projectId: "project-a" },
    projectIds: ["project-a"],
    sequence: 10,
    stats: { total: 1, waiting: 0, running: 0, completed: 1, failed: 0, other: 0 },
    tasks: [{ projectId: "project-a", taskId: "task-1", rawStatus: "completed", runId: "run-1", source: "saved-project" }]
  };
  const late = { type: "TASK_STATUS", projectId: "project-a", taskId: "task-1", status: "generating", runId: "run-1", persisted: true, sequence: 11, sequencePersisted: true };
  const first = applyTaskEvent(initial, late);
  assert.equal(first.snapshot.tasks[0].rawStatus, "completed");
  assert.equal(first.snapshot.sequence, 11);
  assert.equal(first.refreshRequired, true, "a terminal task must be checked against the saved project before accepting another status");

  const duplicate = applyTaskEvent(first.snapshot, late);
  assert.equal(duplicate.applied, false);
  assert.equal(duplicate.snapshot.tasks[0].rawStatus, "completed");

  const old = applyTaskEvent(first.snapshot, { ...late, sequence: 9, status: "running" });
  assert.equal(old.applied, false);
  assert.equal(old.snapshot.tasks[0].rawStatus, "completed");

  const failed = applyTaskEvent(first.snapshot, { ...late, sequence: 12, status: "failed" });
  assert.equal(failed.snapshot.tasks[0].rawStatus, "completed", "a late failure from the same run must not replace completion");
  assert.equal(failed.refreshRequired, true);

  const unpersisted = applyTaskEvent(first.snapshot, { ...late, sequence: 12, sequencePersisted: false, status: "running" });
  assert.equal(unpersisted.refreshRequired, true, "an event without a persisted sequence must force a fresh snapshot");
  const staleUnpersisted = applyTaskEvent(first.snapshot, { ...late, sequence: 10, sequencePersisted: false, status: "running" });
  assert.equal(staleUnpersisted.refreshRequired, true, "an unpersisted out-of-order event must not be silently ignored");
  const inconsistentQueueSnapshot = applyTaskEvent(first.snapshot, {
    type: "QUEUE_CHANGED", sequence: 12, sequencePersisted: true,
    snapshot: { sequence: 11, sequencePersisted: true, waiting: [], running: [], failed: [], retrying: [], fleet: {} }
  });
  assert.equal(inconsistentQueueSnapshot.refreshRequired, true, "the nested queue snapshot must match the event sequence");

  const otherProject = applyTaskEvent(first.snapshot, {
    type: "TASK_STATUS", projectId: "project-b", taskId: "task-1", status: "generating",
    persisted: true, sequence: 12, sequencePersisted: true
  });
  assert.equal(otherProject.refreshRequired, false, "a task event outside a single-project scope must not reload that project");
  assert.equal(otherProject.snapshot.sequence, 12);

  const allProjects = {
    ...initial,
    actualScope: { scope: "all-projects" },
    projectIds: ["project-a", "project-b"]
  };
  const newTask = applyTaskEvent(allProjects, {
    type: "TASK_STATUS", projectId: "project-b", taskId: "new-task", status: "queued",
    persisted: true, sequence: 11, sequencePersisted: true
  });
  assert.equal(newTask.refreshRequired, true, "all-projects scope must reload when a task is missing from the projection");

  const batchScope = {
    actualScope: { scope: "batch", projectId: "project-a", batchId: "batch-a" },
    sequence: 20,
    sequenceAvailable: true,
    projectIds: ["project-a"],
    batches: [{ batchId: "batch-a", projectId: "project-a", taskIds: ["task-1"] }],
    stats: { total: 1, waiting: 0, running: 1, completed: 0, failed: 0, other: 0 },
    tasks: [{ projectId: "project-a", taskId: "task-1", rawStatus: "running", runId: "run-1" }]
  };
  const otherProjectEvent = applyTaskEvent(batchScope, {
    type: "TASK_STATUS", projectId: "project-b", taskId: "task-1", status: "failed",
    persisted: true, sequence: 21, sequencePersisted: true
  });
  assert.equal(otherProjectEvent.refreshRequired, false, "an event from a project outside the selected batch scope must only advance the global sequence");
  const otherBatchTask = applyTaskEvent(otherProjectEvent.snapshot, {
    type: "TASK_STATUS", projectId: "project-a", taskId: "task-2", status: "failed",
    persisted: true, sequence: 22, sequencePersisted: true
  });
  assert.equal(otherBatchTask.refreshRequired, false, "an event for a project task outside the selected batch must not reload the batch");
});

test("persisted result events update the task source list with safe metadata only", async () => {
  assert.ok(fs.existsSync(projectionPath), "task projection module must exist");
  const { applyTaskEvent } = await import(pathToFileURL(projectionPath));
  const snapshot = {
    actualScope: { scope: "current-project", projectId: "project-a" },
    projectIds: ["project-a"],
    sequence: 40,
    sequenceAvailable: true,
    stats: { total: 1, waiting: 0, running: 1, completed: 0, failed: 0, other: 0 },
    tasks: [{
      projectId: "project-a", taskId: "task-1", rawStatus: "generating", runId: "run-1",
      resultSource: [{ resultId: "result-old", kind: "result", runId: "run-0", source: "saved-project-result" }]
    }]
  };
  const result = applyTaskEvent(snapshot, {
    type: "TASK_RESULT", projectId: "project-a", taskId: "task-1", status: "completed",
    runId: "run-1", deliveryId: "delivery-1", persisted: true, sequence: 41, sequencePersisted: true,
    resultMetadata: [
      { resultId: "result-new", kind: "result", title: "图片结果", runId: "run-1", deliveryId: "delivery-1", assetId: "asset-1", base64: "must-not-enter-projection" },
      { resultId: "text-new", kind: "text_result", title: "文字结果", runId: "run-1", deliveryId: "delivery-1", text: "must-not-enter-projection" },
      { resultId: "wrong-kind", kind: "image", runId: "run-1", deliveryId: "delivery-1" },
      { resultId: "wrong-run", kind: "result", runId: "run-old", deliveryId: "delivery-1" },
      { resultId: "wrong-delivery", kind: "text_result", runId: "run-1", deliveryId: "delivery-old" }
    ]
  });
  assert.equal(result.applied, true);
  assert.deepEqual(result.snapshot.tasks[0].resultSource, [
    { resultId: "result-old", kind: "result", runId: "run-0", source: "saved-project-result" },
    { resultId: "result-new", kind: "result", title: "图片结果", runId: "run-1", deliveryId: "delivery-1", assetId: "asset-1", source: "saved-project-result" },
    { resultId: "text-new", kind: "text_result", title: "文字结果", runId: "run-1", deliveryId: "delivery-1", assetId: null, source: "saved-project-result" }
  ]);

  const background = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "background.js"), "utf8");
  const metadataHelper = background.slice(background.indexOf("function taskResultMetadata("), background.indexOf("async function persistAndBroadcast("));
  assert.equal(metadataHelper.includes("function taskResultMetadata("), true, "persisted result broadcasts need a dedicated safe metadata projection");
  assert.equal(/\.base64|\.text\b/.test(metadataHelper), false, "the metadata projection must never read image bytes or result text");
  assert.equal((background.match(/resultMetadata: taskResultMetadata\(/g) || []).length, 2, "persisted and duplicate result broadcasts must attach stored project metadata");
  const textResultWriter = background.slice(background.indexOf("function appendTextResult("), background.indexOf("async function applyTaskMessage("));
  assert.equal(/runId/.test(textResultWriter) && /deliveryId/.test(textResultWriter), true, "saved text results must be correlated to the same run and delivery");
});

test("task query service returns explicit scopes and removes its message and resume listeners on close", async () => {
  assert.ok(fs.existsSync(servicePath), "task query service module must exist");
  const { createTaskQueryService } = await import(pathToFileURL(servicePath));
  const projects = [
    project("project-a", [{ id: "task-1", name: "同名", status: "completed", lastRunId: "run-a" }]),
    project("project-b", [{ id: "task-1", name: "同名", status: "failed", lastRunId: "run-b" }])
  ];
  const calls = [];
  let activeProjectReads = 0;
  let maxConcurrentProjectReads = 0;
  const bridge = {
    async listProjects() { return projects.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })); },
    async queryProject(id) {
      calls.push(id);
      activeProjectReads += 1;
      maxConcurrentProjectReads = Math.max(maxConcurrentProjectReads, activeProjectReads);
      await Promise.resolve();
      activeProjectReads -= 1;
      return projects.find((entry) => entry.id === id);
    }
  };
  let messageListener;
  const runtime = {
    onMessage: {
      addListener(listener) { messageListener = listener; },
      removeListener(listener) { if (messageListener === listener) messageListener = null; }
    }
  };
  const listeners = new Map();
  const resumeTarget = {
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener(type, listener) { if (listeners.get(type) === listener) listeners.delete(type); }
  };
  const sendMessage = async (message) => message.type === "GET_QUEUE_SNAPSHOT"
    ? { accepted: true, snapshot: { waiting: [], running: [], failed: [], retrying: [], completedCount: 1, failedCount: 1, sequence: 4, fleet: {} } }
    : { accepted: true, sequence: 4, sequencePersisted: true, batches: [{ batch: { batchId: "batch-a", projectId: "project-a", taskIds: ["task-1"], updatedAt: 10, status: "running" }, progress: { completed: 1, failed: 0, total: 1, status: "running" } }] };
  const service = createTaskQueryService({ bridge, runtime, resumeTargets: [resumeTarget], sendMessage });

  const all = await service.query({ scope: "all-projects" });
  assert.equal(all.actualScope.scope, "all-projects");
  assert.deepEqual(all.tasks.map(({ projectId }) => projectId), ["project-a", "project-b"]);
  assert.deepEqual(all.batches[0].progress, { completed: 1, failed: 0, total: 1, currentTaskId: null, status: "running" }, "initial batch progress must retain the separate progress payload");
  assert.equal(maxConcurrentProjectReads, 1, "all-projects reads must not retain every full graph at once");
  assert.equal(all.operations.pauseAll.scope, "all-projects");
  assert.equal(all.operations.stopBatch.enabled, false);
  assert.match(all.operations.stopBatch.reason, /状态/);
  const incompleteService = createTaskQueryService({
    bridge: { listProjects: async () => [{ id: "project-a" }, { id: "project-b" }], queryProject: async (id) => id === "project-a" ? projects[0] : null },
    runtime,
    sendMessage
  });
  await assert.rejects(incompleteService.query({ scope: "all-projects" }), /画布|项目|完整/);
  incompleteService.close();
  const incompleteListService = createTaskQueryService({
    bridge: { listProjects: async () => [{ id: "project-a" }, null], queryProject: async () => projects[0] },
    runtime,
    sendMessage
  });
  await assert.rejects(incompleteListService.query({ scope: "all-projects" }), /画布|项目|完整/);
  incompleteListService.close();
  const batch = await service.query({ scope: "batch", projectId: "project-a", batchId: "batch-a" });
  assert.deepEqual(batch.actualScope, { scope: "batch", projectId: "project-a", batchId: "batch-a" });
  assert.deepEqual(batch.tasks.map(({ taskId }) => taskId), ["task-1"]);

  const updates = [];
  const subscription = service.subscribe({ scope: "current-project", projectId: "project-b" }, (value) => updates.push(value));
  await subscription.ready;
  assert.ok(messageListener);
  assert.ok(listeners.has("focus"));
  const projectReadsBeforeQueueEvent = calls.filter((id) => id === "project-b").length;
  messageListener({
    type: "QUEUE_CHANGED", sequence: 5, sequencePersisted: true,
    snapshot: { waiting: [taskKey("project-b", "task-1")], running: [], failed: [], retrying: [], sequence: 5, sequencePersisted: true, fleet: {} }
  });
  assert.equal(calls.filter((id) => id === "project-b").length, projectReadsBeforeQueueEvent, "a contiguous queue snapshot must update without rereading project graphs");
  assert.equal(updates.at(-1).sequence, 5);
  assert.equal(updates.at(-1).tasks[0].queueState, "waiting");
  const projectReadsBeforeBatchEvent = calls.filter((id) => id === "project-b").length;
  messageListener({
    type: "SEQUENTIAL_BATCH_CHANGED", sequence: 6, sequencePersisted: true,
    batch: { batchId: "batch-b", projectId: "project-b", taskIds: ["task-1"], status: "running", updatedAt: 50 },
    progress: { completed: 1, failed: 0, total: 1, status: "running" }
  });
  assert.equal(calls.filter((id) => id === "project-b").length, projectReadsBeforeBatchEvent, "a contiguous batch update must merge without rereading project graphs");
  assert.ok(updates.at(-1).batches.some((entry) => entry.batchId === "batch-b"));
  assert.deepEqual(updates.at(-1).batches.find((entry) => entry.batchId === "batch-b").progress, {
    completed: 1, failed: 0, total: 1, currentTaskId: null, status: "running"
  }, "batch events must merge the accompanying progress payload");
  assert.ok(updates.at(-1).tasks[0].batchIds.includes("batch-b"));
  const projectReadsBeforeOtherScopeEvent = calls.filter((id) => id === "project-b").length;
  messageListener({ type: "TASK_STATUS", projectId: "project-a", taskId: "task-1", status: "generating", persisted: true, sequence: 7, sequencePersisted: true });
  assert.equal(calls.filter((id) => id === "project-b").length, projectReadsBeforeOtherScopeEvent, "another project's status event must not reload a current-project view");
  messageListener({ type: "TASK_STATUS", projectId: "project-b", taskId: "task-1", status: "failed", persisted: true, sequence: 8, sequencePersisted: true });
  assert.equal(calls.filter((id) => id === "project-b").length, projectReadsBeforeOtherScopeEvent, "the next in-scope event must remain contiguous after an ignored project event");
  assert.equal(updates.at(-1).sequence, 8);
  const projectReadsBeforeNewTask = calls.filter((id) => id === "project-b").length;
  messageListener({ type: "TASK_STATUS", projectId: "project-b", taskId: "new-task", status: "queued", persisted: true, sequence: 9, sequencePersisted: true });
  assert.ok(calls.filter((id) => id === "project-b").length > projectReadsBeforeNewTask, "an in-scope task missing from the projection must reload");
  await new Promise((resolve) => setImmediate(resolve));
  const projectReadsBeforeGap = calls.filter((id) => id === "project-b").length;
  messageListener({
    type: "QUEUE_CHANGED", sequence: 9, sequencePersisted: true,
    snapshot: { waiting: [], running: [], failed: [], retrying: [], sequence: 9, sequencePersisted: true, fleet: {} }
  });
  assert.ok(calls.filter((id) => id === "project-b").length > projectReadsBeforeGap, "a sequence gap must reload the scoped snapshot");
  subscription.unsubscribe();
  assert.equal(messageListener, null);
  assert.equal(listeners.size, 0);
  assert.equal(updates.at(-1).actualScope.projectId, "project-b");
});

test("background task and queue broadcasts carry a persisted monotonic sequence", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "background.js"), "utf8");
  const hasSequence = (signature, length) => {
    const start = source.indexOf(signature);
    return start >= 0 && /sequence/i.test(source.slice(start, start + length));
  };
  assert.ok(hasSequence("async function broadcast(message)", 1200), "broadcast must attach a persisted sequence to committed task and queue events");
  assert.ok(hasSequence("function queueSnapshotForDeck()", 1500), "queue snapshots must expose the last committed sequence");
  assert.ok(hasSequence("function createQueueSnapshot(", 900), "scheduler snapshots must persist the event sequence");
  assert.ok(hasSequence("function restoreQueueSnapshot(", 2800), "scheduler restore must retain the event sequence");
});

test("task query merges workbench batches and items and filters a newly persisted batch scope", async () => {
  const { createTaskQueryService } = await import(pathToFileURL(servicePath));
  const projects = [project("project-a", [
    { id: "task-1", name: "普通任务", status: "idle" },
    { id: "task-2", name: "批次任务", status: "idle" }
  ])];
  const batch = {
    batchId: "workbench-batch-1", projectId: "project-a", taskIds: ["task-2"],
    status: "prepared", createdAt: 10, updatedAt: 20
  };
  const items = [
    { itemId: "item-1", taskId: "task-2", ordinal: 1, status: "prepared", runState: null }
  ];
  const itemReads = [];
  const workbenchDbReader = {
    async listBatches() { return [batch]; },
    async listBatchItems(batchId) { itemReads.push(batchId); return items; }
  };
  const sendMessage = async (message) => message.type === "GET_QUEUE_SNAPSHOT"
    ? { accepted: true, snapshot: { waiting: [], running: [], failed: [], retrying: [], sequence: 3, sequencePersisted: true, fleet: {} } }
    : { accepted: true, sequence: 3, sequencePersisted: true, batches: [] };
  const service = createTaskQueryService({
    bridge: {
      listProjects: async () => projects.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
      queryProject: async (id) => projects.find((entry) => entry.id === id)
    },
    sendMessage,
    workbenchDbReader
  });

  const projectSnapshot = await service.query({ scope: "current-project", projectId: "project-a" });
  assert.deepEqual(projectSnapshot.batches.map(({ batchId }) => batchId), ["workbench-batch-1"]);
  assert.deepEqual(projectSnapshot.batches[0].items, items);
  assert.equal(projectSnapshot.tasks.find(({ taskId }) => taskId === "task-2").batchIds.includes("workbench-batch-1"), true);

  const batchSnapshot = await service.query({ scope: "batch", projectId: "project-a", batchId: "workbench-batch-1" });
  assert.deepEqual(batchSnapshot.actualScope, { scope: "batch", projectId: "project-a", batchId: "workbench-batch-1" });
  assert.deepEqual(batchSnapshot.tasks.map(({ taskId }) => taskId), ["task-2"]);
  assert.deepEqual(itemReads, ["workbench-batch-1", "workbench-batch-1"]);
  service.close();
});

test("pure task events stay incremental while local batch events refresh persisted batches", async () => {
  const { createTaskQueryService } = await import(pathToFileURL(servicePath));
  const projects = [project("project-a", [{ id: "task-1", name: "批次任务", status: "idle" }])];
  const batch = {
    batchId: "workbench-batch-1", projectId: "project-a", taskIds: ["task-1"],
    status: "prepared", createdAt: 10, updatedAt: 20
  };
  let batchReads = 0;
  let sequence = 4;
  let queueSnapshot = { waiting: [], running: [], failed: [], retrying: [], sequence, sequencePersisted: true, fleet: {} };
  const workbenchDbReader = {
    async listBatches() { batchReads += 1; return [batch]; },
    async listBatchItems() { return [{ itemId: "item-1", taskId: "task-1", ordinal: 1, status: "prepared", runState: null }]; }
  };
  const runtimeListeners = new Set();
  const service = createTaskQueryService({
    bridge: {
      listProjects: async () => projects.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
      queryProject: async (id) => projects.find((entry) => entry.id === id)
    },
    sendMessage: async (message) => message.type === "GET_QUEUE_SNAPSHOT"
      ? { accepted: true, snapshot: queueSnapshot }
      : { accepted: true, sequence, sequencePersisted: true, batches: [] },
    runtime: {
      onMessage: {
        addListener(listener) { runtimeListeners.add(listener); },
        removeListener(listener) { runtimeListeners.delete(listener); }
      }
    },
    workbenchDbReader
  });
  const updates = [];
  const subscription = service.subscribe({ scope: "current-project", projectId: "project-a" }, (value) => updates.push(value));
  await subscription.ready;
  const readsBeforeEvent = batchReads;

  sequence = 5;
  queueSnapshot = { waiting: [], running: [taskKey("project-a", "task-1")], failed: [], retrying: [], sequence, sequencePersisted: true, fleet: {} };
  for (const listener of runtimeListeners) listener({
    type: "TASK_STATUS", projectId: "project-a", taskId: "task-1", status: "sending",
    persisted: true, sequence, sequencePersisted: true
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(batchReads, readsBeforeEvent, "a pure task status event must not re-read every workbench batch");
  assert.equal(updates.at(-1).tasks[0].displayStatus, "running", "task state remains incrementally derived from the saved event");

  batch.status = "running";
  batch.updatedAt = 30;
  sequence = 6;
  queueSnapshot = { ...queueSnapshot, sequence };
  for (const listener of runtimeListeners) listener({
    type: "SEQUENTIAL_BATCH_CHANGED", sequence, sequencePersisted: true,
    batch: { batchId: batch.batchId, projectId: batch.projectId, taskIds: batch.taskIds, status: "running", updatedAt: 30 },
    progress: { completed: 0, failed: 0, total: 1, status: "running" }
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(batchReads > readsBeforeEvent, "a changed batch must re-read its persisted batch snapshot");
  assert.equal(updates.at(-1).batches[0].status, "running");
  assert.equal(updates.at(-1).tasks[0].displayStatus, "running", "task state remains derived from the saved graph and queue snapshot");
  subscription.unsubscribe();
  service.close();
});

test("task cancellation is limited to an in-scope active task and waits for persisted status", async () => {
  const { createTaskQueryService } = await import(pathToFileURL(servicePath));
  const projects = [
    project("project-a", [
      { id: "queued-task", name: "等待任务", status: "queued" },
      { id: "running-task", name: "运行任务", status: "generating" },
      { id: "failed-task", name: "失败任务", status: "failed", statusDetail: "network_error" }
    ]),
    project("project-b", [{ id: "queued-task", name: "同 ID 任务", status: "queued" }])
  ];
  let queueSnapshot = {
    waiting: [taskKey("project-a", "queued-task"), taskKey("project-b", "queued-task")],
    running: [taskKey("project-a", "running-task")], failed: [taskKey("project-a", "failed-task")], retrying: [],
    failedReasons: [{ key: taskKey("project-a", "failed-task"), reason: "network_error" }],
    sequence: 4, sequencePersisted: true, fleet: {}
  };
  const actionMessages = [];
  const service = createTaskQueryService({
    bridge: {
      listProjects: async () => projects.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
      queryProject: async (id) => projects.find((entry) => entry.id === id)
    },
    sendMessage: async (message) => {
      if (message.type === "GET_QUEUE_SNAPSHOT") return { accepted: true, snapshot: queueSnapshot };
      if (message.type === "GET_SEQUENTIAL_BATCH") return { accepted: true, sequence: queueSnapshot.sequence, sequencePersisted: true, batches: [] };
      actionMessages.push(message);
      return { accepted: true, cancelled: true };
    }
  });
  const updates = [];
  const subscription = service.subscribe({ scope: "current-project", projectId: "project-a" }, (value) => updates.push(value));
  await subscription.ready;
  const otherScopeSubscription = service.subscribe({ scope: "all-projects" }, () => {});
  await otherScopeSubscription.ready;
  await assert.rejects(() => service.cancelTask({
    scope: { scope: "current-project", projectId: "project-a" }, projectId: "project-a", taskId: "queued-task"
  }), /范围/);
  otherScopeSubscription.unsubscribe();

  const result = await service.cancelTask({
    scope: { scope: "current-project", projectId: "project-a" },
    projectId: "project-a",
    taskId: "queued-task"
  });
  assert.deepEqual(actionMessages, [{ type: "CANCEL_TASK", projectId: "project-a", taskId: "queued-task" }]);
  assert.equal(result.status, "cancel-requested", "a scheduler acknowledgement is a request receipt, not persisted cancellation state");
  assert.equal(result.confirmedCancelled, false, "a request receipt without a persisted status is not a confirmed cancellation");
  assert.equal(updates.at(-1).tasks.find(({ taskId }) => taskId === "queued-task").displayStatus, "waiting", "the task projection must not be changed optimistically");
  const runningResult = await service.cancelTask({
    scope: { scope: "current-project", projectId: "project-a" },
    projectId: "project-a",
    taskId: "running-task"
  });
  assert.equal(runningResult.status, "cancel-requested", "a currently running task should also be cancellable");
  await assert.rejects(() => service.cancelTask({
    scope: { scope: "current-project", projectId: "project-a" }, projectId: "project-b", taskId: "queued-task"
  }), /范围|任务/);
  await assert.rejects(() => service.cancelTask({
    scope: { scope: "current-project", projectId: "project-a" }, projectId: "project-a", taskId: "failed-task"
  }), /状态|取消/);
  assert.deepEqual(actionMessages, [
    { type: "CANCEL_TASK", projectId: "project-a", taskId: "queued-task" },
    { type: "CANCEL_TASK", projectId: "project-a", taskId: "running-task" }
  ], "only the visible queued/running tasks may reach CANCEL_TASK");

  projects[0].graph.nodes.find((node) => node.id === "queued-task").status = "cancelled";
  projects[0].graph.nodes.find((node) => node.id === "running-task").status = "cancelled";
  queueSnapshot = { ...queueSnapshot, waiting: [taskKey("project-b", "queued-task")], running: [], sequence: 5 };
  await subscription.refresh();
  assert.equal(updates.at(-1).tasks.find(({ taskId }) => taskId === "queued-task").rawStatus, "cancelled", "only a refreshed persisted task status confirms cancellation");
  assert.equal(updates.at(-1).tasks.find(({ taskId }) => taskId === "running-task").rawStatus, "cancelled");
  subscription.unsubscribe();
  service.close();
});

test("task retry submits one stable key only for a persisted failed task", async () => {
  const { createTaskQueryService } = await import(pathToFileURL(servicePath));
  const projects = [project("project-a", [
    { id: "failed-task", name: "失败任务", status: "failed", statusDetail: "network_error" },
    { id: "recovery-task", name: "结果待恢复", status: "failed", statusDetail: "network_error" },
    { id: "submitting-task", name: "提交状态待核实", status: "submitting" }
  ])];
  let queueSnapshot = {
    waiting: [], running: [], failed: [taskKey("project-a", "failed-task"), taskKey("project-a", "recovery-task")], retrying: [],
    failedReasons: [
      { key: taskKey("project-a", "failed-task"), reason: "network_error" },
      { key: taskKey("project-a", "recovery-task"), reason: "result_delivery_pending" }
    ],
    sequence: 8, sequencePersisted: true, fleet: {}
  };
  const retryMessages = [];
  const service = createTaskQueryService({
    bridge: {
      listProjects: async () => projects.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
      queryProject: async (id) => projects.find((entry) => entry.id === id)
    },
    sendMessage: async (message) => {
      if (message.type === "GET_QUEUE_SNAPSHOT") return { accepted: true, snapshot: queueSnapshot };
      if (message.type === "GET_SEQUENTIAL_BATCH") return { accepted: true, sequence: 8, sequencePersisted: true, batches: [] };
      retryMessages.push(message);
      return { accepted: true, retried: 1, resultRecovery: null };
    }
  });
  const subscription = service.subscribe({ scope: "current-project", projectId: "project-a" }, () => {});
  await subscription.ready;

  const result = await service.retryTask({
    scope: { scope: "current-project", projectId: "project-a" },
    projectId: "project-a",
    taskId: "failed-task"
  });
  assert.deepEqual(retryMessages, [{ type: "RETRY_TASKS", taskKeys: [taskKey("project-a", "failed-task")] }]);
  assert.equal(result.status, "retry-queued", "an accepted retry only means a new attempt entered the queue");
  await assert.rejects(() => service.retryTask({
    scope: { scope: "current-project", projectId: "project-a" }, projectId: "project-a", taskId: "recovery-task"
  }), /恢复|状态|重试/);
  await assert.rejects(() => service.retryTask({
    scope: { scope: "current-project", projectId: "project-a" }, projectId: "project-a", taskId: "submitting-task"
  }), /状态|重试/);
  await assert.rejects(() => service.retryTask({
    scope: { scope: "current-project", projectId: "project-a" }, projectId: "project-a", taskId: "missing-task"
  }), /范围|任务/);
  assert.equal(retryMessages.length, 1, "recovery, submitting, and missing tasks must not enter RETRY_TASKS");
  queueSnapshot = { ...queueSnapshot, sequencePersisted: false };
  await subscription.refresh();
  await assert.rejects(() => service.retryTask({
    scope: { scope: "current-project", projectId: "project-a" }, projectId: "project-a", taskId: "failed-task"
  }), /确认|刷新/);
  assert.equal(retryMessages.length, 1, "an unverified query snapshot must not reach RETRY_TASKS");
  subscription.unsubscribe();
  service.close();
});

test("retry response identifies a persisted original result separately from a new attempt", async () => {
  const { createTaskQueryService } = await import(pathToFileURL(servicePath));
  const projects = [project("project-a", [{ id: "task-1", name: "恢复原结果", status: "failed", statusDetail: "network_error", lastRunId: "run-original" }])];
  let queueSnapshot = {
    waiting: [], running: [], failed: [taskKey("project-a", "task-1")], retrying: [],
    failedReasons: [{ key: taskKey("project-a", "task-1"), reason: "network_error" }],
    sequence: 20, sequencePersisted: true, fleet: {}
  };
  const service = createTaskQueryService({
    bridge: {
      listProjects: async () => projects.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
      queryProject: async (id) => projects.find((entry) => entry.id === id)
    },
    sendMessage: async (message) => {
      if (message.type === "GET_QUEUE_SNAPSHOT") return { accepted: true, snapshot: queueSnapshot };
      if (message.type === "GET_SEQUENTIAL_BATCH") return { accepted: true, sequence: queueSnapshot.sequence, sequencePersisted: true, batches: [] };
      if (message.type === "RETRY_TASKS") {
        const graph = projects[0].graph.nodes;
        graph.find((node) => node.id === "task-1").status = "completed";
        graph.push({ id: "result-1", kind: "result", taskId: "task-1", runId: "run-original", deliveryId: "delivery-original", assetId: "asset-1" });
        queueSnapshot = { ...queueSnapshot, failed: [], sequence: 21 };
        return { accepted: true, retried: 0, resultRecovery: { resultOnlyStarted: 1 } };
      }
      return { accepted: false, error: "unsupported" };
    }
  });
  const subscription = service.subscribe({ scope: "current-project", projectId: "project-a" }, () => {});
  await subscription.ready;

  const result = await service.retryTask({
    scope: { scope: "current-project", projectId: "project-a" }, projectId: "project-a", taskId: "task-1"
  });
  assert.equal(result.status, "original-result-recovered");
  assert.equal(result.retried, 0, "a recovered result from the same run must not be reported as a new attempt");
  subscription.unsubscribe();
  service.close();
});
