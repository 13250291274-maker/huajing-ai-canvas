const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/domain/refinementCompositionBridge.mjs");

async function loadBridge() {
  return import(pathToFileURL(modulePath));
}

function makeHarness() {
  const job = {
    jobId: "job-one",
    projectId: "project-123e4567-e89b-42d3-a456-426614174000",
    sourceAssetId: "asset-source",
    sourceHash: "a".repeat(64),
    sourceWidth: 2,
    sourceHeight: 1,
    planRevision: 1,
    selectionRevision: 2
  };
  const compositionId = "123e4567-e89b-42d3-a456-426614174001";
  const previewBlob = new Blob(["png-data"], { type: "image/png" });
  const sha256 = createHash("sha256").update(Buffer.from("png-data")).digest("hex");
  const attempt = {
    compositionId,
    jobId: job.jobId,
    status: "saving",
    coreCompositionId: compositionId,
    previewAssetId: "comp-" + compositionId,
    sha256,
    sourceHash: job.sourceHash,
    width: job.sourceWidth,
    height: job.sourceHeight,
    planRevision: job.planRevision,
    selectionRevision: job.selectionRevision,
    mode: "context",
    featherWidth: 4
  };
  const metadata = {
    assetId: attempt.previewAssetId,
    jobId: job.jobId,
    role: "composition",
    sha256,
    size: previewBlob.size,
    mimeType: previewBlob.type,
    compositionId,
    sourceHash: job.sourceHash,
    planRevision: job.planRevision,
    selectionRevision: job.selectionRevision,
    mode: "context",
    featherWidth: 4
  };
  const originalProject = {
    id: job.projectId,
    name: "精修 · 原图.png",
    graph: {
      nodes: [{ id: "task-one", kind: "task", prompt: "same prompt" }],
      edges: []
    },
    workbenchRefinement: {
      schemaVersion: 1,
      jobId: job.jobId,
      sourceAssetId: job.sourceAssetId,
      sourceHash: job.sourceHash,
      sourceWidth: job.sourceWidth,
      sourceHeight: job.sourceHeight,
      planRevision: job.planRevision
    }
  };
  const projects = new Map([[job.projectId, structuredClone(originalProject)]]);
  const assets = new Map();
  const table = (map) => ({
    async get(id) { return map.get(id); },
    async add(record) {
      if (map.has(record.id)) throw Object.assign(new Error("duplicate"), { name: "ConstraintError" });
      map.set(record.id, record);
    },
    async put(record) { map.set(record.id, record); }
  });
  const workbenchDb = {
    async getRefinementJob(jobId) { return jobId === job.jobId ? structuredClone(job) : null; },
    async getCompositionAttempt(id) { return id === attempt.compositionId ? structuredClone(attempt) : null; },
    async getRefinementAssetMetadata(id) { return id === metadata.assetId ? structuredClone(metadata) : null; },
    async loadRefinementAssetBlob(id) { return id === metadata.assetId ? previewBlob : null; }
  };
  const database = {
    projects: table(projects),
    assets: table(assets),
    async transaction(_mode, ...args) { return args.at(-1)(); }
  };
  return {
    job, compositionId, previewBlob, sha256, attempt, projects, assets, originalProject, workbenchDb, database,
    deps: {
      isTrustedSender: (sender) => sender?.trusted === true,
      workbenchDb,
      database,
      projectWrites: { run: (_id, work) => work() },
      digest: async (bytes) => createHash("sha256").update(Buffer.from(bytes)).digest("hex"),
      now: () => 500
    }
  };
}

test("saves a frozen composition once to the independent refinement project and returns a stable receipt", async () => {
  const harness = makeHarness();
  const { createRefinementCompositionBridge } = await loadBridge();
  const bridge = createRefinementCompositionBridge(harness.deps);
  const request = { sender: { trusted: true }, jobId: harness.job.jobId, compositionId: harness.compositionId,
    assetId: harness.attempt.previewAssetId, sha256: harness.sha256 };
  const receipt = await bridge.save(request);

  assert.equal(receipt.status, "saved");
  assert.equal(receipt.compositionId, harness.compositionId);
  assert.equal(receipt.projectId, harness.job.projectId);
  assert.equal(harness.assets.size, 1);
  assert.equal(harness.projects.get(harness.job.projectId).graph.nodes.length, 2);
  assert.deepEqual(harness.projects.get(harness.job.projectId).graph.nodes[0], harness.originalProject.graph.nodes[0]);

  const repeated = await bridge.save(request);
  assert.deepEqual(repeated, receipt);
  assert.equal(harness.assets.size, 1);
  assert.equal(harness.projects.get(harness.job.projectId).graph.nodes.length, 2);
});

test("queries the exact saved composition and reports absence without submitting anything", async () => {
  const harness = makeHarness();
  const { createRefinementCompositionBridge } = await loadBridge();
  const bridge = createRefinementCompositionBridge(harness.deps);
  const missing = await bridge.query({ sender: { trusted: true }, jobId: harness.job.jobId, compositionId: harness.compositionId });
  assert.deepEqual(missing, { found: false, status: "not_found", compositionId: harness.compositionId });

  const receipt = await bridge.save({ sender: { trusted: true }, jobId: harness.job.jobId,
    compositionId: harness.compositionId, assetId: harness.attempt.previewAssetId, sha256: harness.sha256 });
  assert.deepEqual(await bridge.query({ sender: { trusted: true }, jobId: harness.job.jobId, compositionId: harness.compositionId }), receipt);
});

test("rejects untrusted callers and changed or stale preview assets", async () => {
  const harness = makeHarness();
  const { createRefinementCompositionBridge } = await loadBridge();
  const bridge = createRefinementCompositionBridge(harness.deps);
  const request = { sender: { trusted: true }, jobId: harness.job.jobId, compositionId: harness.compositionId,
    assetId: harness.attempt.previewAssetId, sha256: harness.sha256 };
  await assert.rejects(bridge.save({ ...request, sender: { trusted: false } }), /来源无效/);
  await assert.rejects(bridge.save({ ...request, sha256: "b".repeat(64) }), /摘要|预览/);
  harness.attempt.status = "ready";
  await assert.rejects(bridge.save(request), /保存中/);
  assert.equal(harness.assets.size, 0);
  assert.equal(harness.projects.get(harness.job.projectId).graph.nodes.length, 1);
});
