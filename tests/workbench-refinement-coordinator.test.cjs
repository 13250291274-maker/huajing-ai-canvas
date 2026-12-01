const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/services/refinementCoordinator.mjs");

async function loadCoordinator() {
  return import(pathToFileURL(modulePath));
}

function makeStore() {
  const jobs = new Map();
  const tiles = new Map();
  const assets = new Map();
  let tileConflict = null;
  const tileKey = (jobId, tileId) => JSON.stringify([jobId, tileId]);
  const clone = (value) => structuredClone(value);

  return {
    jobs,
    tiles,
    assets,
    injectTileConflict(callback) { tileConflict = callback; },
    async createRefinementJob(job, entries) {
      if (jobs.has(job.jobId)) throw Object.assign(new Error("duplicate"), { name: "ConstraintError" });
      const normalized = entries.map((tile) => ({ ...clone(tile), key: tileKey(job.jobId, tile.tileId), revision: 1 }));
      if (new Set(normalized.map(({ key }) => key)).size !== normalized.length) {
        throw Object.assign(new Error("duplicate tile"), { name: "ConstraintError" });
      }
      jobs.set(job.jobId, { ...clone(job), revision: 1 });
      normalized.forEach((tile) => tiles.set(tile.key, tile));
      return clone(jobs.get(job.jobId));
    },
    async getRefinementJob(jobId) { return clone(jobs.get(jobId)); },
    async listRefinementJobs() { return [...jobs.values()].map(clone); },
    async updateRefinementJob(jobId, expectedRevision, patch) {
      const current = jobs.get(jobId);
      if (!current || current.revision !== expectedRevision) throw Object.assign(new Error("job conflict"), { name: "ConflictError" });
      const updated = { ...current, ...clone(patch), revision: current.revision + 1 };
      jobs.set(jobId, updated);
      return clone(updated);
    },
    async getRefinementTile(jobId, tileId) { return clone(tiles.get(tileKey(jobId, tileId))); },
    async listRefinementTiles(jobId) {
      return [...tiles.values()].filter((tile) => tile.jobId === jobId).sort((a, b) => a.ordinal - b.ordinal).map(clone);
    },
    async updateRefinementTile(jobId, tileId, expectedRevision, patch) {
      const key = tileKey(jobId, tileId);
      let current = tiles.get(key);
      if (tileConflict) {
        const callback = tileConflict;
        tileConflict = null;
        callback(current);
        current = tiles.get(key);
      }
      if (!current || current.revision !== expectedRevision) throw Object.assign(new Error("tile conflict"), { name: "ConflictError" });
      const updated = { ...current, ...clone(patch), revision: current.revision + 1 };
      tiles.set(key, updated);
      return clone(updated);
    },
    async saveRefinementAsset(asset, blob) {
      const prior = assets.get(asset.assetId);
      if (prior && (prior.metadata.sha256 !== asset.sha256 || prior.metadata.role !== asset.role)) {
        throw Object.assign(new Error("asset conflict"), { name: "ConflictError" });
      }
      assets.set(asset.assetId, { metadata: clone(asset), blob: new Blob([blob], { type: blob.type }) });
      return clone(asset);
    },
    async getRefinementAssetMetadata(assetId) { return clone(assets.get(assetId)?.metadata); },
    async loadRefinementAssetBlob(assetId) {
      const blob = assets.get(assetId)?.blob;
      if (!blob) throw new Error("asset missing");
      return new Blob([blob], { type: blob.type });
    }
  };
}

