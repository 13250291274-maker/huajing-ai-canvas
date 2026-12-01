const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "sliceTool.js"), "utf8");
const background = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "background.js"), "utf8");

function sourceBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected sliceTool to contain ${startMarker.trim()}`);
  return source.slice(start, end);
}

test("waits for the current project selector and restores again after project changes", () => {
  const projectResolver = sourceBetween("  function projectIdFromLocation()", "\n  async function sendRuntimeMessage(");
  const watcher = sourceBetween("  function installProjectBatchRestoreWatcher()", "\n  async function createRefinementBatch(");
  let selector = null;
  let observerCallback = null;
  let changeListener = null;
  const restored = [];
  const activeBatches = new Map([["old-batch", { batch: { projectId: "project-old" } }]]);
  const document = {
    body: {},
    querySelector(selectorName) { return selectorName === ".project-picker select" ? selector : null; },
    addEventListener(type, listener) { if (type === "change") changeListener = listener; }
  };
  class MutationObserver {
    constructor(callback) { observerCallback = callback; }
    observe() {}
  }
  const global = {
    document,
    location: { search: "" },
    MutationObserver,
    __jsbSliceBatchPolicy: {
      resolveProjectId(selectedProjectId, search) {
        return selectedProjectId || new URLSearchParams(search || "").get("projectId") || "";
      }
    }
  };
  const context = {
    global,
    activeBatches,
    batchProjectWatcherInstalled: false,
    restoreRefinementBatches: async (projectId) => restored.push(projectId),
    URLSearchParams
  };
  vm.runInNewContext(`${projectResolver}\n${watcher}\nglobalThis.startWatcher = installProjectBatchRestoreWatcher`, context);

  context.startWatcher();
  assert.deepEqual(restored, []);
  selector = { value: "project-first", matches: (value) => value === ".project-picker select" };
  observerCallback();
  assert.deepEqual(restored, ["project-first"]);
  assert.equal(activeBatches.has("old-batch"), false);

  selector.value = "project-second";
  changeListener({ target: selector });
  assert.deepEqual(restored, ["project-first", "project-second"]);
});

test("invalidates cached tile images on persisted status and result messages before rereading", () => {
  const projectResolver = sourceBetween("  function projectIdFromLocation()", "\n  async function sendRuntimeMessage(");
  const refresh = sourceBetween("  async function refreshBatchTile(", "\n  async function restoreRefinementBatches(");
  const listener = sourceBetween("  function installBatchMessageListener(", "\n  async function restoreRefinementBatches(");
  const tile = { taskId: "task-1", row: 0, column: 0 };
  const state = { batch: { projectId: "project-1", tiles: [tile] }, images: new Map([["task-1", { blob: {} }]]) };
  const activeBatches = new Map([["batch-1", state]]);
  let runtimeListener = null;
  let reads = 0;
  const global = {
    location: { search: "?projectId=project-1" },
    __jsbSliceBatchPolicy: {
      resolveProjectId(selectedProjectId, search) {
        return selectedProjectId || new URLSearchParams(search || "").get("projectId") || "";
      }
    },
    chrome: { runtime: { onMessage: { addListener(listenerFn) { runtimeListener = listenerFn; } } } }
  };
  const context = {
    global,
    activeBatches,
    batchMessagesInstalled: false,
    projectIdFromLocation: () => "project-1",
    async readPersistedTile() { reads += 1; return { snapshot: { status: "queued" }, candidates: [] }; },
    tileLocation: () => "第 1 行第 1 列",
    resolveBatchResults: () => ({ kind: "pending" }),
    batchResultStatus: () => "pending",
    reportBatchStatus(batchState, message) { batchState.lastStatus = message; batchState.onStatus?.(message); },
    closeBatchCandidateChooser() {},
    toast() {},
    async stitchBatch() {}
  };
  vm.runInNewContext(`${projectResolver}\n${refresh}\n${listener}\nglobalThis.installListener = installBatchMessageListener`, context);
  context.installListener();

  runtimeListener({ type: "TASK_STATUS", projectId: "project-1", taskId: "task-1", status: "queued" });

  assert.equal(reads, 1);
  assert.equal(state.images.has("task-1"), false);
});

test("reports tile-specific read failures to batch status and exposes a retry entry", async () => {
  const projectResolver = sourceBetween("  function projectIdFromLocation()", "\n  async function sendRuntimeMessage(");
  const refresh = sourceBetween("  async function refreshBatchTile(", "\n  function installBatchMessageListener(");
  const tile = { taskId: "task-1", row: 0, column: 1 };
  const statuses = [];
  const state = {
    batch: { projectId: "project-1", tiles: [tile] },
    images: new Map(),
    tileSnapshots: new Map(),
    onStatus(message) { statuses.push(message); }
  };
  const global = {
    location: { search: "?projectId=project-1" },
    __jsbSliceBatchPolicy: { resolveProjectId: () => "project-1" }
  };
  const context = {
    global,
    projectIdFromLocation: () => "project-1",
    async readPersistedTile() { throw new Error("编码失败"); },
    tileLocation: () => "第 1 行第 2 列",
    reportBatchStatus(batchState, message) {
      batchState.lastStatus = message;
      batchState.onStatus?.(message);
    },
    toast() {}
  };
  vm.runInNewContext(`${projectResolver}\n${refresh}\nglobalThis.refresh = refreshBatchTile`, context);

  await context.refresh(state, tile);

  assert.match(state.lastStatus, /第 1 行第 2 列.*编码失败/);
  assert.match(state.lastStatus, /重新读取/);
  assert.equal(state.readRetryAvailable, true);
  assert.equal(statuses.at(-1), state.lastStatus);
  assert.match(source, /重新读取批次结果/);
  assert.match(source, /retry\.onclick = \(\) => \{ void retryBatchRead\(state\); \};/);
});

test("sends the exact task result identities used by stitching", () => {
  const stitch = sourceBetween("  async function stitchBatch(state)", "\n  async function refreshBatchTile(");

  assert.match(stitch, /taskResultIdentities\.push\(\{\s*taskId: tile\.taskId,\s*runId: snapshot\.lastRunId,\s*deliveryId: snapshot\.lastDeliveryId,\s*assetId: snapshot\.assetId\s*\}\)/);
  assert.match(stitch, /tileResults: taskResultIdentities/);
});

test("completion runtime handler requires each tile result identity and forwards them", () => {
  const start = background.indexOf('if (raw && raw.type === "COMPLETE_SLICE_REFINEMENT_BATCH")');
  const end = background.indexOf('\n  if (raw && raw.type === "LINK_BATCH_IMAGES")', start);
  assert.ok(start >= 0 && end > start, "background must contain the completion runtime handler");
  const handler = background.slice(start, end);

  assert.match(handler, /Array\.isArray\(raw\.tileResults\)/);
  assert.match(handler, /taskId[\s\S]*runId[\s\S]*deliveryId[\s\S]*assetId/);
  assert.match(handler, /sliceRefinementStore\.complete\([\s\S]*raw\.tileResults\)/);
});

test("remove runtime handler forwards whether the batch completed or was cancelled", () => {
  const start = background.indexOf('if (raw && raw.type === "REMOVE_SLICE_REFINEMENT_BATCH")');
  const end = background.indexOf('\n  if (raw && raw.type === "COMPLETE_SLICE_REFINEMENT_BATCH")', start);
  assert.ok(start >= 0 && end > start, "background must contain the remove runtime handler");
  const handler = background.slice(start, end);

  assert.match(handler, /sliceRefinementStore\.remove\([\s\S]*\.then\(\(outcome\) => sendResponse\(\{ accepted: true, \.\.\.outcome \}\)/);
});
