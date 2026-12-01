const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "renderer", "canvas");
const sourcePath = path.join(root, "resultAssetRecoveryPolicy.js");
const source = fs.existsSync(sourcePath) ? fs.readFileSync(sourcePath, "utf8") : "";
const canvasRefreshSource = fs.readFileSync(path.join(root, "canvasRefreshPolicy.js"), "utf8");

function loadPolicy() {
  const policyModule = { exports: {} };
  const objectUrls = [];
  const diagnosticWrites = [];
  const runtimeMessages = [];
  const context = {
    Blob,
    Promise,
    Uint8Array,
    atob,
    clearTimeout,
    setTimeout,
    URL: {
      createObjectURL(blob) {
        const url = `blob:recovered-${objectUrls.length + 1}`;
        objectUrls.push({ url, blob });
        return url;
      }
    },
    chrome: {
      runtime: {
        sendMessage(message) {
          runtimeMessages.push(message);
          return Promise.resolve({ accepted: true });
        }
      },
      storage: {
        local: {
          set(value) {
            diagnosticWrites.push(value);
            return Promise.resolve();
          }
        }
      }
    },
    module: policyModule
  };
  vm.runInNewContext(source, context, { filename: "resultAssetRecoveryPolicy.js" });
  return { policy: policyModule.exports, objectUrls, diagnosticWrites, runtimeMessages };
}

function projectWithResults() {
  return {
    id: "project-1",
    graph: {
      nodes: [
        { id: "result-old", kind: "result", taskId: "task-1", assetId: "asset-old" },
        { id: "result-1", kind: "result", taskId: "task-1", assetId: "asset-1" },
        { id: "result-2", kind: "result", taskId: "task-1", assetId: "asset-2" },
        { id: "result-other", kind: "result", taskId: "task-other", assetId: "asset-other" }
      ],
      edges: []
    }
  };
}

test("retries a missing result URL until the asset becomes readable", async () => {
  const { policy, objectUrls } = loadPolicy();
  assert.equal(typeof policy.recoverMissingResultAssets, "function");
  const project = projectWithResults();
  const message = {
    type: "TASK_RESULT",
    projectId: "project-1",
    taskId: "task-1",
    persisted: true,
    images: [{ base64: "ignored-1", mimeType: "image/png" }, { base64: "ignored-2", mimeType: "image/png" }]
  };
  const assetUrls = { "asset-1": "blob:already-loaded" };
  let reads = 0;
  let writes = 0;
  const assets = {
    async get(assetId) {
      assert.equal(assetId, "asset-2");
      reads += 1;
      return reads === 3 ? new Blob(["image"], { type: "image/png" }) : undefined;
    },
    async put() {
      writes += 1;
    }
  };

  const recovered = await policy.recoverMissingResultAssets(project, message, assetUrls, assets);

  assert.equal(recovered, true);
  assert.equal(reads, 3);
  assert.equal(writes, 0);
  assert.equal(assetUrls["asset-1"], "blob:already-loaded");
  assert.equal(assetUrls["asset-2"], "blob:recovered-1");
  assert.equal(objectUrls.length, 1);
  assert.equal(objectUrls[0].blob.type, "image/png");
});

test("retries a transient asset read exception and uses the persisted asset after recovery", async () => {
  const { policy, objectUrls, diagnosticWrites } = loadPolicy();
  const project = projectWithResults();
  project.graph.nodes = project.graph.nodes.filter((node) => node.id === "result-1");
  const message = {
    type: "TASK_RESULT", projectId: "project-1", taskId: "task-1", runId: "run-1", deliveryId: "delivery-1",
    persisted: true, images: [{ base64: "payload-fallback", mimeType: "image/png" }]
  };
  let reads = 0;
  const assets = {
    async get() {
      reads += 1;
      if (reads === 1) {
        const error = new Error("private database details");
        error.name = "TypeError";
        throw error;
      }
      return new Blob(["stored-asset"], { type: "image/png" });
    },
    async add() { throw new Error("payload fallback should not be persisted"); }
  };

  const recovered = await policy.recoverMissingResultAssets(project, message, {}, assets);

  assert.equal(recovered, true);
  assert.equal(reads, 2);
  assert.equal(await objectUrls[0].blob.text(), "stored-asset");
  const readDiagnostics = diagnosticWrites.map((write) => write.jsbCanvasResultPreviewDiagnostic)
    .filter((diagnostic) => diagnostic.stage.startsWith("asset-read-"));
  assert.equal(readDiagnostics[0].stage, "asset-read-failed");
  assert.equal(readDiagnostics[0].attempt, 1);
  assert.equal(readDiagnostics[0].errorName, "TypeError");
  assert.equal(readDiagnostics[1].stage, "asset-read-succeeded");
  assert.equal(readDiagnostics[1].attempt, 2);
  assert.equal(readDiagnostics[1].errorName, undefined);
  assert.ok(readDiagnostics.every((diagnostic) => diagnostic.deliveryId === "delivery-1"));
  assert.doesNotMatch(JSON.stringify(readDiagnostics), /private database details|payload-fallback|https:/);
});

