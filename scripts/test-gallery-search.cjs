"use strict";

// Offline Chromium. Use the application database and controller, with an in-memory canvas.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "../renderer/canvas");

async function run(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, timezoneId: "America/Los_Angeles" });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "gallery.test") return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="UTF-8">
      <link rel="stylesheet" href="/assets/index-BnKmHxkv.css"><link rel="stylesheet" href="/theme-v2.css">
      <link rel="stylesheet" href="/workbench/workbench.css"><link rel="stylesheet" href="/workspace-redesign.css">
      <main id="root"></main>` });
    const file = path.resolve(root, "." + url.pathname);
    if (!file.startsWith(root + path.sep) || !/\.(mjs|css|js)$/.test(file)) return route.abort();
    return route.fulfill({ path: file, contentType: file.endsWith(".css") ? "text/css" : "text/javascript" });
  });
  await page.goto("https://gallery.test/");
  await page.evaluate(async () => {
    const { createWorkbenchDb } = await import("/workbench/storage/workbenchDb.mjs");
    const { createCollectionService } = await import("/workbench/services/collectionService.mjs");
    const { createWorkbenchShell } = await import("/workbench/ui/shell.mjs");
    const { createWorkbenchRouter } = await import("/workbench/ui/router.mjs");
    const { createStudioController } = await import("/workbench/services/studioController.mjs");
    const { createExportCoordinator } = await import("/workbench/services/exportCoordinator.mjs");
    const store = createWorkbenchDb();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#328977";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const nodes = [];
    for (let n = 0; n < 56; n++) {
      const id = String(n).padStart(2, "0");
      nodes.push({ kind: "task", id: "t" + id, prompt: n >= 54 ? "Rose 晨光" : "夜景",
        aspectRatio: n === 55 ? "3:4" : "1:1", aspectRatioEnabled: true });
      nodes.push({ kind: "result", id: "r" + id, taskId: "t" + id, assetId: "a" + id, title: "商品 " + id,
        createdAt: new Date(n === 55 ? "2026-03-08T23:59:59.999" : "2026-03-09T00:00:00").getTime() });
    }
    const project = { id: "p", name: "日常", updatedAt: 42, graph: { nodes } };
    window.reads = 0;
    const reader = {
      listProjects: async () => [{ id: "p", updatedAt: 42 }],
      queryProject: async () => project,
      loadAsset: async () => { window.reads++; return blob; }
    };
    const service = createCollectionService({ store, canvasReader: reader });
    await store.setResultTags("p", "r55", ["批次:春季", "精选"]);
    await store.setResultTags("p", "r54", ["批次:春季", "精选"]);
    await service.favoriteResult({ projectId: "p", resultId: "r55", tags: ["留样"] });
    window.reads = 0;
    const router = createWorkbenchRouter({ view: "gallery" });
    const shell = createWorkbenchShell({ router, document, host: document.body, canvasRoot: document.querySelector("#root"),
      onStudioAction: (action, payload) => controller.handleAction(action, payload) });
    const controller = createStudioController({
      workflowCoordinator: { templateService: {}, workflowRunService: {} }, collectionService: service,
      storage: { collectionStore: store }, setStudioData: shell.setStudioData,
      exportCoordinator: createExportCoordinator({ collectionService: service, projectReader: reader, assetReader: reader, bridge: {} }),
      thumbnailService: { loadThumbnail: async () => blob }
    });
    shell.setCurrentProject(project);
    shell.open();
    const result = await controller.refresh({ view: "gallery", currentProjectId: "p" });
    if (result.error) throw new Error(result.error);
  });
  const action = id => page.locator('[data-action="' + id + '"]');
  const input = id => page.locator('[data-gallery-search="' + id + '"]');
  const card = page.locator("[data-gallery-item]");
  const title = page.locator(".hj-gallery__title");
  const status = page.locator(".hj-gallery__search-status");
  const batch = page.locator("[data-gallery-batch-filter]");
  assert.equal(await card.count(), 51);
  await page.locator('[data-gallery-filter="results"]').click();
  await card.first().hover();
  await card.first().locator("input").check();
  await batch.selectOption("批次:春季");
  await status.getByText("项目结果 2 项", { exact: true }).waitFor();
  assert.deepEqual(await title.allTextContents(), ["商品 54", "商品 55"]);
  await input("text").fill("ＲＯＳＥ 精选 商品");
  await input("ratio").selectOption("3:4");
  await status.getByText("项目结果 1 项", { exact: true }).waitFor();
  await page.locator(".hj-gallery__dates summary").click();
  await input("from").fill("2026-03-09");
  await input("to").fill("2026-03-08");
  await action("search-gallery").click();
  await status.getByText(/结束日期不能早于/).waitFor();
  await input("from").fill("2026-03-08");
  await input("text").press("Enter");
  await status.getByText("项目结果 1 项", { exact: true }).waitFor();
  assert.equal(await title.innerText(), "商品 55");
  assert.match(await card.innerText(), /2026-03-08/);
  await action("select-gallery-page").click();
  assert.equal(await page.evaluate(() => window.reads), 0);
  await action("reset-gallery-search").click();
  await status.getByText("项目结果 56 项", { exact: true }).waitFor();
  await input("text").fill("商品");
  const previousSearch = await input("text").elementHandle();
  await input("text").press("Enter");
  await previousSearch.waitForElementState("hidden");
  await page.locator('[data-page-kind="results"][data-page-offset="50"]').click();
  await title.getByText("商品 50", { exact: true }).waitFor();
  assert.equal(await input("text").inputValue(), "商品");
  await action("review-gallery-selection").click();
  assert.deepEqual(await title.allTextContents(), ["商品 00", "商品 55"]);
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll("[data-gallery-thumbnail]")];
    return images.length === 2 && images.every(image => image.naturalWidth > 0);
  }, undefined, { timeout: 5000 });
  await card.first().locator("[data-gallery-open]").click();
  await page.locator("[data-gallery-viewer]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("[data-gallery-viewer]").waitFor({ state: "detached" });
  await action("prepare-export").click();
  await action("run-export").waitFor();
  await page.locator('[data-gallery-order="first"]').last().click();
  assert.equal(await action("run-export").count(), 0);
  assert.deepEqual(await title.allTextContents(), ["商品 55", "商品 00"]);
  await action("prepare-export").click();
  await action("run-export").waitFor();
  const files = await page.locator(".wb-export-files").innerText();
  assert.ok(files.includes("商品 55") && files.indexOf("商品 55") < files.indexOf("商品 00"), files);
  await page.locator('[data-gallery-order="remove"]').last().click();
  await action("review-gallery-selection").click();
  assert.equal(await card.count(), 6);
  assert.equal(await card.last().locator("input").isChecked(), true);
  await page.locator('[data-gallery-filter="favorites"]').click();
  await input("text").fill("留样 晨光");
  await action("search-gallery").click();
  await status.getByText("收藏 1 项", { exact: true }).waitFor();
  assert.equal(await title.innerText(), "商品 55");
  await input("text").fill("不存在");
  await input("text").press("Enter");
  await page.locator(".hj-gallery__empty").getByText(/没有符合条件/).waitFor();
  await page.setViewportSize({ width: 780, height: 740 });
  assert.ok(await page.locator(".hj-gallery__search").evaluate(form => form.scrollWidth <= form.clientWidth + 1));
  assert.deepEqual(errors, []);
  console.log("IndexedDB gallery passed: query, batches, local dates, pagination, review, preview order and favorites.");
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try { await run(browser); } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
