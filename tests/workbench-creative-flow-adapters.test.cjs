"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const adapterPath = pathToFileURL(path.join(root, "renderer", "canvas", "workbench", "services", "creativeFlowAdapters.mjs"));
const assetCatalogPath = pathToFileURL(path.join(root, "renderer", "canvas", "workbench", "domain", "assetCatalog.mjs"));
const SOURCE_SHA256 = createHash("sha256").update("source-image").digest("hex");

async function loadAdapters() { return import(adapterPath); }

function makeDependencies(overrides = {}) {
  const state = {
    favorites: new Map(),
    imported: [],
    versions: [],
    batches: [],
    jobs: [],
    frozen: [],
    coreAssets: new Map()
  };
  const project = { id: "project-one", name: "个人工作室", archived: false };
  const sourceBlob = new Blob(["source-image"], { type: "image/png" });
  let next = 0;
  const base = {
    uuid: () => `uuid-${++next}`,
    now: () => 100,
    creative: {
      projects: { async getProject(id) { return id === project.id ? structuredClone(project) : null; } },
      versions: {
        async getVersion(id) { return id === "version-source" ? { id, projectId: project.id, assetId: "creative-asset-source", assetSha256: SOURCE_SHA256, assetSize: sourceBlob.size, assetMimeType: sourceBlob.type, title: "原图版本" } : null; },
        async listVersionsByProject() { return state.versions.map((entry) => structuredClone(entry)); }
      },
      assets: { async getAsset(id) { return id === "creative-asset-source" ? { id, projectId: project.id, blobId: "creative-blob-source", sha256: SOURCE_SHA256, size: sourceBlob.size, mimeType: sourceBlob.type, name: "原图.png" } : null; } }
    },
    assetService: {
      async getAsset(id) { return id === "creative-asset-source" ? { id, projectId: project.id, blobId: "creative-blob-source", sha256: overrides.sourceSha256, size: sourceBlob.size, mimeType: sourceBlob.type, name: "原图.png" } : state.imported.find((entry) => entry.id === id) || null; },
      async loadBlob(blobId) { return blobId === "creative-blob-source" ? sourceBlob : null; },
      async importAsset(input) {
        state.imported.push(structuredClone({ ...input, blob: undefined }));
        const asset = { id: `creative-asset-import-${state.imported.length}`, projectId: input.projectId, blobId: `creative-blob-import-${state.imported.length}`, sha256: SOURCE_SHA256, size: input.blob.size, mimeType: input.blob.type, name: input.name };
        state.coreAssets.set(asset.blobId, input.blob);
        return asset;
      }
    },
    versionService: {
      async createVersion(input) {
        const version = { id: `version-created-${state.versions.length + 1}`, ...structuredClone(input), assetSha256: SOURCE_SHA256, assetSize: sourceBlob.size, assetMimeType: sourceBlob.type, createdAt: 100 };
        state.versions.push(version);
        return structuredClone(version);
      }
    },
    collectionStore: {
      async findFavoritesByHash() { return [...state.favorites.values()].map((entry) => structuredClone(entry.record)); },
      async getFavorite(id) { return structuredClone(state.favorites.get(id)?.record || null); },
      async loadFavoriteBlob(id) { return state.favorites.get(id)?.blob || null; },
      async createFavorite(record, blob) {
        state.favorites.set(record.id, { record: structuredClone(record), blob });
        return structuredClone(record);
      }
    },
    batchCreateService: {
      async createBatch(input) { state.batches.push(structuredClone(input)); return { status: "created", batchId: "batch-one", projectId: "canvas-project-one" }; }
    },
    workflowCoordinator: {
      workflowRunService: { async getRun() { return null; }, async pause() { return { status: "paused" }; } },
      async startBatch() { return { status: "started", workflow: { workflowId: "workflow-one", status: "running" } }; }
    },
    canvasReader: {
      async queryProject(id) { return id === "canvas-project-one" ? { id, graph: { nodes: [] } } : null; },
      async loadAsset(id) { return state.coreAssets.get(id) || (id === "canvas-result-one" ? new Blob(["candidate-image"], { type: "image/png" }) : null); }
    },
    refinementCoordinator: {
      async createJob(input) {
        const { sourceBlob: _sourceBlob, ...record } = input;
        state.jobs.push(structuredClone(record));
        return { jobId: "job-one", status: "ready" };
      },
      async resume(jobId) { return { jobId, status: "running" }; },
      async pause(jobId) { return { jobId, status: "paused" }; }
    },
    workbenchDb: {
      async getRefinementJob() { return null; },
      async listCompositionAttempts() { return []; },
      async loadRefinementAssetBlob() { return null; }
    },
    deliveryService: {
      async freezeDeliverySet(input) { state.frozen.push(structuredClone(input)); return { id: "delivery-one", projectId: project.id, snapshot: { versionIds: input.versionIds } }; }
    },
    getImageDimensions: async () => ({ width: 1200, height: 800 })
  };
  return { state, sourceBlob, dependencies: { ...base, ...overrides } };
}

