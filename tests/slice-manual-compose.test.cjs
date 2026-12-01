const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const policyPath = path.join(__dirname, "..", "renderer", "canvas", "slicePolicy.js");
const sliceToolPath = path.join(__dirname, "..", "renderer", "canvas", "sliceTool.js");
const batchPolicyPath = path.join(__dirname, "..", "renderer", "canvas", "sliceBatchPolicy.js");

function loadPolicy() {
  const source = fs.readFileSync(policyPath, "utf8");
  const context = { __jsbPolicyUtils: { sanitizeFilename: (value) => String(value || "file") } };
  vm.runInNewContext(source, context, { filename: "slicePolicy.js" });
  return context.__jsbSlicePolicy;
}

function loadManualBatchResolver() {
  const source = fs.readFileSync(sliceToolPath, "utf8");
  const start = source.indexOf("  function tileCandidateImages(");
  const end = source.indexOf("\n  async function readPersistedTile(", start);
  assert.ok(start >= 0 && end > start, "batch result resolver must be present");
  const locationStart = source.indexOf("  function tileLocation(");
  const locationEnd = source.indexOf("\n  function tileCandidateImages(", locationStart);
  const context = {};
  vm.runInNewContext(`${source.slice(locationStart, locationEnd)}\n${source.slice(start, end)}\nglobalThis.api = { resolveBatchResults }`, context);
  return context.api.resolveBatchResults;
}

function loadBatchPolicy() {
  const source = fs.readFileSync(batchPolicyPath, "utf8");
  const context = {};
  vm.runInNewContext(source, context, { filename: "sliceBatchPolicy.js" });
  return context.__jsbSliceBatchPolicy;
}

function loadManualRenderer({ failDecode = false, failExport = false, confirmHandler = () => true, dimensions = { a: [3, 2], b: [2, 1], c: [2, 3] } } = {}) {
  const source = fs.readFileSync(sliceToolPath, "utf8");
  const start = source.indexOf("  async function renderManualCompose(");
  const end = source.indexOf("\n  function triggerDownload(", start);
  assert.ok(start >= 0 && end > start, "manual image renderer must be present");
  const draws = [];
  const confirmMessages = [];
  const canvas = { width: 0, height: 0 };
  let canvasCreations = 0;
  let exportCalls = 0;
  const context2d = {
    clearRect(...args) { this.cleared = args; },
    drawImage(...args) { draws.push(args); }
  };
  canvas.getContext = () => context2d;
  const context = {
    BATCH_CANVAS_EXPORT_TIMEOUT_MS: 60000,
    Blob,
    Uint8Array,
    File: class extends Blob {
      constructor(parts, name, options) { super(parts, options); this.name = name; }
    },
    __jsbSlicePolicy: loadPolicy(),
    __jsbPolicyUtils: { sanitizeFilename: (value) => value },
    document: { createElement(name) { assert.equal(name, "canvas"); canvasCreations += 1; return canvas; } },
    async readSourceBlob(src) { return new Blob([src]); },
    async decodeImage(blob) {
      if (failDecode) throw new Error("decode failed");
      const id = await blob.text();
      const size = dimensions[id];
      return { id, width: size[0], height: size[1], close() {} };
    },
    confirm(message) {
      confirmMessages.push(message);
      return confirmHandler(message);
    },
    throwIfAborted() {},
    async canvasBlob(_canvas, mimeType) {
      exportCalls += 1;
      if (failExport) throw new Error("export failed");
      return new Blob(["png"], { type: mimeType });
    },
    timestamp() { return "stamp"; }
  };
  context.global = context;
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.api = renderManualCompose`, context);
  return { renderManualCompose: context.api, canvas, draws, context2d, confirmMessages, get canvasCreations() { return canvasCreations; }, get exportCalls() { return exportCalls; } };
}

function loadManualComposePanel() {
  const source = fs.readFileSync(sliceToolPath, "utf8");
  const start = source.indexOf("  function openManualComposePanel(");
  const end = source.indexOf("\n  function openPanel(", start);
  assert.ok(start >= 0 && end > start, "manual compose panel handler must be present");
  const selects = [];
  let insertCalls = 0;
  const element = (extra = {}) => ({
    hidden: false,
    disabled: false,
    textContent: "",
    value: "",
    addEventListener() {},
    ...extra
  });
  const ui = {
    outputs: element(),
    refinementOptions: element(),
    aiHint: element(),
    manualSelected: element(),
    manualSelectedHint: element(),
    manualAssignments: element({ querySelectorAll: () => selects }),
    hint: element(),
    rows: element({ value: "1" }),
    columns: element({ value: "2" }),
    status: element(),
    run: element(),
    cancel: element(),
    panel: element()
  };
  const context = {
    AbortController,
    __jsbSlicePolicy: {
      normalizeGrid: () => ({ count: 2 }),
      planManualCompose: () => ({ ok: true, width: 5, height: 2 })
    },
    createPanel: () => ui,
    populateManualAssignments(_ui, sources) {
      selects.splice(0, selects.length, ...sources.map((source, index) => ({
        value: `0:${index}`,
        dataset: { imageId: source.id }
      })));
      return true;
    },
    async renderManualCompose() { return null; },
    throwIfAborted() {},
    planSliceLayoutForSource() { throw new Error("declined compose must not plan a saved node"); },
    async insertFilesAsNodes() { insertCalls += 1; return [{ id: "unexpected" }]; },
    toast() {}
  };
  context.global = context;
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.api = openManualComposePanel`, context);
  return {
    openManualComposePanel: context.api,
    ui,
    get insertCalls() { return insertCalls; }
  };
}

