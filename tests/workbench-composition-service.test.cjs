const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const path = require("node:path");

const servicePath = path.resolve(__dirname, "../renderer/canvas/workbench/services/compositionService.mjs");
const workerPath = path.resolve(__dirname, "../renderer/canvas/workbench/workers/compositionWorker.mjs");

async function importService() {
  return import(pathToFileURL(servicePath));
}

async function importWorker() {
  return import(pathToFileURL(workerPath));
}

function digest(blob) {
  return blob.arrayBuffer().then((buffer) => createHash("sha256").update(Buffer.from(buffer)).digest("hex"));
}

function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}

function rect(x, y, width, height) {
  return { x, y, width, height };
}

function makeJob(overrides = {}) {
  return {
    jobId: "job-1",
    projectId: "project-1",
    sourceAssetId: "source-1",
    sourceHash: sha256Text("source"),
    sourceWidth: 4,
    sourceHeight: 2,
    planRevision: 3,
    selectionRevision: 7,
    ...overrides
  };
}

function makeTiles({ mode = "strict", selectionType = "candidate" } = {}) {
  const cores = [rect(0, 0, 2, 2), rect(2, 0, 2, 2)];
  const expanded = mode === "context"
    ? [rect(0, 0, 3, 2), rect(1, 0, 3, 2)]
    : cores;
  return cores.map((coreRect, index) => {
    const selection = selectionType === "original"
      ? { type: "original", assetId: "source-1", sha256: sha256Text("source") }
      : {
        type: "candidate",
        assetId: `candidate-${index + 1}`,
        runId: `run-${index + 1}`,
        deliveryId: `delivery-${index + 1}`,
        resultId: `result-${index + 1}`,
        sha256: sha256Text(`candidate-${index + 1}`)
      };
    const expandedRect = expanded[index];
    return {
      jobId: "job-1",
      tileId: `tile-${index + 1}`,
      ordinal: index,
      coreRect,
      expandedRect,
      contentRect: rect(coreRect.x - expandedRect.x, coreRect.y - expandedRect.y, coreRect.width, coreRect.height),
      inputAssetId: `input-${index + 1}`,
      taskId: `task-${index + 1}`,
      selectedForRun: `run-${index + 1}`,
      status: "completed",
      candidates: selectionType === "candidate" ? [{
        assetId: selection.assetId,
        runId: selection.runId,
        deliveryId: selection.deliveryId,
        resultId: selection.resultId
      }] : [],
      selection
    };
  });
}

function pngBlob(text = "png-result") {
  return new Blob([text], { type: "image/png" });
}

