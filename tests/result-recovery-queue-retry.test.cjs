const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const backgroundSource = fs.readFileSync(path.join(root, "renderer", "canvas", "background.js"), "utf8");
const commandDeckSource = fs.readFileSync(path.join(root, "renderer", "canvas", "commandDeck.js"), "utf8");
const platformPatchSource = fs.readFileSync(path.join(root, "renderer", "canvas", "platformPatch.js"), "utf8");
const taskKey = "project-1:task-1";

function sourceBetween(source, start, end) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex);
  assert.notEqual(startIndex, -1, `missing source start: ${start}`);
  assert.notEqual(endIndex, -1, `missing source end: ${end}`);
  return source.slice(startIndex, endIndex);
}

const retryBranch = sourceBetween(backgroundSource,
  'if (raw && raw.type === "RETRY_TASKS") {',
  '  if (raw && raw.type === "REFRESH_CHATOPENS_MONITORS")');
const submissionRecoveryStart = backgroundSource.indexOf("async function recoverSubmissionUnconfirmedResult(");
const submissionRecoveryEnd = backgroundSource.indexOf("async function refreshActiveChatOpensMonitors(", submissionRecoveryStart);
const submissionRecoverySource = submissionRecoveryStart >= 0 && submissionRecoveryEnd > submissionRecoveryStart
  ? backgroundSource.slice(submissionRecoveryStart, submissionRecoveryEnd)
  : "";
const refreshSource = backgroundSource.match(/async function refreshActiveChatOpensMonitors\([^)]*\) \{[\s\S]*?\n\}/)?.[0];
const pageMessageSource = backgroundSource.match(/async function handlePageTaskMessage\(message, senderTab(?:, rejectionContext)?\) \{[\s\S]*?\n\}/)?.[0];
const retryUiSource = sourceBetween(commandDeckSource,
  "  async function retryTasks(taskKeys) {",
  "  function queueControlTargets() {");

assert.ok(refreshSource, "background must define the existing-source recovery function");
assert.ok(pageMessageSource, "background must define handlePageTaskMessage");

function createRetryHarness(reason) {
  const calls = [];
  const queue = { waiting: [], running: [], completed: [], failed: { [taskKey]: reason } };
  const project = { id: "project-1", graph: { nodes: [{ id: "task-1", kind: "task", status: "manual_action", lastRunId: "run-1" }] } };
  let resolveResponse;
  const response = new Promise((resolve) => { resolveResponse = resolve; });
  const context = {
    raw: { type: "RETRY_TASKS", taskKeys: [taskKey] },
    queue,
    setQueue(next) { context.queue = next; },
    schedulerReady: Promise.resolve(),
    RESULT_RECOVERY_REASONS: new Set(["image_download_failed", "result_delivery_pending", "result_capture_failed"]),
    parseTaskScopeKey: (key) => key === taskKey ? { projectId: "project-1", taskId: "task-1" } : null,
    projectRepository: { loadProject: async () => project },
    clearTaskRetryAlarm: (key) => calls.push(["clearRetry", key]),
    retryStates: new Map(),
    pendingScopes: new Map(),
    persistAndBroadcast: async (message) => calls.push(["persist", message]),
    enqueue: (current, keys) => { calls.push(["enqueue", keys]); return { ...current, waiting: [...current.waiting, ...keys] }; },
    updateScheduler: async (work) => work(),
    refreshActiveChatOpensMonitors: async (options) => {
      calls.push(["refresh", options]);
      return { resumed: 1, noMonitor: 0, missingTab: 0, failed: 0 };
    },
    sendResponse: resolveResponse
  };
  const run = vm.runInNewContext(`async function run() { ${retryBranch} }; run`, context);
  return { calls, context, queue, run, response };
}

