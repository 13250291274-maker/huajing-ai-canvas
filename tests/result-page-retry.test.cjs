const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const backgroundSource = fs.readFileSync(path.join(root, "renderer", "canvas", "background.js"), "utf8");
const contentSource = fs.readFileSync(path.join(root, "renderer", "canvas", "contentScript.js"), "utf8");
const handlePageTaskMessageSource = backgroundSource.match(
  /async function handlePageTaskMessage\(message, senderTab(?:, rejectionContext)?\) \{[\s\S]*?\n\}/
)?.[0];
const persistAndBroadcastSource = backgroundSource.match(
  /async function persistAndBroadcast\(message(?:, resultContext)?\) \{[\s\S]*?\n\}/
)?.[0];
const taskResultMetadataSource = backgroundSource.match(
  /function taskResultMetadata\(project, message\) \{[\s\S]*?\n\}/
)?.[0];
const retryFunctionsSource = contentSource.slice(
  contentSource.indexOf("  function showDeliveryRetry("),
  contentSource.indexOf("  async function runResultPipeline(")
);
const resultOnlyRecoveryStart = contentSource.indexOf("  async function recoverExistingResultOnly(");
const resultOnlyRecoveryEnd = contentSource.indexOf("  async function submitTask(", resultOnlyRecoveryStart);
const resultOnlyRecoverySource = resultOnlyRecoveryStart >= 0 && resultOnlyRecoveryEnd > resultOnlyRecoveryStart
  ? contentSource.slice(resultOnlyRecoveryStart, resultOnlyRecoveryEnd)
  : "";
const resumeTaskMonitorSource = contentSource.match(/  async function resumeTaskMonitor\(monitor(?:, deliveryId = monitor\.deliveryId)?\) \{[\s\S]*?\n  \}/)?.[0];

assert.ok(handlePageTaskMessageSource, "background must define handlePageTaskMessage");
assert.ok(persistAndBroadcastSource, "background must define persistAndBroadcast");
assert.ok(taskResultMetadataSource, "background must define the safe task result metadata projection");
assert.ok(retryFunctionsSource.includes("async function deliverCapturedResult("), "content script must define delivery retry");
assert.ok(resumeTaskMonitorSource, "content script must define monitor recovery");

function createBackgroundContext({ lastDeliveryId, failureReason = "conversation_unavailable", taskStatus = "failed", resultOnlyRecovery = false } = {}) {
  const taskKey = "project-1:task-1";
  const queue = {
    running: resultOnlyRecovery ? [taskKey] : [],
    waiting: [],
    failed: { [taskKey]: failureReason },
    completed: []
  };
  const project = {
    id: "project-1",
    graph: { nodes: [{ id: "task-1", kind: "task", status: taskStatus, lastRunId: "run-1", lastDeliveryId }] }
  };
  const logs = [];
  const context = {
    queue,
    RESULT_RECOVERY_REASONS: new Set(["image_download_failed", "result_delivery_pending", "result_capture_failed"]),
    classifyTaskError: (reason) => reason === "result_capture_failed" ? "permanent" : "recoverable",
    schedulerReady: Promise.resolve(),
    aspectVariantTasks: new Map(),
    senderMayReportTask: async () => true,
    resolveTaskConversationUrl: (_message, url) => url,
    providerIdForUrl: () => "chatopens",
    createTaskScopeKey: (projectId, taskId) => `${projectId}:${taskId}`,
    tabRegistry: { updateConversation() {} },
    updateScheduler: (work) => work(),
    projectRepository: { loadProject: async () => project },
    pendingScopes: new Map(resultOnlyRecovery ? [[taskKey, {
      projectId: "project-1", taskId: "task-1", runId: "run-1", deliveryId: "delivery-1", resultOnlyRecovery: true
    }]] : []),
    resultDeliveryPolicy: { isCanvasQueuedAck: (response) => response?.canvasQueued === true },
    globalThis: {},
    jsbDiagWrite: (...entry) => logs.push(entry),
    jsbReturnTraceWrite: () => Promise.resolve(),
    persistAndBroadcast: async () => {},
    broadcast: async () => ({ canvasQueued: true }),
    advance: (next) => next,
    complete: (current, key) => ({ ...current, running: current.running.filter((id) => id !== key), completed: [...current.completed, key] }),
    fail: (current, key, reason) => ({ ...current, running: current.running.filter((id) => id !== key), failed: { ...current.failed, [key]: reason } }),
    noteTaskSuccess() {},
    advanceSequentialBatch: async () => null,
    removeActiveScope: async () => {},
    clearTaskTimeoutAlarm() {},
    clearTaskRetryAlarm() {},
    retryStates: new Map()
  };
  vm.runInNewContext(`${taskResultMetadataSource}\n${handlePageTaskMessageSource}`, context, { filename: "background.handlePageTaskMessage.js" });
  return { context, taskKey, project, logs };
}