function makeStore({ job = makeJob(), tiles = makeTiles(), sourceBlob = pngBlob("source"), candidateBlobs } = {}) {
  const attempts = new Map();
  const savedAssets = new Map();
  const candidateBytes = candidateBlobs || new Map([
    ["candidate-1", pngBlob("candidate-1")],
    ["candidate-2", pngBlob("candidate-2")]
  ]);
  const assets = new Map([[job.sourceAssetId, sourceBlob]]);
  for (const [assetId, blob] of candidateBytes) assets.set(assetId, blob);
  const metadata = new Map();
  metadata.set(job.sourceAssetId, {
    assetId: job.sourceAssetId, jobId: job.jobId, role: "source", sha256: job.sourceHash,
    size: sourceBlob.size, mimeType: sourceBlob.type
  });
  for (const tile of tiles) {
    const candidateAssetId = tile.selection?.type === "candidate"
      ? tile.selection.assetId
      : tile.selection?.keepOriginal === true ? null : tile.selection?.candidateAssetId;
    if (!candidateAssetId) continue;
    const candidate = tile.candidates?.find((entry) => entry.assetId === candidateAssetId || entry.coreAssetId === candidateAssetId);
    const blob = candidateBytes.get(candidate?.assetId || candidateAssetId);
    const sha256 = tile.selection?.type === "candidate" ? tile.selection.sha256 : candidate?.sha256;
    if (blob && sha256) metadata.set(candidate?.assetId || candidateAssetId, {
      assetId: candidate?.assetId || candidateAssetId, jobId: job.jobId, role: "candidate",
      sha256, size: blob.size, mimeType: blob.type
    });
  }

  const store = {
    jobs: new Map([[job.jobId, structuredClone(job)]]),
    tiles: new Map([[job.jobId, structuredClone(tiles)]]),
    attempts,
    savedAssets,
    assets,
    metadata,
    events: [],
    async getRefinementJob(jobId) { return structuredClone(this.jobs.get(jobId)); },
    async listRefinementTiles(jobId) { return structuredClone(this.tiles.get(jobId) || []); },
    async getRefinementAssetMetadata(assetId) { return structuredClone(metadata.get(assetId)); },
    async createCompositionAttempt(attempt) {
      this.events.push(["create-attempt", attempt.compositionId]);
      const created = { ...structuredClone(attempt), revision: 1 };
      attempts.set(attempt.compositionId, created);
      return structuredClone(created);
    },
    async getCompositionAttempt(compositionId) { return structuredClone(attempts.get(compositionId)); },
    async listCompositionAttempts(jobId) {
      return [...attempts.values()].filter((attempt) => attempt.jobId === jobId).map((attempt) => structuredClone(attempt));
    },
    async updateCompositionAttempt(compositionId, expectedRevision, patch) {
      const current = attempts.get(compositionId);
      if (!current || current.revision !== expectedRevision) throw Object.assign(new Error("revision conflict"), { name: "ConflictError" });
      const updated = { ...current, ...structuredClone(patch), revision: current.revision + 1 };
      attempts.set(compositionId, updated);
      this.events.push(["update-attempt", compositionId, patch.status]);
      return structuredClone(updated);
    },
    async loadRefinementAssetBlob(assetId) {
      this.events.push(["load-blob", assetId]);
      return assets.get(assetId);
    },
    async saveRefinementAsset(asset, blob) {
      this.events.push(["save-asset", asset.assetId]);
      savedAssets.set(asset.assetId, { metadata: structuredClone(asset), blob });
      assets.set(asset.assetId, blob);
      return structuredClone(asset);
    }
  };
  return store;
}

class FakeWorker {
  constructor({ outputBlob = pngBlob(), stall = false, fail = null, onStarted } = {}) {
    this.messages = [];
    this.terminated = false;
    this.outputBlob = outputBlob;
    this.stall = stall;
    this.fail = fail;
    this.onStarted = onStarted;
    this.candidateQueue = [];
    this.assetReplies = [];
  }

  postMessage(message) {
    this.messages.push(message);
    if (message.type === "compose") {
      this.requestId = message.requestId;
      this.sourceBlob = message.sourceBlob;
      this.sourceWidth = message.sourceWidth;
      this.sourceHeight = message.sourceHeight;
      this.candidateQueue = message.tiles.filter((tile) => tile.selection.type === "candidate");
      this.onStarted?.(message, this);
      if (!this.candidateQueue.length) this.finish();
      else this.requestNext();
      return;
    }
    if (message.type === "asset-response") {
      this.assetReplies.push(message);
      if (this.candidateQueue.length) this.requestNext();
      else this.finish();
    } else if (message.type === "asset-error") {
      this.emit({ type: "error", requestId: this.requestId, name: message.name, message: message.message });
    }
  }

  requestNext() {
    const tile = this.candidateQueue.shift();
    if (!tile) return this.finish();
    queueMicrotask(() => this.emit({
      type: "asset-request", requestId: this.requestId, tileId: tile.tileId,
      assetId: tile.selection.assetId, sha256: tile.selection.sha256
    }));
  }

  finish() {
    if (this.stall || this.terminated) return;
    queueMicrotask(() => {
      if (this.fail) this.emit({ type: "error", requestId: this.requestId, name: this.fail.name || "Error", message: this.fail.message });
      else this.emit({
        type: "result", requestId: this.requestId, blob: this.outputBlob,
        width: this.sourceWidth, height: this.sourceHeight
      });
    });
  }

