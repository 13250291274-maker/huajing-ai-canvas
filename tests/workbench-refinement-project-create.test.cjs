const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/domain/refinementProjectCreate.mjs");

async function loadHandler() {
  return import(pathToFileURL(modulePath));
}

function hashBlob(blob) {
  return blob.arrayBuffer().then((bytes) => createHash("sha256").update(Buffer.from(bytes)).digest("hex"));
}

function makeHarness() {
  const sourceProjectId = "project-source";
  const projectId = "project-123e4567-e89b-42d3-a456-426614174000";
  const job = {
    jobId: "job-one",
    projectId,
    sourceAssetId: "asset-source",
    sourceRef: { projectId: sourceProjectId, assetId: "asset-source" },
    sourceName: "原图.png",
    sourceWidth: 5,
    sourceHeight: 3,
    sourceHash: "",
    promptSnapshot: "  exact prompt\n第二行  ",
    planRevision: 1,
    rows: 1,
    cols: 2,
    overlap: 1,
    status: "ready"
  };
  const tiles = [
    {
      jobId: job.jobId, tileId: "r1c1", row: 0, column: 0, ordinal: 1,
      coreRect: { x: 0, y: 0, width: 2, height: 3 },
      expandedRect: { x: 0, y: 0, width: 3, height: 3 },
      contentRect: { x: 0, y: 0, width: 2, height: 3 },
      inputAssetId: "asset-tile-1", coreAssetId: "core-asset-1", imageNodeId: "image-1", taskId: "task-1"
    },
    {
      jobId: job.jobId, tileId: "r1c2", row: 0, column: 1, ordinal: 2,
      coreRect: { x: 2, y: 0, width: 3, height: 3 },
      expandedRect: { x: 1, y: 0, width: 4, height: 3 },
      contentRect: { x: 1, y: 0, width: 3, height: 3 },
      inputAssetId: "asset-tile-2", coreAssetId: "core-asset-2", imageNodeId: "image-2", taskId: "task-2"
    }
  ];
  const tileBlobs = [new Blob(["tile-one"], { type: "image/png" }), new Blob(["tile-two"], { type: "image/png" })];
  const sourceBlob = new Blob(["source-original"], { type: "image/png" });
  const inputs = new Map([["asset-source", {
    metadata: {
      assetId: "asset-source", jobId: job.jobId, role: "source",
      sha256: null, size: sourceBlob.size, mimeType: sourceBlob.type
    },
    blob: sourceBlob
  }], ...tiles.map((tile, index) => [tile.inputAssetId, {
    metadata: {
      assetId: tile.inputAssetId, jobId: job.jobId, role: "tile-input",
      sha256: null, size: tileBlobs[index].size, mimeType: tileBlobs[index].type
    },
    blob: tileBlobs[index]
  }])]);
  const projects = new Map([[sourceProjectId, { id: sourceProjectId, name: "源画布", graph: { nodes: [], edges: [] } }]]);
  const assets = new Map();
  const table = (map) => ({
    async get(id) { return map.get(id); },
    async add(record) {
      if (map.has(record.id)) throw Object.assign(new Error("duplicate"), { name: "ConstraintError" });
      map.set(record.id, record);
    },
    async bulkAdd(records) { for (const record of records) await this.add(record); }
  });
  const projectTable = table(projects);
  const assetTable = table(assets);
  const workbenchDb = {
    async getRefinementJob(jobId) { return jobId === job.jobId ? structuredClone(job) : null; },
    async listRefinementTiles(jobId) { return jobId === job.jobId ? structuredClone(tiles) : []; },
    async getRefinementAssetMetadata(assetId) { return structuredClone(inputs.get(assetId)?.metadata); },
    async loadRefinementAssetBlob(assetId) { return inputs.get(assetId)?.blob; }
  };
  const database = {
    projects: projectTable,
    assets: assetTable,
    async transaction(_mode, ...args) {
      const callback = args.at(-1);
      return callback();
    }
  };
  let nextTime = 100;
  return {
    job, tiles, tileBlobs, projects, assets, workbenchDb, database,
    deps: {
      isTrustedSender: (sender) => sender?.trusted === true,
      workbenchDb,
      database,
      projectWrites: { run: (_projectId, work) => work() },
      digest: async (bytes) => createHash("sha256").update(Buffer.from(bytes)).digest("hex"),
      now: () => ++nextTime
    },
    async setInputHashes() {
      for (const [assetId, input] of inputs) input.metadata.sha256 = await hashBlob(input.blob);
      job.sourceHash = inputs.get("asset-source").metadata.sha256;
    }
  };
}

