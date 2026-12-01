const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/services/creativeDeliveryExporter.mjs");

function sha256(bytes) { return createHash("sha256").update(bytes).digest("hex"); }

async function fakeContactSheets({ items }) {
  return [{ fileName: "contact-sheet-01.png", blob: new Blob([items.map(({ title }) => title).join("|")], { type: "image/png" }) }];
}

async function fixture({ includePrompts = false } = {}) {
  const { createCreativeDeliveryExporter } = await import(pathToFileURL(modulePath));
  const contentA = Buffer.from([1, 2, 3]);
  const contentB = Buffer.from([4, 5, 6, 7]);
  const blobA = new Blob([contentA], { type: "image/png" });
  const blobB = new Blob([contentB], { type: "image/jpeg" });
  const versions = new Map([
    ["version-a", { id: "version-a", projectId: "creative-project-a", assetId: "asset-a", assetSha256: sha256(contentA), assetSize: 3, assetMimeType: "image/png", title: "正面 <主图>", recipeSnapshot: { prompt: "私密提示词 A" } }],
    ["version-b", { id: "version-b", projectId: "creative-project-a", assetId: "asset-b", assetSha256: sha256(contentB), assetSize: 4, assetMimeType: "image/jpeg", title: "背面", recipeSnapshot: { prompt: "私密提示词 B" } }]
  ]);
  const assets = new Map([
    ["asset-a", { id: "asset-a", projectId: "creative-project-a", blobId: "blob-a", sha256: sha256(contentA), size: 3, mimeType: "image/png" }],
    ["asset-b", { id: "asset-b", projectId: "creative-project-a", blobId: "blob-b", sha256: sha256(contentB), size: 4, mimeType: "image/jpeg" }]
  ]);
  const delivery = {
    id: "delivery-a", projectId: "creative-project-a", frozen: true, status: "frozen",
    snapshot: {
      versionIds: ["version-a", "version-b"],
      outputOrder: ["version-b", "version-a"],
      summary: [
        { versionId: "version-b", assetId: "asset-b", sha256: sha256(contentB), size: 4, mimeType: "image/jpeg" },
        { versionId: "version-a", assetId: "asset-a", sha256: sha256(contentA), size: 3, mimeType: "image/png" }
      ],
      privacy: { includePrompts },
      deliveryNote: "客户交付"
    }
  };
  if (includePrompts) delivery.snapshot.prompts = [
    { versionId: "version-b", prompt: "私密提示词 B" },
    { versionId: "version-a", prompt: "私密提示词 A" }
  ];
  const blobs = new Map([["blob-a", blobA], ["blob-b", blobB]]);
  const writes = new Map();
  let plan;
  let contactSheetInput;
  const bridge = {
    async beginWorkbenchExport(value) { plan = value; return { status: "started", jobId: "export-job" }; },
    async writeWorkbenchExportChunk(_jobId, assetId, offset, bytes) {
      const current = writes.get(assetId) || [];
      assert.equal(offset, current.reduce((sum, item) => sum + item.length, 0));
      current.push(Buffer.from(bytes));
      writes.set(assetId, current);
      return { accepted: true, nextOffset: offset + bytes.length };
    },
    async finishWorkbenchExportAsset() { return { accepted: true }; },
    async finishWorkbenchExport() { return { status: "completed", outputPath: "C:\\Output\\delivery" }; },
    async cancelWorkbenchExport() { return { status: "cancelled" }; }
  };
  const exporter = createCreativeDeliveryExporter({
    creative: {
      deliverySets: { async getDeliverySet() { return structuredClone(delivery); } },
      versions: { async getVersion(id) { return versions.get(id) || null; } },
      assets: { async getAsset(id) { return assets.get(id) || null; } }
    },
    assetService: { async loadBlob(blobId) { return blobs.get(blobId) || null; } },
    createContactSheets: async (input) => { contactSheetInput = input; return fakeContactSheets(input); },
    bridge,
    uuid: () => "export-one"
  });
  return { exporter, delivery, versions, assets, blobs, writes, getPlan: () => plan, getContactSheetInput: () => contactSheetInput };
}

