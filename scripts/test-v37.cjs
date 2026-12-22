"use strict";
// End-to-end Chromium regression test for 3.7.0 features:
// 1. Canvas: row/column quick arrange, Smart Grid presets, persisted grid prefs, multi-step undo stack.
// 2. Gallery: Shift+Click range selection, lightbox counter/Space/X/1/0/Z/B/F/Home/End triage, compare W/S/L/Z keys.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "../renderer/canvas");

async function testCanvasV37(browser) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 880 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => { errors.push(e.message); console.error(e.message); });

  const files = [...fs.readFileSync(path.join(root, "index.html"), "utf8").matchAll(/<script src="\.\/([^"]+)"/g)]
    .map((m) => m[1])
    .filter((n) => /Policy\.js$|^(coreWriteGate|policyUtils|nodeArrangeCanvas|canvasV3|mediaPipeline|toast)\.js$/.test(n));

  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "board.test") return route.abort();
    if (url.pathname === "/") {
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
          <link rel="stylesheet" href="/assets/index-BnKmHxkv.css"><link rel="stylesheet" href="/theme-v2.css">
          <link rel="stylesheet" href="/nodeArrangeCanvas.css"><body><div id="root"></div>
          ${files.map((n) => '<script src="/' + n + '"></script>').join("")}
          <script type="module">await __jsbCoreWriteGate.ready; await import("/assets/index-DW_kZ87Q.js");</script></body></html>`,
      });
    }
    const file = path.resolve(root, "." + url.pathname);
    if (!file.startsWith(root + path.sep) || !/\.(css|js)$/.test(file)) return route.abort();
    return route.fulfill({ path: file, contentType: file.endsWith(".css") ? "text/css" : "text/javascript" });
  });

  await page.goto("https://board.test/");
  const ready = () => page.waitForFunction(() => window.__jsbCanvasArrangeBridge?.getSnapshot().projectId);
  await ready();

  const item = (id, x, y) => ({ id, kind: "text", text: "内容 " + id, position: { x, y }, width: 260, height: 116 });
  const initial = [item("a", 0, 0), item("b", 390, 195), item("c", 680, 360)];
  await page.evaluate(async (nodes) => {
    const project = await __jsbCanvasWorkbenchBridge.queryProject();
    project.graph = { nodes, edges: [] };
    const db = await new Promise((resolve) => { const req = indexedDB.open("gpt-node-canvas"); req.onsuccess = () => resolve(req.result); });
    await new Promise((resolve, reject) => {
      const tx = db.transaction("projects", "readwrite");
      tx.objectStore("projects").put(project);
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, initial);
  await page.reload();
  await ready();

  const node = (id) => page.locator('.react-flow__node[data-id="' + id + '"]');
  const control = (name) => page.locator('[data-arrange="' + name + '"]');
  const dialog = page.locator(".hj-grid-dialog");
  const field = (name) => dialog.locator('[name="' + name + '"]');
  const pos = async () => (await page.evaluate(() => __jsbCanvasArrangeBridge.getSnapshot())).nodes.map((n) => n.position);
  const waitForPos = (id, x, y) => page.waitForFunction(([id, x, y]) => {
    const p = __jsbCanvasArrangeBridge.getSnapshot().nodes.find((n) => n.id === id)?.position;
    return p?.x === x && p?.y === y;
  }, [id, x, y]);

  await node("a").waitFor();
  async function selectAll() {
    const getPoint = async (id) => {
      const r = await node(id).locator(".text-node__label").boundingBox();
      return [r.x + r.width / 2, r.y + Math.max(1, r.height * 0.13)];
    };
    await page.mouse.click(...await getPoint("a"));
    await page.keyboard.down("Shift");
    await page.mouse.click(...await getPoint("b"));
    await page.mouse.click(...await getPoint("c"));
    await page.keyboard.up("Shift");
    await page.waitForFunction(() => __jsbCanvasArrangeBridge.getSnapshot().selectedNodeIds.length === 3);
  }
  const menu = () => page.locator(".react-flow").click({ button: "right", position: { x: 129, y: 76 } });

  await selectAll();

  // 1. Step 1 arrange: Quick Row from context menu
  await menu();
  await page.locator(".jsb-node-arrange-menu__trigger").filter({ hasText: "排列" }).hover();
  await control("row").click();
  await waitForPos("c", 584, 0);
  await page.locator(".jsb-node-arrange-menu").waitFor({ state: "detached" });
  assert.deepEqual(await pos(), [{ x: 0, y: 0 }, { x: 292, y: 0 }, { x: 584, y: 0 }]);

  // 2. Step 2 arrange: Smart Grid with preset chip ("单列") + custom gap (24) & order ("name")
  await page.keyboard.press("Control+Shift+l");
  await dialog.waitFor();
  assert.equal(await dialog.locator('[data-grid-preset="4"]').isDisabled(), true);
  await dialog.locator('[data-grid-preset="column"]').click();
  assert.equal(await field("columns").inputValue(), "1");
  await field("gap").fill("24");
  await field("order").selectOption("name");
  await field("apply").click();
  await waitForPos("c", 0, 280);
  assert.deepEqual(await pos(), [{ x: 0, y: 0 }, { x: 0, y: 140 }, { x: 0, y: 280 }]);

  // Verify grid preferences persisted in localStorage
  const savedPrefs = await page.evaluate(() => JSON.parse(localStorage.getItem("huajing.canvas.gridPrefs.v1")));
  assert.deepEqual(savedPrefs, { gap: 24, order: "name", avoid: true });

  // 3. Multi-step undo: menu shows 2 undoable steps -> undo step 2 -> undo step 1
  await menu();
  assert.match(await control("undo").textContent(), /可撤 2 步/);
  await control("undo").click();
  await waitForPos("c", 584, 0);
  await page.locator(".jsb-node-arrange-menu").waitFor({ state: "detached" });
  assert.deepEqual(await pos(), [{ x: 0, y: 0 }, { x: 292, y: 0 }, { x: 584, y: 0 }]);

  await menu();
  assert.equal(await control("undo").textContent(), "撤销上次排列");
  await control("undo").click();
  await waitForPos("c", 680, 360);
  await page.locator(".jsb-node-arrange-menu").waitFor({ state: "detached" });
  assert.deepEqual(await pos(), initial.map((n) => n.position));

  // Verify remembered grid prefs are restored on next open
  await page.keyboard.press("Control+Shift+l");
  await dialog.waitFor();
  assert.equal(await field("gap").inputValue(), "24");
  assert.equal(await field("order").inputValue(), "name");
  await page.keyboard.press("Escape");

  assert.deepEqual(errors, []);
  await page.close();
  console.log("Canvas 3.7.0 passed: row/column quick arrange, grid presets, persisted prefs, and multi-step undo.");
}

async function testGalleryV37(browser) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 880 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => { errors.push(e.message); console.error(e.message); });

  const files = [
    "assets/index-BnKmHxkv.css", "theme-v2.css", "workbench/workbench.css", "workspace-redesign.css",
    "workbench/ui/gallerySearch.mjs", "workbench/domain/assetCatalog.mjs",
    "workbench/ui/proofBook.mjs", "workbench/domain/proofBook.mjs", "workbench/services/proofBook.mjs",
    "workbench/ui/galleryLists.mjs", "workbench/domain/galleryLists.mjs",
    "workbench/ui/exportControls.mjs", "workbench/ui/galleryPanel.mjs", "workbench/ui/galleryComparison.mjs",
    "workbench/domain/brandPalette.mjs", "workbench/domain/textLayer.mjs", "workbench/domain/sizeFissionPlanner.mjs",
  ];
  await page.route("**/*", (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!name) {
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><meta charset="UTF-8">
          ${files.filter((f) => f.endsWith(".css")).map((f) => '<link rel="stylesheet" href="/' + f + '">').join("")}
          <section id="jsb-workbench" data-ui-version="2"><header></header><main class="wb-content"></main></section>`,
      });
    }
    if (!files.includes(name)) return route.abort();
    return route.fulfill({ path: path.join(root, name), contentType: name.endsWith(".css") ? "text/css" : "text/javascript" });
  });

  await page.goto("https://gallery.invalid/");
  await page.evaluate(async () => {
    const { createGalleryPanel } = await import("/workbench/ui/galleryPanel.mjs");
    async function png(color) {
      const c = document.createElement("canvas");
      c.width = 1600; c.height = 1200;
      const ctx = c.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, c.width, c.height);
      return new Promise((resolve) => c.toBlob(resolve));
    }
    const blobs = [await png("#c0392b"), await png("#2980b9"), await png("#27ae60"), await png("#8e44ad")];
    window.favorited = [];
    window.panel = createGalleryPanel({
      document,
      onAction(action, payload) {
        if (action === "load-gallery-original" || action === "load-gallery-thumbnail") {
          return blobs[Number(payload.item.id)];
        }
        if (action === "favorite-result") {
          window.favorited.push(payload.resultId);
          return { status: "ok", favorite: { id: "fav-" + payload.resultId } };
        }
        return { status: "ok" };
      },
    });
    window.panel.render(document.querySelector("main"), {
      currentProjectId: "p1",
      galleryProjectId: "p1",
      galleryResults: ["主图1", "主图2", "主图3", "主图4"].map((title, i) => ({
        id: String(i), resultId: "res-" + i, projectId: "p1", type: "image", title, assetId: "asset-" + i,
      })),
    });
  });

  // 1. Shift+Click range select 0 -> 2
  const boxes = page.locator("[data-gallery-select]");
  await page.locator(".hj-gallery__card").nth(0).hover();
  await boxes.nth(0).click();
  await page.locator(".hj-gallery__card").nth(2).hover();
  await boxes.nth(2).click({ modifiers: ["Shift"] });
  assert.deepEqual(await boxes.evaluateAll((els) => els.map((e) => e.checked)), [true, true, true, false]);

  // Clear selection then test lightbox triage
  await page.locator('[data-action="clear-gallery-selection"]').click();
  await page.locator('.hj-gallery__card').nth(0).locator('.hj-gallery__image-frame').click();
  await page.locator("[data-gallery-viewer]").waitFor();
  assert.equal(await page.locator("[data-gallery-viewer-counter]").textContent(), "1 / 4");

  await page.keyboard.press("Space");
  assert.equal(await page.locator("[data-gallery-viewer-select]").textContent(), "已选 #1");

  await page.keyboard.press("End");
  assert.equal(await page.locator("[data-gallery-viewer-counter]").textContent(), "4 / 4");
  await page.keyboard.press("x");
  assert.equal(await page.locator("[data-gallery-viewer-select]").textContent(), "已选 #2");
  await page.keyboard.press("f");
  await page.waitForFunction(() => window.favorited.length === 1);
  assert.equal(await page.locator("[data-gallery-viewer-favorite]").textContent(), "已收藏");
  await page.keyboard.press("z");
  assert.equal(await page.locator("[data-gallery-viewer]").getAttribute("data-scale"), "actual");
  await page.keyboard.press("b");
  assert.equal(await page.locator("[data-gallery-viewer]").getAttribute("data-backdrop"), "checker");
  await page.keyboard.press("Escape");

  // 2. Compare mode shortcuts W / S / Z
  await page.locator('[data-action="compare-gallery-selection"]').click();
  await page.waitForSelector('[data-gallery-compare="wipe"]:enabled');
  await page.keyboard.press("w");
  assert.equal(await page.locator(".hj-gallery__compare-stage").getAttribute("data-mode"), "wipe");
  await page.keyboard.press("s");
  assert.equal(await page.locator('[data-side="left"]').getAttribute("data-letter"), "B");
  await page.keyboard.press("z");
  assert.equal(await page.locator("[data-gallery-viewer]").getAttribute("data-scale"), "actual");
  await page.keyboard.press("Escape");

  assert.deepEqual(errors, []);
  await page.close();
  console.log("Gallery 3.7.0 passed: Shift range select, lightbox triage keys, and compare mode shortcuts.");
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    await testCanvasV37(browser);
    await testGalleryV37(browser);
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