function makeHarness(options = {}) {
  const store = makeStore();
  const projects = new Map();
  const coreAssets = new Map();
  const submissions = [];
  const queryCalls = [];
  const cropRects = [];
  const runStatuses = new Map();
  let nextId = 0;
  let clock = 100;
  let failCropCount = options.failCropCount || 0;
  const fingerprintBlob = async (blob) => ({
    sha256: createHash("sha256").update(Buffer.from(await blob.arrayBuffer())).digest("hex"),
    size: blob.size,
    mimeType: blob.type
  });
  const projectRepository = {
    async loadProject(projectId) { return structuredClone(projects.get(projectId)); },
    async loadAsset(assetId) { return coreAssets.get(assetId); }
  };
  const createProject = options.createProject || (async (job, tiles) => {
    const nodes = [];
    const edges = [];
    for (const tile of tiles) {
      const inputBlob = await store.loadRefinementAssetBlob(tile.inputAssetId);
      coreAssets.set(tile.coreAssetId, inputBlob);
      nodes.push({ id: tile.imageNodeId, kind: "image", assetId: tile.coreAssetId, title: tile.tileId });
      nodes.push({ id: tile.taskId, kind: "task", prompt: job.promptSnapshot, status: "idle", lastRunId: null });
      edges.push({ id: `edge-${tile.tileId}`, source: tile.imageNodeId, target: tile.taskId, kind: "input" });
    }
    projects.set(job.projectId, { id: job.projectId, graph: { nodes, edges } });
    return { accepted: true, projectId: job.projectId };
  });
  const submitTask = options.submitTask || (async (identity) => {
    submissions.push({ ...identity });
    const project = projects.get(identity.projectId);
    const task = project?.graph.nodes.find((node) => node.kind === "task" && node.id === identity.taskId);
    if (task) Object.assign(task, { lastRunId: identity.runId, status: "queued" });
    const answer = options.acknowledgements?.length ? options.acknowledgements.shift() : { accepted: true };
    return answer;
  });
  const queryTaskRun = options.queryTaskRun || (async (identity) => {
    queryCalls.push({ ...identity });
    return { status: runStatuses.get(identity.runId) || "unknown" };
  });
  const deps = {
    store,
    projectRepository,
    createProject,
    submitTask,
    queryTaskRun,
    fingerprintBlob,
    canSubmit: options.canSubmit || (() => true),
    cropTile: options.cropTile || (async (sourceBlob, rect) => {
      cropRects.push(structuredClone(rect));
      if (failCropCount > 0) {
        failCropCount -= 1;
        throw new Error("temporary crop failure");
      }
      return new Blob([`${rect.x},${rect.y},${rect.width},${rect.height}:${await sourceBlob.size}`], { type: "image/png" });
    }),
    uuid: () => `u${++nextId}`,
    now: () => ++clock
  };

  return {
    store,
    projects,
    coreAssets,
    submissions,
    queryCalls,
    cropRects,
    runStatuses,
    deps
  };
}

async function createJob(harness, overrides = {}) {
  const { createRefinementCoordinator } = await loadCoordinator();
  const coordinator = createRefinementCoordinator(harness.deps);
  const job = await coordinator.createJob({
    sourceBlob: new Blob(["frozen-source-bytes"], { type: "image/png" }),
    sourceRef: { projectId: "source-project", assetId: "source-image" },
    sourceName: "source.png",
    sourceWidth: 4097,
    sourceHeight: 3073,
    rows: 2,
    cols: 3,
    overlap: 7,
    prompt: "  keep this prompt verbatim\nsecond line  ",
    ...overrides
  });
  return { coordinator, job };
}

function addCoreResult(harness, tile, runId, deliveryId, assetId, text) {
  const project = harness.projects.get(harness.store.jobs.get(tile.jobId).projectId);
  const task = project.graph.nodes.find((node) => node.kind === "task" && node.id === tile.taskId);
  task.status = "completed";
  task.lastRunId = runId;
  const blob = new Blob([text], { type: "image/png" });
  harness.coreAssets.set(assetId, blob);
  project.graph.nodes.push({ id: `result-${assetId}`, kind: "result", taskId: tile.taskId, runId, deliveryId, assetId });
}

function setCoreTaskStatus(harness, jobId, tile, status) {
  const projectId = harness.store.jobs.get(jobId).projectId;
  const task = harness.projects.get(projectId).graph.nodes.find((node) => node.kind === "task" && node.id === tile.taskId);
  task.status = status;
}