function loadManualBatchStitcher() {
  const source = fs.readFileSync(sliceToolPath, "utf8");
  const messages = [];
  const draws = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext() { return { clearRect() {}, drawImage(...args) { draws.push(args); } }; },
    toBlob(callback, mimeType) { callback(new Blob(["manual"], { type: mimeType })); }
  };
  const body = { append() {} };
  const document = {
    readyState: "loading",
    body,
    documentElement: body,
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(name) { assert.equal(name, "canvas"); return canvas; }
  };
  const context = {
    Blob,
    Uint8Array,
    Date,
    URL,
    document,
    setTimeout,
    clearTimeout,
    atob: (value) => Buffer.from(value, "base64").toString("binary"),
    btoa: (value) => Buffer.from(value, "binary").toString("base64"),
    createImageBitmap: async () => ({ width: 3, height: 2, close() {} }),
    chrome: { runtime: { sendMessage(message) {
      messages.push(message);
      if (message.type === "GET_SLICE_REFINEMENT_TILE") {
        return Promise.resolve({ accepted: true, tile: {
          status: "running",
          lastRunId: "run-1",
          lastDeliveryId: "delivery-1",
          assetId: "asset-1",
          images: [{ assetId: "asset-1", base64: "YQ==", mimeType: "image/png" }]
        } });
      }
      return Promise.resolve({ accepted: true });
    } } },
    __jsbSliceBatchPolicy: { resolveProjectId: () => "project-1" },
    __jsbSlicePolicy: loadPolicy(),
    __jsbPolicyUtils: { sanitizeFilename: (value) => value },
    __jsbToast() {}
  };
  context.global = context;
  const instrumented = source.replace(
    "  global.__jsbSliceTool = api;",
    "  global.__jsbSliceTool = { ...api, stitchBatch };"
  );
  vm.runInNewContext(instrumented, context, { filename: "sliceTool.js" });
  return { tool: context.__jsbSliceTool, messages, canvas, draws };
}

test("manual compose defaults to top-to-bottom, left-to-right and uses original pixels", () => {
  const policy = loadPolicy();
  assert.equal(typeof policy.planManualCompose, "function", "manual compose layout policy must be available");

  const plan = policy.planManualCompose({
    rows: 2,
    cols: 2,
    images: [
      { id: "bottom-right", x: 210, y: 110, width: 70, height: 90 },
      { id: "top-right", x: 110, y: 10, width: 100, height: 60 },
      { id: "bottom-left", x: 10, y: 110, width: 120, height: 40 },
      { id: "top-left", x: 10, y: 10, width: 100, height: 50 }
    ]
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.width, 220);
  assert.equal(plan.height, 150);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.cells)), [
    { id: "top-left", row: 0, column: 0, x: 0, y: 0, width: 100, height: 50 },
    { id: "top-right", row: 0, column: 1, x: 120, y: 0, width: 100, height: 60 },
    { id: "bottom-left", row: 1, column: 0, x: 0, y: 60, width: 120, height: 40 },
    { id: "bottom-right", row: 1, column: 1, x: 120, y: 60, width: 70, height: 90 }
  ]);
});