function installPersistAndBroadcastWithCanvasFailure(context, broadcast) {
  context.Date = { now: () => 3000 };
  context.projectWrites = { run: async (_projectId, work) => work() };
  context.projectRepository.mutateProject = async () => {};
  context.recordDailyStats = async () => {};
  context.broadcast = broadcast;
  runPersistAndBroadcast(context);
}

function runPersistAndBroadcast(context) {
  vm.runInNewContext(`${taskResultMetadataSource}\n${persistAndBroadcastSource}`, context, { filename: "background.persistAndBroadcast.js" });
}

test("accepts an already-generated result after the task was marked conversation_unavailable", async () => {
  const { context, taskKey } = createBackgroundContext();
  const accepted = await context.handlePageTaskMessage({
    type: "TASK_RESULT",
    projectId: "project-1",
    taskId: "task-1",
    runId: "run-1",
    deliveryId: "delivery-1",
    images: [{ base64: "encoded-image", mimeType: "image/png" }],
    responseText: ""
  }, { id: 11, url: "https://www.chatopens.ai/" });

  assert.equal(accepted, true);
  assert.equal(context.queue.failed[taskKey], undefined);
  assert.deepEqual([...context.queue.completed], [taskKey]);
});

test("does not rescue a conversation_unavailable task with a text-only result", async () => {
  const { context } = createBackgroundContext();
  const accepted = await context.handlePageTaskMessage({
    type: "TASK_RESULT",
    projectId: "project-1",
    taskId: "task-1",
    runId: "run-1",
    deliveryId: "delivery-1",
    images: [],
    responseText: ""
  }, { id: 11, url: "https://www.chatopens.ai/" });

  assert.equal(accepted, false);
});

test("clears conversation_unavailable after acknowledging an already-persisted result", async () => {
  const { context, taskKey } = createBackgroundContext({ lastDeliveryId: "delivery-1" });
  const accepted = await context.handlePageTaskMessage({
    type: "TASK_RESULT",
    projectId: "project-1",
    taskId: "task-1",
    runId: "run-1",
    deliveryId: "delivery-1",
    images: [{ base64: "encoded-image", mimeType: "image/png" }],
    responseText: ""
  }, { id: 11, url: "https://www.chatopens.ai/" });

  assert.equal(accepted, true);
  assert.equal(context.queue.failed[taskKey], undefined);
  assert.deepEqual([...context.queue.completed], [taskKey]);
});

test("reports a stale result run with a correlated safe rejection code", async () => {
  const { context, logs } = createBackgroundContext();
  const rejection = {};
  const accepted = await context.handlePageTaskMessage({
    type: "TASK_RESULT", projectId: "project-1", taskId: "task-1", runId: "stale-run", deliveryId: "delivery-1",
    images: [{ base64: "private-image", mimeType: "image/png" }]
  }, { id: 11, url: "https://www.chatopens.ai/" }, rejection);

  assert.equal(accepted, false);
  assert.equal(rejection.code, "STALE_RUN");
  const diagnostic = logs.find(([, label]) => label === "任务结果回传拒绝")?.[2];
  assert.equal(diagnostic.stage, "run-validation");
  assert.equal(diagnostic.reason, "STALE_RUN");
  assert.equal(diagnostic.deliveryId, "delivery-1");
  assert.equal(diagnostic.taskId, "task-1");
  assert.doesNotMatch(JSON.stringify(diagnostic), /private-image|chatopens\.ai|prompt/i);
});