test("creates row-major 4097x3073 geometry and keeps the prompt snapshot verbatim", async () => {
  const harness = makeHarness();
  const { job } = await createJob(harness);
  const tiles = await harness.store.listRefinementTiles(job.jobId);

  assert.deepEqual(tiles.map(({ tileId, row, column, ordinal }) => [tileId, row, column, ordinal]), [
    ["r1c1", 0, 0, 1], ["r1c2", 0, 1, 2], ["r1c3", 0, 2, 3],
    ["r2c1", 1, 0, 4], ["r2c2", 1, 1, 5], ["r2c3", 1, 2, 6]
  ]);
  assert.deepEqual(tiles.map(({ coreRect }) => coreRect.width), [1365, 1366, 1366, 1365, 1366, 1366]);
  assert.deepEqual(tiles.map(({ coreRect }) => coreRect.height), [1536, 1536, 1536, 1537, 1537, 1537]);
  assert.deepEqual(tiles[0].expandedRect, { x: 0, y: 0, width: 1372, height: 1543 });
  assert.equal(job.promptSnapshot, "  keep this prompt verbatim\nsecond line  ");
  assert.equal(job.status, "ready");
  assert.ok(tiles.every((tile) => tile.selectedForRun && tile.status === "ready"));
  assert.ok(tiles.every((tile) => tile.inputAssetId && tile.coreAssetId && tile.imageNodeId && tile.taskId));
  assert.equal(JSON.stringify({ job, tiles }).includes("sourceBlob"), false);
  assert.equal(JSON.stringify({ job, tiles }).includes("blob"), false);
});

test("creates a resumable masked selection job with one generated core and original-only coverage", async () => {
  const harness = makeHarness();
  const { createRefinementCoordinator } = await loadCoordinator();
  const alphaMask = new Uint8Array(8 * 6);
  alphaMask[2 * 8 + 3] = 255;
  alphaMask[3 * 8 + 4] = 96;
  let encodedMask = null;
  const coordinator = createRefinementCoordinator({
    ...harness.deps,
    encodeMask: async (mask, width, height) => {
      encodedMask = { mask: new Uint8Array(mask), width, height };
      return new Blob([mask], { type: "image/png" });
    }
  });
  const job = await coordinator.createSelectionJob({
    sourceBlob: new Blob(["frozen-source"], { type: "image/png" }),
    sourceName: "局部修图.png",
    sourceWidth: 8,
    sourceHeight: 6,
    alphaMask,
    contextPixels: 1,
    prompt: "  原样保存\n第二行  "
  });
  const tiles = await harness.store.listRefinementTiles(job.jobId);

  assert.equal(job.status, "ready");
  assert.equal(job.kind, "selection");
  assert.deepEqual(job.selectionRect, { x: 3, y: 2, width: 2, height: 2 });
  assert.deepEqual(job.selectionExpandedRect, { x: 2, y: 1, width: 4, height: 4 });
  assert.equal(job.promptSnapshot, "  原样保存\n第二行  ");
  assert.equal(encodedMask.width, 8);
  assert.equal(encodedMask.height, 6);
  assert.deepEqual([...encodedMask.mask], [...alphaMask]);
  assert.equal((await harness.store.getRefinementAssetMetadata(job.selectionMaskAssetId)).role, "selection-mask");
  assert.equal(tiles.length, 5);
  assert.equal(tiles.filter((tile) => tile.selectedForRun).length, 1);
  assert.ok(tiles.filter((tile) => !tile.selectedForRun).every((tile) => tile.selection.keepOriginal));
  assert.equal(tiles.reduce((sum, tile) => sum + tile.coreRect.width * tile.coreRect.height, 0), 48);
  assert.equal(harness.submissions.length, 0);
});

