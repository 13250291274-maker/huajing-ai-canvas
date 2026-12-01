const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createWorkbenchExportSink } = require("../src/platform/workbenchExportSink.js");
const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
const sender = {};

async function withTempDirectory(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "huajing-w06-export-test-"));
  try { await run(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}

function makePlan({ mode = "directory", fileName = "作品.png", bytes = Buffer.from("asset bytes") } = {}) {
  const relativePath = `images/${fileName}`;
  const encodedNameLength = Buffer.byteLength(relativePath, "utf8");
  const zipVolumeBytes = 22 + bytes.length + 30 + encodedNameLength + 16 + 46 + encodedNameLength;
  const item = {
    assetId: "asset-1",
    fileName,
    relativePath,
    size: bytes.length,
    sha256: digest(bytes),
    mimeType: "image/png",
    sourceProjectId: "project-1",
    taskId: "task-1",
    runId: "run-1",
    deliveryId: "delivery-1",
    prompt: "提示词",
    volumeIndex: 0
  };
  return {
    valid: true,
    exportId: "export-1",
    outputName: "画境导出-export-1",
    mode,
    selection: { scope: "results", ids: [item.assetId] },
    items: [item],
    itemCount: 1,
    totalBytes: bytes.length,
    missing: [],
    missingCount: 0,
    volumes: mode === "zip" ? [{ index: 0, fileName: "images-001.zip", assetIds: [item.assetId], itemCount: 1, byteLength: zipVolumeBytes }] : [],
    missingPolicy: "block",
    errors: [],
    includePrompts: true,
    status: "ready"
  };
}

function makeSink(parent, options = {}) {
  return createWorkbenchExportSink({
    dialog: { async showOpenDialog() { return { canceled: false, filePaths: [parent] }; } },
    ...options
  });
}

async function sendOneAsset(sink, jobId, item, bytes, chunkSize = 3) {
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    await sink.writeChunk(sender, jobId, item.assetId, offset, bytes.subarray(offset, offset + chunkSize));
  }
  return sink.finishAsset(sender, jobId, item.assetId);
}

function readZipEntryNames(zip) {
  const names = [];
  const decoder = new TextDecoder();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const name = decoder.decode(zip.subarray(offset + 30, offset + 30 + nameLength));
    const dataStart = offset + 30 + nameLength + extraLength;
    const descriptorAt = zip.indexOf(Buffer.from([0x50, 0x4b, 0x07, 0x08]), dataStart);
    assert.notEqual(descriptorAt, -1, "ZIP entries use a trailing data descriptor");
    const size = zip.readUInt32LE(descriptorAt + 12);
    names.push({ name, data: zip.subarray(dataStart, dataStart + size) });
    offset = descriptorAt + 16;
  }
  assert.equal(zip.readUInt32LE(offset), 0x02014b50);
  return names;
}

function crc32Hex(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0");
}

test("writes a directory export from acknowledged chunks and commits only after verification", async () => {
  await withTempDirectory(async (parent) => {
    const bytes = Buffer.from("image data");
    const plan = makePlan({ bytes });
    const sink = makeSink(parent);
    const events = [];
    sink.onProgress((event) => events.push(event));

    const started = await sink.begin(sender, plan);
    assert.equal(started.status, "started");
    await sendOneAsset(sink, started.jobId, plan.items[0], bytes);
    const completed = await sink.finish(sender, started.jobId);

    assert.equal(completed.status, "completed");
    const output = path.join(parent, plan.outputName);
    const saved = await fs.readFile(path.join(output, plan.items[0].relativePath));
    assert.deepEqual(saved, bytes);
    const manifest = JSON.parse(await fs.readFile(path.join(output, "manifest.json"), "utf8"));
    assert.equal(manifest.exportId, plan.exportId);
    assert.equal(manifest.items[0].sha256, digest(bytes));
    assert.ok(events.some(({ phase }) => phase === "verifying"));
    assert.ok(events.some(({ phase }) => phase === "completed"));
    await assert.rejects(fs.stat(path.join(output, ".partial")), { code: "ENOENT" });
  });
});

