"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const servicePath = pathToFileURL(path.join(__dirname, "..", "renderer", "canvas", "workbench", "services", "thumbnailService.mjs"));

async function loadService() {
  try {
    return await import(servicePath);
  } catch (error) {
    assert.fail("Expected thumbnail service to load; received " + (error?.code || "import error") + ".");
  }
}

function createHarness({ sha256 = "a".repeat(64), cached = [] } = {}) {
  const cache = new Map(cached.map((entry) => [entry.cacheKey, entry]));
  const calls = [];
  const item = { id: "result-1", assetId: "asset-1", origin: "project-result", type: "image" };
  const createThumbnailRequest = async ({ item: current, size, version }) => {
    calls.push(["request", current, size, version]);
    return {
      blob: new Blob(["verified source"], { type: "image/png" }),
      width: size, height: size, size: 15, mimeType: "image/png", sha256,
      cacheKey: sha256 + ":" + size + ":" + version
    };
  };
  const store = {
    async getThumbnailCache(cacheKey) { calls.push(["get", cacheKey]); return cache.get(cacheKey) || null; },
    async saveThumbnailCache(record, blob) {
      calls.push(["save", record, blob]);
      cache.set(record.cacheKey, { ...record, blob, blobSize: blob.size });
    },
    async pruneThumbnailCache(maxBytes) {
      calls.push(["prune", maxBytes]);
      return { deletedCount: 0, deletedBytes: 0, totalBytes: 0 };
    }
  };
  let generateCalls = 0;
  const generateThumbnail = async (request) => {
    generateCalls += 1;
    calls.push(["generate", request]);
    return new Blob(["thumb-bytes"], { type: "image/webp" });
  };
  return { item, cache, calls, store, createThumbnailRequest, generateThumbnail, get generateCalls() { return generateCalls; } };
}

test("returns a persistent thumbnail hit only when source hash, size, and version match", async () => {
  const { createThumbnailService } = await loadService();
  const cachedBlob = new Blob(["cached"], { type: "image/webp" });
  const harness = createHarness({ cached: [{
    cacheKey: "a".repeat(64) + ":256:thumbnail-v1", sha256: "a".repeat(64), size: 256,
    version: "thumbnail-v1", mimeType: "image/webp", blobSize: cachedBlob.size, blob: cachedBlob
  }] });
  const service = createThumbnailService({ ...harness, version: "thumbnail-v1" });

  const result = await service.loadThumbnail({ item: harness.item, size: 256 });

  assert.equal(result.cacheHit, true);
  assert.equal(result.blob, cachedBlob);
  assert.equal(result.cacheKey, "a".repeat(64) + ":256:thumbnail-v1");
  assert.equal(harness.generateCalls, 0);
  assert.equal(harness.calls.some(([name]) => name === "prune"), false);
});

test("cache miss generates and persists a 256 thumbnail before pruning", async () => {
  const { createThumbnailService } = await loadService();
  const harness = createHarness();
  const service = createThumbnailService({ ...harness, version: "thumbnail-v1", now: () => 1234 });

  const result = await service.loadThumbnail({ item: harness.item, size: 256 });

  assert.equal(result.cacheHit, false);
  assert.equal(result.blob.type, "image/webp");
  assert.equal(result.sha256, "a".repeat(64));
  assert.equal(result.size, 256);
  assert.equal(harness.generateCalls, 1);
  assert.deepEqual(harness.calls.filter(([name]) => name === "save").map(([, record]) => record), [{
    cacheKey: "a".repeat(64) + ":256:thumbnail-v1", sha256: "a".repeat(64), size: 256,
    version: "thumbnail-v1", mimeType: "image/webp", blobSize: result.blob.size, lastUsedAt: 1234
  }]);
  assert.deepEqual(harness.calls.at(-1), ["prune", 512 * 1024 * 1024]);
});

test("supports the existing 512 thumbnail size with the configured cache version", async () => {
  const { createThumbnailService } = await loadService();
  const harness = createHarness();
  const service = createThumbnailService({ ...harness, version: "thumbnail-v512" });

  const result = await service.loadThumbnail({ item: harness.item, size: 512 });

  assert.equal(result.size, 512);
  assert.equal(result.cacheKey, "a".repeat(64) + ":512:thumbnail-v512");
  assert.ok(harness.calls.some(([name, , size, version]) => name === "request" && size === 512 && version === "thumbnail-v512"));
});

test("changed source hash or version misses stale thumbnail data", async () => {
  const { createThumbnailService } = await loadService();
  const staleBlob = new Blob(["stale"], { type: "image/webp" });
  const harness = createHarness({ sha256: "b".repeat(64), cached: [{
    cacheKey: "a".repeat(64) + ":256:thumbnail-v1", sha256: "a".repeat(64), size: 256,
    version: "thumbnail-v1", mimeType: "image/webp", blobSize: staleBlob.size, blob: staleBlob
  }] });
  const service = createThumbnailService({ ...harness, version: "thumbnail-v2" });

  const result = await service.loadThumbnail({ item: harness.item, size: 256 });

  assert.equal(result.cacheHit, false);
  assert.equal(result.cacheKey, "b".repeat(64) + ":256:thumbnail-v2");
  assert.equal(harness.generateCalls, 1);
  assert.ok(harness.calls.some(([name, key]) => name === "get" && key === "b".repeat(64) + ":256:thumbnail-v2"));
});

test("rejects non-policy sizes and non-image generated Blobs", async () => {
  const { createThumbnailService } = await loadService();
  const harness = createHarness();
  const service = createThumbnailService({
    ...harness, version: "thumbnail-v1",
    generateThumbnail: async () => new Blob(["not an image"], { type: "text/plain" })
  });

  await assert.rejects(service.loadThumbnail({ item: harness.item, size: 128 }), /尺寸|size/i);
  await assert.rejects(service.loadThumbnail({ item: harness.item, size: 256 }), /图片/);
  assert.equal(harness.calls.some(([name]) => name === "save"), false);
});

test("default generator fits the image inside the selected square and closes its bitmap", async () => {
  const { createThumbnailService } = await loadService();
  const harness = createHarness();
  const previousBitmap = globalThis.createImageBitmap;
  const hadCanvas = Object.hasOwn(globalThis, "OffscreenCanvas");
  const previousCanvas = globalThis.OffscreenCanvas;
  let closeCount = 0;
  let drawArgs;
  globalThis.createImageBitmap = async () => ({ width: 400, height: 200, close() { closeCount += 1; } });
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() {
      return {
        clearRect() {},
        drawImage(...args) { drawArgs = args; }
      };
    }
    async convertToBlob({ type }) { return new Blob(["generated"], { type }); }
  };
  try {
    const service = createThumbnailService({
      store: harness.store, createThumbnailRequest: harness.createThumbnailRequest, version: "thumbnail-v1"
    });
    const result = await service.loadThumbnail({ item: harness.item, size: 256 });

    assert.equal(result.blob.type, "image/webp");
    assert.deepEqual(drawArgs.slice(1), [0, 64, 256, 128]);
    assert.equal(closeCount, 1);
  } finally {
    if (previousBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = previousBitmap;
    if (hadCanvas) globalThis.OffscreenCanvas = previousCanvas;
    else delete globalThis.OffscreenCanvas;
  }
});
