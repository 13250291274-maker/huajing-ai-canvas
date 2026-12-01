const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "sliceTool.js"), "utf8");

function loadTool(overrides = {}) {
  const messages = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext() { return { drawImage() {}, clearRect() {} }; },
    toBlob(callback, type) { callback(new Blob(["stitched"], { type })); }
  };
  const document = {
    readyState: "loading",
    body: {},
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tag) { return tag === "canvas" ? canvas : {}; }
  };
  const context = {
    document,
    Blob,
    Uint8Array,
    AbortController,
    MutationObserver: class {
      constructor(callback) { this.callback = callback; context.observers.push(this); }
      observe() {}
      disconnect() { this.disconnected = true; }
    },
    observers: [],
    timers: new Map(),
    timerClears: [],
    nextTimerId: 0,
    setTimeout(callback) {
      const id = ++context.nextTimerId;
      context.timers.set(id, callback);
      return id;
    },
    clearTimeout(id) {
      context.timerClears.push(id);
      context.timers.delete(id);
    },
    chrome: {
      runtime: {
        sendMessage(message) {
          messages.push(message);
          if (message.type === "GET_SLICE_REFINEMENT_TILE") {
            return Promise.resolve({ accepted: true, tile: {
              status: "completed",
              image: { base64: Buffer.from("tile").toString("base64"), mimeType: "image/png" },
              lastRunId: "run-1",
              lastDeliveryId: "delivery-1",
              assetId: "asset-1"
            } });
          }
          return Promise.resolve({ accepted: true });
        }
      }
    },
    createImageBitmap: async () => ({ width: 64, height: 64, close() {} }),
    atob: (value) => Buffer.from(value, "base64").toString("binary"),
    btoa: (value) => Buffer.from(value, "binary").toString("base64"),
    crypto: { randomUUID: () => "batch-1" },
    location: { search: "" },
    __jsbSlicePolicy: {
      buildStitchLayout(tiles) {
        return { ok: true, width: 64, height: 64, tiles: tiles.map((tile) => ({ row: tile.row, column: tile.column, x: 0, y: 0, width: 64, height: 64 })) };
      }
    },
    __jsbSliceBatchPolicy: { resolveProjectId: () => "project-1" },
    __jsbPolicyUtils: { sanitizeFilename: (value) => value },
    __jsbToast() {},
    ...overrides
  };
  context.global = context;
  const testSource = source.replace(
    "  global.__jsbSliceTool = api;",
    "  global.__jsbSliceTool = { ...api, waitForNewImageNode: typeof waitForNewImageNode === 'function' ? waitForNewImageNode : undefined, waitForNewTaskNode: typeof waitForNewTaskNode === 'function' ? waitForNewTaskNode : undefined, cancelRefinementBatch: typeof cancelRefinementBatch === 'function' ? cancelRefinementBatch : undefined, stitchBatch: typeof stitchBatch === 'function' ? stitchBatch : undefined, triggerDownload: typeof triggerDownload === 'function' ? triggerDownload : undefined };"
  );
  vm.runInNewContext(testSource, context, { filename: "sliceTool.js" });
  return { tool: context.__jsbSliceTool, context, messages };
}

function batchState(overrides = {}) {
  const tile = { taskId: "task-1", row: 0, column: 0, rect: { x: 0, y: 0, width: 64, height: 64 } };
  const batch = { id: "batch-1", projectId: "project-1", sourceTitle: "source", tiles: [tile] };
  return { batch, images: new Map([[tile.taskId, { blob: new Blob(["tile"], { type: "image/png" }) }]]), stitching: false, finalizing: false, blocked: false, completed: false, cancelled: false, ...overrides };
}

test("aborting pending image and task node waits disconnects observers and clears timers", async () => {
  for (const [name, wait] of [["image", "waitForNewImageNode"], ["task", "waitForNewTaskNode"]]) {
    const { tool, context } = loadTool();
    assert.equal(typeof tool[wait], "function", `${name} wait should be available for cancellation`);
    const controller = new context.AbortController();
    const pending = name === "image"
      ? tool[wait](new Set(), new Set(), 5000, controller.signal)
      : tool[wait](new Set(), 5000, controller.signal);

    controller.abort();

    await assert.rejects(pending, (error) => error.name === "AbortError");
    assert.equal(context.observers[0].disconnected, true);
    assert.deepEqual(context.timerClears, [1]);
    assert.equal(context.timers.size, 0);
  }
});

test("aborting a pending download cancels it once the browser returns its download ID", async () => {
  let onDownloadStarted;
  const cancelledIds = [];
  const { tool } = loadTool({ chrome: {
    runtime: {},
    downloads: {
      download(_options, callback) { onDownloadStarted = callback; },
      cancel(id) { cancelledIds.push(id); }
    }
  } });
  assert.equal(typeof tool.triggerDownload, "function");
  const controller = new AbortController();
  const pending = tool.triggerDownload("blob:temporary", "slices.zip", controller.signal);

  controller.abort();
  onDownloadStarted(42);

  await assert.rejects(pending, (error) => error.name === "AbortError");
  assert.deepEqual(cancelledIds, [42]);
});

