const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const plannerPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "domain", "exportPlanner.mjs");
const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");

async function loadPlanner() {
  return (await import(pathToFileURL(plannerPath))).createExportPlan;
}

function asset(assetId, fileName, bytes, extra = {}) {
  return {
    assetId,
    fileName,
    size: bytes.length,
    sha256: digest(bytes),
    mimeType: "image/png",
    sourceProjectId: "project-1",
    taskId: `task-${assetId}`,
    runId: `run-${assetId}`,
    deliveryId: `delivery-${assetId}`,
    prompt: `提示 ${assetId}`,
    ...extra
  };
}

test("missing assets block by default and are recorded when explicitly skipped", async () => {
  const createExportPlan = await loadPlanner();
  const args = {
    exportId: "export-1",
    selection: { scope: "results", ids: ["present", "missing"] },
    assets: [asset("present", "作品.png", Buffer.from("image"))],
    mode: "directory"
  };

  const blocked = createExportPlan(args);
  assert.equal(blocked.valid, false);
  assert.equal(blocked.status, "blocked");
  assert.deepEqual(blocked.missing.map(({ assetId, reason }) => ({ assetId, reason })), [
    { assetId: "missing", reason: "找不到或无法读取此结果。" }
  ]);

  const skipped = createExportPlan({ ...args, missingPolicy: "skip" });
  assert.equal(skipped.valid, true);
  assert.equal(skipped.status, "partial");
  assert.deepEqual(skipped.items.map(({ assetId }) => assetId), ["present"]);
  assert.deepEqual(skipped.missing.map(({ assetId }) => assetId), ["missing"]);
});

test("freezes the explicit selection and sanitizes duplicate Windows filenames", async () => {
  const createExportPlan = await loadPlanner();
  const plan = createExportPlan({
    exportId: "export-2",
    selection: { scope: "batch", batchId: "batch-1", ids: ["a", "b", "c"] },
    assets: [
      asset("a", "CON.png", Buffer.from("a")),
      asset("b", "same name.png", Buffer.from("b")),
      asset("c", "same name.png", Buffer.from("c"))
    ],
    mode: "directory",
    includePrompts: true
  });

  assert.equal(plan.valid, true);
  assert.equal(plan.itemCount, 3);
  assert.equal(plan.totalBytes, 3);
  assert.equal(plan.missingCount, 0);
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.items), true);
  assert.deepEqual(plan.items.map(({ assetId }) => assetId), ["a", "b", "c"]);
  assert.deepEqual(plan.items.map(({ fileName }) => fileName), ["_CON.png", "same name.png", "same name-2.png"]);
  assert.ok(plan.items.every(({ relativePath }) => relativePath.startsWith("images/")));
  assert.equal(plan.includePrompts, true);
  assert.equal(plan.items[0].sha256, digest(Buffer.from("a")));
  plan.items[0].fileName = "changed.png";
  assert.equal(plan.items[0].fileName, "_CON.png");
});

test("partitions ZIP entries under the declared volume limits and falls back for one oversized entry", async () => {
  const createExportPlan = await loadPlanner();
  const zipPlan = createExportPlan({
    exportId: "export-3",
    selection: { scope: "results", ids: ["a", "b", "c"] },
    assets: [
      asset("a", "a.png", Buffer.alloc(16)),
      asset("b", "b.png", Buffer.alloc(16)),
      asset("c", "c.png", Buffer.alloc(16))
    ],
    mode: "zip",
    maxVolumeBytes: 256,
    maxVolumeFiles: 2
  });

  assert.equal(zipPlan.mode, "zip");
  assert.ok(zipPlan.volumes.length > 1);
  assert.ok(zipPlan.volumes.every((volume) => volume.itemCount <= 2 && volume.byteLength <= 256));
  assert.deepEqual(zipPlan.volumes.flatMap(({ assetIds }) => assetIds), ["a", "b", "c"]);

  const fallback = createExportPlan({
    exportId: "export-4",
    selection: { scope: "results", ids: ["large"] },
    assets: [asset("large", "large.png", Buffer.alloc(64))],
    mode: "zip",
    maxVolumeBytes: 64
  });
  assert.equal(fallback.valid, true);
  assert.equal(fallback.mode, "directory");
  assert.equal(fallback.fallbackReason, "单个文件超出 ZIP 分卷上限，已改用成品目录。");
});

test("empty selection is a valid empty export plan", async () => {
  const createExportPlan = await loadPlanner();
  const plan = createExportPlan({
    exportId: "export-empty",
    selection: { scope: "results", ids: [] },
    assets: [],
    mode: "zip"
  });
  assert.equal(plan.valid, true);
  assert.equal(plan.items.length, 0);
  assert.equal(plan.missing.length, 0);
  assert.equal(plan.volumes.length, 0);
});

test("by-product grouping creates safe 3-segment relative paths per product folder", async () => {
  const createExportPlan = await loadPlanner();
  const plan = createExportPlan({
    exportId: "export-by-product",
    outputName: "商品分目录导出",
    selection: { scope: "results", ids: ["a", "b"] },
    assets: [
      { ...asset("a", "01.png", Buffer.from("a")), productDir: "CON" },
      { ...asset("b", "01.png", Buffer.from("b")), productDir: "水杯:款" }
    ],
    grouping: "by-product"
  });

  assert.equal(plan.valid, true);
  assert.equal(plan.grouping, "by-product");
  assert.deepEqual(plan.items.map((item) => item.relativePath), [
    "images/_CON/01.png",
    "images/水杯_款/01.png"
  ]);
});
