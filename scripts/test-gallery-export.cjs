"use strict";

// Offline UI-to-disk check. Only the asset index and Electron transport are fixtures.
const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { createWorkbenchExportSink } = require("../src/platform/workbenchExportSink.js");
const root = path.resolve(__dirname, "../renderer/canvas");

async function check(browser, parent) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "canvas.test") return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">
      <link rel="stylesheet" href="/assets/index-BnKmHxkv.css"><link rel="stylesheet" href="/theme-v2.css">
      <link rel="stylesheet" href="/workbench/workbench.css"><link rel="stylesheet" href="/workspace-redesign.css">
      <main id="root"></main>` });
    const file = path.resolve(root, "." + url.pathname);
    if (!file.startsWith(root + path.sep) || !/\.(mjs|css|js)$/.test(file)) return route.abort();
    return route.fulfill({ path: file, contentType: file.endsWith(".css") ? "text/css" : "text/javascript" });
  });
  const sender = {};
  const sink = createWorkbenchExportSink({ dialog: {
    async showOpenDialog() { return { canceled: false, filePaths: [parent] }; }
  } });
  await page.exposeFunction("begin", plan => sink.begin(sender, plan));
  await page.exposeFunction("write", (id, asset, offset, bytes) => sink.writeChunk(sender, id, asset, offset, Buffer.from(bytes)));
  await page.exposeFunction("finishAsset", (...args) => sink.finishAsset(sender, ...args));
  await page.exposeFunction("finishJob", id => sink.finish(sender, id));
  await page.exposeFunction("cancelJob", (id, reason) => sink.cancel(sender, id, reason));
  await page.goto("https://canvas.test/");
  await page.evaluate(async () => {
    const { createWorkbenchShell } = await import("/workbench/ui/shell.mjs");
    const { createWorkbenchRouter } = await import("/workbench/ui/router.mjs");
    const { createStudioController } = await import("/workbench/services/studioController.mjs");
    const { createExportCoordinator } = await import("/workbench/services/exportCoordinator.mjs");
    const results = ["墨绿", "浅蓝", "白色"].map((title, i) => ({
      title, assetId: "asset-" + i, taskId: "task-" + i, projectId: "p", type: "image",
      id: "r" + i, nodeId: "r" + i, resultId: "r" + i, origin: "project-result", parameters: { prompt: "产品 " + title }
    }));
    const nodes = results.flatMap(item => [{ ...item, kind: "result" }, { id: item.taskId, kind: "task" }]);
    const images = new Map();
    for (const [i, item] of results.entries()) {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = ["#155548", "#95cdec", "#ffffff"][i];
      ctx.fillRect(0, 0, 300, 150);
      images.set(item.assetId, await new Promise(resolve => canvas.toBlob(resolve, i ? "image/png" : "image/jpeg")));
    }
    const collectionService = {
      listProjectResults: async () => ({ items: results, offset: 0, limit: 50, total: results.length, nextOffset: null }),
      listFavorites: async () => ({ items: [], offset: 0, limit: 50, total: 0, nextOffset: null }),
      listCollections: async () => [],
      getProjectResultMetadataByIds: async refs => refs.map(ref => results.find(r => r.id === ref.resultId)),
      loadOriginal: async item => images.get(item.assetId)
    };
    const bridge = {
      beginWorkbenchExport: window.begin, finishWorkbenchExportAsset: window.finishAsset,
      finishWorkbenchExport: window.finishJob, cancelWorkbenchExport: window.cancelJob,
      writeWorkbenchExportChunk: (id, asset, offset, bytes) => window.write(id, asset, offset, [...bytes])
    };
    const exportCoordinator = createExportCoordinator({
      collectionService, bridge, projectReader: { queryProject: async () => ({ id: "p", graph: { nodes } }) },
      assetReader: { loadAsset: async id => id === "asset-2" ? null : images.get(id) }
    });
    const router = createWorkbenchRouter({ view: "gallery" });
    const shell = createWorkbenchShell({ router, document, host: document.body, canvasRoot: document.getElementById("root"),
      onStudioAction: (action, payload) => controller.handleAction(action, payload) });
    const controller = createStudioController({
      workflowCoordinator: { templateService: {}, workflowRunService: {} }, collectionService, storage: {},
      exportCoordinator, setStudioData: shell.setStudioData, thumbnailService: { loadThumbnail: async ({ item }) => images.get(item.assetId) }
    });
    shell.open();
    window.showView = view => { router.navigate(view); return controller.refresh({ view }); };
    await window.showView("gallery");
  });
  const action = id => page.locator('[data-action="' + id + '"]');
  const field = key => page.locator('[data-export-field="' + key + '"]');
  await action("select-gallery-page").click();
  await page.locator(".hj-gallery__export-settings summary").click();
  await field("outputName").fill("夏季主图");
  await field("mode").selectOption("zip");
  await field("naming").selectOption("serial");
  await field("start").fill("8");
  await action("prepare-export").click();
  await page.locator(".wb-export-warning:visible").first().waitFor();
  assert.equal(await action("run-export").count(), 0);
  await field("missingPolicy").selectOption("skip");
  await action("prepare-export").click();
  await action("run-export").waitFor();
  assert.match(await page.locator(".wb-export-files").innerText(), /夏季主图-008.jpg/);
  await field("start").fill("11");
  assert.equal(await action("run-export").count(), 0);
  await action("review-gallery-selection").click();
  await page.locator('[data-gallery-order="up"]').nth(1).click();
  await page.evaluate(() => { window.firstCard = document.querySelector("[data-gallery-item]"); });
  await action("prepare-export").click();
  await action("run-export").click();
  await page.getByText(/已完成，部分图片已跳过.*2\/2/).waitFor();
  assert.equal(await page.evaluate(() => window.firstCard === document.querySelector("[data-gallery-item]")), true);
  const output = path.join(parent, "夏季主图");
  const manifest = JSON.parse(await fs.readFile(path.join(output, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.items.map(item => item.fileName), ["夏季主图-011.png", "夏季主图-012.jpg"]);
  assert.equal(manifest.missing[0].assetId, "asset-2");
  assert.equal(manifest.status, "partial");
  assert.deepEqual((await fs.readdir(output)).sort(), ["images-001.zip", "manifest.json"]);
  const archive = await fs.readFile(path.join(output, "images-001.zip"));
  const firstFile = archive.indexOf(Buffer.from("夏季主图-011.png"));
  assert.ok(firstFile >= 0 && archive.indexOf(Buffer.from("夏季主图-012.jpg")) > firstFile);
  assert.equal(createHash("sha256").update(archive).digest("hex"), manifest.volumes[0].sha256);
  await page.evaluate(() => window.showView("exports"));
  assert.equal(await action("run-export").count(), 0);
  await page.locator('[data-export-asset="asset-1"]').check();
  await field("outputName").fill("初稿");
  await action("prepare-export").click();
  await action("run-export").waitFor();
  await field("outputName").fill("");
  await page.keyboard.insertText("浅蓝");
  assert.equal(await field("outputName").inputValue(), "浅蓝");
  assert.equal(await action("run-export").count(), 0);
  await field("includePrompts").check();
  await action("prepare-export").click();
  await action("run-export").click();
  await page.getByText(/^导出完成.*1\/1/).waitFor();
  const csv = await fs.readFile(path.join(parent, "浅蓝", "prompts.csv"), "utf8");
  assert.match(csv, /产品 浅蓝/);
  const file = await fs.readFile(path.join(parent, "浅蓝", "images", "浅蓝.png"));
  assert.equal(file.subarray(1, 4).toString(), "PNG");
  await action("run-export").click();
  await page.getByText(/同名导出文件夹已存在/).first().waitFor();
  assert.deepEqual(await fs.readFile(path.join(parent, "浅蓝", "images", "浅蓝.png")), file);
  assert.deepEqual(errors, []);
  console.log("Gallery and exports passed: selection order, missing policy, numbering, ZIP hash, original bytes, progress and CSV opt-in.");
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "hj-export-"));
  try { await check(browser, parent); }
  finally {
    await browser.close();
    await fs.rm(parent, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