test("cancelling a saved slice batch cancels every tile and removes its metadata", async () => {
  let resolveRemove;
  const messages = [];
  const { tool } = loadTool({ chrome: { runtime: { sendMessage(message) {
    messages.push(message);
    if (message.type === "REMOVE_SLICE_REFINEMENT_BATCH") {
      return new Promise((resolve) => { resolveRemove = resolve; });
    }
    return Promise.resolve({ accepted: true });
  } } } });
  assert.equal(typeof tool.cancelRefinementBatch, "function");
  const state = batchState({ batch: {
    id: "batch-1",
    projectId: "project-1",
    tiles: [{ taskId: "task-1" }, { taskId: "task-2" }, { taskId: "task-3" }]
  } });

  const cancellation = tool.cancelRefinementBatch(state);
  assert.deepEqual(messages.map((message) => message.type), ["REMOVE_SLICE_REFINEMENT_BATCH"]);
  resolveRemove({ accepted: true });
  await cancellation;

  assert.equal(state.cancelled, true);
  assert.deepEqual(messages.map((message) => message.type), [
    "REMOVE_SLICE_REFINEMENT_BATCH", "CANCEL_TASK", "CANCEL_TASK", "CANCEL_TASK"
  ]);
  assert.equal(messages[0].projectId, "project-1");
  assert.equal(messages[0].batchId, "batch-1");
  assert.deepEqual(messages.slice(1).map((message) => message.taskId), ["task-1", "task-2", "task-3"]);
});

test("a finalizing batch refuses cancellation without marking itself cancelled", async () => {
  const messages = [];
  const statuses = [];
  const { tool } = loadTool({ chrome: { runtime: { sendMessage(message) {
    messages.push(message);
    return Promise.resolve({ accepted: true });
  } } } });
  const state = batchState({ finalizing: true, onStatus: (message) => statuses.push(message) });

  const result = await tool.cancelRefinementBatch(state);

  assert.equal(result, false);
  assert.equal(state.cancelled, false);
  assert.deepEqual(messages, []);
  assert.match(state.lastStatus, /正在保存|取消未生效/);
  assert.equal(statuses.at(-1), state.lastStatus);
});

test("reports a completed save when the backend says cancellation lost the race", async () => {
  const messages = [];
  const { tool } = loadTool({ chrome: { runtime: { sendMessage(message) {
    messages.push(message);
    return Promise.resolve(message.type === "REMOVE_SLICE_REFINEMENT_BATCH"
      ? { accepted: true, cancelled: false, completed: true }
      : { accepted: true });
  } } } });
  const state = batchState();

  await tool.cancelRefinementBatch(state);

  assert.equal(state.completed, true);
  assert.equal(state.cancelled, false);
  assert.equal(state.lastStatus, "合成已完成，取消未生效；已保存的合成图片和原有结果均已保留。");
  assert.deepEqual(messages.map((message) => message.type), ["REMOVE_SLICE_REFINEMENT_BATCH"]);
});

test("still cancels every tile when removing batch metadata fails", async () => {
  const messages = [];
  const { tool } = loadTool({ chrome: { runtime: { sendMessage(message) {
    messages.push(message);
    return Promise.resolve(message.type === "REMOVE_SLICE_REFINEMENT_BATCH"
      ? { accepted: false, error: "remove failed" }
      : { accepted: true });
  } } } });
  const state = batchState({ batch: {
    id: "batch-1",
    projectId: "project-1",
    tiles: [{ taskId: "task-1" }, { taskId: "task-2" }]
  } });

  await tool.cancelRefinementBatch(state);

  assert.deepEqual(messages.map((message) => message.type), [
    "REMOVE_SLICE_REFINEMENT_BATCH", "CANCEL_TASK", "CANCEL_TASK"
  ]);
  assert.equal(state.cancelled, true);
});

test("the batch panel disables cancel and labels the final save phase", () => {
  assert.match(source, /state\.finalizing \? "正在保存…"/);
  assert.match(source, /state\.cancelRequested \|\| state\.finalizing/);
});

test("the initial running panel also keeps finalizing batches non-cancellable", () => {
  const updateStart = source.indexOf("    const update = () => {");
  const runningStart = source.indexOf("      if (running) {", updateStart);
  const activeBatchStart = source.indexOf("      if (hasActiveBatch()) {", runningStart);
  assert.ok(runningStart >= 0 && activeBatchStart > runningStart);
  const runningBranch = source.slice(runningStart, activeBatchStart);
  assert.match(runningBranch, /operation\?\.batchState\?\.finalizing/);
  assert.match(runningBranch, /正在保存…/);
});