test("reports a missing task with a task-lookup rejection code", async () => {
  const { context, project, logs } = createBackgroundContext();
  project.graph.nodes = [];
  const rejection = {};
  const accepted = await context.handlePageTaskMessage({
    type: "TASK_RESULT", projectId: "project-1", taskId: "task-1", runId: "run-1", deliveryId: "delivery-1",
    images: [{ base64: "private-image", mimeType: "image/png" }]
  }, { id: 11, url: "https://www.chatopens.ai/" }, rejection);

  assert.equal(accepted, false);
  assert.equal(rejection.code, "TASK_MISSING");
  const diagnostic = logs.find(([, label]) => label === "任务结果回传拒绝")?.[2];
  assert.equal(diagnostic.stage, "task-lookup");
  assert.equal(diagnostic.reason, "TASK_MISSING");
  assert.equal(diagnostic.deliveryId, "delivery-1");
});

test("classifies a missing Canvas queue ACK as canvas-ack instead of project-persist", async () => {
  const { context, logs } = createBackgroundContext();
  installPersistAndBroadcastWithCanvasFailure(context, async () => ({ canvasQueued: false }));
  const rejection = {};

  await assert.rejects(context.handlePageTaskMessage({
    type: "TASK_RESULT", projectId: "project-1", taskId: "task-1", runId: "run-1", deliveryId: "delivery-1",
    images: [{ base64: "private-image", mimeType: "image/png" }]
  }, { id: 11, url: "https://www.chatopens.ai/" }, rejection));

  assert.equal(rejection.code, "CANVAS_ACK_MISSING");
  const diagnostic = logs.find(([, label]) => label === "任务结果回传拒绝")?.[2];
  assert.equal(diagnostic.stage, "canvas-ack");
  assert.equal(diagnostic.reason, "CANVAS_ACK_MISSING");
  assert.equal(diagnostic.deliveryId, "delivery-1");
  assert.doesNotMatch(JSON.stringify(logs), /private-image|chatopens\.ai|prompt/i);
});

test("classifies a Canvas broadcast exception as canvas-ack instead of project-persist", async () => {
  const { context, logs } = createBackgroundContext();
  installPersistAndBroadcastWithCanvasFailure(context, async () => {
    const error = new Error("private Canvas transport details");
    error.code = "E_CANVAS_SEND";
    throw error;
  });
  const rejection = {};

  await assert.rejects(context.handlePageTaskMessage({
    type: "TASK_RESULT", projectId: "project-1", taskId: "task-1", runId: "run-1", deliveryId: "delivery-1",
    images: [{ base64: "private-image", mimeType: "image/png" }]
  }, { id: 11, url: "https://www.chatopens.ai/" }, rejection));

  assert.equal(rejection.code, "CANVAS_BROADCAST_FAILED");
  const diagnostic = logs.find(([, label]) => label === "任务结果回传拒绝")?.[2];
  assert.equal(diagnostic.stage, "canvas-ack");
  assert.equal(diagnostic.reason, "CANVAS_BROADCAST_FAILED");
  assert.equal(diagnostic.errorCode, "E_CANVAS_SEND");
  assert.equal(diagnostic.deliveryId, "delivery-1");
  assert.doesNotMatch(JSON.stringify(logs), /private Canvas transport details|private-image|chatopens\.ai|prompt/i);
});

test("result-only recovery keeps submission_unconfirmed until a valid image is persisted", async () => {
  const { context, taskKey } = createBackgroundContext({
    failureReason: "submission_unconfirmed", taskStatus: "manual_action", resultOnlyRecovery: true
  });
  let persistenceCalls = 0;
  context.persistAndBroadcast = async () => { persistenceCalls += 1; };

  const emptyResultAccepted = await context.handlePageTaskMessage({
    type: "TASK_RESULT", projectId: "project-1", taskId: "task-1", runId: "run-1",
    deliveryId: "delivery-1", images: [], responseText: ""
  }, { id: 42, url: "https://chatgpt.com/c/original-conversation" });

  assert.equal(emptyResultAccepted, false);
  assert.equal(context.queue.failed[taskKey], "submission_unconfirmed");
  assert.equal(persistenceCalls, 0);

  const imageResultAccepted = await context.handlePageTaskMessage({
    type: "TASK_RESULT", projectId: "project-1", taskId: "task-1", runId: "run-1",
    deliveryId: "delivery-1", images: [{ base64: "encoded-image", mimeType: "image/png" }], responseText: ""
  }, { id: 42, url: "https://chatgpt.com/c/original-conversation" });

  assert.equal(imageResultAccepted, true);
  assert.equal(context.queue.failed[taskKey], undefined);
  assert.deepEqual([...context.queue.completed], [taskKey]);
  assert.equal(persistenceCalls, 1);
});