test("submits exact prompt text to the old task queue and expands per-image candidates safely", async () => {
  const [{ createCreativeFlowAdapters }, { readBlobFingerprint }] = await Promise.all([
    loadAdapters(), import(assetCatalogPath)
  ]);
  const fixture = makeDependencies();
  const fingerprint = await readBlobFingerprint(fixture.sourceBlob);
  fixture.dependencies.sourceSha256 = fingerprint.sha256;
  fixture.dependencies.creative.versions.getVersion = async () => ({ id: "version-source", projectId: "project-one", assetId: "creative-asset-source", assetSha256: fingerprint.sha256, assetSize: fixture.sourceBlob.size, assetMimeType: fixture.sourceBlob.type, title: "原图版本" });
  fixture.dependencies.assetService.getAsset = async () => ({ id: "creative-asset-source", projectId: "project-one", blobId: "creative-blob-source", sha256: fingerprint.sha256, size: fixture.sourceBlob.size, mimeType: fixture.sourceBlob.type, name: "原图.png" });
  fixture.dependencies.createBatchPlan = undefined;
  const adapters = createCreativeFlowAdapters(fixture.dependencies);
  const result = await adapters.generation({
    runId: "run-one",
    operationKey: "creative-flow:run-one:generation-one",
    flow: { flowId: "flow-one", projectId: "project-one", name: "新品流程" },
    node: { nodeId: "generation-one", type: "image-generation", config: { promptTemplate: "  原图参考，{{产品}}  ", mode: "pair", repeatCount: 2, inputMode: "per-image", maxItems: 10, aspectRatio: "auto", transparentBackground: true } },
    inputs: {
      references: [{ sourceType: "version", sourceId: "version-source", sha256: fingerprint.sha256 },
        [{ versionId: "version-source", sha256: fingerprint.sha256 }]],
      parameters: [{ name: "产品", values: ["杯子", "陶杯"] }]
    }
  });

  assert.equal(result.status, "waiting-output");
  assert.deepEqual(result.operation, { kind: "generation", batchId: "batch-one", workflowId: "workflow-one", projectId: "canvas-project-one" });
  assert.equal(fixture.state.batches.length, 1);
  assert.equal(fixture.state.batches[0].operationKey, "creative-flow:run-one:generation-one");
  assert.equal(fixture.state.batches[0].plan.items.length, 4);
  assert.deepEqual(fixture.state.batches[0].plan.items.map(({ prompt }) => prompt), [
    "  原图参考，杯子  ", "  原图参考，杯子  ", "  原图参考，陶杯  ", "  原图参考，陶杯  "
  ]);
  assert.ok(fixture.state.batches[0].plan.items.every((item) => item.transparentBackground === true
    && item.referenceAssetIds.length === 1 && item.referenceAssetIds[0].startsWith("favorite:favorite-creative-")));
});