  emit(data) { this.onmessage?.({ data }); }
  terminate() { this.terminated = true; }
}

function makeHarness(options = {}) {
  const store = options.store || makeStore(options);
  let id = 0;
  const workers = [];
  const coreCalls = [];
  const queryCalls = [];
  const serviceOptions = {
    store,
    fingerprintBlob: options.fingerprintBlob || (async (blob) => ({ sha256: await digest(blob), size: blob.size, mimeType: blob.type })),
    workerFactory: options.workerFactory || (() => {
      const worker = new FakeWorker({
        outputBlob: options.outputBlob,
        stall: options.stall,
        fail: options.workerError,
        onStarted: options.onWorkerStarted
      });
      workers.push(worker);
      return worker;
    }),
    saveCoreComposition: options.saveCoreComposition || (async (payload) => {
      coreCalls.push(payload);
      return { status: "saved", compositionId: payload.attempt.compositionId, receiptId: "receipt-1" };
    }),
    queryCoreComposition: options.queryCoreComposition || (async (...args) => {
      queryCalls.push(args);
      return null;
    }),
    uuid: options.uuid || (() => `composition-${++id}`),
    now: options.now || (() => 1000 + id),
    ...options.serviceOptions
  };
  return { store, workers, coreCalls, queryCalls, serviceOptions };
}

async function createService(harness) {
  const { createCompositionService } = await importService();
  return createCompositionService(harness.serviceOptions);
}

