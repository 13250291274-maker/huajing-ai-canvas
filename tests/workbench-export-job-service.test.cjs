const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const servicePath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "services", "exportJobService.mjs");

async function loadService() {
  return (await import(pathToFileURL(servicePath))).createExportJobService;
}

function makePlan(overrides = {}) {
  return {
    valid: true,
    exportId: "export-1",
    mode: "directory",
    outputName: "画境导出-export-1",
    items: [{ assetId: "asset-1", size: 5, sha256: "a".repeat(64), fileName: "作品.png", relativePath: "images/作品.png" }],
    ...overrides
  };
}

function fakeBridge({ onChunk, finishStatus = "completed" } = {}) {
  const calls = [];
  const listeners = new Map();
  return {
    calls,
    async beginWorkbenchExport(plan) { calls.push(["begin", plan]); return { status: "started", jobId: "job-1" }; },
    async writeWorkbenchExportChunk(jobId, assetId, offset, chunk) {
      calls.push(["chunk", jobId, assetId, offset, chunk.byteLength]);
      await onChunk?.({ jobId, assetId, offset, chunk });
      return { accepted: true, nextOffset: offset + chunk.byteLength };
    },
    async finishWorkbenchExportAsset(jobId, assetId) { calls.push(["finish-asset", jobId, assetId]); return { accepted: true }; },
    async finishWorkbenchExport(jobId) { calls.push(["finish", jobId]); return { status: finishStatus }; },
    async cancelWorkbenchExport(jobId) { calls.push(["cancel", jobId]); return { status: "cancelled" }; },
    onWorkbenchExportProgress(listener) { listeners.set(1, listener); return 1; },
    removeWorkbenchExportProgress(id) { return listeners.delete(id); }
  };
}

test("streams each frozen asset in acknowledged slices no larger than 1 MiB", async () => {
  const createExportJobService = await loadService();
  const bytes = new Uint8Array(2 * 1024 * 1024 + 7).fill(7);
  const plan = makePlan({ items: [{ assetId: "asset-1", size: bytes.length, sha256: "a".repeat(64), fileName: "作品.png" }] });
  const bridge = fakeBridge();
  const requestedAssets = [];
  const progress = [];
  const service = createExportJobService({
    bridge,
    readAsset: async (assetId) => { requestedAssets.push(assetId); return new Blob([bytes], { type: "image/png" }); }
  });

  const result = await service.run(plan, { onProgress: (event) => progress.push(event) });
  assert.equal(result.status, "completed");
  assert.deepEqual(requestedAssets, ["asset-1"]);
  assert.deepEqual(bridge.calls.filter(([kind]) => kind === "chunk").map(([, , , offset, length]) => [offset, length]), [
    [0, 1024 * 1024],
    [1024 * 1024, 1024 * 1024],
    [2 * 1024 * 1024, 7]
  ]);
  assert.ok(bridge.calls.findIndex(([kind]) => kind === "chunk") < bridge.calls.findIndex(([kind]) => kind === "finish-asset"));
  assert.equal(bridge.calls.at(-1)[0], "finish");
  assert.ok(progress.some(({ phase }) => phase === "reading"));
});

test("rejects an invalid plan without opening a destination and marks missing frozen assets failed", async () => {
  const createExportJobService = await loadService();
  const bridge = fakeBridge();
  const service = createExportJobService({ bridge, readAsset: async () => null });

  const invalid = await service.run(makePlan({ valid: false }));
  assert.equal(invalid.status, "rejected");
  assert.equal(bridge.calls.length, 0);

  const missing = await service.run(makePlan());
  assert.equal(missing.status, "failed");
  assert.ok(bridge.calls.some(([kind]) => kind === "cancel"));
  assert.equal(bridge.calls.some(([kind]) => kind === "finish"), false);
});

test("cancellation stops the next chunk and never sends finish", async () => {
  const createExportJobService = await loadService();
  const bytes = new Uint8Array(1024 * 1024 + 1).fill(9);
  const controller = new AbortController();
  const bridge = fakeBridge({ onChunk: ({ offset }) => { if (offset === 0) controller.abort(); } });
  const service = createExportJobService({ bridge, readAsset: async () => new Blob([bytes]) });

  const result = await service.run(makePlan({ items: [{ assetId: "asset-1", size: bytes.length, sha256: "b".repeat(64), fileName: "作品.png" }] }), { signal: controller.signal });
  assert.equal(result.status, "cancelled");
  assert.equal(bridge.calls.filter(([kind]) => kind === "chunk").length, 1);
  assert.ok(bridge.calls.some(([kind]) => kind === "cancel"));
  assert.equal(bridge.calls.some(([kind]) => kind === "finish"), false);
});

test("reports explicitly skipped missing items as a completed partial export", async () => {
  const createExportJobService = await loadService();
  const bridge = fakeBridge({ finishStatus: "completed-partial" });
  const bytes = new Uint8Array([1, 2, 3, 4, 5]);
  const service = createExportJobService({ bridge, readAsset: async () => new Blob([bytes]) });
  const result = await service.run(makePlan({ status: "partial", missing: [{ assetId: "missing", reason: "gone" }] }));
  assert.equal(result.status, "completed-partial");
});