test("does not start tasks when batch creation is unresolved", async () => {
  const [{ createCreativeFlowAdapters }, { readBlobFingerprint }] = await Promise.all([
    loadAdapters(), import(assetCatalogPath)
  ]);
  const fixture = makeDependencies();
  const fingerprint = await readBlobFingerprint(fixture.sourceBlob);
  fixture.dependencies.sourceSha256 = fingerprint.sha256;
  fixture.dependencies.creative.versions.getVersion = async () => ({ id: "version-source", projectId: "project-one", assetId: "creative-asset-source", assetSha256: fingerprint.sha256, assetSize: fixture.sourceBlob.size, assetMimeType: fixture.sourceBlob.type });
  fixture.dependencies.assetService.getAsset = async () => ({ id: "creative-asset-source", projectId: "project-one", blobId: "creative-blob-source", sha256: fingerprint.sha256, size: fixture.sourceBlob.size, mimeType: fixture.sourceBlob.type, name: "原图.png" });
  fixture.dependencies.batchCreateService.createBatch = async () => ({ status: "creation-unknown", batchId: "batch-one" });
  let starts = 0;
  fixture.dependencies.workflowCoordinator.startBatch = async () => { starts += 1; };
  const adapters = createCreativeFlowAdapters(fixture.dependencies);
  const result = await adapters.generation({
    runId: "run-one", operationKey: "operation-one", flow: { flowId: "flow-one", projectId: "project-one", name: "流程" },
    node: { nodeId: "generation-one", type: "image-generation", config: { promptTemplate: "商品图", mode: "pair", repeatCount: 1, inputMode: "once", maxItems: 10, aspectRatio: "auto", transparentBackground: false } },
    inputs: { references: [{ image: { sourceType: "version", sourceId: "version-source", sha256: fingerprint.sha256 } }], parameters: [] }
  });

  assert.equal(result.status, "submission-unknown");
  assert.equal(starts, 0);
});

test("recovers completed task output only after verifying result bytes", async () => {
  const [{ createCreativeFlowAdapters }, { readBlobFingerprint }] = await Promise.all([
    loadAdapters(), import(assetCatalogPath)
  ]);
  const fixture = makeDependencies();
  const blob = new Blob(["candidate-image"], { type: "image/png" });
  const fingerprint = await readBlobFingerprint(blob);
  fixture.dependencies.canvasReader.queryProject = async () => ({
    id: "canvas-project-one",
    graph: { nodes: [{ id: "result-node", kind: "result", assetId: "canvas-result-one", taskId: "task-one", runId: "run-task-one", title: "候选 A" }] }
  });
  fixture.dependencies.workflowCoordinator.workflowRunService.getRun = async () => ({
    workflowId: "workflow-one", status: "completed", items: [{ stage1State: "completed", downstream: { sourceAssetIds: ["canvas-result-one"], sourceRunId: "run-task-one" }, taskId: "task-one" }]
  });
  fixture.dependencies.canvasReader.loadAsset = async () => blob;
  const adapters = createCreativeFlowAdapters(fixture.dependencies);
  const result = await adapters.resolveWaitingOperation({ projectId: "project-one" }, {
    status: "waiting-output", operation: { kind: "generation", workflowId: "workflow-one", projectId: "canvas-project-one" }
  });

  assert.equal(result.status, "completed");
  assert.deepEqual(result.output.candidates, [{
    id: "canvas-result-one", assetId: "canvas-result-one", projectId: "canvas-project-one", taskId: "task-one", runId: "run-task-one",
    title: "候选 A", sha256: fingerprint.sha256, size: blob.size, mimeType: blob.type
  }]);
});

test("recovers an existing batch by stable operation key without creating another batch", async () => {
  const { createCreativeFlowAdapters } = await loadAdapters();
  const fixture = makeDependencies();
  let created = 0;
  let started = 0;
  fixture.dependencies.batchCreateService.createBatch = async () => { created += 1; throw new Error("must not create again"); };
  fixture.dependencies.batchCreateService.recoverCreateByOperationKey = async (operationKey) => {
    assert.equal(operationKey, "creative-flow:run-one:generation-one");
    return { status: "created", batchId: "batch-recovered", projectId: "canvas-project-one" };
  };
  fixture.dependencies.workflowCoordinator.startBatch = async (batchId) => {
    started += 1;
    assert.equal(batchId, "batch-recovered");
    return { status: "started", workflow: { workflowId: "workflow-recovered", status: "running" } };
  };
  fixture.dependencies.workflowCoordinator.workflowRunService.getRun = async () => ({ workflowId: "workflow-recovered", status: "running", items: [] });
  const adapters = createCreativeFlowAdapters(fixture.dependencies);

  const result = await adapters.resolveWaitingOperation({ snapshot: { graph: { projectId: "project-one" } } }, {
    type: "image-generation", status: "submission-unknown", operationKey: "creative-flow:run-one:generation-one"
  });

  assert.deepEqual(result, {
    status: "waiting-output",
    operation: { kind: "generation", batchId: "batch-recovered", workflowId: "workflow-recovered", projectId: "canvas-project-one" }
  });
  assert.equal(created, 0);
  assert.equal(started, 1);
});