test("manual compose honors explicit cell reassignment and rejects incomplete or invalid grids", () => {
  const policy = loadPolicy();
  assert.equal(typeof policy.planManualCompose, "function", "manual compose layout policy must be available");
  const images = [
    { id: "a", x: 0, y: 0, width: 20, height: 30 },
    { id: "b", x: 0, y: 1, width: 40, height: 10 }
  ];

  const reassigned = policy.planManualCompose({
    rows: 1,
    cols: 2,
    images,
    assignments: [{ id: "a", row: 0, column: 1 }, { id: "b", row: 0, column: 0 }]
  });
  assert.deepEqual(JSON.parse(JSON.stringify(reassigned.cells.map(({ id, row, column }) => ({ id, row, column })))), [
    { id: "b", row: 0, column: 0 },
    { id: "a", row: 0, column: 1 }
  ]);
  assert.equal(policy.planManualCompose({ rows: 2, cols: 2, images }).ok, false);
  assert.equal(policy.planManualCompose({ rows: 1, cols: 2, images: [{ ...images[0], width: 0 }, images[1]] }).ok, false);
  assert.equal(policy.planManualCompose({ rows: 1, cols: 2, images, assignments: [{ id: "a", row: 0, column: 0 }, { id: "a", row: 0, column: 1 }] }).ok, false);
});

test("manual compose requests confirmation only for images within four pixels in both dimensions", () => {
  const policy = loadPolicy();
  const assignments = [{ id: "a", row: 0, column: 0 }, { id: "b", row: 0, column: 1 }];
  const smallInput = {
    rows: 1,
    cols: 2,
    images: [{ id: "a", x: 0, y: 0, width: 3, height: 2 }, { id: "b", x: 1, y: 0, width: 2, height: 1 }],
    assignments
  };
  const smallPlan = policy.planManualCompose(smallInput);

  assert.equal(smallPlan.requiresResizeConfirmation, true);
  assert.deepEqual(JSON.parse(JSON.stringify(smallPlan.resizeAdjustments)), [{
    id: "b",
    row: 0,
    column: 1,
    resultWidth: 2,
    resultHeight: 1,
    targetWidth: 2,
    targetHeight: 2,
    differenceWidth: 0,
    differenceHeight: 1
  }]);
  assert.equal(policy.planManualCompose({ ...smallInput, allowMinorResize: true }).requiresResizeConfirmation, false);
  assert.equal(policy.planManualCompose({
    rows: 1,
    cols: 2,
    images: [{ id: "a", x: 0, y: 0, width: 3, height: 8 }, { id: "b", x: 1, y: 0, width: 2, height: 3 }],
    assignments
  }).requiresResizeConfirmation, false, "a difference above four pixels in either dimension keeps the original size");
});

test("manual batch compose accepts usable current results while a tile is still marked processing", () => {
  const resolveBatchResults = loadManualBatchResolver();
  const batch = { tiles: [{ taskId: "task-1", row: 0, column: 0 }] };
  const snapshots = new Map([[
    "task-1",
    { status: "running", lastRunId: "run-1", lastDeliveryId: "delivery-1", images: [{ assetId: "asset-1", base64: "YQ==", mimeType: "image/png" }] }
  ]]);

  const resolution = resolveBatchResults(batch, snapshots, new Map(), false, { allowIncomplete: true });

  assert.equal(resolution.kind, "ready");
  assert.equal(resolution.chosen[0].tile.row, 0);
  assert.equal(resolution.chosen[0].tile.column, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(resolution.chosen[0].identity)), {
    taskId: "task-1", runId: "run-1", deliveryId: "delivery-1", assetId: "asset-1"
  });
});