test("result-only capture errors end the attempt without replacing the original manual failure", async () => {
  const { context, taskKey } = createBackgroundContext({
    failureReason: "submission_unconfirmed", taskStatus: "manual_action", resultOnlyRecovery: true
  });
  let persistenceCalls = 0;
  let keptSourceState = 0;
  context.persistAndBroadcast = async () => { persistenceCalls += 1; };
  context.removeActiveScopeKeepSourceState = async () => { keptSourceState += 1; };

  const accepted = await context.handlePageTaskMessage({
    type: "TASK_ERROR", projectId: "project-1", taskId: "task-1", runId: "run-1",
    deliveryId: "delivery-1", reason: "result_capture_failed", detail: "no image found"
  }, { id: 42, url: "https://chatgpt.com/c/original-conversation" });

  assert.equal(accepted, true);
  assert.equal(context.queue.failed[taskKey], "submission_unconfirmed");
  assert.deepEqual([...context.queue.running], []);
  assert.equal(context.pendingScopes.has(taskKey), false);
  assert.equal(persistenceCalls, 0);
  assert.equal(keptSourceState, 1);
});

function createResultOnlyRecoveryContext({ latestPrompt = "Create a blue ceramic cup", pageUrl = "https://chatgpt.com/c/original-conversation" } = {}) {
  const order = [];
  const promptTurn = {
    id: "user-1", order: 10, textContent: latestPrompt, innerText: latestPrompt,
    getAttribute(name) { return name === "data-message-id" ? this.id : null; }
  };
  const oldImage = { order: 5, src: "blob:https://chatgpt.com/previous-result", width: 512, naturalWidth: 1024,
    getAttribute(name) { return name === "src" ? this.src : null; } };
  const newImage = { order: 20, src: "blob:https://chatgpt.com/current-result", width: 1254, naturalWidth: 1254,
    getAttribute(name) { return name === "src" ? this.src : null; } };
  const context = {
    location: { href: pageUrl },
    CURRENT_PROVIDER: "chatgpt",
    providerIdForUrl: (url) => String(url || "").includes("chatgpt.com") ? "chatgpt" : undefined,
    expectedAiConversationMatches: (actual, expected) => actual === expected,
    assertExpectedConversation(expected) {
      if (expected !== pageUrl) throw new Error("conversation mismatch");
      return true;
    },
    normalizeTurnText: (text) => String(text || "").replace(/\\s+/g, " ").trim(),
    userTurns: () => [promptTurn],
    assistantTurns: () => [],
    turnIdentity: (turn) => turn.id,
    comesAfter: (node, boundary) => node.order > boundary.order,
    generatedImageCandidate: (image) => image.width >= 128 && image.naturalWidth >= 128,
    imageElementSources: (image) => [image.src],
    document: { querySelectorAll: (selector) => selector === "img" ? [oldImage, newImage] : [] },
    deliveryPolicy: { sourceKey: (url) => url },
    report: async (message) => { order.push(message.type); return { accepted: true }; },
    waitForCompletion: async (...args) => {
      order.push("waitForCompletion");
      context.waitArguments = args;
      args[5].captureTiming.settledAtMs = 100;
      args[5].captureTiming.stableAtMs = 125;
      args[5].captureTiming.settledToStableMs = 25;
      return { images: ["blob:https://chatgpt.com/current-result"], imageGroups: [["blob:https://chatgpt.com/current-result"]], responseText: "" };
    },
    AdapterError: class AdapterError extends Error { constructor(reason, message) { super(message); this.reason = reason; } },
    jsbDiagWrite() {}
  };
  context.globalThis = context;
  return { context, order, promptTurn, oldImage, newImage };
}