function createSourceRefreshHarness(reason) {
  const calls = [];
  const stored = { activeTaskTabs: [[taskKey, 42]], activeTaskMonitors: [] };
  const context = {
    schedulerReady: Promise.resolve(),
    queue: { running: [], waiting: [], completed: [], failed: { [taskKey]: reason } },
    chrome: {
      storage: { session: { get: async (keys) => Object.fromEntries(keys.map((key) => [key, stored[key]])) } },
      tabs: {
        reload: async (tabId) => calls.push(["reload", tabId]),
        get: async () => ({ url: "https://www.chatopens.ai/c/example" }),
        sendMessage: async () => { calls.push(["probe"]); return { pageReady: true }; }
      }
    },
    waitForTabComplete: async () => true,
    providerIdForUrl: (url) => String(url || "").includes("chatopens.ai") ? "chatopens" : undefined,
    parseTaskScopeKey: () => ({ projectId: "project-1", taskId: "task-1" }),
    projectRepository: { loadProject: async () => ({ graph: { nodes: [{ id: "task-1", kind: "task" }] } }) },
    resolveExecutionConversationUrl: () => "https://www.chatopens.ai/c/example",
    resolveExecutionMirrorRoot: async () => undefined,
    resolveTaskExecutionUrl: async () => "https://www.chatopens.ai/c/example",
    aspectVariantTasks: new Map(),
    agentTestRunKeys: new Set(),
    RESULT_RECOVERY_REASONS: new Set(["image_download_failed", "result_delivery_pending", "result_capture_failed"]),
    RECOVERABLE_FAIL_REASONS: new Set(["conversation_unavailable", "selector_missing", "composer_not_ready", "network_error", "page_not_ready", "timeout", "tab_closed"]),
    setTimeout,
    updateScheduler: async (work) => work(),
    removeActiveScope: async () => calls.push(["removeScope"]),
    enqueue: (_queue, keys) => { calls.push(["enqueue", keys]); return _queue; },
    pendingScopes: new Map()
  };
  vm.runInNewContext(`${submissionRecoverySource}\n${refreshSource}\nglobalThis.refresh = refreshActiveChatOpensMonitors`, context);
  return { calls, context };
}

test("RETRY_TASKS resumes a result-recovery monitor without queuing a new generation", async () => {
  const { calls, context, queue, run, response } = createRetryHarness("result_delivery_pending");
  await run();
  const result = await response;

  assert.equal(calls.filter(([name]) => name === "refresh").length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(([name]) => name === "refresh")[1])), {
    taskKeys: [taskKey], allowResend: false
  });
  assert.deepEqual(calls.filter(([name, keys]) => name === "enqueue" && keys.length), []);
  assert.deepEqual(queue.waiting, []);
  assert.equal(context.pendingScopes.size, 0);
  assert.equal(calls.filter(([name]) => name === "persist").length, 0);
  assert.equal(result.retried, 0);
  assert.equal(result.resultRecovery.resumed, 1);
});

test("result-recovery retry does not reload or resend when no monitor can recover the committed result", async () => {
  assert.ok(refreshSource.includes("allowResend"), "source refresh must support recovery-only mode");
  const calls = [];
  const stored = { activeTaskTabs: [[taskKey, 42]], activeTaskMonitors: [] };
  const context = {
    schedulerReady: Promise.resolve(),
    queue: { running: [], waiting: [], completed: [], failed: { [taskKey]: "result_delivery_pending" } },
    chrome: {
      storage: { session: { get: async (keys) => Object.fromEntries(keys.map((key) => [key, stored[key]])) } },
      tabs: {
        reload: async (tabId) => calls.push(["reload", tabId]),
        get: async () => ({ url: "https://www.chatopens.ai/c/example" }),
        sendMessage: async () => { calls.push(["probe"]); return { pageReady: true }; }
      }
    },
    waitForTabComplete: async () => true,
    providerIdForUrl: () => "chatopens",
    parseTaskScopeKey: () => ({ projectId: "project-1", taskId: "task-1" }),
    projectRepository: { loadProject: async () => ({ graph: { nodes: [{ id: "task-1", kind: "task" }] } }) },
    aspectVariantTasks: new Map(),
    agentTestRunKeys: new Set(),
    RESULT_RECOVERY_REASONS: new Set(["image_download_failed", "result_delivery_pending", "result_capture_failed"]),
    RECOVERABLE_FAIL_REASONS: new Set(["conversation_unavailable", "selector_missing", "composer_not_ready", "network_error", "page_not_ready", "timeout", "tab_closed"]),
    setTimeout,
    updateScheduler: async (work) => work(),
    removeActiveScope: async () => calls.push(["removeScope"]),
    enqueue: (_queue, keys) => { calls.push(["enqueue", keys]); return _queue; },
    pendingScopes: new Map()
  };
  const run = vm.runInNewContext(`${refreshSource}\nglobalThis.refresh = refreshActiveChatOpensMonitors`, context);
  const summary = await context.refresh({ taskKeys: [taskKey], allowResend: false });

  assert.deepEqual(calls, []);
  assert.equal(summary.noMonitor, 1);
  assert.equal(summary.resend, 0);
});