test("uses the persisted result payload when reading its saved asset fails", async () => {
  const { policy, objectUrls } = loadPolicy();
  const project = projectWithResults();
  project.graph.nodes = project.graph.nodes.filter((node) => node.id === "result-1");
  const message = {
    type: "TASK_RESULT",
    projectId: "project-1",
    taskId: "task-1",
    persisted: true,
    images: [{ base64: "aW1hZ2U=", mimeType: "image/png" }]
  };
  const assetUrls = {};
  let reads = 0;
  const assets = {
    async get() {
      reads += 1;
      throw new Error("temporary IndexedDB read failure");
    }
  };

  const recovered = await policy.recoverMissingResultAssets(project, message, assetUrls, assets);

  assert.equal(recovered, true);
  assert.equal(reads, 3);
  assert.equal(assetUrls["asset-1"], "blob:recovered-1");
  assert.equal(await objectUrls[0].blob.text(), "image");
  assert.equal(objectUrls[0].blob.type, "image/png");
});

test("restores an aspect-variant result attached to its parent task", async () => {
  const { policy, objectUrls } = loadPolicy();
  const project = projectWithResults();
  project.graph.nodes = [{
    id: "variant-result-1",
    kind: "result",
    taskId: "task-parent",
    assetId: "asset-variant-1",
    variantTaskId: "variant-task-1",
    variantDeliveryId: "delivery-1",
    variantRunId: "run-1"
  }];
  const message = {
    type: "TASK_RESULT",
    projectId: "project-1",
    taskId: "variant-task-1",
    deliveryId: "delivery-1",
    runId: "run-1",
    persisted: true,
    images: [{ base64: "aW1hZ2U=", mimeType: "image/png" }]
  };
  const assetUrls = {};
  const assets = { get: async () => undefined };

  const recovered = await policy.recoverMissingResultAssets(project, message, assetUrls, assets);

  assert.equal(recovered, true);
  assert.equal(assetUrls["asset-variant-1"], "blob:recovered-1");
  assert.equal(await objectUrls[0].blob.text(), "image");
});

test("persists a base64 recovery before creating its preview URL", async () => {
  const { policy, objectUrls } = loadPolicy();
  const project = projectWithResults();
  project.graph.nodes = project.graph.nodes.filter((node) => node.id === "result-1");
  const message = {
    type: "TASK_RESULT",
    projectId: "project-1",
    taskId: "task-1",
    persisted: true,
    images: [{ base64: "aW1hZ2U=", mimeType: "image/png" }]
  };
  let added;
  const assets = {
    async get() {
      return undefined;
    },
    async add(record) {
      assert.equal(objectUrls.length, 0);
      added = record;
    }
  };

  const recovered = await policy.recoverMissingResultAssets(project, message, {}, assets);

  assert.equal(recovered, true);
  assert.equal(added.id, "asset-1");
  assert.ok(added.blob instanceof Blob);
  assert.equal(typeof added.createdAt, "number");
  assert.equal(objectUrls.length, 1);
});

test("keeps the base64 preview when persisting the recovered asset fails", async () => {
  const { policy, objectUrls, diagnosticWrites } = loadPolicy();
  const project = projectWithResults();
  project.graph.nodes = project.graph.nodes.filter((node) => node.id === "result-1");
  const message = {
    type: "TASK_RESULT",
    projectId: "project-1",
    taskId: "task-1",
    persisted: true,
    images: [{ base64: "aW1hZ2U=", mimeType: "image/png" }]
  };
  const assets = {
    async get() {
      return undefined;
    },
    async add() {
      const error = new Error("asset already exists");
      error.name = "ConstraintError";
      throw error;
    }
  };

  const recovered = await policy.recoverMissingResultAssets(project, message, {}, assets);

  assert.equal(recovered, true);
  assert.equal(objectUrls.length, 1);
  const persistDiagnostic = diagnosticWrites.find((write) => write.jsbCanvasResultPreviewDiagnostic.stage === "asset-persist-failed").jsbCanvasResultPreviewDiagnostic;
  assert.equal(persistDiagnostic.errorName, "ConstraintError");
});