test("exports frozen image bytes, a PNG contact sheet and a prompt-free source manifest by default", async () => {
  const state = await fixture();
  const result = await state.exporter.exportDelivery({ projectId: "creative-project-a", deliveryId: "delivery-a" });
  const plan = state.getPlan();
  assert.equal(result.status, "completed");
  assert.equal(plan.valid, true);
  assert.equal(plan.includePrompts, false);
  assert.deepEqual(plan.items.map((item) => item.fileName), ["01-背面.jpg", "02-正面 _主图_.png", "contact-sheet-01.png", "source-manifest.json"]);
  const sheetItem = plan.items.find((item) => item.fileName === "contact-sheet-01.png");
  assert.equal(sheetItem.mimeType, "image/png");
  assert.equal(Buffer.concat(state.writes.get(sheetItem.assetId)).toString("utf8"), "背面|正面 <主图>");
  const manifestItem = plan.items.find((item) => item.fileName === "source-manifest.json");
  const manifest = JSON.parse(Buffer.concat(state.writes.get(manifestItem.assetId)).toString("utf8"));
  assert.deepEqual(manifest.items.map((item) => item.versionId), ["version-b", "version-a"]);
  assert.ok(manifest.items.every((item) => !Object.hasOwn(item, "prompt")));
  assert.deepEqual(state.getContactSheetInput().items.map((item) => item.title), ["背面", "正面 <主图>"]);
  assert.deepEqual([...state.writes.keys()], plan.items.map((item) => item.assetId));
});

test("includes prompts only when the frozen privacy snapshot contains them and rejects drift", async () => {
  const state = await fixture({ includePrompts: true });
  await state.exporter.exportDelivery({ projectId: "creative-project-a", deliveryId: "delivery-a" });
  assert.equal(state.getPlan().includePrompts, true);
  assert.deepEqual(state.getPlan().items.slice(0, 2).map((item) => item.prompt), ["私密提示词 B", "私密提示词 A"]);
  const manifestItem = state.getPlan().items.find((item) => item.fileName === "source-manifest.json");
  assert.match(Buffer.concat(state.writes.get(manifestItem.assetId)).toString("utf8"), /私密提示词 A/);

  const invalid = await fixture();
  invalid.delivery.snapshot.summary[0].sha256 = "f".repeat(64);
  invalid.exporter = (await import(pathToFileURL(modulePath))).createCreativeDeliveryExporter({
    creative: {
      deliverySets: { async getDeliverySet() { return invalid.delivery; } },
      versions: { async getVersion(id) { return invalid.versions.get(id) || null; } },
      assets: { async getAsset(id) { return invalid.assets.get(id) || null; } }
    },
    assetService: { async loadBlob(blobId) { return invalid.blobs.get(blobId) || null; } },
    createContactSheets: fakeContactSheets,
    bridge: { async beginWorkbenchExport() { throw new Error("must not start"); } },
    uuid: () => "export-one"
  });
  await assert.rejects(invalid.exporter.exportDelivery({ projectId: "creative-project-a", deliveryId: "delivery-a" }), /摘要|校验/);
});

test("exports the frozen delivery as split ZIP volumes when requested", async () => {
  const state = await fixture();
  await state.exporter.exportDelivery({ projectId: "creative-project-a", deliveryId: "delivery-a" }, { mode: "zip" });
  const plan = state.getPlan();
  assert.equal(plan.valid, true);
  assert.equal(plan.mode, "zip");
  assert.equal(plan.requestedMode, "zip");
  assert.equal(plan.volumes.length, 1);
  assert.equal(plan.volumes[0].fileName, "images-001.zip");
});

test("rejects unsupported creative delivery export modes before starting a desktop job", async () => {
  const state = await fixture();
  await assert.rejects(state.exporter.exportDelivery({ projectId: "creative-project-a", deliveryId: "delivery-a" }, { mode: "rar" }), /导出格式无效/);
  assert.equal(state.getPlan(), undefined);
});