test("an explicit tile selection marks every other grid as not-selected", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { selectedTileIds: ["r2c2"] });
  const tiles = await harness.store.listRefinementTiles(job.jobId);
  assert.deepEqual(tiles.filter((tile) => tile.selectedForRun).map((tile) => tile.tileId), ["r2c2"]);
  assert.ok(tiles.filter((tile) => !tile.selectedForRun).every((tile) => tile.status === "not-selected"));
  await coordinator.start(job.jobId);
  assert.equal(harness.submissions.length, 1);
  assert.equal(harness.submissions[0].taskId, tiles.find((tile) => tile.tileId === "r2c2").taskId);
});

test("preparation failure stays recoverable and resumePreparation completes it", async () => {
  const harness = makeHarness({ failCropCount: 1 });
  const { coordinator, job } = await createJob(harness);
  assert.equal(job.status, "preparing");
  const resumed = await coordinator.resumePreparation(job.jobId);
  assert.equal(resumed.status, "ready");
  assert.equal((await harness.store.listRefinementTiles(job.jobId)).filter((tile) => tile.inputAssetId).length, 6);
});

test("start submits only one selected task and completion submits the next serially", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 3, overlap: 0 });
  await coordinator.start(job.jobId);
  assert.equal(harness.submissions.length, 1);
  const first = await harness.store.getRefinementTile(job.jobId, "r1c1");
  assert.equal(first.status, "waiting");
  addCoreResult(harness, first, first.currentRunId, "delivery-1", "core-result-1", "result-1");
  await coordinator.handleTaskEvent({ type: "TASK_RESULT", persisted: true, projectId: job.projectId, taskId: first.taskId,
    runId: first.currentRunId, deliveryId: "delivery-1" });
  assert.equal(harness.submissions.length, 2);
  assert.equal(harness.submissions[1].taskId, (await harness.store.getRefinementTile(job.jobId, "r1c2")).taskId);
  assert.equal((await harness.store.getRefinementJob(job.jobId)).activeTileId, "r1c2");
});

test("concurrent start calls cannot submit two tasks for one job", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 3, overlap: 0 });
  await Promise.all([coordinator.start(job.jobId), coordinator.start(job.jobId)]);
  assert.equal(harness.submissions.length, 1);
  assert.equal((await harness.store.listRefinementTiles(job.jobId)).filter((tile) => tile.currentRunId).length, 1);
});

test("a disabled runner pauses before reserving or submitting another tile", async () => {
  const harness = makeHarness({ canSubmit: () => false });
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 2, overlap: 0 });
  await coordinator.start(job.jobId);
  assert.equal(harness.submissions.length, 0);
  assert.equal((await harness.store.getRefinementJob(job.jobId)).status, "paused");
  const tiles = await harness.store.listRefinementTiles(job.jobId);
  assert.ok(tiles.every((tile) => tile.status === "ready" && tile.currentRunId === null));
});

test("a runner disabled after run reservation defers that exact submission without marking it unknown", async () => {
  let enabled = true;
  const harness = makeHarness();
  harness.deps.canSubmit = () => enabled;
  harness.deps.submitTask = async () => {
    enabled = false;
    return { deferred: true, error: "disabled" };
  };
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 2, overlap: 0 });
  await coordinator.start(job.jobId);
  const tile = await harness.store.getRefinementTile(job.jobId, "r1c1");
  assert.equal(tile.status, "ready");
  assert.equal(tile.currentRunId, null);
  assert.equal((await harness.store.getRefinementJob(job.jobId)).status, "paused");
  assert.equal(harness.submissions.length, 0);
});

test("an explicit RUN_TASK rejection marks its tile failed and advances serially", async () => {
  const harness = makeHarness({ acknowledgements: [{ accepted: false, error: "rejected" }, { accepted: true }] });
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 2, overlap: 0 });
  await coordinator.start(job.jobId);
  assert.equal((await harness.store.getRefinementTile(job.jobId, "r1c1")).status, "failed");
  assert.equal((await harness.store.getRefinementTile(job.jobId, "r1c2")).status, "waiting");
  assert.equal(harness.submissions.length, 2);
});