test("creates an independent tile project and preserves the exact prompt and source bytes", async () => {
  const harness = makeHarness();
  await harness.setInputHashes();
  const { createRefinementProjectCommandHandler } = await loadHandler();
  const createProject = createRefinementProjectCommandHandler(harness.deps);
  const result = await createProject({ sender: { trusted: true }, jobId: harness.job.jobId });

  assert.equal(result.accepted, true);
  assert.equal(result.projectId, harness.job.projectId);
  assert.equal(harness.projects.has("project-source"), true);
  const project = harness.projects.get(harness.job.projectId);
  assert.equal(project.workbenchRefinement.jobId, harness.job.jobId);
  assert.equal(project.graph.nodes.filter((node) => node.kind === "task").length, 2);
  assert.ok(project.graph.nodes.filter((node) => node.kind === "task").every((node) => node.prompt === harness.job.promptSnapshot));
  assert.equal((await harness.assets.get("core-asset-1")).blob.size, harness.tileBlobs[0].size);
});

test("replaying an accepted creation is idempotent after task progress", async () => {
  const harness = makeHarness();
  await harness.setInputHashes();
  const { createRefinementProjectCommandHandler } = await loadHandler();
  const createProject = createRefinementProjectCommandHandler(harness.deps);
  await createProject({ sender: { trusted: true }, jobId: harness.job.jobId });
  const project = harness.projects.get(harness.job.projectId);
  project.graph.nodes.find((node) => node.id === "task-1").status = "completed";
  project.graph.nodes.push({ id: "result-one", kind: "result", taskId: "task-1", runId: "run-one", assetId: "asset-result" });

  const replay = await createProject({ sender: { trusted: true }, jobId: harness.job.jobId });
  assert.equal(replay.accepted, true);
  assert.equal(replay.replayed, true);
  assert.equal(harness.projects.get(harness.job.projectId).graph.nodes.filter((node) => node.kind === "task").length, 2);
  assert.equal(harness.assets.size, 2);
});

test("rejects untrusted callers before reading or writing project data", async () => {
  const harness = makeHarness();
  await harness.setInputHashes();
  const { createRefinementProjectCommandHandler } = await loadHandler();
  const createProject = createRefinementProjectCommandHandler(harness.deps);
  await assert.rejects(createProject({ sender: { trusted: false }, jobId: harness.job.jobId }), /来源无效/);
  assert.equal(harness.projects.has(harness.job.projectId), false);
  assert.equal(harness.assets.size, 0);
});

test("rejects changed tile bytes and a conflicting project identity", async () => {
  const harness = makeHarness();
  await harness.setInputHashes();
  const { createRefinementProjectCommandHandler } = await loadHandler();
  const createProject = createRefinementProjectCommandHandler(harness.deps);
  const changed = new Blob(["different"], { type: "image/png" });
  const loadInput = harness.deps.workbenchDb.loadRefinementAssetBlob;
  harness.deps.workbenchDb.loadRefinementAssetBlob = async (assetId) => assetId === "asset-tile-1" ? changed : loadInput(assetId);
  await assert.rejects(createProject({ sender: { trusted: true }, jobId: harness.job.jobId }), /摘要|校验|变化/);
  assert.equal(harness.projects.has(harness.job.projectId), false);

  harness.deps.workbenchDb.loadRefinementAssetBlob = loadInput;
  const wrong = { id: harness.job.projectId, name: "别的项目", graph: { nodes: [], edges: [] } };
  harness.projects.set(harness.job.projectId, wrong);
  await assert.rejects(createProject({ sender: { trusted: true }, jobId: harness.job.jobId }), /占用|身份|不匹配/);
});