test("default source refresh does not resend result-recovery failures when their monitor is missing", async () => {
  const { calls, context } = createSourceRefreshHarness("result_delivery_pending");
  const summary = await context.refresh();

  assert.deepEqual(JSON.parse(JSON.stringify(calls)), []);
  assert.equal(summary.noMonitor, 1);
  assert.equal(summary.resend, 0);
});

test("default source refresh still resends an ordinary network_error task without a monitor", async () => {
  const { calls, context } = createSourceRefreshHarness("network_error");
  const summary = await context.refresh();

  assert.deepEqual(JSON.parse(JSON.stringify(calls.map(([name]) => name))), ["reload", "probe", "removeScope", "enqueue"]);
  assert.equal(summary.resend, 1);
  assert.equal(summary.noMonitor, 0);
});

test("ordinary network_error queue retry keeps the existing requeue behavior", async () => {
  const { calls, queue, run, response } = createRetryHarness("network_error");
  await run();
  const result = await response;

  assert.deepEqual(JSON.parse(JSON.stringify(calls.filter(([name]) => name === "enqueue").map(([, keys]) => keys))), [[taskKey]]);
  assert.equal(result.retried, 1);
});

test("result-recovery errors preserve source state through the dedicated cleanup helper", async () => {
  const calls = [];
  const queue = { running: [taskKey], waiting: [], completed: [], failed: {} };
  const context = {
    queue,
    RESULT_RECOVERY_REASONS: new Set(["image_download_failed", "result_delivery_pending", "result_capture_failed"]),
    RECOVERABLE_FAIL_REASONS: new Set(["conversation_unavailable", "selector_missing", "composer_not_ready", "network_error", "page_not_ready", "timeout", "tab_closed"]),
    classifyTaskError: () => "permanent",
    schedulerReady: Promise.resolve(),
    aspectVariantTasks: new Map(),
    senderMayReportTask: async () => true,
    resolveTaskConversationUrl: (_message, url) => url,
    providerIdForUrl: () => "chatopens",
    createTaskScopeKey: (projectId, taskId) => `${projectId}:${taskId}`,
    tabRegistry: { updateConversation() {} },
    updateScheduler: (work) => work(),
    projectRepository: { loadProject: async () => ({ graph: { nodes: [{ id: "task-1", kind: "task", status: "generating", lastRunId: "run-1" }] } }) },
    pendingScopes: new Map([[taskKey, { projectId: "project-1", taskId: "task-1", runId: "run-1" }]]),
    resultDeliveryPolicy: { isCanvasQueuedAck: (response) => response?.canvasQueued === true },
    persistAndBroadcast: async () => {},
    broadcast: async () => ({ canvasQueued: true }),
    fail: (current, key, reason) => ({ ...current, running: [], failed: { ...current.failed, [key]: reason } }),
    clearTaskTimeoutAlarm() {},
    clearTaskRetryAlarm() {},
    retryStates: new Map(),
    advanceSequentialBatch: async () => null,
    removeActiveScopeKeepSourceState: async (key) => calls.push(["preserve", key]),
    removeActiveScope: async (key) => calls.push(["remove", key])
  };
  vm.runInNewContext(`${pageMessageSource}\nglobalThis.handle = handlePageTaskMessage`, context);

  await context.handle({
    type: "TASK_ERROR", projectId: "project-1", taskId: "task-1", runId: "run-1",
    reason: "result_delivery_pending", detail: "pending"
  }, { id: 42, url: "https://www.chatopens.ai/c/example" });

  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [["preserve", taskKey]]);
  assert.equal(context.queue.failed[taskKey], "result_delivery_pending");
});