test("manual batch compose keeps the existing multi-result chooser and current-identity guard", () => {
  const resolveBatchResults = loadManualBatchResolver();
  const batch = { tiles: [{ taskId: "task-1", row: 1, column: 0 }] };
  const snapshots = new Map([[
    "task-1",
    {
      status: "failed",
      lastRunId: "run-1",
      lastDeliveryId: "delivery-1",
      images: [
        { assetId: "asset-1", base64: "YQ==", mimeType: "image/png" },
        { assetId: "asset-2", base64: "Yg==", mimeType: "image/png" }
      ]
    }
  ]]);

  const chooser = resolveBatchResults(batch, snapshots, new Map(), false, { allowIncomplete: true });
  const selected = resolveBatchResults(batch, snapshots, new Map([[
    "task-1", { assetId: "asset-2", runId: "run-1", deliveryId: "delivery-1" }
  ]]), false, { allowIncomplete: true });
  const stale = resolveBatchResults(batch, snapshots, new Map([[
    "task-1", { assetId: "asset-2", runId: "run-old", deliveryId: "delivery-1" }
  ]]), false, { allowIncomplete: true });

  assert.equal(chooser.kind, "choose");
  assert.equal(chooser.choiceTiles[0].tile.row, 1);
  assert.equal(selected.kind, "ready");
  assert.equal(selected.requiresConfirmation, true);
  assert.equal(selected.chosen[0].identity.assetId, "asset-2");
  assert.equal(stale.kind, "stale");
});

test("failed batch snapshots expose only result assets matching the task's current run and delivery", () => {
  const policy = loadBatchPolicy();
  const batch = {
    id: "batch-1", projectId: "project-1", sourceNodeId: "source-1", sourceWidth: 20, sourceHeight: 10,
    rows: 1, cols: 1, tiles: [{ taskId: "task-1", sliceNodeId: "slice-1", row: 0, column: 0, rect: { x: 0, y: 0, width: 20, height: 10 } }]
  };
  const project = {
    id: "project-1",
    sliceRefinementBatches: [batch],
    graph: { nodes: [
      { id: "task-1", kind: "task", status: "failed", lastRunId: "run-1", lastDeliveryId: "delivery-1" },
      { id: "current", kind: "result", taskId: "task-1", runId: "run-1", deliveryId: "delivery-1", assetId: "asset-1" },
      { id: "stale", kind: "result", taskId: "task-1", runId: "run-old", deliveryId: "delivery-old", assetId: "asset-old" }
    ] }
  };

  const snapshot = policy.getTileSnapshot(project, "batch-1", "task-1");

  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.assetIds)), ["asset-1"]);
});

test("manual renderer confirms and stretches a small result to fill its target cell", async () => {
  const harness = loadManualRenderer();
  const output = await harness.renderManualCompose([
    { id: "a", src: "a", title: "a", x: 0, y: 0, width: 3, height: 2 },
    { id: "b", src: "b", title: "b", x: 1, y: 0, width: 2, height: 1 }
  ], 1, 2, [{ id: "a", row: 0, column: 0 }, { id: "b", row: 0, column: 1 }]);

  assert.equal(harness.canvas.width, 5);
  assert.equal(harness.canvas.height, 2);
  assert.deepEqual(harness.context2d.cleared, [0, 0, 5, 2]);
  assert.equal(harness.confirmMessages.length, 1);
  assert.match(harness.confirmMessages[0], /b.*2×1 → 2×2/);
  assert.deepEqual(harness.draws.map((args) => args.slice(1)), [[0, 0], [3, 0, 2, 2]]);
  assert.equal(harness.draws[0].length, 3, "images without a size adjustment keep their natural dimensions");
  assert.equal(harness.draws[1].length, 5, "confirmed minor adjustments fill the target cell");
  assert.equal(output.blob.type, "image/png");
  assert.equal(output.file.name, "a-手动拼接-stamp.png");
});

test("declining a manual image resize creates no composite canvas or PNG", async () => {
  const harness = loadManualRenderer({ confirmHandler: () => false });
  const output = await harness.renderManualCompose([
    { id: "a", src: "a", title: "a", x: 0, y: 0, width: 3, height: 2 },
    { id: "b", src: "b", title: "b", x: 1, y: 0, width: 2, height: 1 }
  ], 1, 2, [{ id: "a", row: 0, column: 0 }, { id: "b", row: 0, column: 1 }]);

  assert.equal(harness.confirmMessages.length, 1);
  assert.equal(output, null);
  assert.equal(harness.canvasCreations, 0);
  assert.equal(harness.exportCalls, 0);
  assert.equal(harness.draws.length, 0);
});