test("writes a Store ZIP incrementally with UTF-8 names and matching CRC/hash metadata", async () => {
  await withTempDirectory(async (parent) => {
    const bytes = Buffer.from("image bytes");
    const plan = makePlan({ mode: "zip", fileName: "中文.png", bytes });
    const sink = makeSink(parent);
    const started = await sink.begin(sender, plan);
    await sendOneAsset(sink, started.jobId, plan.items[0], bytes, 4);
    const completed = await sink.finish(sender, started.jobId);

    assert.equal(completed.status, "completed");
    const output = path.join(parent, plan.outputName);
    const zip = await fs.readFile(path.join(output, "images-001.zip"));
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    assert.equal(zip.readUInt16LE(12), 0x21, "DOS timestamps use the valid ZIP epoch date");
    const entries = readZipEntryNames(zip);
    assert.equal(entries[0].name, "images/中文.png");
    assert.deepEqual(entries[0].data, bytes);
    const centralOffset = zip.readUInt32LE(zip.length - 22 + 16);
    assert.equal(zip.readUInt16LE(centralOffset + 14), 0x21);
    const manifest = JSON.parse(await fs.readFile(path.join(output, "manifest.json"), "utf8"));
    assert.equal(manifest.volumes[0].sha256, digest(zip));
    assert.equal(manifest.items[0].crc32, crc32Hex(bytes));
  });
});

test("commits multiple ZIP volumes together and records a partial export when missing items were skipped", async () => {
  await withTempDirectory(async (parent) => {
    const firstBytes = Buffer.from("first");
    const secondBytes = Buffer.from("second");
    const first = makePlan({ fileName: "first.png", bytes: firstBytes }).items[0];
    const second = makePlan({ fileName: "second.png", bytes: secondBytes }).items[0];
    first.assetId = "asset-1";
    first.volumeIndex = 0;
    second.assetId = "asset-2";
    second.volumeIndex = 1;
    const volumeFor = (item, index) => ({
      index,
      fileName: `images-${String(index + 1).padStart(3, "0")}.zip`,
      assetIds: [item.assetId],
      itemCount: 1,
      byteLength: 22 + item.size + 30 + Buffer.byteLength(item.relativePath) + 16 + 46 + Buffer.byteLength(item.relativePath)
    });
    const plan = {
      ...makePlan({ mode: "zip", bytes: firstBytes }),
      mode: "zip",
      requestedMode: "zip",
      selection: { scope: "results", ids: ["asset-1", "asset-2", "missing"] },
      items: [first, second],
      itemCount: 2,
      totalBytes: firstBytes.length + secondBytes.length,
      missing: [{ assetId: "missing", reason: "找不到原图。" }],
      missingCount: 1,
      missingPolicy: "skip",
      status: "partial",
      volumes: [volumeFor(first, 0), volumeFor(second, 1)]
    };
    const sink = makeSink(parent);
    const started = await sink.begin(sender, plan);
    await sendOneAsset(sink, started.jobId, first, firstBytes, 2);
    await sendOneAsset(sink, started.jobId, second, secondBytes, 3);
    const completed = await sink.finish(sender, started.jobId);

    assert.equal(completed.status, "completed-partial");
    assert.equal(completed.volumes.length, 2);
    const output = path.join(parent, plan.outputName);
    assert.equal((await fs.readFile(path.join(output, "images-001.zip"))).readUInt32LE(0), 0x04034b50);
    assert.equal((await fs.readFile(path.join(output, "images-002.zip"))).readUInt32LE(0), 0x04034b50);
    const manifest = JSON.parse(await fs.readFile(path.join(output, "manifest.json"), "utf8"));
    assert.equal(manifest.status, "partial");
    assert.equal(manifest.missing[0].assetId, "missing");
  });
});

test("accepts an empty ZIP collection and validates the empty archive", async () => {
  await withTempDirectory(async (parent) => {
    const plan = {
      ...makePlan({ mode: "zip" }),
      selection: { scope: "results", ids: [] },
      items: [],
      itemCount: 0,
      totalBytes: 0,
      missingCount: 0,
      volumes: []
    };
    const sink = makeSink(parent);
    const started = await sink.begin(sender, plan);
    const completed = await sink.finish(sender, started.jobId);
    assert.equal(completed.status, "completed");
    const output = path.join(parent, plan.outputName);
    const zip = await fs.readFile(path.join(output, "images-001.zip"));
    assert.equal(zip.length, 22);
    assert.equal(zip.readUInt32LE(0), 0x06054b50);
  });
});