test("an unknown RUN_TASK acknowledgement blocks and never resubmits its run", async () => {
  const harness = makeHarness({ acknowledgements: [null] });
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 2, overlap: 0 });
  await coordinator.start(job.jobId);
  const tile = await harness.store.getRefinementTile(job.jobId, "r1c1");
  assert.equal(tile.status, "submission-unknown");
  await coordinator.resume(job.jobId);
  await coordinator.restore();
  assert.equal(harness.submissions.length, 1);
  assert.ok(harness.queryCalls.every(({ taskId, runId }) => taskId === tile.taskId && runId === tile.currentRunId));
  assert.equal((await harness.store.getRefinementTile(job.jobId, tile.tileId)).status, "submission-unknown");
});

test("a thrown or unrecognized RUN_TASK acknowledgement is persisted as unknown", async () => {
  for (const kind of ["throw", "unrecognized"]) {
    const harness = makeHarness();
    const originalSubmit = harness.deps.submitTask;
    harness.deps.submitTask = async (identity) => {
      if (kind === "throw") {
        await originalSubmit(identity);
        throw new Error("transport lost");
      }
      await originalSubmit(identity);
      return { accepted: "maybe" };
    };
    const { coordinator, job } = await createJob(harness, { rows: 1, cols: 1, overlap: 0 });
    await coordinator.start(job.jobId);
    const tile = await harness.store.getRefinementTile(job.jobId, "r1c1");
    assert.equal(tile.status, "submission-unknown", kind);
    await coordinator.resume(job.jobId);
    assert.equal(harness.submissions.length, 1, kind);
  }
});

test("pause stops future submissions while a late persisted result is retained", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 2, overlap: 0 });
  await coordinator.start(job.jobId);
  const tile = await harness.store.getRefinementTile(job.jobId, "r1c1");
  await coordinator.pause(job.jobId);
  addCoreResult(harness, tile, tile.currentRunId, "delivery-pause", "core-result-pause", "late-result");
  await coordinator.handleTaskEvent({ type: "TASK_RESULT", persisted: true, projectId: job.projectId, taskId: tile.taskId,
    runId: tile.currentRunId, deliveryId: "delivery-pause" });
  assert.equal((await harness.store.getRefinementTile(job.jobId, tile.tileId)).status, "completed");
  assert.equal(harness.submissions.length, 1);
  assert.equal((await harness.store.getRefinementJob(job.jobId)).status, "paused");
});

test("only persisted events for an exact project, task, and run can update a tile", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 1, overlap: 0 });
  await coordinator.start(job.jobId);
  const tile = await harness.store.getRefinementTile(job.jobId, "r1c1");
  const wrongEvents = [
    { type: "TASK_STATUS", persisted: false, projectId: job.projectId, taskId: tile.taskId, runId: tile.currentRunId, status: "running" },
    { type: "TASK_STATUS", persisted: true, projectId: "other-project", taskId: tile.taskId, runId: tile.currentRunId, status: "running" },
    { type: "TASK_STATUS", persisted: true, projectId: job.projectId, taskId: "other-task", runId: tile.currentRunId, status: "running" },
    { type: "TASK_STATUS", persisted: true, projectId: job.projectId, taskId: tile.taskId, runId: "old-run", status: "running" }
  ];
  for (const event of wrongEvents) assert.equal((await coordinator.handleTaskEvent(event)).status, "ignored");
  assert.equal((await harness.store.getRefinementTile(job.jobId, tile.tileId)).status, "waiting");
});