test("queue retry explains how to recover when no existing result monitor is available", async () => {
  const messages = [];
  const context = {
    sendRuntime: async () => ({ accepted: true, retried: 0, resultRecovery: { resumed: 0, noMonitor: 1, missingTab: 0, failed: 0 } }),
    toast: (message) => messages.push(message),
    pullQueueSnapshot: async () => {}
  };
  vm.runInNewContext(`${retryUiSource}\nglobalThis.retryTasks = retryTasks`, context);
  await context.retryTasks([taskKey]);

  const message = String(messages[0]);
  assert.match(message, /未重新生图/);
  assert.match(message, /原网页/);
  assert.match(message, /重试图片回传/);
});

function createSubmissionRecoveryHarness({ taskOverrides = {}, tabs = [], resultNodes = [] } = {}) {
  const calls = [];
  const stored = { activeTaskTabs: [], activeTaskMonitors: [] };
  const task = {
    id: "task-1", kind: "task", status: "manual_action", prompt: "Create a blue ceramic cup",
    conversationUrl: "https://chatgpt.com/c/original-conversation", lastRunId: "run-1",
    ...taskOverrides
  };
  let project = { id: "project-1", graph: { nodes: [task, ...resultNodes], edges: [] } };
  let nextDeliveryId = 0;
  const queue = { waiting: [], running: [], completed: [], failed: { [taskKey]: "submission_unconfirmed" } };
  const pendingScopes = new Map();
  const context = {
    queue,
    schedulerReady: Promise.resolve(),
    chrome: {
      storage: { session: {
        get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, stored[key]])),
        set: async (changes) => Object.assign(stored, changes)
      } },
      tabs: {
        query: async (query) => { calls.push(["query", query]); return tabs; },
        reload: async (tabId) => calls.push(["reload", tabId]),
        sendMessage: async (tabId, message) => { calls.push(["sendMessage", tabId, message]); return { accepted: true }; }
      }
    },
    crypto: { randomUUID: () => `recovery-delivery-${++nextDeliveryId}` },
    expectedAiConversationMatches: (actualUrl, expectedUrl) => actualUrl === expectedUrl,
    providerIdForUrl: (url) => String(url || "").includes("chatgpt.com") ? "chatgpt" : undefined,
    parseTaskScopeKey: (key) => key === taskKey ? { projectId: "project-1", taskId: "task-1" } : null,
    createTaskScopeKey: (projectId, taskId) => `${projectId}:${taskId}`,
    projectRepository: {
      loadProject: async () => project,
      mutateProject: async (_projectId, mutate) => { project = await mutate(project); return project; }
    },
    projectWrites: { run: async (_projectId, work) => work() },
    updateTask: (current, taskId, update) => ({
      ...current,
      graph: { ...current.graph, nodes: current.graph.nodes.map((node) => node.id === taskId && node.kind === "task" ? update(node) : node) }
    }),
    rememberActiveTab: async (key, tabId) => { calls.push(["rememberTab", key, tabId]); },
    RESULT_RECOVERY_REASONS: new Set(["image_download_failed", "result_delivery_pending", "result_capture_failed", "submission_unconfirmed"]),
    RECOVERABLE_FAIL_REASONS: new Set(["conversation_unavailable", "selector_missing", "composer_not_ready", "network_error", "page_not_ready", "timeout", "tab_closed"]),
    aspectVariantTasks: new Map(),
    updateScheduler: async (work) => work(),
    enqueue: (_queue, keys) => { calls.push(["enqueue", keys]); return _queue; },
    advance: (current) => current,
    removeActiveScope: async (key) => calls.push(["removeScope", key]),
    pendingScopes,
    setTimeout
  };
  vm.runInNewContext(`${submissionRecoverySource}\n${refreshSource}\nglobalThis.refresh = refreshActiveChatOpensMonitors`, context);
  return { calls, context, pendingScopes, project: () => project, queue, stored };
}

