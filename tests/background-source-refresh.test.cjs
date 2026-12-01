const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const background = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "background.js"), "utf8");
const removeRecoverySource = background.match(/async function removeActiveScopeKeepSourceState\(key\) \{[\s\S]*?\n\}/)?.[0];
const getMonitorSource = background.match(/async function getActiveTaskMonitorForTab\(tabId\) \{[\s\S]*?\n\}/)?.[0];
const refreshSource = background.match(/async function refreshActiveChatOpensMonitors\(\) \{[\s\S]*?\n\}/)?.[0];

test("recoverable task failure clears only its running scope and keeps the source page and monitor", async () => {
  assert.ok(removeRecoverySource, "background must preserve recoverable source-page state");
  const stored = {
    activeTaskScopes: [["project-1:task-1", { projectId: "project-1", taskId: "task-1" }]],
    activeTaskTabs: [["project-1:task-1", 42]],
    activeTaskMonitors: [["project-1:task-1", { projectId: "project-1", taskId: "task-1" }]]
  };
  const context = {
    activeTabWrites: { run: async (_key, work) => work() },
    chrome: { storage: { session: {
      get: async (key) => typeof key === "string" ? { [key]: stored[key] } : Object.fromEntries(key.map((name) => [name, stored[name]])),
      set: async (changes) => Object.assign(stored, changes)
    } } }
  };
  vm.runInNewContext(`${removeRecoverySource}\nglobalThis.removeRecovery = removeActiveScopeKeepSourceState`, context);

  await context.removeRecovery("project-1:task-1");

  assert.deepEqual(JSON.parse(JSON.stringify(stored.activeTaskScopes)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(stored.activeTaskTabs)), [["project-1:task-1", 42]]);
  assert.deepEqual(JSON.parse(JSON.stringify(stored.activeTaskMonitors)), [["project-1:task-1", { projectId: "project-1", taskId: "task-1" }]]);
});

test("source refresh resumes a retained monitor even when queue state no longer lists the task", async () => {
  assert.ok(getMonitorSource && refreshSource, "background must expose source monitor recovery helpers");
  const key = "project-1:task-1";
  const stored = {
    activeTaskTabs: [[key, 42]],
    activeTaskMonitors: [[key, {
      projectId: "project-1",
      taskId: "task-1",
      expectedConversationUrl: "https://www.chatopens.ai/c/example",
      previousAssistantTurnCount: 1
    }]]
  };
  const calls = [];
  const context = {
    schedulerReady: Promise.resolve(),
    queue: { running: [], waiting: [], completed: [], failed: {} },
    activeTaskWrites: Promise.resolve(),
    chrome: { storage: { session: { get: async (keys) => Object.fromEntries(keys.map((name) => [name, stored[name]])) }, }, tabs: {
      reload: async (tabId) => calls.push(["reload", tabId]),
      get: async () => ({ url: "https://www.chatopens.ai/c/example" }),
      sendMessage: async (tabId, message) => { calls.push(["probe", tabId, message.type]); return { pageReady: true }; }
    } },
    waitForTabComplete: async () => true,
    providerIdForUrl: (url) => String(url || "").includes("chatopens.ai") ? "chatopens" : undefined,
    parseTaskScopeKey: (value) => { const index = value.indexOf(":"); return index < 0 ? null : { projectId: value.slice(0, index), taskId: value.slice(index + 1) }; },
    projectRepository: { loadProject: async () => null },
    aspectVariantTasks: new Map(),
    RESULT_RECOVERY_REASONS: new Set(["image_download_failed", "result_delivery_pending", "result_capture_failed"]),
    RECOVERABLE_FAIL_REASONS: new Set(["conversation_unavailable", "selector_missing", "composer_not_ready", "network_error", "page_not_ready", "timeout", "tab_closed"]),
    agentTestRunKeys: new Set(),
    setTimeout,
    updateScheduler: async (work) => work(),
    removeActiveScope: async () => {},
    enqueue: (queue, keys) => ({ ...queue, waiting: [...queue.waiting, ...keys] }),
    pendingScopes: new Map()
  };
  vm.runInNewContext(`${getMonitorSource}\n${refreshSource}\nglobalThis.getMonitor = getActiveTaskMonitorForTab; globalThis.refresh = refreshActiveChatOpensMonitors`, context);

  const monitor = await context.getMonitor(42);
  const summary = await context.refresh();

  assert.equal(monitor.taskId, "task-1");
  assert.equal(summary.resumed, 1);
  assert.deepEqual(calls, [["reload", 42], ["probe", 42, "GET_ADAPTER_DIAGNOSTICS"]]);
});