test("result capture freezes every exact-delivery candidate and selection bumps its revision", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 1, overlap: 0 });
  await coordinator.start(job.jobId);
  const tile = await harness.store.getRefinementTile(job.jobId, "r1c1");
  addCoreResult(harness, tile, tile.currentRunId, "delivery-exact", "core-candidate-a", "candidate-a");
  addCoreResult(harness, tile, tile.currentRunId, "delivery-exact", "core-candidate-b", "candidate-b");
  addCoreResult(harness, tile, tile.currentRunId, "other-delivery", "core-candidate-wrong", "wrong-delivery");
  await coordinator.handleTaskEvent({ type: "TASK_RESULT", persisted: true, projectId: job.projectId, taskId: tile.taskId,
    runId: tile.currentRunId, deliveryId: "delivery-exact" });

  let saved = await harness.store.getRefinementTile(job.jobId, tile.tileId);
  assert.deepEqual(saved.candidates.map(({ coreAssetId }) => coreAssetId).sort(), ["core-candidate-a", "core-candidate-b"]);
  assert.deepEqual(saved.candidates.map(({ resultId }) => resultId), ["result-core-candidate-a", "result-core-candidate-b"]);
  for (const candidate of saved.candidates) {
    const asset = harness.store.assets.get(candidate.assetId);
    assert.equal(asset.metadata.sha256, candidate.sha256);
    assert.equal(Buffer.from(await asset.blob.arrayBuffer()).toString(), candidate.coreAssetId.endsWith("a") ? "candidate-a" : "candidate-b");
  }
  assert.deepEqual(saved.selection, { candidateAssetId: null, keepOriginal: false });
  const priorSelectionRevision = (await harness.store.getRefinementJob(job.jobId)).selectionRevision;
  await coordinator.selectCandidate(job.jobId, tile.tileId, saved.candidates[0].assetId);
  await coordinator.keepOriginal(job.jobId, tile.tileId, true);
  saved = await harness.store.getRefinementTile(job.jobId, tile.tileId);
  assert.equal(saved.selection.candidateAssetId, saved.candidates[0].assetId);
  assert.equal(saved.selection.keepOriginal, true);
  assert.equal((await harness.store.getRefinementJob(job.jobId)).selectionRevision, priorSelectionRevision + 2);
});

test("retryTile reruns only the requested failed tile and preserves other candidates", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 2, overlap: 0 });
  await coordinator.start(job.jobId);
  let first = await harness.store.getRefinementTile(job.jobId, "r1c1");
  setCoreTaskStatus(harness, job.jobId, first, "failed");
  await coordinator.handleTaskEvent({ type: "TASK_ERROR", persisted: true, projectId: job.projectId, taskId: first.taskId,
    runId: first.currentRunId, error: "failed" });
  const oldBytes = Buffer.from("old-candidate");
  const oldCandidate = {
    assetId: "candidate-old",
    coreAssetId: "core-old-candidate",
    taskId: first.taskId,
    runId: first.currentRunId,
    deliveryId: "delivery-old",
    sha256: createHash("sha256").update(oldBytes).digest("hex"),
    size: oldBytes.length,
    mimeType: "image/png",
    createdAt: 1
  };
  await harness.store.saveRefinementAsset({
    assetId: oldCandidate.assetId, jobId: job.jobId, role: "candidate", sha256: oldCandidate.sha256,
    size: oldCandidate.size, mimeType: oldCandidate.mimeType
  }, new Blob([oldBytes], { type: oldCandidate.mimeType }));
  const failedFirst = await harness.store.getRefinementTile(job.jobId, "r1c1");
  await harness.store.updateRefinementTile(job.jobId, "r1c1", failedFirst.revision, { candidates: [oldCandidate] });
  const second = await harness.store.getRefinementTile(job.jobId, "r1c2");
  addCoreResult(harness, second, second.currentRunId, "delivery-second", "core-second", "second-result");
  await coordinator.handleTaskEvent({ type: "TASK_RESULT", persisted: true, projectId: job.projectId, taskId: second.taskId,
    runId: second.currentRunId, deliveryId: "delivery-second" });
  const submissionsBeforeRetry = harness.submissions.length;
  await coordinator.retryTile(job.jobId, "r1c1");
  first = await harness.store.getRefinementTile(job.jobId, "r1c1");
  assert.equal(harness.submissions.length, submissionsBeforeRetry + 1);
  assert.equal(harness.submissions.at(-1).taskId, first.taskId);
  assert.equal(first.status, "waiting");
  const savedSecond = await harness.store.getRefinementTile(job.jobId, "r1c2");
  assert.equal(savedSecond.status, "completed");
  assert.equal(savedSecond.candidates[0].coreAssetId, "core-second");
  assert.equal(first.history.length, 1);
  assert.equal(first.history[0].runId, harness.submissions[0].runId);
  assert.equal(first.candidates[0].assetId, "candidate-old");
});