test("declining in the manual compose panel does not insert a composite node", async () => {
  const harness = loadManualComposePanel();
  harness.openManualComposePanel([
    { id: "a", src: "a", title: "a", x: 0, y: 0, width: 3, height: 2 },
    { id: "b", src: "b", title: "b", x: 1, y: 0, width: 2, height: 1 }
  ]);

  await harness.ui.run.onclick();

  assert.equal(harness.insertCalls, 0);
  assert.match(harness.ui.status.textContent, /未创建合成图/);
  assert.equal(harness.ui.run.disabled, false);
});

test("manual images more than four pixels off remain natural-size and leave transparent space", async () => {
  const harness = loadManualRenderer({ dimensions: { a: [3, 8], c: [2, 3] } });
  const output = await harness.renderManualCompose([
    { id: "a", src: "a", title: "a", x: 0, y: 0, width: 3, height: 8 },
    { id: "c", src: "c", title: "c", x: 1, y: 0, width: 2, height: 3 }
  ], 1, 2, [{ id: "a", row: 0, column: 0 }, { id: "c", row: 0, column: 1 }]);

  assert.equal(harness.confirmMessages.length, 0);
  assert.equal(harness.canvas.width, 5);
  assert.equal(harness.canvas.height, 8);
  assert.deepEqual(harness.draws.map((args) => args.slice(1)), [[0, 0], [3, 0]]);
  assert.equal(harness.draws.every((args) => args.length === 3), true);
  assert.ok(output);
});

test("manual renderer returns no output when decoding or PNG export fails", async () => {
  const sources = [
    { id: "a", src: "a", title: "a", x: 0, y: 0, width: 3, height: 2 },
    { id: "b", src: "b", title: "b", x: 1, y: 0, width: 2, height: 1 }
  ];
  const assignments = [{ id: "a", row: 0, column: 0 }, { id: "b", row: 0, column: 1 }];
  const decodeHarness = loadManualRenderer({ failDecode: true });
  await assert.rejects(decodeHarness.renderManualCompose(sources, 1, 2, assignments), /decode failed/);
  assert.equal(decodeHarness.draws.length, 0);

  const exportHarness = loadManualRenderer({ failExport: true });
  await assert.rejects(exportHarness.renderManualCompose(sources, 1, 2, assignments), /export failed/);
});

test("manual batch stitching can save current results while automatic stitching is still marked active", async () => {
  const harness = loadManualBatchStitcher();
  const state = {
    batch: {
      id: "batch-1", projectId: "project-1", sourceTitle: "source", rows: 1, cols: 1,
      tiles: [{ taskId: "task-1", row: 0, column: 0, rect: { x: 0, y: 0, width: 3, height: 2 } }]
    },
    images: new Map(),
    selectedResults: new Map(),
    stitching: true,
    finalizing: false,
    blocked: false,
    completed: false,
    cancelled: false,
    runManualCompose: true
  };

  await harness.tool.stitchBatch(state);

  const completion = harness.messages.find((message) => message.type === "COMPLETE_SLICE_REFINEMENT_BATCH");
  assert.ok(completion);
  assert.deepEqual(JSON.parse(JSON.stringify(completion.tileResults)), [{
    taskId: "task-1", runId: "run-1", deliveryId: "delivery-1", assetId: "asset-1"
  }]);
  assert.equal(harness.canvas.width, 3);
  assert.equal(harness.canvas.height, 2);
  assert.equal(harness.draws.length, 1);
  assert.equal(harness.draws[0].length, 5, "manual batch stitching uses the planned grid dimensions");
  assert.deepEqual(harness.draws[0].slice(1), [0, 0, 3, 2]);
  assert.equal(state.completed, true);
  assert.equal(state.stitching, true, "the separate automatic stitch keeps its own lock");
  assert.equal(state.manualStitching, false);
});