test("manual selection saves verified candidates as creative versions before downstream use", async () => {
  const [{ createCreativeFlowAdapters }, { readBlobFingerprint }] = await Promise.all([
    loadAdapters(), import(assetCatalogPath)
  ]);
  const fixture = makeDependencies();
  const blob = new Blob(["candidate-image"], { type: "image/png" });
  const fingerprint = await readBlobFingerprint(blob);
  fixture.dependencies.sourceSha256 = fingerprint.sha256;
  fixture.dependencies.canvasReader.loadAsset = async () => blob;
  fixture.dependencies.assetService.importAsset = async (input) => {
    fixture.state.imported.push({ projectId: input.projectId, name: input.name, origin: input.origin });
    return { id: "creative-asset-selected", projectId: input.projectId, blobId: "creative-blob-selected", sha256: fingerprint.sha256, size: blob.size, mimeType: blob.type, name: input.name };
  };
  fixture.dependencies.versionService.createVersion = async (input) => {
    const version = { id: "version-selected", ...input, assetSha256: fingerprint.sha256, assetSize: blob.size, assetMimeType: blob.type, createdAt: 100 };
    fixture.state.versions.push(version);
    return structuredClone(version);
  };
  const adapters = createCreativeFlowAdapters(fixture.dependencies);
  const result = await adapters.manualSelection({
    runId: "run-one", flow: { flowId: "flow-one", projectId: "project-one" },
    node: { nodeId: "selection-one" }, inputs: { candidates: [[{ id: "canvas-result-one", assetId: "canvas-result-one", projectId: "canvas-project-one", taskId: "task-one", runId: "run-task-one", title: "候选 A" }]] },
    selection: ["canvas-result-one"]
  });

  assert.equal(result.status, "completed");
  assert.equal(result.output.selected.versionId, "version-selected");
  assert.equal(result.output.selected.sha256, fingerprint.sha256);
  assert.deepEqual(result.output.selectedSet.map(({ versionId }) => versionId), ["version-selected"]);
});

test("refinement starts the existing tile job and persists its dimensions and grid recipe", async () => {
  const [{ createCreativeFlowAdapters }, { readBlobFingerprint }] = await Promise.all([
    loadAdapters(), import(assetCatalogPath)
  ]);
  const fixture = makeDependencies();
  const fingerprint = await readBlobFingerprint(fixture.sourceBlob);
  fixture.dependencies.sourceSha256 = fingerprint.sha256;
  fixture.dependencies.getImageDimensions = async (blob) => ({ width: 1200, height: 800, size: blob.size });
  const adapters = createCreativeFlowAdapters(fixture.dependencies);
  const result = await adapters.refinement({
    runId: "run-one", flow: { flowId: "flow-one", projectId: "project-one", name: "新品流程" },
    node: { nodeId: "refine-one", config: { rows: 2, cols: 3, overlap: 48, promptTemplate: "  调整背景  " } },
    inputs: { source: { versionId: "version-source", assetId: "creative-asset-source", sha256: fingerprint.sha256, title: "原图版本" } },
    operationKey: "operation-refine-one"
  });

  assert.equal(result.status, "waiting-output");
  assert.deepEqual(result.operation, { kind: "refinement", jobId: "job-one" });
  assert.deepEqual(fixture.state.jobs[0], {
    sourceRef: { projectId: "project-one", versionId: "version-source", sha256: fingerprint.sha256 },
    sourceName: "原图版本", sourceWidth: 1200, sourceHeight: 800, rows: 2, cols: 3, overlap: 48, prompt: "  调整背景  "
  });
});