test("restore checks an unknown persisted run but does not submit another tile", async () => {
  const harness = makeHarness({ acknowledgements: [null] });
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 2, overlap: 0 });
  await coordinator.start(job.jobId);
  const first = await harness.store.getRefinementTile(job.jobId, "r1c1");
  const restored = await coordinator.restore();
  assert.equal(harness.submissions.length, 1);
  assert.equal(harness.queryCalls.length, 1);
  assert.deepEqual(harness.queryCalls[0], { projectId: job.projectId, taskId: first.taskId, runId: first.currentRunId });
  assert.equal(restored[0].status, "submission-unknown");
  assert.match(restored[0].message, /人工/);
});

test("restore keeps a confirmed running identity waiting for user resume", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 2, overlap: 0 });
  await coordinator.start(job.jobId);
  const active = await harness.store.getRefinementTile(job.jobId, "r1c1");
  harness.runStatuses.set(active.currentRunId, "running");
  const restored = await coordinator.restore();
  assert.equal(restored[0].status, "running");
  assert.equal((await harness.store.getRefinementJob(job.jobId)).status, "paused");
  assert.equal(harness.submissions.length, 1);
  await coordinator.resume(job.jobId);
  assert.equal(harness.submissions.length, 1);
  assert.equal(harness.queryCalls.at(-1).runId, active.currentRunId);
});

test("restore recovers a completed run from exact Core results when its event was missed", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 2, overlap: 0 });
  await coordinator.start(job.jobId);
  const first = await harness.store.getRefinementTile(job.jobId, "r1c1");
  addCoreResult(harness, first, first.currentRunId, "delivery-recovered", "core-recovered", "recovered-result");
  harness.runStatuses.set(first.currentRunId, "completed");

  await coordinator.restore();

  const recovered = await harness.store.getRefinementTile(job.jobId, first.tileId);
  assert.equal(recovered.status, "completed");
  assert.equal(recovered.candidates.length, 1);
  assert.equal(recovered.candidates[0].coreAssetId, "core-recovered");
  assert.equal(harness.submissions.length, 1, "restore must not submit the next unstarted tile");
  assert.equal((await harness.store.getRefinementJob(job.jobId)).status, "paused");
});

test("failed tiles do not select or substitute the original automatically", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 1, overlap: 0 });
  await coordinator.start(job.jobId);
  const tile = await harness.store.getRefinementTile(job.jobId, "r1c1");
  setCoreTaskStatus(harness, job.jobId, tile, "failed");
  await coordinator.handleTaskEvent({ type: "TASK_ERROR", persisted: true, projectId: job.projectId, taskId: tile.taskId,
    runId: tile.currentRunId, error: "failed" });
  const failed = await harness.store.getRefinementTile(job.jobId, tile.tileId);
  assert.equal(failed.status, "failed");
  assert.deepEqual(failed.selection, { candidateAssetId: null, keepOriginal: false });
  assert.equal(failed.candidates.length, 0);
});

test("a tile CAS conflict preserves the concurrent selection while recording the result", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 1, overlap: 0 });
  await coordinator.start(job.jobId);
  const tile = await harness.store.getRefinementTile(job.jobId, "r1c1");
  addCoreResult(harness, tile, tile.currentRunId, "delivery-cas", "core-cas", "cas-result");
  harness.store.injectTileConflict((current) => {
    harness.store.tiles.set(current.key, {
      ...current,
      revision: current.revision + 1,
      selection: { candidateAssetId: "concurrent-candidate", keepOriginal: true }
    });
  });
  await coordinator.handleTaskEvent({ type: "TASK_RESULT", persisted: true, projectId: job.projectId, taskId: tile.taskId,
    runId: tile.currentRunId, deliveryId: "delivery-cas" });
  const saved = await harness.store.getRefinementTile(job.jobId, tile.tileId);
  assert.equal(saved.status, "completed");
  assert.deepEqual(saved.selection, { candidateAssetId: "concurrent-candidate", keepOriginal: true });
  assert.equal(saved.candidates.length, 1);
});