test("enters finalizing before COMPLETE and refuses cancellation while save is pending", async () => {
  const messages = [];
  let state;
  let resolveComplete;
  let completeWasFinalizing = false;
  const { tool } = loadTool({ chrome: { runtime: { sendMessage(message) {
    messages.push(message);
    if (message.type === "GET_SLICE_REFINEMENT_TILE") {
      return Promise.resolve({ accepted: true, tile: {
        status: "completed",
        image: { base64: Buffer.from("tile").toString("base64"), mimeType: "image/png" },
        lastRunId: "run-1",
        lastDeliveryId: "delivery-1",
        assetId: "asset-1"
      } });
    }
    if (message.type === "COMPLETE_SLICE_REFINEMENT_BATCH") {
      completeWasFinalizing = state.finalizing === true;
      return new Promise((resolve) => { resolveComplete = resolve; });
    }
    return Promise.resolve({ accepted: true });
  } } } });
  const statuses = [];
  state = batchState({ onStatus: (message) => statuses.push(message) });

  const stitching = tool.stitchBatch(state);
  for (let index = 0; index < 30 && !resolveComplete; index += 1) await Promise.resolve();
  assert.equal(typeof resolveComplete, "function", "stitching should reach the save request");
  assert.equal(completeWasFinalizing, true);
  assert.match(state.lastStatus, /正在保存/);

  const cancelled = await tool.cancelRefinementBatch(state);
  assert.equal(cancelled, false);
  assert.equal(state.cancelled, false);
  assert.equal(messages.some((message) => message.type === "REMOVE_SLICE_REFINEMENT_BATCH"), false);

  resolveComplete({ accepted: true });
  await stitching;
  assert.equal(state.completed, true);
});

test("an uncancelled completed slice batch still runs automatic stitching", async () => {
  const { tool, messages } = loadTool();
  assert.equal(typeof tool.stitchBatch, "function");
  const state = batchState();

  await tool.stitchBatch(state);

  assert.equal(state.completed, true);
  assert.equal(messages.some((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH"), true);
});

test("a cancelled slice batch cannot start automatic stitching", async () => {
  const { tool, messages } = loadTool();
  assert.equal(typeof tool.stitchBatch, "function");
  const state = batchState({ cancelled: true });

  await tool.stitchBatch(state);

  assert.equal(state.completed, false);
  assert.deepEqual(messages, []);
});

test("cancelling while tile data is pending prevents stitching after the wait", async () => {
  let resolveTile;
  const messages = [];
  const { tool } = loadTool({
    chrome: { runtime: { sendMessage(message) {
      messages.push(message);
      if (message.type === "GET_SLICE_REFINEMENT_TILE") {
        return new Promise((resolve) => { resolveTile = resolve; });
      }
      return Promise.resolve({ accepted: true });
    } } }
  });
  const state = batchState();
  const stitching = tool.stitchBatch(state);
  await Promise.resolve();
  state.cancelled = true;
  resolveTile({ accepted: true, tile: {
    status: "completed",
    image: { base64: Buffer.from("tile").toString("base64"), mimeType: "image/png" },
    lastRunId: "run-1",
    lastDeliveryId: "delivery-1",
    assetId: "asset-1"
  } });

  await stitching;

  assert.equal(messages.some((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH"), false);
  assert.equal(state.completed, false);
});

test("invalid selection restores the idle primary button label", () => {
  const updateStart = source.indexOf("    const update = () => {");
  const updateEnd = source.indexOf("    [ui.rows, ui.columns, ui.zip, ui.nodes, ui.ai]", updateStart);
  assert.ok(updateStart >= 0 && updateEnd > updateStart, "openPanel must retain its update handler");
  const updateSource = source.slice(updateStart, updateEnd);
  assert.match(updateSource, /catch \(error\) \{[\s\S]*?ui\.run\.textContent = ui\.ai\.checked \? "直接开始 AI 精修" : "开始切片";/);
});

test("a separate cancel button remains actionable for a saved incomplete batch", () => {
  assert.match(source, /const hasActiveBatch = \(\) => ui\.batchState && !ui\.batchState\.completed && !ui\.batchState\.cancelled;/);
  assert.match(source, /const cancel = createElement\("button", "jsb-slice-panel__cancel", "取消当前操作"\);/);
  assert.ok(source.includes('ui.batchState.finalizing ? "正在保存…"'));
  assert.match(source, /if \(operation\.batchState\) void cancelRefinementBatch\(operation\.batchState\);/);
  assert.match(source, /ui\.cancel\.onclick = \(\) => \{ void cancelCurrent\(\); \};/);
  assert.match(source, /if \(hasActiveBatch\(\)\) \{[\s\S]*?ui\.run\.textContent = "AI 精修处理中";[\s\S]*?ui\.run\.disabled = true;/);
});