test("result-only recovery validates the latest exact prompt, registers a monitor first, and bounds its initial wait", async () => {
  assert.ok(resultOnlyRecoverySource, "content script must define the result-only recovery reader");
  assert.match(contentSource, /RECOVER_EXISTING_RESULT_ONLY_V1/);
  assert.match(contentSource, /if \(raw\.type === "RECOVER_EXISTING_RESULT_ONLY_V1"\)/);
  assert.doesNotMatch(resultOnlyRecoverySource, /submitTask|findComposer|setComposerText|sendComposer/);
  const { context, order } = createResultOnlyRecoveryContext();
  vm.runInNewContext(`${resultOnlyRecoverySource}\nglobalThis.recover = recoverExistingResultOnly`, context);

  const result = await context.recover({
    projectId: "project-1", taskId: "task-1", providerId: "chatgpt",
    expectedConversationUrl: "https://chatgpt.com/c/original-conversation",
    prompt: "Create a blue ceramic cup", runId: "run-1", deliveryId: "delivery-1"
  });

  assert.deepEqual(order, ["TASK_MONITOR_STARTED", "waitForCompletion"]);
  assert.equal(context.waitArguments[3], 30000);
  assert.equal(context.waitArguments[4], true);
  assert.equal(context.waitArguments[5].submittedUserId, "user-1");
  assert.equal(context.waitArguments[5].prompt, "Create a blue ceramic cup");
  assert.deepEqual(JSON.parse(JSON.stringify([...context.waitArguments[1]])), ["blob:https://chatgpt.com/previous-result"]);
  assert.equal(result.rawResult.images[0], "blob:https://chatgpt.com/current-result");
  assert.equal(result.imageResultExpected, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.captureTiming)), { settledAtMs: 100, stableAtMs: 125, settledToStableMs: 25 });
});

test("result-only recovery rejects a different conversation or a non-exact latest user prompt", async () => {
  assert.ok(resultOnlyRecoverySource, "content script must define the result-only recovery reader");
  for (const options of [
    { pageUrl: "https://chatgpt.com/c/other-conversation" },
    { latestPrompt: "Create a blue ceramic cup, then continue" }
  ]) {
    const { context, order } = createResultOnlyRecoveryContext(options);
    vm.runInNewContext(`${resultOnlyRecoverySource}\nglobalThis.recover = recoverExistingResultOnly`, context);
    await assert.rejects(context.recover({
      projectId: "project-1", taskId: "task-1", providerId: "chatgpt",
      expectedConversationUrl: "https://chatgpt.com/c/original-conversation",
      prompt: "Create a blue ceramic cup", runId: "run-1", deliveryId: "delivery-1"
    }));
    assert.deepEqual(order, [], "invalid recovery input is rejected before monitor registration or result reading");
  }
});

test("resumed monitors return newly captured timing with their task and delivery IDs", async () => {
  const context = {
    assertExpectedConversation() {},
    location: { href: "https://chatgpt.com/c/original-conversation" },
    deliveryPolicy: { sameConversation: () => true },
    resultBoundary: () => false,
    waitForCompletion: async (...args) => {
      context.waitArguments = args;
      args[5].captureTiming.settledAtMs = 500;
      args[5].captureTiming.stableAtMs = 700;
      args[5].captureTiming.settledToStableMs = 200;
      return { images: ["blob:recovered"], imageGroups: [["blob:recovered"]], responseText: "" };
    },
    AdapterError: class AdapterError extends Error { constructor(reason, message) { super(message); this.reason = reason; } }
  };
  vm.runInNewContext(`${resumeTaskMonitorSource}\nglobalThis.resume = resumeTaskMonitor`, context);

  const result = await context.resume({
    projectId: "project-1", taskId: "task-1", runId: "run-1",
    expectedConversationUrl: "https://chatgpt.com/c/original-conversation",
    previousAssistantTurnCount: 1, requiresImageResult: true,
    resultContext: { prompt: "private prompt" }, baselineGeneratedImageUrls: []
  }, "recovery-delivery-1");

  assert.equal(context.waitArguments[5].taskId, "task-1");
  assert.equal(context.waitArguments[5].runId, "run-1");
  assert.equal(context.waitArguments[5].deliveryId, "recovery-delivery-1");
  assert.deepEqual(JSON.parse(JSON.stringify(result.captureTiming)), { settledAtMs: 500, stableAtMs: 700, settledToStableMs: 200 });
});

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.handlers = {};
    this.style = {};
    this.isConnected = false;
    this.disabled = false;
    this.textContent = "";
  }
  setAttribute() {}
  append(...children) { this.children.push(...children); }
  addEventListener(type, handler) { this.handlers[type] = handler; }
  remove() { this.isConnected = false; }
  click() { if (!this.disabled) this.handlers.click?.(); }
}