test("rerunTile allows rerunning a completed tile while preserving candidates and blocking concurrent runs", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 2, overlap: 0 });
  await coordinator.start(job.jobId);
  const first = await harness.store.getRefinementTile(job.jobId, "r1c1");
  addCoreResult(harness, first, first.currentRunId, "delivery-first", "core-first", "first-result");
  await coordinator.handleTaskEvent({
    type: "TASK_RESULT", persisted: true, projectId: job.projectId, taskId: first.taskId,
    runId: first.currentRunId, deliveryId: "delivery-first"
  });
  const second = await harness.store.getRefinementTile(job.jobId, "r1c2");
  addCoreResult(harness, second, second.currentRunId, "delivery-second", "core-second", "second-result");
  await coordinator.handleTaskEvent({
    type: "TASK_RESULT", persisted: true, projectId: job.projectId, taskId: second.taskId,
    runId: second.currentRunId, deliveryId: "delivery-second"
  });

  const beforeSubmissions = harness.submissions.length;
  await coordinator.rerunTile(job.jobId, "r1c1");
  const rerunFirst = await harness.store.getRefinementTile(job.jobId, "r1c1");
  assert.equal(harness.submissions.length, beforeSubmissions + 1);
  assert.equal(rerunFirst.status, "waiting");
  assert.equal(rerunFirst.candidates.length, 1);
  assert.equal(rerunFirst.history.length, 1);
  assert.equal(rerunFirst.history[0].status, "completed");

  await assert.rejects(() => coordinator.rerunTile(job.jobId, "r1c2"), /尚未结束/);
});

test("retryFailedTiles retries only recoverable failed tiles and skips manual_pause failures", async () => {
  const harness = makeHarness();
  const { coordinator, job } = await createJob(harness, { rows: 1, cols: 3, overlap: 0 });
  await coordinator.start(job.jobId);

  const first = await harness.store.getRefinementTile(job.jobId, "r1c1");
  setCoreTaskStatus(harness, job.jobId, first, "failed");
  await coordinator.handleTaskEvent({
    type: "TASK_ERROR", persisted: true, projectId: job.projectId, taskId: first.taskId,
    runId: first.currentRunId, error: "network timeout"
  });

  const second = await harness.store.getRefinementTile(job.jobId, "r1c2");
  setCoreTaskStatus(harness, job.jobId, second, "failed");
  await coordinator.handleTaskEvent({
    type: "TASK_ERROR", persisted: true, projectId: job.projectId, taskId: second.taskId,
    runId: second.currentRunId, error: "content_policy safety violation"
  });

  const third = await harness.store.getRefinementTile(job.jobId, "r1c3");
  addCoreResult(harness, third, third.currentRunId, "delivery-3", "core-3", "third-result");
  await coordinator.handleTaskEvent({
    type: "TASK_RESULT", persisted: true, projectId: job.projectId, taskId: third.taskId,
    runId: third.currentRunId, deliveryId: "delivery-3"
  });

  const result = await coordinator.retryFailedTiles(job.jobId);
  assert.deepEqual(result.retriedTileIds, ["r1c1"]);
  assert.deepEqual(result.skippedManualTileIds, ["r1c2"]);
  assert.equal((await harness.store.getRefinementTile(job.jobId, "r1c1")).status, "waiting");
  assert.equal((await harness.store.getRefinementTile(job.jobId, "r1c2")).status, "failed");
  assert.equal((await harness.store.getRefinementTile(job.jobId, "r1c3")).status, "completed");
});