test("REFRESH_CHATOPENS_MONITORS captures an unconfirmed result only from the exact open conversation", async () => {
  const expectedUrl = "https://chatgpt.com/c/original-conversation";
  const { calls, context, pendingScopes, project, queue } = createSubmissionRecoveryHarness({
    tabs: [
      { id: 40, url: "https://chatgpt.com/c/other-conversation" },
      { id: 42, url: expectedUrl }
    ]
  });

  const firstSummary = await context.refresh();
  const firstMessage = calls.find(([name]) => name === "sendMessage")?.[2];

  assert.equal(firstSummary.resultOnlyStarted, 1);
  assert.deepEqual(calls.filter(([name]) => ["reload", "enqueue"].includes(name)), []);
  assert.deepEqual(calls.filter(([name]) => name === "query").map(([, query]) => JSON.parse(JSON.stringify(query))), [{}]);
  assert.equal(firstMessage.type, "RECOVER_EXISTING_RESULT_ONLY_V1");
  assert.equal(firstMessage.expectedConversationUrl, expectedUrl);
  assert.equal(firstMessage.providerId, "chatgpt");
  assert.equal(firstMessage.prompt, "Create a blue ceramic cup");
  assert.equal(firstMessage.runId, "run-1");
  assert.equal(firstMessage.deliveryId, "recovery-delivery-1");
  assert.deepEqual(JSON.parse(JSON.stringify(context.queue.running)), [taskKey]);
  assert.deepEqual(JSON.parse(JSON.stringify(context.queue.waiting)), []);
  assert.equal(context.queue.failed[taskKey], "submission_unconfirmed");
  assert.equal(pendingScopes.get(taskKey).resultOnlyRecovery, true);
  assert.equal(project().graph.nodes[0].status, "manual_action");
  assert.equal(project().graph.nodes[0].resultRecoveryDeliveryId, "recovery-delivery-1");

  const duplicateSummary = await context.refresh();
  assert.equal(duplicateSummary.resultOnlyAlreadyRunning, 1);
  assert.equal(calls.filter(([name]) => name === "sendMessage").length, 1, "a concurrent recovery must not start a second capture");

  context.queue.running = [];
  pendingScopes.delete(taskKey);
  const secondSummary = await context.refresh();
  const recoveryMessages = calls.filter(([name]) => name === "sendMessage").map(([, , message]) => message);
  assert.equal(secondSummary.resultOnlyStarted, 1);
  assert.equal(recoveryMessages.length, 2);
  assert.equal(recoveryMessages[1].deliveryId, recoveryMessages[0].deliveryId, "repeated recovery reuses one delivery id");
});

test("unconfirmed recovery leaves the task manual when the exact conversation is not open", async () => {
  const { calls, context, pendingScopes, queue } = createSubmissionRecoveryHarness({
    tabs: [{ id: 40, url: "https://chatgpt.com/c/a-different-conversation" }]
  });

  const summary = await context.refresh();

  assert.equal(summary.resultOnlyMissingTab, 1);
  assert.equal(summary.missingTab, 1);
  assert.deepEqual(calls.filter(([name]) => ["sendMessage", "reload", "enqueue"].includes(name)), []);
  assert.equal(context.queue.failed[taskKey], "submission_unconfirmed");
  assert.deepEqual(queue.running, []);
  assert.equal(pendingScopes.size, 0);
});

test("unconfirmed recovery skips tasks without an eligible manual failure, prompt, run, or unsaved result", async () => {
  const ineligibleCases = [
    { taskOverrides: { status: "failed" } },
    { taskOverrides: { prompt: "  " } },
    { taskOverrides: { lastRunId: "" } },
    { resultNodes: [{ id: "result-1", kind: "result", taskId: "task-1", runId: "run-1" }] }
  ];

  for (const ineligible of ineligibleCases) {
    const { calls, context, pendingScopes, queue } = createSubmissionRecoveryHarness({
      tabs: [{ id: 42, url: "https://chatgpt.com/c/original-conversation" }],
      ...ineligible
    });
    const summary = await context.refresh();

    assert.equal(summary.resultOnlySkipped, 1);
    assert.deepEqual(calls.filter(([name]) => ["sendMessage", "reload", "enqueue"].includes(name)), []);
    assert.deepEqual(queue.running, []);
    assert.equal(queue.failed[taskKey], "submission_unconfirmed");
    assert.equal(pendingScopes.size, 0);
  }
});

test("refresh recovery UI explains result-only behavior and avoids a misleading retry toast", () => {
  assert.match(platformPatchSource, /button\.title = "[^"]*已打开的原对话查找并回传已有图片，不会重新提交/);
  assert.match(platformPatchSource, /不会重新提交或再次生图/);
  assert.match(platformPatchSource, /if \(result\.missingTab > \(result\.resultOnlyMissingTab \|\| 0\)\)/);
});
