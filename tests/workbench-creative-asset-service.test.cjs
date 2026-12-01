const assert = require("node:assert/strict");
const test = require("node:test");

let createCreativeAssetService;
test.before(async () => {
  ({ createCreativeAssetService } = await import("../renderer/canvas/workbench/services/creativeAssetService.mjs"));
});

function fixture({ digest = "a".repeat(64), maxBytes = 64 * 1024 * 1024 } = {}) {
  const projects = new Map([["project-1", { id: "project-1", archived: false }]]);
  const assets = new Map();
  const blobs = new Map();
  let id = 0;
  const service = createCreativeAssetService({
    projects: { getProject: async (key) => projects.get(key) || null },
    assets: {
      createAsset: async (asset) => { assets.set(asset.id, structuredClone(asset)); return structuredClone(asset); },
      getAsset: async (key) => assets.get(key) || null,
      listAssetsByProject: async (key) => [...assets.values()].filter((asset) => asset.projectId === key)
    },
    blobs: {
      findByHashAndSize: async (sha256, size) => [...blobs.values()].filter((entry) => entry.sha256 === sha256 && entry.size === size),
      createBlob: async (blob) => { blobs.set(blob.blobId, { ...blob }); return { ...blob }; },
      getBlob: async (key) => blobs.get(key)?.blob || null
    },
    digest: async () => digest,
    uuid: () => `asset-${++id}`,
    now: () => 100 + id,
    maxBytes
  });
  return { service, projects, assets, blobs };
}

test("imports image bytes into workbench blob storage and deduplicates exact content", async () => {
  const { service, assets, blobs } = fixture();
  const source = new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" });
  const first = await service.importAsset({ projectId: "project-1", blob: source, name: "参考图.png" });
  const second = await service.importAsset({ projectId: "project-1", blob: new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" }), name: "副本.png" });

  assert.equal(first.sha256, "a".repeat(64));
  assert.equal(first.blobId, second.blobId);
  assert.equal(assets.size, 2);
  assert.equal(blobs.size, 1);
  assert.deepEqual([...new Uint8Array(await (await service.loadBlob(first.blobId)).arrayBuffer())], [1, 2, 3]);
  assert.equal(source.size, 3, "original Blob remains untouched");
});

test("keeps different bytes separate when hash and size collide", async () => {
  const { service, blobs } = fixture();
  const first = await service.importAsset({ projectId: "project-1", blob: new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" }) });
  const second = await service.importAsset({ projectId: "project-1", blob: new Blob([Uint8Array.from([1, 2, 4])], { type: "image/png" }) });

  assert.notEqual(first.blobId, second.blobId);
  assert.equal(blobs.size, 2);
});

test("keeps equal byte streams with different MIME types separately so each asset retains its format", async () => {
  const { service, blobs } = fixture();
  const bytes = Uint8Array.from([1, 2, 3]);
  const png = await service.importAsset({ projectId: "project-1", blob: new Blob([bytes], { type: "image/png" }) });
  const jpeg = await service.importAsset({ projectId: "project-1", blob: new Blob([bytes], { type: "image/jpeg" }) });
  assert.notEqual(png.blobId, jpeg.blobId);
  assert.equal((await service.loadBlob(png.blobId)).type, "image/png");
  assert.equal((await service.loadBlob(jpeg.blobId)).type, "image/jpeg");
  assert.equal(blobs.size, 2);
});

test("rejects missing projects, non-image data, and oversized blobs before storage", async () => {
  const { service, assets, blobs } = fixture({ maxBytes: 3 });
  await assert.rejects(service.importAsset({ projectId: "missing", blob: new Blob(["x"], { type: "image/png" }) }), /项目/);
  await assert.rejects(service.importAsset({ projectId: "project-1", blob: new Blob(["x"], { type: "text/plain" }) }), /图片/);
  await assert.rejects(service.importAsset({ projectId: "project-1", blob: new Blob([new Uint8Array(4)], { type: "image/png" }) }), /上限/);
  assert.equal(assets.size, 0);
  assert.equal(blobs.size, 0);
});

