"use strict";

// Offline Chromium integration. Replace the desktop save dialog and image source only.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "../renderer/canvas");

async function check(browser) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 880 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "proof.test") return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">
      <link rel="stylesheet" href="/assets/index-BnKmHxkv.css"><link rel="stylesheet" href="/theme-v2.css">
      <link rel="stylesheet" href="/workbench/workbench.css"><link rel="stylesheet" href="/workspace-redesign.css">
      <main id="root"></main>` });
    const file = path.resolve(root, "." + url.pathname);
    if (!file.startsWith(root + path.sep) || !/\.(mjs|css|js)$/.test(file)) return route.abort();
    return route.fulfill({ path: file, contentType: file.endsWith(".css") ? "text/css" : "text/javascript" });
  });
  await page.goto("https://proof.test/");
  await page.evaluate(async () => {
    const { createWorkbenchShell } = await import("/workbench/ui/shell.mjs");
    const { createWorkbenchRouter } = await import("/workbench/ui/router.mjs");
    const { createStudioController } = await import("/workbench/services/studioController.mjs");
    const { createCollectionService } = await import("/workbench/services/collectionService.mjs");
    const { createWorkbenchDb } = await import("/workbench/storage/workbenchDb.mjs");
    const store = createWorkbenchDb();
    const images = new Map(), nodes = [];
    for (let i = 1; i <= 12; i++) {
      const canvas = document.createElement("canvas");
      canvas.width = i % 2 ? 320 : 570;
      canvas.height = i % 2 ? 400 : 285;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = ["#16493d", "#bb6043", "#48688d", "#e2be71"][i % 4];
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#faf4e1";
      ctx.font = "bold 120px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(String(i), canvas.width / 2, canvas.height / 2 + 40);
      images.set("a" + i, await new Promise(resolve => canvas.toBlob(resolve)));
      const id = String(i).padStart(2, "0");
      nodes.push({ kind: "task", id: "t" + id, prompt: "PRIVATE-PROMPT-" + i },
        { kind: "result", id: "r" + id, taskId: "t" + id, assetId: "a" + i, title: "PRIVATE-NAME-" + i });
    }
    const project = { id: "p", name: "选片测试", updatedAt: 1, graph: { nodes } };
    const reader = {
      listProjects: async () => [{ id: "p", updatedAt: project.updatedAt }],
      queryProject: async () => project,
      loadAsset: async id => {
        window.reads++;
        if (window.blocked) await new Promise(resolve => { window.resume = resolve; });
        return id === window.broken ? new Blob(["bad"]) : images.get(id);
      }
    };
    const service = createCollectionService({ store, canvasReader: reader });
    await service.favoriteResult({ projectId: "p", resultId: "r01" });
    window.reads = 0;
    window.replace = () => { project.updatedAt++; nodes[1].assetId = "replacement"; };
    const shell = createWorkbenchShell({ document, router: createWorkbenchRouter({ view: "gallery" }),
      host: document.body, canvasRoot: document.querySelector("#root"),
      onStudioAction: (action, payload) => controller.handleAction(action, payload) });
    const controller = createStudioController({
      workflowCoordinator: { templateService: {}, workflowRunService: {} }, collectionService: service,
      storage: { collectionStore: store }, setStudioData: shell.setStudioData, exportCoordinator: {},
      thumbnailService: { loadThumbnail: async () => images.get("a1") },
      download: async options => { window.saved = options; return window.cancelSave ? undefined : 123; }
    });
    shell.setCurrentProject(project);
    shell.open();
    await controller.refresh({ view: "gallery", currentProjectId: "p" });
  });
  const action = id => page.locator('[data-action="' + id + '"]');
  const el = id => page.locator('[data-proof="' + id + '"]');
  const status = re => page.locator(".hj-proof__status").filter({ hasText: re }).waitFor();
  const lists = () => page.evaluate(() => JSON.parse(localStorage.getItem("huajing.gallery.lists.v1.p")));
  await action("select-gallery-page").click();
  await action("toggle-gallery-list").click();
  await page.locator(".hj-gallery__lists input").fill("PRIVATE-LIST");
  await action("save-gallery-list").click();
  const original = (await lists())[0];
  assert.equal(original.refs.length, 13);
  await action("proof-gallery-list").click();
  assert.equal(await page.evaluate(() => window.reads), 0);
  await page.evaluate(() => { window.blocked = true; });
  await el("build").click();
  await page.waitForFunction(() => !!window.resume);
  await el("stop").click();
  await page.evaluate(() => { window.blocked = false; window.resume(); });
  await status(/已停止/);
  assert.ok(await el("save").isDisabled());
  await page.evaluate(() => { window.broken = "a2"; });
  await el("build").click();
  await status(/第 2 张原图/);
  assert.ok(await el("save").isDisabled());
  await page.evaluate(() => { window.broken = ""; });
  await el("title").fill("秋季系列 · 选片");
  await el("build").click();
  await status(/3 页/);
  const code = (await page.locator(".hj-proof__status").innerText()).match(/[A-F0-9]{10}/)[0];
  await el("next").click();
  await el("next").click();
  await page.getByText("3 / 3", { exact: true }).waitFor();
  assert.ok(await el("next").isDisabled());
  await el("previous").click();
  await el("zoom").click();
  await el("layout").selectOption("12");
  assert.ok(await el("save").isDisabled());
  await el("build").click();
  await status(/2 页/);
  await page.setViewportSize({ width: 780, height: 740 });
  assert.ok(await page.locator(".hj-proof").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.evaluate(() => { window.cancelSave = true; });
  await el("save").click();
  await status(/已取消保存/);
  await page.evaluate(() => { window.cancelSave = false; });
  await el("save").click();
  await status(/已保存 PDF/);
  const result = await page.evaluate(async () => {
    const { filename, saveAs, bytes } = window.saved;
    const encoded = await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.readAsDataURL(new Blob([bytes]));
    });
    return { filename, saveAs, encoded };
  });
  assert.equal(result.filename, "选片册-" + code + ".pdf");
  assert.equal(result.saveAs, true);
  const pdf = Buffer.from(result.encoded, "base64").toString("latin1");
  assert.ok(pdf.startsWith("%PDF-1.4") && pdf.endsWith("%%EOF\n"));
  assert.equal(pdf.match(/\/Subtype \/Image/g).length, 2);
  assert.doesNotMatch(pdf, /PRIVATE-|\/EmbeddedFile|\/JavaScript/);
  const reads = await page.evaluate(() => window.reads);
  await el("feedback").click();
  await el("picks").fill("013、３，１-２、3");
  await el("code").fill("wrong");
  await el("apply").click();
  await status(/册号与当前清单不一致/);
  assert.deepEqual(await lists(), [original]);
  await el("code").fill(code.toLowerCase());
  await el("name").fill("回选");
  await el("apply").click();
  await page.locator(".hj-proof").waitFor({ state: "detached" });
  const [chosen, previous] = await lists();
  assert.deepEqual(previous, original);
  assert.deepEqual(chosen.refs, [12, 2, 0, 1].map(i => original.refs[i]));
  assert.equal(await page.evaluate(() => window.reads), reads);
  assert.equal(await page.locator("[data-gallery-selection-count]").innerText(), "已选 13 项");
  await page.locator('.hj-gallery__lists select').selectOption("PRIVATE-LIST");
  await page.evaluate(() => window.replace());
  await action("proof-gallery-list").click();
  await el("build").click();
  await status(/素材已缺失或变更/);
  assert.ok(await el("save").isDisabled());
  await page.keyboard.press("Escape");
  await page.locator(".hj-proof").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("Proof book passed: IndexedDB, preview, cancellation, two layouts, PDF, mixed sources, feedback, stale records.");
}
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try { await check(browser); } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