test("restores a saved refinement composition as one immutable creative version", async () => {
  const [{ createCreativeFlowAdapters }, { readBlobFingerprint }] = await Promise.all([
    loadAdapters(), import(assetCatalogPath)
  ]);
  const fixture = makeDependencies();
  const blob = new Blob(["completed-refinement-image"], { type: "image/png" });
  const fingerprint = await readBlobFingerprint(blob);
  fixture.dependencies.workbenchDb.getRefinementJob = async () => ({
    jobId: "job-one", projectId: "canvas-refinement-one", sourceRef: { versionId: "version-source" }
  });
  fixture.dependencies.workbenchDb.listCompositionAttempts = async () => [{
    jobId: "job-one", compositionId: "composition-one", status: "saved", previewAssetId: "asset-preview-one",
    sha256: fingerprint.sha256, size: fingerprint.size, mimeType: fingerprint.mimeType, savedAt: 100
  }];
  fixture.dependencies.workbenchDb.loadRefinementAssetBlob = async () => blob;
  fixture.dependencies.assetService.importAsset = async (input) => {
    fixture.state.imported.push({ projectId: input.projectId, name: input.name, origin: input.origin });
    return { id: "creative-asset-refined", projectId: input.projectId, blobId: "creative-blob-refined",
      sha256: fingerprint.sha256, size: blob.size, mimeType: blob.type, name: input.name };
  };
  fixture.dependencies.versionService.createVersion = async (input) => {
    const version = { id: "version-refined", ...input, assetSha256: fingerprint.sha256,
      assetSize: blob.size, assetMimeType: blob.type, createdAt: 100 };
    fixture.state.versions.push(version);
    return structuredClone(version);
  };
  const adapters = createCreativeFlowAdapters(fixture.dependencies);
  const run = { snapshot: { graph: { projectId: "project-one" } } };
  const node = { operation: { kind: "refinement", jobId: "job-one" } };

  const first = await adapters.resolveWaitingOperation(run, node);
  const second = await adapters.resolveWaitingOperation(run, node);

  assert.equal(first.status, "completed");
  assert.equal(first.output.result.versionId, "version-refined");
  assert.deepEqual(second, first);
  assert.equal(fixture.state.imported.length, 1);
  assert.equal(fixture.state.versions.length, 1);
  assert.equal(fixture.state.versions[0].parentVersionId, "version-source");
});

test("delivery freezes the exact selected version order", async () => {
  const [{ createCreativeFlowAdapters }, { readBlobFingerprint }] = await Promise.all([
    loadAdapters(), import(assetCatalogPath)
  ]);
  const fixture = makeDependencies();
  const blobs = new Map();
  const versions = new Map();
  const assets = new Map();
  for (const [versionId, text] of [["version-two", "delivery-two"], ["version-one", "delivery-one"]]) {
    const blob = new Blob([text], { type: "image/png" });
    const fingerprint = await readBlobFingerprint(blob);
    const assetId = `asset-${versionId}`;
    const blobId = `blob-${versionId}`;
    blobs.set(blobId, blob);
    versions.set(versionId, {
      id: versionId, projectId: "project-one", assetId, assetSha256: fingerprint.sha256,
      assetSize: fingerprint.size, assetMimeType: fingerprint.mimeType, title: versionId
    });
    assets.set(assetId, { id: assetId, projectId: "project-one", blobId,
      sha256: fingerprint.sha256, size: fingerprint.size, mimeType: fingerprint.mimeType });
  }
  fixture.dependencies.creative.versions.getVersion = async (id) => versions.get(id) || null;
  fixture.dependencies.creative.assets.getAsset = async (id) => assets.get(id) || null;
  fixture.dependencies.assetService.getAsset = async (id) => assets.get(id) || null;
  fixture.dependencies.assetService.loadBlob = async (id) => blobs.get(id) || null;
  const adapters = createCreativeFlowAdapters(fixture.dependencies);
  const result = await adapters.delivery({
    flow: { flowId: "flow-one", projectId: "project-one", name: "新品流程" },
    node: { nodeId: "delivery-one", config: { name: "最后成品" } },
    inputs: { images: [{ versionId: "version-two" }, { versionId: "version-one" }] }
  });

  assert.equal(result.status, "completed");
  assert.equal(result.output.deliveryId, "delivery-one");
  assert.deepEqual(fixture.state.frozen[0].versionIds, ["version-two", "version-one"]);
  assert.equal(fixture.state.frozen[0].privacy.includePrompts, false);
});