test("records only safe correlated result preview metadata and bridges its diagnostic", () => {
  const { policy, diagnosticWrites, runtimeMessages } = loadPolicy();

  policy.recordRefreshDiagnostic("assets-loaded", {
    projectId: "project-1",
    taskId: "task-1",
    runId: "run-1",
    deliveryId: "delivery-1",
    resultCount: 3,
    loadedResultCount: 2,
    durationMs: 45,
    prompt: "must not be stored",
    url: "https://private.invalid/result?token=x",
    base64: "must not be stored",
    errorName: "TypeError"
  });

  const diagnostic = diagnosticWrites[0].jsbCanvasResultPreviewDiagnostic;
  assert.equal(diagnostic.stage, "assets-loaded");
  assert.equal(diagnostic.projectId, "project-1");
  assert.equal(diagnostic.taskId, "task-1");
  assert.equal(diagnostic.runId, "run-1");
  assert.equal(diagnostic.deliveryId, "delivery-1");
  assert.equal(diagnostic.resultCount, 3);
  assert.equal(diagnostic.loadedResultCount, 2);
  assert.equal(diagnostic.durationMs, 45);
  assert.equal(diagnostic.errorName, "TypeError");
  assert.equal("prompt" in diagnostic, false);
  assert.equal("url" in diagnostic, false);
  assert.equal("base64" in diagnostic, false);
  assert.equal(runtimeMessages.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(runtimeMessages[0])), {
    type: "RESULT_PREVIEW_DIAGNOSTIC",
    projectId: "project-1",
    taskId: "task-1",
    runId: "run-1",
    deliveryId: "delivery-1",
    diagnostic: {
      stage: "assets-loaded", at: diagnostic.at, projectId: "project-1", taskId: "task-1", runId: "run-1",
      deliveryId: "delivery-1", resultCount: 3, loadedResultCount: 2, durationMs: 45, errorName: "TypeError"
    }
  });
  assert.doesNotMatch(JSON.stringify(runtimeMessages), /private prompt|private\.invalid|private bytes|token=x/i);
});

test("records Canvas refresh queue wait and work time for the active delivery", async () => {
  let now = 100;
  const diagnostics = [];
  const context = {
    Date: { now: () => now },
    console: { error() {} },
    __jsbCanvasRefreshQueueContext: null,
    __jsbResultAssetRecoveryPolicy: {
      recordRefreshDiagnostic(stage, details) {
        diagnostics.push({ stage, ...details });
        if (details.projectId && details.taskId && details.deliveryId) {
          context.__jsbCanvasRefreshQueueContext = {
            projectId: details.projectId, taskId: details.taskId,
            runId: details.runId, deliveryId: details.deliveryId
          };
        }
      }
    }
  };
  vm.runInNewContext(canvasRefreshSource, context, { filename: "canvasRefreshPolicy.js" });
  const enqueue = context.__jsbCanvasRefreshPolicy.createRefreshQueue();
  let releaseFirst;
  let markFirstStarted;
  const firstStarted = new Promise((resolve) => { markFirstStarted = resolve; });
  const first = enqueue(() => new Promise((resolve) => { releaseFirst = resolve; markFirstStarted(); }));
  await firstStarted;
  const work = async () => {
    context.__jsbResultAssetRecoveryPolicy.recordRefreshDiagnostic("asset-recovery-started", {
      projectId: "project-1", taskId: "task-1", runId: "run-1", deliveryId: "delivery-1"
    });
    now += 10;
  };
  work.canvasAckOnQueue = true;
  const queuedAck = enqueue(work);
  now += 15;
  releaseFirst();
  await Promise.all([first, queuedAck]);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(await queuedAck, true);
  const refresh = diagnostics.find((entry) => entry.stage === "refresh-completed");
  assert.equal(refresh?.projectId, "project-1");
  assert.equal(refresh?.taskId, "task-1");
  assert.equal(refresh?.runId, "run-1");
  assert.equal(refresh?.deliveryId, "delivery-1");
  assert.equal(refresh?.queueWaitMs, 15);
  assert.equal(refresh?.refreshDurationMs, 10);
});

test("does not retry or change assets when the persisted event is invalid or incomplete", async () => {
  const cases = [
    ["wrong project", { projectId: "project-2" }],
    ["wrong task", { taskId: "task-2" }],
    ["not persisted", { persisted: false }],
    ["missing result node", {}]
  ];

  for (const [label, changes] of cases) {
    const { policy } = loadPolicy();
    assert.equal(typeof policy.recoverMissingResultAssets, "function", label);
    const project = projectWithResults();
    if (label === "missing result node") {
      project.graph.nodes = project.graph.nodes.filter((node) => node.taskId !== "task-1");
    }
    const message = {
      type: "TASK_RESULT",
      projectId: "project-1",
      taskId: "task-1",
      persisted: true,
      images: [
        { base64: "image-1", mimeType: "image/png" },
        { base64: "image-2", mimeType: "image/png" }
      ],
      ...changes
    };
    let reads = 0;
    const assetUrls = {};
    const assets = { get: async () => { reads += 1; return new Blob(["image"], { type: "image/png" }); } };

    const recovered = await policy.recoverMissingResultAssets(project, message, assetUrls, assets);

    assert.equal(recovered, false, label);
    assert.equal(reads, 0, label);
    assert.deepEqual(assetUrls, {}, label);
  }
});