test("rejects invalid relative paths before opening a destination and leaves mismatched assets incomplete", async () => {
  await withTempDirectory(async (parent) => {
    let dialogCalls = 0;
    const sink = createWorkbenchExportSink({ dialog: { async showOpenDialog() { dialogCalls += 1; return { filePaths: [parent] }; } } });
    const invalid = makePlan();
    invalid.items[0].relativePath = "images/../outside.png";
    await assert.rejects(sink.begin(sender, invalid), /路径无效/);
    assert.equal(dialogCalls, 0);
    assert.equal((await fs.readdir(parent)).length, 0);

    const bytes = Buffer.from("different bytes");
    const plan = makePlan({ bytes });
    plan.items[0].sha256 = "0".repeat(64);
    const started = await sink.begin(sender, plan);
    const response = await sendOneAsset(sink, started.jobId, plan.items[0], bytes, 4);
    assert.equal(response.status, "failed");
    assert.equal(response.partial, true);
    const output = path.join(parent, plan.outputName);
    const partial = await fs.readFile(path.join(output, ".partial"), "utf8");
    assert.equal(JSON.parse(partial.trim()).status, "failed");
    assert.match(JSON.parse(partial.trim()).error, /哈希/);
    await assert.rejects(fs.stat(path.join(output, "manifest.json")), { code: "ENOENT" });
  });
});

test("rejects skipped offsets, oversized chunks, wrong asset order, and output overwrite", async () => {
  await withTempDirectory(async (parent) => {
    const plan = makePlan();
    const sink = makeSink(parent);
    const started = await sink.begin(sender, plan);

    await assert.rejects(sink.writeChunk(sender, started.jobId, "other-asset", 0, Buffer.from("x")), /编号|资产/i);
    await assert.rejects(sink.writeChunk(sender, started.jobId, plan.items[0].assetId, 1, Buffer.from("x")), /offset|偏移/i);
    await assert.rejects(sink.writeChunk(sender, started.jobId, plan.items[0].assetId, 0, Buffer.alloc(1024 * 1024 + 1)), /1 MiB|chunk/i);
    await sink.cancel(sender, started.jobId, "test cancellation");

    await assert.rejects(sink.begin(sender, plan), /已存在|exist|overwrite/i);
  });
});

test("cancel keeps incomplete output distinguishable and never reports completion", async () => {
  await withTempDirectory(async (parent) => {
    const plan = makePlan();
    const sink = makeSink(parent);
    const started = await sink.begin(sender, plan);
    const result = await sink.cancel(sender, started.jobId, "user cancelled");
    assert.equal(result.status, "cancelled");
    assert.notEqual(result.status, "completed");
    const output = path.join(parent, plan.outputName);
    try {
      const marker = await fs.readFile(path.join(output, ".partial"), "utf8");
      assert.equal(JSON.parse(marker.trim()).status, "cancelled");
    } catch (error) {
      assert.equal(error.code, "ENOENT", "cancel either removes its own partial output or leaves a marker");
    }
  });
});

test("a different canvas sender cannot use another window's export token", async () => {
  await withTempDirectory(async (parent) => {
    const plan = makePlan();
    const sink = makeSink(parent);
    const started = await sink.begin(sender, plan);
    await assert.rejects(sink.writeChunk({}, started.jobId, plan.items[0].assetId, 0, Buffer.from("x")), /当前画布|无效/);
    await sink.cancel(sender, started.jobId);
  });
});

test("serializes directory selection so one canvas cannot open parallel export dialogs", async () => {
  await withTempDirectory(async (parent) => {
    let resolveDialog;
    const dialogResult = new Promise((resolve) => { resolveDialog = resolve; });
    const sink = createWorkbenchExportSink({ dialog: { showOpenDialog: () => dialogResult } });
    const plan = makePlan();
    const first = sink.begin(sender, plan);
    await assert.rejects(sink.begin(sender, plan), /已有导出/);
    resolveDialog({ canceled: false, filePaths: [parent] });
    const started = await first;
    await sink.cancel(sender, started.jobId);
  });
});

test("rejects output paths that exceed the conservative Windows path limit", async () => {
  if (process.platform !== "win32") return;
  await withTempDirectory(async (parent) => {
    const plan = makePlan();
    plan.items[0].fileName = `${"a".repeat(210)}.png`;
    plan.items[0].relativePath = `images/${plan.items[0].fileName}`;
    const sink = makeSink(parent);
    await assert.rejects(sink.begin(sender, plan), /路径过长/);
    assert.equal((await fs.readdir(parent)).length, 0);
  });
});

