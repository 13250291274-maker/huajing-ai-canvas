const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "sliceTool.js"), "utf8");
const slicePolicySource = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "slicePolicy.js"), "utf8");

function loadSlicePolicy() {
  const context = { __jsbPolicyUtils: { sanitizeFilename: (value) => String(value || "file") } };
  vm.runInNewContext(slicePolicySource, context, { filename: "slicePolicy.js" });
  return context.__jsbSlicePolicy;
}

function sourceBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected sliceTool to contain ${startMarker.trim()}`);
  return source.slice(start, end);
}

function loadBatchResultHelpers() {
  const locations = sourceBetween("  function tileLocation(", "\n  function decodeTileImage(");
  const helpers = sourceBetween("  function tileCandidateImages(", "\n  async function readPersistedTile(");
  const context = {};
  vm.runInNewContext(`${locations}\n${helpers}\nglobalThis.api = { resolveBatchResults, batchResultStatus, isBatchStitchAllowed }`, context);
  return context.api;
}

function loadStitchTool(tileSnapshotOrResponses, runtimeHandler, {
  selectedNodes: initialSelection = [],
  buildStitchLayout: stitchLayoutBuilder,
  confirmHandler,
  decodedSizes = []
} = {}) {
  const messages = [];
  const elements = [];
  const documentListeners = new Map();
  const confirmMessages = [];
  const canvasDraws = [];
  const availableDecodedSizes = decodedSizes.slice();
  let currentSelection = initialSelection;
  const tileResponses = Array.isArray(tileSnapshotOrResponses) ? tileSnapshotOrResponses.slice() : null;
  const createElement = (tagName) => {
    const element = {
      tagName: tagName.toUpperCase(),
      className: "",
      children: [],
      listeners: {},
      dataset: {},
      attributes: {},
      isConnected: false,
      hidden: false,
      disabled: false,
      append(...children) {
        children.forEach((child) => {
          if (child && typeof child === "object") child.parentElement = this;
          this.children.push(child);
        });
      },
      setAttribute(name, value) { this.attributes[name] = value; },
      getAttribute(name) { return this.attributes[name] ?? null; },
      addEventListener(type, listener) {
        this.listeners[type] = listener;
        this.listenerOptions ||= {};
        this.listenerOptions[type] = arguments[2];
      },
      removeEventListener(type) { delete this.listeners[type]; },
      get firstChild() { return this.children[0] || null; },
      remove() {
        this.isConnected = false;
        if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
      },
      querySelectorAll(selector) {
        const matches = [];
        const visit = (parent) => parent.children.forEach((child) => {
          if (!child || typeof child !== "object") return;
          if ((selector === "select" && child.tagName === "SELECT")
            || (selector.startsWith(".") && child.className.split(/\s+/).includes(selector.slice(1)))
            || (selector === "[data-jsb-slice-panel]" && child.dataset.jsbSlicePanel)) matches.push(child);
          visit(child);
        });
        visit(this);
        return matches;
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
      getContext() { return { drawImage(...args) { canvasDraws.push(args); }, clearRect() {} }; },
      toBlob(callback, mimeType) { callback(new Blob(["stitched"], { type: mimeType })); }
    };
    elements.push(element);
    return element;
  };
  const body = createElement("body");
  body.isConnected = true;
  const append = body.append;
  body.append = (...children) => {
    append.apply(body, children);
    children.forEach((child) => { child.isConnected = true; });
  };
  const canvas = createElement("canvas");
  const document = {
    readyState: "loading",
    body,
    documentElement: body,
    addEventListener(type, listener) {
      if (!documentListeners.has(type)) documentListeners.set(type, new Set());
      documentListeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { documentListeners.get(type)?.delete(listener); },
    querySelector(selector) {
      if (selector === "[data-jsb-slice-panel]") return body.querySelector(selector);
      return null;
    },
    querySelectorAll(selector) {
      if (selector === ".react-flow__node.selected" || selector === ".react-flow__node.react-flow__node-selected") return currentSelection;
      return [];
    },
    createElement(tagName) { return tagName === "canvas" ? canvas : createElement(tagName); }
  };
  const context = {
    document,
    Blob,
    Uint8Array,
    Date,
    URL,
    setTimeout,
    clearTimeout,
    atob: (value) => Buffer.from(value, "base64").toString("binary"),
    btoa: (value) => Buffer.from(value, "binary").toString("base64"),
    createImageBitmap: async () => ({ ...(availableDecodedSizes.shift() || { width: 64, height: 64 }), close() {} }),
    crypto: { randomUUID: () => "batch-1" },
    location: { search: "" },
    chrome: { runtime: { sendMessage(message) {
      messages.push(message);
      if (message.type === "GET_SLICE_REFINEMENT_TILE") {
        return Promise.resolve(tileResponses ? tileResponses.shift() : { accepted: true, tile: tileSnapshotOrResponses });
      }
      return runtimeHandler ? runtimeHandler(message) : Promise.resolve({ accepted: true });
    } } },
    __jsbSliceBatchPolicy: { resolveProjectId: () => "project-1" },
    __jsbSlicePolicy: {
      buildStitchLayout(tiles, options) {
        if (stitchLayoutBuilder) return stitchLayoutBuilder(tiles, options);
        return { ok: true, width: 64, height: 64, tiles: tiles.map((tile) => ({ row: tile.row, column: tile.column, x: 0, y: 0, width: 64, height: 64 })) };
      },
      normalizeGrid(rows, columns) {
        const rowCount = Number(rows);
        const columnCount = Number(columns);
        return Number.isInteger(rowCount) && rowCount >= 1 && Number.isInteger(columnCount) && columnCount >= 1
          ? { rows: rowCount, cols: columnCount, count: rowCount * columnCount }
          : null;
      },
      normalizeOutputOptions(options) { return { ...options, enabled: options.exportZip || options.createNodes }; },
      normalizeRefinementGrid(rows, columns) { return this.normalizeGrid(rows, columns); },
      planManualCompose() { return { ok: true, width: 64, height: 64 }; }
    },
    __jsbPolicyUtils: { sanitizeFilename: (value) => value },
    __jsbToast() {},
    confirm(message) {
      confirmMessages.push(message);
      return typeof confirmHandler === "function" ? confirmHandler(message) : false;
    }
  };
  context.global = context;
  const instrumented = source.replace(
    "  global.__jsbSliceTool = api;",
    "  global.__jsbSliceTool = { ...api, stitchBatch, refreshBatchTile, retryBatchRead, connectBatchMonitor, activeBatches };"
  );
  vm.runInNewContext(instrumented, context, { filename: "sliceTool.js" });
  return {
    tool: context.__jsbSliceTool,
    messages,
    elements,
    body,
    confirmMessages,
    canvasDraws,
    canvas,
    setSelectedNodes(nodes) { currentSelection = nodes; },
    dispatchDocumentEvent(type, target) {
      for (const listener of documentListeners.get(type) || []) listener({ target });
    }
  };
}

function selectedImageNode(id, { width = 64, height = 64, image = true } = {}) {
  const preview = image ? [{ currentSrc: `data:image/png;base64,${id}`, src: `data:image/png;base64,${id}`, naturalWidth: width, naturalHeight: height, alt: id }] : [];
  return {
    getAttribute(name) { return name === "data-id" ? id : null; },
    getBoundingClientRect() { return { left: 0, top: 0 }; },
    querySelectorAll() { return preview; },
    querySelector() { return null; }
  };
}

function batchWith(...tiles) {
  return { tiles: tiles.map(([taskId, row, column]) => ({ taskId, row, column })) };
}

function completedSnapshot(images, extra = {}) {
  return {
    status: "completed",
    lastRunId: "run-1",
    lastDeliveryId: "delivery-1",
    images,
    ...extra
  };
}

test("single candidate remains eligible for automatic stitching", () => {
  const helpers = loadBatchResultHelpers();
  const batch = batchWith(["task-1", 0, 0]);
  const snapshots = new Map([["task-1", completedSnapshot([{ assetId: "asset-1", base64: "YQ==", mimeType: "image/png" }])]]);
  const resolution = helpers.resolveBatchResults(batch, snapshots, new Map());

  assert.equal(resolution.kind, "ready");
  assert.equal(resolution.chosen.length, 1);
  assert.equal(resolution.chosen[0].identity.assetId, "asset-1");
});

test("multiple candidates pause for explicit choice without choosing the first", () => {
  const helpers = loadBatchResultHelpers();
  const batch = batchWith(["task-1", 0, 0]);
  const snapshots = new Map([["task-1", completedSnapshot([
    { assetId: "asset-1", base64: "YQ==", mimeType: "image/png" },
    { assetId: "asset-2", base64: "Yg==", mimeType: "image/png" }
  ])]]);
  const resolution = helpers.resolveBatchResults(batch, snapshots, new Map());

  assert.equal(resolution.kind, "choose");
  assert.equal(resolution.ambiguous.length, 1);
  assert.equal(resolution.chosen.length, 0);
  assert.equal(resolution.ambiguous[0].candidates.length, 2);
});

test("a selected non-first candidate carries its current run, delivery, and asset identity", () => {
  const helpers = loadBatchResultHelpers();
  const batch = batchWith(["task-1", 0, 0]);
  const snapshots = new Map([["task-1", completedSnapshot([
    { assetId: "asset-1", base64: "YQ==", mimeType: "image/png" },
    { assetId: "asset-2", base64: "Yg==", mimeType: "image/png" }
  ])]]);
  const selected = new Map([["task-1", { assetId: "asset-2", runId: "run-1", deliveryId: "delivery-1" }]]);
  const resolution = helpers.resolveBatchResults(batch, snapshots, selected);

  assert.equal(resolution.kind, "ready");
  assert.equal(resolution.chosen[0].candidate.assetId, "asset-2");
  assert.deepEqual(JSON.parse(JSON.stringify(resolution.chosen[0].identity)), {
    taskId: "task-1",
    runId: "run-1",
    deliveryId: "delivery-1",
    assetId: "asset-2"
  });
});

test("explicitly confirming a non-first picker choice sends that asset to batch completion", async () => {
  const snapshot = completedSnapshot([
    { assetId: "asset-1", base64: "YQ==", mimeType: "image/png" },
    { assetId: "asset-2", base64: "Yg==", mimeType: "image/png" }
  ]);
  const { tool, messages, elements } = loadStitchTool(snapshot);
  const tile = { taskId: "task-1", row: 0, column: 0, rect: { x: 0, y: 0, width: 64, height: 64 } };
  const state = {
    batch: { id: "batch-1", projectId: "project-1", tiles: [tile] },
    images: new Map(),
    selectedResults: new Map(),
    choiceUrls: [],
    stitching: false,
    blocked: false,
    completed: false,
    cancelled: false
  };

  await tool.stitchBatch(state);
  const radios = elements.filter((element) => element.type === "radio");
  assert.equal(radios.length, 2);
  radios[1].checked = true;
  radios[1].listeners.change();
  const confirm = elements.find((element) => element.textContent === "确认选择并合成");
  assert.equal(confirm.disabled, false);
  confirm.listeners.click();
  await new Promise((resolve) => setImmediate(resolve));

  const completion = messages.find((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH");
  assert.ok(completion);
  assert.deepEqual(JSON.parse(JSON.stringify(completion.tileResults)), [{
    taskId: "task-1",
    runId: "run-1",
    deliveryId: "delivery-1",
    assetId: "asset-2"
  }]);
  assert.equal(state.completed, true);
});

test("multi-result stitch entry displays previews and waits for an explicit choice", async () => {
  const snapshot = completedSnapshot([
    { assetId: "asset-1", base64: "YQ==", mimeType: "image/png" },
    { assetId: "asset-2", base64: "Yg==", mimeType: "image/png" }
  ]);
  const { tool, messages, elements } = loadStitchTool(snapshot);
  const tile = { taskId: "task-1", row: 0, column: 0, rect: { x: 0, y: 0, width: 64, height: 64 } };
  const state = {
    batch: { id: "batch-1", projectId: "project-1", tiles: [tile] },
    images: new Map(),
    selectedResults: new Map(),
    choiceUrls: [],
    stitching: false,
    blocked: false,
    completed: false,
    cancelled: false
  };

  await tool.stitchBatch(state);

  assert.equal(messages.some((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH"), false);
  assert.equal(state.completed, false);
  assert.ok(state.choiceElement);
  assert.equal(elements.filter((element) => element.tagName === "IMG").length, 2);
  assert.equal(elements.filter((element) => element.type === "radio" && element.checked).length, 0);
  assert.equal(elements.find((element) => element.textContent === "确认选择并合成")?.disabled, true);
});

function nearMismatchBatch({ reverseTileOrder = false } = {}) {
  const orderedTiles = [
    { taskId: "task-1", row: 0, column: 0, rect: { x: 0, y: 0, width: 100, height: 100 } },
    { taskId: "task-2", row: 0, column: 1, rect: { x: 100, y: 0, width: 100, height: 100 } }
  ];
  const tiles = reverseTileOrder ? [...orderedTiles].reverse() : orderedTiles;
  const responseByTaskId = new Map([
    ["task-1", { accepted: true, tile: completedSnapshot([{ assetId: "asset-1", base64: "YQ==", mimeType: "image/png" }]) }],
    ["task-2", { accepted: true, tile: completedSnapshot([{ assetId: "asset-2", base64: "Yg==", mimeType: "image/png" }]) }]
  ]);
  const responses = tiles.map((tile) => responseByTaskId.get(tile.taskId));
  const state = {
    batch: { id: "batch-1", projectId: "project-1", tiles },
    images: new Map(),
    selectedResults: new Map(),
    choiceUrls: [],
    stitching: false,
    blocked: false,
    completed: false,
    cancelled: false
  };
  return { responses, state };
}

test("minor result size differences require confirmation and then resize to grid cells", async () => {
  const policy = loadSlicePolicy();
  const { responses, state } = nearMismatchBatch();
  const { tool, messages, confirmMessages, canvasDraws, canvas } = loadStitchTool(responses, undefined, {
    buildStitchLayout: policy.buildStitchLayout,
    confirmHandler: () => true,
    decodedSizes: [{ width: 100, height: 100 }, { width: 104, height: 100 }]
  });

  await tool.stitchBatch(state);

  assert.equal(confirmMessages.length, 1);
  assert.match(confirmMessages[0], /轻微缩放/);
  assert.match(confirmMessages[0], /4px\/边/);
  assert.match(confirmMessages[0], /目标网格/);
  assert.equal(canvas.width, 200);
  assert.equal(canvas.height, 100);
  assert.deepEqual(JSON.parse(JSON.stringify(canvasDraws.map((draw) => draw.slice(1)))), [
    [0, 0, 100, 100],
    [100, 0, 100, 100]
  ]);
  assert.ok(messages.some((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH"));
  assert.equal(state.completed, true);
});

test("manual batch stitching confirms the same resize and maps images by row and column", async () => {
  const policy = loadSlicePolicy();
  const { responses, state } = nearMismatchBatch({ reverseTileOrder: true });
  state.runManualCompose = true;
  const { tool, messages, confirmMessages, canvasDraws, canvas } = loadStitchTool(responses, undefined, {
    buildStitchLayout: policy.buildStitchLayout,
    confirmHandler: () => true,
    decodedSizes: [
      { width: 104, height: 100, id: "task-2" },
      { width: 100, height: 100, id: "task-1" }
    ]
  });

  await tool.stitchBatch(state);

  assert.equal(confirmMessages.length, 1);
  assert.match(confirmMessages[0], /轻微缩放/);
  assert.equal(canvas.width, 200);
  assert.equal(canvas.height, 100);
  assert.deepEqual(JSON.parse(JSON.stringify(canvasDraws.map(([image, ...args]) => [image.id, ...args]))), [
    ["task-1", 0, 0, 100, 100],
    ["task-2", 100, 0, 100, 100]
  ]);
  assert.ok(messages.some((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH"));
  assert.equal(state.completed, true);
});

test("declining a manual batch resize does not persist a composite", async () => {
  const policy = loadSlicePolicy();
  const { responses, state } = nearMismatchBatch();
  state.runManualCompose = true;
  const { tool, messages, confirmMessages, canvasDraws } = loadStitchTool(responses, undefined, {
    buildStitchLayout: policy.buildStitchLayout,
    confirmHandler: () => false,
    decodedSizes: [{ width: 100, height: 100 }, { width: 102, height: 100 }]
  });

  await tool.stitchBatch(state);

  assert.equal(confirmMessages.length, 1);
  assert.equal(messages.some((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH"), false);
  assert.equal(canvasDraws.length, 0);
  assert.equal(state.completed, false);
  assert.match(state.lastStatus, /已取消.*原始.*保留/);
});

test("manual batch stitching still blocks results more than four pixels off", async () => {
  const policy = loadSlicePolicy();
  const { responses, state } = nearMismatchBatch();
  state.runManualCompose = true;
  const { tool, messages, confirmMessages, canvasDraws } = loadStitchTool(responses, undefined, {
    buildStitchLayout: policy.buildStitchLayout,
    confirmHandler: () => true,
    decodedSizes: [{ width: 100, height: 100 }, { width: 105, height: 100 }]
  });

  await tool.stitchBatch(state);

  assert.equal(confirmMessages.length, 0);
  assert.equal(messages.some((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH"), false);
  assert.equal(canvasDraws.length, 0);
  assert.equal(state.completed, false);
  assert.match(state.lastStatus, /超过 4 ?px\/边/);
});

test("declining a minor result size adjustment does not persist a composite", async () => {
  const policy = loadSlicePolicy();
  const { responses, state } = nearMismatchBatch();
  const { tool, messages, confirmMessages, canvasDraws } = loadStitchTool(responses, undefined, {
    buildStitchLayout: policy.buildStitchLayout,
    confirmHandler: () => false,
    decodedSizes: [{ width: 100, height: 100 }, { width: 102, height: 100 }]
  });

  await tool.stitchBatch(state);

  assert.equal(confirmMessages.length, 1);
  assert.equal(messages.some((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH"), false);
  assert.equal(canvasDraws.length, 0);
  assert.equal(state.completed, false);
  assert.equal(state.blocked, true);
  assert.match(state.lastStatus, /已取消自动合成.*原始.*保留/);
});

test("result size differences above four pixels are blocked without a confirmation prompt", async () => {
  const policy = loadSlicePolicy();
  const { responses, state } = nearMismatchBatch();
  const { tool, messages, confirmMessages, canvasDraws } = loadStitchTool(responses, undefined, {
    buildStitchLayout: policy.buildStitchLayout,
    confirmHandler: () => true,
    decodedSizes: [{ width: 100, height: 100 }, { width: 105, height: 100 }]
  });

  await tool.stitchBatch(state);

  assert.equal(confirmMessages.length, 0);
  assert.equal(messages.some((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH"), false);
  assert.equal(canvasDraws.length, 0);
  assert.equal(state.completed, false);
  assert.equal(state.blocked, true);
  assert.match(state.lastStatus, /超过 4 ?px\/边/);
});

test("cancelled batches cannot resolve to or continue stitching", () => {
  const helpers = loadBatchResultHelpers();
  const batch = batchWith(["task-1", 0, 0]);
  const snapshots = new Map([["task-1", completedSnapshot([{ assetId: "asset-1", base64: "YQ==" }])]]);
  const resolution = helpers.resolveBatchResults(batch, snapshots, new Map(), true);

  assert.equal(resolution.kind, "cancelled");
  assert.equal(helpers.isBatchStitchAllowed({ cancelled: true, stitching: false, blocked: false, completed: false }), false);
  const stitch = sourceBetween("  async function stitchBatch(state)", "\n  async function refreshBatchTile(");
  assert.match(stitch, /isBatchStitchAllowed\(state\)/);
});

test("completed tile without an image gets a location-specific status", () => {
  const helpers = loadBatchResultHelpers();
  const batch = batchWith(["task-1", 1, 2]);
  const snapshots = new Map([["task-1", completedSnapshot([])]]);
  const resolution = helpers.resolveBatchResults(batch, snapshots, new Map());

  assert.equal(resolution.kind, "missing");
  assert.match(helpers.batchResultStatus(batch, snapshots, resolution), /第 2 行第 3 列.*完成.*没有可用图片结果.*无法合成/);
});

test("retry button rereads a failed tile and restores the multi-result chooser", async () => {
  const snapshot = completedSnapshot([
    { assetId: "asset-1", base64: "YQ==", mimeType: "image/png" },
    { assetId: "asset-2", base64: "Yg==", mimeType: "image/png" }
  ]);
  const { tool, messages, elements } = loadStitchTool([
    { accepted: false, error: "temporary read error" },
    { accepted: true, tile: snapshot }
  ]);
  const tile = { taskId: "task-1", row: 0, column: 0, rect: { x: 0, y: 0, width: 64, height: 64 } };
  const state = {
    batch: { id: "batch-1", projectId: "project-1", tiles: [tile] },
    tileSnapshots: new Map(),
    images: new Map(),
    selectedResults: new Map(),
    choiceUrls: [],
    readErrors: new Map(),
    readRetryAvailable: false,
    readRetryInProgress: false,
    stitching: false,
    blocked: false,
    completed: false,
    cancelled: false
  };
  const panelElements = new Map();
  const panel = {
    querySelector(selector) {
      if (!panelElements.has(selector)) panelElements.set(selector, {});
      return panelElements.get(selector);
    }
  };
  const status = {};
  const retry = {};
  tool.connectBatchMonitor({ panel, status, retry }, state);

  await tool.refreshBatchTile(state, tile);
  assert.equal(retry.hidden, false);
  assert.equal(retry.disabled, false);
  assert.equal(typeof retry.onclick, "function");
  assert.match(status.textContent, /第 1 行第 1 列.*temporary read error/);

  retry.onclick();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(messages.filter((message) => message.type === "GET_SLICE_REFINEMENT_TILE").length, 2);
  assert.ok(state.choiceElement, "successful reread should reopen the candidate chooser");
  assert.equal(elements.filter((element) => element.tagName === "IMG").length, 2);
  assert.equal(retry.hidden, true);
  assert.match(status.textContent, /等待逐格选择并确认/);
  assert.equal(messages.some((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH"), false);
});

test("stitch rejection after a newer tile run exposes retry and rereads the current result", async () => {
  const oldSnapshot = completedSnapshot([{ assetId: "asset-old", base64: "YQ==", mimeType: "image/png" }]);
  const newSnapshot = completedSnapshot([{ assetId: "asset-new", base64: "Yg==", mimeType: "image/png" }], {
    lastRunId: "run-2",
    lastDeliveryId: "delivery-2"
  });
  let rejectFirstCompletion;
  let completeCalls = 0;
  const { tool, messages } = loadStitchTool([
    { accepted: true, tile: oldSnapshot },
    { accepted: true, tile: newSnapshot },
    { accepted: true, tile: newSnapshot },
    { accepted: true, tile: newSnapshot }
  ], (message) => {
    if (message.type !== "COMPLETE_SLICE_REFINEMENT_BATCH") return Promise.resolve({ accepted: true });
    completeCalls += 1;
    if (completeCalls === 1) {
      return new Promise((resolve) => { rejectFirstCompletion = resolve; });
    }
    return Promise.resolve({ accepted: true });
  });
  const tile = { taskId: "task-1", row: 0, column: 0, rect: { x: 0, y: 0, width: 64, height: 64 } };
  const state = {
    batch: { id: "batch-1", projectId: "project-1", tiles: [tile] },
    tileSnapshots: new Map(),
    images: new Map(),
    selectedResults: new Map(),
    readErrors: new Map(),
    readRetryAvailable: false,
    readRetryInProgress: false,
    stitching: false,
    blocked: false,
    completed: false,
    cancelled: false
  };

  const firstStitch = tool.stitchBatch(state);
  for (let attempts = 0; !rejectFirstCompletion && attempts < 20; attempts += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(typeof rejectFirstCompletion, "function", "initial stitch should reach persistence");

  await tool.refreshBatchTile(state, tile);
  assert.equal(completeCalls, 1, "the in-flight stitch should suppress a concurrent stitch attempt");
  rejectFirstCompletion({ accepted: false, error: "tile result changed" });
  await firstStitch;

  assert.equal(state.completed, false);
  assert.equal(state.readRetryAvailable, true, "a rejected stale completion should expose the existing reread action");

  await tool.retryBatchRead(state);
  assert.equal(completeCalls, 2, `${state.lastStatus}; messages=${messages.map((message) => message.type).join(",")}`);
  assert.equal(state.completed, true);
  assert.equal(messages.filter((message) => message.type === "GET_SLICE_REFINEMENT_TILE").length, 4);
});

test("unfinished tasks report completed tile count and are never merged early", () => {
  const helpers = loadBatchResultHelpers();
  const batch = batchWith(["task-1", 0, 0], ["task-2", 0, 1]);
  const snapshots = new Map([
    ["task-1", completedSnapshot([{ assetId: "asset-1", base64: "YQ==" }])],
    ["task-2", { status: "running" }]
  ]);
  const resolution = helpers.resolveBatchResults(batch, snapshots, new Map());

  assert.equal(resolution.kind, "pending");
  assert.match(helpers.batchResultStatus(batch, snapshots, resolution), /已完成 1\/2 格/);
  assert.match(helpers.batchResultStatus(batch, snapshots, resolution), /暂不合成/);
});

test("active batches take precedence over source validation and canvas selection refreshes the panel", () => {
  const panel = sourceBetween("  function openPanel()", "\n  function ensureToolbarButton(");
  assert.match(panel, /const activeBatch = activeBatchForCurrentProject\(\);\s*if \(activeBatch\) return openBatchMonitor\(activeBatch\);\s*let source;[\s\S]*?source = collectSelectedSource\(\)/);
  assert.match(panel, /addEventListener\("pointerup", updateAfterCanvasSelection, true\)/);
  assert.match(panel, /addEventListener\("keyup", updateAfterCanvasSelection, true\)/);
});

test("ordinary slice panel keeps manual compose visible and tracks usable canvas selections", async () => {
  const { tool, body, setSelectedNodes, dispatchDocumentEvent } = loadStitchTool({}, undefined, {
    selectedNodes: [selectedImageNode("image-1")]
  });
  tool.openPanel();

  let panel = body.querySelector("[data-jsb-slice-panel]");
  let manual = panel?.querySelector(".jsb-slice-panel__manual-selected");
  let manualHint = panel?.querySelector(".jsb-slice-panel__manual-selected-hint");
  assert.ok(manual, "regular slice panel should provide a manual compose entry");
  assert.equal(manual.textContent, "手动合成所选图片");
  assert.equal(manual.hidden, false);
  assert.equal(manual.disabled, true);
  assert.match(manualHint.textContent, /请先多选至少 2 张图片或结果节点/);

  setSelectedNodes([selectedImageNode("image-1"), selectedImageNode("not-an-image", { image: false })]);
  const canvasTarget = { closest: (selector) => selector.includes(".react-flow__node") ? {} : null };
  dispatchDocumentEvent("pointerup", canvasTarget);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(manual.disabled, true, "selected nodes without readable images do not count toward availability");
  assert.match(manualHint.textContent, /请先多选至少 2 张图片或结果节点/);

  setSelectedNodes([selectedImageNode("image-1"), selectedImageNode("image-2")]);
  dispatchDocumentEvent("pointerup", canvasTarget);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(manual.disabled, false);
  assert.match(manualHint.textContent, /已选 2 张可用图片或结果节点/);

  setSelectedNodes([selectedImageNode("image-1")]);
  dispatchDocumentEvent("keyup", canvasTarget);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(manual.disabled, true);
  assert.match(manualHint.textContent, /请先多选至少 2 张图片或结果节点/);

  setSelectedNodes([selectedImageNode("image-1"), selectedImageNode("image-2")]);
  dispatchDocumentEvent("pointerup", canvasTarget);
  await new Promise((resolve) => setTimeout(resolve, 5));
  manual.onclick();
  panel = body.querySelector("[data-jsb-slice-panel]");
  assert.equal(panel.querySelector(".jsb-slice-panel__manual-assignments").hidden, false);
  assert.equal(panel.querySelector(".jsb-slice-panel__run").textContent, "拼接所选图片");
});

test("direct multi-selection still opens the existing per-cell assignment panel", () => {
  const { tool, body } = loadStitchTool({}, undefined, {
    selectedNodes: [selectedImageNode("image-1"), selectedImageNode("image-2")]
  });

  tool.openPanel();

  const panel = body.querySelector("[data-jsb-slice-panel]");
  assert.equal(panel.querySelector(".jsb-slice-panel__manual-assignments").hidden, false);
  assert.equal(panel.querySelector(".jsb-slice-panel__run").textContent, "拼接所选图片");
});

test("batch monitor exposes the current-batch takeover action and the creation callback connects it", () => {
  const { tool } = loadStitchTool({});
  const controls = new Map();
  const panel = {
    querySelector(selector) {
      if (!controls.has(selector)) controls.set(selector, { hidden: false, disabled: false, textContent: "" });
      return controls.get(selector);
    }
  };
  const state = {
    batch: { id: "batch-1", projectId: "project-1", tiles: [] },
    stitching: false,
    manualStitching: false,
    finalizing: false,
    saveOutcomeUnknown: false,
    completed: false,
    cancelled: false
  };
  const manual = controls.get(".jsb-slice-panel__manual-batch") || { hidden: true, disabled: true, textContent: "" };
  tool.connectBatchMonitor({ panel, manual }, state);

  assert.equal(manual.hidden, false);
  assert.equal(manual.textContent, "手动合成当前批次");
  assert.equal(manual.disabled, false);
  assert.equal(typeof manual.onclick, "function");
  assert.match(manual.onclick.toString(), /state\.manualComposeRequested = true/);
  assert.match(manual.onclick.toString(), /state\.runManualCompose = true/);
  state.stitching = true;
  state.onStatus("automatic stitch in progress");
  assert.equal(manual.disabled, true, "the takeover action is disabled during an automatic stitch");
  state.stitching = false;
  state.cancelled = true;
  state.onStatus("batch cancelled");
  assert.equal(manual.disabled, true, "cancelled batches cannot be manually stitched");

  const callback = sourceBetween("        onBatchCreated(state) {", "\n        }\n      };\n      let cancelled = false;");
  assert.match(callback, /connectManualBatchAction\(ui\.manual, state\)/);
});