async function waitUntil(predicate) {
  for (let index = 0; index < 40; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("timed out waiting for condition");
}

test("persists an immutable candidate and geometry snapshot before loading source or starting the worker", async () => {
  const harness = makeHarness();
  const service = await createService(harness);
  const previewPromise = service.preview("job-1");
  await previewPromise;

  const attempt = [...harness.store.attempts.values()][0];
  assert.equal(attempt.status, "ready");
  assert.equal(attempt.sourceHash, sha256Text("source"));
  assert.equal(attempt.planRevision, 3);
  assert.equal(attempt.selectionRevision, 7);
  assert.deepEqual(attempt.tiles.map(({ selection, coreRect, expandedRect, contentRect }) => ({ selection, coreRect, expandedRect, contentRect })),
    harness.store.tiles.get("job-1").map(({ selection, coreRect, expandedRect, contentRect }) => ({ selection, coreRect, expandedRect, contentRect })));
  assert.equal(harness.store.events[0][0], "create-attempt");
  assert.equal(harness.store.events[1][0], "load-blob");
  assert.equal(harness.workers.length, 1);
});

test("passes strict and context mode parameters through to the worker", async () => {
  const strictHarness = makeHarness();
  const strictService = await createService(strictHarness);
  await strictService.preview("job-1", { mode: "strict", featherWidth: 0 });
  const strictMessage = strictHarness.workers[0].messages.find(({ type }) => type === "compose");
  assert.equal(strictMessage.options.mode, "strict");
  assert.equal(strictMessage.options.featherWidth, 0);

  const contextHarness = makeHarness({ tiles: makeTiles({ mode: "context" }) });
  const contextService = await createService(contextHarness);
  await contextService.preview("job-1", { mode: "context", featherWidth: 2 });
  const contextMessage = contextHarness.workers[0].messages.find(({ type }) => type === "compose");
  assert.equal(contextMessage.options.mode, "context");
  assert.equal(contextMessage.options.featherWidth, 2);

  const invalidContextHarness = makeHarness({ tiles: makeTiles() });
  const invalidContextService = await createService(invalidContextHarness);
  await assert.rejects(invalidContextService.preview("job-1", { mode: "context", featherWidth: 1 }), /expandedRect.*重叠/);
  assert.equal(invalidContextHarness.workers.length, 0);
});

test("passes the exact Worker error message back to the caller and marks the attempt failed", async () => {
  const harness = makeHarness({ workerError: Object.assign(new Error("像素尺寸与 expandedRect 不一致。"), { name: "RangeError" }) });
  const service = await createService(harness);
  await assert.rejects(service.preview("job-1"), (error) => error.name === "RangeError" && error.message === "像素尺寸与 expandedRect 不一致。");
  assert.equal([...harness.store.attempts.values()][0].status, "failed");
});

test("aborting terminates the Worker and leaves a retryable cancelled attempt", async () => {
  const harness = makeHarness({ stall: true });
  const service = await createService(harness);
  const controller = new AbortController();
  const previewPromise = service.preview("job-1", { signal: controller.signal });
  await waitUntil(() => harness.workers.length === 1 && harness.workers[0].messages.some(({ type }) => type === "compose"));
  controller.abort();
  await assert.rejects(previewPromise, (error) => error.name === "AbortError");
  assert.equal(harness.workers[0].terminated, true);
  assert.equal([...harness.store.attempts.values()][0].status, "cancelled");
});

test("marks a preview stale and does not save its PNG when selection changes during Worker composition", async () => {
  const store = makeStore();
  const harness = makeHarness({ store, onWorkerStarted: () => {
    store.jobs.get("job-1").selectionRevision += 1;
  } });
  const service = await createService(harness);
  await assert.rejects(service.preview("job-1"), /选择.*变化|stale|过期/i);
  assert.equal([...store.attempts.values()][0].status, "stale");
  assert.equal(store.savedAssets.size, 0);
});

test("requires one explicit selection for each tile before persisting an attempt", async () => {
  const tiles = makeTiles();
  delete tiles[1].selection;
  const harness = makeHarness({ tiles });
  const service = await createService(harness);
  await assert.rejects(service.preview("job-1"), /选择/);
  assert.equal(harness.store.attempts.size, 0);
  assert.equal(harness.workers.length, 0);
});

test("normalizes P03 candidateAssetId selection into a frozen candidate identity", async () => {
  const tiles = makeTiles();
  tiles.forEach((tile) => {
    tile.candidates[0].coreAssetId = `core-${tile.tileId}`;
    tile.candidates[0].sha256 = tile.selection.sha256;
    tile.selection = { candidateAssetId: tile.candidates[0].assetId, keepOriginal: false };
  });
  const harness = makeHarness({ tiles });
  const service = await createService(harness);
  await service.preview("job-1");
  const attempt = [...harness.store.attempts.values()][0];
  assert.deepEqual(attempt.tiles.map(({ selection }) => selection), tiles.map((tile) => ({
    type: "candidate",
    assetId: tile.candidates[0].assetId,
    runId: tile.candidates[0].runId,
    deliveryId: tile.candidates[0].deliveryId,
    resultId: tile.candidates[0].resultId,
    sha256: tile.candidates[0].sha256
  })));
});

test("normalizes P03 keepOriginal selection to the frozen source identity", async () => {
  const tiles = makeTiles();
  tiles.forEach((tile) => { tile.selection = { candidateAssetId: tile.candidates[0].assetId, keepOriginal: true }; });
  const harness = makeHarness({ tiles });
  const service = await createService(harness);
  await service.preview("job-1");
  const attempt = [...harness.store.attempts.values()][0];
  assert.deepEqual(attempt.tiles.map(({ selection }) => selection), tiles.map(() => ({
    type: "original", assetId: "source-1", sha256: sha256Text("source")
  })));
});

test("rejects P03 candidateAssetId that no longer exists in the tile candidates", async () => {
  const tiles = makeTiles();
  tiles[0].selection = { candidateAssetId: "deleted-candidate", keepOriginal: false };
  const harness = makeHarness({ tiles });
  const service = await createService(harness);
  await assert.rejects(service.preview("job-1"), /候选.*(不存在|缺失|不属于)/);
  assert.equal(harness.store.attempts.size, 0);
  assert.equal(harness.workers.length, 0);
});

test("refuses output-pixel and estimated working-memory limits before starting a Worker", async () => {
  const pixelHarness = makeHarness({ serviceOptions: { maxOutputPixels: 7 } });
  const pixelService = await createService(pixelHarness);
  await assert.rejects(pixelService.preview("job-1"), /像素数.*限制/);
  assert.equal(pixelHarness.workers.length, 0);
  assert.equal(pixelHarness.store.events.some(([type]) => type === "load-blob"), false);

  const memoryHarness = makeHarness({ serviceOptions: { maxWorkingBytes: 1 } });
  const memoryService = await createService(memoryHarness);
  await assert.rejects(memoryService.preview("job-1"), /工作内存.*限制/);
  assert.equal(memoryHarness.workers.length, 0);
  assert.equal(memoryHarness.store.events.some(([type]) => type === "load-blob"), false);
});

test("saves the Worker PNG with a SHA-256 and marks the attempt ready", async () => {
  const outputBlob = pngBlob("composed-png");
  const harness = makeHarness({ outputBlob });
  const service = await createService(harness);
  const result = await service.preview("job-1");
  const attempt = await harness.store.getCompositionAttempt(result.compositionId);
  const asset = harness.store.savedAssets.get(attempt.previewAssetId);
  assert.equal(asset.metadata.role, "composition");
  assert.equal(asset.metadata.sha256, await digest(outputBlob));
  assert.equal(asset.metadata.size, outputBlob.size);
  assert.equal(attempt.status, "ready");
});

test("rechecks selection revision before core save", async () => {
  const harness = makeHarness();
  const service = await createService(harness);
  const { compositionId } = await service.preview("job-1");
  harness.store.jobs.get("job-1").selectionRevision += 1;
  await assert.rejects(service.save("job-1", compositionId), /选择.*变化|stale|过期/i);
  assert.equal(harness.coreCalls.length, 0);
});

test("rechecks plan revision and source hash before core save", async () => {
  const planHarness = makeHarness();
  const planService = await createService(planHarness);
  const planPreview = await planService.preview("job-1");
  planHarness.store.jobs.get("job-1").planRevision += 1;
  await assert.rejects(planService.save("job-1", planPreview.compositionId), /计划.*变化|stale|过期/i);
  assert.equal(planHarness.coreCalls.length, 0);

  const sourceHarness = makeHarness();
  const sourceService = await createService(sourceHarness);
  const sourcePreview = await sourceService.preview("job-1");
  sourceHarness.store.jobs.get("job-1").sourceHash = "changed-source-hash";
  await assert.rejects(sourceService.save("job-1", sourcePreview.compositionId), /原图|source|过期/i);
  assert.equal(sourceHarness.coreCalls.length, 0);
});

test("rechecks revisions after loading the preview Blob and immediately before core save", async () => {
  const harness = makeHarness();
  const service = await createService(harness);
  const preview = await service.preview("job-1");
  const load = harness.store.loadRefinementAssetBlob.bind(harness.store);
  harness.store.loadRefinementAssetBlob = async (assetId) => {
    if (assetId === preview.assetId) harness.store.jobs.get("job-1").selectionRevision += 1;
    return load(assetId);
  };
  await assert.rejects(service.save("job-1", preview.compositionId), /选择.*变化|stale|过期/i);
  assert.equal(harness.coreCalls.length, 0);
  assert.equal(harness.store.attempts.get(preview.compositionId).status, "stale");
});

test("passes the saved job, attempt, and exact preview Blob into the core save callback", async () => {
  const harness = makeHarness();
  const service = await createService(harness);
  const preview = await service.preview("job-1");
  const attempt = await harness.store.getCompositionAttempt(preview.compositionId);
  const expectedBlob = await harness.store.loadRefinementAssetBlob(attempt.previewAssetId);
  await service.save("job-1", preview.compositionId);
  assert.equal(harness.coreCalls.length, 1);
  assert.equal(harness.coreCalls[0].job.jobId, "job-1");
  assert.equal(harness.coreCalls[0].attempt.compositionId, preview.compositionId);
  assert.equal(harness.coreCalls[0].blob, expectedBlob);
  assert.equal(harness.store.attempts.get(preview.compositionId).status, "saved");
});

test("a confirmed core receipt is written once and never submitted again", async () => {
  const harness = makeHarness();
  const service = await createService(harness);
  const preview = await service.preview("job-1");
  const first = await service.save("job-1", preview.compositionId);
  const second = await service.save("job-1", preview.compositionId);
  assert.equal(first.status, "saved");
  assert.deepEqual(second, first);
  assert.equal(harness.coreCalls.length, 1);
});

test("an unknown core response is queried with the same ID without retrying the save", async () => {
  const receipt = { status: "saved", compositionId: "composition-1", receiptId: "recovered-receipt" };
  const harness = makeHarness({
    saveCoreComposition: async (payload) => {
      harness.coreCalls.push(payload);
      return { status: "unknown" };
    },
    queryCoreComposition: async (jobId, compositionId) => {
      harness.queryCalls.push([jobId, compositionId]);
      return receipt;
    }
  });
  const service = await createService(harness);
  const preview = await service.preview("job-1");
  const result = await service.save("job-1", preview.compositionId);
  assert.deepEqual(harness.queryCalls, [["job-1", preview.compositionId]]);
  assert.equal(harness.coreCalls.length, 1);
  assert.equal(harness.workers.length, 1);
  assert.deepEqual(result, receipt);
  assert.deepEqual(harness.store.attempts.get(preview.compositionId).coreReceipt, receipt);
});

test("the Worker decodes candidates in order, crops an expanded strict candidate, and encodes PNG", async () => {
  const { composeImageBlobs } = await importWorker();
  const sourceBlob = pngBlob("source-image");
  const firstBlob = pngBlob("candidate-expanded");
  const secondBlob = pngBlob("candidate-core");
  const bitmaps = new Map([
    [sourceBlob, makeBitmap(4, 1, [[1, 1, 1, 255], [2, 2, 2, 255], [3, 3, 3, 255], [4, 4, 4, 255]])],
    [firstBlob, makeBitmap(3, 1, [[20, 0, 0, 255], [21, 0, 0, 255], [22, 0, 0, 255]])],
    [secondBlob, makeBitmap(2, 1, [[30, 0, 0, 255], [31, 0, 0, 255]])]
  ]);
  const sourceTiles = [
    workerTile("tile-1", rect(0, 0, 2, 1), rect(0, 0, 3, 1), rect(0, 0, 2, 1), "candidate-1"),
    workerTile("tile-2", rect(2, 0, 2, 1), rect(1, 0, 3, 1), rect(1, 0, 2, 1), "candidate-2")
  ];
  const loaded = [];
  const result = await composeImageBlobs({
    sourceBlob, sourceWidth: 4, sourceHeight: 1, tiles: sourceTiles,
    options: { mode: "strict", featherWidth: 0, maxOutputPixels: 16, maxWorkingBytes: 1024 * 1024 }
  }, {
    createImageBitmap: async (blob) => bitmaps.get(blob),
    OffscreenCanvas: FakeCanvas,
    ImageData: FakeImageData,
    async loadCandidateBlob({ tile }) {
      loaded.push(tile.tileId);
      return tile.tileId === "tile-1" ? firstBlob : secondBlob;
    }
  });
  assert.deepEqual(loaded, ["tile-1", "tile-2"]);
  assert.equal(result.blob.type, "image/png");
  assert.deepEqual(JSON.parse(await result.blob.text()), [20, 0, 0, 255, 21, 0, 0, 255, 30, 0, 0, 255, 31, 0, 0, 255]);
  assert.equal(bitmaps.get(sourceBlob).closed, true);
  assert.equal(bitmaps.get(firstBlob).closed, true);
  assert.equal(bitmaps.get(secondBlob).closed, true);
});

test("the Worker crops explicit original selections from the source bitmap using tile geometry", async () => {
  const { composeImageBlobs } = await importWorker();
  const sourceBlob = pngBlob("source-image");
  const sourceBitmap = makeBitmap(4, 1, [[1, 0, 0, 255], [2, 0, 0, 255], [3, 0, 0, 255], [4, 0, 0, 255]]);
  const result = await composeImageBlobs({
    sourceBlob,
    sourceWidth: 4,
    sourceHeight: 1,
    tiles: [
      originalWorkerTile("tile-1", rect(0, 0, 2, 1), rect(0, 0, 3, 1), rect(0, 0, 2, 1)),
      originalWorkerTile("tile-2", rect(2, 0, 2, 1), rect(1, 0, 3, 1), rect(1, 0, 2, 1))
    ],
    options: { mode: "context", featherWidth: 1, maxOutputPixels: 8, maxWorkingBytes: 1024 * 1024 }
  }, {
    createImageBitmap: async () => sourceBitmap,
    OffscreenCanvas: FakeCanvas,
    ImageData: FakeImageData
  });
  assert.deepEqual(JSON.parse(await result.blob.text()), [1, 0, 0, 255, 2, 0, 0, 255, 3, 0, 0, 255, 4, 0, 0, 255]);
  assert.equal(sourceBitmap.closed, true);
});

test("the Worker rejects candidate pixels whose dimensions cannot be explained by geometry", async () => {
  const { composeImageBlobs } = await importWorker();
  const sourceBlob = pngBlob("source-image");
  const candidate = pngBlob("candidate");
  await assert.rejects(composeImageBlobs({
    sourceBlob, sourceWidth: 2, sourceHeight: 1,
    tiles: [{
      tileId: "tile-1", coreRect: rect(0, 0, 2, 1), expandedRect: rect(0, 0, 2, 1),
      contentRect: rect(0, 0, 2, 1),
      selection: { type: "candidate", assetId: "candidate", runId: "run-1", deliveryId: "delivery-1", resultId: "result-1", sha256: sha256Text("candidate") }
    }],
    options: { mode: "strict", featherWidth: 0, maxOutputPixels: 8, maxWorkingBytes: 1024 * 1024 }
  }, {
    createImageBitmap: async (blob) => blob === sourceBlob
      ? makeBitmap(2, 1, [[1, 0, 0, 255], [2, 0, 0, 255]])
      : makeBitmap(1, 1, [[3, 0, 0, 255]]),
    OffscreenCanvas: FakeCanvas,
    ImageData: FakeImageData,
    loadCandidateBlob: async () => candidate
  }), /strict 模式候选像素必须/);
});

test("the Worker reports missing bitmap and OffscreenCanvas support clearly", async () => {
  const { composeImageBlobs } = await importWorker();
  await assert.rejects(composeImageBlobs({}, { createImageBitmap: undefined, OffscreenCanvas: FakeCanvas }), /createImageBitmap/);
  await assert.rejects(composeImageBlobs({}, { createImageBitmap: async () => ({}), OffscreenCanvas: undefined }), /OffscreenCanvas/);
});

test("the Worker message protocol preserves requestId, requests one candidate, reports progress, and returns a Blob", async () => {
  const { attachCompositionWorker } = await importWorker();
  const sourceBlob = pngBlob("source-image");
  const candidateBlob = pngBlob("candidate-image");
  const messages = [];
  const scope = {
    createImageBitmap: async (blob) => blob === sourceBlob
      ? makeBitmap(2, 1, [[1, 0, 0, 255], [2, 0, 0, 255]])
      : makeBitmap(2, 1, [[20, 0, 0, 255], [21, 0, 0, 255]]),
    OffscreenCanvas: FakeCanvas,
    ImageData: FakeImageData,
    postMessage(message) {
      messages.push(message);
      if (message.type === "asset-request") {
        queueMicrotask(() => void scope.onmessage({ data: {
          type: "asset-response", requestId: message.requestId, tileId: message.tileId,
          assetId: message.assetId, blob: candidateBlob
        } }));
      }
    }
  };
  attachCompositionWorker(scope);
  await scope.onmessage({ data: {
    type: "compose", requestId: "request-7", sourceBlob, sourceWidth: 2, sourceHeight: 1,
    tiles: [workerTile("tile-1", rect(0, 0, 2, 1), rect(0, 0, 2, 1), rect(0, 0, 2, 1), "candidate-1")],
    options: { mode: "strict", featherWidth: 0, maxOutputPixels: 8, maxWorkingBytes: 1024 * 1024 }
  } });
  assert.equal(messages.find(({ type }) => type === "asset-request").requestId, "request-7");
  assert.equal(messages.some(({ type, requestId }) => type === "progress" && requestId === "request-7"), true);
  const result = messages.find(({ type }) => type === "result");
  assert.equal(result.requestId, "request-7");
  assert.equal(result.blob.type, "image/png");
});

function makeBitmap(width, height, pixels) {
  return { width, height, pixels: Uint8ClampedArray.from(pixels.flat()), close() { this.closed = true; } };
}

function workerTile(tileId, coreRect, expandedRect, contentRect, assetId) {
  return {
    tileId, coreRect, expandedRect, contentRect,
    selection: { type: "candidate", assetId, runId: `run-${tileId}`, deliveryId: `delivery-${tileId}`, resultId: `result-${tileId}`, sha256: `hash-${tileId}` }
  };
}

function originalWorkerTile(tileId, coreRect, expandedRect, contentRect) {
  return {
    tileId, coreRect, expandedRect, contentRect,
    selection: { type: "original", assetId: "source", sha256: sha256Text("source") }
  };
}

class FakeImageData {
  constructor(data, width, height) {
    this.data = data;
    this.width = width;
    this.height = height;
  }
}

class FakeCanvas {
  constructor(width, height) {
    this._width = width;
    this._height = height;
    this.resetPixels();
  }

  get width() { return this._width; }
  set width(value) { this._width = value; this.resetPixels(); }
  get height() { return this._height; }
  set height(value) { this._height = value; this.resetPixels(); }

  resetPixels() { this.pixels = new Uint8ClampedArray(this._width * this._height * 4); }

  getContext() {
    return {
      clearRect: () => this.pixels.fill(0),
      drawImage: (bitmap, ...args) => {
        let sx = 0, sy = 0, sw = bitmap.width, sh = bitmap.height, dx = 0, dy = 0, dw = bitmap.width, dh = bitmap.height;
        if (args.length === 8) [sx, sy, sw, sh, dx, dy, dw, dh] = args;
        else if (args.length === 2) [dx, dy] = args;
        assert.equal(sw, dw, "fake canvas does not scale width");
        assert.equal(sh, dh, "fake canvas does not scale height");
        for (let y = 0; y < sh; y += 1) {
          for (let x = 0; x < sw; x += 1) {
            const sourceOffset = ((sy + y) * bitmap.width + sx + x) * 4;
            const targetOffset = ((dy + y) * this.width + dx + x) * 4;
            this.pixels.set(bitmap.pixels.subarray(sourceOffset, sourceOffset + 4), targetOffset);
          }
        }
      },
      getImageData: (x, y, width, height) => {
        const pixels = new Uint8ClampedArray(width * height * 4);
        for (let row = 0; row < height; row += 1) {
          const from = ((y + row) * this.width + x) * 4;
          pixels.set(this.pixels.subarray(from, from + width * 4), row * width * 4);
        }
        return { data: pixels, width, height };
      },
      putImageData: (imageData, x, y) => {
        for (let row = 0; row < imageData.height; row += 1) {
          const from = row * imageData.width * 4;
          const to = ((y + row) * this.width + x) * 4;
          this.pixels.set(imageData.data.subarray(from, from + imageData.width * 4), to);
        }
      }
    };
  }

  async convertToBlob({ type }) {
    return new Blob([JSON.stringify([...this.pixels])], { type });
  }
}