test("shutdown freezes new exports and drains an idle sink", async () => {
  await withTempDirectory(async (parent) => {
    const sink = makeSink(parent);
    const draining = sink.shutdown();
    await assert.rejects(sink.begin(sender, makePlan()), /关闭|shutdown/i);
    await draining;
    await sink.shutdown();
    assert.equal((await fs.readdir(parent)).length, 0);
  });
});

test("shutdown waits for an open directory selection and prevents it from creating a job", async () => {
  await withTempDirectory(async (parent) => {
    let resolveDialog;
    const dialogResult = new Promise((resolve) => { resolveDialog = resolve; });
    const sink = createWorkbenchExportSink({ dialog: { showOpenDialog: () => dialogResult } });
    const starting = sink.begin(sender, makePlan());
    const draining = sink.shutdown();
    await assert.rejects(sink.begin(sender, makePlan()), /关闭|shutdown/i);
    let drained = false;
    void draining.then(() => { drained = true; });
    await Promise.resolve();
    assert.equal(drained, false, "shutdown waits for the pending native chooser");
    resolveDialog({ canceled: false, filePaths: [parent] });
    assert.equal((await starting).status, "cancelled");
    await draining;
    assert.equal((await fs.readdir(parent)).length, 0);
  });
});

test("shutdown cancels an active export and leaves a readable partial marker", async () => {
  await withTempDirectory(async (parent) => {
    const sink = makeSink(parent);
    const plan = makePlan();
    const started = await sink.begin(sender, plan);
    await sink.writeChunk(sender, started.jobId, plan.items[0].assetId, 0, Buffer.from("part"));

    await sink.shutdown();

    const marker = await fs.readFile(path.join(parent, plan.outputName, ".partial"), "utf8");
    const state = JSON.parse(marker.trim());
    assert.equal(state.status, "cancelled");
    assert.equal(state.reason, "app-shutdown");
    await assert.rejects(sink.writeChunk(sender, started.jobId, plan.items[0].assetId, 4, Buffer.from("ial")), /无效|结束|关闭/);
  });
});

test("shutdown tolerates overlap with sender-close cancellation and repeated calls", async () => {
  await withTempDirectory(async (parent) => {
    const sink = makeSink(parent);
    const plan = makePlan();
    const started = await sink.begin(sender, plan);
    const windowClose = sink.cancelForSender(sender);
    const shutdownA = sink.shutdown();
    const shutdownB = sink.shutdown();
    const [windowResults, ,] = await Promise.all([windowClose, shutdownA, shutdownB]);

    assert.equal(windowResults.length, 1);
    assert.equal(windowResults[0].status, "cancelled");
    const state = JSON.parse((await fs.readFile(path.join(parent, plan.outputName, ".partial"), "utf8")).trim());
    assert.equal(state.status, "cancelled");
    await assert.rejects(sink.cancel(sender, started.jobId), /无效/);
  });
});

test("writes 3-segment by-product directory exports and rejects unsafe 3-segment traversal", async () => {
  await withTempDirectory(async (parent) => {
    const data = Buffer.from("product-image");
    const plan = {
      schemaVersion: 1,
      exportId: "export-by-product",
      outputName: "商品目录导出",
      selection: { scope: "results", ids: ["asset-1"] },
      mode: "directory",
      requestedMode: "directory",
      grouping: "by-product",
      includePrompts: false,
      missingPolicy: "block",
      status: "ready",
      valid: true,
      itemCount: 1,
      totalBytes: data.length,
      missingCount: 0,
      items: [{
        assetId: "asset-1",
        fileName: "01.png",
        relativePath: "images/杯子A/01.png",
        mimeType: "image/png",
        size: data.length,
        sha256: digest(data)
      }],
      missing: [],
      errors: [],
      volumes: []
    };
    const sink = makeSink(parent);
    const started = await sink.begin(sender, plan);
    await sink.writeChunk(sender, started.jobId, "asset-1", 0, data);
    await sink.finishAsset(sender, started.jobId, "asset-1");
    const finished = await sink.finish(sender, started.jobId);
    assert.equal(finished.status, "completed");
    assert.deepEqual(await fs.readFile(path.join(parent, plan.outputName, "images", "杯子A", "01.png")), data);

    const badPlan = structuredClone(plan);
    badPlan.exportId = "export-bad-product";
    badPlan.outputName = "非法商品目录";
    badPlan.items[0].relativePath = "images/../01.png";
    await assert.rejects(sink.begin(sender, badPlan), /路径无效/);
  });
});