test("shows a disabled in-progress retry state and restores the retry button after rejection reporting", async () => {
  let resolveTaskError;
  let resolveRetry;
  let resultReports = 0;
  const timers = [];
  const document = {
    createElement: (tagName) => new FakeElement(tagName),
    body: { append(element) { element.isConnected = true; } }
  };
  const context = {
    document,
    activeDeliveries: new Map(),
    serializeTaskResult: async () => ({ images: [] }),
    jsbDiagWrite() {},
    setTimeout(callback, delay) {
      const timer = { callback, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout(timer) { if (timer) timer.cleared = true; },
    report(message) {
      if (message.type === "TASK_RESULT") {
        resultReports += 1;
        if (resultReports === 1) return Promise.reject(new Error("no acknowledgement"));
        return new Promise((resolve) => { resolveRetry = resolve; });
      }
      return new Promise((resolve) => { resolveTaskError = resolve; });
    }
  };
  vm.runInNewContext(retryFunctionsSource, context, { filename: "contentScript.result-retry.js" });
  const state = {
    message: { projectId: "project-1", taskId: "task-1", deliveryId: "delivery-1" },
    payload: { type: "TASK_RESULT", projectId: "project-1", taskId: "task-1", deliveryId: "delivery-1", images: [] },
    conversationUrl: "https://www.chatopens.ai/"
  };

  const firstAttempt = context.deliverCapturedResult("project-1:task-1", state);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.button.disabled, true);
  state.button.click();
  assert.equal(resultReports, 1, "the visible button cannot launch a second overlapping delivery");

  resolveTaskError({ accepted: true });
  await firstAttempt;
  assert.equal(state.button.disabled, false);
  assert.equal(timers.length, 1);

  state.button.click();
  assert.equal(timers[0].cleared, true, "a manual retry cancels the scheduled retry");
  await Promise.resolve();
  await Promise.resolve();
  assert.match(state.label.textContent, /正在回传/);
  assert.equal(state.button.disabled, true);
  resolveRetry({ accepted: true, persisted: true, deliveryId: "delivery-1" });
  await new Promise((resolve) => setImmediate(resolve));
});

test("automatically retries a failed result delivery without serializing or generating the image again", async () => {
  const timers = [];
  const resultReports = [];
  let serializeCount = 0;
  const document = {
    createElement: (tagName) => new FakeElement(tagName),
    body: { append(element) { element.isConnected = true; } }
  };
  const context = {
    document,
    activeDeliveries: new Map(),
    serializeTaskResult: async () => {
      serializeCount += 1;
      return { images: [{ base64: "existing-result", mimeType: "image/png" }] };
    },
    jsbDiagWrite() {},
    setTimeout(callback, delay) {
      const timer = { callback, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout(timer) { if (timer) timer.cleared = true; },
    report(message) {
      if (message.type === "TASK_RESULT") {
        resultReports.push(message);
        return resultReports.length === 1
          ? Promise.reject(new Error("network unavailable"))
          : Promise.resolve({ accepted: true, persisted: true, deliveryId: message.deliveryId });
      }
      return Promise.resolve({ accepted: true });
    }
  };
  vm.runInNewContext(retryFunctionsSource, context, { filename: "contentScript.result-retry.js" });
  const state = {
    message: { projectId: "project-1", taskId: "task-1", deliveryId: "delivery-1" },
    result: { rawResult: { images: ["https://image.invalid/result.png"] }, imageResultExpected: true },
    conversationUrl: "https://www.chatopens.ai/"
  };

  await context.deliverCapturedResult("project-1:task-1", state);

  assert.equal(timers.length, 1, "a later retry is scheduled after the transport failure is reported");
  assert.ok(timers[0].delay > 0);
  assert.equal(resultReports.length, 1);
  assert.equal(serializeCount, 1);

  await timers[0].callback();

  assert.equal(resultReports.length, 2);
  assert.equal(resultReports[1].deliveryId, resultReports[0].deliveryId);
  assert.equal(serializeCount, 1, "the retry reuses the already captured image payload");
  assert.equal(state.panel.isConnected, false);
});

test("automatically retries reading a captured result after a temporary network failure", async () => {
  const timers = [];
  const resultReports = [];
  let serializeCount = 0;
  const document = {
    createElement: (tagName) => new FakeElement(tagName),
    body: { append(element) { element.isConnected = true; } }
  };
  const context = {
    document,
    activeDeliveries: new Map(),
    serializeTaskResult: async () => {
      serializeCount += 1;
      if (serializeCount === 1) throw new Error("temporary network error");
      return { images: [{ base64: "captured-image", mimeType: "image/png" }] };
    },
    jsbDiagWrite() {},
    setTimeout(callback, delay) {
      const timer = { callback, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout(timer) { if (timer) timer.cleared = true; },
    report(message) {
      if (message.type === "TASK_RESULT") resultReports.push(message);
      return Promise.resolve({ accepted: true, persisted: true, deliveryId: message.deliveryId });
    }
  };
  vm.runInNewContext(retryFunctionsSource, context, { filename: "contentScript.result-retry.js" });
  const state = {
    message: { projectId: "project-1", taskId: "task-1", deliveryId: "delivery-1" },
    result: { rawResult: { images: ["https://image.invalid/result.png"] }, imageResultExpected: true },
    cache: new Map(),
    conversationUrl: "https://www.chatopens.ai/"
  };

  await context.deliverCapturedResult("project-1:task-1", state);
  assert.equal(resultReports.length, 0, "an unreadable image is never reported as a successful result");
  assert.equal(timers.length, 1);

  await timers[0].callback();

  assert.equal(serializeCount, 2, "the retry rereads the existing page result without regenerating it");
  assert.equal(resultReports.length, 1);
  assert.equal(resultReports[0].deliveryId, "delivery-1");
  assert.equal(resultReports[0].images[0].base64, "captured-image");
  assert.equal(state.panel.isConnected, false);
});

test("limits automatic retries and leaves the manual retry available", async () => {
  const timers = [];
  let resultReports = 0;
  const document = {
    createElement: (tagName) => new FakeElement(tagName),
    body: { append(element) { element.isConnected = true; } }
  };
  const context = {
    document,
    activeDeliveries: new Map(),
    serializeTaskResult: async () => ({ images: [] }),
    jsbDiagWrite() {},
    setTimeout(callback, delay) {
      const timer = { callback, delay, cleared: false, fired: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout(timer) { if (timer) timer.cleared = true; },
    report(message) {
      if (message.type === "TASK_RESULT") {
        resultReports += 1;
        return Promise.reject(new Error("network unavailable"));
      }
      return Promise.resolve({ accepted: true });
    }
  };
  vm.runInNewContext(retryFunctionsSource, context, { filename: "contentScript.result-retry.js" });
  const state = {
    message: { projectId: "project-1", taskId: "task-1", deliveryId: "delivery-1" },
    payload: { type: "TASK_RESULT", projectId: "project-1", taskId: "task-1", deliveryId: "delivery-1", images: [] },
    conversationUrl: "https://www.chatopens.ai/"
  };

  await context.deliverCapturedResult("project-1:task-1", state);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const timer = timers.find((item) => !item.cleared && !item.fired);
    assert.ok(timer, `automatic retry ${attempt + 1} is scheduled`);
    timer.fired = true;
    await timer.callback();
  }

  assert.equal(resultReports, 4, "one initial attempt plus three bounded automatic retries");
  assert.equal(timers.length, 3);
  assert.equal(timers.some((item) => !item.cleared && !item.fired), false);
  assert.equal(state.button.disabled, false, "manual retry remains available after the automatic limit");
});

test("carries capture timing through serialization and reports settled-to-ACK duration", async () => {
  let now = 1000;
  const logs = [];
  const context = {
    Date: { now: () => now },
    document: { createElement: (tagName) => new FakeElement(tagName), body: { append(element) { element.isConnected = true; } } },
    activeDeliveries: new Map(),
    serializeTaskResult: async () => { now += 20; return { images: [{ base64: "captured", mimeType: "image/png" }] }; },
    report: async (message) => { now += 30; return { accepted: true, persisted: true, deliveryId: message.deliveryId }; },
    jsbDiagWrite: (...entry) => logs.push(entry),
    setTimeout() { return 1; },
    clearTimeout() {}
  };
  vm.runInNewContext(retryFunctionsSource, context, { filename: "contentScript.result-retry.js" });
  const state = {
    message: { projectId: "project-1", taskId: "task-1", runId: "run-1", deliveryId: "delivery-1" },
    result: {
      rawResult: { images: ["blob:captured"] }, imageResultExpected: true,
      captureTiming: { settledAtMs: 900 }
    },
    conversationUrl: "https://www.chatopens.ai/"
  };

  await context.deliverCapturedResult("project-1:task-1", state);

  assert.equal(state.result.captureTiming.settledToSerializationMs, 120);
  assert.equal(state.result.captureTiming.settledToBackgroundAckMs, 150);
  const timingLog = logs.find(([, message]) => message === "结果回传耗时")?.[2];
  assert.equal(timingLog?.taskId, "task-1");
  assert.equal(timingLog?.runId, "run-1");
  assert.equal(timingLog?.deliveryId, "delivery-1");
  assert.equal(timingLog?.settledToSerializationMs, 120);
  assert.equal(timingLog?.settledToBackgroundAckMs, 150);
});

test("records result project-persistence and Canvas queue-ACK durations with delivery correlation", async () => {
  let now = 2000;
  const logs = [];
  const context = {
    Date: { now: () => now },
    projectWrites: { run: async (_projectId, work) => work() },
    projectRepository: { mutateProject: async () => { now += 13; } },
    recordDailyStats: async () => { now += 2; },
    broadcast: async () => { now += 7; return { canvasQueued: true }; },
    resultDeliveryPolicy: { isCanvasQueuedAck: (response) => response?.canvasQueued === true },
    jsbDiagWrite: (...entry) => logs.push(entry),
    jsbReturnTraceWrite: () => Promise.resolve()
  };
  runPersistAndBroadcast(context);

  await context.persistAndBroadcast({ type: "TASK_RESULT", projectId: "project-1", taskId: "task-1", runId: "run-1", deliveryId: "delivery-1", images: [] });

  const timingLog = logs.find(([, message]) => message === "结果持久化与画布队列确认耗时")?.[2];
  assert.equal(timingLog?.projectId, "project-1");
  assert.equal(timingLog?.taskId, "task-1");
  assert.equal(timingLog?.runId, "run-1");
  assert.equal(timingLog?.deliveryId, "delivery-1");
  assert.equal(timingLog?.projectPersistenceMs, 13);
  assert.equal(timingLog?.canvasAckMs, 7);
  assert.equal(timingLog?.canvasQueued, true);
});

test("logs a safe project-persistence failure stage without its error message", async () => {
  const logs = [];
  const context = {
    Date: { now: () => 3000 },
    projectWrites: { run: async (_projectId, work) => work() },
    projectRepository: { mutateProject: async () => {
      const error = new Error("private database details");
      error.name = "QuotaExceededError";
      error.code = "DB_WRITE_FAILED";
      throw error;
    } },
    recordDailyStats: async () => {},
    broadcast: async () => ({ canvasQueued: true }),
    resultDeliveryPolicy: { isCanvasQueuedAck: (response) => response?.canvasQueued === true },
    jsbDiagWrite: (...entry) => logs.push(entry),
    jsbReturnTraceWrite: () => Promise.resolve()
  };
  runPersistAndBroadcast(context);

  await assert.rejects(context.persistAndBroadcast({
    type: "TASK_RESULT", projectId: "project-1", taskId: "task-1", runId: "run-1", deliveryId: "delivery-1", images: []
  }));

  const diagnostic = logs.find(([, label]) => label === "结果持久化阶段失败")?.[2];
  assert.equal(diagnostic.stage, "project-persist");
  assert.equal(diagnostic.reason, "PROJECT_PERSIST_FAILED");
  assert.equal(diagnostic.projectId, "project-1");
  assert.equal(diagnostic.taskId, "task-1");
  assert.equal(diagnostic.runId, "run-1");
  assert.equal(diagnostic.deliveryId, "delivery-1");
  assert.equal(diagnostic.errorName, "QuotaExceededError");
  assert.equal(diagnostic.errorCode, "DB_WRITE_FAILED");
  assert.equal(typeof diagnostic.durationMs, "number");
  assert.doesNotMatch(JSON.stringify(diagnostic), /private database details/i);
});
